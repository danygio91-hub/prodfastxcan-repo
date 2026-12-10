import { describe, expect, it } from 'vitest';
import type { JobOrder } from '@/types';
import {
  DEFAULT_JOB_MUTATION_SHIELD_TTL_MS,
  applyLocalJobPatch,
  computePlannedAndStartedCounts,
  createPendingJobMutationEntry,
  isAlreadyInProductionErrorMessage,
  mergeIncomingJobsWithPendingMutations,
  parseJobUpdatedAtMs,
  shouldAcceptAsyncFetch,
  type PendingJobMutationEntry,
} from './jobs-state-sync-utils';

function makeJob(overrides: Partial<JobOrder> = {}): JobOrder {
  return {
    id: '969_PF_1_2026',
    ordinePF: '969/PF.1',
    cliente: 'Cliente Test',
    details: 'ART-001',
    qta: 100,
    department: 'CP',
    dataConsegnaFinale: '2027-01-11',
    dataFinePreparazione: '2027-01-05',
    status: 'IN_PIANIFICAZIONE',
    phases: [{ id: 'p1', name: 'Taglio', type: 'production', sequence: 1, status: 'pending' }],
    updatedAt: '2026-12-10T09:00:00.000Z',
    ...overrides,
  } as JobOrder;
}

describe('FASE 135: jobs-state-sync-utils', () => {
  it('scarta risposte fetch asincrone arrivate fuori ordine (shouldAcceptAsyncFetch)', () => {
    const latestIssuedSeq = 5;
    expect(shouldAcceptAsyncFetch(5, latestIssuedSeq)).toBe(true);
    expect(shouldAcceptAsyncFetch(6, latestIssuedSeq)).toBe(true);
    expect(shouldAcceptAsyncFetch(4, latestIssuedSeq)).toBe(false);
    expect(shouldAcceptAsyncFetch(1, latestIssuedSeq)).toBe(false);
  });

  it('riconosce errori server già In Produzione per auto-guarigione riga', () => {
    expect(
      isAlreadyInProductionErrorMessage('Impossibile avviare la commessa (già In Produzione).')
    ).toBe(true);
    expect(
      isAlreadyInProductionErrorMessage('Nessun ciclo di lavorazione presente.')
    ).toBe(false);
  });

  it('impedisce a uno snapshot stantio (più vecchio) di far tornare indietro date e contatori (es. 194/158 -> 200/152 e 14/12/2026 -> 11/01/2027)', () => {
    const oldTs = '2026-12-10T09:00:00.000Z';
    const newTs = '2026-12-10T09:05:00.000Z';
    const mutatedAtMs = Date.parse(newTs);

    // Scenario con 6 commesse avviate in produzione e 1 data consegna spostata da 11/01/2027 a 14/12/2026
    const oldJobs: JobOrder[] = [
      makeJob({
        id: '969_PF_1_2027',
        ordinePF: '969/PF.1',
        dataConsegnaFinale: '2027-01-11',
        status: 'IN_PIANIFICAZIONE',
        updatedAt: oldTs,
      }),
      makeJob({
        id: '969_PF_2_2026',
        ordinePF: '969/PF.2',
        status: 'IN_PIANIFICAZIONE',
        updatedAt: oldTs,
      }),
      makeJob({
        id: '970_PF_2026',
        ordinePF: '970/PF',
        status: 'DA_INIZIARE',
        odlCreationDate: oldTs,
        updatedAt: oldTs,
      }),
    ];

    expect(computePlannedAndStartedCounts(oldJobs)).toEqual({ pianificate: 2, avviate: 1 });

    // 1. Rename ID anno (2027 -> 2026) + cambio data a 14/12/2026 + avvio in produzione su entrambe
    const pendingMap = new Map<string, PendingJobMutationEntry>();

    const renamed969_1 = makeJob({
      id: '969_PF_1_2026',
      ordinePF: '969/PF.1',
      dataConsegnaFinale: '2026-12-14',
      status: 'DA_INIZIARE',
      numeroODL: '2501-26',
      numeroODLInterno: '2501-26',
      odlCreationDate: newTs,
      updatedAt: newTs,
    });
    pendingMap.set(
      renamed969_1.id,
      createPendingJobMutationEntry({
        jobId: renamed969_1.id,
        replacedJobId: '969_PF_1_2027',
        prevJob: oldJobs[0],
        patch: renamed969_1,
        serverUpdatedAt: newTs,
        mutatedAtMs,
      })
    );

    const started969_2 = makeJob({
      id: '969_PF_2_2026',
      ordinePF: '969/PF.2',
      status: 'DA_INIZIARE',
      numeroODL: '2502-26',
      numeroODLInterno: '2502-26',
      odlCreationDate: newTs,
      updatedAt: newTs,
    });
    pendingMap.set(
      started969_2.id,
      createPendingJobMutationEntry({
        jobId: started969_2.id,
        prevJob: oldJobs[1],
        patch: started969_2,
        serverUpdatedAt: newTs,
        mutatedAtMs,
      })
    );

    const localJobs: JobOrder[] = [renamed969_1, started969_2, oldJobs[2]];
    expect(computePlannedAndStartedCounts(localJobs)).toEqual({ pianificate: 0, avviate: 3 });

    // 2. Decine di secondi dopo (anche oltre 25s e persino oltre la finestra TTL di default),
    //    arriva uno snapshot vecchio (`oldJobs` con updatedAt = 09:00:00) da RSC / MRP background:
    const afterTwentyFiveSeconds = mutatedAtMs + 25_000;
    const result1 = mergeIncomingJobsWithPendingMutations(oldJobs, localJobs, pendingMap, {
      nowMs: afterTwentyFiveSeconds,
    });

    expect(computePlannedAndStartedCounts(result1.mergedJobs)).toEqual({
      pianificate: 0,
      avviate: 3,
    });
    expect(result1.mergedJobs.find((j) => j.ordinePF === '969/PF.1')?.id).toBe('969_PF_1_2026');
    expect(
      result1.mergedJobs.find((j) => j.ordinePF === '969/PF.1')?.dataConsegnaFinale
    ).toBe('2026-12-14');
    expect(result1.mergedJobs.some((j) => j.id === '969_PF_1_2027')).toBe(false);

    // Anche ben oltre il TTL (es. 5 minuti dopo), uno snapshot provatamente vecchio (`oldTs < newTs`) non vince mai!
    const afterFiveMinutes = mutatedAtMs + DEFAULT_JOB_MUTATION_SHIELD_TTL_MS + 120_000;
    const result2 = mergeIncomingJobsWithPendingMutations(oldJobs, localJobs, result1.remainingMutations, {
      nowMs: afterFiveMinutes,
    });
    expect(result2.mergedJobs.find((j) => j.ordinePF === '969/PF.2')?.status).toBe('DA_INIZIARE');
    expect(
      result2.mergedJobs.find((j) => j.ordinePF === '969/PF.1')?.dataConsegnaFinale
    ).toBe('2026-12-14');
  });

  it('accetta snapshot con updatedAt strettamente più recente e ripulisce la guardia pendente', () => {
    const t0 = '2026-12-10T09:00:00.000Z';
    const t1 = '2026-12-10T09:01:00.000Z';
    const t2 = '2026-12-10T09:02:00.000Z'; // Esempio: avanzamento fase in officina successivo alla modifica admin

    const prevJob = makeJob({ id: 'job1', dataConsegnaFinale: '2027-01-11', updatedAt: t0 });
    const localPatched = makeJob({
      id: 'job1',
      dataConsegnaFinale: '2026-12-14',
      status: 'DA_INIZIARE',
      updatedAt: t1,
    });

    const pendingMap = new Map<string, PendingJobMutationEntry>();
    pendingMap.set(
      'job1',
      createPendingJobMutationEntry({
        jobId: 'job1',
        prevJob,
        patch: localPatched,
        serverUpdatedAt: t1,
        mutatedAtMs: Date.parse(t1),
      })
    );

    const fresherRemoteJob = makeJob({
      id: 'job1',
      dataConsegnaFinale: '2026-12-14',
      status: 'IN_PRODUZIONE',
      phases: [
        {
          id: 'p1',
          name: 'Taglio',
          type: 'production',
          sequence: 1,
          status: 'in-progress',
          materialReady: true,
          workPeriods: [],
          materialConsumptions: [],
          departmentCodes: ['CP'],
        },
      ],
      updatedAt: t2,
    });

    const { mergedJobs, remainingMutations } = mergeIncomingJobsWithPendingMutations(
      [fresherRemoteJob],
      [localPatched],
      pendingMap,
      { nowMs: Date.parse(t2) }
    );

    expect(mergedJobs).toHaveLength(1);
    expect(mergedJobs[0].status).toBe('IN_PRODUZIONE');
    expect(mergedJobs[0].phases?.[0]?.status).toBe('in-progress');
    expect(remainingMutations.size).toBe(0);
  });

  it('impedisce la ricomparsa di commesse eliminate localmente da snapshot vecchi', () => {
    const t0 = '2026-12-10T09:00:00.000Z';
    const deletedJob = makeJob({ id: 'del_job', updatedAt: t0 });
    const pendingMap = new Map<string, PendingJobMutationEntry>();
    pendingMap.set(
      'del_job',
      createPendingJobMutationEntry({
        jobId: 'del_job',
        patch: {},
        prevJob: deletedJob,
        deleted: true,
        mutatedAtMs: Date.parse('2026-12-10T09:05:00.000Z'),
      })
    );

    const { mergedJobs, remainingMutations } = mergeIncomingJobsWithPendingMutations(
      [deletedJob],
      [],
      pendingMap,
      { nowMs: Date.parse('2026-12-10T09:05:10.000Z') }
    );

    expect(mergedJobs).toHaveLength(0);
    expect(remainingMutations.has('del_job')).toBe(true);
  });

  it('parseJobUpdatedAtMs e applyLocalJobPatch gestiscono formati eterogenei', () => {
    expect(parseJobUpdatedAtMs('2026-12-10T09:00:00.000Z')).toBe(Date.parse('2026-12-10T09:00:00.000Z'));
    expect(parseJobUpdatedAtMs({ _seconds: 1700000000, _nanoseconds: 500_000_000 })).toBe(1700000000500);
    expect(parseJobUpdatedAtMs(null)).toBeNull();

    const updated = applyLocalJobPatch(
      [makeJob({ id: 'old_id', status: 'IN_PIANIFICAZIONE' })],
      'new_id',
      { id: 'new_id', status: 'DA_INIZIARE' },
      'old_id'
    );
    expect(updated[0].id).toBe('new_id');
    expect(updated[0].status).toBe('DA_INIZIARE');
  });
});

