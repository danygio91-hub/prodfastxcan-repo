
'use server';

// @ts-ignore
import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
// @ts-ignore
import admin from 'firebase-admin';
import { ensureAdmin } from '@/lib/server-auth';
import type { JobOrder, JobPhase, Department, Operator, WorkGroup, MaterialWithdrawal, RawMaterial, WorkPhaseTemplate, Article } from '@/types';
import { getProductionTimeAnalysisReport as fetchProductionTimeAnalysisReport } from '@/app/admin/reports/actions';
import { pulseOperatorsForJob } from '@/lib/job-sync-server';
import { areJobIdsEquivalent, convertTimestampsToDates, normalizeDateStr, parseRobustDate, serializeForClient } from '@/lib/utils';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import { getOverallStatus } from '@/lib/types';
import { getGlobalSettings } from '@/lib/settings-actions';
import { DEFAULT_GLOBAL_SETTINGS } from '@/lib/settings-types';
import {
    isPreparationPhase,
    isProductionPhase,
    resolveDepartmentDependsOnPreparation,
    updatePhasesMaterialReadiness,
    type PhaseTypeConfig,
} from '@/lib/phase-utils';
import { getItemRefAndSnap } from '@/lib/firestore-utils';
import { updateArticleHistoricalTimes } from '@/lib/production-time-server-utils';
import {
    computeEarlyCompletionSchedulePatch,
    computeRollbackSchedulePatch,
} from '@/lib/early-completion-utils';


export type ProductionTimeData = {
    averageMinutesPerPiece: number;
    isTimeCalculationReliable: boolean;
    phases: Record<string, { averageMinutesPerPiece: number; confidenceWarning?: string }>;
};

export async function getProductionTimeAnalysisMap(): Promise<Map<string, ProductionTimeData>> {
    const report = await fetchProductionTimeAnalysisReport();
    
    // Optimization: Only fetch articles present in the report instead of the whole collection
    const articleCodes = Array.from(new Set(report.map(r => r.articleCode)));
    const articlesMap = new Map<string, import('@/types').Article>();
    
    if (articleCodes.length > 0) {
        for (let i = 0; i < articleCodes.length; i += 30) {
            const chunk = articleCodes.slice(i, i + 30);
            const aSnap = await adminDb.collection("articles").where("code", "in", chunk).get();
            aSnap.forEach(d => {
                const data = d.data() as import('@/types').Article;
                articlesMap.set(data.code, data);
            });
        }
    }

    const analysisMap = new Map<string, ProductionTimeData>();
    for (const articleReport of report) {
        const article = articlesMap.get(articleReport.articleCode);
        const phaseTimes: Record<string, { averageMinutesPerPiece: number; confidenceWarning?: string }> = {};
        
        articleReport.averagePhaseTimes.forEach(phase => { 
            if (phase.averageMinutesPerPiece > 0) {
                let warning: string | undefined = undefined;
                // Add defensive checks for phaseTimes existence
                const phaseTimesConfig = article?.phaseTimes;
                if (phaseTimesConfig && phaseTimesConfig[phase.name]) {
                    const expected = phaseTimesConfig[phase.name].expectedMinutesPerPiece;
                    if (expected > 0) {
                        if (phase.averageMinutesPerPiece > expected * 1.5) {
                            warning = "⚠️ Tempo raddoppiato rispetto al Teorico!";
                        } else if (phase.averageMinutesPerPiece < expected * 0.5) {
                            warning = "⚠️ Tempo dimezzato rispetto al Teorico!";
                        }
                    }
                }
                phaseTimes[phase.name] = { 
                    averageMinutesPerPiece: phase.averageMinutesPerPiece,
                    confidenceWarning: warning
                }; 
            }
        });
        analysisMap.set(articleReport.articleCode, { 
            averageMinutesPerPiece: articleReport.averageMinutesPerPiece, 
            isTimeCalculationReliable: articleReport.jobs.some(j => j.isTimeCalculationReliable), 
            phases: phaseTimes 
        });
    }
    return analysisMap;
}

async function propagateGroupUpdatesToJobs(transaction: admin.firestore.Transaction, groupData: WorkGroup) {
    if (!groupData.jobOrderIds || groupData.jobOrderIds.length === 0) return;
    
    // CAMPOS DA SINCRONIZARE (CASCADE)
    const updatePayload: { [key: string]: any } = { 
        phases: groupData.phases, 
        status: groupData.status,
        overallStartTime: groupData.overallStartTime || null,
        overallEndTime: groupData.overallEndTime || null,
        isProblemReported: groupData.isProblemReported || false,
        problemType: (groupData as any).problemType || null,
        problemNotes: (groupData as any).problemNotes || null,
        problemReportedBy: (groupData as any).problemReportedBy || null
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
        const validIds = groupData.jobOrderIds!.filter(id => !missingIds.includes(id));
        transaction.update(adminDb.collection('workGroups').doc(groupData.id), {
            jobOrderIds: validIds
        });
    }
}

async function loadConsolePhaseRuntimeContext(): Promise<{
    phaseTypes: PhaseTypeConfig[];
    departments: Department[];
}> {
    const [globalSettings, deptSnap] = await Promise.all([
        getGlobalSettings(),
        adminDb.collection('departments').get(),
    ]);
    return {
        phaseTypes: globalSettings?.phaseTypes || DEFAULT_GLOBAL_SETTINGS.phaseTypes,
        departments: deptSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Department)),
    };
}

