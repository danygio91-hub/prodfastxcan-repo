import * as XLSX from 'xlsx';
import type {
  Article,
  ArticlePhaseTime,
  BillOfMaterialsItem,
  Department,
  RawMaterial,
  WorkCycle,
} from '@/types';
import { findMaterialTypeConfig, type GlobalSettings } from './settings-types';
import { normalizeDepartmentCode } from './department-utils';
import {
  CUT_LENGTH_MAX_THRESHOLD_MM,
  CUT_LENGTH_WARNING_THRESHOLD_MM,
  doesMaterialRequireCutLength,
  isAmbiguousDotThousandsString,
  parseStrictCutLengthMm,
} from './bom-import-utils';

export interface ParsedDecimalResult {
  valid: boolean;
  isEmpty: boolean;
  value: number | null;
}

/**
 * Esegue il parsing rigoroso di numeri in formato italiano o internazionale:
 * - `"2,5"` -> `2.5`
 * - `"0,540"` -> `0.54`
 * - `"1.250,5"` -> `1250.5`
 * - `"5%"` (con `allowPercent: true`) -> `5`
 * Non restituisce mai `NaN` e non forza mai `<= 0` a `1`.
 */
export function parseItalianDecimal(
  raw: unknown,
  opts?: { allowPercent?: boolean }
): ParsedDecimalResult {
  if (raw === null || raw === undefined) {
    return { valid: true, isEmpty: true, value: null };
  }

  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return { valid: false, isEmpty: false, value: null };
    }
    return { valid: true, isEmpty: false, value: raw };
  }

  let str = String(raw).trim();
  if (!str) {
    return { valid: true, isEmpty: true, value: null };
  }

  if (opts?.allowPercent && str.endsWith('%')) {
    str = str.slice(0, -1).trim();
    if (!str) {
      return { valid: false, isEmpty: false, value: null };
    }
  }

  // Rimuove spazi di separazione interni
  str = str.replace(/\s+/g, '');

  // Formato italiano esplicito con separatore migliaia '.' e decimale ',' (es. 1.250,5)
  if (/^[+-]?\d{1,3}(\.\d{3})+,\d+$/.test(str)) {
    const normalized = str.replace(/\./g, '').replace(',', '.');
    const num = Number(normalized);
    return Number.isFinite(num)
      ? { valid: true, isEmpty: false, value: num }
      : { valid: false, isEmpty: false, value: null };
  }

  // Formato US con separatore migliaia ',' e decimale '.' (es. 1,250.5)
  if (/^[+-]?\d{1,3}(,\d{3})+\.\d+$/.test(str)) {
    const normalized = str.replace(/,/g, '');
    const num = Number(normalized);
    return Number.isFinite(num)
      ? { valid: true, isEmpty: false, value: num }
      : { valid: false, isEmpty: false, value: null };
  }

  // Sostituisce la virgola decimale con il punto se non ci sono altri punti
  if (str.includes(',') && !str.includes('.')) {
    str = str.replace(',', '.');
  }

  if (!/^[+-]?\d+(\.\d+)?$/.test(str)) {
    return { valid: false, isEmpty: false, value: null };
  }

  const parsed = Number(str);
  if (!Number.isFinite(parsed)) {
    return { valid: false, isEmpty: false, value: null };
  }

  return { valid: true, isEmpty: false, value: parsed };
}

