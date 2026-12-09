import type {
  InventoryCountingSession,
  InventoryRecord,
  InventorySessionCanonicalStatus,
  InventorySessionScope,
} from '@/types';
import { normInventoryLot } from './inventory-ledger-logic';
import { parseRobustDate } from './utils';

export const LEGACY_ARCHIVE_SESSION_ID = '__LEGACY_ARCHIVE__';

export interface LastLotInventoryInfo {
  date: string;
  sessionName: string;
  quantity: number;
  uom?: string;
}

export function normalizeInventorySessionStatus(
  status?: string | null
): InventorySessionCanonicalStatus {
  const upper = String(status ?? '')
    .trim()
    .toUpperCase();
  if (upper === 'OPEN') return 'OPEN';
  if (upper === 'REVIEW') return 'REVIEW';
  return 'CLOSED';
}

export function normalizeInventorySessionScope(
  scope?: string | null
): InventorySessionScope {
  return String(scope ?? '').trim().toUpperCase() === 'PARTIAL' ? 'PARTIAL' : 'FULL';
}

export function normalizeInventorySession(
  raw: Partial<InventoryCountingSession> & { id: string }
): InventoryCountingSession {
  return {
    id: raw.id,
    name: String(raw.name || 'Campagna Inventario'),
    year: Number(raw.year) || new Date().getFullYear(),
    status: normalizeInventorySessionStatus(raw.status),
    scope: normalizeInventorySessionScope(raw.scope),
    openedAt: String(raw.openedAt || new Date().toISOString()),
    openedBy: raw.openedBy ? String(raw.openedBy) : undefined,
    countingClosedAt: raw.countingClosedAt ? String(raw.countingClosedAt) : null,
    reopenedAt: raw.reopenedAt ? String(raw.reopenedAt) : null,
    closedAt: raw.closedAt ? String(raw.closedAt) : null,
    notes: raw.notes ? String(raw.notes) : '',
    createdBy: raw.createdBy ? String(raw.createdBy) : undefined,
    closedBy: raw.closedBy ? String(raw.closedBy) : undefined,
    isVirtual: Boolean(raw.isVirtual),
    recordCount: typeof raw.recordCount === 'number' ? raw.recordCount : 0,
  };
}

export function createLegacyArchiveSession(recordCount = 0): InventoryCountingSession {
  return {
    id: LEGACY_ARCHIVE_SESSION_ID,
    name: 'Archivio Storico Pre-Sessioni',
    year: 2025,
    status: 'CLOSED',
    scope: 'FULL',
    openedAt: '2025-01-01T00:00:00.000Z',
    closedAt: '2026-01-31T23:59:59.999Z',
    notes:
      'Tutte le rilevazioni storiche prive di campagna (es. rilevazioni pre-sessioni). Archivio in sola lettura.',
    isVirtual: true,
    recordCount,
  };
}

/**
 * Risolve l'ID sessione canonico in modalità campagne controllate:
 * - Se `record.sessionId` è valorizzato -> restituisce quello esatto
 * - Altrimenti -> `__LEGACY_ARCHIVE__` (nessuna infiltrazione in campagne nuove o virtuali aperte)
 */
export function resolveStrictRecordSessionId(
  record?: Partial<InventoryRecord> | null
): string {
  const explicit = String(record?.sessionId ?? '').trim();
  return explicit || LEGACY_ARCHIVE_SESSION_ID;
}

export function doesRecordBelongToStrictSession(
  record: Partial<InventoryRecord> | null | undefined,
  sessionId?: string | null
): boolean {
  if (!record || !sessionId) return false;
  return resolveStrictRecordSessionId(record) === sessionId;
}

export function isSessionReadOnly(
  session?: InventoryCountingSession | null
): boolean {
  if (!session) return true;
  if (session.isVirtual || session.id === LEGACY_ARCHIVE_SESSION_ID) return true;
  return normalizeInventorySessionStatus(session.status) === 'CLOSED';
}

export function selectDefaultAdminSessionId(
  sessions: InventoryCountingSession[]
): string | null {
  const realSessions = (sessions || [])
    .filter((s) => !s.isVirtual && s.id !== LEGACY_ARCHIVE_SESSION_ID)
    .sort((a, b) => (b.openedAt || '').localeCompare(a.openedAt || ''));

  const openSession = realSessions.find(
    (s) => normalizeInventorySessionStatus(s.status) === 'OPEN'
  );
  if (openSession) return openSession.id;

  const reviewSession = realSessions.find(
    (s) => normalizeInventorySessionStatus(s.status) === 'REVIEW'
  );
  if (reviewSession) return reviewSession.id;

  return null;
}

export function countPendingRecordsInSession(
  records: Array<Partial<InventoryRecord>>,
  sessionId?: string | null
): number {
  if (!sessionId) return 0;
  let count = 0;
  for (const rec of records || []) {
    if (doesRecordBelongToStrictSession(rec, sessionId) && rec?.status === 'pending') {
      count++;
    }
  }
  return count;
}

export function canOpenNewInventorySession(sessions: InventoryCountingSession[]): {
  allowed: boolean;
  reason?: string;
  blockingOpenSession?: InventoryCountingSession;
  reviewSession?: InventoryCountingSession;
} {
  const realSessions = (sessions || []).filter(
    (s) => !s.isVirtual && s.id !== LEGACY_ARCHIVE_SESSION_ID
  );
  const openSession = realSessions.find(
    (s) => normalizeInventorySessionStatus(s.status) === 'OPEN'
  );
  const reviewSession = realSessions.find(
    (s) => normalizeInventorySessionStatus(s.status) === 'REVIEW'
  );

  if (openSession) {
    return {
      allowed: false,
      blockingOpenSession: openSession,
      reviewSession,
      reason: `Esiste già una campagna aperta ("${openSession.name}"). Concludi il conteggio o chiudila prima di aprirne una nuova.`,
    };
  }

  return {
    allowed: true,
    reviewSession,
  };
}

