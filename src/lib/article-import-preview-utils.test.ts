import { describe, it, expect } from 'vitest';
import {
  IMPORT_CYCLE_MANUAL,
  IMPORT_DEPT_NONE,
  addEditableItemBomRow,
  initEditableImportItems,
  partitionEditableImportItems,
  removeEditableItemBomRow,
  toggleEditableItemExcluded,
  updateEditableItemBomRow,
  updateEditableItemCycle,
  updateEditableItemDepartment,
  updateEditableItemExpectedMinutes,
  type ArticleImportPreviewCatalogs,
} from './article-import-preview-utils';
import {
  parseUnifiedArticlesSheets,
  validateUnifiedArticlesImportData,
} from './article-import-utils';
import type { Article, Department, RawMaterial, WorkCycle } from '@/types';
import { DEFAULT_GLOBAL_SETTINGS, type GlobalSettings } from './settings-types';

const departments: Department[] = [
  { id: 'd-cp', code: 'CP', name: 'Confezionamento', macroAreas: ['PRODUZIONE'] },
  { id: 'd-cg', code: 'CG', name: 'Cablaggio', macroAreas: ['PRODUZIONE'] },
];

const workCycles: WorkCycle[] = [
  {
    id: 'cyc-1',
    name: 'Ciclo Standard',
    description: 'Ciclo base',
    phaseTemplateIds: ['p1', 'p2'],
  },
  {
    id: 'cyc-2',
    name: 'Ciclo Speciale',
    description: 'Con taglia guaina',
    phaseTemplateIds: ['p1', 'p3'],
  },
];

const rawMaterials: RawMaterial[] = [
  {
    id: 'm-1',
    code: 'CAVO-10',
    description: 'Cavo 10mm',
    type: 'CAVO',
    unitOfMeasure: 'mt',
    rapportoKgMt: 0.25,
    currentStockUnits: 100,
    currentWeightKg: 25,
    details: {},
    batches: [],
  },
  {
    id: 'm-2',
    code: 'CONN-A',
    description: 'Connettore A',
    type: 'COMPONENT',
    unitOfMeasure: 'n',
    currentStockUnits: 500,
    currentWeightKg: 0,
    details: {},
    batches: [],
  },
];

const globalSettings: GlobalSettings = {
  ...DEFAULT_GLOBAL_SETTINGS,
  unitsOfMeasure: ['n', 'mt', 'kg'],
  rawMaterialTypes: [
    {
      id: 'CAVO',
      label: 'Cavo',
      defaultUnit: 'mt',
      hasConversion: true,
      conversionType: 'kg/mt',
      requiresCutLength: true,
      enableScrap: true,
    },
    {
      id: 'COMPONENT',
      label: 'Componente',
      defaultUnit: 'n',
      hasConversion: false,
      requiresCutLength: false,
      enableScrap: false,
    },
  ],
};

const catalogs: ArticleImportPreviewCatalogs = {
  departments,
  workCycles,
  rawMaterials,
  globalSettings,
};

