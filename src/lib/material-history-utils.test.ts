import { describe, it, expect } from 'vitest';
import { buildMaterialHistoryMovements } from './material-history-utils';
import type { InventoryRecord, MaterialWithdrawal, RawMaterialBatch } from '@/types';

describe('FASE 145-B: material-history-utils', () => {
  const sampleBatches: RawMaterialBatch[] = [
    {
      id: 'b-carico',
      lotto: 'L-100',
      date: '2026-10-01T08:00:00.000Z',
      ddt: 'DDT-10',
      netQuantity: 100,
      grossWeight: 102,
      tareWeight: 2,
      type: 'CARICO',
      isReturn: false,
    },
    {
      id: 'b-rientro',
      lotto: 'L-100',
      date: '2026-10-05T09:00:00.000Z',
      ddt: 'RESO-1',
      netQuantity: 15,
      grossWeight: 15,
      tareWeight: 0,
      type: 'CARICO_RIENTRO',
      isReturn: true,
    },
    {
      id: 'batch-inv-ssot-rec1',
      inventoryRecordId: 'rec1',
      lotto: 'L-100',
      date: '2026-10-10T10:00:00.000Z',
      ddt: 'RETTIFICA-INV',
      netQuantity: 5,
      grossWeight: 5,
      tareWeight: 0,
      type: 'RETTIFICA_INVENTARIO',
      isReturn: true,
    },
  ];

  const sampleWithdrawals: MaterialWithdrawal[] = [
    {
      id: 'w-scarico',
      materialId: 'm1',
      materialCode: 'C1',
      lotto: 'L-100',
      consumedUnits: 40,
      consumedWeight: 40,
      operatorId: 'op1',
      operatorName: 'Mario',
      withdrawalDate: new Date('2026-10-03T08:00:00.000Z'),
      jobIds: ['j1'],
      jobOrderPFs: ['500/PF'],
      source: 'production',
    },
    {
      id: 'w-inv-ssot-rec2',
      materialId: 'm1',
      materialCode: 'C1',
      lotto: 'L-100',
      consumedUnits: 3,
      consumedWeight: 3,
      operatorId: 'admin',
      operatorName: 'Rettifica Inventario SSoT',
      withdrawalDate: { _seconds: 1791712800, _nanoseconds: 0 },
      jobIds: [],
      jobOrderPFs: [],
      source: 'inventory_reconciliation',
      type: 'RETTIFICA_INVENTARIO',
      inventoryRecordId: 'rec2',
    },
    {
      id: 'w-adj-pos',
      materialId: 'm1',
      materialCode: 'C1',
      lotto: 'L-100',
      consumedUnits: -4,
      consumedWeight: -4,
      operatorId: 'admin',
      withdrawalDate: '2026-10-08T12:00:00.000Z',
      jobIds: [],
      jobOrderPFs: [],
      source: 'adjustment',
      notes: 'Rettifica manuale stock (Aumento)',
    },
    {
      id: 'w-adj-neg',
      materialId: 'm1',
      materialCode: 'C1',
      lotto: 'L-100',
      consumedUnits: 2,
      consumedWeight: 2,
      operatorId: 'admin',
      withdrawalDate: '2026-10-09T12:00:00.000Z',
      jobIds: [],
      jobOrderPFs: [],
      source: 'adjustment',
      notes: 'Rettifica manuale stock (Diminuzione)',
    },
    {
      id: 'w-cancelled',
      status: 'cancelled',
      materialId: 'm1',
      materialCode: 'C1',
      lotto: 'L-100',
      consumedUnits: 50,
      consumedWeight: 50,
      operatorId: 'op1',
      withdrawalDate: 'invalid-date-value',
      jobIds: ['j2'],
      jobOrderPFs: ['999/PF'],
      source: 'production',
    },
  ];

  it('distingue tutti i tipi movimento e quadra Carico / Scarico / Saldo escludendo i cancelled di default', () => {
    const res = buildMaterialHistoryMovements({
      batches: sampleBatches,
      withdrawals: sampleWithdrawals,
      unitOfMeasure: 'kg',
    });

    const kinds = res.movements.map((m) => m.kind);
    expect(kinds).toContain('CARICO');
    expect(kinds).toContain('RIENTRO');
    expect(kinds).toContain('RETTIFICA_INVENTARIO_POS');
    expect(kinds).toContain('RETTIFICA_INVENTARIO_NEG');
    expect(kinds).toContain('AGGIUSTAMENTO_POS');
    expect(kinds).toContain('AGGIUSTAMENTO_NEG');
    expect(kinds).toContain('SCARICO');
    expect(res.movements.find((m) => m.id === 'w-cancelled')).toBeUndefined();

    // Aggiustamento (+) con consumedUnits: -4 ha segno positivo (+4) e non è mai 'SCARICO'
    const adjPos = res.movements.find((m) => m.id === 'w-adj-pos')!;
    expect(adjPos.signedQuantity).toBe(4);
    expect(adjPos.badgeLabel).toBe('Aggiustamento (+)');

    // Rettifiche inventario non hanno canDelete attivo
    expect(res.movements.find((m) => m.id === 'batch-inv-ssot-rec1')?.canDelete).toBe(false);
    expect(res.movements.find((m) => m.id === 'w-inv-ssot-rec2')?.canDelete).toBe(false);

    // Somme: Carichi (100 + 15 + 5 + 4) = 124; Scarichi (40 + 3 + 2) = 45; Saldo = 79
    expect(res.totalLoaded).toBe(124);
    expect(res.totalWithdrawn).toBe(45);
    expect(res.balance).toBe(79);
    expect(res.hasFifoDeficit).toBe(false);
    expect(res.cancelledCount).toBe(1);
  });

  it('include i movimenti cancelled solo con includeCancelled: true senza modificare totali né crashare su date invalide', () => {
    const res = buildMaterialHistoryMovements({
      batches: sampleBatches,
      withdrawals: sampleWithdrawals,
      unitOfMeasure: 'kg',
      includeCancelled: true,
    });

    const cancelledMov = res.movements.find((m) => m.id === 'w-cancelled');
    expect(cancelledMov).toBeDefined();
    expect(cancelledMov?.isCancelled).toBe(true);
    expect(cancelledMov?.canDelete).toBe(false);
    expect(cancelledMov?.dateIso).toBe('');

    // I totali restano invariati
    expect(res.totalLoaded).toBe(124);
    expect(res.totalWithdrawn).toBe(45);
    expect(res.balance).toBe(79);
  });

  it('gestisce scarichi legacy in KG con consumedUnits = 0 e segnala eventuale deficit storico FIFO', () => {
    const legacyRes = buildMaterialHistoryMovements({
      batches: [
        {
          id: 'b1',
          lotto: 'L-LEG',
          date: '2026-01-01T00:00:00.000Z',
          ddt: 'D1',
          netQuantity: 10,
          grossWeight: 10,
          tareWeight: 0,
        },
      ],
      withdrawals: [
        {
          id: 'w-legacy',
          materialId: 'm1',
          materialCode: 'C1',
          lotto: 'L-LEG',
          consumedUnits: 0,
          consumedWeight: 14,
          operatorId: 'op1',
          withdrawalDate: '2026-01-02T00:00:00.000Z',
          jobIds: ['j1'],
          jobOrderPFs: ['10/PF'],
        },
      ],
      unitOfMeasure: 'kg',
    });

    expect(legacyRes.totalLoaded).toBe(10);
    expect(legacyRes.totalWithdrawn).toBe(14);
    expect(legacyRes.balance).toBe(-4);
    expect(legacyRes.hasFifoDeficit).toBe(true);
  });

  it('classifica un vecchio batch con ddt: "INVENTARIO" (senza marcatori SSoT) come Carico e non Rettifica Inventario (+)', () => {
    const legacyInitialBatch: RawMaterialBatch = {
      id: 'batch-1766000000',
      lotto: 'L-2025-OLD',
      date: '2025-12-18T08:00:00.000Z',
      ddt: 'INVENTARIO',
      netQuantity: 25,
      grossWeight: 25,
      tareWeight: 0,
      type: 'CARICO',
      isReturn: false,
    };

    const res = buildMaterialHistoryMovements({
      batches: [legacyInitialBatch],
      withdrawals: [],
      unitOfMeasure: 'kg',
    });

    expect(res.movements).toHaveLength(1);
    expect(res.movements[0].kind).toBe('CARICO');
    expect(res.movements[0].badgeLabel).toBe('Carico');
    expect(res.movements[0].description).toContain('DDT: INVENTARIO');
    expect(res.movements[0].canDelete).toBe(true);
  });

  it('genera la riga punto fermo Verifica Inventario per record approvati Delta = 0 senza alterare Carico/Scarico/Saldo, e non duplica i Delta != 0', () => {
    const batches: RawMaterialBatch[] = [
      {
        id: 'b-init',
        lotto: 'L-CHK',
        date: '2026-10-01T08:00:00.000Z',
        ddt: 'DDT-1',
        netQuantity: 10,
        grossWeight: 10,
        tareWeight: 0,
      },
      {
        id: 'batch-inv-ssot-rec-pos',
        inventoryRecordId: 'rec-pos',
        type: 'RETTIFICA_INVENTARIO',
        lotto: 'L-CHK',
        date: '2026-10-20T09:00:00.000Z',
        ddt: 'RETTIFICA-INV',
        netQuantity: 2,
        grossWeight: 2,
        tareWeight: 0,
      },
    ];
    const withdrawals: MaterialWithdrawal[] = [
      {
        id: 'w-1',
        materialId: 'm1',
        materialCode: 'C1',
        lotto: 'L-CHK',
        consumedUnits: 0.4,
        consumedWeight: 0.4,
        operatorId: 'op1',
        withdrawalDate: '2026-10-05T10:00:00.000Z',
        jobIds: ['j1'],
        jobOrderPFs: ['10/PF'],
      },
    ];

    const invRecords: Partial<InventoryRecord>[] = [
      {
        id: 'rec-zero',
        materialId: 'm1',
        lotto: 'L-CHK',
        status: 'approved',
        ledgerActionType: 'NONE',
        deltaApplied: 0,
        countedUnits: 9.6,
        recordedAt: '2026-10-12T14:30:00.000Z',
        approvedAt: '2026-10-13T08:00:00.000Z',
        operatorName: 'Claudio',
        sessionName: 'Inventario Ottobre 2026',
      },
      {
        id: 'rec-pos',
        materialId: 'm1',
        lotto: 'L-CHK',
        status: 'approved',
        ledgerActionType: 'ADD_BATCH',
        deltaApplied: 2,
        countedUnits: 11.6,
        recordedAt: '2026-10-20T09:00:00.000Z',
        operatorName: 'Claudio',
      },
      {
        id: 'rec-pending-ignored',
        materialId: 'm1',
        lotto: 'L-CHK',
        status: 'pending',
        ledgerActionType: 'NONE',
        deltaApplied: 0,
        countedUnits: 9.6,
        recordedAt: '2026-10-22T09:00:00.000Z',
      },
    ];

    const res = buildMaterialHistoryMovements({
      batches,
      withdrawals,
      inventoryRecords: invRecords,
      unitOfMeasure: 'kg',
    });

    // 4 righe: Rettifica(+), Verifica Inventario (in mezzo cronologicamente!), Scarico, Carico
    expect(res.movements.map((m) => m.id)).toEqual([
      'batch-inv-ssot-rec-pos',
      'rec-zero',
      'w-1',
      'b-init',
    ]);

    const checkRow = res.movements[1];
    expect(checkRow.kind).toBe('INVENTORY_CHECK');
    expect(checkRow.badgeLabel).toBe('Verifica Inventario');
    expect(checkRow.signedQuantity).toBe(0);
    expect(checkRow.canDelete).toBe(false);
    expect(checkRow.dateIso).toBe('2026-10-12T14:30:00.000Z');
    expect(checkRow.description).toBe(
      'Allineato a 9.60 KG • Op: Claudio • Inventario Ottobre 2026'
    );

    // Totali invariati (Verifica Inventario = 0)
    expect(res.totalLoaded).toBe(12);
    expect(res.totalWithdrawn).toBe(0.4);
    expect(res.balance).toBe(11.6);
  });

  it('record legacy 2025 (senza ledgerActionType/delta) affiancato a batch iniziale INVENTARIO produce 1 sola riga Carico e nessun falso Verifica Inventario', () => {
    const legacy2025Batch: RawMaterialBatch = {
      id: 'batch-1766044800000',
      inventoryRecordId: 'inv-2025-old',
      lotto: 'L-2025',
      date: '2025-12-18T08:00:00.000Z',
      ddt: 'INVENTARIO',
      netQuantity: 12.5,
      grossWeight: 12.5,
      tareWeight: 0,
    };
    const legacy2025Record: Partial<InventoryRecord> = {
      id: 'inv-2025-old',
      materialId: 'm1',
      lotto: 'L-2025',
      status: 'approved',
      inputQuantity: 12.5,
      recordedAt: '2025-12-18T08:00:00.000Z',
      operatorName: 'Operatore 2025',
    };

    const res = buildMaterialHistoryMovements({
      batches: [legacy2025Batch],
      withdrawals: [],
      inventoryRecords: [legacy2025Record],
      unitOfMeasure: 'kg',
    });

    expect(res.movements).toHaveLength(1);
    expect(res.movements[0].kind).toBe('CARICO');
    expect(res.movements[0].badgeLabel).toBe('Carico');
    expect(res.movements[0].description).toContain('Carico Inventario Iniziale');
    expect(res.movements[0].description).toContain('DDT: INVENTARIO');
    expect(res.totalLoaded).toBe(12.5);
    expect(res.balance).toBe(12.5);
  });
});

