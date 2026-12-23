import { describe, it, expect } from 'vitest';
import type { JobOrder, JobPhase } from '@/types';
import {
  computeProductionQueueBuckets,
  matchesProductionQueueFilter,
  resolveJobCurrentOwnerStatus,
  type JobCurrentOwnerStatus,
} from './job-current-owner-status';
import { computeProductionPhaseBreakdown, type ProductionPhaseBreakdownResult } from './programming-phase-breakdown';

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
    details: 'ART-01',
    ordinePF: '100/PF',
    dataConsegnaFinale: '2026-12-23',
    postazioneLavoro: 'P1',
    phases: [],
    status: 'Pianificata',
    ...overrides,
  };
}

describe('FASE 155-B: job-current-owner-status', () => {
  it('rispetta la priorità esatta di tutti gli stati (MRP pronto + mandatoryPrepDone=false -> WAITING_PREP_MAG; fase attiva -> IN_PRODUCTION_DEPT)', () => {
    // 1. CLOSED_OR_SHIPPED vince su tutto
    const closed = resolveJobCurrentOwnerStatus({
      job: makeJob({ status: 'Spedito' }),
      mrpSummary: { state: 'RED' },
    });
    expect(closed.code).toBe('CLOSED_OR_SHIPPED');
    expect(closed.label).toBe('Spedita / Chiusa');
    expect(closed.ownerDept).toBe('NONE');

    // 2. IN_FINISHING_MAG
    const inFin = resolveJobCurrentOwnerStatus({
      job: makeJob({
        status: 'Completato Prod.',
        phases: [
          makePhase({ id: 'p1', name: 'Pressatura', type: 'production', status: 'completed', sequence: 1 }),
          makePhase({ id: 'f1', name: 'Imballaggio', type: 'packaging', departmentCodes: ['MAG'], status: 'in-progress', sequence: 2 }),
        ],
      }),
    });
    expect(inFin.code).toBe('IN_FINISHING_MAG');
    expect(inFin.label).toBe('In Finitura (MAG)');
    expect(inFin.ownerDept).toBe('MAG');

    // 3. READY_FINISHING_MAG
    const readyFin = resolveJobCurrentOwnerStatus({
      job: makeJob({
        status: 'Completato Prod.',
        phases: [
          makePhase({ id: 'p1', name: 'Pressatura', type: 'production', status: 'completed', sequence: 1 }),
          makePhase({ id: 'f1', name: 'Imballaggio', type: 'packaging', departmentCodes: ['MAG'], status: 'pending', sequence: 2 }),
        ],
      }),
    });
    expect(readyFin.code).toBe('READY_FINISHING_MAG');
    expect(readyFin.label).toBe('Pronta Finitura (MAG)');
    expect(readyFin.ownerDept).toBe('MAG');

    // 4. IN_PRODUCTION_DEPT (fase attiva anche se MRP segnala mancanti)
    const inProd = resolveJobCurrentOwnerStatus({
      job: makeJob({
        department: 'CG',
        status: 'In Produzione',
        phases: [
          makePhase({ id: 'p1', name: 'Aggraffatura', type: 'production', departmentCodes: ['CG'], status: 'in-progress', sequence: 1 }),
        ],
      }),
      mrpSummary: { state: 'RED' },
    });
    expect(inProd.code).toBe('IN_PRODUCTION_DEPT');
    expect(inProd.label).toBe('In Lavorazione (CG)');
    expect(inProd.ownerDept).toBe('CG');

    // 5. WAITING_MATERIALS (MRP mancante e nessuna fase produttiva avviata)
    const waitMat = resolveJobCurrentOwnerStatus({
      job: makeJob({
        department: 'CP',
        phases: [
          makePhase({ id: 'pr1', name: 'Prelievo', type: 'preparation', departmentCodes: ['MAG'], status: 'pending', sequence: 1 }),
          makePhase({ id: 'p1', name: 'Pressatura', type: 'production', departmentCodes: ['CP'], status: 'pending', sequence: 2 }),
        ],
      }),
      mrpSummary: { state: 'RED' },
    });
    expect(waitMat.code).toBe('WAITING_MATERIALS');
    expect(waitMat.label).toBe('Attesa Materiali (MRP)');
    expect(waitMat.ownerDept).toBe('NONE');

    // 6. IN_PREP_MAG (MRP ok + fase preparazione in corso)
    const inPrep = resolveJobCurrentOwnerStatus({
      job: makeJob({
        department: 'CP',
        phases: [
          makePhase({ id: 'pr1', name: 'Prelievo', type: 'preparation', departmentCodes: ['MAG'], status: 'in-progress', sequence: 1 }),
          makePhase({ id: 'p1', name: 'Pressatura', type: 'production', departmentCodes: ['CP'], status: 'pending', sequence: 2 }),
        ],
      }),
      mrpSummary: { state: 'GREEN' },
    });
    expect(inPrep.code).toBe('IN_PREP_MAG');
    expect(inPrep.label).toBe('In Preparazione (MAG)');
    expect(inPrep.ownerDept).toBe('MAG');

    // 7. CASO CHIAVE: MRP pronto ma mandatoryPrepDone = false -> WAITING_PREP_MAG
    const waitPrep = resolveJobCurrentOwnerStatus({
      job: makeJob({
        department: 'CP',
        phases: [
          makePhase({ id: 'pr1', name: 'Prelievo', type: 'preparation', departmentCodes: ['MAG'], status: 'pending', sequence: 1 }),
          makePhase({ id: 'p1', name: 'Pressatura', type: 'production', departmentCodes: ['CP'], status: 'pending', sequence: 2 }),
        ],
      }),
      mrpSummary: { state: 'GREEN' },
    });
    expect(waitPrep.code).toBe('WAITING_PREP_MAG');
    expect(waitPrep.label).toBe('Da Preparare (MAG)');
    expect(waitPrep.ownerDept).toBe('MAG');
    expect(waitPrep.nextAction).toContain('CP');

    // 8. READY_PRODUCTION_DEPT (preparazione completata + MRP pronto)
    const readyProd = resolveJobCurrentOwnerStatus({
      job: makeJob({
        department: 'CP',
        phases: [
          makePhase({ id: 'pr1', name: 'Prelievo', type: 'preparation', departmentCodes: ['MAG'], status: 'completed', sequence: 1 }),
          makePhase({ id: 'p1', name: 'Pressatura', type: 'production', departmentCodes: ['CP'], status: 'pending', sequence: 2 }),
        ],
      }),
      mrpSummary: { state: 'GREEN' },
    });
    expect(readyProd.code).toBe('READY_PRODUCTION_DEPT');
    expect(readyProd.label).toBe('Pronta Prod. (CP)');
    expect(readyProd.ownerDept).toBe('CP');
  });

  it('distingue correttamente lavoro eseguibile adesso vs coda futura con isExecutableNowInTab', () => {
    const waitPrep = resolveJobCurrentOwnerStatus({
      job: makeJob({
        department: 'CP',
        phases: [
          makePhase({ id: 'pr1', name: 'Prelievo', type: 'preparation', departmentCodes: ['MAG'], status: 'pending', sequence: 1 }),
          makePhase({ id: 'p1', name: 'Pressatura', type: 'production', departmentCodes: ['CP'], status: 'pending', sequence: 2 }),
          makePhase({ id: 'f1', name: 'Imballaggio', type: 'packaging', departmentCodes: ['MAG'], status: 'pending', sequence: 3 }),
        ],
      }),
      mrpSummary: { state: 'GREEN' },
    });

    // Eseguibile adesso solo in MAG -> PREP; coda futura in MAG -> FINISHING e in CP
    expect(waitPrep.isExecutableNowInTab('MAG', 'PREP')).toBe(true);
    expect(waitPrep.isExecutableNowInTab('MAG', 'FINISHING')).toBe(false);
    expect(waitPrep.isExecutableNowInTab('CP')).toBe(false);
    expect(waitPrep.isExecutableNowInTab('ALL')).toBe(false);

    const readyCp = resolveJobCurrentOwnerStatus({
      job: makeJob({
        department: 'CP',
        phases: [
          makePhase({ id: 'p1', name: 'Pressatura', type: 'production', departmentCodes: ['CP'], status: 'pending', sequence: 1 }),
        ],
      }),
      mrpSummary: { state: 'GREEN' },
    });

    expect(readyCp.isExecutableNowInTab('CP')).toBe(true);
    expect(readyCp.isExecutableNowInTab('ALL')).toBe(true);
    expect(readyCp.isExecutableNowInTab('CG')).toBe(false);
    expect(readyCp.isExecutableNowInTab('MAG', 'PREP')).toBe(false);
    expect(readyCp.isExecutableNowInTab('MAG', 'FINISHING')).toBe(false);
  });

  it('calcola esattamente i 4 secchielli in computeProductionQueueBuckets senza doppi conteggi nei primi 3', () => {
    // J1: Pronta Prod. (2h complete)
    const j1 = makeJob({
      id: 'j1',
      department: 'CP',
      qta: 60,
      phases: [makePhase({ id: 'p1', name: 'Taglio', expectedMinutesPerPiece: 2, status: 'pending' })],
    });
    // J2: In Lavorazione (3h parziali -> anche in Tempi Incompleti / 0h)
    const j2 = makeJob({
      id: 'j2',
      department: 'CP',
      qta: 60,
      phases: [
        makePhase({ id: 'p1', name: 'Taglio', expectedMinutesPerPiece: 3, status: 'in-progress', sequence: 1 }),
        makePhase({ id: 'p2', name: 'Pressatura', status: 'pending', sequence: 2 }), // mancante
      ],
    });
    // J3: Attesa MAG (1.5h complete)
    const j3 = makeJob({
      id: 'j3',
      department: 'CP',
      qta: 60,
      phases: [
        makePhase({ id: 'pr1', name: 'Prelievo', type: 'preparation', departmentCodes: ['MAG'], status: 'pending', sequence: 1 }),
        makePhase({ id: 'p1', name: 'Taglio', expectedMinutesPerPiece: 1.5, status: 'pending', sequence: 2 }),
      ],
    });
    // J4: Attesa Materiali (0h mancanti -> anche in Tempi Incompleti / 0h)
    const j4 = makeJob({
      id: 'j4',
      department: 'CP',
      qta: 60,
      phases: [makePhase({ id: 'p1', name: 'Taglio', status: 'pending' })],
    });
    // J5: Spedita (esclusa dai primi 3 secchielli)
    const j5 = makeJob({
      id: 'j5',
      department: 'CP',
      qta: 60,
      status: 'Spedito',
      phases: [makePhase({ id: 'p1', name: 'Taglio', expectedMinutesPerPiece: 4, status: 'completed' })],
    });

    const jobs = [j1, j2, j3, j4, j5];
    const ownerMap = new Map<string, JobCurrentOwnerStatus>([
      ['j1', resolveJobCurrentOwnerStatus({ job: j1, mrpSummary: { state: 'GREEN' } })],
      ['j2', resolveJobCurrentOwnerStatus({ job: j2, mrpSummary: { state: 'GREEN' } })],
      ['j3', resolveJobCurrentOwnerStatus({ job: j3, mrpSummary: { state: 'GREEN' } })],
      ['j4', resolveJobCurrentOwnerStatus({ job: j4, mrpSummary: { state: 'RED' } })],
      ['j5', resolveJobCurrentOwnerStatus({ job: j5, mrpSummary: { state: 'GREEN' } })],
    ]);
    const breakdownMap = new Map<string, ProductionPhaseBreakdownResult>(
      jobs.map((j) => [j.id, computeProductionPhaseBreakdown(j, null)])
    );

    const buckets = computeProductionQueueBuckets(jobs, ownerMap, breakdownMap);

    // Primi 3 mutuamente esclusivi (j1, j2, j3+j4; j5 esclusa)
    expect(buckets.readyProd.count).toBe(1);
    expect(buckets.readyProd.hours).toBe(2);
    expect(buckets.inProgress.count).toBe(1);
    expect(buckets.inProgress.hours).toBe(3);
    expect(buckets.waitingUpstream.count).toBe(2);
    expect(buckets.waitingUpstream.hours).toBe(1.5);

    // Nessuna sovrapposizione tra i primi 3 secchielli
    const firstThreeUnion = new Set([
      ...buckets.readyProd.jobIds,
      ...buckets.inProgress.jobIds,
      ...buckets.waitingUpstream.jobIds,
    ]);
    expect(firstThreeUnion.size).toBe(
      buckets.readyProd.count + buckets.inProgress.count + buckets.waitingUpstream.count
    );

    // 4° secchiello: Tempi Incompleti / 0h cattura j2 (parziale 3h) e j4 (0h)
    expect(buckets.incompleteTime.count).toBe(2);
    expect(buckets.incompleteTime.hours).toBe(3);
    expect(matchesProductionQueueFilter('j2', 'INCOMPLETE_TIME', buckets)).toBe(true);
    expect(matchesProductionQueueFilter('j4', 'INCOMPLETE_TIME', buckets)).toBe(true);
    expect(matchesProductionQueueFilter('j1', 'INCOMPLETE_TIME', buckets)).toBe(false);
    expect(matchesProductionQueueFilter('j1', 'READY_PROD', buckets)).toBe(true);
  });
});

