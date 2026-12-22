'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import {
    hydrateMaterialWithWithdrawals,
    resolveStrictWeightFactor,
    stripDerivedBatchFields,
} from '@/lib/stock-logic';
import type {
    RawMaterial,
    RawMaterialBatch,
    RawMaterialType,
    MaterialWithdrawal,
    Article,
    ScrapRecord,
    JobOrder,
    PurchaseOrder,
    InventoryRecord,
    Operator
} from '@/types';
import { ensureAdmin, requireAuthenticatedOperator } from '@/lib/server-auth';
import { getGlobalSettings } from '@/lib/settings-actions';
import { findMaterialTypeConfig } from '@/lib/settings-types';
import { calculateBOMRequirement } from '@/lib/inventory-utils';
import { recalculateMaterialStock } from '@/lib/stock-sync';
import { fetchInChunks } from '@/lib/firestore-utils';
import { getDerivedJobStatus } from '@/lib/job-status';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import {
    getOrLoadServerCache,
    invalidateAllWarehouseMetricCaches,
    invalidateReorderAlertsCache,
    OPERATIONAL_METRICS_CACHE_TTL_MS,
    REORDER_ALERTS_CACHE_TTL_MS,
    SERVER_CACHE_KEYS,
} from '@/lib/server-read-cache';
import { resolvePurchaseOrderDate, resolvePurchaseOrderYear } from '@/lib/purchase-order-utils';
import { parseRobustDate } from '@/lib/utils';
import {
    applySubBatchUpdateWithGuards,
    buildAggregatedReturnBatchOptions,
    buildAppendOnlyReturnBatch,
    convertBatchQuantityStrictly,
    normBatchLot,
    normalizeBatchPackagingFields,
    parseStrictFiniteNumber,
    validateDeleteBatchGuard,
    validateDeleteWithdrawalGuard,
    validateRawMaterialDeletionReferences,
} from '@/lib/batch-mutation-guards';
import { computePurchaseOrderReversal } from '@/lib/batch-idempotency-utils';
import {
    validateRawMaterialsImportData,
    type RawMaterialsValidationReport,
    type ValidatedRawMaterialImportItem,
} from '@/lib/raw-material-import-utils';
import { parseItalianDecimal, stripUndefinedDeep } from '@/lib/article-import-utils';

export async function validateRawMaterialsImport(
    rows: Record<string, any>[],
    uid: string
): Promise<RawMaterialsValidationReport> {
    await ensureAdmin(uid);
    const [existingSnap, globalSettings] = await Promise.all([
        adminDb.collection("rawMaterials").select(
            "code", "code_normalized", "description", "type", "unitOfMeasure",
            "rapportoKgMt", "conversionFactor", "minStockLevel", "reorderLot", "leadTimeDays"
        ).get(),
        getGlobalSettings(),
    ]);
    const existingMaterials = existingSnap.docs.map(d => ({ ...d.data(), id: d.id, batches: [] } as unknown as RawMaterial));
    return JSON.parse(JSON.stringify(validateRawMaterialsImportData(rows, existingMaterials, globalSettings)));
}

