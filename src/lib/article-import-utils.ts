import * as XLSX from 'xlsx';
import type {
  Article,
  ArticlePhaseTime,
  BillOfMaterialsItem,
  Department,
  RawMaterial,
  WorkCycle,
  WorkPhaseTemplate,
} from '@/types';
import { findMaterialTypeConfig, type GlobalSettings } from './settings-types';
import { normalizeDepartmentCode } from './department-utils';
import { parseStrictCutLengthMm } from './bom-import-utils';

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
  secondaryCycleRaw?: string;
  secondaryMinutesRaw?: unknown;
  technicalNotesRaw?: string;
  packagingTypeRaw?: string;
  unitWeightKgRaw?: unknown;
  packagingTareWeightKgRaw?: unknown;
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

export interface ParsedArticlePhaseRow {
  rowNumber: number;
  articleCode: string;
  cycleTypeRaw?: string;
  phaseNameRaw: string;
  minutesRaw: unknown;
  activeRaw?: unknown;
}

export interface ParsedUnifiedArticlesInput {
  articleRows: ParsedArticleHeaderRow[];
  bomRows: ParsedArticleBomRow[];
  phaseRows: ParsedArticlePhaseRow[];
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
]);

const HEADER_SHEET_KEYS = new Set([
  'articoli_cicli',
  'articoli',
  'cicli_tempi',
  'template_cicli_e_tempi',
]);

const BOM_SHEET_KEYS = new Set([
  'distinta_base_bom',
  'distinta_base',
  'bom',
  'distinta',
]);

const PHASE_SHEET_KEYS = new Set([
  'tempi_fasi',
  'fasi',
  'tempi',
]);

function rowHasAnyKey(row: Record<string, any>, candidates: string[]): boolean {
  const keys = Object.keys(row || {}).map((k) => k.replace(/\*+$/, '').trim().toLowerCase());
  return candidates.some((c) => keys.includes(c.toLowerCase()));
}

