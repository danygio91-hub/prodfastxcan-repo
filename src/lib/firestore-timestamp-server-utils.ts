import * as admin from 'firebase-admin';
import type { JobPhase } from '@/types';
import { parseRobustDate } from './utils';

export type PlainTimestampLike =
  | { _seconds: number; _nanoseconds?: number }
  | { seconds: number; nanoseconds?: number };

/**
 * Riconosce un oggetto plain derivato da serializzazione JSON di un Timestamp Firestore
 * (`{ _seconds, _nanoseconds }` oppure `{ seconds, nanoseconds }`).
 */
export function isPlainTimestampLikeObject(value: unknown): value is PlainTimestampLike {
  if (
    !value ||
    typeof value !== 'object' ||
    value instanceof Date ||
    value instanceof admin.firestore.Timestamp ||
    Array.isArray(value) ||
    typeof (value as any).toDate === 'function'
  ) {
    return false;
  }

  const keys = Object.keys(value);
  if (keys.length === 0 || keys.length > 2) {
    return false;
  }

  const raw = value as Record<string, unknown>;
  if (
    keys.every((k) => k === '_seconds' || k === '_nanoseconds') &&
    typeof raw._seconds === 'number' &&
    Number.isFinite(raw._seconds)
  ) {
    return raw._nanoseconds === undefined || (typeof raw._nanoseconds === 'number' && Number.isFinite(raw._nanoseconds));
  }

  if (
    keys.every((k) => k === 'seconds' || k === 'nanoseconds') &&
    typeof raw.seconds === 'number' &&
    Number.isFinite(raw.seconds)
  ) {
    return raw.nanoseconds === undefined || (typeof raw.nanoseconds === 'number' && Number.isFinite(raw.nanoseconds));
  }

  return false;
}

function buildTimestampFromSecondsAndNanos(rawSec: number, rawNano: number): admin.firestore.Timestamp | null {
  if (!Number.isFinite(rawSec)) return null;
  const safeNanoInput = Number.isFinite(rawNano) ? rawNano : 0;
  const wholeSec = Math.floor(rawSec);
  const extraNanoFromFrac = Math.round((rawSec - wholeSec) * 1_000_000_000);
  const totalNano = Math.trunc(safeNanoInput) + extraNanoFromFrac;
  const extraSecFromNano = Math.floor(totalNano / 1_000_000_000);
  const finalSec = wholeSec + extraSecFromNano;
  const finalNano = totalNano - extraSecFromNano * 1_000_000_000;
  return new admin.firestore.Timestamp(finalSec, Math.max(0, Math.min(999_999_999, finalNano)));
}

/**
 * Converte qualsiasi rappresentazione valida (admin.firestore.Timestamp, duck-typed Timestamp,
 * Date, stringa ISO/italiana, epoch number o plain object `{ _seconds, _nanoseconds }` / `{ seconds, nanoseconds }`)
 * in un vero `admin.firestore.Timestamp`, preservando esattamente secondi e nanosecondi.
 */
export function toFirestoreTimestampOrNull(value: unknown): admin.firestore.Timestamp | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (value instanceof admin.firestore.Timestamp) {
    return value;
  }

  if (typeof value === 'object' && typeof (value as any).toDate === 'function') {
    const obj = value as any;
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      return buildTimestampFromSecondsAndNanos(obj.seconds, typeof obj.nanoseconds === 'number' ? obj.nanoseconds : 0);
    }
    if (typeof obj._seconds === 'number' && Number.isFinite(obj._seconds)) {
      return buildTimestampFromSecondsAndNanos(obj._seconds, typeof obj._nanoseconds === 'number' ? obj._nanoseconds : 0);
    }
    const d = obj.toDate();
    return d instanceof Date && !isNaN(d.getTime()) ? admin.firestore.Timestamp.fromDate(d) : null;
  }

  if (isPlainTimestampLikeObject(value)) {
    const obj = value as Record<string, number | undefined>;
    const rawSec = typeof obj._seconds === 'number' ? obj._seconds : (obj.seconds as number);
    const rawNano =
      typeof obj._nanoseconds === 'number'
        ? obj._nanoseconds
        : typeof obj.nanoseconds === 'number'
          ? obj.nanoseconds
          : 0;
    return buildTimestampFromSecondsAndNanos(rawSec, rawNano);
  }

  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : admin.firestore.Timestamp.fromDate(value);
  }

  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = parseRobustDate(value);
    return parsed && !isNaN(parsed.getTime()) ? admin.firestore.Timestamp.fromDate(parsed) : null;
  }

  return null;
}

