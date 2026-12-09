import { describe, it, expect } from 'vitest';
import type { InventoryCountingSession, InventoryRecord } from '@/types';
import {
  evaluateLotsForInventorySession,
  type AggregatedMaterialLot,
} from './inventory-ledger-logic';
import {
  LEGACY_ARCHIVE_SESSION_ID,
  buildMaterialLotKey,
  canArchiveInventorySession,
  canFinishCountingSession,
  canOpenNewInventorySession,
  canReopenCountingSession,
  computeLastInventoryByLot,
  countPendingRecordsInSession,
  createLegacyArchiveSession,
  doesRecordBelongToStrictSession,
  isSessionReadOnly,
  normalizeInventorySession,
  resolveStrictRecordSessionId,
  selectDefaultAdminSessionId,
} from './inventory-session-utils';

function makeLot(overrides: Partial<AggregatedMaterialLot> = {}): AggregatedMaterialLot {
  return {
    materialId: 'mat-1',
    materialCode: 'MP-001',
    materialDescription: 'Cavo Test',
    uom: 'kg',
    lotto: 'L-100',
    normLotto: 'L-100',
    initialUnits: 100,
    theoreticalUnits: 100,
    theoreticalWeightKg: 100,
    tareWeight: 0,
    latestDate: '2026-01-10T10:00:00.000Z',
    lotLoadDate: '2026-01-10T10:00:00.000Z',
    lotLoadYear: 2026,
    isExhausted: false,
    batchCount: 1,
    ...overrides,
  };
}

