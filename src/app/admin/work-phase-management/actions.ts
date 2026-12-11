

'use server';

import { revalidatePath } from 'next/cache';
import * as z from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { 
  type WorkPhaseTemplate, 
  type WorkCycle,
  type RawMaterialType, // Import RawMaterialType
  type Department,
  type JobOrder,
  type WorkGroup,
} from '@/types';
import { ensureAdmin } from '@/lib/server-auth';
import { getGlobalSettings } from '@/lib/settings-actions';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import { normalizePhasesForFirestore } from '@/lib/firestore-timestamp-server-utils';
import {
  resolveDepartmentDependsOnPreparation,
  type PhaseTypeConfig,
} from '@/lib/phase-utils';
import {
  computeJobPhasesTemplateSync,
  isJobOpenForPhaseTemplateSync,
  type OpenJobsPhaseTemplateSyncApplyResult,
  type OpenJobsPhaseTemplateSyncPreview,
  type OpenJobsPhaseTemplateSyncSample,
} from '@/lib/phase-template-sync-utils';
export type {
  OpenJobsPhaseTemplateSyncApplyResult,
  OpenJobsPhaseTemplateSyncPreview,
  OpenJobsPhaseTemplateSyncSample,
};

// --- Schemas ---
const workPhaseSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(3, 'Il nome deve avere almeno 3 caratteri.'),
  description: z.string().min(10, 'La descrizione deve avere almeno 10 caratteri.'),
  departmentCodes: z.array(z.string()).default([]),
  type: z.string({ required_error: 'Specificare il tipo di fase' }),
  tracksTime: z.boolean().default(true).optional(),
  allowedMaterialTypes: z.array(z.string()).optional(),
  isIndependent: z.boolean().default(false).optional(),
});

// --- Actions ---

export async function getWorkPhaseTemplates(): Promise<WorkPhaseTemplate[]> {
  const snapshot = await adminDb.collection('workPhaseTemplates').orderBy("name").get();
  const list = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as WorkPhaseTemplate));
  return JSON.parse(JSON.stringify(list));
}

export async function getDepartments(): Promise<Department[]> {
  const snapshot = await adminDb.collection("departments").get();
  if (snapshot.empty) {
      return [];
  }
  return snapshot.docs.map(d => d.data() as Department);
}


export async function saveWorkPhaseTemplate(formData: FormData) {
    try {
        await ensureAdmin();
    } catch (error: any) {
        return { success: false, message: error?.message || 'Accesso negato.' };
    }
    const rawData = {
        id: formData.get('id') || undefined,
        name: formData.get('name'),
        description: formData.get('description'),
        departmentCodes: formData.getAll('departmentCodes'),
        type: formData.get('type'),
        tracksTime: formData.get('tracksTime') === 'on',
        allowedMaterialTypes: formData.getAll('allowedMaterialTypes'),
        isIndependent: formData.get('isIndependent') === 'on',
    };

    const validatedFields = workPhaseSchema.safeParse(rawData);

    if (!validatedFields.success) {
        return {
        success: false,
        message: 'Dati del modulo non validi.',
        errors: validatedFields.error.flatten().fieldErrors,
        };
    }

    const { id, name, description, departmentCodes, type, tracksTime, allowedMaterialTypes, isIndependent } = validatedFields.data;

    const dataToSave: Partial<WorkPhaseTemplate> = {
        name,
        description,
        departmentCodes,
        type,
        tracksTime: tracksTime,
        allowedMaterialTypes: (allowedMaterialTypes as RawMaterialType[]) || [],
        isIndependent: isIndependent,
    };

    if (id) {
        // Update existing phase
        await adminDb.collection("workPhaseTemplates").doc(id).set(dataToSave, { merge: true });
        revalidatePath('/admin/work-phase-management');
        return { success: true, message: 'Fase di lavorazione aggiornata con successo.' };
    } else {
        // Add new phase
        const newId = `phase-tpl-${Date.now()}`;
        const phaseRef = adminDb.collection("workPhaseTemplates").doc(newId);
        const newPhase: WorkPhaseTemplate = { 
            id: newId, 
            name, 
            description, 
            departmentCodes,
            type,
            tracksTime: dataToSave.tracksTime,
            allowedMaterialTypes: dataToSave.allowedMaterialTypes,
            isIndependent: dataToSave.isIndependent,
        };
        await phaseRef.set(newPhase);
        revalidatePath('/admin/work-phase-management');
        return { success: true, message: `Fase di lavorazione aggiunta con successo.` };
    }
}


