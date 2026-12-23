import type { Article, ArticlePhaseTime, JobOrder, JobPhase, WorkPeriod } from '@/types';
import {
  hasLogisticsDepartment,
  isFinishingPhase,
  isPhaseAssignedToMag,
  isPreparationPhase,
  type PhaseTypeConfig,
} from './phase-utils';

export type PhaseTimeSource = 'MANUAL' | 'HISTORICAL' | 'MISSING';

export interface ProductionPhaseBreakdownItem {
  id: string;
  name: string;
  status: JobPhase['status'];
  isIndependent: boolean;
  minutesPerPiece: number;
  targetHours: number;
  actualMinutes: number;
  actualHours: number;
  isActiveNow: boolean;
  source: PhaseTimeSource;
}

export interface ProductionPhaseBreakdownResult {
  phases: ProductionPhaseBreakdownItem[];
  coveredCount: number;
  totalTrackableCount: number;
  hasPartialMissing: boolean;
  allMissing: boolean;
  knownHours: number;
  historicalHours: number;
  manualHours: number;
  totalActualHours: number;
  coveragePct: number;
}

export interface DepartmentTimeQualitySummary {
  totalJobs: number;
  jobsWithCycle: number;
  incompleteJobsCount: number;
  completeJobsCount: number;
  totalKnownHours: number;
  historicalHours: number;
  manualHours: number;
  historicalHoursPct: number;
  manualHoursPct: number;
  avgCoveragePct: number;
  totalCoveredPhases: number;
  totalTrackablePhases: number;
}

export interface PhaseActualDuration {
  actualSeconds: number;
  actualMinutes: number;
  actualHours: number;
  isActiveNow: boolean;
}

function parsePositiveNumber(raw: unknown): number {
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

function extractEntryMinutes(entry: unknown): number {
  if (entry === null || entry === undefined) return 0;
  if (typeof entry === 'number' || typeof entry === 'string') {
    return parsePositiveNumber(entry);
  }
  if (typeof entry === 'object' && 'expectedMinutesPerPiece' in entry) {
    return parsePositiveNumber((entry as ArticlePhaseTime).expectedMinutesPerPiece);
  }
  return 0;
}

export function getArticlePhaseTimeMapForJob(
  job?: Partial<JobOrder> | null,
  article?: Partial<Article> | null
): Record<string, ArticlePhaseTime | number | null | undefined> | undefined {
  if (!article) return undefined;
  const secondaryId = String(article.secondaryWorkCycleId || '').trim();
  const jobCycleId = String(job?.workCycleId || '').trim();
  if (
    secondaryId &&
    secondaryId !== 'manual' &&
    jobCycleId &&
    jobCycleId === secondaryId &&
    article.phaseTimesSecondary
  ) {
    return article.phaseTimesSecondary as Record<string, ArticlePhaseTime | number | null | undefined>;
  }
  return article.phaseTimes as Record<string, ArticlePhaseTime | number | null | undefined> | undefined;
}

/**
 * Ordine risoluzione chiavi unificato: `article.phaseTimes[phase.id] ?? article.phaseTimes[phase.name]`.
 * Supporta sia oggetti `{ expectedMinutesPerPiece }` sia eventuali valori numerici legacy.
 */
export function resolveArticleManualPhaseMinutes(
  phase: Pick<JobPhase, 'id' | 'name'>,
  articlePhaseTimes?: Record<string, ArticlePhaseTime | number | null | undefined>
): number {
  if (!articlePhaseTimes || typeof articlePhaseTimes !== 'object') return 0;

  if (phase.id && phase.id in articlePhaseTimes) {
    const byId = extractEntryMinutes(articlePhaseTimes[phase.id]);
    if (byId > 0) return byId;
  }

  if (phase.name && phase.name in articlePhaseTimes) {
    const byName = extractEntryMinutes(articlePhaseTimes[phase.name]);
    if (byName > 0) return byName;
  }

  return 0;
}

/**
 * Risolve i minuti target totali di una fase per il popover Avanzamento Fasi
 * usando l'ordine chiavi unificato `phase.id` → `phase.name`.
 */
export function resolvePhaseTargetMinutesForJob(
  phase: JobPhase,
  jobQta?: number,
  article?: Partial<Article> | null,
  job?: Partial<JobOrder> | null
): number | null {
  const qta = parsePositiveNumber(jobQta);
  if (qta <= 0) return null;

  const articlePhaseTimes = getArticlePhaseTimeMapForJob(job, article);
  const fromArticle = resolveArticleManualPhaseMinutes(phase, articlePhaseTimes);
  if (fromArticle > 0) {
    return Math.round(fromArticle * qta);
  }

  const fromPhaseExpected = parsePositiveNumber(phase.expectedMinutesPerPiece);
  if (fromPhaseExpected > 0) {
    return Math.round(fromPhaseExpected * qta);
  }

  const fromPhaseTarget = parsePositiveNumber((phase as { targetTime?: unknown }).targetTime);
  if (fromPhaseTarget > 0) {
    return Math.round(fromPhaseTarget * qta);
  }

  const normalizedName = String(phase.name || '').trim().toLowerCase();
  if (normalizedName && Array.isArray(article?.historicalTimes?.averagePhaseTimes)) {
    const hist = article.historicalTimes.averagePhaseTimes.find(
      (item) => String(item?.name || '').trim().toLowerCase() === normalizedName
    );
    const histMin = parsePositiveNumber(hist?.averageMinutesPerPiece);
    if (histMin > 0) {
      return Math.round(histMin * qta);
    }
  }

  return null;
}

function toTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'object') {
    const maybeTs = value as { toDate?: () => Date; seconds?: number; _seconds?: number };
    if (typeof maybeTs.toDate === 'function') {
      const ms = maybeTs.toDate().getTime();
      return Number.isFinite(ms) ? ms : null;
    }
    const secs = typeof maybeTs.seconds === 'number' ? maybeTs.seconds : maybeTs._seconds;
    if (typeof secs === 'number' && Number.isFinite(secs)) {
      return secs * 1000;
    }
  }
  return null;
}

