import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import type { RawMaterial, JobOrder, Article, PurchaseOrder, ManualCommitment } from "@/types";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

function extractPlainTimestampParts(val: unknown): { seconds: number; nanoseconds: number } | null {
    if (!val || typeof val !== 'object' || val instanceof Date || Array.isArray(val) || typeof (val as any).toDate === 'function') {
        return null;
    }
    const keys = Object.keys(val);
    if (keys.length === 0 || keys.length > 2) {
        return null;
    }
    const raw = val as Record<string, unknown>;
    if (
        keys.every((k) => k === '_seconds' || k === '_nanoseconds') &&
        typeof raw._seconds === 'number' &&
        Number.isFinite(raw._seconds)
    ) {
        const nano = typeof raw._nanoseconds === 'number' && Number.isFinite(raw._nanoseconds) ? raw._nanoseconds : 0;
        return { seconds: raw._seconds, nanoseconds: nano };
    }
    if (
        keys.every((k) => k === 'seconds' || k === 'nanoseconds') &&
        typeof raw.seconds === 'number' &&
        Number.isFinite(raw.seconds)
    ) {
        const nano = typeof raw.nanoseconds === 'number' && Number.isFinite(raw.nanoseconds) ? raw.nanoseconds : 0;
        return { seconds: raw.seconds, nanoseconds: nano };
    }
    return null;
}

export function convertTimestampsToDates(obj: any): any {
    if (obj === null || obj === undefined || typeof obj !== 'object') return obj;
    if (obj instanceof Date) return isNaN(obj.getTime()) ? null : obj;
    if (obj.toDate && typeof obj.toDate === 'function') {
        const d = obj.toDate();
        return d instanceof Date && !isNaN(d.getTime()) ? d : null;
    }
    const plainTs = extractPlainTimestampParts(obj);
    if (plainTs) {
        const d = new Date(plainTs.seconds * 1000 + plainTs.nanoseconds / 1_000_000);
        return isNaN(d.getTime()) ? null : d;
    }
    if (Array.isArray(obj)) return obj.map(item => convertTimestampsToDates(item));
    const newObj: { [key: string]: any } = {};
    for (const key in obj) { newObj[key] = convertTimestampsToDates(obj[key]); }
    return newObj;
}

/**
 * FASE 59: Esegue il parsing sicuro di numeri decimali gestendo sia la virgola ("10,5")
 * sia il punto ("10.5"). Restituisce un fallback sicuro (default 0) in caso di NaN.
 */
export function parseSafeDecimal(val: any, fallback: number = 0): number {
    if (val === null || val === undefined) return fallback;
    if (typeof val === 'number') return isNaN(val) ? fallback : val;
    const str = String(val).replace(',', '.').trim();
    if (!str) return fallback;
    const parsed = parseFloat(str);
    return isNaN(parsed) ? fallback : parsed;
}

/**
 * FASE 59: Converte ricorsivamente tutti i Timestamp Firestore o oggetti Date in stringhe ISO serializzabili
 * e garantisce che i numeri non siano NaN. Ideale per passare dati dai Server Components ai Client Components
 * prevenendo l'errore "An error occurred in the Server Components render".
 */
export function serializeForClient<T>(obj: T): T {
    if (obj === null || obj === undefined) return obj;
    if (typeof obj === 'number') {
        return (isNaN(obj) ? 0 : obj) as any;
    }
    if (obj instanceof Date) {
        return (isNaN(obj.getTime()) ? null : obj.toISOString()) as any;
    }
    if (typeof (obj as any).toDate === 'function') {
        const d = (obj as any).toDate();
        return (d instanceof Date && !isNaN(d.getTime()) ? d.toISOString() : null) as any;
    }
    const plainTs = extractPlainTimestampParts(obj);
    if (plainTs) {
        const d = new Date(plainTs.seconds * 1000 + plainTs.nanoseconds / 1_000_000);
        return (isNaN(d.getTime()) ? null : d.toISOString()) as any;
    }
    if (Array.isArray(obj)) {
        return obj.map(item => serializeForClient(item)) as any;
    }
    if (typeof obj === 'object') {
        const newObj: Record<string, any> = {};
        for (const key in obj) {
            if (Object.prototype.hasOwnProperty.call(obj, key)) {
                newObj[key] = serializeForClient((obj as any)[key]);
            }
        }
        return newObj as T;
    }
    return obj;
}