export async function deleteWorkPhaseTemplate(id: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin();
    await adminDb.collection("workPhaseTemplates").doc(id).delete();
    revalidatePath('/admin/work-phase-management');
    return { success: true, message: 'Fase eliminata con successo.' };
  } catch(error: any) {
     return { success: false, message: error?.message || 'Errore durante l\'eliminazione.' };
  }
}

export async function deleteSelectedWorkPhaseTemplates(ids: string[]): Promise<{ success: boolean; message: string }> {
    try {
        await ensureAdmin();
        if (!ids || ids.length === 0) {
            return { success: false, message: 'Nessun ID fornito per l\'eliminazione.' };
        }
        const batch = adminDb.batch();
        ids.forEach(id => {
            const docRef = adminDb.collection("workPhaseTemplates").doc(id);
            batch.delete(docRef);
        });
        await batch.commit();
        revalidatePath('/admin/work-phase-management');
        return { success: true, message: `${ids.length} fasi eliminate con successo.` };
    } catch (error: any) {
        return { success: false, message: error?.message || "Errore durante l'eliminazione." };
    }
}

interface PendingPhaseSyncCandidate {
  ref: admin.firestore.DocumentReference;
  collectionName: 'jobOrders' | 'workGroups';
}

async function scanOpenJobsForPhaseTemplateSync(): Promise<{
  totalOpenJobsScanned: number;
  jobsNeedingSyncCount: number;
  changesByField: Record<string, number>;
  sampleOrders: OpenJobsPhaseTemplateSyncSample[];
  pendingCandidates: PendingPhaseSyncCandidate[];
  context: {
    templates: WorkPhaseTemplate[];
    cycles: WorkCycle[];
    departments: Department[];
    phaseTypes: PhaseTypeConfig[];
    jobCycleById: Map<string, string>;
  };
}> {
  const [templatesSnap, cyclesSnap, deptsSnap, globalSettings, jobsSnap, groupsSnap] = await Promise.all([
    adminDb.collection('workPhaseTemplates').get(),
    adminDb.collection('workCycles').get(),
    adminDb.collection('departments').get(),
    getGlobalSettings(),
    adminDb.collection('jobOrders').get(),
    adminDb.collection('workGroups').get(),
  ]);

  const templates: WorkPhaseTemplate[] = templatesSnap.docs.map(
    (d) => ({ ...(d.data() as WorkPhaseTemplate), id: d.id })
  );
  const cycles: WorkCycle[] = cyclesSnap.docs.map(
    (d) => ({ ...(d.data() as WorkCycle), id: d.id })
  );
  const departments: Department[] = deptsSnap.docs.map(
    (d) => ({ ...(d.data() as Department), id: d.id })
  );
  const phaseTypes = (globalSettings?.phaseTypes || []) as PhaseTypeConfig[];
  const jobCycleById = new Map<string, string>();
  jobsSnap.docs.forEach((d) => {
    const cycleId = String((d.data() as Partial<JobOrder>)?.workCycleId || '').trim();
    if (cycleId) jobCycleById.set(d.id, cycleId);
  });

  let totalOpenJobsScanned = 0;
  let jobsNeedingSyncCount = 0;
  const changesByField: Record<string, number> = {};
  const sampleOrders: OpenJobsPhaseTemplateSyncSample[] = [];
  const pendingCandidates: PendingPhaseSyncCandidate[] = [];

  const buildJobLike = (
    doc: admin.firestore.DocumentSnapshot,
    collectionName: 'jobOrders' | 'workGroups'
  ): JobOrder => {
    const raw = (doc.data() || {}) as Partial<JobOrder & WorkGroup>;
    const inferredGroupCycleId =
      collectionName === 'workGroups' && !raw.workCycleId && Array.isArray(raw.jobOrderIds)
        ? raw.jobOrderIds.map((jid) => jobCycleById.get(jid)).find(Boolean)
        : undefined;
    return {
      ...raw,
      id: doc.id,
      ...(inferredGroupCycleId ? { workCycleId: inferredGroupCycleId } : {}),
      ordinePF:
        raw.ordinePF ||
        (Array.isArray(raw.jobOrderPFs) && raw.jobOrderPFs.length > 0
          ? raw.jobOrderPFs.join(', ')
          : doc.id),
      phases: Array.isArray(raw.phases) ? raw.phases : [],
    } as JobOrder;
  };

  const inspectDoc = (
    doc: admin.firestore.QueryDocumentSnapshot,
    collectionName: 'jobOrders' | 'workGroups'
  ) => {
    const jobLike = buildJobLike(doc, collectionName);

    if (!isJobOpenForPhaseTemplateSync(jobLike)) {
      return;
    }

    totalOpenJobsScanned++;
    const deptDependsOnPrep = resolveDepartmentDependsOnPreparation(
      jobLike.department,
      departments
    );
    const syncRes = computeJobPhasesTemplateSync(
      jobLike,
      templates,
      phaseTypes,
      deptDependsOnPrep,
      cycles
    );

    if (!syncRes.changed) {
      return;
    }

    jobsNeedingSyncCount++;
    for (const field of syncRes.changedFields) {
      changesByField[field] = (changesByField[field] || 0) + 1;
    }

    if (sampleOrders.length < 15) {
      sampleOrders.push({
        id: doc.id,
        ordinePF: jobLike.ordinePF || doc.id,
        department: String(jobLike.department || 'N/D'),
        collection: collectionName,
        changedFields: syncRes.changedFields,
        ...(syncRes.prevBadgeHint ? { prevBadgeHint: syncRes.prevBadgeHint } : {}),
        ...(syncRes.nextBadgeHint ? { nextBadgeHint: syncRes.nextBadgeHint } : {}),
      });
    }

    pendingCandidates.push({
      ref: doc.ref,
      collectionName,
    });
  };

  jobsSnap.docs.forEach((doc) => inspectDoc(doc, 'jobOrders'));
  groupsSnap.docs.forEach((doc) => inspectDoc(doc, 'workGroups'));

  return {
    totalOpenJobsScanned,
    jobsNeedingSyncCount,
    changesByField,
    sampleOrders,
    pendingCandidates,
    context: {
      templates,
      cycles,
      departments,
      phaseTypes,
      jobCycleById,
    },
  };
}

