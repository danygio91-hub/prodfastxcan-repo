import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  parseItalianDecimal,
  stripUndefinedDeep,
  parseUnifiedArticlesSheets,
  parseUnifiedArticlesWorkbook,
  validateUnifiedArticlesImportData,
  buildUnifiedArticlesTemplateWorkbook,
} from './article-import-utils';
import { DEFAULT_GLOBAL_SETTINGS, type GlobalSettings } from './settings-types';
import type { Article, Department, RawMaterial, WorkCycle, WorkPhaseTemplate } from '@/types';

const TEST_DEPARTMENTS: Department[] = [
  { id: 'REP_TAGLIO', code: 'TAGLIO', name: 'Taglio & Treccia' } as Department,
  { id: 'REP_PRESS', code: 'PRESS', name: 'Pressatura' } as Department,
];

const TEST_PHASES: WorkPhaseTemplate[] = [
  { id: 'ph-taglio', name: 'TAGLIO', type: 'production' } as WorkPhaseTemplate,
  { id: 'ph-aggraff', name: 'AGGRAFFATURA', type: 'production' } as WorkPhaseTemplate,
  { id: 'ph-collaudo', name: 'COLLAUDO', type: 'production' } as WorkPhaseTemplate,
];

const TEST_CYCLES: WorkCycle[] = [
  { id: 'cyc-std', name: 'CICLO STANDARD', phaseTemplateIds: ['ph-taglio', 'ph-aggraff'] } as WorkCycle,
  { id: 'cyc-alt', name: 'CICLO ALTERNATIVO', phaseTemplateIds: ['ph-taglio', 'ph-collaudo'] } as WorkCycle,
];

const TEST_RAW_MATERIALS: RawMaterial[] = [
  {
    id: 'mat-cu',
    code: 'CU PIATTO 20X5',
    code_normalized: 'cu piatto 20x5',
    description: 'Piatto rame 20x5 con spazi',
    type: 'PIATTO-CU',
    unitOfMeasure: 'mt',
    quantity: 100,
    rapportoKgMt: 0.89,
    conversionFactor: 0.89,
    minStockLevel: 10,
  } as unknown as RawMaterial,
  {
    id: 'mat-term',
    code: 'TERM-M8',
    code_normalized: 'term-m8',
    description: 'Terminale M8',
    type: 'MINUTERIA',
    unitOfMeasure: 'n',
    quantity: 500,
  } as unknown as RawMaterial,
  {
    id: 'mat-guaina',
    code: 'GUAINA 16',
    code_normalized: 'guaina 16',
    description: 'Guaina termo 16',
    type: 'GUAINA',
    unitOfMeasure: 'mt',
    quantity: 50,
  } as unknown as RawMaterial,
];

const TEST_SETTINGS: GlobalSettings = {
  ...DEFAULT_GLOBAL_SETTINGS,
  rawMaterialTypes: [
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
  ],
};