function extractHeaderAndLegacyPhases(
  rows: Record<string, any>[],
  articleRowsOut: ParsedArticleHeaderRow[],
  phaseRowsOut: ParsedArticlePhaseRow[]
): void {
  rows.forEach((row, idx) => {
    const rawCode = getExcelFieldByAliases(row, ['Codice Articolo', 'Articolo Padre', 'Articolo', 'Codice']);
    const articleCode = String(rawCode ?? '').trim().toUpperCase();
    if (!articleCode) return;

    const rowNumber = idx + 2;
    const rawDept = getExcelFieldByAliases(row, ['Reparto Predefinito', 'Reparto', 'Reparto Appartenenza']);
    const rawPrimaryCycle = getExcelFieldByAliases(row, ['Ciclo Predefinito', 'Ciclo Default']);
    const rawPrimaryMins = getExcelFieldByAliases(row, [
      'Tempo Totale Predefinito (min/pz)',
      'Tempo Previsto Ciclo Predefinito',
      'Tempo Totale Predefinito',
    ]);
    const rawSecondaryCycle = getExcelFieldByAliases(row, ['Ciclo Secondario']);
    const rawSecondaryMins = getExcelFieldByAliases(row, [
      'Tempo Totale Secondario (min/pz)',
      'Tempo Previsto Ciclo Secondario',
      'Tempo Totale Secondario',
    ]);
    const rawNotes = getExcelFieldByAliases(row, ['Note Tecniche', 'Note Articolo']);
    const rawPack = getExcelFieldByAliases(row, ['Tipo Imballo', 'Imballo']);
    const rawUnitWeight = getExcelFieldByAliases(row, ['Peso Unitario (kg)', 'Peso Unitario']);
    const rawTareWeight = getExcelFieldByAliases(row, ['Tara Imballo (kg)', 'Tara Imballo']);

    articleRowsOut.push({
      rowNumber,
      articleCode,
      departmentRaw: rawDept !== undefined && rawDept !== null ? String(rawDept).trim() : undefined,
      primaryCycleRaw:
        rawPrimaryCycle !== undefined && rawPrimaryCycle !== null ? String(rawPrimaryCycle).trim() : undefined,
      primaryMinutesRaw: rawPrimaryMins,
      secondaryCycleRaw:
        rawSecondaryCycle !== undefined && rawSecondaryCycle !== null ? String(rawSecondaryCycle).trim() : undefined,
      secondaryMinutesRaw: rawSecondaryMins,
      technicalNotesRaw:
        rawNotes !== undefined && rawNotes !== null ? String(rawNotes).trim() : undefined,
      packagingTypeRaw: rawPack !== undefined && rawPack !== null ? String(rawPack).trim() : undefined,
      unitWeightKgRaw: rawUnitWeight,
      packagingTareWeightKgRaw: rawTareWeight,
    });

    // Supporto opzionale per colonne legacy "TEMPO FASE: <NOME>"
    for (const key of Object.keys(row)) {
      const up = key.toUpperCase().trim();
      if (up.startsWith('TEMPO FASE:')) {
        const phaseNameRaw = key.slice(key.indexOf(':') + 1).trim();
        const val = row[key];
        if (phaseNameRaw && val !== undefined && val !== null && String(val).trim() !== '') {
          phaseRowsOut.push({
            rowNumber,
            articleCode,
            cycleTypeRaw: 'PREDEFINITO',
            phaseNameRaw,
            minutesRaw: val,
            activeRaw: 'SI',
          });
        }
      }
    }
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
    // Zero troncamento sugli spazi nei codici componente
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

function extractPhaseRows(rows: Record<string, any>[], phaseRowsOut: ParsedArticlePhaseRow[]): void {
  rows.forEach((row, idx) => {
    const rawCode = getExcelFieldByAliases(row, ['Codice Articolo', 'Articolo Padre', 'Articolo', 'Codice']);
    const rawCycleType = getExcelFieldByAliases(row, ['Tipo Ciclo', 'Ciclo Tipo']);
    const rawPhase = getExcelFieldByAliases(row, ['Fase', 'Nome Fase']);
    const rawMinutes = getExcelFieldByAliases(row, ['Tempo Target (min/pz)', 'Tempo Target', 'Tempo (min/pz)', 'Minuti']);
    const rawActive = getExcelFieldByAliases(row, ['Attiva', 'Abilitata']);

    const articleCode = String(rawCode ?? '').trim().toUpperCase();
    const phaseNameRaw = String(rawPhase ?? '').trim();
    if (!articleCode && !phaseNameRaw) return;

    phaseRowsOut.push({
      rowNumber: idx + 2,
      articleCode,
      cycleTypeRaw: rawCycleType !== undefined && rawCycleType !== null ? String(rawCycleType).trim() : undefined,
      phaseNameRaw,
      minutesRaw: rawMinutes,
      activeRaw: rawActive,
    });
  });
}

/**
 * Esegue il parsing di una mappa `{ sheetName: rows[] }`, gestendo sia il workbook
 * unificato multi-foglio (Articoli_Cicli + Distinta_Base_BOM + Tempi_Fasi), sia
 * i file retrocompatibili a singolo foglio BOM Flat o Cicli/Tempi.
 */
export function parseUnifiedArticlesSheets(
  sheets: Record<string, Record<string, any>[]>
): ParsedUnifiedArticlesInput {
  const articleRows: ParsedArticleHeaderRow[] = [];
  const bomRows: ParsedArticleBomRow[] = [];
  const phaseRows: ParsedArticlePhaseRow[] = [];

  const entries = Object.entries(sheets || {}).filter(([name]) => !IGNORED_SHEET_KEYS.has(normalizeSheetKey(name)));
  if (entries.length === 0) {
    return { articleRows, bomRows, phaseRows, detectedFormat: 'empty' };
  }

  let matchedNamedSheet = false;

  for (const [sheetName, rows] of entries) {
    const key = normalizeSheetKey(sheetName);
    if (!Array.isArray(rows) || rows.length === 0) continue;

    if (HEADER_SHEET_KEYS.has(key)) {
      matchedNamedSheet = true;
      extractHeaderAndLegacyPhases(rows, articleRows, phaseRows);
    } else if (BOM_SHEET_KEYS.has(key)) {
      matchedNamedSheet = true;
      extractBomRows(rows, bomRows);
    } else if (PHASE_SHEET_KEYS.has(key)) {
      matchedNamedSheet = true;
      extractPhaseRows(rows, phaseRows);
    }
  }

  if (matchedNamedSheet) {
    return { articleRows, bomRows, phaseRows, detectedFormat: 'unified' };
  }

  // Retrocompatibilità singolo foglio (es. file generato da "Esporta BOM Flat" con foglio "Sheet")
  for (const [, rows] of entries) {
    if (!Array.isArray(rows) || rows.length === 0) continue;
    const sampleRow = rows[0];
    if (rowHasAnyKey(sampleRow, ['Componente', 'Codice Componente'])) {
      extractBomRows(rows, bomRows);
      return { articleRows, bomRows, phaseRows, detectedFormat: 'legacy_bom_flat' };
    }
    if (
      rowHasAnyKey(sampleRow, [
        'Ciclo Predefinito',
        'Reparto Predefinito',
        'Tempo Previsto Ciclo Predefinito',
        'Tempo Totale Predefinito (min/pz)',
      ])
    ) {
      extractHeaderAndLegacyPhases(rows, articleRows, phaseRows);
      return { articleRows, bomRows, phaseRows, detectedFormat: 'legacy_settings' };
    }
  }

  return { articleRows, bomRows, phaseRows, detectedFormat: 'empty' };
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

export type UnifiedArticleSectionTag = 'BOM' | 'REPARTO' | 'CICLI_TEMPI' | 'IMBALLO_NOTE';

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
    secondaryCycleName?: string | null;
    expectedMinutesDefault?: number;
    expectedMinutesSecondary?: number;
    phasesConfiguredCount: number;
  };
}

export interface InvalidUnifiedArticleItem {
  code: string;
  errors: string[];
  warnings: string[];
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
  phaseTemplates: WorkPhaseTemplate[];
  globalSettings: GlobalSettings | null;
}

function parseActiveFlag(raw: unknown): { valid: boolean; value: boolean } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { valid: true, value: true };
  }
  if (typeof raw === 'boolean') return { valid: true, value: raw };
  const s = String(raw).trim().toUpperCase();
  if (['SI', 'SÌ', 'S', 'YES', 'Y', 'TRUE', '1'].includes(s)) return { valid: true, value: true };
  if (['NO', 'N', 'FALSE', '0'].includes(s)) return { valid: true, value: false };
  return { valid: false, value: true };
}

