import type {
  Article,
  BillOfMaterialsItem,
  JobBillOfMaterialsItem,
  JobOrder,
  RawMaterial,
  UnitOfMeasure,
} from '@/types';
import type { GlobalSettings } from '@/lib/settings-types';
import { computeJobBOMItemSnapshot } from '@/lib/inventory-utils';
import { getJobDisplayStatus } from '@/lib/job-status';

const CANCELLED_STATUS_SET = new Set([
  'annullata',
  'annullato',
  'cancelled',
  'canceled',
]);

export type JobBomResyncSkipReason =
  | 'job_closed'
  | 'article_not_found'
  | 'empty_article_bom';

export interface BuildResyncedJobBomParams {
  job: Partial<JobOrder>;
  article: Partial<Article> | null | undefined;
  rawMaterials: RawMaterial[];
  globalSettings?: Partial<GlobalSettings> | null;
  preserveManualItems?: boolean;
}

export interface JobBomResyncEvaluation {
  eligible: boolean;
  skipReason?: JobBomResyncSkipReason;
  changed: boolean;
  nextBom: JobBillOfMaterialsItem[];
  addedCount: number;
  updatedCount: number;
  removedCount: number;
  preservedWithdrawnCount: number;
  preservedManualCount: number;
}

function normalizeComponentCode(code: unknown): string {
  return String(code ?? '').trim().toUpperCase();
}

function normalizeCutKey(val: unknown): string {
  if (val === null || val === undefined || val === '' || val === 0) return 'NO_CUT';
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? String(Number(num.toFixed(4))) : 'NO_CUT';
}

function normalizeOptionalNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? Number(num.toFixed(4)) : null;
}

function normalizeNumericMetric(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Number(num.toFixed(4));
}

function isItemWithdrawn(item: Partial<JobBillOfMaterialsItem> | null | undefined): boolean {
  if (!item) return false;
  return item.status === 'withdrawn' || item.withdrawn === true;
}

/**
 * SSoT di idoneità al riallineamento BOM (FASE 116):
 * consente il riallineamento su tutte le commesse APERTE ('Pianificata' e 'In Produzione'),
 * escludendo commesse concluse ('Completato Prod.', 'Spedito') o 'Annullata'.
 */
export function isJobEligibleForBomResync(
  job: Partial<JobOrder> | null | undefined
): boolean {
  if (!job) return false;
  const rawStatus = String(job.status || '').toLowerCase().trim();
  if (CANCELLED_STATUS_SET.has(rawStatus)) {
    return false;
  }
  const displayStatus = getJobDisplayStatus(job as JobOrder);
  return displayStatus === 'Pianificata' || displayStatus === 'In Produzione';
}

/**
 * Estrae in ordine di priorità tutti i candidati codice articolo presenti sul documento commessa
 * (compatibile con commesse standard, importate e manuali).
 */
export function extractJobArticleCandidateCodes(
  job: Partial<JobOrder> | null | undefined
): string[] {
  if (!job) return [];
  const rawCandidates = [
    (job as any).articleCode,
    (job as any).articolo,
    job.details,
    (job as any).articleId,
  ];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const candidate of rawCandidates) {
    const normalized = String(candidate ?? '').trim().toUpperCase();
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      unique.push(normalized);
    }
  }
  return unique;
}

export function extractJobArticleCode(
  job: Partial<JobOrder> | null | undefined
): string {
  return extractJobArticleCandidateCodes(job)[0] || '';
}

/**
 * Sanitizza una riga BOM per scrittura sicura su Firestore (nessun valore `undefined`).
 */
export function sanitizeJobBomItemForFirestore(
  item: JobBillOfMaterialsItem
): JobBillOfMaterialsItem {
  const normalizedCut = normalizeOptionalNumber(item.lunghezzaTaglioMm);
  const normalizedScrap = normalizeOptionalNumber(item.scrapPercentage);
  const fabbisognoTotale = normalizeNumericMetric(item.fabbisognoTotale);
  const fabbisognoNetto = normalizeNumericMetric(
    item.fabbisognoNetto ?? item.fabbisognoTotale
  );
  const pesoStimato = normalizeNumericMetric(item.pesoStimato);
  const pesoNettoStimato = normalizeNumericMetric(
    item.pesoNettoStimato ?? item.pesoStimato
  );

  const sanitized: JobBillOfMaterialsItem = {
    component: normalizeComponentCode(item.component),
    unit: (item.unit || 'n') as UnitOfMeasure,
    quantity: Number(item.quantity) || 0,
    note: typeof item.note === 'string' ? item.note.trim() : '',
    scrapPercentage: normalizedScrap,
    status: item.status || 'pending',
    withdrawn: Boolean(item.withdrawn || item.status === 'withdrawn'),
    isFromTemplate: item.isFromTemplate !== false,
    fabbisognoTotale,
    fabbisognoNetto,
    pesoStimato,
    pesoNettoStimato,
  };

  if (normalizedCut !== null) {
    sanitized.lunghezzaTaglioMm = normalizedCut;
  }

  return sanitized;
}