export function formatDisplayStock(value: number | null | undefined, unit: string): string {
  const uom = (unit || '').trim().toLowerCase();
  if (value === null || value === undefined) return uom === 'n' ? '0' : '0.00';

  const num = Number(value);
  if (Number.isNaN(num)) {
    return uom === 'n' ? '0' : '0.00';
  }

  // Normalizzazione anti-rumore IEEE 754 (es. 9.999999 -> 10, mantenendo 105.728 -> 105 per difetto)
  const cleanNum = Math.abs(num) <= 0.001 ? 0 : Number(num.toFixed(4));

  if (uom === 'n') {
    return String(cleanNum < 0 ? Math.ceil(cleanNum - 1e-9) : Math.floor(cleanNum + 1e-9));
  }

  if (uom === 'mt') {
    const absRounded = Math.floor((Math.abs(cleanNum) + 1e-9) * 20) / 20;
    return (cleanNum < 0 ? -absRounded : absRounded).toFixed(2);
  }

  const absRounded = Math.floor((Math.abs(cleanNum) + 1e-9) * 100) / 100;
  return (cleanNum < 0 ? -absRounded : absRounded).toFixed(2);
}

// calculateCommitmentQty removed - use calculateBOMRequirement from @/lib/inventory-utils

/**
 * Controlla se una commessa è pronta per la produzione.
 * Se deptDependsOnPrep è false, la commessa è considerata sempre pronta per quel reparto.
 * Altrimenti, è pronta solo se tutte le fasi di tipo 'preparation' sono completate.
 */
export function isJobReadyForProduction(job: any, deptDependsOnPrep: boolean = true): boolean {
    if (!deptDependsOnPrep) return true;
    if (!job.phases || job.phases.length === 0) return true;
    const prepPhases = job.phases.filter((p: any) => p.type === 'preparation');
    if (prepPhases.length === 0) return true;
    return prepPhases.every((p: any) => p.status === 'completed' || p.status === 'skipped');
}

function buildValidatedLocalDate(year: number, month: number, day: number): Date | null {
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const d = new Date(year, month - 1, day, 12, 0, 0);
    if (
        isNaN(d.getTime()) ||
        d.getFullYear() !== year ||
        d.getMonth() !== month - 1 ||
        d.getDate() !== day
    ) {
        return null;
    }
    return d;
}

/**
 * Utility Parser Robusto & Universale (Firebase, ISO, DD/MM/YYYY)
 */