/**
 * Rimuove ricorsivamente tutte le proprietà `undefined` da oggetti e payload Firestore.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function getExcelFieldByAliases(row: Record<string, any>, aliases: string[]): unknown {
  if (!row || typeof row !== 'object') return undefined;
  const rowKeys = Object.keys(row);
  for (const alias of aliases) {
    if (row[alias] !== undefined && row[alias] !== '') return row[alias];
    const cleanAlias = alias.replace(/\*+$/, '').trim().toLowerCase();
    const matchedKey = rowKeys.find((k) => {
      const cleanKey = k.replace(/\*+$/, '').trim().toLowerCase();
      return cleanKey === cleanAlias || k.trim().toLowerCase() === alias.trim().toLowerCase();
    });
    if (matchedKey !== undefined && row[matchedKey] !== undefined) {
      return row[matchedKey];
    }
  }
  return undefined;
}

export interface ParsedArticleHeaderRow {
  rowNumber: number;
  articleCode: string;
  departmentRaw?: string;
  primaryCycleRaw?: string;
  primaryMinutesRaw?: unknown;
}

export interface ParsedArticleBomRow {
  rowNumber: number;
  articleCode: string;
  componentCode: string;
  quantityRaw: unknown;
  cutLengthRaw: unknown;
  scrapRaw: unknown;
  noteRaw?: string;
}

export interface ParsedUnifiedArticlesInput {
  articleRows: ParsedArticleHeaderRow[];
  bomRows: ParsedArticleBomRow[];
  detectedFormat: 'unified' | 'legacy_bom_flat' | 'legacy_settings' | 'empty';
}

function normalizeSheetKey(name: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-]+/g, '_');
}

const IGNORED_SHEET_KEYS = new Set([
  'legenda_valori_validi',
  'legenda',
  'valori_validi',
  'istruzioni',
  'tempi_fasi',
  'fasi',
  'tempi',
]);

const HEADER_SHEET_KEYS = new Set([
  'articoli',
  'articoli_cicli',
  'cicli_tempi',
  'template_cicli_e_tempi',
]);

const BOM_SHEET_KEYS = new Set([
  'distinta_base_bom',
  'distinta_base',
  'bom',
  'distinta',
]);

function rowHasAnyKey(row: Record<string, any>, candidates: string[]): boolean {
  const keys = Object.keys(row || {}).map((k) => k.replace(/\*+$/, '').trim().toLowerCase());
  return candidates.some((c) => keys.includes(c.toLowerCase()));
}

function extractHeaderRows(
  rows: Record<string, any>[],
  articleRowsOut: ParsedArticleHeaderRow[]
): void {
  rows.forEach((row, idx) => {
    const rawCode = getExcelFieldByAliases(row, ['Codice Articolo', 'Articolo Padre', 'Articolo', 'Codice']);
    const articleCode = String(rawCode ?? '').trim().toUpperCase();
    if (!articleCode) return;

    const rawDept = getExcelFieldByAliases(row, ['Reparto Predefinito', 'Reparto', 'Reparto Appartenenza']);
    const rawPrimaryCycle = getExcelFieldByAliases(row, ['Ciclo Predefinito', 'Ciclo Default']);
    const rawPrimaryMins = getExcelFieldByAliases(row, [
      'Tempo Totale Predefinito (min/pz)',
      'Tempo Previsto Ciclo Predefinito',
      'Tempo Totale Predefinito',
    ]);

    articleRowsOut.push({
      rowNumber: idx + 2,
      articleCode,
      departmentRaw: rawDept !== undefined && rawDept !== null ? String(rawDept).trim() : undefined,
      primaryCycleRaw:
        rawPrimaryCycle !== undefined && rawPrimaryCycle !== null ? String(rawPrimaryCycle).trim() : undefined,
      primaryMinutesRaw: rawPrimaryMins,
    });
  });
}

function extractBomRows(rows: Record<string, any>[], bomRowsOut: ParsedArticleBomRow[]): void {
  rows.forEach((row, idx) => {
    const rawArtCode = getExcelFieldByAliases(row, ['Codice Articolo', 'Articolo Padre', 'Articolo', 'Codice']);
    const rawComp = getExcelFieldByAliases(row, ['Componente', 'Codice Componente']);
    const rawQty = getExcelFieldByAliases(row, ['Q.tà per Pz', 'Quantità per Pz', 'Qta per Pz', 'Q.ta per Pz', 'Quantità']);
    const rawCut = getExcelFieldByAliases(row, ['L. Taglio (mm)', 'Lunghezza Taglio (mm)', 'L. Taglio', 'Lunghezza Taglio', 'Numero/Misura']);
    const rawScrap = getExcelFieldByAliases(row, ['Scarto (%)', 'Scarto %', 'Scarto', 'Scrap (%)', 'Scrap']);
    const rawNote = getExcelFieldByAliases(row, ['Note', 'Nota']);

    const articleCode = String(rawArtCode ?? '').trim().toUpperCase();
    // Zero troncamento sugli spazi interni nei codici componente
    const componentCode = String(rawComp ?? '').trim().toUpperCase();

    const hasAnyContent = Boolean(
      articleCode ||
      componentCode ||
      (rawQty !== undefined && rawQty !== null && String(rawQty).trim() !== '')
    );
    if (!hasAnyContent) return;

    bomRowsOut.push({
      rowNumber: idx + 2,
      articleCode,
      componentCode,
      quantityRaw: rawQty,
      cutLengthRaw: rawCut,
      scrapRaw: rawScrap,
      noteRaw: rawNote !== undefined && rawNote !== null ? String(rawNote).trim() : undefined,
    });
  });
}

/**
 * Esegue il parsing di una mappa `{ sheetName: rows[] }`, gestendo sia il workbook
 * snello a 2 fogli (`Articoli` + `Distinta_Base_BOM`, con alias `Articoli_Cicli`),
 * sia file a singolo foglio BOM Flat / Cicli-Tempi.
 */
