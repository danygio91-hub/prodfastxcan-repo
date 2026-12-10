import type { Article, ArticlePhaseTime, Department, JobOrder, JobPhase, WorkCycle, WorkPhaseTemplate } from '@/types';
import {
  isPhaseEffectivelyNonBlocking,
  isPreparationPhase,
  resolveCyclePrepOverrideMode,
  resolveDepartmentDependsOnPreparation,
  updatePhasesMaterialReadiness,
  type PhaseTypeConfig,
} from './phase-utils';

const CONCLUDED_OR_CLOSED_STATUSES = new Set([
  'FINE_PRODUZIONE',
  'FINE PRODUZIONE',
  'FINE PROD.',
  'COMPLETED',
  'COMPLETATO',
  'COMPLETATA',
  'COMPLETATO PROD',
  'COMPLETATO PROD.',
  'SPEDITO',
  'SPEDITA',
  'SHIPPED',
  'CHIUSO',
  'CHIUSA',
  'CLOSED',
  'CONCLUSA',
  'CONCLUSO',
  'CONCLUSE',
  'ANNULLATO',
  'ANNULLATA',
  'CANCELLED',
]);

/**
 * FASE 95 — Propagazione Globale Tempi/Cicli su tutte le Commesse Attive.
 * Esclude SOLO le commesse con stato "Conclusa" (Completate, Spedite, Chiuse, Annullate).
 * Tutte le altre commesse ("Pianificate", "Avviate", "In Produzione", incluse commesse manuali
 * come REINTEGRO.NC) DEVONO essere incluse nella sincronizzazione.
 */
export function isJobEligibleForArticleSync(job: Partial<JobOrder> | null | undefined): boolean {
  if (!job) return false;

  if (
    job.overallEndTime ||
    job.forcedCompletion === true
  ) {
    return false;
  }

  const rawStatus = (job.status || '').toUpperCase().trim();
  if (CONCLUDED_OR_CLOSED_STATUSES.has(rawStatus)) {
    return false;
  }

  return true;
}

export function createJobPhaseFromTemplate(
  template: WorkPhaseTemplate,
  sequence: number,
  options?: {
    theoreticalWeight?: number;
    expectedMinutesPerPiece?: number;
    materialReady?: boolean;
    isEstimated?: boolean;
    existingPhase?: JobPhase;
    phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
    cycle?: Partial<WorkCycle> | null;
    isIndependentOverride?: boolean;
  }
): JobPhase {
  const existing = options?.existingPhase;
  const tplTracksTimeRaw =
    (template as any).tracksTime !== undefined
      ? (template as any).tracksTime
      : (template as any).enableTimeTracking;
  const phaseType = template.type || 'production';
  const effectiveIndependent =
    typeof options?.isIndependentOverride === 'boolean'
      ? options.isIndependentOverride
      : isPhaseEffectivelyNonBlocking(template, options?.cycle, options?.phaseTypes);
  const forcedBlocking =
    !effectiveIndependent &&
    Boolean(options?.cycle) &&
    resolveCyclePrepOverrideMode(template, options?.cycle, options?.phaseTypes) === 'blocking';
  const defaultReady = Boolean(
    effectiveIndependent || isPreparationPhase(phaseType, options?.phaseTypes)
  );

  const built: JobPhase = {
    id: template.id,
    name: template.name,
    status: existing?.status || 'pending',
    materialReady:
      typeof options?.materialReady === 'boolean' ? options.materialReady : defaultReady,
    workPeriods: Array.isArray(existing?.workPeriods) ? existing!.workPeriods : [],
    sequence,
    type: phaseType,
    tracksTime: tplTracksTimeRaw !== false,
    requiresMaterialScan: Boolean(template.requiresMaterialScan),
    requiresMaterialSearch: Boolean(template.requiresMaterialSearch),
    requiresMaterialAssociation: Boolean(template.requiresMaterialAssociation),
    allowedMaterialTypes: Array.isArray(template.allowedMaterialTypes)
      ? [...template.allowedMaterialTypes]
      : [],
    materialConsumptions: Array.isArray(existing?.materialConsumptions) ? existing!.materialConsumptions : [],
    qualityResult: existing?.qualityResult ?? null,
    departmentCodes: Array.isArray(template.departmentCodes) ? [...template.departmentCodes] : [],
    isIndependent: effectiveIndependent,
    theoreticalWeight:
      typeof options?.theoreticalWeight === 'number' && !isNaN(options.theoreticalWeight)
        ? options.theoreticalWeight
        : 1,
    expectedMinutesPerPiece:
      typeof options?.expectedMinutesPerPiece === 'number' && !isNaN(options.expectedMinutesPerPiece)
        ? options.expectedMinutesPerPiece
        : 0,
  };

  if (existing?.materialStatus !== undefined) {
    built.materialStatus = existing.materialStatus;
  }
  if (existing?.forced !== undefined) {
    built.forced = existing.forced;
  }
  if (existing?.postponed !== undefined) {
    built.postponed = existing.postponed;
  }
  if (existing?.workstationScannedAndVerified !== undefined) {
    built.workstationScannedAndVerified = existing.workstationScannedAndVerified;
  }
  if (typeof options?.isEstimated === 'boolean') {
    built.isEstimated = options.isEstimated;
  } else if (existing?.isEstimated !== undefined) {
    built.isEstimated = existing.isEstimated;
  }

  if (forcedBlocking) {
    built.forcedBlockingByCycle = true;
  }

  return built;
}