export function parseRobustDate(dateInput: any): Date | null {
    if (dateInput === null || dateInput === undefined || dateInput === '') return null;

    // Date object
    if (dateInput instanceof Date) return isNaN(dateInput.getTime()) ? null : dateInput;

    // Firestore Timestamp (Admin or Client SDK)
    if (typeof dateInput?.toDate === 'function') {
        const d = dateInput.toDate();
        return d instanceof Date && !isNaN(d.getTime()) ? d : null;
    }

    // Firestore-like plain object (after JSON serialization: {_seconds,_nanoseconds} or {seconds,nanoseconds})
    const plainTs = extractPlainTimestampParts(dateInput);
    if (plainTs) {
        const d = new Date(plainTs.seconds * 1000 + plainTs.nanoseconds / 1_000_000);
        return isNaN(d.getTime()) ? null : d;
    }
    if (typeof dateInput === 'object') {
        if (typeof dateInput._seconds === 'number' && Number.isFinite(dateInput._seconds)) {
            const nano = typeof dateInput._nanoseconds === 'number' && Number.isFinite(dateInput._nanoseconds) ? dateInput._nanoseconds : 0;
            const d = new Date(dateInput._seconds * 1000 + nano / 1_000_000);
            return isNaN(d.getTime()) ? null : d;
        }
        if (typeof dateInput.seconds === 'number' && Number.isFinite(dateInput.seconds)) {
            const nano = typeof dateInput.nanoseconds === 'number' && Number.isFinite(dateInput.nanoseconds) ? dateInput.nanoseconds : 0;
            const d = new Date(dateInput.seconds * 1000 + nano / 1_000_000);
            return isNaN(d.getTime()) ? null : d;
        }
    }

    // String (ISO, Italian, RFC/UTC)
    if (typeof dateInput === 'string') {
        const trimmed = dateInput.trim();
        if (!trimmed) return null;
        // Pure ISO date YYYY-MM-DD -> anchor to 12:00 local to prevent timezone/DST shift
        const pureIsoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (pureIsoMatch) {
            return buildValidatedLocalDate(
                parseInt(pureIsoMatch[1], 10),
                parseInt(pureIsoMatch[2], 10),
                parseInt(pureIsoMatch[3], 10)
            );
        }
        if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
            const d = new Date(trimmed);
            return isNaN(d.getTime()) ? null : d;
        }
        const italianMatch = trimmed.match(/^(\d{1,2})[\/\.-](\d{1,2})[\/\.-](\d{2,4})$/);
        if (italianMatch) {
            let year = parseInt(italianMatch[3], 10);
            if (italianMatch[3].length === 2) {
                year = year < 70 ? 2000 + year : 1900 + year;
            } else if (italianMatch[3].length !== 4) {
                return null;
            }
            return buildValidatedLocalDate(
                year,
                parseInt(italianMatch[2], 10),
                parseInt(italianMatch[1], 10)
            );
        }
        // Supporto per formato raw a 8 cifre senza separatori (DDMMYYYY es. 20112026)
        const eightDigitsMatch = trimmed.match(/^(\d{2})(\d{2})(\d{4})$/);
        if (eightDigitsMatch) {
            return buildValidatedLocalDate(
                parseInt(eightDigitsMatch[3], 10),
                parseInt(eightDigitsMatch[2], 10),
                parseInt(eightDigitsMatch[1], 10)
            );
        }
        // Supporto per formato raw a 6 cifre senza separatori (DDMMYY es. 041226)
        const sixDigitsMatch = trimmed.match(/^(\d{2})(\d{2})(\d{2})$/);
        if (sixDigitsMatch) {
            const twoDigitYear = parseInt(sixDigitsMatch[3], 10);
            const fullYear = twoDigitYear < 70 ? 2000 + twoDigitYear : 1900 + twoDigitYear;
            return buildValidatedLocalDate(
                fullYear,
                parseInt(sixDigitsMatch[2], 10),
                parseInt(sixDigitsMatch[1], 10)
            );
        }
        const fallbackParsed = new Date(trimmed);
        return isNaN(fallbackParsed.getTime()) ? null : fallbackParsed;
    }

    // Fallback for numeric timestamp
    if (typeof dateInput === 'number' && Number.isFinite(dateInput)) {
        const d = new Date(dateInput);
        return isNaN(d.getTime()) ? null : d;
    }

    return null;
}

/**
 * Formatta una durata in millisecondi come HH:MM:SS.
 * Protetta contro NaN, Infinity e valori negativi (restituisce sempre '00:00:00').
 */
export function formatDuration(ms: number): string {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
        return '00:00:00';
    }
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

const ROME_TIMEZONE = 'Europe/Rome';

function getRomeOffsetMs(utcMs: number): number {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: ROME_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(new Date(utcMs));
    const map: Record<string, number> = {};
    for (const p of parts) {
        if (p.type !== 'literal') map[p.type] = parseInt(p.value, 10);
    }
    const romeUtc = Date.UTC(map.year, map.month - 1, map.day, map.hour === 24 ? 0 : map.hour, map.minute, map.second);
    return romeUtc - Math.floor(utcMs / 1000) * 1000;
}

export function getRomeCalendarParts(reference?: Date | string | number | null): { year: number; month: number; day: number } {
    if (typeof reference === 'string') {
        const m = reference.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (m) {
            return {
                year: parseInt(m[1], 10),
                month: parseInt(m[2], 10),
                day: parseInt(m[3], 10),
            };
        }
    }
    const refDate = (reference !== undefined && reference !== null ? parseRobustDate(reference) : null) ?? new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: ROME_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(refDate);
    const map: Record<string, number> = {};
    for (const p of parts) {
        if (p.type !== 'literal') map[p.type] = parseInt(p.value, 10);
    }
    return { year: map.year, month: map.month, day: map.day };
}

export function romeWallClockToUtcDate(
    year: number,
    month: number,
    day: number,
    hour: number = 0,
    minute: number = 0,
    second: number = 0,
    ms: number = 0
): Date {
    const targetUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
    const pass1 = targetUtc - getRomeOffsetMs(targetUtc);
    const pass2 = targetUtc - getRomeOffsetMs(pass1);
    return new Date(pass2);
}

