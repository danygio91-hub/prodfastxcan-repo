import { getISOWeek, getISOWeekYear } from 'date-fns';
import type { Article, Department, JobOrder, JobPhase, OverallStatus } from '@/types';
import {
  isFinishingPhase,
  isPhaseAssignedToMag,
  isPreparationPhase,
  isProductionPhase,
  resolveDepartmentDependsOnPreparation,
  type PhaseTypeConfig,
} from './phase-utils';
import { computeMagAreaHours } from './mag-time-utils';
import { getDerivedJobStatus } from './job-status';
import { resolveJobWeekAndYear, type ResolvedJobWeek } from './job-week-utils';
import { getJobDepartmentGroup } from './capacity-utils';
import { parseRobustDate } from './utils';

export type MagPrepStatus =
  | 'DA_PREPARARE'
  | 'IN_PREPARAZIONE'
  | 'PREP_PARZIALE_INDIP'
  | 'PREPARATA';

export type MagFinishingStatus =
  | 'IN_ATTESA_PROD'
  | 'PRONTA_FINITURA'
  | 'IN_FINITURA'
  | 'COMPLETATA_SPEDITA';

export type MagSubView = 'PREP' | 'FINISHING';
export type MagFilterOption = 'ALL' | 'TODO' | 'READY';

export interface MagEffectiveWeek extends ResolvedJobWeek {
  isRolledOver: boolean;
}

export interface MagPrepStageInfo {
  hasPrepPhases: boolean;
  includedInMagPrep: boolean;
  totalPrep: number;
  completedPrep: number;
  mandatoryPrepDone: boolean;
  openIndependentPrepCount: number;
  prepStatus: MagPrepStatus;
  plannedWeek: ResolvedJobWeek | null;
  effectiveWeek: MagEffectiveWeek | null;
  isMissingPrepDate: boolean;
  fallbackDeliveryWeekUsed: boolean;
}

export interface MagFinishingStageInfo {
  hasFinishingPhases: boolean;
  includedInMagFinishing: boolean;
  totalFinishing: number;
  completedFinishing: number;
  finishingStatus: MagFinishingStatus;
  plannedWeek: ResolvedJobWeek | null;
  effectiveWeek: MagEffectiveWeek | null;
}

export interface ProductionHandoffBadge {
  code: 'ATTESA_MAG' | 'PRONTA_PROD' | 'IN_FINITURA_MAG';
  label: 'Attesa MAG' | 'Pronta Prod.' | 'In Finitura MAG';
  tone: 'amber' | 'emerald' | 'cyan';
  tooltip: string;
}

export interface MagDashboardSummary {
  prepTabCount: number;
  finishingTabCount: number;
  readyForFinishingCount: number;
  prepCounts: Record<MagPrepStatus, number>;
  finishingCounts: Record<MagFinishingStatus, number>;
  prepOpenHours: number;
  prepMissingCount: number;
  finishingOpenHours: number;
  finishingMissingCount: number;
}

function isPhaseClosed(phase: JobPhase): boolean {
  return phase.status === 'completed' || phase.status === 'skipped';
}

function isJobExplicitlyShippedOrClosed(job: JobOrder, derivedStatus: OverallStatus): boolean {
  const statusLower = String(job.status || '').toLowerCase().trim();
  return (
    derivedStatus === 'CHIUSO' ||
    Boolean(job.packingListId) ||
    job.forcedCompletion === true ||
    statusLower.includes('spedit') ||
    ['shipped', 'chiuso', 'closed', 'completed', 'completata'].includes(statusLower)
  );
}

function applyMagWeekRollover(
  plannedWeek: ResolvedJobWeek | null,
  isOpen: boolean,
  now: Date
): MagEffectiveWeek | null {
  if (!plannedWeek) return null;

  const currentIsoWeek = getISOWeek(now);
  const currentIsoYear = getISOWeekYear(now);
  const isPastWeek =
    plannedWeek.year < currentIsoYear ||
    (plannedWeek.year === currentIsoYear && plannedWeek.week < currentIsoWeek);

  if (isOpen && isPastWeek) {
    return {
      week: currentIsoWeek,
      year: currentIsoYear,
      isRolledOver: true,
    };
  }

  return {
    ...plannedWeek,
    isRolledOver: false,
  };
}

