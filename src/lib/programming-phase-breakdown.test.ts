import { describe, it, expect } from 'vitest';
import type { Article, JobOrder, JobPhase } from '@/types';
import {
  aggregateOpenHoursByProductionPhase,
  breakdownHasOpenProductionPhase,
  computeProductionPhaseBreakdown,
  computePhaseActualFromWorkPeriods,
  resolveArticleManualPhaseMinutes,
  resolvePhaseTargetMinutesForJob,
  summarizeDepartmentTimeQuality,
} from './programming-phase-breakdown';

function makePhase(overrides: Partial<JobPhase> = {}): JobPhase {
  return {
    id: 'ph-1',
    name: 'Taglio',
    status: 'pending',
    materialReady: true,
    workPeriods: [],
    sequence: 1,
    type: 'production',
    tracksTime: true,
    materialConsumptions: [],
    departmentCodes: ['CP'],
    ...overrides,
  };
}

function makeJob(overrides: Partial<JobOrder> = {}): JobOrder {
  return {
    id: 'job-1',
    cliente: 'CLIENTE TEST',
    qta: 60,
    department: 'CP',
    details: 'ART-100',
    ordinePF: '100/PF',
    dataConsegnaFinale: '2026-12-23',
    postazioneLavoro: 'P1',
    phases: [],
    status: 'In Produzione',
    ...overrides,
  };
}

