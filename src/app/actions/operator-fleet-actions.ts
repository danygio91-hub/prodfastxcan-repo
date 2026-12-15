'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import admin from 'firebase-admin';
import { ensureAdmin } from '@/lib/server-auth';
import type { Department, JobOrder, JobPhase, Operator, OverallStatus, WorkGroup } from '@/types';
import { pulseOperatorsForJob } from '@/lib/job-sync-server';
import { areJobIdsEquivalent, getStartOfDayRome, parseRobustDate, serializeForClient } from '@/lib/utils';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import { getOverallStatus } from '@/lib/types';
import { getGlobalSettings } from '@/lib/settings-actions';
import { DEFAULT_GLOBAL_SETTINGS } from '@/lib/settings-types';
import {
  resolveDepartmentDependsOnPreparation,
  updatePhasesMaterialReadiness,
  type PhaseTypeConfig,
} from '@/lib/phase-utils';
import { getItemRefAndSnap } from '@/lib/firestore-utils';
import { updateArticleHistoricalTimes } from '@/lib/production-time-server-utils';
import { computeEarlyCompletionSchedulePatch } from '@/lib/early-completion-utils';
import { normalizePhasesForFirestore } from '@/lib/firestore-timestamp-server-utils';
import {
  checkPhaseReopenEligibility,
  computeJobStatusAfterPhaseReopen,
} from '@/lib/job-quick-detail-utils';

async function loadFleetPhaseRuntimeContext(): Promise<{
  phaseTypes: PhaseTypeConfig[];
}> {
  const globalSettings = await getGlobalSettings();
  return {
    phaseTypes: globalSettings?.phaseTypes || DEFAULT_GLOBAL_SETTINGS.phaseTypes,
  };
}

async function propagateGroupUpdatesToJobs(
  transaction: admin.firestore.Transaction,
  groupData: WorkGroup
) {
  if (!groupData.jobOrderIds || groupData.jobOrderIds.length === 0) return;

  const normalizedPhases = normalizePhasesForFirestore(groupData.phases || []);
  const updatePayload: Record<string, any> = {
    phases: normalizedPhases,
    status: groupData.status,
    overallStartTime: groupData.overallStartTime || null,
    overallEndTime: groupData.overallEndTime || null,
    isProblemReported: groupData.isProblemReported || false,
    problemType: (groupData as any).problemType || null,
    problemNotes: (groupData as any).problemNotes || null,
    problemReportedBy: (groupData as any).problemReportedBy || null,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  let hasMissing = false;
  const missingIds: string[] = [];

  for (const childId of groupData.jobOrderIds) {
    const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, childId, transaction);
    if (!itemSnap.exists) {
      console.warn(`[ANTI-BRICK] Commessa orfana rimossa dal gruppo ${groupData.id}: ${childId}`);
      hasMissing = true;
      missingIds.push(childId);
    } else {
      const childData = itemSnap.data() as JobOrder;
      const earlyChild = computeEarlyCompletionSchedulePatch(childData, groupData.status);
      transaction.update(itemRef, {
        ...updatePayload,
        ...(earlyChild.movedEarly ? earlyChild.patch : {}),
      });
    }
  }

  if (hasMissing && groupData.id) {
    const validIds = groupData.jobOrderIds.filter((id) => !missingIds.includes(id));
    transaction.update(adminDb.collection('workGroups').doc(groupData.id), {
      jobOrderIds: validIds,
    });
  }
}

