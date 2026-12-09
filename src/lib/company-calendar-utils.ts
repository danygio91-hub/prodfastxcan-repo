import { addDays, addMonths, endOfISOWeek, format, startOfISOWeek } from 'date-fns';

export type CompanyClosureType = 'COMPANY_CLOSURE' | 'EXTRA_HOLIDAY';

export interface CompanyClosure {
  id: string;
  label: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  type: CompanyClosureType;
  isSimulated?: boolean;
}

export interface ItalianHolidayItem {
  date: string; // YYYY-MM-DD
  label: string;
}

export interface NonWorkingDayReason {
  label: string;
  source: 'NATIONAL' | 'COMPANY';
  isSimulated?: boolean;
}

export interface ExcludedHolidayEntry {
  date: string;
  label: string;
  source: 'NATIONAL' | 'COMPANY';
  isSimulated?: boolean;
}

export interface WorkingDaysBreakdown {
  workingDates: string[];
  excludedHolidays: ExcludedHolidayEntry[];
}

export type DateRangePresetKey = 'WEEK_END' | 'NEXT_7_DAYS' | 'NEXT_15_DAYS' | 'MONTH_END';

const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_ENUMERATED_DAYS = 3660;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function parseLocalIsoDate(dateStr?: string | null): Date | null {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  const match = ISO_DATE_REGEX.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(year, month - 1, day, 12, 0, 0, 0);

  if (
    Number.isNaN(d.getTime()) ||
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }

  return d;
}

export function isValidIsoDateString(dateStr?: string | null): boolean {
  return parseLocalIsoDate(dateStr) !== null;
}

/**
 * Calcola dinamicamente la domenica di Pasqua secondo l'algoritmo gregoriano (Meeus/Jones/Butcher).
 */
export function computeEasterSunday(year: number): Date {
  const safeYear = Math.floor(Number(year) || new Date().getFullYear());
  const a = safeYear % 19;
  const b = Math.floor(safeYear / 100);
  const c = safeYear % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3 = Marzo, 4 = Aprile
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(safeYear, month - 1, day, 12, 0, 0, 0);
}

/**
 * Restituisce tutte le festività nazionali italiane dell'anno solare richiesto (YYYY-MM-DD + nome),
 * inclusa Pasquetta (Lunedì dell'Angelo) calcolata dinamicamente.
 */
