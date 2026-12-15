import type { JobOrder, JobPhase, OverallStatus, WorkGroup } from '@/types';
import {
  isFinishingPhase,
  isPreparationPhase,
  isProductionPhase,
  resolvePhaseMacroArea,
  type PhaseTypeConfig,
} from './phase-utils';
import { parseRobustDate } from './utils';

export type PhaseAreaTag = 'MAG' | 'PROD' | 'FIN' | 'EST';

export interface PhaseQuickSummary {
  status: JobPhase['status'];
  areaTag: PhaseAreaTag;
  closedMs: number;
  liveMs: number;
  totalMs: number;
  openPeriodsCount: number;
  totalPeriodsCount: number;
  operatorIds: string[];
  activeOperatorIds: string[];
  formattedClosed: string;
  formattedLive: string;
  formattedTotal: string;
}

export interface ReopenEligibility {
  allowed: boolean;
  reason?: string;
}

const ARCHIVED_OR_SHIPPED_STATUSES = new Set([
  'spedito',
  'spedita',
  'shipped',
  'archiviato',
  'archiviata',
  'archived',
  'annullato',
  'annullata',
  'cancelled',
  'canceled',
]);

/**
 * Restituisce true se la commessa è attualmente LIVE in officina:
 * - ha almeno una fase con `status === 'in-progress'`, oppure
 * - ha almeno un `workPeriod` con `start` valido (parsabile via `parseRobustDate`) e `end == null`.
 */
export function isJobLive(
  job: Pick<JobOrder | WorkGroup, 'phases'> | null | undefined
): boolean {
  const phases = job?.phases;
  if (!Array.isArray(phases) || phases.length === 0) {
    return false;
  }

  return phases.some((phase) => {
    if (!phase) return false;
    if (phase.status === 'in-progress') {
      return true;
    }
    const periods = phase.workPeriods;
    if (!Array.isArray(periods) || periods.length === 0) {
      return false;
    }
    return periods.some((wp) => {
      if (!wp) return false;
      const isOpen = wp.end === null || wp.end === undefined || wp.end === '';
      if (!isOpen) return false;
      return parseRobustDate(wp.start) !== null;
    });
  });
}

/**
 * Formatta una durata in millisecondi in formato compatto leggibile (es. `0m`, `45s`, `14m`, `1h 25m`).
 * Garantisce di non produrre mai `NaN`.
 */
