import { describe, it, expect } from 'vitest';
import type { JobPhase } from '@/types';
import {
  INITIAL_QUICK_DETAIL_NAV_STATE,
  checkPhaseReopenEligibility,
  closeQuickDetailModal,
  closeSubModalAndRestoreQuickDetail,
  computeJobStatusAfterPhaseReopen,
  computePhaseQuickSummary,
  computeWorkPeriodDurationMs,
  formatDurationHmsSafe,
  formatQuickDurationMs,
  isJobLive,
  openQuickDetailModal,
  openSubModalFromQuickDetail,
  openSubModalFromTable,
  remapQuickDetailNavigationJobId,
} from './job-quick-detail-utils';

function makePhase(overrides: Partial<JobPhase> = {}): JobPhase {
  return {
    ...overrides,
    id: overrides.id || 'p-1',
    name: overrides.name || 'Fase Test',
    type: overrides.type || 'production',
    sequence: overrides.sequence ?? 1,
    status: overrides.status || 'pending',
    materialReady: overrides.materialReady ?? true,
    materialConsumptions: overrides.materialConsumptions ?? [],
    departmentCodes: overrides.departmentCodes ?? [],
    workPeriods: overrides.workPeriods || [],
  } as JobPhase;
}

describe('job-quick-detail-utils', () => {
  describe('isJobLive', () => {
    it('restituisce true se almeno una fase è in-progress', () => {
      expect(
        isJobLive({
          phases: [
            makePhase({ id: 'p1', status: 'completed' }),
            makePhase({ id: 'p2', status: 'in-progress' }),
          ],
        })
      ).toBe(true);
    });

    it('restituisce true se esiste un workPeriod aperto (start valido e end: null) anche se status fase non è in-progress', () => {
      expect(
        isJobLive({
          phases: [
            makePhase({
              id: 'p1',
              status: 'paused',
              workPeriods: [
                { operatorId: 'op-1', start: '2026-12-15T08:00:00.000Z', end: null },
              ],
            }),
          ],
        })
      ).toBe(true);
    });

    it('restituisce false se un workPeriod ha end: null ma start invalido', () => {
      expect(
        isJobLive({
          phases: [
            makePhase({
              id: 'p1',
              status: 'paused',
              workPeriods: [
                { operatorId: 'op-1', start: 'not-a-valid-date', end: null },
              ],
            }),
          ],
        })
      ).toBe(false);
    });

    it('restituisce false per fasi solo paused o completed con periodi chiusi', () => {
      expect(
        isJobLive({
          phases: [
            makePhase({
              id: 'p1',
              status: 'completed',
              workPeriods: [
                {
                  operatorId: 'op-1',
                  start: '2026-12-15T07:00:00.000Z',
                  end: '2026-12-15T08:00:00.000Z',
                },
              ],
            }),
            makePhase({
              id: 'p2',
              status: 'paused',
              workPeriods: [
                {
                  operatorId: 'op-2',
                  start: '2026-12-15T08:15:00.000Z',
                  end: '2026-12-15T08:45:00.000Z',
                },
              ],
            }),
          ],
        })
      ).toBe(false);
      expect(isJobLive({ phases: [] })).toBe(false);
      expect(isJobLive(null)).toBe(false);
    });
  });

  describe('computePhaseQuickSummary', () => {
    const baseMs = Date.parse('2026-12-15T09:00:00.000Z');
    const nowMs = Date.parse('2026-12-15T10:30:00.000Z');

    it('calcola correttamente durata chiusa e live con Timestamp-like (.toDate), Date, ISO e plain object {_seconds,_nanoseconds}', () => {
      const firestoreDuckTimestampStart = {
        toDate: () => new Date('2026-12-15T08:00:00.000Z'),
      };
      const firestoreDuckTimestampEnd = {
        toDate: () => new Date('2026-12-15T08:30:00.000Z'),
      };
      const plainStart = {
        _seconds: Math.floor(Date.parse('2026-12-15T09:00:00.000Z') / 1000),
        _nanoseconds: 0,
      };
      const plainEnd = {
        _seconds: Math.floor(Date.parse('2026-12-15T09:15:00.000Z') / 1000),
        _nanoseconds: 0,
      };

      const phase = makePhase({
        type: 'production',
        status: 'in-progress',
        workPeriods: [
          // 30 min chiusi (duck Timestamp)
          { operatorId: 'op-1', start: firestoreDuckTimestampStart, end: firestoreDuckTimestampEnd },
          // 20 min chiusi (Date)
          {
            operatorId: 'op-2',
            start: new Date('2026-12-15T08:30:00.000Z'),
            end: new Date('2026-12-15T08:50:00.000Z'),
          },
          // 15 min chiusi (plain {_seconds, _nanoseconds})
          { operatorId: 'op-1', start: plainStart, end: plainEnd },
          // 30 min live (ISO, end: null, now = 10:30)
          { operatorId: 'op-3', start: '2026-12-15T10:00:00.000Z', end: null },
        ],
      });

      const summary = computePhaseQuickSummary(phase, nowMs);
      expect(summary.closedMs).toBe((30 + 20 + 15) * 60_000);
      expect(summary.liveMs).toBe(30 * 60_000);
      expect(summary.totalMs).toBe(95 * 60_000);
      expect(summary.openPeriodsCount).toBe(1);
      expect(summary.totalPeriodsCount).toBe(4);
      expect(summary.operatorIds).toEqual(['op-1', 'op-2', 'op-3']);
      expect(summary.activeOperatorIds).toEqual(['op-3']);
      expect(summary.formattedClosed).toBe('1h 5m');
      expect(summary.formattedLive).toBe('30m');
      expect(summary.formattedTotal).toBe('1h 35m');
      expect(summary.areaTag).toBe('PROD');
    });

    it('ignora valori invalidi o corrotti senza produrre mai NaN', () => {
      const phase = makePhase({
        type: 'preparation',
        status: 'paused',
        workPeriods: [
          { operatorId: 'op-bad-1', start: 'invalid-date', end: 'also-invalid' },
          { operatorId: 'op-bad-2', start: { foo: 'bar' }, end: null },
          // end precedente a start -> delta negativo ignorato
          {
            operatorId: 'op-bad-3',
            start: new Date(baseMs + 600_000),
            end: new Date(baseMs),
          },
          // 10 min validi
          {
            operatorId: 'op-ok',
            start: { seconds: Math.floor(baseMs / 1000), nanoseconds: 0 },
            end: { seconds: Math.floor((baseMs + 600_000) / 1000), nanoseconds: 0 },
          },
        ],
      });

      const summary = computePhaseQuickSummary(phase, nowMs);
      expect(Number.isNaN(summary.closedMs)).toBe(false);
      expect(Number.isNaN(summary.liveMs)).toBe(false);
      expect(Number.isNaN(summary.totalMs)).toBe(false);
      expect(summary.closedMs).toBe(600_000);
      expect(summary.liveMs).toBe(0);
      expect(summary.totalMs).toBe(600_000);
      expect(summary.formattedTotal).toBe('10m');
      expect(summary.areaTag).toBe('MAG');
      expect(formatQuickDurationMs(NaN)).toBe('0m');
      expect(computeWorkPeriodDurationMs('invalid', 'invalid', nowMs)).toBe(0);
    });
  });

  describe('computeJobStatusAfterPhaseReopen', () => {
    it('riapertura fase di PREPARAZIONE obbligatoria -> torna IN_PREPARAZIONE (mai stati legacy)', () => {
      const phases: JobPhase[] = [
        makePhase({ id: 'prep-1', name: 'Taglio Treccia', type: 'preparation', status: 'paused', sequence: 1 }),
        makePhase({ id: 'prod-1', name: 'Assemblaggio', type: 'production', status: 'pending', sequence: 2 }),
        makePhase({ id: 'fin-1', name: 'Imballo', type: 'packaging', status: 'pending', sequence: 3 }),
      ];

      expect(computeJobStatusAfterPhaseReopen(phases, 'PRONTO_PROD')).toBe('IN_PREPARAZIONE');
      expect(computeJobStatusAfterPhaseReopen(phases, 'completed')).toBe('IN_PREPARAZIONE');
    });

    it('riapertura fase di PRODUZIONE da commessa chiusa/completata -> torna IN_PRODUZIONE', () => {
      const phases: JobPhase[] = [
        makePhase({ id: 'prep-1', name: 'Taglio Treccia', type: 'preparation', status: 'completed', sequence: 1 }),
        makePhase({ id: 'prod-1', name: 'Assemblaggio', type: 'production', status: 'paused', sequence: 2 }),
        makePhase({ id: 'fin-1', name: 'Imballo', type: 'packaging', status: 'completed', sequence: 3 }),
      ];

      expect(computeJobStatusAfterPhaseReopen(phases, 'CHIUSO')).toBe('IN_PRODUZIONE');
      expect(computeJobStatusAfterPhaseReopen(phases, 'FINE_PRODUZIONE')).toBe('IN_PRODUZIONE');
    });

    it('riapertura fase di FINITURA (QLTY_PACK) da CHIUSO -> torna IN_PRODUZIONE (attiva e lavorabile, non CHIUSO)', () => {
      const phases: JobPhase[] = [
        makePhase({ id: 'prep-1', name: 'Taglio Treccia', type: 'preparation', status: 'completed', sequence: 1 }),
        makePhase({ id: 'prod-1', name: 'Assemblaggio', type: 'production', status: 'completed', sequence: 2 }),
        makePhase({ id: 'fin-1', name: 'Collaudo', type: 'quality', status: 'paused', sequence: 3 }),
      ];

      expect(computeJobStatusAfterPhaseReopen(phases, 'CHIUSO')).toBe('IN_PRODUZIONE');
    });

    it('se preparazione obbligatoria finita e produzione tutta pending -> PRONTO_PROD', () => {
      const phases: JobPhase[] = [
        makePhase({ id: 'prep-1', name: 'Taglio Treccia', type: 'preparation', status: 'completed', sequence: 1 }),
        makePhase({
          id: 'prep-ind',
          name: 'Taglio Guaina',
          type: 'preparation',
          isIndependent: true,
          status: 'paused',
          sequence: 2,
        }),
        makePhase({ id: 'prod-1', name: 'Assemblaggio', type: 'production', status: 'pending', sequence: 3 }),
      ];

      expect(computeJobStatusAfterPhaseReopen(phases, 'PRONTO_PROD')).toBe('PRONTO_PROD');
    });

    it('blocca riapertura su commesse spedite/archiviate o fasi non completed', () => {
      expect(
        checkPhaseReopenEligibility({ status: 'Spedito' }, { status: 'completed' }).allowed
      ).toBe(false);
      expect(
        checkPhaseReopenEligibility({ status: 'IN_PRODUZIONE', packingListId: 'PL-1' }, { status: 'completed' }).allowed
      ).toBe(false);
      expect(
        checkPhaseReopenEligibility({ status: 'IN_PRODUZIONE' }, { status: 'paused' }).allowed
      ).toBe(false);
      expect(
        checkPhaseReopenEligibility({ status: 'IN_PRODUZIONE', workGroupId: 'group-1' }, { status: 'completed' }).allowed
      ).toBe(false);
      expect(
        checkPhaseReopenEligibility({ status: 'CHIUSO' }, { status: 'completed' }).allowed
      ).toBe(true);
    });
  });

  describe('FASE 142-C: Mini-macchina a stati ritorno Scheda Rapida Commessa', () => {
    it('apertura Modifica o Anteprima ODL da tabella -> returnToQuickDetailJobId resta null e alla chiusura torna alla tabella', () => {
      let state = openSubModalFromTable(INITIAL_QUICK_DETAIL_NAV_STATE, 'edit', 'job-100');
      expect(state.quickDetailJobId).toBeNull();
      expect(state.returnToQuickDetailJobId).toBeNull();
      expect(state.activeSubModal).toBe('edit');
      expect(state.activeSubModalJobId).toBe('job-100');

      state = closeSubModalAndRestoreQuickDetail(state);
      expect(state).toEqual(INITIAL_QUICK_DETAIL_NAV_STATE);

      let previewState = openSubModalFromTable(INITIAL_QUICK_DETAIL_NAV_STATE, 'odl-preview', 'job-200');
      expect(previewState.returnToQuickDetailJobId).toBeNull();
      previewState = closeSubModalAndRestoreQuickDetail(previewState);
      expect(previewState.quickDetailJobId).toBeNull();
    });

    it('apertura Report Tempi / Modifica / Anteprima ODL da Scheda Commessa -> chiude temporaneamente la Scheda e la riapre alla chiusura (Salva o Annulla)', () => {
      // 1. Apre Scheda Commessa
      let state = openQuickDetailModal(INITIAL_QUICK_DETAIL_NAV_STATE, 'job-964');
      expect(state.quickDetailJobId).toBe('job-964');
      expect(state.returnToQuickDetailJobId).toBeNull();

      // 2. Apre Report Tempi dalla Scheda -> nessun doppio dialog sovrapposto
      state = openSubModalFromQuickDetail(state, 'time-report', 'job-964');
      expect(state.quickDetailJobId).toBeNull();
      expect(state.returnToQuickDetailJobId).toBe('job-964');
      expect(state.activeSubModal).toBe('time-report');

      // 3. Chiude Report Tempi (Torna alla Scheda / X / ESC) -> riapre Scheda Commessa e azzera returnToQuickDetailJobId
      state = closeSubModalAndRestoreQuickDetail(state);
      expect(state.quickDetailJobId).toBe('job-964');
      expect(state.returnToQuickDetailJobId).toBeNull();
      expect(state.activeSubModal).toBeNull();

      // 4. Apre Modifica dalla Scheda, rinomina jobId durante salvataggio, poi chiude -> rientra sul nuovo jobId!
      state = openSubModalFromQuickDetail(state, 'edit', 'job-964');
      state = remapQuickDetailNavigationJobId(state, 'job-964', 'job-964-renamed');
      expect(state.returnToQuickDetailJobId).toBe('job-964-renamed');
      state = closeSubModalAndRestoreQuickDetail(state);
      expect(state.quickDetailJobId).toBe('job-964-renamed');
      expect(state.returnToQuickDetailJobId).toBeNull();

      // 5. Apre Anteprima ODL dalla Scheda e poi chiude -> rientra sulla Scheda
      state = openSubModalFromQuickDetail(state, 'odl-preview', 'job-964-renamed');
      expect(state.quickDetailJobId).toBeNull();
      state = closeSubModalAndRestoreQuickDetail(state);
      expect(state.quickDetailJobId).toBe('job-964-renamed');

      // 6. Chiusura finale della Scheda
      state = closeQuickDetailModal(state);
      expect(state.quickDetailJobId).toBeNull();
    });

    it('formatDurationHmsSafe formatta HH:mm:ss senza mai produrre NaN', () => {
      expect(formatDurationHmsSafe(0)).toBe('00:00:00');
      expect(formatDurationHmsSafe(NaN)).toBe('00:00:00');
      expect(formatDurationHmsSafe(-5000)).toBe('00:00:00');
      expect(formatDurationHmsSafe(3_661_000)).toBe('01:01:01');
    });
  });
});