export async function bulkUpdateRawMaterials(items: any[], uid: string): Promise<{ success: boolean; message: string }> {
    const FIRESTORE_BATCH_LIMIT = 400;
    try {
        await ensureAdmin(uid);
        if (!Array.isArray(items) || items.length === 0) {
            return { success: false, message: "Nessun elemento valido da importare." };
        }

        const [existingDocs, globalSettings] = await Promise.all([
            adminDb.collection("rawMaterials").select(
                "code", "code_normalized", "description", "type", "unitOfMeasure",
                "rapportoKgMt", "conversionFactor", "minStockLevel", "reorderLot", "leadTimeDays"
            ).get(),
            getGlobalSettings(),
        ]);

        const existingMaterials = existingDocs.docs.map(doc => ({ ...doc.data(), id: doc.id, batches: [] } as unknown as RawMaterial));
        const existingById = new Map(existingMaterials.map(m => [m.id, m]));
        const existingByNorm = new Map(existingMaterials.map(m => [(m.code || '').toLowerCase().trim(), m]));

        const isPreValidated =
            typeof items[0]?.needsStockRecalc === 'boolean' &&
            items[0]?.data &&
            typeof items[0]?.code === 'string';

        let itemsToWrite: ValidatedRawMaterialImportItem[];
        if (isPreValidated) {
            itemsToWrite = items as ValidatedRawMaterialImportItem[];
        } else {
            const report = validateRawMaterialsImportData(items, existingMaterials, globalSettings);
            if (report.invalidMaterials.length > 0) {
                const firstErr = report.invalidMaterials[0];
                return {
                    success: false,
                    message: `Errore riga ${firstErr.rowNumber} (${firstErr.code}): ${firstErr.errors[0]}`,
                };
            }
            itemsToWrite = [...report.newMaterials, ...report.updatedMaterials];
        }

        if (itemsToWrite.length === 0) {
            return { success: false, message: "Nessun materiale valido da importare." };
        }

        const materialsCol = adminDb.collection("rawMaterials");
        const recalcIds = new Set<string>();

        for (let i = 0; i < itemsToWrite.length; i += FIRESTORE_BATCH_LIMIT) {
            const chunk = itemsToWrite.slice(i, i + FIRESTORE_BATCH_LIMIT);
            const batch = adminDb.batch();

            for (const entry of chunk) {
                const existing =
                    (entry.targetDocId ? existingById.get(entry.targetDocId) : undefined) ||
                    existingByNorm.get(entry.code_normalized);

                const cleanData = stripUndefinedDeep(entry.data);

                if (existing) {
                    const uomChanged = cleanData.unitOfMeasure !== existing.unitOfMeasure;
                    const ratioChanged =
                        Math.abs(Number(cleanData.rapportoKgMt ?? 0) - Number(existing.rapportoKgMt ?? 0)) > 1e-6 ||
                        Math.abs(Number(cleanData.conversionFactor ?? 0) - Number(existing.conversionFactor ?? 0)) > 1e-6;

                    if (uomChanged || ratioChanged || entry.needsStockRecalc) {
                        recalcIds.add(existing.id);
                    }
                    batch.set(
                        materialsCol.doc(existing.id),
                        {
                            ...cleanData,
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        },
                        { merge: true }
                    );
                } else {
                    const newRef = materialsCol.doc();
                    batch.set(newRef, {
                        ...cleanData,
                        id: newRef.id,
                        currentStockUnits: 0,
                        currentWeightKg: 0,
                        batches: [],
                        createdAt: admin.firestore.FieldValue.serverTimestamp(),
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                }
            }

            await batch.commit();
        }

        // Fix prestazionale critico: ricalcola lo stock ESCLUSIVAMENTE sui materiali esistenti con variazione UOM/fattore
        for (const mid of recalcIds) {
            await recalculateMaterialStock(mid, undefined, undefined, globalSettings);
        }

        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion('stock', 'raw-material-management:bulkUpdateRawMaterials');
        revalidatePath('/admin/raw-material-management');
        const recalcSuffix = recalcIds.size > 0 ? ` (${recalcIds.size} giacenze ricalcolate)` : '';
        return { success: true, message: `Importati/Aggiornati ${itemsToWrite.length} materiali${recalcSuffix}.` };
    } catch (error: any) {
        console.error("Bulk update error:", error);
        return { success: false, message: "Errore durante l'importazione massiva: " + (error?.message || "Errore sconosciuto") };
    }
}

function convertTimestampsToDates(obj: any): any {
    if (obj === null || typeof obj !== 'object') return obj;
    if (obj.toDate && typeof obj.toDate === 'function') return obj.toDate();
    if (Array.isArray(obj)) return obj.map(item => convertTimestampsToDates(item));
    const newObj: { [key: string]: any } = {};
    for (const key in obj) { newObj[key] = convertTimestampsToDates(obj[key]); }
    return newObj;
}

// Removed local calculateCommitmentQty in favor of centralized calculateBOMRequirement from inventory-utils.ts

export async function getRawMaterials(searchTerm?: string, lastCode?: string): Promise<RawMaterial[]> {
    await ensureAdmin();
    const materialsCol = adminDb.collection('rawMaterials');
    let snapshot;
    if (searchTerm === undefined || searchTerm.trim() === '') {
        let q = materialsCol.orderBy("code_normalized").limit(50);
        if (lastCode) {
            q = q.startAfter(lastCode.toLowerCase().trim());
        }
        snapshot = await q.get();
    } else if (searchTerm && searchTerm.length >= 2) {
        const lower = searchTerm.toLowerCase().trim();
        snapshot = await materialsCol.where('code_normalized', '>=', lower).where('code_normalized', '<=', lower + '\uf8ff').limit(100).get();
    } else { return []; }
    const results = snapshot.docs.map(docSnap => ({ ...docSnap.data(), id: docSnap.id } as RawMaterial));
    return JSON.parse(JSON.stringify(results));
}

export async function saveRawMaterial(formData: FormData): Promise<{ success: boolean; message: string; }> {
    try {
        await ensureAdmin();
        const rawData = Object.fromEntries(formData.entries());
        const id = String(rawData.id || '').trim();
        const code = String(rawData.code || '').trim().toUpperCase();
        const code_normalized = code.toLowerCase();
        const description = String(rawData.description || '').trim();
        const typeInput = String(rawData.type || '').trim();
        const unitOfMeasure = String(rawData.unitOfMeasure || 'n').trim() as RawMaterial['unitOfMeasure'];

        if (code.length < 2) {
            return { success: false, message: 'Il codice materiale deve contenere almeno 2 caratteri.' };
        }
        if (description.length < 3) {
            return { success: false, message: 'La descrizione è obbligatoria (minimo 3 caratteri).' };
        }

        const [dupNormSnap, dupExactSnap, globalSettings] = await Promise.all([
            adminDb.collection("rawMaterials").where("code_normalized", "==", code_normalized).get(),
            adminDb.collection("rawMaterials").where("code", "==", code).get(),
            getGlobalSettings(),
        ]);

        const duplicateDoc = [...dupNormSnap.docs, ...dupExactSnap.docs].find((d) => d.id !== id);
        if (duplicateDoc) {
            return { success: false, message: `Codice Articolo '${code}' già presente in anagrafica.` };
        }

        const typeConfig = findMaterialTypeConfig(typeInput, globalSettings);
        const canonicalType = (typeConfig?.id || typeInput) as RawMaterialType;

        const rawConv =
            rawData.conversionValue ??
            (unitOfMeasure === 'mt' ? rawData.rapportoKgMt : rawData.conversionFactor) ??
            rawData.rapportoKgMt ??
            rawData.conversionFactor;

        let resolvedFactor: number | null = null;
        if (typeConfig?.hasConversion) {
            const convParsed = parseItalianDecimal(rawConv);
            if (!convParsed.isEmpty) {
                if (!convParsed.valid || convParsed.value === null || convParsed.value < 0) {
                    return { success: false, message: 'Fattore di conversione non valido o negativo.' };
                }
                resolvedFactor = convParsed.value;
            }
        }

        const minStockParsed = parseItalianDecimal(rawData.minStockLevel);
        if (!minStockParsed.isEmpty && (!minStockParsed.valid || minStockParsed.value === null || minStockParsed.value < 0)) {
            return { success: false, message: 'Sottoscorta non valida o negativa.' };
        }

        const reorderLotParsed = parseItalianDecimal(rawData.reorderLot);
        if (!reorderLotParsed.isEmpty && (!reorderLotParsed.valid || reorderLotParsed.value === null || reorderLotParsed.value < 0)) {
            return { success: false, message: 'Lotto riordino non valido o negativo.' };
        }

        const leadTimeParsed = parseItalianDecimal(rawData.leadTimeDays);
        if (!leadTimeParsed.isEmpty && (!leadTimeParsed.valid || leadTimeParsed.value === null || leadTimeParsed.value < 0)) {
            return { success: false, message: 'Tempo approvvigionamento non valido o negativo.' };
        }

        const dataToSave = {
            code,
            code_normalized,
            type: canonicalType,
            description,
            unitOfMeasure,
            conversionFactor: typeConfig?.hasConversion ? resolvedFactor : null,
            rapportoKgMt: typeConfig?.hasConversion ? resolvedFactor : null,
            minStockLevel: minStockParsed.isEmpty ? null : minStockParsed.value,
            reorderLot: reorderLotParsed.isEmpty ? null : reorderLotParsed.value,
            leadTimeDays: leadTimeParsed.isEmpty ? null : Math.round(leadTimeParsed.value as number),
        };

        if (id) {
            const matRef = adminDb.collection("rawMaterials").doc(id);
            await adminDb.runTransaction(async (transaction) => {
                const withdrawalsQuery = adminDb.collection("materialWithdrawals").where("materialId", "==", id);
                const [existingSnap, withdrawalsSnap] = await Promise.all([
                    transaction.get(matRef),
                    transaction.get(withdrawalsQuery),
                ]);

                const existingData = existingSnap.exists ? ({ ...existingSnap.data(), id: existingSnap.id } as RawMaterial) : null;
                const uomChanged = Boolean(existingData && existingData.unitOfMeasure !== unitOfMeasure);
                const factorChanged = Boolean(
                    existingData &&
                    (Math.abs(Number(dataToSave.rapportoKgMt ?? 0) - Number(existingData.rapportoKgMt ?? 0)) > 1e-6 ||
                     Math.abs(Number(dataToSave.conversionFactor ?? 0) - Number(existingData.conversionFactor ?? 0)) > 1e-6)
                );

                if (existingData && (uomChanged || factorChanged)) {
                    const withdrawals = withdrawalsSnap.docs.map(d => ({ ...(d.data() as MaterialWithdrawal), id: d.id }));
                    await recalculateMaterialStock(id, transaction, {
                        material: {
                            ...existingData,
                            ...dataToSave,
                            id,
                            batches: stripDerivedBatchFields(existingData.batches),
                        } as RawMaterial,
                        withdrawals,
                        globalSettings,
                        extraUpdates: dataToSave,
                    });
                } else {
                    transaction.set(
                        matRef,
                        {
                            ...dataToSave,
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        },
                        { merge: true }
                    );
                }
            });
        } else {
            const newRef = adminDb.collection("rawMaterials").doc();
            await newRef.set({
                ...dataToSave,
                id: newRef.id,
                details: {},
                currentStockUnits: 0,
                currentWeightKg: 0,
                batches: [],
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
        }

        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion('stock', 'raw-material-management:saveRawMaterial');
        revalidatePath('/admin/raw-material-management');
        return { success: true, message: 'Materia prima salvata.' };
    } catch (error: any) {
        console.error("Error in saveRawMaterial:", error);
        return { success: false, message: error?.message || 'Errore durante il salvataggio della materia prima.' };
    }
}

export async function updateBatchInRawMaterial(formData: FormData): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin();
    const rawData = Object.fromEntries(formData.entries());
    const materialId = String(rawData.materialId || '').trim();
    const batchId = String(rawData.batchId || '').trim();
    if (!materialId || !batchId) {
        return { success: false, message: 'ID materiale o lotto mancante.' };
    }

    const qtyCheck = parseStrictFiniteNumber(rawData.netQuantity, { fieldName: 'quantità netta', allowZero: true });
    if (!qtyCheck.ok) return { success: false, message: qtyCheck.error };

    const grossCheck = parseStrictFiniteNumber(
        rawData.grossWeight === undefined || rawData.grossWeight === '' ? 0 : rawData.grossWeight,
        { fieldName: 'peso lordo', allowZero: true }
    );
    if (!grossCheck.ok) return { success: false, message: grossCheck.error };

    const tareCheck = parseStrictFiniteNumber(
        rawData.tareWeight === undefined || rawData.tareWeight === '' ? 0 : rawData.tareWeight,
        { fieldName: 'tara', allowZero: true }
    );
    if (!tareCheck.ok) return { success: false, message: tareCheck.error };

    const parsedDate = parseRobustDate(rawData.date as string);
    if (!parsedDate) {
        return { success: false, message: 'Data ricezione non valida.' };
    }

    const materialRef = adminDb.collection("rawMaterials").doc(materialId);
    const globalSettings = await getGlobalSettings();

    try {
        await adminDb.runTransaction(async (transaction) => {
            const [docSnap, withdrawalsSnap] = await Promise.all([
                transaction.get(materialRef),
                transaction.get(adminDb.collection("materialWithdrawals").where("materialId", "==", materialId))
            ]);
            
            if (!docSnap.exists) throw new Error('Materia prima non trovata.');
            const material = { ...docSnap.data(), id: docSnap.id } as RawMaterial;
            const withdrawals = withdrawalsSnap.docs.map((d: any) => ({ ...d.data(), id: d.id } as MaterialWithdrawal));

            const convRes = convertBatchQuantityStrictly({
                material,
                globalSettings,
                quantity: qtyCheck.value,
                inputUom: material.unitOfMeasure,
            });
            if (!convRes.ok) throw new Error(convRes.error);

            const finalGrossWeight =
                grossCheck.value > 0
                    ? grossCheck.value
                    : convRes.weightKg > 0 || tareCheck.value > 0
                        ? convRes.weightKg + tareCheck.value
                        : 0;

            const updateRes = applySubBatchUpdateWithGuards({
                batches: material.batches,
                withdrawals,
                batchId,
                lotto: rawData.lotto !== undefined ? String(rawData.lotto) : undefined,
                dateIso: parsedDate.toISOString(),
                ddt: String(rawData.ddt || ''),
                netQuantity: convRes.unitsInBaseUom,
                grossWeight: finalGrossWeight,
                packagingId: rawData.packagingId !== undefined ? String(rawData.packagingId) : undefined,
                tareWeight: tareCheck.value,
                tareName: rawData.tareName !== undefined ? String(rawData.tareName) : undefined,
                notes: rawData.notes !== undefined ? String(rawData.notes) : undefined,
            });
            if (!updateRes.ok) throw new Error(updateRes.error);

            // Singola scrittura atomica via recalculateMaterialStock (con stripDerivedBatchFields + globalSettings + updatedAt)
            await recalculateMaterialStock(materialId, transaction, {
                material: { ...material, batches: updateRes.updatedBatches },
                withdrawals,
                globalSettings,
            });
        });
        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion('stock', 'raw-material-management:updateBatchInRawMaterial');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        return { success: true, message: 'Lotto aggiornato con successo.' };
    } catch (e: any) { 
        console.error("Errore in updateBatchInRawMaterial:", e);
        return { success: false, message: e?.message || "Errore durante l'aggiornamento." }; 
    }
}

export async function addBatchToRawMaterial(formData: FormData): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin();
    const rawData = Object.fromEntries(formData.entries());
    const materialId = String(rawData.materialId || '').trim();
    if (!materialId) {
        return { success: false, message: 'ID materiale mancante.' };
    }

    const qtyCheck = parseStrictFiniteNumber(rawData.netQuantity, { fieldName: 'quantità netta', allowZero: false });
    if (!qtyCheck.ok) return { success: false, message: qtyCheck.error };

    const grossCheck = parseStrictFiniteNumber(
        rawData.grossWeight === undefined || rawData.grossWeight === '' ? 0 : rawData.grossWeight,
        { fieldName: 'peso lordo', allowZero: true }
    );
    if (!grossCheck.ok) return { success: false, message: grossCheck.error };

    const tareCheck = parseStrictFiniteNumber(
        rawData.tareWeight === undefined || rawData.tareWeight === '' ? 0 : rawData.tareWeight,
        { fieldName: 'tara', allowZero: true }
    );
    if (!tareCheck.ok) return { success: false, message: tareCheck.error };

    const parsedDate = parseRobustDate(rawData.date as string);
    if (!parsedDate) {
        return { success: false, message: 'Data ricezione non valida.' };
    }

    const materialRef = adminDb.collection("rawMaterials").doc(materialId);
    const globalSettings = await getGlobalSettings();

    try {
        await adminDb.runTransaction(async (transaction) => {
            const [mSnap, wSnap] = await Promise.all([
                transaction.get(materialRef),
                transaction.get(adminDb.collection("materialWithdrawals").where("materialId", "==", materialId))
            ]);
            if (!mSnap.exists) throw new Error('Materia prima non trovata.');
            const material = { ...mSnap.data(), id: mSnap.id } as RawMaterial;
            const withdrawals = wSnap.docs.map(d => ({ ...d.data(), id: d.id } as MaterialWithdrawal));

            const convRes = convertBatchQuantityStrictly({
                material,
                globalSettings,
                quantity: qtyCheck.value,
                inputUom: material.unitOfMeasure,
            });
            if (!convRes.ok) throw new Error(convRes.error);

            const pkgFields = normalizeBatchPackagingFields({
                packagingId: rawData.packagingId !== undefined ? String(rawData.packagingId) : undefined,
                tareWeight: tareCheck.value,
                tareName: rawData.tareName !== undefined ? String(rawData.tareName) : undefined,
            });

            const lottoStr = String(rawData.lotto || '').trim();
            const existingBatches = stripDerivedBatchFields(material.batches || []);
            const isExistingLot = lottoStr ? existingBatches.some(b => normBatchLot(b.lotto) === normBatchLot(lottoStr)) : false;

            const finalGrossWeight =
                grossCheck.value > 0
                    ? Number(grossCheck.value.toFixed(3))
                    : convRes.weightKg > 0 || pkgFields.tareWeight > 0
                        ? Number((convRes.weightKg + pkgFields.tareWeight).toFixed(3))
                        : 0;

            const newBatch: RawMaterialBatch = {
                id: `batch-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
                date: parsedDate.toISOString(),
                ddt: String(rawData.ddt || '').trim() || (isExistingLot ? 'CARICO_RIENTRO' : 'CARICO'),
                netQuantity: Number(convRes.unitsInBaseUom.toFixed(3)),
                tareWeight: pkgFields.tareWeight,
                grossWeight: finalGrossWeight,
                ...(pkgFields.tareName ? { tareName: pkgFields.tareName } : {}),
                ...(pkgFields.packagingId ? { packagingId: pkgFields.packagingId } : {}),
                lotto: lottoStr || null,
                isReturn: isExistingLot,
                type: isExistingLot ? 'CARICO_RIENTRO' : 'CARICO',
                isExhausted: false,
            };
            const updatedBatches = [...existingBatches, newBatch];

            // Singola scrittura atomica via recalculateMaterialStock (con globalSettings + updatedAt)
            await recalculateMaterialStock(materialId, transaction, {
                material: { ...material, batches: updatedBatches },
                withdrawals,
                globalSettings,
            });
        });
        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion('stock', 'raw-material-management:addBatchToRawMaterial');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        return { success: true, message: 'Lotto caricato a magazzino.' };
    } catch (e: any) {
        console.error("Errore in addBatchToRawMaterial:", e);
        return { success: false, message: e?.message || "Errore durante il caricamento." };
    }
}


export async function returnMaterialToBatch(formData: FormData): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin();
    const rawData = Object.fromEntries(formData.entries());
    const materialId = String(rawData.materialId || '').trim();
    const lotOrBatchKey = String(rawData.lotto || rawData.batchId || '').trim();
    if (!materialId || !lotOrBatchKey) {
        return { success: false, message: 'Materiale o lotto non specificato.' };
    }

    const qtyCheck = parseStrictFiniteNumber(
        rawData.returnedQuantity ?? rawData.returnQuantity,
        { fieldName: 'quantità resa', allowZero: false }
    );
    if (!qtyCheck.ok) return { success: false, message: qtyCheck.error };

    const requestedUnit = String(rawData.returnUnits || '').trim().toLowerCase();
    const notes = String(rawData.notes || '').trim();

    const materialRef = adminDb.collection("rawMaterials").doc(materialId);
    const globalSettings = await getGlobalSettings();

    try {
        await adminDb.runTransaction(async (transaction) => {
            const [docSnap, withdrawalsSnap] = await Promise.all([
                transaction.get(materialRef),
                transaction.get(adminDb.collection("materialWithdrawals").where("materialId", "==", materialId))
            ]);
            if (!docSnap.exists) throw new Error('Materiale non trovato.');
            const material = { ...docSnap.data(), id: docSnap.id } as RawMaterial;
            const withdrawals = withdrawalsSnap.docs.map(d => ({ ...d.data(), id: d.id } as MaterialWithdrawal));

            const existingBatches = stripDerivedBatchFields(material.batches || []);
            const matchedById = existingBatches.find((b) => b.id === lotOrBatchKey);
            const targetLotNorm = matchedById
                ? normBatchLot(matchedById.lotto)
                : normBatchLot(lotOrBatchKey);

            const matchingLotBatch =
                matchedById ||
                existingBatches.find((b) => normBatchLot(b.lotto) === targetLotNorm);

            if (!matchingLotBatch) {
                throw new Error('Lotto originale non trovato.');
            }

            const targetLottoLabel = (matchingLotBatch.lotto || '').trim() || targetLotNorm;
            const inputUom = requestedUnit || material.unitOfMeasure;

            const convRes = convertBatchQuantityStrictly({
                material,
                globalSettings,
                quantity: qtyCheck.value,
                inputUom,
            });
            if (!convRes.ok) throw new Error(convRes.error);

            const returnBatch = buildAppendOnlyReturnBatch({
                batchId: `batch-return-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
                targetLotto: targetLottoLabel,
                unitsInBaseUom: convRes.unitsInBaseUom,
                weightKg: convRes.weightKg,
                notes,
            });

            const updatedBatches = [...existingBatches, returnBatch];

            // Singola scrittura atomica append-only via recalculateMaterialStock (con globalSettings)
            await recalculateMaterialStock(materialId, transaction, {
                material: { ...material, batches: updatedBatches },
                withdrawals,
                globalSettings,
            });
        });

        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion('stock', 'raw-material-management:returnMaterialToBatch');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        return { success: true, message: 'Reso registrato come rientro sul lotto.' };
    } catch (error: any) { 
        console.error("Errore in returnMaterialToBatch:", error);
        return { success: false, message: error?.message || "Errore durante la registrazione del reso." }; 
    }
}

export async function getBatchesForReturn(materialId: string): Promise<{ lotto: string; lottoLabel: string; available: number }[]> {
    await ensureAdmin();
    const [doc, withdrawalsSnap, globalSettings] = await Promise.all([
        adminDb.collection("rawMaterials").doc(materialId).get(),
        adminDb.collection("materialWithdrawals").where("materialId", "==", materialId).get(),
        getGlobalSettings(),
    ]);
    if (!doc.exists) return [];
    const material = { ...doc.data(), id: doc.id } as RawMaterial;
    const withdrawals = withdrawalsSnap.docs.map(d => ({ ...d.data(), id: d.id } as MaterialWithdrawal));
    const hydrated = hydrateMaterialWithWithdrawals(material, withdrawals, globalSettings);
    return buildAggregatedReturnBatchOptions(hydrated);
}

export async function deleteBatchFromRawMaterial(materialId: string, batchId: string): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin();
    const materialRef = adminDb.collection("rawMaterials").doc(materialId);
    const globalSettings = await getGlobalSettings();
    let poReversed = false;
    try {
        await adminDb.runTransaction(async (t) => {
            const [docSnap, withdrawalsSnap] = await Promise.all([
                t.get(materialRef),
                t.get(adminDb.collection("materialWithdrawals").where("materialId", "==", materialId))
            ]);
            if (!docSnap.exists) throw new Error("Materia prima non trovata.");
            const material = { ...docSnap.data(), id: docSnap.id } as RawMaterial;
            const withdrawals = withdrawalsSnap.docs.map(d => ({ ...d.data(), id: d.id } as MaterialWithdrawal));
            
            const guard = validateDeleteBatchGuard({
                batches: material.batches,
                withdrawals,
                batchId,
            });
            if (!guard.ok) throw new Error(guard.error);

            // FASE 152: Storno atomico del PurchaseOrder collegato (lettura PRIMA delle scritture nella transazione)
            const linkedPoId = String(guard.deletedBatch.purchaseOrderId || '').trim();
            if (linkedPoId) {
                const poRef = adminDb.collection("purchaseOrders").doc(linkedPoId);
                const poSnap = await t.get(poRef);
                if (poSnap.exists) {
                    const poData = poSnap.data() as PurchaseOrder;
                    const reversal = computePurchaseOrderReversal({
                        orderedQuantity: Number(poData.quantity || 0),
                        currentReceivedQuantity: Number(poData.receivedQuantity || 0),
                        deletedBatchQuantity: Number(guard.deletedBatch.netQuantity || 0),
                        currentStatus: poData.status,
                    });
                    t.update(poRef, {
                        receivedQuantity: reversal.receivedQuantity,
                        status: reversal.status,
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                    poReversed = true;
                }
            }

            // Singola scrittura atomica via recalculateMaterialStock (con globalSettings + updatedAt)
            await recalculateMaterialStock(materialId, t, {
                material: { ...material, batches: guard.updatedBatches },
                withdrawals,
                globalSettings,
            });
        });

        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion(poReversed ? ['stock', 'po'] : 'stock', 'raw-material-management:deleteBatchFromRawMaterial');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        if (poReversed) {
            revalidatePath('/admin/purchase-orders');
        }
        return {
            success: true,
            message: poReversed
                ? 'Carico eliminato dal lotto e ordine fornitore stornato.'
                : 'Carico eliminato dal lotto.',
        };
    } catch (e: any) {
        return { success: false, message: e?.message || "Errore durante l'eliminazione del lotto." };
    }
}

export async function deleteRawMaterial(id: string): Promise<{ success: boolean; message: string }> {
    try {
        await ensureAdmin();
        const matRef = adminDb.collection("rawMaterials").doc(id);
        const initialSnap = await matRef.get();
        if (!initialSnap.exists) {
            return { success: false, message: 'Materia prima non trovata.' };
        }
        const initialMat = { ...initialSnap.data(), id: initialSnap.id } as RawMaterial;
        const normCode = (initialMat.code_normalized || initialMat.code || '').toLowerCase().trim();
        const upperCode = (initialMat.code || '').toUpperCase().trim();

        const CLOSED_JOB_STATUSES = new Set(['CHIUSO', 'SPEDITO', 'ANNULLATO', 'ARCHIVIATO', 'completed', 'cancelled']);

        const [articlesSnap, jobsSnap, posSnap, sessionsSnap] = await Promise.all([
            adminDb.collection("articles").select("code", "billOfMaterials").get(),
            adminDb.collection("jobOrders").select("ordinePF", "status", "billOfMaterials").get(),
            adminDb.collection("purchaseOrders").where("materialCode", "==", initialMat.code).where("status", "in", ["pending", "partially_received"]).get(),
            adminDb.collection("materialSessions").where("materialCode", "==", upperCode).where("status", "==", "open").get(),
        ]);

        const articlesUsingMaterial = articlesSnap.docs
            .map(d => ({ id: d.id, ...(d.data() as Pick<Article, 'code' | 'billOfMaterials'>) }))
            .filter(a => Array.isArray(a.billOfMaterials) && a.billOfMaterials.some(b => (b.component || '').toLowerCase().trim() === normCode));

        const activeJobOrdersUsingMaterial = jobsSnap.docs
            .map(d => ({ id: d.id, ...(d.data() as Pick<JobOrder, 'ordinePF' | 'status' | 'billOfMaterials'>) }))
            .filter(j => {
                if (CLOSED_JOB_STATUSES.has(String(j.status || '').trim())) return false;
                return Array.isArray(j.billOfMaterials) && j.billOfMaterials.some(b => (b.component || '').toLowerCase().trim() === normCode);
            });

        const openPurchaseOrders = posSnap.docs.map(d => ({ id: d.id, orderNumber: (d.data() as PurchaseOrder).orderNumber }));

        await adminDb.runTransaction(async (t) => {
            const freshSnap = await t.get(matRef);
            if (!freshSnap.exists) throw new Error('Materia prima non trovata.');
            const freshMat = { ...freshSnap.data(), id: freshSnap.id } as RawMaterial;

            const refCheck = validateRawMaterialDeletionReferences({
                materialCode: freshMat.code,
                batches: freshMat.batches,
                currentStockUnits: freshMat.currentStockUnits,
                articlesUsingMaterial,
                activeJobOrdersUsingMaterial,
                openPurchaseOrders,
                openMaterialSessionsCount: sessionsSnap.size,
            });
            if (!refCheck.canDelete) {
                throw new Error(refCheck.message);
            }

            t.delete(matRef);
        });

        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion('stock', 'raw-material-management:deleteRawMaterial');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        return { success: true, message: 'Materia prima eliminata.' };
    } catch (error: any) {
        console.error("Error in deleteRawMaterial:", error);
        return { success: false, message: error?.message || "Errore durante l'eliminazione." };
    }
}


export async function getMaterialWithdrawalsForMaterial(
    materialId: string,
    lotto?: string | null
): Promise<MaterialWithdrawal[]> {
    await requireAuthenticatedOperator();
    const snap = await adminDb.collection("materialWithdrawals").where("materialId", "==", materialId).get();
    const withdrawals = snap.docs.map(doc => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) }) as MaterialWithdrawal);
    if (lotto) {
        const norm = (s?: string | null) => (s || '').trim().toUpperCase();
        const target = norm(lotto);
        if (target === 'SENZA_LOTTO' || target === '') {
            return withdrawals.filter(w => !w.lotto || norm(w.lotto) === 'SENZA_LOTTO');
        }
        return withdrawals.filter(w => norm(w.lotto) === target);
    }
    return withdrawals;
}

