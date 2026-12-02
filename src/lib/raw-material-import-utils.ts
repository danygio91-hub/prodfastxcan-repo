import * as XLSX from 'xlsx';
import type { RawMaterial, UnitOfMeasure } from '@/types';
import type { GlobalSettings, RawMaterialTypeConfig } from './settings-types';
import { getExcelFieldByAliases, parseItalianDecimal, stripUndefinedDeep } from './article-import-utils';

export interface ValidatedRawMaterialImportItem {
  targetDocId: string | null;
  code: string;
  code_normalized: string;
  isNew: boolean;
  needsStockRecalc: boolean;
  data: {
    code: string;
    code_normalized: string;
    description: string;
    type: string;
    unitOfMeasure: UnitOfMeasure;
    rapportoKgMt: number | null;
    conversionFactor: number | null;
    minStockLevel: number | null;
    reorderLot: number | null;
    leadTimeDays: number | null;
  };
  warnings: string[];
}

export interface InvalidRawMaterialImportItem {
  rowNumber: number;
  code: string;
  errors: string[];
}

export interface RawMaterialsValidationReport {
  newMaterials: ValidatedRawMaterialImportItem[];
  updatedMaterials: ValidatedRawMaterialImportItem[];
  invalidMaterials: InvalidRawMaterialImportItem[];
}

const UOM_ALIAS_MAP: Record<string, UnitOfMeasure> = {
  n: 'n',
  pz: 'n',
  nr: 'n',
  pezzi: 'n',
  pezzo: 'n',
  mt: 'mt',
  m: 'mt',
  metri: 'mt',
  metro: 'mt',
  kg: 'kg',
  chilogrammi: 'kg',
  kilogrammi: 'kg',
};

function toUnitOfMeasure(raw: unknown, fallback: UnitOfMeasure = 'n'): UnitOfMeasure {
  const clean = String(raw ?? '').trim().toLowerCase();
  return UOM_ALIAS_MAP[clean] || fallback;
}

export function normalizeRawMaterialUom(
  rawUom: unknown,
  typeConfig: RawMaterialTypeConfig
): { valid: boolean; unit: UnitOfMeasure; error?: string } {
  const fallbackUnit = toUnitOfMeasure(typeConfig.defaultUnit, 'n');
  if (rawUom === undefined || rawUom === null || String(rawUom).trim() === '') {
    return { valid: true, unit: fallbackUnit };
  }
  const clean = String(rawUom).trim().toLowerCase();
  const mapped = UOM_ALIAS_MAP[clean];
  if (!mapped) {
    return {
      valid: false,
      unit: fallbackUnit,
      error: `Unità di misura "${String(rawUom).trim()}" non valida (usa n/pz, mt o kg).`,
    };
  }
  return { valid: true, unit: mapped };
}

function areNumbersSignificantlyDifferent(a: number | null | undefined, b: number | null | undefined): boolean {
  const numA = typeof a === 'number' && Number.isFinite(a) ? a : 0;
  const numB = typeof b === 'number' && Number.isFinite(b) ? b : 0;
  return Math.abs(numA - numB) > 1e-6;
}

/**
 * Valida le righe Excel delle materie prime prima della scrittura su Firestore:
 * - supporta virgole decimali italiane ("1,25" -> 1.25)
 * - blocca esplicitamente tipologie non censite in `globalSettings.rawMaterialTypes` (es. refusi "BARRE")
 * - normalizza UOM (`pz`/`nr`/`pezzi` -> `n`, `m`/`mt`/`metri` -> `mt`, fallback a `typeConfig.defaultUnit`)
 * - deduplica codici duplicati nello stesso file
 * - mappa `minStockLevel`, `reorderLot`, `leadTimeDays`, `rapportoKgMt`, `conversionFactor`
 * - imposta `needsStockRecalc` a true SOLO per materiali esistenti in cui cambia UOM o fattore conversione.
 */
