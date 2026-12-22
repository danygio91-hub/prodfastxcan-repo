import type {
  RawMaterial,
  RawMaterialBatch,
  MaterialWithdrawal,
  UnitOfMeasure,
  InventoryRecord,
  InventoryCountingSession,
  PreviousBatchPackagingSnapshot,
} from '@/types';
import {
  hydrateMaterialWithWithdrawals,
  resolveStrictWeightFactor,
  stripDerivedBatchFields,
} from './stock-logic';
import type { GlobalSettings } from './settings-types';
import { parseRobustDate } from './utils';
import { getLotNoteFromMap } from './lot-notes-utils';

export const VIRTUAL_SESSION_2025_ID = 'VIRTUAL_2025';
export const VIRTUAL_SESSION_FREE_2026_ID = 'VIRTUAL_FREE_2026';
export const STRICT_LEGACY_ARCHIVE_SESSION_ID = '__LEGACY_ARCHIVE__';

export const normInventoryLot = (lotto?: string | null): string => {
  const trimmed = String(lotto ?? '').trim().toUpperCase();
  if (!trimmed) return 'SENZA_LOTTO';
  return trimmed;
};

/**
 * Infers a 4-digit year (e.g. 2025, 2026) from a lot code or DDT string
 * such as "123-25", "L04/26", "DDT-10/2026", etc.
 */
export function inferYearFromLotOrDdt(text?: string | null): number | null {
  if (!text) return null;
  const clean = String(text).trim().toUpperCase();
  if (!clean) return null;

  // Match explicit 4-digit year 2020..2039
  const fourDigitMatch = clean.match(/(?:^|[-/_. ])(20[2-3]\d)(?:$|[-/_. ])/);
  if (fourDigitMatch) {
    return parseInt(fourDigitMatch[1], 10);
  }

  // Match suffix like -25, /25, _25, -26, /26 at the end of the code
  const twoDigitSuffixMatch = clean.match(/[-/_.](2[0-9])$/);
  if (twoDigitSuffixMatch) {
    return 2000 + parseInt(twoDigitSuffixMatch[1], 10);
  }

  return null;
}

export function extractBatchLoadDateInfo(
  batch: Partial<RawMaterialBatch> & { createdAt?: any }
): { isoDate: string; year: number; isAdjustment: boolean } {
  const isAdjustment =
    batch.type === 'RETTIFICA_INVENTARIO' ||
    batch.type === 'RETTIFICA' ||
    String(batch.ddt ?? '').trim().toLowerCase() === 'inventario' ||
    String(batch.ddt ?? '').trim().toUpperCase() === 'RETTIFICA-INV';

  const parsed = parseRobustDate(batch.date || batch.createdAt);
  const inferredYear =
    inferYearFromLotOrDdt(batch.lotto) ?? inferYearFromLotOrDdt(batch.ddt);

  if (parsed && !Number.isNaN(parsed.getTime()) && parsed.getFullYear() > 1975) {
    const dateYear = parsed.getFullYear();
    // If the batch is an old adjustment or its date conflicts with an explicit newer suffix like -26
    const effectiveYear =
      inferredYear && inferredYear > dateYear ? inferredYear : dateYear;
    return {
      isoDate: parsed.toISOString(),
      year: effectiveYear,
      isAdjustment,
    };
  }

  if (inferredYear) {
    return {
      isoDate: `${inferredYear}-01-01T00:00:00.000Z`,
      year: inferredYear,
      isAdjustment,
    };
  }

  return {
    isoDate: '',
    year: 2025,
    isAdjustment,
  };
}

export function toSafeFiniteNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : fallback;
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val.replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function toSafeUom(uom: unknown, fallback: UnitOfMeasure = 'kg'): UnitOfMeasure {
  if (uom === 'kg' || uom === 'mt' || uom === 'n') return uom;
  const lower = String(uom ?? '').trim().toLowerCase();
  if (lower === 'kg' || lower === 'mt' || lower === 'n') return lower as UnitOfMeasure;
  return fallback;
}

/**
 * FASE 106-BIS: Matrice SSoT delle unità di inserimento consentite in inventario
 * in base all'unità di misura nativa del materiale:
 * - 'mt' -> ['mt', 'kg']
 * - 'n'  -> ['n', 'kg']
 * - 'kg' -> ['kg']
 */
export function getAllowedInventoryInputUnits(
  materialUom?: UnitOfMeasure | string | null
): UnitOfMeasure[] {
  const normalized = String(materialUom ?? '').trim().toLowerCase();
  if (normalized === 'mt' || normalized === 'm') return ['mt', 'kg'];
  if (normalized === 'n' || normalized === 'pz' || normalized === 'nr') return ['n', 'kg'];
  return ['kg'];
}

/**
 * FASE 106-BIS: Risolve il fattore di conversione (kg per unità) senza MAI ricadere su fallback 1:1 fittizi
 * per materiali gestiti in 'mt' o 'n'. Restituisce 0 se mancante.
 */
export function resolveMaterialConversionFactor(
  material?: Partial<Pick<RawMaterial, 'unitOfMeasure' | 'conversionFactor' | 'rapportoKgMt'>> | null,
  uomOverride?: UnitOfMeasure
): number {
  const uom = toSafeUom(uomOverride ?? material?.unitOfMeasure, 'kg');
  if (uom === 'kg') return 1;
  if (uom === 'mt') {
    const f = toSafeFiniteNumber(material?.rapportoKgMt || material?.conversionFactor, 0);
    return f > 0 ? f : 0;
  }
  const f = toSafeFiniteNumber(material?.conversionFactor, 0);
  return f > 0 ? f : 0;
}