function areBomItemsEquivalent(
  a: Partial<JobBillOfMaterialsItem> | null | undefined,
  b: Partial<JobBillOfMaterialsItem> | null | undefined
): boolean {
  if (!a || !b) return false;
  return (
    normalizeComponentCode(a.component) === normalizeComponentCode(b.component) &&
    String(a.unit || 'n').toLowerCase() === String(b.unit || 'n').toLowerCase() &&
    normalizeNumericMetric(a.quantity) === normalizeNumericMetric(b.quantity) &&
    normalizeCutKey(a.lunghezzaTaglioMm) === normalizeCutKey(b.lunghezzaTaglioMm) &&
    (normalizeOptionalNumber(a.scrapPercentage) ?? 0) ===
      (normalizeOptionalNumber(b.scrapPercentage) ?? 0) &&
    String(a.note ?? '').trim() === String(b.note ?? '').trim() &&
    (a.status || 'pending') === (b.status || 'pending') &&
    Boolean(a.withdrawn || a.status === 'withdrawn') ===
      Boolean(b.withdrawn || b.status === 'withdrawn') &&
    (a.isFromTemplate !== false) === (b.isFromTemplate !== false) &&
    normalizeNumericMetric(a.fabbisognoTotale) ===
      normalizeNumericMetric(b.fabbisognoTotale) &&
    normalizeNumericMetric(a.fabbisognoNetto ?? a.fabbisognoTotale) ===
      normalizeNumericMetric(b.fabbisognoNetto ?? b.fabbisognoTotale) &&
    normalizeNumericMetric(a.pesoStimato) === normalizeNumericMetric(b.pesoStimato) &&
    normalizeNumericMetric(a.pesoNettoStimato ?? a.pesoStimato) ===
      normalizeNumericMetric(b.pesoNettoStimato ?? b.pesoStimato)
  );
}

export function areJobBomsEquivalent(
  left: Partial<JobBillOfMaterialsItem>[] | null | undefined,
  right: Partial<JobBillOfMaterialsItem>[] | null | undefined
): boolean {
  const a = Array.isArray(left) ? left : [];
  const b = Array.isArray(right) ? right : [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!areBomItemsEquivalent(a[i], b[i])) return false;
  }
  return true;
}

/**
 * Motore puro SSoT (FASE 116) per riallineare la BOM di una commessa aperta
 * partendo dalla distinta base corrente dell'articolo in anagrafica:
 * - Usa `computeJobBOMItemSnapshot` (stesso calcolo lordo/netto/scarto/pesi di MRP e ODL).
 * - Supporta più righe con lo stesso codice componente e lunghezze di taglio diverse.
 * - Preserva `status` e `withdrawn` sui componenti già impegnati/prelevati in officina.
 * - Rimuove i vecchi componenti template/legacy eliminati dall'anagrafica (eccetto quelli già prelevati,
 *   che vengono preservati per salvaguardare la tracciabilità di magazzino).
 * - Preserva gli eventuali componenti aggiunti esplicitamente a mano sulla commessa (`isFromTemplate === false`).
 */
