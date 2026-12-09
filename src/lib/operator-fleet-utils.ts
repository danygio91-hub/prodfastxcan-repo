import type { Operator } from '@/types';
import { expandOperatorDepartments, hasLogisticsDepartment } from './permissions-utils';

export type OperatorFleetStatus = 'RUNNING' | 'PAUSED' | 'INACTIVE';
export type SessionAnomalyLevel = 'NONE' | 'LONG' | 'CRITICAL';

export interface SessionAnomalyInfo {
  level: SessionAnomalyLevel;
  elapsedMs: number;
  elapsedMinutes: number;
  formattedDuration: string;
  startedPreviousDay: boolean;
}

export interface FleetFilterOptions {
  deptFilter?: string;
  statusFilter?: 'ALL' | OperatorFleetStatus;
  search?: string;
  includeAdminAndTest?: boolean;
  now?: Date;
}

export interface FleetOperatorItem {
  operator: Operator;
  fleetStatus: OperatorFleetStatus;
  anomaly: SessionAnomalyInfo;
  displayDepartments: string[];
}

export interface FleetSummaryCounts {
  total: number;
  running: number;
  paused: number;
  inactive: number;
  anomalies: number;
}

const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function getLocalDayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/**
 * Un operatore ha realmente il cronometro acceso SOLO se `stato === 'attivo'`
 * e ha una fase attiva valorizzata (`activePhaseName` non vuota).
 * Elimina i falsi positivi dopo pausa/completamento (bug ` - 563/PF.2`).
 */
export function isOperatorTimerRunning(op: Partial<Operator> | null | undefined): boolean {
  if (!op) return false;
  return op.stato === 'attivo' && Boolean(op.activePhaseName && String(op.activePhaseName).trim());
}

/**
 * Stato reale nella Torre di Controllo Operatori.
 */
export function getOperatorFleetStatus(op: Partial<Operator> | null | undefined): OperatorFleetStatus {
  if (isOperatorTimerRunning(op)) return 'RUNNING';
  if (op?.stato === 'in pausa') return 'PAUSED';
  return 'INACTIVE';
}

/**
 * Formatta una durata in millisecondi in formato compatto leggibile (`42m`, `1h 24m`).
 */
