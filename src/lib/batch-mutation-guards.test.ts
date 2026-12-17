import { describe, it, expect } from 'vitest';
import {
  applySubBatchUpdateWithGuards,
  buildAggregatedReturnBatchOptions,
  buildAppendOnlyReturnBatch,
  convertBatchQuantityStrictly,
  normalizeBatchPackagingFields,
  parseStrictFiniteNumber,
  validateDeleteBatchGuard,
  validateDeleteWithdrawalGuard,
  validateRawMaterialDeletionReferences,
} from './batch-mutation-guards';
import { hydrateMaterialWithWithdrawals } from './stock-logic';
import type { MaterialWithdrawal, RawMaterial, RawMaterialBatch } from '@/types';
import type { GlobalSettings } from './settings-types';

const sampleSettings: Partial<GlobalSettings> = {
  rawMaterialTypes: [
    {
      id: 'TRECCIA',
      label: 'Treccia',
      defaultUnit: 'mt',
      hasConversion: true,
      conversionType: 'kg/mt',
    },
    {
      id: 'COMPONENT',
      label: 'Componente',
      defaultUnit: 'n',
      hasConversion: false,
    },
    {
      id: 'RACCORDO',
      label: 'Raccordo',
      defaultUnit: 'n',
      hasConversion: true,
      conversionType: 'kg/unit',
    },
  ],
};

