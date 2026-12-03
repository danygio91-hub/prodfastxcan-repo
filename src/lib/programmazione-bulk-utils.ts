import type { JobOrder } from '@/types';
import { getJobDisplayStatus } from '@/lib/job-status';
import { isJobEligibleForBomResync } from '@/lib/job-bom-resync';

export const CANCELLED_JOB_STATUSES = [
  'annullata',
  'annullato',
  'cancelled',
  'canceled',
] as const;

export function isCancelledJobStatus(rawStatus?: string | null): boolean {
  const normalized = String(rawStatus || '').toLowerCase().trim();
  return (CANCELLED_JOB_STATUSES as readonly string[]).includes(normalized);
}

export interface BulkSelectionClassification {
  totalSelected: number;
  startableJobs: JobOrder[];
  shippableJobs: JobOrder[];
  restorableJobs: JobOrder[];
  deletableJobs: JobOrder[];
  resyncableJobs: JobOrder[];
  showStartButton: boolean;
  startButtonLabel: string;
  showShipButton: boolean;
  shipButtonLabel: string;
  showRestoreButton: boolean;
  restoreButtonLabel: string;
  showResyncBomButton: boolean;
  resyncBomButtonLabel: string;
}

/**
 * Classifica in modo deterministico le commesse selezionate nella barra azioni massive
 * di Programmazione Commesse, coerentemente con le azioni singole di riga:
 * - startableJobs: solo commesse in stato 'Pianificata' (mai In Produzione, Completato Prod., Spedito o Annullata)
 * - shippableJobs: tutte le commesse non ancora 'Spedito' / 'Annullata'
 * - restorableJobs: commesse in 'In Produzione' o 'Completato Prod.' (coerente con pulsante Undo/RotateCcw di riga)
 * - deletableJobs: solo commesse in stato 'Pianificata'
 * - resyncableJobs (FASE 116): tutte le commesse aperte ('Pianificata' e 'In Produzione')
 */
export function classifyBulkSelection(selectedJobs: JobOrder[]): BulkSelectionClassification {
  const jobs = Array.isArray(selectedJobs) ? selectedJobs : [];
  const startableJobs: JobOrder[] = [];
  const shippableJobs: JobOrder[] = [];
  const restorableJobs: JobOrder[] = [];
  const deletableJobs: JobOrder[] = [];
  const resyncableJobs: JobOrder[] = [];

  for (const job of jobs) {
    if (!job) continue;
    if (isCancelledJobStatus(job.status)) {
      continue;
    }

    const displayStatus = getJobDisplayStatus(job);

    if (displayStatus === 'Pianificata') {
      startableJobs.push(job);
      deletableJobs.push(job);
    }

    if (displayStatus !== 'Spedito') {
      shippableJobs.push(job);
    }

    if (displayStatus === 'In Produzione' || displayStatus === 'Completato Prod.') {
      restorableJobs.push(job);
    }

    if (isJobEligibleForBomResync(job)) {
      resyncableJobs.push(job);
    }
  }

  const totalSelected = jobs.length;

  const showStartButton = startableJobs.length > 0;
  const startButtonLabel =
    startableJobs.length > 0 && startableJobs.length < totalSelected
      ? `Avvia (${startableJobs.length})`
      : 'Avvia';

  const showShipButton = shippableJobs.length > 0;
  const shipButtonLabel =
    shippableJobs.length > 0 && shippableJobs.length < totalSelected
      ? `Spedisci (${shippableJobs.length})`
      : 'Spedisci';

  const showRestoreButton = startableJobs.length === 0 && restorableJobs.length > 0;
  const restoreButtonLabel =
    restorableJobs.length > 0 && restorableJobs.length < totalSelected
      ? `Ripristina (${restorableJobs.length})`
      : 'Ripristina';

  const showResyncBomButton = resyncableJobs.length > 0;
  const resyncBomButtonLabel =
    resyncableJobs.length > 0 && resyncableJobs.length < totalSelected
      ? `Riallinea BOM (${resyncableJobs.length})`
      : 'Riallinea BOM';

  return {
    totalSelected,
    startableJobs,
    shippableJobs,
    restorableJobs,
    deletableJobs,
    resyncableJobs,
    showStartButton,
    startButtonLabel,
    showShipButton,
    shipButtonLabel,
    showRestoreButton,
    restoreButtonLabel,
    showResyncBomButton,
    resyncBomButtonLabel,
  };
}