export async function getMaterialInventoryChecks(
    materialId: string
): Promise<InventoryRecord[]> {
    await ensureAdmin();
    const snap = await adminDb
        .collection("inventoryRecords")
        .where("materialId", "==", materialId)
        .get();
    const records = snap.docs
        .map(doc => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) }) as InventoryRecord)
        .filter(r => r.status === 'approved');
    return JSON.parse(JSON.stringify(records));
}

export type MaterialStatus = { id: string; code: string; description: string; stock: number; impegnato: number; disponibile: number; ordinato: number; unitOfMeasure: string; };

export type MaterialLiveMetrics = {
    id: string;
    code: string;
    description: string;
    stock: number;
    impegnato: number;
    disponibile: number;
    ordinato: number;
    unitOfMeasure: string;
    minStockLevel?: number;
    reorderLot?: number;
    leadTimeDays?: number;
    earliestNeedDate?: string | null;
};

async function loadOperationalMetricsSnapshot() {
    const activeStatuses = [
        "DA_INIZIARE", "IN_PREPARAZIONE", "PRONTO_PROD", "IN_PRODUZIONE", "FINE_PRODUZIONE", "QLTY_PACK", 
        "Da Iniziare", "In Preparazione", "Pronto per Produzione", "In Lavorazione", "Fine Produzione", "Pronto per Finitura",
        "DA INIZIARE", "IN PREP.", "PRONTO PROD.", "IN PROD.", "FINE PROD.", "QLTY & PACK", "PRONTO",
        "Manca Materiale", "Problema", "Sospesa", "planned", "In Pianificazione", "IN_PIANIFICAZIONE", "IN_ATTESA",
        "PRODUCTION", "PAUSED", "SUSPENDED", "PIANIFICATE", "PIANIFICATA", "PLANNED", "PIANIFICATO",
        "PREP", "ATTIVO", "ACTIVE", "IN_PROGRESS", "IN_LAVORAZIONE", "CONFIRMED"
    ];
    // FIRESTORE LIMIT: 'in' queries support max 30 values.
    const chunk1 = activeStatuses.slice(0, 30);
    const chunk2 = activeStatuses.slice(30);

    const jobSelectFields = [
        'id',
        'status',
        'phases',
        'dataConsegnaFinale',
        'billOfMaterials',
        'externalizedMaterials',
        'ordinePF',
        'numeroODLInterno',
        'qta',
    ];

    const [jobsSnap1, jobsSnap2, posSnap, settings, activeSessionsSnap] = await Promise.all([
        adminDb.collection("jobOrders").where("status", "in", chunk1 as any[]).select(...jobSelectFields).get(),
        chunk2.length > 0 ? adminDb.collection("jobOrders").where("status", "in", chunk2 as any[]).select(...jobSelectFields).get() : Promise.resolve({ docs: [] }),
        adminDb.collection('purchaseOrders').where('status', 'in', ['pending', 'partially_received']).get(),
        getGlobalSettings(),
        adminDb.collection("materialSessions").where("status", "==", "open").get()
    ]);

    return {
        activeJobs: [...jobsSnap1.docs, ...jobsSnap2.docs].map(d => ({ ...(d.data() as JobOrder), id: d.id })),
        purchaseOrders: posSnap.docs.map(doc => ({ ...(doc.data() as PurchaseOrder), id: doc.id })),
        settings,
        activeSessions: activeSessionsSnap.docs.map(doc => ({ ...doc.data() as any, id: doc.id })),
    };
}

