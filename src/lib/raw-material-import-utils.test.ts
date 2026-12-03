import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  normalizeRawMaterialUom,
  validateRawMaterialsImportData,
  buildRawMaterialsTemplateWorkbook,
} from './raw-material-import-utils';
import {
  DEFAULT_GLOBAL_SETTINGS,
  findMaterialTypeConfig,
  type GlobalSettings,
} from './settings-types';
import type { RawMaterial } from '@/types';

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

const EXISTING_MATERIALS: RawMaterial[] = [
  {
    id: 'doc-barra-1',
    code: 'BARRA-20X5',
    code_normalized: 'barra-20x5',
    description: 'Barra rame 20x5',
    type: 'BARRA',
    unitOfMeasure: 'mt',
    quantity: 120,
    rapportoKgMt: 0.89,
    conversionFactor: 0.89,
    minStockLevel: 20,
    reorderLot: 50,
    leadTimeDays: 10,
  } as unknown as RawMaterial,
  {
    id: 'doc-bob-special',
    code: 'BOB-SPECIALE-KG',
    code_normalized: 'bob-speciale-kg',
    description: 'Bobina gestita a peso KG',
    type: 'BOB',
    unitOfMeasure: 'kg',
    rapportoKgMt: null,
    conversionFactor: 0.42,
    minStockLevel: 35,
    reorderLot: 150,
    leadTimeDays: 7,
  } as unknown as RawMaterial,
];

