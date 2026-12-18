import type { JobOrder } from '@/types';
import { parseRobustDate } from './utils';

export interface PackingJobAllocation {
  jobId: string;
  quantity: number;
}

export interface AllocatedPackingJobItem {
  jobId: string;
  quantity: number;
  weight: number;
  packages: number;
}

/**
 * Stati commessa direttamente candidabili alla vista Packing List (query mirata, zero full-scan).
 */
export const PACKING_ELIGIBLE_STATUSES = [
  'QLTY_PACK',
  'QLTY & PACK',
  'FINE_PRODUZIONE',
  'FINE PRODUZIONE',
  'FINE PROD.',
  'PRONTO_PROD',
  'PRONTO PROD.',
  'Pronto per Produzione',
  'Pronto per Finitura',
] as const;

const PACKING_TERMINAL_OR_CANCELLED_STATUSES = new Set([
  'SPEDITA',
  'SPEDITO',
  'SHIPPED',
  'CHIUSO',
  'COMPLETED',
  'CLOSED',
  'ANNULLATA',
  'ANNULLATO',
  'CANCELLED',
]);

const PACKING_BLOCKED_ON_SHIP_STATUSES = new Set([
  'SPEDITA',
  'SPEDITO',
  'SHIPPED',
  'ANNULLATA',
  'ANNULLATO',
  'CANCELLED',
]);

/**
 * Alloca quantità reali, peso e colli sulle commesse di una riga Packing:
 * - Ogni commessa mantiene la propria quantità effettiva (mai `totalQty / jobIds.length`);
 * - Il peso reale della riga è ripartito proporzionalmente con resto sull'ultima riga in modo che la somma sia esattamente `actualWeightKg` (zero moltiplicazioni 3×);
 * - Il numero di colli della riga è associato a livello di bolla/gruppo (sul capofila) senza duplicarlo sulle altre commesse del gruppo.
 */
export function allocatePackingRowItems(params: {
  jobAllocations: ReadonlyArray<PackingJobAllocation>;
  actualWeightKg: number;
  numberOfPackages: number;
}): AllocatedPackingJobItem[] {
  const validAllocations = (params.jobAllocations || []).filter((a) => Boolean(a?.jobId));
  if (validAllocations.length === 0) return [];

  const totalWeight = Number.isFinite(Number(params.actualWeightKg))
    ? Math.max(0, Number(Number(params.actualWeightKg).toFixed(2)))
    : 0;
  const totalPackages = Number.isFinite(Number(params.numberOfPackages))
    ? Math.max(0, Math.round(Number(params.numberOfPackages)))
    : 0;

  const quantities = validAllocations.map((a) => Math.max(0, Number(a.quantity || 0)));
  const totalQty = quantities.reduce((acc, q) => acc + q, 0);

  let allocatedWeightSum = 0;

  return validAllocations.map((alloc, idx) => {
    const isLast = idx === validAllocations.length - 1;
    let itemWeight = 0;

    if (totalWeight > 0) {
      if (isLast) {
        itemWeight = Number(Math.max(0, totalWeight - allocatedWeightSum).toFixed(2));
      } else {
        const share =
          totalQty > 0 ? quantities[idx] / totalQty : 1 / validAllocations.length;
        itemWeight = Number((totalWeight * share).toFixed(2));
        allocatedWeightSum = Number((allocatedWeightSum + itemWeight).toFixed(2));
      }
    }

    return {
      jobId: alloc.jobId,
      quantity: quantities[idx],
      weight: itemWeight,
      packages: idx === 0 ? totalPackages : 0,
    };
  });
}

export function isJobBlockedForPackingCreation(status?: string | null): boolean {
  const normalized = String(status || '').trim().toUpperCase();
  return PACKING_BLOCKED_ON_SHIP_STATUSES.has(normalized);
}

/**
 * Verifica in modo deterministico che nessuna commessa selezionata per la spedizione
 * risulti già SPEDITA o ANNULLATA.
 */
export function assertJobsShippableForPacking(
  jobs: ReadonlyArray<Pick<JobOrder, 'id' | 'ordinePF' | 'status'>>
): void {
  for (const job of jobs) {
    if (isJobBlockedForPackingCreation(job.status)) {
      const label = job.ordinePF || job.id;
      throw new Error(
        `Impossibile creare la Packing List: la commessa "${label}" risulta già nello stato "${job.status}".`
      );
    }
  }
}

export function isJobEligibleInPackingList(job: Partial<JobOrder>): boolean {
  const statusUpper = String(job.status || '').trim().toUpperCase();
  if (PACKING_TERMINAL_OR_CANCELLED_STATUSES.has(statusUpper)) {
    return false;
  }
  if (Boolean(job.packingListId)) {
    return false;
  }
  if (job.macroArea === 'QLTY_PACK') {
    return true;
  }
  return PACKING_ELIGIBLE_STATUSES.some((s) => s.toUpperCase() === statusUpper);
}

/**
 * Converte in Date qualsiasi formato data packing list (ISO string, Date, Timestamp Firestore o { _seconds } / { seconds }).
 */
export function parsePackingCreatedAt(value: unknown): Date | null {
  return parseRobustDate(value);
}

export function formatPackingDateTime(value: unknown, locale: string = 'it-IT'): string {
  const d = parsePackingCreatedAt(value);
  return d ? d.toLocaleString(locale) : 'N/D';
}

export function formatPackingDateOnly(value: unknown, locale: string = 'it-IT'): string {
  const d = parsePackingCreatedAt(value);
  return d ? d.toLocaleDateString(locale) : 'N/D';
}