export interface AggregatedMaterialLot {
  materialId: string;
  materialCode: string;
  materialDescription: string;
  materialType?: string;
  uom: UnitOfMeasure;
  conversionFactor?: number | null;
  rapportoKgMt?: number | null;
  lotto: string;
  normLotto: string;
  initialUnits: number;
  theoreticalUnits: number;
  theoreticalWeightKg: number;
  tareWeight: number;
  tareName?: string;
  packagingId?: string;
  latestDate: string;
  lotLoadDate: string;
  lotLoadYear: number;
  ddt?: string;
  isExhausted: boolean;
  batchCount: number;
  lotNote?: string;
}

/**
 * Aggregates a hydrated material's batches by normalized lot code,
 * returning live SSoT theoretical stock, net weight, expected tare, and load date per lot.
 */
export function getAggregatedLotsForMaterial(
  rawMaterial: RawMaterial,
  withdrawals?: MaterialWithdrawal[]
): AggregatedMaterialLot[] {
  if (!rawMaterial || typeof rawMaterial !== 'object') return [];

  const hydrated = withdrawals
    ? hydrateMaterialWithWithdrawals(rawMaterial, withdrawals)
    : rawMaterial;

  const uom = toSafeUom(hydrated.unitOfMeasure, 'kg');
  const map = new Map<string, AggregatedMaterialLot>();
  const packagingSourceByNormLot = new Map<
    string,
    { isActive: boolean; latestDate: string }
  >();
  const batches = Array.isArray(hydrated.batches) ? hydrated.batches : [];

  for (const batch of batches) {
    if (!batch || typeof batch !== 'object') continue;
    const normLotto = normInventoryLot(batch.lotto);
    const displayLotto = String(batch.lotto ?? '').trim() || 'SENZA_LOTTO';
    const currentUnits = toSafeFiniteNumber(batch.currentQuantity ?? batch.netQuantity, 0);
    const currentWeight = toSafeFiniteNumber(batch.currentWeightKg ?? batch.netQuantity, 0);
    const initialUnits = toSafeFiniteNumber(batch.netQuantity, 0);
    const batchTare = Math.max(0, toSafeFiniteNumber(batch.tareWeight, 0));
    const cleanBatchPkgId = normalizePackagingId(batch.packagingId);
    const isBatchActive = !batch.isExhausted && currentUnits > 0.001;
    const dateInfo = extractBatchLoadDateInfo(batch);
    const isExplicitNoTare =
      batchTare === 0 &&
      String(batch.tareName ?? '').trim().toLowerCase() === 'nessuna tara';
    const isUnassignedLegacyAdjustmentTare =
      dateInfo.isAdjustment &&
      batchTare === 0 &&
      !isExplicitNoTare &&
      !cleanBatchPkgId;
    const resolvedBatchTareName =
      batchTare === 0
        ? isExplicitNoTare
          ? 'Nessuna Tara'
          : batch.tareName
        : batch.tareName;

    const existing = map.get(normLotto);
    if (!existing) {
      const initialLatestDate = dateInfo.isoDate || batch.date || new Date(0).toISOString();
      const lotNote = getLotNoteFromMap(hydrated.lotNotes, displayLotto);
      map.set(normLotto, {
        materialId: hydrated.id || '',
        materialCode: hydrated.code || '',
        materialDescription: hydrated.description || '',
        materialType: hydrated.type || '',
        uom,
        conversionFactor: hydrated.conversionFactor,
        rapportoKgMt: hydrated.rapportoKgMt,
        lotto: displayLotto,
        normLotto,
        initialUnits: Number(initialUnits.toFixed(4)),
        theoreticalUnits: Number(currentUnits.toFixed(4)),
        theoreticalWeightKg: Number(currentWeight.toFixed(4)),
        tareWeight: batchTare,
        tareName: resolvedBatchTareName,
        packagingId: cleanBatchPkgId,
        latestDate: initialLatestDate,
        lotLoadDate: dateInfo.isoDate || batch.date || '',
        lotLoadYear: dateInfo.year,
        ddt: !dateInfo.isAdjustment && batch.ddt ? String(batch.ddt) : undefined,
        isExhausted: currentUnits <= 0.001,
        batchCount: 1,
        ...(lotNote ? { lotNote } : {}),
      });
      packagingSourceByNormLot.set(normLotto, {
        isActive: isBatchActive,
        latestDate: initialLatestDate,
      });
    } else {
      existing.initialUnits = Number((existing.initialUnits + initialUnits).toFixed(4));
      existing.theoreticalUnits = Number((existing.theoreticalUnits + currentUnits).toFixed(4));
      existing.theoreticalWeightKg = Number((existing.theoreticalWeightKg + currentWeight).toFixed(4));
      existing.batchCount += 1;
      existing.isExhausted = existing.theoreticalUnits <= 0.001;

      // Prefer original DDT load date (non-adjustment) for lotLoadDate
      if (!dateInfo.isAdjustment && dateInfo.isoDate) {
        if (!existing.lotLoadDate || dateInfo.isoDate < existing.lotLoadDate) {
          existing.lotLoadDate = dateInfo.isoDate;
        }
        if (!existing.ddt && batch.ddt) {
          existing.ddt = String(batch.ddt);
        }
      } else if (!existing.lotLoadDate && dateInfo.isoDate) {
        existing.lotLoadDate = dateInfo.isoDate;
      }

      if (dateInfo.year > existing.lotLoadYear && !dateInfo.isAdjustment) {
        existing.lotLoadYear = dateInfo.year;
      }

      const candidateLatest = dateInfo.isoDate || batch.date || '';
      if (candidateLatest >= existing.latestDate) {
        existing.latestDate = candidateLatest || existing.latestDate;
      }

      // FASE 138: Active sub-batches always win over exhausted historical sub-batches,
      // and an explicit "Nessuna Tara" (0 kg) cleanly replaces any previous tare without resurrecting old values.
      const prevSource = packagingSourceByNormLot.get(normLotto) || {
        isActive: false,
        latestDate: '',
      };
      const shouldReplacePackaging =
        !(isUnassignedLegacyAdjustmentTare && existing.tareWeight > 0) &&
        ((isBatchActive && !prevSource.isActive) ||
          (isBatchActive === prevSource.isActive &&
            candidateLatest >= prevSource.latestDate));

      if (shouldReplacePackaging) {
        existing.tareWeight = batchTare;
        existing.tareName =
          batchTare === 0 ? resolvedBatchTareName || 'Nessuna Tara' : resolvedBatchTareName;
        existing.packagingId = batchTare === 0 && !cleanBatchPkgId ? undefined : cleanBatchPkgId;
        packagingSourceByNormLot.set(normLotto, {
          isActive: isBatchActive,
          latestDate: candidateLatest || prevSource.latestDate,
        });
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.isExhausted !== b.isExhausted) return a.isExhausted ? 1 : -1;
    return b.theoreticalUnits - a.theoreticalUnits;
  });
}