export function parseUnifiedArticlesSheets(
  sheets: Record<string, Record<string, any>[]>
): ParsedUnifiedArticlesInput {
  const articleRows: ParsedArticleHeaderRow[] = [];
  const bomRows: ParsedArticleBomRow[] = [];

  const entries = Object.entries(sheets || {}).filter(
    ([name]) => !IGNORED_SHEET_KEYS.has(normalizeSheetKey(name))
  );
  if (entries.length === 0) {
    return { articleRows, bomRows, detectedFormat: 'empty' };
  }

  let matchedHeaderSheet = false;
  let matchedBomSheet = false;

  for (const [sheetName, rows] of entries) {
    const key = normalizeSheetKey(sheetName);
    if (!Array.isArray(rows) || rows.length === 0) continue;

    if (HEADER_SHEET_KEYS.has(key)) {
      matchedHeaderSheet = true;
      extractHeaderRows(rows, articleRows);
    } else if (BOM_SHEET_KEYS.has(key)) {
      matchedBomSheet = true;
      extractBomRows(rows, bomRows);
    }
  }

  if (matchedHeaderSheet) {
    return { articleRows, bomRows, detectedFormat: 'unified' };
  }

  if (matchedBomSheet) {
    return { articleRows, bomRows, detectedFormat: 'legacy_bom_flat' };
  }

  // Fallback singolo foglio con nome arbitrario (es. Sheet1 / Foglio1)
  for (const [, rows] of entries) {
    if (!Array.isArray(rows) || rows.length === 0) continue;
    const sampleRow = rows[0];
    if (rowHasAnyKey(sampleRow, ['Componente', 'Codice Componente'])) {
      extractBomRows(rows, bomRows);
      return { articleRows, bomRows, detectedFormat: 'legacy_bom_flat' };
    }
    if (
      rowHasAnyKey(sampleRow, [
        'Ciclo Predefinito',
        'Reparto Predefinito',
        'Tempo Previsto Ciclo Predefinito',
        'Tempo Totale Predefinito (min/pz)',
      ])
    ) {
      extractHeaderRows(rows, articleRows);
      return { articleRows, bomRows, detectedFormat: 'legacy_settings' };
    }
  }

  return { articleRows, bomRows, detectedFormat: 'empty' };
}

export function parseUnifiedArticlesWorkbook(workbook: XLSX.WorkBook): ParsedUnifiedArticlesInput {
  const sheets: Record<string, Record<string, any>[]> = {};
  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    if (ws) {
      sheets[sheetName] = XLSX.utils.sheet_to_json(ws, { raw: true, defval: '' });
    }
  }
  return parseUnifiedArticlesSheets(sheets);
}

export type UnifiedArticleSectionTag = 'BOM' | 'REPARTO' | 'CICLI_TEMPI';

export interface UnifiedArticleImportDraftBomRow {
  component: string;
  unit?: 'n' | 'mt' | 'kg';
  quantityRaw: unknown;
  cutLengthRaw?: unknown;
  scrapRaw?: unknown;
  note?: string;
}

export interface UnifiedArticleImportDraft {
  isNew: boolean;
  targetDocId: string;
  departmentRaw?: string;
  primaryCycleRaw?: string;
  primaryMinutesRaw?: unknown;
  existingDepartmentCode?: string | null;
  existingWorkCycleId?: string | null;
  existingExpectedMinutesDefault?: number;
  existingBom?: BillOfMaterialsItem[];
  bomRows: UnifiedArticleImportDraftBomRow[];
}

