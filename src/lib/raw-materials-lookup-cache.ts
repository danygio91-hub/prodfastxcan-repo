import {
  getOrLoadServerCache,
  invalidateRawMaterialsLookupCache,
  RAW_MATERIALS_LOOKUP_CACHE_TTL_MS,
  SERVER_CACHE_KEYS,
  type ServerReadCache,
} from './server-read-cache';

export { invalidateRawMaterialsLookupCache, RAW_MATERIALS_LOOKUP_CACHE_TTL_MS };

export interface RawMaterialLookupEntry {
  id: string;
  code: string;
  codeNormalized: string;
  descriptionLower: string;
  type?: string;
  unitOfMeasure?: string;
  lotCodesUpper: string[];
  batchIdsLower: string[];
}

export interface RawMaterialLookupSourceDoc {
  code?: string | null;
  code_normalized?: string | null;
  description?: string | null;
  type?: string | null;
  unitOfMeasure?: string | null;
  lotCodesNormalized?: unknown;
  batches?: Array<{ id?: string | null; lotto?: string | null } | null> | null;
}

/**
 * Estrae una voce compatta di ricerca da un documento `rawMaterials`,
 * indicizzando sia `lotCodesNormalized` sia `batches[].lotto` / `batches[].id`
 * così da coprire anche i 560+ materiali storici ancora privi di `lotCodesNormalized`.
 */
export function buildRawMaterialLookupEntry(
  id: string,
  data: RawMaterialLookupSourceDoc
): RawMaterialLookupEntry {
  const code = String(data?.code ?? '').trim();
  const codeNormalized = String(data?.code_normalized ?? code).trim().toLowerCase();
  const descriptionLower = String(data?.description ?? '').trim().toLowerCase();

  const lotSet = new Set<string>();
  const batchIdSet = new Set<string>();

  if (Array.isArray(data?.lotCodesNormalized)) {
    for (const rawLot of data.lotCodesNormalized) {
      const clean = String(rawLot ?? '').trim().toUpperCase();
      if (clean) lotSet.add(clean);
    }
  }

  if (Array.isArray(data?.batches)) {
    for (const batch of data.batches) {
      if (!batch || typeof batch !== 'object') continue;
      const cleanLot = String(batch.lotto ?? '').trim().toUpperCase();
      if (cleanLot) {
        lotSet.add(cleanLot);
      } else {
        lotSet.add('SENZA_LOTTO');
      }
      const cleanBatchId = String(batch.id ?? '').trim().toLowerCase();
      if (cleanBatchId) {
        batchIdSet.add(cleanBatchId);
      }
    }
  }

  return {
    id,
    code,
    codeNormalized,
    descriptionLower,
    type: data?.type ? String(data.type) : undefined,
    unitOfMeasure: data?.unitOfMeasure ? String(data.unitOfMeasure) : undefined,
    lotCodesUpper: Array.from(lotSet),
    batchIdsLower: Array.from(batchIdSet),
  };
}

/**
 * Ricerca in memoria sull'indice leggero `rawMaterials`:
 * - restituisce subito `[]` se la query trimmata ha meno di 2 caratteri;
 * - matcha su codice, descrizione e lotti (inclusi lotti estratti da `batches[].lotto`);
 * - restituisce voci uniche per `id`, ordinate per `code` e limitate a `limit`.
 */
export function matchMaterialsInLookupIndex(
  entries: readonly RawMaterialLookupEntry[],
  query: string,
  limit: number = 30
): RawMaterialLookupEntry[] {
  const cleanLower = String(query ?? '').trim().toLowerCase();
  if (cleanLower.length < 2 || limit <= 0) {
    return [];
  }
  const cleanUpper = cleanLower.toUpperCase();

  const seenIds = new Set<string>();
  const matched: RawMaterialLookupEntry[] = [];

  for (const entry of entries) {
    if (!entry?.id || seenIds.has(entry.id)) continue;
    const codeMatch = entry.codeNormalized.includes(cleanLower);
    const descMatch = entry.descriptionLower.includes(cleanLower);
    const lotMatch = entry.lotCodesUpper.some((lot) => lot.includes(cleanUpper));
    if (codeMatch || descMatch || lotMatch) {
      seenIds.add(entry.id);
      matched.push(entry);
    }
  }

  matched.sort((a, b) => a.code.localeCompare(b.code));
  return matched.slice(0, limit);
}