export interface ComputedInventoryMetrics {
  uom: UnitOfMeasure;
  inputUnit: UnitOfMeasure;
  countedUnits: number;
  theoreticalUnitsAtScan: number;
  deltaUnits: number | null;
  tareWeight: number;
  netWeight: number;
  grossWeight: number;
  appliedFactor: number;
  isDirectCount: boolean;
  hasWeightEstimate: boolean;
  missingConversionFactor: boolean;
  hasNegativeNetWarning: boolean;
  isAnomaly: boolean;
  anomalyReason?: string;
}

/**
 * Computes universal inventory metrics (countedUnits in base UoM, netWeight, grossWeight, deltaUnits).
 * Never throws during read/hydration:
 * - Zero silent 1:1 fallback when conversion factor is missing on 'mt'/'n' materials.
 * - Direct counts ('mt'/'n') force tareWeight = 0 and never fabricate fake kg weight without factor.
 * - Weighing in 'kg' on 'mt'/'n' without factor parks with missingConversionFactor: true, countedUnits: 0, deltaUnits: null.
 * - Materials with uom === 'n' weighed in 'kg' always round countedUnits via Math.round.
 */
export function computeInventoryMetrics(params: {
  material?: Partial<Pick<RawMaterial, 'unitOfMeasure' | 'conversionFactor' | 'rapportoKgMt'>> | null;
  inputQuantity: number;
  inputUnit: UnitOfMeasure;
  tareWeight: number;
  theoreticalUnitsAtScan: number;
}): ComputedInventoryMetrics {
  const { material, inputQuantity, inputUnit, tareWeight, theoreticalUnitsAtScan } = params;
  const uom = toSafeUom(material?.unitOfMeasure, toSafeUom(inputUnit, 'kg'));
  const normalizedInputUnit = toSafeUom(inputUnit, uom);

  const rawInputQty = toSafeFiniteNumber(inputQuantity, 0);
  const safeInputQty = Math.max(0, rawInputQty);
  const safeTare = Math.max(0, toSafeFiniteNumber(tareWeight, 0));
  const safeTheoretical = Number(toSafeFiniteNumber(theoreticalUnitsAtScan, 0).toFixed(4));

  const isDirectCount = (uom === 'mt' || uom === 'n') && normalizedInputUnit === uom;
  const factor = resolveMaterialConversionFactor(material, uom);

  // Explicit 0 handling: declaring a lot physically exhausted (0 stock), even if tare is selected
  if (safeInputQty === 0) {
    const isNegativeInput = rawInputQty < -0.001;
    return {
      uom,
      inputUnit: normalizedInputUnit,
      countedUnits: 0,
      theoreticalUnitsAtScan: safeTheoretical,
      deltaUnits: Number((0 - safeTheoretical).toFixed(4)),
      tareWeight: isDirectCount ? 0 : Number(safeTare.toFixed(4)),
      netWeight: 0,
      grossWeight: 0,
      appliedFactor: factor,
      isDirectCount,
      hasWeightEstimate: uom === 'kg' || factor > 0,
      missingConversionFactor: false,
      hasNegativeNetWarning: isNegativeInput,
      isAnomaly: isNegativeInput,
      ...(isNegativeInput ? { anomalyReason: 'Quantità rilevata negativa' } : {}),
    };
  }

  let netWeight = 0;
  let grossWeight = 0;
  let countedUnits = 0;
  let finalTareWeight = isDirectCount ? 0 : safeTare;
  let hasWeightEstimate = uom === 'kg' || factor > 0;
  let missingConversionFactor = false;
  let hasNegativeNetWarning = false;
  let isAnomaly = false;
  let anomalyReason: string | undefined = undefined;

  if (normalizedInputUnit === 'kg') {
    grossWeight = safeInputQty;
    const rawNetWeight = grossWeight - safeTare;
    if (rawNetWeight < -0.001) {
      hasNegativeNetWarning = true;
      isAnomaly = true;
      anomalyReason = 'Tara superiore al peso lordo';
    }
    netWeight = Math.max(0, rawNetWeight);
    hasWeightEstimate = true;

    if (uom === 'kg') {
      countedUnits = Number(netWeight.toFixed(4));
    } else if (factor <= 0) {
      missingConversionFactor = true;
      countedUnits = 0;
      isAnomaly = true;
      const missingMsg =
        uom === 'mt'
          ? 'Manca fattore conversione (kg/mt)'
          : 'Manca fattore conversione (kg/pz)';
      anomalyReason = anomalyReason ? `${anomalyReason}; ${missingMsg}` : missingMsg;
    } else {
      const rawUnits = netWeight / factor;
      countedUnits = uom === 'n' ? Math.round(rawUnits) : Number(rawUnits.toFixed(4));
    }
  } else if (isDirectCount) {
    finalTareWeight = 0;
    missingConversionFactor = false;
    countedUnits = uom === 'n' ? Math.round(safeInputQty) : Number(safeInputQty.toFixed(4));
    if (factor > 0) {
      hasWeightEstimate = true;
      netWeight = Number((countedUnits * factor).toFixed(4));
      grossWeight = netWeight;
    } else {
      hasWeightEstimate = false;
      netWeight = 0;
      grossWeight = 0;
    }
  } else {
    // Mismatched legacy unit (e.g. inputUnit 'mt'/'n' on material in 'kg' or cross 'mt'/'n')
    const inputFactor = resolveMaterialConversionFactor(material, normalizedInputUnit);
    if (inputFactor <= 0 || (uom !== 'kg' && factor <= 0)) {
      missingConversionFactor = true;
      countedUnits = 0;
      hasWeightEstimate = false;
      netWeight = 0;
      grossWeight = 0;
      isAnomaly = true;
      anomalyReason = 'Fattore di conversione mancante per unità incompatibile';
    } else {
      hasWeightEstimate = true;
      netWeight = Number((safeInputQty * inputFactor).toFixed(4));
      grossWeight = Number((netWeight + finalTareWeight).toFixed(4));
      if (uom === 'kg') {
        countedUnits = netWeight;
      } else {
        const rawUnits = netWeight / factor;
        countedUnits = uom === 'n' ? Math.round(rawUnits) : Number(rawUnits.toFixed(4));
      }
    }
  }

  const finalCountedUnits = missingConversionFactor
    ? 0
    : uom === 'n'
      ? Math.round(toSafeFiniteNumber(countedUnits, 0))
      : Number(toSafeFiniteNumber(countedUnits, 0).toFixed(4));

  const finalDeltaUnits = missingConversionFactor
    ? null
    : Number((finalCountedUnits - safeTheoretical).toFixed(4));

  return {
    uom,
    inputUnit: normalizedInputUnit,
    countedUnits: finalCountedUnits,
    theoreticalUnitsAtScan: safeTheoretical,
    deltaUnits: finalDeltaUnits,
    tareWeight: Number(finalTareWeight.toFixed(4)),
    netWeight: Number(toSafeFiniteNumber(netWeight, 0).toFixed(4)),
    grossWeight: Number(toSafeFiniteNumber(grossWeight, 0).toFixed(4)),
    appliedFactor: factor,
    isDirectCount,
    hasWeightEstimate,
    missingConversionFactor,
    hasNegativeNetWarning,
    isAnomaly,
    ...(anomalyReason ? { anomalyReason } : {}),
  };
}