export interface ValidatedUnifiedArticleItem {
  targetDocId: string;
  code: string;
  isNew: boolean;
  sectionsTouched: UnifiedArticleSectionTag[];
  bomTouched: boolean;
  cycleOrDeptTouched: boolean;
  payload: Record<string, any>;
  warnings: string[];
  summary: {
    bomCount: number;
    departmentLabel?: string | null;
    primaryCycleName?: string | null;
    expectedMinutesDefault?: number;
  };
  draft?: UnifiedArticleImportDraft;
}

export interface InvalidUnifiedArticleItem {
  code: string;
  errors: string[];
  warnings: string[];
  draft?: UnifiedArticleImportDraft;
}

export interface UnifiedArticlesValidationReport {
  newArticles: ValidatedUnifiedArticleItem[];
  updatedArticles: ValidatedUnifiedArticleItem[];
  invalidArticles: InvalidUnifiedArticleItem[];
  detectedFormat: ParsedUnifiedArticlesInput['detectedFormat'];
}

export interface UnifiedArticlesCatalogs {
  existingArticles: Article[];
  rawMaterials: RawMaterial[];
  departments: Department[];
  workCycles: WorkCycle[];
  globalSettings: GlobalSettings | null;
}

/**
 * Valida l'importazione a 2 fogli (Dry-Run bloccante e non distruttiva) producendo payload pronti
 * per Firestore con preservazione selettiva, zero `undefined`, risoluzione del vero `doc.id`
 * e preservazione integrale dei `phaseTimes` esistenti.
 */