export async function forcePauseOperators(
  jobId: string,
  operatorIdsToPause: string[],
  uid: string | undefined | null,
  reason?: string,
  notes?: string,
  customEndTimeIso?: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(uid);
    const { phaseTypes } = await loadFleetPhaseRuntimeContext();
    const now = new Date();
    let endDate = now;
    if (customEndTimeIso) {
      const parsedEnd = new Date(customEndTimeIso);
      if (isNaN(parsedEnd.getTime())) {
        throw new Error('Orario di chiusura personalizzato non valido.');
      }
      if (parsedEnd.getTime() > now.getTime()) {
        throw new Error("L'orario di chiusura non può essere nel futuro.");
      }
      endDate = parsedEnd;
    }

    const endTimestamp = admin.firestore.Timestamp.fromDate(endDate);
    const isGroup = jobId.startsWith('group-');
    const pulseNow = Date.now();
    const pulseTargets = new Set<string>([jobId]);
    let unlockedOrphanProfile = false;

    await adminDb.runTransaction(async (transaction: admin.firestore.Transaction) => {
      const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, jobId, transaction);
      const opSnaps = await Promise.all(
        operatorIdsToPause.map((opId) => transaction.get(adminDb.collection('operators').doc(opId)))
      );

      if (!itemSnap.exists) {
        // Sblocca comunque i profili operatore se la commessa è stata eliminata
        unlockedOrphanProfile = true;
        opSnaps.forEach((opSnap) => {
          if (opSnap.exists) {
            transaction.update(opSnap.ref, {
              stato: 'inattivo',
              activePhaseName: null,
              activeJobId: null,
              activeJobDocId: null,
              activeSessionStart: null,
              syncPulse: pulseNow,
            });
          }
        });
        return;
      }

      const itemData = itemSnap.data() as any;
      pulseTargets.add(itemRef.id);
      if (itemData.ordinePF) {
        pulseTargets.add(itemData.ordinePF);
      }

      const updatedPhases = (itemData.phases || []).map((phase: JobPhase) => {
        if (phase.status === 'in-progress') {
          const updatedWorkPeriods = (phase.workPeriods || []).map((wp) => {
            if (wp.end === null && operatorIdsToPause.includes(wp.operatorId)) {
              const wpStart = parseRobustDate(wp.start);
              if (customEndTimeIso && wpStart && endDate.getTime() < wpStart.getTime()) {
                throw new Error("L'orario di chiusura non può essere precedente all'inizio della timbratura.");
              }
              return { ...wp, end: endTimestamp, ...(reason !== undefined ? { reason } : {}) };
            }
            return wp;
          });
          const isAnyoneStillWorking = updatedWorkPeriods.some((wp) => wp.end === null);

          const newPhaseStatus = isAnyoneStillWorking ? 'in-progress' : ('paused' as const);
          const newPauseReason = isAnyoneStillWorking ? phase.pauseReason : reason;

          const updatedPhase: JobPhase = {
            ...phase,
            workPeriods: updatedWorkPeriods,
            status: newPhaseStatus,
            ...(newPauseReason !== undefined ? { pauseReason: newPauseReason } : {}),
          };

          if (reason === 'Manca Materiale') {
            updatedPhase.materialStatus = 'missing';
            updatedPhase.materialReady = false;
          }

          return updatedPhase;
        }
        return phase;
      });

      const normalizedPhases = normalizePhasesForFirestore(updatedPhases);

      const dummyJobForStatus = {
        ...itemData,
        phases: normalizedPhases,
        isProblemReported: reason === 'Manca Materiale' || (reason === 'Altro' && !!notes),
      };
      const newStatus = getOverallStatus(dummyJobForStatus, phaseTypes);

      const updatePayload: Record<string, any> = {
        phases: normalizedPhases,
        status: newStatus,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };

      if (reason === 'Manca Materiale') {
        updatePayload.isProblemReported = true;
        updatePayload.problemType = 'MANCA_MATERIALE';
        updatePayload.problemNotes = notes || "Sospeso forzatamente dall'Admin per mancanza materiale.";
        updatePayload.problemReportedBy = 'Admin';
      } else if (reason === 'Altro' && notes) {
        updatePayload.isProblemReported = true;
        updatePayload.problemType = 'ALTRO';
        updatePayload.problemNotes = notes;
        updatePayload.problemReportedBy = 'Admin';
      }

      if (isGroup) {
        await propagateGroupUpdatesToJobs(transaction, {
          ...itemData,
          phases: normalizedPhases,
          status: newStatus,
          ...(updatePayload.isProblemReported
            ? {
                isProblemReported: updatePayload.isProblemReported,
                problemType: updatePayload.problemType,
                problemNotes: updatePayload.problemNotes,
                problemReportedBy: updatePayload.problemReportedBy,
              }
            : {}),
        } as WorkGroup);
      }

      transaction.update(itemRef, updatePayload);

      opSnaps.forEach((opSnap) => {
        if (opSnap.exists) {
          transaction.update(opSnap.ref, {
            stato: 'inattivo',
            activePhaseName: null,
            activeJobId: null,
            activeJobDocId: null,
            activeSessionStart: null,
            syncPulse: pulseNow,
          });
        }
      });
    });

    if (!unlockedOrphanProfile) {
      await bumpMrpSyncVersion('jobsBom', 'operator-fleet:forcePauseOperators').catch(() => {});
    }
    revalidatePath('/admin/programmazione');
    revalidatePath('/admin/dashboard');
    await pulseOperatorsForJob(Array.from(pulseTargets));
    return {
      success: true,
      message: unlockedOrphanProfile
        ? 'Commessa non trovata su Firestore: profilo operatore sbloccato.'
        : 'Pausa forzata registrata con causale.',
    };
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : 'Errore.' };
  }
}

