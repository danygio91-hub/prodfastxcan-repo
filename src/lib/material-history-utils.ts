import type { InventoryRecord, MaterialWithdrawal, RawMaterialBatch } from '@/types';
import type { GlobalSettings } from './settings-types';
import {
  isInventoryManagedBatch,
  isInventoryManagedWithdrawal,
  normBatchLot,
} from './batch-mutation-guards';
import { resolveStrictWeightFactor } from './stock-logic';
import { formatDisplayStock, parseRobustDate } from './utils';

export type MaterialHistoryMovementKind =
  | 'CARICO'
  | 'RIENTRO'
  | 'RETTIFICA_INVENTARIO_POS'
  | 'RETTIFICA_INVENTARIO_NEG'
  | 'AGGIUSTAMENTO_POS'
  | 'AGGIUSTAMENTO_NEG'
  | 'SCARICO'
  | 'INVENTORY_CHECK';

export interface MaterialHistoryMovement {
  id: string;
  sourceType: 'batch' | 'withdrawal' | 'inventory_check';
  kind: MaterialHistoryMovementKind;
  badgeLabel: string;
  dateIso: string;
  dateMs: number;
  lotto: string;
  description: string;
  signedQuantity: number;
  signedBaseUnits: number;
  unit: string;
  isCancelled: boolean;
  isInventoryManaged: boolean;
  canDelete: boolean;
}

export interface MaterialHistoryResult {
  movements: MaterialHistoryMovement[];
  totalLoaded: number;
  totalWithdrawn: number;
  balance: number;
  hasFifoDeficit: boolean;
  cancelledCount: number;
}

/**
 * Calcola in unità base il valore effettivo di un movimento `MaterialWithdrawal`,
 * gestendo anche eventuali scarichi legacy in KG dove `consumedUnits` è 0/assente
 * ma `consumedWeight > 0`.
 */
export function resolveWithdrawalBaseUnits(
  w: Partial<MaterialWithdrawal>,
  material: {
    unitOfMeasure?: string;
    type?: string;
    conversionFactor?: number | null;
    rapportoKgMt?: number | null;
  },
  globalSettings?: Partial<GlobalSettings> | null
): {
  baseUnits: number;
  displayQty: number;
  displayUnit: string;
} {
  const baseUom = String(material.unitOfMeasure || 'kg').trim().toLowerCase();
  const baseUomUpper = baseUom.toUpperCase();

  const hasUnits =
    w.consumedUnits !== undefined &&
    w.consumedUnits !== null &&
    Number.isFinite(Number(w.consumedUnits)) &&
    Math.abs(Number(w.consumedUnits)) > 1e-6;

  const hasWeight =
    w.consumedWeight !== undefined &&
    w.consumedWeight !== null &&
    Number.isFinite(Number(w.consumedWeight)) &&
    Math.abs(Number(w.consumedWeight)) > 1e-6;

  if (hasUnits) {
    const units = Number(w.consumedUnits);
    return {
      baseUnits: units,
      displayQty: units,
      displayUnit: baseUomUpper,
    };
  }

  if (hasWeight) {
    const weight = Number(w.consumedWeight);
    if (baseUom === 'kg') {
      return {
        baseUnits: weight,
        displayQty: weight,
        displayUnit: 'KG',
      };
    }
    const factor = resolveStrictWeightFactor(material as any, globalSettings);
    const convertedUnits = factor > 0 ? Number((weight / factor).toFixed(3)) : 0;
    return {
      baseUnits: convertedUnits,
      displayQty: weight,
      displayUnit: 'KG',
    };
  }

  return {
    baseUnits: 0,
    displayQty: 0,
    displayUnit: baseUomUpper,
  };
}

function toSafeDateInfo(rawDate: unknown): { dateIso: string; dateMs: number } {
  const d = parseRobustDate(rawDate);
  if (!d) return { dateIso: '', dateMs: 0 };
  return { dateIso: d.toISOString(), dateMs: d.getTime() };
}

/**
 * Costruisce lo storico unificato e deterministico per un materiale o singolo lotto,
 * condiviso tra Gestione Lotti (`batch-management`) e Gestione Materie Prime (`raw-material-management`).
 */
