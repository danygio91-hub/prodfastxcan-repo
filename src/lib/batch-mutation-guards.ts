import type {
  Article,
  JobOrder,
  MaterialWithdrawal,
  PurchaseOrder,
  RawMaterial,
  RawMaterialBatch,
  UnitOfMeasure,
} from '@/types';
import {
  findMaterialTypeConfig,
  type GlobalSettings,
} from './settings-types';
import {
  normStockLot,
  resolveStrictWeightFactor,
  stripDerivedBatchFields,
} from './stock-logic';

const EPS = 0.001;

export function normBatchLot(lotto?: string | null): string {
  return normStockLot(lotto);
}

/**
 * Validazione rigorosa di un campo numerico (no NaN, no Infinity, no stringhe vuote).
 */
export function parseStrictFiniteNumber(
  raw: unknown,
  options?: { fieldName?: string; allowZero?: boolean; allowNegative?: boolean }
): { ok: true; value: number } | { ok: false; error: string } {
  const label = options?.fieldName || 'valore numerico';
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: false, error: `Campo ${label} mancante o vuoto.` };
  }
  const normalized = typeof raw === 'string' ? raw.trim().replace(',', '.') : raw;
  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `Valore non valido per ${label}.` };
  }
  if (!options?.allowNegative && num < 0) {
    return { ok: false, error: `${label} non può essere negativo.` };
  }
  if (!options?.allowZero && num <= 0) {
    return { ok: false, error: `${label} deve essere maggiore di zero.` };
  }
  return { ok: true, value: num };
}

/**
 * Normalizza packagingId / tareWeight / tareName:
 * non persiste mai `'none'` su Firestore; quando la tara è assente rimuove packagingId e tareName.
 */
export function normalizeBatchPackagingFields(params: {
  packagingId?: string | null;
  tareWeight?: number | null;
  tareName?: string | null;
}): {
  packagingId?: string;
  tareWeight: number;
  tareName?: string;
} {
  const rawId = String(params.packagingId ?? '').trim();
  const hasRealPkgId = Boolean(rawId && rawId.toLowerCase() !== 'none');
  const rawTare = Number(params.tareWeight ?? 0);
  const safeTare = Number.isFinite(rawTare) && rawTare > 0 ? Number(rawTare.toFixed(3)) : 0;

  if (!hasRealPkgId && safeTare <= 0.0001) {
    return { tareWeight: 0 };
  }

  const rawTareName = String(params.tareName ?? '').trim();
  const cleanTareName =
    rawTareName && rawTareName.toLowerCase() !== 'nessuna tara' && rawTareName !== 'N/D'
      ? rawTareName
      : undefined;

  return {
    ...(hasRealPkgId ? { packagingId: rawId } : {}),
    tareWeight: safeTare,
    ...(cleanTareName && safeTare > 0.0001 ? { tareName: cleanTareName } : {}),
  };
}

/**
 * Applica i campi imballo normalizzati ad un batch esistente, rimuovendo
 * esplicitamente `packagingId` e `tareName` se è stata scelta "Nessuna Tara".
 */
export function applyNormalizedPackagingToBatch(
  batch: RawMaterialBatch,
  params: {
    packagingId?: string | null;
    tareWeight?: number | null;
    tareName?: string | null;
  }
): RawMaterialBatch {
  const normalized = normalizeBatchPackagingFields(params);
  const next: RawMaterialBatch = { ...batch, tareWeight: normalized.tareWeight };
  if (normalized.packagingId) {
    next.packagingId = normalized.packagingId;
  } else {
    delete next.packagingId;
  }
  if (normalized.tareName) {
    next.tareName = normalized.tareName;
  } else {
    delete next.tareName;
  }
  return next;
}

/**
 * Conversione stretta KG <-> unità base SENZA fallback silenzioso 1:1.
 * Se è richiesta una conversione KG <-> N/MT ma manca il fattore in anagrafica
 * (o `hasConversion === false`), blocca esplicitamente con errore descrittivo.
 */