export async function forceFinishProduction(
  jobId: string,
  uid: string | undefined | null
): Promise<{
  success: boolean;
  message: string;
  updatedStatus?: string;
  updatedPhases?: JobPhase[];
  updatedAt?: string;
  schedulePatch?: Record<string, any>;
}> {
  try {
    await ensureAdmin(uid);
    const { phaseTypes, departments } = await loadConsolePhaseRuntimeContext();
    const isGroup = jobId.startsWith('group-');
    const saveNow = new Date();
    const saveNowIso = saveNow.toISOString();
    let txOutcome: {
      status: string;
      phases: JobPhase[];
      schedulePatch?: Record<string, any>;
    } | null = null;

    await adminDb.runTransaction(async (transaction: admin.firestore.Transaction) => {
        const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, jobId, transaction);
        if (!snap.exists) throw new Error('Elemento non trovato.');
        const item = snap.data() as JobOrder;

        // HARD LOCK: Impedisce forzature individuali se la commessa è in un gruppo
        if (!isGroup && item.workGroupId) {
            throw new Error(`AZIONE BLOCCATA: La commessa ${item.ordinePF} appartiene al gruppo ${item.workGroupId}. Gestiscila dalla card del gruppo.`);
        }
        
        let allPhasesDone = true;
        const operatorIdsToPulse: Set<string> = new Set();

        const updatedPhases = item.phases.map(phase => {
            const isProductionOrPrep =
                isProductionPhase(phase.type, phaseTypes) ||
                isPreparationPhase(phase.type, phaseTypes);

            if (isProductionOrPrep && phase.status !== 'completed' && phase.status !== 'skipped') {
                // Close any active work periods for these phases
                const updatedWorkPeriods = (phase.workPeriods || []).map(wp => {
                    if (wp.end === null) {
                        operatorIdsToPulse.add(wp.operatorId);
                        return { ...wp, end: new Date() };
                    }
                    return wp;
                });
                
                return { 
                    ...phase, 
                    status: 'completed' as const, 
                    forced: true,
                    isEstimated: false,
                    workPeriods: updatedWorkPeriods 
                };
            }
            
            // If it's quality/pack or already done, we check if it blocks "allPhasesDone"
            if (!phase.postponed && phase.status !== 'completed' && phase.status !== 'skipped') {
                allPhasesDone = false;
            }
            return phase;
        });

        const dependsOnPreparation = resolveDepartmentDependsOnPreparation(item.department, departments);
        const finalPhases = updatePhasesMaterialReadiness(updatedPhases, { dependsOnPreparation, phaseTypes });
        const updates: any = { phases: finalPhases };

        const statusLower = String(item.status || '').toLowerCase().trim();
        const isAlreadyClosed =
            ['chiuso', 'completed', 'closed', 'spedita', 'spedito', 'shipped'].includes(statusLower) ||
            Boolean(item.packingListId) ||
            item.forcedCompletion === true;

        const dummyJobForStatus = {
            ...item,
            status: isAlreadyClosed ? item.status : '',
            phases: finalPhases,
        };
        let finalStatus = getOverallStatus(dummyJobForStatus, phaseTypes);

        // If everything is now finished, close the whole job order
        if (allPhasesDone) {
            finalStatus = 'CHIUSO';
            updates.overallEndTime = admin.firestore.Timestamp.now();
            updates.forcedCompletion = true;
        }

        updates.status = finalStatus;
        updates.updatedAt = admin.firestore.Timestamp.fromDate(saveNow);
        let earlySchedulePatch: Record<string, any> | undefined;
        if (!isGroup) {
            const earlyMove = computeEarlyCompletionSchedulePatch(item, finalStatus);
            if (earlyMove.movedEarly) {
                earlySchedulePatch = earlyMove.patch;
                Object.assign(updates, earlyMove.patch);
            }
        }

        txOutcome = {
            status: finalStatus,
            phases: finalPhases,
            ...(earlySchedulePatch ? { schedulePatch: earlySchedulePatch } : {}),
        };

        transaction.update(itemRef, updates);

        if (isGroup) {
            await propagateGroupUpdatesToJobs(transaction, { ...item, ...updates } as any);
        }

        // Also update operators' status if they were working on these phases
        const pulseNow = Date.now();
        for (const opId of Array.from(operatorIdsToPulse)) {
            transaction.update(adminDb.collection('operators').doc(opId), {
                stato: 'inattivo',
                activePhaseName: null,
                activeJobId: null,
                activeJobDocId: null,
                activeSessionStart: null,
                syncPulse: pulseNow,
            });
        }
    });

    await bumpMrpSyncVersion('jobsBom', 'production-console:forceFinishProduction');
    revalidatePath('/admin/production-console');
    revalidatePath('/admin/programmazione');
    await pulseOperatorsForJob(jobId);
    return {
      success: true,
      message: `Produzione forzata con successo.`,
      ...(txOutcome
        ? {
            updatedStatus: (txOutcome as any).status,
            updatedPhases: serializeForClient((txOutcome as any).phases),
            schedulePatch: (txOutcome as any).schedulePatch
              ? serializeForClient((txOutcome as any).schedulePatch)
              : undefined,
          }
        : {}),
      updatedAt: saveNowIso,
    };

  } catch (error) { 
    return { success: false, message: error instanceof Error ? error.message : "Errore durante la forzatura." }; 
  }
}


export async function revertForceFinish(jobId: string, uid: string | undefined | null): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(uid);
    const { phaseTypes, departments } = await loadConsolePhaseRuntimeContext();
    const isGroup = itemIdOrJobId(jobId);
    await adminDb.runTransaction(async (transaction: admin.firestore.Transaction) => {
        const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, jobId, transaction);
      if (!snap.exists) throw new Error('Elemento non trovato.');
      const item = snap.data() as JobOrder;

      // HARD LOCK: Impedisce revert individuali se la commessa è in un gruppo
      if (!isGroup && item.workGroupId) {
          throw new Error(`AZIONE BLOCCATA: La commessa ${item.ordinePF} appartiene al gruppo ${item.workGroupId}.`);
      }
      const dependsOnPreparation = resolveDepartmentDependsOnPreparation(item.department, departments);
      let updatedPhases = item.phases.map(phase => { if (phase.forced) { const { forced, ...rest } = phase; return { ...rest, status: 'pending' as const }; } return phase; });
      updatedPhases = updatePhasesMaterialReadiness(updatedPhases, { dependsOnPreparation, phaseTypes });
      const dummyJobForStatus = { ...item, phases: updatedPhases };
      const newStatus = getOverallStatus(dummyJobForStatus, phaseTypes);
      const upds = { phases: updatedPhases, status: newStatus };
      transaction.update(itemRef, upds);
      if (isGroup) await propagateGroupUpdatesToJobs(transaction, { ...item, ...upds } as any);
    });
    revalidatePath('/admin/production-console');
    await pulseOperatorsForJob(jobId);
    return { success: true, message: `Annullata forzatura.` };

  } catch (error) { return { success: false, message: error instanceof Error ? error.message : "Errore." }; }
}

function itemIdOrJobId(id: string): boolean {
  return id.startsWith('group-');
}

