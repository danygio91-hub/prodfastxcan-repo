import type {
  ArticlePhaseTime,
  BillOfMaterialsItem,
  Department,
  RawMaterial,
  WorkCycle,
} from '@/types';
import {
  parseItalianDecimal,
  stripUndefinedDeep,
  type InvalidUnifiedArticleItem,
  type UnifiedArticlesValidationReport,
  type UnifiedArticleSectionTag,
  type ValidatedUnifiedArticleItem,
} from './article-import-utils';
import { normalizeDepartmentCode } from './department-utils';
import { findMaterialTypeConfig, type GlobalSettings } from './settings-types';
import {
  CUT_LENGTH_MAX_THRESHOLD_MM,
  CUT_LENGTH_WARNING_THRESHOLD_MM,
  doesMaterialRequireCutLength,
  isAmbiguousDotThousandsString,
  parseStrictCutLengthMm,
} from './bom-import-utils';

export const IMPORT_DEPT_KEEP = '__KEEP__';
export const IMPORT_DEPT_NONE = '__NONE__';
export const IMPORT_CYCLE_KEEP = '__KEEP__';
export const IMPORT_CYCLE_MANUAL = 'manual';

export interface EditableBomRow {
  rowId: string;
  component: string;
  unit: 'n' | 'mt' | 'kg';
  quantityInput: string;
  cutLengthInput: string;
  scrapInput: string;
  note: string;
}

export interface EditableArticleImportItem {
  key: string;
  targetDocId: string;
  code: string;
  isNew: boolean;
  isManuallyEdited?: boolean;
  isExcluded?: boolean;
  departmentCode: string; // IMPORT_DEPT_KEEP | IMPORT_DEPT_NONE | canonical dept code
  departmentTouched: boolean;
  workCycleId: string; // IMPORT_CYCLE_KEEP | 'manual' | WorkCycle.id
  cycleTouched: boolean;
  expectedMinutesInput: string;
  minutesTouched: boolean;
  bomRows: EditableBomRow[];
  bomTouched: boolean;
  existingDepartmentCode?: string | null;
  existingWorkCycleId?: string | null;
  existingExpectedMinutesDefault?: number;
  existingBomCount: number;
  basePayload: Record<string, any>;
  errors: string[];
  warnings: string[];
  isValid: boolean;
  sectionsTouched: UnifiedArticleSectionTag[];
  cycleOrDeptTouched: boolean;
  payload: Record<string, any>;
  summary: {
    bomCount: number;
    departmentLabel?: string | null;
    primaryCycleName?: string | null;
    expectedMinutesDefault?: number;
  };
}

export interface ArticleImportPreviewCatalogs {
  departments: Department[];
  workCycles: WorkCycle[];
  rawMaterials: RawMaterial[];
  globalSettings: GlobalSettings | null;
}