export function validateUnifiedArticlesImportData(
  parsed: ParsedUnifiedArticlesInput,
  catalogs: UnifiedArticlesCatalogs
): UnifiedArticlesValidationReport {
  const rawMaterialsByCode = new Map<string, RawMaterial>();
  for (const m of catalogs.rawMaterials || []) {
    if (m?.code) rawMaterialsByCode.set(m.code.trim().toUpperCase(), m);
  }

  const articlesByCode = new Map<string, Article>();
  for (const a of catalogs.existingArticles || []) {
    if (a?.code) articlesByCode.set(a.code.trim().toUpperCase(), a);
  }

  const departmentsByKey = new Map<string, string>();
  const validDeptLabelsSet = new Set<string>();
  for (const d of catalogs.departments || []) {
    const canonical = normalizeDepartmentCode(d.code || d.id || d.name, catalogs.departments);
    if (!canonical) continue;
    validDeptLabelsSet.add(canonical);
    if (d.id) departmentsByKey.set(d.id.trim().toUpperCase(), canonical);
    if (d.code) departmentsByKey.set(d.code.trim().toUpperCase(), canonical);
    if (d.name) departmentsByKey.set(d.name.trim().toUpperCase(), canonical);
    departmentsByKey.set(canonical.toUpperCase(), canonical);
  }
  const validDeptHint = Array.from(validDeptLabelsSet).slice(0, 12).join(', ') || 'nessuno';

  const cyclesByKey = new Map<string, WorkCycle>();
  const cyclesById = new Map<string, WorkCycle>();
  const validCycleNamesSet = new Set<string>(['MANUALE']);
  for (const c of catalogs.workCycles || []) {
    if (c.id) {
      cyclesById.set(c.id, c);
      cyclesByKey.set(c.id.trim().toUpperCase(), c);
    }
    if (c.name) {
      cyclesByKey.set(c.name.trim().toUpperCase(), c);
      validCycleNamesSet.add(c.name.trim());
    }
  }
  const validCycleHint = Array.from(validCycleNamesSet).slice(0, 12).join(', ');

  const headerByArticle = new Map<string, ParsedArticleHeaderRow[]>();
  for (const hr of parsed.articleRows) {
    const list = headerByArticle.get(hr.articleCode) || [];
    list.push(hr);
    headerByArticle.set(hr.articleCode, list);
  }

  const bomByArticle = new Map<string, ParsedArticleBomRow[]>();
  for (const br of parsed.bomRows) {
    const key = br.articleCode || '__MISSING_CODE__';
    const list = bomByArticle.get(key) || [];
    list.push(br);
    bomByArticle.set(key, list);
  }

  const allArticleCodes = new Set<string>([
    ...headerByArticle.keys(),
    ...bomByArticle.keys(),
  ]);

  const newArticles: ValidatedUnifiedArticleItem[] = [];
  const updatedArticles: ValidatedUnifiedArticleItem[] = [];
  const invalidArticles: InvalidUnifiedArticleItem[] = [];

  for (const cleanCode of allArticleCodes) {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!cleanCode || cleanCode === '__MISSING_CODE__' || cleanCode.length < 3) {
      const sampleRows = (bomByArticle.get(cleanCode) || []).map((r) => `BOM riga ${r.rowNumber}`);
      invalidArticles.push({
        code: cleanCode === '__MISSING_CODE__' ? 'CODICE MANCANTE' : cleanCode,
        errors: [
          `Codice articolo mancante o inferiore a 3 caratteri (${sampleRows.join(', ') || 'riga non identificata'}).`,
        ],
        warnings: [],
      });
      continue;
    }

    const existing = articlesByCode.get(cleanCode);
    const isNew = !existing;
    const targetDocId = existing?.id || cleanCode;

    const headers = headerByArticle.get(cleanCode) || [];
    const bomRows = bomByArticle.get(cleanCode) || [];

    if (headers.length > 1) {
      errors.push(
        `Foglio Articoli: il codice ${cleanCode} è presente ${headers.length} volte (righe ${headers.map((h) => h.rowNumber).join(', ')}).`
      );
    }

    const header = headers[0];
    const payload: Record<string, any> = {
      id: targetDocId,
      code: cleanCode,
    };
    const sectionsTouched = new Set<UnifiedArticleSectionTag>();
    let bomTouched = false;
    let cycleOrDeptTouched = false;

    let resolvedPrimaryCycleId: string | undefined;
    let resolvedPrimaryCycleObj: WorkCycle | null = null;
    let resolvedDeptLabel: string | null | undefined;
    let resolvedExpectedDefault: number | undefined;

    // 1. Validazione foglio Articoli (solo 4 colonne: Codice, Reparto, Ciclo, Tempo Totale Predefinito)
    if (header) {
      const deptStr = (header.departmentRaw || '').trim();
      if (deptStr) {
        const upDept = deptStr.toUpperCase();
        if (upDept === 'NESSUNO' || upDept === '-' || upDept === 'NONE') {
          payload.defaultDepartmentId = null;
          payload.defaultDepartmentCode = null;
          payload.department = '';
          resolvedDeptLabel = null;
          sectionsTouched.add('REPARTO');
          cycleOrDeptTouched = true;
        } else {
          const matchedDept = departmentsByKey.get(upDept);
          if (!matchedDept) {
            errors.push(
              `Articoli riga ${header.rowNumber}: Reparto "${deptStr}" non trovato. Valori configurati: ${validDeptHint}.`
            );
          } else {
            payload.defaultDepartmentId = matchedDept;
            payload.defaultDepartmentCode = matchedDept;
            payload.department = matchedDept;
            resolvedDeptLabel = matchedDept;
            sectionsTouched.add('REPARTO');
            cycleOrDeptTouched = true;
          }
        }
      }

      const primCycleStr = (header.primaryCycleRaw || '').trim();
      if (primCycleStr) {
        const upCycle = primCycleStr.toUpperCase();
        if (upCycle === 'MANUALE' || upCycle === 'MANUAL' || upCycle === 'NESSUN CICLO') {
          resolvedPrimaryCycleId = 'manual';
          payload.workCycleId = 'manual';
          sectionsTouched.add('CICLI_TEMPI');
          cycleOrDeptTouched = true;
        } else {
          const cycleObj = cyclesByKey.get(upCycle);
          if (!cycleObj) {
            errors.push(
              `Articoli riga ${header.rowNumber}: Ciclo Predefinito "${primCycleStr}" non trovato. Valori configurati: ${validCycleHint}.`
            );
          } else {
            resolvedPrimaryCycleId = cycleObj.id;
            resolvedPrimaryCycleObj = cycleObj;
            payload.workCycleId = cycleObj.id;
            sectionsTouched.add('CICLI_TEMPI');
            cycleOrDeptTouched = true;
          }
        }
      }

      const primMinsParsed = parseItalianDecimal(header.primaryMinutesRaw);
      if (!primMinsParsed.isEmpty) {
        if (!primMinsParsed.valid || primMinsParsed.value === null || primMinsParsed.value < 0) {
          errors.push(`Articoli riga ${header.rowNumber}: Tempo Totale Predefinito (min/pz) non valido o negativo.`);
        } else {
          resolvedExpectedDefault = Math.round(primMinsParsed.value * 1000) / 1000;
          payload.expectedMinutesDefault = resolvedExpectedDefault;
          sectionsTouched.add('CICLI_TEMPI');
          cycleOrDeptTouched = true;
        }
      }
    }

    // 2. Validazione Distinta_Base_BOM
    const normalizedBom: BillOfMaterialsItem[] = [];
    if (bomRows.length > 0) {
      bomTouched = true;
      sectionsTouched.add('BOM');

      for (const brow of bomRows) {
        const comp = brow.componentCode;
        if (!comp) {
          errors.push(`Distinta_Base_BOM riga ${brow.rowNumber}: Codice Componente obbligatorio.`);
          continue;
        }
        const mat = rawMaterialsByCode.get(comp);
        if (!mat) {
          errors.push(`Distinta_Base_BOM riga ${brow.rowNumber}: Componente "${comp}" non presente in Materie Prime.`);
          continue;
        }

        const qtyParsed = parseItalianDecimal(brow.quantityRaw);
        if (qtyParsed.isEmpty || !qtyParsed.valid || qtyParsed.value === null || qtyParsed.value <= 0) {
          errors.push(`Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): Q.tà per Pz deve essere un numero maggiore di 0.`);
          continue;
        }

        const typeConfig = findMaterialTypeConfig(mat.type, catalogs.globalSettings);
        const requiresCut = doesMaterialRequireCutLength(mat, typeConfig, mat.unitOfMeasure);
        const enableScrap = typeConfig?.enableScrap === true;

        // L. Taglio (mm): bloccante se requiresCutLength === true e unitOfMeasure !== 'n'
        let validCutLength: number | null = null;

        if (requiresCut && isAmbiguousDotThousandsString(brow.cutLengthRaw)) {
          errors.push(
            `Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): L. Taglio (mm) "${String(brow.cutLengthRaw).trim()}" in formato ambiguo. Usa un numero pulito senza separatore migliaia (es. 1500 oppure 100,5).`
          );
          continue;
        }

        const cutDec = parseItalianDecimal(brow.cutLengthRaw);

        if (!requiresCut) {
          if (!cutDec.isEmpty) {
            warnings.push(
              `Riga BOM ${brow.rowNumber} (${comp}): L. Taglio (mm) ignorata e impostata a null perché la tipologia ${mat.type} non prevede taglio.`
            );
          }
          validCutLength = null;
        } else {
          if (cutDec.isEmpty) {
            if (mat.unitOfMeasure !== 'n') {
              errors.push(
                `Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): L. Taglio (mm) obbligatoria e > 0 per materiale di tipo ${mat.type} (${mat.unitOfMeasure.toUpperCase()}).`
              );
              continue;
            }
            validCutLength = null;
          } else if (cutDec.valid && cutDec.value !== null) {
            if (cutDec.value <= 0) {
              errors.push(
                `Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): L. Taglio (mm) deve essere maggiore di 0.`
              );
              continue;
            }
            validCutLength = cutDec.value;
          } else {
            const strictCut = parseStrictCutLengthMm(brow.cutLengthRaw);
            if (strictCut.error) {
              errors.push(`Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): ${strictCut.error}`);
              continue;
            }
            if (strictCut.lengthMm !== undefined && strictCut.lengthMm > 0) {
              validCutLength = strictCut.lengthMm;
            } else {
              errors.push(
                `Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): L. Taglio (mm) non valido ("${String(brow.cutLengthRaw).trim()}").`
              );
              continue;
            }
          }

          if (validCutLength !== null) {
            if (validCutLength > CUT_LENGTH_MAX_THRESHOLD_MM) {
              errors.push(
                `Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): Valore fuori scala (> 15 m): verifica se hai inserito millimetri corretti (${validCutLength} mm).`
              );
              continue;
            }
            if (validCutLength > CUT_LENGTH_WARNING_THRESHOLD_MM) {
              const metersStr = (validCutLength / 1000).toFixed(2).replace('.', ',');
              warnings.push(
                `Riga BOM ${brow.rowNumber} (${comp}): L. Taglio (mm) elevata (${validCutLength} mm = ${metersStr} metri) — verifica misura.`
              );
            }
          }
        }

        // Scarto (%): consentito >= 0 se enableScrap === true, altrimenti normalizzato a null con avviso
        let validScrap: number | null = null;
        const scrapParsed = parseItalianDecimal(brow.scrapRaw, { allowPercent: true });
        if (!scrapParsed.isEmpty) {
          if (!scrapParsed.valid || scrapParsed.value === null || scrapParsed.value < 0) {
            errors.push(`Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): Scarto (%) non valido o negativo.`);
            continue;
          }
          if (enableScrap) {
            validScrap = scrapParsed.value > 0 ? scrapParsed.value : null;
          } else {
            validScrap = null;
            warnings.push(
              `Riga BOM ${brow.rowNumber} (${comp}): Scarto (${scrapParsed.value}%) normalizzato a null perché la tipologia ${mat.type} ha lo scarto disabilitato.`
            );
          }
        }

        const cleanNote = (brow.noteRaw || '').trim();
        const bomItem: BillOfMaterialsItem = {
          component: comp,
          unit: (mat.unitOfMeasure as 'n' | 'mt' | 'kg') || 'n',
          quantity: qtyParsed.value,
          lunghezzaTaglioMm: validCutLength as unknown as number | undefined,
          scrapPercentage: validScrap,
          ...(cleanNote ? { note: cleanNote } : {}),
        };

        normalizedBom.push(bomItem);
      }

      payload.billOfMaterials = normalizedBom;
    } else if (isNew) {
      warnings.push('Nuovo articolo senza righe Distinta Base (BOM): verrà creato con BOM vuota.');
      payload.billOfMaterials = [];
    }

    // 3. Preservazione phaseTimes esistenti vs inizializzazione pulita per i nuovi articoli
    if (isNew) {
      const initialPhaseTimes: Record<string, ArticlePhaseTime> = {};
      if (resolvedPrimaryCycleObj && Array.isArray(resolvedPrimaryCycleObj.phaseTemplateIds)) {
        for (const pid of resolvedPrimaryCycleObj.phaseTemplateIds) {
          initialPhaseTimes[pid] = {
            expectedMinutesPerPiece: 0,
            detectedMinutesPerPiece: 0,
            enabled: true,
          };
        }
      }
      payload.phaseTimes = initialPhaseTimes;
    }

    if (errors.length > 0) {
      const existingDept = existing
        ? normalizeDepartmentCode(
          existing.defaultDepartmentId ?? existing.defaultDepartmentCode ?? existing.department,
          catalogs.departments
        ) || null
        : undefined;
      invalidArticles.push({
        code: cleanCode,
        errors,
        warnings,
        draft: {
          isNew,
          targetDocId,
          departmentRaw: header?.departmentRaw,
          primaryCycleRaw: header?.primaryCycleRaw,
          primaryMinutesRaw: header?.primaryMinutesRaw,
          existingDepartmentCode: existingDept,
          existingWorkCycleId: existing?.workCycleId ?? null,
          existingExpectedMinutesDefault: existing?.expectedMinutesDefault,
          existingBom: existing?.billOfMaterials || [],
          bomRows: bomRows.map((br) => {
            const matchedMat = rawMaterialsByCode.get((br.componentCode || '').trim().toUpperCase());
            return {
              component: br.componentCode || '',
              unit: (matchedMat?.unitOfMeasure as 'n' | 'mt' | 'kg') || 'n',
              quantityRaw: br.quantityRaw,
              cutLengthRaw: br.cutLengthRaw,
              scrapRaw: br.scrapRaw,
              note: br.noteRaw || '',
            };
          }),
        },
      });
      continue;
    }

    const sanitizedPayload = stripUndefinedDeep(payload);
    const effectivePrimaryCycleObj =
      resolvedPrimaryCycleObj ??
      (existing?.workCycleId && existing.workCycleId !== 'manual' ? cyclesById.get(existing.workCycleId) ?? null : null);

    const existingDeptForValid = existing
      ? normalizeDepartmentCode(
        existing.defaultDepartmentId ?? existing.defaultDepartmentCode ?? existing.department,
        catalogs.departments
      ) || null
      : undefined;

    const item: ValidatedUnifiedArticleItem = {
      targetDocId,
      code: cleanCode,
      isNew,
      sectionsTouched: Array.from(sectionsTouched),
      bomTouched,
      cycleOrDeptTouched,
      payload: sanitizedPayload,
      warnings,
      summary: {
        bomCount: bomTouched ? normalizedBom.length : (existing?.billOfMaterials?.length || 0),
        departmentLabel: resolvedDeptLabel,
        primaryCycleName:
          resolvedPrimaryCycleObj?.name ||
          (resolvedPrimaryCycleId === 'manual' ? 'Manuale' : effectivePrimaryCycleObj?.name),
        expectedMinutesDefault: resolvedExpectedDefault ?? existing?.expectedMinutesDefault,
      },
      draft: {
        isNew,
        targetDocId,
        departmentRaw: header?.departmentRaw,
        primaryCycleRaw: header?.primaryCycleRaw,
        primaryMinutesRaw: header?.primaryMinutesRaw,
        existingDepartmentCode: existingDeptForValid,
        existingWorkCycleId: existing?.workCycleId ?? null,
        existingExpectedMinutesDefault: existing?.expectedMinutesDefault,
        existingBom: existing?.billOfMaterials || [],
        bomRows: bomTouched
          ? normalizedBom.map((b) => ({
            component: b.component,
            unit: b.unit,
            quantityRaw: b.quantity,
            cutLengthRaw: b.lunghezzaTaglioMm ?? '',
            scrapRaw: b.scrapPercentage ?? '',
            note: b.note || '',
          }))
          : (existing?.billOfMaterials || []).map((b) => ({
            component: b.component,
            unit: b.unit,
            quantityRaw: b.quantity,
            cutLengthRaw: b.lunghezzaTaglioMm ?? '',
            scrapRaw: b.scrapPercentage ?? '',
            note: b.note || '',
          })),
      },
    };

    if (isNew) {
      newArticles.push(item);
    } else {
      updatedArticles.push(item);
    }
  }

  return {
    newArticles,
    updatedArticles,
    invalidArticles,
    detectedFormat: parsed.detectedFormat,
  };
}