export async function toggleGuainaPhasePosition(itemId: string, phaseId: string, currentState: 'default' | 'postponed'): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin();
    const { phaseTypes, departments } = await loadConsolePhaseRuntimeContext();
    const isGroup = itemId.startsWith('group-');
    const templateRef = adminDb.collection('workPhaseTemplates').doc(phaseId);
    await adminDb.runTransaction(async (transaction: admin.firestore.Transaction) => {
        const { itemRef, itemSnap: itemSnap } = await getItemRefAndSnap(adminDb, itemId, transaction);
        const tSnap = await transaction.get(templateRef);
        if (!itemSnap.exists) throw new Error('Non trovato.');
        const itemData = itemSnap.data() as JobOrder | WorkGroup;
        const updatedPhases = [...(itemData.phases || [])];
        const phaseIndex = updatedPhases.findIndex(p => p.id === phaseId);
        if (phaseIndex === -1) throw new Error('Fase non trovata.');
        if (currentState === 'default') {
          const lastProd = updatedPhases.filter(p => isProductionPhase(p.type, phaseTypes)).sort((a, b) => a.sequence - b.sequence).pop();
          updatedPhases[phaseIndex].sequence = lastProd ? lastProd.sequence + 0.1 : 99;
          updatedPhases[phaseIndex].postponed = true;
        } else {
          const tData = tSnap.exists ? (tSnap.data() as WorkPhaseTemplate) : null;
          updatedPhases[phaseIndex].sequence = tData?.sequence ?? 1;

          delete updatedPhases[phaseIndex].postponed;
        }
        const dependsOnPreparation = resolveDepartmentDependsOnPreparation((itemData as any).department, departments);
        const finalPhases = updatePhasesMaterialReadiness(updatedPhases, { dependsOnPreparation, phaseTypes });
        const dummyJobForStatus = { ...(itemData as any), phases: finalPhases };
        const newStatus = getOverallStatus(dummyJobForStatus, phaseTypes);
        const upds = { phases: finalPhases, status: newStatus };
        transaction.update(itemRef, upds);
        if (isGroup) await propagateGroupUpdatesToJobs(transaction, { ...itemData, ...upds } as any);
    });
    revalidatePath('/admin/production-console');
    await pulseOperatorsForJob(itemId);
    return { success: true, message: `Posizione aggiornata.` };

  } catch (error) { return { success: false, message: error instanceof Error ? error.message : "Errore." }; }
}

export async function revertPhaseCompletion(jobId: string, phaseId: string, uid: string | undefined | null): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(uid);
    const { phaseTypes, departments } = await loadConsolePhaseRuntimeContext();
    await adminDb.runTransaction(async (transaction: admin.firestore.Transaction) => {
        const { itemRef: jobRef, itemSnap: jobSnap } = await getItemRefAndSnap(adminDb, jobId, transaction);
      if (!jobSnap.exists) throw new Error('Commessa non trovata.');
      const jobData = jobSnap.data() as JobOrder;

      // HARD LOCK
      if (jobData.workGroupId) {
          throw new Error(`AZIONE BLOCCATA: La commessa ${jobData.ordinePF} appartiene al gruppo ${jobData.workGroupId}.`);
      }
      const phases = [...(jobData.phases || [])];
      const idx = phases.findIndex(p => p.id === phaseId);
      if (idx === -1) throw new Error('Fase non trovata.');
      if (phases[idx].status !== 'completed') throw new Error('Fase non completata.');
      phases[idx].status = 'paused';
      phases[idx].qualityResult = null;
      const dependsOnPreparation = resolveDepartmentDependsOnPreparation(jobData.department, departments);
      const revertedPhases = updatePhasesMaterialReadiness(phases, { dependsOnPreparation, phaseTypes });
      const dummyJobForStatus = { ...jobData, phases: revertedPhases };
      const newStatus = getOverallStatus(dummyJobForStatus, phaseTypes);
      transaction.update(jobRef, { phases: revertedPhases, status: newStatus, overallEndTime: admin.firestore.FieldValue.delete() });
    });
    revalidatePath('/admin/production-console');
    await pulseOperatorsForJob(jobId);
    return { success: true, message: `Fase riaperta.` };

  } catch (error) { return { success: false, message: error instanceof Error ? error.message : "Errore." }; }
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
    const { phaseTypes } = await loadConsolePhaseRuntimeContext();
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
              return { ...wp, end: endDate, reason };
            }
            return wp;
          });
          const isAnyoneStillWorking = updatedWorkPeriods.some((wp) => wp.end === null);

          const newPhaseStatus = isAnyoneStillWorking ? 'in-progress' : ('paused' as const);
          const newPauseReason = isAnyoneStillWorking ? phase.pauseReason : reason;

          const updatedPhase = {
            ...phase,
            workPeriods: updatedWorkPeriods,
            status: newPhaseStatus,
            pauseReason: newPauseReason,
          };

          if (reason === 'Manca Materiale') {
            updatedPhase.materialStatus = 'missing';
            updatedPhase.materialReady = false;
          }

          return updatedPhase;
        }
        return phase;
      });

      const dummyJobForStatus = {
        ...itemData,
        phases: updatedPhases,
        isProblemReported: reason === 'Manca Materiale' || (reason === 'Altro' && !!notes),
      };
      const newStatus = getOverallStatus(dummyJobForStatus, phaseTypes);

      const updatePayload: any = { phases: updatedPhases, status: newStatus };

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
        await propagateGroupUpdatesToJobs(transaction, { ...itemData, ...updatePayload } as WorkGroup);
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

    revalidatePath('/admin/production-console');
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

