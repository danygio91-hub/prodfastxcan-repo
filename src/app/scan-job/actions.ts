'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import {
    hydrateMaterialWithWithdrawals,
    extractHydratedLots,
    getLotResidualSummary,
    normStockLot,
    type HydratedLotInfo,
} from '@/lib/stock-logic';

import type { JobOrder, JobPhase, Department, RawMaterial, MaterialConsumption, WorkGroup, Operator, MaterialWithdrawal, ActiveMaterialSessionData, InventoryRecord, JobBillOfMaterialsItem, ProductionProblemReport } from '@/types';
import { getGlobalSettings } from '@/lib/settings-actions';
import { DEFAULT_GLOBAL_SETTINGS, findMaterialTypeConfig, resolveTabletWithdrawalMode, type GlobalSettings } from '@/lib/settings-types';
import {
    prepareWithdrawalMovement,
    finalizePostWithdrawalMaterialState,
} from '@/lib/inventory-utils';
import { recalculateMaterialStock } from '@/lib/stock-sync';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import {
    getCachedRawMaterialsLookupIndex,
    resolveLotLookupCandidatesWithFallback,
} from '@/lib/raw-materials-lookup-cache';
import { dissolveWorkGroup as dissolveWorkGroupInternal } from '@/app/admin/work-group-management/actions';
import { ensureAdmin, requireAuthenticatedOperator, requireFastForwardOperator } from '@/lib/server-auth';
import { assertCanWorkOnPhase, assertValidPackagingUpdateTargets } from '@/lib/server-auth-guards';
import { isConcludedJobStatus, selectPreferredJobOrderDoc } from '@/lib/odl-unification-utils';
import { getDerivedJobStatus } from '@/lib/job-status';
import { getOverallStatus } from '@/lib/types';
import {
    checkPhaseCompletionEligibility,
    isPreparationPhase,
    isProductionPhase,
    phaseSupportsMaterialAssociation,
    resolveDepartmentDependsOnPreparation,
    resolveFinishingSubKind,
    updatePhasesMaterialReadiness,
    type PhaseTypeConfig,
} from '@/lib/phase-utils';
import { canFastForwardToFinishing, canManagePackingList, hasLogisticsDepartment, isAdminOrSupervisor } from '@/lib/permissions-utils';
import { updateArticleHistoricalTimes } from '@/lib/production-time-server-utils';
import { areJobIdsEquivalent } from '@/lib/utils';
import { computeEarlyCompletionSchedulePatch } from '@/lib/early-completion-utils';
import {
    normalizePhasesForFirestore,
    sanitizeForFirestorePreservingTimestamps,
} from '@/lib/firestore-timestamp-server-utils';

export async function dissolveWorkGroup(
    groupId: string,
    forceComplete: boolean = false,
    forceUnlock: boolean = false,
    callerJobId?: string
): Promise<{ success: boolean; message: string; childJobIds?: string[] }> {
    await requireAuthenticatedOperator();
    return dissolveWorkGroupInternal(groupId, forceComplete, forceUnlock, callerJobId);
}

import { pulseOperatorsForJob } from '@/lib/job-sync-server';
import { getItemRefAndSnap } from '@/lib/firestore-utils';
import {
    chunkQueryValues,
    extractBomMaterialCodes,
    resolveLottoLookupTargeted,
    resolveMaterialTypesByCodes,
} from '@/lib/firestore-query-utils';

const ACTIVE_TIMER_STATUSES = [
    'IN_PREPARAZIONE',
    'IN_PRODUZIONE',
    'QLTY_PACK',
    'FINE_PRODUZIONE',
    'FINE PRODUZIONE',
    'in-progress',
    'production',
    'paused',
    'suspended',
    'In Lavorazione',
];

function convertTimestampsToDates(obj: any): any {
    if (obj === null || typeof obj !== 'object') return obj;
    if (obj.toDate && typeof obj.toDate === 'function') return obj.toDate();
    if (Array.isArray(obj)) return obj.map(item => convertTimestampsToDates(item));
    const newObj: { [key: string]: any } = {};
    for (const key in obj) { newObj[key] = convertTimestampsToDates(obj[key]); }
    return newObj;
}

/**
 * Helper to perform a hybrid, fallback-safe lookup for a Job Order.
 * Supports standard fetches and Firestore transactions.
 */
