import {
  DEFAULT_GLOBAL_SETTINGS,
  type RawMaterialTypeConfig,
} from './settings-types';
import { getMaterialTypeBadgeClasses } from './material-type-colors';

export interface NormalizedMaterialTypeBadge {
  code: string;
  label: string;
  colorKey: string;
  badgeClass: string;
}

export type Tab1QuickFilter = 'all' | 'scanned' | 'unscanned' | 'negative' | 'with_notes';
export type Tab2QuickFilter =
  | 'all'
  | 'shortage'
  | 'surplus'
  | 'aligned'
  | 'new_lots'
  | 'duplicates'
  | 'with_notes';
export type Tab3QuickFilter = 'all' | 'positive' | 'negative' | 'with_notes';

const EPS = 0.0001;

const CANONICAL_TYPE_ALIASES: Record<
  string,
  { code: string; label: string; colorKey: string }
> = {
  BOB: { code: 'BOB', label: 'Bobina', colorKey: 'BOB' },
  BOBINA: { code: 'BOB', label: 'Bobina', colorKey: 'BOB' },
  BOBINE: { code: 'BOB', label: 'Bobina', colorKey: 'BOB' },
  TRECCIA: { code: 'BOB', label: 'Bobina / Treccia', colorKey: 'BOB' },
  TRECCE: { code: 'BOB', label: 'Bobina / Treccia', colorKey: 'BOB' },
  BAR: { code: 'BAR', label: 'Barra', colorKey: 'BARRA' },
  BARRA: { code: 'BAR', label: 'Barra', colorKey: 'BARRA' },
  BARRE: { code: 'BAR', label: 'Barra', colorKey: 'BARRA' },
  TUB: { code: 'TUB', label: 'Tubi', colorKey: 'TUBI' },
  TUBI: { code: 'TUB', label: 'Tubi', colorKey: 'TUBI' },
  TUBO: { code: 'TUB', label: 'Tubi', colorKey: 'TUBI' },
  GUA: { code: 'GUA', label: 'Guaina', colorKey: 'GUAINA' },
  GUAINA: { code: 'GUA', label: 'Guaina', colorKey: 'GUAINA' },
  GUAINE: { code: 'GUA', label: 'Guaina', colorKey: 'GUAINA' },
  LAM: { code: 'LAM', label: 'Lamina', colorKey: 'LAM' },
  LAMINA: { code: 'LAM', label: 'Lamina', colorKey: 'LAM' },
  LAMINE: { code: 'LAM', label: 'Lamina', colorKey: 'LAM' },
  LAMIERA: { code: 'LAM', label: 'Lamiera', colorKey: 'LAM' },
  LAMIERE: { code: 'LAM', label: 'Lamiera', colorKey: 'LAM' },
  SEM: { code: 'SEM', label: 'Semilavorato', colorKey: 'SEM' },
  SEMILAVORATO: { code: 'SEM', label: 'Semilavorato', colorKey: 'SEM' },
  SEMILAVORATI: { code: 'SEM', label: 'Semilavorato', colorKey: 'SEM' },
  PF3V0: { code: 'PF3V0', label: 'PF3V0', colorKey: 'PF3V0' },
  'PIATTO-CU': { code: 'PIATTO-CU', label: 'Piatto Rame', colorKey: 'PIATTO-CU' },
  'PIATTO CU': { code: 'PIATTO-CU', label: 'Piatto Rame', colorKey: 'PIATTO-CU' },
  ALTRO: { code: 'ALTRO', label: 'Altro', colorKey: '' },
};

/**
 * Normalizza la tipologia materiale in un badge compatto e coerente con
 * Gestione Materie Prime / Gestione Lotti, gestendo varianti legacy (Bobina -> BOB, Barra -> BAR, ecc.).
 */