/**
 * Safely resolves all metrics and anomaly flags for a historical or new InventoryRecord.
 * Never throws on malformed, NaN, null, or negative historical values.
 * - For `status === 'pending'` (or missing status), resolves factors LIVE from `material`
 *   and recalculates `countedUnits` live so adding a missing factor automatically unlocks parked rows.
 */
export function resolveRecordMetrics(
  record: Partial<InventoryRecord> | null | undefined,
  material?: Partial<Pick<RawMaterial, 'unitOfMeasure' | 'conversionFactor' | 'rapportoKgMt'>> | null
): ComputedInventoryMetrics {
  const safeRecord = record || {};
  const isPendingRecord = !safeRecord.status || safeRecord.status === 'pending';

  const uom = toSafeUom(
    isPendingRecord
      ? material?.unitOfMeasure ||
          safeRecord.uom ||
          safeRecord.materialUnitOfMeasure ||
          safeRecord.inputUnit
      : safeRecord.uom ||
          safeRecord.materialUnitOfMeasure ||
          material?.unitOfMeasure ||
          safeRecord.inputUnit,
    'kg'
  );

  const storedGross = toSafeFiniteNumber(safeRecord.grossWeight, 0);
  const storedTare = toSafeFiniteNumber(safeRecord.tareWeight, 0);
  const storedNet = toSafeFiniteNumber(safeRecord.netWeight, 0);

  const hasExplicitInputUnit = Boolean(safeRecord.inputUnit);
  const inferredLegacyInputUnit: UnitOfMeasure =
    !hasExplicitInputUnit && (uom === 'mt' || uom === 'n') && storedTare > 0.0001
      ? 'kg'
      : uom;
  const inputUnit = toSafeUom(safeRecord.inputUnit, inferredLegacyInputUnit);

  const hasExplicitInputQty =
    safeRecord.inputQuantity !== undefined &&
    safeRecord.inputQuantity !== null &&
    String(safeRecord.inputQuantity).trim() !== '';

  const fallbackInputQty = hasExplicitInputQty
    ? toSafeFiniteNumber(safeRecord.inputQuantity, 0)
    : toSafeFiniteNumber(safeRecord.grossWeight ?? safeRecord.netWeight, 0);

  // Live factor resolution for pending records when material doc is available
  const resolvedConversionFactor =
    isPendingRecord && material
      ? material.conversionFactor
      : isPendingRecord
        ? material?.conversionFactor ?? safeRecord.conversionFactor
        : safeRecord.conversionFactor ?? material?.conversionFactor;

  const resolvedRapportoKgMt =
    isPendingRecord && material
      ? material.rapportoKgMt
      : isPendingRecord
        ? material?.rapportoKgMt ?? safeRecord.rapportoKgMt
        : safeRecord.rapportoKgMt ?? material?.rapportoKgMt;

  const computed = computeInventoryMetrics({
    material: {
      unitOfMeasure: uom,
      conversionFactor: resolvedConversionFactor,
      rapportoKgMt: resolvedRapportoKgMt,
    },
    inputQuantity: fallbackInputQty,
    inputUnit,
    tareWeight: inputUnit === 'kg' ? storedTare : 0,
    theoreticalUnitsAtScan: toSafeFiniteNumber(safeRecord.theoreticalUnitsAtScan, 0),
  });

  let isAnomaly = computed.isAnomaly;
  let hasNegativeNetWarning = computed.hasNegativeNetWarning;
  let anomalyReason = computed.anomalyReason;

  if (
    storedNet < -0.001 ||
    (!computed.isDirectCount && storedGross > 0 && storedGross - storedTare < -0.001)
  ) {
    isAnomaly = true;
    hasNegativeNetWarning = true;
    anomalyReason = anomalyReason || 'Tara superiore al peso lordo';
  }

  const hasValidExplicitCounted =
    typeof safeRecord.countedUnits === 'number' &&
    Number.isFinite(safeRecord.countedUnits) &&
    safeRecord.countedUnits >= 0;

  const finalCountedUnits = isPendingRecord
    ? computed.countedUnits
    : computed.missingConversionFactor
      ? 0
      : hasValidExplicitCounted
        ? uom === 'n'
          ? Math.round(safeRecord.countedUnits!)
          : Number(safeRecord.countedUnits!.toFixed(4))
        : computed.countedUnits;

  const finalNetWeight =
    !computed.isDirectCount &&
    storedNet > 0 &&
    computed.netWeight === 0 &&
    !hasExplicitInputQty
      ? Number(storedNet.toFixed(4))
      : computed.netWeight;

  const finalDeltaUnits = computed.missingConversionFactor
    ? null
    : Number((finalCountedUnits - computed.theoreticalUnitsAtScan).toFixed(4));

  return {
    ...computed,
    uom,
    countedUnits: finalCountedUnits,
    deltaUnits: finalDeltaUnits,
    netWeight: Math.max(0, finalNetWeight),
    isAnomaly,
    hasNegativeNetWarning,
    ...(anomalyReason ? { anomalyReason } : {}),
  };
}

