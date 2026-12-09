import { describe, it, expect } from 'vitest';
import type { PhaseTypeConfig } from '@/lib/phase-utils';
import {
  assertAdminOrSupervisor,
  assertAuthenticatedOperator,
  assertCanAccessInventory,
  assertCanAccessManualWithdrawal,
  assertCanAccessMaterialLoading,
  assertCanFastForwardToFinishing,
  assertCanManageMaterialSession,
  assertCanManageOperatorTarget,
  assertCanManagePackingList,
  assertCanWorkOnPhase,
  assertStrictAdmin,
  type VerifiedOperatorProfile,
} from '@/lib/server-auth-guards';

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

