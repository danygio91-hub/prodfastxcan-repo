import { describe, it, expect } from 'vitest';
import type { JobOrder } from '@/types';
import {
  simulateWorkloadReport,
  type WeeklyStaffAdjustments,
} from './workload-simulator-utils';
import {
  buildCapacitySimulatorMatrix,
  computeEquivalentOperators,
  getExtendedSimulatorDateRange,
} from './capacity-simulator-matrix';

function makeJob(overrides: Partial<JobOrder> & { id: string }): JobOrder {
  return {
    ordinePF: overrides.id,
    qta: 10,
    details: 'ART-1',
    department: 'CP',
    postazioneLavoro: 'P1',
    phases: [],
    status: 'IN_PIANIFICAZIONE',
    dataConsegnaFinale: '2027-01-06',
    orePreviste: 40,
    ...overrides,
  } as JobOrder;
}

describe('capacity-simulator-matrix (FASE 151)', () => {
  describe('getExtendedSimulatorDateRange', () => {
    it('calcola Mese Prossimo a cavallo d’anno (2026-12-21 -> 2027-01-01 .. 2027-01-31)', () => {
      const range = getExtendedSimulatorDateRange('NEXT_MONTH', new Date(2026, 11, 21));
      expect(range).toEqual({
        startDate: '2027-01-01',
        endDate: '2027-01-31',
      });
    });

    it('calcola Mese Prossimo in mesi normali incluso febbraio 28 e 29 giorni', () => {
      // Febbraio 2026 (28 giorni)
      expect(
        getExtendedSimulatorDateRange('NEXT_MONTH', new Date(2026, 0, 15))
      ).toEqual({
        startDate: '2026-02-01',
        endDate: '2026-02-28',
      });

      // Febbraio 2028 (bisestile, 29 giorni)
      expect(
        getExtendedSimulatorDateRange('NEXT_MONTH', new Date(2028, 0, 10))
      ).toEqual({
        startDate: '2028-02-01',
        endDate: '2028-02-29',
      });
    });

    it('calcola Prossime 4 Sett. su finestra di 28 giorni (4 settimane)', () => {
      expect(
        getExtendedSimulatorDateRange('NEXT_4_WEEKS', new Date(2026, 11, 21))
      ).toEqual({
        startDate: '2026-12-21',
        endDate: '2027-01-17',
      });
    });
  });

  describe('matrice settimanale, protezione ggLav === 0 e override settimanali', () => {
    it('gestisce 0 gg lav. (chiusura aziendale) senza NaN né Infinity', () => {
      expect(computeEquivalentOperators(-40, 0, 7.6)).toBeNull();
      expect(computeEquivalentOperators(0, 0, 7.6)).toBeNull();

      const sim = simulateWorkloadReport({
        startDate: '2026-08-10',
        endDate: '2026-08-16',
        selectedProductionDepts: ['CP', 'CG', 'BF'],
        includeMag: false,
        includeOverdue: false,
        hoursMode: 'TOTAL',
        hoursPerDayPerOperator: 7.6,
        jobs: [],
        capacityBuckets: {},
        companyClosures: [
          {
            id: 'ferie-ago',
            label: 'Chiusura Estiva',
            startDate: '2026-08-10',
            endDate: '2026-08-14',
            type: 'COMPANY_CLOSURE',
          },
        ],
      });

      const matrix = buildCapacitySimulatorMatrix({ simulationResult: sim });
      expect(matrix.rows).toHaveLength(1);
      const row = matrix.rows[0];
      expect(row.workingDaysCount).toBe(0);
      expect(row.cellsByDept.CP?.equivalentOperators).toBeNull();
      expect(row.cellsByDept.CP?.severity).toBe('neutral');
      expect(row.weekTotal.equivalentOperators).toBeNull();
      expect(row.suggestion.kind).toBe('closed');
      expect(Number.isNaN(row.weekTotal.balanceSimulated)).toBe(false);
    });

    it('applica l’override addetti su una singola settimana aggiornando solo quella settimana e il totale periodo', () => {
      // 2 settimane lavorative complete: Sett. 2 (2027-01-11..17) e Sett. 3 (2027-01-18..24)
      const buckets = {
        'CP_2027_W2': { L: 2, M: 2, Me: 2, G: 2, V: 2, overtime: 0 }, // 76 h
        'CP_2027_W3': { L: 2, M: 2, Me: 2, G: 2, V: 2, overtime: 0 }, // 76 h
      };

      const baseSim = simulateWorkloadReport({
        startDate: '2027-01-11',
        endDate: '2027-01-24',
        selectedProductionDepts: ['CP'],
        includeMag: false,
        includeOverdue: false,
        hoursMode: 'TOTAL',
        hoursPerDayPerOperator: 7.6,
        jobs: [],
        capacityBuckets: buckets,
      });

      const weeklyAdj: WeeklyStaffAdjustments = {
        '2027-W02': { CP: 1 }, // +1 addetto solo su Sett. 2 (+38 h)
      };

      const modSim = simulateWorkloadReport({
        startDate: '2027-01-11',
        endDate: '2027-01-24',
        selectedProductionDepts: ['CP'],
        includeMag: false,
        includeOverdue: false,
        hoursMode: 'TOTAL',
        hoursPerDayPerOperator: 7.6,
        weeklyStaffAdjustments: weeklyAdj,
        jobs: [],
        capacityBuckets: buckets,
      });

      const baseMatrix = buildCapacitySimulatorMatrix({ simulationResult: baseSim });
      const modMatrix = buildCapacitySimulatorMatrix({
        simulationResult: modSim,
        weeklyStaffAdjustments: weeklyAdj,
      });

      // Sett. 2 cresce di +38h (76 -> 114), Sett. 3 rimane invariata (76)
      expect(baseMatrix.rows[0].cellsByDept.CP?.simulatedCapacity).toBe(76);
      expect(modMatrix.rows[0].cellsByDept.CP?.simulatedCapacity).toBe(114);
      expect(modMatrix.rows[0].cellsByDept.CP?.weeklyDeltaOperators).toBe(1);
      expect(modMatrix.rows[1].cellsByDept.CP?.simulatedCapacity).toBe(76);

      // Totale periodo e riepilogo reparto coerenti (152 -> 190)
      expect(modSim.departments[0].simulatedCapacity).toBe(190);
      expect(modMatrix.periodTotals.byDept.CP?.simulatedCapacity).toBe(190);
      expect(modMatrix.periodTotals.grandTotal.simulatedCapacity).toBe(190);
    });
  });

  describe('suggerimenti automatici di spostamento & Deficit MRP', () => {
    it('suggerisce spostamento BF -> CP escludendo sempre MAG anche quando Includi MAG è attivo', () => {
      // Sett. 2 2027 (5 gg lav., 7.6 h/gg -> 38 h/addetto)
      const buckets = {
        'CP_2027_W2': { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 }, // 38 h
        'CG_2027_W2': { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 }, // 38 h
        'BF_2027_W2': { L: 3, M: 3, Me: 3, G: 3, V: 3, overtime: 0 }, // 114 h (surplus +76 h)
        'MAG_2027_W2': { L: 5, M: 5, Me: 5, G: 5, V: 5, overtime: 0 }, // 190 h (enorme surplus MAG: MAI suggerito!)
      };

      const sim = simulateWorkloadReport({
        startDate: '2027-01-11',
        endDate: '2027-01-17',
        selectedProductionDepts: ['CP', 'CG', 'BF'],
        includeMag: true,
        includeOverdue: false,
        hoursMode: 'TOTAL',
        hoursPerDayPerOperator: 7.6,
        jobs: [
          makeJob({ id: 'j-cp', department: 'CP', dataConsegnaFinale: '2027-01-13', orePreviste: 76 }), // -38 h su CP
          makeJob({ id: 'j-cg', department: 'CG', dataConsegnaFinale: '2027-01-13', orePreviste: 38 }), // 0 h su CG
          makeJob({ id: 'j-bf', department: 'BF', dataConsegnaFinale: '2027-01-13', orePreviste: 38 }), // +76 h su BF
        ],
        capacityBuckets: buckets,
      });

      const matrix = buildCapacitySimulatorMatrix({ simulationResult: sim });
      const row = matrix.rows[0];
      expect(row.suggestion.kind).toBe('transfer');
      expect(row.suggestion.text).toBe('1 add. BF → CP');
      expect(row.suggestion.transfers).toEqual([
        { fromDept: 'BF', toDept: 'CP', operators: 1, hours: 38 },
      ]);
      // Verifica che MAG sia presente nella matrice ma escluso dal suggerimento
      expect(matrix.depts).toContain('MAG');
      expect(row.suggestion.text).not.toContain('MAG');
    });

    it('restituisce "⚠ Deficit MRP" quando il sovraccarico è interamente coperto da ore bloccate da materiali mancanti', () => {
      const buckets = {
        'CP_2027_W2': { L: 1, M: 1, Me: 1, G: 1, V: 1, overtime: 0 }, // 38 h
        'BF_2027_W2': { L: 3, M: 3, Me: 3, G: 3, V: 3, overtime: 0 }, // 114 h
      };

      const sim = simulateWorkloadReport({
        startDate: '2027-01-11',
        endDate: '2027-01-17',
        selectedProductionDepts: ['CP', 'BF'],
        includeMag: false,
        includeOverdue: false,
        hoursMode: 'TOTAL',
        hoursPerDayPerOperator: 7.6,
        jobs: [
          makeJob({ id: 'j-ok', department: 'CP', dataConsegnaFinale: '2027-01-13', orePreviste: 30 }),
          makeJob({ id: 'j-mrp', department: 'CP', dataConsegnaFinale: '2027-01-14', orePreviste: 45 }),
        ],
        capacityBuckets: buckets,
      });

      // CP: 75h carico vs 38h cap -> deficit 37h, ma j-mrp (45h) è bloccata da MRP!
      const matrix = buildCapacitySimulatorMatrix({
        simulationResult: sim,
        mrpBlockedJobIds: new Set(['j-mrp']),
      });

      const row = matrix.rows[0];
      expect(row.cellsByDept.CP?.mrpBlockedHours).toBe(45);
      expect(row.cellsByDept.CP?.mrpBlockedJobsCount).toBe(1);
      expect(row.suggestion.kind).toBe('mrp_deficit');
      expect(row.suggestion.text).toBe('⚠ Deficit MRP');
    });
  });
});

