import { describe, it, expect } from 'vitest';
import type { JobOrder } from '@/types';
import {
  computeEarlyCompletionSchedulePatch,
  computeRollbackSchedulePatch,
  toClientJobSchedulePatch,
} from './early-completion-utils';
import {
  computePrimaryCapacityDashboard,
  computeDynamicViewSummary,
  isJobOpenForCapacity,
} from './capacity-utils';

function makeJob(overrides: Partial<JobOrder> = {}): JobOrder {
  return {
    id: overrides.id || 'job-1',
    ordinePF: overrides.ordinePF || '500-PF',
    cliente: overrides.cliente || 'ACME',
    qta: overrides.qta ?? 10,
    department: overrides.department || 'CP',
    details: overrides.details || 'ART-001',
    dataConsegnaFinale: overrides.dataConsegnaFinale ?? '2026-12-11',
    postazioneLavoro: overrides.postazioneLavoro || 'CP',
    status: overrides.status || 'IN_PRODUZIONE',
    isoWeek: overrides.isoWeek ?? 50,
    weekYear: overrides.weekYear ?? 2026,
    targetWeek: overrides.targetWeek ?? '2026-W50',
    phases: overrides.phases || [],
    ...overrides,
  } as JobOrder;
}

describe('computeEarlyCompletionSchedulePatch (FASE 114)', () => {
  it('1. commessa con consegna 11/12/2026 (Sett. 50) marcata Spedito il 03/12/2026 (Sett. 49) viene spostata al 03/12/2026, Sett. 49 preservando originalDeliveryDate', () => {
    const job = makeJob({
      dataConsegnaFinale: '2026-12-11',
      isoWeek: 50,
      weekYear: 2026,
      targetWeek: '2026-W50',
      assignedDate: '2026-12-11',
    });
    const now = new Date(2026, 11, 3, 14, 30, 0); // 03/12/2026 (Sett. 49)

    const result = computeEarlyCompletionSchedulePatch(job, 'Spedito', now);

    expect(result.movedEarly).toBe(true);
    expect(result.targetDateIso).toBe('2026-12-03');
    expect(result.targetDateDisplay).toBe('03/12/2026');
    expect(result.targetWeekKey).toBe('2026-W49');
    expect(result.targetWeekLabel).toBe('Sett. 49');
    expect(result.patch).toEqual({
      dataConsegnaFinale: '2026-12-03',
      assignedDate: null,
      isoWeek: 49,
      weekYear: 2026,
      targetWeek: '2026-W49',
      originalDeliveryDate: '2026-12-11',
      originalPlannedWeek: '2026-W50',
    });
  });

  it('2. stessa commessa marcata Completata/completed il 03/12/2026 viene spostata al 03/12/2026, Sett. 49 e non sovrascrive un originalDeliveryDate già salvato', () => {
    const job = makeJob({
      dataConsegnaFinale: '2026-12-11',
      isoWeek: 50,
      weekYear: 2026,
      targetWeek: '2026-W50',
    });
    const now = new Date(2026, 11, 3, 10, 0, 0);

    const completedRes = computeEarlyCompletionSchedulePatch(job, 'Completato Prod.', now);
    expect(completedRes.movedEarly).toBe(true);
    expect(completedRes.patch.dataConsegnaFinale).toBe('2026-12-03');
    expect(completedRes.patch.targetWeek).toBe('2026-W49');
    expect(completedRes.patch.originalDeliveryDate).toBe('2026-12-11');

    // Se in seguito la commessa aveva già originalDeliveryDate='2026-12-18' e dataConsegnaFinale='2026-12-11',
    // originalDeliveryDate non viene MAI sovrascritta
    const alreadyPreservedJob = makeJob({
      dataConsegnaFinale: '2026-12-11',
      isoWeek: 50,
      weekYear: 2026,
      targetWeek: '2026-W50',
      originalDeliveryDate: '2026-12-18',
      originalPlannedWeek: '2026-W51',
    });
    const secondMove = computeEarlyCompletionSchedulePatch(alreadyPreservedJob, 'SPEDITA', now);
    expect(secondMove.movedEarly).toBe(true);
    expect(secondMove.patch.originalDeliveryDate).toBe('2026-12-18');
    expect(secondMove.patch.originalPlannedWeek).toBe('2026-W51');
  });

  it('3. commessa in ritardo (25/11/2026, Sett. 48) marcata Spedito il 03/12/2026 non viene alterata (movedEarly === false)', () => {
    const lateJob = makeJob({
      dataConsegnaFinale: '2026-11-25',
      isoWeek: 48,
      weekYear: 2026,
      targetWeek: '2026-W48',
    });
    const now = new Date(2026, 11, 3, 16, 0, 0);

    const result = computeEarlyCompletionSchedulePatch(lateJob, 'Spedito', now);

    expect(result.movedEarly).toBe(false);
    expect(result.patch).toEqual({});
  });

  it('4. commessa della stessa settimana con consegna oggi (03/12/2026, Sett. 49) non viene modificata (movedEarly === false)', () => {
    const todayJob = makeJob({
      dataConsegnaFinale: '2026-12-03',
      isoWeek: 49,
      weekYear: 2026,
      targetWeek: '2026-W49',
    });
    const now = new Date(2026, 11, 3, 11, 15, 0);

    const result = computeEarlyCompletionSchedulePatch(todayJob, 'Spedito', now);

    expect(result.movedEarly).toBe(false);
    expect(result.patch).toEqual({});
  });

  it('5. commessa a cavallo d anno (08/01/2027, Sett. 1/2027) spedita il 22/12/2026 (Sett. 52/2026) viene spostata al 22/12/2026, Sett. 52/2026', () => {
    const nextYearJob = makeJob({
      dataConsegnaFinale: '2027-01-08',
      isoWeek: 1,
      weekYear: 2027,
      targetWeek: '2027-W01',
    });
    const now = new Date(2026, 11, 22, 9, 0, 0); // 22/12/2026 -> ISO Week 52 / 2026

    const result = computeEarlyCompletionSchedulePatch(nextYearJob, 'SPEDITA', now);

    expect(result.movedEarly).toBe(true);
    expect(result.targetDateIso).toBe('2026-12-22');
    expect(result.targetDateDisplay).toBe('22/12/2026');
    expect(result.targetWeekKey).toBe('2026-W52');
    expect(result.isoWeek).toBe(52);
    expect(result.weekYear).toBe(2026);
    expect(result.patch.originalDeliveryDate).toBe('2027-01-08');
    expect(result.patch.originalPlannedWeek).toBe('2027-W01');
  });

  it('6. ripristino/rollback mantiene coerenza su record con originalDeliveryDate e non tocca record legacy', () => {
    const movedJob = makeJob({
      status: 'SPEDITA',
      dataConsegnaFinale: '2026-12-03',
      isoWeek: 49,
      weekYear: 2026,
      targetWeek: '2026-W49',
      originalDeliveryDate: '2026-12-11',
      originalPlannedWeek: '2026-W50',
    });

    const rollbackMoved = computeRollbackSchedulePatch(movedJob);
    expect(rollbackMoved.restoredOriginal).toBe(true);
    expect(rollbackMoved.patch).toEqual({
      dataConsegnaFinale: '2026-12-11',
      assignedDate: null,
      isoWeek: 50,
      weekYear: 2026,
      targetWeek: '2026-W50',
      originalDeliveryDate: null,
      originalPlannedWeek: null,
    });

    const legacyJob = makeJob({
      status: 'SPEDITA',
      dataConsegnaFinale: '2026-11-25',
      isoWeek: 48,
      weekYear: 2026,
      targetWeek: '2026-W48',
    });
    const rollbackLegacy = computeRollbackSchedulePatch(legacyJob);
    expect(rollbackLegacy.restoredOriginal).toBe(false);
    expect(rollbackLegacy.patch).toEqual({});

    // Stati non conclusivi non scatenano mai lo spostamento anticipato
    expect(computeEarlyCompletionSchedulePatch(movedJob, 'In Produzione').movedEarly).toBe(false);
    expect(computeEarlyCompletionSchedulePatch(movedJob, 'Pianificata').movedEarly).toBe(false);
  });

  it('7. commessa spostata in anticipo in Sett. 49 con stato SPEDITA NON incrementa Carico Aperto ma incrementa le ore Chiuse della settimana corrente', () => {
    const now = new Date(2026, 11, 3, 12, 0, 0); // Giovedì 03/12/2026, Sett. 49
    const openCurrentJob = makeJob({
      id: 'open-w49',
      status: 'IN_PRODUZIONE',
      dataConsegnaFinale: '2026-12-04',
      isoWeek: 49,
      weekYear: 2026,
      targetWeek: '2026-W49',
      orePreviste: 10,
    });
    const futureJobBeforeShip = makeJob({
      id: 'early-w50',
      status: 'IN_PRODUZIONE',
      dataConsegnaFinale: '2026-12-11',
      isoWeek: 50,
      weekYear: 2026,
      targetWeek: '2026-W50',
      orePreviste: 6,
    });

    const earlyRes = computeEarlyCompletionSchedulePatch(futureJobBeforeShip, 'SPEDITA', now);
    expect(earlyRes.movedEarly).toBe(true);

    const shippedEarlyJob: JobOrder = {
      ...futureJobBeforeShip,
      status: 'SPEDITA',
      forcedCompletion: true,
      overallEndTime: now.toISOString(),
      ...toClientJobSchedulePatch(earlyRes.patch),
    };

    expect(isJobOpenForCapacity(shippedEarlyJob)).toBe(false);

    const allJobs = [openCurrentJob, shippedEarlyJob];
    const capacity = computePrimaryCapacityDashboard({
      allJobs,
      selectedDept: 'CP',
      selectedYear: 2026,
      selectedWeekNumber: 49,
      showAllWeeks: false,
      capacitiesByBucket: {
        CP_2026_W49: { L: 2, M: 2, Me: 2, G: 2, V: 2, overtime: 0 },
      },
      getJobHours: (j) => Number(j.orePreviste) || 0,
      getJobWeek: (j) =>
        j.isoWeek && j.weekYear ? { week: j.isoWeek, year: j.weekYear } : null,
      referenceDate: now,
    });

    // Carico Aperto di Sett. 49 resta SOLO 10h (openCurrentJob); le 6h della commessa spedita in anticipo contribuiscono 0h!
    expect(capacity.openJobsCount).toBe(1);
    expect(capacity.openLoadedHours).toBe(10);

    // Specchietto dinamico di Sett. 49 contabilizza correttamente le 6h tra le ore Chiuse
    const week49VisibleJobs = allJobs.filter((j) => j.isoWeek === 49 && j.weekYear === 2026);
    const summary = computeDynamicViewSummary({
      visibleJobs: week49VisibleJobs,
      selectedJobs: [],
      getJobHours: (j) => Number(j.orePreviste) || 0,
    });

    expect(summary.visibleOpenCount).toBe(1);
    expect(summary.visibleOpenHours).toBe(10);
    expect(summary.visibleClosedCount).toBe(1);
    expect(summary.visibleClosedHours).toBe(6);
    expect(summary.visibleTotalHours).toBe(16);
  });
});