export async function calculateLiveAggregatedMetrics(materials: RawMaterial[]): Promise<MaterialLiveMetrics[]> {
    await ensureAdmin();
    if (!materials || materials.length === 0) return [];

    const mIds = materials.map(m => m.id);
    const [{ activeJobs, purchaseOrders, settings, activeSessions }, withdrawals] = await Promise.all([
        getOrLoadServerCache(
            SERVER_CACHE_KEYS.OPERATIONAL_METRICS_SNAPSHOT,
            OPERATIONAL_METRICS_CACHE_TTL_MS,
            loadOperationalMetricsSnapshot
        ),
        fetchInChunks<MaterialWithdrawal>(
            adminDb.collection("materialWithdrawals"),
            "materialId",
            mIds
        ),
    ]);

    const codeToMat = new Map<string, RawMaterial>();
    materials.forEach(mat => {
        codeToMat.set(mat.code.toLowerCase().trim(), mat);
    });

    const sessionsByMaterial = new Map<string, any[]>();
    activeSessions.forEach(s => {
        const code = (s.materialCode || '').toUpperCase().trim();
        if (!sessionsByMaterial.has(code)) sessionsByMaterial.set(code, []);
        sessionsByMaterial.get(code)!.push(s);
    });

    const impMap = new Map<string, number>();
    const earliestNeedDateMap = new Map<string, Date>();

    activeJobs.forEach(job => {
        const derivedStatus = getDerivedJobStatus(job);
        
        // [MRP COMMITMENT DROP] Drop commitment if Prep is finished
        const PREP_FINISHED_STATUSES = ['PRONTO_PROD', 'IN_PRODUZIONE', 'FINE_PRODUZIONE', 'QLTY_PACK', 'CHIUSO'];
        const isPrepFinished = PREP_FINISHED_STATUSES.includes(derivedStatus) || 
                             ['PRONTO', 'PRONTO PROD', 'IN PROD', 'FINE PROD'].includes((job.status || '').toUpperCase());

        const jobDate = job.dataConsegnaFinale ? new Date(job.dataConsegnaFinale) : new Date();

        (job.billOfMaterials || []).forEach(item => {
            const code = (item.component || '').toLowerCase().trim();
            // FASE 45: Esclusione C.to Lavoro
            const isExternalized = Array.isArray(job.externalizedMaterials) &&
                job.externalizedMaterials.some(m => (m || '').toLowerCase().trim() === code);
            if (isExternalized) return;

            if (item.status !== 'withdrawn') {
                const mat = codeToMat.get(code);
                if (mat) {
                    // [MRP EXCEPTION: ACTIVE SESSIONS OVERRIDE]
                    if (isPrepFinished) {
                        const matSessions = sessionsByMaterial.get(code.toUpperCase()) || [];
                        const hasActiveSession = matSessions.some(s => {
                            const ids = s.linkedJobOrderIds || [];
                            const pfs = s.linkedJobOrderPFs || [];
                            return ids.includes(job.id) || 
                                   (job.ordinePF && (ids.includes(job.ordinePF) || pfs.includes(job.ordinePF))) ||
                                   (job.numeroODLInterno && ids.includes(job.numeroODLInterno));
                        });
                        if (!hasActiveSession) return;
                    }

                    let qty = item.fabbisognoTotale;
                    if (qty === undefined || qty === null) {
                        const config = settings.rawMaterialTypes.find(t => t.id === mat.type) || { defaultUnit: mat.unitOfMeasure };
                        const req = calculateBOMRequirement(job.qta, item, mat, config as any);
                        qty = req.totalInBaseUnits;
                    }
                    impMap.set(code, (impMap.get(code) || 0) + qty);

                    if (qty > 0) {
                        const existingDate = earliestNeedDateMap.get(code);
                        if (!existingDate || jobDate.getTime() < existingDate.getTime()) {
                            earliestNeedDateMap.set(code, jobDate);
                        }
                    }
                }
            }
        });
    });

    const ordMap = new Map<string, number>();
    purchaseOrders.forEach(po => {
        const code = (po.materialCode || '').toLowerCase().trim();
        const rem = po.quantity - (po.receivedQuantity || 0);
        if (rem > 0) ordMap.set(code, (ordMap.get(code) || 0) + rem);
    });

    const results: MaterialLiveMetrics[] = materials.map(m => {
        const normCode = m.code.toLowerCase().trim();
        
        // --- LIVE CALCULATION FOR UI TRUTH ---
        const matWithdrawals = withdrawals.filter(w => w.materialId === m.id);
        const hydrated = hydrateMaterialWithWithdrawals(m, matWithdrawals, settings);
        
        const liveStockUnits = hydrated.currentStockUnits;
        const imp = impMap.get(normCode) || 0;
        const ord = ordMap.get(normCode) || 0;
        const earliestDate = earliestNeedDateMap.get(normCode);

        return { 
            id: m.id, 
            code: m.code, 
            description: m.description, 
            stock: liveStockUnits, 
            impegnato: imp, 
            disponibile: liveStockUnits - imp, 
            ordinato: ord, 
            unitOfMeasure: m.unitOfMeasure,
            minStockLevel: m.minStockLevel,
            reorderLot: m.reorderLot,
            leadTimeDays: m.leadTimeDays,
            earliestNeedDate: earliestDate ? earliestDate.toISOString() : null
        };
    });

    return results;
}