/**
 * FASE 134: Dry-Run (sola lettura) che confronta le fasi delle commesse/gruppi aperti
 * con i metadati live di workPhaseTemplates e ricalcola materialReady senza scrivere su Firestore.
 */
export async function previewOpenJobsPhaseTemplateSync(): Promise<OpenJobsPhaseTemplateSyncPreview> {
  try {
    await ensureAdmin();
    const scan = await scanOpenJobsForPhaseTemplateSync();
    return {
      success: true,
      totalOpenJobsScanned: scan.totalOpenJobsScanned,
      jobsNeedingSyncCount: scan.jobsNeedingSyncCount,
      changesByField: scan.changesByField,
      sampleOrders: scan.sampleOrders,
    };
  } catch (error: any) {
    console.error('[previewOpenJobsPhaseTemplateSync] Errore:', error);
    return {
      success: false,
      message: error?.message || 'Errore durante l\'analisi delle commesse aperte.',
      totalOpenJobsScanned: 0,
      jobsNeedingSyncCount: 0,
      changesByField: {},
      sampleOrders: [],
    };
  }
}

/**
 * FASE 134: Applica in batch chunked (<= 400 ops) il riallineamento idempotente dei metadati fase
 * e di materialReady sulle sole commesse/gruppi aperti effettivamente difformi.
 */
