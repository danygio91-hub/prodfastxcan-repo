import { describe, it, expect } from 'vitest';
import type { JobOrder } from '@/types';
import {
  computeWeekFieldsFromDeliveryDate,
  resolveJobWeekAndYear,
} from './job-week-utils';

describe('FASE 123-BIS — job-week-utils (risoluzione settimana SSoT senza rimbalzi)', () => {
  it('caso reale 964/PF: dataConsegnaFinale 18/12/2026 (W51) con vecchio assignedDate 04/12/2026 (W49) senza override risolve in Sett. 51 / 2026', () => {
    const job964: Partial<JobOrder> = {
      id: '964-PF_2026',
      ordinePF: '964/PF',
      department: 'CG',
      status: 'IN_PRODUZIONE',
      dataConsegnaFinale: '2026-12-18',
      dataFinePreparazione: '2026-12-04',
      isoWeek: 51,
      weekYear: 2026,
      targetWeek: '2026-W51',
      assignedDate: '2026-12-04', // vecchio campo legacy senza isManualWeekOverride
    };

    expect(resolveJobWeekAndYear(job964)).toEqual({ week: 51, year: 2026 });
  });

  it('override manuale esplicito (isManualWeekOverride: true + assignedDate) prevale sulla data consegna', () => {
    const manuallyMovedJob: Partial<JobOrder> = {
      ordinePF: '964/PF',
      dataConsegnaFinale: '2026-12-18',
      dataFinePreparazione: '2026-12-04',
      isoWeek: 51,
      weekYear: 2026,
      targetWeek: '2026-W51',
      assignedDate: '2026-12-04',
      isManualWeekOverride: true,
    };

    expect(resolveJobWeekAndYear(manuallyMovedJob)).toEqual({ week: 49, year: 2026 });
  });

  it('indipendenza totale di dataFinePreparazione: senza dataConsegnaFinale restituisce null e non entra nei secchielli produttivi', () => {
    const prepOnlyJob: Partial<JobOrder> = {
      ordinePF: '965/PF',
      dataConsegnaFinale: '',
      dataFinePreparazione: '2026-12-04',
      isoWeek: null,
      weekYear: null,
      targetWeek: null,
    };

    expect(resolveJobWeekAndYear(prepOnlyJob)).toBeNull();
  });

  it('rispetta targetWeek unassigned / Non ass. anche se sono presenti altre date', () => {
    expect(
      resolveJobWeekAndYear({
        dataConsegnaFinale: '2026-12-18',
        dataFinePreparazione: '2026-12-04',
        assignedDate: '2026-12-04',
        isManualWeekOverride: true,
        targetWeek: 'unassigned',
      })
    ).toBeNull();
  });

  it('fallback su dataConsegnaFinale se mancano isoWeek/targetWeek, e ultimo fallback legacy su assignedDate solo se manca anche dataConsegnaFinale', () => {
    expect(
      resolveJobWeekAndYear({
        dataConsegnaFinale: '2026-12-18',
        dataFinePreparazione: '2026-12-04',
        assignedDate: '2026-12-04',
      })
    ).toEqual({ week: 51, year: 2026 });

    expect(
      resolveJobWeekAndYear({
        dataConsegnaFinale: '',
        assignedDate: '2026-12-04',
      })
    ).toEqual({ week: 49, year: 2026 });
  });

  it('computeWeekFieldsFromDeliveryDate calcola correttamente la settimana ISO o azzera tutto se vuota', () => {
    expect(computeWeekFieldsFromDeliveryDate('2026-12-18')).toEqual({
      isoWeek: 51,
      weekYear: 2026,
      targetWeek: '2026-W51',
    });
    expect(computeWeekFieldsFromDeliveryDate('')).toEqual({
      isoWeek: null,
      weekYear: null,
      targetWeek: null,
    });
  });
});