export async function getMaterialsStatus(searchTerm?: string, lastCode?: string): Promise<MaterialStatus[]> {
    await ensureAdmin();
    const materialsCol = adminDb.collection("rawMaterials");
    let mq: admin.firestore.Query = materialsCol;
    const lowerSearch = (searchTerm || '').toLowerCase().trim();
    if (lowerSearch.length >= 2) {
        mq = mq.where("code_normalized", ">=", lowerSearch).where("code_normalized", "<=", lowerSearch + '\uf8ff').limit(100);
    } else if (searchTerm !== undefined && searchTerm !== '') { return []; }
    else { 
        mq = mq.orderBy("code_normalized");
        if (lastCode) {
            mq = mq.startAfter(lastCode.toLowerCase().trim());
        }
        mq = mq.limit(50);
    }

    const materialsSnap = await mq.get();
    const materials = materialsSnap.docs.map(docSnap => ({ ...docSnap.data(), id: docSnap.id } as RawMaterial));

    const metrics = await calculateLiveAggregatedMetrics(materials);
    return JSON.parse(JSON.stringify(metrics.map(m => ({
        id: m.id,
        code: m.code,
        description: m.description,
        stock: m.stock,
        impegnato: m.impegnato,
        disponibile: m.disponibile,
        ordinato: m.ordinato,
        unitOfMeasure: m.unitOfMeasure
    }))));
}

