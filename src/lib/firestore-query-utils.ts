/**
 * Utility pure e testabili per query Firestore mirate a chunk <= 30 elementi
 * ed eliminazione dei full-scan su rawMaterials in lookup BOM / lotti.
 */

export const FIRESTORE_IN_QUERY_MAX = 30;

export function chunkQueryValues<T>(
  values: ReadonlyArray<T>,
  chunkSize: number = FIRESTORE_IN_QUERY_MAX
): T[][] {
  if (!Array.isArray(values) || values.length === 0) return [];
  const safeSize = Math.max(1, Math.min(FIRESTORE_IN_QUERY_MAX, Math.floor(chunkSize) || FIRESTORE_IN_QUERY_MAX));
  const uniqueValues = Array.from(
    new Set(
      values.filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
    )
  );
  const chunks: T[][] = [];
  for (let i = 0; i < uniqueValues.length; i += safeSize) {
    chunks.push(uniqueValues.slice(i, i + safeSize));
  }
  return chunks;
}

export interface BomCodeExtractionJobLike {
  billOfMaterials?: ReadonlyArray<{
    component?: string | null;
    status?: string | null;
    withdrawn?: boolean | null;
  }> | null;
}

export function extractBomMaterialCodes(
  jobs: ReadonlyArray<BomCodeExtractionJobLike | null | undefined>,
  options?: {
    onlyPending?: boolean;
    excludeCodes?: ReadonlyArray<string | null | undefined>;
  }
): { normalizedCodes: string[]; uppercaseCodes: string[] } {
  const excluded = new Set(
    (options?.excludeCodes || [])
      .map((c) => String(c || '').trim().toUpperCase())
      .filter(Boolean)
  );

  const upperSet = new Set<string>();
  const normSet = new Set<string>();

  for (const job of jobs || []) {
    const bom = job?.billOfMaterials;
    if (!Array.isArray(bom)) continue;
    for (const item of bom) {
      if (!item) continue;
      if (options?.onlyPending && item.status === 'withdrawn' && item.withdrawn) {
        continue;
      }
      const raw = String(item.component || '').trim();
      if (!raw) continue;
      const upper = raw.toUpperCase();
      if (excluded.has(upper)) continue;
      upperSet.add(upper);
      normSet.add(raw.toLowerCase());
    }
  }

  return {
    normalizedCodes: Array.from(normSet),
    uppercaseCodes: Array.from(upperSet),
  };
}

export interface MaterialTypeLookupRecord {
  code?: string | null;
  code_normalized?: string | null;
  type?: string | null;
}

/**
 * Risolve una mappa `UPPERCASE_CODE -> UPPERCASE_TYPE` interrogando Firestore a chunk <= 30
 * su `code_normalized`, con fallback mirato su `code` per i soli codici non ancora trovati.
 * Non esegue mai full-scan dell'intera collezione `rawMaterials`.
 */
export async function resolveMaterialTypesByCodes(params: {
  codes: ReadonlyArray<string>;
  fetchByNormalizedChunk: (normChunk: string[]) => Promise<ReadonlyArray<MaterialTypeLookupRecord>>;
  fetchByExactCodeChunk: (codeChunk: string[]) => Promise<ReadonlyArray<MaterialTypeLookupRecord>>;
  chunkSize?: number;
}): Promise<Map<string, string>> {
  const typeMap = new Map<string, string>();
  const rawCodes = Array.from(
    new Set(
      (params.codes || [])
        .map((c) => String(c || '').trim())
        .filter(Boolean)
    )
  );
  if (rawCodes.length === 0) return typeMap;

  const upperByNorm = new Map<string, string>();
  const normList: string[] = [];
  for (const raw of rawCodes) {
    const upper = raw.toUpperCase();
    const norm = raw.toLowerCase();
    if (!upperByNorm.has(norm)) {
      upperByNorm.set(norm, upper);
      normList.push(norm);
    }
  }

  const registerRecord = (rec: MaterialTypeLookupRecord) => {
    const typeUpper = String(rec?.type || '').trim().toUpperCase();
    if (!typeUpper) return;
    const codeUpper = String(rec?.code || '').trim().toUpperCase();
    const normUpper = String(rec?.code_normalized || '').trim().toUpperCase();
    if (codeUpper) typeMap.set(codeUpper, typeUpper);
    if (normUpper) typeMap.set(normUpper, typeUpper);
  };

  const normChunks = chunkQueryValues(normList, params.chunkSize);
  if (normChunks.length > 0) {
    const snaps = await Promise.all(normChunks.map((chunk) => params.fetchByNormalizedChunk(chunk)));
    for (const rows of snaps) {
      for (const rec of rows) {
        registerRecord(rec);
      }
    }
  }

  const missingUpperCodes: string[] = [];
  for (const [norm, upper] of upperByNorm.entries()) {
    if (!typeMap.has(upper)) {
      missingUpperCodes.push(upper);
      const rawMatch = rawCodes.find((r) => r.toLowerCase() === norm);
      if (rawMatch && rawMatch !== upper) {
        missingUpperCodes.push(rawMatch);
      }
    }
  }

  if (missingUpperCodes.length > 0) {
    const codeChunks = chunkQueryValues(missingUpperCodes, params.chunkSize);
    const fallbackSnaps = await Promise.all(codeChunks.map((chunk) => params.fetchByExactCodeChunk(chunk)));
    for (const rows of fallbackSnaps) {
      for (const rec of rows) {
        registerRecord(rec);
      }
    }
  }

  return typeMap;
}

