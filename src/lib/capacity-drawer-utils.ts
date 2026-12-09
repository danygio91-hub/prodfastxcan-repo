import { getISOWeek } from 'date-fns';
import {
  CAPACITY_DAY_KEYS,
  EMPTY_CAPACITY_BUCKET,
  HOURS_PER_WORKER_DAY,
  getWeekTemporalState,
  type CapacityDayKey,
  type DayCapacityConfigData,
} from './capacity-utils';
import { getIsoWeekWeekdaySlots, type CompanyClosure } from './company-calendar-utils';

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Restituisce il numero reale di settimane ISO nell'anno solare (52 oppure 53).
 * Per definizione ISO-8601 il 28 dicembre appartiene sempre all'ultima settimana ISO dell'anno.
 */
export function getIsoWeeksInYear(year: number): number {
  const safeYear = Number.isFinite(year) ? Math.floor(year) : new Date().getFullYear();
  return getISOWeek(new Date(safeYear, 11, 28, 12, 0, 0));
}

/**
 * Restituisce l'array ordinato di tutte le settimane ISO da `startWeek` fino all'ultima settimana ISO dell'anno (52 o 53).
 */
export function getRemainingIsoWeeksInYear(startWeek: number, year: number): number[] {
  const lastWeek = getIsoWeeksInYear(year);
  const start = Math.max(1, Math.floor(Number(startWeek) || 1));
  if (start > lastWeek) return [];

  const weeks: number[] = [];
  for (let w = start; w <= lastWeek; w++) {
    weeks.push(w);
  }
  return weeks;
}

/**
 * Sanitizza una configurazione giornaliera capacità garantendo valori >= 0 e arrotondamento coerente.
 */
export function sanitizeCapacityConfig(
  raw?: Partial<DayCapacityConfigData> | null
): DayCapacityConfigData {
  if (!raw) return { ...EMPTY_CAPACITY_BUCKET };
  return {
    L: Math.max(0, Number(raw.L) || 0),
    M: Math.max(0, Number(raw.M) || 0),
    Me: Math.max(0, Number(raw.Me) || 0),
    G: Math.max(0, Number(raw.G) || 0),
    V: Math.max(0, Number(raw.V) || 0),
    overtime: round1(Math.max(0, Number(raw.overtime) || 0)),
  };
}

/**
 * Prepara il payload per le settimane successive durante la propagazione fino a fine anno:
 * - copia sempre la dotazione Lun–Ven;
 * - azzera lo straordinario (`overtime: 0`) di default, oppure lo preserva se `includeOvertime: true`.
 */
export function buildPropagatedWeekPayload(
  sourceRow: Partial<DayCapacityConfigData> | null | undefined,
  options: { includeOvertime?: boolean } = {}
): DayCapacityConfigData {
  const clean = sanitizeCapacityConfig(sourceRow);
  return {
    L: clean.L,
    M: clean.M,
    Me: clean.Me,
    G: clean.G,
    V: clean.V,
    overtime: options.includeOvertime === true ? clean.overtime : 0,
  };
}

export interface CapacityDrawerRowInput {
  dept: string;
  label?: string;
  config: DayCapacityConfigData;
}

export interface CapacityPreviewMetrics {
  dispHours: number;
  fullWeekHours: number;
  openLoadHours: number;
  saturationPct: number | null;
  balanceHours: number;
  isOverloaded: boolean;
}

export interface DepartmentCapacityPreview extends CapacityPreviewMetrics {
  dept: string;
  label: string;
  config: DayCapacityConfigData;
}

export interface AggregateCapacityPreview extends CapacityPreviewMetrics {
  config: DayCapacityConfigData;
}

export interface CapacityDrawerPreviewResult {
  departments: DepartmentCapacityPreview[];
  aggregate: AggregateCapacityPreview;
}

export interface CapacityPreviewTemporalOptions {
  targetYear?: number;
  targetWeek?: number;
  referenceDate?: Date;
  closures?: ReadonlyArray<CompanyClosure>;
}

