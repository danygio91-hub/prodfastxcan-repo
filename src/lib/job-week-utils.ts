import { getISOWeek, getISOWeekYear } from 'date-fns';
import type { JobOrder } from '@/types';
import { parseRobustDate } from '@/lib/utils';

export interface ResolvedJobWeek {
  week: number;
  year: number;
}

const UNASSIGNED_WEEK_MARKERS = new Set(['unassigned', 'non ass.', 'none']);

export function parseTargetWeekKey(weekKey?: string | null): ResolvedJobWeek | null {
  if (!weekKey || typeof weekKey !== 'string') return null;
  const trimmed = weekKey.trim();
  if (!trimmed || UNASSIGNED_WEEK_MARKERS.has(trimmed.toLowerCase())) {
    return null;
  }
  const match = trimmed.match(/^(\d{4})-W(\d{1,2})$/i);
  if (!match) return null;
  const year = parseInt(match[1], 10);
  const week = parseInt(match[2], 10);
  if (!Number.isFinite(year) || !Number.isFinite(week) || week < 1 || week > 53) {
    return null;
  }
  return { week, year };
}

/**
 * FASE 123-BIS — SSoT Unica per la risoluzione di Settimana ISO e Anno nei reparti produttivi
 * (`TUTTI`, `CP`, `CG`, `BF`), condivisa tra `ProgrammazioneClientPage` e `early-completion-utils`.
 *
 * Regola di business:
 * - `dataFinePreparazione` (Magazzino) NON entra MAI nel calcolo del secchiello produttivo.
 * - Priorità deterministica:
 *   1. `targetWeek` esplicitamente disassegnato (`'unassigned' | 'Non ass.' | 'none'`) -> `null`
 *   2. Override manuale esplicito da dropdown Settimana: `isManualWeekOverride === true` + `assignedDate` valido
 *   3. `isoWeek` + `weekYear` validi (guarisce automaticamente anche record storici come 964/PF con vecchio `assignedDate`)
 *   4. `targetWeek` (`YYYY-Www`) valido
 *   5. `dataConsegnaFinale` valido
 *   6. Ultimo fallback legacy (solo se mancano `isoWeek`, `targetWeek` e `dataConsegnaFinale`): `assignedDate`
 *   7. Altrimenti `null`.
 */
export function resolveJobWeekAndYear(
  job: Partial<JobOrder> | null | undefined
): ResolvedJobWeek | null {
  if (!job) return null;

  // 1. Disassegnazione esplicita manuale
  if (
    typeof job.targetWeek === 'string' &&
    UNASSIGNED_WEEK_MARKERS.has(job.targetWeek.trim().toLowerCase())
  ) {
    return null;
  }

  // 2. Override manuale esplicito dal dropdown Settimana
  if (
    job.isManualWeekOverride === true &&
    typeof job.assignedDate === 'string' &&
    job.assignedDate.trim()
  ) {
    const dAssigned = parseRobustDate(job.assignedDate);
    if (dAssigned && !isNaN(dAssigned.getTime())) {
      return {
        week: getISOWeek(dAssigned),
        year: getISOWeekYear(dAssigned),
      };
    }
  }

  // 3. Campi isoWeek e weekYear espliciti
  if (
    typeof job.isoWeek === 'number' &&
    typeof job.weekYear === 'number' &&
    job.isoWeek >= 1 &&
    job.isoWeek <= 53 &&
    job.weekYear > 0
  ) {
    return {
      week: job.isoWeek,
      year: job.weekYear,
    };
  }

  // 4. TargetWeek esplicito (formato YYYY-Www)
  const fromTarget = parseTargetWeekKey(job.targetWeek);
  if (fromTarget) {
    return fromTarget;
  }

  // 5. Data Consegna Finale (Cliente) — MAI dataFinePreparazione
  if (typeof job.dataConsegnaFinale === 'string' && job.dataConsegnaFinale.trim()) {
    const dDelivery = parseRobustDate(job.dataConsegnaFinale);
    if (dDelivery && !isNaN(dDelivery.getTime())) {
      return {
        week: getISOWeek(dDelivery),
        year: getISOWeekYear(dDelivery),
      };
    }
  }

  // 6. Ultimo fallback legacy: solo se mancano sia isoWeek/targetWeek sia dataConsegnaFinale
  if (typeof job.assignedDate === 'string' && job.assignedDate.trim()) {
    const dLegacy = parseRobustDate(job.assignedDate);
    if (dLegacy && !isNaN(dLegacy.getTime())) {
      return {
        week: getISOWeek(dLegacy),
        year: getISOWeekYear(dLegacy),
      };
    }
  }

  return null;
}

/**
 * Calcola in modo puro `isoWeek`, `weekYear` e `targetWeek` a partire da una data consegna finale.
 * Se la data è vuota o non valida restituisce tutti `null`.
 */
export function computeWeekFieldsFromDeliveryDate(rawDate?: string | null): {
  isoWeek: number | null;
  weekYear: number | null;
  targetWeek: string | null;
} {
  const val = (rawDate || '').trim();
  if (!val) {
    return { isoWeek: null, weekYear: null, targetWeek: null };
  }
  const d = parseRobustDate(val) || new Date(val);
  if (!d || isNaN(d.getTime())) {
    return { isoWeek: null, weekYear: null, targetWeek: null };
  }
  const isoWeek = getISOWeek(d);
  const weekYear = getISOWeekYear(d);
  const targetWeek = `${weekYear}-W${String(isoWeek).padStart(2, '0')}`;
  return { isoWeek, weekYear, targetWeek };
}