/**
 * Calcola il tempo consuntivo reale da `phase.workPeriods` già in memoria (0 query Firestore).
 */
export function computePhaseActualFromWorkPeriods(
  workPeriods?: ReadonlyArray<WorkPeriod> | null,
  nowMs: number = Date.now()
): PhaseActualDuration {
  if (!Array.isArray(workPeriods) || workPeriods.length === 0) {
    return { actualSeconds: 0, actualMinutes: 0, actualHours: 0, isActiveNow: false };
  }

  let totalMs = 0;
  let isActiveNow = false;

  for (const wp of workPeriods) {
    if (!wp) continue;
    const startMs = toTimestampMs(wp.start);
    if (startMs === null) continue;

    if (wp.end !== null && wp.end !== undefined && wp.end !== '') {
      const endMs = toTimestampMs(wp.end);
      if (endMs !== null && endMs > startMs) {
        totalMs += endMs - startMs;
      }
    } else {
      isActiveNow = true;
      if (nowMs > startMs) {
        totalMs += nowMs - startMs;
      }
    }
  }

  const actualSeconds = Math.floor(totalMs / 1000);
  const actualMinutes = round2(totalMs / 60_000);
  const actualHours = round2(totalMs / 3_600_000);

  return {
    actualSeconds,
    actualMinutes,
    actualHours,
    isActiveNow,
  };
}

/**
 * Seleziona esclusivamente le fasi produttive tracciabili (CP, CG, BF, TUTTI),
 * escludendo `tracksTime === false`, `status === 'skipped'` e le fasi di pertinenza MAG.
 */
export function isProductionTrackablePhase(
  phase: JobPhase | null | undefined,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!phase) return false;
  if (phase.tracksTime === false) return false;
  if (phase.status === 'skipped') return false;

  // Escludi fasi di Preparazione o Finitura/Imballo assegnate al cluster MAG
  if (
    isPhaseAssignedToMag(phase) &&
    (isPreparationPhase(phase.type, phaseTypes) || isFinishingPhase(phase.type, phaseTypes))
  ) {
    return false;
  }

  // Escludi fasi assegnate esclusivamente a reparti del cluster MAG
  if (
    Array.isArray(phase.departmentCodes) &&
    phase.departmentCodes.length > 0 &&
    phase.departmentCodes.every((code) => hasLogisticsDepartment([code]))
  ) {
    return false;
  }

  return true;
}

/**
 * Calcola il breakdown granulare fase-per-fase per i reparti produttivi (CP, CG, BF, TUTTI)
 * riutilizzando esclusivamente i dati già in memoria (job.phases, article.phaseTimes,
 * article.historicalTimes.averagePhaseTimes, phase.workPeriods).
 *
 * Priorità fonte per singola fase:
 * 1. `MANUAL` (override in `article.phaseTimes[id ?? name]` oppure target manuale non stimato su `job.phases`)
 * 2. `HISTORICAL` (`article.historicalTimes.averagePhaseTimes` per nome normalizzato)
 * 3. `MISSING`
 */
