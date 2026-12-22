
'use server';

import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import type { RawMaterial, RawMaterialBatch, NonConformityReport, Packaging, PurchaseOrder, MaterialWithdrawal } from '@/types';
import * as z from 'zod';
import { revalidatePath } from 'next/cache';
import { recalculateMaterialStock } from '@/lib/stock-sync';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import { evaluateBatchLoadIdempotency } from '@/lib/batch-idempotency-utils';
import { requireAuthenticatedOperator, requireMaterialLoadingOperator } from '@/lib/server-auth';

const batchFormSchema = z.object({
    materialId: z.string().min(1, "ID Materiale mancante."),
    lotto: z.string().min(1, "Il lotto è obbligatorio."),
    date: z.string().refine((val) => !isNaN(Date.parse(val)), { message: "Data non valida" }),
    ddt: z.string().optional(),
    quantity: z.coerce.number().positive("La quantità deve essere un numero positivo."),
    unit: z.enum(['n', 'kg', 'mt']),
    packagingId: z.string().optional(),
    purchaseOrderId: z.string().optional(),
    tareWeight: z.coerce.number().optional(),
    tareName: z.string().optional(),
    grossWeight: z.coerce.number().optional(),
    idempotencyKey: z.string().optional(),
    allowDuplicateOverride: z.preprocess((v) => v === true || v === 'true', z.boolean()).optional(),
});

function convertTimestampsToDates(obj: any): any {
    if (obj === null || typeof obj !== 'object') return obj;
    if (obj.toDate && typeof obj.toDate === 'function') return obj.toDate();
    if (Array.isArray(obj)) return obj.map(item => convertTimestampsToDates(item));
    const newObj: { [key: string]: any } = {};
    for (const key in obj) { newObj[key] = convertTimestampsToDates(obj[key]); }
    return newObj;
}

/**
 * Fetches open purchase orders for a specific material code.
 */
export async function getOpenPurchaseOrdersForMaterial(materialCode: string): Promise<PurchaseOrder[]> {
    await requireAuthenticatedOperator();
    const snapshot = await adminDb.collection("purchaseOrders").where("materialCode", "==", materialCode).get();
    const orders = snapshot.docs.map(doc => convertTimestampsToDates({ id: doc.id, ...doc.data() }) as PurchaseOrder);

    return orders
        .filter(o => o.status === 'pending' || o.status === 'partially_received')
        .sort((a, b) => {
            const valA = a.expectedDeliveryDate as any;
            const valB = b.expectedDeliveryDate as any;
            const dateA = valA instanceof Date ? valA.toISOString() : String(valA || "");
            const dateB = valB instanceof Date ? valB.toISOString() : String(valB || "");
            return dateA.localeCompare(dateB);
        });
}