export function formatQuickDurationMs(rawMs: number | null | undefined): string {
  const safeMs = typeof rawMs === 'number' && Number.isFinite(rawMs) && rawMs > 0 ? rawMs : 0;
  if (safeMs <= 0) return '0m';

  const totalSeconds = Math.floor(safeMs / 1000);
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const totalMinutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours <= 0) {
    return `${minutes}m`;
  }
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h 0m`;
}

/**
 * Restituisce un tag sintetico di area per la visualizzazione della fase in modale:
 * `MAG` (Preparazione), `PROD` (Produzione), `FIN` (Finitura/Qualità/Imballo), `EST` (Esterna).
 */
export function getPhaseAreaTag(
  phaseType: string | undefined,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): PhaseAreaTag {
  const area = resolvePhaseMacroArea(phaseType, phaseTypes);
  if (area === 'PREPARAZIONE') return 'MAG';
  if (area === 'QLTY_PACK') return 'FIN';
  if (area === 'ESTERNA') return 'EST';
  return 'PROD';
}

/**
 * Calcola durata chiusa, eventuale durata live (per periodi con `end == null`), durata totale,
 * operatori coinvolti e stato della singola fase usando esclusivamente `parseRobustDate` (mai `NaN`).
 */
export function computePhaseQuickSummary(
  phase: Partial<JobPhase> | null | undefined,
  nowMs: number = Date.now(),
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): PhaseQuickSummary {
  const safeNowMs = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const status: JobPhase['status'] = (phase?.status as JobPhase['status']) || 'pending';
  const areaTag = getPhaseAreaTag(phase?.type, phaseTypes);
  const periods = Array.isArray(phase?.workPeriods) ? phase.workPeriods : [];

  let closedMs = 0;
  let liveMs = 0;
  let openPeriodsCount = 0;
  const operatorIdSet = new Set<string>();
  const activeOperatorIdSet = new Set<string>();

  for (const wp of periods) {
    if (!wp || typeof wp !== 'object') continue;

    const opId = typeof wp.operatorId === 'string' ? wp.operatorId.trim() : '';
    if (opId) {
      operatorIdSet.add(opId);
    }

    const startDate = parseRobustDate(wp.start);
    if (!startDate) continue;

    const isOpen = wp.end === null || wp.end === undefined || wp.end === '';
    if (isOpen) {
      openPeriodsCount += 1;
      if (opId) {
        activeOperatorIdSet.add(opId);
      }
      const delta = safeNowMs - startDate.getTime();
      if (Number.isFinite(delta) && delta > 0) {
        liveMs += delta;
      }
      continue;
    }

    const endDate = parseRobustDate(wp.end);
    if (!endDate) continue;
    const delta = endDate.getTime() - startDate.getTime();
    if (Number.isFinite(delta) && delta > 0) {
      closedMs += delta;
    }
  }

  const totalMs = closedMs + liveMs;

  return {
    status,
    areaTag,
    closedMs,
    liveMs,
    totalMs,
    openPeriodsCount,
    totalPeriodsCount: periods.length,
    operatorIds: Array.from(operatorIdSet),
    activeOperatorIds: Array.from(activeOperatorIdSet),
    formattedClosed: formatQuickDurationMs(closedMs),
    formattedLive: formatQuickDurationMs(liveMs),
    formattedTotal: formatQuickDurationMs(totalMs),
  };
}

/**
 * Calcola la durata in millisecondi di un singolo `workPeriod` (mai `NaN`).
 */
export function computeWorkPeriodDurationMs(
  start: unknown,
  end: unknown,
  nowMs: number = Date.now()
): number {
  const startDate = parseRobustDate(start);
  if (!startDate) return 0;

  const isOpen = end === null || end === undefined || end === '';
  const endMs = isOpen
    ? (typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now())
    : (parseRobustDate(end)?.getTime() ?? NaN);

  if (!Number.isFinite(endMs)) return 0;
  const diff = endMs - startDate.getTime();
  return Number.isFinite(diff) && diff > 0 ? diff : 0;
}

/**
 * Verifica se una fase di una commessa può essere riaperta da Admin (da `completed` a `paused`).
 * Blocca in modo pulito commesse spedite/archiviate/annullate, in gruppo o fasi non `completed`.
 */
export function checkPhaseReopenEligibility(
  job: Pick<JobOrder, 'status' | 'packingListId' | 'workGroupId'> | null | undefined,
  phase: Pick<JobPhase, 'status'> | null | undefined
): ReopenEligibility {
  if (!job) {
    return { allowed: false, reason: 'Commessa non trovata.' };
  }
  const statusLower = String(job.status || '').toLowerCase().trim();
  if (Boolean(job.packingListId) || ARCHIVED_OR_SHIPPED_STATUSES.has(statusLower) || statusLower.includes('spedit')) {
    return {
      allowed: false,
      reason: 'Impossibile riaprire fasi su una commessa già spedita, archiviata o annullata.',
    };
  }
  if (job.workGroupId) {
    return {
      allowed: false,
      reason: `Commessa nel gruppo ${job.workGroupId}: gestire lo stato dal gruppo commesse.`,
    };
  }
  if (!phase) {
    return { allowed: false, reason: 'Fase non trovata.' };
  }
  if (phase.status !== 'completed') {
    return {
      allowed: false,
      reason: `La fase non è completata (stato attuale: ${phase.status || 'sconosciuto'}).`,
    };
  }
  return { allowed: true };
}

/**
 * Determina in modo deterministico lo stato globale canonico (`OverallStatus`) di una commessa
 * dopo che una fase `completed` viene riaperta in `paused`.
 * Non restituisce mai stati legacy (`'completed'`, `'In Pianificazione'`, `'In Lavorazione'`, `'closed'`).
 */
export function computeJobStatusAfterPhaseReopen(
  phases: ReadonlyArray<JobPhase>,
  _currentStatus?: string | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): OverallStatus {
  if (!Array.isArray(phases) || phases.length === 0) {
    return 'DA_INIZIARE';
  }

  const requiredPhases = phases.filter((p) => !p.postponed);
  if (
    requiredPhases.length > 0 &&
    requiredPhases.every((p) => p.status === 'completed' || p.status === 'skipped')
  ) {
    return 'CHIUSO';
  }

  const preparationPhases = phases.filter((p) => isPreparationPhase(p.type, phaseTypes));
  const productionPhases = phases.filter((p) => isProductionPhase(p.type, phaseTypes));
  const finishingPhases = phases.filter((p) => isFinishingPhase(p.type, phaseTypes));

  const mandatoryPrepPhases = preparationPhases.filter((p) => !p.postponed && !p.isIndependent);
  const allMandatoryPrepDone =
    mandatoryPrepPhases.length === 0 ||
    mandatoryPrepPhases.every((p) => p.status === 'completed' || p.status === 'skipped');

  // 1. Se una fase di preparazione obbligatoria non è completata (es. riaperta in paused)
  if (!allMandatoryPrepDone) {
    const hasProductionLiveNow = productionPhases.some((p) => p.status === 'in-progress');
    return hasProductionLiveNow ? 'IN_PRODUZIONE' : 'IN_PREPARAZIONE';
  }

  // 2. Commessa solo preparazione (senza produzione né finitura) con almeno una fase aperta/in pausa
  if (productionPhases.length === 0 && finishingPhases.length === 0) {
    const anyPrepActiveOrPaused = preparationPhases.some(
      (p) => p.status === 'in-progress' || p.status === 'paused'
    );
    return anyPrepActiveOrPaused ? 'IN_PREPARAZIONE' : 'DA_INIZIARE';
  }

  // 3. Preparazione obbligatoria completata: controlliamo le fasi di produzione
  const requiredProdPhases = productionPhases.filter((p) => !p.postponed);
  const allProductionDone =
    requiredProdPhases.length === 0 ||
    requiredProdPhases.every((p) => p.status === 'completed' || p.status === 'skipped');

  if (!allProductionDone) {
    const anyProdStarted = requiredProdPhases.some(
      (p) => p.status === 'in-progress' || p.status === 'paused' || p.status === 'completed'
    );
    return anyProdStarted ? 'IN_PRODUZIONE' : 'PRONTO_PROD';
  }

  // 4. Preparazione e Produzione completate: resta aperta una fase di Finitura (QLTY_PACK) o una prep indipendente
  const anyFinishingPausedOrLive = finishingPhases.some(
    (p) => p.status === 'paused' || p.status === 'in-progress'
  );
  if (anyFinishingPausedOrLive) {
    return 'IN_PRODUZIONE';
  }

  const anyPrepPausedOrLive = preparationPhases.some(
    (p) => p.status === 'paused' || p.status === 'in-progress'
  );
  if (anyPrepPausedOrLive && productionPhases.length === 0) {
    return 'IN_PREPARAZIONE';
  }

  if (finishingPhases.some((p) => p.status === 'pending')) {
    return productionPhases.length > 0 ? 'FINE_PRODUZIONE' : 'PRONTO_PROD';
  }

  return 'IN_PRODUZIONE';
}

/**
 * FASE 142-C: Formatta millisecondi in formato `HH:mm:ss` senza produrre mai `NaN`.
 */
export function formatDurationHmsSafe(rawMs: number | null | undefined): string {
  const safeMs = typeof rawMs === 'number' && Number.isFinite(rawMs) && rawMs > 0 ? rawMs : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export type QuickDetailSubModalKind = 'edit' | 'time-report' | 'odl-preview';

export interface QuickDetailNavigationState {
  quickDetailJobId: string | null;
  returnToQuickDetailJobId: string | null;
  activeSubModal: QuickDetailSubModalKind | null;
  activeSubModalJobId: string | null;
}

export const INITIAL_QUICK_DETAIL_NAV_STATE: QuickDetailNavigationState = {
  quickDetailJobId: null,
  returnToQuickDetailJobId: null,
  activeSubModal: null,
  activeSubModalJobId: null,
};

/**
 * Apre la Scheda Rapida Commessa direttamente dalla tabella.
 */
export function openQuickDetailModal(
  _state: QuickDetailNavigationState,
  jobId: string
): QuickDetailNavigationState {
  return {
    quickDetailJobId: jobId,
    returnToQuickDetailJobId: null,
    activeSubModal: null,
    activeSubModalJobId: null,
  };
}

/**
 * Chiude la Scheda Rapida Commessa senza alcun sub-modale attivo.
 */
export function closeQuickDetailModal(
  state: QuickDetailNavigationState
): QuickDetailNavigationState {
  return {
    ...state,
    quickDetailJobId: null,
  };
}

/**
 * Apre Modifica Commessa o Anteprima ODL direttamente dalla riga tabella:
 * `returnToQuickDetailJobId` resta `null`, così alla chiusura si torna alla tabella.
 */
export function openSubModalFromTable(
  _state: QuickDetailNavigationState,
  kind: QuickDetailSubModalKind,
  jobId: string
): QuickDetailNavigationState {
  return {
    quickDetailJobId: null,
    returnToQuickDetailJobId: null,
    activeSubModal: kind,
    activeSubModalJobId: jobId,
  };
}

/**
 * Apre Report Tempi / Modifica Commessa / Anteprima ODL partendo dalla Scheda Commessa:
 * chiude temporaneamente la Scheda Commessa (evitando doppi Radix Dialog sovrapposti)
 * e registra `returnToQuickDetailJobId` per il rientro automatico alla chiusura.
 */
export function openSubModalFromQuickDetail(
  _state: QuickDetailNavigationState,
  kind: QuickDetailSubModalKind,
  jobId: string
): QuickDetailNavigationState {
  return {
    quickDetailJobId: null,
    returnToQuickDetailJobId: jobId,
    activeSubModal: kind,
    activeSubModalJobId: jobId,
  };
}

/**
 * Chiude il sub-modale attivo (su Salva, Annulla, Torna alla Scheda, X o ESC):
 * se proveniva dalla Scheda Commessa, la riapre automaticamente sul medesimo jobId;
 * se proveniva dalla tabella, torna semplicemente alla tabella.
 */
export function closeSubModalAndRestoreQuickDetail(
  state: QuickDetailNavigationState
): QuickDetailNavigationState {
  return {
    quickDetailJobId: state.returnToQuickDetailJobId,
    returnToQuickDetailJobId: null,
    activeSubModal: null,
    activeSubModalJobId: null,
  };
}

/**
 * Se un'operazione di Modifica Commessa rinomina il Document ID della commessa,
 * mantiene allineati tutti i puntatori dello stack di navigazione.
 */
export function remapQuickDetailNavigationJobId(
  state: QuickDetailNavigationState,
  oldJobId: string,
  newJobId: string
): QuickDetailNavigationState {
  if (!oldJobId || !newJobId || oldJobId === newJobId) return state;
  return {
    quickDetailJobId: state.quickDetailJobId === oldJobId ? newJobId : state.quickDetailJobId,
    returnToQuickDetailJobId:
      state.returnToQuickDetailJobId === oldJobId ? newJobId : state.returnToQuickDetailJobId,
    activeSubModal: state.activeSubModal,
    activeSubModalJobId:
      state.activeSubModalJobId === oldJobId ? newJobId : state.activeSubModalJobId,
  };
}