export function getStartOfDayRome(reference?: Date | string | number | null): Date {
    const { year, month, day } = getRomeCalendarParts(reference);
    return romeWallClockToUtcDate(year, month, day, 0, 0, 0, 0);
}

export function getRomeDayBounds(reference?: Date | string | number | null): {
    start: Date;
    end: Date;
    year: number;
    month: number;
    day: number;
} {
    const { year, month, day } = getRomeCalendarParts(reference);
    const start = romeWallClockToUtcDate(year, month, day, 0, 0, 0, 0);
    const nextUtc = new Date(Date.UTC(year, month - 1, day + 1));
    const nextStart = romeWallClockToUtcDate(
        nextUtc.getUTCFullYear(),
        nextUtc.getUTCMonth() + 1,
        nextUtc.getUTCDate(),
        0,
        0,
        0,
        0
    );
    return { start, end: new Date(nextStart.getTime() - 1), year, month, day };
}

export function getRomeWeekBounds(reference?: Date | string | number | null): { start: Date; end: Date } {
    const { year, month, day } = getRomeCalendarParts(reference);
    const anchor = new Date(Date.UTC(year, month - 1, day));
    const isoDay = (anchor.getUTCDay() + 6) % 7; // Monday = 0 .. Sunday = 6
    const monUtc = new Date(Date.UTC(year, month - 1, day - isoDay));
    const nextMonUtc = new Date(Date.UTC(year, month - 1, day - isoDay + 7));
    const start = romeWallClockToUtcDate(monUtc.getUTCFullYear(), monUtc.getUTCMonth() + 1, monUtc.getUTCDate(), 0, 0, 0, 0);
    const nextWeekStart = romeWallClockToUtcDate(
        nextMonUtc.getUTCFullYear(),
        nextMonUtc.getUTCMonth() + 1,
        nextMonUtc.getUTCDate(),
        0,
        0,
        0,
        0
    );
    return { start, end: new Date(nextWeekStart.getTime() - 1) };
}

export function getRomeMonthBounds(reference?: Date | string | number | null): { start: Date; end: Date } {
    const { year, month } = getRomeCalendarParts(reference);
    const start = romeWallClockToUtcDate(year, month, 1, 0, 0, 0, 0);
    const nextMonthUtc = new Date(Date.UTC(year, month, 1));
    const nextMonthStart = romeWallClockToUtcDate(
        nextMonthUtc.getUTCFullYear(),
        nextMonthUtc.getUTCMonth() + 1,
        nextMonthUtc.getUTCDate(),
        0,
        0,
        0,
        0
    );
    return { start, end: new Date(nextMonthStart.getTime() - 1) };
}
/**
 * Normalizza qualsiasi input di data in una stringa "YYYY-MM-DD" sicura.
 * Evita slittamenti di fuso orario ancorando la data alle 12:00 locale se è un oggetto Date.
 */
export function normalizeDateStr(input: any): string | null {
    if (!input) return null;
    
    // Se è già una stringa YYYY-MM-DD valida, la ritorniamo così com'è
    if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
        return input;
    }

    const d = parseRobustDate(input);
    if (!d) return null;
    
    // Ancoraggio a mezzogiorno per evitare shift UTC quando si estrae solo la data
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    
    return `${year}-${month}-${day}`;
}

/**
 * FASE 31 & FASE 146: Estrae l'anno di competenza dalla data di emissione/creazione ordine esplicita
 * (o fallback alla data odierna di emissione `new Date().getFullYear()`).
 * Per la creazione/importazione di nuove commesse NON usare `dataConsegnaFinale` per evitare
 * collisioni a cavallo d'anno (es. ordine aperto a dicembre 2026 con consegna gennaio 2027).
 */
export function extractAnnoCompetenza(dateInput?: any, fallbackDate: Date = new Date()): number {
    if (dateInput) {
        if (dateInput instanceof Date && !isNaN(dateInput.getTime())) {
            return dateInput.getFullYear();
        }
        const parsed = parseRobustDate(dateInput);
        if (parsed && !isNaN(parsed.getTime())) {
            return parsed.getFullYear();
        }
        const d = new Date(String(dateInput));
        if (!isNaN(d.getTime())) {
            return d.getFullYear();
        }
    }
    return fallbackDate.getFullYear();
}

/**
 * FASE 31: Genera l'ID univoco composito per il documento Firestore di una commessa (es. 840-PF_2026).
 * Se l'ID fornito include già il suffisso dell'anno, non lo duplica.
 */
