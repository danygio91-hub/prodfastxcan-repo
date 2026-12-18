import { describe, it, expect } from 'vitest';
import {
  buildPropagatedWeekPayload,
  computeDepartmentAndAggregatePreview,
  getIsoWeeksInYear,
  getRemainingIsoWeeksInYear,
} from './capacity-drawer-utils';
import { HOURS_PER_WORKER_DAY } from './capacity-utils';

describe('FASE 122 — capacity-drawer-utils (propagazione e anteprima live)', () => {
  it('calcola correttamente getRemainingIsoWeeksInYear per anni da 52 settimane (2025/2027) e 53 settimane (2026)', () => {
    expect(getIsoWeeksInYear(2025)).toBe(52);
    expect(getIsoWeeksInYear(2026)).toBe(53);
    expect(getIsoWeeksInYear(2027)).toBe(52);

    const rem2025 = getRemainingIsoWeeksInYear(50, 2025);
    expect(rem2025).toEqual([50, 51, 52]);

    const rem2026 = getRemainingIsoWeeksInYear(50, 2026);
    expect(rem2026).toEqual([50, 51, 52, 53]);

    const rem2027 = getRemainingIsoWeeksInYear(51, 2027);
    expect(rem2027).toEqual([51, 52]);
  });

  it('spostamento di 1 addetto da CP a CG aggiorna i due bilanci mantenendo invariato il totale aggregato', () => {
    const loads = { CP: 100, CG: 80, BF: 40 };

    const before = computeDepartmentAndAggregatePreview(
      [
        { dept: 'CP', config: { L: 3, M: 3, Me: 3, G: 3, V: 3, overtime: 0 } },
        { dept: 'CG', config: { L: 2, M: 2, Me: 2, G: 2, V: 2, overtime: 0 } },
        { dept: 'BF', config: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 } },
      ],
      loads,
      HOURS_PER_WORKER_DAY
    );

    // Sposta 1 addetto il Lunedì da CP (3 -> 2) a CG (2 -> 3)
    const after = computeDepartmentAndAggregatePreview(
      [
        { dept: 'CP', config: { L: 2, M: 3, Me: 3, G: 3, V: 3, overtime: 0 } },
        { dept: 'CG', config: { L: 3, M: 2, Me: 2, G: 2, V: 2, overtime: 0 } },
        { dept: 'BF', config: { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 } },
      ],
      loads,
      HOURS_PER_WORKER_DAY
    );

    const cpBefore = before.departments.find((d) => d.dept === 'CP')!;
    const cpAfter = after.departments.find((d) => d.dept === 'CP')!;
    const cgBefore = before.departments.find((d) => d.dept === 'CG')!;
    const cgAfter = after.departments.find((d) => d.dept === 'CG')!;

    expect(Number((cpBefore.dispHours - cpAfter.dispHours).toFixed(1))).toBe(HOURS_PER_WORKER_DAY);
    expect(Number((cpBefore.balanceHours - cpAfter.balanceHours).toFixed(1))).toBe(HOURS_PER_WORKER_DAY);

    expect(Number((cgAfter.dispHours - cgBefore.dispHours).toFixed(1))).toBe(HOURS_PER_WORKER_DAY);
    expect(Number((cgAfter.balanceHours - cgBefore.balanceHours).toFixed(1))).toBe(HOURS_PER_WORKER_DAY);

    // Totale aggregato aziendale invariato
    expect(after.aggregate.dispHours).toBe(before.aggregate.dispHours);
    expect(after.aggregate.openLoadHours).toBe(before.aggregate.openLoadHours);
    expect(after.aggregate.balanceHours).toBe(before.aggregate.balanceHours);
    expect(after.aggregate.saturationPct).toBe(before.aggregate.saturationPct);
  });

  it('buildPropagatedWeekPayload azzera straordinari di default (includeOvertime: false) e li preserva con includeOvertime: true', () => {
    const source = { L: 4, M: 4, Me: 3, G: 4, V: 3, overtime: 12.5 };

    expect(buildPropagatedWeekPayload(source)).toEqual({
      L: 4,
      M: 4,
      Me: 3,
      G: 4,
      V: 3,
      overtime: 0,
    });

    expect(buildPropagatedWeekPayload(source, { includeOvertime: false })).toEqual({
      L: 4,
      M: 4,
      Me: 3,
      G: 4,
      V: 3,
      overtime: 0,
    });

    expect(buildPropagatedWeekPayload(source, { includeOvertime: true })).toEqual({
      L: 4,
      M: 4,
      Me: 3,
      G: 4,
      V: 3,
      overtime: 12.5,
    });
  });
});