export function convertBatchQuantityStrictly(params: {
  material: Partial<RawMaterial>;
  globalSettings?: Partial<GlobalSettings> | null;
  quantity: number;
  inputUom: UnitOfMeasure | string;
}):
  | {
      ok: true;
      unitsInBaseUom: number;
      weightKg: number;
      weightFactor: number;
    }
  | { ok: false; error: string } {
  const { material, globalSettings, quantity, inputUom } = params;
  if (!Number.isFinite(quantity) || quantity < 0) {
    return { ok: false, error: 'Quantità non valida o negativa.' };
  }

  const baseUom = String(material.unitOfMeasure || 'n').trim().toLowerCase() as UnitOfMeasure;
  const srcUom = String(inputUom || baseUom).trim().toLowerCase() as UnitOfMeasure;

  if (srcUom !== baseUom && srcUom !== 'kg' && baseUom !== 'kg') {
    return {
      ok: false,
      error: `Unità "${srcUom.toUpperCase()}" non compatibile con l'unità base del materiale (${baseUom.toUpperCase()}).`,
    };
  }

  // Fattore kg/unità secondo SSoT (senza fallback 1:1)
  const rawTypeCfg =
    globalSettings && material.type
      ? findMaterialTypeConfig(material.type, globalSettings)
      : undefined;
  const conversionDisabled = rawTypeCfg?.hasConversion === false;

  const explicitRatio =
    baseUom === 'mt' || srcUom === 'mt'
      ? Number(material.rapportoKgMt || material.conversionFactor || 0)
      : Number(material.conversionFactor || material.rapportoKgMt || 0);
  const safeRatio =
    !conversionDisabled && Number.isFinite(explicitRatio) && explicitRatio > 0
      ? explicitRatio
      : 0;

  if (srcUom === baseUom) {
    const unitsInBaseUom =
      baseUom === 'n' ? Math.round(quantity) : Number(quantity.toFixed(3));
    if (baseUom === 'kg') {
      return {
        ok: true,
        unitsInBaseUom,
        weightKg: unitsInBaseUom,
        weightFactor: 1,
      };
    }
    const strictFactor = resolveStrictWeightFactor(material, globalSettings);
    const weightKg =
      strictFactor > 0 ? Number((unitsInBaseUom * strictFactor).toFixed(3)) : 0;
    return {
      ok: true,
      unitsInBaseUom,
      weightKg,
      weightFactor: strictFactor,
    };
  }

  // Conversione cross-unit KG <-> N/MT
  if (safeRatio <= 0) {
    return {
      ok: false,
      error: `Conversione ${srcUom.toUpperCase()} -> ${baseUom.toUpperCase()} bloccata: fattore di conversione mancante o disabilitato in anagrafica per "${material.code || 'materiale'}".`,
    };
  }

  if (srcUom === 'kg') {
    const rawUnits = quantity / safeRatio;
    const unitsInBaseUom =
      baseUom === 'n' ? Math.round(rawUnits) : Number(rawUnits.toFixed(3));
    return {
      ok: true,
      unitsInBaseUom,
      weightKg: Number(quantity.toFixed(3)),
      weightFactor: safeRatio,
    };
  }

  // baseUom === 'kg' e srcUom è 'mt' | 'n'
  const weightKg = Number((quantity * safeRatio).toFixed(3));
  return {
    ok: true,
    unitsInBaseUom: weightKg,
    weightKg,
    weightFactor: safeRatio,
  };
}

export function isInventoryManagedBatch(
  batch?: Partial<RawMaterialBatch> | null
): boolean {
  if (!batch) return false;
  return (
    Boolean(String(batch.inventoryRecordId ?? '').trim()) ||
    String(batch.id ?? '').startsWith('batch-inv-ssot-') ||
    batch.type === 'RETTIFICA_INVENTARIO'
  );
}

export function isInventoryManagedWithdrawal(
  w?: Partial<MaterialWithdrawal> | null
): boolean {
  if (!w) return false;
  return (
    Boolean(String(w.inventoryRecordId ?? '').trim()) ||
    w.source === 'inventory_reconciliation' ||
    w.type === 'RETTIFICA_INVENTARIO' ||
    String(w.id ?? '').startsWith('w-inv-ssot-')
  );
}

