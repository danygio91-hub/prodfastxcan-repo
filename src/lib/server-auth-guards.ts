import type { JobPhase, Operator } from '@/types';
import { isExternalPhase, type PhaseTypeConfig } from './phase-utils';
import {
  canAccessInventory,
  canAccessManualWithdrawal,
  canAccessMaterialLoading,
  canFastForwardToFinishing,
  canManageGlobalSessions,
  canManagePackingList,
  canWorkOnPhase,
  isAdminOrSupervisor,
  type OperatorPermissionSubject,
} from './permissions-utils';

export type VerifiedOperatorProfile = Partial<Operator> & {
  id: string;
  uid?: string;
  role?: 'admin' | 'supervisor' | 'operator' | string;
};

export function assertAuthenticatedOperator(
  operator: OperatorPermissionSubject
): asserts operator is VerifiedOperatorProfile {
  if (!operator || !operator.id) {
    throw new Error('Accesso Negato: Sessione non valida o utente non autenticato.');
  }
}

export function assertAdminOrSupervisor(
  operator: OperatorPermissionSubject
): asserts operator is VerifiedOperatorProfile {
  assertAuthenticatedOperator(operator);
  if (!isAdminOrSupervisor(operator)) {
    throw new Error(
      'Permessi non sufficienti. Azione riservata ad amministratori o supervisori.'
    );
  }
}

export function assertStrictAdmin(
  operator: OperatorPermissionSubject
): asserts operator is VerifiedOperatorProfile {
  assertAuthenticatedOperator(operator);
  if (operator.role !== 'admin') {
    throw new Error(
      'Accesso Negato: Operazione riservata esclusivamente agli Amministratori di sistema.'
    );
  }
}

export function assertCanManagePackingList(operator: OperatorPermissionSubject): void {
  assertAuthenticatedOperator(operator);
  if (!canManagePackingList(operator)) {
    throw new Error(
      'Permessi insufficienti: non sei abilitato alla gestione delle Packing List.'
    );
  }
}

export function assertCanAccessInventory(operator: OperatorPermissionSubject): void {
  assertAuthenticatedOperator(operator);
  if (!canAccessInventory(operator)) {
    throw new Error(
      "Permessi insufficienti: non sei abilitato alla registrazione dell'Inventario."
    );
  }
}

export function assertCanAccessManualWithdrawal(
  operator: OperatorPermissionSubject
): void {
  assertAuthenticatedOperator(operator);
  if (!canAccessManualWithdrawal(operator)) {
    throw new Error(
      'Permessi insufficienti: non sei abilitato allo Scarico Materiale Manuale.'
    );
  }
}

export function assertCanAccessMaterialLoading(
  operator: OperatorPermissionSubject
): void {
  assertAuthenticatedOperator(operator);
  if (!canAccessMaterialLoading(operator)) {
    throw new Error(
      'Permessi insufficienti: solo il reparto Magazzino o gli Amministratori possono registrare carichi o NC in ingresso.'
    );
  }
}

export function assertCanFastForwardToFinishing(
  operator: OperatorPermissionSubject
): void {
  assertAuthenticatedOperator(operator);
  if (!canFastForwardToFinishing(operator)) {
    throw new Error(
      'Permessi insufficienti: solo il reparto Magazzino o gli Amministratori possono forzare il passaggio a Finitura.'
    );
  }
}

export function assertCanWorkOnPhase(
  operator: OperatorPermissionSubject,
  phase: Pick<JobPhase, 'type' | 'departmentCodes' | 'isIndependent' | 'materialReady'>,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null,
  options?: { checkMaterialReady?: boolean }
): void {
  assertAuthenticatedOperator(operator);

  if (!canWorkOnPhase(operator, phase, phaseTypes)) {
    throw new Error(
      'Permessi insufficienti: il tuo reparto non è abilitato ad operare su questa fase.'
    );
  }

  if (
    options?.checkMaterialReady &&
    !isAdminOrSupervisor(operator) &&
    !phase.isIndependent &&
    !isExternalPhase(phase.type, phaseTypes) &&
    phase.materialReady === false
  ) {
    throw new Error(
      'Fase bloccata: materiale non ancora pronto (preparazione propedeutica non completata).'
    );
  }
}

export function assertCanManageMaterialSession(
  operator: OperatorPermissionSubject,
  sessionOwnerId?: string | null
): void {
  assertAuthenticatedOperator(operator);

  const cleanOwner = String(sessionOwnerId || '').trim();
  if (!cleanOwner) return;

  const isSelf =
    cleanOwner === String(operator.id || '').trim() ||
    (Boolean(operator.uid) && cleanOwner === String(operator.uid || '').trim());

  if (!isSelf && !canManageGlobalSessions(operator)) {
    throw new Error(
      'Permessi insufficienti: non puoi modificare o chiudere sessioni bobina aperte da altri operatori.'
    );
  }
}

/**
 * Impedisce privilege escalation nella gestione operatori:
 * - Solo `admin` può creare o promuovere un utente a `role: 'admin' | 'supervisor'`.
 * - Un `supervisor` non può modificare né eliminare un account esistente con `role: 'admin' | 'supervisor'`.
 */
export function assertCanManageOperatorTarget(
  actor: OperatorPermissionSubject,
  params: {
    action: 'create' | 'update' | 'delete';
    targetExistingRole?: string | null;
    requestedRole?: string | null;
  }
): void {
  assertAdminOrSupervisor(actor);

  const actorIsAdmin = actor.role === 'admin';
  const targetIsPrivileged =
    params.targetExistingRole === 'admin' || params.targetExistingRole === 'supervisor';
  const requestingPrivilegedRole =
    params.requestedRole === 'admin' || params.requestedRole === 'supervisor';

  if (!actorIsAdmin) {
    if (requestingPrivilegedRole) {
      throw new Error(
        'Operazione negata: solo un amministratore può creare o promuovere un account Admin o Supervisore.'
      );
    }
    if ((params.action === 'update' || params.action === 'delete') && targetIsPrivileged) {
      throw new Error(
        'Operazione negata: un supervisore non può modificare o eliminare un account Admin o Supervisore.'
      );
    }
  }
}
