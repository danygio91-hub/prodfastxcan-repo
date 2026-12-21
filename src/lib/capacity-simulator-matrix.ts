import { addDays, getISOWeek, getISOWeekYear } from 'date-fns';
import {
  enumerateIsoDates,
  formatLocalIsoDate,
  getDateRangeForPreset,
  parseLocalIsoDate,
  type DateRangePresetKey,
} from './company-calendar-utils';
import {
  SIMULATOR_PRODUCTION_DEPTS,
  type SimulatorDept,
  type SimulatorProductionDept,
  type WeeklyStaffAdjustments,
  type WorkloadSimulationResult,
} from './workload-simulator-utils';

export type ExtendedSimulatorPresetKey =
  | DateRangePresetKey
  | 'NEXT_MONTH'
  | 'NEXT_4_WEEKS';

export type CellSeverity = 'neutral' | 'ok' | 'warning' | 'overload';

export interface CapacityMatrixCell {
  dept: SimulatorDept;
  realCapacity: number;
  simulatedCapacity: number;
  loadHours: number;
  overdueHours: number;
  inRangeHours: number;
  balanceSimulated: number;
  saturationPct: number | null;
  severity: CellSeverity;
  equivalentOperators: number | null;
  weeklyDeltaOperators: number;
  globalDeltaOperators: number;
  mrpBlockedHours: number;
  mrpBlockedJobsCount: number;
  missingTimeCount: number;
}

export interface CapacityWeekTransferSuggestion {
  fromDept: SimulatorProductionDept;
  toDept: SimulatorProductionDept;
  operators: number;
  hours: number;
}

export interface CapacityWeekSuggestion {
  kind: 'covered' | 'transfer' | 'mrp_deficit' | 'overload' | 'closed';
  text: string;
  transfers: CapacityWeekTransferSuggestion[];
}

export interface CapacityMatrixWeekRow {
  weekKey: string;
  weekYear: number;
  isoWeek: number;
  dateRangeLabel: string;
  workingDaysCount: number;
  excludedHolidaysCount: number;
  excludedHolidaysLabels: string[];
  cellsByDept: Partial<Record<SimulatorDept, CapacityMatrixCell>>;
  weekTotal: {
    realCapacity: number;
    simulatedCapacity: number;
    loadHours: number;
    balanceSimulated: number;
    saturationPct: number | null;
    severity: CellSeverity;
    equivalentOperators: number | null;
    mrpBlockedHours: number;
    missingTimeCount: number;
  };
  suggestion: CapacityWeekSuggestion;
}

export interface CapacityMatrixPeriodTotals {
  byDept: Partial<
    Record<
      SimulatorDept,
      {
        dept: SimulatorDept;
        realCapacity: number;
        simulatedCapacity: number;
        loadHours: number;
        balanceSimulated: number;
        saturationPct: number | null;
        severity: CellSeverity;
        equivalentOperators: number | null;
        mrpBlockedHours: number;
        missingTimeCount: number;
      }
    >
  >;
  grandTotal: {
    realCapacity: number;
    simulatedCapacity: number;
    loadHours: number;
    balanceSimulated: number;
    saturationPct: number | null;
    severity: CellSeverity;
    equivalentOperators: number | null;
    mrpBlockedHours: number;
    missingTimeCount: number;
  };
}

export interface CapacitySimulatorMatrix {
  depts: SimulatorDept[];
  rows: CapacityMatrixWeekRow[];
  periodTotals: CapacityMatrixPeriodTotals;
}

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function formatDayMonth(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || '');
  if (!m) return isoDate;
  return `${m[3]}/${m[2]}`;
}

function computeSatPct(load: number, capacity: number): number | null {
  if (capacity <= 0) {
    return load > 0 ? null : 0;
  }
  return Math.round((load / capacity) * 100);
}

function computeSeverity(
  loadHours: number,
  simulatedCapacity: number,
  workingDaysCount: number
): CellSeverity {
  if (workingDaysCount <= 0 && loadHours <= 0.05) {
    return 'neutral';
  }
  if (simulatedCapacity <= 0) {
    return loadHours > 0.05 ? 'overload' : 'neutral';
  }
  const pct = (loadHours / simulatedCapacity) * 100;
  if (pct > 100) return 'overload';
  if (pct >= 85) return 'warning';
  return 'ok';
}

/**
 * Calcola gli addetti equivalenti rispetto ai giorni lavorativi della settimana/periodo,
 * protetto contro divisioni per 0 (restituisce `null` se `workingDaysCount <= 0` o `hoursPerDay <= 0`).
 */