export async function getOperatorDashboardData(
  operatorId: string,
  activeJobId?: string | null,
  activePhaseName?: string | null,
  uid?: string | null
) {
  await ensureAdmin(uid);

  const startOfToday = getStartOfDayRome();

  const timeline: any[] = [];
  const activeOrPausedJobs: any[] = [];

  const ACTIVE_DASHBOARD_STATUSES = [
    'IN_PREPARAZIONE',
    'PRONTO_PROD',
    'IN_PRODUZIONE',
    'QLTY_PACK',
    'FINE_PRODUZIONE',
    'FINE PRODUZIONE',
    'paused',
    'suspended',
    'production',
    'In Lavorazione',
    'in-progress',
  ];

  // FASE 129-BIS: Interrogazioni mirate senza CHIUSO / In Pianificazione / In Attesa su jobOrders + workGroups
  const [opSnap, recentJobsSnap, activeJobsSnap, recentGroupsSnap, activeGroupsSnap] = await Promise.all([
    adminDb.collection('operators').doc(operatorId).get(),
    adminDb.collection('jobOrders').where('updatedAt', '>=', admin.firestore.Timestamp.fromDate(startOfToday)).get(),
    adminDb.collection('jobOrders').where('status', 'in', ACTIVE_DASHBOARD_STATUSES).get(),
    adminDb.collection('workGroups').where('updatedAt', '>=', admin.firestore.Timestamp.fromDate(startOfToday)).get(),
    adminDb.collection('workGroups').where('status', 'in', ACTIVE_DASHBOARD_STATUSES).get(),
  ]);

  const opProfile = opSnap.exists ? (opSnap.data() as Partial<Operator>) : null;
  const allDocs = new Map<string, { data: any; isGroup: boolean }>();
  recentJobsSnap.docs.forEach((d) => allDocs.set(d.id, { data: d.data(), isGroup: false }));
  activeJobsSnap.docs.forEach((d) => allDocs.set(d.id, { data: d.data(), isGroup: false }));
  recentGroupsSnap.docs.forEach((d) => allDocs.set(d.id, { data: d.data(), isGroup: true }));
  activeGroupsSnap.docs.forEach((d) => allDocs.set(d.id, { data: d.data(), isGroup: true }));

  const resolvedActiveJobDocId = opProfile?.activeJobDocId || null;
  const sanitizedActiveJobId = opProfile?.activeJobId
    ? decodeURIComponent(opProfile.activeJobId)
    : activeJobId
      ? decodeURIComponent(activeJobId)
      : null;
  const resolvedActivePhaseName = opProfile?.activePhaseName ?? activePhaseName ?? null;
  const lookupTarget = resolvedActiveJobDocId || sanitizedActiveJobId;

  if (lookupTarget && !allDocs.has(lookupTarget)) {
    const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, lookupTarget);
    if (itemSnap.exists) {
      allDocs.set(itemRef.id, { data: itemSnap.data(), isGroup: itemRef.id.startsWith('group-') });
    }
  }

  allDocs.forEach(({ data: jobData, isGroup }, id) => {
    // Evita duplicazione su job figli quando il workGroup genitore è già presente nella mappa
    if (!isGroup && jobData.workGroupId && allDocs.has(jobData.workGroupId)) {
      return;
    }

    try {
      const displayJobPF =
        jobData.ordinePF ||
        (Array.isArray(jobData.jobOrderPFs) ? jobData.jobOrderPFs.join(', ') : null) ||
        id;
      const matchesOperatorJob = Boolean(
        (resolvedActiveJobDocId && areJobIdsEquivalent(resolvedActiveJobDocId, id)) ||
          (sanitizedActiveJobId &&
            (areJobIdsEquivalent(sanitizedActiveJobId, id) ||
              areJobIdsEquivalent(sanitizedActiveJobId, jobData.ordinePF) ||
              areJobIdsEquivalent(sanitizedActiveJobId, displayJobPF)))
      );

      (jobData.phases || []).forEach((phase: any) => {
        let isOperatorActiveInPhase = false;

        (phase.workPeriods || []).forEach((wp: any, wpIndex: number) => {
          if (wp.operatorId === operatorId) {
            try {
              const wpStart = parseRobustDate(wp.start);
              const wpEnd = wp.end ? parseRobustDate(wp.end) : null;

              if (!wp.end) {
                isOperatorActiveInPhase = true;
              }

              if (wpStart && (!wp.end || wpStart >= startOfToday || (wpEnd && wpEnd >= startOfToday))) {
                timeline.push({
                  jobId: id,
                  jobOrderPF: displayJobPF,
                  details: jobData.details,
                  phaseId: phase.id,
                  phaseName: phase.name,
                  phaseStatus: phase.status,
                  workPeriodIndex: wpIndex,
                  start: wpStart.toISOString(),
                  end: wpEnd ? wpEnd.toISOString() : null,
                });
              }
            } catch (err) {
              console.error(`Errore nel parsing log per operatore ${operatorId} su job ${id}:`, err);
            }
          }
        });

        // Se è la fase ufficialmente agganciata dell'operatore oppure ha un workPeriod aperto
        if ((matchesOperatorJob && resolvedActivePhaseName && phase.name === resolvedActivePhaseName) || isOperatorActiveInPhase) {
          try {
            const calculateMs = (p: any) =>
              (p.workPeriods || []).reduce((acc: number, w: any) => {
                if (!w.start) return acc;
                try {
                  const start = parseRobustDate(w.start);
                  const end = w.end ? parseRobustDate(w.end) : new Date();
                  if (!start || !end) return acc;
                  return acc + Math.max(0, end.getTime() - start.getTime());
                } catch {
                  return acc;
                }
              }, 0);

            const detectedMinutes = calculateMs(phase) / 60000;
            const expectedMinutes = (phase.expectedMinutesPerPiece || 0) * (jobData.qta || jobData.totalQuantity || 0);

            if (!activeOrPausedJobs.some((j) => j.jobId === id && j.phaseId === phase.id)) {
              const openWp = (phase.workPeriods || []).find(
                (w: any) => w.operatorId === operatorId && w.end === null && w.start
              );
              const firstWpForOp =
                openWp || (phase.workPeriods || []).find((w: any) => w.operatorId === operatorId && w.start);
              let globalSessionStart = null;
              if (firstWpForOp && firstWpForOp.start) {
                try {
                  const stDate = parseRobustDate(firstWpForOp.start);
                  if (stDate) {
                    globalSessionStart = stDate.toISOString();
                  }
                } catch {}
              }

              activeOrPausedJobs.push({
                jobId: id,
                jobOrderPF: displayJobPF || jobData.cliente,
                details: jobData.details,
                phaseId: phase.id,
                phaseName: phase.name,
                phaseStatus: phase.status,
                expectedMinutes,
                detectedMinutes,
                sessionStart: globalSessionStart,
              });
            }
          } catch (err) {
            console.error(`Errore calcolo tempi fase ${phase.id} job ${id}:`, err);
          }
        }
      });
    } catch (jobErr) {
      console.error(`Errore elaborazione job ${id}:`, jobErr);
    }
  });

  timeline.sort((a, b) => new Date(b.start).getTime() - new Date(a.start).getTime());
  return { timeline, activeOrPausedJobs };
}

