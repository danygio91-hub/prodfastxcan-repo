import type { PurchaseOrder, RawMaterialBatch } from '@/types';

export const RECENT_DUPLICATE_WINDOW_MS = 5 * 60 * 1000; // 5 minuti (300_000 ms)
export const DUPLICATE_QTY_TOLERANCE = 0.001;
const FUTURE_CLOCK_SKEW_TOLERANCE_MS = 60 * 1000; // 1 minuto di tolleranza clock skew

const DEFAULT_AUTO_DDT_VALUES = new Set(['', 'CARICO', 'CARICO_RAPIDO', 'CARICO_RIENTRO']);

export type BatchLike = Omit<Partial<RawMaterialBatch>, 'createdAt' | 'idempotencyKey'> & {
  createdAt?: unknown;
  idempotencyKey?: string | null;
};

/**
 * Genera un identificatore univoco client-side per l'idempotenza di una richiesta di carico.
 */
export function generateClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Normalizza il codice lotto per confronti case-insensitive e privi di spazi superflui.
 */
export function normalizeBatchLotto(lotto?: string | null): string {
  return String(lotto ?? '').trim().toUpperCase();
}

/**
 * Estrae il timestamp di creazione (in ms epoch) di un sub-batch:
 * 1) dal campo `createdAt` (ISO string, Date, number o Firestore Timestamp);
 * 2) dal prefisso numerico 13-cifre nell'id (`batch-load-<ms>-...` o `batch-<ms>-...`).
 * Non utilizza `batch.date` perché rappresenta spesso solo la data di calendario (00:00:00Z).
 */
export function extractBatchCreatedAtMs(batch?: BatchLike | null): number | null {
  if (!batch) return null;

  const rawCreated = batch.createdAt;
  if (rawCreated !== undefined && rawCreated !== null && rawCreated !== '') {
    if (typeof rawCreated === 'number' && Number.isFinite(rawCreated)) {
      return rawCreated;
    }
    if (typeof rawCreated === 'string') {
      const parsed = Date.parse(rawCreated);
      if (!Number.isNaN(parsed)) return parsed;
    }
    if (typeof rawCreated === 'object') {
      if (rawCreated instanceof Date && !Number.isNaN(rawCreated.getTime())) {
        return rawCreated.getTime();
      }
      const maybeTs = rawCreated as { toDate?: () => Date; _seconds?: number; seconds?: number };
      if (typeof maybeTs.toDate === 'function') {
        const d = maybeTs.toDate();
        if (d instanceof Date && !Number.isNaN(d.getTime())) return d.getTime();
      }
      const secs = typeof maybeTs._seconds === 'number' ? maybeTs._seconds : maybeTs.seconds;
      if (typeof secs === 'number' && Number.isFinite(secs)) {
        return secs * 1000;
      }
    }
  }

  const rawId = String(batch.id ?? '');
  const idMatch = rawId.match(/^batch(?:-[a-z]+)?-(\d{13})(?:-|$)/i);
  if (idMatch) {
    const ms = Number(idMatch[1]);
    if (Number.isFinite(ms)) return ms;
  }

  return null;
}

/**
 * Controllo primario: verifica se nei batch esistenti è già presente uno con la stessa `idempotencyKey`.
 */
export function findBatchByIdempotencyKey<T extends BatchLike>(
  batches?: T[] | null,
  idempotencyKey?: string | null
): T | null {
  const cleanKey = String(idempotencyKey ?? '').trim();
  if (!cleanKey || !Array.isArray(batches) || batches.length === 0) {
    return null;
  }

  for (const batch of batches) {
    if (batch && String(batch.idempotencyKey ?? '').trim() === cleanKey) {
      return batch;
    }
  }
  return null;
}

function areDdtsEquivalentForDuplicateCheck(existingDdt?: string | null, incomingDdt?: string | null): boolean {
  const a = String(existingDdt ?? '').trim().toUpperCase();
  const b = String(incomingDdt ?? '').trim().toUpperCase();
  if (a === b) return true;
  // Se entrambi sono valori automatici di default (nessun DDT esplicito), considerarli equivalenti
  if (DEFAULT_AUTO_DDT_VALUES.has(a) && DEFAULT_AUTO_DDT_VALUES.has(b)) {
    return true;
  }
  return false;
}

/**
 * Rete di sicurezza temporale: rileva un carico identico già registrato nella finestra di 5 minuti
 * (stesso lotto normalizzato + stessa netQuantity entro 0.001 + stesso purchaseOrderId + stesso ddt).
 */