/**
 * Ricerca esatta di un codice lotto (o `batch.id`) nell'indice leggero `rawMaterials`.
 * Case-insensitive e tollerante a spazi iniziali/finali.
 */
export function findMaterialIdsByExactLotInIndex(
  entries: readonly RawMaterialLookupEntry[],
  normalizedLot: string
): string[] {
  const trimmed = String(normalizedLot ?? '').trim();
  if (!trimmed) return [];

  const targetUpper = trimmed.toUpperCase();
  const targetLower = trimmed.toLowerCase();
  const matchedIds = new Set<string>();

  for (const entry of entries) {
    if (!entry?.id) continue;
    if (
      entry.lotCodesUpper.includes(targetUpper) ||
      entry.batchIdsLower.includes(targetLower)
    ) {
      matchedIds.add(entry.id);
    }
  }

  return Array.from(matchedIds);
}

/**
 * Orchestratore puro e testabile per il lookup di un lotto senza full-scan non cachato:
 * 1) interroga l'indice Firestore `lotCodesNormalized array-contains` (1 lettura);
 * 2) solo su miss (es. 560 materiali senza `lotCodesNormalized` o scan `batch.id`),
 *    cerca nell'indice in cache TTL 3 min e rilegge live i soli documenti trovati.
 */
export async function resolveLotLookupCandidatesWithFallback<TMaterial>(params: {
  targetLot: string;
  fetchIndexedByLot: (normalizedLotUpper: string) => Promise<TMaterial[]>;
  fetchCachedLookupIndex: () => Promise<RawMaterialLookupEntry[]>;
  fetchMaterialsByIds: (ids: string[]) => Promise<TMaterial[]>;
}): Promise<{ source: 'indexed' | 'cached_index' | 'none'; materials: TMaterial[] }> {
  const trimmed = String(params.targetLot ?? '').trim();
  if (!trimmed) {
    return { source: 'none', materials: [] };
  }

  const targetUpper = trimmed.toUpperCase();
  const indexedHits = await params.fetchIndexedByLot(targetUpper);
  if (indexedHits.length > 0) {
    return { source: 'indexed', materials: indexedHits };
  }

  const indexEntries = await params.fetchCachedLookupIndex();
  const matchedIds = findMaterialIdsByExactLotInIndex(indexEntries, trimmed);
  if (matchedIds.length === 0) {
    return { source: 'none', materials: [] };
  }

  const liveMaterials = await params.fetchMaterialsByIds(matchedIds);
  return {
    source: liveMaterials.length > 0 ? 'cached_index' : 'none',
    materials: liveMaterials,
  };
}

async function loadRawMaterialsLookupIndexFromFirestore(): Promise<RawMaterialLookupEntry[]> {
  const { adminDb } = await import('./firebase-admin');
  const snap = await adminDb
    .collection('rawMaterials')
    .select(
      'code',
      'code_normalized',
      'description',
      'type',
      'unitOfMeasure',
      'batches',
      'lotCodesNormalized'
    )
    .get();

  return snap.docs.map((doc) =>
    buildRawMaterialLookupEntry(doc.id, doc.data() as RawMaterialLookupSourceDoc)
  );
}

/**
 * Restituisce l'indice leggero di `rawMaterials` con cache server-side da 3 minuti (180_000 ms)
 * e deduplica in-flight.
 */
export async function getCachedRawMaterialsLookupIndex(options?: {
  cache?: ServerReadCache;
  loader?: () => Promise<RawMaterialLookupEntry[]>;
}): Promise<RawMaterialLookupEntry[]> {
  const loader = options?.loader ?? loadRawMaterialsLookupIndexFromFirestore;
  if (options?.cache) {
    return options.cache.getOrLoad(
      SERVER_CACHE_KEYS.RAW_MATERIALS_LOOKUP,
      RAW_MATERIALS_LOOKUP_CACHE_TTL_MS,
      loader
    );
  }
  return getOrLoadServerCache(
    SERVER_CACHE_KEYS.RAW_MATERIALS_LOOKUP,
    RAW_MATERIALS_LOOKUP_CACHE_TTL_MS,
    loader
  );
}