/**
 * Calcola stato, avanzamento e secchiello settimanale (`dataFinePreparazione` con fallback
 * a `resolveJobWeekAndYear`) per la sotto-vista **MAG -> Preparazione (Inizio)** sulla Commessa Madre.
 */
export function getMagPrepStageInfo(
  job: JobOrder,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null,
  now: Date = new Date()
): MagPrepStageInfo {
  const allPhases = job.phases || [];
  const prepPhases = allPhases.filter(
    (p) => isPreparationPhase(p.type, phaseTypes) && isPhaseAssignedToMag(p)
  );
  const finishingPhases = allPhases.filter(
    (p) => isFinishingPhase(p.type, phaseTypes) && isPhaseAssignedToMag(p)
  );

  const hasPrepPhases = prepPhases.length > 0;
  const isNativeMagNoFinishing = getJobDepartmentGroup(job) === 'MAG' && finishingPhases.length === 0;
  const includedInMagPrep = hasPrepPhases || isNativeMagNoFinishing;

  const totalPrep = prepPhases.length;
  const completedPrep = prepPhases.filter(isPhaseClosed).length;
  const mandatoryPrep = prepPhases.filter((p) => !p.isIndependent && !p.postponed);
  const mandatoryPrepDone =
    mandatoryPrep.length === 0 || mandatoryPrep.every(isPhaseClosed);
  const openIndependentPrepCount = prepPhases.filter(
    (p) => Boolean(p.isIndependent) && !isPhaseClosed(p)
  ).length;

  const derivedStatus = getDerivedJobStatus(job, phaseTypes);
  const isShippedOrClosed = isJobExplicitlyShippedOrClosed(job, derivedStatus);
  const anyPrepActiveOrDone = prepPhases.some((p) => p.status !== 'pending');

  let prepStatus: MagPrepStatus;
  if (
    isShippedOrClosed ||
    derivedStatus === 'FINE_PRODUZIONE' ||
    (hasPrepPhases && completedPrep === totalPrep)
  ) {
    prepStatus = 'PREPARATA';
  } else if (
    hasPrepPhases &&
    mandatoryPrepDone &&
    openIndependentPrepCount > 0 &&
    (mandatoryPrep.length > 0 || anyPrepActiveOrDone)
  ) {
    prepStatus = 'PREP_PARZIALE_INDIP';
  } else if (anyPrepActiveOrDone) {
    prepStatus = 'IN_PREPARAZIONE';
  } else {
    prepStatus = 'DA_PREPARARE';
  }

  let plannedWeek: ResolvedJobWeek | null = null;
  let isMissingPrepDate = false;
  let fallbackDeliveryWeekUsed = false;

  const rawPrepDate = typeof job.dataFinePreparazione === 'string' ? job.dataFinePreparazione.trim() : '';
  if (rawPrepDate) {
    const parsedPrep = parseRobustDate(rawPrepDate);
    if (parsedPrep && !isNaN(parsedPrep.getTime())) {
      plannedWeek = {
        week: getISOWeek(parsedPrep),
        year: getISOWeekYear(parsedPrep),
      };
    }
  }

  if (!plannedWeek) {
    isMissingPrepDate = true;
    plannedWeek = resolveJobWeekAndYear(job);
    fallbackDeliveryWeekUsed = Boolean(plannedWeek);
  }

  const effectiveWeek = applyMagWeekRollover(plannedWeek, prepStatus !== 'PREPARATA', now);

  return {
    hasPrepPhases,
    includedInMagPrep,
    totalPrep,
    completedPrep,
    mandatoryPrepDone,
    openIndependentPrepCount,
    prepStatus,
    plannedWeek,
    effectiveWeek,
    isMissingPrepDate,
    fallbackDeliveryWeekUsed,
  };
}

/**
 * Calcola stato, avanzamento e secchiello settimanale (`resolveJobWeekAndYear` / `dataConsegnaFinale`)
 * per la sotto-vista **MAG -> Finitura & Imballo (Fine)** sulla Commessa Madre.
 * Le commesse `COMPLETATA_SPEDITA` restano congelate nella loro settimana senza rollover.
 */
