import { describe, it, expect, vi } from 'vitest';
import {
  ServerReadCache,
  getSharedServerReadCache,
  RAW_MATERIALS_LOOKUP_CACHE_TTL_MS,
} from './server-read-cache';
import {
  buildRawMaterialLookupEntry,
  findMaterialIdsByExactLotInIndex,
  getCachedRawMaterialsLookupIndex,
  invalidateRawMaterialsLookupCache,
  matchMaterialsInLookupIndex,
  resolveLotLookupCandidatesWithFallback,
  type RawMaterialLookupEntry,
} from './raw-materials-lookup-cache';

describe('raw-materials-lookup-cache (FASE 150)', () => {
  it('mantiene cache hit entro TTL 3 minuti e deduplica chiamate concorrenti in-flight', async () => {
    let nowMs = 10_000;
    const cache = new ServerReadCache({ now: () => nowMs });

    let resolveLoader!: (entries: RawMaterialLookupEntry[]) => void;
    const loader = vi.fn(
      () =>
        new Promise<RawMaterialLookupEntry[]>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const p1 = getCachedRawMaterialsLookupIndex({ cache, loader });
    const p2 = getCachedRawMaterialsLookupIndex({ cache, loader });
    const p3 = getCachedRawMaterialsLookupIndex({ cache, loader });

    expect(loader).toHaveBeenCalledTimes(1);

    const sampleEntries = [
      buildRawMaterialLookupEntry('m1', {
        code: '32X1X8SN',
        description: 'BARRA FLESSIBILE',
        batches: [{ id: 'b1', lotto: 'F0006-25' }],
      }),
    ];
    resolveLoader(sampleEntries);

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toHaveLength(1);
    expect(r2).toHaveLength(1);
    expect(r3).toHaveLength(1);

    // Entro 3 minuti (179.999 ms): cache hit
    nowMs += RAW_MATERIALS_LOOKUP_CACHE_TTL_MS - 1;
    await getCachedRawMaterialsLookupIndex({ cache, loader });
    expect(loader).toHaveBeenCalledTimes(1);

    // Oltre TTL (180.000 ms): ricarica
    nowMs += 1;
    const loaderAfterExpiry = vi.fn(async () => sampleEntries);
    await getCachedRawMaterialsLookupIndex({ cache, loader: loaderAfterExpiry });
    expect(loaderAfterExpiry).toHaveBeenCalledTimes(1);
  });

  it('invalidateRawMaterialsLookupCache() forza il ricaricamento alla chiamata successiva', async () => {
    getSharedServerReadCache().clear();
    let seq = 0;
    const loader = vi.fn(async () => [
      buildRawMaterialLookupEntry(`m-${++seq}`, {
        code: `MAT-${seq}`,
        batches: [{ id: 'b1', lotto: `L-${seq}` }],
      }),
    ]);

    const first = await getCachedRawMaterialsLookupIndex({ loader });
    expect(first[0].id).toBe('m-1');
    expect(loader).toHaveBeenCalledTimes(1);

    invalidateRawMaterialsLookupCache();

    const second = await getCachedRawMaterialsLookupIndex({ loader });
    expect(second[0].id).toBe('m-2');
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('trova correttamente per lotto anche i materiali privi di lotCodesNormalized leggendo batches[].lotto (case-insensitive e trim)', () => {
    const legacyMaterialWithoutIndex = buildRawMaterialLookupEntry('legacy-560', {
      code: '100X025TUBFR',
      description: 'Tubo flessibile',
      // lotCodesNormalized assente come sui 560 doc storici
      batches: [
        { id: 'batch-101', lotto: '  b1012-26 ' },
        { id: 'batch-102', lotto: 'B1099-26' },
      ],
    });
    const indexedMaterial = buildRawMaterialLookupEntry('indexed-1', {
      code: '32X1X8SN',
      description: 'Barra',
      lotCodesNormalized: ['F0006-25'],
      batches: [{ id: 'b2', lotto: 'F0006-25' }],
    });

    const entries = [legacyMaterialWithoutIndex, indexedMaterial];

    expect(findMaterialIdsByExactLotInIndex(entries, 'B1012-26')).toEqual(['legacy-560']);
    expect(findMaterialIdsByExactLotInIndex(entries, ' b1012-26  ')).toEqual(['legacy-560']);
    expect(findMaterialIdsByExactLotInIndex(entries, 'batch-101')).toEqual(['legacy-560']);
    expect(findMaterialIdsByExactLotInIndex(entries, 'f0006-25')).toEqual(['indexed-1']);
    expect(findMaterialIdsByExactLotInIndex(entries, 'NON-ESISTE')).toEqual([]);
  });

  it('matchMaterialsInLookupIndex restituisce [] per query < 2 caratteri e risultati unici rispettando il limit', () => {
    const entries: RawMaterialLookupEntry[] = [
      buildRawMaterialLookupEntry('m1', { code: '32X1X8SN', description: 'Barra flessibile', batches: [{ id: 'b1', lotto: 'F0006-25' }] }),
      buildRawMaterialLookupEntry('m1', { code: '32X1X8SN', description: 'Barra flessibile duplicata', batches: [{ id: 'b1', lotto: 'F0006-25' }] }),
      buildRawMaterialLookupEntry('m2', { code: '24X1X3SN', description: 'Barra rame', batches: [{ id: 'b2', lotto: 'F0013-26' }] }),
      buildRawMaterialLookupEntry('m3', { code: '100X020X42FT', description: 'Treccia rame', batches: [{ id: 'b3', lotto: 'B0500-26' }] }),
    ];

    expect(matchMaterialsInLookupIndex(entries, '', 30)).toEqual([]);
    expect(matchMaterialsInLookupIndex(entries, ' ', 30)).toEqual([]);
    expect(matchMaterialsInLookupIndex(entries, '3', 30)).toEqual([]);

    // Match per codice (deduplicato)
    expect(matchMaterialsInLookupIndex(entries, '32X1', 30).map((e) => e.id)).toEqual(['m1']);
    // Match per descrizione con limit = 1
    expect(matchMaterialsInLookupIndex(entries, 'barra', 1).map((e) => e.id)).toEqual(['m2']);
    expect(matchMaterialsInLookupIndex(entries, 'barra', 10).map((e) => e.id)).toEqual(['m2', 'm1']);
    // Match per lotto su documento senza lotCodesNormalized
    expect(matchMaterialsInLookupIndex(entries, 'b0500', 10).map((e) => e.id)).toEqual(['m3']);
  });

  it('resolveLotLookupCandidatesWithFallback usa prima la query indicizzata e ricade su cache + rilettura live solo su miss', async () => {
    const fetchIndexedByLot = vi.fn(async (lot: string) =>
      lot === 'F0006-25' ? [{ id: 'indexed-1', code: '32X1X8SN' }] : []
    );
    const fetchCachedLookupIndex = vi.fn(async () => [
      buildRawMaterialLookupEntry('legacy-560', {
        code: '100X025TUBFR',
        batches: [{ id: 'b1', lotto: 'B1012-26' }],
      }),
    ]);
    const fetchMaterialsByIds = vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, code: '100X025TUBFR' }))
    );

    // Caso 1: Hit diretto su indice Firestore -> 0 chiamate a cache/index
    const hitIndexed = await resolveLotLookupCandidatesWithFallback({
      targetLot: 'f0006-25',
      fetchIndexedByLot,
      fetchCachedLookupIndex,
      fetchMaterialsByIds,
    });
    expect(hitIndexed.source).toBe('indexed');
    expect(hitIndexed.materials.map((m) => m.id)).toEqual(['indexed-1']);
    expect(fetchCachedLookupIndex).not.toHaveBeenCalled();
    expect(fetchMaterialsByIds).not.toHaveBeenCalled();

    // Caso 2: Miss su indice (uno dei 560 materiali senza lotCodesNormalized) -> cache + rilettura live del solo doc
    const hitFallback = await resolveLotLookupCandidatesWithFallback({
      targetLot: ' b1012-26 ',
      fetchIndexedByLot,
      fetchCachedLookupIndex,
      fetchMaterialsByIds,
    });
    expect(hitFallback.source).toBe('cached_index');
    expect(hitFallback.materials.map((m) => m.id)).toEqual(['legacy-560']);
    expect(fetchCachedLookupIndex).toHaveBeenCalledTimes(1);
    expect(fetchMaterialsByIds).toHaveBeenCalledWith(['legacy-560']);
  });
});