/**
 * Extracts countedUnits in the material's native UoM from an InventoryRecord,
 * supporting both FASE 74 records (with explicit countedUnits) and legacy records.
 */
export function resolveRecordCountedUnits(
  record: Partial<InventoryRecord>,
  material?: Partial<Pick<RawMaterial, 'unitOfMeasure' | 'conversionFactor' | 'rapportoKgMt'>> | null
): number {
  return resolveRecordMetrics(record, material).countedUnits;
}

/**
 * Converts a delta in native material units to weight in KG.
 * Returns 0 when conversion factor is missing on 'mt'/'n' (never multiplies by 1).
 */
export function convertUnitsToWeightKg(
  units: number,
  material?: Partial<Pick<RawMaterial, 'unitOfMeasure' | 'conversionFactor' | 'rapportoKgMt' | 'type'>> | null,
  globalSettings?: Partial<GlobalSettings> | null
): number {
  const absUnits = Math.abs(toSafeFiniteNumber(units, 0));
  const uom = toSafeUom(material?.unitOfMeasure, 'kg');
  if (uom === 'kg') {
    return Number(absUnits.toFixed(4));
  }
  const factor = globalSettings
    ? resolveStrictWeightFactor({ ...material, unitOfMeasure: uom }, globalSettings)
    : resolveMaterialConversionFactor(material, uom);
  return factor > 0 ? Number((absUnits * factor).toFixed(4)) : 0;
}

export type LotSessionScanStatus =
  | 'SCANNED_PENDING'
  | 'SCANNED_APPROVED'
  | 'UNSCANNED'
  | 'POST_INVENTORY';

export type LotTemporalStatus =
  | 'PRE_EXISTING'
  | 'POST_SESSION_OPENED'
  | 'POST_SESSION_CLOSED';

export interface EvaluatedSessionLotItem<TRecord = InventoryRecord> extends AggregatedMaterialLot {
  scanStatus: LotSessionScanStatus;
  lotTemporalStatus: LotTemporalStatus;
  latestRecord?: TRecord | null;
}

/**
 * Resolves the canonical sessionId for any InventoryRecord (explicit or legacy).
 * Legacy records without `sessionId`:
 * - Recorded in <= 2025 -> 'VIRTUAL_2025' ("Storico Inventario 2025")
 * - Recorded in >= 2026 -> 'VIRTUAL_FREE_2026' ("Rilevazioni Libere 2026")
 */
export function resolveRecordSessionId(record?: Partial<InventoryRecord> | null): string {
  if (!record) return VIRTUAL_SESSION_2025_ID;
  const explicitId = String(record.sessionId ?? '').trim();
  if (explicitId) return explicitId;

  const parsedDate = parseRobustDate(record.recordedAt);
  if (parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.getFullYear() > 1975) {
    return parsedDate.getFullYear() <= 2025
      ? VIRTUAL_SESSION_2025_ID
      : VIRTUAL_SESSION_FREE_2026_ID;
  }

  const inferredYear = inferYearFromLotOrDdt(record.lotto);
  if (inferredYear && inferredYear >= 2026) {
    return VIRTUAL_SESSION_FREE_2026_ID;
  }

  return VIRTUAL_SESSION_2025_ID;
}

/**
 * Checks whether an InventoryRecord belongs to the specified InventoryCountingSession.
 */
export function doesRecordBelongToSession(
  record: Partial<InventoryRecord> | null | undefined,
  session: InventoryCountingSession
): boolean {
  if (!record || !session) return false;
  const explicitId = String(record.sessionId ?? '').trim();

  if (session.id === STRICT_LEGACY_ARCHIVE_SESSION_ID) {
    return !explicitId;
  }

  const resolvedId = resolveRecordSessionId(record);

  if (session.id === VIRTUAL_SESSION_2025_ID || session.id === VIRTUAL_SESSION_FREE_2026_ID) {
    return resolvedId === session.id;
  }

  // Isolamento rigoroso per campagne reali: esclusivamente record con sessionId === session.id
  return explicitId === session.id;
}