/**
 * Clona ricorsivamente oggetti/array per la scrittura su Firestore senza usare `JSON.parse(JSON.stringify(...))`:
 * - Rimuove tutte le proprietà con valore `undefined` (sicuro per Firestore update/set)
 * - Riconverte ogni `Date` e ogni plain object timestamp-like in veri `admin.firestore.Timestamp`
 * - Mantiene intatti `admin.firestore.Timestamp`, `FieldValue` e altre classi/sentinelle Firestore.
 */
export function sanitizeForFirestorePreservingTimestamps<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (value instanceof admin.firestore.Timestamp) {
    return value;
  }

  if (isPlainTimestampLikeObject(value)) {
    return (toFirestoreTimestampOrNull(value) ?? null) as unknown as T;
  }

  if (value instanceof Date) {
    return (isNaN(value.getTime()) ? null : admin.firestore.Timestamp.fromDate(value)) as unknown as T;
  }

  if (value instanceof admin.firestore.FieldValue || typeof (value as any).toDate === 'function') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined ? null : sanitizeForFirestorePreservingTimestamps(item)
    ) as unknown as T;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = sanitizeForFirestorePreservingTimestamps(v);
  }
  return out as T;
}

const PHASE_OPTIONAL_TIMESTAMP_FIELDS = ['startTime', 'endTime', 'startedAt', 'completedAt'] as const;

/**
 * Normalizza in modo sicuro l'array `phases[]` prima del salvataggio su Firestore:
 * garantisce che `workPeriods[].start`, `workPeriods[].end` (o `null`), `materialConsumptions[].timestamp`
 * ed eventuali timestamp di fase siano veri `admin.firestore.Timestamp` senza proprietà `undefined`.
 */
export function normalizePhasesForFirestore(phases: ReadonlyArray<JobPhase> | null | undefined): JobPhase[] {
  if (!Array.isArray(phases)) return [];

  return phases.map((phase) => {
    const cleanPhase = sanitizeForFirestorePreservingTimestamps(phase) as any;
    if (!cleanPhase || typeof cleanPhase !== 'object') return cleanPhase;

    if (Array.isArray(cleanPhase.workPeriods)) {
      cleanPhase.workPeriods = cleanPhase.workPeriods
        .filter((wp: any) => wp !== null && wp !== undefined)
        .map((wp: any) => {
          const startTs = toFirestoreTimestampOrNull(wp.start);
          const hasEnd = wp.end !== null && wp.end !== undefined && wp.end !== '';
          const endTs = hasEnd ? toFirestoreTimestampOrNull(wp.end) : null;
          return {
            ...wp,
            start: startTs ?? wp.start,
            end: hasEnd ? (endTs ?? wp.end) : null,
          };
        });
    }

    if (Array.isArray(cleanPhase.materialConsumptions)) {
      cleanPhase.materialConsumptions = cleanPhase.materialConsumptions.map((mc: any) => {
        if (!mc || typeof mc !== 'object') return mc;
        if (mc.timestamp === null || mc.timestamp === undefined || mc.timestamp === '') {
          return mc;
        }
        const ts = toFirestoreTimestampOrNull(mc.timestamp);
        return ts ? { ...mc, timestamp: ts } : mc;
      });
    }

    for (const field of PHASE_OPTIONAL_TIMESTAMP_FIELDS) {
      if (cleanPhase[field] !== undefined && cleanPhase[field] !== null && cleanPhase[field] !== '') {
        const ts = toFirestoreTimestampOrNull(cleanPhase[field]);
        if (ts) cleanPhase[field] = ts;
      }
    }

    return cleanPhase as JobPhase;
  });
}

