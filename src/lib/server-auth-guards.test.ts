import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PhaseTypeConfig } from '@/lib/phase-utils';
import {
  assertAdminOrSupervisor,
  assertAuthenticatedOperator,
  assertCanAccessInventory,
  assertCanAccessManualWithdrawal,
  assertCanAccessMaterialLoading,
  assertCanArchiveOperator,
  assertCanDeleteOperator,
  assertCanFastForwardToFinishing,
  assertCanManageMaterialSession,
  assertCanManageOperatorTarget,
  assertCanManagePackingList,
  assertCanWorkOnPhase,
  assertStrictAdmin,
  assertValidPackagingUpdateTargets,
  type VerifiedOperatorProfile,
} from '@/lib/server-auth-guards';

const { mockedState } = vi.hoisted(() => ({
  mockedState: {
    sessionCookieValue: 'valid-session-cookie',
    verifiedUid: 'uid-archived-op',
    operatorDocs: [] as Array<{ id: string; data: Record<string, any> }>,
  },
}));

vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) =>
      name === 'session' && mockedState.sessionCookieValue
        ? { value: mockedState.sessionCookieValue }
        : undefined,
  }),
}));

vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: {
    verifySessionCookie: vi.fn(async () => ({ uid: mockedState.verifiedUid })),
  },
  adminDb: {
    collection: () => ({
      where: (_field: string, _op: string, val: string) => ({
        get: async () => {
          const matches = mockedState.operatorDocs.filter((d) => d.data.uid === val);
          return {
            empty: matches.length === 0,
            docs: matches.map((m) => ({
              id: m.id,
              data: () => m.data,
            })),
          };
        },
      }),
      doc: (id: string) => ({
        get: async () => {
          const found = mockedState.operatorDocs.find((d) => d.id === id);
          return {
            exists: Boolean(found),
            id,
            data: () => found?.data,
          };
        },
      }),
    }),
  },
}));

const PHASE_TYPES: PhaseTypeConfig[] = [
  { id: 'preparation', label: 'Preparazione', isExternalRouting: false, isTerminal: false, macroArea: 'PREPARAZIONE' },
  { id: 'production', label: 'Produzione', isExternalRouting: false, isTerminal: false, macroArea: 'PRODUZIONE' },
  { id: 'quality', label: 'Qualità', isExternalRouting: false, isTerminal: false, macroArea: 'QLTY_PACK' },
  { id: 'conto_lav', label: 'Conto Lavorazione', isExternalRouting: true, isTerminal: false, macroArea: 'ESTERNA' },
];

const BASE_OPERATOR: VerifiedOperatorProfile = {
  id: 'op-1',
  uid: 'uid-op-1',
  nome: 'Mario Rossi',
  role: 'operator',
  reparto: ['CP'],
  canAccessInventory: false,
  canAccessMaterialWithdrawal: false,
  canManageMaterialSessions: false,
  canManagePackingList: false,
};

const MAG_OPERATOR: VerifiedOperatorProfile = {
  id: 'op-mag',
  uid: 'uid-mag',
  nome: 'Luca Magazzino',
  role: 'operator',
  reparto: ['MAG'],
  canAccessInventory: true,
  canAccessMaterialWithdrawal: true,
  canManageMaterialSessions: true,
  canManagePackingList: true,
};

const SUPERVISOR_USER: VerifiedOperatorProfile = {
  id: 'sup-1',
  uid: 'uid-sup',
  nome: 'Caporeparto',
  role: 'supervisor',
  reparto: ['CP', 'CG'],
};

const ADMIN_USER: VerifiedOperatorProfile = {
  id: 'adm-1',
  uid: 'uid-adm',
  nome: 'Amministratore',
  role: 'admin',
  reparto: [],
};