/**
 * Evaluates all active lots and scan records against a chosen InventoryCountingSession:
 * 1. Filters records belonging to the selected session (plus optional pending records from previous sessions for Tab 2).
 * 2. Matches each active lot ONLY against records of the selected session.
 * 3. Determines `lotTemporalStatus` using the lot's creation/load date (`lotLoadDate` / `lotLoadYear`) vs the session window:
 *    - When viewing a closed/historical session (e.g. "Storico Inventario 2025"), lots loaded AFTER the session closed (e.g. 2026 lots / -26 suffix)
 *      are marked `lotTemporalStatus: 'POST_SESSION_CLOSED'` and `scanStatus: 'POST_INVENTORY'` ("Caricato dopo l'inventario") and EXCLUDED from `unscannedLots` (Fantasmi).
 *    - When viewing an open session, lots loaded AFTER `session.openedAt` are marked `lotTemporalStatus: 'POST_SESSION_OPENED'`
 *      so the Admin can distinguish new DDT arrivals during the count from pre-existing lots (`'PRE_EXISTING'`).
 */
export function evaluateLotsForInventorySession<
  TRecord extends Partial<InventoryRecord> & { id: string }
>(params: {
  baseLots: AggregatedMaterialLot[];
  records: TRecord[];
  session: InventoryCountingSession;
  includePreviousPending?: boolean;
}): {
  allActiveLots: EvaluatedSessionLotItem<TRecord>[];
  unscannedLots: EvaluatedSessionLotItem<TRecord>[];
  sessionRecords: TRecord[];
  recordsForTab2: TRecord[];
} {
  const { baseLots, records, session, includePreviousPending = false } = params;

  const sessionRecords = records.filter((r) => doesRecordBelongToSession(r, session));

  const recordsForTab2 = includePreviousPending
    ? records.filter(
        (r) =>
          doesRecordBelongToSession(r, session) ||
          r.status === 'pending'
      )
    : sessionRecords;

  // Build map of latest non-rejected record per (materialId::normLotto) and (materialCode::normLotto) within the selected session
  const latestSessionRecordByMatIdKey = new Map<string, TRecord>();
  const latestSessionRecordByMatCodeKey = new Map<string, TRecord>();

  for (const rec of sessionRecords) {
    if (rec.status === 'rejected') continue;
    const normLot = normInventoryLot(rec.lotto);
    const recTime = parseRobustDate(rec.recordedAt)?.getTime() ?? 0;

    if (rec.materialId) {
      const idKey = `${rec.materialId}::${normLot}`;
      const existing = latestSessionRecordByMatIdKey.get(idKey);
      if (!existing || recTime > (parseRobustDate(existing.recordedAt)?.getTime() ?? 0)) {
        latestSessionRecordByMatIdKey.set(idKey, rec);
      }
    }

    if (rec.materialCode) {
      const codeKey = `${String(rec.materialCode).trim().toUpperCase()}::${normLot}`;
      const existing = latestSessionRecordByMatCodeKey.get(codeKey);
      if (!existing || recTime > (parseRobustDate(existing.recordedAt)?.getTime() ?? 0)) {
        latestSessionRecordByMatCodeKey.set(codeKey, rec);
      }
    }
  }

  const sessionOpenedMs = session.openedAt ? (parseRobustDate(session.openedAt)?.getTime() ?? null) : null;
  const sessionClosedMs = session.closedAt ? (parseRobustDate(session.closedAt)?.getTime() ?? null) : null;

  const allActiveLots: EvaluatedSessionLotItem<TRecord>[] = baseLots
    .map((lot) => {
      const idKey = `${lot.materialId}::${lot.normLotto}`;
      const codeKey = `${String(lot.materialCode || '').trim().toUpperCase()}::${lot.normLotto}`;
      const latestRec =
        latestSessionRecordByMatIdKey.get(idKey) ||
        latestSessionRecordByMatCodeKey.get(codeKey) ||
        null;

      const lotDateMs = lot.lotLoadDate ? (parseRobustDate(lot.lotLoadDate)?.getTime() ?? null) : null;
      const lotYear = lot.lotLoadYear || (lotDateMs ? new Date(lotDateMs).getFullYear() : 2025);

      let lotTemporalStatus: LotTemporalStatus = 'PRE_EXISTING';

      const normalizedSessionStatus = String(session.status ?? '').trim().toUpperCase();
      if (normalizedSessionStatus === 'CLOSED') {
        const isAfterSessionYear = lotYear > session.year;
        const isAfterClosedTimestamp =
          lotDateMs !== null && sessionClosedMs !== null && lotDateMs > sessionClosedMs;
        if (isAfterSessionYear || isAfterClosedTimestamp) {
          lotTemporalStatus = 'POST_SESSION_CLOSED';
        }
      } else {
        // Open session
        const isAfterOpenedTimestamp =
          !session.isVirtual &&
          lotDateMs !== null &&
          sessionOpenedMs !== null &&
          lotDateMs > sessionOpenedMs;
        const isAfterSessionYear = lotYear > session.year;
        if (isAfterOpenedTimestamp || isAfterSessionYear) {
          lotTemporalStatus = 'POST_SESSION_OPENED';
        }
      }

      let scanStatus: LotSessionScanStatus = 'UNSCANNED';
      if (latestRec) {
        scanStatus = latestRec.status === 'approved' ? 'SCANNED_APPROVED' : 'SCANNED_PENDING';
      } else if (lotTemporalStatus === 'POST_SESSION_CLOSED') {
        // Lot was loaded AFTER this closed inventory session ended -> NOT a ghost of that session!
        scanStatus = 'POST_INVENTORY';
      }

      return {
        ...lot,
        scanStatus,
        lotTemporalStatus,
        latestRecord: latestRec,
      };
    })
    // Isolamento per campagna: esclude lotti a giacenza 0 presenti solo in rilevazioni di campagne precedenti,
    // mantenendo tutti i lotti con giacenza positiva (> 0.001) e quelli a giacenza 0 battuti nella campagna corrente.
    .filter((item) => item.theoreticalUnits > 0.001 || item.latestRecord !== null);

  // Tab 3 ("Caccia ai Fantasmi"): only lots with theoreticalUnits > 0.001 AND scanStatus === 'UNSCANNED'
  // (Automatically excludes 'POST_INVENTORY' lots loaded after a closed session!)
  const unscannedLots = allActiveLots.filter(
    (item) => item.theoreticalUnits > 0.001 && item.scanStatus === 'UNSCANNED'
  );

  return {
    allActiveLots,
    unscannedLots,
    sessionRecords,
    recordsForTab2,
  };
}