export interface BuildInitialJobPhasesParams {
  cycle?: Partial<WorkCycle> | null;
  phaseTemplates: ReadonlyArray<WorkPhaseTemplate>;
  article?: Partial<Article> | null;
  workCycleId?: string | null;
  departmentCode?: string | null;
  departments?: ReadonlyArray<Partial<Department>> | null;
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
  dependsOnPreparation?: boolean;
  applyTimeDistribution?: (phases: JobPhase[]) => JobPhase[];
}

/**
 * SSoT unica per la costruzione iniziale delle fasi di una nuova commessa a partire
 * dai template live e dal ciclo/anagrafica articolo:
 * - applica sempre i flag strutturali aggiornati da `workPhaseTemplates`
 * - eredita eventuali tempi granulari configurati su `article.phaseTimes`
 * - esegue sempre `updatePhasesMaterialReadiness(..., { dependsOnPreparation, phaseTypes })`
 */
export function buildInitialJobPhasesFromMaster({
  cycle,
  phaseTemplates,
  article,
  workCycleId,
  departmentCode,
  departments,
  phaseTypes,
  dependsOnPreparation,
  applyTimeDistribution,
}: BuildInitialJobPhasesParams): JobPhase[] {
  const templatesById = new Map(phaseTemplates.map((t) => [t.id, t]));
  const secondaryId = String(article?.secondaryWorkCycleId || '').trim();
  const normalizedCycleId = String(workCycleId || cycle?.id || '').trim();
  const useSecondary = Boolean(
    secondaryId && secondaryId !== 'manual' && normalizedCycleId && normalizedCycleId === secondaryId
  );
  const articlePhaseTimes = useSecondary ? article?.phaseTimesSecondary : article?.phaseTimes;

  const resolveConfiguredMinutes = (tpl: WorkPhaseTemplate): { minutes: number; explicit: boolean } => {
    const entry = articlePhaseTimes?.[tpl.id] ?? articlePhaseTimes?.[tpl.name];
    if (entry !== undefined && entry !== null) {
      const parsed = parseMinutesValue(entry.expectedMinutesPerPiece);
      if (parsed !== null && parsed > 0) {
        return { minutes: parsed, explicit: true };
      }
    }
    return { minutes: 0, explicit: false };
  };

  let rawPhases: JobPhase[] = [];

  if (cycle && Array.isArray(cycle.phaseTemplateIds) && cycle.phaseTemplateIds.length > 0) {
    let seq = 0;
    rawPhases = cycle.phaseTemplateIds
      .map((tplId, idx) => {
        const tpl = templatesById.get(tplId);
        if (!tpl) return null;
        seq += 1;
        const { minutes, explicit } = resolveConfiguredMinutes(tpl);
        return createJobPhaseFromTemplate(tpl, seq, {
          theoreticalWeight: cycle.phaseWeights?.[idx] ?? 1,
          expectedMinutesPerPiece: minutes,
          ...(explicit ? { isEstimated: false } : {}),
          phaseTypes,
          cycle,
        });
      })
      .filter((p): p is JobPhase => p !== null);
  } else if (
    (!normalizedCycleId || normalizedCycleId === 'manual') &&
    articlePhaseTimes &&
    typeof articlePhaseTimes === 'object' &&
    Object.keys(articlePhaseTimes).length > 0
  ) {
    const enabledTemplates = phaseTemplates
      .filter((tpl) => {
        const entry = articlePhaseTimes[tpl.id];
        return Boolean(entry && entry.enabled !== false);
      })
      .sort((a, b) => {
        const seqA = typeof a.sequence === 'number' ? a.sequence : Number.MAX_SAFE_INTEGER;
        const seqB = typeof b.sequence === 'number' ? b.sequence : Number.MAX_SAFE_INTEGER;
        if (seqA !== seqB) return seqA - seqB;
        return (a.name || '').localeCompare(b.name || '');
      });

    rawPhases = enabledTemplates.map((tpl, idx) => {
      const { minutes, explicit } = resolveConfiguredMinutes(tpl);
      return createJobPhaseFromTemplate(tpl, idx + 1, {
        theoreticalWeight: 1,
        expectedMinutesPerPiece: minutes,
        ...(explicit ? { isEstimated: false } : {}),
        phaseTypes,
      });
    });
  }

  if (rawPhases.length === 0) return [];

  const withTimes = applyTimeDistribution ? applyTimeDistribution(rawPhases) : rawPhases;
  const resolvedDeptCode =
    departmentCode ??
    article?.defaultDepartmentCode ??
    article?.defaultDepartmentId ??
    article?.department;
  const resolvedDependsOnPrep =
    typeof dependsOnPreparation === 'boolean'
      ? dependsOnPreparation
      : resolveDepartmentDependsOnPreparation(resolvedDeptCode, departments);

  return updatePhasesMaterialReadiness(withTimes, {
    dependsOnPreparation: resolvedDependsOnPrep,
    phaseTypes,
  });
}