/**
 * Genera il Workbook Excel (.xlsx) compatto a esattamente 2 fogli essenziali
 * (`Articoli` e `Distinta_Base_BOM`) con larghezze colonna preimpostate.
 */
export function buildUnifiedArticlesTemplateWorkbook(catalogs: {
  departments: Department[];
  workCycles: WorkCycle[];
}): XLSX.WorkBook {
  const sampleDept = catalogs.departments[0]?.code || catalogs.departments[0]?.name || '';
  const samplePrimaryCycle = catalogs.workCycles[0]?.name || 'MANUALE';

  const sheet1Rows = [
    {
      'Codice Articolo*': 'ESEMPIO-ART-01',
      'Reparto Predefinito': sampleDept,
      'Ciclo Predefinito': samplePrimaryCycle,
      'Tempo Totale Predefinito (min/pz)': '4,5',
    },
  ];

  const sheet2Rows = [
    {
      'Codice Articolo*': 'ESEMPIO-ART-01',
      'Componente*': 'CODICE-BARRA-01',
      'Q.tà per Pz*': 1,
      'L. Taglio (mm)': 250,
      'Scarto (%)': '3,5',
      'Note': 'Taglio a misura (sostituire con codici reali)',
    },
    {
      'Codice Articolo*': 'ESEMPIO-ART-01',
      'Componente*': 'CODICE-COMP-02',
      'Q.tà per Pz*': 2,
      'L. Taglio (mm)': '',
      'Scarto (%)': '',
      'Note': '',
    },
  ];

  const wsArticoli = XLSX.utils.json_to_sheet(sheet1Rows);
  wsArticoli['!cols'] = [
    { wch: 24 },
    { wch: 26 },
    { wch: 28 },
    { wch: 34 },
  ];

  const wsBom = XLSX.utils.json_to_sheet(sheet2Rows);
  wsBom['!cols'] = [
    { wch: 24 },
    { wch: 28 },
    { wch: 24 },
    { wch: 24 },
    { wch: 24 },
    { wch: 34 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsArticoli, 'Articoli');
  XLSX.utils.book_append_sheet(wb, wsBom, 'Distinta_Base_BOM');
  return wb;
}
