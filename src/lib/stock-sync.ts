import * as admin from 'firebase-admin';
import { adminDb } from './firebase-admin';
import { RawMaterial, MaterialWithdrawal } from '@/types';
import type { GlobalSettings } from './settings-types';
import { hydrateMaterialWithWithdrawals, stripDerivedBatchFields } from './stock-logic';

/**
 * SOURCE OF TRUTH (SSoT) SYNC ENGINE
 * Ricalcola la giacenza totale di un materiale basandosi sulla somma 
 * reale dei lotti attuali (Load - Withdrawals).
 * 
 * Aggiorna i campi fisici del documento Materiale per garantire performance in lettura.
 * 
 * @param materialId ID del materiale da ricalcolare
 * @param transaction Transazione Firestore opzionale per atomicità
 * @param prefetchedData Dati già letti all'inizio della transazione
 */
export async function recalculateMaterialStock(
    materialId: string, 
    transaction?: FirebaseFirestore.Transaction,
    prefetchedData?: {
        material: RawMaterial;
        withdrawals: MaterialWithdrawal[];
        globalSettings?: Partial<GlobalSettings> | null;
        extraUpdates?: Record<string, any>;
    },
    globalSettingsOverride?: Partial<GlobalSettings> | null
) {
    const materialRef = adminDb.collection('rawMaterials').doc(materialId);
    
    let material: RawMaterial;
    let withdrawals: MaterialWithdrawal[];
    const effectiveGlobalSettings = prefetchedData?.globalSettings ?? globalSettingsOverride;

    if (prefetchedData) {
        material = prefetchedData.material;
        withdrawals = prefetchedData.withdrawals;
    } else {
        const withdrawalsQuery = adminDb.collection('materialWithdrawals').where('materialId', '==', materialId);
        const [docSnap, withdrawalsSnap] = await Promise.all([
            transaction ? transaction.get(materialRef) : materialRef.get(),
            transaction ? transaction.get(withdrawalsQuery) : withdrawalsQuery.get()
        ]);

        if (!docSnap.exists) {
            console.warn(`[StockSync] Materiale ${materialId} non trovato.`);
            return null;
        }
        
        material = { ...docSnap.data(), id: docSnap.id } as RawMaterial;
        withdrawals = withdrawalsSnap.docs.map((d: any) => ({ ...d.data(), id: d.id }));
    }

    // 1. Use the shared logic to hydrate and calculate the live stock
    const hydrated = hydrateMaterialWithWithdrawals(material, withdrawals, effectiveGlobalSettings);

    // 2. Sync isExhausted flags on persisted batches from hydrated SSoT
    const hydratedById = new Map((hydrated.batches || []).map((b) => [b.id, b]));
    // FASE 119-BIS: salva solo dati sorgente del lotto (niente currentQuantity / currentWeightKg)
    const syncedBatches = stripDerivedBatchFields(material.batches || []).map((b) => {
        const hb = hydratedById.get(b.id);
        if (!hb) return b;
        return {
            ...b,
            isExhausted: Boolean(hb.isExhausted),
        };
    });

    const lotCodesNormalized = Array.from(
        new Set(
            syncedBatches
                .map((b) => String(b.lotto ?? '').trim().toUpperCase())
                .filter((code) => code.length > 0 && code !== 'SENZA_LOTTO')
        )
    );

    // 3. Extract values for update
    const updateData = {
        batches: syncedBatches,
        lotCodesNormalized,
        currentStockUnits: hydrated.currentStockUnits,
        currentWeightKg: hydrated.currentWeightKg,
        stock: hydrated.currentStockUnits // Legacy field sync
    };
    const firestorePayload = {
        ...(prefetchedData?.extraUpdates || {}),
        ...updateData,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    
    if (transaction) {
        transaction.update(materialRef, firestorePayload);
    } else {
        await materialRef.update(firestorePayload);
    }
    
    console.log(`[StockSync] SSoT Sync ${material.code}: Units=${updateData.currentStockUnits}, Weight=${updateData.currentWeightKg}`);
    
    return updateData;
}