function buildCyclePhaseTimesMap(params: {
  existingMap?: Record<string, ArticlePhaseTime>;
  assignedCycle?: WorkCycle | null;
  explicitManual?: boolean;
  overrides: Array<{ phaseId: string; minutes: number | null; active: boolean }>;
}): Record<string, ArticlePhaseTime> {
  const { existingMap, assignedCycle, explicitManual, overrides } = params;
  const result: Record<string, ArticlePhaseTime> = {};

  if (existingMap) {
    for (const [pid, pdata] of Object.entries(existingMap)) {
      if (pdata) {
        result[pid] = {
          expectedMinutesPerPiece: Number(pdata.expectedMinutesPerPiece) || 0,
          detectedMinutesPerPiece: Number(pdata.detectedMinutesPerPiece) || 0,
          enabled: pdata.enabled !== false,
        };
      }
    }
  }

  if (assignedCycle && Array.isArray(assignedCycle.phaseTemplateIds)) {
    const cyclePhaseSet = new Set(assignedCycle.phaseTemplateIds);
    for (const pid of Object.keys(result)) {
      if (!cyclePhaseSet.has(pid)) {
        result[pid] = { ...result[pid], enabled: false };
      }
    }
    for (const pid of assignedCycle.phaseTemplateIds) {
      const prev = result[pid];
      result[pid] = {
        expectedMinutesPerPiece: prev?.expectedMinutesPerPiece ?? 0,
        detectedMinutesPerPiece: prev?.detectedMinutesPerPiece ?? 0,
        enabled: true,
      };
    }
  } else if (explicitManual) {
    // Nel ciclo manuale mantieni gli abilitati esistenti o gli override espliciti
  }

  for (const ov of overrides) {
    const prev = result[ov.phaseId];
    result[ov.phaseId] = {
      expectedMinutesPerPiece:
        ov.minutes !== null ? ov.minutes : (prev?.expectedMinutesPerPiece ?? 0),
      detectedMinutesPerPiece: prev?.detectedMinutesPerPiece ?? 0,
      enabled: ov.active,
    };
  }

  return result;
}

function sumEnabledPhaseMinutes(
  phaseTimes: Record<string, ArticlePhaseTime>,
  allowedPhaseIds: Set<string> | null
): number {
  let sum = 0;
  let hasPositive = false;
  for (const [pid, data] of Object.entries(phaseTimes)) {
    if (!data || data.enabled === false) continue;
    if (allowedPhaseIds && !allowedPhaseIds.has(pid)) continue;
    const mins = Number(data.expectedMinutesPerPiece) || 0;
    if (mins > 0) hasPositive = true;
    sum += mins;
  }
  return hasPositive ? Math.round(sum * 1000) / 1000 : 0;
}

