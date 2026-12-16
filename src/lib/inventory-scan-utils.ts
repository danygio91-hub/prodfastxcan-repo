import type { RawMaterial } from '@/types';
import { sanitizeHidScanFrame } from './qr-scanner-utils';
import {
  getAggregatedLotsForMaterial,
  normInventoryLot,
  type AggregatedMaterialLot,
} from './inventory-ledger-logic';

export interface ParsedInventoryScanInput {
  raw: string;
  clean: string;
  isComposite: boolean;
  hasExplicitLotPrefix: boolean;
  materialHint: string | null;
  lotToken: string;
  primaryCode: string;
}

export interface InventoryLotMatchCandidate {
  material: RawMaterial;
  lotto: string;
  isExhausted: boolean;
  aggregatedLot?: AggregatedMaterialLot | null;
}

export type LotResolutionResult =
  | { kind: 'lot'; material: RawMaterial; lotto: string; isExhausted: boolean }
  | { kind: 'ambiguous_lot'; lotto: string; matches: InventoryLotMatchCandidate[] }
  | { kind: 'not_found' };

export type InventoryScanTargetResult =
  | { kind: 'material'; material: RawMaterial }
  | { kind: 'lot'; material: RawMaterial; lotto: string; isExhausted: boolean }
  | { kind: 'ambiguous_lot'; lotto: string; matches: InventoryLotMatchCandidate[] }
  | { kind: 'not_found'; message: string };

const LOT_PREFIX_RE = /^(?:LOTTO|LOT)\s*[:=#-]\s*(.+)$/i;

/**
 * Parsifica in modo deterministico una stringa scansionata (pistola USB HID o fotocamera) in /inventory.
 * Supporta:
 * - codice singolo (`MAT-001`, `L2026-01`, `batch-id`)
 * - prefisso esplicito lotto (`LOT:L2026-01`, `LOTTO:L2026-01`)
 * - payload composito `CODICE@LOTTO` (o `CODICE@LOTTO@...`)
 * - payload JSON (`{ code/materialCode, lotto/lot/lotCode/batchNumber }`)
 */
export function parseInventoryScanInput(rawInput: string | null | undefined): ParsedInventoryScanInput {
  const raw = rawInput == null ? '' : String(rawInput);
  const clean = sanitizeHidScanFrame(raw).trim();

  if (!clean) {
    return {
      raw,
      clean: '',
      isComposite: false,
      hasExplicitLotPrefix: false,
      materialHint: null,
      lotToken: '',
      primaryCode: '',
    };
  }

  // 1. JSON payload
  if (clean.startsWith('{') && clean.endsWith('}')) {
    try {
      const parsed = JSON.parse(clean) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        const matRaw =
          parsed.materialCode ??
          parsed.material ??
          parsed.code ??
          parsed.codice ??
          null;
        const lotRaw =
          parsed.lotto ??
          parsed.lot ??
          parsed.lotCode ??
          parsed.batchNumber ??
          parsed.batch ??
          null;
        const materialHint = typeof matRaw === 'string' && matRaw.trim() ? matRaw.trim() : null;
        const lotToken = typeof lotRaw === 'string' && lotRaw.trim() ? lotRaw.trim() : '';

        if (materialHint && lotToken) {
          return {
            raw,
            clean,
            isComposite: true,
            hasExplicitLotPrefix: true,
            materialHint,
            lotToken,
            primaryCode: materialHint,
          };
        }
        if (lotToken) {
          return {
            raw,
            clean,
            isComposite: false,
            hasExplicitLotPrefix: true,
            materialHint: null,
            lotToken,
            primaryCode: lotToken,
          };
        }
        if (materialHint) {
          return {
            raw,
            clean,
            isComposite: false,
            hasExplicitLotPrefix: false,
            materialHint,
            lotToken: materialHint,
            primaryCode: materialHint,
          };
        }
      }
    } catch {
      // Non è un JSON valido: prosegue con i formati testuali
    }
  }

  // 2. Prefisso esplicito LOT: / LOTTO:
  const lotPrefixMatch = LOT_PREFIX_RE.exec(clean);
  if (lotPrefixMatch && lotPrefixMatch[1]?.trim()) {
    const lotToken = lotPrefixMatch[1].trim();
    return {
      raw,
      clean,
      isComposite: false,
      hasExplicitLotPrefix: true,
      materialHint: null,
      lotToken,
      primaryCode: lotToken,
    };
  }

  // 3. Formato composito CODICE@LOTTO
  if (clean.includes('@')) {
    const parts = clean.split('@').map((p) => p.trim());
    if (parts.length >= 2 && parts[0] && parts[1]) {
      const materialHint = parts[0];
      const lotToken = parts[1];
      return {
        raw,
        clean,
        isComposite: true,
        hasExplicitLotPrefix: false,
        materialHint,
        lotToken,
        primaryCode: materialHint,
      };
    }
  }

  // 4. Codice singolo
  return {
    raw,
    clean,
    isComposite: false,
    hasExplicitLotPrefix: false,
    materialHint: null,
    lotToken: clean,
    primaryCode: clean,
  };
}