/**
 * Indica se un documento RawMaterial possiede già i campi derivati da idratazione SSoT
 * (`currentQuantity`, `currentWeightKg`) sui suoi batch, evitando un refetch ridondante di getLotInfoForMaterial.
 */
export function hasHydratedMaterialBatches(
  material: { batches?: ReadonlyArray<Record<string, any>> | null } | null | undefined
): boolean {
  if (!material || !Array.isArray(material.batches)) return false;
  return material.batches.every((b) => b && typeof b.currentQuantity === 'number');
}

export interface TargetedInventoryRecordLike {
  materialId: string;
  recordedAt?: any;
  packagingId?: string;
  tareWeight?: number;
  tareName?: string;
}

function getRecordTimestampMs(recordedAt: any): number {
  if (!recordedAt) return 0;
  if (typeof recordedAt?.toMillis === 'function') return recordedAt.toMillis();
  const parsed = new Date(recordedAt).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Risoluzione mirata lotto -> materiale:
 * quando `materialId` è noto, NON esegue mai il full-scan di fallback su `rawMaterials`
 * se il lotto non esiste nei batches[] del materiale.
 */
export async function resolveLottoLookupTargeted<
  TMaterial extends { id: string; batches?: ReadonlyArray<{ lotto?: string | null }> | null },
  TPayload,
>(params: {
  materialId?: string;
  lotto: string;
  normLotto: (v?: string | null) => string;
  fetchMaterialById: (id: string) => Promise<TMaterial | null>;
  fetchApprovedInventoryRecordsByLotto: (lotto: string) => Promise<ReadonlyArray<TargetedInventoryRecordLike>>;
  buildPayload: (
    material: TMaterial,
    preferredPackaging?: { packagingId?: string; tareWeight?: number; tareName?: string }
  ) => Promise<TPayload>;
  scanAllMaterialsFallback: () => Promise<TPayload | null>;
}): Promise<TPayload | null> {
  const cleanLotto = (params.lotto || '').trim();
  if (!cleanLotto) return null;
  const targetNorm = params.normLotto(cleanLotto);

  if (params.materialId) {
    const matData = await params.fetchMaterialById(params.materialId);
    if (!matData) return null;

    const hasBatch = (matData.batches || []).some((b) => params.normLotto(b.lotto) === targetNorm);
    if (hasBatch) {
      return await params.buildPayload(matData);
    }

    const records = (await params.fetchApprovedInventoryRecordsByLotto(cleanLotto))
      .filter((r) => r.materialId === params.materialId)
      .sort((a, b) => getRecordTimestampMs(b.recordedAt) - getRecordTimestampMs(a.recordedAt));

    const rec = records[0];
    if (rec) {
      return await params.buildPayload(matData, {
        packagingId: rec.packagingId,
        tareWeight: rec.tareWeight,
        tareName: rec.tareName,
      });
    }

    // Stop esplicito: con materialId noto non si ricade mai sul full-scan dell'intera collezione
    return null;
  }

  const records = [...(await params.fetchApprovedInventoryRecordsByLotto(cleanLotto))]
    .sort((a, b) => getRecordTimestampMs(b.recordedAt) - getRecordTimestampMs(a.recordedAt));

  const rec = records[0];
  if (rec) {
    const matData = await params.fetchMaterialById(rec.materialId);
    if (matData) {
      return await params.buildPayload(matData, {
        packagingId: rec.packagingId,
        tareWeight: rec.tareWeight,
        tareName: rec.tareName,
      });
    }
  }

  return await params.scanAllMaterialsFallback();
}