export function computeEquivalentOperators(
  balanceHours: number,
  workingDaysCount: number,
  hoursPerDay: number
): number | null {
  if (
    !Number.isFinite(balanceHours) ||
    !Number.isFinite(workingDaysCount) ||
    !Number.isFinite(hoursPerDay) ||
    workingDaysCount <= 0 ||
    hoursPerDay <= 0
  ) {
    return null;
  }
  const denom = workingDaysCount * hoursPerDay;
  if (denom <= 0) return null;
  return round1(balanceHours / denom);
}

/**
 * Calcola la finestra date per tutti i preset rapidi del simulatore, inclusi:
 * - `NEXT_MONTH`: dal 1° all'ultimo giorno del mese successivo (gestisce cambio anno e febbraio 28/29 gg)
 * - `NEXT_4_WEEKS`: prossimi 28 giorni / 4 settimane lavorative (`[oggi .. oggi+27]`)
 */
export function getExtendedSimulatorDateRange(
  preset: ExtendedSimulatorPresetKey,
  referenceDate: Date = new Date()
): { startDate: string; endDate: string } {
  const ref = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate()
  );

  if (preset === 'NEXT_MONTH') {
    const firstNextMonth = new Date(ref.getFullYear(), ref.getMonth() + 1, 1);
    const lastNextMonth = new Date(ref.getFullYear(), ref.getMonth() + 2, 0);
    return {
      startDate: formatLocalIsoDate(firstNextMonth),
      endDate: formatLocalIsoDate(lastNextMonth),
    };
  }

  if (preset === 'NEXT_4_WEEKS') {
    return {
      startDate: formatLocalIsoDate(ref),
      endDate: formatLocalIsoDate(addDays(ref, 27)),
    };
  }

  return getDateRangeForPreset(preset, ref);
}

function isJobMrpBlocked(
  rawJobId: string,
  mrpBlockedJobIds?: ReadonlySet<string> | Readonly<Record<string, boolean>>
): boolean {
  if (!mrpBlockedJobIds) return false;
  const baseJobId = rawJobId.split('::')[0];
  if (mrpBlockedJobIds instanceof Set) {
    return mrpBlockedJobIds.has(rawJobId) || mrpBlockedJobIds.has(baseJobId);
  }
  const record = mrpBlockedJobIds as Readonly<Record<string, boolean>>;
  return Boolean(record[rawJobId] || record[baseJobId]);
}

