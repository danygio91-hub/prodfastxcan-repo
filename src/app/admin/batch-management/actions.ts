
'use server';

import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { revalidatePath } from 'next/cache';
import type { InventoryRecord, RawMaterial, RawMaterialBatch, MaterialWithdrawal } from '@/types';
import { hydrateMaterialWithWithdrawals, stripDerivedBatchFields } from '@/lib/stock-logic';
import { ensureAdmin, requireAuthenticatedOperator } from '@/lib/server-auth';
import { getGlobalSettings } from '@/lib/settings-actions';
import { resolveWithdrawalBaseUnits } from '@/lib/material-history-utils';
import { normBatchLot } from '@/lib/batch-mutation-guards';
import { shouldIncludeInventoryFallbackMaterial } from '@/lib/batch-search-utils';
import { findMaterialTypeConfig, type GlobalSettings } from '@/lib/settings-types';
import { applyLotNoteToMap, getLotNoteFromMap, sanitizeLotNote } from '@/lib/lot-notes-utils';

export type EnrichedBatch = RawMaterialBatch & {
    materialId: string;
};

export type LotInfo = {
    lotto: string;
    totalLoaded: number;
    totalWithdrawn: number;
    available: number;
    batches: EnrichedBatch[]; // The individual loads for this lot
    firstLoadDate: string;
    lotNote?: string;
};

export type GroupedBatches = {
    materialId: string;
    materialCode: string;
    materialDescription: string;
    materialType?: string;
    unitOfMeasure: string; // 'n' | 'mt' | 'kg' (configurable)
    conversionFactor?: number;
    rapportoKgMt?: number;
    currentStockUnits: number;
    currentWeightKg: number;
    lots: LotInfo[];
};