describe('FASE 145-A: batch-mutation-guards', () => {
  describe('validateDeleteBatchGuard', () => {
    it('blocca l’eliminazione di sub-batch generati da rettifica inventario (inventoryRecordId / batch-inv-ssot- / RETTIFICA_INVENTARIO)', () => {
      const batches: RawMaterialBatch[] = [
        {
          id: 'batch-inv-ssot-rec1',
          inventoryRecordId: 'rec1',
          type: 'RETTIFICA_INVENTARIO',
          lotto: 'L-INV',
          date: '2026-12-10T08:00:00.000Z',
          ddt: 'RETTIFICA-INV',
          netQuantity: 10,
          grossWeight: 10,
          tareWeight: 0,
        },
        {
          id: 'batch-type-only',
          type: 'RETTIFICA_INVENTARIO',
          lotto: 'L-INV-2',
          date: '2026-12-10T08:00:00.000Z',
          ddt: 'RETTIFICA-INV',
          netQuantity: 5,
          grossWeight: 5,
          tareWeight: 0,
        },
      ];

      const res1 = validateDeleteBatchGuard({
        batches,
        withdrawals: [],
        batchId: 'batch-inv-ssot-rec1',
      });
      expect(res1.ok).toBe(false);
      if (!res1.ok) {
        expect(res1.error).toContain('Storno nel Registro Inventario');
      }

      const res2 = validateDeleteBatchGuard({
        batches,
        withdrawals: [],
        batchId: 'batch-type-only',
      });
      expect(res2.ok).toBe(false);
    });

    it('blocca l’eliminazione se la rimozione porterebbe il lotto sotto gli scarichi attivi (ignorando i cancelled)', () => {
      const batches: RawMaterialBatch[] = [
        {
          id: 'b-1',
          lotto: 'L100',
          date: '2026-10-01T08:00:00.000Z',
          ddt: 'DDT-1',
          netQuantity: 50,
          grossWeight: 50,
          tareWeight: 0,
          currentQuantity: 20,
        },
        {
          id: 'b-2',
          lotto: 'L100',
          date: '2026-10-05T08:00:00.000Z',
          ddt: 'DDT-2',
          netQuantity: 30,
          grossWeight: 30,
          tareWeight: 0,
          currentQuantity: 30,
        },
      ];
      const withdrawals: MaterialWithdrawal[] = [
        {
          id: 'w-1',
          materialId: 'm1',
          materialCode: 'C1',
          lotto: 'L100',
          consumedUnits: 35,
          consumedWeight: 35,
          operatorId: 'op1',
          withdrawalDate: '2026-10-06T08:00:00.000Z',
          jobIds: ['j1'],
          jobOrderPFs: ['100/PF'],
        },
        {
          id: 'w-cancelled',
          status: 'cancelled',
          materialId: 'm1',
          materialCode: 'C1',
          lotto: 'L100',
          consumedUnits: 40,
          consumedWeight: 40,
          operatorId: 'op1',
          withdrawalDate: '2026-10-07T08:00:00.000Z',
          jobIds: ['j2'],
          jobOrderPFs: ['101/PF'],
        },
      ];

      // Rimuovendo b-1 (50) resterebbero 30 < 35 scaricati -> BLOCCATO
      const blocked = validateDeleteBatchGuard({
        batches,
        withdrawals,
        batchId: 'b-1',
      });
      expect(blocked.ok).toBe(false);

      // Rimuovendo b-2 (30) restano 50 >= 35 scaricati -> CONSENTITO e strippa campi derivati
      const allowed = validateDeleteBatchGuard({
        batches,
        withdrawals,
        batchId: 'b-2',
      });
      expect(allowed.ok).toBe(true);
      if (allowed.ok) {
        expect(allowed.updatedBatches).toHaveLength(1);
        expect((allowed.updatedBatches[0] as any).currentQuantity).toBeUndefined();
      }
    });
  });

  describe('validateDeleteWithdrawalGuard', () => {
    it('blocca lo storno diretto di movimenti w-inv-ssot-... / inventory_reconciliation', () => {
      const res = validateDeleteWithdrawalGuard({
        withdrawal: {
          id: 'w-inv-ssot-rec99',
          source: 'inventory_reconciliation',
          type: 'RETTIFICA_INVENTARIO',
          inventoryRecordId: 'rec99',
          jobIds: [],
        },
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('Storno nel Registro Inventario');
      }
    });

    it('usa soft_cancel su prelievi legati a commesse/sessioni chiuse e blocca su sessione aperta', () => {
      const jobRes = validateDeleteWithdrawalGuard({
        withdrawal: {
          id: 'w-job-1',
          source: 'production',
          jobIds: ['job-1'],
        },
      });
      expect(jobRes).toEqual({ ok: true, mode: 'soft_cancel' });

      const openSessRes = validateDeleteWithdrawalGuard({
        withdrawal: {
          id: 'w-sess-1',
          source: 'session',
          sessionId: 'sess-open',
          jobIds: [],
        },
        sessionStatus: 'open',
      });
      expect(openSessRes.ok).toBe(false);

      const standaloneRes = validateDeleteWithdrawalGuard({
        withdrawal: {
          id: 'w-manual-1',
          source: 'manual',
          jobIds: [],
        },
      });
      expect(standaloneRes).toEqual({ ok: true, mode: 'delete' });
    });
  });

  describe('applySubBatchUpdateWithGuards & normalizeBatchPackagingFields', () => {
    const existingBatches: RawMaterialBatch[] = [
      {
        id: 'b-orig',
        lotto: 'LOT-A',
        date: '2026-11-01T08:00:00.000Z',
        ddt: 'DDT-10',
        netQuantity: 100,
        grossWeight: 112,
        tareWeight: 12,
        tareName: 'Bobina Legno',
        packagingId: 'pkg-1',
        currentQuantity: 60,
      },
    ];
    const existingWithdrawals: MaterialWithdrawal[] = [
      {
        id: 'w-1',
        materialId: 'm1',
        materialCode: 'C1',
        lotto: 'LOT-A',
        consumedUnits: 40,
        consumedWeight: 40,
        operatorId: 'op1',
        withdrawalDate: '2026-11-02T08:00:00.000Z',
        jobIds: ['j1'],
        jobOrderPFs: ['200/PF'],
      },
    ];

    it('aggiorna il sub-batch in-place anche con scarichi esistenti (nessuna duplicazione CARICO_RIENTRO) e rimuove packagingId: "none"', () => {
      const res = applySubBatchUpdateWithGuards({
        batches: existingBatches,
        withdrawals: existingWithdrawals,
        batchId: 'b-orig',
        lotto: 'LOT-A',
        dateIso: '2026-11-01T00:00:00.000Z',
        ddt: 'DDT-10-CORR',
        netQuantity: 90,
        grossWeight: 90,
        packagingId: 'none',
        tareWeight: 0,
        tareName: 'Nessuna Tara',
      });

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.updatedBatches).toHaveLength(1);
        expect(res.updatedBatch.id).toBe('b-orig');
        expect(res.updatedBatch.netQuantity).toBe(90);
        expect(res.updatedBatch.tareWeight).toBe(0);
        expect(res.updatedBatch.packagingId).toBeUndefined();
        expect(res.updatedBatch.tareName).toBeUndefined();
        expect((res.updatedBatches[0] as any).currentQuantity).toBeUndefined();
      }
    });

    it('blocca la rinomina del numero lotto quando esistono già scarichi registrati', () => {
      const res = applySubBatchUpdateWithGuards({
        batches: existingBatches,
        withdrawals: existingWithdrawals,
        batchId: 'b-orig',
        lotto: 'LOT-RINOMINATO',
        dateIso: '2026-11-01T00:00:00.000Z',
        ddt: 'DDT-10',
        netQuantity: 100,
        grossWeight: 112,
        packagingId: 'pkg-1',
        tareWeight: 12,
        tareName: 'Bobina Legno',
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('Impossibile rinominare un lotto');
      }
    });

    it('blocca la riduzione del sub-batch sotto la quantità già scaricata sul lotto', () => {
      const res = applySubBatchUpdateWithGuards({
        batches: existingBatches,
        withdrawals: existingWithdrawals,
        batchId: 'b-orig',
        lotto: 'LOT-A',
        dateIso: '2026-11-01T00:00:00.000Z',
        ddt: 'DDT-10',
        netQuantity: 35,
        grossWeight: 35,
        packagingId: 'none',
        tareWeight: 0,
      });

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('40');
      }
    });

    it('normalizeBatchPackagingFields non salva mai "none" né "Nessuna Tara"', () => {
      expect(
        normalizeBatchPackagingFields({
          packagingId: 'none',
          tareWeight: 0,
          tareName: 'Nessuna Tara',
        })
      ).toEqual({ tareWeight: 0 });
    });
  });

  describe('Conversione stretta Reso & Carichi senza fallback 1:1', () => {
    it('converte returnUnits "kg" verso "mt" usando il fattore reale e costruisce un batch append-only CARICO_RIENTRO', () => {
      const mtMaterial: Partial<RawMaterial> = {
        id: 'mat-mt',
        code: 'TRECCIA-05',
        type: 'TRECCIA',
        unitOfMeasure: 'mt',
        rapportoKgMt: 0.5,
      };

      const conv = convertBatchQuantityStrictly({
        material: mtMaterial,
        globalSettings: sampleSettings,
        quantity: 10,
        inputUom: 'kg',
      });
      expect(conv.ok).toBe(true);
      if (conv.ok) {
        expect(conv.unitsInBaseUom).toBe(20);
        expect(conv.weightKg).toBe(10);

        const retBatch = buildAppendOnlyReturnBatch({
          batchId: 'batch-ret-1',
          targetLotto: 'L-MT-1',
          unitsInBaseUom: conv.unitsInBaseUom,
          weightKg: conv.weightKg,
          notes: 'Avanzo ODL 500/PF',
        });
        expect(retBatch.type).toBe('CARICO_RIENTRO');
        expect(retBatch.isReturn).toBe(true);
        expect(retBatch.netQuantity).toBe(20);
        expect(retBatch.grossWeight).toBe(10);
        expect(retBatch.notes).toBe('Avanzo ODL 500/PF');
      }
    });

    it('blocca la conversione KG <-> N/MT se il materiale non ha fattore configurato (zero fallback 1:1)', () => {
      const noFactorMat: Partial<RawMaterial> = {
        id: 'mat-no-conv',
        code: 'COMP-1',
        type: 'COMPONENT',
        unitOfMeasure: 'n',
        conversionFactor: null,
      };

      const res = convertBatchQuantityStrictly({
        material: noFactorMat,
        globalSettings: sampleSettings,
        quantity: 10,
        inputUom: 'kg',
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toContain('fattore di conversione mancante o disabilitato');
      }
    });

    it('getBatchesForReturn aggregato (buildAggregatedReturnBatchOptions) espone la giacenza residua reale e non netQuantity iniziale', () => {
      const material: RawMaterial = {
        id: 'm-ret',
        code: 'C-RET',
        description: 'Materiale test reso',
        type: 'RACCORDO',
        unitOfMeasure: 'n',
        conversionFactor: 0.2,
        currentStockUnits: 15,
        currentWeightKg: 3,
        details: {},
        batches: [
          {
            id: 'b1',
            lotto: 'LOT-1',
            date: '2026-10-01T08:00:00.000Z',
            ddt: 'D1',
            netQuantity: 50,
            grossWeight: 10,
            tareWeight: 0,
          },
          {
            id: 'b2',
            lotto: 'LOT-1',
            date: '2026-10-05T08:00:00.000Z',
            ddt: 'D2',
            netQuantity: 10,
            grossWeight: 2,
            tareWeight: 0,
          },
        ],
      };
      const withdrawals: MaterialWithdrawal[] = [
        {
          id: 'w1',
          materialId: 'm-ret',
          materialCode: 'C-RET',
          lotto: 'LOT-1',
          consumedUnits: 45,
          consumedWeight: 9,
          operatorId: 'op1',
          withdrawalDate: '2026-10-06T08:00:00.000Z',
          jobIds: ['j1'],
          jobOrderPFs: ['1/PF'],
        },
      ];

      const hydrated = hydrateMaterialWithWithdrawals(material, withdrawals, sampleSettings);
      const opts = buildAggregatedReturnBatchOptions(hydrated);
      expect(opts).toEqual([{ lotto: 'LOT-1', lottoLabel: 'LOT-1', available: 15 }]);
    });
  });

  describe('validateRawMaterialDeletionReferences & parseStrictFiniteNumber', () => {
    it('blocca l’eliminazione di una materia prima ancora referenziata in BOM, commesse, PO, sessioni o lotti', () => {
      const check = validateRawMaterialDeletionReferences({
        materialCode: 'CU-99',
        batches: [
          {
            id: 'b1',
            date: '2026-01-01',
            ddt: 'D1',
            netQuantity: 0,
            grossWeight: 0,
            tareWeight: 0,
          },
        ],
        currentStockUnits: 12,
        articlesUsingMaterial: [{ id: 'a1', code: 'ART-1' }],
        activeJobOrdersUsingMaterial: [{ id: 'j1', ordinePF: '900/PF' }],
        openPurchaseOrders: [{ id: 'po1', orderNumber: 'OA-1' }],
        openMaterialSessionsCount: 1,
      });

      expect(check.canDelete).toBe(false);
      expect(check.reasons).toHaveLength(5);
      expect(check.message).toContain('ART-1');
      expect(check.message).toContain('900/PF');
      expect(check.message).toContain('OA-1');
    });

    it('rifiuta NaN, stringhe vuote e numeri negativi con parseStrictFiniteNumber', () => {
      expect(parseStrictFiniteNumber(NaN, { fieldName: 'qty' }).ok).toBe(false);
      expect(parseStrictFiniteNumber('', { fieldName: 'qty' }).ok).toBe(false);
      expect(parseStrictFiniteNumber(-5, { fieldName: 'qty', allowZero: true }).ok).toBe(false);
      expect(parseStrictFiniteNumber(0, { fieldName: 'qty', allowZero: false }).ok).toBe(false);
      expect(parseStrictFiniteNumber('12,5', { fieldName: 'qty', allowZero: false })).toEqual({
        ok: true,
        value: 12.5,
      });
    });
  });
});

