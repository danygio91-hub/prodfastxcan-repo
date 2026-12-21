import { addDays, getISOWeek, getISOWeekYear, startOfISOWeek } from 'date-fns';
import type { Article, ArticlePhaseTime, JobOrder, JobPhase } from '@/types';
import {
  EMPTY_CAPACITY_BUCKET,
  HOURS_PER_WORKER_DAY,
  getJobDepartmentGroup,
  isJobOpenForCapacity,
  resolveBucketWithBaseline,
  type CapacityDayKey,
  type DayCapacityConfigData,
  type DefaultCapacityBaselineData,
} from './capacity-utils';
import {
  enumerateIsoDates,
  formatLocalIsoDate,
  getIsoWeekDateBounds,
  getWorkingDaysBreakdown,
  parseLocalIsoDate,
  type CompanyClosure,
  type ExcludedHolidayEntry,
} from './company-calendar-utils';
import { resolveJobWeekAndYear } from './job-week-utils';
import { getMagFinishingStageInfo, getMagPrepStageInfo } from './mag-projection-utils';
import { computeMagAreaHours, type MagTimeArea } from './mag-time-utils';
import type { PhaseTypeConfig } from './phase-utils';
import { calculateJobHours } from './time-reliability';
import { parseRobustDate } from './utils';

export type SimulatorProductionDept = 'CP' | 'CG' | 'BF';
export type SimulatorDept = SimulatorProductionDept | 'MAG';
export type SimulatorHoursMode = 'RESIDUAL' | 'TOTAL';

export const SIMULATOR_PRODUCTION_DEPTS: readonly SimulatorProductionDept[] = ['CP', 'CG', 'BF'];

export interface WhatIfAdjustment {
  deltaOperators: number;
  extraHours: number;
}

export type WeeklyStaffAdjustments = Record<
  string,
  Partial<Record<SimulatorDept, number>>
>;

export interface SimulatorDeptSummary {
  dept: SimulatorDept;
  realCapacity: number;
  simulatedCapacity: number;
  deltaOperators: number;
  extraHours: number;
  overdueHours: number;
  inRangeHours: number;
  totalLoadHours: number;
  balanceReal: number;
  balanceSimulated: number;
  saturationRealPct: number | null;
  saturationSimulatedPct: number | null;
  jobsCount: number;
  missingTimeCount: number;
  extraManDaysNeeded: number;
  extraOperatorsNeeded: number;
}

export interface SimulatorAggregateSummary {
  label: string;
  realCapacity: number;
  simulatedCapacity: number;
  overdueHours: number;
  inRangeHours: number;
  totalLoadHours: number;
  balanceReal: number;
  balanceSimulated: number;
  saturationRealPct: number | null;
  saturationSimulatedPct: number | null;
  jobsCount: number;
  missingTimeCount: number;
  extraManDaysNeeded: number;
  extraOperatorsNeeded: number;
}

export interface SimulatorWeeklyBreakdownRow {
  weekYear: number;
  isoWeek: number;
  weekKey: string;
  dept: SimulatorDept;
  workingDaysCount: number;
  excludedHolidaysCount: number;
  excludedHolidaysLabels: string[];
  realCapacity: number;
  simulatedCapacity: number;
  overdueHours: number;
  inRangeHours: number;
  totalLoadHours: number;
  balanceSimulated: number;
}

export interface SimulatorIncludedJobItem {
  jobId: string;
  ordinePF: string;
  odlNumber: string;
  cliente: string;
  articleCode: string;
  qta: number;
  dept: SimulatorDept;
  magArea: MagTimeArea | null;
  targetDate: string; // YYYY-MM-DD
  targetWeekYear: number;
  targetIsoWeek: number;
  isOverdue: boolean;
  statusLabel: string;
  hours: number;
  hasMissingTime: boolean;
}

export interface WorkloadSimulationInput {
  startDate: string;
  endDate: string;
  selectedProductionDepts?: SimulatorProductionDept[];
  includeMag?: boolean;
  includeOverdue?: boolean;
  hoursMode?: SimulatorHoursMode;
  hoursPerDayPerOperator?: number;
  whatIfByDept?: Partial<Record<SimulatorDept, Partial<WhatIfAdjustment>>>;
  weeklyStaffAdjustments?: WeeklyStaffAdjustments;
  jobs: ReadonlyArray<JobOrder>;
  articles?: ReadonlyArray<Article> | Map<string, Article>;
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
  capacityBuckets: Record<string, DayCapacityConfigData>;
  defaultCapacities?: Partial<Record<SimulatorDept, DefaultCapacityBaselineData>>;
  companyClosures?: ReadonlyArray<CompanyClosure>;
  simulatedClosures?: ReadonlyArray<CompanyClosure>;
}

