import { getISOWeek, getISOWeekYear } from 'date-fns';
import type { JobOrder } from '@/types';
import { parseRobustDate } from '@/lib/utils';
import { parseTargetWeekKey, resolveJobWeekAndYear } from '@/lib/job-week-utils';

const COMPLETED_OR_SHIPPED_STATUS_SET = new Set([
  'spedito',
  'spedita',
  'shipped',
  'completato',
  'completata',
  'completato prod',
  'completato prod.',
  'completed',
  'chiuso',
  'chiusa',
  'closed',
  'fine_produzione',
  'fine produzione',
  'fine prod.',
]);

export interface EarlyCompletionSchedulePatch {
  dataConsegnaFinale?: string;
  assignedDate?: null;
  isoWeek?: number;
  weekYear?: number;
  targetWeek?: string;
  originalDeliveryDate?: string;
  originalPlannedWeek?: string;
}

export interface EarlyCompletionScheduleResult {
  movedEarly: boolean;
  patch: EarlyCompletionSchedulePatch;
  targetDateIso?: string;
  targetDateDisplay?: string;
  targetWeekKey?: string;
  targetWeekLabel?: string;
  isoWeek?: number;
  weekYear?: number;
}

export interface RollbackSchedulePatch {
  dataConsegnaFinale?: string;
  assignedDate?: null;
  isoWeek?: number;
  weekYear?: number;
  targetWeek?: string;
  originalDeliveryDate?: null;
  originalPlannedWeek?: null;
}

export interface RollbackScheduleResult {
  restoredOriginal: boolean;
  patch: RollbackSchedulePatch;
}

export function isEarlyCompletionTargetStatus(nextStatus?: string | null): boolean {
  const normalized = String(nextStatus || '').toLowerCase().trim();
  if (!normalized) return false;
  if (COMPLETED_OR_SHIPPED_STATUS_SET.has(normalized)) return true;
  if (normalized.includes('spedit')) return true;
  return false;
}

export function formatIsoWeekKey(year: number, week: number): string {
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function formatLocalItalianDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = date.getFullYear();
  return `${day}/${month}/${year}`;
}

function getLocalDayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

/**
 * Risolve la settimana ISO attualmente pianificata per la commessa
 * delegando alla SSoT condivisa `resolveJobWeekAndYear` (FASE 123-BIS: mai fallback su `dataFinePreparazione`).
 */
function resolveJobPlannedWeekTuple(job: Partial<JobOrder>): { year: number; week: number } | null {
  return resolveJobWeekAndYear(job);
}

/**
 * FASE 114 — Helper Puro SSoT:
 * Quando una commessa pianificata nel futuro (data consegna > oggi oppure settimana pianificata > settimana ISO corrente)
 * passa a stato Spedito o Completata, la sposta automaticamente su oggi e sulla settimana ISO corrente
 * preservando originalDeliveryDate e originalPlannedWeek (senza mai sovrascrivere valori già salvati).
 *
 * Commesse puntuali (oggi / settimana corrente) o in ritardo NON vengono mai alterate.
 */
export function computeEarlyCompletionSchedulePatch(
  job: Partial<JobOrder> | null | undefined,
  nextStatus: string | null | undefined,
  now: Date = new Date()
): EarlyCompletionScheduleResult {
  if (!job || !isEarlyCompletionTargetStatus(nextStatus)) {
    return { movedEarly: false, patch: {} };
  }

  const todayStart = getLocalDayStart(now);
  const currentIsoWeek = getISOWeek(now);
  const currentIsoYear = getISOWeekYear(now);
  const currentWeekKey = formatIsoWeekKey(currentIsoYear, currentIsoWeek);

  // 1. Verifica anticipo sulla data consegna
  let isDeliveryInFuture = false;
  const rawDelivery =
    typeof job.dataConsegnaFinale === 'string' && job.dataConsegnaFinale.trim()
      ? job.dataConsegnaFinale.trim()
      : null;

  if (rawDelivery) {
    const parsedDelivery = parseRobustDate(rawDelivery);
    if (parsedDelivery && !isNaN(parsedDelivery.getTime())) {
      const deliveryDayStart = getLocalDayStart(parsedDelivery);
      isDeliveryInFuture = deliveryDayStart.getTime() > todayStart.getTime();
    }
  }

  // 2. Verifica anticipo sulla settimana pianificata
  const plannedWeekTuple = resolveJobPlannedWeekTuple(job);
  const isWeekInFuture = plannedWeekTuple
    ? plannedWeekTuple.year > currentIsoYear ||
      (plannedWeekTuple.year === currentIsoYear && plannedWeekTuple.week > currentIsoWeek)
    : false;

  if (!isDeliveryInFuture && !isWeekInFuture) {
    return { movedEarly: false, patch: {} };
  }

  const todayIso = formatLocalIsoDate(now);
  const todayDisplay = formatLocalItalianDate(now);

  // Preserva la data e settimana originali senza MAI sovrascrivere valori già salvati
  const existingOriginalDelivery =
    typeof job.originalDeliveryDate === 'string' && job.originalDeliveryDate.trim()
      ? job.originalDeliveryDate.trim()
      : null;
  const preservedOriginalDelivery = existingOriginalDelivery ?? rawDelivery ?? undefined;

  const existingOriginalWeek =
    typeof job.originalPlannedWeek === 'string' && job.originalPlannedWeek.trim()
      ? job.originalPlannedWeek.trim()
      : null;
  const currentJobWeekKey = plannedWeekTuple
    ? formatIsoWeekKey(plannedWeekTuple.year, plannedWeekTuple.week)
    : typeof job.targetWeek === 'string' && job.targetWeek.trim()
      ? job.targetWeek.trim()
      : undefined;
  const preservedOriginalWeek = existingOriginalWeek ?? currentJobWeekKey ?? undefined;

  const patch: EarlyCompletionSchedulePatch = {
    dataConsegnaFinale: todayIso,
    assignedDate: null,
    isoWeek: currentIsoWeek,
    weekYear: currentIsoYear,
    targetWeek: currentWeekKey,
    ...(preservedOriginalDelivery ? { originalDeliveryDate: preservedOriginalDelivery } : {}),
    ...(preservedOriginalWeek ? { originalPlannedWeek: preservedOriginalWeek } : {}),
  };

  return {
    movedEarly: true,
    patch,
    targetDateIso: todayIso,
    targetDateDisplay: todayDisplay,
    targetWeekKey: currentWeekKey,
    targetWeekLabel: `Sett. ${currentIsoWeek}`,
    isoWeek: currentIsoWeek,
    weekYear: currentIsoYear,
  };
}

