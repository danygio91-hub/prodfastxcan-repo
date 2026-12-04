'use server';

import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import type { RawMaterial, Packaging, InventoryRecord } from '@/types';
import { revalidatePath } from 'next/cache';
import { ensureAdmin } from '@/lib/server-auth';

function convertTimestamps(obj: any): any {
    if (obj instanceof Date) return obj.toISOString();
    if (obj && typeof obj === 'object') {
        if (obj.toDate && typeof obj.toDate === 'function') return obj.toDate().toISOString();
        for (const key in obj) { obj[key] = convertTimestamps(obj[key]); }
    }
    return obj;
}

const LEGACY_DEPRECATION_PREFIX =
    'Azione deprecata: gestire le rilevazioni esclusivamente dal Registro Inventario SSoT (/admin/inventory-ledger)';

export async function getPackagingItems(): Promise<Packaging[]> {
  const snap = await adminDb.collection('packaging').orderBy("name").get();
  return snap.docs.map(doc => doc.data() as Packaging);
}

export async function getInventoryRecords(): Promise<InventoryRecord[]> {
  const snap = await adminDb.collection("inventoryRecords").orderBy("recordedAt", "desc").get();
  if (snap.empty) return [];
  const materialIds = [...new Set(snap.docs.map(doc => doc.data().materialId).filter(Boolean))];
  const materialsMap = new Map<string, RawMaterial>();
  if (materialIds.length > 0) {
    const CHUNK_SIZE = 30;
    for (let i = 0; i < materialIds.length; i += CHUNK_SIZE) {
        const chunk = materialIds.slice(i, i + CHUNK_SIZE);
        const mSnap = await adminDb.collection('rawMaterials').where(admin.firestore.FieldPath.documentId(), 'in', chunk).get();
        mSnap.forEach(doc => materialsMap.set(doc.id, doc.data() as RawMaterial));
    }
  }
  const records = snap.docs.map(docSnap => {
    const data = docSnap.data() as Omit<InventoryRecord, 'id'>;
    const material = materialsMap.get(data.materialId);
    return { 
        id: docSnap.id, 
        ...data, 
        materialUnitOfMeasure: material?.unitOfMeasure,
        // Ensure conversion factors are present even if not in the record itself (legacy support)
        conversionFactor: data.conversionFactor || material?.conversionFactor || undefined,
        rapportoKgMt: data.rapportoKgMt || material?.rapportoKgMt || undefined
    } as InventoryRecord;
  });
  return JSON.parse(JSON.stringify(convertTimestamps(records)));
}

export async function approveInventoryRecord(_recordId: string, uid: string): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin(uid);
    return {
        success: false,
        message: 'Azione deprecata: approvare le rilevazioni esclusivamente dal Registro Inventario SSoT (/admin/inventory-ledger) con riconciliazione per Delta.',
    };
}

export async function deleteInventoryRecords(ids: string[], uid: string) {
  await ensureAdmin(uid);
  const batch = adminDb.batch();
  ids.forEach(id => batch.delete(adminDb.collection('inventoryRecords').doc(id)));
  await batch.commit();
  revalidatePath('/admin/inventory-management');
  return { success: true, message: 'Eliminate.' };
}

export async function getMaterialById(materialId: string): Promise<RawMaterial | null> {
    const docSnap = await adminDb.collection('rawMaterials').doc(materialId).get();
    if (docSnap.exists) return docSnap.data() as RawMaterial;
    return null;
}

export async function rejectInventoryRecord(id: string, uid: string) {
    await ensureAdmin(uid);
    await adminDb.collection('inventoryRecords').doc(id).update({ status: 'rejected', approvedBy: uid, approvedAt: admin.firestore.Timestamp.now() });
    revalidatePath('/admin/inventory-management');
    return { success: true, message: 'Rifiutata.' };
}

/**
 * FASE 119-BIS: SIGILLATA. Lo storno passa esclusivamente da `revertLedgerInventoryRecord`
 * (/admin/inventory-ledger), che gestisce batch RETTIFICA_INVENTARIO e materialWithdrawals.
 */
export async function revertInventoryRecordStatus(_id: string, uid: string): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin(uid);
    return {
        success: false,
        message: `${LEGACY_DEPRECATION_PREFIX} con il comando Storno.`,
    };
}

/**
 * FASE 119-BIS: SIGILLATA. La modifica delle rilevazioni pendenti passa esclusivamente da
 * `updatePendingLedgerInventoryRecord` (/admin/inventory-ledger).
 */
export async function updateInventoryRecord(_id: string, _qty: number, _unit: string, _packId: string, uid: string): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin(uid);
    return {
        success: false,
        message: `${LEGACY_DEPRECATION_PREFIX} con il comando Modifica.`,
    };
}

export async function approveMultipleInventoryRecords(_ids: string[], uid: string): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin(uid);
    return {
        success: false,
        message: 'Azione deprecata: approvare le rilevazioni esclusivamente dal Registro Inventario SSoT (/admin/inventory-ledger) con riconciliazione per Delta.',
    };
}

export async function rejectMultipleInventoryRecords(ids: string[], uid: string) {
    await ensureAdmin(uid);
    const batch = adminDb.batch();
    ids.forEach(id => batch.update(adminDb.collection('inventoryRecords').doc(id), { status: 'rejected', approvedBy: uid, approvedAt: admin.firestore.Timestamp.now() }));
    await batch.commit();
    revalidatePath('/admin/inventory-management');
    return { success: true, message: 'Rifiutate.' };
}