export async function applyOpenJobsPhaseTemplateSync(): Promise<OpenJobsPhaseTemplateSyncApplyResult> {
  try {
    await ensureAdmin();
    const scan = await scanOpenJobsForPhaseTemplateSync();

    if (scan.pendingCandidates.length === 0) {
      return {
        success: true,
        message: 'Tutte le commesse aperte sono già allineate ai template correnti.',
        totalOpenJobsScanned: scan.totalOpenJobsScanned,
        updatedJobsCount: 0,
        changesByField: {},
      };
    }

    const { templates, cycles, departments, phaseTypes, jobCycleById } = scan.context;
    const appliedChangesByField: Record<string, number> = {};
    let updatedJobsCount = 0;

    const TX_CONCURRENCY = 10;
    for (let i = 0; i < scan.pendingCandidates.length; i += TX_CONCURRENCY) {
      const slice = scan.pendingCandidates.slice(i, i + TX_CONCURRENCY);
      const results = await Promise.all(
        slice.map((candidate) =>
          adminDb.runTransaction(async (t) => {
            const freshSnap = await t.get(candidate.ref);
            if (!freshSnap.exists) return null;

            const raw = (freshSnap.data() || {}) as Partial<JobOrder & WorkGroup>;
            const inferredGroupCycleId =
              candidate.collectionName === 'workGroups' &&
              !raw.workCycleId &&
              Array.isArray(raw.jobOrderIds)
                ? raw.jobOrderIds.map((jid) => jobCycleById.get(jid)).find(Boolean)
                : undefined;

            const freshJobLike = {
              ...raw,
              id: freshSnap.id,
              ...(inferredGroupCycleId ? { workCycleId: inferredGroupCycleId } : {}),
              ordinePF:
                raw.ordinePF ||
                (Array.isArray(raw.jobOrderPFs) && raw.jobOrderPFs.length > 0
                  ? raw.jobOrderPFs.join(', ')
                  : freshSnap.id),
              phases: Array.isArray(raw.phases) ? raw.phases : [],
            } as JobOrder;

            if (!isJobOpenForPhaseTemplateSync(freshJobLike)) {
              return null;
            }

            const deptDependsOnPrep = resolveDepartmentDependsOnPreparation(
              freshJobLike.department,
              departments
            );
            const freshSync = computeJobPhasesTemplateSync(
              freshJobLike,
              templates,
              phaseTypes,
              deptDependsOnPrep,
              cycles
            );

            if (!freshSync.changed) {
              return null;
            }

            const normalizedPhases = normalizePhasesForFirestore(freshSync.updatedPhases);
            t.update(candidate.ref, {
              phases: normalizedPhases,
              updatedAt: admin.firestore.FieldValue.serverTimestamp(),
            });
            return freshSync.changedFields;
          })
        )
      );

      for (const fields of results) {
        if (!fields) continue;
        updatedJobsCount++;
        for (const field of fields) {
          appliedChangesByField[field] = (appliedChangesByField[field] || 0) + 1;
        }
      }
    }

    await bumpMrpSyncVersion('jobsBom', 'work-phase-management:applyOpenJobsPhaseTemplateSync');
    revalidatePath('/admin/work-phase-management');
    revalidatePath('/admin/programmazione');
    revalidatePath('/admin/production-console');
    revalidatePath('/admin/data-management');
    revalidatePath('/scan-job');

    return {
      success: true,
      message: `Riallineamento completato: ${updatedJobsCount} commesse/gruppi aperti aggiornati su ${scan.totalOpenJobsScanned} analizzati.`,
      totalOpenJobsScanned: scan.totalOpenJobsScanned,
      updatedJobsCount,
      changesByField: appliedChangesByField,
    };
  } catch (error: any) {
    console.error('[applyOpenJobsPhaseTemplateSync] Errore:', error);
    return {
      success: false,
      message: error?.message || 'Errore durante l\'applicazione del riallineamento.',
      totalOpenJobsScanned: 0,
      updatedJobsCount: 0,
      changesByField: {},
    };
  }
}