/**
 * Guardia eliminazione sub-batch:
 * 1) blocca sub-batch generati da rettifiche inventario SSoT;
 * 2) blocca se la rimozione porterebbe il carico del lotto sotto gli scarichi attivi.
 */
export function validateDeleteBatchGuard(params: {
  batches?: RawMaterialBatch[] | null;
  withdrawals?: MaterialWithdrawal[] | null;
  batchId: string;
}):
  | { ok: true; deletedBatch: RawMaterialBatch; updatedBatches: RawMaterialBatch[] }
  | { ok: false; error: string } {
  const safeBatches = Array.isArray(params.batches) ? params.batches : [];
  const safeWithdrawals = Array.isArray(params.withdrawals) ? params.withdrawals : [];
  const target = safeBatches.find((b) => b.id === params.batchId);

  if (!target) {
    return { ok: false, error: 'Lotto non trovato.' };
  }

  if (isInventoryManagedBatch(target)) {
    return {
      ok: false,
      error:
        'Questo carico deriva da una rettifica di inventario: usa la funzione Storno nel Registro Inventario.',
    };
  }

  const targetLotNorm = normBatchLot(target.lotto);
  const remainingLoaded = safeBatches
    .filter((b) => b.id !== params.batchId && normBatchLot(b.lotto) === targetLotNorm)
    .reduce((sum, b) => sum + Number(b.netQuantity || 0), 0);

  const activeWithdrawn = safeWithdrawals
    .filter((w) => w && w.status !== 'cancelled' && normBatchLot(w.lotto) === targetLotNorm)
    .reduce((sum, w) => sum + Number(w.consumedUnits || 0), 0);

  if (remainingLoaded < activeWithdrawn - EPS) {
    return {
      ok: false,
      error: `Impossibile eliminare questo carico: sul lotto ${target.lotto || targetLotNorm} risultano già scaricati ${Number(activeWithdrawn.toFixed(3))} (rimarrebbero solo ${Number(remainingLoaded.toFixed(3))} caricati). Storna prima gli scarichi collegati.`,
    };
  }

  const updatedBatches = stripDerivedBatchFields(
    safeBatches.filter((b) => b.id !== params.batchId)
  );
  return { ok: true, deletedBatch: target, updatedBatches };
}

/**
 * Guardia eliminazione/storno singolo prelievo.
 */
export function validateDeleteWithdrawalGuard(params: {
  withdrawal?: Partial<MaterialWithdrawal> | null;
  sessionStatus?: string | null;
}):
  | { ok: true; mode: 'soft_cancel' | 'delete' }
  | { ok: false; error: string } {
  const { withdrawal, sessionStatus } = params;
  if (!withdrawal) {
    return { ok: false, error: 'Movimento non trovato.' };
  }

  if (isInventoryManagedWithdrawal(withdrawal)) {
    return {
      ok: false,
      error:
        'Questo scarico deriva da una rettifica di inventario: usa la funzione Storno nel Registro Inventario.',
    };
  }

  if (withdrawal.status === 'cancelled') {
    return { ok: false, error: 'Questo movimento è già stato stornato/annullato.' };
  }

  const isLinkedToJobOrSession =
    (Array.isArray(withdrawal.jobIds) && withdrawal.jobIds.length > 0) ||
    Boolean(String(withdrawal.sessionId ?? '').trim());

  if (isLinkedToJobOrSession) {
    if (
      String(withdrawal.sessionId ?? '').trim() &&
      String(sessionStatus ?? '').toLowerCase() === 'open'
    ) {
      return {
        ok: false,
        error:
          'Impossibile stornare il prelievo: la sessione materiale collegata è ancora aperta. Chiudila o gestiscila dalle Sessioni Materiale.',
      };
    }
    return { ok: true, mode: 'soft_cancel' };
  }

  return { ok: true, mode: 'delete' };
}

/**
 * Aggiorna un sub-batch in-place SENZA mai duplicarlo come CARICO_RIENTRO:
 * - blocca la rinomina del numero lotto se sul lotto originario esistono scarichi attivi;
 * - blocca riduzioni che porterebbero il carico del lotto sotto il totale già scaricato;
 * - normalizza packagingId ('none' rimosso) e strippa campi derivati.
 */
