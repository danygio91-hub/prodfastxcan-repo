import { describe, it, expect } from 'vitest';
import {
  filterWithdrawalsForReport,
  getWithdrawalProvenanceInfo,
  isCancelledWithdrawal,
  isInventoryAdjustmentWithdrawal,
} from './withdrawal-report-utils';
import type { MaterialWithdrawal } from '@/types';

describe('Isolamento Rettifiche Inventario & Storni nei Report Prelievi', () => {
  const sampleWithdrawals: MaterialWithdrawal[] = [
    {
      id: 'w-prod',
      type: 'PRODUZIONE',
      source: 'production',
      materialId: 'm-1',
      materialCode: 'MAT-1',
      lotto: 'L-1',
      consumedUnits: 10,
      consumedWeight: 10,
      operatorId: 'op-1',
      operatorName: 'Mario',
      withdrawalDate: '2026-12-16T08:00:00.000Z',
      jobIds: ['job-1'],
      jobOrderPFs: ['100/PF'],
    },
    {
      id: 'w-manual',
      type: 'MANUALE',
      source: 'manual',
      materialId: 'm-1',
      materialCode: 'MAT-1',
      lotto: 'L-1',
      consumedUnits: 2,
      consumedWeight: 2,
      operatorId: 'op-1',
      operatorName: 'Mario',
      withdrawalDate: '2026-12-16T09:00:00.000Z',
      jobIds: [],
      jobOrderPFs: ['SCARICO_MANUALE'],
    },
    {
      id: 'w-inv-adj-source',
      type: 'RETTIFICA_INVENTARIO',
      source: 'inventory_reconciliation',
      materialId: 'm-1',
      materialCode: 'MAT-1',
      lotto: 'L-1',
      consumedUnits: 3,
      consumedWeight: 3,
      operatorId: 'admin-1',
      operatorName: 'Rettifica Inventario SSoT',
      withdrawalDate: '2026-12-16T10:00:00.000Z',
      jobIds: [],
      jobOrderPFs: [],
    },
    {
      id: 'w-inv-adj-type-only',
      type: 'RETTIFICA_INVENTARIO',
      materialId: 'm-1',
      materialCode: 'MAT-1',
      lotto: 'L-2',
      consumedUnits: 1.5,
      consumedWeight: 1.5,
      operatorId: 'admin-1',
      operatorName: 'Rettifica Inventario SSoT',
      withdrawalDate: '2026-12-16T10:30:00.000Z',
      jobIds: [],
      jobOrderPFs: [],
    },
    {
      id: 'w-cancelled',
      type: 'RETTIFICA_INVENTARIO',
      source: 'inventory_reconciliation',
      status: 'cancelled',
      materialId: 'm-1',
      materialCode: 'MAT-1',
      lotto: 'L-1',
      consumedUnits: 3,
      consumedWeight: 3,
      operatorId: 'admin-1',
      operatorName: 'Rettifica Inventario SSoT',
      withdrawalDate: '2026-12-16T11:00:00.000Z',
      jobIds: [],
      jobOrderPFs: [],
    },
  ];

  it('esclude sempre status === cancelled e di default esclude le rettifiche inventario', () => {
    const defaultFiltered = filterWithdrawalsForReport(sampleWithdrawals);
    expect(defaultFiltered.map((w) => w.id)).toEqual(['w-prod', 'w-manual']);
  });

  it('include le rettifiche inventario solo con includeInventoryAdjustments: true, mantenendo esclusi gli storni cancelled', () => {
    const withAdj = filterWithdrawalsForReport(sampleWithdrawals, {
      includeInventoryAdjustments: true,
    });
    expect(withAdj.map((w) => w.id)).toEqual([
      'w-prod',
      'w-manual',
      'w-inv-adj-source',
      'w-inv-adj-type-only',
    ]);
    expect(isCancelledWithdrawal(sampleWithdrawals[4])).toBe(true);
    expect(isInventoryAdjustmentWithdrawal(sampleWithdrawals[2])).toBe(true);
    expect(isInventoryAdjustmentWithdrawal(sampleWithdrawals[3])).toBe(true);
  });

  it('etichetta sempre le rettifiche inventario come "Rettifica Inventario" e MAI come "Scarico Manuale" anche con jobIds vuoto', () => {
    const invProv1 = getWithdrawalProvenanceInfo(sampleWithdrawals[2]);
    expect(invProv1.kind).toBe('inventory_adjustment');
    expect(invProv1.label).toBe('Rettifica Inventario');
    expect(invProv1.label).not.toBe('Scarico Manuale');

    const invProv2 = getWithdrawalProvenanceInfo(sampleWithdrawals[3]);
    expect(invProv2.kind).toBe('inventory_adjustment');
    expect(invProv2.label).toBe('Rettifica Inventario');

    const manualProv = getWithdrawalProvenanceInfo(sampleWithdrawals[1]);
    expect(manualProv.kind).toBe('manual');
    expect(manualProv.label).toBe('Scarico Manuale');

    const prodProv = getWithdrawalProvenanceInfo(sampleWithdrawals[0]);
    expect(prodProv.kind).toBe('production');
    expect(prodProv.label).toBe('Scarico Produzione');
  });
});