describe('FASE 155-A: programming-phase-breakdown', () => {
  it('risolve le chiavi phase.id con fallback su phase.name e priorità MANUAL > HISTORICAL > MISSING', () => {
    const phaseById = makePhase({ id: 'ph-cut', name: 'Taglio Barra', sequence: 1 });
    const phaseByName = makePhase({ id: 'ph-bend', name: 'Piegatura', sequence: 2 });
    const phaseHist = makePhase({ id: 'ph-weld', name: 'Saldatura', sequence: 3 });
    const phaseMissing = makePhase({ id: 'ph-pack-prod', name: 'Assemblaggio', sequence: 4 });

    const article: Partial<Article> = {
      code: 'ART-100',
      phaseTimes: {
        // Esplicito su ID (vince anche sullo storico con stesso o diverso valore)
        'ph-cut': { expectedMinutesPerPiece: 2, detectedMinutesPerPiece: 0 },
        // Fallback su name (chiave ID assente)
        Piegatura: { expectedMinutesPerPiece: 1.5, detectedMinutesPerPiece: 0 },
      },
      historicalTimes: {
        averagePhaseTimes: [
          { name: 'Taglio Barra', averageMinutesPerPiece: 5 },
          { name: 'saldatura', averageMinutesPerPiece: 3 },
        ],
      } as Article['historicalTimes'],
    };

    expect(resolveArticleManualPhaseMinutes(phaseById, article.phaseTimes)).toBe(2);
    expect(resolveArticleManualPhaseMinutes(phaseByName, article.phaseTimes)).toBe(1.5);
    expect(resolvePhaseTargetMinutesForJob(phaseById, 60, article)).toBe(120);
    expect(resolvePhaseTargetMinutesForJob(phaseByName, 60, article)).toBe(90);

    const job = makeJob({
      qta: 60,
      phases: [phaseById, phaseByName, phaseHist, phaseMissing],
    });

    const result = computeProductionPhaseBreakdown(job, article);

    expect(result.totalTrackableCount).toBe(4);
    expect(result.coveredCount).toBe(3);
    expect(result.hasPartialMissing).toBe(true);
    expect(result.allMissing).toBe(false);
    expect(result.coveragePct).toBe(75);

    expect(result.phases.map((p) => ({ id: p.id, source: p.source, m: p.minutesPerPiece, h: p.targetHours }))).toEqual([
      { id: 'ph-cut', source: 'MANUAL', m: 2, h: 2 },
      { id: 'ph-bend', source: 'MANUAL', m: 1.5, h: 1.5 },
      { id: 'ph-weld', source: 'HISTORICAL', m: 3, h: 3 },
      { id: 'ph-pack-prod', source: 'MISSING', m: 0, h: 0 },
    ]);

    expect(result.manualHours).toBe(3.5);
    expect(result.historicalHours).toBe(3);
    expect(result.knownHours).toBe(6.5);
  });

  it('esclude fasi MAG (preparazione, finitura/imballo o reparto solo MAG), tracksTime=false e skipped', () => {
    const job = makeJob({
      qta: 60,
      phases: [
        makePhase({ id: 'prep-mag', name: 'Prelievo', type: 'preparation', departmentCodes: ['MAG'], sequence: 1 }),
        makePhase({ id: 'prod-1', name: 'Pressatura', type: 'production', departmentCodes: ['CP'], expectedMinutesPerPiece: 2, sequence: 2 }),
        makePhase({ id: 'prod-skip', name: 'Extra', type: 'production', status: 'skipped', expectedMinutesPerPiece: 5, sequence: 3 }),
        makePhase({ id: 'prod-notrack', name: 'Controllo Visivo', type: 'production', tracksTime: false, expectedMinutesPerPiece: 5, sequence: 4 }),
        makePhase({ id: 'pack-mag', name: 'Imballaggio', type: 'packaging', departmentCodes: ['MAG'], sequence: 5 }),
      ],
    });

    const res = computeProductionPhaseBreakdown(job, null);
    expect(res.phases.map((p) => p.id)).toEqual(['prod-1']);
    expect(res.coveredCount).toBe(1);
    expect(res.totalTrackableCount).toBe(1);
    expect(res.hasPartialMissing).toBe(false);
    expect(res.knownHours).toBe(2);
  });

  it('calcola correttamente il consuntivo reale da workPeriods (chiusi e in corso)', () => {
    const nowMs = new Date('2026-12-23T10:30:00Z').getTime();
    const actual = computePhaseActualFromWorkPeriods(
      [
        {
          start: '2026-12-23T08:00:00Z',
          end: '2026-12-23T09:15:00Z', // 75 min
          operatorId: 'op-1',
        },
        {
          start: '2026-12-23T10:00:00Z',
          end: null, // +30 min in corso
          operatorId: 'op-1',
        },
      ],
      nowMs
    );

    expect(actual.isActiveNow).toBe(true);
    expect(actual.actualMinutes).toBe(105);
    expect(actual.actualHours).toBe(1.75);

    const job = makeJob({
      qta: 60,
      phases: [
        makePhase({
          id: 'p-live',
          name: 'Montaggio',
          status: 'in-progress',
          expectedMinutesPerPiece: 2,
          workPeriods: [
            {
              start: '2026-12-23T08:00:00Z',
              end: '2026-12-23T09:30:00Z', // 90 min = 1.5h
              operatorId: 'op-1',
            },
          ],
        }),
      ],
    });

    const res = computeProductionPhaseBreakdown(job, null, null, nowMs);
    expect(res.phases[0].actualMinutes).toBe(90);
    expect(res.phases[0].actualHours).toBe(1.5);
    expect(res.phases[0].isActiveNow).toBe(false);
    expect(res.totalActualHours).toBe(1.5);
  });

  it('aggrega correttamente affidabilità tempi reparto con summarizeDepartmentTimeQuality', () => {
    // Job 1: 2/2 coperte (entrambe storiche = 4h)
    const b1 = computeProductionPhaseBreakdown(
      makeJob({
        id: 'j1',
        qta: 60,
        phases: [
          makePhase({ id: 'p1', name: 'Taglio', sequence: 1 }),
          makePhase({ id: 'p2', name: 'Montaggio', sequence: 2 }),
        ],
      }),
      {
        historicalTimes: {
          averagePhaseTimes: [
            { name: 'Taglio', averageMinutesPerPiece: 1 },
            { name: 'Montaggio', averageMinutesPerPiece: 3 },
          ],
        } as Article['historicalTimes'],
      }
    );

    // Job 2: 1/2 coperte (1 manuale = 2h, 1 mancante) -> incompleta
    const b2 = computeProductionPhaseBreakdown(
      makeJob({
        id: 'j2',
        qta: 60,
        phases: [
          makePhase({ id: 'p1', name: 'Taglio', expectedMinutesPerPiece: 2, sequence: 1 }),
          makePhase({ id: 'p3', name: 'Saldatura', sequence: 2 }),
        ],
      }),
      null
    );

    // Job 3: 0/1 coperte -> allMissing -> incompleta
    const b3 = computeProductionPhaseBreakdown(
      makeJob({
        id: 'j3',
        qta: 60,
        phases: [makePhase({ id: 'p4', name: 'Finitura Prod', sequence: 1 })],
      }),
      null
    );

    const summary = summarizeDepartmentTimeQuality([b1, b2, b3]);
    expect(summary.totalJobs).toBe(3);
    expect(summary.jobsWithCycle).toBe(3);
    expect(summary.completeJobsCount).toBe(1);
    expect(summary.incompleteJobsCount).toBe(2);
    expect(summary.totalCoveredPhases).toBe(3);
    expect(summary.totalTrackablePhases).toBe(5);
    expect(summary.avgCoveragePct).toBe(60); // 3/5
    expect(summary.historicalHours).toBe(4);
    expect(summary.manualHours).toBe(2);
    expect(summary.historicalHoursPct).toBe(67); // 4/6
    expect(summary.manualHoursPct).toBe(33); // 2/6
  });

  it('aggrega ore residue per nome fase normalizzato (case-insensitive, decrescente, conteggio mancanti) con aggregateOpenHoursByProductionPhase', () => {
    const b1 = computeProductionPhaseBreakdown(
      makeJob({
        id: 'j1',
        qta: 60,
        phases: [
          makePhase({ id: 'p1', name: 'Taglio', expectedMinutesPerPiece: 2, status: 'pending', sequence: 1 }), // 2h
          makePhase({ id: 'p2', name: 'Pressatura', expectedMinutesPerPiece: 5, status: 'pending', sequence: 2 }), // 5h
          makePhase({ id: 'p3', name: 'Saldatura', expectedMinutesPerPiece: 4, status: 'completed', sequence: 3 }), // completata -> esclusa
        ],
      }),
      null
    );

    const b2 = computeProductionPhaseBreakdown(
      makeJob({
        id: 'j2',
        qta: 60,
        phases: [
          makePhase({ id: 'p1', name: '  taglio  ', expectedMinutesPerPiece: 1.5, status: 'in-progress', sequence: 1 }), // 1.5h
          makePhase({ id: 'p2', name: 'PRESSATURA', status: 'pending', sequence: 2 }), // mancante
          makePhase({ id: 'p4', name: 'Saldatura', status: 'pending', sequence: 3 }), // mancante
        ],
      }),
      null
    );

    const loads = aggregateOpenHoursByProductionPhase([b1, b2]);
    expect(loads).toEqual([
      { phaseKey: 'pressatura', phaseName: 'Pressatura', openHours: 5, jobsCount: 2, missingTimeCount: 1 },
      { phaseKey: 'taglio', phaseName: 'Taglio', openHours: 3.5, jobsCount: 2, missingTimeCount: 0 },
      { phaseKey: 'saldatura', phaseName: 'Saldatura', openHours: 0, jobsCount: 1, missingTimeCount: 1 },
    ]);

    expect(breakdownHasOpenProductionPhase(b1, 'pressatura')).toBe(true);
    expect(breakdownHasOpenProductionPhase(b1, 'saldatura')).toBe(false); // già completed
    expect(breakdownHasOpenProductionPhase(b2, 'taglio')).toBe(true);
  });
});