function formatOpCountCompact(ops: number): string {
  const rounded = Math.round(ops * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

/**
 * Algoritmo deterministico di suggerimento spostamenti per singola settimana:
 * - opera ESCLUSIVAMENTE sui reparti produttivi (CP, CG, BF), MAI su MAG;
 * - segnala `⚠ Deficit MRP` se l'intero sovraccarico produttivo è coperto da ore bloccate da materiali mancanti;
 * - propone trasferimenti mirati dal reparto produttivo con maggiore surplus a quello con maggiore deficit reale.
 */
export function computeWeekTransferSuggestion(params: {
  workingDaysCount: number;
  hoursPerDay: number;
  cellsByDept: Partial<Record<SimulatorDept, CapacityMatrixCell>>;
}): CapacityWeekSuggestion {
  const { workingDaysCount, hoursPerDay, cellsByDept } = params;

  const prodCells = SIMULATOR_PRODUCTION_DEPTS.map((d) => cellsByDept[d]).filter(
    (c): c is CapacityMatrixCell => Boolean(c)
  );

  if (workingDaysCount <= 0) {
    const anyLoad = prodCells.some((c) => c.loadHours > 0.05);
    return {
      kind: anyLoad ? 'overload' : 'closed',
      text: anyLoad ? 'Chiusura (0 gg lav.)' : 'Chiusura aziendale',
      transfers: [],
    };
  }

  const overloaded = prodCells.filter((c) => c.balanceSimulated < -0.1);
  if (overloaded.length === 0) {
    return { kind: 'covered', text: 'Coperto', transfers: [] };
  }

  // Verifica se il sovraccarico è interamente coperto da ore bloccate MRP
  const realDeficits = overloaded
    .map((c) => {
      const deficit = Math.abs(c.balanceSimulated);
      const nonMrpDeficit = Math.max(0, round1(deficit - c.mrpBlockedHours));
      return {
        dept: c.dept as SimulatorProductionDept,
        deficit,
        nonMrpDeficit,
      };
    })
    .filter((d) => d.nonMrpDeficit > 0.1);

  if (realDeficits.length === 0) {
    return {
      kind: 'mrp_deficit',
      text: '⚠ Deficit MRP',
      transfers: [],
    };
  }

  const weekOpHours = workingDaysCount * hoursPerDay;
  if (weekOpHours <= 0) {
    return { kind: 'overload', text: 'Sovraccarico', transfers: [] };
  }

  const donors = prodCells
    .filter((c) => c.balanceSimulated > 0.1)
    .map((c) => ({
      dept: c.dept as SimulatorProductionDept,
      availableHours: c.balanceSimulated,
    }))
    .sort((a, b) => b.availableHours - a.availableHours);

  const receivers = realDeficits
    .map((d) => ({
      dept: d.dept,
      neededHours: d.nonMrpDeficit,
    }))
    .sort((a, b) => b.neededHours - a.neededHours);

  const transfers: CapacityWeekTransferSuggestion[] = [];

  for (const receiver of receivers) {
    let remainingNeed = receiver.neededHours;
    for (const donor of donors) {
      if (remainingNeed <= 0.1) break;
      if (donor.availableHours < weekOpHours * 0.25) continue;

      const assignableHours = Math.min(remainingNeed, donor.availableHours);
      const rawOps = assignableHours / weekOpHours;
      const steppedOps = Math.max(0.5, Math.round(rawOps * 2) / 2);
      // Assicura di non trasferire più addetti di quanti il donor possa coprire
      const maxDonorOps = Math.floor((donor.availableHours / weekOpHours) * 2) / 2;
      const effectiveOps = Math.min(steppedOps, maxDonorOps > 0 ? maxDonorOps : 0.5);
      const effectiveHours = round1(effectiveOps * weekOpHours);

      if (effectiveOps > 0 && effectiveHours > 0) {
        transfers.push({
          fromDept: donor.dept,
          toDept: receiver.dept,
          operators: effectiveOps,
          hours: effectiveHours,
        });
        donor.availableHours = Math.max(0, round1(donor.availableHours - effectiveHours));
        remainingNeed = Math.max(0, round1(remainingNeed - effectiveHours));
      }
    }
  }

  if (transfers.length > 0) {
    const text = transfers
      .map((t) => `${formatOpCountCompact(t.operators)} add. ${t.fromDept} → ${t.toDept}`)
      .join(', ');
    return {
      kind: 'transfer',
      text,
      transfers,
    };
  }

  const totalMissingHours = round1(
    realDeficits.reduce((sum, d) => sum + d.nonMrpDeficit, 0)
  );
  const opsNeeded = Math.max(0.5, Math.ceil((totalMissingHours / weekOpHours) * 2) / 2);
  return {
    kind: 'overload',
    text: `+${formatOpCountCompact(opsNeeded)} add. necessari`,
    transfers: [],
  };
}

/**
 * Costruisce la matrice Settimana × Reparti (1 riga = 1 settimana ISO) a partire dal
 * risultato della simulazione, integrando:
 * - intervallo date compatto per settimana (`dd/MM – dd/MM`);
 * - delta globali + override settimanali per cella;
 * - ore bloccate MRP e commesse senza tempo per cella;
 * - addetti equivalenti protetti contro `ggLav === 0`;
 * - suggerimenti di spostamento automatici solo tra CP, CG, BF;
 * - riga Totale Periodo in fondo alla matrice.
 */
export function buildCapacitySimulatorMatrix(params: {
  simulationResult: WorkloadSimulationResult;
  weeklyStaffAdjustments?: WeeklyStaffAdjustments;
  mrpBlockedJobIds?: ReadonlySet<string> | Readonly<Record<string, boolean>>;
}): CapacitySimulatorMatrix {
  const { simulationResult, weeklyStaffAdjustments = {}, mrpBlockedJobIds } = params;
  const depts = simulationResult.departments.map((d) => d.dept);
  const hoursPerDay = simulationResult.hoursPerDayPerOperator;

  const globalDeltaByDept = new Map<SimulatorDept, number>();
  for (const d of simulationResult.departments) {
    globalDeltaByDept.set(d.dept, d.deltaOperators || 0);
  }

  // Calcola l'intervallo date effettivo [minDate, maxDate] dentro il periodo per ciascuna weekKey
  const weekDateBounds = new Map<string, { first: string; last: string }>();
  for (const dStr of enumerateIsoDates(simulationResult.startDate, simulationResult.endDate)) {
    const parsed = parseLocalIsoDate(dStr);
    if (!parsed) continue;
    const wkKey = `${getISOWeekYear(parsed)}-W${String(getISOWeek(parsed)).padStart(2, '0')}`;
    const existing = weekDateBounds.get(wkKey);
    if (!existing) {
      weekDateBounds.set(wkKey, { first: dStr, last: dStr });
    } else {
      existing.last = dStr;
    }
  }

  // Raggruppa le righe di weeklyBreakdown per weekKey mantenendo l'ordine cronologico
  const weekOrder: string[] = [];
  const weekRowsMap = new Map<
    string,
    {
      weekYear: number;
      isoWeek: number;
      workingDaysCount: number;
      excludedHolidaysCount: number;
      excludedHolidaysLabels: string[];
      byDept: Map<SimulatorDept, (typeof simulationResult.weeklyBreakdown)[number]>;
    }
  >();

  for (const wRow of simulationResult.weeklyBreakdown) {
    let entry = weekRowsMap.get(wRow.weekKey);
    if (!entry) {
      entry = {
        weekYear: wRow.weekYear,
        isoWeek: wRow.isoWeek,
        workingDaysCount: wRow.workingDaysCount,
        excludedHolidaysCount: wRow.excludedHolidaysCount,
        excludedHolidaysLabels: wRow.excludedHolidaysLabels,
        byDept: new Map(),
      };
      weekRowsMap.set(wRow.weekKey, entry);
      weekOrder.push(wRow.weekKey);
    }
    entry.byDept.set(wRow.dept, wRow);
  }

  const firstWeekKey = weekOrder[0] || null;

  // Aggrega ore bloccate MRP e commesse senza tempo per (weekKey, dept)
  const cellDiagnostics = new Map<
    string,
    { mrpBlockedHours: number; mrpBlockedJobsCount: number; missingTimeCount: number }
  >();

  for (const job of simulationResult.includedJobs) {
    const jobWeekKey = job.isOverdue
      ? firstWeekKey
      : `${job.targetWeekYear}-W${String(job.targetIsoWeek).padStart(2, '0')}`;
    if (!jobWeekKey || !weekRowsMap.has(jobWeekKey)) continue;

    const cellKey = `${jobWeekKey}::${job.dept}`;
    let diag = cellDiagnostics.get(cellKey);
    if (!diag) {
      diag = { mrpBlockedHours: 0, mrpBlockedJobsCount: 0, missingTimeCount: 0 };
      cellDiagnostics.set(cellKey, diag);
    }
    if (job.hasMissingTime) {
      diag.missingTimeCount += 1;
    }
    if (isJobMrpBlocked(job.jobId, mrpBlockedJobIds)) {
      diag.mrpBlockedHours = round1(diag.mrpBlockedHours + job.hours);
      diag.mrpBlockedJobsCount += 1;
    }
  }

  // Costruzione righe della matrice (1 riga = 1 settimana)
  const rows: CapacityMatrixWeekRow[] = weekOrder.map((wkKey) => {
    const wkEntry = weekRowsMap.get(wkKey)!;
    const bounds = weekDateBounds.get(wkKey);
    const dateRangeLabel = bounds
      ? `${formatDayMonth(bounds.first)} – ${formatDayMonth(bounds.last)}`
      : wkKey;

    const cellsByDept: Partial<Record<SimulatorDept, CapacityMatrixCell>> = {};
    let wkRealCap = 0;
    let wkSimCap = 0;
    let wkLoad = 0;
    let wkMrpBlocked = 0;
    let wkMissingTime = 0;

    for (const dept of depts) {
      const src = wkEntry.byDept.get(dept);
      const diag = cellDiagnostics.get(`${wkKey}::${dept}`) ?? {
        mrpBlockedHours: 0,
        mrpBlockedJobsCount: 0,
        missingTimeCount: 0,
      };
      const realCapacity = src?.realCapacity ?? 0;
      const simulatedCapacity = src?.simulatedCapacity ?? 0;
      const loadHours = src?.totalLoadHours ?? 0;
      const overdueHours = src?.overdueHours ?? 0;
      const inRangeHours = src?.inRangeHours ?? 0;
      const balanceSimulated = round1(simulatedCapacity - loadHours);

      const cell: CapacityMatrixCell = {
        dept,
        realCapacity,
        simulatedCapacity,
        loadHours,
        overdueHours,
        inRangeHours,
        balanceSimulated,
        saturationPct: computeSatPct(loadHours, simulatedCapacity),
        severity: computeSeverity(loadHours, simulatedCapacity, wkEntry.workingDaysCount),
        equivalentOperators: computeEquivalentOperators(
          balanceSimulated,
          wkEntry.workingDaysCount,
          hoursPerDay
        ),
        weeklyDeltaOperators: Number(weeklyStaffAdjustments?.[wkKey]?.[dept]) || 0,
        globalDeltaOperators: globalDeltaByDept.get(dept) ?? 0,
        mrpBlockedHours: round1(diag.mrpBlockedHours),
        mrpBlockedJobsCount: diag.mrpBlockedJobsCount,
        missingTimeCount: diag.missingTimeCount,
      };

      cellsByDept[dept] = cell;
      wkRealCap += realCapacity;
      wkSimCap += simulatedCapacity;
      wkLoad += loadHours;
      wkMrpBlocked += cell.mrpBlockedHours;
      wkMissingTime += cell.missingTimeCount;
    }

    const wkBalance = round1(wkSimCap - wkLoad);
    const suggestion = computeWeekTransferSuggestion({
      workingDaysCount: wkEntry.workingDaysCount,
      hoursPerDay,
      cellsByDept,
    });

    return {
      weekKey: wkKey,
      weekYear: wkEntry.weekYear,
      isoWeek: wkEntry.isoWeek,
      dateRangeLabel,
      workingDaysCount: wkEntry.workingDaysCount,
      excludedHolidaysCount: wkEntry.excludedHolidaysCount,
      excludedHolidaysLabels: wkEntry.excludedHolidaysLabels,
      cellsByDept,
      weekTotal: {
        realCapacity: round1(wkRealCap),
        simulatedCapacity: round1(wkSimCap),
        loadHours: round1(wkLoad),
        balanceSimulated: wkBalance,
        saturationPct: computeSatPct(wkLoad, wkSimCap),
        severity: computeSeverity(wkLoad, wkSimCap, wkEntry.workingDaysCount),
        equivalentOperators: computeEquivalentOperators(
          wkBalance,
          wkEntry.workingDaysCount,
          hoursPerDay
        ),
        mrpBlockedHours: round1(wkMrpBlocked),
        missingTimeCount: wkMissingTime,
      },
      suggestion,
    };
  });

  // Riga Totale Periodo in fondo alla matrice
  const byDeptTotals: CapacityMatrixPeriodTotals['byDept'] = {};
  let grandRealCap = 0;
  let grandSimCap = 0;
  let grandLoad = 0;
  let grandMrpBlocked = 0;
  let grandMissingTime = 0;

  for (const dept of depts) {
    let realCap = 0;
    let simCap = 0;
    let load = 0;
    let mrpBlocked = 0;
    let missingTime = 0;

    for (const row of rows) {
      const c = row.cellsByDept[dept];
      if (!c) continue;
      realCap += c.realCapacity;
      simCap += c.simulatedCapacity;
      load += c.loadHours;
      mrpBlocked += c.mrpBlockedHours;
      missingTime += c.missingTimeCount;
    }

    const bal = round1(simCap - load);
    byDeptTotals[dept] = {
      dept,
      realCapacity: round1(realCap),
      simulatedCapacity: round1(simCap),
      loadHours: round1(load),
      balanceSimulated: bal,
      saturationPct: computeSatPct(load, simCap),
      severity: computeSeverity(load, simCap, simulationResult.workingDaysCount),
      equivalentOperators: computeEquivalentOperators(
        bal,
        simulationResult.workingDaysCount,
        hoursPerDay
      ),
      mrpBlockedHours: round1(mrpBlocked),
      missingTimeCount: missingTime,
    };

    grandRealCap += realCap;
    grandSimCap += simCap;
    grandLoad += load;
    grandMrpBlocked += mrpBlocked;
    grandMissingTime += missingTime;
  }

  const grandBalance = round1(grandSimCap - grandLoad);

  return {
    depts,
    rows,
    periodTotals: {
      byDept: byDeptTotals,
      grandTotal: {
        realCapacity: round1(grandRealCap),
        simulatedCapacity: round1(grandSimCap),
        loadHours: round1(grandLoad),
        balanceSimulated: grandBalance,
        saturationPct: computeSatPct(grandLoad, grandSimCap),
        severity: computeSeverity(
          grandLoad,
          grandSimCap,
          simulationResult.workingDaysCount
        ),
        equivalentOperators: computeEquivalentOperators(
          grandBalance,
          simulationResult.workingDaysCount,
          hoursPerDay
        ),
        mrpBlockedHours: round1(grandMrpBlocked),
        missingTimeCount: grandMissingTime,
      },
    },
  };
}