export interface WorkloadSimulationResult {
  startDate: string;
  endDate: string;
  workingDates: string[];
  workingDaysCount: number;
  excludedHolidays: ExcludedHolidayEntry[];
  hoursPerDayPerOperator: number;
  includeMag: boolean;
  includeOverdue: boolean;
  hoursMode: SimulatorHoursMode;
  departments: SimulatorDeptSummary[];
  productionSubtotal: SimulatorAggregateSummary;
  totalWithMag: SimulatorAggregateSummary | null;
  weeklyBreakdown: SimulatorWeeklyBreakdownRow[];
  includedJobs: SimulatorIncludedJobItem[];
}

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function jsDayToCapacityKey(jsDay: number): CapacityDayKey | null {
  if (jsDay === 1) return 'L';
  if (jsDay === 2) return 'M';
  if (jsDay === 3) return 'Me';
  if (jsDay === 4) return 'G';
  if (jsDay === 5) return 'V';
  return null;
}

function parsePositiveNumber(raw: unknown): number {
  if (raw === '' || raw === null || raw === undefined) return 0;
  const normalized = typeof raw === 'string' ? raw.replace(',', '.') : raw;
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/**
 * Restituisce tutte le settimane ISO uniche toccate dall'intervallo [startDate, endDate].
 */
export function enumerateIsoWeeksInDateRange(
  startDate: string,
  endDate: string
): Array<{ year: number; week: number }> {
  const dates = enumerateIsoDates(startDate, endDate);
  const seen = new Map<string, { year: number; week: number }>();

  for (const dateStr of dates) {
    const parsed = parseLocalIsoDate(dateStr);
    if (!parsed) continue;
    const year = getISOWeekYear(parsed);
    const week = getISOWeek(parsed);
    const key = `${year}_W${week}`;
    if (!seen.has(key)) {
      seen.set(key, { year, week });
    }
  }

  return Array.from(seen.values()).sort((a, b) =>
    a.year !== b.year ? a.year - b.year : a.week - b.week
  );
}

export interface RangeCapacityDepartmentResult {
  realCapacity: number;
  simulatedCapacity: number;
  deltaOperators: number;
  extraHours: number;
  byWeek: Record<
    string,
    {
      realCapacity: number;
      simulatedCapacity: number;
      workingDaysCount: number;
    }
  >;
}

export interface RangeCapacityResult {
  workingDates: string[];
  workingDaysCount: number;
  excludedHolidays: ExcludedHolidayEntry[];
  weekMetaList: Array<{
    weekYear: number;
    isoWeek: number;
    weekKey: string;
    workingDaysCount: number;
    excludedHolidays: ExcludedHolidayEntry[];
  }>;
  byDept: Record<SimulatorDept, RangeCapacityDepartmentResult>;
}

/**
 * Calcola la capacità reale e simulata giorno per giorno su `[startDate, endDate]`:
 * - Ogni giorno feriale festivo o chiusura aziendale contribuisce 0 h
 * - Ogni giorno feriale realmente lavorativo legge L..V dal bucket della settimana ISO
 *   (con fallback sulla baseline `default_capacity_${DEPT}`) * `hoursPerDayPerOperator`
 * - Lo straordinario settimanale (`overtime`) viene riproporzionato su
 *   `includedWorkingDaysInWeek / totalEffectiveWorkingDaysInWeek` (0 se l'intera settimana è chiusa)
 * - La capacità simulata usa strettamente `workingDaysCount` effettivi.
 */
export function computeRealCapacityForDateRange(params: {
  startDate: string;
  endDate: string;
  depts?: ReadonlyArray<SimulatorDept>;
  hoursPerDayPerOperator?: number;
  capacityBuckets: Record<string, DayCapacityConfigData>;
  defaultCapacities?: Partial<Record<SimulatorDept, DefaultCapacityBaselineData>>;
  companyClosures?: ReadonlyArray<CompanyClosure>;
  simulatedClosures?: ReadonlyArray<CompanyClosure>;
  whatIfByDept?: Partial<Record<SimulatorDept, Partial<WhatIfAdjustment>>>;
  weeklyStaffAdjustments?: WeeklyStaffAdjustments;
}): RangeCapacityResult {
  const {
    startDate,
    endDate,
    depts = ['CP', 'CG', 'BF'],
    hoursPerDayPerOperator = HOURS_PER_WORKER_DAY,
    capacityBuckets,
    defaultCapacities,
    companyClosures = [],
    simulatedClosures = [],
    whatIfByDept = {},
    weeklyStaffAdjustments = {},
  } = params;

  const safeHoursPerDay =
    Number.isFinite(hoursPerDayPerOperator) && hoursPerDayPerOperator > 0
      ? hoursPerDayPerOperator
      : HOURS_PER_WORKER_DAY;

  const officialClosures: CompanyClosure[] = (companyClosures || []).map((c) => ({
    ...c,
    isSimulated: false,
  }));
  const simOnlyClosures: CompanyClosure[] = (simulatedClosures || []).map((c) => ({
    ...c,
    isSimulated: true,
  }));
  const hasSimClosures = simOnlyClosures.length > 0;
  const mergedClosures: CompanyClosure[] = hasSimClosures
    ? [...officialClosures, ...simOnlyClosures]
    : officialClosures;

  // FASE 133-BIS: Breakdown reale (solo ufficiali) vs breakdown simulato (ufficiali + ipotesi What-If)
  const realBreakdown = getWorkingDaysBreakdown(startDate, endDate, officialClosures);
  const simBreakdown = hasSimClosures
    ? getWorkingDaysBreakdown(startDate, endDate, mergedClosures)
    : realBreakdown;

  const workingDates = simBreakdown.workingDates;
  const workingDaysCount = workingDates.length;

  // Raggruppiamo sia i giorni lavorativi sia i festivi feriali dell'intervallo per settimana ISO
  const allRangeDates = enumerateIsoDates(startDate, endDate);
  const weekOrderKeys: string[] = [];
  const weekDateMap = new Map<
    string,
    {
      weekYear: number;
      isoWeek: number;
      sampleDate: Date;
      realWorkingDates: string[];
      simWorkingDates: string[];
      excludedHolidays: ExcludedHolidayEntry[];
    }
  >();

  const realWorkingDateSet = new Set(realBreakdown.workingDates);
  const simWorkingDateSet = new Set(simBreakdown.workingDates);
  const excludedMap = new Map<string, ExcludedHolidayEntry>();
  for (const h of simBreakdown.excludedHolidays) {
    excludedMap.set(h.date, h);
  }

  for (const dStr of allRangeDates) {
    const d = parseLocalIsoDate(dStr);
    if (!d) continue;
    const weekYear = getISOWeekYear(d);
    const isoWeek = getISOWeek(d);
    const weekKey = `${weekYear}-W${String(isoWeek).padStart(2, '0')}`;
    let entry = weekDateMap.get(weekKey);
    if (!entry) {
      entry = {
        weekYear,
        isoWeek,
        sampleDate: d,
        realWorkingDates: [],
        simWorkingDates: [],
        excludedHolidays: [],
      };
      weekDateMap.set(weekKey, entry);
      weekOrderKeys.push(weekKey);
    }
    if (realWorkingDateSet.has(dStr)) {
      entry.realWorkingDates.push(dStr);
    }
    if (simWorkingDateSet.has(dStr)) {
      entry.simWorkingDates.push(dStr);
    }
    const ex = excludedMap.get(dStr);
    if (ex) {
      entry.excludedHolidays.push(ex);
    }
  }

  const weekMetaList = weekOrderKeys.map((wkKey) => {
    const e = weekDateMap.get(wkKey)!;
    return {
      weekYear: e.weekYear,
      isoWeek: e.isoWeek,
      weekKey: wkKey,
      workingDaysCount: e.simWorkingDates.length,
      excludedHolidays: e.excludedHolidays,
    };
  });

  // Pre-calcoliamo i giorni lavorativi effettivi nell'intera settimana ISO (separatamente reale vs simulato)
  const fullWeekRealWorkingCountByKey = new Map<string, number>();
  const fullWeekSimWorkingCountByKey = new Map<string, number>();
  for (const [wkKey, entry] of weekDateMap.entries()) {
    const bounds = getIsoWeekDateBounds(entry.sampleDate);
    const fullReal = getWorkingDaysBreakdown(
      bounds.weekStartStr,
      bounds.weekEndStr,
      officialClosures
    );
    fullWeekRealWorkingCountByKey.set(wkKey, fullReal.workingDates.length);

    if (hasSimClosures) {
      const fullSim = getWorkingDaysBreakdown(
        bounds.weekStartStr,
        bounds.weekEndStr,
        mergedClosures
      );
      fullWeekSimWorkingCountByKey.set(wkKey, fullSim.workingDates.length);
    } else {
      fullWeekSimWorkingCountByKey.set(wkKey, fullReal.workingDates.length);
    }
  }

  const allDepts: SimulatorDept[] = ['CP', 'CG', 'BF', 'MAG'];
  const byDept = {} as Record<SimulatorDept, RangeCapacityDepartmentResult>;

  for (const dept of allDepts) {
    const isIncludedDept = depts.includes(dept);
    const deltaOperators = Number(whatIfByDept?.[dept]?.deltaOperators) || 0;
    const extraHours = Number(whatIfByDept?.[dept]?.extraHours) || 0;

    if (!isIncludedDept) {
      byDept[dept] = {
        realCapacity: 0,
        simulatedCapacity: 0,
        deltaOperators,
        extraHours,
        byWeek: {},
      };
      continue;
    }

    let rawRealTotal = 0;
    let rawSimTotal = 0;
    const byWeek: RangeCapacityDepartmentResult['byWeek'] = {};

    for (const wkKey of weekOrderKeys) {
      const wkInfo = weekDateMap.get(wkKey)!;
      const bucketKey = `${dept}_${wkInfo.weekYear}_W${wkInfo.isoWeek}`;
      const resolvedBucket =
        capacityBuckets[bucketKey] ||
        resolveBucketWithBaseline(
          undefined,
          defaultCapacities?.[dept],
          wkInfo.weekYear,
          wkInfo.isoWeek,
          officialClosures
        ) ||
        EMPTY_CAPACITY_BUCKET;

      let wkRealOrdinaryHours = 0;
      for (const dStr of wkInfo.realWorkingDates) {
        const d = parseLocalIsoDate(dStr);
        if (!d) continue;
        const dayKey = jsDayToCapacityKey(d.getDay());
        if (!dayKey) continue;
        const workers = Math.max(0, Number(resolvedBucket[dayKey]) || 0);
        wkRealOrdinaryHours += workers * safeHoursPerDay;
      }

      let wkSimOrdinaryHours = wkRealOrdinaryHours;
      if (hasSimClosures) {
        wkSimOrdinaryHours = 0;
        for (const dStr of wkInfo.simWorkingDates) {
          const d = parseLocalIsoDate(dStr);
          if (!d) continue;
          const dayKey = jsDayToCapacityKey(d.getDay());
          if (!dayKey) continue;
          const workers = Math.max(0, Number(resolvedBucket[dayKey]) || 0);
          wkSimOrdinaryHours += workers * safeHoursPerDay;
        }
      }

      const weeklyOvertime = Math.max(0, Number(resolvedBucket.overtime) || 0);

      const includedRealDays = wkInfo.realWorkingDates.length;
      const totalRealWeekDays = fullWeekRealWorkingCountByKey.get(wkKey) || 0;
      const realProratedOvertime =
        totalRealWeekDays > 0 && includedRealDays > 0
          ? weeklyOvertime * (includedRealDays / totalRealWeekDays)
          : 0;
      const rawWeekReal = wkRealOrdinaryHours + realProratedOvertime;
      rawRealTotal += rawWeekReal;

      const includedSimDays = wkInfo.simWorkingDates.length;
      const totalSimWeekDays = fullWeekSimWorkingCountByKey.get(wkKey) || 0;
      const simProratedOvertime = hasSimClosures
        ? totalSimWeekDays > 0 && includedSimDays > 0
          ? weeklyOvertime * (includedSimDays / totalSimWeekDays)
          : 0
        : realProratedOvertime;
      const rawWeekSimBase = wkSimOrdinaryHours + simProratedOvertime;

      const weeklyDeltaOperators = Number(weeklyStaffAdjustments?.[wkKey]?.[dept]) || 0;
      const effectiveWeekDeltaOperators = deltaOperators + weeklyDeltaOperators;

      const weekExtraProRata =
        workingDaysCount > 0 && includedSimDays > 0
          ? extraHours * (includedSimDays / workingDaysCount)
          : 0;
      const weekSim = Math.max(
        0,
        rawWeekSimBase +
          effectiveWeekDeltaOperators * safeHoursPerDay * includedSimDays +
          weekExtraProRata
      );
      rawSimTotal += weekSim;

      byWeek[wkKey] = {
        realCapacity: round1(rawWeekReal),
        simulatedCapacity: round1(weekSim),
        workingDaysCount: includedSimDays,
      };
    }

    const realCapacity = round1(rawRealTotal);
    const simulatedCapacity = round1(
      Math.max(0, rawSimTotal + (workingDaysCount === 0 ? extraHours : 0))
    );

    byDept[dept] = {
      realCapacity,
      simulatedCapacity,
      deltaOperators,
      extraHours,
      byWeek,
    };
  }

  return {
    workingDates,
    workingDaysCount,
    excludedHolidays: simBreakdown.excludedHolidays,
    weekMetaList,
    byDept,
  };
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

function resolveGranularPhaseMinutes(
  phase: JobPhase,
  articlePhaseTimes: Record<string, ArticlePhaseTime> | undefined,
  historicalByNormalizedName: Map<string, number>
): number {
  const fromArticle = parsePositiveNumber(articlePhaseTimes?.[phase.id]?.expectedMinutesPerPiece);
  if (fromArticle > 0) return fromArticle;

  const normName = String(phase.name || '').trim().toLowerCase();
  if (normName) {
    const fromHist = historicalByNormalizedName.get(normName) || 0;
    if (fromHist > 0) return fromHist;
  }

  const fromPhase = parsePositiveNumber(phase.expectedMinutesPerPiece);
  if (fromPhase > 0) return fromPhase;

  const fromTarget = parsePositiveNumber((phase as any).targetTime);
  if (fromTarget > 0) return fromTarget;

  return 0;
}

function buildHistoricalMap(article?: Partial<Article> | null): Map<string, number> {
  const map = new Map<string, number>();
  const list = article?.historicalTimes?.averagePhaseTimes || [];
  for (const item of list) {
    const key = String(item?.name || '').trim().toLowerCase();
    const min = parsePositiveNumber(item?.averageMinutesPerPiece);
    if (key && min > 0) {
      map.set(key, min);
    }
  }
  return map;
}

function getJobQuantity(job: JobOrder): number {
  const rawQta = Number(job.qta ?? (job as any).qty ?? job.qtaRichiesta ?? 0);
  return Number.isFinite(rawQta) && rawQta > 0 ? rawQta : 0;
}

export function computeSimulatedProductionJobHours(
  job: JobOrder,
  article: Article | undefined,
  hoursMode: SimulatorHoursMode
): { hours: number; hasMissingTime: boolean } {
  const totalHours = calculateJobHours(job, article);
  if (hoursMode === 'TOTAL') {
    return {
      hours: totalHours,
      hasMissingTime: totalHours <= 0,
    };
  }

  // RESIDUAL mode
  const phases = Array.isArray(job.phases) ? job.phases : [];
  const trackablePhases = phases.filter((p) => p && p.tracksTime !== false);

  if (trackablePhases.length === 0) {
    return {
      hours: totalHours,
      hasMissingTime: totalHours <= 0,
    };
  }

  const allClosed = trackablePhases.every(
    (p) => p.status === 'completed' || p.status === 'skipped'
  );
  if (allClosed) {
    return { hours: 0, hasMissingTime: false };
  }

  const closedPhases = trackablePhases.filter(
    (p) => p.status === 'completed' || p.status === 'skipped'
  );
  if (closedPhases.length === 0) {
    return {
      hours: totalHours,
      hasMissingTime: totalHours <= 0,
    };
  }

  const qta = getJobQuantity(job);
  if (qta <= 0) {
    return { hours: totalHours, hasMissingTime: totalHours <= 0 };
  }

  const articlePhaseTimes = getArticlePhaseTimeMap(job, article);
  const historicalMap = buildHistoricalMap(article);

  let closedMinutesTotal = 0;
  let everyClosedPhaseHasTarget = true;
  for (const p of closedPhases) {
    const minPerPiece = resolveGranularPhaseMinutes(p, articlePhaseTimes, historicalMap);
    if (minPerPiece <= 0) {
      everyClosedPhaseHasTarget = false;
      break;
    }
    closedMinutesTotal += minPerPiece * qta;
  }

  if (!everyClosedPhaseHasTarget) {
    // Mancano target granulari sulle fasi chiuse -> ricade su calculateJobHours
    return {
      hours: totalHours,
      hasMissingTime: totalHours <= 0,
    };
  }

  let granularAllTotalMinutes = 0;
  for (const p of trackablePhases) {
    granularAllTotalMinutes +=
      resolveGranularPhaseMinutes(p, articlePhaseTimes, historicalMap) * qta;
  }

  const effectiveTotalHours =
    totalHours > 0 ? totalHours : round1(granularAllTotalMinutes / 60);
  const closedHours = closedMinutesTotal / 60;
  const residualHours = Math.max(0, round1(effectiveTotalHours - closedHours));

  return {
    hours: residualHours,
    hasMissingTime: effectiveTotalHours <= 0,
  };
}

export function computeSimulatedMagJobHours(
  job: JobOrder,
  article: Article | undefined,
  area: MagTimeArea,
  hoursMode: SimulatorHoursMode,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): { hours: number; hasMissingTime: boolean } {
  const areaResult = computeMagAreaHours(job, article, area, phaseTypes);
  if (hoursMode === 'TOTAL') {
    return {
      hours: areaResult.totalHours,
      hasMissingTime: areaResult.status === 'MISSING',
    };
  }

  // RESIDUAL mode: esclude fasi dell'area MAG già marcate completed
  const phaseById = new Map<string, JobPhase>();
  (job.phases || []).forEach((p) => {
    if (p?.id) phaseById.set(p.id, p);
  });

  const openItems = areaResult.phasesBreakdown.filter((item) => {
    const rawPhase = phaseById.get(item.phaseId);
    if (!rawPhase) return true;
    return rawPhase.status !== 'completed' && rawPhase.status !== 'skipped';
  });

  if (openItems.length === 0) {
    return { hours: 0, hasMissingTime: false };
  }

  const openCovered = openItems.filter((item) => item.source !== 'MISSING');
  const rawOpenHours = openCovered.reduce((sum, item) => sum + item.hours, 0);
  const hours = rawOpenHours > 0 ? Math.max(0.1, round1(rawOpenHours)) : 0;

  return {
    hours,
    hasMissingTime: openCovered.length === 0 || hours <= 0,
  };
}

function resolveIsoDateFromAny(raw?: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return parseLocalIsoDate(trimmed) ? trimmed : null;
    }
  }
  const parsed = parseRobustDate(raw);
  if (!parsed || Number.isNaN(parsed.getTime())) return null;
  return formatLocalIsoDate(parsed);
}

