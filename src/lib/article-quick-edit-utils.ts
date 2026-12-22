import type { Article, ArticlePhaseTime, BillOfMaterialsItem, Department, KitPosition, WorkCycle } from '@/types';
import {
  NO_DEPARTMENT_VALUE,
  getArticleDefaultDepartment,
  normalizeDepartmentCode,
} from './department-utils';

export const NO_CYCLE_VALUE = 'manual' as const;

const EMPTY_CYCLE_MARKERS = new Set([
  '',
  'manual',
  'none',
  'nessuno',
  'null',
  'undefined',
  '__none__',
]);

export type LegacyCompatibleArticle = Partial<Article> & {
  defaultDepartment?: string | null;
  reparto?: string | null;
  defaultCycleId?: string | null;
  cycleId?: string | null;
  secondaryCycleId?: string | null;
};

export interface QuickEditArticleFormState {
  id?: string;
  code: string;
  defaultDepartmentId: string; // '' se nessuno, altrimenti codice canonico (es. 'CP')
  workCycleId: string; // 'manual' se nessun ciclo, altrimenti cycle.id
  secondaryWorkCycleId: string; // 'manual' se nessun ciclo, altrimenti cycle.id
  billOfMaterials: BillOfMaterialsItem[];
  technicalNotes: string;
  technicalDrawingUrl: string;
  packagingType: string;
  packingInstructions: string;
  unitWeightKg: number;
  packagingTareWeightKg: number;
  expectedMinutesDefault: number | '';
  expectedMinutesSecondary: number | '';
  phaseTimes: Record<string, ArticlePhaseTime>;
  phaseTimesSecondary: Record<string, ArticlePhaseTime>;
  isKit: boolean;
  kitPositions: KitPosition[];
}

/**
 * Guardia anti-bug `@radix-ui/react-select@2.0.0`:
 * Radix può emettere `onValueChange("")` durante riconciliazioni interne di `form.reset()`
 * o al popolamento asincrono delle opzioni `<SelectItem>`.
 * Poiché ogni opzione valida usa un valore non vuoto (inclusi i marker `'__NONE__'` e `'manual'`),
 * una stringa vuota non rappresenta mai una scelta utente valida.
 */
export function isValidRadixSelectChange(nextValue: string | null | undefined): nextValue is string {
  return typeof nextValue === 'string' && nextValue.trim().length > 0;
}

/**
 * Normalizza un identificatore ciclo (ID, nome ciclo legacy, o vuoto/manual) nel valore esatto
 * atteso dai `<SelectItem>` (`cycle.id` oppure `'manual'`).
 * Se il ciclo non è ancora presente in `availableCycles` (es. elenco vuoto/in arrivo),
 * preserva l'ID grezzo senza mai azzerarlo a `'manual'`.
 */
export function resolveCycleIdForSelect(
  rawValue: string | null | undefined,
  availableCycles: WorkCycle[] = []
): string {
  if (!rawValue) return NO_CYCLE_VALUE;
  const trimmed = String(rawValue).trim();
  if (!trimmed) return NO_CYCLE_VALUE;

  const lower = trimmed.toLowerCase();
  if (EMPTY_CYCLE_MARKERS.has(lower)) {
    return NO_CYCLE_VALUE;
  }

  if (Array.isArray(availableCycles) && availableCycles.length > 0) {
    // 1. Match esatto su ID
    const byExactId = availableCycles.find((c) => c.id === trimmed);
    if (byExactId) return byExactId.id;

    // 2. Match case-insensitive su ID
    const byCaseId = availableCycles.find(
      (c) => (c.id || '').trim().toLowerCase() === lower
    );
    if (byCaseId) return byCaseId.id;

    // 3. Fallback retrocompatibile su nome ciclo (es. import Excel legacy)
    const upper = trimmed.toUpperCase();
    const byName = availableCycles.find(
      (c) => (c.name || '').trim().toUpperCase() === upper
    );
    if (byName) return byName.id;
  }

  return trimmed;
}

/**
 * Risolve il reparto canonico da un articolo supportando sia i campi moderni
 * (`defaultDepartmentId`, `defaultDepartmentCode`, `department`) sia eventuali campi legacy (`defaultDepartment`, `reparto`).
 */
export function resolveArticleDepartmentForForm(
  article: LegacyCompatibleArticle | null | undefined,
  availableDepartments: Department[] = []
): string {
  if (!article) return '';
  const viaStandard = getArticleDefaultDepartment(article, availableDepartments);
  if (viaStandard) return viaStandard;
  if (article.defaultDepartment) {
    return normalizeDepartmentCode(article.defaultDepartment, availableDepartments);
  }
  return '';
}

/**
 * Mappatura pura e deterministica Articolo Firestore -> Stato Form "Anagrafica Rapida"
 * condivisa tra tab Standard Tempi & Cicli e tab Distinta Base (BOM).
 */