async function internalForceCompleteJob(transaction: admin.firestore.Transaction, jobId: string, uid: string) {
    const isGroup = jobId.startsWith('group-');
    const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, jobId, transaction);
    
    if (!snap.exists) throw new Error(`Elemento ${jobId} non trovato.`);
    const item = snap.data() as JobOrder;

    // HARD LOCK
    if (!isGroup && item.workGroupId) {
        throw new Error(`AZIONE BLOCCATA: La commessa ${item.ordinePF} appartiene al gruppo ${item.workGroupId}.`);
    }
    
    const operatorIdsToPulse: Set<string> = new Set();
    const updatedPhases = (item.phases || []).map(phase => {
        // Chiudiamo i periodi aperti se presenti
        const updatedWorkPeriods = (phase.workPeriods || []).map(wp => {
            if (wp.end === null) {
                operatorIdsToPulse.add(wp.operatorId);
                return { ...wp, end: new Date(), reason: 'Chiusura Sanatoria' };
            }
            return wp;
        });

        // Forza il completamento della fase se non già completata/saltata
        if (phase.status !== 'completed' && phase.status !== 'skipped') {
            return { 
                ...phase, 
                status: 'completed' as const, 
                workPeriods: updatedWorkPeriods, 
                forced: true,
                isSanatoria: true,
                isEstimated: false
            };
        }
        return { ...phase, workPeriods: updatedWorkPeriods };
    });

    const updates: any = { 
        status: 'completed' as const, 
        overallEndTime: admin.firestore.Timestamp.now(), 
        forcedCompletion: true,
        isSanatoria: true,
        phases: updatedPhases 
    };

    const resolvedGroupChildren: { ref: admin.firestore.DocumentReference; data: JobOrder | null }[] = [];
    if (isGroup) {
        for (const id of item.jobOrderIds || []) {
            const { itemRef: childRef, itemSnap: childSnap } = await getItemRefAndSnap(adminDb, id, transaction);
            if (childSnap.exists) {
                resolvedGroupChildren.push({ ref: childRef, data: childSnap.data() as JobOrder });
            }
        }
    } else {
        const earlyMove = computeEarlyCompletionSchedulePatch(item, 'completed');
        if (earlyMove.movedEarly) {
            Object.assign(updates, earlyMove.patch);
        }
    }

    transaction.update(itemRef, updates);
    
    if (isGroup) {
        for (const child of resolvedGroupChildren) {
            const earlyChild = computeEarlyCompletionSchedulePatch(child.data, 'completed');
            transaction.update(child.ref, {
                ...updates,
                ...(earlyChild.movedEarly ? earlyChild.patch : {}),
            });
        }
    }

    // De-attivazione operatori
    const pulseNow = Date.now();
    for (const opId of Array.from(operatorIdsToPulse)) {
        transaction.update(adminDb.collection('operators').doc(opId), {
            stato: 'inattivo',
            activePhaseName: null,
            activeJobId: null,
            activeJobDocId: null,
            activeSessionStart: null,
            syncPulse: pulseNow,
        });
    }

    return { operatorIds: Array.from(operatorIdsToPulse) };
}

export async function forceCompleteJob(jobId: string, uid: string | undefined | null): Promise<{ success: boolean, message: string }> {
  try {
    await ensureAdmin(uid);
    if (!uid) throw new Error("ID utente mancante.");
    
    await adminDb.runTransaction(async (transaction: admin.firestore.Transaction) => {
        await internalForceCompleteJob(transaction, jobId, uid);
    });

    revalidatePath('/admin/production-console');
    await pulseOperatorsForJob(jobId);
    return { success: true, message: `Sanatoria completata correttamente.` };

  } catch (error) { 
    console.error("Error in forceCompleteJob:", error);
    return { success: false, message: error instanceof Error ? error.message : "Errore durante la sanatoria." }; 
  }
}


export async function resetSingleCompletedJobOrder(jobId: string, uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(uid);
    const isGroup = jobId.startsWith('group-');
    await adminDb.runTransaction(async (transaction: admin.firestore.Transaction) => {
        const { itemRef, itemSnap: itemSnap } = await getItemRefAndSnap(adminDb, jobId, transaction);
      if (!itemSnap.exists) throw new Error("Non trovata.");
      const itemData = itemSnap.data() as JobOrder | WorkGroup;
      
      // HARD LOCK: Impedisce reset individuali se la commessa è in un gruppo
      if (!isGroup && (itemData as JobOrder).workGroupId) {
          throw new Error(`AZIONE BLOCCATA: La commessa ${(itemData as JobOrder).ordinePF} appartiene al gruppo ${(itemData as JobOrder).workGroupId}. Scollegala prima dal gruppo.`);
      }
      
      const jobIds = isGroup ? (itemData as WorkGroup).jobOrderIds : [jobId];
      if (!jobIds || jobIds.length === 0) return;
      const withdrawalsQuery = adminDb.collection("materialWithdrawals").where("jobIds", "array-contains-any", jobIds);
      const wSnap = await withdrawalsQuery.get();
      const matIds = [...new Set(wSnap.docs.map((d: any) => d.data().materialId))].filter(Boolean) as string[];
      const matSnaps = await Promise.all(matIds.map(id => transaction.get(adminDb.collection('rawMaterials').doc(id))));
      const matMap = new Map<string, RawMaterial>(matSnaps.map((s: any) => [s.id, s.data() as RawMaterial]));
      for (const wd of wSnap.docs) {
        const w = wd.data() as MaterialWithdrawal;
        const m = matMap.get(w.materialId);
        if (m) { transaction.update(adminDb.collection('rawMaterials').doc(w.materialId), { currentWeightKg: ((m as RawMaterial).currentWeightKg || 0) + w.consumedWeight, currentStockUnits: ((m as RawMaterial).currentStockUnits || 0) + (w.consumedUnits || 0) }); }
        transaction.delete(wd.ref);
      }
      const operatorIdsToPulse: Set<string> = new Set();
      const getActiveOperators = (phs: JobPhase[]) => {
          phs.forEach(p => {
              (p.workPeriods || []).forEach(wp => {
                  if (wp.end === null) operatorIdsToPulse.add(wp.operatorId);
              });
          });
      };

      if (isGroup) {
          const gData = itemData as WorkGroup;
          getActiveOperators(gData.phases || []);
          for (const id of gData.jobOrderIds || []) {
              const { itemRef: jRef } = await getItemRefAndSnap(adminDb, id, transaction);
              const updatedPhases: JobPhase[] = (gData.phases || []).map(p => ({ ...p, status: 'pending' as const, workPeriods: [], materialConsumptions: [], qualityResult: null, materialReady: Boolean(p.isIndependent || isPreparationPhase(p.type)), }));
              transaction.update(jRef, { status: 'In Pianificazione', overallStartTime: null, overallEndTime: null, isProblemReported: false, phases: updatedPhases, workGroupId: admin.firestore.FieldValue.delete() });
          }
          transaction.delete(itemRef);
      } else {
          const jData = itemData as JobOrder;
          getActiveOperators(jData.phases || []);
          const updatedPhases: JobPhase[] = (jData.phases || []).map(p => ({ ...p, status: 'pending' as const, workPeriods: [], materialConsumptions: [], qualityResult: null, materialReady: Boolean(p.isIndependent || isPreparationPhase(p.type)), }));
          transaction.update(itemRef, { status: 'In Pianificazione', overallStartTime: null, overallEndTime: null, isProblemReported: false, phases: updatedPhases, workGroupId: admin.firestore.FieldValue.delete() });
      }

      // De-activate operators
      const pulseNow = Date.now();
      for (const opId of Array.from(operatorIdsToPulse)) {
          transaction.update(adminDb.collection('operators').doc(opId), {
              stato: 'inattivo',
              activePhaseName: null,
              activeJobId: null, // For reset, we actually want to kick them out as the job is now 'planned' or deleted (if group)
              activeJobDocId: null,
              activeSessionStart: null,
              syncPulse: pulseNow,
          });
      }
    });
    revalidatePath('/admin/production-console');
    await pulseOperatorsForJob(jobId);
    return { success: true, message: `Resettato correttamente.` };
  } catch (error) { 
    return { success: false, message: error instanceof Error ? error.message : "Errore durante il reset." }; 
  }
}


