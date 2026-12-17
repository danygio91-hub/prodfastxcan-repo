import { describe, it, expect } from 'vitest';
import { buildMaterialHistoryMovements } from './material-history-utils';
import type { MaterialWithdrawal, RawMaterialBatch } from '@/types';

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
});

