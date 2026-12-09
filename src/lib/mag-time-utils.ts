import type { Article, ArticlePhaseTime, JobOrder, JobPhase } from '@/types';
import {
  isFinishingPhase,
  isPhaseAssignedToMag,
  isPreparationPhase,
  type PhaseTypeConfig,
} from './phase-utils';

export type MagTimeArea = 'PREPARAZIONE' | 'QLTY_PACK';
export type MagPhaseTimeSource = 'HISTORICAL' | 'MANUAL' | 'MISSING';
export type MagTimeStatus = 'HISTORICAL' | 'MANUAL' | 'MISSING';

export interface MagPhaseTimeBreakdownItem {
  phaseId: string;
  phaseName: string;
  source: MagPhaseTimeSource;
  minutesPerPiece: number;
  hours: number;
  isIndependent: boolean;
}

export interface MagAreaHoursResult {
  area: MagTimeArea;
  status: MagTimeStatus;
  totalHours: number;
  totalMinutesPerPiece: number;
  coveredCount: number;
  totalTrackableCount: number;
  hasPartialMissing: boolean;
  phasesBreakdown: MagPhaseTimeBreakdownItem[];
}

function parsePositiveMinutes(raw: unknown): number {
  if (raw === '' || raw === null || raw === undefined) return 0;
  const normalized = typeof raw === 'string' ? raw.replace(',', '.') : raw;
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function getArticlePhaseTimeMap(
  job: JobOrder,
  article?: Partial<Article> | null
): Record<string, ArticlePhaseTime> | undefined {
  if (!article) return undefined;
  const secondaryId = String(article.secondaryWorkCycleId || '').trim();
  const jobCycleId = String(job.workCycleId || '').trim();
  if (
    secondaryId &&
    secondaryId !== 'manual' &&
    jobCycleId &&
    jobCycleId === secondaryId &&
    article.phaseTimesSecondary
  ) {
    return article.phaseTimesSecondary;
  }
  return article.phaseTimes;
}

function resolveHistoricalPhaseMinutes(
  phase: JobPhase,
  historicalByNormalizedName: Map<string, number>
): number {
  const normalizedName = String(phase.name || '').trim().toLowerCase();
  if (!normalizedName) return 0;
  return historicalByNormalizedName.get(normalizedName) || 0;
}

function resolveManualPhaseMinutes(
  phase: JobPhase,
  articlePhaseTimes?: Record<string, ArticlePhaseTime>
): number {
  const fromArticle = parsePositiveMinutes(
    articlePhaseTimes?.[phase.id]?.expectedMinutesPerPiece
  );
  if (fromArticle > 0) {
    return fromArticle;
  }

  // I campi su job.phases possono derivare dallo Smart Remainder stimato (`isEstimated: true`):
  // li accettiamo come target manuale solo quando NON sono una stima automatica.
  if (phase.isEstimated !== true) {
    const fromPhaseExpected = parsePositiveMinutes(phase.expectedMinutesPerPiece);
    if (fromPhaseExpected > 0) {
      return fromPhaseExpected;
    }
    const fromPhaseTarget = parsePositiveMinutes((phase as any).targetTime);
    if (fromPhaseTarget > 0) {
      return fromPhaseTarget;
    }
  }

  return 0;
}

/**
 * Calcola in modo granulare le ore previste del solo perimetro MAG (`PREPARAZIONE` oppure `QLTY_PACK`)
 * per una commessa, senza MAI usare `expectedMinutesDefault` totale dell'articolo/commessa come fallback
 * così da non mescolare i tempi produttivi di CP/CG/BF con il carico del Magazzino.
 */
export function computeMagAreaHours(
  job: JobOrder | null | undefined,
  article: Partial<Article> | undefined | null,
  area: MagTimeArea,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): MagAreaHoursResult {
  if (!job) {
    return {
      area,
      status: 'MISSING',
      totalHours: 0,
      totalMinutesPerPiece: 0,
      coveredCount: 0,
      totalTrackableCount: 0,
      hasPartialMissing: false,
      phasesBreakdown: [],
    };
  }

  const allPhases = Array.isArray(job.phases) ? job.phases : [];
  const areaPhases = [...allPhases]
    .filter((phase) => {
      if (!phase) return false;
      if (phase.tracksTime === false) return false;
      if (phase.status === 'skipped') return false;
      if (!isPhaseAssignedToMag(phase)) return false;
      return area === 'PREPARAZIONE'
        ? isPreparationPhase(phase.type, phaseTypes)
        : isFinishingPhase(phase.type, phaseTypes);
    })
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

  const historicalList = article?.historicalTimes?.averagePhaseTimes || [];
  const historicalByNormalizedName = new Map<string, number>();
  for (const item of historicalList) {
    const key = String(item?.name || '').trim().toLowerCase();
    const min = parsePositiveMinutes(item?.averageMinutesPerPiece);
    if (key && min > 0) {
      historicalByNormalizedName.set(key, min);
    }
  }

  const articlePhaseTimes = getArticlePhaseTimeMap(job, article);
  const rawQta = Number(job.qta ?? (job as any).qty ?? job.qtaRichiesta ?? 0);
  const qta = Number.isFinite(rawQta) && rawQta > 0 ? rawQta : 0;

  let rawTotalHours = 0;
  let totalMinutesPerPiece = 0;
  let coveredCount = 0;
  let allHistorical = true;

  const phasesBreakdown: MagPhaseTimeBreakdownItem[] = areaPhases.map((phase) => {
    const historicalMin = resolveHistoricalPhaseMinutes(phase, historicalByNormalizedName);
    const manualMin = resolveManualPhaseMinutes(phase, articlePhaseTimes);

    let source: MagPhaseTimeSource = 'MISSING';
    let minutesPerPiece = 0;

    if (
      manualMin > 0 &&
      (historicalMin <= 0 || Math.abs(manualMin - historicalMin) > 0.001)
    ) {
      source = 'MANUAL';
      minutesPerPiece = manualMin;
      allHistorical = false;
    } else if (historicalMin > 0) {
      source = 'HISTORICAL';
      minutesPerPiece = historicalMin;
    } else {
      source = 'MISSING';
      minutesPerPiece = 0;
      allHistorical = false;
    }

    const rawPhaseHours = qta > 0 && minutesPerPiece > 0 ? (minutesPerPiece * qta) / 60 : 0;
    if (source !== 'MISSING') {
      coveredCount++;
      totalMinutesPerPiece += minutesPerPiece;
      rawTotalHours += rawPhaseHours;
    }

    return {
      phaseId: phase.id,
      phaseName: phase.name,
      source,
      minutesPerPiece,
      hours: round2(rawPhaseHours),
      isIndependent: Boolean(phase.isIndependent),
    };
  });

  const totalTrackableCount = phasesBreakdown.length;
  const totalHours =
    rawTotalHours > 0 ? Math.max(0.1, round1(rawTotalHours)) : 0;
  const hasPartialMissing =
    coveredCount > 0 && coveredCount < totalTrackableCount;

  let status: MagTimeStatus;
  if (totalTrackableCount === 0 || coveredCount === 0 || totalHours <= 0) {
    status = 'MISSING';
  } else if (coveredCount === totalTrackableCount && allHistorical) {
    status = 'HISTORICAL';
  } else {
    status = 'MANUAL';
  }

  return {
    area,
    status,
    totalHours,
    totalMinutesPerPiece: Math.round(totalMinutesPerPiece * 1000) / 1000,
    coveredCount,
    totalTrackableCount,
    hasPartialMissing,
    phasesBreakdown,
  };
}

