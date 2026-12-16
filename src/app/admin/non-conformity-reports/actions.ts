
'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { getISOWeek, getISOWeekYear } from 'date-fns';
import { ensureAdmin } from '@/lib/server-auth';
import { recalculateMaterialStock } from '@/lib/stock-sync';
import { resolveStrictWeightFactor, stripDerivedBatchFields } from '@/lib/stock-logic';
import {
    normalizePhasesForFirestore,
    sanitizeForFirestorePreservingTimestamps,
} from '@/lib/firestore-timestamp-server-utils';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import { buildJobBOMItemsFromArticle } from '@/lib/inventory-utils';
import { resolveDepartmentForNewJob } from '@/lib/department-utils';
import {
    checkJobOrderExists,
    fetchInChunks,
    getItemRefAndSnap,
    getJobOrderRefAndSnap,
} from '@/lib/firestore-utils';
import {
    extractAnnoCompetenza,
    generateJobDocumentId,
    parseRobustDate,
} from '@/lib/utils';
import {
    formatNcCode,
    getNcCounterDocId,
    type NcOrigin,
    type NcShippingReason,
    type NcAdminResolutionReason,
} from '@/lib/nc-utils';
import { getGlobalSettings } from '@/lib/settings-actions';
import type { GlobalSettings } from '@/lib/settings-types';
import { createPhasesFromCycle } from '@/app/admin/data-management/actions';
import { invalidateOdlArticleMemoCache } from '@/app/admin/programmazione/actions';
import {
    resolveDepartmentDependsOnPreparation,
    updatePhasesMaterialReadiness,
    type PhaseTypeConfig,
} from '@/lib/phase-utils';
import type {
    Article,
    Department,
    JobBillOfMaterialsItem,
    JobOrder,
    MaterialWithdrawal,
    NonConformityCase,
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
  await ensureAdmin();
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

        await adminDb.runTransaction(async (transaction) => {
            const reportSnap = await transaction.get(reportRef);
            if (!reportSnap.exists || reportSnap.data()?.status !== 'pending') {
                throw new Error("Segnalazione non trovata o già processata.");
            }

            transaction.update(reportRef, {
                status: 'returned',
                returnedAt: new Date().toISOString(),
                returnedBy: uid,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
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
  await ensureAdmin();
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
        const { unlockedJob } = await adminDb.runTransaction(async (transaction) => {
            const reportSnap = await transaction.get(reportRef);
            if (!reportSnap.exists) {
                throw new Error('Segnalazione di produzione non trovata.');
            }

            const report = reportSnap.data() as ProductionProblemReport;
            if (report.status === 'resolved') {
                throw new Error('Segnalazione già risolta.');
            }

            const resolvedAt = new Date().toISOString();
            const updatePayload: Record<string, any> = {
                status: 'resolved',
                resolvedAt,
                resolvedBy: uid,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            if (resolutionNotes && resolutionNotes.trim()) {
                updatePayload.resolutionNotes = resolutionNotes.trim();
            }

            const targetJobId = (report.jobId || '').trim();
            const refsToUnlock: admin.firestore.DocumentReference[] = [];

            if (targetJobId) {
                const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, targetJobId, transaction);
                if (itemSnap.exists) {
                    const itemData = itemSnap.data() as any;
                    if (itemData?.isProblemReported === true) {
                        refsToUnlock.push(itemRef);

                        const groupChildIds: string[] = Array.isArray(itemData?.jobOrderIds)
                            ? itemData.jobOrderIds
                            : Array.isArray(itemData?.jobIds)
                            ? itemData.jobIds
                            : [];
                        if (targetJobId.startsWith('group-') && groupChildIds.length > 0) {
                            for (const childId of groupChildIds) {
                                const { jobRef: childRef, jobSnap: childSnap } = await getJobOrderRefAndSnap(
                                    adminDb,
                                    childId,
                                    transaction
                                );
                                if (childSnap.exists && childSnap.data()?.isProblemReported === true) {
                                    refsToUnlock.push(childRef);
                                }
                            }
                        }
                    }
                }
            }

            // Tutte le scritture dopo tutte le letture transazionali
            transaction.update(reportRef, updatePayload);

            const unlockData = {
                isProblemReported: false,
                isSuspended: false,
                problemType: admin.firestore.FieldValue.delete(),
                problemNotes: admin.firestore.FieldValue.delete(),
                problemReportedBy: admin.firestore.FieldValue.delete(),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            for (const targetRef of refsToUnlock) {
                transaction.update(targetRef, unlockData);
            }

            return { unlockedJob: refsToUnlock.length > 0 };
        });

        revalidatePath('/admin/non-conformity-reports');
        revalidatePath('/admin/programmazione');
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

// --- FASE 120-TER: Registro NC Completo (ncCases), Numerazione Progressiva Annuale & Commessa NC ---

export interface CreateNcCasePayload {
    origin: NcOrigin;
    customerName?: string;
    articleId?: string;
    articleCode?: string;
    quantity?: number;
    reason?: string;
    notes?: string;
    originalJobId?: string;
    originalOrderPF?: string;
    shippingReason?: NcShippingReason | string;
}

export interface CreateProductionJobFromNcPayload {
    ncId?: string;
    productionProblemId?: string;
    articleId: string;
    customerName: string;
    quantity: number;
    dataConsegnaFinale: string; // YYYY-MM-DD
    department?: string;
    ncShippingReason: NcShippingReason | string;
    notes?: string;
}

export interface NcCatalogOptionArticle {
    id: string;
    code: string;
    description?: string;
    department?: string;
    defaultDepartmentCode?: string | null;
    workCycleId?: string;
}

export interface NcCatalogOptionJob {
    id: string;
    ordinePF: string;
    cliente: string;
    details: string;
    qta: number;
    status: string;
}

export interface NcCreationCatalogData {
    articles: NcCatalogOptionArticle[];
    departments: Array<{ id: string; code: string; name: string }>;
    recentJobs: NcCatalogOptionJob[];
    globalSettings: GlobalSettings;
}

function normalizeIsoDateOnly(raw?: string | null): string {
    const trimmed = (raw || '').trim();
    if (!trimmed) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const d = parseRobustDate(trimmed) || new Date(trimmed);
    if (!d || isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

async function allocateAnnualNcCodeInTransaction(
    transaction: FirebaseFirestore.Transaction,
    now: Date = new Date()
): Promise<{ sequenceNumber: number; year: number; ncCode: string }> {
    const year = now.getFullYear();
    const counterDocId = getNcCounterDocId(now);
    const counterRef = adminDb.collection('counters').doc(counterDocId);
    const counterSnap = await transaction.get(counterRef);
    const prevSeq = Number(counterSnap.exists ? counterSnap.data()?.lastSeq || 0 : 0);
    const sequenceNumber = (Number.isFinite(prevSeq) && prevSeq >= 0 ? Math.floor(prevSeq) : 0) + 1;
    const ncCode = formatNcCode(sequenceNumber, year);

    transaction.set(
        counterRef,
        {
            year,
            lastSeq: sequenceNumber,
            lastNcCode: ncCode,
            updatedAt: now.toISOString(),
        },
        { merge: true }
    );

    return { sequenceNumber, year, ncCode };
}

export async function getNcCases(uid: string): Promise<NonConformityCase[]> {
    await ensureAdmin(uid);

    const snapshot = await adminDb
        .collection('ncCases')
        .orderBy('createdAt', 'desc')
        .get();

    if (snapshot.empty) {
        return [];
    }

    const cases = snapshot.docs.map(
        (doc) => ({ id: doc.id, ...doc.data() } as NonConformityCase)
    );

    // Arricchimento stato live delle eventuali commesse NC collegate
    const linkedJobIds = Array.from(
        new Set(cases.map((c) => (c.linkedJobId || '').trim()).filter(Boolean))
    );

    if (linkedJobIds.length > 0) {
        try {
            const jobStatusMap = new Map<string, string>();
            const chunkSize = 30;
            for (let i = 0; i < linkedJobIds.length; i += chunkSize) {
                const chunk = linkedJobIds.slice(i, i + chunkSize);
                const refs = chunk.map((id) => adminDb.collection('jobOrders').doc(id));
                const snaps = await adminDb.getAll(...refs);
                snaps.forEach((snap) => {
                    if (snap.exists) {
                        const jobStatus = String(snap.data()?.status || '').trim();
                        if (jobStatus) {
                            jobStatusMap.set(snap.id, jobStatus);
                        }
                    }
                });
            }
            cases.forEach((c) => {
                if (c.linkedJobId && jobStatusMap.has(c.linkedJobId)) {
                    c.linkedJobStatus = jobStatusMap.get(c.linkedJobId);
                }
            });
        } catch (enrichErr) {
            console.warn('[getNcCases] Errore non bloccante arricchimento stato commesse:', enrichErr);
        }
    }

    return JSON.parse(JSON.stringify(convertTimestamps(cases)));
}

export async function getOpenNcCount(
    uid: string
): Promise<{ total: number; cases: number; incoming: number; production: number }> {
    await ensureAdmin(uid);

    try {
        const [casesSnap, incomingSnap, prodSnap] = await Promise.all([
            adminDb.collection('ncCases').where('status', '==', 'open').select('status').get(),
            adminDb.collection('nonConformityReports').where('status', '==', 'pending').select('status').get(),
            adminDb.collection('productionProblemReports').where('status', '==', 'open').select('status').get(),
        ]);

        const cases = casesSnap.size;
        const incoming = incomingSnap.size;
        const production = prodSnap.size;

        return {
            total: cases + incoming + production,
            cases,
            incoming,
            production,
        };
    } catch (error) {
        console.warn('[getOpenNcCount] Errore conteggio NC aperte:', error);
        return { total: 0, cases: 0, incoming: 0, production: 0 };
    }
}

export async function getNcCreationCatalog(uid: string): Promise<NcCreationCatalogData> {
    await ensureAdmin(uid);

    const [articlesSnap, deptsSnap, jobsSnap, globalSettings] = await Promise.all([
        adminDb.collection('articles').get(),
        adminDb.collection('departments').orderBy('name').get(),
        adminDb.collection('jobOrders').orderBy('createdAt', 'desc').limit(180).get().catch(() =>
            adminDb.collection('jobOrders').limit(180).get()
        ),
        getGlobalSettings(),
    ]);

    const articles: NcCatalogOptionArticle[] = articlesSnap.docs
        .map((d) => {
            const data = d.data() as Article;
            return {
                id: d.id,
                code: String(data.code || d.id).trim().toUpperCase(),
                description: data.description || '',
                department: data.department || '',
                defaultDepartmentCode: data.defaultDepartmentCode ?? null,
                workCycleId: data.workCycleId || '',
            };
        })
        .filter((a) => Boolean(a.code))
        .sort((a, b) => a.code.localeCompare(b.code));

    const departments = deptsSnap.docs.map((d) => {
        const data = d.data() as Department;
        return {
            id: d.id,
            code: String(data.code || d.id).trim(),
            name: String(data.name || data.code || d.id).trim(),
        };
    });

    const recentJobs: NcCatalogOptionJob[] = jobsSnap.docs
        .map((d) => {
            const data = d.data() as JobOrder;
            return {
                id: d.id,
                ordinePF: String(data.ordinePF || d.id),
                cliente: String(data.cliente || ''),
                details: String(data.details || ''),
                qta: Number(data.qta || 0),
                status: String(data.status || ''),
            };
        })
        .filter((j) => Boolean(j.ordinePF));

    return JSON.parse(
        JSON.stringify({
            articles,
            departments,
            recentJobs,
            globalSettings,
        })
    );
}

export async function createNcCase(
    uid: string,
    payload: CreateNcCasePayload
): Promise<{ success: boolean; message: string; ncCase?: NonConformityCase }> {
    try {
        await ensureAdmin(uid);

        const origin: NcOrigin =
            payload.origin === 'client' || payload.origin === 'internal' || payload.origin === 'incoming'
                ? payload.origin
                : 'client';

        const now = new Date();
        const ncDocRef = adminDb.collection('ncCases').doc();

        const createdCase = await adminDb.runTransaction(async (transaction) => {
            const { sequenceNumber, year, ncCode } = await allocateAnnualNcCodeInTransaction(
                transaction,
                now
            );

            const docData: Omit<NonConformityCase, 'id'> = {
                ncCode,
                year,
                sequenceNumber,
                origin,
                status: 'open',
                createdAt: now.toISOString(),
                createdBy: uid,
                ...(payload.customerName?.trim() ? { customerName: payload.customerName.trim() } : {}),
                ...(payload.articleId?.trim() ? { articleId: payload.articleId.trim() } : {}),
                ...(payload.articleCode?.trim()
                    ? { articleCode: payload.articleCode.trim().toUpperCase() }
                    : {}),
                ...(payload.quantity !== undefined && Number(payload.quantity) > 0
                    ? { quantity: Number(payload.quantity) }
                    : {}),
                ...(payload.reason?.trim() ? { reason: payload.reason.trim() } : {}),
                ...(payload.notes?.trim() ? { notes: payload.notes.trim() } : {}),
                ...(payload.originalJobId?.trim() ? { originalJobId: payload.originalJobId.trim() } : {}),
                ...(payload.originalOrderPF?.trim() ? { originalOrderPF: payload.originalOrderPF.trim() } : {}),
                ...(payload.shippingReason?.trim() ? { shippingReason: payload.shippingReason.trim() } : {}),
            };

            transaction.set(ncDocRef, docData);
            return { id: ncDocRef.id, ...docData } as NonConformityCase;
        });

        revalidatePath('/admin/non-conformity-reports');
        return {
            success: true,
            ncCase: JSON.parse(JSON.stringify(createdCase)),
            message: `NC ${createdCase.ncCode} registrata con successo.`,
        };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Errore durante la creazione della NC.',
        };
    }
}

export async function resolveNcWithoutProduction(
    uid: string,
    ncId: string,
    payload: {
        adminResolutionReason: NcAdminResolutionReason | string;
        resolutionNotes?: string;
    }
): Promise<{ success: boolean; message: string }> {
    try {
        await ensureAdmin(uid);

        if (!ncId?.trim()) {
            return { success: false, message: 'ID NC mancante.' };
        }
        const reason = (payload?.adminResolutionReason || '').trim();
        if (!reason) {
            return { success: false, message: 'Seleziona una causale di chiusura amministrativa.' };
        }

        const ncRef = adminDb.collection('ncCases').doc(ncId.trim());
        await adminDb.runTransaction(async (transaction) => {
            const ncSnap = await transaction.get(ncRef);
            if (!ncSnap.exists) {
                throw new Error('Scheda NC non trovata.');
            }
            const ncData = ncSnap.data() as NonConformityCase;
            if (ncData.status === 'resolved') {
                throw new Error('Scheda NC già risolta.');
            }

            const updatePayload: Record<string, any> = {
                status: 'resolved',
                resolutionType: 'administrative',
                adminResolutionReason: reason,
                resolvedAt: new Date().toISOString(),
                resolvedBy: uid,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            if (payload.resolutionNotes?.trim()) {
                updatePayload.resolutionNotes = payload.resolutionNotes.trim();
            }

            transaction.update(ncRef, updatePayload);
        });

        revalidatePath('/admin/non-conformity-reports');
        return { success: true, message: 'NC chiusa amministrativamente senza produzione.' };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Errore durante la chiusura della NC.',
        };
    }
}

export async function closeNcCase(
    uid: string,
    ncId: string,
    resolutionNotes?: string
): Promise<{ success: boolean; message: string }> {
    try {
        await ensureAdmin(uid);
        if (!ncId?.trim()) {
            return { success: false, message: 'ID NC mancante.' };
        }
        const ncRef = adminDb.collection('ncCases').doc(ncId.trim());
        await adminDb.runTransaction(async (transaction) => {
            const ncSnap = await transaction.get(ncRef);
            if (!ncSnap.exists) {
                throw new Error('Scheda NC non trovata.');
            }
            const ncData = ncSnap.data() as NonConformityCase;
            if (ncData.status === 'resolved') {
                throw new Error('Scheda NC già risolta.');
            }

            const updatePayload: Record<string, any> = {
                status: 'resolved',
                resolvedAt: new Date().toISOString(),
                resolvedBy: uid,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            if (resolutionNotes?.trim()) {
                updatePayload.resolutionNotes = resolutionNotes.trim();
            }

            transaction.update(ncRef, updatePayload);
        });

        revalidatePath('/admin/non-conformity-reports');
        return { success: true, message: 'NC marcata come risolta.' };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Errore durante la chiusura della NC.',
        };
    }
}

export async function deleteNcCases(
    uid: string,
    ncIds: string[]
): Promise<{ success: boolean; message: string }> {
    if (!ncIds || ncIds.length === 0) {
        return { success: false, message: 'Nessuna NC selezionata.' };
    }

    try {
        await ensureAdmin(uid);
        const batch = adminDb.batch();
        ncIds.forEach((id) => {
            batch.delete(adminDb.collection('ncCases').doc(id));
        });
        await batch.commit();
        revalidatePath('/admin/non-conformity-reports');
        return { success: true, message: `${ncIds.length} schede NC eliminate.` };
    } catch (error) {
        return {
            success: false,
            message: error instanceof Error ? error.message : 'Errore durante l\'eliminazione delle NC.',
        };
    }
}

export async function createProductionJobFromNc(
    uid: string,
    payload: CreateProductionJobFromNcPayload
): Promise<{
    success: boolean;
    message: string;
    ncId?: string;
    ncCode?: string;
    jobId?: string;
    ordinePF?: string;
}> {
    try {
        await ensureAdmin(uid);

        const rawArticleRef = (payload.articleId || '').trim();
        if (!rawArticleRef) {
            return { success: false, message: 'Seleziona un articolo dal catalogo.' };
        }
        const quantity = Number(payload.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) {
            return { success: false, message: 'Inserisci una quantità valida (> 0).' };
        }
        const finalDeliveryDate = normalizeIsoDateOnly(payload.dataConsegnaFinale);
        if (!finalDeliveryDate) {
            return { success: false, message: 'Inserisci una data di consegna valida (YYYY-MM-DD).' };
        }
        const shippingReason = (payload.ncShippingReason || 'REINTEGRO_NC').trim();
        const customerName = (payload.customerName || '').trim() || 'N/D';

        // 1. Risolve l'articolo da catalogo (per ID o codice)
        let articleSnap = await adminDb.collection('articles').doc(rawArticleRef).get();
        if (!articleSnap.exists) {
            articleSnap = await adminDb.collection('articles').doc(rawArticleRef.toUpperCase()).get();
        }
        if (!articleSnap.exists) {
            const byCodeSnap = await adminDb
                .collection('articles')
                .where('code', '==', rawArticleRef.toUpperCase())
                .limit(1)
                .get();
            if (!byCodeSnap.empty) {
                articleSnap = byCodeSnap.docs[0];
            }
        }
        if (!articleSnap.exists) {
            return { success: false, message: `Articolo "${rawArticleRef}" non trovato in anagrafica.` };
        }
        const articleData = { ...(articleSnap.data() as Article), id: articleSnap.id };
        const articleCode = String(articleData.code || articleSnap.id).trim().toUpperCase();

        // 2. Risolve o crea la scheda NC e il relativo codice progressivo annuale (es. NC-001/26)
        let resolvedNcId = (payload.ncId || '').trim();
        let ncCode = '';
        let sourceProblemData: ProductionProblemReport | null = null;
        let sourceProblemRef: admin.firestore.DocumentReference | null = null;

        if (resolvedNcId) {
            const ncSnap = await adminDb.collection('ncCases').doc(resolvedNcId).get();
            if (!ncSnap.exists) {
                return { success: false, message: 'Scheda NC non trovata.' };
            }
            const ncData = ncSnap.data() as NonConformityCase;
            if (ncData.linkedJobId) {
                return {
                    success: false,
                    message: `La NC ${ncData.ncCode} ha già una commessa collegata (${ncData.linkedOrderPF || ncData.linkedJobId}).`,
                };
            }
            ncCode = ncData.ncCode;
        } else if (payload.productionProblemId?.trim()) {
            sourceProblemRef = adminDb
                .collection('productionProblemReports')
                .doc(payload.productionProblemId.trim());
            const probSnap = await sourceProblemRef.get();
            if (!probSnap.exists) {
                return { success: false, message: 'Segnalazione officina non trovata.' };
            }
            sourceProblemData = { id: probSnap.id, ...(probSnap.data() as Omit<ProductionProblemReport, 'id'>) };

            const now = new Date();
            const newNcRef = adminDb.collection('ncCases').doc();
            const allocated = await adminDb.runTransaction(async (transaction) => {
                const counter = await allocateAnnualNcCodeInTransaction(transaction, now);
                const newNcCase: Omit<NonConformityCase, 'id'> = {
                    ncCode: counter.ncCode,
                    year: counter.year,
                    sequenceNumber: counter.sequenceNumber,
                    origin: 'internal',
                    status: 'open',
                    customerName,
                    articleId: articleData.id,
                    articleCode,
                    quantity,
                    reason: sourceProblemData?.problemType || 'Segnalazione Officina',
                    sourceProductionProblemId: sourceProblemData?.id,
                    createdAt: now.toISOString(),
                    createdBy: uid,
                    ...(sourceProblemData?.jobId ? { originalJobId: sourceProblemData.jobId } : {}),
                    ...(sourceProblemData?.jobOrderPF ? { originalOrderPF: sourceProblemData.jobOrderPF } : {}),
                    ...(payload.notes?.trim()
                        ? { notes: payload.notes.trim() }
                        : sourceProblemData?.notes
                        ? { notes: sourceProblemData.notes }
                        : {}),
                };
                transaction.set(newNcRef, newNcCase);
                return counter;
            });

            resolvedNcId = newNcRef.id;
            ncCode = allocated.ncCode;
        } else {
            return {
                success: false,
                message: 'Specifica una NC esistente oppure una segnalazione di produzione da promuovere.',
            };
        }

        // 3. Controllo unicità composita e preparazione BOM + Fasi + Settimana ISO (SSoT)
        const annoCompetenza = extractAnnoCompetenza(finalDeliveryDate);
        const compositeId = generateJobDocumentId(ncCode, annoCompetenza);
        const dupCheck = await checkJobOrderExists(adminDb, ncCode, annoCompetenza);
        if (dupCheck.exists) {
            return {
                success: false,
                message: `Esiste già una commessa in programmazione per ${ncCode} (${annoCompetenza}).`,
            };
        }

        const compCodes = Array.from(
            new Set(
                (articleData.billOfMaterials || [])
                    .map((item) => (item.component || '').toUpperCase().trim())
                    .filter(Boolean)
            )
        );

        const [globalSettings, deptsSnap, rawMaterials] = await Promise.all([
            getGlobalSettings(),
            adminDb.collection('departments').get(),
            compCodes.length > 0
                ? fetchInChunks<RawMaterial>(adminDb.collection('rawMaterials'), 'code', compCodes)
                : Promise.resolve([] as RawMaterial[]),
        ]);
        const departmentsList = deptsSnap.docs.map((d) => ({ ...(d.data() as Department), id: d.id }));
        const resolvedDept = resolveDepartmentForNewJob({
            explicitDepartment: payload.department,
            article: articleData,
            departments: departmentsList,
            fallback: 'N/D',
        });
        const phaseTypes = globalSettings?.phaseTypes as PhaseTypeConfig[] | undefined;

        let phases = await createPhasesFromCycle(articleData.workCycleId || '', {
            article: articleData,
            departmentCode: resolvedDept,
            departments: departmentsList,
            phaseTypes,
            distributeExpectedMinutes:
                Number(articleData.expectedMinutesDefault || 0) > 0
                    ? Number(articleData.expectedMinutesDefault)
                    : 0,
            qta: quantity,
        });

        const hasExplicitPhaseTimes = phases.some((p) => (p.expectedMinutesPerPiece || 0) > 0);
        if (hasExplicitPhaseTimes && phases.length > 0) {
            phases = phases.map((phase) => {
                const artPhaseTime =
                    articleData.phaseTimes?.[phase.id] ||
                    articleData.phaseTimes?.[phase.name];
                if (artPhaseTime && Number(artPhaseTime.expectedMinutesPerPiece) > 0) {
                    return {
                        ...phase,
                        expectedMinutesPerPiece: Number(artPhaseTime.expectedMinutesPerPiece),
                        detectedMinutesPerPiece: Number(artPhaseTime.detectedMinutesPerPiece || 0),
                        isEstimated: false,
                    };
                }
                return phase;
            });
            phases = updatePhasesMaterialReadiness(phases, {
                dependsOnPreparation: resolveDepartmentDependsOnPreparation(resolvedDept, departmentsList),
                phaseTypes,
            });
        }

        const jobBOM: JobBillOfMaterialsItem[] = buildJobBOMItemsFromArticle({
            jobQta: quantity,
            articleBOM: articleData.billOfMaterials || [],
            rawMaterials,
            globalSettings: globalSettings as Partial<GlobalSettings> | null,
        });

        let isoWeek: number | null = null;
        let weekYear: number | null = null;
        let targetWeek: string | null = null;
        const deliveryDateObj = parseRobustDate(finalDeliveryDate) || new Date(finalDeliveryDate);
        if (deliveryDateObj && !isNaN(deliveryDateObj.getTime())) {
            isoWeek = getISOWeek(deliveryDateObj);
            weekYear = getISOWeekYear(deliveryDateObj);
            targetWeek = `${weekYear}-W${String(isoWeek).padStart(2, '0')}`;
        }

        const newJobDoc: Record<string, any> = {
            id: compositeId,
            status: 'Pianificata',
            postazioneLavoro: 'Da Assegnare',
            cliente: customerName,
            ordinePF: ncCode,
            annoCompetenza,
            numeroODL: null,
            numeroODLInterno: null,
            details: articleCode,
            qta: quantity,
            billOfMaterials: jobBOM,
            phases,
            dataConsegnaFinale: finalDeliveryDate,
            dataFinePreparazione: '',
            department: resolvedDept,
            workCycleId: articleData.workCycleId || '',
            expectedMinutesDefault: articleData.expectedMinutesDefault || 0,
            isoWeek,
            weekYear,
            targetWeek,
            isNcOrder: true,
            sourceNcId: resolvedNcId,
            sourceNcCode: ncCode,
            ncShippingReason: shippingReason,
            ...(payload.notes?.trim() ? { note: payload.notes.trim() } : {}),
            createdAt: admin.firestore.Timestamp.now(),
            updatedAt: admin.firestore.Timestamp.now(),
        };

        // 4. Salvataggio atomico Commessa NC + aggiornamento scheda NC (+ eventuale segnalazione officina)
        const jobRef = adminDb.collection('jobOrders').doc(compositeId);
        const ncRef = adminDb.collection('ncCases').doc(resolvedNcId);
        const writeBatch = adminDb.batch();

        writeBatch.set(
            jobRef,
            sanitizeForFirestorePreservingTimestamps({
                ...newJobDoc,
                phases: normalizePhasesForFirestore(newJobDoc.phases),
            })
        );
        writeBatch.update(ncRef, {
            status: 'in_production',
            resolutionType: 'production_order',
            linkedJobId: compositeId,
            linkedOrderPF: ncCode,
            shippingReason,
            customerName,
            articleId: articleData.id,
            articleCode,
            quantity,
            ...(payload.notes?.trim() ? { notes: payload.notes.trim() } : {}),
        });

        if (sourceProblemRef && sourceProblemData && sourceProblemData.status === 'open') {
            writeBatch.update(sourceProblemRef, {
                status: 'resolved',
                resolvedAt: new Date().toISOString(),
                resolvedBy: uid,
                resolutionNotes: `Promossa a Commessa NC ${ncCode}`,
            });
        }

        await writeBatch.commit();

        // Se la segnalazione officina promossa aveva bloccato la commessa originale, sbloccala in modo non bloccante
        if (sourceProblemData?.jobId) {
            try {
                const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, sourceProblemData.jobId);
                if (itemSnap.exists && itemSnap.data()?.isProblemReported === true) {
                    await itemRef.update({
                        isProblemReported: false,
                        isSuspended: false,
                        problemType: admin.firestore.FieldValue.delete(),
                        problemNotes: admin.firestore.FieldValue.delete(),
                        problemReportedBy: admin.firestore.FieldValue.delete(),
                    });
                }
            } catch (unlockErr) {
                console.warn('[createProductionJobFromNc] Errore non bloccante sblocco commessa origine:', unlockErr);
            }
        }

        await invalidateOdlArticleMemoCache(articleCode);
        await bumpMrpSyncVersion('jobsBom', 'nc:createResolutionJob');
        revalidatePath('/admin/non-conformity-reports');
        revalidatePath('/admin/programmazione');

        return {
            success: true,
            ncId: resolvedNcId,
            ncCode,
            jobId: compositeId,
            ordinePF: ncCode,
            message: `Commessa NC ${ncCode} creata in Programmazione Commesse.`,
        };
    } catch (error) {
        console.error('[createProductionJobFromNc] Errore:', error);
        return {
            success: false,
            message:
                error instanceof Error
                    ? error.message
                    : 'Errore durante la creazione della commessa di risoluzione NC.',
        };
    }
}