function parseMinutesValue(raw: unknown): number | null {
  if (raw === '' || raw === null || raw === undefined) return null;
  const normalized = typeof raw === 'string' ? raw.replace(',', '.') : raw;
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < 0) return 0;
  return num;
}

function phasesAreEquivalent(a: JobPhase[], b: JobPhase[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (
      left.id !== right.id ||
      (left.name || '').trim() !== (right.name || '').trim() ||
      (left.sequence ?? 0) !== (right.sequence ?? 0) ||
      (left.type || 'production') !== (right.type || 'production') ||
      (left.expectedMinutesPerPiece ?? 0) !== (right.expectedMinutesPerPiece ?? 0) ||
      (left.theoreticalWeight ?? 1) !== (right.theoreticalWeight ?? 1)
    ) {
      return false;
    }
  }
  return true;
}

export interface ArticleCycleSyncInput {
  job: JobOrder;
  article: Partial<Article>;
  workCycles: WorkCycle[];
  phaseTemplates: WorkPhaseTemplate[];
  departments?: ReadonlyArray<Partial<Department>> | null;
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
  dependsOnPreparation?: boolean;
}

export interface ArticleCycleSyncResult {
  phases: JobPhase[];
  workCycleId: string;
  expectedMinutesDefault: number;
  expectedHours: number;
  orePreviste: number;
  changed: boolean;
}

/**
 * FASE 95: Calcola con Hard-Override l'intero array delle fasi, il workCycleId,
 * expectedMinutesDefault e le ore previste (expectedHours / orePreviste) basandosi su job.qta
 * e sulla somma dei tempi del nuovo ciclo dell'articolo master.
 */
