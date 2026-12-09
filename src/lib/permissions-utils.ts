import type { JobPhase, Operator } from '@/types';
import {
  MAG_CLUSTER_DEPARTMENTS,
  expandOperatorDepartments,
  hasLogisticsDepartment,
  isExternalPhase,
  type PhaseTypeConfig,
} from './phase-utils';

export {
  MAG_CLUSTER_DEPARTMENTS,
  expandOperatorDepartments,
  hasLogisticsDepartment,
};

export const SUPPORT_EXPANDED_DEPARTMENTS = MAG_CLUSTER_DEPARTMENTS;

export type OperatorPermissionSubject = Partial<Operator> | null | undefined;

export function isAdminOrSupervisor(operator: OperatorPermissionSubject): boolean {
  return operator?.role === 'admin' || operator?.role === 'supervisor';
}

/**
 * Accesso alla pagina Carico Merce (/material-loading).
 */
export function canAccessMaterialLoading(operator: OperatorPermissionSubject): boolean {
  if (!operator) return false;
  if (isAdminOrSupervisor(operator)) return true;
  return hasLogisticsDepartment(operator.reparto);
}

/**
 * Accesso alla pagina Verifica Materiale (/material-check).
 */
export function canAccessMaterialCheck(operator: OperatorPermissionSubject): boolean {
  if (!operator) return false;
  if (isAdminOrSupervisor(operator)) return true;
  return hasLogisticsDepartment(operator.reparto);
}

/**
 * Accesso alla pagina Inventario (/inventory).
 */
export function canAccessInventory(operator: OperatorPermissionSubject): boolean {
  if (!operator) return false;
  if (isAdminOrSupervisor(operator)) return true;
  return Boolean(operator.canAccessInventory);
}

/**
 * Accesso alla pagina Scarico Materiale Manuale (/manual-withdrawal).
 */
export function canAccessManualWithdrawal(operator: OperatorPermissionSubject): boolean {
  if (!operator) return false;
  if (isAdminOrSupervisor(operator)) return true;
  return Boolean(operator.canAccessMaterialWithdrawal);
}

/**
 * Accesso alla creazione/gestione Packing List (/operator/packing).
 */
export function canManagePackingList(operator: OperatorPermissionSubject): boolean {
  if (!operator) return false;
  if (isAdminOrSupervisor(operator)) return true;
  return Boolean(operator.canManagePackingList);
}

/**
 * Visibilità e gestione globale di tutte le sessioni materiali aperte in officina.
 */
export function canManageGlobalSessions(operator: OperatorPermissionSubject): boolean {
  if (!operator) return false;
  if (isAdminOrSupervisor(operator)) return true;
  return Boolean(operator.canManageMaterialSessions);
}

/**
 * Abilitazione al pulsante "Salta Produzione (Vai a Qlty & Pack)" su /scan-job.
 */
export function canFastForwardToFinishing(operator: OperatorPermissionSubject): boolean {
  if (!operator) return false;
  if (isAdminOrSupervisor(operator)) return true;
  return hasLogisticsDepartment(operator.reparto);
}

/**
 * Verifica unificata (UI + Backend) se l'operatore può eseguire/gestire una specifica fase:
 * - admin/supervisor: sempre autorizzati
 * - fasi esterne (isExternalRouting / macroArea ESTERNA): sempre autorizzate
 * - altrimenti confronta `phase.departmentCodes` con `expandOperatorDepartments(operator.reparto)`
 *   in modo case-insensitive e con cluster simmetrico MAG.
 */
export function canWorkOnPhase(
  operator: OperatorPermissionSubject,
  phase: Pick<JobPhase, 'type' | 'departmentCodes'>,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!operator) return false;
  if (isAdminOrSupervisor(operator)) return true;
  if (isExternalPhase(phase.type, phaseTypes)) return true;

  const operatorReparti = expandOperatorDepartments(operator.reparto);
  const operatorRepartiUpper = new Set(operatorReparti.map((r) => String(r).trim().toUpperCase()));

  return (phase.departmentCodes || []).some((dc) => {
    const clean = String(dc ?? '').trim();
    if (!clean) return false;
    return operatorReparti.includes(clean) || operatorRepartiUpper.has(clean.toUpperCase());
  });
}

/**
 * Restituisce tutti gli ID validi con cui una sessione materiale può risultare intestata all'operatore
 * (`operator.id` su Firestore e/o Firebase Auth `uid`, deduplicati).
 */
export function getOperatorSessionIdentityIds(
  operator: OperatorPermissionSubject,
  authUid?: string | null
): string[] {
  return Array.from(
    new Set(
      [operator?.id, operator?.uid, authUid]
        .map((val) => String(val || '').trim())
        .filter(Boolean)
    )
  );
}

/**
 * Verifica se una sessione materiale appartiene all'operatore corrente confrontando sia `operator.id`
 * che `uid` (risolve il disallineamento storico `op-...` vs Firebase `uid`).
 */
export function isMaterialSessionOwnedByOperator(
  sessionOperatorId: string | null | undefined,
  operator: OperatorPermissionSubject,
  authUid?: string | null
): boolean {
  const cleanSessionOpId = String(sessionOperatorId || '').trim();
  if (!cleanSessionOpId) return false;
  const ids = getOperatorSessionIdentityIds(operator, authUid);
  return ids.includes(cleanSessionOpId);
}

