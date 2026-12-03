import { describe, it, expect } from 'vitest';
import { DEFAULT_GLOBAL_SETTINGS, type RawMaterialTypeConfig } from './settings-types';
import {
  MATERIAL_TYPE_COLOR_PALETTE,
  getMaterialTypeBadgeClasses,
  getMaterialTypeDotClasses,
  resolveMaterialTypeColor,
} from './material-type-colors';

const STANDARD_6_TYPES: RawMaterialTypeConfig[] = [
  ...DEFAULT_GLOBAL_SETTINGS.rawMaterialTypes,
  {
    id: 'PIATTO-CU',
    label: 'Piatto Rame',
    defaultUnit: 'mt',
    hasConversion: true,
    conversionType: 'kg/mt',
    requiresCutLength: true,
    enableScrap: true,
    odlSection: 'TUBI',
  },
];

describe('material-type-colors (FASE 111-TER)', () => {
  it('assegna classi colore distinte e ad alto contrasto a tutte le 6+ tipologie standard', () => {
    const ids = ['BOB', 'TUBI', 'PF3V0', 'GUAINA', 'BARRA', 'PIATTO-CU'];
    const resolved = ids.map((id) => resolveMaterialTypeColor(id, STANDARD_6_TYPES));
    const distinctNames = new Set(resolved.map((r) => r.name));
    const distinctBadges = new Set(resolved.map((r) => r.badgeClass));

    expect(distinctNames.size).toBe(6);
    expect(distinctBadges.size).toBe(6);

    for (const r of resolved) {
      expect(r.badgeClass).toMatch(/bg-[a-z]+-500\/15/);
      expect(r.badgeClass).toMatch(/dark:text-[a-z]+-300/);
      expect(r.badgeClass).toMatch(/border-[a-z]+-500\/35/);
      expect(r.dotClass).toMatch(/bg-[a-z]+-400/);
    }
  });

  it('assegna automaticamente un colore non ancora usato a nuove tipologie future e resta deterministico', () => {
    const extended: RawMaterialTypeConfig[] = [
      ...STANDARD_6_TYPES,
      {
        id: 'LAMIERA-CU',
        label: 'Lamiera Rame',
        defaultUnit: 'kg',
        hasConversion: false,
      },
      {
        id: 'CAVO-FLEX',
        label: 'Cavo Flessibile',
        defaultUnit: 'mt',
        hasConversion: true,
        conversionType: 'kg/mt',
      },
    ];

    const usedNames = extended.map((t) => resolveMaterialTypeColor(t.id, extended).name);
    expect(new Set(usedNames).size).toBe(extended.length);

    // Determinismo su chiamate ripetute
    const firstBadge = getMaterialTypeBadgeClasses('LAMIERA-CU', extended);
    const secondBadge = getMaterialTypeBadgeClasses('LAMIERA-CU', extended);
    expect(firstBadge).toBe(secondBadge);

    const firstDot = getMaterialTypeDotClasses('LAMIERA-CU', extended);
    expect(firstDot).toBe(getMaterialTypeDotClasses('LAMIERA-CU', extended));

    // Anche fino a tutte le 12 voci della palette non ci sono collisioni
    const twelveTypes: RawMaterialTypeConfig[] = Array.from(
      { length: MATERIAL_TYPE_COLOR_PALETTE.length },
      (_, idx) => ({
        id: `TIPO-${idx + 1}`,
        label: `Tipologia ${idx + 1}`,
        defaultUnit: 'n',
        hasConversion: false,
      })
    );
    const all12Names = new Set(twelveTypes.map((t) => resolveMaterialTypeColor(t.id, twelveTypes).name));
    expect(all12Names.size).toBe(MATERIAL_TYPE_COLOR_PALETTE.length);
  });

  it('supporta il match case-insensitive sia per id che per label storica', () => {
    expect(getMaterialTypeBadgeClasses('piatto-cu', STANDARD_6_TYPES)).toBe(
      getMaterialTypeBadgeClasses('PIATTO-CU', STANDARD_6_TYPES)
    );
    expect(getMaterialTypeBadgeClasses('  Piatto Rame ', STANDARD_6_TYPES)).toBe(
      getMaterialTypeBadgeClasses('PIATTO-CU', STANDARD_6_TYPES)
    );
    expect(getMaterialTypeBadgeClasses('bobina', STANDARD_6_TYPES)).toBe(
      getMaterialTypeBadgeClasses('BOB', STANDARD_6_TYPES)
    );
    expect(getMaterialTypeDotClasses('barra', STANDARD_6_TYPES)).toBe(
      getMaterialTypeDotClasses('BARRA', STANDARD_6_TYPES)
    );
  });

  it('fornisce un fallback deterministico tramite hash per tipi non censiti e neutro per vuoti', () => {
    const unknownA = getMaterialTypeBadgeClasses('STORICO-X', STANDARD_6_TYPES);
    const unknownB = getMaterialTypeBadgeClasses('  storico-x ', STANDARD_6_TYPES);
    expect(unknownA).toBe(unknownB);
    expect(unknownA).toMatch(/bg-[a-z]+-500\/15/);

    expect(getMaterialTypeBadgeClasses('', STANDARD_6_TYPES)).toContain('slate');
    expect(getMaterialTypeBadgeClasses(null, STANDARD_6_TYPES)).toContain('slate');
  });
});

