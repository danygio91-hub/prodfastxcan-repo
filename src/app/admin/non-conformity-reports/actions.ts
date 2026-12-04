
'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { ensureAdmin } from '@/lib/server-auth';
import { recalculateMaterialStock } from '@/lib/stock-sync';
import { resolveStrictWeightFactor, stripDerivedBatchFields } from '@/lib/stock-logic';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import { getItemRefAndSnap, getJobOrderRefAndSnap } from '@/lib/firestore-utils';
import type {
    MaterialWithdrawal,
    NonConformityReport,
    RawMaterial,
    RawMaterialBatch,
    ProductionProblemReport,
} from '@/types';

// Helper to convert Timestamps for JSON serialization
function convertTimestamps(obj: any): any {
    if (obj instanceof Date) {
        return obj.toISOString();
    }
    if (obj && typeof obj === 'object') {
        if (obj.toDate && typeof obj.toDate === 'function') {
            return obj.toDate().toISOString();
        }
        for (const key in obj) {
            obj[key] = convertTimestamps(obj[key]);
        }
    }
    return obj;
}

export async function getIncomingNonConformityReports(): Promise<NonConformityReport[]> {
  const snapshot = await adminDb.collection("nonConformityReports").orderBy("reportDate", "desc").get();

  if (snapshot.empty) {
    return [];
  }
  
  const reports = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as NonConformityReport));
  // Convert Firestore Timestamps to serializable format (ISO string)
  return JSON.parse(JSON.stringify(convertTimestamps(reports)));
}

export async function approveNonConformity(
    reportId: string,
    uid: string
): Promise<{ success: boolean; message: string }> {
    const reportRef = adminDb.collection('nonConformityReports').doc(reportId);

    try {
        await ensureAdmin(uid);

        await adminDb.runTransaction(async (transaction) => {
            const reportSnap = await transaction.get(reportRef);
            if (!reportSnap.exists || reportSnap.data()?.status !== 'pending') {
                throw new Error("Segnalazione non trovata o già processata.");
            }

            const report = { id: reportSnap.id, ...reportSnap.data() } as NonConformityReport;
            const materialRef = adminDb.collection('rawMaterials').doc(report.materialId);
            const withdrawalsQuery = adminDb
                .collection('materialWithdrawals')
                .where('materialId', '==', report.materialId);

            // Tutte le letture transazionali prima delle scritture
            const [materialSnap, withdrawalsSnap] = await Promise.all([
                transaction.get(materialRef),
                transaction.get(withdrawalsQuery),
            ]);

            if (!materialSnap.exists) {
                throw new Error("Materia prima associata non trovata. Impossibile caricarla.");
            }

            const material = { ...materialSnap.data(), id: materialSnap.id } as RawMaterial;
            const withdrawals = withdrawalsSnap.docs.map((d) => ({
                ...d.data(),
                id: d.id,
            })) as MaterialWithdrawal[];

            const existingBatches = stripDerivedBatchFields(material.batches || []);
            const weightFactor = resolveStrictWeightFactor(material);
            const batchWeightKg =
                material.unitOfMeasure === 'kg'
                    ? report.quantity
                    : weightFactor > 0
                    ? Number((report.quantity * weightFactor).toFixed(3))
                    : 0;

            const reportDateIso =
                report.reportDate && typeof (report.reportDate as any)?.toDate === 'function'
                    ? (report.reportDate as any).toDate().toISOString()
                    : new Date(report.reportDate || Date.now()).toISOString();

            const newBatch: RawMaterialBatch = {
                id: `batch-nc-${report.id}`,
                date: reportDateIso,
                ddt: report.purchaseOrderNumber
                    ? `NC-APPROVATA (${report.purchaseOrderNumber})`
                    : 'NC-APPROVATA',
                netQuantity: report.quantity,
                grossWeight: batchWeightKg,
                tareWeight: 0,
                lotto: report.lotto,
                isExhausted: false,
            };

            const updatedBatches = stripDerivedBatchFields([...existingBatches, newBatch]);

            // FASE 120-BIS: Singola scrittura atomica SSoT tramite recalculateMaterialStock
            await recalculateMaterialStock(material.id, transaction, {
                material: { ...material, batches: updatedBatches },
                withdrawals,
            });

            // Aggiorna stato segnalazione NC
            transaction.update(reportRef, {
                status: 'approved',
                approvedAt: new Date().toISOString(),
                approvedBy: uid,
            });
        });

        await bumpMrpSyncVersion('stock', 'nc:approveIncoming');
        revalidatePath('/admin/non-conformity-reports');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/batch-management');
        return { success: true, message: `Carico approvato. Stock riallineato tramite motore SSoT.` };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "Errore durante l'approvazione." };
    }
}


export async function confirmReturn(
    reportId: string,
    uid: string
): Promise<{ success: boolean; message: string }> {
    const reportRef = adminDb.collection('nonConformityReports').doc(reportId);

    try {
        await ensureAdmin(uid);

        const reportSnap = await reportRef.get();
        if (!reportSnap.exists || reportSnap.data()?.status !== 'pending') {
            throw new Error("Segnalazione non trovata o già processata.");
        }

        await reportRef.update({
            status: 'returned',
            returnedAt: new Date().toISOString(),
            returnedBy: uid,
        });

        revalidatePath('/admin/non-conformity-reports');
        return { success: true, message: `Reso confermato. Il materiale non verrà caricato a magazzino.` };
    } catch (error) {
         return { success: false, message: error instanceof Error ? error.message : "Errore durante la conferma del reso." };
    }
}