export function buildResyncedJobBom({
  job,
  article,
  rawMaterials,
  globalSettings = null,
  preserveManualItems = true,
}: BuildResyncedJobBomParams): JobBomResyncEvaluation {
  const currentBom: JobBillOfMaterialsItem[] = Array.isArray(job?.billOfMaterials)
    ? job.billOfMaterials
    : [];

  if (!isJobEligibleForBomResync(job)) {
    return {
      eligible: false,
      skipReason: 'job_closed',
      changed: false,
      nextBom: currentBom,
      addedCount: 0,
      updatedCount: 0,
      removedCount: 0,
      preservedWithdrawnCount: 0,
      preservedManualCount: 0,
    };
  }

  if (!article) {
    return {
      eligible: false,
      skipReason: 'article_not_found',
      changed: false,
      nextBom: currentBom,
      addedCount: 0,
      updatedCount: 0,
      removedCount: 0,
      preservedWithdrawnCount: 0,
      preservedManualCount: 0,
    };
  }

  const validArticleBom: Array<
    Partial<BillOfMaterialsItem> & {
      component: string;
      quantity: number;
      unit: UnitOfMeasure;
    }
  > = (Array.isArray(article.billOfMaterials) ? article.billOfMaterials : [])
    .filter((item) => item && normalizeComponentCode(item.component).length > 0)
    .map((item) => ({
      ...item,
      component: normalizeComponentCode(item.component),
      unit: (item.unit || 'n') as UnitOfMeasure,
      quantity: Number(item.quantity) || 0,
    }));

  if (validArticleBom.length === 0) {
    return {
      eligible: false,
      skipReason: 'empty_article_bom',
      changed: false,
      nextBom: currentBom,
      addedCount: 0,
      updatedCount: 0,
      removedCount: 0,
      preservedWithdrawnCount: 0,
      preservedManualCount: 0,
    };
  }

  const jobQta = Number(job.qta ?? (job as any).qty ?? job.qtaRichiesta ?? 0);

  const currentByCompositeKey = new Map<string, JobBillOfMaterialsItem>();
  const currentPairCounts = new Map<string, number>();
  const currentBucketsByComp = new Map<string, JobBillOfMaterialsItem[]>();

  for (const item of currentBom) {
    const compCode = normalizeComponentCode(item?.component);
    if (!compCode) continue;
    const cutKey = normalizeCutKey(item?.lunghezzaTaglioMm);
    const basePair = `${compCode}__${cutKey}`;
    const occIdx = currentPairCounts.get(basePair) || 0;
    currentPairCounts.set(basePair, occIdx + 1);
    currentByCompositeKey.set(`${basePair}__${occIdx}`, item);

    const bucket = currentBucketsByComp.get(compCode) || [];
    bucket.push(item);
    currentBucketsByComp.set(compCode, bucket);
  }

  const consumedCurrentItems = new Set<JobBillOfMaterialsItem>();
  const articlePairCounts = new Map<string, number>();
  const nextBom: JobBillOfMaterialsItem[] = [];

  let addedCount = 0;
  let updatedCount = 0;
  let removedCount = 0;
  let preservedWithdrawnCount = 0;
  let preservedManualCount = 0;

  // 1. Ricostruisci tutte le righe dalla distinta base di anagrafica preservando stati di prelievo
  for (const artItem of validArticleBom) {
    const compCode = artItem.component;
    const cutKey = normalizeCutKey(artItem.lunghezzaTaglioMm);
    const basePair = `${compCode}__${cutKey}`;
    const occIdx = articlePairCounts.get(basePair) || 0;
    articlePairCounts.set(basePair, occIdx + 1);

    let matchedExisting = currentByCompositeKey.get(`${basePair}__${occIdx}`);
    if (!matchedExisting || consumedCurrentItems.has(matchedExisting)) {
      const bucket = currentBucketsByComp.get(compCode) || [];
      matchedExisting = bucket.find((candidate) => !consumedCurrentItems.has(candidate));
    }

    if (matchedExisting) {
      consumedCurrentItems.add(matchedExisting);
    }

    const rawSnapshot = computeJobBOMItemSnapshot({
      jobQta,
      bomItem: artItem,
      rawMaterials,
      globalSettings,
      status: matchedExisting?.status || 'pending',
      withdrawn: Boolean(matchedExisting?.withdrawn || matchedExisting?.status === 'withdrawn'),
      isFromTemplate: true,
    });

    const sanitizedSnapshot = sanitizeJobBomItemForFirestore(rawSnapshot);
    nextBom.push(sanitizedSnapshot);

    if (!matchedExisting) {
      addedCount += 1;
    } else if (!areBomItemsEquivalent(matchedExisting, sanitizedSnapshot)) {
      updatedCount += 1;
    }
  }

  // 2. Gestione righe non più presenti in anagrafica
  for (const existingItem of currentBom) {
    if (consumedCurrentItems.has(existingItem)) continue;
    const compCode = normalizeComponentCode(existingItem?.component);
    if (!compCode) continue;

    const isExplicitlyManual = existingItem.isFromTemplate === false;
    const alreadyWithdrawn = isItemWithdrawn(existingItem);

    if ((preserveManualItems && isExplicitlyManual) || alreadyWithdrawn) {
      const recalculated = sanitizeJobBomItemForFirestore(
        computeJobBOMItemSnapshot({
          jobQta,
          bomItem: {
            ...existingItem,
            component: compCode,
            unit: (existingItem.unit || 'n') as UnitOfMeasure,
            quantity: Number(existingItem.quantity) || 0,
          },
          rawMaterials,
          globalSettings,
          status: existingItem.status || (alreadyWithdrawn ? 'withdrawn' : 'pending'),
          withdrawn: Boolean(alreadyWithdrawn),
          isFromTemplate: isExplicitlyManual ? false : existingItem.isFromTemplate !== false,
        })
      );
      nextBom.push(recalculated);
      if (isExplicitlyManual) {
        preservedManualCount += 1;
      } else {
        preservedWithdrawnCount += 1;
      }
      if (!areBomItemsEquivalent(existingItem, recalculated)) {
        updatedCount += 1;
      }
    } else {
      removedCount += 1;
    }
  }

  const changed = !areJobBomsEquivalent(currentBom, nextBom);

  return {
    eligible: true,
    changed,
    nextBom,
    addedCount,
    updatedCount,
    removedCount,
    preservedWithdrawnCount,
    preservedManualCount,
  };
}