function resolveProductionJobTargetDate(job: JobOrder): string | null {
  const weekResolved = resolveJobWeekAndYear(job);
  if (!weekResolved) return null;

  if (job.isManualWeekOverride === true && job.assignedDate) {
    const d = resolveIsoDateFromAny(job.assignedDate);
    if (d) return d;
  }

  const delivery = resolveIsoDateFromAny(job.dataConsegnaFinale);
  if (delivery) return delivery;

  // Fallback sul Venerdì della settimana risolta (e.g. solo targetWeek/isoWeek presente)
  const jan4 = new Date(weekResolved.year, 0, 4, 12, 0, 0, 0);
  const w1Mon = startOfISOWeek(jan4);
  const friday = addDays(w1Mon, (weekResolved.week - 1) * 7 + 4);
  return formatLocalIsoDate(friday);
}

function buildExtraNeedMetrics(
  balanceSimulated: number,
  workingDaysCount: number,
  hoursPerDay: number
): { extraManDaysNeeded: number; extraOperatorsNeeded: number } {
  if (balanceSimulated >= 0 || hoursPerDay <= 0) {
    return { extraManDaysNeeded: 0, extraOperatorsNeeded: 0 };
  }
  const deficit = Math.abs(balanceSimulated);
  const extraManDaysNeeded = round2(deficit / hoursPerDay);
  const extraOperatorsNeeded =
    workingDaysCount > 0 ? round2(deficit / (workingDaysCount * hoursPerDay)) : 0;
  return { extraManDaysNeeded, extraOperatorsNeeded };
}

