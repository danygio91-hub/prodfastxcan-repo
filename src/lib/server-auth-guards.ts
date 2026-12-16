import type { JobPhase, Operator } from '@/types';
import { isOperatorTimerRunning } from './operator-fleet-utils';
import { isExternalPhase, type PhaseTypeConfig } from './phase-utils';
import { areJobIdsEquivalent } from './utils';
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
  if (operator.isArchived === true) {
    throw new Error("Account dismesso: contatta l'amministrazione.");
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

/**
 * Validazione pura per dismissione / riattivazione non distruttiva di un operatore.
 */
export function assertCanArchiveOperator(params: {
  actor: OperatorPermissionSubject;
  targetId: string;
  target: Partial<Operator> | null | undefined;
  archived: boolean;
}): void {
  const { actor, targetId, target, archived } = params;

  assertCanManageOperatorTarget(actor, {
    action: 'delete',
    targetExistingRole: target?.role,
  });

  if (!target) {
    throw new Error('Operatore non trovato.');
  }

  if (archived) {
    if (actor && (actor.id === targetId || (actor.uid && target.uid && actor.uid === target.uid))) {
      throw new Error('Operazione negata: non puoi dismettere il tuo stesso account.');
    }

    if (isOperatorTimerRunning(target)) {
      throw new Error(
        "Impossibile dismettere: l'operatore ha una timbratura attiva. Mettilo prima in pausa dalla Torre di Controllo."
      );
    }
  }
}

/**
 * Validazione pura per eliminazione definitiva:
 * consentita solo per profili non reali (`isReal === false`) oppure già dismessi (`isArchived === true`).
 */
export function assertCanDeleteOperator(params: {
  actor: OperatorPermissionSubject;
  targetId: string;
  target: Partial<Operator> | null | undefined;
}): void {
  const { actor, targetId, target } = params;

  assertCanManageOperatorTarget(actor, {
    action: 'delete',
    targetExistingRole: target?.role,
  });

  if (actor && (actor.id === targetId || (actor.uid && target?.uid && actor.uid === target.uid))) {
    throw new Error('Operazione negata: non puoi eliminare il tuo stesso account.');
  }

  if (target && target.isReal !== false && target.isArchived !== true) {
    throw new Error(
      "Operazione bloccata: per gli operatori reali utilizza prima 'Dismetti' per conservare intatti tutti gli storici di timbrature e report."
    );
  }

  if (target && (isOperatorTimerRunning(target) || target.stato === 'attivo')) {
    throw new Error(
      "Impossibile eliminare: l'operatore ha una timbratura attiva. Mettilo prima in pausa dalla Torre di Controllo."
    );
  }
}

/**
 * Validazione pura di proprietà per packagingUpdates in handlePhaseScanResult:
 * impedisce che un payload arbitrario aggiorni qta o flag su commesse estranee alla commessa/gruppo corrente.
 */
export function assertValidPackagingUpdateTargets(params: {
  isGroup: boolean;
  targetJobId: string;
  targetDocId: string;
  targetOrdinePF?: string | null;
  groupChildIds?: string[];
  groupChildPFs?: string[];
  packagingUpdates?: Array<{ jobId: string; actualQty: number }>;
}): void {
  const {
    isGroup,
    targetJobId,
    targetDocId,
    targetOrdinePF,
    groupChildIds = [],
    groupChildPFs = [],
    packagingUpdates = [],
  } = params;

  if (!Array.isArray(packagingUpdates) || packagingUpdates.length === 0) {
    return;
  }

  const allowedCandidates = (
    isGroup
      ? [...groupChildIds, ...groupChildPFs]
      : [targetJobId, targetDocId, targetOrdinePF]
  )
    .map((id) => String(id || '').trim())
    .filter(Boolean);

  for (const update of packagingUpdates) {
    const requestedId = String(update?.jobId || '').trim();
    if (!requestedId) {
      throw new Error('Operazione negata: ID commessa mancante in packagingUpdates.');
    }
    const isAllowed = allowedCandidates.some((allowed) =>
      areJobIdsEquivalent(allowed, requestedId)
    );
    if (!isAllowed) {
      throw new Error(
        `Operazione negata: la commessa "${requestedId}" non appartiene al target corrente.`
      );
    }
    if (!Number.isFinite(Number(update.actualQty)) || Number(update.actualQty) < 0) {
      throw new Error(
        `Quantità non valida per la commessa "${requestedId}".`
      );
    }
  }
}