export function computeProductionPhaseBreakdown(
  job: JobOrder | null | undefined,
  article: Partial<Article> | undefined | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null,
  nowMs?: number
): ProductionPhaseBreakdownResult {
  if (!job) {
    return {
      phases: [],
      coveredCount: 0,
      totalTrackableCount: 0,
      hasPartialMissing: false,
      allMissing: true,
      knownHours: 0,
      historicalHours: 0,
      manualHours: 0,
      totalActualHours: 0,
      coveragePct: 0,
    };
  }

  const allPhases = Array.isArray(job.phases) ? job.phases : [];
  const prodPhases = [...allPhases]
    .filter((phase) => isProductionTrackablePhase(phase, phaseTypes))
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

  const historicalByNormalizedName = new Map<string, number>();
  const historicalList = article?.historicalTimes?.averagePhaseTimes || [];
  for (const item of historicalList) {
    const key = String(item?.name || '').trim().toLowerCase();
    const min = parsePositiveNumber(item?.averageMinutesPerPiece);
    if (key && min > 0) {
      historicalByNormalizedName.set(key, min);
    }
  }

  const articlePhaseTimes = getArticlePhaseTimeMapForJob(job, article);
  const qta = parsePositiveNumber(job.qta ?? (job as { qty?: unknown }).qty ?? job.qtaRichiesta);

  let coveredCount = 0;
  let rawKnownHours = 0;
  let rawHistoricalHours = 0;
  let rawManualHours = 0;
  let rawActualHours = 0;

  const phases: ProductionPhaseBreakdownItem[] = prodPhases.map((phase) => {
    const normalizedName = String(phase.name || '').trim().toLowerCase();
    const historicalMin = normalizedName ? historicalByNormalizedName.get(normalizedName) || 0 : 0;

    const fromArticle = resolveArticleManualPhaseMinutes(phase, articlePhaseTimes);
    let fromJobPhase = 0;
    if (fromArticle <= 0 && phase.isEstimated !== true) {
      fromJobPhase =
        parsePositiveNumber(phase.expectedMinutesPerPiece) ||
        parsePositiveNumber((phase as { targetTime?: unknown }).targetTime);
    }

    let source: PhaseTimeSource = 'MISSING';
    let minutesPerPiece = 0;

    if (fromArticle > 0) {
      // Override esplicito presente in anagrafica articolo (id ?? name): priorità MANUAL > HISTORICAL
      source = 'MANUAL';
      minutesPerPiece = fromArticle;
    } else if (
      fromJobPhase > 0 &&
      (historicalMin <= 0 || Math.abs(fromJobPhase - historicalMin) > 0.001)
    ) {
      source = 'MANUAL';
      minutesPerPiece = fromJobPhase;
    } else if (historicalMin > 0) {
      source = 'HISTORICAL';
      minutesPerPiece = historicalMin;
    } else {
      source = 'MISSING';
      minutesPerPiece = 0;
    }

    const rawTargetHours = qta > 0 && minutesPerPiece > 0 ? (minutesPerPiece * qta) / 60 : 0;
    const actual = computePhaseActualFromWorkPeriods(phase.workPeriods, nowMs);

    if (source !== 'MISSING') {
      coveredCount++;
      rawKnownHours += rawTargetHours;
      if (source === 'HISTORICAL') {
        rawHistoricalHours += rawTargetHours;
      } else {
        rawManualHours += rawTargetHours;
      }
    }

    rawActualHours += actual.actualHours;

    return {
      id: phase.id,
      name: phase.name,
      status: phase.status,
      isIndependent: Boolean(phase.isIndependent),
      minutesPerPiece,
      targetHours: round2(rawTargetHours),
      actualMinutes: actual.actualMinutes,
      actualHours: actual.actualHours,
      isActiveNow: actual.isActiveNow,
      source,
    };
  });

  const totalTrackableCount = phases.length;
  const hasPartialMissing = coveredCount > 0 && coveredCount < totalTrackableCount;
  const allMissing = totalTrackableCount === 0 || coveredCount === 0;
  const knownHours = rawKnownHours > 0 ? Math.max(0.1, round1(rawKnownHours)) : 0;
  const coveragePct =
    totalTrackableCount > 0 ? Math.round((coveredCount / totalTrackableCount) * 100) : 0;

  return {
    phases,
    coveredCount,
    totalTrackableCount,
    hasPartialMissing,
    allMissing,
    knownHours,
    historicalHours: round2(rawHistoricalHours),
    manualHours: round2(rawManualHours),
    totalActualHours: round2(rawActualHours),
    coveragePct,
  };
}

/**
 * Aggregatore puro di qualità/affidabilità tempi a livello lista o settimana reparto:
 * calcola % ore da tempi storici vs manuali, copertura media fasi e commesse incomplete.
 */