/**
 * Converte la patch di anticipo per l'aggiornamento diretto dello stato React client (`Partial<JobOrder>`),
 * traducendo `assignedDate: null` in `assignedDate: undefined`.
 */
export function toClientJobSchedulePatch(
  patch?: EarlyCompletionSchedulePatch | RollbackSchedulePatch | null
): Partial<JobOrder> {
  if (!patch) return {};
  const result: Partial<JobOrder> = {};
  if (patch.dataConsegnaFinale !== undefined) {
    result.dataConsegnaFinale = patch.dataConsegnaFinale;
  }
  if ('assignedDate' in patch) {
    result.assignedDate = undefined;
  }
  if (patch.isoWeek !== undefined) {
    result.isoWeek = patch.isoWeek;
  }
  if (patch.weekYear !== undefined) {
    result.weekYear = patch.weekYear;
  }
  if (patch.targetWeek !== undefined) {
    result.targetWeek = patch.targetWeek;
  }
  if ('originalDeliveryDate' in patch) {
    result.originalDeliveryDate = patch.originalDeliveryDate ?? null;
  }
  if ('originalPlannedWeek' in patch) {
    result.originalPlannedWeek = patch.originalPlannedWeek ?? null;
  }
  return result;
}

/**
 * FASE 114 (Blocco 3) — Ripristino coerente su rollback da stato chiuso/spedito:
 * - Se la commessa aveva salvato `originalDeliveryDate` per uno spostamento anticipato,
 *   ripristina la data di consegna e la settimana pianificata originarie senza errori.
 * - Sui record normali o legacy privi di `originalDeliveryDate`, restituisce `{ restoredOriginal: false, patch: {} }`
 *   senza forzare alcuna modifica inattesa.
 */
export function computeRollbackSchedulePatch(
  job: Partial<JobOrder> | null | undefined
): RollbackScheduleResult {
  if (!job) return { restoredOriginal: false, patch: {} };

  const origDelivery =
    typeof job.originalDeliveryDate === 'string' && job.originalDeliveryDate.trim()
      ? job.originalDeliveryDate.trim()
      : null;

  if (!origDelivery) {
    return { restoredOriginal: false, patch: {} };
  }

  const origWeekTuple = parseTargetWeekKey(job.originalPlannedWeek);
  const parsedOrigDate = parseRobustDate(origDelivery);

  let isoWeek: number | undefined;
  let weekYear: number | undefined;
  let targetWeek: string | undefined;

  if (origWeekTuple) {
    isoWeek = origWeekTuple.week;
    weekYear = origWeekTuple.year;
    targetWeek = formatIsoWeekKey(origWeekTuple.year, origWeekTuple.week);
  } else if (parsedOrigDate && !isNaN(parsedOrigDate.getTime())) {
    isoWeek = getISOWeek(parsedOrigDate);
    weekYear = getISOWeekYear(parsedOrigDate);
    targetWeek = formatIsoWeekKey(weekYear, isoWeek);
  }

  const normalizedOrigDate =
    parsedOrigDate && !isNaN(parsedOrigDate.getTime())
      ? formatLocalIsoDate(parsedOrigDate)
      : origDelivery;

  const patch: RollbackSchedulePatch = {
    dataConsegnaFinale: normalizedOrigDate,
    assignedDate: null,
    ...(isoWeek !== undefined ? { isoWeek } : {}),
    ...(weekYear !== undefined ? { weekYear } : {}),
    ...(targetWeek !== undefined ? { targetWeek } : {}),
    originalDeliveryDate: null,
    originalPlannedWeek: null,
  };

  return {
    restoredOriginal: true,
    patch,
  };
}

