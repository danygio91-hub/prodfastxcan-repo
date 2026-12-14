/**
 * Helper puri per selezione, deduplicazione, ordinamento e timeout della stampa ODL multipla (FASE 140).
 */

export function deduplicateJobIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of ids) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

export function toggleSelectedJobId(
  prevIds: readonly string[],
  jobId: string,
  checked?: boolean
): string[] {
  const cleanPrev = deduplicateJobIds(prevIds);
  const cleanId = typeof jobId === 'string' ? jobId.trim() : '';
  if (!cleanId) return cleanPrev;

  const isCurrentlySelected = cleanPrev.includes(cleanId);
  const shouldSelect = typeof checked === 'boolean' ? checked : !isCurrentlySelected;

  if (shouldSelect) {
    return isCurrentlySelected ? cleanPrev : [...cleanPrev, cleanId];
  }
  return cleanPrev.filter((id) => id !== cleanId);
}

export interface BulkPrintSelectionResult<T extends { id: string }> {
  orderedSelectedJobs: T[];
  deduplicatedIds: string[];
  visibleSelectedCount: number;
  hiddenByFilterCount: number;
}

export function resolveBulkPrintSelection<T extends { id: string }>(params: {
  selectedJobIds: readonly string[];
  visibleSortedJobs: readonly T[];
  allJobs: readonly T[];
}): BulkPrintSelectionResult<T> {
  const uniqueSelectedIds = deduplicateJobIds(params.selectedJobIds);
  if (uniqueSelectedIds.length === 0) {
    return {
      orderedSelectedJobs: [],
      deduplicatedIds: [],
      visibleSelectedCount: 0,
      hiddenByFilterCount: 0,
    };
  }

  const selectedSet = new Set(uniqueSelectedIds);
  const seenIds = new Set<string>();
  const orderedSelectedJobs: T[] = [];

  for (const job of params.visibleSortedJobs) {
    if (!job?.id || !selectedSet.has(job.id) || seenIds.has(job.id)) continue;
    seenIds.add(job.id);
    orderedSelectedJobs.push(job);
  }

  const visibleSelectedCount = orderedSelectedJobs.length;

  const allJobsById = new Map<string, T>();
  for (const job of params.allJobs) {
    if (job?.id && selectedSet.has(job.id) && !seenIds.has(job.id) && !allJobsById.has(job.id)) {
      allJobsById.set(job.id, job);
    }
  }

  for (const id of uniqueSelectedIds) {
    if (seenIds.has(id)) continue;
    const hiddenJob = allJobsById.get(id);
    if (hiddenJob) {
      seenIds.add(id);
      orderedSelectedJobs.push(hiddenJob);
    }
  }

  const hiddenByFilterCount = orderedSelectedJobs.length - visibleSelectedCount;

  return {
    orderedSelectedJobs,
    deduplicatedIds: orderedSelectedJobs.map((j) => j.id),
    visibleSelectedCount,
    hiddenByFilterCount,
  };
}

export function computeOdlMountTimeoutMs(
  expectedTemplateCount: number,
  explicitTimeoutMs?: number
): number {
  const safeCount = Math.max(1, Math.floor(Number(expectedTemplateCount) || 1));
  const proportional = Math.max(4000, safeCount * 400);
  if (
    typeof explicitTimeoutMs === 'number' &&
    Number.isFinite(explicitTimeoutMs) &&
    explicitTimeoutMs > 0
  ) {
    return Math.max(proportional, Math.floor(explicitTimeoutMs));
  }
  return proportional;
}

export function computeOdlImageDecodeTimeoutMs(
  imageCount: number,
  explicitTimeoutMs?: number
): number {
  const safeImages = Math.max(0, Math.floor(Number(imageCount) || 0));
  const proportional = Math.min(12000, Math.max(2000, safeImages * 300));
  if (
    typeof explicitTimeoutMs === 'number' &&
    Number.isFinite(explicitTimeoutMs) &&
    explicitTimeoutMs > proportional
  ) {
    return Math.min(12000, Math.floor(explicitTimeoutMs));
  }
  return proportional;
}

export function isOdlBatchContainerReady(params: {
  expectedTemplateCount: number;
  totalTemplateRootCount: number;
  readyTemplateRootCount: number;
  pendingMeasureCount: number;
  livePageCount: number;
}): boolean {
  const expected = Math.max(1, Math.floor(Number(params.expectedTemplateCount) || 1));
  return Boolean(
    params.totalTemplateRootCount >= expected &&
      params.readyTemplateRootCount >= expected &&
      params.readyTemplateRootCount === params.totalTemplateRootCount &&
      params.pendingMeasureCount === 0 &&
      params.livePageCount >= expected
  );
}