export async function getAllGroupedBatches(
    searchTerm?: string,
    typeFilter?: string
): Promise<GroupedBatches[]> {
    await ensureAdmin();
    const materialsCol = adminDb.collection('rawMaterials');
    const searchTermLower = (searchTerm || '').toLowerCase().trim();
    const cleanTypeFilter = (typeFilter || '').trim();
    const isFilteringByType = Boolean(cleanTypeFilter && cleanTypeFilter.toUpperCase() !== 'ALL');

    // If neither type filter nor >=2 char search is active, return empty array to save reads
    if (!isFilteringByType && searchTerm === undefined) {
        return [];
    }
    if (!isFilteringByType && searchTermLower.length < 1) {
        return [];
    }

    const globalSettings = await getGlobalSettings();
    let materials: RawMaterial[] = [];

    if (isFilteringByType) {
        const targetCfg = findMaterialTypeConfig(cleanTypeFilter, globalSettings);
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

        const typeSnap = await materialsCol.where('type', 'in', typeVariants).get();
        let filtered = typeSnap.docs
            .map(doc => ({ id: doc.id, ...doc.data() } as RawMaterial))
            .filter(mat => {
                const matCfg = findMaterialTypeConfig(mat.type, globalSettings);
                const resolvedId = (matCfg?.id || mat.type || '').trim().toUpperCase();
                return resolvedId === targetId;
            });

        if (searchTermLower.length >= 1) {
            const searchTermUpper = searchTerm!.trim().toUpperCase();
            filtered = filtered.filter(mat => {
                const codeNorm = (mat.code_normalized || mat.code || '').toLowerCase();
                const descNorm = (mat.description || '').toLowerCase();
                const hasLotMatch = Array.isArray((mat as any).lotCodesNormalized)
                    ? (mat as any).lotCodesNormalized.some((l: string) => l.includes(searchTermUpper))
                    : (mat.batches || []).some(b => String(b.lotto || '').toUpperCase().includes(searchTermUpper));
                return codeNorm.includes(searchTermLower) || descNorm.includes(searchTermLower) || hasLotMatch;
            });
        }

        filtered.sort((a, b) => (a.code_normalized || a.code || '').localeCompare(b.code_normalized || b.code || ''));
        materials = filtered.slice(0, 50);
    } else if (searchTermLower) {
        // Query 1: Find by material code (limit 20)
        const materialsQuery = materialsCol
            .where('code_normalized', '>=', searchTermLower)
            .where('code_normalized', '<=', searchTermLower + '\uf8ff')
            .limit(20)
            .get();

        // Query 2: Find by lot number using inventoryRecords which has lotto as a root field (limit 20)
        // Since searchTerm might be uppercase lot, let's just search case sensitive or assume lotto is stored exactly.
        // Actually, user types searchTerm which might be lowercase, but lots might be uppercase.
        // Let's use searchTerm directly for lot since lotto doesn't have a normalized field, but usually they are uppercase.
        // We'll search by the exact searchTerm but we can try upper and lower?
        // Let's just search by searchTerm upper for lotto as standard.
        const searchTermUpper = searchTerm!.trim().toUpperCase();
        // Query 1b: Match esatto per code_normalized / code (garantisce di trovare il materiale esatto anche con >20 prefissi o senza code_normalized)
        const exactNormQuery = materialsCol
            .where('code_normalized', '==', searchTermLower)
            .limit(5)
            .get();
        const exactCodeQuery = materialsCol
            .where('code', '==', searchTermUpper)
            .limit(5)
            .get();

        // Query 2: Ricerca diretta lotti indicizzati su rawMaterials (trova anche lotti mai inventariati)
        const lotArrayQuery = materialsCol
            .where('lotCodesNormalized', 'array-contains', searchTermUpper)
            .limit(20)
            .get();

        // Query 3: Fallback leggero su inventoryRecords per lotti storici su documenti non ancora risalvati
        const lotQuery = adminDb.collection('inventoryRecords')
            .where('lotto', '>=', searchTermUpper)
            .where('lotto', '<=', searchTermUpper + '\uf8ff')
            .limit(20)
            .get();

        const [materialsSnap, exactNormSnap, exactCodeSnap, lotArraySnap, lotSnap] = await Promise.all([
            materialsQuery,
            exactNormQuery,
            exactCodeQuery,
            lotArrayQuery,
            lotQuery,
        ]);
        
        const materialsMap = new Map<string, RawMaterial>();
        [...exactNormSnap.docs, ...exactCodeSnap.docs, ...materialsSnap.docs, ...lotArraySnap.docs].forEach(doc => {
            materialsMap.set(doc.id, { id: doc.id, ...doc.data() } as RawMaterial);
        });

        // Collect materialIds from lot matches that we don't already have
        const missingMaterialIds = new Set<string>();
        lotSnap.docs.forEach(doc => {
            const data = doc.data();
            if (data.materialId && !materialsMap.has(data.materialId)) {
                missingMaterialIds.add(data.materialId);
            }
        });

        // Fetch missing materials found via lot fallback search (Query 3: inventoryRecords)
        // FASE 148-A: includi solo se il materiale contiene realmente il lotto in `batches`
        // oppure se codice/descrizione matcha la ricerca (stop false card "0 Lotti").
        if (missingMaterialIds.size > 0) {
            const missingIdsArray = Array.from(missingMaterialIds);
            for (let i = 0; i < missingIdsArray.length; i += 10) {
                const chunk = missingIdsArray.slice(i, i + 10);
                const extraMaterialsSnap = await materialsCol.where(admin.firestore.FieldPath.documentId(), 'in', chunk).get();
                extraMaterialsSnap.docs.forEach(doc => {
                    const candidate = { id: doc.id, ...doc.data() } as RawMaterial;
                    if (shouldIncludeInventoryFallbackMaterial(candidate, searchTerm!)) {
                        materialsMap.set(doc.id, candidate);
                    }
                });
            }
        }

        materials = Array.from(materialsMap.values());
    } else {
        // Default sort for the main list (should not be reached if length < 2, but just in case)
        const q = materialsCol.orderBy('code_normalized').limit(50);
        const materialsSnapshot = await q.get();
        materials = materialsSnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as RawMaterial));
    }

    if (materials.length === 0) {
        return [];
    }

    const materialIds = materials.map(m => m.id);
    
    // Fetch withdrawals ONLY for the materials we are about to display (in parallel chunks)
    const withdrawalsByMaterial: Record<string, MaterialWithdrawal[]> = {};
    const materialIdChunks: string[][] = [];
    for (let i = 0; i < materialIds.length; i += 30) {
        materialIdChunks.push(materialIds.slice(i, i + 30));
    }
    const withdrawalSnapshots = await Promise.all(
        materialIdChunks.map(chunk =>
            adminDb.collection("materialWithdrawals").where("materialId", "in", chunk).get()
        )
    );
    withdrawalSnapshots.forEach(wSnap => {
        wSnap.forEach(d => {
            const w = { id: d.id, ...convertTimestampsToDates(d.data()) } as MaterialWithdrawal;
            if (!withdrawalsByMaterial[w.materialId]) withdrawalsByMaterial[w.materialId] = [];
            withdrawalsByMaterial[w.materialId].push(w);
        });
    });

    const allGroupedBatches: GroupedBatches[] = [];

    materials.forEach(rawMaterial => {
        const materialWithdrawals = withdrawalsByMaterial[rawMaterial.id] || [];
        
        // Hydrate the material with live residual quantities (SSoT Logic)
        const material = hydrateMaterialWithWithdrawals(rawMaterial, materialWithdrawals, globalSettings);

        const normLot = (l?: string | null) => (l || 'SENZA_LOTTO').trim().toUpperCase();

        const withdrawalsByLotto = materialWithdrawals.reduce((acc, w) => {
            if (w.status === 'cancelled') return acc;
            const l = normLot(w.lotto);
            const { baseUnits } = resolveWithdrawalBaseUnits(w, rawMaterial, globalSettings);
            acc[l] = (acc[l] || 0) + baseUnits;
            return acc;
        }, {} as Record<string, number>);

        const batchesByLotto = (material.batches || []).reduce((acc, batch) => {
            const lottoKey = normLot(batch.lotto);
            if (!acc[lottoKey]) acc[lottoKey] = [];
            acc[lottoKey].push({ ...batch, materialId: material.id });
            return acc;
        }, {} as Record<string, EnrichedBatch[]>);

        const lots: LotInfo[] = Object.entries(batchesByLotto).map(([lottoNormKey, batchesInLot]) => {
            // Nome lotto originale visualizzabile (prendi dal primo batch che ha lotto definito)
            const displayLotto = batchesInLot.find(b => b.lotto)?.lotto || (lottoNormKey === 'SENZA_LOTTO' ? 'SENZA_LOTTO' : lottoNormKey);

            // Somma pura di TUTTI i carichi/rientri appartenenti a questo lotto (Ledger SSoT)
            const initialLoadForLot = batchesInLot.reduce((sum, b) => sum + (b.netQuantity || 0), 0);
            
            const totalWithdrawn = withdrawalsByLotto[lottoNormKey] || 0;
            // Saldo reale: somma carichi - somma prelievi
            const available = Number((initialLoadForLot - totalWithdrawn).toFixed(3));
            
            const firstLoadDate = batchesInLot.sort((a,b) => new Date(a.date).getTime() - new Date(b.date).getTime())[0]?.date;
            const lotNote = getLotNoteFromMap(rawMaterial.lotNotes, displayLotto);

            return {
                lotto: displayLotto,
                totalLoaded: Number(initialLoadForLot.toFixed(3)),
                totalWithdrawn: Number(totalWithdrawn.toFixed(3)),
                available,
                batches: batchesInLot,
                firstLoadDate,
                ...(lotNote ? { lotNote } : {}),
            };
        });
        
        allGroupedBatches.push({
            materialId: material.id,
            materialCode: material.code,
            materialDescription: material.description,
            materialType: material.type,
            unitOfMeasure: material.unitOfMeasure,
            conversionFactor: material.conversionFactor || undefined,
            rapportoKgMt: material.rapportoKgMt || undefined,
            currentStockUnits: material.currentStockUnits,
            currentWeightKg: material.currentWeightKg,
            lots: lots.sort((a, b) => new Date(b.firstLoadDate).getTime() - new Date(a.firstLoadDate).getTime()),
        });
    });

    allGroupedBatches.sort((a, b) => a.materialCode.localeCompare(b.materialCode));

    return JSON.parse(JSON.stringify(allGroupedBatches));
}