export async function deleteIncomingNonConformityReports(
    reportIds: string[],
    uid: string
): Promise<{ success: boolean, message: string }> {
    if (!reportIds || reportIds.length === 0) {
        return { success: false, message: 'Nessuna segnalazione selezionata per l\'eliminazione.' };
    }

    try {
        await ensureAdmin(uid);

        const batch = adminDb.batch();
        reportIds.forEach(id => {
            const reportRef = adminDb.collection('nonConformityReports').doc(id);
            batch.delete(reportRef);
        });

        await batch.commit();
        revalidatePath('/admin/non-conformity-reports');
        return { success: true, message: `${reportIds.length} segnalazioni sono state eliminate con successo.` };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : "Errore durante l'eliminazione delle segnalazioni." };
    }
}


// --- Production Problem Reports ---

export async function getProductionProblemReports(): Promise<ProductionProblemReport[]> {
  const snapshot = await adminDb.collection("productionProblemReports").orderBy("reportDate", "desc").get();

  if (snapshot.empty) {
    return [];
  }
  
  const reports = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ProductionProblemReport));
  return JSON.parse(JSON.stringify(convertTimestamps(reports)));
}

export async function resolveProductionProblemReport(
    reportId: string,
    uid: string,
    resolutionNotes?: string
): Promise<{ success: boolean; message: string; unlockedJob?: boolean }> {
    if (!reportId) {
        return { success: false, message: 'ID segnalazione mancante.' };
    }

    try {
        await ensureAdmin(uid);

        const reportRef = adminDb.collection('productionProblemReports').doc(reportId);
        const reportSnap = await reportRef.get();
        if (!reportSnap.exists) {
            return { success: false, message: 'Segnalazione di produzione non trovata.' };
        }

        const report = reportSnap.data() as ProductionProblemReport;
        const resolvedAt = new Date().toISOString();
        const updatePayload: Record<string, any> = {
            status: 'resolved',
            resolvedAt,
            resolvedBy: uid,
        };
        if (resolutionNotes && resolutionNotes.trim()) {
            updatePayload.resolutionNotes = resolutionNotes.trim();
        }

        await reportRef.update(updatePayload);

        // Se la segnalazione è legata a una commessa/gruppo attualmente bloccato, sbloccala automaticamente
        let unlockedJob = false;
        const targetJobId = (report.jobId || '').trim();
        if (targetJobId) {
            try {
                const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, targetJobId);
                if (itemSnap.exists) {
                    const itemData = itemSnap.data() as any;
                    if (itemData?.isProblemReported === true) {
                        const unlockData = {
                            isProblemReported: false,
                            isSuspended: false,
                            problemType: admin.firestore.FieldValue.delete(),
                            problemNotes: admin.firestore.FieldValue.delete(),
                            problemReportedBy: admin.firestore.FieldValue.delete(),
                        };
                        await itemRef.update(unlockData);
                        unlockedJob = true;

                        const groupChildIds: string[] = Array.isArray(itemData?.jobOrderIds)
                            ? itemData.jobOrderIds
                            : Array.isArray(itemData?.jobIds)
                            ? itemData.jobIds
                            : [];
                        if (targetJobId.startsWith('group-') && groupChildIds.length > 0) {
                            const childBatch = adminDb.batch();
                            let hasChildUpdates = false;
                            for (const childId of groupChildIds) {
                                const { jobRef: childRef, jobSnap: childSnap } = await getJobOrderRefAndSnap(
                                    adminDb,
                                    childId
                                );
                                if (childSnap.exists && childSnap.data()?.isProblemReported === true) {
                                    childBatch.update(childRef, unlockData);
                                    hasChildUpdates = true;
                                }
                            }
                            if (hasChildUpdates) {
                                await childBatch.commit();
                            }
                        }
                    }
                }
            } catch (unlockErr) {
                console.warn(
                    '[resolveProductionProblemReport] Errore non bloccante nello sblocco commessa collegata:',
                    unlockErr
                );
            }
        }

        revalidatePath('/admin/non-conformity-reports');
        revalidatePath('/admin/production-console');
        return {
            success: true,
            unlockedJob,
            message: unlockedJob
                ? 'Segnalazione risolta e commessa collegata sbloccata automaticamente.'
                : 'Segnalazione marcata come risolta.',
        };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Errore durante la risoluzione della segnalazione.',
        };
    }
}

export async function deleteProductionProblemReports(
    reportIds: string[],
    uid: string
): Promise<{ success: boolean, message: string }> {
    if (!reportIds || reportIds.length === 0) {
        return { success: false, message: 'Nessuna segnalazione selezionata per l\'eliminazione.' };
    }

    try {
        await ensureAdmin(uid);

        const batch = adminDb.batch();
        reportIds.forEach(id => {
            const docRef = adminDb.collection("productionProblemReports").doc(id);
            batch.delete(docRef);
        });

        await batch.commit();
        revalidatePath('/admin/non-conformity-reports');
        return { success: true, message: `${reportIds.length} segnalazioni di produzione sono state eliminate.` };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : "Errore durante l'eliminazione delle segnalazioni.",
        };
    }
}
