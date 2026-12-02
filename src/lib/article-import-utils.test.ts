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
import type { Article, Department, RawMaterial, WorkCycle } from '@/types';

const TEST_DEPARTMENTS: Department[] = [
  { id: 'REP_TAGLIO', code: 'TAGLIO', name: 'Taglio & Treccia' } as Department,
  { id: 'REP_PRESS', code: 'PRESS', name: 'Pressatura' } as Department,
];

const TEST_CYCLES: WorkCycle[] = [
  { id: 'cyc-std', name: 'CICLO STANDARD', phaseTemplateIds: ['ph-taglio', 'ph-aggraff'] } as WorkCycle,
  { id: 'cyc-alt', name: 'CICLO ALTERNATIVO', phaseTemplateIds: ['ph-taglio', 'ph-collaudo'] } as WorkCycle,
];

const TEST_RAW_MATERIALS: RawMaterial[] = [
  {
    id: 'mat-barra',
    code: 'CU PIATTO 20X5',
    code_normalized: 'cu piatto 20x5',
    description: 'Barra / Piatto rame 20x5 con spazi',
    type: 'BARRA',
    unitOfMeasure: 'mt',
    quantity: 100,
    rapportoKgMt: 0.89,
    conversionFactor: 0.89,
    minStockLevel: 10,
  } as unknown as RawMaterial,
  {
    id: 'mat-piatto-scrap',
    code: 'PIATTO-SCRAP-10',
    code_normalized: 'piatto-scrap-10',
    description: 'Piatto con scarto attivo',
    type: 'PIATTO-CU',
    unitOfMeasure: 'mt',
    quantity: 80,
    rapportoKgMt: 0.5,
    conversionFactor: 0.5,
  } as unknown as RawMaterial,
  {
    id: 'mat-tubi',
    code: 'TUBO-SIL-10',
    code_normalized: 'tubo-sil-10',
    description: 'Tubo silicone senza taglio obbligatorio',
    type: 'TUBI',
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

describe('article-import-utils (FASE 110-TER 2 fogli essenziali)', () => {
  it('esegue il parsing decimale italiano senza NaN né coercizione <= 0', () => {
    expect(parseItalianDecimal('2,5')).toEqual({ valid: true, isEmpty: false, value: 2.5 });
    expect(parseItalianDecimal('0,540')).toEqual({ valid: true, isEmpty: false, value: 0.54 });
    expect(parseItalianDecimal('1.250,5')).toEqual({ valid: true, isEmpty: false, value: 1250.5 });
    expect(parseItalianDecimal('1,5')).toEqual({ valid: true, isEmpty: false, value: 1.5 });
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

  it('genera il template compatto a esattamente 2 fogli (Articoli 4 col + Distinta_Base_BOM 6 col) con larghezze !cols', () => {
    const wb = buildUnifiedArticlesTemplateWorkbook({
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
    });

    expect(wb.SheetNames).toEqual(['Articoli', 'Distinta_Base_BOM']);

    const wsArt = wb.Sheets['Articoli'];
    const wsBom = wb.Sheets['Distinta_Base_BOM'];
    expect(wsArt['!cols']).toBeDefined();
    expect(wsBom['!cols']).toBeDefined();
    expect((wsArt['!cols'] || []).every((c) => (c.wch || 0) >= 24)).toBe(true);
    expect((wsBom['!cols'] || []).every((c) => (c.wch || 0) >= 24)).toBe(true);

    const artRows = XLSX.utils.sheet_to_json(wsArt, { defval: '' }) as Array<Record<string, any>>;
    const bomRows = XLSX.utils.sheet_to_json(wsBom, { defval: '' }) as Array<Record<string, any>>;

    expect(Object.keys(artRows[0])).toEqual([
      'Codice Articolo*',
      'Reparto Predefinito',
      'Ciclo Predefinito',
      'Tempo Totale Predefinito (min/pz)',
    ]);
    expect(Object.keys(bomRows[0])).toEqual([
      'Codice Articolo*',
      'Componente*',
      'Q.tà per Pz*',
      'L. Taglio (mm)',
      'Scarto (%)',
      'Note',
    ]);
    expect(bomRows).toHaveLength(2);
    expect(bomRows[0]['Codice Articolo*']).toBe(artRows[0]['Codice Articolo*']);
    expect(bomRows[1]['Codice Articolo*']).toBe(artRows[0]['Codice Articolo*']);

    const reparsed = parseUnifiedArticlesWorkbook(wb);
    expect(reparsed.detectedFormat).toBe('unified');
    expect(reparsed.articleRows).toHaveLength(1);
    expect(reparsed.bomRows).toHaveLength(2);
  });

  it('valida import a 2 fogli: decimale italiano Tempo Totale, L. Taglio per BARRA vs null per TUBI, Scarto nullo se disattivo e fasi inizializzate a 0', () => {
    const parsed = parseUnifiedArticlesSheets({
      Articoli: [
        {
          'Codice Articolo*': 'art-test-01',
          'Reparto Predefinito': 'taglio',
          'Ciclo Predefinito': 'ciclo standard',
          'Tempo Totale Predefinito (min/pz)': '1,5',
        },
      ],
      Distinta_Base_BOM: [
        {
          'Codice Articolo*': 'art-test-01',
          'Componente*': 'CU PIATTO 20X5', // tipo BARRA: richiede taglio, enableScrap=false
          'Q.tà per Pz*': '2,5',
          'L. Taglio (mm)': '320,5',
          'Scarto (%)': '4,5', // normalizzato a null con warning perché enableScrap=false
          Note: 'Taglio rame',
        },
        {
          'Codice Articolo*': 'art-test-01',
          'Componente*': 'PIATTO-SCRAP-10', // tipo PIATTO-CU: richiede taglio, enableScrap=true
          'Q.tà per Pz*': '1',
          'L. Taglio (mm)': '200',
          'Scarto (%)': '3,5',
          Note: '',
        },
        {
          'Codice Articolo*': 'art-test-01',
          'Componente*': 'TUBO-SIL-10', // tipo TUBI: non richiede taglio -> null valido, valore eventuale ignorato con warning
          'Q.tà per Pz*': '2',
          'L. Taglio (mm)': '150',
          'Scarto (%)': '',
          Note: '',
        },
      ],
    });

    expect(parsed.detectedFormat).toBe('unified');

    const report = validateUnifiedArticlesImportData(parsed, {
      existingArticles: [],
      rawMaterials: TEST_RAW_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      globalSettings: TEST_SETTINGS,
    });

    expect(report.invalidArticles).toHaveLength(0);
    expect(report.newArticles).toHaveLength(1);

    const art = report.newArticles[0];
    expect(art.code).toBe('ART-TEST-01');
    expect(art.payload.defaultDepartmentId).toBe('TAGLIO');
    expect(art.payload.workCycleId).toBe('cyc-std');
    expect(art.payload.expectedMinutesDefault).toBe(1.5);
    // Nuovo articolo: inizializza le fasi del ciclo con enabled=true ed expectedMinutesPerPiece=0 (nessun target fittizio)
    expect(art.payload.phaseTimes).toEqual({
      'ph-taglio': { expectedMinutesPerPiece: 0, detectedMinutesPerPiece: 0, enabled: true },
      'ph-aggraff': { expectedMinutesPerPiece: 0, detectedMinutesPerPiece: 0, enabled: true },
    });
    expect(art.payload.billOfMaterials).toEqual([
      {
        component: 'CU PIATTO 20X5',
        unit: 'mt',
        quantity: 2.5,
        lunghezzaTaglioMm: 320.5,
        scrapPercentage: null,
        note: 'Taglio rame',
      },
      {
        component: 'PIATTO-SCRAP-10',
        unit: 'mt',
        quantity: 1,
        lunghezzaTaglioMm: 200,
        scrapPercentage: 3.5,
      },
      {
        component: 'TUBO-SIL-10',
        unit: 'n',
        quantity: 2,
        lunghezzaTaglioMm: null,
        scrapPercentage: null,
      },
    ]);
    expect(art.warnings.some((w) => w.includes('Scarto'))).toBe(true);
    expect(art.warnings.some((w) => w.includes('L. Taglio (mm)'))).toBe(true);
    expect(JSON.stringify(art.payload)).not.toContain('undefined');
  });

  it('blocca in Dry-Run: L. Taglio (mm) mancante su BARRA, Q.tà <= 0, componente inesistente, reparto/ciclo non validi (con suggerimenti) e tempo negativo', () => {
    const parsed = parseUnifiedArticlesSheets({
      Articoli: [
        {
          'Codice Articolo*': 'ART-BAD-01',
          'Reparto Predefinito': 'REPARTO_INESISTENTE',
          'Ciclo Predefinito': 'CICLO_INESISTENTE',
          'Tempo Totale Predefinito (min/pz)': '-2',
        },
      ],
      Distinta_Base_BOM: [
        {
          'Codice Articolo*': 'ART-BAD-01',
          'Componente*': 'CU PIATTO 20X5', // BARRA in mt -> L. Taglio obbligatoria!
          'Q.tà per Pz*': '1',
          'L. Taglio (mm)': '',
        },
        {
          'Codice Articolo*': 'ART-BAD-01',
          'Componente*': 'TUBO-SIL-10',
          'Q.tà per Pz*': '0',
        },
        {
          'Codice Articolo*': 'ART-BAD-01',
          'Componente*': 'INESISTENTE',
          'Q.tà per Pz*': '1',
        },
      ],
    });

    const report = validateUnifiedArticlesImportData(parsed, {
      existingArticles: [],
      rawMaterials: TEST_RAW_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      globalSettings: TEST_SETTINGS,
    });

    expect(report.newArticles).toHaveLength(0);
    expect(report.invalidArticles).toHaveLength(1);
    const errorsText = report.invalidArticles[0].errors.join('\n');
    expect(errorsText).toMatch(/L\. Taglio \(mm\) obbligatoria/i);
    expect(errorsText).toMatch(/maggiore di 0/i);
    expect(errorsText).toMatch(/INESISTENTE/i);
    expect(errorsText).toMatch(/TAGLIO/);
    expect(errorsText).toMatch(/CICLO STANDARD/);
    expect(errorsText).toMatch(/Tempo Totale Predefinito/i);
  });

  it('preserva integralmente phaseTimes e BOM esistenti quando si aggiorna solo il foglio Articoli (e supporta 1-foglio BOM flat)', () => {
    const existingArticle: Article = {
      id: 'legacy_firestore_doc_99',
      code: 'ART-EXIST',
      defaultDepartmentId: 'PRESS',
      workCycleId: 'cyc-alt',
      expectedMinutesDefault: 12,
      phaseTimes: {
        'ph-taglio': { expectedMinutesPerPiece: 3.2, detectedMinutesPerPiece: 3.1, enabled: true },
        'ph-collaudo': { expectedMinutesPerPiece: 8.8, detectedMinutesPerPiece: 8.5, enabled: true },
      },
      billOfMaterials: [{ component: 'GUAINA 16', unit: 'mt', quantity: 1, lunghezzaTaglioMm: 100 }],
    } as Article;

    // Caso A: aggiornamento solo foglio Articoli (Reparto + Ciclo + Tempo Totale)
    const parsedHeaderOnly = parseUnifiedArticlesSheets({
      Articoli: [
        {
          'Codice Articolo*': 'ART-EXIST',
          'Reparto Predefinito': 'TAGLIO',
          'Ciclo Predefinito': 'CICLO STANDARD',
          'Tempo Totale Predefinito (min/pz)': '6,25',
        },
      ],
    });

    const reportHeaderOnly = validateUnifiedArticlesImportData(parsedHeaderOnly, {
      existingArticles: [existingArticle],
      rawMaterials: TEST_RAW_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      globalSettings: TEST_SETTINGS,
    });

    expect(reportHeaderOnly.invalidArticles).toHaveLength(0);
    expect(reportHeaderOnly.updatedArticles).toHaveLength(1);

    const updA = reportHeaderOnly.updatedArticles[0];
    expect(updA.targetDocId).toBe('legacy_firestore_doc_99');
    expect(updA.payload.defaultDepartmentId).toBe('TAGLIO');
    expect(updA.payload.workCycleId).toBe('cyc-std');
    expect(updA.payload.expectedMinutesDefault).toBe(6.25);
    // Non deve MAI toccare né phaseTimes né billOfMaterials su articolo esistente!
    expect('phaseTimes' in updA.payload).toBe(false);
    expect('phaseTimesSecondary' in updA.payload).toBe(false);
    expect('billOfMaterials' in updA.payload).toBe(false);
    expect(updA.summary.bomCount).toBe(1);

    // Caso B: file singolo foglio BOM Flat (Distinta_Base_BOM)
    const parsedBomFlat = parseUnifiedArticlesSheets({
      Distinta_Base_BOM: [
        {
          'Articolo Padre': 'ART-EXIST',
          Componente: 'CU PIATTO 20X5',
          'Quantità per Pz': '1,75',
          'Lunghezza Taglio (mm)': '450',
        },
      ],
    });

    expect(parsedBomFlat.detectedFormat).toBe('legacy_bom_flat');

    const reportBomFlat = validateUnifiedArticlesImportData(parsedBomFlat, {
      existingArticles: [existingArticle],
      rawMaterials: TEST_RAW_MATERIALS,
      departments: TEST_DEPARTMENTS,
      workCycles: TEST_CYCLES,
      globalSettings: TEST_SETTINGS,
    });

    expect(reportBomFlat.invalidArticles).toHaveLength(0);
    expect(reportBomFlat.updatedArticles).toHaveLength(1);

    const updB = reportBomFlat.updatedArticles[0];
    expect(updB.targetDocId).toBe('legacy_firestore_doc_99');
    expect(updB.bomTouched).toBe(true);
    expect(updB.cycleOrDeptTouched).toBe(false);
    expect('workCycleId' in updB.payload).toBe(false);
    expect('defaultDepartmentId' in updB.payload).toBe(false);
    expect('expectedMinutesDefault' in updB.payload).toBe(false);
    expect('phaseTimes' in updB.payload).toBe(false);
    expect(updB.payload.billOfMaterials).toEqual([
      {
        component: 'CU PIATTO 20X5',
        unit: 'mt',
        quantity: 1.75,
        lunghezzaTaglioMm: 450,
        scrapPercentage: null,
      },
    ]);
  });
});