/**
 * Valida l'importazione unificata (Dry-Run bloccante e non distruttiva) producendo payload pronti
 * per Firestore con preservazione selettiva, zero undefined e risoluzione del vero `doc.id`.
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
  for (const d of catalogs.departments || []) {
    const canonical = normalizeDepartmentCode(d.code || d.id || d.name, catalogs.departments);
    if (!canonical) continue;
    if (d.id) departmentsByKey.set(d.id.trim().toUpperCase(), canonical);
    if (d.code) departmentsByKey.set(d.code.trim().toUpperCase(), canonical);
    if (d.name) departmentsByKey.set(d.name.trim().toUpperCase(), canonical);
    departmentsByKey.set(canonical.toUpperCase(), canonical);
  }

  const cyclesByKey = new Map<string, WorkCycle>();
  const cyclesById = new Map<string, WorkCycle>();
  for (const c of catalogs.workCycles || []) {
    if (c.id) {
      cyclesById.set(c.id, c);
      cyclesByKey.set(c.id.trim().toUpperCase(), c);
    }
    if (c.name) {
      cyclesByKey.set(c.name.trim().toUpperCase(), c);
    }
  }

  const phasesByKey = new Map<string, WorkPhaseTemplate>();
  for (const p of catalogs.phaseTemplates || []) {
    if (p.id) phasesByKey.set(p.id.trim().toUpperCase(), p);
    if (p.name) phasesByKey.set(p.name.trim().toUpperCase(), p);
  }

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

  const phasesByArticle = new Map<string, ParsedArticlePhaseRow[]>();
  for (const pr of parsed.phaseRows) {
    const key = pr.articleCode || '__MISSING_CODE__';
    const list = phasesByArticle.get(key) || [];
    list.push(pr);
    phasesByArticle.set(key, list);
  }

  const allArticleCodes = new Set<string>([
    ...headerByArticle.keys(),
    ...bomByArticle.keys(),
    ...phasesByArticle.keys(),
  ]);

  const newArticles: ValidatedUnifiedArticleItem[] = [];
  const updatedArticles: ValidatedUnifiedArticleItem[] = [];
  const invalidArticles: InvalidUnifiedArticleItem[] = [];

  for (const cleanCode of allArticleCodes) {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!cleanCode || cleanCode === '__MISSING_CODE__' || cleanCode.length < 3) {
      const sampleRows = [
        ...(bomByArticle.get(cleanCode) || []).map((r) => `BOM riga ${r.rowNumber}`),
        ...(phasesByArticle.get(cleanCode) || []).map((r) => `Tempi_Fasi riga ${r.rowNumber}`),
      ];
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
    const phaseRows = phasesByArticle.get(cleanCode) || [];

    if (headers.length > 1) {
      errors.push(
        `Foglio Articoli_Cicli: il codice ${cleanCode} è presente ${headers.length} volte (righe ${headers.map((h) => h.rowNumber).join(', ')}).`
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
    let resolvedSecondaryCycleId: string | undefined;
    let resolvedPrimaryCycleObj: WorkCycle | null = null;
    let resolvedSecondaryCycleObj: WorkCycle | null = null;
    let resolvedDeptLabel: string | null | undefined;
    let explicitTotalDefault: number | undefined;
    let explicitTotalSecondary: number | undefined;

    // 1. Validazione Articoli_Cicli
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
            errors.push(`Articoli_Cicli riga ${header.rowNumber}: Reparto "${deptStr}" non trovato.`);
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
            errors.push(`Articoli_Cicli riga ${header.rowNumber}: Ciclo Predefinito "${primCycleStr}" non trovato.`);
          } else {
            resolvedPrimaryCycleId = cycleObj.id;
            resolvedPrimaryCycleObj = cycleObj;
            payload.workCycleId = cycleObj.id;
            sectionsTouched.add('CICLI_TEMPI');
            cycleOrDeptTouched = true;
          }
        }
      }

      const secCycleStr = (header.secondaryCycleRaw || '').trim();
      if (secCycleStr) {
        const upSec = secCycleStr.toUpperCase();
        if (upSec === 'MANUALE' || upSec === 'MANUAL' || upSec === 'NESSUN CICLO') {
          resolvedSecondaryCycleId = 'manual';
          payload.secondaryWorkCycleId = 'manual';
          sectionsTouched.add('CICLI_TEMPI');
          cycleOrDeptTouched = true;
        } else {
          const secCycleObj = cyclesByKey.get(upSec);
          if (!secCycleObj) {
            errors.push(`Articoli_Cicli riga ${header.rowNumber}: Ciclo Secondario "${secCycleStr}" non trovato.`);
          } else {
            resolvedSecondaryCycleId = secCycleObj.id;
            resolvedSecondaryCycleObj = secCycleObj;
            payload.secondaryWorkCycleId = secCycleObj.id;
            sectionsTouched.add('CICLI_TEMPI');
            cycleOrDeptTouched = true;
          }
        }
      }

      const primMinsParsed = parseItalianDecimal(header.primaryMinutesRaw);
      if (!primMinsParsed.isEmpty) {
        if (!primMinsParsed.valid || primMinsParsed.value === null || primMinsParsed.value < 0) {
          errors.push(`Articoli_Cicli riga ${header.rowNumber}: Tempo Totale Predefinito non valido o negativo.`);
        } else {
          explicitTotalDefault = Math.round(primMinsParsed.value * 1000) / 1000;
          payload.expectedMinutesDefault = explicitTotalDefault;
          sectionsTouched.add('CICLI_TEMPI');
          cycleOrDeptTouched = true;
        }
      }

      const secMinsParsed = parseItalianDecimal(header.secondaryMinutesRaw);
      if (!secMinsParsed.isEmpty) {
        if (!secMinsParsed.valid || secMinsParsed.value === null || secMinsParsed.value < 0) {
          errors.push(`Articoli_Cicli riga ${header.rowNumber}: Tempo Totale Secondario non valido o negativo.`);
        } else {
          explicitTotalSecondary = Math.round(secMinsParsed.value * 1000) / 1000;
          payload.expectedMinutesSecondary = explicitTotalSecondary;
          sectionsTouched.add('CICLI_TEMPI');
          cycleOrDeptTouched = true;
        }
      }

      if (header.technicalNotesRaw) {
        payload.technicalNotes = header.technicalNotesRaw;
        sectionsTouched.add('IMBALLO_NOTE');
      }
      if (header.packagingTypeRaw) {
        payload.packagingType = header.packagingTypeRaw;
        sectionsTouched.add('IMBALLO_NOTE');
      }

      const unitW = parseItalianDecimal(header.unitWeightKgRaw);
      if (!unitW.isEmpty) {
        if (!unitW.valid || unitW.value === null || unitW.value < 0) {
          errors.push(`Articoli_Cicli riga ${header.rowNumber}: Peso Unitario (kg) non valido o negativo.`);
        } else {
          payload.unitWeightKg = unitW.value;
          sectionsTouched.add('IMBALLO_NOTE');
        }
      }

      const tareW = parseItalianDecimal(header.packagingTareWeightKgRaw);
      if (!tareW.isEmpty) {
        if (!tareW.valid || tareW.value === null || tareW.value < 0) {
          errors.push(`Articoli_Cicli riga ${header.rowNumber}: Tara Imballo (kg) non valida o negativa.`);
        } else {
          payload.packagingTareWeightKg = tareW.value;
          sectionsTouched.add('IMBALLO_NOTE');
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
        const requiresCut = typeConfig ? typeConfig.requiresCutLength !== false : true;
        const enableScrap = typeConfig?.enableScrap === true;

        // Taglio mm
        let validCutLength: number | null = null;
        let noteFromCut: string | undefined;
        const cutDec = parseItalianDecimal(brow.cutLengthRaw);
        if (!cutDec.isEmpty) {
          if (cutDec.valid && cutDec.value !== null) {
            if (cutDec.value <= 0) {
              errors.push(`Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): L. Taglio (mm) deve essere maggiore di 0.`);
              continue;
            }
            validCutLength = requiresCut ? cutDec.value : null;
          } else {
            const strictCut = parseStrictCutLengthMm(brow.cutLengthRaw);
            if (strictCut.lengthMm !== undefined) {
              validCutLength = requiresCut ? strictCut.lengthMm : null;
            } else if (strictCut.noteFromCutField) {
              noteFromCut = strictCut.noteFromCutField;
              warnings.push(`Riga BOM ${brow.rowNumber} (${comp}): testo "${noteFromCut}" spostato nelle Note.`);
            } else {
              errors.push(`Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): L. Taglio (mm) non valido.`);
              continue;
            }
          }
        }

        if (requiresCut && mat.unitOfMeasure !== 'n' && validCutLength === null) {
          warnings.push(
            `Riga BOM ${brow.rowNumber} (${comp}): L. Taglio (mm) mancante su materiale ${mat.type} con unità ${mat.unitOfMeasure.toUpperCase()}.`
          );
        }

        // Scarto %
        let validScrap: number | null = null;
        const scrapParsed = parseItalianDecimal(brow.scrapRaw, { allowPercent: true });
        if (!scrapParsed.isEmpty) {
          if (!scrapParsed.valid || scrapParsed.value === null || scrapParsed.value < 0) {
            errors.push(`Distinta_Base_BOM riga ${brow.rowNumber} (${comp}): Scarto (%) non valido o negativo.`);
            continue;
          }
          if (scrapParsed.value > 0) {
            if (enableScrap) {
              validScrap = scrapParsed.value;
            } else {
              validScrap = null;
              warnings.push(
                `Riga BOM ${brow.rowNumber} (${comp}): Scarto (${scrapParsed.value}%) azzerato perché la tipologia ${mat.type} ha lo scarto disabilitato.`
              );
            }
          }
        }

        const mergedNote = [brow.noteRaw || '', noteFromCut || ''].filter(Boolean).join(' - ');
        const bomItem: BillOfMaterialsItem = {
          component: comp,
          unit: (mat.unitOfMeasure as 'n' | 'mt' | 'kg') || 'n',
          quantity: qtyParsed.value,
          ...(validCutLength !== null ? { lunghezzaTaglioMm: validCutLength } : {}),
          scrapPercentage: validScrap,
          note: mergedNote || '',
        };

        normalizedBom.push(bomItem);
      }

      payload.billOfMaterials = normalizedBom;
    } else if (isNew) {
      warnings.push('Nuovo articolo senza righe Distinta Base (BOM): verrà creato con BOM vuota.');
      payload.billOfMaterials = [];
    }

    // 3. Validazione Tempi_Fasi & Inizializzazione coerente phaseTimes / phaseTimesSecondary
    const effectivePrimaryCycleId = resolvedPrimaryCycleId ?? existing?.workCycleId ?? 'manual';
    const effectiveSecondaryCycleId = resolvedSecondaryCycleId ?? existing?.secondaryWorkCycleId ?? 'manual';
    const effectivePrimaryCycleObj =
      resolvedPrimaryCycleObj ??
      (effectivePrimaryCycleId !== 'manual' ? cyclesById.get(effectivePrimaryCycleId) ?? null : null);
    const effectiveSecondaryCycleObj =
      resolvedSecondaryCycleObj ??
      (effectiveSecondaryCycleId !== 'manual' ? cyclesById.get(effectiveSecondaryCycleId) ?? null : null);

    const primaryPhaseOverrides: Array<{ phaseId: string; minutes: number | null; active: boolean }> = [];
    const secondaryPhaseOverrides: Array<{ phaseId: string; minutes: number | null; active: boolean }> = [];

    for (const prow of phaseRows) {
      const cycleTypeNorm = (prow.cycleTypeRaw || 'PREDEFINITO').trim().toUpperCase();
      let targetType: 'default' | 'secondary' | null = null;
      if (['PREDEFINITO', 'DEFAULT', 'PRIMARIO', 'PRIMARY'].includes(cycleTypeNorm)) {
        targetType = 'default';
      } else if (['SECONDARIO', 'SECONDARY'].includes(cycleTypeNorm)) {
        targetType = 'secondary';
      } else {
        errors.push(`Tempi_Fasi riga ${prow.rowNumber}: Tipo Ciclo "${prow.cycleTypeRaw}" non valido (usa PREDEFINITO o SECONDARIO).`);
        continue;
      }

      const phaseNameNorm = prow.phaseNameRaw.trim().toUpperCase();
      const phaseTpl = phaseNameNorm ? phasesByKey.get(phaseNameNorm) : undefined;
      if (!phaseTpl) {
        errors.push(`Tempi_Fasi riga ${prow.rowNumber}: Fase "${prow.phaseNameRaw}" non trovata in anagrafica fasi.`);
        continue;
      }

      const activeParsed = parseActiveFlag(prow.activeRaw);
      if (!activeParsed.valid) {
        errors.push(`Tempi_Fasi riga ${prow.rowNumber}: valore Attiva "${String(prow.activeRaw)}" non valido (usa SI o NO).`);
        continue;
      }

      const minsParsed = parseItalianDecimal(prow.minutesRaw);
      if (!minsParsed.isEmpty && (!minsParsed.valid || minsParsed.value === null || minsParsed.value < 0)) {
        errors.push(`Tempi_Fasi riga ${prow.rowNumber} (${phaseTpl.name}): Tempo Target non valido o negativo.`);
        continue;
      }

      const targetCycleObj = targetType === 'default' ? effectivePrimaryCycleObj : effectiveSecondaryCycleObj;
      if (
        targetCycleObj &&
        activeParsed.value &&
        Array.isArray(targetCycleObj.phaseTemplateIds) &&
        !targetCycleObj.phaseTemplateIds.includes(phaseTpl.id)
      ) {
        errors.push(
          `Tempi_Fasi riga ${prow.rowNumber}: la fase "${phaseTpl.name}" non fa parte del ciclo "${targetCycleObj.name}".`
        );
        continue;
      }

      const overrideEntry = {
        phaseId: phaseTpl.id,
        minutes: minsParsed.isEmpty ? null : Math.round((minsParsed.value as number) * 1000) / 1000,
        active: activeParsed.value,
      };

      if (targetType === 'default') primaryPhaseOverrides.push(overrideEntry);
      else secondaryPhaseOverrides.push(overrideEntry);

      sectionsTouched.add('CICLI_TEMPI');
      cycleOrDeptTouched = true;
    }

    const touchPrimaryPhases = Boolean(resolvedPrimaryCycleId !== undefined || primaryPhaseOverrides.length > 0);
    const touchSecondaryPhases = Boolean(resolvedSecondaryCycleId !== undefined || secondaryPhaseOverrides.length > 0);

    let computedTotalDefault = explicitTotalDefault;
    let computedTotalSecondary = explicitTotalSecondary;
    let phasesConfiguredCount = 0;

    if (touchPrimaryPhases) {
      const nextPrimaryMap = buildCyclePhaseTimesMap({
        existingMap: existing?.phaseTimes,
        assignedCycle: effectivePrimaryCycleObj,
        explicitManual: resolvedPrimaryCycleId === 'manual',
        overrides: primaryPhaseOverrides,
      });
      payload.phaseTimes = nextPrimaryMap;
      phasesConfiguredCount += Object.values(nextPrimaryMap).filter((p) => p.enabled !== false).length;

      if (computedTotalDefault === undefined) {
        const allowedSet = effectivePrimaryCycleObj ? new Set(effectivePrimaryCycleObj.phaseTemplateIds) : null;
        const summed = sumEnabledPhaseMinutes(nextPrimaryMap, allowedSet);
        if (summed > 0) {
          computedTotalDefault = summed;
          payload.expectedMinutesDefault = summed;
        }
      }
    }

    if (touchSecondaryPhases) {
      const nextSecondaryMap = buildCyclePhaseTimesMap({
        existingMap: existing?.phaseTimesSecondary,
        assignedCycle: effectiveSecondaryCycleObj,
        explicitManual: resolvedSecondaryCycleId === 'manual',
        overrides: secondaryPhaseOverrides,
      });
      payload.phaseTimesSecondary = nextSecondaryMap;
      phasesConfiguredCount += Object.values(nextSecondaryMap).filter((p) => p.enabled !== false).length;

      if (computedTotalSecondary === undefined) {
        const allowedSet = effectiveSecondaryCycleObj ? new Set(effectiveSecondaryCycleObj.phaseTemplateIds) : null;
        const summed = sumEnabledPhaseMinutes(nextSecondaryMap, allowedSet);
        if (summed > 0) {
          computedTotalSecondary = summed;
          payload.expectedMinutesSecondary = summed;
        }
      }
    }

    if (errors.length > 0) {
      invalidArticles.push({ code: cleanCode, errors, warnings });
      continue;
    }

    const sanitizedPayload = stripUndefinedDeep(payload);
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
          (resolvedPrimaryCycleId === 'manual' ? 'Manuale' : undefined),
        secondaryCycleName:
          resolvedSecondaryCycleObj?.name ||
          (resolvedSecondaryCycleId === 'manual' ? 'Manuale' : undefined),
        expectedMinutesDefault: computedTotalDefault ?? existing?.expectedMinutesDefault,
        expectedMinutesSecondary: computedTotalSecondary ?? existing?.expectedMinutesSecondary,
        phasesConfiguredCount,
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
 * Genera il Workbook Excel (.xlsx) a 4 fogli per l'Import Massivo Unificato Articoli,
 * popolando il foglio `Legenda_Valori_Validi` con i dati reali di Firestore.
 */
