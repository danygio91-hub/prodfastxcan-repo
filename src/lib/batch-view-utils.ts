export type LotStatusFilter = 'ALL' | 'ACTIVE' | 'EXHAUSTED' | 'ANOMALOUS' | 'WITH_NOTES';

export type LotViewStatus = 'ACTIVE' | 'EXHAUSTED' | 'ANOMALOUS';

export interface LotStatusShape {
  available: number;
  totalLoaded: number;
  totalWithdrawn: number;
  batches?: Array<{ isExhausted?: boolean }>;
  lotNote?: string | null;
}

const EPS = 0.001;

/**
 * Classifica lo stato operativo di un lotto in Gestione Lotti:
 * - ANOMALOUS: giacenza negativa / deficit storico FIFO (`available < -0.001`)
 * - EXHAUSTED: giacenza esaurita (`available <= 0.001`)
 * - ACTIVE: giacenza disponibile (`available > 0.001`)
 */
export function classifyLotViewStatus(lot: LotStatusShape): LotViewStatus {
  const avail = Number(lot.available || 0);
  if (avail < -EPS) return 'ANOMALOUS';
  if (avail <= EPS) return 'EXHAUSTED';
  return 'ACTIVE';
}

/**
 * Filtra un elenco di lotti in base allo stato selezionato.
 */
export function filterLotsByStatus<T extends LotStatusShape>(
  lots: readonly T[],
  filter: LotStatusFilter
): T[] {
  const safeLots = Array.isArray(lots) ? [...lots] : [];
  if (filter === 'ALL') return safeLots;
  if (filter === 'WITH_NOTES') {
    return safeLots.filter((lot) => Boolean(String(lot.lotNote ?? '').trim()));
  }
  return safeLots.filter((lot) => classifyLotViewStatus(lot) === filter);
}

/**
 * Determina se mostrare il sottototale peso secondario `(XX.XX KG)` in intestazione materiale:
 * - mai mostrato su materiali già in `kg` (ridondante);
 * - mostrato su `n` / `mt` solo se è configurato un fattore di conversione valido o un peso positivo.
 */
export function shouldShowSecondaryWeight(params: {
  unitOfMeasure?: string | null;
  conversionFactor?: number | null;
  rapportoKgMt?: number | null;
  currentWeightKg?: number | null;
}): boolean {
  const uom = String(params.unitOfMeasure || '').trim().toLowerCase();
  if (!uom || uom === 'kg') return false;

  const factor =
    uom === 'mt'
      ? Number(params.rapportoKgMt || params.conversionFactor || 0)
      : Number(params.conversionFactor || params.rapportoKgMt || 0);
  const weight = Number(params.currentWeightKg || 0);

  return (Number.isFinite(factor) && factor > 0) || (Number.isFinite(weight) && weight > EPS);
}

/**
 * Formatta il peso tara (2 decimali) ed estrae l'eventuale nome imballo valido.
 */
export function formatBatchTareLabel(params: {
  tareWeight?: number | null;
  tareName?: string | null;
}): { weightText: string; tareNameText: string | null } {
  const hasTare =
    params.tareWeight !== undefined &&
    params.tareWeight !== null &&
    Number.isFinite(Number(params.tareWeight));

  const weightText = hasTare ? Number(params.tareWeight).toFixed(2) : '-';
  const rawName = String(params.tareName ?? '').trim();
  const tareNameText =
    rawName &&
    rawName.toLowerCase() !== 'nessuna tara' &&
    rawName.toUpperCase() !== 'N/D'
      ? rawName
      : null;

  return { weightText, tareNameText };
}

/**
 * Determina se una materia prima è in stato critico/sottoscorta:
 * - disponibile <= 0, oppure
 * - stock o disponibile inferiore alla soglia `minStockLevel` (> 0).
 */
export function isMaterialCriticalOrLowStock(params: {
  stock: number;
  disponibile: number;
  minStockLevel?: number | null;
}): boolean {
  const minLevel = Number(params.minStockLevel || 0);
  if (Number(params.disponibile) <= EPS) return true;
  if (minLevel > 0) {
    if (Number(params.stock) < minLevel - EPS) return true;
    if (Number(params.disponibile) < minLevel - EPS) return true;
  }
  return false;
}