/**
 * FASE 138: Normalizes a packagingId ('none', '', null, undefined -> undefined).
 */
export function normalizePackagingId(packagingId?: string | null): string | undefined {
  const clean = String(packagingId ?? '').trim();
  if (!clean || clean.toLowerCase() === 'none') return undefined;
  return clean;
}

/**
 * FASE 138: Human-readable label for a packaging / tare state.
 */
export function formatPackagingDisplayLabel(
  tareName?: string | null,
  tareWeight?: number | null
): string {
  const safeTare = Math.max(0, toSafeFiniteNumber(tareWeight, 0));
  const cleanName = String(tareName ?? '').trim();
  if (cleanName && cleanName.toUpperCase() !== 'N/D') {
    return cleanName;
  }
  if (safeTare <= 0.0001) {
    return 'Nessuna Tara';
  }
  return `Tara ${safeTare.toFixed(3)} kg`;
}

/**
 * FASE 138: Evaluates whether the selected packaging differs from the active lot's current packaging.
 * Always returns `packagingChanged: false` when `inputQuantity <= 0` (exhausted lot declaration)
 * or when the lot does not exist yet in `batches[]`.
 */
export function evaluateLotPackagingChange(params: {
  inputQuantity: number;
  matchingLot?: Pick<AggregatedMaterialLot, 'packagingId' | 'tareWeight' | 'tareName'> | null;
  newPackagingId?: string | null;
  newTareWeight: number;
  newTareName?: string | null;
}): {
  packagingChanged: boolean;
  previousPackagingId?: string;
  previousTareName: string;
  previousTareWeight: number;
  newPackagingId?: string;
  newTareName: string;
  newTareWeight: number;
} {
  const { inputQuantity, matchingLot, newPackagingId, newTareWeight, newTareName } = params;
  const safeQty = toSafeFiniteNumber(inputQuantity, 0);

  const prevPkgId = normalizePackagingId(matchingLot?.packagingId);
  const prevTareWeight = Number(Math.max(0, toSafeFiniteNumber(matchingLot?.tareWeight, 0)).toFixed(4));
  const prevTareName = formatPackagingDisplayLabel(matchingLot?.tareName, prevTareWeight);

  const nextPkgId = normalizePackagingId(newPackagingId);
  const rawNextTare = Number(Math.max(0, toSafeFiniteNumber(newTareWeight, 0)).toFixed(4));
  const effectiveNextTare = nextPkgId ? rawNextTare : 0;
  const effectiveNextName =
    effectiveNextTare <= 0.0001
      ? 'Nessuna Tara'
      : formatPackagingDisplayLabel(newTareName, effectiveNextTare);

  if (!matchingLot || safeQty <= 0) {
    return {
      packagingChanged: false,
      ...(prevPkgId ? { previousPackagingId: prevPkgId } : {}),
      previousTareName: prevTareName,
      previousTareWeight: prevTareWeight,
      ...(nextPkgId ? { newPackagingId: nextPkgId } : {}),
      newTareName: effectiveNextName,
      newTareWeight: effectiveNextTare,
    };
  }

  const idDiffers = prevPkgId !== nextPkgId;
  const tareDiffers = Math.abs(prevTareWeight - effectiveNextTare) > 0.0005;
  const packagingChanged = idDiffers || tareDiffers;

  return {
    packagingChanged,
    ...(prevPkgId ? { previousPackagingId: prevPkgId } : {}),
    previousTareName: prevTareName,
    previousTareWeight: prevTareWeight,
    ...(nextPkgId ? { newPackagingId: nextPkgId } : {}),
    newTareName: effectiveNextName,
    newTareWeight: effectiveNextTare,
  };
}

/**
 * FASE 138: Updates packagingId, tareWeight, tareName, and realigns grossWeight on all active
 * sub-batches of `lotNumber`, WITHOUT EVER altering `netQuantity`.
 * Captures `previousBatchPackagings` before mutating so `restoreBatchPackagingsFromSnapshot`
 * can restore the exact pre-approval state on revert.
 */