export function mapArticleToQuickEditForm(
  article: LegacyCompatibleArticle | null | undefined,
  availableCycles: WorkCycle[] = [],
  availableDepartments: Department[] = []
): QuickEditArticleFormState {
  if (!article) {
    return {
      id: undefined,
      code: '',
      defaultDepartmentId: '',
      workCycleId: NO_CYCLE_VALUE,
      secondaryWorkCycleId: NO_CYCLE_VALUE,
      billOfMaterials: [],
      technicalNotes: '',
      technicalDrawingUrl: '',
      packagingType: '',
      packingInstructions: '',
      unitWeightKg: 0,
      packagingTareWeightKg: 0,
      expectedMinutesDefault: '',
      expectedMinutesSecondary: '',
      phaseTimes: {},
      phaseTimesSecondary: {},
      isKit: false,
      kitPositions: [],
    };
  }

  const rawPrimaryCycle =
    article.workCycleId ?? article.defaultCycleId ?? article.cycleId ?? '';
  const rawSecondaryCycle =
    article.secondaryWorkCycleId ?? article.secondaryCycleId ?? '';

  return {
    id: article.id,
    code: article.code || article.id || '',
    defaultDepartmentId: resolveArticleDepartmentForForm(article, availableDepartments),
    workCycleId: resolveCycleIdForSelect(rawPrimaryCycle, availableCycles),
    secondaryWorkCycleId: resolveCycleIdForSelect(rawSecondaryCycle, availableCycles),
    billOfMaterials: Array.isArray(article.billOfMaterials)
      ? article.billOfMaterials.map((item) => ({ ...item }))
      : [],
    technicalNotes: article.technicalNotes || '',
    technicalDrawingUrl: article.technicalDrawingUrl || '',
    packagingType: article.packagingType || '',
    packingInstructions: article.packingInstructions || '',
    unitWeightKg: Number(article.unitWeightKg || 0),
    packagingTareWeightKg: Number(article.packagingTareWeightKg || 0),
    expectedMinutesDefault:
      article.expectedMinutesDefault !== undefined && article.expectedMinutesDefault !== null && Number(article.expectedMinutesDefault) > 0
        ? Number(article.expectedMinutesDefault)
        : '',
    expectedMinutesSecondary:
      article.expectedMinutesSecondary !== undefined && article.expectedMinutesSecondary !== null && Number(article.expectedMinutesSecondary) > 0
        ? Number(article.expectedMinutesSecondary)
        : '',
    phaseTimes: article.phaseTimes ? { ...article.phaseTimes } : {},
    phaseTimesSecondary: article.phaseTimesSecondary ? { ...article.phaseTimesSecondary } : {},
    isKit: Boolean(article.isKit),
    kitPositions: Array.isArray(article.kitPositions)
      ? article.kitPositions.map((p) => ({ ...p }))
      : [],
  };
}

export interface BuildBomSaveFieldsInput {
  formDepartment: string | null | undefined;
  formWorkCycleId: string | null | undefined;
  formSecondaryWorkCycleId: string | null | undefined;
  sourceArticle: LegacyCompatibleArticle | null | undefined;
  availableCycles?: WorkCycle[];
  availableDepartments?: Department[];
  dirtyFields?: {
    defaultDepartmentId?: boolean;
    workCycleId?: boolean;
    secondaryWorkCycleId?: boolean;
  };
}

export interface NormalizedArticleRoutingFields {
  defaultDepartmentId: string | null;
  defaultDepartmentCode: string | null;
  department: string;
  workCycleId: string;
  secondaryWorkCycleId: string;
}

/**
 * Calcola in modo sicuro i campi di Reparto e Cicli da salvare su Firestore dal form BOM:
 * - se il form ha valori validi, li normalizza e li salva;
 * - se un campo NON è stato modificato dall'utente (`dirtyFields[field] !== true`) ed è risultato vuoto,
 *   preserva automaticamente il valore già presente sull'articolo sorgente (zero data-loss);
 * - se l'utente seleziona esplicitamente "Nessuno" (`''` / `NO_DEPARTMENT_VALUE`) o "Nessun ciclo (Manuale)" (`'manual'`),
 *   rispetta la rimozione volontaria.
 */
export function resolveArticleRoutingFieldsForSave(
  input: BuildBomSaveFieldsInput
): NormalizedArticleRoutingFields {
  const {
    formDepartment,
    formWorkCycleId,
    formSecondaryWorkCycleId,
    sourceArticle,
    availableCycles = [],
    availableDepartments = [],
    dirtyFields,
  } = input;

  const sourceMapped = mapArticleToQuickEditForm(
    sourceArticle,
    availableCycles,
    availableDepartments
  );

  // Reparto
  const rawDeptNormalized = normalizeDepartmentCode(
    formDepartment === NO_DEPARTMENT_VALUE ? '' : formDepartment,
    availableDepartments
  );
  const effectiveDept =
    rawDeptNormalized ||
    (dirtyFields?.defaultDepartmentId ? '' : sourceMapped.defaultDepartmentId);

  // Ciclo Predefinito
  const resolvedPrimaryFromForm = resolveCycleIdForSelect(formWorkCycleId, availableCycles);
  const effectivePrimaryCycle =
    resolvedPrimaryFromForm !== NO_CYCLE_VALUE
      ? resolvedPrimaryFromForm
      : dirtyFields?.workCycleId
      ? NO_CYCLE_VALUE
      : sourceMapped.workCycleId;

  // Ciclo Secondario
  const resolvedSecondaryFromForm = resolveCycleIdForSelect(
    formSecondaryWorkCycleId,
    availableCycles
  );
  const effectiveSecondaryCycle =
    resolvedSecondaryFromForm !== NO_CYCLE_VALUE
      ? resolvedSecondaryFromForm
      : dirtyFields?.secondaryWorkCycleId
      ? NO_CYCLE_VALUE
      : sourceMapped.secondaryWorkCycleId;

  return {
    defaultDepartmentId: effectiveDept || null,
    defaultDepartmentCode: effectiveDept || null,
    department: effectiveDept || '',
    workCycleId: effectivePrimaryCycle,
    secondaryWorkCycleId: effectiveSecondaryCycle,
  };
}