export function getItalianNationalHolidays(year: number): ItalianHolidayItem[] {
  const safeYear = Math.floor(Number(year) || new Date().getFullYear());
  const easterSunday = computeEasterSunday(safeYear);
  const pasquettaDate = formatLocalIsoDate(addDays(easterSunday, 1));

  const holidays: ItalianHolidayItem[] = [
    { date: `${safeYear}-01-01`, label: 'Capodanno' },
    { date: `${safeYear}-01-06`, label: 'Epifania' },
    { date: pasquettaDate, label: "Pasquetta (Lunedì dell'Angelo)" },
    { date: `${safeYear}-04-25`, label: 'Festa della Liberazione' },
    { date: `${safeYear}-05-01`, label: 'Festa dei Lavoratori' },
    { date: `${safeYear}-06-02`, label: 'Festa della Repubblica' },
    { date: `${safeYear}-08-15`, label: 'Ferragosto' },
    { date: `${safeYear}-11-01`, label: 'Tutti i Santi' },
    { date: `${safeYear}-12-08`, label: 'Immacolata Concezione' },
    { date: `${safeYear}-12-25`, label: 'Natale' },
    { date: `${safeYear}-12-26`, label: 'Santo Stefano' },
  ];

  return holidays.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Restituisce il motivo per cui una specifica data (YYYY-MM-DD) è non lavorativa per festività
 * nazionali italiane o chiusure aziendali configurate, oppure `null`.
 */
export function getNonWorkingDayReason(
  dateStr: string,
  closures: ReadonlyArray<CompanyClosure> = []
): NonWorkingDayReason | null {
  const parsed = parseLocalIsoDate(dateStr);
  if (!parsed) return null;
  const cleanDate = formatLocalIsoDate(parsed);

  // 1. Chiusure aziendali ufficiali (!isSimulated)
  for (const closure of closures || []) {
    if (!closure || closure.isSimulated) continue;
    const start = (closure.startDate || '').trim();
    const end = (closure.endDate || closure.startDate || '').trim();
    if (!isValidIsoDateString(start) || !isValidIsoDateString(end)) continue;
    if (cleanDate >= start && cleanDate <= end) {
      return {
        label: String(closure.label || 'Chiusura Aziendale').trim() || 'Chiusura Aziendale',
        source: 'COMPANY',
      };
    }
  }

  // 2. Festività nazionali italiane dell'anno
  const holidays = getItalianNationalHolidays(parsed.getFullYear());
  const matchedHoliday = holidays.find((h) => h.date === cleanDate);
  if (matchedHoliday) {
    return {
      label: matchedHoliday.label,
      source: 'NATIONAL',
    };
  }

  // 3. Chiusure ipotetiche What-If (isSimulated === true)
  for (const closure of closures || []) {
    if (!closure || !closure.isSimulated) continue;
    const start = (closure.startDate || '').trim();
    const end = (closure.endDate || closure.startDate || '').trim();
    if (!isValidIsoDateString(start) || !isValidIsoDateString(end)) continue;
    if (cleanDate >= start && cleanDate <= end) {
      return {
        label: String(closure.label || 'Chiusura Ipotetica').trim() || 'Chiusura Ipotetica',
        source: 'COMPANY',
        isSimulated: true,
      };
    }
  }

  return null;
}

export type IsoWeekdaySlotKey = 'L' | 'M' | 'Me' | 'G' | 'V';

export interface IsoWeekWeekdaySlot {
  dayKey: IsoWeekdaySlotKey;
  isoDate: string;
  nonWorkingReason: NonWorkingDayReason | null;
}

const ISO_WEEKDAY_KEYS: readonly IsoWeekdaySlotKey[] = ['L', 'M', 'Me', 'G', 'V'];

/**
 * Restituisce i 5 slot feriali Lun–Ven di una settimana ISO `(year, week)`
 * con data YYYY-MM-DD esatta ed eventuale motivazione festività/chiusura.
 */
export function getIsoWeekWeekdaySlots(
  year: number,
  week: number,
  closures: ReadonlyArray<CompanyClosure> = []
): IsoWeekWeekdaySlot[] {
  const safeYear = Math.floor(Number(year) || new Date().getFullYear());
  const safeWeek = Math.max(1, Math.floor(Number(week) || 1));
  // Per definizione ISO-8601 il 4 gennaio appartiene sempre alla settimana ISO 1
  const jan4 = new Date(safeYear, 0, 4, 12, 0, 0, 0);
  const week1Monday = startOfISOWeek(jan4);
  const targetMonday = addDays(week1Monday, (safeWeek - 1) * 7);

  return ISO_WEEKDAY_KEYS.map((dayKey, idx) => {
    const isoDate = formatLocalIsoDate(addDays(targetMonday, idx));
    return {
      dayKey,
      isoDate,
      nonWorkingReason: getNonWorkingDayReason(isoDate, closures),
    };
  });
}

/**
 * Forza a `0` i giorni Lun–Ven che cadono in una festività nazionale o chiusura aziendale,
 * lasciando intatti gli altri giorni della settimana e gli straordinari.
 */
export function applyCalendarClosuresToWeekConfig<
  T extends Record<IsoWeekdaySlotKey, number>,
>(
  config: T,
  year: number,
  week: number,
  closures: ReadonlyArray<CompanyClosure> = []
): { config: T; changed: boolean; zeroedDays: IsoWeekdaySlotKey[] } {
  const slots = getIsoWeekWeekdaySlots(year, week, closures);
  const next = { ...config };
  const zeroedDays: IsoWeekdaySlotKey[] = [];
  let changed = false;

  for (const slot of slots) {
    if (slot.nonWorkingReason !== null) {
      zeroedDays.push(slot.dayKey);
      if (Number(next[slot.dayKey]) !== 0) {
        (next as Record<string, number>)[slot.dayKey] = 0;
        changed = true;
      }
    }
  }

  return { config: next, changed, zeroedDays };
}

export function enumerateIsoDates(startDate: string, endDate: string): string[] {
  const start = parseLocalIsoDate(startDate);
  const end = parseLocalIsoDate(endDate);
  if (!start || !end) return [];
  if (start.getTime() > end.getTime()) return [];

  const dates: string[] = [];
  let cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 12, 0, 0, 0);
  const endTime = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 12, 0, 0, 0).getTime();

  while (cursor.getTime() <= endTime && dates.length < MAX_ENUMERATED_DAYS) {
    dates.push(formatLocalIsoDate(cursor));
    cursor = addDays(cursor, 1);
  }

  return dates;
}

/**
 * Itera tutte le date da `startDate` a `endDate`, ignora Sabato/Domenica e restituisce:
 * - `workingDates`: giorni feriali Lun–Ven realmente lavorativi
 * - `excludedHolidays`: giorni feriali Lun–Ven esclusi perché festivi nazionali o chiusure aziendali
 */