export function summarizeDepartmentTimeQuality(
  breakdowns: ReadonlyArray<ProductionPhaseBreakdownResult>
): DepartmentTimeQualitySummary {
  let jobsWithCycle = 0;
  let incompleteJobsCount = 0;
  let sumHistorical = 0;
  let sumManual = 0;
  let sumKnown = 0;
  let totalCoveredPhases = 0;
  let totalTrackablePhases = 0;

  for (const b of breakdowns) {
    if (!b) continue;
    if (b.totalTrackableCount > 0) {
      jobsWithCycle++;
    }
    if (b.hasPartialMissing || b.allMissing) {
      incompleteJobsCount++;
    }
    sumHistorical += b.historicalHours;
    sumManual += b.manualHours;
    sumKnown += b.knownHours;
    totalCoveredPhases += b.coveredCount;
    totalTrackablePhases += b.totalTrackableCount;
  }

  const totalJobs = breakdowns.length;
  const completeJobsCount = totalJobs - incompleteJobsCount;
  const totalSourceHours = sumHistorical + sumManual;
  const historicalHoursPct =
    totalSourceHours > 0 ? Math.round((sumHistorical / totalSourceHours) * 100) : 0;
  const manualHoursPct = totalSourceHours > 0 ? 100 - historicalHoursPct : 0;
  const avgCoveragePct =
    totalTrackablePhases > 0
      ? Math.round((totalCoveredPhases / totalTrackablePhases) * 100)
      : 0;

  return {
    totalJobs,
    jobsWithCycle,
    incompleteJobsCount,
    completeJobsCount,
    totalKnownHours: round1(sumKnown),
    historicalHours: round2(sumHistorical),
    manualHours: round2(sumManual),
    historicalHoursPct,
    manualHoursPct,
    avgCoveragePct,
    totalCoveredPhases,
    totalTrackablePhases,
  };
}

export interface AggregatedProductionPhaseLoad {
  phaseKey: string;
  phaseName: string;
  openHours: number;
  jobsCount: number;
  missingTimeCount: number;
}

export function normalizeProductionPhaseNameKey(name?: string | null): string {
  return String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Restituisce true se il breakdown contiene almeno una fase produttiva aperta
 * (non `completed` e non `skipped`) con chiave nome normalizzata uguale a `phaseKey`.
 */
export function breakdownHasOpenProductionPhase(
  breakdown: ProductionPhaseBreakdownResult | null | undefined,
  phaseKey: string
): boolean {
  if (!breakdown || !phaseKey) return false;
  const target = normalizeProductionPhaseNameKey(phaseKey);
  return breakdown.phases.some(
    (p) =>
      p.status !== 'completed' &&
      p.status !== 'skipped' &&
      normalizeProductionPhaseNameKey(p.name) === target
  );
}

/**
 * Aggrega le ore residue note e il numero di commesse per nome fase produttiva normalizzato
 * (es. Taglio, Pressatura, Saldatura), escludendo le fasi già `completed`/`skipped`,
 * ordinando per ore decrescenti (con evidenza delle commesse prive di tempo su ciascuna fase).
 */
export function aggregateOpenHoursByProductionPhase(
  breakdowns: ReadonlyArray<ProductionPhaseBreakdownResult>
): AggregatedProductionPhaseLoad[] {
  const byKey = new Map<
    string,
    {
      phaseKey: string;
      phaseName: string;
      rawHours: number;
      jobsCount: number;
      missingTimeCount: number;
    }
  >();

  for (const b of breakdowns) {
    if (!b || !Array.isArray(b.phases)) continue;

    const seenKeysInJob = new Set<string>();
    const missingKeysInJob = new Set<string>();

    for (const phase of b.phases) {
      if (!phase || phase.status === 'completed' || phase.status === 'skipped') continue;
      const key = normalizeProductionPhaseNameKey(phase.name);
      if (!key) continue;

      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          phaseKey: key,
          phaseName: String(phase.name || '').trim(),
          rawHours: 0,
          jobsCount: 0,
          missingTimeCount: 0,
        };
        byKey.set(key, entry);
      }

      if (!seenKeysInJob.has(key)) {
        seenKeysInJob.add(key);
        entry.jobsCount += 1;
      }

      if (phase.source === 'MISSING') {
        if (!missingKeysInJob.has(key)) {
          missingKeysInJob.add(key);
          entry.missingTimeCount += 1;
        }
      } else {
        entry.rawHours += phase.targetHours;
      }
    }
  }

  return Array.from(byKey.values())
    .map((entry) => ({
      phaseKey: entry.phaseKey,
      phaseName: entry.phaseName,
      openHours: round1(entry.rawHours),
      jobsCount: entry.jobsCount,
      missingTimeCount: entry.missingTimeCount,
    }))
    .sort((a, b) => {
      if (b.openHours !== a.openHours) return b.openHours - a.openHours;
      if (b.jobsCount !== a.jobsCount) return b.jobsCount - a.jobsCount;
      return a.phaseName.localeCompare(b.phaseName, 'it');
    });
}