/**
 * Estrae il token lotto quando l'operatore scansiona o conferma con Invio nello Step 2
 * (dove la materia prima è già aperta).
 */
export function extractLotCodeForActiveMaterial(
  rawInput: string | null | undefined,
  activeMaterialCode?: string | null
): {
  lotto: string;
  materialMismatch: boolean;
  materialHint: string | null;
} {
  const parsed = parseInventoryScanInput(rawInput);
  if (!parsed.clean) {
    return { lotto: '', materialMismatch: false, materialHint: null };
  }

  if (parsed.isComposite && parsed.materialHint) {
    const activeNorm = String(activeMaterialCode || '').trim().toLowerCase();
    const hintNorm = parsed.materialHint.trim().toLowerCase();
    const mismatch = Boolean(activeNorm && hintNorm && activeNorm !== hintNorm);
    return {
      lotto: parsed.lotToken,
      materialMismatch: mismatch,
      materialHint: parsed.materialHint,
    };
  }

  return {
    lotto: parsed.lotToken,
    materialMismatch: false,
    materialHint: null,
  };
}

function selectWinningTier(matches: InventoryLotMatchCandidate[]): InventoryLotMatchCandidate[] {
  if (matches.length === 0) return [];
  const active = matches.filter((m) => !m.isExhausted);
  const pool = active.length > 0 ? active : matches;
  return [...pool].sort((a, b) =>
    (a.material.code || '').localeCompare(b.material.code || '', undefined, { sensitivity: 'base' })
  );
}

/**
 * Cerca un codice lotto (su `batches[].lotto` normalizzato oppure `batches[].id`) attraverso
 * l'elenco materiali, dando priorità ai match con lotto attivo (`!isExhausted`), fallback pulito
 * su lotti esauriti se nessun attivo corrisponde, ed esplicitando `ambiguous_lot` in caso di 2+ materiali.
 */