export function formatElapsedDuration(elapsedMs: number): string {
  const safeMs = Math.max(0, elapsedMs);
  const totalMinutes = Math.floor(safeMs / 60000);
  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours}h ${mins}m`;
}

/**
 * Classifica eventuali anomalie su una sessione aperta confrontandola con `now`:
 * - `CRITICAL`: >= 8h oppure iniziata in un giorno di calendario locale precedente a oggi
 * - `LONG`: >= 4h (e < 8h, stesso giorno)
 * - `NONE`: < 4h o nessuna sessione valida
 */
export function getSessionAnomalyLevel(
  activeSessionStart: string | Date | null | undefined,
  now: Date = new Date()
): SessionAnomalyInfo {
  if (!activeSessionStart) {
    return {
      level: 'NONE',
      elapsedMs: 0,
      elapsedMinutes: 0,
      formattedDuration: '0m',
      startedPreviousDay: false,
    };
  }

  const startDate = activeSessionStart instanceof Date ? activeSessionStart : new Date(activeSessionStart);
  if (isNaN(startDate.getTime())) {
    return {
      level: 'NONE',
      elapsedMs: 0,
      elapsedMinutes: 0,
      formattedDuration: '0m',
      startedPreviousDay: false,
    };
  }

  const elapsedMs = Math.max(0, now.getTime() - startDate.getTime());
  const elapsedMinutes = Math.floor(elapsedMs / 60000);
  const startedPreviousDay = getLocalDayKey(startDate) < getLocalDayKey(now);

  let level: SessionAnomalyLevel = 'NONE';
  if (startedPreviousDay || elapsedMs >= EIGHT_HOURS_MS) {
    level = 'CRITICAL';
  } else if (elapsedMs >= FOUR_HOURS_MS) {
    level = 'LONG';
  }

  return {
    level,
    elapsedMs,
    elapsedMinutes,
    formattedDuration: formatElapsedDuration(elapsedMs),
    startedPreviousDay,
  };
}

/**
 * Normalizza i reparti da mostrare come badge sulla riga operatore,
 * consolidando gli alias storici del cluster logistico (QLTY, SUPPORT, ecc.) in `MAG`.
 */
export function getOperatorDisplayDepartments(reparto?: string[] | string | null): string[] {
  const list = Array.isArray(reparto)
    ? reparto
    : typeof reparto === 'string' && reparto.trim()
      ? [reparto]
      : [];

  const result: string[] = [];
  const seen = new Set<string>();

  for (const raw of list) {
    const clean = String(raw ?? '').trim().toUpperCase();
    if (!clean) continue;
    const display = hasLogisticsDepartment([clean]) ? 'MAG' : clean;
    if (!seen.has(display)) {
      seen.add(display);
      result.push(display);
    }
  }

  return result;
}

/**
 * Verifica se l'operatore appartiene al reparto filtro utilizzando il cluster simmetrico di permissions-utils.ts.
 */
export function operatorMatchesDepartmentFilter(
  op: Partial<Operator> | null | undefined,
  deptFilter?: string
): boolean {
  if (!deptFilter || deptFilter.toUpperCase() === 'ALL' || deptFilter.toUpperCase() === 'TUTTI') {
    return true;
  }
  const targetUpper = deptFilter.trim().toUpperCase();
  if (hasLogisticsDepartment([targetUpper])) {
    return hasLogisticsDepartment(op?.reparto);
  }
  const expanded = expandOperatorDepartments(op?.reparto).map((d) => String(d).trim().toUpperCase());
  return expanded.includes(targetUpper);
}

/**
 * Filtra e ordina gli operatori per la Torre di Controllo:
 * - Esclude sempre gli operatori dismessi (`isArchived === true`)
 * - Esclude di default `role !== 'operator'` e `isReal === false`
 * - Ordine di priorità: CRITICAL -> RUNNING (più vecchi prima) -> PAUSED -> INACTIVE -> alfabetico
 */
export function filterAndSortFleetOperators(
  operators: Operator[],
  options: FleetFilterOptions = {}
): FleetOperatorItem[] {
  const {
    deptFilter = 'ALL',
    statusFilter = 'ALL',
    search = '',
    includeAdminAndTest = false,
    now = new Date(),
  } = options;

  const cleanSearch = search.trim().toLowerCase();

  const items: FleetOperatorItem[] = [];

  for (const op of operators || []) {
    if (op.isArchived === true) continue;

    if (!includeAdminAndTest) {
      if (op.role !== 'operator') continue;
      if (op.isReal === false) continue;
    }

    if (!operatorMatchesDepartmentFilter(op, deptFilter)) continue;

    const fleetStatus = getOperatorFleetStatus(op);
    if (statusFilter !== 'ALL' && fleetStatus !== statusFilter) continue;

    const displayDepartments = getOperatorDisplayDepartments(op.reparto);

    if (cleanSearch) {
      const haystack = [
        op.nome || '',
        op.activeJobId ? decodeURIComponent(op.activeJobId) : '',
        op.activePhaseName || '',
        ...(op.reparto || []),
        ...displayDepartments,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(cleanSearch)) continue;
    }

    const anomaly =
      fleetStatus === 'RUNNING'
        ? getSessionAnomalyLevel(op.activeSessionStart, now)
        : getSessionAnomalyLevel(null, now);

    items.push({
      operator: op,
      fleetStatus,
      anomaly,
      displayDepartments,
    });
  }

  const getPriorityRank = (item: FleetOperatorItem): number => {
    if (item.fleetStatus === 'RUNNING' && item.anomaly.level === 'CRITICAL') return 0;
    if (item.fleetStatus === 'RUNNING') return 1;
    if (item.fleetStatus === 'PAUSED') return 2;
    return 3;
  };

  items.sort((a, b) => {
    const rankDiff = getPriorityRank(a) - getPriorityRank(b);
    if (rankDiff !== 0) return rankDiff;

    if (a.fleetStatus === 'RUNNING' && b.fleetStatus === 'RUNNING') {
      // Più vecchi prima = elapsedMs maggiore prima (o activeSessionStart minore prima)
      const startA = a.operator.activeSessionStart ? new Date(a.operator.activeSessionStart).getTime() : Number.MAX_SAFE_INTEGER;
      const startB = b.operator.activeSessionStart ? new Date(b.operator.activeSessionStart).getTime() : Number.MAX_SAFE_INTEGER;
      const safeA = Number.isNaN(startA) ? Number.MAX_SAFE_INTEGER : startA;
      const safeB = Number.isNaN(startB) ? Number.MAX_SAFE_INTEGER : startB;
      if (safeA !== safeB) return safeA - safeB;
    }

    return (a.operator.nome || '').localeCompare(b.operator.nome || '', 'it', { sensitivity: 'base' });
  });

  return items;
}

/**
 * Calcola i contatori di riepilogo sugli operatori (già filtrati per reparto/admin-test).
 */
export function computeFleetSummaryCounts(items: FleetOperatorItem[]): FleetSummaryCounts {
  let running = 0;
  let paused = 0;
  let inactive = 0;
  let anomalies = 0;

  for (const item of items) {
    if (item.fleetStatus === 'RUNNING') {
      running++;
      if (item.anomaly.level === 'LONG' || item.anomaly.level === 'CRITICAL') {
        anomalies++;
      }
    } else if (item.fleetStatus === 'PAUSED') {
      paused++;
    } else {
      inactive++;
    }
  }

  return {
    total: items.length,
    running,
    paused,
    inactive,
    anomalies,
  };
}

/**
 * Converte una stringa ISO UTC (o Date) nel formato locale `YYYY-MM-DDTHH:mm`
 * richiesto da `<input type="datetime-local">`, evitando lo sfasamento UTC di `.slice(0, 16)`.
 */
export function isoToLocalDateTimeInput(iso?: string | Date | null): string {
  if (!iso) return '';
  const date = iso instanceof Date ? iso : new Date(iso);
  if (isNaN(date.getTime())) return '';

  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  );
}

/**
 * Converte un valore locale `YYYY-MM-DDTHH:mm` (o `YYYY-MM-DDTHH:mm:ss`) da `<input type="datetime-local">`
 * in una stringa ISO UTC validando rigorosamente data e ora reali. Restituisce `null` se non valido.
 */
export function localDateTimeInputToIso(localStr?: string | null): string | null {
  if (!localStr || typeof localStr !== 'string') return null;
  const trimmed = localStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  const date = new Date(year, month - 1, day, hour, minute, second, 0);
  if (
    isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null;
  }

  return date.toISOString();
}

/**
 * Valida un intervallo temporale (inizio e fine) sia in formato ISO sia `YYYY-MM-DDTHH:mm`.
 */
export function validateWorkPeriodTimeRange(
  startInput: string | null | undefined,
  endInput: string | null | undefined
): { valid: boolean; error?: string; startIso?: string; endIso?: string } {
  const resolveToDate = (val: string | null | undefined): Date | null => {
    if (!val || typeof val !== 'string') return null;
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)) {
      const iso = localDateTimeInputToIso(trimmed);
      return iso ? new Date(iso) : null;
    }
    const d = new Date(trimmed);
    return isNaN(d.getTime()) ? null : d;
  };

  const startDate = resolveToDate(startInput);
  if (!startDate) {
    return { valid: false, error: 'Orario di inizio non valido.' };
  }

  const endDate = resolveToDate(endInput);
  if (!endDate) {
    return { valid: false, error: 'Orario di fine non valido.' };
  }

  if (endDate.getTime() < startDate.getTime()) {
    return { valid: false, error: "L'orario di fine non può essere precedente all'inizio." };
  }

  return {
    valid: true,
    startIso: startDate.toISOString(),
    endIso: endDate.toISOString(),
  };
}

/**
 * Calcola il valore `datetime-local` suggerito per l'azione "Chiudi a Orario":
 * - Se la sessione è iniziata un giorno precedente, precompila alle `17:30` del giorno di avvio
 *   (o 1 minuto dopo l'avvio se iniziata dopo le 17:30, mai dopo `now`).
 * - Altrimenti precompila con `now`.
 */
export function getDefaultForcedCloseLocalInput(
  activeSessionStart?: string | Date | null,
  now: Date = new Date()
): string {
  if (!activeSessionStart) {
    return isoToLocalDateTimeInput(now);
  }
  const startDate = activeSessionStart instanceof Date ? activeSessionStart : new Date(activeSessionStart);
  if (isNaN(startDate.getTime())) {
    return isoToLocalDateTimeInput(now);
  }

  if (getLocalDayKey(startDate) < getLocalDayKey(now)) {
    const suggested = new Date(
      startDate.getFullYear(),
      startDate.getMonth(),
      startDate.getDate(),
      17,
      30,
      0,
      0
    );
    if (suggested.getTime() < startDate.getTime()) {
      const fallbackSameDay = new Date(startDate.getTime() + 60 * 1000);
      const clamped = fallbackSameDay.getTime() <= now.getTime() ? fallbackSameDay : now;
      return isoToLocalDateTimeInput(clamped);
    }
    const clamped = suggested.getTime() <= now.getTime() ? suggested : now;
    return isoToLocalDateTimeInput(clamped);
  }

  return isoToLocalDateTimeInput(now);
}