export function applyPackagingUpdateToLotBatches(
  batches: RawMaterialBatch[],
  lotNumber: string | null | undefined,
  newPackaging: {
    packagingId?: string | null;
    tareWeight: number;
    tareName?: string | null;
  },
  material?: Partial<Pick<RawMaterial, 'unitOfMeasure' | 'conversionFactor' | 'rapportoKgMt'>> | null
): {
  updatedBatches: RawMaterialBatch[];
  previousBatchPackagings: PreviousBatchPackagingSnapshot[];
} {
  const safeBatches = Array.isArray(batches) ? batches : [];
  const targetNorm = normInventoryLot(lotNumber);

  const cleanPkgId = normalizePackagingId(newPackaging.packagingId);
  const explicitNone =
    !cleanPkgId && String(newPackaging.packagingId ?? '').trim().toLowerCase() === 'none';
  const effectiveTareWeight = explicitNone
    ? 0
    : Number(Math.max(0, toSafeFiniteNumber(newPackaging.tareWeight, 0)).toFixed(4));
  const effectiveTareName =
    effectiveTareWeight <= 0.0001
      ? 'Nessuna Tara'
      : formatPackagingDisplayLabel(newPackaging.tareName, effectiveTareWeight);

  const uom = toSafeUom(material?.unitOfMeasure, 'kg');
  const factor = resolveMaterialConversionFactor(material, uom);

  const previousBatchPackagings: PreviousBatchPackagingSnapshot[] = [];

  const mapped = safeBatches.map((b) => {
    const isSameLot = normInventoryLot(b.lotto) === targetNorm;
    const isActiveSubBatch =
      !b.isExhausted &&
      (b.currentQuantity === undefined || toSafeFiniteNumber(b.currentQuantity, 0) > 0.001);

    if (!isSameLot || !isActiveSubBatch) {
      return { ...b };
    }

    const snap: PreviousBatchPackagingSnapshot = {
      batchId: b.id,
      ...(b.packagingId ? { packagingId: b.packagingId } : {}),
      tareWeight: toSafeFiniteNumber(b.tareWeight, 0),
      ...(b.tareName !== undefined ? { tareName: b.tareName } : {}),
      grossWeight: toSafeFiniteNumber(b.grossWeight, 0),
    };
    previousBatchPackagings.push(snap);

    const netQty = toSafeFiniteNumber(b.netQuantity, 0);
    const originalBatchNetWeightKg =
      factor > 0
        ? netQty * factor
        : Math.max(0, toSafeFiniteNumber(b.grossWeight, 0) - toSafeFiniteNumber(b.tareWeight, 0));

    const nextBatch: RawMaterialBatch = { ...b };
    if (cleanPkgId) {
      nextBatch.packagingId = cleanPkgId;
    } else {
      delete nextBatch.packagingId;
    }
    nextBatch.tareWeight = effectiveTareWeight;
    nextBatch.tareName = effectiveTareName;
    nextBatch.grossWeight = Number((originalBatchNetWeightKg + effectiveTareWeight).toFixed(4));

    return nextBatch;
  });

  return {
    updatedBatches: stripDerivedBatchFields(mapped),
    previousBatchPackagings,
  };
}

/**
 * FASE 138: Symmetric pure helper to restore original packagingId, tareWeight, tareName,
 * and grossWeight on sub-batches during `revertLedgerInventoryRecord`.
 */
export function restoreBatchPackagingsFromSnapshot(
  batches: RawMaterialBatch[],
  previousBatchPackagings?: PreviousBatchPackagingSnapshot[] | null
): RawMaterialBatch[] {
  const safeBatches = Array.isArray(batches) ? batches : [];
  if (!Array.isArray(previousBatchPackagings) || previousBatchPackagings.length === 0) {
    return stripDerivedBatchFields(safeBatches);
  }

  const snapById = new Map<string, PreviousBatchPackagingSnapshot>();
  for (const s of previousBatchPackagings) {
    if (s && s.batchId) {
      snapById.set(s.batchId, s);
    }
  }

  const restored = safeBatches.map((b) => {
    const snap = snapById.get(b.id);
    if (!snap) return { ...b };

    const nextBatch: RawMaterialBatch = { ...b };
    if (snap.packagingId) {
      nextBatch.packagingId = snap.packagingId;
    } else {
      delete nextBatch.packagingId;
    }
    nextBatch.tareWeight = toSafeFiniteNumber(snap.tareWeight, 0);
    if (snap.tareName !== undefined) {
      nextBatch.tareName = snap.tareName;
    } else {
      delete nextBatch.tareName;
    }
    nextBatch.grossWeight = toSafeFiniteNumber(snap.grossWeight, 0);
    return nextBatch;
  });

  return stripDerivedBatchFields(restored);
}

export interface PositiveAdjustmentBatchPlan {
  unclampedLotBalance: number;
  deficitCompensatedUnits: number;
  batchNetQuantity: number;
}

/**
 * Calcola la dimensione netta del sub-batch di reintegro positivo tenendo conto
 * dell'eventuale deficit storico FIFO non clampato sul lotto (`sumLoaded - sumWithdrawn < 0`).
 * Se `unclampedLotBalance < 0`, il sub-batch compensa il deficit storico più il target contato,
 * garantendo che dopo `hydrateMaterialWithWithdrawals` il residuo netto coincida con `targetCountedUnits`.
 */
export function computePositiveAdjustmentBatchPlan(params: {
  batches?: RawMaterialBatch[] | null;
  withdrawals?: MaterialWithdrawal[] | null;
  lotto: string;
  targetCountedUnits: number;
  delta: number;
}): PositiveAdjustmentBatchPlan {
  const normLot = normInventoryLot(params.lotto);
  const safeBatches = Array.isArray(params.batches) ? params.batches : [];
  const safeWithdrawals = Array.isArray(params.withdrawals) ? params.withdrawals : [];

  const sumLoaded = safeBatches
    .filter((b) => normInventoryLot(b?.lotto) === normLot)
    .reduce((acc, b) => acc + toSafeFiniteNumber(b?.netQuantity, 0), 0);

  const sumWithdrawn = safeWithdrawals
    .filter((w) => w && w.status !== 'cancelled' && normInventoryLot(w.lotto) === normLot)
    .reduce((acc, w) => acc + toSafeFiniteNumber(w.consumedUnits, 0), 0);

  const unclampedLotBalance = Number((sumLoaded - sumWithdrawn).toFixed(4));
  const safeTarget = Number(toSafeFiniteNumber(params.targetCountedUnits, 0).toFixed(4));
  const safeDelta = Number(toSafeFiniteNumber(params.delta, 0).toFixed(4));

  if (unclampedLotBalance < 0) {
    const deficitCompensatedUnits = Number(Math.abs(unclampedLotBalance).toFixed(4));
    const batchNetQuantity = Number(Math.max(0, safeTarget - unclampedLotBalance).toFixed(4));
    return {
      unclampedLotBalance,
      deficitCompensatedUnits,
      batchNetQuantity,
    };
  }

  return {
    unclampedLotBalance,
    deficitCompensatedUnits: 0,
    batchNetQuantity: Number(Math.max(0, safeDelta).toFixed(4)),
  };
}