describe('server-auth-guards (FASE 127)', () => {
  it('1) Rifiuta utenti non autenticati su tutte le guardie', () => {
    expect(() => assertAuthenticatedOperator(null)).toThrow(/Accesso Negato/i);
    expect(() => assertAuthenticatedOperator(undefined)).toThrow(/Accesso Negato/i);
    expect(() => assertAdminOrSupervisor(null)).toThrow(/Accesso Negato/i);
    expect(() => assertCanManagePackingList(null)).toThrow(/Accesso Negato/i);
    expect(() => assertCanAccessInventory(null)).toThrow(/Accesso Negato/i);
    expect(() => assertCanAccessManualWithdrawal(null)).toThrow(/Accesso Negato/i);
    expect(() => assertCanFastForwardToFinishing(null)).toThrow(/Accesso Negato/i);
  });

  it('2) Rifiuta operatore privo dei permessi specifici (packing, inventory, scarico manuale, fastForward)', () => {
    expect(() => assertAdminOrSupervisor(BASE_OPERATOR)).toThrow(/Permessi non sufficienti/i);
    expect(() => assertCanManagePackingList(BASE_OPERATOR)).toThrow(/Packing List/i);
    expect(() => assertCanAccessInventory(BASE_OPERATOR)).toThrow(/Inventario/i);
    expect(() => assertCanAccessManualWithdrawal(BASE_OPERATOR)).toThrow(/Scarico Materiale Manuale/i);
    expect(() => assertCanFastForwardToFinishing(BASE_OPERATOR)).toThrow(/Finitura/i);

    // Operatore abilitato (MAG con flag attivi) e admin/supervisor superano i controlli
    expect(() => assertCanManagePackingList(MAG_OPERATOR)).not.toThrow();
    expect(() => assertCanAccessInventory(MAG_OPERATOR)).not.toThrow();
    expect(() => assertCanAccessManualWithdrawal(MAG_OPERATOR)).not.toThrow();
    expect(() => assertCanFastForwardToFinishing(MAG_OPERATOR)).not.toThrow();
    expect(() => assertCanManagePackingList(ADMIN_USER)).not.toThrow();
    expect(() => assertCanFastForwardToFinishing(SUPERVISOR_USER)).not.toThrow();
  });

  it('3) Verifica reparto e materialReady su assertCanWorkOnPhase senza bloccare admin, isIndependent ed esterne', () => {
    const prodPhaseBlocked = {
      type: 'production',
      departmentCodes: ['CP'],
      isIndependent: false,
      materialReady: false,
    };
    const otherDeptPhase = {
      type: 'production',
      departmentCodes: ['CG'],
      isIndependent: false,
      materialReady: true,
    };
    const independentPhase = {
      type: 'preparation',
      departmentCodes: ['CP'],
      isIndependent: true,
      materialReady: false,
    };
    const externalPhase = {
      type: 'conto_lav',
      departmentCodes: ['EST'],
      isIndependent: false,
      materialReady: false,
    };

    // Operatore CP su fase CG -> bloccato
    expect(() => assertCanWorkOnPhase(BASE_OPERATOR, otherDeptPhase, PHASE_TYPES, { checkMaterialReady: true })).toThrow(/reparto/i);
    // Operatore CP su fase CP non pronta -> bloccato in avvio, consentito senza checkMaterialReady (es. pausa/completamento)
    expect(() => assertCanWorkOnPhase(BASE_OPERATOR, prodPhaseBlocked, PHASE_TYPES, { checkMaterialReady: true })).toThrow(/materiale non ancora pronto/i);
    expect(() => assertCanWorkOnPhase(BASE_OPERATOR, prodPhaseBlocked, PHASE_TYPES, { checkMaterialReady: false })).not.toThrow();

    // Eccezioni legittime: admin/supervisor, fase isIndependent, fase esterna
    expect(() => assertCanWorkOnPhase(ADMIN_USER, prodPhaseBlocked, PHASE_TYPES, { checkMaterialReady: true })).not.toThrow();
    expect(() => assertCanWorkOnPhase(SUPERVISOR_USER, prodPhaseBlocked, PHASE_TYPES, { checkMaterialReady: true })).not.toThrow();
    expect(() => assertCanWorkOnPhase(BASE_OPERATOR, independentPhase, PHASE_TYPES, { checkMaterialReady: true })).not.toThrow();
    expect(() => assertCanWorkOnPhase(BASE_OPERATOR, externalPhase, PHASE_TYPES, { checkMaterialReady: true })).not.toThrow();
  });

  it('4) Verifica ownership e permesso globale sulle sessioni bobina (material-sessions)', () => {
    // Proprietario puo gestire la propria sessione
    expect(() => assertCanManageMaterialSession(BASE_OPERATOR, 'op-1')).not.toThrow();
    // Operatore senza canManageMaterialSessions non puo chiudere sessione di altri
    expect(() => assertCanManageMaterialSession(BASE_OPERATOR, 'op-other')).toThrow(/altri operatori/i);
    // Operatore con canManageMaterialSessions o admin/supervisor puo gestire sessioni altrui
    expect(() => assertCanManageMaterialSession(MAG_OPERATOR, 'op-other')).not.toThrow();
    expect(() => assertCanManageMaterialSession(SUPERVISOR_USER, 'op-other')).not.toThrow();
    expect(() => assertCanManageMaterialSession(ADMIN_USER, 'op-other')).not.toThrow();
  });

  it('5) Impedisce privilege escalation: supervisor bloccato su creazione/promozione/modifica/eliminazione account admin', () => {
    // Supervisor bloccato su create/promote admin
    expect(() =>
      assertCanManageOperatorTarget(SUPERVISOR_USER, {
        action: 'create',
        requestedRole: 'admin',
      })
    ).toThrow(/solo un amministratore/i);

    expect(() =>
      assertCanManageOperatorTarget(SUPERVISOR_USER, {
        action: 'update',
        targetExistingRole: 'operator',
        requestedRole: 'admin',
      })
    ).toThrow(/solo un amministratore/i);

    // Supervisor bloccato su modifica ed eliminazione di un admin esistente
    expect(() =>
      assertCanManageOperatorTarget(SUPERVISOR_USER, {
        action: 'update',
        targetExistingRole: 'admin',
        requestedRole: 'operator',
      })
    ).toThrow(/non può modificare o eliminare un account Admin/i);

    expect(() =>
      assertCanManageOperatorTarget(SUPERVISOR_USER, {
        action: 'delete',
        targetExistingRole: 'admin',
      })
    ).toThrow(/non può modificare o eliminare un account Admin/i);

    // Supervisor consentito su operatori normali e supervisor
    expect(() =>
      assertCanManageOperatorTarget(SUPERVISOR_USER, {
        action: 'create',
        requestedRole: 'operator',
      })
    ).not.toThrow();
    expect(() =>
      assertCanManageOperatorTarget(SUPERVISOR_USER, {
        action: 'delete',
        targetExistingRole: 'operator',
      })
    ).not.toThrow();

    // Admin consentito anche su account admin
    expect(() =>
      assertCanManageOperatorTarget(ADMIN_USER, {
        action: 'create',
        requestedRole: 'admin',
      })
    ).not.toThrow();
    expect(() =>
      assertCanManageOperatorTarget(ADMIN_USER, {
        action: 'delete',
        targetExistingRole: 'admin',
      })
    ).not.toThrow();

    // Operatore sempre bloccato
    expect(() =>
      assertCanManageOperatorTarget(BASE_OPERATOR, {
        action: 'create',
        requestedRole: 'operator',
      })
    ).toThrow(/Permessi non sufficienti/i);
  });

  it('6) ensureStrictAdmin / assertStrictAdmin rifiuta supervisor e operatore e consente solo admin (FASE 130-BIS)', () => {
    expect(() => assertStrictAdmin(null)).toThrow(/Accesso Negato/i);
    expect(() => assertStrictAdmin(BASE_OPERATOR)).toThrow(/esclusivamente agli Amministratori/i);
    expect(() => assertStrictAdmin(SUPERVISOR_USER)).toThrow(/esclusivamente agli Amministratori/i);
    expect(() => assertStrictAdmin(ADMIN_USER)).not.toThrow();

    expect(() =>
      assertCanManageOperatorTarget(SUPERVISOR_USER, {
        action: 'create',
        requestedRole: 'supervisor',
      })
    ).toThrow(/solo un amministratore/i);
    expect(() =>
      assertCanManageOperatorTarget(SUPERVISOR_USER, {
        action: 'delete',
        targetExistingRole: 'supervisor',
      })
    ).toThrow(/non può modificare o eliminare/i);

    expect(() => assertCanAccessMaterialLoading(BASE_OPERATOR)).toThrow(/Magazzino/i);
    expect(() => assertCanAccessMaterialLoading(MAG_OPERATOR)).not.toThrow();
  });
});