/**
 * FASE 153: Aggiorna esclusivamente `rawMaterials/{materialId}.lotNotes[normalizedLot]`
 * senza toccare batches, stock o currentStockUnits.
 */
export async function updateRawMaterialLotNote(params: {
    materialId: string;
    lotto: string;
    note: string;
}): Promise<{ success: boolean; message: string; savedNote: string }> {
    await ensureAdmin();
    const materialId = String(params.materialId || '').trim();
    const lotto = String(params.lotto || '').trim() || 'SENZA_LOTTO';
    const cleanNote = sanitizeLotNote(params.note);

    if (!materialId) {
        return { success: false, message: 'ID materiale mancante.', savedNote: cleanNote };
    }

    try {
        const materialRef = adminDb.collection('rawMaterials').doc(materialId);
        await adminDb.runTransaction(async (transaction) => {
            const snap = await transaction.get(materialRef);
            if (!snap.exists) {
                throw new Error('Materia prima non trovata.');
            }
            const rawMaterial = snap.data() as RawMaterial;
            const nextLotNotes = applyLotNoteToMap(rawMaterial.lotNotes, lotto, cleanNote);
            transaction.update(materialRef, { lotNotes: nextLotNotes });
        });

        revalidatePath('/admin/batch-management');
        revalidatePath('/admin/inventory-ledger');
        return {
            success: true,
            message: cleanNote ? 'Nota lotto salvata.' : 'Nota lotto rimossa.',
            savedNote: cleanNote,
        };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Errore durante il salvataggio della nota.',
            savedNote: cleanNote,
        };
    }
}


