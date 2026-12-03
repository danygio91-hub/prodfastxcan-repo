import { DEFAULT_GLOBAL_SETTINGS, type RawMaterialTypeConfig } from './settings-types';

export interface MaterialTypeColorStyle {
  name: string;
  badgeClass: string;
  dotClass: string;
}

export const MATERIAL_TYPE_COLOR_PALETTE: readonly MaterialTypeColorStyle[] = [
  {
    name: 'blue',
    badgeClass:
      'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35 hover:bg-blue-500/25',
    dotClass: 'bg-blue-400',
  },
  {
    name: 'emerald',
    badgeClass:
      'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/25',
    dotClass: 'bg-emerald-400',
  },
  {
    name: 'amber',
    badgeClass:
      'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35 hover:bg-amber-500/25',
    dotClass: 'bg-amber-400',
  },
  {
    name: 'violet',
    badgeClass:
      'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/35 hover:bg-violet-500/25',
    dotClass: 'bg-violet-400',
  },
  {
    name: 'rose',
    badgeClass:
      'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35 hover:bg-rose-500/25',
    dotClass: 'bg-rose-400',
  },
  {
    name: 'cyan',
    badgeClass:
      'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/35 hover:bg-cyan-500/25',
    dotClass: 'bg-cyan-400',
  },
  {
    name: 'orange',
    badgeClass:
      'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/35 hover:bg-orange-500/25',
    dotClass: 'bg-orange-400',
  },
  {
    name: 'teal',
    badgeClass:
      'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/35 hover:bg-teal-500/25',
    dotClass: 'bg-teal-400',
  },
  {
    name: 'fuchsia',
    badgeClass:
      'bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-500/35 hover:bg-fuchsia-500/25',
    dotClass: 'bg-fuchsia-400',
  },
  {
    name: 'lime',
    badgeClass:
      'bg-lime-500/15 text-lime-700 dark:text-lime-300 border-lime-500/35 hover:bg-lime-500/25',
    dotClass: 'bg-lime-400',
  },
  {
    name: 'sky',
    badgeClass:
      'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35 hover:bg-sky-500/25',
    dotClass: 'bg-sky-400',
  },
  {
    name: 'pink',
    badgeClass:
      'bg-pink-500/15 text-pink-700 dark:text-pink-300 border-pink-500/35 hover:bg-pink-500/25',
    dotClass: 'bg-pink-400',
  },
] as const;

const NEUTRAL_COLOR_STYLE: MaterialTypeColorStyle = {
  name: 'slate',
  badgeClass:
    'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/35 hover:bg-slate-500/25',
  dotClass: 'bg-slate-400',
};

const KNOWN_TYPE_PREFERRED_INDEX: Record<string, number> = {
  BOB: 0,
  TUBI: 1,
  GUAINA: 2,
  PF3V0: 3,
  BARRA: 4,
  'PIATTO-CU': 5,
};

/**
 * Hash FNV-1a 32-bit puro e deterministico su stringa già normalizzata.
 */
export function hashNormalizedType(norm: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function buildTypeColorLookup(
  rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null
): Map<string, MaterialTypeColorStyle> {
  const types =
    rawMaterialTypes && rawMaterialTypes.length > 0
      ? rawMaterialTypes
      : DEFAULT_GLOBAL_SETTINGS.rawMaterialTypes;

  const paletteLen = MATERIAL_TYPE_COLOR_PALETTE.length;
  const usedSlots = new Set<number>();
  const lookup = new Map<string, MaterialTypeColorStyle>();

  types.forEach((t, listIndex) => {
    const normId = (t?.id || '').trim().toUpperCase();
    const normLabel = (t?.label || '').trim().toUpperCase();
    if (!normId && !normLabel) return;

    const existingColor =
      (normId ? lookup.get(normId) : undefined) ||
      (normLabel ? lookup.get(normLabel) : undefined);
    if (existingColor) return;

    const seedKey = normId || normLabel;
    const preferredIdx =
      KNOWN_TYPE_PREFERRED_INDEX[seedKey] !== undefined
        ? KNOWN_TYPE_PREFERRED_INDEX[seedKey]
        : hashNormalizedType(seedKey) % paletteLen;

    let chosenIdx = preferredIdx % paletteLen;
    if (usedSlots.size < paletteLen) {
      for (let offset = 0; offset < paletteLen; offset++) {
        const candidate = (preferredIdx + offset) % paletteLen;
        if (!usedSlots.has(candidate)) {
          chosenIdx = candidate;
          usedSlots.add(candidate);
          break;
        }
      }
    } else {
      chosenIdx = (preferredIdx + listIndex) % paletteLen;
    }

    const colorStyle = MATERIAL_TYPE_COLOR_PALETTE[chosenIdx];
    if (normId) lookup.set(normId, colorStyle);
    if (normLabel) lookup.set(normLabel, colorStyle);
  });

  return lookup;
}

/**
 * Risolve in modo deterministico e privo di collisioni la combinazione cromatica
 * per una tipologia materiale (per id o label storica case-insensitive).
 */
export function resolveMaterialTypeColor(
  typeIdOrLabel?: string | null,
  rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null
): MaterialTypeColorStyle {
  const norm = (typeIdOrLabel || '').trim().toUpperCase();
  if (!norm) {
    return NEUTRAL_COLOR_STYLE;
  }

  const lookup = buildTypeColorLookup(rawMaterialTypes);
  const matched = lookup.get(norm);
  if (matched) {
    return matched;
  }

  const fallbackIdx = hashNormalizedType(norm) % MATERIAL_TYPE_COLOR_PALETTE.length;
  return MATERIAL_TYPE_COLOR_PALETTE[fallbackIdx];
}

export function getMaterialTypeBadgeClasses(
  typeIdOrLabel?: string | null,
  rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null
): string {
  return resolveMaterialTypeColor(typeIdOrLabel, rawMaterialTypes).badgeClass;
}

export function getMaterialTypeDotClasses(
  typeIdOrLabel?: string | null,
  rawMaterialTypes?: readonly RawMaterialTypeConfig[] | null
): string {
  return resolveMaterialTypeColor(typeIdOrLabel, rawMaterialTypes).dotClass;
}