export async function addBatchToRawMaterial(formData: FormData): Promise<{
    success: boolean;
    message: string;
    alreadyProcessed?: boolean;
    duplicateBlocked?: boolean;
    updatedMaterial?: RawMaterial;
    errors?: any;
}> {
    try {
        await requireMaterialLoadingOperator();
    } catch (authErr: any) {
        return { success: false, message: authErr?.message || 'Accesso negato.' };
    }
    const rawData = Object.fromEntries(formData.entries());
    const validatedFields = batchFormSchema.safeParse(rawData);

    if (!validatedFields.success) {
        return { success: false, message: 'Dati del lotto non validi.', errors: validatedFields.error.flatten().fieldErrors };
    }

    const {
        materialId,
        date,
        ddt,
        quantity,
        lotto,
        packagingId,
        unit,
        purchaseOrderId,
        tareWeight: formTare,
        tareName,
        grossWeight: formGross,
        idempotencyKey,
        allowDuplicateOverride,
    } = validatedFields.data;
    const cleanIdempotencyKey = String(idempotencyKey || '').trim() || undefined;
    const materialRef = adminDb.collection("rawMaterials").doc(materialId);

    try {
        type TxOutcome =
            | { status: 'already_processed'; material: RawMaterial }
            | { status: 'recent_duplicate'; message: string }
            | { status: 'created'; material: RawMaterial };

        const txResult: TxOutcome = await adminDb.runTransaction(async (transaction) => {
            const [docSnap, withdrawalsSnap] = await Promise.all([
                transaction.get(materialRef),
                transaction.get(adminDb.collection("materialWithdrawals").where("materialId", "==", materialId))
            ]);
            if (!docSnap.exists) throw new Error('Materia prima non trovata.');

            const material = { ...(docSnap.data() as RawMaterial), id: docSnap.id };
            const withdrawals = withdrawalsSnap.docs.map(d => ({ ...(d.data() as any), id: d.id } as MaterialWithdrawal));
            const existingBatches = material.batches || [];

            const { getGlobalSettings } = await import('@/lib/settings-actions');
            const { calculateInventoryMovement } = await import('@/lib/inventory-utils');

            const globalSettings = await getGlobalSettings();
            const config = globalSettings.rawMaterialTypes.find(t => t.id === material.type) || {
                id: material.type,
                label: material.type,
                defaultUnit: material.unitOfMeasure,
                hasConversion: false
            } as any;

            const { unitsToChange: unitsToAdd, weightToChange: netWeightKg } = calculateInventoryMovement(
                material,
                config,
                quantity,
                unit as any,
                true // isAddition
            );

            const nowMs = Date.now();
            const idempotencyDecision = evaluateBatchLoadIdempotency({
                batches: existingBatches,
                idempotencyKey: cleanIdempotencyKey,
                lotto,
                netQuantity: Number(unitsToAdd.toFixed(3)),
                purchaseOrderId,
                ddt,
                nowMs,
                allowDuplicateOverride: Boolean(allowDuplicateOverride),
            });

            if (idempotencyDecision.status === 'already_processed') {
                return { status: 'already_processed', material };
            }
            if (idempotencyDecision.status === 'recent_duplicate') {
                return { status: 'recent_duplicate', message: idempotencyDecision.message };
            }

            let tareWeight = 0;
            let validPackagingId: string | undefined = undefined;

            if (packagingId && packagingId !== 'none') {
                const packagingRef = adminDb.collection('packaging').doc(packagingId);
                const packagingSnap = await transaction.get(packagingRef);
                if (packagingSnap.exists) {
                    tareWeight = (packagingSnap.data() as any).weightKg || 0;
                    validPackagingId = packagingId;
                }
            }

            if (purchaseOrderId) {
                const poRef = adminDb.collection("purchaseOrders").doc(purchaseOrderId);
                const poSnap = await transaction.get(poRef);
                if (poSnap.exists) {
                    const poData = poSnap.data() as PurchaseOrder;
                    const newReceivedTotal = Number(((poData.receivedQuantity || 0) + unitsToAdd).toFixed(3));
                    const isFullyReceived = newReceivedTotal >= poData.quantity - 0.001;
                    transaction.update(poRef, {
                        receivedQuantity: newReceivedTotal,
                        status: isFullyReceived ? 'received' : 'partially_received'
                    });
                }
            }

            const newStockUnits = Number(((material.currentStockUnits || 0) + unitsToAdd).toFixed(3));
            const newWeightKg = Number(((material.currentWeightKg || 0) + netWeightKg).toFixed(3));

            const isExistingLot = lotto ? existingBatches.some((b: any) => (b.lotto || '').trim().toUpperCase() === lotto.trim().toUpperCase()) : false;
            let updatedBatches = [...existingBatches];

            // FASE 64: Ledger Transazionale (Append-only).
            // Anche se il lotto è già presente a magazzino, genera un nuovo evento di carico con il proprio DDT, data e tara.
            const newBatch: any = {
                id: `batch-load-${nowMs}-${Math.random().toString(36).substring(2, 7)}`,
                date: new Date(date).toISOString(),
                createdAt: new Date(nowMs).toISOString(),
                ddt: ddt || (isExistingLot ? 'CARICO_RIENTRO' : 'CARICO_RAPIDO'),
                netQuantity: Number(unitsToAdd.toFixed(3)),
                tareWeight: Number((formTare ?? tareWeight).toFixed(3)),
                grossWeight: Number((formGross ?? (netWeightKg + tareWeight)).toFixed(3)),
                tareName: tareName || 'Nessuna Tara',
                lotto: lotto || null,
                isReturn: isExistingLot,
                type: isExistingLot ? 'CARICO_RIENTRO' : 'CARICO',
                isExhausted: false
            };

            if (purchaseOrderId) newBatch.purchaseOrderId = purchaseOrderId;
            if (validPackagingId) newBatch.packagingId = validPackagingId;
            if (cleanIdempotencyKey) newBatch.idempotencyKey = cleanIdempotencyKey;

            updatedBatches.push(newBatch);

            // FASE 89: Ricalcolo SSoT giacenze e riallineamento isExhausted su tutti i sub-batch del materiale
            const syncUpdate = await recalculateMaterialStock(materialId, transaction, {
                material: { ...material, batches: updatedBatches },
                withdrawals,
            });

            const finalBatches = syncUpdate?.batches || updatedBatches;
            const finalStockUnits = syncUpdate?.currentStockUnits ?? newStockUnits;
            const finalWeightKg = syncUpdate?.currentWeightKg ?? newWeightKg;

            return {
                status: 'created',
                material: {
                    ...material,
                    batches: finalBatches,
                    stock: finalStockUnits,
                    currentStockUnits: finalStockUnits,
                    currentWeightKg: finalWeightKg,
                },
            };
        });

        if (txResult.status === 'already_processed') {
            return {
                success: true,
                alreadyProcessed: true,
                message: 'Carico già registrato — duplicato evitato.',
                updatedMaterial: txResult.material,
            };
        }

        if (txResult.status === 'recent_duplicate') {
            return {
                success: false,
                duplicateBlocked: true,
                message: txResult.message,
            };
        }

        await bumpMrpSyncVersion(purchaseOrderId ? ['stock', 'po'] : 'stock', 'material-loading:addBatchToRawMaterial');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        revalidatePath('/admin/purchase-orders');
        revalidatePath('/scan-job');
        revalidatePath('/manual-withdrawal');
        return { success: true, message: 'Lotto aggiunto con successo.', updatedMaterial: txResult.material };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "Errore sconosciuto." };
    }
}

