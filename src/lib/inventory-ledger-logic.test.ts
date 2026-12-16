import { describe, it, expect } from 'vitest';
import {
  VIRTUAL_SESSION_2025_ID,
  applyPackagingUpdateToLotBatches,
  computeInventoryMetrics,
  computePositiveAdjustmentBatchPlan,
  evaluateLotPackagingChange,
  evaluateLotsForInventorySession,
  getAggregatedLotsForMaterial,
  getAllowedInventoryInputUnits,
  inferYearFromLotOrDdt,
  normInventoryLot,
  resolveRecordCountedUnits,
  resolveRecordMetrics,
  resolveRecordSessionId,
  restoreBatchPackagingsFromSnapshot,
} from './inventory-ledger-logic';
import { hydrateMaterialWithWithdrawals, selectActiveLotBatch } from './stock-logic';
import {
  areJobIdsEquivalent,
  expandOperatorDepartments,
  normalizeJobIdForComparison,
} from './utils';
import type {
  RawMaterial,
  MaterialWithdrawal,
  RawMaterialBatch,
  InventoryCountingSession,
} from '@/types';

describe('FASE 74 & FASE 106-BIS: SSoT Inventory Ledger & Universal Metrics', () => {
  it('supports direct count on N/MT without factor (isDirectCount: true, no fake 1:1 netWeight)', () => {
    const materialN = {
      unitOfMeasure: 'n' as const,
      conversionFactor: 0,
      rapportoKgMt: null,
    };

    const metrics = computeInventoryMetrics({
      material: materialN,
      inputQuantity: 250,
      inputUnit: 'n',
      tareWeight: 5, // must be forced to 0 for direct counts
      theoreticalUnitsAtScan: 300,
    });

    expect(metrics.uom).toBe('n');
    expect(metrics.isDirectCount).toBe(true);
    expect(metrics.missingConversionFactor).toBe(false);
    expect(metrics.hasWeightEstimate).toBe(false);
    expect(metrics.tareWeight).toBe(0);
    expect(metrics.countedUnits).toBe(250);
    expect(metrics.theoreticalUnitsAtScan).toBe(300);
    expect(metrics.deltaUnits).toBe(-50);
    expect(metrics.netWeight).toBe(0);
    expect(metrics.grossWeight).toBe(0);
  });

  it('supports inputQuantity = 0 to declare an exhausted lot', () => {
    const materialKg = {
      unitOfMeasure: 'kg' as const,
      conversionFactor: 1,
      rapportoKgMt: null,
    };

    const metrics = computeInventoryMetrics({
      material: materialKg,
      inputQuantity: 0,
      inputUnit: 'kg',
      tareWeight: 12.5,
      theoreticalUnitsAtScan: 84.5,
    });

    expect(metrics.countedUnits).toBe(0);
    expect(metrics.netWeight).toBe(0);
    expect(metrics.grossWeight).toBe(0);
    expect(metrics.deltaUnits).toBe(-84.5);
    expect(metrics.hasNegativeNetWarning).toBe(false);
    expect(metrics.isAnomaly).toBe(false);
  });

  it('FASE 74-BIS: never throws when tareWeight > grossWeight on historical records, returning isAnomaly: true and netWeight: 0', () => {
    const materialKg = {
      unitOfMeasure: 'kg' as const,
      conversionFactor: 1,
      rapportoKgMt: null,
    };

    const metrics = computeInventoryMetrics({
      material: materialKg,
      inputQuantity: 4.2,
      inputUnit: 'kg',
      tareWeight: 15.0,
      theoreticalUnitsAtScan: 50,
    });

    expect(metrics.netWeight).toBe(0);
    expect(metrics.countedUnits).toBe(0);
    expect(metrics.hasNegativeNetWarning).toBe(true);
    expect(metrics.isAnomaly).toBe(true);
    expect(metrics.anomalyReason).toBe('Tara superiore al peso lordo');

    // Also verify resolveRecordMetrics on malformed/dirty historical records
    const dirtyMetrics = resolveRecordMetrics(
      {
        inputQuantity: undefined as any,
        grossWeight: 3,
        tareWeight: 10,
        netWeight: -7,
        inputUnit: 'kg',
      },
      materialKg
    );
    expect(dirtyMetrics.netWeight).toBe(0);
    expect(dirtyMetrics.isAnomaly).toBe(true);
    expect(dirtyMetrics.anomalyReason).toBe('Tara superiore al peso lordo');
    expect(resolveRecordCountedUnits({ inputQuantity: NaN as any, tareWeight: 20 }, materialKg)).toBe(0);
  });

  it('reconciles positive delta (+Delta), negative delta (-Delta), write-off (0), and revert accurately via hydrateMaterialWithWithdrawals', () => {
    const baseMaterial: RawMaterial = {
      id: 'mat-1',
      type: 'CAVO',
      code: 'MP-001',
      description: 'Cavo Rame',
      details: {},
      unitOfMeasure: 'mt',
      rapportoKgMt: 0.5,
      currentStockUnits: 100,
      currentWeightKg: 50,
      batches: [
        {
          id: 'b-1',
          date: '2026-01-10T10:00:00.000Z',
          ddt: 'DDT-100',
          lotto: 'L-100',
          netQuantity: 100,
          grossWeight: 55,
          tareWeight: 5,
          tareName: 'Bobina Piccola',
          type: 'CARICO',
        },
      ],
    };

    const withdrawals: MaterialWithdrawal[] = [
      {
        id: 'w-prod-1',
        jobIds: ['J1'],
        jobOrderPFs: ['PF1'],
        materialId: 'mat-1',
        materialCode: 'MP-001',
        lotto: 'L-100',
        consumedUnits: 20,
        consumedWeight: 10,
        operatorId: 'op-1',
        withdrawalDate: new Date().toISOString(),
        status: 'completed',
      },
    ];

    // 1. Live theoretical stock before inventory = 100 - 20 = 80 MT
    const lotsBefore = getAggregatedLotsForMaterial(baseMaterial, withdrawals);
    expect(lotsBefore).toHaveLength(1);
    expect(lotsBefore[0].theoreticalUnits).toBe(80);
    expect(lotsBefore[0].theoreticalWeightKg).toBe(40);
    expect(lotsBefore[0].isExhausted).toBe(false);

    // 2. Negative Delta: operator counts 65 MT (Delta = -15 MT)
    const invWithdrawal: MaterialWithdrawal = {
      id: 'w-inv-ssot-rec1',
      type: 'RETTIFICA_INVENTARIO',
      source: 'inventory_reconciliation',
      jobIds: [],
      jobOrderPFs: [],
      materialId: 'mat-1',
      materialCode: 'MP-001',
      lotto: 'L-100',
      consumedUnits: 15,
      consumedWeight: 7.5,
      inventoryRecordId: 'rec1',
      operatorId: 'admin',
      withdrawalDate: new Date().toISOString(),
      status: 'completed',
    };

    const afterNeg = hydrateMaterialWithWithdrawals(baseMaterial, [
      ...withdrawals,
      invWithdrawal,
    ]);
    expect(afterNeg.currentStockUnits).toBe(65);
    expect(afterNeg.batches[0].netQuantity).toBe(100); // Original DDT load intact!

    // 3. Revert Negative Delta (status: 'cancelled') -> returns to 80 MT
    const afterRevertNeg = hydrateMaterialWithWithdrawals(baseMaterial, [
      ...withdrawals,
      { ...invWithdrawal, status: 'cancelled' },
    ]);
    expect(afterRevertNeg.currentStockUnits).toBe(80);

    // 4. Positive Delta: operator counts 95 MT (Delta = +15 MT)
    const invBatch: RawMaterialBatch = {
      id: 'batch-inv-ssot-rec2',
      inventoryRecordId: 'rec2',
      date: new Date().toISOString(),
      ddt: 'RETTIFICA-INV',
      type: 'RETTIFICA_INVENTARIO',
      isReturn: true,
      lotto: 'L-100',
      netQuantity: 15,
      grossWeight: 7.5,
      tareWeight: 0,
    };

    const afterPos = hydrateMaterialWithWithdrawals(
      { ...baseMaterial, batches: [...baseMaterial.batches, invBatch] },
      withdrawals
    );
    expect(afterPos.currentStockUnits).toBe(95);

    // 5. Write-Off Unscanned Lot (bring 80 MT to 0 -> isExhausted: true)
    const writeOffWithdrawal: MaterialWithdrawal = {
      id: 'w-inv-ssot-writeoff1',
      type: 'RETTIFICA_INVENTARIO',
      source: 'inventory_reconciliation',
      jobIds: [],
      jobOrderPFs: [],
      materialId: 'mat-1',
      materialCode: 'MP-001',
      lotto: 'L-100',
      consumedUnits: 80,
      consumedWeight: 40,
      operatorId: 'admin',
      withdrawalDate: new Date().toISOString(),
      status: 'completed',
    };

    const afterWriteOff = hydrateMaterialWithWithdrawals(baseMaterial, [
      ...withdrawals,
      writeOffWithdrawal,
    ]);
    expect(afterWriteOff.currentStockUnits).toBe(0);
    expect(afterWriteOff.batches[0].currentQuantity).toBe(0);
    expect(afterWriteOff.batches[0].isExhausted).toBe(true);
  });

  it('FASE 76: expands SUPPORT into MAG + QLTY + PACK and normalizes job IDs (/ vs -)', () => {
    // 1. SUPPORT expansion for Claudio (['MAG', 'SUPPORT'])
    const expanded = expandOperatorDepartments(['MAG', 'SUPPORT']);
    expect(expanded).toContain('SUPPORT');
    expect(expanded).toContain('MAG');
    expect(expanded).toContain('MAGAZZINO');
    expect(expanded).toContain('QLTY');
    expect(expanded).toContain('QUALITA');
    expect(expanded).toContain('QUALITÀ');
    expect(expanded).toContain('COLLAUDO');
    expect(expanded).toContain('PACK');
    expect(expanded).toContain('IMBALLO');

    // 2. Job ID normalization (/ vs -, case-insensitive, year suffix, legacy stripped dots)
    expect(areJobIdsEquivalent('241/PF.1-1', '241-PF.1-1')).toBe(true);
    expect(areJobIdsEquivalent('241/pf.1-1', '241-PF1-1')).toBe(true);
    expect(areJobIdsEquivalent('840/PF', '840-PF_2026')).toBe(true);
    expect(areJobIdsEquivalent('241/PF.1-1', '999/PF.2-1')).toBe(false);
    expect(normalizeJobIdForComparison('241/pf.1-1')).toBe('241-PF.1-1');
  });

  it('FASE 77: isolates 2025 historical scans from 2026 campaigns and excludes 2026 new lots from 2025 Fantasmi', () => {
    expect(inferYearFromLotOrDdt('145-25')).toBe(2025);
    expect(inferYearFromLotOrDdt('882/26')).toBe(2026);
    expect(inferYearFromLotOrDdt('DDT-10-2026')).toBe(2026);

    const material: RawMaterial = {
      id: 'mat-ssot',
      type: 'CAVO',
      code: 'MP-2026',
      description: 'Cavo Test Sessioni',
      details: {},
      unitOfMeasure: 'kg',
      currentStockUnits: 300,
      currentWeightKg: 300,
      batches: [
        {
          id: 'b-2025-scanned',
          date: '2025-10-15T10:00:00.000Z',
          ddt: 'DDT-01/25',
          lotto: '101-25',
          netQuantity: 100,
          grossWeight: 100,
          tareWeight: 0,
        },
        {
          id: 'b-2025-ghost',
          date: '2025-11-20T10:00:00.000Z',
          ddt: 'DDT-02/25',
          lotto: '102-25',
          netQuantity: 100,
          grossWeight: 100,
          tareWeight: 0,
        },
        {
          id: 'b-2026-new',
          date: '2026-02-14T10:00:00.000Z',
          ddt: 'DDT-09/26',
          lotto: '201-26',
          netQuantity: 100,
          grossWeight: 100,
          tareWeight: 0,
        },
      ],
    };

    const baseLots = getAggregatedLotsForMaterial(material, []);
    expect(baseLots).toHaveLength(3);

    const historical2025Records = [
      {
        id: 'rec-dec-2025',
        materialId: 'mat-ssot',
        materialCode: 'MP-2026',
        lotto: '101-25',
        recordedAt: '2025-12-19T14:30:00.000Z',
        status: 'approved' as const,
      },
    ];

    // Legacy 2025 record without sessionId maps automatically to VIRTUAL_2025
    expect(resolveRecordSessionId(historical2025Records[0])).toBe(VIRTUAL_SESSION_2025_ID);

    const session2025: InventoryCountingSession = {
      id: VIRTUAL_SESSION_2025_ID,
      name: 'Storico Inventario 2025',
      year: 2025,
      status: 'closed',
      openedAt: '2025-01-01T00:00:00.000Z',
      closedAt: '2025-12-31T23:59:59.999Z',
      isVirtual: true,
    };

    const eval2025 = evaluateLotsForInventorySession({
      baseLots,
      records: historical2025Records,
      session: session2025,
    });

    const lot101_in2025 = eval2025.allActiveLots.find((l) => l.lotto === '101-25')!;
    const lot102_in2025 = eval2025.allActiveLots.find((l) => l.lotto === '102-25')!;
    const lot201_in2025 = eval2025.allActiveLots.find((l) => l.lotto === '201-26')!;

    expect(lot101_in2025.scanStatus).toBe('SCANNED_APPROVED');
    expect(lot102_in2025.scanStatus).toBe('UNSCANNED');
    // Crucial: 2026 lot viewed in 2025 session is POST_INVENTORY, NOT a 2025 Ghost!
    expect(lot201_in2025.scanStatus).toBe('POST_INVENTORY');
    expect(lot201_in2025.lotTemporalStatus).toBe('POST_SESSION_CLOSED');

    expect(eval2025.unscannedLots).toHaveLength(1);
    expect(eval2025.unscannedLots[0].lotto).toBe('102-25');

    // Now open a new 2026 session: all 3 lots must start as UNSCANNED (0 scanned in 2026 session)
    const session2026: InventoryCountingSession = {
      id: 'sess-2026-1',
      name: 'Inventario 2026 - Sessione 1',
      year: 2026,
      status: 'open',
      openedAt: '2026-02-01T08:00:00.000Z',
      closedAt: null,
      isVirtual: false,
    };

    const eval2026 = evaluateLotsForInventorySession({
      baseLots,
      records: historical2025Records,
      session: session2026,
    });

    expect(eval2026.sessionRecords).toHaveLength(0);
    expect(eval2026.unscannedLots).toHaveLength(3);

    const lot101_in2026 = eval2026.allActiveLots.find((l) => l.lotto === '101-25')!;
    const lot201_in2026 = eval2026.allActiveLots.find((l) => l.lotto === '201-26')!;

    // 101-25 (scanned in Dec 2025) is now UNSCANNED in the new 2026 campaign!
    expect(lot101_in2026.scanStatus).toBe('UNSCANNED');
    expect(lot101_in2026.lotTemporalStatus).toBe('PRE_EXISTING');

    // 201-26 (loaded Feb 14, 2026, after session opened Feb 1, 2026) is distinguished as POST_SESSION_OPENED
    expect(lot201_in2026.scanStatus).toBe('UNSCANNED');
    expect(lot201_in2026.lotTemporalStatus).toBe('POST_SESSION_OPENED');
  });

  it('FASE 106-BIS (1): enforces allowed input units matrix for mt, n, kg', () => {
    expect(getAllowedInventoryInputUnits('mt')).toEqual(['mt', 'kg']);
    expect(getAllowedInventoryInputUnits('n')).toEqual(['n', 'kg']);
    expect(getAllowedInventoryInputUnits('kg')).toEqual(['kg']);
  });

  it('FASE 106-BIS (2): Option B ("Pesa e Parcheggia") blocks 1:1 fallback when weighing mt/n without conversion factor', () => {
    const mtWithoutFactor = {
      unitOfMeasure: 'mt' as const,
      rapportoKgMt: 0,
      conversionFactor: null,
    };

    const metricsMt = computeInventoryMetrics({
      material: mtWithoutFactor,
      inputQuantity: 92,
      inputUnit: 'kg',
      tareWeight: 2,
      theoreticalUnitsAtScan: 200,
    });

    expect(metricsMt.missingConversionFactor).toBe(true);
    expect(metricsMt.isDirectCount).toBe(false);
    expect(metricsMt.netWeight).toBe(90);
    expect(metricsMt.grossWeight).toBe(92);
    expect(metricsMt.tareWeight).toBe(2);
    expect(metricsMt.countedUnits).toBe(0);
    expect(metricsMt.deltaUnits).toBeNull();
    expect(metricsMt.isAnomaly).toBe(true);

    const nWithoutFactor = {
      unitOfMeasure: 'n' as const,
      conversionFactor: undefined,
      rapportoKgMt: null,
    };

    const metricsN = computeInventoryMetrics({
      material: nWithoutFactor,
      inputQuantity: 15,
      inputUnit: 'kg',
      tareWeight: 0,
      theoreticalUnitsAtScan: 100,
    });

    expect(metricsN.missingConversionFactor).toBe(true);
    expect(metricsN.countedUnits).toBe(0);
    expect(metricsN.deltaUnits).toBeNull();
  });

  it('FASE 106-BIS (3): direct count on mt/n without factor sets isDirectCount: true and zero fake kg weight', () => {
    const guainaMt = {
      unitOfMeasure: 'mt' as const,
      rapportoKgMt: null,
      conversionFactor: 0,
    };

    const metrics = computeInventoryMetrics({
      material: guainaMt,
      inputQuantity: 1800,
      inputUnit: 'mt',
      tareWeight: 0,
      theoreticalUnitsAtScan: 1500,
    });

    expect(metrics.isDirectCount).toBe(true);
    expect(metrics.missingConversionFactor).toBe(false);
    expect(metrics.hasWeightEstimate).toBe(false);
    expect(metrics.countedUnits).toBe(1800);
    expect(metrics.deltaUnits).toBe(300);
    expect(metrics.netWeight).toBe(0);
    expect(metrics.grossWeight).toBe(0);
  });

  it('FASE 106-BIS (4): rounds countedUnits to integer via Math.round when uom="n" is weighed in kg', () => {
    const pezziMaterial = {
      unitOfMeasure: 'n' as const,
      conversionFactor: 0.047, // 47g per piece
    };

    // 5.0 kg net / 0.047 = 106.382978... -> rounds to 106 integer pieces
    const metricsFloor = computeInventoryMetrics({
      material: pezziMaterial,
      inputQuantity: 5.0,
      inputUnit: 'kg',
      tareWeight: 0,
      theoreticalUnitsAtScan: 100,
    });
    expect(metricsFloor.countedUnits).toBe(106);
    expect(Number.isInteger(metricsFloor.countedUnits)).toBe(true);

    // 5.02 kg net / 0.047 = 106.8085... -> rounds to 107 integer pieces
    const metricsCeil = computeInventoryMetrics({
      material: pezziMaterial,
      inputQuantity: 5.02,
      inputUnit: 'kg',
      tareWeight: 0,
      theoreticalUnitsAtScan: 100,
    });
    expect(metricsCeil.countedUnits).toBe(107);
    expect(Number.isInteger(metricsCeil.countedUnits)).toBe(true);
  });

  it('FASE 106-BIS (5): pending record dynamically unlocks and recalculates once material receives conversion factor', () => {
    const pendingParkedRecord = {
      id: 'rec-parked-1',
      materialId: 'mat-guaina',
      status: 'pending' as const,
      inputUnit: 'kg' as const,
      inputQuantity: 27,
      grossWeight: 27,
      tareWeight: 2,
      netWeight: 25,
      countedUnits: 0,
      theoreticalUnitsAtScan: 80,
      conversionFactor: undefined,
      rapportoKgMt: undefined,
    };

    // Step 1: Material has no factor yet -> parked (missingConversionFactor: true)
    const beforeFactor = resolveRecordMetrics(pendingParkedRecord, {
      unitOfMeasure: 'mt',
      rapportoKgMt: 0,
      conversionFactor: 0,
    });
    expect(beforeFactor.missingConversionFactor).toBe(true);
    expect(beforeFactor.countedUnits).toBe(0);
    expect(beforeFactor.deltaUnits).toBeNull();

    // Step 2: Admin sets rapportoKgMt = 0.25 on rawMaterials -> row unlocks automatically!
    // Net weight = 27 - 2 = 25 kg -> 25 / 0.25 = 100 mt (Delta = +20 mt)
    const afterFactor = resolveRecordMetrics(pendingParkedRecord, {
      unitOfMeasure: 'mt',
      rapportoKgMt: 0.25,
      conversionFactor: 0,
    });
    expect(afterFactor.missingConversionFactor).toBe(false);
    expect(afterFactor.countedUnits).toBe(100);
    expect(afterFactor.deltaUnits).toBe(20);
    expect(resolveRecordCountedUnits(pendingParkedRecord, { unitOfMeasure: 'mt', rapportoKgMt: 0.25 })).toBe(100);
  });

  it('FASE 106-BIS (6): aligns stock-logic.ts hydrateMaterialWithWithdrawals for mt using conversionFactor fallback', () => {
    const mtWithConvFactor: RawMaterial = {
      id: 'mat-mt-conv',
      type: 'GUAINA',
      code: 'GU-TEST',
      description: 'Guaina con fattore in conversionFactor',
      details: {},
      unitOfMeasure: 'mt',
      rapportoKgMt: 0,
      conversionFactor: 0.25,
      currentStockUnits: 100,
      currentWeightKg: 100,
      batches: [
        {
          id: 'b-gu-1',
          date: '2026-01-10T00:00:00.000Z',
          ddt: 'DDT-1',
          lotto: 'LG-1',
          netQuantity: 100,
          grossWeight: 25,
          tareWeight: 0,
        },
      ],
    };

    const hydrated = hydrateMaterialWithWithdrawals(mtWithConvFactor, [
      {
        id: 'w-gu-1',
        jobIds: [],
        jobOrderPFs: [],
        materialId: 'mat-mt-conv',
        materialCode: 'GU-TEST',
        lotto: 'LG-1',
        consumedUnits: 20,
        consumedWeight: 5,
        operatorId: 'op-1',
        withdrawalDate: '2026-02-01T00:00:00.000Z',
        status: 'completed',
      },
    ]);

    expect(hydrated.currentStockUnits).toBe(80);
    expect(hydrated.currentWeightKg).toBe(20); // 80 mt * 0.25 kg/mt = 20 kg
    expect(hydrated.batches[0].currentWeightKg).toBe(20);
  });

  describe('FASE 138: Propagazione Cambio Imballo / Tara in Inventario (KG + Conta Diretta), Nessuna Tara & Storno', () => {
    it('gestisce cambio imballo in modalità KG con delta === 0 (NONE), delta < 0 (WITHDRAWAL) e delta > 0 (ADD_BATCH) senza alterare netQuantity', () => {
      // Materiale in KG: lotto L-CU con carico iniziale 100 kg netti su Bobina Grande (15 kg) -> grossWeight = 115 kg
      // Con 20 kg già scaricati in produzione -> residuo teorico live = 80 kg
      const baseMaterialKg: RawMaterial = {
        id: 'mat-cu-kg',
        type: 'TRECCIA',
        code: 'CU-100',
        description: 'Treccia Rame',
        details: {},
        unitOfMeasure: 'kg',
        currentStockUnits: 80,
        currentWeightKg: 80,
        batches: [
          {
            id: 'b-cu-1',
            date: '2026-03-01T08:00:00.000Z',
            ddt: 'DDT-300',
            lotto: 'L-CU',
            netQuantity: 100,
            grossWeight: 115,
            tareWeight: 15,
            tareName: 'Bobina Grande',
            packagingId: 'pkg-big',
            type: 'CARICO',
          },
        ],
      };

      const prodWithdrawals: MaterialWithdrawal[] = [
        {
          id: 'w-cu-prod',
          jobIds: ['J-1'],
          jobOrderPFs: ['100/PF'],
          materialId: 'mat-cu-kg',
          materialCode: 'CU-100',
          lotto: 'L-CU',
          consumedUnits: 20,
          consumedWeight: 20,
          operatorId: 'op-1',
          withdrawalDate: '2026-03-05T10:00:00.000Z',
          status: 'completed',
        },
      ];

      const hydratedBefore = hydrateMaterialWithWithdrawals(baseMaterialKg, prodWithdrawals);
      const lotBefore = getAggregatedLotsForMaterial(hydratedBefore)[0];
      expect(lotBefore.theoreticalUnits).toBe(80);
      expect(lotBefore.tareWeight).toBe(15);
      expect(lotBefore.packagingId).toBe('pkg-big');

      // --- CASO A: Delta === 0 (NONE) — Operatore pesa 85 kg lordi su Bobina Media (5 kg) -> Netto = 80 kg (Delta = 0)
      const metricsNone = computeInventoryMetrics({
        material: hydratedBefore,
        inputQuantity: 85,
        inputUnit: 'kg',
        tareWeight: 5,
        theoreticalUnitsAtScan: lotBefore.theoreticalUnits,
      });
      expect(metricsNone.netWeight).toBe(80);
      expect(metricsNone.countedUnits).toBe(80);
      expect(metricsNone.deltaUnits).toBe(0);

      const pkgEvalNone = evaluateLotPackagingChange({
        inputQuantity: 85,
        matchingLot: lotBefore,
        newPackagingId: 'pkg-med',
        newTareWeight: 5,
        newTareName: 'Bobina Media',
      });
      expect(pkgEvalNone.packagingChanged).toBe(true);
      expect(pkgEvalNone.previousTareName).toBe('Bobina Grande');
      expect(pkgEvalNone.newTareName).toBe('Bobina Media');

      const updNone = applyPackagingUpdateToLotBatches(
        hydratedBefore.batches,
        'L-CU',
        { packagingId: 'pkg-med', tareWeight: 5, tareName: 'Bobina Media' },
        hydratedBefore
      );
      expect(updNone.updatedBatches[0].netQuantity).toBe(100); // Immutabile!
      expect(updNone.updatedBatches[0].tareWeight).toBe(5);
      expect(updNone.updatedBatches[0].tareName).toBe('Bobina Media');
      expect(updNone.updatedBatches[0].packagingId).toBe('pkg-med');
      expect(updNone.updatedBatches[0].grossWeight).toBe(105); // 100 kg netti originari + 5 kg nuova tara
      expect((updNone.updatedBatches[0] as any).currentQuantity).toBeUndefined(); // Campi runtime strippati

      // --- CASO B: Delta < 0 (WITHDRAWAL) — Operatore pesa 75 kg lordi su Bobina Media (5 kg) -> Netto = 70 kg (Delta = -10)
      const metricsNeg = computeInventoryMetrics({
        material: hydratedBefore,
        inputQuantity: 75,
        inputUnit: 'kg',
        tareWeight: 5,
        theoreticalUnitsAtScan: lotBefore.theoreticalUnits,
      });
      expect(metricsNeg.countedUnits).toBe(70);
      expect(metricsNeg.deltaUnits).toBe(-10);

      const negWithdrawal: MaterialWithdrawal = {
        id: 'w-inv-neg',
        type: 'RETTIFICA_INVENTARIO',
        source: 'inventory_reconciliation',
        jobIds: [],
        jobOrderPFs: [],
        materialId: 'mat-cu-kg',
        materialCode: 'CU-100',
        lotto: 'L-CU',
        consumedUnits: 10,
        consumedWeight: 10,
        operatorId: 'admin',
        withdrawalDate: '2026-03-10T10:00:00.000Z',
        status: 'completed',
      };
      const rehydratedAfterNeg = hydrateMaterialWithWithdrawals(baseMaterialKg, [
        ...prodWithdrawals,
        negWithdrawal,
      ]);
      const updNeg = applyPackagingUpdateToLotBatches(
        rehydratedAfterNeg.batches,
        'L-CU',
        { packagingId: 'pkg-med', tareWeight: 5, tareName: 'Bobina Media' },
        rehydratedAfterNeg
      );
      const finalAfterNeg = hydrateMaterialWithWithdrawals(
        { ...baseMaterialKg, batches: updNeg.updatedBatches },
        [...prodWithdrawals, negWithdrawal]
      );
      expect(finalAfterNeg.currentStockUnits).toBe(70);
      expect(finalAfterNeg.batches[0].netQuantity).toBe(100);
      expect(finalAfterNeg.batches[0].tareWeight).toBe(5);
      expect(finalAfterNeg.batches[0].grossWeight).toBe(105);

      // --- CASO C: Delta > 0 (ADD_BATCH) — Operatore pesa 95 kg lordi su Bobina Media (5 kg) -> Netto = 90 kg (Delta = +10)
      const metricsPos = computeInventoryMetrics({
        material: hydratedBefore,
        inputQuantity: 95,
        inputUnit: 'kg',
        tareWeight: 5,
        theoreticalUnitsAtScan: lotBefore.theoreticalUnits,
      });
      expect(metricsPos.countedUnits).toBe(90);
      expect(metricsPos.deltaUnits).toBe(10);

      const updPos = applyPackagingUpdateToLotBatches(
        hydratedBefore.batches,
        'L-CU',
        { packagingId: 'pkg-med', tareWeight: 5, tareName: 'Bobina Media' },
        hydratedBefore
      );
      const addBatch: RawMaterialBatch = {
        id: 'batch-inv-pos',
        date: '2026-03-10T12:00:00.000Z',
        ddt: 'RETTIFICA-INV',
        type: 'RETTIFICA_INVENTARIO',
        isReturn: true,
        lotto: 'L-CU',
        netQuantity: 10,
        grossWeight: 15, // 10 kg delta + 5 kg tara
        tareWeight: 5,
        tareName: 'Bobina Media',
        packagingId: 'pkg-med',
        isExhausted: false,
      };
      const finalAfterPos = hydrateMaterialWithWithdrawals(
        { ...baseMaterialKg, batches: [...updPos.updatedBatches, addBatch] },
        prodWithdrawals
      );
      expect(finalAfterPos.currentStockUnits).toBe(90);
      expect(finalAfterPos.batches[0].netQuantity).toBe(100);
      expect(finalAfterPos.batches[0].packagingId).toBe('pkg-med');
      const aggAfterPos = getAggregatedLotsForMaterial(finalAfterPos)[0];
      expect(aggAfterPos.tareWeight).toBe(5);
      expect(aggAfterPos.tareName).toBe('Bobina Media');
      expect(aggAfterPos.packagingId).toBe('pkg-med');
    });

    it('gestisce cambio imballo in modalità Conta Diretta N (10 tubi travasati da 80X60 25 kg a SC-P 0.65 kg) mantenendo countedUnits = 10', () => {
      // Materiale a pezzi privo di fattore peso (conversionFactor: null) per verificare anche il fallback grossWeight - tareWeight
      const tubiMaterial: RawMaterial = {
        id: 'mat-tubi',
        type: 'TUBO',
        code: 'TUBO-10',
        description: 'Tubo Rame',
        details: {},
        unitOfMeasure: 'n',
        conversionFactor: null,
        currentStockUnits: 10,
        currentWeightKg: 0,
        batches: [
          {
            id: 'b-tubi-1',
            date: '2026-02-01T08:00:00.000Z',
            ddt: 'DDT-T1',
            lotto: 'L-TUBI-01',
            netQuantity: 10,
            grossWeight: 33, // 8 kg netti storici da DDT + 25 kg pedana
            tareWeight: 25,
            tareName: '80X60(1CP+3CL)',
            packagingId: 'pkg-80x60',
            type: 'CARICO',
          },
        ],
      };

      const hydrated = hydrateMaterialWithWithdrawals(tubiMaterial, []);
      const lotBefore = getAggregatedLotsForMaterial(hydrated)[0];

      // Conta diretta di 10 pezzi (nessuna sottrazione della tara sui pezzi!)
      const metrics = computeInventoryMetrics({
        material: hydrated,
        inputQuantity: 10,
        inputUnit: 'n',
        tareWeight: 0,
        theoreticalUnitsAtScan: lotBefore.theoreticalUnits,
      });
      expect(metrics.isDirectCount).toBe(true);
      expect(metrics.countedUnits).toBe(10);
      expect(metrics.deltaUnits).toBe(0);

      const pkgEval = evaluateLotPackagingChange({
        inputQuantity: 10,
        matchingLot: lotBefore,
        newPackagingId: 'pkg-scp',
        newTareWeight: 0.65,
        newTareName: 'SC-P',
      });
      expect(pkgEval.packagingChanged).toBe(true);
      expect(pkgEval.previousTareName).toBe('80X60(1CP+3CL)');
      expect(pkgEval.newTareName).toBe('SC-P');
      expect(pkgEval.newTareWeight).toBe(0.65);

      // Se invece l'operatore dichiara Lotto Esaurito (0), packagingChanged deve essere false
      const pkgEvalZero = evaluateLotPackagingChange({
        inputQuantity: 0,
        matchingLot: lotBefore,
        newPackagingId: 'pkg-scp',
        newTareWeight: 0.65,
        newTareName: 'SC-P',
      });
      expect(pkgEvalZero.packagingChanged).toBe(false);

      // Applicazione cambio imballo sul lotto
      const upd = applyPackagingUpdateToLotBatches(
        hydrated.batches,
        'L-TUBI-01',
        { packagingId: 'pkg-scp', tareWeight: 0.65, tareName: 'SC-P' },
        hydrated
      );
      expect(upd.updatedBatches[0].netQuantity).toBe(10); // Intatto!
      expect(upd.updatedBatches[0].packagingId).toBe('pkg-scp');
      expect(upd.updatedBatches[0].tareName).toBe('SC-P');
      expect(upd.updatedBatches[0].tareWeight).toBe(0.65);
      // Fallback grossWeight: (33 - 25) + 0.65 = 8.65 kg (coerente con data-healing!)
      expect(upd.updatedBatches[0].grossWeight).toBe(8.65);

      const aggAfter = getAggregatedLotsForMaterial(
        { ...tubiMaterial, batches: upd.updatedBatches },
        []
      )[0];
      expect(aggAfter.theoreticalUnits).toBe(10);
      expect(aggAfter.packagingId).toBe('pkg-scp');
      expect(aggAfter.tareName).toBe('SC-P');
      expect(aggAfter.tareWeight).toBe(0.65);
      expect(selectActiveLotBatch(upd.updatedBatches)?.packagingId).toBe('pkg-scp');
    });

    it('gestisce passaggio esplicito a Nessuna Tara (0 kg) senza riesumare la vecchia tara e ripristina esattamente in storno', () => {
      // Lotto con 2 sub-batch: b-old esaurito (con vecchia tara 25 kg) e b-active attivo (con tara 25 kg)
      const multiBatchMaterial: RawMaterial = {
        id: 'mat-multi',
        type: 'BARRA',
        code: 'BR-50',
        description: 'Barra Rame',
        details: {},
        unitOfMeasure: 'kg',
        currentStockUnits: 40,
        currentWeightKg: 40,
        batches: [
          {
            id: 'b-old-exhausted',
            date: '2026-01-10T08:00:00.000Z',
            ddt: 'DDT-OLD',
            lotto: 'L-MULTI',
            netQuantity: 50,
            grossWeight: 75,
            tareWeight: 25,
            tareName: 'Pedana Legno',
            packagingId: 'pkg-pedana',
            isExhausted: true,
            type: 'CARICO',
          },
          {
            id: 'b-active',
            date: '2026-02-15T08:00:00.000Z',
            ddt: 'DDT-NEW',
            lotto: 'L-MULTI',
            netQuantity: 40,
            grossWeight: 65,
            tareWeight: 25,
            tareName: 'Pedana Legno',
            packagingId: 'pkg-pedana',
            isExhausted: false,
            type: 'CARICO_RIENTRO',
          },
        ],
      };

      const withdrawals: MaterialWithdrawal[] = [
        {
          id: 'w-exhaust-first',
          jobIds: [],
          jobOrderPFs: [],
          materialId: 'mat-multi',
          materialCode: 'BR-50',
          lotto: 'L-MULTI',
          consumedUnits: 50,
          consumedWeight: 50,
          operatorId: 'op-1',
          withdrawalDate: '2026-01-20T10:00:00.000Z',
          status: 'completed',
        },
      ];

      const hydrated = hydrateMaterialWithWithdrawals(multiBatchMaterial, withdrawals);
      expect(hydrated.batches[0].isExhausted).toBe(true);
      expect(hydrated.batches[1].isExhausted).toBe(false);

      // Passaggio esplicito a Nessuna Tara ('none' -> 0 kg)
      const upd = applyPackagingUpdateToLotBatches(
        hydrated.batches,
        'L-MULTI',
        { packagingId: 'none', tareWeight: 0, tareName: 'Nessuna Tara' },
        hydrated
      );

      // Solo il sub-batch attivo è stato toccato e salvato nello snapshot
      expect(upd.previousBatchPackagings).toHaveLength(1);
      expect(upd.previousBatchPackagings[0]).toEqual({
        batchId: 'b-active',
        packagingId: 'pkg-pedana',
        tareWeight: 25,
        tareName: 'Pedana Legno',
        grossWeight: 65,
      });

      const updatedActive = upd.updatedBatches.find((b) => b.id === 'b-active')!;
      expect(updatedActive.packagingId).toBeUndefined();
      expect('packagingId' in updatedActive).toBe(false); // Nessuna chiave undefined per Firestore!
      expect(updatedActive.tareWeight).toBe(0);
      expect(updatedActive.tareName).toBe('Nessuna Tara');
      expect(updatedActive.grossWeight).toBe(40); // 40 kg netti + 0 kg tara
      expect(updatedActive.netQuantity).toBe(40);

      // getAggregatedLotsForMaterial espone 0 kg / Nessuna Tara senza riesumare i 25 kg dal sub-batch esaurito!
      const aggNoTare = getAggregatedLotsForMaterial(
        { ...multiBatchMaterial, batches: upd.updatedBatches },
        withdrawals
      )[0];
      expect(aggNoTare.tareWeight).toBe(0);
      expect(aggNoTare.tareName).toBe('Nessuna Tara');
      expect(aggNoTare.packagingId).toBeUndefined();

      // Storno via restoreBatchPackagingsFromSnapshot -> ripristino identico all'originale
      const restoredBatches = restoreBatchPackagingsFromSnapshot(
        upd.updatedBatches,
        upd.previousBatchPackagings
      );
      const restoredActive = restoredBatches.find((b) => b.id === 'b-active')!;
      expect(restoredActive.packagingId).toBe('pkg-pedana');
      expect(restoredActive.tareWeight).toBe(25);
      expect(restoredActive.tareName).toBe('Pedana Legno');
      expect(restoredActive.grossWeight).toBe(65);
      expect(restoredActive.netQuantity).toBe(40);

      const aggRestored = getAggregatedLotsForMaterial(
        { ...multiBatchMaterial, batches: restoredBatches },
        withdrawals
      )[0];
      expect(aggRestored.tareWeight).toBe(25);
      expect(aggRestored.tareName).toBe('Pedana Legno');
      expect(aggRestored.packagingId).toBe('pkg-pedana');
    });

    it('mantiene invariato e attivo il blocco Lordo < Tara (hasNegativeNetWarning)', () => {
      const check = computeInventoryMetrics({
        material: { unitOfMeasure: 'kg', conversionFactor: 1 },
        inputQuantity: 12.0,
        inputUnit: 'kg',
        tareWeight: 25.0,
        theoreticalUnitsAtScan: 40,
      });
      expect(check.hasNegativeNetWarning).toBe(true);
      expect(check.isAnomaly).toBe(true);
      expect(check.netWeight).toBe(0);
    });
  });

  describe('Isolamento Contatore Totale Lotti Attivi per Campagna (evaluateLotsForInventorySession)', () => {
    const newOpenSession = {
      id: 'sess-2026-dic',
      name: 'Inventario Dicembre 2026',
      year: 2026,
      status: 'OPEN' as const,
      scope: 'FULL' as const,
      openedAt: '2026-12-16T08:00:00.000Z',
      closedAt: null,
    };

    const baseLotsFixture = [
      {
        materialId: 'm-1',
        materialCode: 'CU-10',
        materialDescription: 'Rame 10',
        materialType: 'TRECCIA',
        uom: 'kg' as const,
        lotto: 'L-ATTIVO-1',
        normLotto: 'L-ATTIVO-1',
        initialUnits: 50,
        theoreticalUnits: 32.5,
        theoreticalWeightKg: 32.5,
        tareWeight: 2,
        latestDate: '2026-06-01T08:00:00.000Z',
        lotLoadDate: '2026-06-01T08:00:00.000Z',
        lotLoadYear: 2026,
        isExhausted: false,
        batchCount: 1,
      },
      {
        materialId: 'm-2',
        materialCode: 'CU-20',
        materialDescription: 'Rame 20',
        materialType: 'TRECCIA',
        uom: 'kg' as const,
        lotto: 'L-ESAURITO-OLD',
        normLotto: 'L-ESAURITO-OLD',
        initialUnits: 40,
        theoreticalUnits: 0,
        theoreticalWeightKg: 0,
        tareWeight: 0,
        latestDate: '2025-12-10T08:00:00.000Z',
        lotLoadDate: '2025-12-10T08:00:00.000Z',
        lotLoadYear: 2025,
        isExhausted: true,
        batchCount: 1,
      },
    ];

    it('esclude da allActiveLots i lotti a giacenza 0 battuti solo in campagne precedenti (totalLots === unscannedCount a 0 rilevazioni) e preserva includePreviousPending', () => {
      const oldRecords = [
        {
          id: 'rec-old-approved',
          materialId: 'm-2',
          materialCode: 'CU-20',
          lotto: 'L-ESAURITO-OLD',
          sessionId: 'sess-2025',
          status: 'approved' as const,
          recordedAt: '2025-12-15T10:00:00.000Z',
        },
        {
          id: 'rec-old-pending',
          materialId: 'm-2',
          materialCode: 'CU-20',
          lotto: 'L-ESAURITO-OLD',
          sessionId: 'sess-2025',
          status: 'pending' as const,
          recordedAt: '2025-12-16T10:00:00.000Z',
        },
      ];

      const evaluated = evaluateLotsForInventorySession({
        baseLots: baseLotsFixture,
        records: oldRecords,
        session: newOpenSession,
        includePreviousPending: true,
      });

      // Solo il lotto realmente attivo (> 0.001) entra in allActiveLots -> allineato 1:1 con unscannedLots
      expect(evaluated.allActiveLots).toHaveLength(1);
      expect(evaluated.allActiveLots[0].lotto).toBe('L-ATTIVO-1');
      expect(evaluated.unscannedLots).toHaveLength(1);
      expect(evaluated.allActiveLots.length).toBe(evaluated.unscannedLots.length);

      // L'opzione includePreviousPending continua a mostrare in Tab 2 il record pendente della campagna precedente
      expect(evaluated.sessionRecords).toHaveLength(0);
      expect(evaluated.recordsForTab2.map((r) => r.id)).toEqual(['rec-old-pending']);
    });

    it('include in allActiveLots un lotto a giacenza 0 non appena riceve una rilevazione nella campagna corrente (latestRecord !== null)', () => {
      const currentSessionRecords = [
        {
          id: 'rec-curr-reintegro',
          materialId: 'm-2',
          materialCode: 'CU-20',
          lotto: 'L-ESAURITO-OLD',
          sessionId: 'sess-2026-dic',
          status: 'pending' as const,
          recordedAt: '2026-12-16T09:10:00.000Z',
        },
      ];

      const evaluated = evaluateLotsForInventorySession({
        baseLots: baseLotsFixture,
        records: currentSessionRecords,
        session: newOpenSession,
      });

      expect(evaluated.allActiveLots).toHaveLength(2);
      const scannedZeroLot = evaluated.allActiveLots.find((l) => l.lotto === 'L-ESAURITO-OLD');
      expect(scannedZeroLot).toBeDefined();
      expect(scannedZeroLot?.latestRecord?.id).toBe('rec-curr-reintegro');
      expect(scannedZeroLot?.scanStatus).toBe('SCANNED_PENDING');
      // Il lotto attivo non ancora battuto resta l'unico in Tab 3 (unscannedLots)
      expect(evaluated.unscannedLots.map((l) => l.lotto)).toEqual(['L-ATTIVO-1']);
    });
  });

  describe('Compensazione Deficit Storico FIFO su Reintegro Positivo (computePositiveAdjustmentBatchPlan)', () => {
    it('compensa il deficit FIFO storico (caricati 100, scaricati 105, residuo clampato 0 -> contato 12.00 = sub-batch 17.00, post-idratazione esatto 12.00 e isExhausted: false)', () => {
      const material: RawMaterial = {
        id: 'mat-fifo-deficit',
        code: 'B0069-25',
        description: 'Materiale con deficit FIFO',
        type: 'TRECCIA',
        unitOfMeasure: 'kg',
        currentStockUnits: 0,
        currentWeightKg: 0,
        details: {},
        batches: [
          {
            id: 'b-init',
            lotto: 'B0069-25',
            date: '2026-01-10T08:00:00.000Z',
            ddt: 'DDT-10',
            netQuantity: 100,
            grossWeight: 100,
            tareWeight: 0,
            isExhausted: true,
          },
        ],
      };
      const withdrawals: MaterialWithdrawal[] = [
        {
          id: 'w-over',
          type: 'PRODUZIONE',
          source: 'production',
          materialId: 'mat-fifo-deficit',
          materialCode: 'B0069-25',
          lotto: 'B0069-25',
          consumedUnits: 105,
          consumedWeight: 105,
          operatorId: 'op-1',
          operatorName: 'Mario',
          withdrawalDate: '2026-02-01T10:00:00.000Z',
          jobIds: ['j-1'],
          jobOrderPFs: ['100/PF'],
        },
        {
          id: 'w-cancelled-ignored',
          type: 'PRODUZIONE',
          source: 'production',
          status: 'cancelled',
          materialId: 'mat-fifo-deficit',
          materialCode: 'B0069-25',
          lotto: 'B0069-25',
          consumedUnits: 50,
          consumedWeight: 50,
          operatorId: 'op-1',
          operatorName: 'Mario',
          withdrawalDate: '2026-02-02T10:00:00.000Z',
          jobIds: ['j-1'],
          jobOrderPFs: ['100/PF'],
        },
      ];

      const plan = computePositiveAdjustmentBatchPlan({
        batches: material.batches,
        withdrawals,
        lotto: 'B0069-25',
        targetCountedUnits: 12.0,
        delta: 12.0,
      });

      expect(plan.unclampedLotBalance).toBe(-5);
      expect(plan.deficitCompensatedUnits).toBe(5);
      expect(plan.batchNetQuantity).toBe(17);

      const newBatch: RawMaterialBatch = {
        id: 'batch-inv-ssot-rec-1',
        inventoryRecordId: 'rec-1',
        date: '2026-12-16T10:00:00.000Z',
        ddt: 'RETTIFICA-INV',
        type: 'RETTIFICA_INVENTARIO',
        isReturn: true,
        lotto: 'B0069-25',
        netQuantity: plan.batchNetQuantity,
        grossWeight: plan.batchNetQuantity,
        tareWeight: 0,
        isExhausted: false,
      };

      const hydratedAfter = hydrateMaterialWithWithdrawals(
        { ...material, batches: [...(material.batches || []), newBatch] },
        withdrawals
      );
      const lotsAfter = getAggregatedLotsForMaterial(hydratedAfter);
      expect(lotsAfter).toHaveLength(1);
      expect(lotsAfter[0].theoreticalUnits).toBe(12);
      expect(lotsAfter[0].isExhausted).toBe(false);
    });

    it('su lotto normale senza deficit (residuo 4.40, contato 5.00 -> delta +0.60) aggiunge esattamente +0.60 portando a 5.00', () => {
      const material: RawMaterial = {
        id: 'mat-normal',
        code: 'CU-NORM',
        description: 'Materiale normale',
        type: 'TRECCIA',
        unitOfMeasure: 'kg',
        currentStockUnits: 4.4,
        currentWeightKg: 4.4,
        details: {},
        batches: [
          {
            id: 'b-1',
            lotto: 'L-NORM',
            date: '2026-01-10T08:00:00.000Z',
            ddt: 'DDT-11',
            netQuantity: 10,
            grossWeight: 10,
            tareWeight: 0,
            isExhausted: false,
          },
        ],
      };
      const withdrawals: MaterialWithdrawal[] = [
        {
          id: 'w-1',
          type: 'PRODUZIONE',
          source: 'production',
          materialId: 'mat-normal',
          materialCode: 'CU-NORM',
          lotto: 'L-NORM',
          consumedUnits: 5.6,
          consumedWeight: 5.6,
          operatorId: 'op-1',
          operatorName: 'Mario',
          withdrawalDate: '2026-02-01T10:00:00.000Z',
          jobIds: ['j-1'],
          jobOrderPFs: ['101/PF'],
        },
      ];

      const plan = computePositiveAdjustmentBatchPlan({
        batches: material.batches,
        withdrawals,
        lotto: 'L-NORM',
        targetCountedUnits: 5.0,
        delta: 0.6,
      });

      expect(plan.unclampedLotBalance).toBe(4.4);
      expect(plan.deficitCompensatedUnits).toBe(0);
      expect(plan.batchNetQuantity).toBe(0.6);

      const newBatch: RawMaterialBatch = {
        id: 'batch-inv-ssot-rec-2',
        inventoryRecordId: 'rec-2',
        date: '2026-12-16T10:00:00.000Z',
        ddt: 'RETTIFICA-INV',
        type: 'RETTIFICA_INVENTARIO',
        isReturn: true,
        lotto: 'L-NORM',
        netQuantity: plan.batchNetQuantity,
        grossWeight: plan.batchNetQuantity,
        tareWeight: 0,
        isExhausted: false,
      };

      const hydratedAfter = hydrateMaterialWithWithdrawals(
        { ...material, batches: [...(material.batches || []), newBatch] },
        withdrawals
      );
      const lotsAfter = getAggregatedLotsForMaterial(hydratedAfter);
      expect(lotsAfter[0].theoreticalUnits).toBe(5);
      expect(lotsAfter[0].isExhausted).toBe(false);
    });
  });
});

