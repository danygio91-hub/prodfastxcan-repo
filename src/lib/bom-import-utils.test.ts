import { describe, it, expect } from 'vitest';
import {
  CUT_LENGTH_MAX_THRESHOLD_MM,
  CUT_LENGTH_WARNING_THRESHOLD_MM,
  doesMaterialRequireCutLength,
  getCutLengthGuardrailStatus,
  isAmbiguousDotThousandsString,
  normalizeOptionalCutLengthMm,
  optionalCutLengthMmSchema,
  parseExcelBomRows,
  parseStrictCutLengthMm,
} from './bom-import-utils';
import {
  parseUnifiedArticlesSheets,
  validateUnifiedArticlesImportData,
} from './article-import-utils';
import { DEFAULT_GLOBAL_SETTINGS, type GlobalSettings } from './settings-types';
import type { Department, RawMaterial, WorkCycle } from '@/types';

const TEST_SETTINGS: GlobalSettings = {
  ...DEFAULT_GLOBAL_SETTINGS,
  rawMaterialTypes: [
    {
      id: 'BOB',
      label: 'Bobina',
      defaultUnit: 'kg',
      hasConversion: true,
      conversionType: 'kg/mt',
      requiresCutLength: true,
      enableScrap: false,
    },
    {
      id: 'TUBI',
      label: 'Tubi',
      defaultUnit: 'n',
      hasConversion: true,
      conversionType: 'kg/unit',
    },
  ],
};

const TEST_MATERIALS: RawMaterial[] = [
  {
    id: 'mat-bob',
    code: '100X020X42FT',
    description: 'Treccia piatta bobina kg/mt',
    type: 'BOB',
    unitOfMeasure: 'kg',
    rapportoKgMt: 1,
    conversionFactor: 1,
  } as unknown as RawMaterial,
  {
    id: 'mat-tubo',
    code: '38X1L86AG5',
    description: 'Tubo standard',
    type: 'TUBI',
    unitOfMeasure: 'n',
  } as unknown as RawMaterial,
];

const TEST_DEPARTMENTS: Department[] = [
  { id: 'CG', code: 'CG', name: 'Cablaggio' } as Department,
];

const TEST_CYCLES: WorkCycle[] = [
  { id: 'cyc-1', name: 'Ciclo Base', phaseTemplateIds: ['p1'] } as WorkCycle,
];

