import type { RawMaterial } from '@/types';

export interface BatchSearchGroupShape {
  materialId: string;
  materialCode: string;
  lots: Array<{ lotto: string }>;
}

/**
 * Normalizza una stringa di ricerca o un codice lotto in maiuscolo trimmato.
 */
function normalizeUpper(value?: string | null): string {
  return String(value ?? '').trim().toUpperCase();
}

/**
 * Normalizza una stringa in minuscolo trimmato.
 */
function normalizeLower(value?: string | null): string {
  return String(value ?? '').trim().toLowerCase();
}

/**
 * Verifica se un materiale recuperato ESCLUSIVAMENTE tramite fallback Query 3
 * (`inventoryRecords`) debba essere incluso nei risultati di Gestione Lotti.
 *
 * Regola di coerenza (FASE 148-A):
 * - include il materiale se `code`, `code_normalized` o `description` matcha `searchTerm`;
 * - oppure se almeno un batch reale in `material.batches` ha un `lotto` che matcha `searchTerm`.
 * - esclude i materiali con `batches: []` o con soli altri lotti agganciati unicamente
 *   da record storici/pending/rejected in `inventoryRecords`.
 */
export function shouldIncludeInventoryFallbackMaterial(
  material: Pick<RawMaterial, 'code' | 'code_normalized' | 'description' | 'batches'>,
  searchTerm: string
): boolean {
  const termLower = normalizeLower(searchTerm);
  const termUpper = normalizeUpper(searchTerm);
  if (!termLower) return false;

  const codeLower = normalizeLower(material.code_normalized || material.code);
  const rawCodeLower = normalizeLower(material.code);
  const descLower = normalizeLower(material.description);

  if (
    codeLower.includes(termLower) ||
    rawCodeLower.includes(termLower) ||
    descLower.includes(termLower)
  ) {
    return true;
  }

  const batches = Array.isArray(material.batches) ? material.batches : [];
  return batches.some((batch) => {
    const lotUpper = normalizeUpper(batch?.lotto);
    return lotUpper.length > 0 && lotUpper.includes(termUpper);
  });
}

/**
 * Determina se evidenziare una riga lotto come corrispondenza diretta della ricerca:
 * restituisce `true` solo quando la ricerca (`>= 2` caratteri) corrisponde al numero
 * di lotto e NON al codice materiale.
 */
export function shouldHighlightLotMatch(
  materialCode: string,
  lotto: string,
  searchTerm: string
): boolean {
  const termUpper = normalizeUpper(searchTerm);
  if (termUpper.length < 2) return false;

  const codeUpper = normalizeUpper(materialCode);
  if (codeUpper.includes(termUpper)) return false;

  const lotUpper = normalizeUpper(lotto);
  return lotUpper.length > 0 && lotUpper.includes(termUpper);
}

/**
 * Restituisce gli ID dei materiali da espandere automaticamente quando la ricerca
 * corrisponde a uno o più lotti reali (e non al codice materiale).
 */
export function getAutoExpandMaterialIdsForLotSearch(
  groups: readonly BatchSearchGroupShape[],
  searchTerm: string
): string[] {
  const termUpper = normalizeUpper(searchTerm);
  if (termUpper.length < 2) return [];

  const matchedIds: string[] = [];
  for (const group of groups) {
    const hasLotMatch = (group.lots || []).some((lot) =>
      shouldHighlightLotMatch(group.materialCode, lot.lotto, termUpper)
    );
    if (hasLotMatch) {
      matchedIds.push(group.materialId);
    }
  }
  return matchedIds;
}