function computeAvailableHoursWithRate(
  config: DayCapacityConfigData,
  hoursPerDay: number,
  temporal?: CapacityPreviewTemporalOptions
): { dispHours: number; fullWeekHours: number } {
  const safeRate = Number.isFinite(hoursPerDay) && hoursPerDay >= 0 ? hoursPerDay : HOURS_PER_WORKER_DAY;
  const clean = sanitizeCapacityConfig(config);

  if (
    typeof temporal?.targetYear !== 'number' ||
    typeof temporal?.targetWeek !== 'number'
  ) {
    const fullWeekWorkers = clean.L + clean.M + clean.Me + clean.G + clean.V;
    const fullWeekHours = round1(fullWeekWorkers * safeRate + clean.overtime);
    return { dispHours: fullWeekHours, fullWeekHours };
  }

  const slots = getIsoWeekWeekdaySlots(
    temporal.targetYear,
    temporal.targetWeek,
    temporal.closures || []
  );
  const closedDaySet = new Set<CapacityDayKey>(
    slots.filter((s) => s.nonWorkingReason !== null).map((s) => s.dayKey)
  );
  const openWeekWorkers = CAPACITY_DAY_KEYS.reduce(
    (sum, day) => (closedDaySet.has(day) ? sum : sum + clean[day]),
    0
  );
  const fullWeekHours = round1(openWeekWorkers * safeRate + clean.overtime);

  const refDate = temporal.referenceDate || new Date();
  const weekState = getWeekTemporalState(temporal.targetYear, temporal.targetWeek, refDate);

  if (weekState === 'future') {
    return { dispHours: fullWeekHours, fullWeekHours };
  }
  if (weekState === 'past') {
    return { dispHours: 0, fullWeekHours };
  }

  const jsDay = refDate.getDay();
  const isoDay = jsDay === 0 ? 7 : jsDay;
  const activeDays: CapacityDayKey[] = CAPACITY_DAY_KEYS.filter(
    (day, idx) => idx + 1 >= isoDay && !closedDaySet.has(day)
  );
  const remainingWorkers = activeDays.reduce((sum, day) => sum + clean[day], 0);
  const dispHours = round1(remainingWorkers * safeRate + clean.overtime);
  return { dispHours, fullWeekHours };
}

/**
 * Calcola in tempo reale i KPI di capacità (Disponibili, Carico Aperto, Saturazione %, Bilancio)
 * per ogni reparto produttivo e per la riga Aggregato Aziendale.
 */
export function computeDepartmentAndAggregatePreview(
  rows: CapacityDrawerRowInput[],
  loadByDepartment: Record<string, number>,
  hoursPerDay: number = HOURS_PER_WORKER_DAY,
  temporal?: CapacityPreviewTemporalOptions
): CapacityDrawerPreviewResult {
  const aggConfig: DayCapacityConfigData = { ...EMPTY_CAPACITY_BUCKET };
  let totalDisp = 0;
  let totalFullWeek = 0;
  let totalOpenLoad = 0;

  const departments: DepartmentCapacityPreview[] = rows.map((row) => {
    const cleanDept = (row.dept || '').toUpperCase().trim();
    const cleanConfig = sanitizeCapacityConfig(row.config);
    const openLoadHours = round1(Math.max(0, Number(loadByDepartment[cleanDept]) || 0));
    const { dispHours, fullWeekHours } = computeAvailableHoursWithRate(
      cleanConfig,
      hoursPerDay,
      temporal
    );

    const balanceHours = round1(dispHours - openLoadHours);
    const isOverloaded = openLoadHours > dispHours;
    const saturationPct =
      dispHours > 0
        ? Math.round((openLoadHours / dispHours) * 100)
        : openLoadHours > 0
          ? null
          : 0;

    aggConfig.L += cleanConfig.L;
    aggConfig.M += cleanConfig.M;
    aggConfig.Me += cleanConfig.Me;
    aggConfig.G += cleanConfig.G;
    aggConfig.V += cleanConfig.V;
    aggConfig.overtime = round1(aggConfig.overtime + cleanConfig.overtime);

    totalDisp = round1(totalDisp + dispHours);
    totalFullWeek = round1(totalFullWeek + fullWeekHours);
    totalOpenLoad = round1(totalOpenLoad + openLoadHours);

    return {
      dept: cleanDept,
      label: row.label || cleanDept,
      config: cleanConfig,
      dispHours,
      fullWeekHours,
      openLoadHours,
      saturationPct,
      balanceHours,
      isOverloaded,
    };
  });

  const aggBalance = round1(totalDisp - totalOpenLoad);
  const aggOverloaded = totalOpenLoad > totalDisp;
  const aggSaturation =
    totalDisp > 0
      ? Math.round((totalOpenLoad / totalDisp) * 100)
      : totalOpenLoad > 0
        ? null
        : 0;

  return {
    departments,
    aggregate: {
      config: aggConfig,
      dispHours: totalDisp,
      fullWeekHours: totalFullWeek,
      openLoadHours: totalOpenLoad,
      saturationPct: aggSaturation,
      balanceHours: aggBalance,
      isOverloaded: aggOverloaded,
    },
  };
}