export function normalizeInventoryMaterialType(
  rawType?: string | null,
  rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null
): NormalizedMaterialTypeBadge {
  const trimmed = String(rawType ?? '').trim();
  const types =
    rawMaterialTypes && rawMaterialTypes.length > 0
      ? rawMaterialTypes
      : DEFAULT_GLOBAL_SETTINGS.rawMaterialTypes;

  if (!trimmed) {
    return {
      code: 'ALTRO',
      label: 'Tipologia non specificata',
      colorKey: '',
      badgeClass: getMaterialTypeBadgeClasses('', types),
    };
  }

  const upper = trimmed.toUpperCase();
  const alias = CANONICAL_TYPE_ALIASES[upper];
  if (alias) {
    const matchedConfig = types.find(
      (t) =>
        t.id.trim().toUpperCase() === alias.colorKey ||
        t.id.trim().toUpperCase() === alias.code ||
        t.label.trim().toUpperCase() === upper
    );
    const label = matchedConfig?.label || alias.label;
    const colorKey = matchedConfig?.id || alias.colorKey;
    return {
      code: alias.code,
      label,
      colorKey,
      badgeClass: getMaterialTypeBadgeClasses(colorKey, types),
    };
  }

  const matchedConfig = types.find(
    (t) =>
      t.id.trim().toUpperCase() === upper ||
      t.label.trim().toUpperCase() === upper
  );
  if (matchedConfig) {
    const cfgUpper = matchedConfig.id.trim().toUpperCase();
    const cfgAlias = CANONICAL_TYPE_ALIASES[cfgUpper];
    const code = cfgAlias ? cfgAlias.code : cfgUpper;
    return {
      code,
      label: matchedConfig.label || matchedConfig.id,
      colorKey: matchedConfig.id,
      badgeClass: getMaterialTypeBadgeClasses(matchedConfig.id, types),
    };
  }

  return {
    code: upper,
    label: trimmed,
    colorKey: upper,
    badgeClass: getMaterialTypeBadgeClasses(upper, types),
  };
}

/**
 * Normalizza una stringa per confronti tolleranti a spazi, punti, trattini, underscore e slash.
 */
export function normalizeTolerantText(value?: string | null): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s._\-/]+/g, '');
}

/**
 * Estrae i termini di ricerca multi-codice separati da virgola, punto e virgola, newline o spazi.
 */