export async function revertCompletion(itemId: string, uid: string): Promise<{ success: boolean; message: string }> {
  await ensureAdmin(uid);
  const isGroup = itemId.startsWith('group-');
  try {
      await adminDb.runTransaction(async (transaction: admin.firestore.Transaction) => {
          const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, itemId, transaction);
          if (!itemSnap.exists) throw new Error("Non trovato.");
          const itemData = itemSnap.data() as JobOrder | WorkGroup;
          
          // HARD LOCK: Impedisce revert individuali se la commessa è in un gruppo
          if (!isGroup && (itemData as JobOrder).workGroupId) {
              throw new Error(`AZIONE BLOCCATA: La commessa ${(itemData as JobOrder).ordinePF} appartiene al gruppo ${(itemData as JobOrder).workGroupId}. Scollegala prima dal gruppo.`);
          }
          
          if (!itemData.forcedCompletion) throw new Error("Solo chiusure forzate riapribili.");
          const isAct = (itemData.phases || []).some(p => p.status === 'in-progress');
          const dummyJobForStatus = { ...itemData };
          const newStatus = isAct ? 'In Lavorazione' : getOverallStatus(dummyJobForStatus as any);

          const groupChildrenToReopen: { ref: admin.firestore.DocumentReference; data: JobOrder | null }[] = [];
          if (isGroup) {
              for (const id of itemData.jobOrderIds || []) {
                  const { itemRef: childRef, itemSnap: childSnap } = await getItemRefAndSnap(adminDb, id, transaction);
                  if (childSnap.exists) {
                      groupChildrenToReopen.push({ ref: childRef, data: childSnap.data() as JobOrder });
                  }
              }
          }

          const rollbackMain = !isGroup ? computeRollbackSchedulePatch(itemData as JobOrder) : { restoredOriginal: false, patch: {} };
          transaction.update(itemRef, {
              status: newStatus,
              overallEndTime: admin.firestore.FieldValue.delete(),
              forcedCompletion: admin.firestore.FieldValue.delete(),
              ...(rollbackMain.restoredOriginal ? rollbackMain.patch : {}),
          });
          if (isGroup) {
              for (const child of groupChildrenToReopen) {
                  const rollbackChild = computeRollbackSchedulePatch(child.data);
                  transaction.update(child.ref, {
                      status: newStatus,
                      overallEndTime: admin.firestore.FieldValue.delete(),
                      forcedCompletion: admin.firestore.FieldValue.delete(),
                      ...(rollbackChild.restoredOriginal ? rollbackChild.patch : {}),
                  });
              }
          }
      });
      revalidatePath('/admin/production-console');
      await pulseOperatorsForJob(itemId);
      return { success: true, message: "Riaperta." };

  } catch (error) { return { success: false, message: error instanceof Error ? error.message : "Errore." }; }
}

export async function updatePhasesForJob(jobId: string, phases: JobPhase[], uid: string): Promise<{ success: boolean, message: string }> {
  await ensureAdmin(uid);
  const { phaseTypes, departments } = await loadConsolePhaseRuntimeContext();
  const isGroup = jobId.startsWith('group-');
  const { itemRef, itemSnap } = await getItemRefAndSnap(adminDb, jobId);
  const deptCode = itemSnap.exists ? (itemSnap.data() as any)?.department : undefined;
  const dependsOnPreparation = resolveDepartmentDependsOnPreparation(deptCode, departments);
  const finalPhases = updatePhasesMaterialReadiness(
    phases.map((p, i) => ({ ...p, sequence: i + 1 })),
    { dependsOnPreparation, phaseTypes }
  );
  const dummyJobForStatus = { phases: finalPhases, status: 'paused' }; // mock
  const newStatus = getOverallStatus(dummyJobForStatus as any, phaseTypes);
  
  try {
    await itemRef.update({ phases: finalPhases, status: newStatus });
    if (isGroup) {
        const gSnap = await itemRef.get();
        const gData = gSnap.data() as WorkGroup;
        const batch = adminDb.batch();
        for (const id of gData.jobOrderIds || []) {
            const { itemRef: childRef } = await getItemRefAndSnap(adminDb, id);
            batch.update(childRef, { phases: finalPhases, status: newStatus });
        }
        await batch.commit();
    }
    revalidatePath('/admin/production-console');
    await pulseOperatorsForJob(jobId);
    return { success: true, message: 'Fasi aggiornate.' };

  } catch (error) { return { success: false, message: "Errore." }; }
}

export async function forceFinishMultiple(jobIds: string[], uid: string): Promise<{ success: boolean; message: string }> {
  await ensureAdmin(uid);
  try { for (const id of jobIds) await forceFinishProduction(id, uid); return { success: true, message: 'Completato.' }; } catch (e) { return { success: false, message: 'Errore.' }; }
}

export async function forceCompleteMultiple(jobIds: string[], uid: string): Promise<{ success: boolean; message: string }> {
  await ensureAdmin(uid);
  if (!uid) return { success: false, message: "ID utente mancante." };

  let successCount = 0;
  let errorCount = 0;

  for (const id of jobIds) {
    try {
      await adminDb.runTransaction(async (transaction) => {
        await internalForceCompleteJob(transaction, id, uid);
      });
      successCount++;
    } catch (e) {
      console.error(`Error forcing completion for ${id}:`, e);
      errorCount++;
    }
  }

  revalidatePath('/admin/production-console');
  // Pulsiamo tutti (anche se un po' pesante, è necessario per la coerenza della UI degli operatori)
  await Promise.all(jobIds.map(id => pulseOperatorsForJob(id)));

  return { 
    success: errorCount === 0, 
    message: `Sanatoria completata: ${successCount} riuscite, ${errorCount} fallite.` 
  };
}