const ncReportSchema = z.object({
    materialId: z.string().min(1),
    materialCode: z.string().min(1),
    lotto: z.string().min(1),
    quantity: z.coerce.number().positive("La quantità è obbligatoria."),
    reason: z.string().min(1, "Il motivo è obbligatorio."),
    notes: z.string().optional(),
    operatorId: z.string().min(1),
    operatorName: z.string().min(1),
    purchaseOrderId: z.string().optional(),
    purchaseOrderNumber: z.string().optional(),
    supplierName: z.string().optional(),
});

export async function reportNonConformity(data: z.infer<typeof ncReportSchema>): Promise<{ success: boolean; message: string; }> {
    let verifiedOp;
    try {
        verifiedOp = await requireMaterialLoadingOperator();
    } catch (authErr: any) {
        return { success: false, message: authErr?.message || 'Accesso negato.' };
    }
    const validated = ncReportSchema.safeParse(data);
    if (!validated.success) return { success: false, message: 'Dati non validi.' };

    try {
        const d = validated.data;
        const reportData: Omit<NonConformityReport, 'id'> = {
            materialId: d.materialId,
            materialCode: d.materialCode,
            lotto: d.lotto,
            quantity: d.quantity,
            reason: d.reason,
            operatorId: verifiedOp.id,
            operatorName: verifiedOp.nome || d.operatorName,
            reportDate: new Date().toISOString(),
            status: 'pending',
            ...(d.notes && d.notes.trim() ? { notes: d.notes.trim() } : {}),
            ...(d.purchaseOrderId && d.purchaseOrderId.trim() ? { purchaseOrderId: d.purchaseOrderId.trim() } : {}),
            ...(d.purchaseOrderNumber && d.purchaseOrderNumber.trim() ? { purchaseOrderNumber: d.purchaseOrderNumber.trim() } : {}),
            ...(d.supplierName && d.supplierName.trim() ? { supplierName: d.supplierName.trim() } : {}),
        };
        await adminDb.collection("nonConformityReports").add(reportData);
        revalidatePath('/admin/non-conformity-reports');
        return { success: true, message: 'Segnalazione inviata.' };
    } catch (error) {
        return { success: false, message: "Errore durante il salvataggio." };
    }
}

export async function getPackagingItems(): Promise<Packaging[]> {
    await requireAuthenticatedOperator();
    const snap = await adminDb.collection('packaging').orderBy("name").get();
    return snap.docs.map(doc => ({ ...doc.data(), id: doc.id } as Packaging));
}
