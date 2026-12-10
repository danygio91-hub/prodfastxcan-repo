import type { Department, JobOrder, JobPhase, WorkCycle, WorkPhaseTemplate } from '@/types';
import { getProductionHandoffBadge } from './mag-projection-utils';
import {
  isExternalPhase,
  isPhaseEffectivelyNonBlocking,
  isPreparationPhase,
  resolveCyclePrepOverrideMode,
  resolveDepartmentDependsOnPreparation,
  updatePhasesMaterialReadiness,
  type PhaseTypeConfig,
} from './phase-utils';

export type TemplatesLookupInput =
  | Map<string, WorkPhaseTemplate>
  | Record<string, WorkPhaseTemplate>
  | ReadonlyArray<WorkPhaseTemplate>;

export type CyclesLookupInput =
  | Map<string, Partial<WorkCycle>>
  | Record<string, Partial<WorkCycle>>
  | ReadonlyArray<Partial<WorkCycle>>;

export interface JobPhasesTemplateSyncResult {
  changed: boolean;
  updatedPhases: JobPhase[];
  changedFields: string[];
  prevBadgeHint?: string;
  nextBadgeHint?: string;
}

export interface OpenJobsPhaseTemplateSyncSample {
  id: string;
  ordinePF: string;
  department: string;
  collection: 'jobOrders' | 'workGroups';
  changedFields: string[];
  prevBadgeHint?: string;
  nextBadgeHint?: string;
}

export interface OpenJobsPhaseTemplateSyncPreview {
  success: boolean;
  message?: string;
  totalOpenJobsScanned: number;
  jobsNeedingSyncCount: number;
  changesByField: Record<string, number>;
  sampleOrders: OpenJobsPhaseTemplateSyncSample[];
}

export interface OpenJobsPhaseTemplateSyncApplyResult {
  success: boolean;
  message: string;
  totalOpenJobsScanned: number;
  updatedJobsCount: number;
  changesByField: Record<string, number>;
}

const EXCLUDED_SYNC_STATUSES = new Set([
  'CHIUSO',
  'CHIUSA',
  'CLOSED',
  'COMPLETED',
  'COMPLETATO',
  'COMPLETATA',
  'SPEDITO',
  'SPEDITA',
  'SHIPPED',
  'ANNULLATO',
  'ANNULLATA',
  'CANCELLED',
  'CANCELED',
  'ARCHIVIATO',
  'ARCHIVIATA',
  'ARCHIVED',
]);

/**
 * Restituisce true se la commessa/gruppo è ancora aperta e idonea al riallineamento
 * dei metadati strutturali delle fasi (esclude CHIUSO, SPEDITA/Spedito, ANNULLATO, Archiviato).
 */
export function isJobOpenForPhaseTemplateSync(
  job: Pick<JobOrder, 'status' | 'forcedCompletion' | 'overallEndTime'> | null | undefined
): boolean {
  if (!job) return false;
  if (job.forcedCompletion === true) return false;

  const upperStatus = String(job.status ?? '').trim().toUpperCase();
  if (EXCLUDED_SYNC_STATUSES.has(upperStatus)) {
    return false;
  }

  if (job.overallEndTime && upperStatus !== 'FINE_PRODUZIONE' && upperStatus !== 'FINE PRODUZIONE') {
    return false;
  }

  return true;
}

function cleanStringArray(arr?: ReadonlyArray<string> | null): string[] {
  if (!Array.isArray(arr)) return [];
  return arr.map((v) => String(v ?? '').trim()).filter(Boolean);
}

