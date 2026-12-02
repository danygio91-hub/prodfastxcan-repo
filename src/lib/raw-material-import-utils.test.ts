import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import {
  normalizeRawMaterialUom,
  validateRawMaterialsImportData,
  buildRawMaterialsTemplateWorkbook,
} from './raw-material-import-utils';
import { DEFAULT_GLOBAL_SETTINGS, type GlobalSettings } from './settings-types';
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
];

describe('raw-material-import-utils', () => {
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

  it('genera il workbook template con fogli Materie_Prime e Legenda_Tipologie completa di BARRA e PIATTO-CU', () => {
    const wb = buildRawMaterialsTemplateWorkbook(TEST_SETTINGS);
    expect(wb.SheetNames).toEqual(['Materie_Prime', 'Legenda_Tipologie']);

    const legend = XLSX.utils.sheet_to_json(wb.Sheets['Legenda_Tipologie']) as Array<Record<string, any>>;
    expect(legend.some((r) => r['ID Tipologia*'] === 'BARRA')).toBe(true);
    expect(legend.some((r) => r['ID Tipologia*'] === 'PIATTO-CU' && r['Usa Scarto (%)'] === 'SI')).toBe(true);
  });
});