export async function reportMaterialMissing(itemId: string, phaseId: string, uid: string, notes?: string): Promise<{ success: boolean; message: string }> {
  await ensureAdmin(uid);
  const isGroup = itemId.startsWith('group-');
  try {
    await adminDb.runTransaction(async (t: admin.firestore.Transaction) => {
      const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, itemId, t);
      const opSnap = await t.get(adminDb.collection('operators').doc(uid));
      if (!snap.exists) throw new Error("Non trovato.");
      const itemData = snap.data() as JobOrder;
      const phases = [...itemData.phases];
      const idx = phases.findIndex(p => p.id === phaseId);
      if (idx === -1) throw new Error("Fase non trovata.");
      phases[idx].materialStatus = 'missing';
      phases[idx].materialReady = false;
      const up = { phases, isProblemReported: true, problemType: 'MANCA_MATERIALE' as const, problemReportedBy: (opSnap.data() as any)?.nome || 'Admin', problemNotes: notes || '' };
      t.update(itemRef, up);
      if (isGroup) {
          for (const id of itemData.jobOrderIds || []) {
              const { itemRef: childRef } = await getItemRefAndSnap(adminDb, id, t);
              t.update(childRef, up);
          }
      }
    });
    revalidatePath('/admin/production-console');
    await pulseOperatorsForJob(itemId);
    return { success: true, message: 'Segnalato.' };

  } catch (error) { return { success: false, message: "Errore." }; }
}

export async function resolveMaterialMissing(itemId: string, phaseId: string, uid: string): Promise<{ success: boolean; message: string }> {
  await ensureAdmin(uid);
  const { phaseTypes, departments } = await loadConsolePhaseRuntimeContext();
  const isGroup = itemId.startsWith('group-');
  try {
    await adminDb.runTransaction(async (t: admin.firestore.Transaction) => {
      const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, itemId, t);
      if (!snap.exists) throw new Error("Non trovato.");
      const itemData = snap.data() as JobOrder;
      let phases = [...itemData.phases];
      const idx = phases.findIndex(p => p.id === phaseId);
      if (idx === -1) throw new Error("Fase non trovata.");
      phases[idx].materialStatus = 'available';
      const dependsOnPreparation = resolveDepartmentDependsOnPreparation(itemData.department, departments);
      phases = updatePhasesMaterialReadiness(phases, { dependsOnPreparation, phaseTypes });
      const anyLeft = phases.some(p => p.materialStatus === 'missing');
      const otherProb = itemData.problemType && itemData.problemType !== 'MANCA_MATERIALE';
      const up: any = { phases };
      if (!anyLeft && !otherProb) { up.isProblemReported = false; up.problemType = admin.firestore.FieldValue.delete(); up.problemReportedBy = admin.firestore.FieldValue.delete(); }
      t.update(itemRef, up);
      if (isGroup) {
          for (const id of itemData.jobOrderIds || []) {
              const { itemRef: childRef } = await getItemRefAndSnap(adminDb, id, t);
              t.update(childRef, up);
          }
      }
    });
    revalidatePath('/admin/production-console');
    await pulseOperatorsForJob(itemId);
    return { success: true, message: 'Risolto.' };

  } catch (error) { return { success: false, message: "Errore." }; }
}

export async function updateJobDeliveryDate(itemId: string, newDate: string, uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(uid);
    const normalized = normalizeDateStr(newDate);
    if (!normalized) throw new Error("Data non valida.");

    const isGroup = itemId.startsWith('group-');
    await adminDb.runTransaction(async (t: admin.firestore.Transaction) => {
        const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, itemId, t);
        if (!snap.exists) throw new Error("Non trovato.");
        
        const updatePayload = { 
            dataConsegnaFinale: normalized,
            updatedAt: admin.firestore.Timestamp.now()
        };

        t.update(itemRef, updatePayload);
        if (isGroup) {
            const data = snap.data() as WorkGroup;
            for (const id of data.jobOrderIds || []) { 
                const { itemRef: childRef } = await getItemRefAndSnap(adminDb, id, t);
                t.update(childRef, updatePayload); 
            }
        }
    });
    
    revalidatePath('/admin/production-console');
    revalidatePath('/admin/resource-planning');
    revalidatePath('/admin/data-management');
    
    await pulseOperatorsForJob(itemId);
    return { success: true, message: "Data aggiornata." };

  } catch (error) { return { success: false, message: "Errore." }; }
}

export async function updateJobPrepDate(itemId: string, newDate: string, uid: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(uid);
    const normalized = normalizeDateStr(newDate);
    if (!normalized) throw new Error("Data non valida.");

    const isGroup = itemId.startsWith('group-');
    await adminDb.runTransaction(async (t: admin.firestore.Transaction) => {
        const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, itemId, t);
        if (!snap.exists) throw new Error("Non trovato.");
        
        const updatePayload = { 
            dataFinePreparazione: normalized,
            updatedAt: admin.firestore.Timestamp.now()
        };

        t.update(itemRef, updatePayload);
        if (isGroup) {
            const data = snap.data() as WorkGroup;
            for (const id of data.jobOrderIds || []) { 
                const { itemRef: childRef } = await getItemRefAndSnap(adminDb, id, t);
                t.update(childRef, updatePayload); 
            }
        }
    });
    
    revalidatePath('/admin/production-console');
    revalidatePath('/admin/resource-planning');
    revalidatePath('/admin/data-management');
    
    await pulseOperatorsForJob(itemId);
    return { success: true, message: "Data aggiornata." };

  } catch (error) { return { success: false, message: "Errore." }; }
}

export async function bulkUpdateJobOrders(jobs: JobOrder[], uid: string | undefined | null): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(uid);
    const batch = adminDb.batch();
    for (const job of jobs) {
      const { itemRef: ref } = await getItemRefAndSnap(adminDb, job.id);
      batch.update(ref, { phases: job.phases });
    }
    await batch.commit();
    revalidatePath('/admin/production-console');
    return { success: true, message: `${jobs.length} commesse aggiornate correttamente.` };
  } catch (error) {
    return { success: false, message: error instanceof Error ? error.message : "Errore nell'aggiornamento massivo." };
  }
}

/**
 * Ottimizzazione Firebase: Recupera l'analisi tempi per un singolo articolo specifico.
 * Sostituisce la necessità di caricare l'intero report per una sola visualizzazione.
 */