export function getMagFinishingStageInfo(
  job: JobOrder,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null,
  now: Date = new Date()
): MagFinishingStageInfo {
  const allPhases = job.phases || [];
  const finishingPhases = allPhases.filter(
    (p) => isFinishingPhase(p.type, phaseTypes) && isPhaseAssignedToMag(p)
  );
  const derivedStatus = getDerivedJobStatus(job, phaseTypes);
  const isShippedOrClosed = isJobExplicitlyShippedOrClosed(job, derivedStatus);

  const hasFinishingPhases = finishingPhases.length > 0;
  const isNativeMagFinishing =
    getJobDepartmentGroup(job) === 'MAG' &&
    (hasFinishingPhases || isShippedOrClosed || derivedStatus === 'FINE_PRODUZIONE');
  const includedInMagFinishing = hasFinishingPhases || isNativeMagFinishing;

  const totalFinishing = finishingPhases.length;
  const completedFinishing = finishingPhases.filter(isPhaseClosed).length;
  const anyFinishingStartedOrDone = finishingPhases.some((p) => p.status !== 'pending');
  const allFinishingDone = totalFinishing > 0 && completedFinishing === totalFinishing;

  let finishingStatus: MagFinishingStatus;
  if (isShippedOrClosed || allFinishingDone) {
    finishingStatus = 'COMPLETATA_SPEDITA';
  } else if (anyFinishingStartedOrDone) {
    finishingStatus = 'IN_FINITURA';
  } else if (derivedStatus === 'FINE_PRODUZIONE') {
    finishingStatus = 'PRONTA_FINITURA';
  } else {
    finishingStatus = 'IN_ATTESA_PROD';
  }

  const plannedWeek = resolveJobWeekAndYear(job);
  const effectiveWeek = applyMagWeekRollover(
    plannedWeek,
    finishingStatus !== 'COMPLETATA_SPEDITA',
    now
  );

  return {
    hasFinishingPhases,
    includedInMagFinishing,
    totalFinishing,
    completedFinishing,
    finishingStatus,
    plannedWeek,
    effectiveWeek,
  };
}

/**
 * Restituisce un badge compatto di coordinamento MAG -> Produzione -> MAG
 * da mostrare nei tab produttivi (`TUTTI`, `CP`, `CG`, `BF`).
 */
export function getProductionHandoffBadge(
  job: JobOrder,
  departments?: ReadonlyArray<Partial<Department>> | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): ProductionHandoffBadge | null {
  const derivedStatus = getDerivedJobStatus(job, phaseTypes);
  if (isJobExplicitlyShippedOrClosed(job, derivedStatus)) {
    return null;
  }

  if (derivedStatus === 'FINE_PRODUZIONE') {
    return {
      code: 'IN_FINITURA_MAG',
      label: 'In Finitura MAG',
      tone: 'cyan',
      tooltip: 'Produzione terminata: commessa passata in carico al Magazzino per Qualità / Imballo',
    };
  }

  const prepInfo = getMagPrepStageInfo(job, phaseTypes);
  const dependsOnPrep = resolveDepartmentDependsOnPreparation(job.department, departments);

  if (dependsOnPrep && prepInfo.hasPrepPhases && !prepInfo.mandatoryPrepDone) {
    return {
      code: 'ATTESA_MAG',
      label: 'Attesa MAG',
      tone: 'amber',
      tooltip: 'In attesa che il Magazzino completi le fasi di Preparazione obbligatorie',
    };
  }

  const productionPhases = (job.phases || []).filter((p) => isProductionPhase(p.type, phaseTypes));
  const productionNotStarted =
    productionPhases.length > 0 && productionPhases.every((p) => p.status === 'pending');

  if (
    prepInfo.hasPrepPhases &&
    prepInfo.mandatoryPrepDone &&
    productionNotStarted
  ) {
    return {
      code: 'PRONTA_PROD',
      label: 'Pronta Prod.',
      tone: 'emerald',
      tooltip:
        prepInfo.openIndependentPrepCount > 0
          ? 'Preparazione obbligatoria completata: reparto sbloccato (resta aperta una fase indipendente MAG)'
          : 'Preparazione Magazzino completata: commessa pronta per la produzione',
    };
  }

  return null;
}

/**
 * Conteggio pulito delle commesse aperte che richiedono lavoro MAG
 * (almeno una Preparazione non `PREPARATA` oppure almeno una Finitura non `COMPLETATA_SPEDITA`).
 */
