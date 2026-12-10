import type { JobOrder } from '@/types';
import { getJobDisplayStatus } from '@/lib/job-status';

export const DEFAULT_JOB_MUTATION_SHIELD_TTL_MS = 180_000;

export interface PendingJobMutationEntry {
  jobId: string;
  /** Eventuale vecchio docId sostituito da migrazione/rinomina (es. cambio anno 2027 -> 2026) */
  replacedJobId?: string;
  /** Campi aggiornati (o intero record) da preservare contro snapshot stantii */
  patch: Partial<JobOrder>;
  /** Clock client al momento della registrazione mutazione */
  mutatedAtMs: number;
  /** updatedAt (ms) del record prima della mutazione locale (immune da clock skew) */
  prevServerUpdatedAtMs: number | null;
  /** updatedAt (ms) restituito dal server al completamento della mutazione */
  serverUpdatedAtMs: number | null;
  /** Scadenza finestra di grazia locale */
  expiresAtMs: number;
  /** True se la commessa è stata eliminata localmente */
  deleted?: boolean;
  /** True se la commessa è stata creata localmente (potrebbe mancare in uno snapshot vecchio) */
  created?: boolean;
}

/**
 * Converte in millisecondi epoch un valore `updatedAt` eterogeneo
 * (ISO string, Date, Timestamp Firestore serializzato o numero).
 */
export function parseJobUpdatedAtMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, any>;
    if (typeof obj.toDate === 'function') {
      try {
        const d = obj.toDate();
        if (d instanceof Date) {
          const ms = d.getTime();
          return Number.isFinite(ms) && ms > 0 ? ms : null;
        }
      } catch {
        return null;
      }
    }
    if (typeof obj.seconds === 'number') {
      const nanos = typeof obj.nanoseconds === 'number' ? obj.nanoseconds : 0;
      const ms = obj.seconds * 1000 + Math.floor(nanos / 1_000_000);
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    if (typeof obj._seconds === 'number') {
      const nanos = typeof obj._nanoseconds === 'number' ? obj._nanoseconds : 0;
      const ms = obj._seconds * 1000 + Math.floor(nanos / 1_000_000);
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
  }
  return null;
}

/**
 * Guardia monotonica per richieste asincrone di reload commesse:
 * scarta risposte arrivate fuori ordine da chiamate precedenti.
 */
export function shouldAcceptAsyncFetch(requestSeq: number, latestIssuedSeq: number): boolean {
  return (
    Number.isFinite(requestSeq) &&
    Number.isFinite(latestIssuedSeq) &&
    requestSeq >= latestIssuedSeq
  );
}

/**
 * Riconosce gli errori server dovuti a commessa già avviata in produzione
 * per consentire l'auto-guarigione immediata della riga in UI.
 */
export function isAlreadyInProductionErrorMessage(message?: string | null): boolean {
  const lower = String(message || '').toLowerCase();
  return (
    lower.includes('già in produzione') ||
    lower.includes('gia in produzione') ||
    (lower.includes('già avviata') || lower.includes('gia avviata')) ||
    (lower.includes('impossibile avviare') && lower.includes('in produzione'))
  );
}

export function applyLocalJobPatch(
  jobs: JobOrder[],
  jobId: string,
  patch: Partial<JobOrder>,
  matchAlternateId?: string
): JobOrder[] {
  return jobs.map((j) => {
    if (j.id === jobId || (matchAlternateId && j.id === matchAlternateId)) {
      return { ...j, ...patch };
    }
    return j;
  });
}

export function createPendingJobMutationEntry(params: {
  jobId: string;
  patch: Partial<JobOrder>;
  prevJob?: Partial<JobOrder> | null;
  replacedJobId?: string;
  serverUpdatedAt?: unknown;
  mutatedAtMs?: number;
  ttlMs?: number;
  deleted?: boolean;
  created?: boolean;
  existingEntry?: PendingJobMutationEntry;
}): PendingJobMutationEntry {
  const nowMs = params.mutatedAtMs ?? Date.now();
  const ttlMs = params.ttlMs ?? DEFAULT_JOB_MUTATION_SHIELD_TTL_MS;
  const nextPrevTs =
    params.prevJob !== undefined
      ? parseJobUpdatedAtMs(params.prevJob?.updatedAt)
      : params.existingEntry?.prevServerUpdatedAtMs ?? null;
  const explicitServerTs =
    parseJobUpdatedAtMs(params.serverUpdatedAt) ??
    parseJobUpdatedAtMs(params.patch.updatedAt) ??
    params.existingEntry?.serverUpdatedAtMs ??
    null;

  return {
    jobId: params.jobId,
    replacedJobId: params.replacedJobId ?? params.existingEntry?.replacedJobId,
    patch: {
      ...(params.existingEntry?.patch || {}),
      ...params.patch,
    },
    mutatedAtMs: nowMs,
    prevServerUpdatedAtMs: nextPrevTs,
    serverUpdatedAtMs: explicitServerTs,
    expiresAtMs: nowMs + ttlMs,
    deleted: params.deleted ?? false,
    created: params.created ?? params.existingEntry?.created ?? false,
  };
}