function convertTimestampsToDates(obj: any): any {
    if (obj === null || typeof obj !== 'object') {
        return obj;
    }
    if (obj.toDate && typeof obj.toDate === 'function') {
        return obj.toDate();
    }
    if (Array.isArray(obj)) {
        return obj.map(item => convertTimestampsToDates(item));
    }
    const newObj: { [key: string]: any } = {};
    for (const key in obj) {
        newObj[key] = convertTimestampsToDates(obj[key]);
    }
    return newObj;
}

export type MaterialHistoryPayload = {
  batches: RawMaterialBatch[];
  withdrawals: MaterialWithdrawal[];
  inventoryRecords: InventoryRecord[];
  unitOfMeasure: string;
  materialType?: string;
  conversionFactor?: number | null;
  rapportoKgMt?: number | null;
  globalSettings: GlobalSettings;
};

/**
 * Carica in modo mirato i soli dati del singolo materiale (1 doc rawMaterials + suoi materialWithdrawals + inventoryRecords approvati)
 * evitando la doppia chiamata a getAllGroupedBatches all'apertura dello Storico Lotto.
 */
export async function getMaterialHistoryData(
  materialId: string,
  lotto?: string | null
): Promise<MaterialHistoryPayload | null> {
  await requireAuthenticatedOperator();
  const [matDoc, withdrawalsSnap, invSnap, globalSettings] = await Promise.all([
    adminDb.collection('rawMaterials').doc(materialId).get(),
    adminDb.collection('materialWithdrawals').where('materialId', '==', materialId).get(),
    adminDb.collection('inventoryRecords').where('materialId', '==', materialId).get(),
    getGlobalSettings(),
  ]);

  if (!matDoc.exists) return null;
  const mat = { id: matDoc.id, ...convertTimestampsToDates(matDoc.data()) } as RawMaterial;
  let withdrawals = withdrawalsSnap.docs.map(
    (doc) => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) }) as MaterialWithdrawal
  );
  let inventoryRecords = invSnap.docs
    .map((doc) => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) }) as InventoryRecord)
    .filter((r) => r.status === 'approved');

  if (lotto) {
    const target = normBatchLot(lotto);
    withdrawals = withdrawals.filter((w) => normBatchLot(w.lotto) === target);
    inventoryRecords = inventoryRecords.filter((r) => normBatchLot(r.lotto) === target);
  }

  return JSON.parse(
    JSON.stringify({
      batches: stripDerivedBatchFields(mat.batches || []),
      withdrawals,
      inventoryRecords,
      unitOfMeasure: mat.unitOfMeasure,
      materialType: mat.type,
      conversionFactor: mat.conversionFactor ?? null,
      rapportoKgMt: mat.rapportoKgMt ?? null,
      globalSettings,
    })
  );
}

export async function getMaterialWithdrawalsForMaterial(materialId: string, lotto?: string | null): Promise<MaterialWithdrawal[]> {
  const { getMaterialWithdrawalsForMaterial: canonicalFetch } = await import('../raw-material-management/actions');
  return canonicalFetch(materialId, lotto);
}