export type CommitmentDetail = { jobId: string; type: 'PRODUZIONE'; quantity: number; deliveryDate: string; client: string; articleCode: string; };

export async function getMaterialCommitmentDetails(materialCode: string): Promise<CommitmentDetail[]> {
    await ensureAdmin();
    const norm = materialCode.toLowerCase().trim();
    const activeStatuses = [
        "DA_INIZIARE", "IN_PREPARAZIONE", "PRONTO_PROD", "IN_PRODUZIONE", "FINE_PRODUZIONE", "QLTY_PACK", 
        "Da Iniziare", "In Preparazione", "Pronto per Produzione", "In Lavorazione", "Fine Produzione", "Pronto per Finitura",
        "DA INIZIARE", "IN PREP.", "PRONTO PROD.", "IN PROD.", "FINE PROD.", "QLTY & PACK", "PRONTO",
        "Manca Materiale", "Problema", "Sospesa", "planned", "In Pianificazione", "IN_PIANIFICAZIONE", "IN_ATTESA",
        "PRODUCTION", "PAUSED", "SUSPENDED", "PIANIFICATE", "PIANIFICATA", "PLANNED", "PIANIFICATO",
        "PREP", "ATTIVO", "ACTIVE", "IN_PROGRESS", "IN_LAVORAZIONE", "CONFIRMED"
    ];
    // FIRESTORE LIMIT: 'in' queries support max 30 values.
    const chunk1 = activeStatuses.slice(0, 30);
    const chunk2 = activeStatuses.slice(30);

    const commitmentSelectFields = [
        'id',
        'status',
        'phases',
        'dataConsegnaFinale',
        'billOfMaterials',
        'externalizedMaterials',
        'ordinePF',
        'numeroODLInterno',
        'qta',
        'cliente',
        'details',
    ];

    const [jobsSnap1, jobsSnap2, materialsSnap, settings, activeSessionsSnap] = await Promise.all([
        adminDb.collection("jobOrders").where("status", "in", chunk1 as any[]).select(...commitmentSelectFields).get(),
        chunk2.length > 0 ? adminDb.collection("jobOrders").where("status", "in", chunk2 as any[]).select(...commitmentSelectFields).get() : Promise.resolve({ docs: [] }),
        adminDb.collection('rawMaterials').where('code_normalized', '==', norm).get(),
        getGlobalSettings(),
        adminDb.collection("materialSessions").where("status", "==", "open").where("materialCode", "==", materialCode.toUpperCase()).get()
    ]);
    
    const jobsSnap = { docs: [...jobsSnap1.docs, ...jobsSnap2.docs] };
    const mat = materialsSnap.docs[0]?.data() as RawMaterial;
    if (!mat) return [];
    const details: CommitmentDetail[] = [];
    jobsSnap.docs.forEach(d => {
        const job = { ...(d.data() as JobOrder), id: d.id };
        const derivedStatus = getDerivedJobStatus(job);
        
        // [MRP COMMITMENT DROP] Skip details if Prep is finished
        const PREP_FINISHED_STATUSES = ['PRONTO_PROD', 'IN_PRODUZIONE', 'FINE_PRODUZIONE', 'QLTY_PACK', 'CHIUSO'];
        const isPrepFinished = PREP_FINISHED_STATUSES.includes(derivedStatus) || 
                             ['PRONTO', 'PRONTO PROD', 'IN PROD', 'FINE PROD'].includes((job.status || '').toUpperCase());

        (job.billOfMaterials || []).forEach(item => {
            const code = (item.component || '').toLowerCase().trim();
            // FASE 45: Esclusione C.to Lavoro
            const isExternalized = Array.isArray(job.externalizedMaterials) &&
                job.externalizedMaterials.some(m => (m || '').toLowerCase().trim() === code);
            if (isExternalized) return;

            if (code === norm && item.status !== 'withdrawn') {
                // [MRP EXCEPTION: ACTIVE SESSIONS OVERRIDE]
                if (isPrepFinished) {
                    const hasActiveSession = activeSessionsSnap.docs.some(doc => {
                        const s = doc.data();
                        const ids = s.linkedJobOrderIds || [];
                        const pfs = s.linkedJobOrderPFs || [];
                        return ids.includes(job.id) || 
                               (job.ordinePF && (ids.includes(job.ordinePF) || pfs.includes(job.ordinePF))) ||
                               (job.numeroODLInterno && ids.includes(job.numeroODLInterno));
                    });
                    if (!hasActiveSession) return;
                }

                let qty = item.fabbisognoTotale;
                if (qty === undefined || qty === null) {
                    const config = settings.rawMaterialTypes.find(t => t.id === mat.type) || { defaultUnit: mat.unitOfMeasure };
                    const req = calculateBOMRequirement(job.qta, item, mat, config as any);
                    qty = req.totalInBaseUnits;
                }
                details.push({ jobId: job.ordinePF, type: 'PRODUZIONE', quantity: qty, deliveryDate: job.dataConsegnaFinale || 'N/D', client: job.cliente || 'N/D', articleCode: job.details });
            }
        });
    });
    return details.sort((a, b) => (a.deliveryDate || '').localeCompare(b.deliveryDate || ''));
}

export type OrderedDetail = {
  id: string;
  orderNumber: string;
  orderYear: number;
  orderDate?: string;
  supplierName: string;
  quantity: number;
  receivedQuantity: number;
  expectedDeliveryDate: string;
  status: string;
  unit: string;
};

export async function getMaterialOrderedDetails(materialCode: string): Promise<OrderedDetail[]> {
    await ensureAdmin();
    const snap = await adminDb.collection("purchaseOrders").where("materialCode", "==", materialCode).where("status", "in", ["pending", "partially_received"]).get();
    return snap.docs.map(doc => {
        const data = doc.data() as PurchaseOrder;
        const rawExp = data.expectedDeliveryDate as any;
        const expectedDeliveryDate = typeof rawExp?.toDate === 'function' ? rawExp.toDate().toISOString() : String(rawExp || '');
        return {
            id: doc.id,
            orderNumber: data.orderNumber,
            orderYear: resolvePurchaseOrderYear(data),
            orderDate: resolvePurchaseOrderDate(data),
            supplierName: data.supplierName || 'N/D',
            quantity: data.quantity,
            receivedQuantity: data.receivedQuantity || 0,
            expectedDeliveryDate,
            status: data.status,
            unit: data.unitOfMeasure
        };
    }).sort((a, b) => a.expectedDeliveryDate.localeCompare(b.expectedDeliveryDate));
}