export function validateRawMaterialsImportData(
  rows: Record<string, any>[],
  existingMaterials: RawMaterial[],
  globalSettings: GlobalSettings
): RawMaterialsValidationReport {
  const existingByNorm = new Map<string, RawMaterial>();
  for (const mat of existingMaterials || []) {
    if (mat?.code) {
      existingByNorm.set(mat.code.trim().toLowerCase(), mat);
    }
  }

  const typeLookup = new Map<string, RawMaterialTypeConfig>();
  for (const t of globalSettings?.rawMaterialTypes || []) {
    if (t.id) typeLookup.set(t.id.trim().toUpperCase(), t);
    if (t.label) typeLookup.set(t.label.trim().toUpperCase(), t);
  }

  const seenInFile = new Map<string, number>();
  const newMaterials: ValidatedRawMaterialImportItem[] = [];
  const updatedMaterials: ValidatedRawMaterialImportItem[] = [];
  const invalidMaterials: InvalidRawMaterialImportItem[] = [];

  (rows || []).forEach((row, idx) => {
    const rowNumber = idx + 2;
    const rawCode = getExcelFieldByAliases(row, ['CODICE', 'Codice', 'codice']);
    const rawDesc = getExcelFieldByAliases(row, ['DESCRIZIONE', 'Descrizione', 'descrizione']);
    const rawType = getExcelFieldByAliases(row, ['TIPO', 'Tipo', 'tipo']);
    const rawUom = getExcelFieldByAliases(row, ['UOM', 'Unità', 'UM', 'uom']);
    const rawRatio = getExcelFieldByAliases(row, [
      'RAPPORTO KG/MT O KG/PZ',
      'RAPPORTO KG/MT',
      'Rapporto KG/MT',
      'KG/MT',
      'KG/PZ',
      'Fattore Conversione',
    ]);
    const rawMinStock = getExcelFieldByAliases(row, ['SOTTOSCORTA', 'Sottoscorta', 'minStockLevel', 'Punto di Riordino']);
    const rawReorderLot = getExcelFieldByAliases(row, ['LOTTO RIORDINO', 'Lotto Riordino', 'reorderLot']);
    const rawLeadTime = getExcelFieldByAliases(row, [
      'TEMPO APPROVVIGIONAMENTO (GG)',
      'Tempo Approvvigionamento (gg)',
      'Tempo Approvvigionamento',
      'leadTimeDays',
      'Lead Time',
    ]);

    const code = String(rawCode ?? '').trim().toUpperCase();
    const description = String(rawDesc ?? '').trim();
    const tipoStr = String(rawType ?? '').trim().toUpperCase();

    const isBlankRow = !code && !description && !tipoStr;
    if (isBlankRow) return;

    const errors: string[] = [];
    const warnings: string[] = [];

    if (!code || code.length < 2) {
      errors.push('Codice materiale obbligatorio (minimo 2 caratteri).');
    } else if (seenInFile.has(code)) {
      errors.push(`Codice duplicato nel file Excel (già presente alla riga ${seenInFile.get(code)}).`);
    } else {
      seenInFile.set(code, rowNumber);
    }

    const code_normalized = code.toLowerCase();
    const existing = existingByNorm.get(code_normalized);
    const isNew = !existing;

    if (isNew && description.length < 3) {
      errors.push('Descrizione obbligatoria per i nuovi materiali (minimo 3 caratteri).');
    }

    const matchedType = tipoStr ? typeLookup.get(tipoStr) : undefined;
    if (!tipoStr) {
      if (isNew) {
        errors.push('Colonna TIPO obbligatoria per i nuovi materiali.');
      }
    } else if (!matchedType) {
      const allowedList = (globalSettings?.rawMaterialTypes || []).map((t) => t.id).join(', ');
      errors.push(`Tipologia "${tipoStr}" non censita in Parametri Globali (valide: ${allowedList}).`);
    }

    const effectiveTypeConfig =
      matchedType ||
      (existing ? typeLookup.get(String(existing.type || '').trim().toUpperCase()) : undefined);

    let resolvedUom: UnitOfMeasure = existing?.unitOfMeasure || toUnitOfMeasure(effectiveTypeConfig?.defaultUnit, 'n');
    if (effectiveTypeConfig) {
      const uomRes = normalizeRawMaterialUom(rawUom, effectiveTypeConfig);
      if (!uomRes.valid) {
        errors.push(uomRes.error || 'UOM non valida.');
      } else {
        resolvedUom = uomRes.unit;
      }
    } else if (rawUom !== undefined && rawUom !== null && String(rawUom).trim() !== '') {
      const cleanU = String(rawUom).trim().toLowerCase();
      if (!UOM_ALIAS_MAP[cleanU]) {
        errors.push(`Unità di misura "${String(rawUom).trim()}" non valida.`);
      } else {
        resolvedUom = UOM_ALIAS_MAP[cleanU];
      }
    }

    const ratioParsed = parseItalianDecimal(rawRatio);
    if (!ratioParsed.isEmpty && (!ratioParsed.valid || ratioParsed.value === null || ratioParsed.value < 0)) {
      errors.push('Rapporto KG/MT o KG/PZ non valido o negativo.');
    }

    const minStockParsed = parseItalianDecimal(rawMinStock);
    if (!minStockParsed.isEmpty && (!minStockParsed.valid || minStockParsed.value === null || minStockParsed.value < 0)) {
      errors.push('Sottoscorta non valida o negativa.');
    }

    const reorderLotParsed = parseItalianDecimal(rawReorderLot);
    if (!reorderLotParsed.isEmpty && (!reorderLotParsed.valid || reorderLotParsed.value === null || reorderLotParsed.value < 0)) {
      errors.push('Lotto Riordino non valido o negativo.');
    }

    const leadTimeParsed = parseItalianDecimal(rawLeadTime);
    if (!leadTimeParsed.isEmpty && (!leadTimeParsed.valid || leadTimeParsed.value === null || leadTimeParsed.value < 0)) {
      errors.push('Tempo Approvvigionamento (gg) non valido o negativo.');
    }

    if (errors.length > 0) {
      invalidMaterials.push({ rowNumber, code: code || `RIGA-${rowNumber}`, errors });
      return;
    }

    const finalTypeId = matchedType?.id || existing?.type || '';
    const finalDescription = description || existing?.description || '';

    const resolvedRatio = !ratioParsed.isEmpty
      ? ratioParsed.value
      : (existing?.rapportoKgMt ?? existing?.conversionFactor ?? null);

    const resolvedMinStock = !minStockParsed.isEmpty
      ? minStockParsed.value
      : (existing?.minStockLevel ?? null);

    const resolvedReorderLot = !reorderLotParsed.isEmpty
      ? reorderLotParsed.value
      : (existing?.reorderLot ?? null);

    const resolvedLeadTime = !leadTimeParsed.isEmpty
      ? Math.round(leadTimeParsed.value as number)
      : (existing?.leadTimeDays ?? null);

    if (effectiveTypeConfig?.hasConversion && (!resolvedRatio || resolvedRatio <= 0)) {
      warnings.push(`Rapporto conversione mancante/zero per tipologia ${finalTypeId}.`);
    }

    const needsStockRecalc = Boolean(
      existing &&
        (resolvedUom !== existing.unitOfMeasure ||
          (!ratioParsed.isEmpty &&
            (areNumbersSignificantlyDifferent(resolvedRatio, existing.rapportoKgMt) ||
              areNumbersSignificantlyDifferent(resolvedRatio, existing.conversionFactor))))
    );

    const validatedItem: ValidatedRawMaterialImportItem = {
      targetDocId: existing?.id || null,
      code,
      code_normalized,
      isNew,
      needsStockRecalc,
      data: stripUndefinedDeep({
        code,
        code_normalized,
        description: finalDescription,
        type: finalTypeId,
        unitOfMeasure: resolvedUom,
        rapportoKgMt: resolvedRatio,
        conversionFactor: resolvedRatio,
        minStockLevel: resolvedMinStock,
        reorderLot: resolvedReorderLot,
        leadTimeDays: resolvedLeadTime,
      }),
      warnings,
    };

    if (isNew) {
      newMaterials.push(validatedItem);
    } else {
      updatedMaterials.push(validatedItem);
    }
  });

  return { newMaterials, updatedMaterials, invalidMaterials };
}

