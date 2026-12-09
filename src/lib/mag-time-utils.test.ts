import { describe, it, expect } from 'vitest';
import type { Article, JobOrder, JobPhase } from '@/types';
import type { PhaseTypeConfig } from '@/lib/phase-utils';
import { computeMagAreaHours } from '@/lib/mag-time-utils';
import { computeMagDashboardSummary } from '@/lib/mag-projection-utils';

const PHASE_TYPES: PhaseTypeConfig[] = [
  { id: 'preparation', label: 'Preparazione', isExternalRouting: false, isTerminal: false, macroArea: 'PREPARAZIONE' },
  { id: 'production', label: 'Produzione', isExternalRouting: false, isTerminal: false, macroArea: 'PRODUZIONE' },
  { id: 'quality', label: 'Qualità', isExternalRouting: false, isTerminal: false, macroArea: 'QLTY_PACK' },
  { id: 'packaging', label: 'Imballaggio', isExternalRouting: false, isTerminal: true, macroArea: 'QLTY_PACK' },
];

function makePhase(overrides: Partial<JobPhase> = {}): JobPhase {
  return {
    id: 'ph-1',
    name: 'Fase',
    type: 'production',
    sequence: 1,
    status: 'pending',
    materialReady: false,
    workPeriods: [],
    materialConsumptions: [],
    departmentCodes: [],
    ...overrides,
  };
}

function makeJob(overrides: Partial<JobOrder> = {}): JobOrder {
  return {
    id: 'job-1',
    ordinePF: '964/PF',
    cliente: 'CLIENTE TEST',
    details: 'ART-001',
    postazioneLavoro: '',
    qta: 100,
    department: 'CG',
    dataConsegnaFinale: '2026-12-18',
    status: 'DA_INIZIARE',
    phases: [],
    createdAt: '2026-11-01T08:00:00Z',
    ...overrides,
  };
}