function isIncomingSnapshotStaleRelativeToMutation(
  incomingUpdatedAtMs: number | null,
  entry: PendingJobMutationEntry
): boolean {
  if (incomingUpdatedAtMs === null) return false;
  if (entry.serverUpdatedAtMs !== null && incomingUpdatedAtMs < entry.serverUpdatedAtMs) {
    return true;
  }
  if (
    entry.prevServerUpdatedAtMs !== null &&
    incomingUpdatedAtMs <= entry.prevServerUpdatedAtMs &&
    (entry.serverUpdatedAtMs === null || entry.serverUpdatedAtMs > entry.prevServerUpdatedAtMs)
  ) {
    return true;
  }
  return false;
}

function isIncomingSnapshotStrictlyNewer(
  incomingUpdatedAtMs: number | null,
  entry: PendingJobMutationEntry
): boolean {
  if (incomingUpdatedAtMs === null || entry.serverUpdatedAtMs === null) return false;
  return incomingUpdatedAtMs > entry.serverUpdatedAtMs;
}

/**
 * Unisce uno snapshot in arrivo (`initialJobs`, `getActiveJobOrders`, `forceRecalculateMRPAction`)
 * con lo stato locale e la mappa delle mutazioni locali pendenti/confermate.
 *
 * Garanzie:
 * 1. Snapshot con `updatedAt` più vecchio di una mutazione locale confermata NON sovrascrivono mai
 *    né date né stati/contatori (anche oltre la finestra TTL).
 * 2. Snapshot con `updatedAt` strettamente più recente di una mutazione locale vincono sempre
 *    e ripuliscono automaticamente la mutazione pendente.
 * 3. Commesse appena create, rinominate (es. cambio anno documento) o eliminate localmente non
 *    spariscono né riappaiono come fantasmi a causa di snapshot RSC/MRP arrivati tardi.
 */