/**
 * Genera il Template Excel (.xlsx) per l'importazione materie prime, includendo la legenda live
 * generata da `globalSettings.rawMaterialTypes` (incluse BARRA, PIATTO-CU e tipologie future).
 */
export function buildRawMaterialsTemplateWorkbook(globalSettings: GlobalSettings): XLSX.WorkBook {
  const types = globalSettings?.rawMaterialTypes || [];
  const preferredExample = types.find((t) => t.id === 'BARRA') || types[0];
  const exampleTypeId = preferredExample?.id || 'BARRA';
  const exampleUom = preferredExample?.defaultUnit || 'mt';

  const sheet1Rows = [
    {
      'CODICE*': 'ESEMPIO-BARRA-20X5',
      'DESCRIZIONE*': 'Barra in rame 20x5 mm (esempio)',
      'TIPO*': exampleTypeId,
      'UOM': exampleUom,
      'RAPPORTO KG/MT O KG/PZ': '0,890',
      'SOTTOSCORTA': 50,
      'LOTTO RIORDINO': 100,
      'TEMPO APPROVVIGIONAMENTO (GG)': 15,
    },
  ];

  const legendRows = types.map((t) => ({
    'ID Tipologia*': t.id,
    Etichetta: t.label,
    'UOM Default': t.defaultUnit,
    'Usa Conversione': t.hasConversion ? 'SI' : 'NO',
    'Tipo Conversione': t.conversionType || '-',
    'Richiede Taglio (mm)': t.requiresCutLength ? 'SI' : 'NO',
    'Usa Scarto (%)': t.enableScrap ? 'SI' : 'NO',
  }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet1Rows), 'Materie_Prime');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      legendRows.length > 0
        ? legendRows
        : [{ 'ID Tipologia*': 'BARRA', Etichetta: 'Barra', 'UOM Default': 'mt' }]
    ),
    'Legenda_Tipologie'
  );
  return wb;
}