describe('mag-time-utils (FASE 126-TER)', () => {
  it('1) Tutte le fasi PREPARAZIONE coperte da storico -> HISTORICAL (Verde) con totale esatto e zero contaminazione da produzione/expectedMinutesDefault', () => {
    const job = makeJob({
      qta: 120,
      expectedMinutesDefault: 20, // include produzione: DEVE essere ignorato da MAG
      phases: [
        makePhase({ id: 'prep-1', name: 'Taglio Cavo', type: 'preparation', sequence: 1 }),
        makePhase({ id: 'prep-2', name: 'Taglio Guaina', type: 'preparation', sequence: 2, isIndependent: true }),
        makePhase({ id: 'prod-1', name: 'Cablaggio', type: 'production', sequence: 3, expectedMinutesPerPiece: 15 }),
        makePhase({ id: 'pack-1', name: 'Imballo', type: 'packaging', sequence: 4 }),
      ],
    });

    const article: Partial<Article> = {
      code: 'ART-001',
      expectedMinutesDefault: 20,
      historicalTimes: {
        averageMinutesPerPiece: 19.5,
        lastUpdate: null,
        averagePhaseTimes: [
          { name: 'Taglio Cavo', averageMinutesPerPiece: 1.5, type: 'preparation' }, // 1.5 * 120 / 60 = 3.0 h
          { name: 'Taglio Guaina', averageMinutesPerPiece: 0.5, type: 'preparation' }, // 0.5 * 120 / 60 = 1.0 h
          { name: 'Cablaggio', averageMinutesPerPiece: 17.5, type: 'production' },
        ],
      },
    };

    const res = computeMagAreaHours(job, article, 'PREPARAZIONE', PHASE_TYPES);

    expect(res.status).toBe('HISTORICAL');
    expect(res.totalHours).toBe(4.0);
    expect(res.coveredCount).toBe(2);
    expect(res.totalTrackableCount).toBe(2);
    expect(res.hasPartialMissing).toBe(false);
    expect(res.phasesBreakdown).toHaveLength(2);
    expect(res.phasesBreakdown[0]).toMatchObject({
      phaseId: 'prep-1',
      phaseName: 'Taglio Cavo',
      source: 'HISTORICAL',
      minutesPerPiece: 1.5,
      hours: 3,
      isIndependent: false,
    });
    expect(res.phasesBreakdown[1]).toMatchObject({
      phaseId: 'prep-2',
      phaseName: 'Taglio Guaina',
      source: 'HISTORICAL',
      minutesPerPiece: 0.5,
      hours: 1,
      isIndependent: true,
    });
  });

  it('2) Override manuale esplicito su una fase in article.phaseTimes diverso dallo storico -> vince manuale e stato diventa MANUAL (Azzurro)', () => {
    const job = makeJob({
      qta: 60,
      phases: [
        makePhase({ id: 'prep-1', name: 'Taglio Cavo', type: 'preparation', sequence: 1 }),
        makePhase({ id: 'prep-2', name: 'Spelatura', type: 'preparation', sequence: 2 }),
      ],
    });

    const article: Partial<Article> = {
      code: 'ART-001',
      phaseTimes: {
        'prep-1': { expectedMinutesPerPiece: 2.5, detectedMinutesPerPiece: 1.0, enabled: true },
      },
      historicalTimes: {
        averageMinutesPerPiece: 2.0,
        lastUpdate: null,
        averagePhaseTimes: [
          { name: 'Taglio Cavo', averageMinutesPerPiece: 1.0, type: 'preparation' },
          { name: 'Spelatura', averageMinutesPerPiece: 1.0, type: 'preparation' },
        ],
      },
    };

    const res = computeMagAreaHours(job, article, 'PREPARAZIONE', PHASE_TYPES);

    expect(res.status).toBe('MANUAL');
    expect(res.hasPartialMissing).toBe(false);
    expect(res.coveredCount).toBe(2);
    expect(res.totalHours).toBe(3.5); // (2.5 + 1.0) * 60 / 60 = 3.5 h
    expect(res.phasesBreakdown[0].source).toBe('MANUAL');
    expect(res.phasesBreakdown[0].minutesPerPiece).toBe(2.5);
    expect(res.phasesBreakdown[1].source).toBe('HISTORICAL');
    expect(res.phasesBreakdown[1].minutesPerPiece).toBe(1.0);
  });

  it('3) Caso misto: 2 fasi PREPARAZIONE con storico reale + 1 senza tempo (o solo isEstimated: true) -> MANUAL con hasPartialMissing: true', () => {
    const job = makeJob({
      qta: 60,
      phases: [
        makePhase({ id: 'prep-1', name: 'Taglio Cavo', type: 'preparation', sequence: 1 }),
        makePhase({ id: 'prep-2', name: 'Aggraffatura Prep', type: 'preparation', sequence: 2 }),
        makePhase({
          id: 'prep-3',
          name: 'Etichettatura Cavi',
          type: 'preparation',
          sequence: 3,
          expectedMinutesPerPiece: 3.0,
          isEstimated: true, // stima automatica: NON conta come manuale esplicito
        }),
      ],
    });

    const article: Partial<Article> = {
      code: 'ART-001',
      historicalTimes: {
        averageMinutesPerPiece: 2.5,
        lastUpdate: null,
        averagePhaseTimes: [
          { name: 'Taglio Cavo', averageMinutesPerPiece: 1.5, type: 'preparation' },
          { name: 'Aggraffatura Prep', averageMinutesPerPiece: 1.0, type: 'preparation' },
        ],
      },
    };

    const res = computeMagAreaHours(job, article, 'PREPARAZIONE', PHASE_TYPES);

    expect(res.status).toBe('MANUAL');
    expect(res.hasPartialMissing).toBe(true);
    expect(res.coveredCount).toBe(2);
    expect(res.totalTrackableCount).toBe(3);
    expect(res.totalHours).toBe(2.5); // somma delle sole 2 fasi note (1.5 + 1.0) * 60 / 60
    expect(res.phasesBreakdown[2]).toMatchObject({
      phaseId: 'prep-3',
      phaseName: 'Etichettatura Cavi',
      source: 'MISSING',
      minutesPerPiece: 0,
      hours: 0,
    });
  });

  it('4) Nessuna fase QLTY_PACK con storico o manuale (anche con job.expectedMinutesDefault = 12) -> 0.0 h MISSING (Rosso)', () => {
    const job = makeJob({
      qta: 100,
      expectedMinutesDefault: 12,
      phases: [
        makePhase({ id: 'prod-1', name: 'Cablaggio', type: 'production', sequence: 1, expectedMinutesPerPiece: 10 }),
        makePhase({ id: 'fin-1', name: 'Collaudo', type: 'quality', sequence: 2 }),
        makePhase({ id: 'fin-2', name: 'Imballaggio', type: 'packaging', sequence: 3, isEstimated: true, expectedMinutesPerPiece: 2 }),
      ],
    });

    const article: Partial<Article> = {
      code: 'ART-001',
      expectedMinutesDefault: 12,
      historicalTimes: {
        averageMinutesPerPiece: 10,
        lastUpdate: null,
        averagePhaseTimes: [
          { name: 'Cablaggio', averageMinutesPerPiece: 10, type: 'production' },
        ],
      },
    };

    const res = computeMagAreaHours(job, article, 'QLTY_PACK', PHASE_TYPES);

    expect(res.status).toBe('MISSING');
    expect(res.totalHours).toBe(0);
    expect(res.coveredCount).toBe(0);
    expect(res.totalTrackableCount).toBe(2);
    expect(res.hasPartialMissing).toBe(false);
  });

  it('5) Fase con tracksTime: false esclusa dal calcolo (non fa scattare parziale o rosso)', () => {
    const job = makeJob({
      qta: 60,
      phases: [
        makePhase({ id: 'prep-1', name: 'Taglio Cavo', type: 'preparation', sequence: 1, tracksTime: true }),
        makePhase({ id: 'prep-notime', name: 'Controllo Bolla', type: 'preparation', sequence: 2, tracksTime: false }),
      ],
    });

    const article: Partial<Article> = {
      code: 'ART-001',
      historicalTimes: {
        averageMinutesPerPiece: 2,
        lastUpdate: null,
        averagePhaseTimes: [
          { name: 'Taglio Cavo', averageMinutesPerPiece: 2, type: 'preparation' },
        ],
      },
    };

    const res = computeMagAreaHours(job, article, 'PREPARAZIONE', PHASE_TYPES);

    expect(res.status).toBe('HISTORICAL');
    expect(res.totalTrackableCount).toBe(1);
    expect(res.coveredCount).toBe(1);
    expect(res.hasPartialMissing).toBe(false);
    expect(res.totalHours).toBe(2.0);
  });

  it('6) computeMagDashboardSummary somma solo le commesse aperte di Prep/Finitura e conta quelle senza tempo', () => {
    const now = new Date('2026-12-09T10:00:00Z');
    const jOpenPrep = makeJob({
      id: 'j-prep',
      qta: 60,
      status: 'DA_INIZIARE',
      phases: [
        makePhase({ id: 'prep-1', name: 'Taglio Cavo', type: 'preparation', sequence: 1, status: 'pending' }),
        makePhase({ id: 'fin-1', name: 'Imballo', type: 'packaging', sequence: 2, status: 'pending' }),
      ],
    });
    const jReadyFinMissing = makeJob({
      id: 'j-fin',
      qta: 100,
      status: 'FINE_PRODUZIONE',
      phases: [
        makePhase({ id: 'prep-1', name: 'Taglio Cavo', type: 'preparation', sequence: 1, status: 'completed' }),
        makePhase({ id: 'fin-1', name: 'Collaudo', type: 'quality', sequence: 2, status: 'pending' }),
      ],
    });

    const articleMap = new Map<string, Partial<Article>>([
      [
        'ART-001',
        {
          code: 'ART-001',
          historicalTimes: {
            averageMinutesPerPiece: 2.0,
            lastUpdate: null,
            averagePhaseTimes: [
              { name: 'Taglio Cavo', averageMinutesPerPiece: 2.0, type: 'preparation' },
            ],
          },
        },
      ],
    ]);

    const summary = computeMagDashboardSummary(
      [jOpenPrep, jReadyFinMissing],
      [jOpenPrep, jReadyFinMissing],
      PHASE_TYPES,
      now,
      (job) => articleMap.get(job.details)
    );

    expect(summary.prepOpenHours).toBe(2.0); // solo jOpenPrep (jReadyFinMissing ha prep completata)
    expect(summary.prepMissingCount).toBe(0);
    expect(summary.finishingOpenHours).toBe(0); // nessuna fase QLTY_PACK ha tempo
    expect(summary.finishingMissingCount).toBe(2); // entrambe le commesse aperte in finitura senza tempo QLTY_PACK
  });

  it('7) Cintura MAG ore (FASE 127-BIS): fase assegnata solo a BF/CG esclusa dalle ore MAG; Isolamento misto (MAG+CP+CG+BF) incluso', () => {
    const job = makeJob({
      id: 'job-cintura',
      qta: 60,
      department: 'BF',
      phases: [
        makePhase({
          id: 'taglio-barra',
          name: 'Taglio Barra',
          type: 'production',
          sequence: 1,
          departmentCodes: ['BF', 'CG'],
          allowedMaterialTypes: ['BARRA'],
        }),
        makePhase({
          id: 'prep-bf-only',
          name: 'Taglio Cavo',
          type: 'preparation',
          sequence: 2,
          departmentCodes: ['BF', 'CG'], // assegnata solo a reparti produttivi
        }),
        makePhase({
          id: 'isolamento',
          name: 'Isolamento',
          type: 'packaging',
          sequence: 3,
          departmentCodes: ['MAG', 'CP', 'CG', 'BF'],
        }),
      ],
    });

    const article: Partial<Article> = {
      code: 'ART-001',
      historicalTimes: {
        averageMinutesPerPiece: 10,
        lastUpdate: null,
        averagePhaseTimes: [
          { name: 'Taglio Barra', averageMinutesPerPiece: 5.0, type: 'production' },
          { name: 'Taglio Cavo', averageMinutesPerPiece: 3.0, type: 'preparation' },
          { name: 'Isolamento', averageMinutesPerPiece: 2.0, type: 'packaging' },
        ],
      },
    };

    const prepRes = computeMagAreaHours(job, article, 'PREPARAZIONE', PHASE_TYPES);
    const finRes = computeMagAreaHours(job, article, 'QLTY_PACK', PHASE_TYPES);

    // Taglio Barra (production) e Prep BF/CG only NON entrano nei calcoli ore MAG
    expect(prepRes.totalTrackableCount).toBe(0);
    expect(prepRes.totalHours).toBe(0);
    expect(prepRes.status).toBe('MISSING');

    // Isolamento (MAG + CP + CG + BF) entra regolarmente nelle ore Finitura MAG (2.0 * 60 / 60 = 2.0h)
    expect(finRes.totalTrackableCount).toBe(1);
    expect(finRes.status).toBe('HISTORICAL');
    expect(finRes.totalHours).toBe(2.0);
    expect(finRes.phasesBreakdown[0].phaseName).toBe('Isolamento');
  });
});