describe('FASE 145: article-import-preview-utils', () => {
  it('aggiorna Reparto, Ciclo e Tempo previsto gestendo virgola/punto e bloccando negativi o NaN', () => {
    const parsed = parseUnifiedArticlesSheets({
      Articoli: [
        {
          'Codice Articolo*': 'ART-100',
          'Reparto Predefinito': 'CP',
          'Ciclo Predefinito': 'Ciclo Standard',
          'Tempo Totale Predefinito (min/pz)': '3,5',
        },
      ],
      Distinta_Base_BOM: [],
    });

    const report = validateUnifiedArticlesImportData(parsed, {
      ...catalogs,
      existingArticles: [],
    });
    let items = initEditableImportItems(report, catalogs);
    expect(items).toHaveLength(1);

    // Modifica reparto e ciclo
    let item = updateEditableItemDepartment(items[0], 'CG', catalogs);
    item = updateEditableItemCycle(item, 'cyc-2', catalogs);
    expect(item.isManuallyEdited).toBe(true);
    expect(item.payload.defaultDepartmentCode).toBe('CG');
    expect(item.payload.workCycleId).toBe('cyc-2');
    expect(item.summary.departmentLabel).toBe('CG');
    expect(item.summary.primaryCycleName).toBe('Ciclo Speciale');

    // Modifica tempo previsto con virgola e poi con punto
    item = updateEditableItemExpectedMinutes(item, '4,75', catalogs);
    expect(item.isValid).toBe(true);
    expect(item.payload.expectedMinutesDefault).toBe(4.75);

    item = updateEditableItemExpectedMinutes(item, '6.25', catalogs);
    expect(item.isValid).toBe(true);
    expect(item.payload.expectedMinutesDefault).toBe(6.25);

    // Rifiuta valore negativo o NaN
    item = updateEditableItemExpectedMinutes(item, '-2', catalogs);
    expect(item.isValid).toBe(false);
    expect(item.errors[0]).toContain('negativo');

    item = updateEditableItemExpectedMinutes(item, 'abc', catalogs);
    expect(item.isValid).toBe(false);
    expect(item.errors[0]).toContain('non valido');

    // Ripristina reparto Nessuno e ciclo Manuale
    item = updateEditableItemExpectedMinutes(item, '5', catalogs);
    item = updateEditableItemDepartment(item, IMPORT_DEPT_NONE, catalogs);
    item = updateEditableItemCycle(item, IMPORT_CYCLE_MANUAL, catalogs);
    expect(item.isValid).toBe(true);
    expect(item.payload.defaultDepartmentCode).toBeNull();
    expect(item.payload.workCycleId).toBe('manual');
  });

  it('aggiunge, modifica e rimuove righe BOM aggiornando conteggio e validando codici rawMaterials', () => {
    const existingArticle: Article = {
      id: 'ART-EX',
      code: 'ART-EX',
      billOfMaterials: [{ component: 'CONN-A', unit: 'n', quantity: 2 }],
      phaseTimes: {},
    };

    const parsed = parseUnifiedArticlesSheets({
      Articoli: [
        {
          'Codice Articolo*': 'ART-EX',
          'Reparto Predefinito': 'CP',
        },
      ],
      Distinta_Base_BOM: [],
    });

    const report = validateUnifiedArticlesImportData(parsed, {
      ...catalogs,
      existingArticles: [existingArticle],
    });

    let item = initEditableImportItems(report, catalogs)[0];
    expect(item.bomTouched).toBe(false);
    expect(item.summary.bomCount).toBe(1);

    // Aggiunge riga BOM con codice sconosciuto -> diventa invalida
    item = addEditableItemBomRow(item, catalogs, {
      component: 'CODICE-INESISTENTE',
      quantityInput: '3',
    });
    expect(item.bomTouched).toBe(true);
    expect(item.isValid).toBe(false);
    expect(item.summary.bomCount).toBe(2);
    expect(item.errors.some((e) => e.includes('CODICE-INESISTENTE'))).toBe(true);

    // Corregge componente in CAVO-10 senza L. Taglio -> segnala L. Taglio obbligatoria
    const addedRowId = item.bomRows[1].rowId;
    item = updateEditableItemBomRow(
      item,
      addedRowId,
      { component: 'CAVO-10', quantityInput: '1,5' },
      catalogs
    );
    expect(item.isValid).toBe(false);
    expect(item.errors.some((e) => e.includes('L. Taglio'))).toBe(true);

    // Inserisce L. Taglio -> torna valida
    item = updateEditableItemBomRow(
      item,
      addedRowId,
      { cutLengthInput: '250', scrapInput: '5%' },
      catalogs
    );
    expect(item.isValid).toBe(true);
    expect(item.payload.billOfMaterials).toHaveLength(2);
    expect(item.payload.billOfMaterials[1]).toMatchObject({
      component: 'CAVO-10',
      unit: 'mt',
      quantity: 1.5,
      lunghezzaTaglioMm: 250,
      scrapPercentage: 5,
    });

    // Rimuove la prima riga -> conteggio scende a 1
    item = removeEditableItemBomRow(item, item.bomRows[0].rowId, catalogs);
    expect(item.isValid).toBe(true);
    expect(item.summary.bomCount).toBe(1);
    expect(item.payload.billOfMaterials).toHaveLength(1);
  });

  it('promuove un articolo da Errori a Validi dopo correzione manuale, gestisce Escludi e ricalcola N validi', () => {
    const parsed = parseUnifiedArticlesSheets({
      Articoli: [
        {
          'Codice Articolo*': 'ART-OK',
          'Reparto Predefinito': 'CP',
          'Ciclo Predefinito': 'Ciclo Standard',
        },
        {
          'Codice Articolo*': 'ART-ERR',
          'Reparto Predefinito': 'REPARTO_FANTASMA',
          'Ciclo Predefinito': 'Ciclo Standard',
        },
      ],
      Distinta_Base_BOM: [
        {
          'Codice Articolo*': 'ART-ERR',
          'Componente*': 'MAT-SCONOSCIUTO',
          'Q.tà per Pz*': 2,
        },
      ],
    });

    const report = validateUnifiedArticlesImportData(parsed, {
      ...catalogs,
      existingArticles: [],
    });

    let items = initEditableImportItems(report, catalogs);
    let part = partitionEditableImportItems(items);
    expect(part.newItems).toHaveLength(1);
    expect(part.invalidItems).toHaveLength(1);
    expect(part.validCount).toBe(1);

    // Escludi ART-OK -> validCount scende a 0
    items = items.map((it) =>
      it.code === 'ART-OK' ? toggleEditableItemExcluded(it, true) : it
    );
    part = partitionEditableImportItems(items);
    expect(part.validCount).toBe(0);
    expect(part.excludedCount).toBe(1);

    // Correggi ART-ERR (Reparto valido + componente BOM valido) -> promosso a Valido!
    items = items.map((it) => {
      if (it.code !== 'ART-ERR') return it;
      let fixed = updateEditableItemDepartment(it, 'CG', catalogs);
      fixed = updateEditableItemBomRow(
        fixed,
        fixed.bomRows[0].rowId,
        { component: 'CONN-A' },
        catalogs
      );
      return fixed;
    });

    part = partitionEditableImportItems(items);
    expect(part.invalidItems).toHaveLength(0);
    expect(part.newItems).toHaveLength(2);
    expect(part.validCount).toBe(1); // ART-OK è escluso, ART-ERR è pronto!
    expect(part.readyToCommitItems.map((i) => i.code)).toEqual(['ART-ERR']);
    expect(part.readyToCommitItems[0].payload.defaultDepartmentCode).toBe('CG');
    expect(part.readyToCommitItems[0].payload.billOfMaterials[0].component).toBe('CONN-A');
  });

  it('FASE 147: rifiuta "100.000" ambiguo e riga BOB senza L. Taglio, ma consente 7000 mm e 100000 mm con avviso non bloccante in metri', () => {
    const bobMaterial: RawMaterial = {
      id: 'm-bob',
      code: '50X020X28FT',
      description: 'Treccia piatta BOB kg/mt',
      type: 'BOB',
      unitOfMeasure: 'kg',
      rapportoKgMt: 0.5,
      conversionFactor: 0.5,
      currentStockUnits: 100,
      currentWeightKg: 100,
      details: {},
      batches: [],
    };
    const previewCatalogs: ArticleImportPreviewCatalogs = {
      ...catalogs,
      rawMaterials: [...rawMaterials, bobMaterial],
      globalSettings: {
        ...globalSettings,
        rawMaterialTypes: [
          ...globalSettings.rawMaterialTypes,
          {
            id: 'BOB',
            label: 'Bobina',
            defaultUnit: 'kg',
            hasConversion: true,
            conversionType: 'kg/mt',
            requiresCutLength: true,
            enableScrap: false,
          },
        ],
      },
    };

    const parsed = parseUnifiedArticlesSheets({
      Articoli: [{ 'Codice Articolo*': '550.330.45FTS', 'Reparto Predefinito': 'CG' }],
      Distinta_Base_BOM: [
        {
          'Codice Articolo*': '550.330.45FTS',
          'Componente*': '50X020X28FT',
          'Q.tà per Pz*': '1',
          'L. Taglio (mm)': '',
        },
      ],
    });

    const report = validateUnifiedArticlesImportData(parsed, {
      ...previewCatalogs,
      existingArticles: [],
    });

    let item = initEditableImportItems(report, previewCatalogs)[0];
    const rowId = item.bomRows[0].rowId;

    // 1. Riga BOB (kg/mt) senza L. Taglio -> bloccata
    expect(item.isValid).toBe(false);
    expect(item.errors.some((e) => e.includes('L. Taglio'))).toBe(true);

    // 2. "100.000" ambiguo -> rifiutato (mai convertito a 100000)
    item = updateEditableItemBomRow(item, rowId, { cutLengthInput: '100.000' }, previewCatalogs);
    expect(item.isValid).toBe(false);
    expect(item.errors.some((e) => /ambiguo/i.test(e))).toBe(true);

    // 3. 100000 mm -> valido e importabile con avviso non bloccante (100 m)
    item = updateEditableItemBomRow(item, rowId, { cutLengthInput: '100000' }, previewCatalogs);
    expect(item.isValid).toBe(true);
    expect(item.errors).toHaveLength(0);
    expect(item.payload.billOfMaterials[0].lunghezzaTaglioMm).toBe(100000);
    expect(item.warnings.some((w) => w.includes('Attenzione: corrisponde a 100 m'))).toBe(true);

    // 4. 7000 mm -> valido con avviso non bloccante (7 m)
    item = updateEditableItemBomRow(item, rowId, { cutLengthInput: '7000' }, previewCatalogs);
    expect(item.isValid).toBe(true);
    expect(item.payload.billOfMaterials[0].lunghezzaTaglioMm).toBe(7000);
    expect(item.warnings.some((w) => w.includes('Attenzione: corrisponde a 7 m'))).toBe(true);
  });
});