export function generateJobDocumentId(ordinePF: string, annoCompetenza: number): string {
    const base = (ordinePF || '').replace(/\//g, '-').trim();
    if (base.endsWith(`_${annoCompetenza}`)) {
        return base;
    }
    return `${base}_${annoCompetenza}`;
}

/**
 * FASE 42: Auto-formattazione input data in tempo reale:
 * Rimuove i caratteri non numerici, inserisce gli slash (DD/MM/YYYY) e limita a 10 caratteri.
 * Supporta anche l'incolla di formati ISO (YYYY-MM-DD -> DD/MM/YYYY).
 */
export function formatToDateInputMask(value: string): string {
    if (!value) return '';
    const trimmed = value.trim();
    // Se l'utente incolla una data ISO YYYY-MM-DD
    const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoMatch) {
        return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
    }
    const digits = value.replace(/\D/g, '').slice(0, 8);
    if (digits.length <= 2) {
        return digits;
    }
    if (digits.length <= 4) {
        return `${digits.slice(0, 2)}/${digits.slice(2)}`;
    }
    return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
}

function formatDateItalianMask(date: Date): string {
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yyyy = String(date.getFullYear());
    return `${dd}/${mm}/${yyyy}`;
}

/**
 * Step progressivo durante la digitazione attiva della data mascherata (es. 0 -> 04 -> 04/1 -> 04/12 -> 04/12/2026).
 * Restituisce `completeDate` solo a formato DD/MM/YYYY completo e valido, evitando wipe della prima cifra.
 */
export function stepDateInputMask(rawInput: string): {
    formatted: string;
    completeDate: Date | null;
} {
    const formatted = formatToDateInputMask(rawInput);
    if (formatted.length === 10) {
        const parsed = parseRobustDate(formatted);
        return {
            formatted,
            completeDate: parsed && !isNaN(parsed.getTime()) ? parsed : null,
        };
    }
    return { formatted, completeDate: null };
}

/**
 * Conferma la data su Invio o Blur (supporta sia 04/12/2026 sia 04/12/26 -> 04/12/2026).
 * Ripristina `fallbackDate` se l'input è rimasto incompleto/invalido.
 */
export function commitDateInputMask(
    rawInput: string,
    fallbackDate?: Date | null
): { formatted: string; committedDate: Date | null } {
    const formatted = formatToDateInputMask(rawInput);
    if (!formatted) {
        return { formatted: '', committedDate: null };
    }

    if (formatted.length === 10 || formatted.length === 8) {
        const parsed = parseRobustDate(formatted);
        if (parsed && !isNaN(parsed.getTime())) {
            return {
                formatted: formatDateItalianMask(parsed),
                committedDate: parsed,
            };
        }
    }

    if (fallbackDate && !isNaN(fallbackDate.getTime())) {
        return {
            formatted: formatDateItalianMask(fallbackDate),
            committedDate: fallbackDate,
        };
    }

    return { formatted: '', committedDate: null };
}

export {
  MAG_CLUSTER_DEPARTMENTS,
  SUPPORT_EXPANDED_DEPARTMENTS,
  expandOperatorDepartments,
} from './permissions-utils';

/**
 * FASE 76: Normalizza gli ID commessa (jobId, doc.id, ordinePF) in modo case-insensitive
 * ignorando la differenza tra '/' e '-', i suffissi anno '_YYYY' e i punti legacy.
 */
export function normalizeJobIdForComparison(id?: string | null): string {
    if (!id) return '';
    return String(id)
        .trim()
        .toUpperCase()
        .replace(/\//g, '-')
        .replace(/_\d{4}$/, '');
}

export function areJobIdsEquivalent(a?: string | null, b?: string | null): boolean {
    if (!a || !b) return false;
    const rawA = String(a).trim().toUpperCase().replace(/\//g, '-');
    const rawB = String(b).trim().toUpperCase().replace(/\//g, '-');
    if (rawA === rawB) return true;

    const normA = normalizeJobIdForComparison(a);
    const normB = normalizeJobIdForComparison(b);
    if (normA && normA === normB) return true;

    const legacyA = normA.replace(/[\.#$\[\]]/g, '');
    const legacyB = normB.replace(/[\.#$\[\]]/g, '');
    return Boolean(legacyA && legacyA === legacyB);
}