describe('article-import-utils', () => {
  it('esegue il parsing decimale italiano senza NaN né coercizione <= 0', () => {
    expect(parseItalianDecimal('2,5')).toEqual({ valid: true, isEmpty: false, value: 2.5 });
    expect(parseItalianDecimal('0,540')).toEqual({ valid: true, isEmpty: false, value: 0.54 });
    expect(parseItalianDecimal('1.250,5')).toEqual({ valid: true, isEmpty: false, value: 1250.5 });
    expect(parseItalianDecimal('0')).toEqual({ valid: true, isEmpty: false, value: 0 });
    expect(parseItalianDecimal('-3,2')).toEqual({ valid: true, isEmpty: false, value: -3.2 });
    expect(parseItalianDecimal('5,5%', { allowPercent: true })).toEqual({
      valid: true,
      isEmpty: false,
      value: 5.5,
    });
    expect(parseItalianDecimal('abc').valid).toBe(false);
  });

  it('stripUndefinedDeep rimuove ricorsivamente undefined lasciando null intatti', () => {
    const cleaned = stripUndefinedDeep({
      a: 1,
      b: undefined,
      c: null,
      nested: [{ x: 'ok', y: undefined }],
    });
    expect(cleaned).toEqual({
      a: 1,
      c: null,
      nested: [{ x: 'ok' }],
    });
    expect('b' in cleaned).toBe(false);
    expect('y' in cleaned.nested[0]).toBe(false);
  });

  it('riconosce formato unified a 3 fogli e preserva codici componente con spazi, decimali italiani e scarto su tipi abilitati', () => {
    const parsed = parseUnifiedArticlesSheets({
      Articoli_Cicli: [
        {
          'Codice Articolo*': 'art-test-01',
          'Reparto Predefinito': 'TAGLIO',
          'Ciclo Predefinito': 'CICLO STANDARD',
          'Ciclo Secondario': 'CICLO ALTERNATIVO',
          'Note Tecniche': 'Nota collaudo',
          'Tipo Imballo': 'Scatola 20',
          'Peso Unitario (kg)': '0,350',
          'Tara Imballo (kg)': '0,45',
        },
      ],
      Distinta_Base_BOM: [
        {
          'Codice Articolo*': 'art-test-01',
          'Componente*': 'CU PIATTO 20X5',
          'Q.tà per Pz*': '2,5',
          'L. Taglio (mm)': '320,5',
          'Scarto (%)': '4,5',
          Note: 'Taglio rame',
        },
        {
          'Codice Articolo*': 'art-test-01',
          'Componente*': 'TERM-M8',
          'Q.tà per Pz*': '2',
          'L. Taglio (mm)': '',
          'Scarto (%)': '',
        },
      ],
      Tempi_Fasi: [
        {
          'Codice Articolo*': 'art-test-01',
          'Tipo Ciclo': 'PREDEFINITO',
          'Fase*': 'TAGLIO',
          'Tempo Target (min/pz)*': '1,25',
          Attiva: 'SI',
        },
        {
          'Codice Articolo*': 'art-test-01',
          'Tipo Ciclo': 'PREDEFINITO',
          'Fase*': 'AGGRAFFATURA',
          'Tempo Target (min/pz)*': '2,75',
          Attiva: 'SI',
        },
      ],
    });

    expect(parsed.detectedFormat).toBe('unified');

    const report = validateUnifiedArticlesImportData(parsed, {
      existingArticles: [],
      rawMaterials: TEST_RAW_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      phaseTemplates: TEST_PHASES,
      globalSettings: TEST_SETTINGS,
    });

    expect(report.invalidArticles).toHaveLength(0);
    expect(report.newArticles).toHaveLength(1);

    const art = report.newArticles[0];
    expect(art.code).toBe('ART-TEST-01');
    expect(art.payload.defaultDepartmentId).toBe('TAGLIO');
    expect(art.payload.workCycleId).toBe('cyc-std');
    expect(art.payload.secondaryWorkCycleId).toBe('cyc-alt');
    expect(art.payload.expectedMinutesDefault).toBe(4);
    expect(art.payload.unitWeightKg).toBe(0.35);
    expect(art.payload.packagingTareWeightKg).toBe(0.45);
    expect(art.payload.billOfMaterials).toEqual([
      {
        component: 'CU PIATTO 20X5',
        unit: 'mt',
        quantity: 2.5,
        lunghezzaTaglioMm: 320.5,
        scrapPercentage: 4.5,
        note: 'Taglio rame',
      },
      {
        component: 'TERM-M8',
        unit: 'n',
        quantity: 2,
        scrapPercentage: null,
        note: '',
      },
    ]);
    expect(JSON.stringify(art.payload)).not.toContain('undefined');
  });

  it('rifiuta Q.tà <= 0 e tempi o fasi non coerenti col ciclo assegnato', () => {
    const parsed = parseUnifiedArticlesSheets({
      Articoli_Cicli: [
        {
          'Codice Articolo*': 'ART-BAD-01',
          'Ciclo Predefinito': 'CICLO STANDARD',
        },
      ],
      Distinta_Base_BOM: [
        {
          'Codice Articolo*': 'ART-BAD-01',
          'Componente*': 'TERM-M8',
          'Q.tà per Pz*': '0',
        },
        {
          'Codice Articolo*': 'ART-BAD-01',
          'Componente*': 'INESISTENTE',
          'Q.tà per Pz*': '1',
        },
      ],
      Tempi_Fasi: [
        {
          'Codice Articolo*': 'ART-BAD-01',
          'Tipo Ciclo': 'PREDEFINITO',
          'Fase*': 'COLLAUDO', // appartiene a cyc-alt, non a cyc-std!
          'Tempo Target (min/pz)*': '2',
          Attiva: 'SI',
        },
      ],
    });

    const report = validateUnifiedArticlesImportData(parsed, {
      existingArticles: [],
      rawMaterials: TEST_RAW_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      phaseTemplates: TEST_PHASES,
      globalSettings: TEST_SETTINGS,
    });

    expect(report.newArticles).toHaveLength(0);
    expect(report.invalidArticles).toHaveLength(1);
    const errorsText = report.invalidArticles[0].errors.join('\n');
    expect(errorsText).toMatch(/maggiore di 0/i);
    expect(errorsText).toMatch(/INESISTENTE/i);
    expect(errorsText).toMatch(/non fa parte del ciclo/i);
  });

  it('mantiene retrocompatibilità 1-foglio Esporta BOM Flat (legacy_bom_flat) con preservazione selettiva e vero doc.id', () => {
    const existingArticle: Article = {
      id: 'legacy_firestore_doc_99',
      code: 'ART-EXIST',
      defaultDepartmentId: 'PRESS',
      workCycleId: 'cyc-alt',
      expectedMinutesDefault: 12,
      billOfMaterials: [{ component: 'GUAINA 16', unit: 'mt', quantity: 1 }],
    } as Article;

    const parsed = parseUnifiedArticlesSheets({
      Sheet1: [
        {
          'Articolo Padre': 'ART-EXIST',
          Componente: 'CU PIATTO 20X5',
          'Quantità per Pz': '1,75',
          'Lunghezza Taglio (mm)': '450',
        },
      ],
    });

    expect(parsed.detectedFormat).toBe('legacy_bom_flat');

    const report = validateUnifiedArticlesImportData(parsed, {
      existingArticles: [existingArticle],
      rawMaterials: TEST_RAW_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      phaseTemplates: TEST_PHASES,
      globalSettings: TEST_SETTINGS,
    });

    expect(report.invalidArticles).toHaveLength(0);
    expect(report.updatedArticles).toHaveLength(1);

    const item = report.updatedArticles[0];
    expect(item.targetDocId).toBe('legacy_firestore_doc_99');
    expect(item.bomTouched).toBe(true);
    expect(item.cycleOrDeptTouched).toBe(false);
    // Preservazione selettiva: non sovrascrive reparto, cicli o tempi esistenti!
    expect(item.payload.workCycleId).toBeUndefined();
    expect(item.payload.defaultDepartmentId).toBeUndefined();
    expect(item.payload.expectedMinutesDefault).toBeUndefined();
    expect(item.payload.billOfMaterials).toEqual([
      {
        component: 'CU PIATTO 20X5',
        unit: 'mt',
        quantity: 1.75,
        lunghezzaTaglioMm: 450,
        scrapPercentage: null,
        note: '',
      },
    ]);
  });

  it('genera il workbook template a 4 fogli con i valori dinamici dal catalogo', () => {
    const wb = buildUnifiedArticlesTemplateWorkbook({
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      phaseTemplates: TEST_PHASES,
      globalSettings: TEST_SETTINGS,
    });

    expect(wb.SheetNames).toEqual([
      'Articoli_Cicli',
      'Distinta_Base_BOM',
      'Tempi_Fasi',
      'Legenda_Valori_Validi',
    ]);

    const reparsed = parseUnifiedArticlesWorkbook(wb);
    expect(reparsed.detectedFormat).toBe('unified');
    expect(reparsed.articleRows).toHaveLength(1);
    expect(reparsed.bomRows).toHaveLength(1);
    expect(reparsed.phaseRows).toHaveLength(1);

    const legendRows = XLSX.utils.sheet_to_json(wb.Sheets['Legenda_Valori_Validi']) as Array<Record<string, any>>;
    expect(legendRows.some((r) => r.Categoria === 'TIPO MATERIA PRIMA' && r['Codice / ID'] === 'PIATTO-CU')).toBe(true);
    expect(legendRows.some((r) => r.Categoria === 'CICLO DI LAVORO' && r['Nome / Valore da usare'] === 'CICLO STANDARD')).toBe(true);
  });
});