export function applySubBatchUpdateWithGuards(params: {
  batches?: RawMaterialBatch[] | null;
  withdrawals?: MaterialWithdrawal[] | null;
  batchId: string;
  lotto?: string | null;
  dateIso: string;
  ddt: string;
  netQuantity: number;
  grossWeight: number;
  packagingId?: string | null;
  tareWeight: number;
  tareName?: string | null;
  notes?: string | null;
}):
  | { ok: true; updatedBatch: RawMaterialBatch; updatedBatches: RawMaterialBatch[] }
  | { ok: false; error: string } {
  const safeBatches = Array.isArray(params.batches) ? [...params.batches] : [];
  const safeWithdrawals = Array.isArray(params.withdrawals) ? params.withdrawals : [];
  const idx = safeBatches.findIndex((b) => b.id === params.batchId);
  if (idx === -1) {
    return { ok: false, error: 'Lotto non trovato.' };
  }

  const old = safeBatches[idx];
  const oldLotNorm = normBatchLot(old.lotto);
  const resolvedNewLotto =
    params.lotto !== undefined && String(params.lotto).trim() !== ''
      ? String(params.lotto).trim()
      : old.lotto;
  const newLotNorm = normBatchLot(resolvedNewLotto);

  const activeWithdrawnOnOldLot = safeWithdrawals
    .filter((w) => w && w.status !== 'cancelled' && normBatchLot(w.lotto) === oldLotNorm)
    .reduce((sum, w) => sum + Number(w.consumedUnits || 0), 0);

  if (oldLotNorm !== newLotNorm && activeWithdrawnOnOldLot > EPS) {
    return {
      ok: false,
      error: 'Impossibile rinominare un lotto su cui esistono già scarichi registrati.',
    };
  }

  const otherLoadedOnOldLot = safeBatches
    .filter((b) => b.id !== params.batchId && normBatchLot(b.lotto) === oldLotNorm)
    .reduce((sum, b) => sum + Number(b.netQuantity || 0), 0);

  if (otherLoadedOnOldLot + params.netQuantity < activeWithdrawnOnOldLot - EPS) {
    return {
      ok: false,
      error: `Impossibile ridurre la quantità del lotto sotto il totale già scaricato (${Number(activeWithdrawnOnOldLot.toFixed(3))}).`,
    };
  }

  let updatedBatch: RawMaterialBatch = {
    ...old,
    date: params.dateIso,
    ddt: params.ddt.trim() || old.ddt,
    lotto: resolvedNewLotto ?? null,
    netQuantity: Number(params.netQuantity.toFixed(3)),
    grossWeight: Number(params.grossWeight.toFixed(3)),
  };

  if (params.notes !== undefined) {
    const cleanNotes = String(params.notes ?? '').trim();
    if (cleanNotes) {
      updatedBatch.notes = cleanNotes;
    } else {
      delete updatedBatch.notes;
    }
  }

  updatedBatch = applyNormalizedPackagingToBatch(updatedBatch, {
    packagingId: params.packagingId,
    tareWeight: params.tareWeight,
    tareName: params.tareName,
  });

  safeBatches[idx] = updatedBatch;
  return {
    ok: true,
    updatedBatch,
    updatedBatches: stripDerivedBatchFields(safeBatches),
  };
}

/**
 * Controlli referenziali pre-eliminazione materia prima.
 */