export function countActiveMagJobs(
  jobs: ReadonlyArray<JobOrder>,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null,
  now: Date = new Date()
): number {
  let count = 0;
  for (const job of jobs) {
    const prep = getMagPrepStageInfo(job, phaseTypes, now);
    const fin = getMagFinishingStageInfo(job, phaseTypes, now);
    const hasOpenPrep = prep.includedInMagPrep && prep.prepStatus !== 'PREPARATA';
    const hasOpenFin = fin.includedInMagFinishing && fin.finishingStatus !== 'COMPLETATA_SPEDITA';
    if (hasOpenPrep || hasOpenFin) {
      count++;
    }
  }
  return count;
}

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Calcola tutti i contatori KPI (conteggi + monte ore granulare MAG su commesse aperte per area)
 * per il header del tab MAG sul set di commesse appartenenti alla settimana / vista corrente.
 */
export function computeMagDashboardSummary(
  prepBucketJobs: ReadonlyArray<JobOrder>,
  finishingBucketJobs: ReadonlyArray<JobOrder>,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null,
  now: Date = new Date(),
  getArticleForJob?: (job: JobOrder) => Partial<Article> | undefined | null
): MagDashboardSummary {
  const prepCounts: Record<MagPrepStatus, number> = {
    DA_PREPARARE: 0,
    IN_PREPARAZIONE: 0,
    PREP_PARZIALE_INDIP: 0,
    PREPARATA: 0,
  };
  let rawPrepOpenHours = 0;
  let prepMissingCount = 0;

  for (const job of prepBucketJobs) {
    const info = getMagPrepStageInfo(job, phaseTypes, now);
    if (!info.includedInMagPrep) continue;
    prepCounts[info.prepStatus]++;

    const statusLower = String(job.status || '').toLowerCase();
    const isCancelled = statusLower.includes('annullat') || statusLower.includes('cancel');
    if (info.prepStatus !== 'PREPARATA' && !isCancelled) {
      const article = getArticleForJob ? getArticleForJob(job) : undefined;
      const timeRes = computeMagAreaHours(job, article, 'PREPARAZIONE', phaseTypes);
      rawPrepOpenHours += timeRes.totalHours;
      if (timeRes.status === 'MISSING') {
        prepMissingCount++;
      }
    }
  }

  const finishingCounts: Record<MagFinishingStatus, number> = {
    PRONTA_FINITURA: 0,
    IN_FINITURA: 0,
    IN_ATTESA_PROD: 0,
    COMPLETATA_SPEDITA: 0,
  };
  let rawFinishingOpenHours = 0;
  let finishingMissingCount = 0;

  for (const job of finishingBucketJobs) {
    const info = getMagFinishingStageInfo(job, phaseTypes, now);
    if (!info.includedInMagFinishing) continue;
    finishingCounts[info.finishingStatus]++;

    const statusLower = String(job.status || '').toLowerCase();
    const isCancelled = statusLower.includes('annullat') || statusLower.includes('cancel');
    if (info.finishingStatus !== 'COMPLETATA_SPEDITA' && !isCancelled) {
      const article = getArticleForJob ? getArticleForJob(job) : undefined;
      const timeRes = computeMagAreaHours(job, article, 'QLTY_PACK', phaseTypes);
      rawFinishingOpenHours += timeRes.totalHours;
      if (timeRes.status === 'MISSING') {
        finishingMissingCount++;
      }
    }
  }

  const prepTabCount =
    prepCounts.DA_PREPARARE +
    prepCounts.IN_PREPARAZIONE +
    prepCounts.PREP_PARZIALE_INDIP +
    prepCounts.PREPARATA;

  const finishingTabCount =
    finishingCounts.PRONTA_FINITURA +
    finishingCounts.IN_FINITURA +
    finishingCounts.IN_ATTESA_PROD +
    finishingCounts.COMPLETATA_SPEDITA;

  return {
    prepTabCount,
    finishingTabCount,
    readyForFinishingCount: finishingCounts.PRONTA_FINITURA,
    prepCounts,
    finishingCounts,
    prepOpenHours: round1(rawPrepOpenHours),
    prepMissingCount,
    finishingOpenHours: round1(rawFinishingOpenHours),
    finishingMissingCount,
  };
}