describe('raw-material-import-utils (FASE 111-BIS)', () => {
  it('findMaterialTypeConfig supporta match case-insensitive sia su id sia su label storica', () => {
    expect(findMaterialTypeConfig('piatto-cu', TEST_SETTINGS)?.id).toBe('PIATTO-CU');
    expect(findMaterialTypeConfig('  barra ', TEST_SETTINGS)?.id).toBe('BARRA');
    expect(findMaterialTypeConfig('Bobina', TEST_SETTINGS)?.id).toBe('BOB');
    expect(findMaterialTypeConfig('  piatto rame ', TEST_SETTINGS)?.id).toBe('PIATTO-CU');
    expect(findMaterialTypeConfig('INESISTENTE', TEST_SETTINGS)).toBeUndefined();
  });

  it('normalizza alias UOM comuni ed effettua fallback a defaultUnit quando vuota', () => {
    const barraCfg = TEST_SETTINGS.rawMaterialTypes.find((t) => t.id === 'BARRA')!;
    expect(normalizeRawMaterialUom('', barraCfg)).toEqual({ valid: true, unit: barraCfg.defaultUnit });
    expect(normalizeRawMaterialUom('PZ', barraCfg)).toEqual({ valid: true, unit: 'n' });
    expect(normalizeRawMaterialUom('nr', barraCfg)).toEqual({ valid: true, unit: 'n' });
    expect(normalizeRawMaterialUom('m', barraCfg)).toEqual({ valid: true, unit: 'mt' });
    expect(normalizeRawMaterialUom('KG', barraCfg)).toEqual({ valid: true, unit: 'kg' });
    expect(normalizeRawMaterialUom('LITRI', barraCfg).valid).toBe(false);
  });

  it('valida tipologie dinamiche (BARRA e PIATTO-CU), decimali italiani, campi MRP e blocca refusi (es. BARRE) o duplicati nel file', () => {
    const rows = [
      {
        'CODICE*': 'PIATTO-NEW-01',
        'DESCRIZIONE*': 'Piatto Cu 30x4',
        'TIPO*': 'PIATTO-CU',
        UOM: 'm',
        'RAPPORTO KG/MT O KG/PZ': '1,068',
        SOTTOSCORTA: '25,5',
        'LOTTO RIORDINO': '100',
        'TEMPO APPROVVIGIONAMENTO (GG)': '14',
      },
      {
        'CODICE*': 'BARRA-20X5',
        'DESCRIZIONE*': 'Barra rame 20x5 aggiornata',
        'TIPO*': 'BARRA',
        UOM: 'mt',
        'RAPPORTO KG/MT O KG/PZ': '0,89',
        SOTTOSCORTA: '40',
        'LOTTO RIORDINO': '80',
        'TEMPO APPROVVIGIONAMENTO (GG)': '12',
      },
      {
        'CODICE*': 'TYPO-MAT-01',
        'DESCRIZIONE*': 'Tipologia errata',
        'TIPO*': 'BARRE',
        UOM: 'mt',
      },
      {
        'CODICE*': 'PIATTO-NEW-01',
        'DESCRIZIONE*': 'Duplicato nello stesso Excel',
        'TIPO*': 'PIATTO-CU',
      },
    ];

    const report = validateRawMaterialsImportData(rows, EXISTING_MATERIALS, TEST_SETTINGS);

    expect(report.newMaterials).toHaveLength(1);
    expect(report.updatedMaterials).toHaveLength(1);
    expect(report.invalidMaterials).toHaveLength(2);

    const newMat = report.newMaterials[0];
    expect(newMat.data.type).toBe('PIATTO-CU');
    expect(newMat.data.unitOfMeasure).toBe('mt');
    expect(newMat.data.rapportoKgMt).toBe(1.068);
    expect(newMat.data.conversionFactor).toBe(1.068);
    expect(newMat.data.minStockLevel).toBe(25.5);
    expect(newMat.data.reorderLot).toBe(100);
    expect(newMat.data.leadTimeDays).toBe(14);
    expect(newMat.needsStockRecalc).toBe(false);

    // Aggiornamento di sola sottoscorta/lotto con UOM e fattore invariati -> NO recalc stock!
    const updMat = report.updatedMaterials[0];
    expect(updMat.targetDocId).toBe('doc-barra-1');
    expect(updMat.needsStockRecalc).toBe(false);
    expect(updMat.data.minStockLevel).toBe(40);

    // Errori attesi: BARRE non riconosciuto + codice duplicato nel file
    const errTexts = report.invalidMaterials.map((e) => e.errors.join(' ')).join('\n');
    expect(errTexts).toMatch(/BARRE/);
    expect(errTexts).toMatch(/duplicato/i);
  });

  it('imposta needsStockRecalc a true SOLO quando cambia UOM o rapportoKgMt su materiale esistente', () => {
    const report = validateRawMaterialsImportData(
      [
        {
          'CODICE*': 'BARRA-20X5',
          'DESCRIZIONE*': 'Barra rame 20x5',
          'TIPO*': 'BARRA',
          UOM: 'mt',
          'RAPPORTO KG/MT O KG/PZ': '0,950',
        },
      ],
      EXISTING_MATERIALS,
      TEST_SETTINGS
    );

    expect(report.updatedMaterials).toHaveLength(1);
    expect(report.updatedMaterials[0].needsStockRecalc).toBe(true);
  });

  it('preserva UOM esistente, rapportoKgMt/conversionFactor separati e soglie quando le celle opzionali sono vuote', () => {
    const report = validateRawMaterialsImportData(
      [
        {
          'CODICE*': 'BOB-SPECIALE-KG',
          'DESCRIZIONE*': 'Bobina gestita a peso KG - agg. descrizione',
          'TIPO*': 'BOB',
          UOM: '',
          'RAPPORTO KG/MT O KG/PZ': '',
          SOTTOSCORTA: '',
          'LOTTO RIORDINO': '',
          'TEMPO APPROVVIGIONAMENTO (GG)': '',
        },
      ],
      EXISTING_MATERIALS,
      TEST_SETTINGS
    );

    expect(report.invalidMaterials).toHaveLength(0);
    expect(report.updatedMaterials).toHaveLength(1);

    const upd = report.updatedMaterials[0];
    expect(upd.targetDocId).toBe('doc-bob-special');
    // BOB ha defaultUnit='mt', ma UOM vuota su esistente DEVE preservare 'kg'
    expect(upd.data.unitOfMeasure).toBe('kg');
    expect(upd.data.rapportoKgMt).toBeNull();
    expect(upd.data.conversionFactor).toBe(0.42);
    expect(upd.data.minStockLevel).toBe(35);
    expect(upd.data.reorderLot).toBe(150);
    expect(upd.data.leadTimeDays).toBe(7);
    expect(upd.needsStockRecalc).toBe(false);
  });

  it('garanzia Upsert additivo (100 esistenti + 10 importati = solo 10 aggiunti senza toccare gli altri codici)', () => {
    const archive100: RawMaterial[] = Array.from({ length: 100 }, (_, i) => ({
      id: `doc-existing-${i}`,
      code: `EXIST-${String(i + 1).padStart(3, '0')}`,
      code_normalized: `exist-${String(i + 1).padStart(3, '0')}`,
      description: `Materiale esistente ${i + 1}`,
      type: 'BOB',
      unitOfMeasure: 'mt',
      currentStockUnits: 50,
      currentWeightKg: 25,
      batches: [{ id: `b-${i}`, date: '2026-01-01', ddt: '1', netQuantity: 50, grossWeight: 25, tareWeight: 0 }],
    } as unknown as RawMaterial));

    const import10 = Array.from({ length: 10 }, (_, i) => ({
      'CODICE*': `NEW-MAT-${String(i + 1).padStart(2, '0')}`,
      'DESCRIZIONE*': `Nuovo materiale ${i + 1}`,
      'TIPO*': 'PIATTO-CU',
      UOM: 'mt',
      'RAPPORTO KG/MT O KG/PZ': '0,75',
    }));

    const report = validateRawMaterialsImportData(import10, archive100, TEST_SETTINGS);
    expect(report.invalidMaterials).toHaveLength(0);
    expect(report.updatedMaterials).toHaveLength(0);
    expect(report.newMaterials).toHaveLength(10);
    expect(report.newMaterials.every((m) => m.isNew && m.targetDocId === null)).toBe(true);
  });

  it('genera il workbook template a 1 solo foglio Materie_Prime con le 8 colonne esatte e larghezze !cols', () => {
    const wb = buildRawMaterialsTemplateWorkbook(TEST_SETTINGS);
    expect(wb.SheetNames).toEqual(['Materie_Prime']);

    const ws = wb.Sheets['Materie_Prime'];
    expect(ws['!cols']).toBeDefined();
    expect(ws['!cols']).toHaveLength(8);
    expect((ws['!cols'] || []).every((c) => (c.wch || 0) >= 22)).toBe(true);

    const rows = XLSX.utils.sheet_to_json(ws, { defval: '' }) as Array<Record<string, any>>;
    expect(Object.keys(rows[0])).toEqual([
      'CODICE*',
      'DESCRIZIONE*',
      'TIPO*',
      'UOM',
      'RAPPORTO KG/MT O KG/PZ',
      'SOTTOSCORTA',
      'LOTTO RIORDINO',
      'TEMPO APPROVVIGIONAMENTO (GG)',
    ]);
  });
});