export async function getAnalysisForArticle(articleCode: string): Promise<ProductionTimeData | null> {
    const jobsSnap = await adminDb.collection("jobOrders")
        .where("details", "==", articleCode)
        .limit(200)
        .get();

    if (jobsSnap.empty) return null;

    const allowedStatuses = ["completed", "production", "suspended", "paused", "CHIUSO", "FINE_PRODUZIONE", "QLTY_PACK", "IN_PRODUZIONE"];
    const jobs = jobsSnap.docs
        .map(doc => convertTimestampsToDates(doc.data()) as JobOrder)
        .filter(j => allowedStatuses.includes(j.status || ''))
        .sort((a, b) => (b.ordinePF || '').localeCompare(a.ordinePF || ''))
        .slice(0, 50);
    
    const articleSnap = await adminDb.collection("articles").where("code", "==", articleCode).limit(1).get();
    const article = articleSnap.empty ? null : (articleSnap.docs[0].data() as Article);

    const [tSnap, settingsDoc] = await Promise.all([
        adminDb.collection("workPhaseTemplates").get(),
        adminDb.collection('configuration').doc('timeTrackingSettings').get()
    ]);
    
    const typeMap = new Map<string, string>();
    tSnap.forEach(d => typeMap.set(d.data().name, d.data().type));
    
    const workGroupIds = [...new Set(jobs.map(j => j.workGroupId).filter(id => id && typeof id === 'string'))] as string[];
    const groupsMap = new Map<string, WorkGroup>();
    if (workGroupIds.length > 0) {
        for (let i = 0; i < workGroupIds.length; i += 30) {
            const chunk = workGroupIds.slice(i, i + 30);
            const snap = await adminDb.collection("workGroups").where(admin.firestore.FieldPath.documentId(), "in", chunk).get();
            snap.forEach(d => groupsMap.set(d.id, convertTimestampsToDates(d.data()) as WorkGroup));
        }
    }

    const timeSettings = settingsDoc.exists ? settingsDoc.data() : { minimumPhaseDurationSeconds: 10 } as any;
    const MIN_MS = (timeSettings.minimumPhaseDurationSeconds || 10) * 1000;

    const phaseData: { [name: string]: { totalMinutes: number, totalQuantity: number, type: string } } = {};
    let totalReliableMs = 0;
    let totalReliableQty = 0;

    for (const job of jobs) {
        if (job.qta <= 0) continue;
        
        let totalMs = 0;
        let isReliable = true;
        let phasesWithDetails: any[] = [];
        const calculateMs = (p: JobPhase) => (p.workPeriods || []).reduce((acc, wp) => {
            if (!wp.start || !wp.end) return acc;
            const start = parseRobustDate(wp.start);
            const end = parseRobustDate(wp.end);
            if (start && end) {
                const diff = end.getTime() - start.getTime();
                return diff > 0 ? acc + diff : acc;
            }
            return acc;
        }, 0);

        if (job.workGroupId && groupsMap.has(job.workGroupId)) {
            const group = groupsMap.get(job.workGroupId)!;
            isReliable = false;
            phasesWithDetails = (group.phases || []).map(gp => {
                const groupMs = calculateMs(gp);
                const proportionalMs = group.totalQuantity > 0 ? (groupMs / group.totalQuantity) * job.qta : 0;
                if (gp.tracksTime !== false) totalMs += proportionalMs;
                return { phase: gp, timeMs: proportionalMs };
            });
        } else {
            const tracking = (job.phases || []).filter(p => p.tracksTime !== false);
            isReliable = tracking.length > 0 && tracking.every(p => p.status === 'completed') && !tracking.some(p => p.forced || (calculateMs(p) > 0 && calculateMs(p) < MIN_MS));
            phasesWithDetails = (job.phases || []).map(p => {
                const t = calculateMs(p);
                if (p.tracksTime !== false) totalMs += t;
                return { phase: p, timeMs: t };
            });
        }

        if (isReliable) {
            totalReliableMs += totalMs;
            totalReliableQty += job.qta;
        }

        phasesWithDetails.filter(p => p.phase.tracksTime !== false).forEach(p => {
            if (p.phase.status === 'completed' && !p.phase.forced && p.timeMs >= MIN_MS) {
                if (!phaseData[p.phase.name]) phaseData[p.phase.name] = { totalMinutes: 0, totalQuantity: 0, type: typeMap.get(p.phase.name) || 'production' };
                phaseData[p.phase.name].totalMinutes += p.timeMs / 60000;
                phaseData[p.phase.name].totalQuantity += job.qta;
            }
        });
    }

    const phaseTimes: Record<string, { averageMinutesPerPiece: number; confidenceWarning?: string }> = {};
    Object.entries(phaseData).forEach(([name, data]) => {
        const avg = data.totalQuantity > 0 ? data.totalMinutes / data.totalQuantity : 0;
        let warning: string | undefined = undefined;
        const phaseTimesConfig = article?.phaseTimes;
        if (phaseTimesConfig && (phaseTimesConfig as any)[name]) {
            const expected = (phaseTimesConfig as any)[name].expectedMinutesPerPiece;
            if (expected > 0) {
                if (avg > expected * 1.5) warning = "⚠️ Tempo raddoppiato rispetto al Teorico!";
                else if (avg < expected * 0.5) warning = "⚠️ Tempo dimezzato rispetto al Teorico!";
            }
        }
        phaseTimes[name] = { averageMinutesPerPiece: avg, confidenceWarning: warning };
    });

    return {
        averageMinutesPerPiece: totalReliableQty > 0 ? (totalReliableMs / 60000) / totalReliableQty : 0,
        isTimeCalculationReliable: totalReliableQty > 0,
        phases: phaseTimes
    };
}

export async function getArticlesByCodes(codes: string[]): Promise<Article[]> {
    if (codes.length === 0) return [];
    const articles: Article[] = [];
    for (let i = 0; i < codes.length; i += 30) {
        const chunk = codes.slice(i, i + 30);
        const aSnap = await adminDb.collection("articles").where("code", "in", chunk).get();
        aSnap.forEach(d => articles.push({ id: d.id, ...convertTimestampsToDates(d.data()) } as Article));
    }
    return articles;
}

export async function getRawMaterialsByCodes(codes: string[]): Promise<RawMaterial[]> {
    if (codes.length === 0) return [];
    const materials: RawMaterial[] = [];
    for (let i = 0; i < codes.length; i += 30) {
        const chunk = codes.slice(i, i + 30);
        const mSnap = await adminDb.collection("rawMaterials").where("code", "in", chunk).get();
        mSnap.forEach(d => materials.push({ id: d.id, ...convertTimestampsToDates(d.data()) } as RawMaterial));
    }
    return materials;
}