function computeSatPct(load: number, cap: number): number | null {
  if (cap > 0) return Math.round((load / cap) * 100);
  return load > 0 ? null : 0;
}

function getCleanOdlDisplay(job: JobOrder): string {
  const raw = String(job.numeroODL || job.numeroODLInterno || '').trim();
  return raw;
}

/**
 * Motore puro centrale di simulazione & report carichi.
 * Non muta alcuna struttura dati sorgente.
 */
export function simulateWorkloadReport(
  input: WorkloadSimulationInput
): WorkloadSimulationResult {
  const {
    startDate,
    endDate,
    selectedProductionDepts = ['CP', 'CG', 'BF'],
    includeMag = false,
    includeOverdue = true,
    hoursMode = 'RESIDUAL',
    hoursPerDayPerOperator = HOURS_PER_WORKER_DAY,
    whatIfByDept = {},
    weeklyStaffAdjustments = {},
    jobs = [],
    articles = [],
    phaseTypes,
    capacityBuckets = {},
    defaultCapacities,
    companyClosures = [],
    simulatedClosures = [],
  } = input;

  const safeHoursPerDay =
    Number.isFinite(hoursPerDayPerOperator) && hoursPerDayPerOperator > 0
      ? hoursPerDayPerOperator
      : HOURS_PER_WORKER_DAY;

  const cleanProdDepts = SIMULATOR_PRODUCTION_DEPTS.filter((d) =>
    selectedProductionDepts.includes(d)
  );
  const activeDepts: SimulatorDept[] = includeMag
    ? [...cleanProdDepts, 'MAG']
    : [...cleanProdDepts];

  // Costruisce mappa articoli O(1)
  const articlesMap = new Map<string, Article>();
  if (articles instanceof Map) {
    articles.forEach((a, k) => articlesMap.set(k.trim().toUpperCase(), a));
  } else if (Array.isArray(articles)) {
    for (const art of articles) {
      const codeKey = String(art?.code || art?.id || '')
        .trim()
        .toUpperCase();
      if (codeKey) articlesMap.set(codeKey, art);
    }
  }

  const getArticleForJob = (job: JobOrder): Article | undefined => {
    const codeKey = String((job as any).articolo || job.details || '')
      .trim()
      .toUpperCase();
    return codeKey ? articlesMap.get(codeKey) : undefined;
  };

  // 1. Capacità Reale & Simulata sul periodo reale
  const rangeCap = computeRealCapacityForDateRange({
    startDate,
    endDate,
    depts: activeDepts,
    hoursPerDayPerOperator: safeHoursPerDay,
    capacityBuckets,
    defaultCapacities,
    companyClosures,
    simulatedClosures,
    whatIfByDept,
    weeklyStaffAdjustments,
  });

  // 2. Raccolta commesse incluse e carico per reparto e settimana
  const includedJobs: SimulatorIncludedJobItem[] = [];
  const loadAccByDept: Record<
    SimulatorDept,
    { overdue: number; inRange: number; count: number; missingCount: number }
  > = {
    CP: { overdue: 0, inRange: 0, count: 0, missingCount: 0 },
    CG: { overdue: 0, inRange: 0, count: 0, missingCount: 0 },
    BF: { overdue: 0, inRange: 0, count: 0, missingCount: 0 },
    MAG: { overdue: 0, inRange: 0, count: 0, missingCount: 0 },
  };

  const weeklyInRangeByDeptAndKey = new Map<string, number>();

  const registerLoadItem = (item: SimulatorIncludedJobItem) => {
    includedJobs.push(item);
    const acc = loadAccByDept[item.dept];
    acc.count += 1;
    if (item.hasMissingTime) acc.missingCount += 1;
    if (item.isOverdue) {
      acc.overdue += item.hours;
    } else {
      acc.inRange += item.hours;
      const wkKey = `${item.dept}::${item.targetWeekYear}-W${String(item.targetIsoWeek).padStart(2, '0')}`;
      weeklyInRangeByDeptAndKey.set(
        wkKey,
        (weeklyInRangeByDeptAndKey.get(wkKey) || 0) + item.hours
      );
    }
  };

  for (const job of jobs || []) {
    if (!job) continue;
    const statusLower = String(job.status || '').toLowerCase();
    if (statusLower.includes('annullat') || statusLower.includes('cancel')) continue;

    const article = getArticleForJob(job);
    const deptGroup = getJobDepartmentGroup(job);

    // 2A. Reparti Produttivi (CP, CG, BF)
    if (
      (deptGroup === 'CP' || deptGroup === 'CG' || deptGroup === 'BF') &&
      cleanProdDepts.includes(deptGroup) &&
      isJobOpenForCapacity(job)
    ) {
      const targetDate = resolveProductionJobTargetDate(job);
      if (targetDate) {
        const isOverdue = targetDate < startDate;
        const isInRange = targetDate >= startDate && targetDate <= endDate;

        if ((isOverdue && includeOverdue) || isInRange) {
          const parsedTarget = parseLocalIsoDate(targetDate)!;
          const timeInfo = computeSimulatedProductionJobHours(job, article, hoursMode);
          registerLoadItem({
            jobId: job.id,
            ordinePF: job.ordinePF || job.id,
            odlNumber: getCleanOdlDisplay(job),
            cliente: job.cliente || '',
            articleCode: job.details || '',
            qta: getJobQuantity(job),
            dept: deptGroup,
            magArea: null,
            targetDate,
            targetWeekYear: getISOWeekYear(parsedTarget),
            targetIsoWeek: getISOWeek(parsedTarget),
            isOverdue,
            statusLabel: String(job.status || ''),
            hours: timeInfo.hours,
            hasMissingTime: timeInfo.hasMissingTime,
          });
        }
      }
    }

    // 2B. Reparto MAG (Preparazione + Finitura & Imballo, solo se includeMag === true)
    if (includeMag) {
      const prepInfo = getMagPrepStageInfo(job, phaseTypes);
      if (prepInfo.includedInMagPrep && prepInfo.prepStatus !== 'PREPARATA') {
        const prepTargetDate =
          resolveIsoDateFromAny(job.dataFinePreparazione) ||
          resolveProductionJobTargetDate(job);
        if (prepTargetDate) {
          const isOverdue = prepTargetDate < startDate;
          const isInRange = prepTargetDate >= startDate && prepTargetDate <= endDate;
          if ((isOverdue && includeOverdue) || isInRange) {
            const parsedTarget = parseLocalIsoDate(prepTargetDate)!;
            const magTime = computeSimulatedMagJobHours(
              job,
              article,
              'PREPARAZIONE',
              hoursMode,
              phaseTypes
            );
            registerLoadItem({
              jobId: `${job.id}::MAG_PREP`,
              ordinePF: job.ordinePF || job.id,
              odlNumber: getCleanOdlDisplay(job),
              cliente: job.cliente || '',
              articleCode: job.details || '',
              qta: getJobQuantity(job),
              dept: 'MAG',
              magArea: 'PREPARAZIONE',
              targetDate: prepTargetDate,
              targetWeekYear: getISOWeekYear(parsedTarget),
              targetIsoWeek: getISOWeek(parsedTarget),
              isOverdue,
              statusLabel: prepInfo.prepStatus,
              hours: magTime.hours,
              hasMissingTime: magTime.hasMissingTime,
            });
          }
        }
      }

      const finInfo = getMagFinishingStageInfo(job, phaseTypes);
      if (finInfo.includedInMagFinishing && finInfo.finishingStatus !== 'COMPLETATA_SPEDITA') {
        const finTargetDate = resolveProductionJobTargetDate(job);
        if (finTargetDate) {
          const isOverdue = finTargetDate < startDate;
          const isInRange = finTargetDate >= startDate && finTargetDate <= endDate;
          if ((isOverdue && includeOverdue) || isInRange) {
            const parsedTarget = parseLocalIsoDate(finTargetDate)!;
            const magTime = computeSimulatedMagJobHours(
              job,
              article,
              'QLTY_PACK',
              hoursMode,
              phaseTypes
            );
            registerLoadItem({
              jobId: `${job.id}::MAG_FIN`,
              ordinePF: job.ordinePF || job.id,
              odlNumber: getCleanOdlDisplay(job),
              cliente: job.cliente || '',
              articleCode: job.details || '',
              qta: getJobQuantity(job),
              dept: 'MAG',
              magArea: 'QLTY_PACK',
              targetDate: finTargetDate,
              targetWeekYear: getISOWeekYear(parsedTarget),
              targetIsoWeek: getISOWeek(parsedTarget),
              isOverdue,
              statusLabel: finInfo.finishingStatus,
              hours: magTime.hours,
              hasMissingTime: magTime.hasMissingTime,
            });
          }
        }
      }
    }
  }

  // Ordinamento pulito commesse: arretrate prima -> data target -> reparto -> ordinePF
  includedJobs.sort((a, b) => {
    if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
    if (a.targetDate !== b.targetDate) return a.targetDate.localeCompare(b.targetDate);
    if (a.dept !== b.dept) return a.dept.localeCompare(b.dept);
    return a.ordinePF.localeCompare(b.ordinePF);
  });

  // 3. Riepilogo per reparto
  const departments: SimulatorDeptSummary[] = activeDepts.map((dept) => {
    const cap = rangeCap.byDept[dept];
    const acc = loadAccByDept[dept];
    const overdueHours = round1(acc.overdue);
    const inRangeHours = round1(acc.inRange);
    const totalLoadHours = round1(acc.overdue + acc.inRange);
    const balanceReal = round1(cap.realCapacity - totalLoadHours);
    const balanceSimulated = round1(cap.simulatedCapacity - totalLoadHours);
    const needs = buildExtraNeedMetrics(
      balanceSimulated,
      rangeCap.workingDaysCount,
      safeHoursPerDay
    );

    return {
      dept,
      realCapacity: cap.realCapacity,
      simulatedCapacity: cap.simulatedCapacity,
      deltaOperators: cap.deltaOperators,
      extraHours: cap.extraHours,
      overdueHours,
      inRangeHours,
      totalLoadHours,
      balanceReal,
      balanceSimulated,
      saturationRealPct: computeSatPct(totalLoadHours, cap.realCapacity),
      saturationSimulatedPct: computeSatPct(totalLoadHours, cap.simulatedCapacity),
      jobsCount: acc.count,
      missingTimeCount: acc.missingCount,
      extraManDaysNeeded: needs.extraManDaysNeeded,
      extraOperatorsNeeded: needs.extraOperatorsNeeded,
    };
  });

  const aggregateSummaries = (
    label: string,
    rows: SimulatorDeptSummary[]
  ): SimulatorAggregateSummary => {
    const realCapacity = round1(rows.reduce((s, r) => s + r.realCapacity, 0));
    const simulatedCapacity = round1(rows.reduce((s, r) => s + r.simulatedCapacity, 0));
    const overdueHours = round1(rows.reduce((s, r) => s + r.overdueHours, 0));
    const inRangeHours = round1(rows.reduce((s, r) => s + r.inRangeHours, 0));
    const totalLoadHours = round1(overdueHours + inRangeHours);
    const balanceReal = round1(realCapacity - totalLoadHours);
    const balanceSimulated = round1(simulatedCapacity - totalLoadHours);
    const jobsCount = rows.reduce((s, r) => s + r.jobsCount, 0);
    const missingTimeCount = rows.reduce((s, r) => s + r.missingTimeCount, 0);
    const needs = buildExtraNeedMetrics(
      balanceSimulated,
      rangeCap.workingDaysCount,
      safeHoursPerDay
    );

    return {
      label,
      realCapacity,
      simulatedCapacity,
      overdueHours,
      inRangeHours,
      totalLoadHours,
      balanceReal,
      balanceSimulated,
      saturationRealPct: computeSatPct(totalLoadHours, realCapacity),
      saturationSimulatedPct: computeSatPct(totalLoadHours, simulatedCapacity),
      jobsCount,
      missingTimeCount,
      extraManDaysNeeded: needs.extraManDaysNeeded,
      extraOperatorsNeeded: needs.extraOperatorsNeeded,
    };
  };

  const productionRows = departments.filter((d) => d.dept !== 'MAG');
  const productionSubtotal = aggregateSummaries(
    'Totale Produzione (CP + CG + BF)',
    productionRows
  );
  const totalWithMag = includeMag
    ? aggregateSummaries('Totale Aziendale (con MAG)', departments)
    : null;

  // 4. Spaccato settimanale (Settimana ISO × Reparto)
  const weeklyBreakdown: SimulatorWeeklyBreakdownRow[] = [];
  rangeCap.weekMetaList.forEach((wkMeta, wkIdx) => {
    for (const dept of activeDepts) {
      const capWeek = rangeCap.byDept[dept].byWeek[wkMeta.weekKey] || {
        realCapacity: 0,
        simulatedCapacity: 0,
        workingDaysCount: wkMeta.workingDaysCount,
      };
      const overdueHours =
        wkIdx === 0 ? round1(loadAccByDept[dept].overdue) : 0;
      const inRangeHours = round1(
        weeklyInRangeByDeptAndKey.get(`${dept}::${wkMeta.weekKey}`) || 0
      );
      const totalLoadHours = round1(overdueHours + inRangeHours);
      const balanceSimulated = round1(capWeek.simulatedCapacity - totalLoadHours);

      weeklyBreakdown.push({
        weekYear: wkMeta.weekYear,
        isoWeek: wkMeta.isoWeek,
        weekKey: wkMeta.weekKey,
        dept,
        workingDaysCount: wkMeta.workingDaysCount,
        excludedHolidaysCount: wkMeta.excludedHolidays.length,
        excludedHolidaysLabels: wkMeta.excludedHolidays.map(
          (h) =>
            `${h.date.slice(8, 10)}/${h.date.slice(5, 7)} ${h.label}${
              h.isSimulated ? ' [Simulazione What-If]' : ''
            }`
        ),
        realCapacity: capWeek.realCapacity,
        simulatedCapacity: capWeek.simulatedCapacity,
        overdueHours,
        inRangeHours,
        totalLoadHours,
        balanceSimulated,
      });
    }
  });

  return {
    startDate,
    endDate,
    workingDates: rangeCap.workingDates,
    workingDaysCount: rangeCap.workingDaysCount,
    excludedHolidays: rangeCap.excludedHolidays,
    hoursPerDayPerOperator: safeHoursPerDay,
    includeMag,
    includeOverdue,
    hoursMode,
    departments,
    productionSubtotal,
    totalWithMag,
    weeklyBreakdown,
    includedJobs,
  };
}