export function computeArticleCycleSyncForJob({
  job,
  article,
  workCycles,
  phaseTemplates,
  departments,
  phaseTypes,
  dependsOnPreparation,
}: ArticleCycleSyncInput): ArticleCycleSyncResult {
  const existingPhases = Array.isArray(job.phases) ? job.phases : [];
  const secondaryId = (article.secondaryWorkCycleId || '').trim();
  const primaryId = (article.workCycleId || '').trim();
  const jobCycleId = (job.workCycleId || '').trim();

  const useSecondary = Boolean(
    secondaryId && secondaryId !== 'manual' && jobCycleId && jobCycleId === secondaryId
  );

  const targetCycleId = useSecondary ? secondaryId : primaryId;
  const resolvedWorkCycleId = targetCycleId || jobCycleId || 'manual';
  const targetPhaseTimes: Record<string, ArticlePhaseTime> | undefined = useSecondary
    ? article.phaseTimesSecondary
    : article.phaseTimes;

  const rawExpectedTotal = useSecondary
    ? article.expectedMinutesSecondary
    : article.expectedMinutesDefault;
  const parsedExpectedTotal = parseMinutesValue(rawExpectedTotal);

  const templatesById = new Map(phaseTemplates.map((t) => [t.id, t]));
  const templatesByNameUpper = new Map(
    phaseTemplates.map((t) => [(t.name || '').toUpperCase().trim(), t])
  );
  const cyclesById = new Map(workCycles.map((c) => [c.id, c]));

  const findExistingPhase = (tpl: WorkPhaseTemplate): JobPhase | undefined => {
    const upperName = (tpl.name || '').toUpperCase().trim();
    return existingPhases.find(
      (p) => p.id === tpl.id || (p.name || '').toUpperCase().trim() === upperName
    );
  };

  const resolvePhaseExpectedMinutes = (
    tpl: WorkPhaseTemplate,
    existing?: JobPhase
  ): number => {
    const entry = targetPhaseTimes?.[tpl.id];
    if (entry !== undefined && entry !== null) {
      const parsed = parseMinutesValue(entry.expectedMinutesPerPiece);
      return parsed !== null ? parsed : 0;
    }
    if (
      existing &&
      typeof existing.expectedMinutesPerPiece === 'number' &&
      Number.isFinite(existing.expectedMinutesPerPiece)
    ) {
      return existing.expectedMinutesPerPiece;
    }
    return 0;
  };

  let nextPhases: JobPhase[] = existingPhases;
  const selectedCycle =
    resolvedWorkCycleId !== 'manual' ? cyclesById.get(resolvedWorkCycleId) : undefined;

  if (selectedCycle && Array.isArray(selectedCycle.phaseTemplateIds)) {
    let seq = 0;
    nextPhases = selectedCycle.phaseTemplateIds
      .map((tplId, idx) => {
        const tpl = templatesById.get(tplId);
        if (!tpl) return null;
        seq += 1;
        const existing = findExistingPhase(tpl);
        return createJobPhaseFromTemplate(tpl, seq, {
          theoreticalWeight: selectedCycle.phaseWeights?.[idx] ?? 1,
          expectedMinutesPerPiece: resolvePhaseExpectedMinutes(tpl, existing),
          existingPhase: existing,
          phaseTypes,
          cycle: selectedCycle,
        });
      })
      .filter((p): p is JobPhase => p !== null);
  } else if (targetPhaseTimes && typeof targetPhaseTimes === 'object') {
    const hasConfiguredKeys = Object.keys(targetPhaseTimes).length > 0;
    if (hasConfiguredKeys) {
      const enabledTemplates = phaseTemplates
        .filter((tpl) => {
          const entry = targetPhaseTimes[tpl.id];
          return Boolean(entry && entry.enabled !== false);
        })
        .sort((a, b) => {
          const seqA = typeof a.sequence === 'number' ? a.sequence : Number.MAX_SAFE_INTEGER;
          const seqB = typeof b.sequence === 'number' ? b.sequence : Number.MAX_SAFE_INTEGER;
          if (seqA !== seqB) return seqA - seqB;
          return (a.name || '').localeCompare(b.name || '');
        });

      nextPhases = enabledTemplates.map((tpl, idx) => {
        const existing = findExistingPhase(tpl);
        return createJobPhaseFromTemplate(tpl, idx + 1, {
          theoreticalWeight: existing?.theoreticalWeight ?? 1,
          expectedMinutesPerPiece: resolvePhaseExpectedMinutes(tpl, existing),
          existingPhase: existing,
          phaseTypes,
        });
      });
    } else if (existingPhases.length > 0) {
      nextPhases = existingPhases.map((p) => {
        if (p.status === 'completed' || p.status === 'skipped') return p;
        const tpl =
          templatesById.get(p.id) ||
          templatesByNameUpper.get((p.name || '').toUpperCase().trim());
        if (!tpl) return p;
        const nextIndep = isPhaseEffectivelyNonBlocking(tpl, selectedCycle, phaseTypes);
        const forcedBlocking =
          !nextIndep &&
          resolveCyclePrepOverrideMode(tpl, selectedCycle, phaseTypes) === 'blocking';
        const { forcedBlockingByCycle: _staleForced, ...restPhase } = p;
        return {
          ...restPhase,
          type: tpl.type || p.type || 'production',
          isIndependent: nextIndep,
          ...(forcedBlocking ? { forcedBlockingByCycle: true } : {}),
          departmentCodes: Array.isArray(tpl.departmentCodes) ? [...tpl.departmentCodes] : [],
          allowedMaterialTypes: Array.isArray(tpl.allowedMaterialTypes) ? [...tpl.allowedMaterialTypes] : [],
          tracksTime: tpl.tracksTime !== false,
          requiresMaterialScan: Boolean(tpl.requiresMaterialScan),
          requiresMaterialSearch: Boolean(tpl.requiresMaterialSearch),
          requiresMaterialAssociation: Boolean(tpl.requiresMaterialAssociation),
        };
      });
    }
  } else if (existingPhases.length > 0) {
    nextPhases = existingPhases.map((p) => {
      if (p.status === 'completed' || p.status === 'skipped') return p;
      const tpl =
        templatesById.get(p.id) ||
        templatesByNameUpper.get((p.name || '').toUpperCase().trim());
      if (!tpl) return p;
      const expectedMinutesPerPiece = targetPhaseTimes
        ? resolvePhaseExpectedMinutes(tpl, p)
        : (p.expectedMinutesPerPiece ?? 0);
      const { forcedBlockingByCycle: _staleForced, ...restPhase } = p;
      return {
        ...restPhase,
        type: tpl.type || p.type || 'production',
        isIndependent: isPhaseEffectivelyNonBlocking(tpl, selectedCycle, phaseTypes),
        departmentCodes: Array.isArray(tpl.departmentCodes) ? [...tpl.departmentCodes] : [],
        allowedMaterialTypes: Array.isArray(tpl.allowedMaterialTypes) ? [...tpl.allowedMaterialTypes] : [],
        tracksTime: tpl.tracksTime !== false,
        requiresMaterialScan: Boolean(tpl.requiresMaterialScan),
        requiresMaterialSearch: Boolean(tpl.requiresMaterialSearch),
        requiresMaterialAssociation: Boolean(tpl.requiresMaterialAssociation),
        expectedMinutesPerPiece,
      };
    });
  }

  // FASE 134: Ricalcola sempre `materialReady` con SSoT unica in base al reparto della commessa
  const resolvedDependsOnPrep =
    typeof dependsOnPreparation === 'boolean'
      ? dependsOnPreparation
      : resolveDepartmentDependsOnPreparation(
          job.department ?? article.defaultDepartmentCode ?? article.defaultDepartmentId ?? article.department,
          departments
        );
  nextPhases = updatePhasesMaterialReadiness(nextPhases, {
    dependsOnPreparation: resolvedDependsOnPrep,
    phaseTypes,
  });

  // FASE 95: Somma dei tempi per pezzo del nuovo ciclo
  const sumCycleMinutes = nextPhases.reduce(
    (acc, p) => acc + (typeof p.expectedMinutesPerPiece === 'number' && !isNaN(p.expectedMinutesPerPiece) ? p.expectedMinutesPerPiece : 0),
    0
  );
  const roundedSumCycleMinutes = Math.round(sumCycleMinutes * 1000) / 1000;

  const resolvedExpectedDefault =
    parsedExpectedTotal !== null && parsedExpectedTotal > 0
      ? parsedExpectedTotal
      : roundedSumCycleMinutes > 0
        ? roundedSumCycleMinutes
        : typeof job.expectedMinutesDefault === 'number' && Number.isFinite(job.expectedMinutesDefault)
          ? job.expectedMinutesDefault
          : 0;

  const qty = Number(job.qta ?? (job as any).qty ?? job.qtaRichiesta ?? 0);
  const totalCycleMinutes = resolvedExpectedDefault > 0 ? resolvedExpectedDefault : roundedSumCycleMinutes;
  const rawHours = qty > 0 && totalCycleMinutes > 0 ? (qty * totalCycleMinutes) / 60 : 0;
  const expectedHours = rawHours > 0 ? Math.max(0.1, Math.round(rawHours * 100) / 100) : 0;

  return {
    phases: nextPhases,
    workCycleId: resolvedWorkCycleId,
    expectedMinutesDefault: resolvedExpectedDefault,
    expectedHours,
    orePreviste: expectedHours,
    changed: true,
  };
}