function stringArraysEqual(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function resolveTemplateMap(input: TemplatesLookupInput): {
  byId: Map<string, WorkPhaseTemplate>;
  byUpperName: Map<string, WorkPhaseTemplate>;
} {
  const byId = new Map<string, WorkPhaseTemplate>();
  const byUpperName = new Map<string, WorkPhaseTemplate>();

  const register = (keyHint: string | null, tpl: WorkPhaseTemplate | undefined | null) => {
    if (!tpl || typeof tpl !== 'object') return;
    if (tpl.id) byId.set(tpl.id, tpl);
    if (keyHint) byId.set(keyHint, tpl);
    const upperName = String(tpl.name || '').trim().toUpperCase();
    if (upperName && !byUpperName.has(upperName)) {
      byUpperName.set(upperName, tpl);
    }
    if (keyHint && !byUpperName.has(keyHint.trim().toUpperCase())) {
      byUpperName.set(keyHint.trim().toUpperCase(), tpl);
    }
  };

  if (input instanceof Map) {
    input.forEach((tpl, key) => register(key, tpl));
  } else if (Array.isArray(input)) {
    for (const tpl of input) {
      register(tpl?.id ?? null, tpl);
    }
  } else if (input && typeof input === 'object') {
    for (const [key, tpl] of Object.entries(input)) {
      register(key, tpl);
    }
  }

  return { byId, byUpperName };
}

function findMatchingTemplate(
  phase: JobPhase,
  lookup: { byId: Map<string, WorkPhaseTemplate>; byUpperName: Map<string, WorkPhaseTemplate> }
): WorkPhaseTemplate | undefined {
  if (phase.id && lookup.byId.has(phase.id)) {
    return lookup.byId.get(phase.id);
  }
  const upperName = String(phase.name || '').trim().toUpperCase();
  if (upperName && lookup.byUpperName.has(upperName)) {
    return lookup.byUpperName.get(upperName);
  }
  return undefined;
}

function buildPhaseIdentityKey(phase: JobPhase, fallbackIndex: number): string {
  return `${phase.id || ''}::${phase.sequence ?? fallbackIndex}::${String(phase.name || '').trim().toUpperCase()}`;
}

function resolveCycleMap(input?: CyclesLookupInput | null): Map<string, Partial<WorkCycle>> {
  const byId = new Map<string, Partial<WorkCycle>>();
  if (!input) return byId;

  const register = (keyHint: string | null, cycle: Partial<WorkCycle> | undefined | null) => {
    if (!cycle || typeof cycle !== 'object') return;
    const id = String(cycle.id || keyHint || '').trim();
    if (id) byId.set(id, cycle);
  };

  if (input instanceof Map) {
    input.forEach((c, key) => register(key, c));
  } else if (Array.isArray(input)) {
    for (const c of input) {
      register(c?.id ?? null, c);
    }
  } else if (typeof input === 'object') {
    for (const [key, c] of Object.entries(input)) {
      register(key, c);
    }
  }

  return byId;
}

/**
 * Helper puro per riallineare in sicurezza le fasi NON concluse (`status !== 'completed' && status !== 'skipped'`)
 * ai metadati strutturali correnti dei `workPhaseTemplates` (combinati con gli override bidirezionali
 * per ciclo `blockingPrepPhaseIds` / `nonBlockingPrepPhaseIds`), ricalcolando poi `materialReady` tramite
 * `updatePhasesMaterialReadiness`.
 *
 * Non altera mai fasi già `completed` o `skipped`, né tocca avanzamenti/timbrature/tempi/note.
 */
export function computeJobPhasesTemplateSync(
  job: JobOrder,
  templatesByIdOrName: TemplatesLookupInput,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null,
  deptDependsOnPrep?: boolean,
  cyclesByIdOrArray?: CyclesLookupInput | null
): JobPhasesTemplateSyncResult {
  const originalPhases = Array.isArray(job?.phases) ? job.phases : [];

  if (!isJobOpenForPhaseTemplateSync(job) || originalPhases.length === 0) {
    return {
      changed: false,
      updatedPhases: originalPhases,
      changedFields: [],
    };
  }

  const resolvedDependsOnPrep =
    typeof deptDependsOnPrep === 'boolean'
      ? deptDependsOnPrep
      : resolveDepartmentDependsOnPreparation(job.department);

  const syntheticDepartments: Partial<Department>[] | undefined = job.department
    ? [{ code: job.department, dependsOnPreparation: resolvedDependsOnPrep }]
    : undefined;

  const prevBadge = getProductionHandoffBadge(job, syntheticDepartments, phaseTypes);
  const templateLookup = resolveTemplateMap(templatesByIdOrName);
  const cycleLookup = resolveCycleMap(cyclesByIdOrArray);
  const cleanCycleId = String(job.workCycleId || '').trim();
  const jobCycle =
    cleanCycleId && cleanCycleId !== 'manual' ? cycleLookup.get(cleanCycleId) : undefined;
  const changedFieldSet = new Set<string>();
  let anyMetadataChanged = false;

  const draftPhases: JobPhase[] = originalPhases.map((origPhase) => {
    if (!origPhase || origPhase.status === 'completed' || origPhase.status === 'skipped') {
      return origPhase;
    }

    const tpl = findMatchingTemplate(origPhase, templateLookup);
    if (!tpl) {
      return origPhase;
    }

    const nextPhase: JobPhase = { ...origPhase };
    const nextType = tpl.type || 'production';
    const currType = origPhase.type || 'production';
    if (currType !== nextType) {
      nextPhase.type = nextType;
      changedFieldSet.add('type');
      anyMetadataChanged = true;
    }

    const nextIndependent = isPhaseEffectivelyNonBlocking(tpl, jobCycle, phaseTypes);
    const currIndependent = Boolean(origPhase.isIndependent);
    if (currIndependent !== nextIndependent) {
      nextPhase.isIndependent = nextIndependent;
      changedFieldSet.add('isIndependent');
      anyMetadataChanged = true;
    }

    const nextForcedBlocking =
      !nextIndependent &&
      Boolean(jobCycle) &&
      resolveCyclePrepOverrideMode(tpl, jobCycle, phaseTypes) === 'blocking';
    const currForcedBlocking = Boolean(origPhase.forcedBlockingByCycle);
    if (currForcedBlocking !== nextForcedBlocking) {
      if (nextForcedBlocking) {
        nextPhase.forcedBlockingByCycle = true;
      } else {
        delete nextPhase.forcedBlockingByCycle;
      }
      changedFieldSet.add('forcedBlockingByCycle');
      anyMetadataChanged = true;
    }

    const nextDeptCodes = cleanStringArray(tpl.departmentCodes);
    const currDeptCodes = cleanStringArray(origPhase.departmentCodes);
    if (!stringArraysEqual(currDeptCodes, nextDeptCodes)) {
      nextPhase.departmentCodes = nextDeptCodes;
      changedFieldSet.add('departmentCodes');
      anyMetadataChanged = true;
    }

    const nextMaterialTypes = cleanStringArray(tpl.allowedMaterialTypes);
    const currMaterialTypes = cleanStringArray(origPhase.allowedMaterialTypes);
    if (!stringArraysEqual(currMaterialTypes, nextMaterialTypes)) {
      nextPhase.allowedMaterialTypes = nextMaterialTypes;
      changedFieldSet.add('allowedMaterialTypes');
      anyMetadataChanged = true;
    }

    const tplTracksTimeRaw =
      (tpl as any).tracksTime !== undefined
        ? (tpl as any).tracksTime
        : (tpl as any).enableTimeTracking;
    const nextTracksTime = tplTracksTimeRaw !== false;
    const origTracksTimeRaw =
      (origPhase as any).tracksTime !== undefined
        ? (origPhase as any).tracksTime
        : (origPhase as any).enableTimeTracking;
    const currTracksTime = origTracksTimeRaw !== false;

    if (
      currTracksTime !== nextTracksTime ||
      ((tpl as any).enableTimeTracking !== undefined && origPhase.tracksTime === undefined)
    ) {
      nextPhase.tracksTime = nextTracksTime;
      if ('enableTimeTracking' in origPhase || 'enableTimeTracking' in tpl) {
        (nextPhase as any).enableTimeTracking = nextTracksTime;
      }
      changedFieldSet.add(
        (tpl as any).enableTimeTracking !== undefined && tpl.tracksTime === undefined
          ? 'enableTimeTracking'
          : 'tracksTime'
      );
      anyMetadataChanged = true;
    }

    const tplExternal =
      (tpl as any).isExternalRouting !== undefined
        ? Boolean((tpl as any).isExternalRouting)
        : isExternalPhase(nextType, phaseTypes);
    const currExternal =
      (origPhase as any).isExternalRouting !== undefined
        ? Boolean((origPhase as any).isExternalRouting)
        : isExternalPhase(currType, phaseTypes);

    if (
      currExternal !== tplExternal ||
      ((origPhase as any).isExternalRouting !== undefined &&
        Boolean((origPhase as any).isExternalRouting) !== tplExternal)
    ) {
      (nextPhase as any).isExternalRouting = tplExternal;
      changedFieldSet.add('isExternalRouting');
      anyMetadataChanged = true;
    }

    return nextPhase;
  });

  // Ricalcola materialReady con le regole SSoT (dependsOnPreparation + phaseTypes + isIndependent aggiornati)
  const readinessPhases = updatePhasesMaterialReadiness(draftPhases, {
    dependsOnPreparation: resolvedDependsOnPrep,
    phaseTypes,
  });

  // Costruisce mappa originali per preservare esattamente le fasi già completed/skipped
  const origByKey = new Map<string, JobPhase>();
  originalPhases.forEach((p, idx) => {
    if (p) origByKey.set(buildPhaseIdentityKey(p, idx), p);
  });

  let anyReadinessChanged = false;
  const finalPhases: JobPhase[] = readinessPhases.map((computedPhase, idx) => {
    const key = buildPhaseIdentityKey(computedPhase, idx);
    const origMatch = origByKey.get(key) ?? originalPhases.find((p) => p?.id === computedPhase.id);

    if (origMatch && (origMatch.status === 'completed' || origMatch.status === 'skipped')) {
      return origMatch;
    }

    if (origMatch && Boolean(origMatch.materialReady) !== Boolean(computedPhase.materialReady)) {
      changedFieldSet.add('materialReady');
      anyReadinessChanged = true;
    }

    return computedPhase;
  });

  const changed = anyMetadataChanged || anyReadinessChanged;
  const updatedJobForBadge: JobOrder = changed ? { ...job, phases: finalPhases } : job;
  const nextBadge = getProductionHandoffBadge(
    updatedJobForBadge,
    syntheticDepartments,
    phaseTypes
  );

  return {
    changed,
    updatedPhases: changed ? finalPhases : originalPhases,
    changedFields: Array.from(changedFieldSet),
    ...(prevBadge?.label ? { prevBadgeHint: prevBadge.label } : {}),
    ...(nextBadge?.label ? { nextBadgeHint: nextBadge.label } : {}),
  };
}

function isForcedBlockingPrepPhaseWithLookup(
  phase: JobPhase | null | undefined,
  lookup: { byId: Map<string, WorkPhaseTemplate>; byUpperName: Map<string, WorkPhaseTemplate> } | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!phase) return false;
  if (String(phase.status || '').trim().toLowerCase() === 'skipped') {
    return false;
  }
  if (phase.forcedBlockingByCycle === true) {
    return true;
  }
  if (!lookup) {
    return false;
  }

  const tpl = findMatchingTemplate(phase, lookup);
  if (!tpl) {
    return false;
  }

  const hasPhaseType = Boolean(String(phase.type || '').trim());
  const hasTplType = Boolean(String(tpl.type || '').trim());
  const isPrep =
    isPreparationPhase(phase.type, phaseTypes) ||
    isPreparationPhase(tpl.type, phaseTypes) ||
    (!hasPhaseType && !hasTplType);

  return isPrep && tpl.isIndependent === true && phase.isIndependent === false;
}

