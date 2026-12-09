
'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { ensureStrictAdmin } from '@/lib/server-auth';
import type { JobOrder, MaterialWithdrawal, RawMaterial } from '@/types';

async function deleteAllFromCollection(collectionName: string) {
    const snapshot = await adminDb.collection(collectionName).get();
    const batch = adminDb.batch();
    snapshot.docs.forEach(docSnap => {
        batch.delete(docSnap.ref);
    });
    await batch.commit();
    return snapshot.size;
}

export async function resetAllJobOrders(uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureStrictAdmin(uid);
    const jobsSnapshot = await adminDb.collection("jobOrders").where("status", "in", ["DA_INIZIARE", "IN_PREPARAZIONE", "PRONTO_PROD", "IN_PRODUZIONE", "FINE_PRODUZIONE", "QLTY_PACK", "CHIUSO", "paused", "suspended", "planned", "production"] as any[]).get();
    const jobsBatch = adminDb.batch();
    jobsSnapshot.forEach(doc => jobsBatch.delete(doc.ref));
    await jobsBatch.commit();
    const jobsCount = jobsSnapshot.size;

    const withdrawalsSnapshot = await adminDb.collection("materialWithdrawals").get();
    const withdrawalsBatch = adminDb.batch();
    withdrawalsSnapshot.forEach(doc => withdrawalsBatch.delete(doc.ref));
    await withdrawalsBatch.commit();
    const withdrawalsCount = withdrawalsSnapshot.size;

    if (jobsCount === 0 && withdrawalsCount === 0) {
      return { success: true, message: 'Nessuna commessa o prelievo trovato. Il database è già pulito.' };
    }

    revalidatePath('/admin/data-management');
    revalidatePath('/admin/production-console');
    
    return { success: true, message: `Reset completato. ${jobsCount} commesse e ${withdrawalsCount} prelievi eliminati.` };
  } catch (error) {
    return { success: false, message: `Errore: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export async function resetAllRawMaterials(uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureStrictAdmin(uid);
    const materialsCount = await deleteAllFromCollection("rawMaterials");
    const withdrawalsCount = await deleteAllFromCollection("materialWithdrawals");
    revalidatePath('/admin/raw-material-management');
    return { success: true, message: `Reset completato. ${materialsCount} materiali e ${withdrawalsCount} prelievi eliminati.` };
  } catch (error) {
    return { success: false, message: "Errore reset materiali." };
  }
}

export async function resetAllActiveSessions(uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureStrictAdmin(uid);
    const logoutTriggerRef = adminDb.collection('system').doc('logoutTrigger');
    await logoutTriggerRef.set({ timestamp: new Date().getTime() }, { merge: true });
    return { success: true, message: 'Segnale di reset sessioni inviato.' };
  } catch (error) {
    return { success: false, message: "Errore reset sessioni." };
  }
}

// FASE 103-BIS: Le vecchie Server Action insicure backupAllData() e restoreDataFromBackup()
// sono state rimosse e sostituite dalle API Route autenticate:
// - GET  /api/admin/backup
// - POST /api/admin/restore

export async function resetAllPrivacySignatures(uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureStrictAdmin(uid);
    const querySnapshot = await adminDb.collection("operators").get();
    const batch = adminDb.batch();
    let count = 0;
    querySnapshot.docs.forEach(docSnap => {
      if (docSnap.data().privacySigned === true) {
        batch.update(docSnap.ref, { privacySigned: false });
        count++;
      }
    });
    if (count > 0) await batch.commit();
    revalidatePath('/admin/operator-management');
    return { success: true, message: `Reset completato per ${count} firme.` };
  } catch (error) {
    return { success: false, message: "Errore reset privacy." };
  }
}

export async function resetAllWorkInProgress(uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureStrictAdmin(uid);
    const batch = adminDb.batch();
    const jobsSnapshot = await adminDb.collection("jobOrders").where("status", "in", ["IN_PRODUZIONE", "PRONTO_PROD", "IN_PREPARAZIONE", "production", "suspended"] as any[]).get();
    jobsSnapshot.forEach(docSnap => {
      const job = docSnap.data() as JobOrder;
      const updatedPhases = (job.phases || []).map(phase => ({
        ...phase,
        status: 'pending' as const,
        workPeriods: [],
        materialConsumption: null,
        materialReady: phase.type === 'preparation',
      }));
      batch.update(docSnap.ref, {
        status: 'DA_INIZIARE',
        overallStartTime: null,
        overallEndTime: null,
        phases: updatedPhases,
      });
    });
    const operatorsSnapshot = await adminDb.collection("operators").where("role", "in", ["operator", "supervisor"]).get();
    operatorsSnapshot.forEach(docSnap => {
      if (docSnap.data().stato !== 'inattivo') {
        batch.update(docSnap.ref, {
          stato: 'inattivo',
          activeJobId: null,
          activeJobDocId: null,
          activePhaseName: null,
          activeSessionStart: null,
        });
      }
    });
    await batch.commit();
    revalidatePath('/admin/production-console');
    return { success: true, message: 'Reset lavorazioni completato.' };
  } catch (error) {
    return { success: false, message: "Errore reset lavorazioni." };
  }
}

export async function resetRawMaterialHistory(uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureStrictAdmin(uid);
    const materialsSnapshot = await adminDb.collection("rawMaterials").get();
    const batch = adminDb.batch();
    materialsSnapshot.forEach(doc => {
      batch.update(doc.ref, { batches: [], currentStockUnits: 0, currentWeightKg: 0 });
    });
    await batch.commit();
    await deleteAllFromCollection("materialWithdrawals");
    revalidatePath('/admin/raw-material-management');
    return { success: true, message: 'Storico materiali resettato.' };
  } catch (error) {
    return { success: false, message: "Errore reset storico." };
  }
}

export async function resetAllWithdrawals(uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureStrictAdmin(uid);
    const withdrawalsSnapshot = await adminDb.collection("materialWithdrawals").get();
    const withdrawals = withdrawalsSnapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }) as any);
    if (withdrawals.length === 0) return { success: true, message: 'Nessun prelievo da resettare.' };

    await adminDb.runTransaction(async (transaction) => {
      for (const w of withdrawals) {
          const mRef = adminDb.collection('rawMaterials').doc(w.materialId);
          const mSnap = await transaction.get(mRef);
          if (mSnap.exists) {
            const mData = mSnap.data() as any;
            transaction.update(mRef, {
              currentWeightKg: (mData.currentWeightKg || 0) + w.consumedWeight,
              currentStockUnits: (mData.currentStockUnits || 0) + (w.consumedUnits || 0)
            });
          }
          transaction.delete(adminDb.collection("materialWithdrawals").doc(w.id));
      }
    });
    revalidatePath('/admin/reports');
    return { success: true, message: 'Prelievi eliminati e stock ripristinato.' };
  } catch (error) {
    return { success: false, message: "Errore reset prelievi." };
  }
}