export function buildUnifiedArticlesTemplateWorkbook(catalogs: {
  departments: Department[];
  workCycles: WorkCycle[];
  phaseTemplates: WorkPhaseTemplate[];
  globalSettings: GlobalSettings | null;
}): XLSX.WorkBook {
  const sampleDept = catalogs.departments[0]?.code || catalogs.departments[0]?.name || '';
  const samplePrimaryCycle = catalogs.workCycles[0]?.name || 'MANUALE';
  const sampleSecondaryCycle = catalogs.workCycles[1]?.name || '';
  const phasesById = new Map(catalogs.phaseTemplates.map((p) => [p.id, p]));
  const sampleCyclePhases = (catalogs.workCycles[0]?.phaseTemplateIds || [])
    .map((pid) => phasesById.get(pid)?.name)
    .filter(Boolean) as string[];
  const firstPhaseName = sampleCyclePhases[0] || catalogs.phaseTemplates[0]?.name || 'TAGLIO';

  const sheet1Rows = [
    {
      'Codice Articolo*': 'ESEMPIO-ART-01',
      'Reparto Predefinito': sampleDept,
      'Ciclo Predefinito': samplePrimaryCycle,
      'Tempo Totale Predefinito (min/pz)': '4,5',
      'Ciclo Secondario': sampleSecondaryCycle,
      'Tempo Totale Secondario (min/pz)': sampleSecondaryCycle ? '5,2' : '',
      'Note Tecniche': 'Nota tecnica esempio ODL',
      'Tipo Imballo': 'Scatola 50pz',
      'Peso Unitario (kg)': '0,250',
      'Tara Imballo (kg)': '0,400',
    },
  ];

  const sheet2Rows = [
    {
      'Codice Articolo*': 'ESEMPIO-ART-01',
      'Componente*': 'CODICE-MAT-01',
      'Q.tà per Pz*': 1,
      'L. Taglio (mm)': 250,
      'Scarto (%)': '3,5',
      'Note': 'Riga BOM esempio (sostituire con codici reali)',
    },
  ];

  const sheet3Rows = [
    {
      'Codice Articolo*': 'ESEMPIO-ART-01',
      'Tipo Ciclo': 'PREDEFINITO',
      'Fase*': firstPhaseName,
      'Tempo Target (min/pz)*': '4,5',
      'Attiva': 'SI',
    },
  ];

  const legendRows: Array<Record<string, any>> = [];
  for (const d of catalogs.departments || []) {
    legendRows.push({
      Categoria: 'REPARTO',
      'Codice / ID': d.code || d.id,
      'Nome / Valore da usare': d.code || d.name,
      Dettagli: d.name || '',
    });
  }
  for (const c of catalogs.workCycles || []) {
    const pNames = (c.phaseTemplateIds || [])
      .map((pid) => phasesById.get(pid)?.name || pid)
      .join(' -> ');
    legendRows.push({
      Categoria: 'CICLO DI LAVORO',
      'Codice / ID': c.id,
      'Nome / Valore da usare': c.name,
      Dettagli: pNames || 'Nessuna fase associata',
    });
  }
  for (const p of catalogs.phaseTemplates || []) {
    legendRows.push({
      Categoria: 'FASE LAVORAZIONE',
      'Codice / ID': p.id,
      'Nome / Valore da usare': p.name,
      Dettagli: `Tipo: ${p.type || 'production'}`,
    });
  }
  for (const t of catalogs.globalSettings?.rawMaterialTypes || []) {
    legendRows.push({
      Categoria: 'TIPO MATERIA PRIMA',
      'Codice / ID': t.id,
      'Nome / Valore da usare': t.label,
      Dettagli: `UOM: ${t.defaultUnit} | Taglio mm: ${t.requiresCutLength ? 'SI' : 'NO'} | Scarto %: ${t.enableScrap ? 'SI' : 'NO'}`,
    });
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet1Rows), 'Articoli_Cicli');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet2Rows), 'Distinta_Base_BOM');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet3Rows), 'Tempi_Fasi');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      legendRows.length > 0 ? legendRows : [{ Categoria: 'INFO', 'Codice / ID': '-', 'Nome / Valore da usare': '-', Dettagli: '-' }]
    ),
    'Legenda_Valori_Validi'
  );
  return wb;
}