describe('server-auth-guards & server-auth isArchived (FASE 131)', () => {
  beforeEach(() => {
    mockedState.sessionCookieValue = 'valid-session-cookie';
    mockedState.verifiedUid = 'uid-archived-op';
    mockedState.operatorDocs = [];
  });

  it('7) Rifiuta profili con isArchived: true su assert* e su requireAuthenticatedOperator / ensureAdmin / ensureStrictAdmin', async () => {
    const archivedOperator: VerifiedOperatorProfile = {
      ...BASE_OPERATOR,
      isArchived: true,
    };
    const archivedAdmin: VerifiedOperatorProfile = {
      ...ADMIN_USER,
      isArchived: true,
    };

    expect(() => assertAuthenticatedOperator(archivedOperator)).toThrow(/Account dismesso/i);
    expect(() => assertAdminOrSupervisor(archivedAdmin)).toThrow(/Account dismesso/i);
    expect(() => assertStrictAdmin(archivedAdmin)).toThrow(/Account dismesso/i);

    const serverAuth = await import('@/lib/server-auth');

    mockedState.operatorDocs = [
      {
        id: 'op-arch-1',
        data: { uid: 'uid-archived-op', role: 'admin', nome: 'Ex Admin', isArchived: true },
      },
    ];

    await expect(serverAuth.requireAuthenticatedOperator()).rejects.toThrow(/Account dismesso/i);
    await expect(serverAuth.ensureAdmin()).rejects.toThrow(/Account dismesso/i);
    await expect(serverAuth.ensureStrictAdmin()).rejects.toThrow(/Account dismesso/i);
  });

  it('8) Blocca auto-dismissione, dismissione con timer attivo ed eliminazione diretta di operatori reali', () => {
    // Auto-dismissione bloccata (sia per id che per uid)
    expect(() =>
      assertCanArchiveOperator({
        actor: ADMIN_USER,
        targetId: 'adm-1',
        target: ADMIN_USER,
        archived: true,
      })
    ).toThrow(/tuo stesso account/i);

    expect(() =>
      assertCanArchiveOperator({
        actor: ADMIN_USER,
        targetId: 'other-doc-id',
        target: { ...BASE_OPERATOR, id: 'other-doc-id', uid: ADMIN_USER.uid },
        archived: true,
      })
    ).toThrow(/tuo stesso account/i);

    // Operatore con timbratura attiva -> dismissione bloccata
    expect(() =>
      assertCanArchiveOperator({
        actor: ADMIN_USER,
        targetId: 'op-1',
        target: {
          ...BASE_OPERATOR,
          stato: 'attivo',
          activeJobId: '964/PF',
          activePhaseName: 'Cablaggio',
        },
        archived: true,
      })
    ).toThrow(/timbratura attiva/i);

    // Operatore inattivo o in pausa (nessun timer aperto) -> dismissione e riattivazione consentite
    expect(() =>
      assertCanArchiveOperator({
        actor: ADMIN_USER,
        targetId: 'op-1',
        target: { ...BASE_OPERATOR, stato: 'inattivo' },
        archived: true,
      })
    ).not.toThrow();

    expect(() =>
      assertCanArchiveOperator({
        actor: ADMIN_USER,
        targetId: 'op-1',
        target: { ...BASE_OPERATOR, isArchived: true },
        archived: false,
      })
    ).not.toThrow();

    // Eliminazione diretta su profilo reale non dismesso bloccata; consentita su test o già dismesso
    expect(() =>
      assertCanDeleteOperator({
        actor: ADMIN_USER,
        targetId: 'op-1',
        target: { ...BASE_OPERATOR, isReal: true, isArchived: false },
      })
    ).toThrow(/Dismetti/i);

    expect(() =>
      assertCanDeleteOperator({
        actor: ADMIN_USER,
        targetId: 'op-1',
        target: { ...BASE_OPERATOR, isReal: true, isArchived: true },
      })
    ).not.toThrow();

    expect(() =>
      assertCanDeleteOperator({
        actor: ADMIN_USER,
        targetId: 'op-test',
        target: { ...BASE_OPERATOR, id: 'op-test', isReal: false },
      })
    ).not.toThrow();
  });

  it('9) assertValidPackagingUpdateTargets accetta target legittimi e blocca commesse estranee o quantità negative', () => {
    // Commessa singola legittima (match su id/docId/ordinePF con / o -)
    expect(() =>
      assertValidPackagingUpdateTargets({
        isGroup: false,
        targetJobId: '964-PF.1_2026',
        targetDocId: '964-PF.1_2026',
        targetOrdinePF: '964/PF.1',
        packagingUpdates: [{ jobId: '964/PF.1', actualQty: 50 }],
      })
    ).not.toThrow();

    // Gruppo legittimo: aggiorna uno dei figli
    expect(() =>
      assertValidPackagingUpdateTargets({
        isGroup: true,
        targetJobId: 'group-abc',
        targetDocId: 'group-abc',
        groupChildIds: ['101-PF.1_2026', '102-PF.1_2026'],
        groupChildPFs: ['101/PF.1', '102/PF.1'],
        packagingUpdates: [{ jobId: '102-PF.1_2026', actualQty: 25 }],
      })
    ).not.toThrow();

    // Commessa estranea su target singolo -> bloccata
    expect(() =>
      assertValidPackagingUpdateTargets({
        isGroup: false,
        targetJobId: '964-PF.1_2026',
        targetDocId: '964-PF.1_2026',
        targetOrdinePF: '964/PF.1',
        packagingUpdates: [{ jobId: '999-PF.1_2026', actualQty: 1 }],
      })
    ).toThrow(/non appartiene al target corrente/i);

    // Commessa estranea su gruppo (incluso provare a passare il groupId stesso) -> bloccata
    expect(() =>
      assertValidPackagingUpdateTargets({
        isGroup: true,
        targetJobId: 'group-abc',
        targetDocId: 'group-abc',
        groupChildIds: ['101-PF.1_2026'],
        groupChildPFs: ['101/PF.1'],
        packagingUpdates: [{ jobId: '555-PF.1_2026', actualQty: 10 }],
      })
    ).toThrow(/non appartiene al target corrente/i);

    // Quantità negativa -> bloccata
    expect(() =>
      assertValidPackagingUpdateTargets({
        isGroup: false,
        targetJobId: '964-PF.1_2026',
        targetDocId: '964-PF.1_2026',
        targetOrdinePF: '964/PF.1',
        packagingUpdates: [{ jobId: '964/PF.1', actualQty: -3 }],
      })
    ).toThrow(/Quantità non valida/i);
  });

  it('10) hasValidAdminSession / hasValidPackingSession non lanciano eccezioni e rispettano cookie/ruolo', async () => {
    const serverAuth = await import('@/lib/server-auth');

    // 1. Cookie assente -> false senza throw
    mockedState.sessionCookieValue = '';
    await expect(serverAuth.hasValidAdminSession()).resolves.toBe(false);
    await expect(serverAuth.hasValidPackingSession()).resolves.toBe(false);

    // 2. Operatore base senza permessi packing/admin -> entrambi false
    mockedState.sessionCookieValue = 'valid-session-cookie';
    mockedState.verifiedUid = 'uid-basic';
    mockedState.operatorDocs = [
      { id: 'op-basic', data: { uid: 'uid-basic', role: 'operator', reparto: ['CP'] } },
    ];
    await expect(serverAuth.hasValidAdminSession()).resolves.toBe(false);
    await expect(serverAuth.hasValidPackingSession()).resolves.toBe(false);

    // 3. Operatore con permesso packing -> Admin false, Packing true
    mockedState.verifiedUid = 'uid-pack';
    mockedState.operatorDocs = [
      { id: 'op-pack', data: { uid: 'uid-pack', role: 'operator', reparto: ['CG'], canManagePackingList: true } },
    ];
    await expect(serverAuth.hasValidAdminSession()).resolves.toBe(false);
    await expect(serverAuth.hasValidPackingSession()).resolves.toBe(true);

    // 4. Supervisor / Admin -> entrambi true
    mockedState.verifiedUid = 'uid-sup';
    mockedState.operatorDocs = [
      { id: 'op-sup', data: { uid: 'uid-sup', role: 'supervisor', reparto: ['CP'] } },
    ];
    await expect(serverAuth.hasValidAdminSession()).resolves.toBe(true);
    await expect(serverAuth.hasValidPackingSession()).resolves.toBe(true);
  });
});