export function parseInventorySearchTerms(rawQuery?: string | null): string[] {
  const clean = String(rawQuery ?? '').trim();
  if (!clean) return [];
  return clean
    .split(/[,\n;\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Verifica se almeno un campo dell'elemento matcha almeno uno dei termini di ricerca (logica OR),
 * case-insensitive e tollerante a spazi/punti/trattini.
 */
export function matchesInventorySearch(
  fields: {
    materialCode?: string | null;
    lotto?: string | null;
    materialDescription?: string | null;
    operatorName?: string | null;
  },
  rawQuery?: string | null
): boolean {
  const terms = parseInventorySearchTerms(rawQuery);
  if (terms.length === 0) return true;

  const rawValues = [
    fields.materialCode,
    fields.lotto,
    fields.materialDescription,
    fields.operatorName,
  ]
    .map((v) => String(v ?? '').trim().toLowerCase())
    .filter(Boolean);

  if (rawValues.length === 0) return false;

  const tolerantValues = rawValues.map((v) => normalizeTolerantText(v));

  return terms.some((term) => {
    const termLower = term.toLowerCase();
    const termTolerant = normalizeTolerantText(term);
    for (let i = 0; i < rawValues.length; i++) {
      if (rawValues[i].includes(termLower)) return true;
      if (termTolerant.length > 0 && tolerantValues[i].includes(termTolerant)) {
        return true;
      }
    }
    return false;
  });
}

/**
 * Costruisce la chiave canonica (materialCode + lotto) per individuare Doppie Battute.
 */
export function buildInventoryPairKey(
  materialCode?: string | null,
  lotto?: string | null
): string {
  const code = String(materialCode ?? '').trim().toUpperCase();
  const lot = String(lotto ?? '').trim().toUpperCase() || 'SENZA_LOTTO';
  return `${code}::${lot}`;
}

/**
 * Conta le occorrenze di ciascuna coppia `materialCode + lotto` nell'elenco di rilevazioni.
 */
export function buildDuplicateScanCountMap(
  records: ReadonlyArray<{ materialCode?: string | null; lotto?: string | null }>
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const rec of records) {
    const key = buildInventoryPairKey(rec.materialCode, rec.lotto);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export interface Tab1FilterableLot {
  materialCode?: string | null;
  materialDescription?: string | null;
  materialType?: string | null;
  lotto?: string | null;
  theoreticalUnits: number;
  scanStatus: string;
  lotNote?: string | null;
}

export function filterTab1ActiveLots<T extends Tab1FilterableLot>(
  lots: readonly T[],
  params: {
    searchTerm: string;
    materialTypeFilter: string;
    quickFilter: Tab1QuickFilter;
    rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null;
  }
): T[] {
  const { searchTerm, materialTypeFilter, quickFilter, rawMaterialTypes } = params;
  return lots.filter((item) => {
    if (materialTypeFilter !== 'ALL') {
      const normalized = normalizeInventoryMaterialType(
        item.materialType,
        rawMaterialTypes
      );
      if (normalized.code !== materialTypeFilter) return false;
    }

    if (quickFilter === 'scanned') {
      if (
        item.scanStatus !== 'SCANNED_APPROVED' &&
        item.scanStatus !== 'SCANNED_PENDING'
      ) {
        return false;
      }
    } else if (quickFilter === 'unscanned') {
      if (
        item.scanStatus === 'SCANNED_APPROVED' ||
        item.scanStatus === 'SCANNED_PENDING' ||
        item.scanStatus === 'POST_INVENTORY'
      ) {
        return false;
      }
    } else if (quickFilter === 'negative') {
      if (Number(item.theoreticalUnits || 0) >= -EPS) return false;
    } else if (quickFilter === 'with_notes') {
      if (!String(item.lotNote ?? '').trim()) return false;
    }

    return matchesInventorySearch(
      {
        materialCode: item.materialCode,
        lotto: item.lotto,
        materialDescription: item.materialDescription,
      },
      searchTerm
    );
  });
}

export interface Tab2FilterableRecord {
  materialCode?: string | null;
  materialDescription?: string | null;
  materialType?: string | null;
  lotto?: string | null;
  operatorName?: string | null;
  status: string;
  liveTheoreticalUnits: number;
  liveDeltaUnits: number | null;
  operatorNote?: string | null;
}

export function filterTab2Records<T extends Tab2FilterableRecord>(
  records: readonly T[],
  params: {
    statusFilter: 'pending' | 'approved' | 'all';
    searchTerm: string;
    materialTypeFilter: string;
    operatorFilter: string;
    quickFilter: Tab2QuickFilter;
    duplicateCounts?: Map<string, number>;
    rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null;
  }
): T[] {
  const {
    statusFilter,
    searchTerm,
    materialTypeFilter,
    operatorFilter,
    quickFilter,
    rawMaterialTypes,
  } = params;

  const statusScoped =
    statusFilter === 'all'
      ? records
      : records.filter((rec) => rec.status === statusFilter);

  const dupCounts =
    params.duplicateCounts ?? buildDuplicateScanCountMap(statusScoped);

  return statusScoped.filter((rec) => {
    if (materialTypeFilter !== 'ALL') {
      const normalized = normalizeInventoryMaterialType(
        rec.materialType,
        rawMaterialTypes
      );
      if (normalized.code !== materialTypeFilter) return false;
    }

    if (operatorFilter !== 'ALL') {
      const op = String(rec.operatorName ?? '').trim();
      if (op !== operatorFilter) return false;
    }

    if (quickFilter === 'shortage') {
      if (rec.liveDeltaUnits === null || rec.liveDeltaUnits >= -EPS) {
        return false;
      }
    } else if (quickFilter === 'surplus') {
      if (rec.liveDeltaUnits === null || rec.liveDeltaUnits <= EPS) {
        return false;
      }
    } else if (quickFilter === 'aligned') {
      if (rec.liveDeltaUnits === null || Math.abs(rec.liveDeltaUnits) > EPS) {
        return false;
      }
    } else if (quickFilter === 'new_lots') {
      if (Math.abs(Number(rec.liveTheoreticalUnits || 0)) > EPS) {
        return false;
      }
    } else if (quickFilter === 'duplicates') {
      const pairKey = buildInventoryPairKey(rec.materialCode, rec.lotto);
      if ((dupCounts.get(pairKey) ?? 0) <= 1) {
        return false;
      }
    } else if (quickFilter === 'with_notes') {
      if (!String(rec.operatorNote ?? '').trim()) return false;
    }

    return matchesInventorySearch(
      {
        materialCode: rec.materialCode,
        lotto: rec.lotto,
        materialDescription: rec.materialDescription,
        operatorName: rec.operatorName,
      },
      searchTerm
    );
  });
}

export interface Tab3FilterableLot {
  materialCode?: string | null;
  materialDescription?: string | null;
  materialType?: string | null;
  lotto?: string | null;
  theoreticalUnits: number;
  lotTemporalStatus?: string;
  lotNote?: string | null;
}

export function filterTab3UnscannedLots<T extends Tab3FilterableLot>(
  lots: readonly T[],
  params: {
    ghostSubFilter: 'all' | 'pre_existing' | 'post_opened';
    searchTerm: string;
    materialTypeFilter: string;
    quickFilter: Tab3QuickFilter;
    rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null;
  }
): T[] {
  const {
    ghostSubFilter,
    searchTerm,
    materialTypeFilter,
    quickFilter,
    rawMaterialTypes,
  } = params;

  return lots.filter((item) => {
    if (
      ghostSubFilter === 'pre_existing' &&
      item.lotTemporalStatus !== 'PRE_EXISTING'
    ) {
      return false;
    }
    if (
      ghostSubFilter === 'post_opened' &&
      item.lotTemporalStatus !== 'POST_SESSION_OPENED'
    ) {
      return false;
    }

    if (materialTypeFilter !== 'ALL') {
      const normalized = normalizeInventoryMaterialType(
        item.materialType,
        rawMaterialTypes
      );
      if (normalized.code !== materialTypeFilter) return false;
    }

    if (quickFilter === 'positive') {
      if (Number(item.theoreticalUnits || 0) <= EPS) return false;
    } else if (quickFilter === 'negative') {
      if (Number(item.theoreticalUnits || 0) >= -EPS) return false;
    } else if (quickFilter === 'with_notes') {
      if (!String(item.lotNote ?? '').trim()) return false;
    }

    return matchesInventorySearch(
      {
        materialCode: item.materialCode,
        lotto: item.lotto,
        materialDescription: item.materialDescription,
      },
      searchTerm
    );
  });
}

export interface MaterialTypeOptionCount {
  code: string;
  label: string;
  count: number;
  badgeClass: string;
}

/**
 * Calcola le tipologie materiale presenti in una lista con i relativi conteggi,
 * ordinate per frequenza decrescente e poi alfabeticamente.
 */
export function buildMaterialTypeOptionsWithCounts(
  items: ReadonlyArray<{ materialType?: string | null }>,
  rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null
): MaterialTypeOptionCount[] {
  const map = new Map<string, MaterialTypeOptionCount>();
  for (const item of items) {
    const info = normalizeInventoryMaterialType(
      item.materialType,
      rawMaterialTypes
    );
    const existing = map.get(info.code);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(info.code, {
        code: info.code,
        label: info.label,
        count: 1,
        badgeClass: info.badgeClass,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.code.localeCompare(b.code);
  });
}

