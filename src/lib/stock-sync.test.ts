import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockState } = vi.hoisted(() => ({
  mockState: {
    materialDoc: null as Record<string, any> | null,
    withdrawalDocs: [] as Array<{ id: string; data: Record<string, any> }>,
    txGetCalled: 0,
    txUpdatePayload: null as Record<string, any> | null,
    directUpdatePayload: null as Record<string, any> | null,
  },
}));

vi.mock('./firebase-admin', () => ({
  adminDb: {
    collection: (name: string) => {
      if (name === 'rawMaterials') {
        return {
          doc: (id: string) => ({
            __type: 'docRef',
            id,
            get: async () => ({
              exists: Boolean(mockState.materialDoc),
              id,
              data: () => mockState.materialDoc,
            }),
            update: async (payload: Record<string, any>) => {
              mockState.directUpdatePayload = payload;
            },
          }),
        };
      }
      if (name === 'materialWithdrawals') {
        return {
          where: () => ({
            __type: 'queryRef',
            get: async () => ({
              docs: mockState.withdrawalDocs.map((d) => ({
                id: d.id,
                data: () => d.data,
              })),
            }),
          }),
        };
      }
      throw new Error(`Unexpected collection ${name}`);
    },
  },
}));

describe('stock-sync SSoT (FASE 144-B1)', () => {
  beforeEach(() => {
    mockState.materialDoc = {
      id: 'mat-1',
      code: 'CAVO-TEST',
      description: 'Cavo test',
      type: 'CAVO',
      unitOfMeasure: 'kg',
      batches: [
        {
          id: 'b-1',
          lotto: 'L-100',
          ddt: 'DDT-1',
          date: '2026-10-01T00:00:00.000Z',
          netQuantity: 25,
          grossWeight: 26,
          tareWeight: 1,
          isExhausted: true, // Esaurito prima dello storno prelievo
          currentQuantity: 0, // Campo derivato sporco residuo
          currentWeightKg: 0,
        },
      ],
    };
    mockState.withdrawalDocs = []; // Tutti i prelievi cancellati / stornati
    mockState.txGetCalled = 0;
    mockState.txUpdatePayload = null;
    mockState.directUpdatePayload = null;
  });

  it('ripristina isExhausted=false, ricalcola stock/weight e strippa campi derivati dopo cancellazione prelievo in transazione', async () => {
    const { recalculateMaterialStock } = await import('./stock-sync');

    const fakeTransaction: any = {
      get: vi.fn(async (ref: any) => {
        mockState.txGetCalled++;
        if (ref?.__type === 'docRef') {
          return {
            exists: true,
            id: ref.id,
            data: () => mockState.materialDoc,
          };
        }
        return {
          docs: mockState.withdrawalDocs.map((d) => ({ id: d.id, data: () => d.data })),
        };
      }),
      update: vi.fn((_ref: any, payload: Record<string, any>) => {
        mockState.txUpdatePayload = payload;
      }),
    };

    const result = await recalculateMaterialStock('mat-1', fakeTransaction);

    // Verifica letture transazionali (sia materiale che query withdrawals via transaction.get)
    expect(mockState.txGetCalled).toBe(2);
    expect(fakeTransaction.update).toHaveBeenCalledTimes(1);

    expect(result?.currentStockUnits).toBe(25);
    expect(result?.currentWeightKg).toBe(25);
    expect(result?.batches[0].isExhausted).toBe(false);
    expect('currentQuantity' in result!.batches[0]).toBe(false);
    expect('currentWeightKg' in result!.batches[0]).toBe(false);

    expect(mockState.txUpdatePayload?.batches[0].isExhausted).toBe(false);
    expect('currentQuantity' in mockState.txUpdatePayload!.batches[0]).toBe(false);
    expect('currentWeightKg' in mockState.txUpdatePayload!.batches[0]).toBe(false);
    expect(mockState.txUpdatePayload?.updatedAt).toBeDefined();
  });
});