export function getWorkingDaysBreakdown(
  startDate: string,
  endDate: string,
  closures: ReadonlyArray<CompanyClosure> = []
): WorkingDaysBreakdown {
  const allDates = enumerateIsoDates(startDate, endDate);
  const workingDates: string[] = [];
  const excludedHolidays: ExcludedHolidayEntry[] = [];

  for (const dateStr of allDates) {
    const parsed = parseLocalIsoDate(dateStr);
    if (!parsed) continue;
    const jsDay = parsed.getDay();
    if (jsDay === 0 || jsDay === 6) {
      // Sabato e Domenica ignorati
      continue;
    }

    const reason = getNonWorkingDayReason(dateStr, closures);
    if (reason) {
      excludedHolidays.push({
        date: dateStr,
        label: reason.label,
        source: reason.source,
        ...(reason.isSimulated ? { isSimulated: true } : {}),
      });
    } else {
      workingDates.push(dateStr);
    }
  }

  return {
    workingDates,
    excludedHolidays,
  };
}

/**
 * Calcola le date `startDate` / `endDate` (YYYY-MM-DD) per i preset rapidi del simulatore.
 */
export function getDateRangeForPreset(
  preset: DateRangePresetKey,
  referenceDate: Date = new Date()
): { startDate: string; endDate: string } {
  const today = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
    12,
    0,
    0,
    0
  );
  const startDate = formatLocalIsoDate(today);

  if (preset === 'WEEK_END') {
    const endWeek = endOfISOWeek(today);
    return { startDate, endDate: formatLocalIsoDate(endWeek) };
  }

  if (preset === 'NEXT_7_DAYS') {
    return { startDate, endDate: formatLocalIsoDate(addDays(today, 6)) };
  }

  if (preset === 'NEXT_15_DAYS') {
    return { startDate, endDate: formatLocalIsoDate(addDays(today, 14)) };
  }

  // MONTH_END
  const nextMonthFirst = new Date(today.getFullYear(), today.getMonth() + 1, 1, 12, 0, 0, 0);
  const monthEnd = addDays(nextMonthFirst, -1);
  return { startDate, endDate: formatLocalIsoDate(monthEnd) };
}

/**
 * Valida e normalizza l'elenco delle chiusure aziendali prima del salvataggio su Firestore.
 */
export function validateAndNormalizeCompanyClosures(
  rawClosures: unknown
): { valid: boolean; closures: CompanyClosure[]; error?: string } {
  if (!Array.isArray(rawClosures)) {
    return { valid: false, closures: [], error: 'Elenco chiusure non valido.' };
  }

  const normalized: CompanyClosure[] = [];
  for (let idx = 0; idx < rawClosures.length; idx++) {
    const item = rawClosures[idx] as Partial<CompanyClosure> | null | undefined;
    const label = String(item?.label ?? '').trim();
    if (!label) {
      return {
        valid: false,
        closures: [],
        error: `La chiusura #${idx + 1} richiede una descrizione valida.`,
      };
    }

    const startDate = String(item?.startDate ?? '').trim();
    const endDate = String(item?.endDate || item?.startDate || '').trim();

    if (!isValidIsoDateString(startDate) || !isValidIsoDateString(endDate)) {
      return {
        valid: false,
        closures: [],
        error: `Date non valide su "${label}" (formato richiesto YYYY-MM-DD).`,
      };
    }

    if (endDate < startDate) {
      return {
        valid: false,
        closures: [],
        error: `Su "${label}" la data fine (${endDate}) non può precedere la data inizio (${startDate}).`,
      };
    }

    const type: CompanyClosureType =
      item?.type === 'EXTRA_HOLIDAY' ? 'EXTRA_HOLIDAY' : 'COMPANY_CLOSURE';
    const id =
      String(item?.id ?? '').trim() || `closure-${startDate}-${idx + 1}`;

    normalized.push({
      id,
      label,
      startDate,
      endDate,
      type,
    });
  }

  normalized.sort((a, b) => a.startDate.localeCompare(b.startDate));
  return { valid: true, closures: normalized };
}

export function getIsoWeekDateBounds(dateInWeek: Date): {
  weekStartStr: string;
  weekEndStr: string;
} {
  const mon = startOfISOWeek(dateInWeek);
  const fri = addDays(mon, 4);
  return {
    weekStartStr: formatLocalIsoDate(mon),
    weekEndStr: formatLocalIsoDate(fri),
  };
}