describe('inventory-session-utils (FASE 132)', () => {
  it('1) Isolamento totale nuova sessione: 0 battute ed esclude record legacy senza sessionId e di altre campagne', () => {
    const newOpenSession = normalizeInventorySession({
      id: 'sess-dec-2026',
      name: 'Inventario Dicembre 2026',
      year: 2026,
      status: 'OPEN',
      scope: 'FULL',
      openedAt: '2026-12-01T08:00:00.000Z',
    });

    const records: Array<Partial<InventoryRecord> & { id: string }> = [
      // Record storico 2026 senza sessionId (es. 07/01/2026) -> NON deve infiltrarsi!
      {
        id: 'rec-free-2026-jan',
        materialId: 'mat-1',
        materialCode: 'MP-001',
        lotto: 'L-100',
        recordedAt: '2026-01-07T09:00:00.000Z',
        status: 'pending',
        sessionId: null,
      },
      // Record senza sessionId persino con data successiva a openedAt -> NON deve infiltrarsi!
      {
        id: 'rec-no-session-dec',
        materialId: 'mat-1',
        materialCode: 'MP-001',
        lotto: 'L-100',
        recordedAt: '2026-12-05T10:00:00.000Z',
        status: 'approved',
      },
      // Record di altra campagna -> NON deve infiltrarsi!
      {
        id: 'rec-other-campaign',
        materialId: 'mat-1',
        materialCode: 'MP-001',
        lotto: 'L-100',
        recordedAt: '2026-12-06T10:00:00.000Z',
        status: 'approved',
        sessionId: 'sess-nov-2026',
      },
    ];

    const evalNew = evaluateLotsForInventorySession({
      baseLots: [makeLot()],
      records,
      session: newOpenSession,
    });

    expect(evalNew.sessionRecords).toHaveLength(0);
    expect(evalNew.recordsForTab2).toHaveLength(0);
    expect(evalNew.allActiveLots[0].scanStatus).toBe('UNSCANNED');
    expect(evalNew.unscannedLots).toHaveLength(1);
    expect(doesRecordBelongToStrictSession(records[0], newOpenSession.id)).toBe(false);
    expect(doesRecordBelongToStrictSession(records[1], newOpenSession.id)).toBe(false);
    expect(doesRecordBelongToStrictSession(records[2], newOpenSession.id)).toBe(false);
  });

  it('2) Raggruppa record legacy senza sessionId in __LEGACY_ARCHIVE__ (sola lettura, mai selezionato di default)', () => {
    const legacy2025: Partial<InventoryRecord> = {
      id: 'rec-2025',
      recordedAt: '2025-12-19T12:00:00.000Z',
      status: 'approved',
    };
    const legacyJan2026: Partial<InventoryRecord> = {
      id: 'rec-jan-2026',
      recordedAt: '2026-01-07T09:00:00.000Z',
      status: 'pending',
      sessionId: '',
    };

    expect(resolveStrictRecordSessionId(legacy2025)).toBe(LEGACY_ARCHIVE_SESSION_ID);
    expect(resolveStrictRecordSessionId(legacyJan2026)).toBe(LEGACY_ARCHIVE_SESSION_ID);

    const legacyArchive = createLegacyArchiveSession(2);
    expect(legacyArchive.id).toBe('__LEGACY_ARCHIVE__');
    expect(legacyArchive.status).toBe('CLOSED');
    expect(isSessionReadOnly(legacyArchive)).toBe(true);

    const evalArchive = evaluateLotsForInventorySession({
      baseLots: [makeLot()],
      records: [
        { ...legacy2025, id: 'rec-2025' },
        { ...legacyJan2026, id: 'rec-jan-2026' },
        { id: 'rec-campaign', sessionId: 'sess-1', status: 'approved' },
      ],
      session: legacyArchive,
    });

    expect(evalArchive.sessionRecords.map((r) => r.id)).toEqual([
      'rec-2025',
      'rec-jan-2026',
    ]);

    // Selezione default admin:
    // 1) solo archivio + chiuse -> null (Riposo, MAI __LEGACY_ARCHIVE__)
    const closedReal = normalizeInventorySession({
      id: 'sess-closed',
      name: 'Chiusa',
      year: 2026,
      status: 'closed', // retrocompatibilità lowercase
      openedAt: '2026-06-01T08:00:00.000Z',
    });
    expect(closedReal.status).toBe('CLOSED');
    expect(closedReal.scope).toBe('FULL');
    expect(selectDefaultAdminSessionId([closedReal, legacyArchive])).toBeNull();

    // 2) presente una REVIEW -> seleziona REVIEW
    const reviewReal = normalizeInventorySession({
      id: 'sess-review',
      name: 'In Revisione',
      year: 2026,
      status: 'REVIEW',
      openedAt: '2026-10-01T08:00:00.000Z',
    });
    expect(selectDefaultAdminSessionId([closedReal, reviewReal, legacyArchive])).toBe('sess-review');

    // 3) presente anche una OPEN -> seleziona OPEN
    const openReal = normalizeInventorySession({
      id: 'sess-open',
      name: 'Aperta',
      year: 2026,
      status: 'open', // retrocompatibilità lowercase
      openedAt: '2026-12-01T08:00:00.000Z',
    });
    expect(openReal.status).toBe('OPEN');
    expect(selectDefaultAdminSessionId([closedReal, reviewReal, openReal, legacyArchive])).toBe('sess-open');
  });

  it('3) Transizioni di stato valide/bloccate (OPEN -> REVIEW -> OPEN -> CLOSED), doppia OPEN bloccata, pendenti prima di archiviare', () => {
    const openSess = normalizeInventorySession({
      id: 's1',
      name: 'Inv. Dicembre',
      year: 2026,
      status: 'OPEN',
      scope: 'PARTIAL',
      openedAt: '2026-12-01T08:00:00.000Z',
    });
    const reviewSess = normalizeInventorySession({
      ...openSess,
      status: 'REVIEW',
    });
    const closedSess = normalizeInventorySession({
      ...openSess,
      status: 'CLOSED',
    });

    // Blocco apertura doppia sessione OPEN
    const doubleOpenCheck = canOpenNewInventorySession([openSess]);
    expect(doubleOpenCheck.allowed).toBe(false);
    expect(doubleOpenCheck.blockingOpenSession?.id).toBe('s1');

    // Apertura consentita con solo REVIEW esistente, ma segnala la reviewSession
    const withReviewOnly = canOpenNewInventorySession([reviewSess]);
    expect(withReviewOnly.allowed).toBe(true);
    expect(withReviewOnly.reviewSession?.id).toBe('s1');

    // OPEN -> REVIEW
    expect(canFinishCountingSession(openSess).allowed).toBe(true);
    expect(canFinishCountingSession(reviewSess).allowed).toBe(false);

    // REVIEW -> OPEN (consentito se nessuna altra OPEN, bloccato se esiste un'altra OPEN)
    expect(canReopenCountingSession(reviewSess, [reviewSess]).allowed).toBe(true);
    const otherOpen = normalizeInventorySession({
      id: 's2',
      name: 'Altra Aperta',
      year: 2026,
      status: 'OPEN',
      openedAt: '2026-12-02T08:00:00.000Z',
    });
    expect(canReopenCountingSession(reviewSess, [reviewSess, otherOpen]).allowed).toBe(false);

    // Conteggio pendenti prima di archiviare -> blocca chiusura finché non confermata esplicitamente
    const records: Array<Partial<InventoryRecord>> = [
      { id: 'r1', sessionId: 's1', status: 'pending' },
      { id: 'r2', sessionId: 's1', status: 'approved' },
      { id: 'r3', sessionId: 's2', status: 'pending' },
    ];
    const pendingCount = countPendingRecordsInSession(records, 's1');
    expect(pendingCount).toBe(1);

    const archiveBlocked = canArchiveInventorySession(reviewSess, pendingCount, false);
    expect(archiveBlocked.allowed).toBe(false);
    expect(archiveBlocked.pendingCount).toBe(1);

    const archiveForced = canArchiveInventorySession(reviewSess, pendingCount, true);
    expect(archiveForced.allowed).toBe(true);

    expect(canArchiveInventorySession(reviewSess, 0, false).allowed).toBe(true);
    expect(canArchiveInventorySession(closedSess, 0, false).allowed).toBe(false);
    expect(isSessionReadOnly(closedSess)).toBe(true);
  });

  it('4) computeLastInventoryByLot prende ultima approvata ignorando pendenti/rifiutate e restituisce undefined se mai inventariato', () => {
    const sessionsById = new Map<string, InventoryCountingSession>([
      [
        's-luglio',
        normalizeInventorySession({
          id: 's-luglio',
          name: 'Inv. Luglio 2026',
          year: 2026,
          status: 'CLOSED',
          openedAt: '2026-07-01T08:00:00.000Z',
        }),
      ],
      [
        's-dicembre',
        normalizeInventorySession({
          id: 's-dicembre',
          name: 'Inv. Dicembre 2026',
          year: 2026,
          status: 'OPEN',
          openedAt: '2026-12-01T08:00:00.000Z',
        }),
      ],
    ]);

    const records: Array<Partial<InventoryRecord>> = [
      // Lotto A: approvata più vecchia + approvata più recente + pending ancora più recente + rejected ancora più recente
      {
        id: 'r-old',
        materialCode: 'MP-001',
        lotto: 'L-100',
        status: 'approved',
        countedUnits: 50,
        uom: 'kg',
        sessionId: 's-luglio',
        recordedAt: '2026-07-10T10:00:00.000Z',
        approvedAt: '2026-07-11T10:00:00.000Z',
      },
      {
        id: 'r-latest-approved',
        materialCode: ' mp-001 ',
        lotto: ' l-100 ',
        status: 'approved',
        countedUnits: 85.5,
        uom: 'kg',
        sessionId: 's-dicembre',
        recordedAt: '2026-12-02T09:00:00.000Z',
        approvedAt: '2026-12-03T11:30:00.000Z',
      },
      {
        id: 'r-pending-newer',
        materialCode: 'MP-001',
        lotto: 'L-100',
        status: 'pending',
        countedUnits: 999,
        sessionId: 's-dicembre',
        recordedAt: '2026-12-08T10:00:00.000Z',
      },
      {
        id: 'r-rejected-newer',
        materialCode: 'MP-001',
        lotto: 'L-100',
        status: 'rejected',
        countedUnits: 1,
        sessionId: 's-dicembre',
        recordedAt: '2026-12-09T10:00:00.000Z',
      },
      // Lotto B: solo pendente -> NON deve comparire come inventariato
      {
        id: 'r-only-pending',
        materialCode: 'MP-002',
        lotto: 'L-200',
        status: 'pending',
        countedUnits: 40,
        sessionId: 's-dicembre',
        recordedAt: '2026-12-05T10:00:00.000Z',
      },
    ];

    const map = computeLastInventoryByLot(records, sessionsById);

    const lotA = map[buildMaterialLotKey('MP-001', 'L-100')];
    expect(lotA).toEqual({
      date: '2026-12-03T11:30:00.000Z',
      sessionName: 'Inv. Dicembre 2026',
      quantity: 85.5,
      uom: 'kg',
    });

    const lotB = map[buildMaterialLotKey('MP-002', 'L-200')] ?? null;
    expect(lotB).toBeNull();
  });
});