export async function searchMaterialsAndGetStatus(
    searchTerm?: string,
    lastCode?: string,
    typeFilter?: string
) {
    await ensureAdmin();
    const materialsCol = adminDb.collection("rawMaterials");
    const lowerSearch = (searchTerm || '').toLowerCase().trim();
    const cleanTypeFilter = (typeFilter || '').trim();
    const isFilteringByType = Boolean(cleanTypeFilter && cleanTypeFilter.toUpperCase() !== 'ALL');

    let pagedMaterials: RawMaterial[] = [];
    let hasMore = false;

    if (!isFilteringByType) {
        let mq: admin.firestore.Query = materialsCol;
        if (lowerSearch.length >= 1) {
            mq = mq
                .where("code_normalized", ">=", lowerSearch)
                .where("code_normalized", "<=", lowerSearch + '\uf8ff')
                .limit(100);
            const snap = await mq.get();
            pagedMaterials = snap.docs.map(docSnap => ({ ...docSnap.data(), id: docSnap.id } as RawMaterial));
            hasMore = false;
        } else {
            mq = mq.orderBy("code_normalized");
            if (lastCode) {
                mq = mq.startAfter(lastCode.toLowerCase().trim());
            }
            mq = mq.limit(50);
            const snap = await mq.get();
            pagedMaterials = snap.docs.map(docSnap => ({ ...docSnap.data(), id: docSnap.id } as RawMaterial));
            hasMore = pagedMaterials.length >= 50;
        }
    } else {
        const settings = await getGlobalSettings();
        const targetCfg = findMaterialTypeConfig(cleanTypeFilter, settings);
        const targetId = (targetCfg?.id || cleanTypeFilter).trim().toUpperCase();
        const typeVariants = Array.from(
            new Set(
                [
                    cleanTypeFilter,
                    targetId,
                    targetId.toLowerCase(),
                    targetCfg?.id,
                    targetCfg?.label,
                    targetCfg?.label?.toUpperCase(),
                    targetCfg?.label?.toLowerCase(),
                ].filter((v): v is string => Boolean(v && v.trim()))
            )
        ).slice(0, 10);

        // Query mirata con solo indice singolo su `type` (nessun orderBy composto su Firestore)
        const typeSnap = await materialsCol.where("type", "in", typeVariants).get();

        let filtered = typeSnap.docs
            .map(docSnap => ({ ...docSnap.data(), id: docSnap.id } as RawMaterial))
            .filter(mat => {
                const matCfg = findMaterialTypeConfig(mat.type, settings);
                const resolvedId = (matCfg?.id || mat.type || '').trim().toUpperCase();
                return resolvedId === targetId;
            })
            .sort((a, b) => {
                const ca = (a.code_normalized || a.code || '').toLowerCase();
                const cb = (b.code_normalized || b.code || '').toLowerCase();
                return ca.localeCompare(cb);
            });

        if (lowerSearch.length >= 1) {
            filtered = filtered.filter(mat => {
                const codeNorm = (mat.code_normalized || mat.code || '').toLowerCase();
                const descNorm = (mat.description || '').toLowerCase();
                return codeNorm.includes(lowerSearch) || descNorm.includes(lowerSearch);
            });
            pagedMaterials = filtered.slice(0, 100);
            hasMore = false;
        } else {
            if (lastCode) {
                const cursor = lastCode.toLowerCase().trim();
                filtered = filtered.filter(mat => (mat.code_normalized || (mat.code || '').toLowerCase().trim()) > cursor);
            }
            const pageSize = 50;
            pagedMaterials = filtered.slice(0, pageSize);
            hasMore = filtered.length > pageSize;
        }
    }

    const metrics = await calculateLiveAggregatedMetrics(pagedMaterials);
    const status: MaterialStatus[] = metrics.map(m => ({
        id: m.id,
        code: m.code,
        description: m.description,
        stock: m.stock,
        impegnato: m.impegnato,
        disponibile: m.disponibile,
        ordinato: m.ordinato,
        unitOfMeasure: m.unitOfMeasure,
    }));

    return JSON.parse(JSON.stringify({ materials: pagedMaterials, status, hasMore }));
}

export async function getScrapsForMaterial(id: string): Promise<ScrapRecord[]> {
    await ensureAdmin();
    const snap = await adminDb.collection("scrapRecords").where("materialId", "==", id).orderBy("declaredAt", "desc").get();
    return snap.docs.map(doc => ({ ...doc.data(), id: doc.id, declaredAt: (doc.data().declaredAt as admin.firestore.Timestamp).toDate().toISOString() } as ScrapRecord));
}

export async function deleteSingleWithdrawalAndRestoreStock(withdrawalId: string): Promise<{ success: boolean; message: string }> {
    const ref = adminDb.collection("materialWithdrawals").doc(withdrawalId);
    try {
        const adminOp = await ensureAdmin();
        const globalSettings = await getGlobalSettings();
        let outcomeMsg = 'Scarico eliminato e stock ripristinato.';

        await adminDb.runTransaction(async (t) => {
            const wSnap = await t.get(ref);
            if (!wSnap.exists) throw new Error("Movimento non trovato.");
            const w = { ...(wSnap.data() as MaterialWithdrawal), id: wSnap.id };

            const mRef = adminDb.collection("rawMaterials").doc(w.materialId);
            const sessionRef = w.sessionId
                ? adminDb.collection("materialSessions").doc(String(w.sessionId))
                : null;

            const [mSnap, withdrawalsSnap, sessionSnap] = await Promise.all([
                t.get(mRef),
                t.get(adminDb.collection("materialWithdrawals").where("materialId", "==", w.materialId)),
                sessionRef ? t.get(sessionRef) : Promise.resolve(null),
            ]);

            const sessionStatus = sessionSnap?.exists ? String(sessionSnap.data()?.status || '') : null;
            const guard = validateDeleteWithdrawalGuard({
                withdrawal: w,
                sessionStatus,
            });
            if (!guard.ok) {
                throw new Error(guard.error);
            }

            const allWithdrawals = withdrawalsSnap.docs.map((d) => ({ ...d.data(), id: d.id } as MaterialWithdrawal));
            const updatedWithdrawals =
                guard.mode === 'soft_cancel'
                    ? allWithdrawals.map((item) =>
                          item.id === wSnap.id ? { ...item, status: 'cancelled' as const } : item
                      )
                    : allWithdrawals.filter((item) => item.id !== wSnap.id);

            if (mSnap.exists) {
                const m = { ...mSnap.data(), id: mSnap.id } as RawMaterial;
                await recalculateMaterialStock(w.materialId, t, {
                    material: {
                        ...m,
                        batches: stripDerivedBatchFields(m.batches),
                    },
                    withdrawals: updatedWithdrawals,
                    globalSettings,
                });
            }

            if (guard.mode === 'soft_cancel') {
                t.update(ref, {
                    status: 'cancelled',
                    cancelledAt: admin.firestore.FieldValue.serverTimestamp(),
                    cancelledBy: adminOp.nome || adminOp.email || adminOp.id,
                    cancelledReason: 'Storno amministrativo da Gestione Lotti / Magazzino',
                });
                outcomeMsg = 'Prelievo stornato (annullato nello storico) e stock ripristinato.';
            } else {
                t.delete(ref);
            }
        });

        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion('stock', 'raw-material-management:deleteSingleWithdrawalAndRestoreStock');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        revalidatePath('/admin/reports');
        return { success: true, message: outcomeMsg };
    } catch (e: any) {
        return { success: false, message: e?.message || "Errore durante lo storno dello scarico." };
    }
}

export async function getMaterialsByCodes(codes: string[]): Promise<RawMaterial[]> {
    await ensureAdmin();
    const validCodes = codes.filter(c => c && typeof c === 'string').map(c => c.trim());
    return fetchInChunks<RawMaterial>(adminDb.collection("rawMaterials"), "code", validCodes);
}

