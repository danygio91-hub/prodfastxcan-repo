
'use server';

import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import type { RawMaterial, RawMaterialBatch, MaterialWithdrawal } from '@/types';
import { hydrateMaterialWithWithdrawals } from '@/lib/stock-logic';
import { ensureAdmin, requireAuthenticatedOperator } from '@/lib/server-auth';
import { getGlobalSettings } from '@/lib/settings-actions';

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
};

export type GroupedBatches = {
    materialId: string;
    materialCode: string;
    materialDescription: string;
    unitOfMeasure: string; // 'n' | 'mt' | 'kg' (configurable)
    conversionFactor?: number;
    rapportoKgMt?: number;
    currentStockUnits: number;
    currentWeightKg: number;
    lots: LotInfo[];
};


export async function getAllGroupedBatches(searchTerm?: string): Promise<GroupedBatches[]> {
    await ensureAdmin();
    const materialsCol = adminDb.collection('rawMaterials');
    let materialsSnapshot;

    const searchTermLower = (searchTerm || '').toLowerCase().trim();

    // If search term is too short, return empty array to save reads
    if (searchTerm !== undefined && searchTermLower.length < 2) {
        return [];
    }

    let materials: RawMaterial[] = [];

    if (searchTermLower) {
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
        const lotQuery = adminDb.collection('inventoryRecords')
            .where('lotto', '>=', searchTermUpper)
            .where('lotto', '<=', searchTermUpper + '\uf8ff')
            .limit(20)
            .get();

        const [materialsSnap, lotSnap] = await Promise.all([materialsQuery, lotQuery]);
        
        const materialsMap = new Map<string, RawMaterial>();
        materialsSnap.docs.forEach(doc => {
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

        // Fetch missing materials found via lot search
        if (missingMaterialIds.size > 0) {
            const missingIdsArray = Array.from(missingMaterialIds);
            for (let i = 0; i < missingIdsArray.length; i += 10) {
                const chunk = missingIdsArray.slice(i, i + 10);
                const extraMaterialsSnap = await materialsCol.where(admin.firestore.FieldPath.documentId(), 'in', chunk).get();
                extraMaterialsSnap.docs.forEach(doc => {
                    materialsMap.set(doc.id, { id: doc.id, ...doc.data() } as RawMaterial);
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
    const globalSettings = await getGlobalSettings();

    materials.forEach(rawMaterial => {
        const materialWithdrawals = withdrawalsByMaterial[rawMaterial.id] || [];
        
        // Hydrate the material with live residual quantities (SSoT Logic)
        const material = hydrateMaterialWithWithdrawals(rawMaterial, materialWithdrawals, globalSettings);

        const normLot = (l?: string | null) => (l || 'SENZA_LOTTO').trim().toUpperCase();

        const withdrawalsByLotto = materialWithdrawals.reduce((acc, w) => {
            if (w.status === 'cancelled') return acc;
            const l = normLot(w.lotto);
            acc[l] = (acc[l] || 0) + (w.consumedUnits || 0);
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

            return {
                lotto: displayLotto,
                totalLoaded: Number(initialLoadForLot.toFixed(3)),
                totalWithdrawn: Number(totalWithdrawn.toFixed(3)),
                available,
                batches: batchesInLot,
                firstLoadDate
            };
        });
        
        allGroupedBatches.push({
            materialId: material.id,
            materialCode: material.code,
            materialDescription: material.description,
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

export async function getMaterialWithdrawalsForMaterial(materialId: string, lotto?: string | null): Promise<MaterialWithdrawal[]> {
  await requireAuthenticatedOperator();
  const snapshot = await adminDb.collection("materialWithdrawals").where("materialId", "==", materialId).get();
  const withdrawals = snapshot.docs.map(doc => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) }) as MaterialWithdrawal);
  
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