export async function getOperatorDashboardData(
    operatorId: string,
    activeJobId?: string | null,
    activePhaseName?: string | null,
    uid?: string | null
) {
    await ensureAdmin(uid);

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    // Buffer per assorbire differenze di fuso orario (es. CEST vs UTC)
    startOfToday.setHours(startOfToday.getHours() - 6);

    const timeline: any[] = [];
    const activeOrPausedJobs: any[] = [];

    const ACTIVE_DASHBOARD_STATUSES = [
        'IN_PREPARAZIONE',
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
            const displayJobPF = jobData.ordinePF || (Array.isArray(jobData.jobOrderPFs) ? jobData.jobOrderPFs.join(', ') : null) || id;
            const matchesOperatorJob = Boolean(
                (resolvedActiveJobDocId && areJobIdsEquivalent(resolvedActiveJobDocId, id)) ||
                (sanitizedActiveJobId && (
                    areJobIdsEquivalent(sanitizedActiveJobId, id) ||
                    areJobIdsEquivalent(sanitizedActiveJobId, jobData.ordinePF) ||
                    areJobIdsEquivalent(sanitizedActiveJobId, displayJobPF)
                ))
            );

            (jobData.phases || []).forEach((phase: any) => {
                let isOperatorActiveInPhase = false;

                (phase.workPeriods || []).forEach((wp: any, wpIndex: number) => {
                    if (wp.operatorId === operatorId) {
                        try {
                            const wpStart = wp.start ? (wp.start.toDate ? wp.start.toDate() : new Date(wp.start)) : null;
                            const wpEnd = wp.end ? (wp.end.toDate ? wp.end.toDate() : new Date(wp.end)) : null;

                            if (!wp.end) {
                                isOperatorActiveInPhase = true;
                            }

                            if (wpStart && !isNaN(wpStart.getTime()) && (!wp.end || wpStart >= startOfToday)) {
                                timeline.push({
                                    jobId: id,
                                    jobOrderPF: displayJobPF,
                                    details: jobData.details,
                                    phaseId: phase.id,
                                    phaseName: phase.name,
                                    phaseStatus: phase.status,
                                    workPeriodIndex: wpIndex,
                                    start: wpStart.toISOString(),
                                    end: (wpEnd && !isNaN(wpEnd.getTime())) ? wpEnd.toISOString() : null,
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
                        const calculateMs = (p: any) => (p.workPeriods || []).reduce((acc: number, w: any) => {
                            if (!w.start) return acc;
                            try {
                                const start = w.start.toDate ? w.start.toDate() : new Date(w.start);
                                const end = w.end ? (w.end.toDate ? w.end.toDate() : new Date(w.end)) : new Date();
                                if (isNaN(start.getTime()) || isNaN(end.getTime())) return acc;
                                return acc + Math.max(0, end.getTime() - start.getTime());
                            } catch (e) {
                                return acc;
                            }
                        }, 0);

                        const detectedMinutes = calculateMs(phase) / 60000;
                        const expectedMinutes = (phase.expectedMinutesPerPiece || 0) * (jobData.qta || jobData.totalQuantity || 0);

                        if (!activeOrPausedJobs.some((j) => j.jobId === id && j.phaseId === phase.id)) {
                            const openWp = (phase.workPeriods || []).find((w: any) => w.operatorId === operatorId && w.end === null && w.start);
                            const firstWpForOp = openWp || (phase.workPeriods || []).find((w: any) => w.operatorId === operatorId && w.start);
                            let globalSessionStart = null;
                            if (firstWpForOp && firstWpForOp.start) {
                                try {
                                    const stDate = firstWpForOp.start.toDate ? firstWpForOp.start.toDate() : new Date(firstWpForOp.start);
                                    if (!isNaN(stDate.getTime())) {
                                        globalSessionStart = stDate.toISOString();
                                    }
                                } catch (e) {}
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
    uid: string
): Promise<{ success: boolean; message: string }> {
    await ensureAdmin(uid);
    const isGroup = jobId.startsWith('group-');
    try {
        const startDate = new Date(newStartIso);
        if (isNaN(startDate.getTime())) {
            throw new Error("Orario di inizio non valido.");
        }
        let endDate: Date | null = null;
        if (newEndIso) {
            endDate = new Date(newEndIso);
            if (isNaN(endDate.getTime())) {
                throw new Error("Orario di fine non valido.");
            }
            if (endDate.getTime() < startDate.getTime()) {
                throw new Error("L'orario di fine non può essere precedente all'inizio.");
            }
        }

        let articleCodeToUpdate = '';

        await adminDb.runTransaction(async (t) => {
            const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, jobId, t);
            if (!snap.exists) throw new Error("Elemento non trovato.");
            const itemData = snap.data() as JobOrder | WorkGroup;
            
            const phases = [...(itemData.phases || [])];
            const pIdx = phases.findIndex(p => p.id === phaseId);
            if (pIdx === -1) throw new Error("Fase non trovata.");
            
            const phase = phases[pIdx];
            if (!phase.workPeriods || !phase.workPeriods[workPeriodIndex]) {
                throw new Error("Log di lavoro non trovato.");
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

            t.update(itemRef, { phases, updatedAt: admin.firestore.FieldValue.serverTimestamp() });

            for (const childRef of childRefs) {
                t.update(childRef, { phases, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
            }
        });

        if (articleCodeToUpdate) {
            updateArticleHistoricalTimes(articleCodeToUpdate).catch(console.error);
        }

        revalidatePath('/admin/production-console');
        return { success: true, message: "Tempo aggiornato correttamente." };
    } catch (e) {
        return { success: false, message: e instanceof Error ? e.message : "Errore durante l'aggiornamento del tempo." };
    }
}

export async function reopenOperatorPhase(jobId: string, phaseId: string, operatorId: string, uid: string): Promise<{ success: boolean; message: string }> {
    await ensureAdmin(uid);
    const isGroup = jobId.startsWith('group-');
    try {
        const { phaseTypes } = await loadConsolePhaseRuntimeContext();
        const pulseTargets = new Set<string>([jobId]);
        const pulseNow = Date.now();

        await adminDb.runTransaction(async (t) => {
            const { itemRef, itemSnap: snap } = await getItemRefAndSnap(adminDb, jobId, t);
            if (!snap.exists) throw new Error("Elemento non trovato.");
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
            const pIdx = phases.findIndex(p => p.id === phaseId);
            if (pIdx === -1) throw new Error("Fase non trovata.");
            
            phases[pIdx].status = 'paused';
            phases[pIdx].forced = false;

            const dummyJob = { ...itemData, phases } as any;
            const newStatus = getOverallStatus(dummyJob, phaseTypes);

            const updates: any = { 
                phases, 
                status: newStatus, 
                updatedAt: admin.firestore.FieldValue.serverTimestamp() 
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

        revalidatePath('/admin/production-console');
        await pulseOperatorsForJob(Array.from(pulseTargets));
        return { success: true, message: "Fase riaperta. Operatore in pausa." };
    } catch (e) {
        return { success: false, message: e instanceof Error ? e.message : "Errore durante la riapertura." };
    }
}