export async function editOperatorWorkPeriodTime(
  jobId: string,
  phaseId: string,
  workPeriodIndex: number,
  newStartIso: string,
  newEndIso: string,
  uid?: string | null
): Promise<{
  success: boolean;
  message: string;
  updatedPhases?: JobPhase[];
  updatedAt?: string;
}> {
  await ensureAdmin(uid);
  const isGroup = jobId.startsWith('group-');
  try {
    const startDate = new Date(newStartIso);
    if (isNaN(startDate.getTime())) {
      throw new Error('Orario di inizio non valido.');
    }
    let endDate: Date | null = null;
    if (newEndIso) {
      endDate = new Date(newEndIso);
      if (isNaN(endDate.getTime())) {
        throw new Error('Orario di fine non valido.');
      }
      if (endDate.getTime() < startDate.getTime()) {
        throw new Error("L'orario di fine non può essere precedente all'inizio.");
      }
    }

    let articleCodeToUpdate = '';
    let savedPhases: JobPhase[] | null = null;
    const savedAtIso = new Date().toISOString();

    await adminDb.runTransaction(async (t) => {
      const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, jobId, t);
      if (!snap.exists) throw new Error('Elemento non trovato.');
      const itemData = snap.data() as JobOrder | WorkGroup;

      const phases = [...(itemData.phases || [])];
      const pIdx = phases.findIndex((p) => p.id === phaseId);
      if (pIdx === -1) throw new Error('Fase non trovata.');

      const phase = phases[pIdx];
      if (!phase.workPeriods || !phase.workPeriods[workPeriodIndex]) {
        throw new Error('Log di lavoro non trovato.');
      }

      const childRefs: admin.firestore.DocumentReference[] = [];
      if (isGroup) {
        const groupData = itemData as WorkGroup;
        for (const id of groupData.jobOrderIds || []) {
          const { itemRef: childRef } = await getItemRefAndSnap(adminDb, id, t);
          childRefs.push(childRef);
        }
        articleCodeToUpdate = groupData.details;
      } else {
        articleCodeToUpdate = (itemData as JobOrder).details;
      }

      phase.workPeriods[workPeriodIndex].start = admin.firestore.Timestamp.fromDate(startDate);
      if (endDate) {
        phase.workPeriods[workPeriodIndex].end = admin.firestore.Timestamp.fromDate(endDate);
      }

      const normalizedPhases = normalizePhasesForFirestore(phases);
      savedPhases = normalizedPhases;

      t.update(itemRef, { phases: normalizedPhases, updatedAt: admin.firestore.FieldValue.serverTimestamp() });

      for (const childRef of childRefs) {
        t.update(childRef, { phases: normalizedPhases, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      }
    });

    if (articleCodeToUpdate) {
      updateArticleHistoricalTimes(articleCodeToUpdate).catch(console.error);
    }

    revalidatePath('/admin/programmazione');
    revalidatePath('/admin/reports');
    revalidatePath(`/admin/reports/${encodeURIComponent(jobId)}`);
    revalidatePath(`/admin/reports/${jobId}`);
    return {
      success: true,
      message: 'Tempo aggiornato correttamente.',
      ...(savedPhases ? { updatedPhases: serializeForClient(savedPhases) } : {}),
      updatedAt: savedAtIso,
    };
  } catch (e) {
    return { success: false, message: e instanceof Error ? e.message : "Errore durante l'aggiornamento del tempo." };
  }
}

/**
 * FASE 142-B: Riapertura sicura e transazionale di una singola fase `completed` → `paused`
 * da parte dell'Admin (Scheda Rapida Commessa in Programmazione).
 * Non altera né cancella alcun `workPeriod` storico, normalizza tutti i Timestamp Firestore
 * e calcola lo stato globale canonico tramite `computeJobStatusAfterPhaseReopen`.
 */
export async function reopenJobPhaseForAdmin(
  jobId: string,
  phaseId: string,
  uid?: string | null
): Promise<{
  success: boolean;
  message: string;
  updatedStatus?: OverallStatus;
  updatedPhases?: JobPhase[];
  updatedAt?: string;
}> {
  try {
    await ensureAdmin(uid);
    if (!jobId || !phaseId) {
      return { success: false, message: 'Parametri commessa o fase mancanti.' };
    }
    if (jobId.startsWith('group-')) {
      return {
        success: false,
        message: 'La riapertura singola fase è supportata solo su commesse individuali (non gruppi).',
      };
    }

    const [globalSettings, deptSnap] = await Promise.all([
      getGlobalSettings(),
      adminDb.collection('departments').get(),
    ]);
    const phaseTypes = globalSettings?.phaseTypes || DEFAULT_GLOBAL_SETTINGS.phaseTypes;
    const departments = deptSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Department));

    const pulseTargets = new Set<string>([jobId]);
    const savedAtIso = new Date().toISOString();
    let txOutcome: {
      status: OverallStatus;
      phases: JobPhase[];
      phaseName: string;
    } | null = null;

    await adminDb.runTransaction(async (t) => {
      const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, jobId, t);
      if (!itemSnap.exists) {
        throw new Error('Commessa non trovata.');
      }

      const jobData = itemSnap.data() as JobOrder;
      pulseTargets.add(itemRef.id);
      if (jobData.ordinePF) {
        pulseTargets.add(jobData.ordinePF);
      }

      const existingPhases = Array.isArray(jobData.phases) ? [...jobData.phases] : [];
      const pIdx = existingPhases.findIndex((p) => p.id === phaseId);
      if (pIdx === -1) {
        throw new Error('Fase non trovata nella commessa.');
      }

      const targetPhase = existingPhases[pIdx];
      const eligibility = checkPhaseReopenEligibility(jobData, targetPhase);
      if (!eligibility.allowed) {
        throw new Error(eligibility.reason || 'Fase non riapribile.');
      }

      const reopenedPhase: JobPhase = {
        ...targetPhase,
        status: 'paused',
        forced: false,
        qualityResult: null,
      };
      existingPhases[pIdx] = reopenedPhase;

      const dependsOnPreparation = resolveDepartmentDependsOnPreparation(jobData.department, departments);
      const readinessPhases = updatePhasesMaterialReadiness(existingPhases, {
        dependsOnPreparation,
        phaseTypes,
      });
      const normalizedPhases = normalizePhasesForFirestore(readinessPhases);
      const newStatus = computeJobStatusAfterPhaseReopen(normalizedPhases, jobData.status, phaseTypes);

      const updates: Record<string, any> = {
        phases: normalizedPhases,
        status: newStatus,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (jobData.forcedCompletion) {
        updates.forcedCompletion = admin.firestore.FieldValue.delete();
      }
      if (jobData.overallEndTime) {
        updates.overallEndTime = admin.firestore.FieldValue.delete();
      }

      t.update(itemRef, updates);

      txOutcome = {
        status: newStatus,
        phases: normalizedPhases,
        phaseName: targetPhase.name || phaseId,
      };
    });

    await bumpMrpSyncVersion('jobsBom', 'programmazione:reopenJobPhaseForAdmin').catch(() => {});
    revalidatePath('/admin/programmazione');
    revalidatePath('/admin/reports');
    revalidatePath(`/admin/reports/${encodeURIComponent(jobId)}`);
    revalidatePath(`/admin/reports/${jobId}`);
    await pulseOperatorsForJob(Array.from(pulseTargets));

    const outcome = txOutcome as { status: OverallStatus; phases: JobPhase[]; phaseName: string } | null;
    return {
      success: true,
      message: outcome
        ? `Fase "${outcome.phaseName}" riaperta in pausa.`
        : 'Fase riaperta in pausa.',
      ...(outcome
        ? {
            updatedStatus: outcome.status,
            updatedPhases: serializeForClient(outcome.phases),
          }
        : {}),
      updatedAt: savedAtIso,
    };
  } catch (e) {
    return {
      success: false,
      message: e instanceof Error ? e.message : 'Errore durante la riapertura della fase.',
    };
  }
}