function buildCatalogIndexes(catalogs: ArticleImportPreviewCatalogs) {
  const departmentsByKey = new Map<string, string>();
  const validDeptLabels: string[] = [];
  for (const d of catalogs.departments || []) {
    const canonical = normalizeDepartmentCode(d.code || d.id || d.name, catalogs.departments);
    if (!canonical) continue;
    if (!validDeptLabels.includes(canonical)) validDeptLabels.push(canonical);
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

  const rawMaterialsByCode = new Map<string, RawMaterial>();
  for (const m of catalogs.rawMaterials || []) {
    if (m?.code) {
      rawMaterialsByCode.set(m.code.trim().toUpperCase(), m);
    }
  }

  return {
    departmentsByKey,
    validDeptLabels,
    cyclesByKey,
    cyclesById,
    rawMaterialsByCode,
  };
}

function formatInputNum(v: unknown): string {
  if (v === null || v === undefined || v === '') return '';
  return String(v).trim();
}

function makeBomRow(
  idx: number,
  raw: {
    component?: string;
    unit?: 'n' | 'mt' | 'kg';
    quantityRaw?: unknown;
    cutLengthRaw?: unknown;
    scrapRaw?: unknown;
    note?: string;
  }
): EditableBomRow {
  return {
    rowId: `bom-${idx}-${Math.random().toString(36).slice(2, 7)}`,
    component: String(raw.component || '').trim().toUpperCase(),
    unit: (raw.unit as 'n' | 'mt' | 'kg') || 'n',
    quantityInput: formatInputNum(raw.quantityRaw),
    cutLengthInput: formatInputNum(raw.cutLengthRaw),
    scrapInput: formatInputNum(raw.scrapRaw),
    note: String(raw.note || '').trim(),
  };
}

function toEditableFromValidated(
  art: ValidatedUnifiedArticleItem,
  idx: number,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem {
  const { departmentsByKey, cyclesByKey, cyclesById } = buildCatalogIndexes(catalogs);
  const draft = art.draft;
  const p = art.payload || {};

  const deptTouched = art.sectionsTouched.includes('REPARTO');
  let departmentCode = art.isNew ? IMPORT_DEPT_NONE : IMPORT_DEPT_KEEP;
  if (deptTouched) {
    const rawDept = p.defaultDepartmentCode ?? p.department;
    if (!rawDept) {
      departmentCode = IMPORT_DEPT_NONE;
    } else {
      departmentCode = departmentsByKey.get(String(rawDept).trim().toUpperCase()) || String(rawDept);
    }
  } else if (draft?.existingDepartmentCode) {
    departmentCode = IMPORT_DEPT_KEEP;
  }

  const hasCyclePayload = p.workCycleId !== undefined;
  let workCycleId = art.isNew ? IMPORT_CYCLE_MANUAL : IMPORT_CYCLE_KEEP;
  if (hasCyclePayload) {
    workCycleId =
      p.workCycleId === 'manual'
        ? IMPORT_CYCLE_MANUAL
        : cyclesById.get(p.workCycleId)?.id ||
          cyclesByKey.get(String(p.workCycleId).trim().toUpperCase())?.id ||
          String(p.workCycleId);
  }

  const hasMinutesPayload =
    p.expectedMinutesDefault !== undefined && p.expectedMinutesDefault !== null;
  const expectedMinutesInput = hasMinutesPayload
    ? String(p.expectedMinutesDefault)
    : '';

  const sourceBom =
    Array.isArray(p.billOfMaterials) && art.bomTouched
      ? p.billOfMaterials.map((b: BillOfMaterialsItem, bIdx: number) =>
          makeBomRow(bIdx, {
            component: b.component,
            unit: b.unit,
            quantityRaw: b.quantity,
            cutLengthRaw: b.lunghezzaTaglioMm ?? '',
            scrapRaw: b.scrapPercentage ?? '',
            note: b.note || '',
          })
        )
      : (draft?.bomRows || []).map((b, bIdx) => makeBomRow(bIdx, b));

  const initial: EditableArticleImportItem = {
    key: `${art.code}__${idx}`,
    targetDocId: art.targetDocId,
    code: art.code,
    isNew: art.isNew,
    isManuallyEdited: false,
    isExcluded: false,
    departmentCode,
    departmentTouched: deptTouched,
    workCycleId,
    cycleTouched: hasCyclePayload,
    expectedMinutesInput,
    minutesTouched: hasMinutesPayload,
    bomRows: sourceBom,
    bomTouched: art.bomTouched,
    existingDepartmentCode: draft?.existingDepartmentCode,
    existingWorkCycleId: draft?.existingWorkCycleId,
    existingExpectedMinutesDefault: draft?.existingExpectedMinutesDefault,
    existingBomCount: draft?.existingBom?.length ?? art.summary.bomCount ?? 0,
    basePayload: { ...p },
    errors: [],
    warnings: [...(art.warnings || [])],
    isValid: true,
    sectionsTouched: [...art.sectionsTouched],
    cycleOrDeptTouched: art.cycleOrDeptTouched,
    payload: { ...p },
    summary: { ...art.summary },
  };

  return revalidateEditableImportItem(initial, catalogs);
}

function toEditableFromInvalid(
  art: InvalidUnifiedArticleItem,
  idx: number,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem {
  const { departmentsByKey, cyclesByKey } = buildCatalogIndexes(catalogs);
  const draft = art.draft;
  const isNew = draft?.isNew ?? true;
  const targetDocId = draft?.targetDocId || art.code;

  const deptRaw = String(draft?.departmentRaw || '').trim();
  let departmentCode = isNew ? IMPORT_DEPT_NONE : IMPORT_DEPT_KEEP;
  let departmentTouched = false;
  if (deptRaw) {
    departmentTouched = true;
    const up = deptRaw.toUpperCase();
    if (up === 'NESSUNO' || up === '-' || up === 'NONE') {
      departmentCode = IMPORT_DEPT_NONE;
    } else {
      departmentCode = departmentsByKey.get(up) || deptRaw;
    }
  }

  const cycleRaw = String(draft?.primaryCycleRaw || '').trim();
  let workCycleId = isNew ? IMPORT_CYCLE_MANUAL : IMPORT_CYCLE_KEEP;
  let cycleTouched = false;
  if (cycleRaw) {
    cycleTouched = true;
    const up = cycleRaw.toUpperCase();
    if (up === 'MANUALE' || up === 'MANUAL' || up === 'NESSUN CICLO') {
      workCycleId = IMPORT_CYCLE_MANUAL;
    } else {
      workCycleId = cyclesByKey.get(up)?.id || cycleRaw;
    }
  }

  const minutesRaw = formatInputNum(draft?.primaryMinutesRaw);
  const minutesTouched = minutesRaw !== '';

  const draftBomRows = (draft?.bomRows || []).map((b, bIdx) => makeBomRow(bIdx, b));
  const bomTouched = draftBomRows.length > 0;
  const existingBomRows = !bomTouched
    ? (draft?.existingBom || []).map((b, bIdx) =>
        makeBomRow(bIdx, {
          component: b.component,
          unit: b.unit,
          quantityRaw: b.quantity,
          cutLengthRaw: b.lunghezzaTaglioMm ?? '',
          scrapRaw: b.scrapPercentage ?? '',
          note: b.note || '',
        })
      )
    : [];

  const initial: EditableArticleImportItem = {
    key: `invalid__${art.code}__${idx}`,
    targetDocId,
    code: art.code,
    isNew,
    isManuallyEdited: false,
    isExcluded: false,
    departmentCode,
    departmentTouched,
    workCycleId,
    cycleTouched,
    expectedMinutesInput: minutesRaw,
    minutesTouched,
    bomRows: bomTouched ? draftBomRows : existingBomRows,
    bomTouched,
    existingDepartmentCode: draft?.existingDepartmentCode,
    existingWorkCycleId: draft?.existingWorkCycleId,
    existingExpectedMinutesDefault: draft?.existingExpectedMinutesDefault,
    existingBomCount: draft?.existingBom?.length ?? 0,
    basePayload: { id: targetDocId, code: art.code },
    errors: [...(art.errors || [])],
    warnings: [...(art.warnings || [])],
    isValid: false,
    sectionsTouched: [],
    cycleOrDeptTouched: departmentTouched || cycleTouched || minutesTouched,
    payload: { id: targetDocId, code: art.code },
    summary: { bomCount: bomTouched ? draftBomRows.length : (draft?.existingBom?.length ?? 0) },
  };

  return revalidateEditableImportItem(initial, catalogs);
}

/**
 * Converte un `UnifiedArticlesValidationReport` nello stato locale editabile
 * senza modificare nulla su Firestore.
 */
export function initEditableImportItems(
  report: UnifiedArticlesValidationReport,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem[] {
  const items: EditableArticleImportItem[] = [];
  (report.newArticles || []).forEach((art, idx) => {
    items.push(toEditableFromValidated(art, idx, catalogs));
  });
  (report.updatedArticles || []).forEach((art, idx) => {
    items.push(toEditableFromValidated(art, idx, catalogs));
  });
  (report.invalidArticles || []).forEach((art, idx) => {
    items.push(toEditableFromInvalid(art, idx, catalogs));
  });
  return items;
}

/**
 * Rivalida un singolo articolo editabile contro reparti, cicli e materie prime reali,
 * ricostruendo `payload`, `summary`, `sectionsTouched`, `errors` e `warnings`.
 */
export function revalidateEditableImportItem(
  item: EditableArticleImportItem,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem {
  const {
    departmentsByKey,
    validDeptLabels,
    cyclesByKey,
    cyclesById,
    rawMaterialsByCode,
  } = buildCatalogIndexes(catalogs);

  const errors: string[] = [];
  const warnings: string[] = [];
  const cleanCode = String(item.code || '').trim().toUpperCase();

  if (!cleanCode || cleanCode === '__MISSING_CODE__' || cleanCode === 'CODICE MANCANTE' || cleanCode.length < 3) {
    errors.push('Codice articolo mancante o inferiore a 3 caratteri.');
  }

  const payload: Record<string, any> = {
    id: item.targetDocId || cleanCode,
    code: cleanCode,
  };
  const sectionsTouched = new Set<UnifiedArticleSectionTag>();
  let cycleOrDeptTouched = false;

  // 1. Reparto
  let departmentLabel: string | null | undefined = item.existingDepartmentCode;
  if (item.departmentTouched) {
    if (item.departmentCode === IMPORT_DEPT_NONE || item.departmentCode === '') {
      payload.defaultDepartmentId = null;
      payload.defaultDepartmentCode = null;
      payload.department = '';
      departmentLabel = null;
      sectionsTouched.add('REPARTO');
      cycleOrDeptTouched = true;
    } else if (item.departmentCode !== IMPORT_DEPT_KEEP) {
      const matchedDept = departmentsByKey.get(item.departmentCode.trim().toUpperCase());
      if (!matchedDept) {
        errors.push(
          `Reparto "${item.departmentCode}" non trovato. Valori configurati: ${validDeptLabels.slice(0, 12).join(', ') || 'nessuno'}.`
        );
      } else {
        payload.defaultDepartmentId = matchedDept;
        payload.defaultDepartmentCode = matchedDept;
        payload.department = matchedDept;
        departmentLabel = matchedDept;
        sectionsTouched.add('REPARTO');
        cycleOrDeptTouched = true;
      }
    }
  }

  // 2. Ciclo di Lavorazione
  let resolvedCycleObj: WorkCycle | null = null;
  let primaryCycleName: string | null | undefined = undefined;
  if (item.cycleTouched && item.workCycleId !== IMPORT_CYCLE_KEEP) {
    if (item.workCycleId === IMPORT_CYCLE_MANUAL || item.workCycleId === '') {
      payload.workCycleId = 'manual';
      primaryCycleName = 'Manuale';
      sectionsTouched.add('CICLI_TEMPI');
      cycleOrDeptTouched = true;
    } else {
      const matchedCycle =
        cyclesById.get(item.workCycleId) ||
        cyclesByKey.get(item.workCycleId.trim().toUpperCase()) ||
        null;
      if (!matchedCycle) {
        errors.push(`Ciclo Predefinito "${item.workCycleId}" non trovato.`);
      } else {
        resolvedCycleObj = matchedCycle;
        payload.workCycleId = matchedCycle.id;
        primaryCycleName = matchedCycle.name;
        sectionsTouched.add('CICLI_TEMPI');
        cycleOrDeptTouched = true;
      }
    }
  } else if (item.existingWorkCycleId) {
    primaryCycleName =
      item.existingWorkCycleId === 'manual'
        ? 'Manuale'
        : cyclesById.get(item.existingWorkCycleId)?.name;
  }

  // 3. Tempo Totale Predefinito (min/pz)
  let expectedMinutesDefault: number | undefined = item.existingExpectedMinutesDefault;
  const trimmedMinutes = item.expectedMinutesInput.trim();
  if (item.minutesTouched && trimmedMinutes !== '') {
    const parsedMin = parseItalianDecimal(trimmedMinutes);
    if (!parsedMin.valid || parsedMin.value === null || parsedMin.value < 0) {
      errors.push('Tempo Totale Predefinito (min/pz) non valido o negativo.');
    } else {
      const rounded = Math.round(parsedMin.value * 1000) / 1000;
      expectedMinutesDefault = rounded;
      payload.expectedMinutesDefault = rounded;
      sectionsTouched.add('CICLI_TEMPI');
      cycleOrDeptTouched = true;
    }
  } else if (item.minutesTouched && trimmedMinutes === '' && item.isNew) {
    expectedMinutesDefault = undefined;
  }

  // 4. Distinta Base (BOM)
  const normalizedBom: BillOfMaterialsItem[] = [];
  if (item.bomTouched) {
    sectionsTouched.add('BOM');
    item.bomRows.forEach((row, idx) => {
      const rowNum = idx + 1;
      const comp = String(row.component || '').trim().toUpperCase();
      if (!comp) {
        errors.push(`BOM riga ${rowNum}: Codice componente obbligatorio.`);
        return;
      }

      const mat = rawMaterialsByCode.get(comp);
      if (!mat) {
        errors.push(`BOM riga ${rowNum}: Componente "${comp}" non presente in Materie Prime.`);
        return;
      }

      const qtyParsed = parseItalianDecimal(row.quantityInput);
      if (qtyParsed.isEmpty || !qtyParsed.valid || qtyParsed.value === null || qtyParsed.value <= 0) {
        errors.push(`BOM riga ${rowNum} (${comp}): Q.tà per Pz deve essere maggiore di 0.`);
        return;
      }

      const typeConfig = findMaterialTypeConfig(mat.type, catalogs.globalSettings);
      const requiresCut = doesMaterialRequireCutLength(mat, typeConfig, mat.unitOfMeasure);
      const enableScrap = typeConfig?.enableScrap === true;

      let validCutLength: number | null = null;
      if (requiresCut && isAmbiguousDotThousandsString(row.cutLengthInput)) {
        errors.push(
          `BOM riga ${rowNum} (${comp}): L. Taglio (mm) "${String(row.cutLengthInput).trim()}" in formato ambiguo. Usa un numero pulito senza separatore migliaia (es. 1500 oppure 100,5).`
        );
        return;
      }

      const cutDec = parseItalianDecimal(row.cutLengthInput);
      if (!requiresCut) {
        if (!cutDec.isEmpty) {
          warnings.push(
            `BOM riga ${rowNum} (${comp}): L. Taglio (mm) ignorata perché la tipologia ${mat.type} non prevede taglio.`
          );
        }
        validCutLength = null;
      } else if (cutDec.isEmpty) {
        if (mat.unitOfMeasure !== 'n') {
          errors.push(
            `BOM riga ${rowNum} (${comp}): L. Taglio (mm) obbligatoria e > 0 per materiale ${mat.type} (${mat.unitOfMeasure.toUpperCase()}).`
          );
          return;
        }
      } else if (cutDec.valid && cutDec.value !== null) {
        if (cutDec.value <= 0) {
          errors.push(`BOM riga ${rowNum} (${comp}): L. Taglio (mm) deve essere maggiore di 0.`);
          return;
        }
        validCutLength = cutDec.value;
      } else {
        const strictCut = parseStrictCutLengthMm(row.cutLengthInput);
        if (strictCut.error) {
          errors.push(`BOM riga ${rowNum} (${comp}): ${strictCut.error}`);
          return;
        }
        if (strictCut.lengthMm !== undefined && strictCut.lengthMm > 0) {
          validCutLength = strictCut.lengthMm;
        } else {
          errors.push(`BOM riga ${rowNum} (${comp}): L. Taglio (mm) non valido.`);
          return;
        }
      }

      if (requiresCut && validCutLength !== null) {
        if (validCutLength > CUT_LENGTH_MAX_THRESHOLD_MM) {
          errors.push(
            `BOM riga ${rowNum} (${comp}): Valore fuori scala (> 15 m): verifica se hai inserito millimetri corretti (${validCutLength} mm).`
          );
          return;
        }
        if (validCutLength > CUT_LENGTH_WARNING_THRESHOLD_MM) {
          const metersStr = (validCutLength / 1000).toFixed(2).replace('.', ',');
          warnings.push(
            `BOM riga ${rowNum} (${comp}): L. Taglio (mm) elevata (${validCutLength} mm = ${metersStr} metri) — verifica misura.`
          );
        }
      }

      let validScrap: number | null = null;
      const scrapParsed = parseItalianDecimal(row.scrapInput, { allowPercent: true });
      if (!scrapParsed.isEmpty) {
        if (!scrapParsed.valid || scrapParsed.value === null || scrapParsed.value < 0) {
          errors.push(`BOM riga ${rowNum} (${comp}): Scarto (%) non valido o negativo.`);
          return;
        }
        if (enableScrap) {
          validScrap = scrapParsed.value > 0 ? scrapParsed.value : null;
        } else {
          validScrap = null;
          warnings.push(
            `BOM riga ${rowNum} (${comp}): Scarto (${scrapParsed.value}%) normalizzato a null perché la tipologia ${mat.type} ha lo scarto disabilitato.`
          );
        }
      }

      const cleanNote = String(row.note || '').trim();
      normalizedBom.push({
        component: comp,
        unit: (mat.unitOfMeasure as 'n' | 'mt' | 'kg') || 'n',
        quantity: qtyParsed.value,
        lunghezzaTaglioMm: validCutLength as unknown as number | undefined,
        scrapPercentage: validScrap,
        ...(cleanNote ? { note: cleanNote } : {}),
      });
    });

    payload.billOfMaterials = normalizedBom;
  } else if (item.isNew) {
    warnings.push('Nuovo articolo senza righe Distinta Base (BOM): verrà creato con BOM vuota.');
    payload.billOfMaterials = [];
  }

  // 5. Inizializzazione phaseTimes su nuovi articoli
  if (item.isNew) {
    const initialPhaseTimes: Record<string, ArticlePhaseTime> = {};
    if (resolvedCycleObj && Array.isArray(resolvedCycleObj.phaseTemplateIds)) {
      for (const pid of resolvedCycleObj.phaseTemplateIds) {
        initialPhaseTimes[pid] = {
          expectedMinutesPerPiece: 0,
          detectedMinutesPerPiece: 0,
          enabled: true,
        };
      }
    }
    payload.phaseTimes = initialPhaseTimes;
  }

  const sanitizedPayload = stripUndefinedDeep(payload);
  const bomCount = item.bomTouched
    ? item.bomRows.length
    : item.isNew
      ? 0
      : item.existingBomCount;

  return {
    ...item,
    code: cleanCode,
    errors,
    warnings,
    isValid: errors.length === 0,
    sectionsTouched: Array.from(sectionsTouched),
    cycleOrDeptTouched,
    payload: sanitizedPayload,
    summary: {
      bomCount,
      departmentLabel,
      primaryCycleName,
      expectedMinutesDefault,
    },
  };
}

export function updateEditableItemDepartment(
  item: EditableArticleImportItem,
  departmentCode: string,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem {
  return revalidateEditableImportItem(
    {
      ...item,
      isManuallyEdited: true,
      departmentCode,
      departmentTouched: departmentCode !== IMPORT_DEPT_KEEP,
    },
    catalogs
  );
}

export function updateEditableItemCycle(
  item: EditableArticleImportItem,
  workCycleId: string,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem {
  return revalidateEditableImportItem(
    {
      ...item,
      isManuallyEdited: true,
      workCycleId,
      cycleTouched: workCycleId !== IMPORT_CYCLE_KEEP,
    },
    catalogs
  );
}

export function updateEditableItemExpectedMinutes(
  item: EditableArticleImportItem,
  expectedMinutesInput: string,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem {
  return revalidateEditableImportItem(
    {
      ...item,
      isManuallyEdited: true,
      expectedMinutesInput,
      minutesTouched: true,
    },
    catalogs
  );
}

export function addEditableItemBomRow(
  item: EditableArticleImportItem,
  catalogs: ArticleImportPreviewCatalogs,
  initial?: Partial<Pick<EditableBomRow, 'component' | 'quantityInput' | 'cutLengthInput' | 'scrapInput' | 'note'>>
): EditableArticleImportItem {
  const newRow: EditableBomRow = {
    rowId: `bom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    component: String(initial?.component || '').trim().toUpperCase(),
    unit: 'n',
    quantityInput: initial?.quantityInput ?? '1',
    cutLengthInput: initial?.cutLengthInput ?? '',
    scrapInput: initial?.scrapInput ?? '',
    note: initial?.note ?? '',
  };

  if (newRow.component) {
    const matched = (catalogs.rawMaterials || []).find(
      (m) => m.code?.trim().toUpperCase() === newRow.component
    );
    if (matched?.unitOfMeasure) {
      newRow.unit = matched.unitOfMeasure as 'n' | 'mt' | 'kg';
    }
  }

  return revalidateEditableImportItem(
    {
      ...item,
      isManuallyEdited: true,
      bomTouched: true,
      bomRows: [...item.bomRows, newRow],
    },
    catalogs
  );
}

export function updateEditableItemBomRow(
  item: EditableArticleImportItem,
  rowId: string,
  patch: Partial<Pick<EditableBomRow, 'component' | 'quantityInput' | 'cutLengthInput' | 'scrapInput' | 'note'>>,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem {
  const nextRows = item.bomRows.map((r) => {
    if (r.rowId !== rowId) return r;
    const nextComp =
      patch.component !== undefined
        ? patch.component.toUpperCase()
        : r.component;
    const matched = (catalogs.rawMaterials || []).find(
      (m) => m.code?.trim().toUpperCase() === nextComp.trim()
    );
    return {
      ...r,
      ...patch,
      component: nextComp,
      unit: (matched?.unitOfMeasure as 'n' | 'mt' | 'kg') || r.unit,
    };
  });

  return revalidateEditableImportItem(
    {
      ...item,
      isManuallyEdited: true,
      bomTouched: true,
      bomRows: nextRows,
    },
    catalogs
  );
}

export function removeEditableItemBomRow(
  item: EditableArticleImportItem,
  rowId: string,
  catalogs: ArticleImportPreviewCatalogs
): EditableArticleImportItem {
  return revalidateEditableImportItem(
    {
      ...item,
      isManuallyEdited: true,
      bomTouched: true,
      bomRows: item.bomRows.filter((r) => r.rowId !== rowId),
    },
    catalogs
  );
}

export function toggleEditableItemExcluded(
  item: EditableArticleImportItem,
  excluded?: boolean
): EditableArticleImportItem {
  return {
    ...item,
    isExcluded: excluded !== undefined ? excluded : !item.isExcluded,
  };
}

/**
 * Converte un item editabile valido in `ValidatedUnifiedArticleItem` pronto per `commitUnifiedArticlesImport`.
 */
export function toValidatedCommitItem(
  item: EditableArticleImportItem
): ValidatedUnifiedArticleItem {
  return {
    targetDocId: item.targetDocId,
    code: item.code,
    isNew: item.isNew,
    sectionsTouched: item.sectionsTouched,
    bomTouched: item.bomTouched,
    cycleOrDeptTouched: item.cycleOrDeptTouched,
    payload: item.payload,
    warnings: item.warnings,
    summary: item.summary,
  };
}

export function partitionEditableImportItems(items: readonly EditableArticleImportItem[]): {
  newItems: EditableArticleImportItem[];
  updatedItems: EditableArticleImportItem[];
  invalidItems: EditableArticleImportItem[];
  warningItems: EditableArticleImportItem[];
  readyToCommitItems: ValidatedUnifiedArticleItem[];
  validCount: number;
  excludedCount: number;
  totalWarningsCount: number;
} {
  const newItems = items.filter((i) => i.isNew && i.isValid);
  const updatedItems = items.filter((i) => !i.isNew && i.isValid);
  const invalidItems = items.filter((i) => !i.isValid);
  const warningItems = items.filter((i) => i.isValid && i.warnings.length > 0);
  const readyToCommitItems = items
    .filter((i) => i.isValid && !i.isExcluded)
    .map(toValidatedCommitItem);
  const excludedCount = items.filter((i) => i.isExcluded).length;
  const totalWarningsCount = items.filter((i) => i.warnings.length > 0).length;

  return {
    newItems,
    updatedItems,
    invalidItems,
    warningItems,
    readyToCommitItems,
    validCount: readyToCommitItems.length,
    excludedCount,
    totalWarningsCount,
  };
}