export function mergeIncomingJobsWithPendingMutations(
  incomingJobs: JobOrder[],
  localJobs: JobOrder[],
  pendingMap: ReadonlyMap<string, PendingJobMutationEntry>,
  options?: { nowMs?: number }
): {
  mergedJobs: JobOrder[];
  remainingMutations: Map<string, PendingJobMutationEntry>;
} {
  const nowMs = options?.nowMs ?? Date.now();
  const safeIncoming = Array.isArray(incomingJobs) ? incomingJobs : [];
  const safeLocal = Array.isArray(localJobs) ? localJobs : [];

  const remainingMutations = new Map<string, PendingJobMutationEntry>();
  if (pendingMap.size === 0) {
    return { mergedJobs: safeIncoming, remainingMutations };
  }

  const incomingById = new Map<string, JobOrder>();
  for (const job of safeIncoming) {
    if (job?.id) incomingById.set(job.id, job);
  }

  const localById = new Map<string, JobOrder>();
  for (const job of safeLocal) {
    if (job?.id) localById.set(job.id, job);
  }

  // Mappa oldId -> entry dell'eventuale nuovo ID che lo sostituisce
  const supersededByOldId = new Map<string, PendingJobMutationEntry>();
  for (const entry of pendingMap.values()) {
    if (!entry.deleted && entry.replacedJobId && entry.replacedJobId !== entry.jobId) {
      supersededByOldId.set(entry.replacedJobId, entry);
    }
  }

  const mergedJobs: JobOrder[] = [];
  const insertedIds = new Set<string>();

  for (const incomingJob of safeIncoming) {
    if (!incomingJob?.id) continue;
    const jobId = incomingJob.id;
    const incomingTs = parseJobUpdatedAtMs(incomingJob.updatedAt);

    // 1. Se questo docId è stato sostituito da un rename (es. cambio anno su Modifica Commessa)
    const replacingEntry = supersededByOldId.get(jobId);
    if (replacingEntry) {
      const isWithinGrace = nowMs <= replacingEntry.expiresAtMs;
      const staleOldDoc = isIncomingSnapshotStaleRelativeToMutation(incomingTs, replacingEntry);
      if (isWithinGrace || staleOldDoc) {
        if (!incomingById.has(replacingEntry.jobId) && !insertedIds.has(replacingEntry.jobId)) {
          const replacementBase =
            localById.get(replacingEntry.jobId) ||
            ({
              ...incomingJob,
              ...replacingEntry.patch,
              id: replacingEntry.jobId,
            } as JobOrder);
          const hydratedReplacement: JobOrder = {
            ...replacementBase,
            ...replacingEntry.patch,
            id: replacingEntry.jobId,
            ...(replacingEntry.serverUpdatedAtMs && !replacingEntry.patch.updatedAt
              ? { updatedAt: new Date(replacingEntry.serverUpdatedAtMs).toISOString() }
              : {}),
          };
          mergedJobs.push(hydratedReplacement);
          insertedIds.add(replacingEntry.jobId);
        }
        remainingMutations.set(replacingEntry.jobId, replacingEntry);
        continue;
      }
    }

    const entry = pendingMap.get(jobId);

    // 2. Se la commessa è stata eliminata localmente
    if (entry?.deleted) {
      const isStale = isIncomingSnapshotStaleRelativeToMutation(incomingTs, entry);
      const isRecreatedLater =
        incomingTs !== null &&
        (entry.serverUpdatedAtMs ?? entry.mutatedAtMs) > 0 &&
        incomingTs > (entry.serverUpdatedAtMs ?? entry.mutatedAtMs) + 1000;

      if (!isRecreatedLater && (nowMs <= entry.expiresAtMs || isStale)) {
        remainingMutations.set(jobId, entry);
        continue;
      }
      // Altrimenti accetta il record ricreato/scaduto
      mergedJobs.push(incomingJob);
      insertedIds.add(jobId);
      continue;
    }

    // 3. Commessa senza mutazione locale pendente
    if (!entry) {
      mergedJobs.push(incomingJob);
      insertedIds.add(jobId);
      continue;
    }

    // 4. Mutazione locale attiva/confermata sulla commessa
    if (isIncomingSnapshotStrictlyNewer(incomingTs, entry)) {
      // Snapshot del server strettamente più recente: accetta il server e chiudi la guardia
      mergedJobs.push(incomingJob);
      insertedIds.add(jobId);
      continue;
    }

    const isStale = isIncomingSnapshotStaleRelativeToMutation(incomingTs, entry);
    const isWithinGrace = nowMs <= entry.expiresAtMs;

    if (isStale || isWithinGrace) {
      const localBase = localById.get(jobId);
      const effectiveUpdatedAt =
        entry.patch.updatedAt ??
        (entry.serverUpdatedAtMs !== null
          ? new Date(entry.serverUpdatedAtMs).toISOString()
          : localBase?.updatedAt ?? incomingJob.updatedAt);

      const shieldedJob: JobOrder = {
        ...incomingJob,
        ...entry.patch,
        updatedAt: effectiveUpdatedAt as any,
      };
      mergedJobs.push(shieldedJob);
      insertedIds.add(jobId);
      remainingMutations.set(jobId, entry);
      continue;
    }

    // Finestra scaduta e snapshot non più vecchio -> accetta snapshot
    mergedJobs.push(incomingJob);
    insertedIds.add(jobId);
  }

  // 5. Preserva eventuali nuove creazioni / rinomine non ancora presenti nello snapshot in arrivo
  for (const [entryId, entry] of pendingMap.entries()) {
    if (entry.deleted) {
      if (!incomingById.has(entryId) && nowMs <= entry.expiresAtMs) {
        remainingMutations.set(entryId, entry);
      }
      continue;
    }

    if (insertedIds.has(entryId)) continue;

    if ((entry.created || entry.replacedJobId) && nowMs <= entry.expiresAtMs) {
      const localJob = localById.get(entryId);
      const syntheticJob: JobOrder = {
        ...(localJob || {}),
        ...entry.patch,
        id: entryId,
        ...(entry.serverUpdatedAtMs && !entry.patch.updatedAt && !localJob?.updatedAt
          ? { updatedAt: new Date(entry.serverUpdatedAtMs).toISOString() }
          : {}),
      } as JobOrder;
      mergedJobs.unshift(syntheticJob);
      insertedIds.add(entryId);
      remainingMutations.set(entryId, entry);
    }
  }

  return { mergedJobs, remainingMutations };
}

/**
 * Calcola i contatori Pianificate / Avviate (in linea con la Vista Globale).
 */
export function computePlannedAndStartedCounts(jobs: JobOrder[]): {
  pianificate: number;
  avviate: number;
} {
  let pianificate = 0;
  let avviate = 0;
  for (const job of jobs) {
    const st = getJobDisplayStatus(job);
    if (st === 'Pianificata') {
      pianificate++;
    } else if (st === 'In Produzione' || st === 'Completato Prod.') {
      avviate++;
    }
  }
  return { pianificate, avviate };
}