export async function reopenOperatorPhase(
  jobId: string,
  phaseId: string,
  operatorId: string,
  uid: string
): Promise<{ success: boolean; message: string }> {
  await ensureAdmin(uid);
  const isGroup = jobId.startsWith('group-');
  try {
    const { phaseTypes } = await loadFleetPhaseRuntimeContext();
    const pulseTargets = new Set<string>([jobId]);
    const pulseNow = Date.now();

    await adminDb.runTransaction(async (t) => {
      const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, jobId, t);
      if (!snap.exists) throw new Error('Elemento non trovato.');
      const itemData = snap.data() as JobOrder | WorkGroup;
      pulseTargets.add(itemRef.id);
      if ((itemData as any).ordinePF) {
        pulseTargets.add((itemData as any).ordinePF);
      }

      const childRefs: admin.firestore.DocumentReference[] = [];
      if (isGroup) {
        for (const id of itemData.jobOrderIds || []) {
          const { itemRef: childRef } = await getItemRefAndSnap(adminDb, id, t);
          childRefs.push(childRef);
        }
      }

      const phases = [...(itemData.phases || [])];
      const pIdx = phases.findIndex((p) => p.id === phaseId);
      if (pIdx === -1) throw new Error('Fase non trovata.');

      phases[pIdx].status = 'paused';
      phases[pIdx].forced = false;

      const normalizedPhases = normalizePhasesForFirestore(phases);

      const dummyJob = { ...itemData, phases: normalizedPhases } as any;
      const newStatus = getOverallStatus(dummyJob, phaseTypes);

      const updates: Record<string, any> = {
        phases: normalizedPhases,
        status: newStatus,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (itemData.forcedCompletion) {
        updates.forcedCompletion = admin.firestore.FieldValue.delete();
        updates.overallEndTime = admin.firestore.FieldValue.delete();
      }

      t.update(itemRef, updates);

      for (const childRef of childRefs) {
        t.update(childRef, updates);
      }

      t.update(adminDb.collection('operators').doc(operatorId), {
        stato: 'in pausa',
        activeJobId: (itemData as any).ordinePF || jobId,
        activeJobDocId: itemRef.id,
        activePhaseName: null,
        activeSessionStart: null,
        syncPulse: pulseNow,
      });
    });

    await bumpMrpSyncVersion('jobsBom', 'operator-fleet:reopenOperatorPhase').catch(() => {});
    revalidatePath('/admin/programmazione');
    await pulseOperatorsForJob(Array.from(pulseTargets));
    return { success: true, message: 'Fase riaperta. Operatore in pausa.' };
  } catch (e) {
    return { success: false, message: e instanceof Error ? e.message : 'Errore durante la riapertura.' };
  }
}