describe('FASE 147: Guardrail BOM & Anti-Parsing 100.000 -> 100000', () => {
  it('1) rifiuta "100.000" e "1.500" come formato ambiguo senza mai moltiplicare per 1000', () => {
    expect(isAmbiguousDotThousandsString('100.000')).toBe(true);
    expect(isAmbiguousDotThousandsString('1.500')).toBe(true);
    expect(isAmbiguousDotThousandsString('100.000 mm')).toBe(true);
    expect(isAmbiguousDotThousandsString('100,5')).toBe(false);
    expect(isAmbiguousDotThousandsString('7000')).toBe(false);

    const parsed100k = parseStrictCutLengthMm('100.000');
    expect(parsed100k.lengthMm).toBeUndefined();
    expect(parsed100k.isAmbiguousThousands).toBe(true);
    expect(parsed100k.error).toMatch(/ambiguo/i);

    const parsed1500 = parseStrictCutLengthMm('1.500');
    expect(parsed1500.lengthMm).toBeUndefined();
    expect(parsed1500.isAmbiguousThousands).toBe(true);
    expect(parsed1500.error).toMatch(/ambiguo/i);

    // Allineamento normalizeOptionalCutLengthMm + optionalCutLengthMmSchema
    expect(normalizeOptionalCutLengthMm('100.000')).toBe('100.000');
    expect(normalizeOptionalCutLengthMm('1.500')).toBe('1.500');
    expect(() => optionalCutLengthMmSchema.parse('100.000')).toThrow();
    expect(() => optionalCutLengthMmSchema.parse('1.500')).toThrow();

    // parseExcelBomRows non produce mai lunghezzaTaglioMm: 100000 da "100.000"
    const parsedFlat = parseExcelBomRows([
      {
        'Articolo Padre': '550.330.45FTS',
        Componente: '100X020X42FT',
        'Q.tà per Pz': '5',
        'L. Taglio (mm)': '100.000',
      },
    ]);
    expect(parsedFlat[0].billOfMaterials[0].lunghezzaTaglioMm).toBeUndefined();
  });

  it('2) applica soglie di guardia: 7000 mm consentito con warning (> 5000), 100000 mm bloccato (> 15000)', () => {
    expect(CUT_LENGTH_WARNING_THRESHOLD_MM).toBe(5000);
    expect(CUT_LENGTH_MAX_THRESHOLD_MM).toBe(15000);

    expect(getCutLengthGuardrailStatus(450).level).toBe('ok');
    expect(getCutLengthGuardrailStatus(7000)).toMatchObject({
      level: 'warning',
      meters: 7,
    });
    expect(getCutLengthGuardrailStatus(100000)).toMatchObject({
      level: 'error',
    });

    expect(optionalCutLengthMmSchema.parse(7000)).toBe(7000);
    expect(() => optionalCutLengthMmSchema.parse(100000)).toThrow(/fuori scala/i);

    const parsed = parseUnifiedArticlesSheets({
      Articoli: [
        { 'Codice Articolo*': 'ART-7M', 'Reparto Predefinito': 'CG' },
        { 'Codice Articolo*': 'ART-100K', 'Reparto Predefinito': 'CG' },
        { 'Codice Articolo*': 'ART-AMB', 'Reparto Predefinito': 'CG' },
      ],
      Distinta_Base_BOM: [
        {
          'Codice Articolo*': 'ART-7M',
          'Componente*': '100X020X42FT',
          'Q.tà per Pz*': '1',
          'L. Taglio (mm)': '7000',
        },
        {
          'Codice Articolo*': 'ART-100K',
          'Componente*': '100X020X42FT',
          'Q.tà per Pz*': '5',
          'L. Taglio (mm)': '100000',
        },
        {
          'Codice Articolo*': 'ART-AMB',
          'Componente*': '100X020X42FT',
          'Q.tà per Pz*': '5',
          'L. Taglio (mm)': '100.000',
        },
      ],
    });

    const report = validateUnifiedArticlesImportData(parsed, {
      existingArticles: [],
      rawMaterials: TEST_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      globalSettings: TEST_SETTINGS,
    });

    expect(report.newArticles.map((a) => a.code)).toEqual(['ART-7M']);
    expect(report.newArticles[0].payload.billOfMaterials[0].lunghezzaTaglioMm).toBe(7000);
    expect(report.newArticles[0].warnings.some((w) => w.includes('7,00 metri'))).toBe(true);

    expect(report.invalidArticles.map((a) => a.code)).toEqual(['ART-100K', 'ART-AMB']);
    expect(report.invalidArticles[0].errors.join('\n')).toMatch(/fuori scala/i);
    expect(report.invalidArticles[1].errors.join('\n')).toMatch(/formato ambiguo/i);
  });

  it('3) blocca riga BOB (kg/mt) senza lunghezzaTaglioMm mentre consente TUBI (n / kg/unit) senza lunghezza', () => {
    expect(
      doesMaterialRequireCutLength(
        TEST_MATERIALS[0],
        TEST_SETTINGS.rawMaterialTypes.find((t) => t.id === 'BOB'),
        'kg'
      )
    ).toBe(true);
    expect(
      doesMaterialRequireCutLength(
        TEST_MATERIALS[1],
        TEST_SETTINGS.rawMaterialTypes.find((t) => t.id === 'TUBI'),
        'n'
      )
    ).toBe(false);

    const parsed = parseUnifiedArticlesSheets({
      Articoli: [
        { 'Codice Articolo*': '550.330.45FTS', 'Reparto Predefinito': 'CG' },
        { 'Codice Articolo*': 'ART-TUBO-OK', 'Reparto Predefinito': 'CG' },
      ],
      Distinta_Base_BOM: [
        {
          'Codice Articolo*': '550.330.45FTS',
          'Componente*': '100X020X42FT',
          'Q.tà per Pz*': '5',
          'L. Taglio (mm)': '',
        },
        {
          'Codice Articolo*': 'ART-TUBO-OK',
          'Componente*': '38X1L86AG5',
          'Q.tà per Pz*': '2',
          'L. Taglio (mm)': '',
        },
      ],
    });

    const report = validateUnifiedArticlesImportData(parsed, {
      existingArticles: [],
      rawMaterials: TEST_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      globalSettings: TEST_SETTINGS,
    });

    expect(report.invalidArticles.map((a) => a.code)).toEqual(['550.330.45FTS']);
    expect(report.invalidArticles[0].errors.join('\n')).toMatch(/L\. Taglio \(mm\) obbligatoria/i);
    expect(report.newArticles.map((a) => a.code)).toEqual(['ART-TUBO-OK']);
  });
});