export function findRecentDuplicateBatch<T extends BatchLike>(params: {
  batches?: T[] | null;
  lotto?: string | null;
  netQuantity: number;
  purchaseOrderId?: string | null;
  ddt?: string | null;
  nowMs?: number;
  windowMs?: number;
  allowDuplicateOverride?: boolean;
}): { duplicateBatch: T; ageMs: number } | null {
  if (params.allowDuplicateOverride) return null;

  const safeBatches = Array.isArray(params.batches) ? params.batches : [];
  if (safeBatches.length === 0) return null;

  const targetLotto = normalizeBatchLotto(params.lotto);
  const targetQty = Number(params.netQuantity);
  if (!targetLotto || !Number.isFinite(targetQty)) return null;

  const targetPo = String(params.purchaseOrderId ?? '').trim();
  const nowMs = params.nowMs ?? Date.now();
  const windowMs = params.windowMs ?? RECENT_DUPLICATE_WINDOW_MS;

  for (const batch of safeBatches) {
    if (!batch) continue;
    if (normalizeBatchLotto(batch.lotto) !== targetLotto) continue;

    const batchQty = Number(batch.netQuantity);
    if (!Number.isFinite(batchQty) || Math.abs(batchQty - targetQty) > DUPLICATE_QTY_TOLERANCE) {
      continue;
    }

    const batchPo = String(batch.purchaseOrderId ?? '').trim();
    if (batchPo !== targetPo) continue;

    if (!areDdtsEquivalentForDuplicateCheck(batch.ddt, params.ddt)) continue;

    const createdMs = extractBatchCreatedAtMs(batch);
    if (createdMs === null) continue;

    const ageMs = nowMs - createdMs;
    if (ageMs >= -FUTURE_CLOCK_SKEW_TOLERANCE_MS && ageMs <= windowMs) {
      return { duplicateBatch: batch, ageMs: Math.max(0, ageMs) };
    }
  }

  return null;
}

export type BatchLoadIdempotencyDecision<T extends BatchLike = RawMaterialBatch> =
  | { status: 'already_processed'; existingBatch: T }
  | { status: 'recent_duplicate'; duplicateBatch: T; ageMs: number; message: string }
  | { status: 'allow' };

/**
 * Valutazione combinata (chiave di idempotenza + finestra anti-duplicato 5 minuti)
 * da eseguire dentro la transazione Firestore di `addBatchToRawMaterial`.
 */
export function evaluateBatchLoadIdempotency<T extends BatchLike>(params: {
  batches?: T[] | null;
  idempotencyKey?: string | null;
  lotto?: string | null;
  netQuantity: number;
  purchaseOrderId?: string | null;
  ddt?: string | null;
  nowMs?: number;
  windowMs?: number;
  allowDuplicateOverride?: boolean;
}): BatchLoadIdempotencyDecision<T> {
  const existingByKey = findBatchByIdempotencyKey(params.batches, params.idempotencyKey);
  if (existingByKey) {
    return { status: 'already_processed', existingBatch: existingByKey };
  }

  const recentDup = findRecentDuplicateBatch({
    batches: params.batches,
    lotto: params.lotto,
    netQuantity: params.netQuantity,
    purchaseOrderId: params.purchaseOrderId,
    ddt: params.ddt,
    nowMs: params.nowMs,
    windowMs: params.windowMs,
    allowDuplicateOverride: params.allowDuplicateOverride,
  });

  if (recentDup) {
    const lottoLabel = String(params.lotto ?? '').trim() || normalizeBatchLotto(params.lotto);
    return {
      status: 'recent_duplicate',
      duplicateBatch: recentDup.duplicateBatch,
      ageMs: recentDup.ageMs,
      message: `Carico identico già registrato negli ultimi 5 minuti per il lotto ${lottoLabel}. Verifica i lotti caricati prima di ripetere l'operazione.`,
    };
  }

  return { status: 'allow' };
}

/**
 * Calcola in modo deterministico lo storno della quantità ricevuta e il nuovo stato di un PurchaseOrder
 * quando viene eliminato un sub-batch ad esso collegato.
 */
export function computePurchaseOrderReversal(params: {
  orderedQuantity: number;
  currentReceivedQuantity?: number | null;
  deletedBatchQuantity: number;
  currentStatus?: PurchaseOrder['status'];
}): {
  receivedQuantity: number;
  status: PurchaseOrder['status'];
} {
  const safeOrdered = Math.max(0, Number(params.orderedQuantity || 0));
  const safeCurrentReceived = Math.max(0, Number(params.currentReceivedQuantity || 0));
  const safeDeleted = Math.max(0, Number(params.deletedBatchQuantity || 0));

  const rawRemaining = Math.max(0, safeCurrentReceived - safeDeleted);
  const rounded = Number(rawRemaining.toFixed(3));
  const receivedQuantity = rounded < 0.0005 ? 0 : rounded;

  let status: PurchaseOrder['status'];
  if (params.currentStatus === 'cancelled') {
    status = 'cancelled';
  } else if (receivedQuantity <= 0) {
    status = 'pending';
  } else if (safeOrdered > 0 && receivedQuantity >= safeOrdered - DUPLICATE_QTY_TOLERANCE) {
    status = 'received';
  } else {
    status = 'partially_received';
  }

  return { receivedQuantity, status };
}

