import { describe, it, expect, vi } from 'vitest';
import {
  chunkQueryValues,
  extractBomMaterialCodes,
  hasHydratedMaterialBatches,
  resolveLottoLookupTargeted,
  resolveMaterialTypesByCodes,
} from './firestore-query-utils';

describe('firestore-query-utils (FASE 144-C)', () => {
  it('chunkQueryValues deduplica, rimuove valori vuoti e suddivide in blocchi <= 30', () => {
    const input = [
      '',
      '   ',
      'MAT-01',
      'MAT-01',
      ...Array.from({ length: 65 }, (_, i) => `MAT-${String(i + 2).padStart(2, '0')}`),
    ];

    const chunks = chunkQueryValues(input);
    expect(chunks.length).toBe(3); // 66 codici unici -> 30 + 30 + 6
    expect(chunks[0].length).toBe(30);
    expect(chunks[1].length).toBe(30);
    expect(chunks[2].length).toBe(6);
    expect(chunks.flat()).not.toContain('');
    expect(new Set(chunks.flat()).size).toBe(66);
  });

  it('extractBomMaterialCodes estrae solo codici univoci pendenti escludendo quelli già evasi o esclusi', () => {
    const res = extractBomMaterialCodes(
      [
        {
          billOfMaterials: [
            { component: ' bar-10 ', status: 'pending', withdrawn: false },
            { component: 'BAR-10', status: 'pending', withdrawn: false },
            { component: 'GIA-EVASO', status: 'withdrawn', withdrawn: true },
            { component: 'TUBO-20', status: 'pending', withdrawn: false },
            { component: '  ', status: 'pending', withdrawn: false },
          ],
        },
        {
          billOfMaterials: [
            { component: 'GUAINA-30', status: 'pending', withdrawn: false },
          ],
        },
      ],
      { onlyPending: true, excludeCodes: ['TUBO-20'] }
    );

    expect(res.uppercaseCodes).toEqual(['BAR-10', 'GUAINA-30']);
    expect(res.normalizedCodes).toEqual(['bar-10', 'guaina-30']);
  });

  it('resolveMaterialTypesByCodes interroga a chunk <= 30 con fallback mirato su code solo per i mancanti', async () => {
    const codes = Array.from({ length: 35 }, (_, i) => `C-${i + 1}`);
    const normCalls: string[][] = [];
    const exactCalls: string[][] = [];

    const typeMap = await resolveMaterialTypesByCodes({
      codes,
      fetchByNormalizedChunk: async (chunk) => {
        normCalls.push(chunk);
        // Tutti tranne c-35 hanno code_normalized indicizzato
        return chunk
          .filter((c) => c !== 'c-35')
          .map((c) => ({ code: c.toUpperCase(), code_normalized: c, type: 'BARRA' }));
      },
      fetchByExactCodeChunk: async (chunk) => {
        exactCalls.push(chunk);
        return chunk.map((c) => ({ code: c.toUpperCase(), type: 'GUAINA' }));
      },
    });

    expect(normCalls.length).toBe(2);
    expect(normCalls[0].length).toBe(30);
    expect(normCalls[1].length).toBe(5);
    expect(exactCalls).toEqual([['C-35']]);
    expect(typeMap.size).toBe(35);
    expect(typeMap.get('C-1')).toBe('BARRA');
    expect(typeMap.get('C-35')).toBe('GUAINA');
  });

  it('resolveLottoLookupTargeted con materialId noto NON chiama MAI scanAllMaterialsFallback quando il lotto non esiste', async () => {
    const scanAllMaterialsFallback = vi.fn(async () => ({ matId: 'via-full-scan', preferred: undefined }));
    const fetchApprovedInventoryRecordsByLotto = vi.fn(async () => []);
    const fetchMaterialById = vi.fn(async () => ({
      id: 'mat-123',
      batches: [{ lotto: 'L-ESISTENTE-01' }],
    }));
    const buildPayload = vi.fn(async (mat, preferred) => ({ matId: mat.id, preferred }));

    const res = await resolveLottoLookupTargeted({
      materialId: 'mat-123',
      lotto: 'L-NUOVO-DIGITATO',
      normLotto: (v) => (v || '').trim().toUpperCase(),
      fetchMaterialById,
      fetchApprovedInventoryRecordsByLotto,
      buildPayload,
      scanAllMaterialsFallback,
    });

    expect(res).toBeNull();
    expect(fetchMaterialById).toHaveBeenCalledTimes(1);
    expect(fetchMaterialById).toHaveBeenCalledWith('mat-123');
    expect(fetchApprovedInventoryRecordsByLotto).toHaveBeenCalledTimes(1);
    expect(scanAllMaterialsFallback).not.toHaveBeenCalled();
  });

  it('resolveLottoLookupTargeted con materialId noto risolve subito da batches[] senza nemmeno interrogare inventoryRecords', async () => {
    const scanAllMaterialsFallback = vi.fn(async () => null);
    const fetchApprovedInventoryRecordsByLotto = vi.fn(async () => []);
    const fetchMaterialById = vi.fn(async () => ({
      id: 'mat-123',
      batches: [{ lotto: 'L-2026-09' }],
    }));
    const buildPayload = vi.fn(async (mat) => ({ matId: mat.id, ok: true }));

    const res = await resolveLottoLookupTargeted({
      materialId: 'mat-123',
      lotto: '  l-2026-09 ',
      normLotto: (v) => (v || '').trim().toUpperCase(),
      fetchMaterialById,
      fetchApprovedInventoryRecordsByLotto,
      buildPayload,
      scanAllMaterialsFallback,
    });

    expect(res).toEqual({ matId: 'mat-123', ok: true });
    expect(fetchApprovedInventoryRecordsByLotto).not.toHaveBeenCalled();
    expect(scanAllMaterialsFallback).not.toHaveBeenCalled();
  });

  it('hasHydratedMaterialBatches riconosce materiali già idratati ed evita refetch inutili', () => {
    expect(hasHydratedMaterialBatches(null)).toBe(false);
    expect(hasHydratedMaterialBatches({ batches: [{ lotto: 'L1', netQuantity: 10 }] })).toBe(false);
    expect(hasHydratedMaterialBatches({ batches: [{ lotto: 'L1', netQuantity: 10, currentQuantity: 4 }] })).toBe(true);
    expect(hasHydratedMaterialBatches({ batches: [] })).toBe(true);
  });
});