export function buildMaterialHistoryMovements(params: {
  batches?: RawMaterialBatch[] | null;
  withdrawals?: MaterialWithdrawal[] | null;
  inventoryRecords?: Array<
    Partial<InventoryRecord> & { timestamp?: any; countedAt?: any; delta?: number }
  > | null;
  unitOfMeasure?: string;
  materialType?: string;
  conversionFactor?: number | null;
  rapportoKgMt?: number | null;
  globalSettings?: Partial<GlobalSettings> | null;
  lottoFilter?: string | null;
  includeCancelled?: boolean;
}): MaterialHistoryResult {
  const baseUom = String(params.unitOfMeasure || 'kg').trim().toLowerCase();
  const baseUomUpper = baseUom.toUpperCase();
  const includeCancelled = Boolean(params.includeCancelled);
  const targetLotNorm = params.lottoFilter ? normBatchLot(params.lottoFilter) : null;

  const safeBatches = (Array.isArray(params.batches) ? params.batches : []).filter((b) =>
    targetLotNorm ? normBatchLot(b?.lotto) === targetLotNorm : true
  );
  const safeWithdrawals = (Array.isArray(params.withdrawals) ? params.withdrawals : []).filter(
    (w) => (targetLotNorm ? normBatchLot(w?.lotto) === targetLotNorm : true)
  );

  let totalLoaded = 0;
  let totalWithdrawn = 0;
  let cancelledCount = 0;
  const allMovements: MaterialHistoryMovement[] = [];

  for (const b of safeBatches) {
    if (!b) continue;
    const { dateIso, dateMs } = toSafeDateInfo(b.date);
    const lottoLabel = String(b.lotto || '').trim() || 'SENZA_LOTTO';
    const qty = Number(b.netQuantity || 0);
    const ddtUpper = String(b.ddt || '').trim().toUpperCase();
    const isSsotInvAdjustment =
      b.type === 'RETTIFICA_INVENTARIO' ||
      String(b.id || '').startsWith('batch-inv-ssot-') ||
      ddtUpper === 'RETTIFICA-INV';
    const isLegacyInitialInventory =
      !isSsotInvAdjustment && ddtUpper === 'INVENTARIO';
    const isInv =
      isSsotInvAdjustment ||
      (!isLegacyInitialInventory && isInventoryManagedBatch(b));
    const isAdj =
      !isInv &&
      !isLegacyInitialInventory &&
      (b.type === 'RETTIFICA' ||
        b.ddt === 'RETTIFICA-STOCK' ||
        b.ddt === 'RETTIFICA INIZIALE');
    const isReturn =
      !isInv &&
      !isAdj &&
      !isLegacyInitialInventory &&
      Boolean(b.isReturn || b.type === 'CARICO_RIENTRO');

    let kind: MaterialHistoryMovementKind = 'CARICO';
    let badgeLabel = 'Carico';
    let description = isLegacyInitialInventory
      ? `Carico Inventario Iniziale - Lotto: ${lottoLabel} - DDT: ${b.ddt}`
      : `Carico - Lotto: ${lottoLabel}${b.ddt ? ` - DDT: ${b.ddt}` : ''}`;

    if (isInv) {
      kind = 'RETTIFICA_INVENTARIO_POS';
      badgeLabel = 'Rettifica Inventario (+)';
      description = `Rettifica Inventario (+) - Lotto: ${lottoLabel}${b.ddt ? ` (${b.ddt})` : ''}`;
    } else if (isAdj) {
      kind = 'AGGIUSTAMENTO_POS';
      badgeLabel = 'Aggiustamento (+)';
      description = `Aggiustamento stock (+) - Lotto: ${lottoLabel}${b.ddt ? ` (${b.ddt})` : ''}`;
    } else if (isReturn) {
      kind = 'RIENTRO';
      badgeLabel = 'Rientro';
      const noteText = b.notes ? ` - ${b.notes}` : '';
      description = `Rientro - Lotto: ${lottoLabel}${b.ddt ? ` - DDT: ${b.ddt}` : ''}${noteText}`;
    }

    totalLoaded += qty;

    allMovements.push({
      id: b.id,
      sourceType: 'batch',
      kind,
      badgeLabel,
      dateIso,
      dateMs,
      lotto: lottoLabel,
      description,
      signedQuantity: qty,
      signedBaseUnits: qty,
      unit: baseUomUpper,
      isCancelled: false,
      isInventoryManaged: isInv,
      canDelete: !isInventoryManagedBatch(b),
    });
  }

  for (const w of safeWithdrawals) {
    if (!w) continue;
    const isCancelled = w.status === 'cancelled';
    if (isCancelled) cancelledCount++;

    const { dateIso, dateMs } = toSafeDateInfo(w.withdrawalDate);
    const lottoLabel = String(w.lotto || '').trim() || 'SENZA_LOTTO';
    const isInv = isInventoryManagedWithdrawal(w);

    const { baseUnits, displayQty, displayUnit } = resolveWithdrawalBaseUnits(
      w,
      {
        unitOfMeasure: baseUom,
        type: params.materialType,
        conversionFactor: params.conversionFactor,
        rapportoKgMt: params.rapportoKgMt,
      },
      params.globalSettings
    );

    let kind: MaterialHistoryMovementKind = 'SCARICO';
    let badgeLabel = 'Scarico';
    let signedQuantity = -Math.abs(displayQty);
    let signedBaseUnits = -Math.abs(baseUnits);

    if (isInv) {
      kind = 'RETTIFICA_INVENTARIO_NEG';
      badgeLabel = 'Rettifica Inventario (-)';
    } else if (w.source === 'adjustment') {
      if (baseUnits < 0 || displayQty < 0) {
        kind = 'AGGIUSTAMENTO_POS';
        badgeLabel = 'Aggiustamento (+)';
        signedQuantity = Math.abs(displayQty);
        signedBaseUnits = Math.abs(baseUnits);
      } else {
        kind = 'AGGIUSTAMENTO_NEG';
        badgeLabel = 'Aggiustamento (-)';
      }
    }

    const pfs = Array.isArray(w.jobOrderPFs) ? w.jobOrderPFs.filter(Boolean) : [];
    const baseDesc =
      pfs.length > 0
        ? `Commesse: ${pfs.join(', ')}`
        : w.notes?.trim() || (isInv ? 'Rettifica Inventario (-)' : 'Prelievo / Scarico');
    const opSuffix =
      w.operatorName && !isInv ? ` • Op: ${w.operatorName}` : '';
    const description = `${baseDesc}${opSuffix}`;

    if (!isCancelled) {
      if (signedBaseUnits >= 0) {
        totalLoaded += signedBaseUnits;
      } else {
        totalWithdrawn += Math.abs(signedBaseUnits);
      }
    }

    if (!isCancelled || includeCancelled) {
      allMovements.push({
        id: w.id,
        sourceType: 'withdrawal',
        kind,
        badgeLabel,
        dateIso,
        dateMs,
        lotto: lottoLabel,
        description,
        signedQuantity,
        signedBaseUnits,
        unit: displayUnit,
        isCancelled,
        isInventoryManaged: isInv,
        canDelete: !isCancelled && !isInv,
      });
    }
  }

  const linkedBatchRecordIds = new Set(
    safeBatches
      .map((b) => String(b?.inventoryRecordId ?? '').trim())
      .filter(Boolean)
  );

  const safeInventoryRecords = (
    Array.isArray(params.inventoryRecords) ? params.inventoryRecords : []
  ).filter((r) => (targetLotNorm ? normBatchLot(r?.lotto) === targetLotNorm : true));

  for (const r of safeInventoryRecords) {
    if (!r || r.status !== 'approved') continue;

    const rawCheckDate =
      (r as any).timestamp ??
      (r as any).countedAt ??
      r.recordedAt ??
      r.approvedAt ??
      (r as any).updatedAt;
    const { dateIso, dateMs } = toSafeDateInfo(rawCheckDate);
    const lottoLabel = String(r.lotto || '').trim() || 'SENZA_LOTTO';
    const countedVal = Number(r.countedUnits ?? r.inputQuantity ?? 0);

    // Solo i record approvati con Delta = 0 esplicito (ledgerActionType === 'NONE' oppure deltaApplied/delta === 0 senza batch collegato)
    // generano la riga punto fermo "Verifica Inventario". I record legacy 2025 privi di delta/ledgerActionType vengono esclusi.
    const actionType = r.ledgerActionType;
    const explicitDelta =
      typeof r.deltaApplied === 'number' && Number.isFinite(r.deltaApplied)
        ? r.deltaApplied
        : typeof (r as any).delta === 'number' && Number.isFinite((r as any).delta)
          ? (r as any).delta
          : null;
    const hasLinkedBatch =
      Boolean(r.id && linkedBatchRecordIds.has(String(r.id))) ||
      safeBatches.some((b) => {
        if (!b || normBatchLot(b.lotto) !== normBatchLot(r.lotto)) return false;
        const bMs = toSafeDateInfo(b.date).dateMs;
        const sameMinute = bMs > 0 && dateMs > 0 && Math.abs(bMs - dateMs) <= 120_000;
        const sameQty = Math.abs(Number(b.netQuantity || 0) - countedVal) <= 0.01;
        return sameMinute && sameQty;
      });

    const isZeroDelta =
      actionType === 'NONE' ||
      (!actionType &&
        explicitDelta !== null &&
        Math.abs(explicitDelta) <= 0.0001 &&
        !hasLinkedBatch);
    if (!isZeroDelta) continue;

    const countedText = formatDisplayStock(countedVal, baseUom);
    const opPart = r.operatorName ? ` • Op: ${r.operatorName}` : '';
    const sessionPart = r.sessionName ? ` • ${r.sessionName}` : '';

    allMovements.push({
      id: String(r.id || `inv-check-${lottoLabel}-${dateMs}`),
      sourceType: 'inventory_check',
      kind: 'INVENTORY_CHECK',
      badgeLabel: 'Verifica Inventario',
      dateIso,
      dateMs,
      lotto: lottoLabel,
      description: `Allineato a ${countedText} ${baseUomUpper}${opPart}${sessionPart}`,
      signedQuantity: 0,
      signedBaseUnits: 0,
      unit: baseUomUpper,
      isCancelled: false,
      isInventoryManaged: true,
      canDelete: false,
    });
  }

  allMovements.sort((a, b) => b.dateMs - a.dateMs);

  const roundedLoaded = Number(totalLoaded.toFixed(3));
  const roundedWithdrawn = Number(totalWithdrawn.toFixed(3));
  const balance = Number((roundedLoaded - roundedWithdrawn).toFixed(3));

  return {
    movements: allMovements,
    totalLoaded: roundedLoaded,
    totalWithdrawn: roundedWithdrawn,
    balance,
    hasFifoDeficit: balance < -0.001,
    cancelledCount,
  };
}