export function validateRawMaterialDeletionReferences(params: {
  materialCode: string;
  batches?: RawMaterialBatch[] | null;
  currentStockUnits?: number | null;
  articlesUsingMaterial?: Array<Pick<Article, 'id' | 'code'>> | null;
  activeJobOrdersUsingMaterial?: Array<Pick<JobOrder, 'id' | 'ordinePF'>> | null;
  openPurchaseOrders?: Array<Pick<PurchaseOrder, 'id' | 'orderNumber'>> | null;
  openMaterialSessionsCount?: number;
}): { canDelete: boolean; reasons: string[]; message: string } {
  const reasons: string[] = [];
  const articles = params.articlesUsingMaterial || [];
  const jobs = params.activeJobOrdersUsingMaterial || [];
  const pos = params.openPurchaseOrders || [];
  const sessionsCount = params.openMaterialSessionsCount || 0;
  const batches = params.batches || [];
  const stock = Number(params.currentStockUnits || 0);

  if (articles.length > 0) {
    const preview = articles.slice(0, 3).map((a) => a.code).join(', ');
    reasons.push(`${articles.length} articoli in distinta base (${preview}${articles.length > 3 ? ', ...' : ''})`);
  }
  if (jobs.length > 0) {
    const preview = jobs.slice(0, 3).map((j) => j.ordinePF || j.id).join(', ');
    reasons.push(`${jobs.length} commesse attive (${preview}${jobs.length > 3 ? ', ...' : ''})`);
  }
  if (pos.length > 0) {
    const preview = pos.slice(0, 3).map((p) => p.orderNumber || p.id).join(', ');
    reasons.push(`${pos.length} ordini fornitore aperti (${preview}${pos.length > 3 ? ', ...' : ''})`);
  }
  if (sessionsCount > 0) {
    reasons.push(`${sessionsCount} sessioni materiale aperte`);
  }
  if (batches.length > 0 || stock > EPS) {
    reasons.push(`lotti o giacenza residua presente (${batches.length} movimenti carico, giacenza ${Number(stock.toFixed(3))})`);
  }

  if (reasons.length === 0) {
    return { canDelete: true, reasons: [], message: '' };
  }

  return {
    canDelete: false,
    reasons,
    message: `Impossibile eliminare "${params.materialCode}": risultano ancora collegati ${reasons.join('; ')}.`,
  };
}

/**
 * Costruisce la lista dei lotti raggruppati per il dialog Reso Merce usando la
 * giacenza residua reale calcolata da `hydrateMaterialWithWithdrawals`.
 */
export function buildAggregatedReturnBatchOptions(
  hydratedMaterial: RawMaterial
): { lotto: string; lottoLabel: string; available: number }[] {
  const byLot = new Map<string, { displayLotto: string; available: number }>();

  for (const b of hydratedMaterial.batches || []) {
    const key = normBatchLot(b.lotto);
    const existing = byLot.get(key) || {
      displayLotto: (b.lotto || '').trim() || key,
      available: 0,
    };
    if ((!existing.displayLotto || existing.displayLotto === key) && b.lotto?.trim()) {
      existing.displayLotto = b.lotto.trim();
    }
    existing.available = Number((existing.available + Number(b.currentQuantity ?? 0)).toFixed(3));
    byLot.set(key, existing);
  }

  return Array.from(byLot.entries())
    .map(([normKey, info]) => ({
      lotto: info.displayLotto || normKey,
      lottoLabel: info.displayLotto || 'N/D',
      available: Math.max(0, info.available),
    }))
    .sort((a, b) => b.available - a.available || a.lottoLabel.localeCompare(b.lottoLabel));
}

/**
 * Costruisce il nuovo sub-batch append-only `CARICO_RIENTRO` per `returnMaterialToBatch`
 * senza mutare in-place il carico originario.
 */
export function buildAppendOnlyReturnBatch(params: {
  batchId: string;
  targetLotto: string;
  unitsInBaseUom: number;
  weightKg: number;
  notes?: string | null;
  dateIso?: string;
}): RawMaterialBatch {
  const cleanNotes = String(params.notes ?? '').trim();
  const cleanLotto = String(params.targetLotto ?? '').trim() || 'SENZA_LOTTO';
  return {
    id: params.batchId,
    date: params.dateIso || new Date().toISOString(),
    ddt: cleanNotes ? `RESO: ${cleanNotes.slice(0, 60)}` : 'RESO-PROD',
    lotto: cleanLotto,
    netQuantity: Number(params.unitsInBaseUom.toFixed(3)),
    grossWeight: Number(params.weightKg.toFixed(3)),
    tareWeight: 0,
    isReturn: true,
    type: 'CARICO_RIENTRO',
    isExhausted: false,
    ...(cleanNotes ? { notes: cleanNotes } : {}),
  };
}