async function getJobOrderRefAndSnap(
    rawId: string,
    transaction?: admin.firestore.Transaction
): Promise<{ jobRef: admin.firestore.DocumentReference; jobSnap: admin.firestore.DocumentSnapshot }> {
    const sanitizedId = rawId.replace(/\//g, '-');
    const hasYearSuffix = /_\d{4}$/.test(sanitizedId);
    let jobRef = adminDb.collection('jobOrders').doc(sanitizedId);
    let jobSnap = transaction ? await transaction.get(jobRef) : await jobRef.get();

    const shouldQueryByPf =
        !jobSnap.exists ||
        (!hasYearSuffix && isConcludedJobStatus(jobSnap.data()?.status));

    if (shouldQueryByPf) {
        const querySnap = await adminDb.collection('jobOrders')
            .where('ordinePF', '==', rawId)
            .get();

        const candidateDocs = [...querySnap.docs];
        if (jobSnap.exists && !candidateDocs.some((d) => d.id === jobSnap.id)) {
            candidateDocs.push(jobSnap as FirebaseFirestore.QueryDocumentSnapshot);
        }

        if (candidateDocs.length > 0) {
            const preferred = selectPreferredJobOrderDoc(
                candidateDocs.map((d) => ({ id: d.id, ...(d.data() as Record<string, any>), _doc: d }))
            );
            const selectedDoc = preferred?._doc;
            if (selectedDoc && (!jobSnap.exists || selectedDoc.id !== jobSnap.id)) {
                jobRef = selectedDoc.ref;
                jobSnap = transaction ? await transaction.get(jobRef) : selectedDoc;
            }
        }
    }

    if (!jobSnap.exists) {
        const legacyId = sanitizedId.replace(/[\.#$\[\]]/g, '');
        const legacyRef = adminDb.collection('jobOrders').doc(legacyId);
        const legacySnap = transaction ? await transaction.get(legacyRef) : await legacyRef.get();
        if (legacySnap.exists) {
            jobRef = legacyRef;
            jobSnap = legacySnap;
        }
    }

    return { jobRef, jobSnap };
}

export async function getTrueJobId(id: string): Promise<{ success: boolean; trueId?: string; message?: string }> {
    try {
        if (!id) return { success: false, message: "ID mancante." };
        if (id.startsWith('group-')) {
            return { success: true, trueId: id }; // Groups use their ID directly
        }

        const { jobRef, jobSnap } = await getJobOrderRefAndSnap(id);
        if (jobSnap.exists) {
            return { success: true, trueId: jobRef.id };
        } else {
            return { success: false, message: "Commessa non trovata." };
        }
    } catch (e) {
        return { success: false, message: "Errore durante il lookup." };
    }
}

async function loadPhaseRuntimeContext(): Promise<{
    globalSettings: GlobalSettings;
    phaseTypes: PhaseTypeConfig[];
    departments: Department[];
}> {
    const [globalSettings, deptSnap] = await Promise.all([
        getGlobalSettings(),
        adminDb.collection('departments').get(),
    ]);
    const departments = deptSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Department));
    return {
        globalSettings,
        phaseTypes: globalSettings?.phaseTypes || DEFAULT_GLOBAL_SETTINGS.phaseTypes,
        departments,
    };
}

export async function fastForwardToPackaging(jobId: string, _opId?: string): Promise<{ success: boolean; message: string }> {
    try {
        await requireFastForwardOperator();

        const { phaseTypes, departments } = await loadPhaseRuntimeContext();
        const isGroup = jobId.startsWith('group-');
        const pulseTargets = new Set<string>([jobId]);
        await adminDb.runTransaction(async (transaction) => {
            let itemRef;
            let snap;
            if (isGroup) {
                itemRef = adminDb.collection('workGroups').doc(jobId);
                snap = await transaction.get(itemRef);
            } else {
                const lookup = await getJobOrderRefAndSnap(jobId, transaction);
                itemRef = lookup.jobRef;
                snap = lookup.jobSnap;
            }
            if (!snap.exists) throw new Error("Commessa non trovata.");
            const data = snap.data() as JobOrder;
            pulseTargets.add(itemRef.id);
            if (data.ordinePF) pulseTargets.add(data.ordinePF);

            const phs = [...(data.phases || [])];
            let modified = false;

            const operatorIdsToPulse: Set<string> = new Set();

            phs.forEach((p, idx) => {
                // Saltiamo solo le fasi di produzione centrali (lasciando intatte PREPARAZIONE e QLTY_PACK)
                if (isProductionPhase(p.type, phaseTypes) && p.status !== 'completed' && p.status !== 'skipped') {
                    // Chiudiamo eventuali workPeriods aperti
                    const updatedWPs = (p.workPeriods || []).map(wp => {
                        if (wp.end === null) {
                            operatorIdsToPulse.add(wp.operatorId);
                            return { ...wp, end: new Date(), reason: 'Fast-Forward' };
                        }
                        return wp;
                    });

                    phs[idx] = {
                        ...p,
                        status: 'skipped', // New Policy: Use 'skipped' instead of 'completed'
                        workPeriods: updatedWPs,
                        forced: true,
                        paper_tracked: true
                    };
                    modified = true;
                }
            });

            if (!modified) throw new Error("Nessuna fase di produzione da saltare trovata.");

            // Aggiorniamo la material readiness per le fasi successive (Quality/Packaging)
            const dependsOnPreparation = resolveDepartmentDependsOnPreparation(data.department, departments);
            const updatedPhases = updatePhasesMaterialReadiness(phs, { dependsOnPreparation, phaseTypes });

            const updates: any = {
                phases: normalizePhasesForFirestore(updatedPhases),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            const currentStatusLower = String(data.status || '').toLowerCase().trim();
            const isAlreadyShipped =
                ['spedita', 'spedito', 'shipped'].includes(currentStatusLower) ||
                Boolean(data.packingListId);

            if (!isAlreadyShipped) {
                const isExplicitlyClosed =
                    ['chiuso', 'completed', 'closed'].includes(currentStatusLower) ||
                    data.forcedCompletion === true;
                const evalStatus = getDerivedJobStatus(
                    { ...data, status: isExplicitlyClosed ? data.status : '', phases: updatedPhases },
                    phaseTypes
                );
                updates.status = evalStatus;
                if (evalStatus === 'CHIUSO' && !data.overallEndTime) {
                    updates.overallEndTime = new Date();
                }
            }

            const resolvedFastForwardChildRefs: admin.firestore.DocumentReference[] = [];
            if (isGroup) {
                for (const childId of (data.jobOrderIds || [])) {
                    const lookup = await getJobOrderRefAndSnap(childId, transaction);
                    if (lookup.jobSnap.exists) {
                        resolvedFastForwardChildRefs.push(lookup.jobRef);
                    }
                }
            }

            transaction.update(itemRef, updates);

            // Se è un gruppo, propaghiamo alle commesse figlie
            for (const childRef of resolvedFastForwardChildRefs) {
                transaction.update(childRef, updates);
            }

            const pulseNow = Date.now();
            for (const kickedOpId of Array.from(operatorIdsToPulse)) {
                transaction.update(adminDb.collection('operators').doc(kickedOpId), {
                    stato: 'inattivo',
                    activePhaseName: null,
                    activeJobId: null,
                    activeJobDocId: null,
                    activeSessionStart: null,
                    syncPulse: pulseNow,
                });
            }
        });

        await bumpMrpSyncVersion('jobsBom', 'scan-job:fastForwardProductionPhases');
        revalidatePath('/scan-job');
        revalidatePath('/admin/production-console');
        await pulseOperatorsForJob(Array.from(pulseTargets));

        return { success: true, message: "Fast-Forward completato. La commessa è ora pronta per il Collaudo/Packaging." };
    } catch (e) {
        console.error("Error in fastForwardToPackaging:", e);
        return { success: false, message: e instanceof Error ? e.message : "Errore durante il salto produzione." };
    }
}


export async function resolveJobProblem(jobId: string, uid: string): Promise<{ success: boolean; message: string }> {
    try {
        await ensureAdmin(uid);
        const isGroup = jobId.startsWith('group-');
        let itemRef: admin.firestore.DocumentReference;
        const candidateJobIds = new Set<string>([jobId]);
        if (isGroup) {
            itemRef = adminDb.collection("workGroups").doc(jobId);
        } else {
            const lookup = await getJobOrderRefAndSnap(jobId);
            itemRef = lookup.jobRef;
            candidateJobIds.add(itemRef.id);
        }

        const unlockData = {
            isProblemReported: false,
            isSuspended: false,
            problemType: admin.firestore.FieldValue.delete(),
            problemNotes: admin.firestore.FieldValue.delete(),
            problemReportedBy: admin.firestore.FieldValue.delete()
        };

        await itemRef.update(unlockData);

        if (isGroup) {
            const gSnap = await itemRef.get();
            if (gSnap.exists) {
                const gData = gSnap.data() as WorkGroup;
                const batch = adminDb.batch();
                (gData.jobOrderIds || []).forEach(id => {
                    candidateJobIds.add(id);
                    batch.update(adminDb.collection("jobOrders").doc(id), unlockData);
                });
                await batch.commit();
            }
        }

        // FASE 120-BIS: Chiude in modo sincronizzato le eventuali segnalazioni aperte in productionProblemReports
        try {
            const idsToClose = Array.from(candidateJobIds).filter(Boolean).slice(0, 30);
            if (idsToClose.length > 0) {
                const reportsSnap = await adminDb
                    .collection('productionProblemReports')
                    .where('jobId', 'in', idsToClose)
                    .get();
                const openDocs = reportsSnap.docs.filter((d) => d.data()?.status === 'open');
                if (openDocs.length > 0) {
                    const resolvedAt = new Date().toISOString();
                    const closeBatch = adminDb.batch();
                    openDocs.forEach((doc) => {
                        closeBatch.update(doc.ref, {
                            status: 'resolved',
                            resolvedAt,
                            resolvedBy: uid,
                        });
                    });
                    await closeBatch.commit();
                }
            }
        } catch (syncErr) {
            console.warn('[resolveJobProblem] Errore non bloccante nella chiusura productionProblemReports:', syncErr);
        }

        revalidatePath('/admin/production-console');
        revalidatePath('/admin/non-conformity-reports');
        return { success: true, message: "Problema segnato come risolto." };
    } catch (e) {
        return { success: false, message: "Errore durante la risoluzione del problema." };
    }
}

export async function getRawMaterialByCode(code: string | undefined): Promise<RawMaterial | { error: string; title?: string }> {
    const trimmed = (code || '').trim();
    if (!trimmed) return { error: `Il codice inserito è vuoto.`, title: 'Codice Vuoto' };
    const snap = await adminDb.collection("rawMaterials").where("code_normalized", "==", trimmed.toLowerCase()).get();
    let materialDoc = snap.empty ? null : snap.docs[0];
    if (!materialDoc) {
        // FASE 119-BIS: fallback su `code` esatto (trim/uppercase) per materiali appena importati o privi di code_normalized
        const upper = trimmed.toUpperCase();
        const candidates = Array.from(new Set([trimmed, upper]));
        const fallbackSnap = await adminDb.collection("rawMaterials").where("code", "in", candidates).limit(1).get();
        if (!fallbackSnap.empty) materialDoc = fallbackSnap.docs[0];
    }
    if (!materialDoc) return { error: `Materia prima "${trimmed}" non trovata a sistema.`, title: 'Materiale non Trovato' };
    const materialData = { ...materialDoc.data(), id: materialDoc.id } as RawMaterial;

    // Fetch withdrawals for hydration (SSoT)
    const wSnap = await adminDb.collection("materialWithdrawals").where("materialId", "==", materialData.id).get();
    // Ensure timestamps are handled if any exist (safety)
    const withdrawals = wSnap.docs.map(doc => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) } as any));

    const hydratedMaterial = hydrateMaterialWithWithdrawals(materialData, withdrawals);

    // TASSATIVO: Assicura che l'array batches sia espressamente popolato e serializzato
    const finalPayload = JSON.parse(JSON.stringify(hydratedMaterial));

    return finalPayload;
}

export async function getJobOrderById(id: string): Promise<JobOrder | null> {
    if (!id || typeof id !== 'string') return null;
    const isGroup = id.startsWith('group-');
    let snap;
    let finalId = id;
    if (isGroup) {
        snap = await adminDb.collection('workGroups').doc(id).get();
    } else {
        const lookup = await getJobOrderRefAndSnap(id);
        snap = lookup.jobSnap;
        finalId = snap.id;
    }
    if (!snap.exists) return null;
    const data = convertTimestampsToDates(snap.data()) as any;
    data.id = finalId;
    if (isGroup) {
        const group = data as WorkGroup;
        return {
            id: group.id, cliente: group.cliente, qta: group.totalQuantity, department: group.department, details: group.details, ordinePF: group.jobOrderPFs?.join(', ') || 'Gruppo',
            numeroODL: group.numeroODL || 'N/D', numeroODLInterno: group.numeroODLInterno || 'N/D', dataConsegnaFinale: group.dataConsegnaFinale || 'N/D',
            postazioneLavoro: 'Multi-Commessa', phases: group.phases || [], overallStartTime: group.overallStartTime, overallEndTime: group.overallEndTime,
            isProblemReported: group.isProblemReported, problemType: group.problemType, problemNotes: group.problemNotes, problemReportedBy: group.problemReportedBy,
            status: group.status, workCycleId: group.workCycleId, workGroupId: group.id, jobOrderIds: group.jobOrderIds, jobOrderPFs: group.jobOrderPFs
        } as any;
    }
    return data as JobOrder;
}