export function resolveLotMatchesAcrossMaterials(
  materials: ReadonlyArray<RawMaterial>,
  rawLotOrId: string | null | undefined
): LotResolutionResult {
  const parsed = parseInventoryScanInput(rawLotOrId);
  const targetClean = parsed.lotToken.trim();
  if (!targetClean) {
    return { kind: 'not_found' };
  }

  const targetNormLot = normInventoryLot(targetClean);
  const targetIdLower = targetClean.toLowerCase();
  const isExplicitSenzaLotto = targetClean.toUpperCase() === 'SENZA_LOTTO';

  const candidates: InventoryLotMatchCandidate[] = [];

  for (const material of materials) {
    const batches = Array.isArray(material.batches) ? material.batches : [];
    if (batches.length === 0) continue;

    const matchedBatches = batches.filter((b) => {
      if (!b) return false;
      if (b.id && b.id.trim().toLowerCase() === targetIdLower) {
        return true;
      }
      const rawLot = (b.lotto || '').trim();
      if (!rawLot && !isExplicitSenzaLotto) {
        return false;
      }
      return normInventoryLot(rawLot) === targetNormLot;
    });

    if (matchedBatches.length === 0) continue;

    // Aggrega con lo SSoT di inventario per determinare stato attivo vs esaurito
    const aggregated = getAggregatedLotsForMaterial(material);
    const matchedLotFromBatch =
      matchedBatches.find((b) => !b.isExhausted && (b.lotto || '').trim())?.lotto?.trim() ||
      matchedBatches.find((b) => (b.lotto || '').trim())?.lotto?.trim() ||
      'SENZA_LOTTO';

    const matchedAgg = aggregated.find(
      (a) => a.normLotto === normInventoryLot(matchedLotFromBatch)
    );

    const anyBatchFlagActive = matchedBatches.some((b) => !b.isExhausted);
    const hasPositiveStock = matchedAgg
      ? !matchedAgg.isExhausted
      : matchedBatches.some((b) => (b.currentQuantity ?? b.netQuantity ?? 0) > 0.001);
    const hasActiveBatch = anyBatchFlagActive && hasPositiveStock;

    candidates.push({
      material,
      lotto: matchedAgg?.lotto || matchedLotFromBatch,
      isExhausted: !hasActiveBatch,
      aggregatedLot: matchedAgg || null,
    });
  }

  const winners = selectWinningTier(candidates);
  if (winners.length === 0) {
    return { kind: 'not_found' };
  }

  if (winners.length === 1) {
    const w = winners[0];
    return {
      kind: 'lot',
      material: w.material,
      lotto: w.lotto,
      isExhausted: w.isExhausted,
    };
  }

  return {
    kind: 'ambiguous_lot',
    lotto: winners[0].lotto,
    matches: winners,
  };
}

/**
 * Ri-applica la priorità attivo/esaurito dopo l'idratazione SSoT dei materiali candidati
 * (es. quando gli scarichi `materialWithdrawals` hanno portato un lotto a giacenza 0 / esaurito).
 */
export function resolveHydratedLotCandidates(
  hydratedCandidates: ReadonlyArray<{ material: RawMaterial; lotto: string }>
): LotResolutionResult {
  const evaluated: InventoryLotMatchCandidate[] = hydratedCandidates.map(({ material, lotto }) => {
    const targetNorm = normInventoryLot(lotto);
    const aggregated = getAggregatedLotsForMaterial(material);
    const agg = aggregated.find((l) => l.normLotto === targetNorm) || null;
    const matchingBatches = (material.batches || []).filter(
      (b) => normInventoryLot(b.lotto) === targetNorm
    );
    const anyBatchFlagActive =
      matchingBatches.length === 0 ? true : matchingBatches.some((b) => !b.isExhausted);
    const hasPositiveStock = agg
      ? !agg.isExhausted
      : matchingBatches.some((b) => (b.currentQuantity ?? b.netQuantity ?? 0) > 0.001);
    const hasActiveBatch = anyBatchFlagActive && hasPositiveStock;
    return {
      material,
      lotto: agg?.lotto || lotto,
      isExhausted: !hasActiveBatch,
      aggregatedLot: agg,
    };
  });

  const winners = selectWinningTier(evaluated);
  if (winners.length === 0) return { kind: 'not_found' };
  if (winners.length === 1) {
    return {
      kind: 'lot',
      material: winners[0].material,
      lotto: winners[0].lotto,
      isExhausted: winners[0].isExhausted,
    };
  }
  return {
    kind: 'ambiguous_lot',
    lotto: winners[0].lotto,
    matches: winners,
  };
}

