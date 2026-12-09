import { describe, expect, it } from 'vitest';
import {
  computeEasterSunday,
  getDateRangeForPreset,
  getItalianNationalHolidays,
  getNonWorkingDayReason,
  getWorkingDaysBreakdown,
  validateAndNormalizeCompanyClosures,
  type CompanyClosure,
} from './company-calendar-utils';

describe('company-calendar-utils', () => {
  it('calculates Easter Sunday and Pasquetta dynamically across years', () => {
    const easter2025 = computeEasterSunday(2025);
    expect(easter2025.getFullYear()).toBe(2025);
    expect(easter2025.getMonth()).toBe(3); // Aprile (0-based)
    expect(easter2025.getDate()).toBe(20);

    const holidays2025 = getItalianNationalHolidays(2025);
    const holidays2026 = getItalianNationalHolidays(2026);
    const holidays2027 = getItalianNationalHolidays(2027);

    expect(holidays2025).toHaveLength(11);
    expect(holidays2025.find((h) => h.date === '2025-04-21')?.label).toContain('Pasquetta');
    expect(holidays2026.find((h) => h.date === '2026-04-06')?.label).toContain('Pasquetta');
    expect(holidays2027.find((h) => h.date === '2027-03-29')?.label).toContain('Pasquetta');
  });

  it('identifies national holidays and single/multi-day company closures', () => {
    const closures: CompanyClosure[] = [
      {
        id: 'c1',
        label: 'Santo Patrono',
        startDate: '2026-05-15',
        endDate: '2026-05-15',
        type: 'EXTRA_HOLIDAY',
      },
      {
        id: 'c2',
        label: 'Chiusura Estiva',
        startDate: '2026-08-10',
        endDate: '2026-08-21',
        type: 'COMPANY_CLOSURE',
      },
    ];

    expect(getNonWorkingDayReason('2026-06-02', closures)).toEqual({
      label: 'Festa della Repubblica',
      source: 'NATIONAL',
    });
    expect(getNonWorkingDayReason('2026-05-15', closures)).toEqual({
      label: 'Santo Patrono',
      source: 'COMPANY',
    });
    expect(getNonWorkingDayReason('2026-08-12', closures)).toEqual({
      label: 'Chiusura Estiva',
      source: 'COMPANY',
    });
    expect(getNonWorkingDayReason('2026-05-14', closures)).toBeNull();
  });

  it('builds working days breakdown excluding Mon-Fri national holidays and company closures while ignoring weekends', () => {
    // Nel 2025: 25/12 è Giovedì e 26/12 è Venerdì -> 3 giorni lavorativi (22, 23, 24) + 2 esclusi
    const dec2025 = getWorkingDaysBreakdown('2025-12-22', '2025-12-28', []);
    expect(dec2025.workingDates).toEqual(['2025-12-22', '2025-12-23', '2025-12-24']);
    expect(dec2025.excludedHolidays).toEqual([
      { date: '2025-12-25', label: 'Natale', source: 'NATIONAL' },
      { date: '2025-12-26', label: 'Santo Stefano', source: 'NATIONAL' },
    ]);

    // Nel 2026: 25/12 è Venerdì, 26/12 è Sabato (ignorato come weekend)
    // Con chiusura aziendale il 24/12: 3 lavorativi (21, 22, 23) + 2 feriali esclusi (24/12, 25/12)
    const dec2026 = getWorkingDaysBreakdown('2026-12-21', '2026-12-27', [
      {
        id: 'xmas-eve',
        label: 'Vigilia Aziendale',
        startDate: '2026-12-24',
        endDate: '2026-12-24',
        type: 'COMPANY_CLOSURE',
      },
    ]);
    expect(dec2026.workingDates).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
    expect(dec2026.excludedHolidays).toEqual([
      { date: '2026-12-24', label: 'Vigilia Aziendale', source: 'COMPANY' },
      { date: '2026-12-25', label: 'Natale', source: 'NATIONAL' },
    ]);
  });

  it('computes preset date ranges deterministically', () => {
    const wed = new Date(2026, 4, 13, 12, 0, 0, 0); // Mercoledì 13 Maggio 2026
    expect(getDateRangeForPreset('WEEK_END', wed)).toEqual({
      startDate: '2026-05-13',
      endDate: '2026-05-17',
    });
    expect(getDateRangeForPreset('NEXT_7_DAYS', wed)).toEqual({
      startDate: '2026-05-13',
      endDate: '2026-05-19',
    });
    expect(getDateRangeForPreset('NEXT_15_DAYS', wed)).toEqual({
      startDate: '2026-05-13',
      endDate: '2026-05-27',
    });
    expect(getDateRangeForPreset('MONTH_END', wed)).toEqual({
      startDate: '2026-05-13',
      endDate: '2026-05-31',
    });
  });

  it('validates and normalizes company closures before saving', () => {
    const valid = validateAndNormalizeCompanyClosures([
      {
        id: 'later',
        label: 'Ponte',
        startDate: '2026-06-01',
        endDate: '',
        type: 'COMPANY_CLOSURE',
      },
      {
        id: 'earlier',
        label: 'Patrono',
        startDate: '2026-02-03',
        endDate: '2026-02-03',
        type: 'EXTRA_HOLIDAY',
      },
    ]);

    expect(valid.valid).toBe(true);
    expect(valid.closures).toHaveLength(2);
    expect(valid.closures[0].id).toBe('earlier');
    expect(valid.closures[1].endDate).toBe('2026-06-01');

    const badOrder = validateAndNormalizeCompanyClosures([
      {
        id: 'bad',
        label: 'Errore',
        startDate: '2026-08-15',
        endDate: '2026-08-10',
        type: 'COMPANY_CLOSURE',
      },
    ]);
    expect(badOrder.valid).toBe(false);
    expect(badOrder.error).toContain('non può precedere');
  });
});