/**
 * Restituisce gli oggetti `JobPhase` di preparazione forzati bloccanti dal ciclo
 * (primariamente `phase.forcedBlockingByCycle === true`, o fallback retrocompatibile via template),
 * escludendo sempre eventuali fasi `skipped`.
 */
export function getForcedBlockingPrepPhaseItems(
  job: Pick<JobOrder, 'phases'> | null | undefined,
  templatesByIdOrName?: TemplatesLookupInput | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): JobPhase[] {
  const phases = Array.isArray(job?.phases) ? job!.phases : [];
  if (phases.length === 0) return [];

  const lookup = templatesByIdOrName ? resolveTemplateMap(templatesByIdOrName) : null;
  const sorted = [...phases].sort((a, b) => (a?.sequence ?? 0) - (b?.sequence ?? 0));

  return sorted.filter((phase) => isForcedBlockingPrepPhaseWithLookup(phase, lookup, phaseTypes));
}

/**
 * Restituisce l'elenco dei nomi (deduplicati in ordine di sequenza) delle fasi di preparazione
 * forzate bloccanti dal ciclo (`phase.forcedBlockingByCycle === true`, con fallback retrocompatibile
 * `template.isIndependent === true && phase.isIndependent === false` quando disponibili i template),
 * escludendo eventuali fasi già `skipped`.
 */
export function getForcedBlockingPrepPhases(
  job: Pick<JobOrder, 'phases'> | null | undefined,
  templatesByIdOrName?: TemplatesLookupInput | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): string[] {
  const matched = getForcedBlockingPrepPhaseItems(job, templatesByIdOrName, phaseTypes);
  const names: string[] = [];
  const seenUpper = new Set<string>();

  for (const phase of matched) {
    const cleanName = String(phase.name || '').trim();
    if (!cleanName) continue;
    const upper = cleanName.toUpperCase();
    if (seenUpper.has(upper)) continue;
    seenUpper.add(upper);
    names.push(cleanName);
  }

  return names;
}