export function canFinishCountingSession(
  session?: InventoryCountingSession | null
): { allowed: boolean; reason?: string } {
  if (!session || session.isVirtual || session.id === LEGACY_ARCHIVE_SESSION_ID) {
    return { allowed: false, reason: 'Operazione non valida su una sessione virtuale.' };
  }
  const status = normalizeInventorySessionStatus(session.status);
  if (status !== 'OPEN') {
    return {
      allowed: false,
      reason: 'Solo una campagna in stato APERTA può passare In Revisione.',
    };
  }
  return { allowed: true };
}

export function canReopenCountingSession(
  session: InventoryCountingSession | null | undefined,
  allSessions: InventoryCountingSession[]
): { allowed: boolean; reason?: string } {
  if (!session || session.isVirtual || session.id === LEGACY_ARCHIVE_SESSION_ID) {
    return { allowed: false, reason: 'Impossibile riaprire una sessione virtuale.' };
  }
  const status = normalizeInventorySessionStatus(session.status);
  if (status !== 'REVIEW') {
    return {
      allowed: false,
      reason: 'Solo una campagna "In Revisione" può essere riaperta agli operatori.',
    };
  }
  const otherOpen = (allSessions || []).find(
    (s) =>
      s.id !== session.id &&
      !s.isVirtual &&
      s.id !== LEGACY_ARCHIVE_SESSION_ID &&
      normalizeInventorySessionStatus(s.status) === 'OPEN'
  );
  if (otherOpen) {
    return {
      allowed: false,
      reason: `Impossibile riaprire: un'altra campagna ("${otherOpen.name}") è attualmente APERTA.`,
    };
  }
  return { allowed: true };
}

export function canArchiveInventorySession(
  session: InventoryCountingSession | null | undefined,
  pendingCount: number,
  forceWithPending = false
): { allowed: boolean; pendingCount: number; reason?: string } {
  if (!session || session.isVirtual || session.id === LEGACY_ARCHIVE_SESSION_ID) {
    return {
      allowed: false,
      pendingCount,
      reason: 'Impossibile archiviare una sessione di sistema o virtuale.',
    };
  }
  const status = normalizeInventorySessionStatus(session.status);
  if (status === 'CLOSED') {
    return {
      allowed: false,
      pendingCount,
      reason: 'Questa campagna è già stata chiusa e archiviata.',
    };
  }
  if (pendingCount > 0 && !forceWithPending) {
    return {
      allowed: false,
      pendingCount,
      reason: `Impossibile archiviare: ci sono ancora ${pendingCount} rilevazioni "Da Approvare" nella campagna "${session.name}". Approvale, rifiutale o conferma esplicitamente la chiusura.`,
    };
  }
  return { allowed: true, pendingCount };
}

export function buildMaterialLotKey(
  materialCode?: string | null,
  lotto?: string | null
): string {
  const cleanCode = String(materialCode ?? '')
    .trim()
    .toUpperCase();
  return `${cleanCode}::${normInventoryLot(lotto)}`;
}

/**
 * Calcola per ogni lotto (materialCode + lotto normalizzati) l'ultima rilevazione approvata storica,
 * ignorando rilevazioni `pending` o `rejected`.
 */
export function computeLastInventoryByLot(
  records: Array<Partial<InventoryRecord>>,
  sessionsById?:
    | Map<string, InventoryCountingSession>
    | Record<string, InventoryCountingSession>
): Record<string, LastLotInventoryInfo> {
  const bestByKey = new Map<string, { timeMs: number; info: LastLotInventoryInfo }>();

  const lookupSessionName = (rec: Partial<InventoryRecord>): string => {
    const sid = String(rec.sessionId ?? '').trim();
    if (sid && sessionsById) {
      const matched =
        sessionsById instanceof Map ? sessionsById.get(sid) : sessionsById[sid];
      if (matched?.name) return matched.name;
    }
    const explicitName = String(rec.sessionName ?? '').trim();
    if (explicitName) return explicitName;
    if (!sid || sid === LEGACY_ARCHIVE_SESSION_ID) {
      return 'Archivio Storico Pre-Sessioni';
    }
    return sid;
  };

  for (const rec of records || []) {
    if (!rec || rec.status !== 'approved') continue;
    const cleanCode = String(rec.materialCode ?? '')
      .trim()
      .toUpperCase();
    if (!cleanCode) continue;

    const parsedDate = parseRobustDate(rec.approvedAt) || parseRobustDate(rec.recordedAt);
    if (!parsedDate || Number.isNaN(parsedDate.getTime())) continue;

    const timeMs = parsedDate.getTime();
    const key = buildMaterialLotKey(cleanCode, rec.lotto);
    const existing = bestByKey.get(key);
    if (existing && existing.timeMs >= timeMs) continue;

    const quantity =
      typeof rec.countedUnits === 'number' && Number.isFinite(rec.countedUnits)
        ? rec.countedUnits
        : Number(rec.inputQuantity || 0);

    bestByKey.set(key, {
      timeMs,
      info: {
        date: parsedDate.toISOString(),
        sessionName: lookupSessionName(rec),
        quantity: Number((Number.isFinite(quantity) ? quantity : 0).toFixed(4)),
        ...(rec.uom ? { uom: rec.uom } : {}),
      },
    });
  }

  const result: Record<string, LastLotInventoryInfo> = {};
  for (const [k, v] of bestByKey.entries()) {
    result[k] = v.info;
  }
  return result;
}