export async function verifyAndGetJobOrder(scannedData: { ordinePF: string; codice: string; qta: string; }): Promise<JobOrder | { error: string; title?: string }> {
    const scannedCode = String(scannedData.ordinePF || '').replace(/[\r\n\t\x00-\x1F\x7F]+/g, '').trim();
    if (!scannedCode) return { error: 'ID Commessa non valido.', title: 'Errore' };

    // NUCLEAR FIX: SSoT 'ordinePF' for QR SCANS (predilige commessa attiva dell'anno corrente)
    let querySnap = await adminDb.collection('jobOrders')
        .where('ordinePF', '==', scannedCode)
        .get();

    // FASE 117-BIS: Fallback sicuro per separatori / <-> - e maiuscole da etichette/pistole
    if (querySnap.empty) {
        const candidates = Array.from(
            new Set(
                [
                    scannedCode.toUpperCase(),
                    scannedCode.replace(/-/g, '/'),
                    scannedCode.replace(/-/g, '/').toUpperCase(),
                    scannedCode.replace(/\//g, '-'),
                    scannedCode.replace(/\//g, '-').toUpperCase(),
                ].filter((c) => c && c !== scannedCode)
            )
        );
        for (const candidate of candidates) {
            const altSnap = await adminDb.collection('jobOrders')
                .where('ordinePF', '==', candidate)
                .get();
            if (!altSnap.empty) {
                querySnap = altSnap;
                break;
            }
        }
    }

    if (querySnap.empty) {
        return { error: `Commessa "${scannedCode}" non trovata (Ricerca esatta fallita).`, title: 'Errore SSoT' };
    }

    let jobSnap = querySnap.docs[0];
    if (querySnap.docs.length > 1) {
        const finishedStatuses = ['completed', 'CHIUSO', 'FINE PRODUZIONE', 'FINE_PRODUZIONE', 'SPEDITA', 'Spedito', 'shipped'];
        const activeDoc = querySnap.docs.find(d => !finishedStatuses.includes(d.data().status));
        if (activeDoc) {
            jobSnap = activeDoc;
        } else {
            const sorted = [...querySnap.docs].sort((a, b) => {
                const yearA = a.data().annoCompetenza || 0;
                const yearB = b.data().annoCompetenza || 0;
                return yearB - yearA;
            });
            jobSnap = sorted[0];
        }
    }

    let job = convertTimestampsToDates(jobSnap.data()) as JobOrder;
    job.id = jobSnap.id;

    if (['planned', 'IN_ATTESA', 'In Pianificazione', 'IN_PIANIFICAZIONE'].includes(job.status)) {
        return { error: `La commessa ${job.ordinePF || scannedCode} è in pianificazione e non può essere lavorata. Rivolgiti al responsabile.`, title: 'Commessa non Avviata' };
    }

    // Enchancement: Fetch attachments from Article if not present on JobOrder
    if (!job.attachments || job.attachments.length === 0) {
        if (job.details) {
            const articleSnap = await adminDb.collection("articles").where("code", "==", job.details).limit(1).get();
            if (!articleSnap.empty) {
                const articleData = articleSnap.docs[0].data() as any;
                if (articleData.attachments) {
                    job.attachments = articleData.attachments;
                }
            }
        }
    }

    if (job.workGroupId) {
        const group = await getJobOrderById(job.workGroupId);
        if (group) return JSON.parse(JSON.stringify(group));
    }
    return JSON.parse(JSON.stringify(job));
}

/**
 * FASE 99-BIS: Fase di SOLA LETTURA per l'evasione impegni BOM in transazione.
 * Esegue tutte le transaction.get sulle commesse PRIMA di qualsiasi scrittura e calcola in memoria
 * le BOM aggiornate (match per codice materiale e/o per tipo). Le scritture vanno applicate
 * dal chiamante alla fine della transazione tramite applyJobBOMResolutionWrites.
 */
type JobBOMResolutionWrite = { jobRef: admin.firestore.DocumentReference; billOfMaterials: JobBillOfMaterialsItem[] };

async function fetchMaterialTypesMapForJobs(
    jobs: Array<Pick<JobOrder, 'billOfMaterials'> | null | undefined>,
    excludeCodes: ReadonlyArray<string> = []
): Promise<Map<string, string>> {
    const { uppercaseCodes } = extractBomMaterialCodes(jobs, {
        onlyPending: true,
        excludeCodes,
    });
    if (uppercaseCodes.length === 0) return new Map();

    return resolveMaterialTypesByCodes({
        codes: uppercaseCodes,
        fetchByNormalizedChunk: async (normChunk) => {
            const snap = await adminDb
                .collection('rawMaterials')
                .where('code_normalized', 'in', normChunk)
                .select('code', 'code_normalized', 'type')
                .get();
            return snap.docs.map((d) => d.data() as { code?: string; code_normalized?: string; type?: string });
        },
        fetchByExactCodeChunk: async (codeChunk) => {
            const snap = await adminDb
                .collection('rawMaterials')
                .where('code', 'in', codeChunk)
                .select('code', 'code_normalized', 'type')
                .get();
            return snap.docs.map((d) => d.data() as { code?: string; code_normalized?: string; type?: string });
        },
    });
}

async function collectJobBOMResolutionWrites(
    jobIds: string[],
    materialCode: string,
    materialTypesToExtinguish: string[],
    transaction: admin.firestore.Transaction
): Promise<JobBOMResolutionWrite[]> {
    const uniqueIds = Array.from(new Set((jobIds || []).filter(Boolean)));
    if (uniqueIds.length === 0) return [];

    const targetCode = (materialCode || '').trim().toUpperCase();
    const typesToMatch = (materialTypesToExtinguish || []).map(t => (t || '').toUpperCase()).filter(Boolean);

    // TUTTE le letture transazionali delle commesse prima di qualsiasi scrittura
    const lookups = [];
    for (const rawId of uniqueIds) {
        lookups.push(await getJobOrderRefAndSnap(rawId, transaction));
    }

    const jobEntries = lookups
        .filter(({ jobSnap }) => jobSnap.exists)
        .map(({ jobRef, jobSnap }) => ({
            jobRef,
            jobData: jobSnap.data() as JobOrder,
        }))
        .filter(({ jobData }) => Array.isArray(jobData.billOfMaterials) && jobData.billOfMaterials.length > 0);

    if (jobEntries.length === 0) return [];

    // Query mirata non transazionale solo sui codici BOM pendenti (chunk <= 30, zero full-scan rawMaterials)
    const typeMap = typesToMatch.length > 0
        ? await fetchMaterialTypesMapForJobs(
            jobEntries.map((e) => e.jobData),
            targetCode ? [targetCode] : []
        )
        : new Map<string, string>();

    const writesByPath = new Map<string, JobBOMResolutionWrite>();
    for (const { jobRef, jobData } of jobEntries) {
        if (writesByPath.has(jobRef.path)) continue;

        let modified = false;
        const updatedBOM = (jobData.billOfMaterials || []).map(item => {
            const compCode = (item.component || '').trim().toUpperCase();
            const alreadyWithdrawn = item.status === 'withdrawn' && item.withdrawn;
            if (alreadyWithdrawn) return item;
            const codeMatch = !!targetCode && compCode === targetCode;
            const compType = typeMap.get(compCode);
            const typeMatch = !!compType && typesToMatch.includes(compType);
            if (codeMatch || typeMatch) {
                modified = true;
                return { ...item, status: 'withdrawn' as const, withdrawn: true };
            }
            return item;
        });

        if (modified) writesByPath.set(jobRef.path, { jobRef, billOfMaterials: updatedBOM });
    }

    return Array.from(writesByPath.values());
}

function applyJobBOMResolutionWrites(writes: JobBOMResolutionWrite[], transaction: admin.firestore.Transaction) {
    writes.forEach(w => transaction.update(w.jobRef, { billOfMaterials: w.billOfMaterials }));
}

export async function isOperatorActiveOnAnyJob(
    opId: string,
    currentJobId: string
): Promise<{ available: boolean; activeJobId?: string | null; activePhaseName?: string | null }> {
    try {
        const docSnap = await adminDb.collection("operators").doc(opId).get();
        if (docSnap.exists) {
            const data = docSnap.data();
            if (!data || !data.activeJobId || !data.activePhaseName) {
                return { available: true };
            }
            // Se l'operatore è 'in pausa' o 'inattivo' (es. dopo reopenOperatorPhase o abbandono), NON bloccare!
            if (data.stato === 'in pausa' || data.stato === 'inattivo') {
                return { available: true };
            }
            // Confronto normalizzato case-insensitive ignorando differenza tra '/' e '-'
            if (
                areJobIdsEquivalent(data.activeJobId, currentJobId) ||
                (data.activeJobDocId && areJobIdsEquivalent(data.activeJobDocId, currentJobId))
            ) {
                return { available: true };
            }
            return {
                available: false,
                activeJobId: data.activeJobId,
                activePhaseName: data.activePhaseName,
            };
        }
        return { available: true };
    } catch (error) {
        console.error("Error in isOperatorActiveOnAnyJob:", error);
        return { available: true };
    }
}

/**
 * FASE 76: Server Action di Auto-Healing per "Abbandona Commessa":
 * Chiude eventuali workPeriods aperti (end === null) dell'operatore prima di azzerare
 * activeJobId e activePhaseName sul documento operatore.
 */
export async function abandonOperatorActiveJob(
    rawOpId: string,
    currentJobId?: string | null
): Promise<{ success: boolean; error?: string }> {
    try {
        const verifiedOp = await requireAuthenticatedOperator();
        const isSelf =
            !rawOpId ||
            rawOpId === verifiedOp.id ||
            (Boolean(verifiedOp.uid) && rawOpId === verifiedOp.uid);
        if (!isSelf && !isAdminOrSupervisor(verifiedOp)) {
            return { success: false, error: 'Permessi insufficienti per sbloccare un altro operatore.' };
        }
        const opId = isSelf ? verifiedOp.id : rawOpId;
        const { phaseTypes, departments } = await loadPhaseRuntimeContext();
        const now = new Date();
        const opRef = adminDb.collection('operators').doc(opId);
        const opDocSnap = await opRef.get();
        const opDocData = opDocSnap.exists ? (opDocSnap.data() as any) : null;

        // 1. Pre-scoperta candidati (lookup mirato prima del fallback ristretto)
        const targetedCandidateIds = Array.from(
            new Set([currentJobId, opDocData?.activeJobDocId, opDocData?.activeJobId].filter(Boolean) as string[])
        );
        const candidateMap = new Map<string, { ref: admin.firestore.DocumentReference; isGroupDoc: boolean }>();

        for (const candidateId of targetedCandidateIds) {
            const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, candidateId);
            if (itemSnap.exists) {
                candidateMap.set(itemRef.path, {
                    ref: itemRef,
                    isGroupDoc: itemRef.parent.id === 'workGroups' || candidateId.startsWith('group-'),
                });
            }
        }

        if (candidateMap.size === 0 && targetedCandidateIds.length === 0) {
            const [activeJobsSnap, activeGroupsSnap] = await Promise.all([
                adminDb.collection('jobOrders').where('status', 'in', ACTIVE_TIMER_STATUSES).get(),
                adminDb.collection('workGroups').where('status', 'in', ACTIVE_TIMER_STATUSES).get(),
            ]);

            for (const doc of activeJobsSnap.docs) {
                const jData = doc.data();
                const hasOpenWp = (jData.phases || []).some((p: any) =>
                    (p.workPeriods || []).some((wp: any) => wp && wp.operatorId === opId && wp.end === null)
                );
                if (hasOpenWp) {
                    candidateMap.set(doc.ref.path, { ref: doc.ref, isGroupDoc: false });
                }
            }

            for (const doc of activeGroupsSnap.docs) {
                const gData = doc.data();
                const hasOpenWp = (gData.phases || []).some((p: any) =>
                    (p.workPeriods || []).some((wp: any) => wp && wp.operatorId === opId && wp.end === null)
                );
                if (hasOpenWp) {
                    candidateMap.set(doc.ref.path, { ref: doc.ref, isGroupDoc: true });
                }
            }
        }

        await adminDb.runTransaction(async (transaction) => {
            const candidates = Array.from(candidateMap.values());
            const [opTxSnap, ...candidateSnaps] = await Promise.all([
                transaction.get(opRef),
                ...candidates.map((c) => transaction.get(c.ref)),
            ]);

            const childRefMap = new Map<string, admin.firestore.DocumentReference>();
            const pendingDocUpdates: Array<{
                ref: admin.firestore.DocumentReference;
                payload: Record<string, any>;
                childIds: string[];
            }> = [];

            for (let i = 0; i < candidates.length; i++) {
                const c = candidates[i];
                const snap = candidateSnaps[i];
                if (!snap.exists) continue;
                const docData = snap.data() as any;
                const phases = Array.isArray(docData.phases) ? [...docData.phases] : [];
                let modified = false;

                for (const p of phases) {
                    if (!Array.isArray(p.workPeriods)) continue;
                    let closedInPhase = false;
                    for (const wp of p.workPeriods) {
                        if (wp && wp.operatorId === opId && wp.end === null) {
                            wp.end = now;
                            wp.reason = wp.reason || 'Abbandono Commessa';
                            closedInPhase = true;
                            modified = true;
                        }
                    }
                    if (closedInPhase && !p.workPeriods.some((wp: any) => wp && wp.end === null)) {
                        if (p.status === 'in-progress') {
                            p.status = 'paused';
                            p.pauseReason = p.pauseReason || 'Abbandono Commessa';
                        }
                    }
                }

                if (modified) {
                    const dependsOnPreparation = resolveDepartmentDependsOnPreparation(docData.department, departments);
                    const updatedPhases = updatePhasesMaterialReadiness(phases, { dependsOnPreparation, phaseTypes });
                    const newStatus = getOverallStatus({ ...docData, phases: updatedPhases }, phaseTypes);
                    const payload: Record<string, any> = {
                        phases: normalizePhasesForFirestore(updatedPhases),
                        status: newStatus,
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    };
                    const childIds =
                        c.isGroupDoc && Array.isArray(docData.jobOrderIds)
                            ? (docData.jobOrderIds as string[]).filter(Boolean)
                            : [];
                    for (const cid of childIds) {
                        const childRef = adminDb.collection('jobOrders').doc(cid.replace(/\//g, '-'));
                        childRefMap.set(childRef.path, childRef);
                    }
                    pendingDocUpdates.push({ ref: c.ref, payload, childIds });
                }
            }

            // Tutte le letture dei figli di gruppo prima di qualsiasi scrittura
            const childEntries = Array.from(childRefMap.values());
            const childSnaps = childEntries.length > 0
                ? await Promise.all(childEntries.map((r) => transaction.get(r)))
                : [];
            const existingChildPaths = new Set(
                childEntries
                    .filter((_, idx) => childSnaps[idx]?.exists)
                    .map((r) => r.path)
            );

            // --- WRITES (solo dopo tutte le letture transazionali) ---
            for (const entry of pendingDocUpdates) {
                transaction.update(entry.ref, entry.payload);
                for (const cid of entry.childIds) {
                    const childRef = adminDb.collection('jobOrders').doc(cid.replace(/\//g, '-'));
                    if (existingChildPaths.has(childRef.path)) {
                        transaction.update(childRef, entry.payload);
                    }
                }
            }

            if (opTxSnap.exists) {
                transaction.update(opRef, {
                    activeJobId: null,
                    activeJobDocId: null,
                    activePhaseName: null,
                    activeSessionStart: null,
                    stato: 'inattivo',
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                });
            }
        });

        revalidatePath('/scan-job');
        revalidatePath('/admin/production-console');
        return { success: true };
    } catch (error) {
        console.error("Error in abandonOperatorActiveJob:", error);
        return {
            success: false,
            error: error instanceof Error ? error.message : "Errore durante l'abbandono della commessa.",
        };
    }
}

export async function handlePhaseScanResult(
    jobId: string,
    phaseId: string,
    _clientOpId: string,
    isCompletion: boolean = false,
    anomalyData?: { hasAnomaly: boolean, anomalyType: string, anomalyNote?: string },
    packagingUpdates?: { jobId: string, actualQty: number }[]
): Promise<{ success: boolean; error?: string; message?: string }> {
    try {
        const verifiedOp = await requireAuthenticatedOperator();
        const opId = verifiedOp.id;
        const { globalSettings, phaseTypes, departments } = await loadPhaseRuntimeContext();
        if (!isCompletion) {
            // FASE 129-BIS & 144-B2: Lookup mirato + verifica/auto-healing coordinato in runTransaction
            const preOpRef = adminDb.collection('operators').doc(opId);
            const preOpSnap = await preOpRef.get();
            const preOpDataSnapshot = preOpSnap.exists ? (preOpSnap.data() as any) : null;
            const now = new Date();

            const targetedPrevId = preOpDataSnapshot?.activeJobDocId || preOpDataSnapshot?.activeJobId || null;
            const healCandidateMap = new Map<string, { ref: admin.firestore.DocumentReference; isGroupDoc: boolean }>();

            if (targetedPrevId) {
                const targetedLookup = await getItemRefAndSnap(adminDb, targetedPrevId);
                if (targetedLookup.itemSnap.exists) {
                    healCandidateMap.set(targetedLookup.itemRef.path, {
                        ref: targetedLookup.itemRef,
                        isGroupDoc:
                            targetedLookup.itemRef.parent.id === 'workGroups' ||
                            targetedLookup.itemRef.id.startsWith('group-'),
                    });
                }
            }

            if (healCandidateMap.size === 0) {
                const [activeJobsQuery, activeGroupsQuery] = await Promise.all([
                    adminDb.collection('jobOrders').where('status', 'in', ACTIVE_TIMER_STATUSES).get(),
                    adminDb.collection('workGroups').where('status', 'in', ACTIVE_TIMER_STATUSES).get(),
                ]);

                for (const doc of activeJobsQuery.docs) {
                    healCandidateMap.set(doc.ref.path, { ref: doc.ref, isGroupDoc: false });
                }
                for (const doc of activeGroupsQuery.docs) {
                    healCandidateMap.set(doc.ref.path, { ref: doc.ref, isGroupDoc: true });
                }
            }

            if (healCandidateMap.size > 0) {
                const preHealOutcome = await adminDb.runTransaction(async (transaction) => {
                    const candidates = Array.from(healCandidateMap.values());
                    const [freshOpSnap, ...candidateSnaps] = await Promise.all([
                        transaction.get(preOpRef),
                        ...candidates.map((c) => transaction.get(c.ref)),
                    ]);
                    const preOpData = freshOpSnap.exists ? (freshOpSnap.data() as any) : null;

                    const pendingHealUpdates: Array<{
                        ref: admin.firestore.DocumentReference;
                        payload: Record<string, any>;
                    }> = [];

                    for (let i = 0; i < candidates.length; i++) {
                        const c = candidates[i];
                        const docSnap = candidateSnaps[i];
                        if (!docSnap.exists) continue;
                        const docData = docSnap.data() as any;

                        const isSameDoc =
                            areJobIdsEquivalent(c.ref.id, jobId) ||
                            areJobIdsEquivalent(docData?.ordinePF, jobId);

                        let docModified = false;
                        const healedPhases = [...(docData?.phases || [])];

                        for (const p of healedPhases) {
                            for (const wp of (p.workPeriods || [])) {
                                if (wp && wp.operatorId === opId && wp.end === null) {
                                    if (isSameDoc && p.id === phaseId) continue;

                                    const isOperatorPausedOrIdle =
                                        !preOpData ||
                                        !preOpData.activePhaseName ||
                                        (!preOpData.activeJobId && !preOpData.activeJobDocId) ||
                                        preOpData.stato === 'in pausa' ||
                                        preOpData.stato === 'inattivo';

                                    const matchesOperatorActiveProfile =
                                        !isOperatorPausedOrIdle &&
                                        (areJobIdsEquivalent(preOpData.activeJobDocId, c.ref.id) ||
                                            areJobIdsEquivalent(preOpData.activeJobId, c.ref.id) ||
                                            areJobIdsEquivalent(preOpData.activeJobId, docData?.ordinePF)) &&
                                        preOpData.activePhaseName === p.name;

                                    if (isOperatorPausedOrIdle || isSameDoc || !matchesOperatorActiveProfile) {
                                        wp.end = now;
                                        wp.reason = wp.reason || 'Auto-Healing: chiusura periodo orfano';
                                        docModified = true;
                                    } else {
                                        const label = c.isGroupDoc
                                            ? `sul gruppo ${c.ref.id}`
                                            : `sulla commessa ${docData?.ordinePF || c.ref.id}`;
                                        return {
                                            blockedError: `Impossibile iniziare: hai già un'attività in corso ${label} (Fase: ${p.name}). Devi prima metterla in pausa o concluderla.`,
                                        };
                                    }
                                }
                            }

                            if (
                                docModified &&
                                p.status === 'in-progress' &&
                                !(p.workPeriods || []).some((wp: any) => wp && wp.end === null)
                            ) {
                                p.status = 'paused';
                                p.pauseReason = p.pauseReason || 'Auto-Healing';
                            }
                        }

                        if (docModified) {
                            const dependsOnPreparation = resolveDepartmentDependsOnPreparation(docData?.department, departments);
                            const updatedPhases = updatePhasesMaterialReadiness(healedPhases, { dependsOnPreparation, phaseTypes });
                            pendingHealUpdates.push({
                                ref: c.ref,
                                payload: {
                                    phases: normalizePhasesForFirestore(updatedPhases),
                                    status: getOverallStatus({ ...(docData || {}), phases: updatedPhases }, phaseTypes),
                                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                                },
                            });
                        }
                    }

                    for (const upd of pendingHealUpdates) {
                        transaction.update(upd.ref, upd.payload);
                    }

                    return {} as { blockedError?: string };
                });

                if (preHealOutcome.blockedError) {
                    return { success: false, error: preHealOutcome.blockedError, message: preHealOutcome.blockedError };
                }
            }
        }

        const isGroup = jobId.startsWith('group-');
        await adminDb.runTransaction(async (transaction) => {
            let itemRef;
            let snap;
            if (isGroup) {
                itemRef = adminDb.collection('workGroups').doc(jobId);
                snap = await transaction.get(itemRef);
            } else {
                const lookup = await getJobOrderRefAndSnap(jobId, transaction);
                itemRef = lookup.jobRef;
                snap = lookup.jobSnap;
            }
            if (!snap.exists) throw new Error("Commessa non trovata.");
            const opRef = adminDb.collection('operators').doc(opId);
            const opSnap = await transaction.get(opRef);
            const opData = opSnap.exists ? (opSnap.data() as any) : null;

            const data = snap.data() as any;
            const phs = [...(data.phases || [])];
            const idx = phs.findIndex(p => p.id === phaseId);

            if (idx === -1) throw new Error("Fase non trovata.");

            const dependsOnPreparation = resolveDepartmentDependsOnPreparation(data.department, departments);
            const liveReadinessPhases = updatePhasesMaterialReadiness(phs, { dependsOnPreparation, phaseTypes });
            assertCanWorkOnPhase(verifiedOp, liveReadinessPhases[idx], phaseTypes, {
                checkMaterialReady: !isCompletion,
            });

            if (isCompletion) {
                // Handle Completion: ordina sempre per sequence e applica short-circuit su isIndependent
                const { canComplete, blockingPhase } = checkPhaseCompletionEligibility(phs, phaseId, {
                    dependsOnPreparation,
                    phaseTypes,
                });

                if (!canComplete && blockingPhase) {
                    throw new Error(`Impossibile completare "${phs[idx].name}": la fase precedente "${blockingPhase.name}" è ancora attiva.`);
                }

                if (!Array.isArray(phs[idx].workPeriods)) {
                    phs[idx].workPeriods = [];
                }

                const myWorkPeriodIndex = phs[idx].workPeriods.findIndex((wp: any) => wp.operatorId === opId && wp.end === null);
                if (myWorkPeriodIndex !== -1) {
                    phs[idx].workPeriods[myWorkPeriodIndex].end = new Date();
                } else if (phs[idx].status !== 'paused') {
                    throw new Error("L'operatore non ha un periodo di lavoro aperto in questa fase.");
                }

                // If no one else is active, mark phase as completed
                let bomWrites: JobBOMResolutionWrite[] = [];
                if (!phs[idx].workPeriods.some((wp: any) => wp.end === null)) {
                    phs[idx].status = 'completed';

                    // ADDED: DUAL-DYNAMIC B (PHASE EXTINGUISHMENT)
                    // FASE 99-BIS, 104-BIS & 127-BIS: estinzione data-driven su fasi PREPARAZIONE e fasi PRODUZIONE con allowedMaterialTypes
                    if (phaseSupportsMaterialAssociation(phs[idx], phaseTypes) && phs[idx].allowedMaterialTypes && phs[idx].allowedMaterialTypes.length > 0) {
                        const typesToExtinguish = phs[idx].allowedMaterialTypes.filter((t: string) => {
                            const cfg = findMaterialTypeConfig(t, globalSettings);
                            return resolveTabletWithdrawalMode(cfg, t) !== 'session';
                        });
                        if (typesToExtinguish.length > 0) {
                            const jobIds = isGroup ? (data.jobOrderIds || []) : [jobId];
                            bomWrites = await collectJobBOMResolutionWrites(jobIds, '', typesToExtinguish, transaction);
                        }
                    }
                }

                const updatedPhases = updatePhasesMaterialReadiness(phs, { dependsOnPreparation, phaseTypes });
                const dummyJob = { ...data, phases: updatedPhases };
                const newStatus = getOverallStatus(dummyJob, phaseTypes);

                const updates: any = {
                    phases: normalizePhasesForFirestore(updatedPhases),
                    status: newStatus,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    ...(newStatus === 'CHIUSO' ? { overallEndTime: new Date() } : {})
                };

                // === FASE 24 & FASE 76: AUTOMAZIONE PASSAGGIO "SPEDITO" ALLA CHIUSURA PACKAGING ===
                const currentPhase = phs[idx];
                const finishingKind = resolveFinishingSubKind(currentPhase, phaseTypes);
                const isPackagingType =
                    finishingKind === 'packaging' ||
                    currentPhase?.id === 'packaging' ||
                    (currentPhase?.name && /imball|pack/i.test(currentPhase.name));
                const sortedPhases = [...phs].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
                const isLastSequence = (sortedPhases.length > 0 && sortedPhases[sortedPhases.length - 1].id === currentPhase?.id) ||
                    (phs.length > 0 && phs[phs.length - 1].id === currentPhase?.id);
                const isConditionA = Boolean(isPackagingType || isLastSequence);

                const isConditionB = newStatus === 'CHIUSO' ||
                    String(newStatus).toLowerCase() === 'chiuso' ||
                    String(newStatus).toLowerCase() === 'completed' ||
                    String(newStatus).toLowerCase() === 'closed';

                // Condizione C (Permessi Magazzino/Packing con cluster simmetrico MAG)
                const isConditionC = Boolean(
                    canManagePackingList(opData) || hasLogisticsDepartment(opData?.reparto)
                );

                if (isConditionA && isConditionB && isConditionC) {
                    updates.status = 'SPEDITA';
                    updates.lastStatusChange = admin.firestore.FieldValue.serverTimestamp();
                }

                // FASE 114: Riassegnazione automatica a oggi/settimana corrente se conclusa o spedita in anticipo
                if (!isGroup) {
                    const earlyCompletion = computeEarlyCompletionSchedulePatch(data as JobOrder, updates.status);
                    if (earlyCompletion.movedEarly) {
                        Object.assign(updates, earlyCompletion.patch);
                    }
                }

                // HANDLE ANOMALIES (Quality)
                if (anomalyData?.hasAnomaly) {
                    updates.hasAnomaly = true;
                    updates.anomalyType = anomalyData.anomalyType;
                    if (anomalyData.anomalyNote !== undefined) {
                        updates.anomalyNote = anomalyData.anomalyNote;
                    }
                }

                // HANDLE PACKAGING UPDATES (WorkGroup / Single Job)
                const resolvedGroupChildren: { ref: admin.firestore.DocumentReference; data: JobOrder }[] = [];
                if (isGroup && data.jobOrderIds) {
                    for (const childId of data.jobOrderIds) {
                        const lookup = await getJobOrderRefAndSnap(childId, transaction);
                        if (lookup.jobSnap.exists) {
                            resolvedGroupChildren.push({
                                ref: lookup.jobRef,
                                data: lookup.jobSnap.data() as JobOrder,
                            });
                        }
                    }
                }

                const resolvedPackagingOps: { ref: admin.firestore.DocumentReference; updates: any }[] = [];
                if (packagingUpdates && packagingUpdates.length > 0) {
                    assertValidPackagingUpdateTargets({
                        isGroup,
                        targetJobId: jobId,
                        targetDocId: itemRef.id,
                        targetOrdinePF: data.ordinePF || null,
                        groupChildIds: resolvedGroupChildren.map(c => c.ref.id),
                        groupChildPFs: resolvedGroupChildren.map(c => c.data.ordinePF || '').filter(Boolean),
                        packagingUpdates,
                    });

                    const allowedDocIds = new Set(
                        isGroup ? resolvedGroupChildren.map(c => c.ref.id) : [itemRef.id]
                    );

                    for (const update of packagingUpdates) {
                        const childLookup = await getJobOrderRefAndSnap(update.jobId, transaction);
                        const childRef = childLookup.jobRef;
                        const childSnap = childLookup.jobSnap;

                        if (!allowedDocIds.has(childRef.id)) {
                            throw new Error(
                                `Operazione negata: la commessa "${update.jobId}" non appartiene al target corrente.`
                            );
                        }

                        if (childSnap.exists) {
                            const childData = childSnap.data() as JobOrder;
                            const childUpdates: any = { qta: update.actualQty };

                            if (update.actualQty < childData.qta) {
                                childUpdates.hasAnomaly = true;
                                childUpdates.anomalyType = 'QTY_MISMATCH';
                                childUpdates.anomalyNote = `Quantità ridotta durante l'imballo: da ${childData.qta} a ${update.actualQty}`;
                            }
                            resolvedPackagingOps.push({ ref: childRef, updates: childUpdates });
                        }
                    }
                }

                // --- WRITES (solo dopo tutte le letture transazionali) ---
                applyJobBOMResolutionWrites(bomWrites, transaction);

                for (const pkgOp of resolvedPackagingOps) {
                    transaction.update(pkgOp.ref, pkgOp.updates);
                }

                transaction.update(itemRef, updates);

                for (const child of resolvedGroupChildren) {
                    const earlyChild = computeEarlyCompletionSchedulePatch(child.data, updates.status);
                    transaction.update(child.ref, {
                        ...updates,
                        ...(earlyChild.movedEarly ? earlyChild.patch : {}),
                    });
                }

                if (opSnap.exists) {
                    const finalStatusUpper = String(updates.status || '').toUpperCase().trim();
                    const isTerminal = ['CHIUSO', 'SPEDITA', 'SPEDITO', 'COMPLETED', 'SHIPPED'].includes(finalStatusUpper);
                    transaction.update(opRef, {
                        stato: 'inattivo',
                        activeJobId: isTerminal ? null : (data.ordinePF || jobId),
                        activeJobDocId: isTerminal ? null : itemRef.id,
                        activePhaseName: null,
                        activeSessionStart: null,
                    });
                }

            } else {
                // Handle Start/Join/Resume
                if (opData) {
                    // FASE 76: Se opData.stato === 'in pausa' o 'inattivo' (es. dopo reopenOperatorPhase), NON bloccare!
                    const isPausedOrIdle = opData.stato === 'in pausa' || opData.stato === 'inattivo';
                    if (!isPausedOrIdle && (opData.activeJobId || opData.activeJobDocId) && opData.activePhaseName) {
                        const isSameJob =
                            areJobIdsEquivalent(opData.activeJobDocId, itemRef.id) ||
                            areJobIdsEquivalent(opData.activeJobId, data.ordinePF) ||
                            areJobIdsEquivalent(opData.activeJobId, jobId) ||
                            areJobIdsEquivalent(opData.activeJobId, snap.id);

                        if (!isSameJob) {
                            throw new Error(`Impossibile iniziare: hai già un'attività in corso sulla commessa ${opData.activeJobId || opData.activeJobDocId} (Fase: ${opData.activePhaseName}). Devi prima metterla in pausa o concluderla.`);
                        }
                    }
                }

                // Auto-healing intra-commessa: chiudi eventuali workPeriods rimasti aperti per opId su altre fasi della stessa commessa
                phs.forEach((otherPhase, otherIdx) => {
                    if (otherIdx === idx || !Array.isArray(otherPhase.workPeriods)) return;
                    let closedOther = false;
                    otherPhase.workPeriods.forEach((wp: any) => {
                        if (wp && wp.operatorId === opId && wp.end === null) {
                            wp.end = new Date();
                            wp.reason = wp.reason || 'Cambio fase';
                            closedOther = true;
                        }
                    });
                    if (closedOther && otherPhase.status === 'in-progress' && !otherPhase.workPeriods.some((wp: any) => wp && wp.end === null)) {
                        otherPhase.status = 'paused';
                        otherPhase.pauseReason = otherPhase.pauseReason || 'Cambio fase';
                    }
                });

                phs[idx].status = 'in-progress';
                phs[idx].isEstimated = false;
                if (!phs[idx].workPeriods) phs[idx].workPeriods = [];

                const sessionStartDate = new Date();
                const existingOpenWp = phs[idx].workPeriods.find((wp: any) => wp.operatorId === opId && wp.end === null);
                if (!existingOpenWp) {
                    phs[idx].workPeriods.push({ start: sessionStartDate, end: null, operatorId: opId });
                }
                const resolvedSessionStart = existingOpenWp?.start
                    ? (existingOpenWp.start.toDate ? existingOpenWp.start.toDate() : new Date(existingOpenWp.start))
                    : sessionStartDate;

                const updatedPhases = updatePhasesMaterialReadiness(phs, { dependsOnPreparation, phaseTypes });
                const dummyJob = { ...data, phases: updatedPhases };
                const newStatus = getOverallStatus(dummyJob, phaseTypes);

                const startUpdates: any = {
                    phases: normalizePhasesForFirestore(updatedPhases),
                    status: newStatus,
                    overallStartTime: data.overallStartTime || sessionStartDate,
                    isSuspended: false,
                    isProblemReported: false,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                };

                if (data.hasMaterialShortage) {
                    startUpdates.hasMaterialShortage = false;
                }

                const resolvedStartChildRefs: admin.firestore.DocumentReference[] = [];
                if (isGroup && data.jobOrderIds) {
                    for (const childId of data.jobOrderIds) {
                        const lookup = await getJobOrderRefAndSnap(childId, transaction);
                        if (lookup.jobSnap.exists) {
                            resolvedStartChildRefs.push(lookup.jobRef);
                        }
                    }
                }

                transaction.update(itemRef, startUpdates);

                for (const childRef of resolvedStartChildRefs) {
                    transaction.update(childRef, startUpdates);
                }

                if (opSnap.exists) {
                    transaction.update(opRef, {
                        stato: 'attivo',
                        activeJobId: data.ordinePF || jobId,
                        activeJobDocId: itemRef.id,
                        activePhaseName: phs[idx].name,
                        activeSessionStart: !isNaN(resolvedSessionStart.getTime())
                            ? resolvedSessionStart.toISOString()
                            : sessionStartDate.toISOString(),
                    });
                }
            }
        });

        if (isCompletion) {
            try {
                let snap;
                if (jobId.startsWith('group-')) {
                    snap = await adminDb.collection('workGroups').doc(jobId).get();
                } else {
                    const lookup = await getJobOrderRefAndSnap(jobId);
                    snap = lookup.jobSnap;
                }
                const details = snap.data()?.details;
                if (details) {
                    await updateArticleHistoricalTimes(details);
                }
            } catch (histErr) {
                console.warn("Non-blocking error updating historical times:", histErr);
            }
        }

        await bumpMrpSyncVersion(isCompletion ? ['stock', 'jobsBom'] : 'jobsBom', 'scan-job:handlePhaseScanResult');
        revalidatePath('/scan-job');
        revalidatePath('/admin/production-console');
        revalidatePath('/admin/programmazione');
        revalidatePath('/operator/packing');
        return { success: true };
    } catch (error: any) {
        console.error("Error in handlePhaseScanResult:", error);
        const msg = error instanceof Error ? error.message : "Errore durante l'aggiornamento della fase.";
        return { success: false, error: msg, message: msg };
    }
}

export async function handlePhasePause(
    jobId: string,
    phaseId: string,
    _clientOpId: string,
    reason?: string,
    notes?: string
): Promise<{ success: boolean; error?: string; message?: string }> {
    try {
        const verifiedOp = await requireAuthenticatedOperator();
        const opId = verifiedOp.id;
        const { phaseTypes } = await loadPhaseRuntimeContext();
        const isGroup = jobId.startsWith('group-');
        let pauseProblemPayload: Omit<ProductionProblemReport, 'id'> | null = null;
        await adminDb.runTransaction(async (transaction) => {
            let itemRef;
            let snap;
            if (isGroup) {
                itemRef = adminDb.collection('workGroups').doc(jobId);
                snap = await transaction.get(itemRef);
            } else {
                const lookup = await getJobOrderRefAndSnap(jobId, transaction);
                itemRef = lookup.jobRef;
                snap = lookup.jobSnap;
            }
            if (!snap.exists) throw new Error("Commessa non trovata.");
            const data = snap.data() as any;
            const phs = [...(data.phases || [])];
            const idx = phs.findIndex(p => p.id === phaseId);

            if (idx === -1) throw new Error("Fase non trovata.");
            assertCanWorkOnPhase(verifiedOp, phs[idx], phaseTypes, { checkMaterialReady: false });

            // Tutte le letture prima delle scritture
            const opRef = adminDb.collection('operators').doc(opId);
            const opSnap = await transaction.get(opRef);

            const resolvedPauseChildRefs: admin.firestore.DocumentReference[] = [];
            if (isGroup && data.jobOrderIds) {
                for (const childId of data.jobOrderIds) {
                    const lookup = await getJobOrderRefAndSnap(childId, transaction);
                    if (lookup.jobSnap.exists) {
                        resolvedPauseChildRefs.push(lookup.jobRef);
                    }
                }
            }

            if (!Array.isArray(phs[idx].workPeriods)) {
                phs[idx].workPeriods = [];
            }

            const myWorkPeriodIndex = phs[idx].workPeriods.findIndex((wp: any) => wp.operatorId === opId && wp.end === null);
            if (myWorkPeriodIndex !== -1) {
                phs[idx].workPeriods[myWorkPeriodIndex].end = new Date();
                if (reason !== undefined) {
                    phs[idx].workPeriods[myWorkPeriodIndex].reason = reason;
                }
            }

            if (!phs[idx].workPeriods.some((wp: any) => wp.end === null)) {
                phs[idx].status = 'paused';
                if (reason !== undefined) {
                    phs[idx].pauseReason = reason;
                }
            }

            const operatorName = (opSnap.data() as any)?.nome || 'Operatore';
            const pauseSideEffects: Record<string, any> = {};

            if (reason === 'Manca Materiale') {
                phs[idx].materialStatus = 'missing';
                phs[idx].materialReady = false;

                pauseSideEffects.hasMaterialShortage = true;
                pauseSideEffects.isSuspended = true;
                pauseSideEffects.isProblemReported = true;
                pauseSideEffects.problemType = 'MANCA_MATERIALE';
                pauseSideEffects.problemReportedBy = operatorName;
                pauseSideEffects.problemNotes = notes || 'Segnalato automaticamente dalla pausa.';
            } else if (reason === 'Altro' && notes) {
                pauseSideEffects.isSuspended = true;
                pauseSideEffects.isProblemReported = true;
                pauseSideEffects.problemType = 'ALTRO';
                pauseSideEffects.problemReportedBy = operatorName;
                pauseSideEffects.problemNotes = notes;
            } else {
                const isAnyPhaseInProgress = phs.some((p: any) => p.status === 'in-progress');
                if (!isAnyPhaseInProgress) {
                    pauseSideEffects.isSuspended = true;
                }
            }

            const dummyJob = { ...data, phases: phs };
            const updateData: any = {
                phases: normalizePhasesForFirestore(phs),
                status: getOverallStatus(dummyJob, phaseTypes),
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                ...pauseSideEffects,
            };

            if (updateData.isProblemReported === true) {
                pauseProblemPayload = {
                    jobId: itemRef.id,
                    jobOrderPF: data.ordinePF || data.name || jobId,
                    phaseId: phs[idx].id || phaseId,
                    phaseName: phs[idx].name || phaseId,
                    problemType: updateData.problemType || (reason || 'ALTRO'),
                    operatorId: opId,
                    operatorName,
                    reportDate: new Date().toISOString(),
                    status: 'open',
                    source: 'phase_pause',
                    ...(updateData.problemNotes ? { notes: String(updateData.problemNotes) } : {}),
                };
            }

            transaction.update(itemRef, updateData);

            for (const childRef of resolvedPauseChildRefs) {
                transaction.update(childRef, updateData);
            }

            if (opSnap.exists) {
                transaction.update(opRef, {
                    stato: 'in pausa',
                    activeJobId: data.ordinePF || jobId,
                    activeJobDocId: itemRef.id,
                    activePhaseName: null,
                    activeSessionStart: null,
                });
            }
        });

        // FASE 120-BIS: Registra in modo non bloccante la segnalazione nel registro productionProblemReports
        if (pauseProblemPayload) {
            try {
                await adminDb.collection('productionProblemReports').add(pauseProblemPayload);
                revalidatePath('/admin/non-conformity-reports');
            } catch (reportErr) {
                console.warn('[handlePhasePause] Errore non bloccante nel salvataggio productionProblemReports:', reportErr);
            }
        }

        await bumpMrpSyncVersion('jobsBom', 'scan-job:handlePhasePause');
        revalidatePath('/scan-job');
        revalidatePath('/admin/production-console');
        return { success: true };
    } catch (error: any) {
        console.error("Error in handlePhasePause:", error);
        const msg = error instanceof Error ? error.message : "Errore durante la pausa della fase.";
        return { success: false, error: msg, message: msg };
    }
}


export async function markPhaseMaterialReady(jobId: string, phaseId: string, materialInfo: { materialCode: string, lotto?: string }) {
    const isGroup = jobId.startsWith('group-');
    try {
        await requireAuthenticatedOperator();
        await adminDb.runTransaction(async (transaction) => {
            let itemRef;
            let snap;
            if (isGroup) {
                itemRef = adminDb.collection('workGroups').doc(jobId);
                snap = await transaction.get(itemRef);
            } else {
                const lookup = await getJobOrderRefAndSnap(jobId, transaction);
                itemRef = lookup.jobRef;
                snap = lookup.jobSnap;
            }
            if (!snap.exists) throw new Error('Elemento non trovato.');
            const data = snap.data() as any;

            const nowTs = admin.firestore.Timestamp.now();
            const phs = (data.phases || []).map((p: any) =>
                p.id === phaseId
                    ? {
                        ...p,
                        materialReady: true,
                        // We still store a lightweight record for UI display in the PhaseCard
                        materialConsumptions: [...(p.materialConsumptions || []), {
                            materialCode: materialInfo.materialCode,
                            lottoBobina: materialInfo.lotto || '',
                            timestamp: nowTs
                        }]
                    }
                    : p
            );

            const normalizedPhases = normalizePhasesForFirestore(phs);
            const readyUpdate = {
                phases: normalizedPhases,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            };

            transaction.update(itemRef, readyUpdate);

            if (isGroup && data.jobOrderIds) {
                data.jobOrderIds.forEach((id: string) => {
                    transaction.update(adminDb.collection('jobOrders').doc(id), readyUpdate);
                });
            }
        });

        await bumpMrpSyncVersion('stock', 'scan-job:markPhaseMaterialReady');
        revalidatePath('/scan-job');
        revalidatePath('/admin/production-console');
        return { success: true };
    } catch (error) {
        console.error("Error in markPhaseMaterialReady:", error);
        return { success: false, message: 'Errore durante l\'aggiornamento dello stato materiale.' };
    }
}

export async function getLotInfoForMaterial(materialId: string): Promise<HydratedLotInfo[]> {
    if (!materialId) return [];
    const mSnap = await adminDb.collection("rawMaterials").doc(materialId).get();
    if (!mSnap.exists) return [];

    const matData = { id: mSnap.id, ...convertTimestampsToDates(mSnap.data()) } as RawMaterial;
    const wSnap = await adminDb.collection("materialWithdrawals").where("materialId", "==", materialId).get();
    const withdrawals = wSnap.docs.map(doc => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) } as any));
    const hydrated = hydrateMaterialWithWithdrawals(matData, withdrawals);

    return JSON.parse(JSON.stringify(extractHydratedLots(hydrated)));
}

export async function logTubiGuainaWithdrawal(
    formData: FormData,
    isFinished: boolean = false
): Promise<{ success: boolean; message: string; hydratedMaterial?: RawMaterial }> {
    const rawData = Object.fromEntries(formData.entries());
    const { materialId, jobId, jobOrderPF, quantity, unit, lotto } = rawData;

    try {
        const verifiedOp = await requireAuthenticatedOperator();
        const operatorId = verifiedOp.id;
        const globalSettings = await getGlobalSettings();
        let hydratedAfter: RawMaterial | undefined;

        await adminDb.runTransaction(async (t) => {
            const mRef = adminDb.collection("rawMaterials").doc(materialId as string);
            const sid = (jobId as string);
            const isGroup = sid.startsWith('group-');

            const [mSnap, wSnap, gSnap] = await Promise.all([
                t.get(mRef),
                t.get(adminDb.collection("materialWithdrawals").where("materialId", "==", materialId)),
                isGroup ? t.get(adminDb.collection('workGroups').doc(sid)) : Promise.resolve(null),
            ]);

            if (!mSnap.exists) throw new Error("Materiale non trovato.");
            const material = { id: mSnap.id, ...convertTimestampsToDates(mSnap.data()) } as RawMaterial;
            const withdrawals = wSnap.docs.map((d: any) => ({ id: d.id, ...convertTimestampsToDates(d.data()) }));

            const config = globalSettings.rawMaterialTypes.find(t => t.id === material.type) || {
                id: material.type,
                label: material.type,
                defaultUnit: material.unitOfMeasure,
                hasConversion: false
            } as any;

            const hydratedPre = hydrateMaterialWithWithdrawals(material, withdrawals, globalSettings);
            const targetLottoStr = lotto ? String(lotto).trim() : '';
            const residual = targetLottoStr ? getLotResidualSummary(hydratedPre, targetLottoStr) : null;
            const canonicalLotto = residual?.matchingBatches[0]?.lotto || (targetLottoStr || undefined);

            const qtyToUse = Number(quantity || 0);
            const unitToUse = (unit || material.unitOfMeasure) as any;

            if (!isFinished && qtyToUse <= 0) {
                throw new Error("La quantità prelevata deve essere maggiore di zero.");
            }

            // FASE 99: In modalità isFinished = true, prepareWithdrawalMovement ignora quantità client arrotondate
            // e calcola l'azzeramento SSoT esatto (residual.availableUnits / residual.availableWeightKg).
            const { unitsToChange, weightToChange, updatedBatches, usedLotto } = prepareWithdrawalMovement({
                material,
                config,
                withdrawals,
                quantity: qtyToUse,
                inputUom: unitToUse,
                lotto: canonicalLotto,
                isFinished,
            });

            const nowTs = admin.firestore.Timestamp.now();
            const wRef = adminDb.collection("materialWithdrawals").doc();
            const newWithdrawalDoc = {
                jobIds: [jobId],
                jobOrderPFs: [jobOrderPF],
                materialId: String(materialId),
                materialCode: material.code,
                consumedWeight: weightToChange,
                consumedUnits: unitsToChange,
                operatorId: String(operatorId || ''),
                withdrawalDate: nowTs,
                lotto: usedLotto,
                isFinal: isFinished,
                source: 'production'
            };

            const postState = finalizePostWithdrawalMaterialState(
                material,
                updatedBatches,
                withdrawals,
                { id: wRef.id, ...newWithdrawalDoc },
                globalSettings
            );
            hydratedAfter = postState.hydratedAfter;

            // --- EVASIONE IMPEGNATO (Floor Truth) ---
            // FASE 99-BIS: letture commesse PRIMA di qualsiasi scrittura
            let finalJobIds = [sid];
            if (isGroup && gSnap && gSnap.exists) {
                finalJobIds = (gSnap.data() as any).jobOrderIds || [];
            }
            const bomWrites = await collectJobBOMResolutionWrites(finalJobIds, material.code, [material.type], t);

            // --- WRITES (solo da qui in poi) ---
            t.update(mRef, {
                batches: postState.syncedBatches,
                stock: postState.currentStockUnits,
                currentStockUnits: postState.currentStockUnits,
                currentWeightKg: postState.currentWeightKg,
                updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            t.set(wRef, newWithdrawalDoc);
            applyJobBOMResolutionWrites(bomWrites, t);
        });

        await bumpMrpSyncVersion('stock', 'scan-job:logTubiGuainaWithdrawal');
        revalidatePath('/scan-job');
        revalidatePath('/manual-withdrawal');
        revalidatePath('/material-check');
        revalidatePath('/admin/production-console');
        return {
            success: true,
            message: isFinished ? "Lotto esaurito e scaricato." : "Scarico registrato.",
            hydratedMaterial: hydratedAfter ? JSON.parse(JSON.stringify(hydratedAfter)) : undefined,
        };
    } catch (e) {
        console.error("Log tubi/guaina error:", e);
        return { success: false, message: e instanceof Error ? e.message : "Errore scarico." };
    }
}

export async function findLastWeightForLotto(materialId: string | undefined, lotto: string): Promise<any> {
    const cleanLotto = (lotto || '').trim();
    if (!cleanLotto) return null;
    const targetNorm = normStockLot(cleanLotto);

    // Helper per costruire il payload SSoT idratato sul residuo reale (mai storico pre-prelievi)
    const buildHydratedLottoPayload = async (
        rawMaterial: RawMaterial,
        preferredPackaging?: { packagingId?: string; tareWeight?: number; tareName?: string }
    ) => {
        const wSnap = await adminDb
            .collection("materialWithdrawals")
            .where("materialId", "==", rawMaterial.id)
            .get();
        const withdrawals = wSnap.docs.map((doc) => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) } as any));
        const hydratedMaterial = hydrateMaterialWithWithdrawals(rawMaterial, withdrawals);
        const residual = getLotResidualSummary(hydratedMaterial, cleanLotto);
        // FASE 89: Seleziona l'ultimo sub-batch attivo con residuo (o l'ultimo cronologico), mai matchingBatches[0] esaurito
        const refBatch = residual.activeBatch || residual.matchingBatches[residual.matchingBatches.length - 1];

        return {
            material: JSON.parse(JSON.stringify(hydratedMaterial)),
            netWeight: Number(residual.availableWeightKg.toFixed(3)),
            availableUnits: residual.availableUnits,
            packagingId: refBatch?.packagingId || preferredPackaging?.packagingId || 'none',
            tareWeight: refBatch?.tareWeight ?? preferredPackaging?.tareWeight ?? 0,
            tareName: refBatch?.tareName || preferredPackaging?.tareName || '',
        };
    };

    return resolveLottoLookupTargeted<RawMaterial, any>({
        materialId,
        lotto: cleanLotto,
        normLotto: normStockLot,
        fetchMaterialById: async (id) => {
            const mSnap = await adminDb.collection("rawMaterials").doc(id).get();
            if (!mSnap.exists) return null;
            return { id: mSnap.id, ...convertTimestampsToDates(mSnap.data()) } as RawMaterial;
        },
        fetchApprovedInventoryRecordsByLotto: async (lottoStr) => {
            const candidates = chunkQueryValues([lottoStr, lottoStr.toUpperCase()], 30)[0] || [lottoStr];
            const snap = candidates.length === 1
                ? await adminDb
                    .collection("inventoryRecords")
                    .where("lotto", "==", candidates[0])
                    .where("status", "==", "approved")
                    .get()
                : await adminDb
                    .collection("inventoryRecords")
                    .where("lotto", "in", candidates)
                    .where("status", "==", "approved")
                    .get();
            return snap.docs.map((d) => ({ ...d.data(), id: d.id } as InventoryRecord));
        },
        buildPayload: buildHydratedLottoPayload,
        scanAllMaterialsFallback: async () => {
            // Solo quando materialId è assente (scansione diretta di un barcode lotto senza materiale noto)
            // FASE 150: prima query indicizzata lotCodesNormalized, poi fallback su indice leggero in cache (TTL 3 min) + rilettura live dei soli doc matchati.
            const materialsCol = adminDb.collection("rawMaterials");
            const { materials: candidateMaterials } = await resolveLotLookupCandidatesWithFallback<RawMaterial>({
                targetLot: targetNorm,
                fetchIndexedByLot: async (lotUpper) => {
                    const indexedSnap = await materialsCol
                        .where("lotCodesNormalized", "array-contains", lotUpper)
                        .limit(5)
                        .get();
                    return indexedSnap.docs.map(
                        (doc) => ({ id: doc.id, ...convertTimestampsToDates(doc.data()) } as RawMaterial)
                    );
                },
                fetchCachedLookupIndex: () => getCachedRawMaterialsLookupIndex(),
                fetchMaterialsByIds: async (ids) => {
                    const uniqueIds = Array.from(new Set(ids)).slice(0, 20);
                    if (uniqueIds.length === 0) return [];
                    const refs = uniqueIds.map((id) => materialsCol.doc(id));
                    const snaps = await adminDb.getAll(...refs);
                    return snaps
                        .filter((s) => s.exists)
                        .map((s) => ({ id: s.id, ...convertTimestampsToDates(s.data()) } as RawMaterial));
                },
            });

            let fallbackExhaustedPayload: any = null;

            for (const mData of candidateMaterials) {
                const hasMatchingBatch = (mData.batches || []).some((b) => normStockLot(b.lotto) === targetNorm);
                if (hasMatchingBatch) {
                    const payload = await buildHydratedLottoPayload(mData);
                    if ((payload.availableUnits || 0) > 0.001) {
                        return payload;
                    }
                    if (!fallbackExhaustedPayload) {
                        fallbackExhaustedPayload = payload;
                    }
                }
            }

            return fallbackExhaustedPayload;
        },
    });
}

export async function createWorkGroup(jobIds: string[], creatorId: string) {
    try {
        const verifiedOp = await requireAuthenticatedOperator();
        const resolvedCreatorId = verifiedOp.id || creatorId;
        const batch = adminDb.batch();
        const newGroupId = `group-${Date.now()}`;
        const groupRef = adminDb.collection("workGroups").doc(newGroupId);

        const jobSnaps = await Promise.all(jobIds.map(id => adminDb.collection("jobOrders").doc(id).get()));
        const jobs = jobSnaps.map(s => ({ ...s.data(), id: s.id } as JobOrder));

        const firstJob = jobs[0];
        if (!firstJob) throw new Error("Nessuna commessa valida.");

        const invalidJobs = jobs.filter(j => ['CHIUSO', 'FINE PRODUZIONE', 'FINE_PRODUZIONE', 'completed', 'shipped', 'closed'].includes(j.status));
        if (invalidJobs.length > 0) {
            throw new Error(`Impossibile raggruppare: la commessa ${invalidJobs[0].ordinePF} è in uno stato non compatibile (${invalidJobs[0].status}).`);
        }

        const totalQty = jobs.reduce((sum, j) => sum + (Number(j.qta) || 0), 0);
        const jobPFs = jobs.map(j => j.ordinePF);

        // REFINED LOGIC: ONLY COMMON AVAILABLE PHASES
        // We find phases that are present in ALL jobs and NOT completed in any job.
        const allPhases = jobs.map(j => j.phases || []);
        const firstJobPhases = allPhases[0] || [];

        const commonPhases = firstJobPhases
            .filter(p1 => {
                // Check if this phase exists in all other jobs
                const existsInAll = allPhases.every(jobPhs => jobPhs.some(p2 => p2.id === p1.id));
                if (!existsInAll) return false;

                // Check if it's NOT completed in ANY job (as per user requirement to exclude already done phases)
                const isCompletedAnywhere = allPhases.some(jobPhs => {
                    const match = jobPhs.find(p2 => p2.id === p1.id);
                    return match?.status === 'completed';
                });

                return !isCompletedAnywhere;
            })
            .sort((a, b) => a.sequence - b.sequence)
            .map(p1 => {
                let totalExpectedTime = 0;
                let hasValidTime = false;

                jobs.forEach(j => {
                    const matchedPhase = (j.phases || []).find(jp => jp.id === p1.id);
                    if (matchedPhase && typeof matchedPhase.expectedMinutesPerPiece === 'number') {
                        totalExpectedTime += matchedPhase.expectedMinutesPerPiece * (Number(j.qta) || 0);
                        hasValidTime = true;
                    }
                });

                const weightedExpectedMinutes = (hasValidTime && totalQty > 0)
                    ? (totalExpectedTime / totalQty)
                    : (p1.expectedMinutesPerPiece ?? 0);

                return {
                    ...p1,
                    status: 'pending' as const,
                    workPeriods: [],
                    materialConsumptions: [],
                    expectedMinutesPerPiece: weightedExpectedMinutes ?? 0
                };
            });

        if (commonPhases.length === 0) {
            throw new Error("Nessuna fase operativa comune disponibile per il concatenamento.");
        }

        const newGroup: any = {
            id: newGroupId,
            jobOrderIds: jobIds,
            jobOrderPFs: jobPFs,
            status: 'production',
            createdAt: admin.firestore.Timestamp.now(),
            createdBy: resolvedCreatorId,
            totalQuantity: totalQty,
            workCycleId: firstJob.workCycleId || '',
            department: firstJob.department,
            cliente: firstJob.cliente,
            details: firstJob.details,
            phases: commonPhases,
            numeroODLInterno: firstJob.numeroODLInterno || null,
            dataConsegnaFinale: firstJob.dataConsegnaFinale || '',
        };

        // SANITIZZAZIONE TOTALE preservando Timestamp nativi senza JSON.parse(JSON.stringify(...))
        const safeGroupPayload = sanitizeForFirestorePreservingTimestamps({
            ...newGroup,
            phases: normalizePhasesForFirestore(newGroup.phases),
            createdAt: admin.firestore.Timestamp.now(),
        });

        batch.set(groupRef, safeGroupPayload);
        jobIds.forEach(id => batch.update(adminDb.collection("jobOrders").doc(id), { workGroupId: newGroupId }));

        await batch.commit();
        revalidatePath('/admin/work-group-management');
        revalidatePath('/admin/production-console');
        return { success: true, workGroupId: newGroupId };
    } catch (e) {
        return { success: false, message: e instanceof Error ? e.message : "Errore creazione gruppo." };
    }
}