export async function adjustRawMaterialStock(materialId: string, newStockUnits: number) {
    const materialRef = adminDb.collection("rawMaterials").doc(materialId);
    
    try {
        await ensureAdmin();
        const stockCheck = parseStrictFiniteNumber(newStockUnits, { fieldName: 'nuova giacenza', allowZero: true });
        if (!stockCheck.ok) {
            return { success: false, message: stockCheck.error };
        }
        const targetUnits = stockCheck.value;
        const globalSettings = await getGlobalSettings();

        await adminDb.runTransaction(async (transaction) => {
            // FASE 1: SOLO LETTURE
            const [mSnap, wSnap] = await Promise.all([
                transaction.get(materialRef),
                transaction.get(adminDb.collection('materialWithdrawals').where('materialId', '==', materialId))
            ]);

            if (!mSnap.exists) throw new Error("Materiale non trovato.");
            const material = { ...mSnap.data(), id: mSnap.id } as RawMaterial;
            const withdrawals = wSnap.docs.map(d => ({ ...d.data(), id: d.id } as MaterialWithdrawal));

            // LOGICA DI CALCOLO IN MEMORIA (SSoT con globalSettings)
            const hydrated = hydrateMaterialWithWithdrawals(material, withdrawals, globalSettings);
            const currentUnits = hydrated.currentStockUnits;
            const delta = targetUnits - currentUnits;

            if (Math.abs(delta) < 0.001) return; // No significant change

            const strictFactor = resolveStrictWeightFactor(material, globalSettings);
            const computeWeight = (units: number) =>
                material.unitOfMeasure === 'kg'
                    ? Number(units.toFixed(3))
                    : strictFactor > 0
                        ? Number((units * strictFactor).toFixed(3))
                        : 0;
            const now = admin.firestore.Timestamp.now();

            const newWithdrawalDocs: any[] = [];
            let updatedBatches = stripDerivedBatchFields(material.batches);

            if (delta < 0) {
                // --- DECREASE: FIFO ---
                let remainingToSubtract = Math.abs(delta);
                const sortedBatches = (hydrated.batches || [])
                    .filter(b => (b.currentQuantity || 0) > 0.001)
                    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

                for (const b of sortedBatches) {
                    if (remainingToSubtract <= 0.001) break;
                    const available = b.currentQuantity || 0;
                    const toSubtract = Math.min(available, remainingToSubtract);
                    
                    newWithdrawalDocs.push({
                        materialId,
                        materialCode: material.code,
                        consumedUnits: Number(toSubtract.toFixed(3)),
                        consumedWeight: computeWeight(toSubtract),
                        withdrawalDate: now,
                        lotto: b.lotto || null,
                        source: 'adjustment',
                        notes: 'Rettifica manuale stock (Diminuzione)',
                        status: 'completed'
                    });
                    remainingToSubtract -= toSubtract;
                }
            } else {
                // --- INCREASE: CAPPED LIFO ---
                let remainingToAdd = delta;
                const sortedBatches = (hydrated.batches || [])
                    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

                for (const b of sortedBatches) {
                    if (remainingToAdd <= 0.001) break;
                    const room = Math.max(0, (b.netQuantity || 0) - (b.currentQuantity || 0));
                    const toAdd = Math.min(room, remainingToAdd);
                    
                    if (toAdd > 0.001) {
                        newWithdrawalDocs.push({
                            materialId,
                            materialCode: material.code,
                            consumedUnits: Number((-toAdd).toFixed(3)), // Negative = Restore
                            consumedWeight: computeWeight(-toAdd),
                            withdrawalDate: now,
                            lotto: b.lotto || null,
                            source: 'adjustment',
                            notes: 'Rettifica manuale stock (Aumento)',
                            status: 'completed'
                        });
                        remainingToAdd -= toAdd;
                    }
                }

                // --- FALLBACK: Append new adjustment batch if excess remains ---
                if (remainingToAdd > 0.001) {
                    updatedBatches.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
                    const targetLotto = updatedBatches[0]?.lotto || 'INIZIALE';
                    const newBatch: RawMaterialBatch = {
                        id: `batch-adj-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
                        date: new Date().toISOString(),
                        ddt: 'RETTIFICA-STOCK',
                        type: 'RETTIFICA',
                        isReturn: updatedBatches.length > 0,
                        netQuantity: Number(remainingToAdd.toFixed(3)),
                        grossWeight: computeWeight(remainingToAdd),
                        tareWeight: 0,
                        lotto: targetLotto,
                        isExhausted: false,
                    };
                    updatedBatches = [...updatedBatches, newBatch];
                }
            }

            // FASE 2: SOLO SCRITTURE
            for (const docData of newWithdrawalDocs) {
                const wRef = adminDb.collection('materialWithdrawals').doc();
                transaction.set(wRef, docData);
            }

            // Singola scrittura atomica su rawMaterials via recalculateMaterialStock (con globalSettings + updatedAt)
            const finalWithdrawals = [...withdrawals, ...newWithdrawalDocs];
            const finalMaterial = { ...material, batches: updatedBatches };
            await recalculateMaterialStock(materialId, transaction, {
                material: finalMaterial,
                withdrawals: finalWithdrawals as MaterialWithdrawal[],
                globalSettings,
            });
        });

        invalidateAllWarehouseMetricCaches();
        await bumpMrpSyncVersion('stock', 'raw-material-management:adjustRawMaterialStock');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        return { success: true, message: 'Stock rettificato con logica Capped FIFO/LIFO.' };
    } catch (e) {
        console.error("Error in adjustRawMaterialStock:", e);
        return { success: false, message: e instanceof Error ? e.message : "Errore durante la rettifica." };
    }
}



export type ReorderAlert = {
    materialId: string;
    code: string;
    description: string;
    currentStock: number;
    impegnato: number;
    ordinato: number;
    projectedStock: number;
    minStockLevel: number;
    reorderLot: number;
    dateOfNeed: string;
    deadlineDate: string;
    suggestedQuantity: number;
    unitOfMeasure: string;
};

export async function getReorderAlerts(options?: { bypassCache?: boolean }): Promise<ReorderAlert[]> {
    await ensureAdmin();
    if (options?.bypassCache) {
        invalidateReorderAlertsCache();
    }

    return getOrLoadServerCache(
        SERVER_CACHE_KEYS.REORDER_ALERTS,
        REORDER_ALERTS_CACHE_TTL_MS,
        async () => {
            // Query mirata su indice singolo automatico (`minStockLevel > 0`, zero indici compositi, zero full-scan)
            const materialsSnap = await adminDb
                .collection("rawMaterials")
                .where("minStockLevel", ">", 0)
                .get();
            const materialsWithThreshold = materialsSnap.docs
                .map(d => ({ ...d.data(), id: d.id } as RawMaterial))
                .filter(m => typeof m.minStockLevel === 'number' && m.minStockLevel > 0);
            if (materialsWithThreshold.length === 0) return [];

            // FASE 65 - PUNTO 1: Unificazione del Motore di Calcolo (utilizza la stessa aggregazione live)
            const metrics = await calculateLiveAggregatedMetrics(materialsWithThreshold);

            const { subtractWorkingMinutes } = await import('@/lib/calendar-utils');
            const alerts: ReorderAlert[] = [];

            for (const m of metrics) {
                const threshold = m.minStockLevel || 0;
                if (threshold <= 0) continue;

                const stock = m.stock;
                const impegnato = m.impegnato;
                const ordinato = m.ordinato;

                // FASE 65 - PUNTO 2: Correzione Formula "Proiezione Sottoscorta" (Saldo Futuro)
                // Formula tassativa: Proiezione = Stock - Impegnato + Ordinato
                const projectedStock = Number((stock - impegnato + ordinato).toFixed(3));

                // FASE 65 - PUNTO 3: Genera alert SOLO SE Proiezione < Soglia Sottoscorta
                if (projectedStock < threshold) {
                    // Formula tassativa: Quantità Suggerita = Soglia Sottoscorta - Proiezione (>= 0)
                    const suggestedQuantity = Math.max(0, Number((threshold - projectedStock).toFixed(3)));

                    // Data Necessità e Data Limite Ordine
                    const dateOfNeedDate = m.earliestNeedDate ? new Date(m.earliestNeedDate) : new Date();
                    const leadTimeMins = (m.leadTimeDays || 0) * 8 * 60; // 8h lavorative / giorno
                    const deadline = subtractWorkingMinutes(dateOfNeedDate, leadTimeMins);

                    alerts.push({
                        materialId: m.id,
                        code: m.code,
                        description: m.description,
                        currentStock: stock,
                        impegnato: impegnato,
                        ordinato: ordinato,
                        projectedStock: projectedStock,
                        minStockLevel: threshold,
                        reorderLot: m.reorderLot || 0,
                        dateOfNeed: dateOfNeedDate.toISOString(),
                        deadlineDate: deadline.toISOString(),
                        suggestedQuantity: suggestedQuantity,
                        unitOfMeasure: m.unitOfMeasure,
                    });
                }
            }

            return alerts.sort((a, b) => new Date(a.deadlineDate).getTime() - new Date(b.deadlineDate).getTime());
        }
    );
}
