
'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { ensureStrictAdmin } from '@/lib/server-auth';
import { getGlobalSettings } from '@/lib/settings-actions';
import { recalculateMaterialStock } from '@/lib/stock-sync';
import { stripDerivedBatchFields } from '@/lib/stock-logic';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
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
    revalidatePath('/admin/programmazione');
    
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
    revalidatePath('/admin/programmazione');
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
    const [withdrawalsSnapshot, globalSettings] = await Promise.all([
      adminDb.collection("materialWithdrawals").get(),
      getGlobalSettings(),
    ]);
    if (withdrawalsSnapshot.empty) return { success: true, message: 'Nessun prelievo da resettare.' };

    const affectedMaterialIds = Array.from(
      new Set(
        withdrawalsSnapshot.docs
          .map(d => String((d.data() as any)?.materialId || '').trim())
          .filter(Boolean)
      )
    );

    const CHUNK_SIZE = 400;
    for (let i = 0; i < withdrawalsSnapshot.docs.length; i += CHUNK_SIZE) {
      const chunk = withdrawalsSnapshot.docs.slice(i, i + CHUNK_SIZE);
      const batch = adminDb.batch();
      chunk.forEach(docSnap => batch.delete(docSnap.ref));
      await batch.commit();
    }

    for (const mId of affectedMaterialIds) {
      await adminDb.runTransaction(async (transaction) => {
        const mRef = adminDb.collection('rawMaterials').doc(mId);
        const [mSnap, remWithdrawalsSnap] = await Promise.all([
          transaction.get(mRef),
          transaction.get(adminDb.collection('materialWithdrawals').where('materialId', '==', mId)),
        ]);
        if (!mSnap.exists) return;
        const material = { ...(mSnap.data() as RawMaterial), id: mSnap.id };
        const remainingWithdrawals = remWithdrawalsSnap.docs.map(
          d => ({ ...(d.data() as MaterialWithdrawal), id: d.id })
        );
        await recalculateMaterialStock(mId, transaction, {
          material: {
            ...material,
            batches: stripDerivedBatchFields(material.batches),
          },
          withdrawals: remainingWithdrawals,
          globalSettings,
        });
      });
    }

    await bumpMrpSyncVersion('stock', 'app-settings:resetAllWithdrawals');
    revalidatePath('/admin/reports');
    revalidatePath('/admin/raw-material-management');
    revalidatePath('/admin/batch-management');
    return { success: true, message: 'Prelievi eliminati e stock ripristinato.' };
  } catch (error) {
    console.error("Error in resetAllWithdrawals:", error);
    return { success: false, message: "Errore reset prelievi." };
  }
}
