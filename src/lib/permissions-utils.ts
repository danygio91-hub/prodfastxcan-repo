import type { JobPhase, Operator } from '@/types';
import { isExternalPhase, type PhaseTypeConfig } from './phase-utils';

/**
 * Cluster unico logistico MAG (bidirezionale / simmetrico).
 * Tutti i codici storici e le etichette equivalenti convergono nello stesso cluster operativo.
 */
export const MAG_CLUSTER_DEPARTMENTS = [
  'MAG',
  'MAGAZZINO',
  'QLTY',
  'QUALITA',
  'QUALITÀ',
  'COLLAUDO',
  'SUPPORT',
  'PACK',
  'IMBALLO',
  'QLTY_PACK',
] as const;

export const SUPPORT_EXPANDED_DEPARTMENTS = MAG_CLUSTER_DEPARTMENTS;

const MAG_CLUSTER_TRIGGER_SET = new Set<string>([
  ...MAG_CLUSTER_DEPARTMENTS,
  'MAGAZZINIERE',
]);

function normalizeRepartiInput(reparti?: string[] | string | null): string[] {
  if (Array.isArray(reparti)) return reparti;
  if (typeof reparti === 'string' && reparti.trim() !== '') return [reparti];
  return [];
}

/**
 * Espande i reparti di un operatore in modo simmetrico e case-insensitive:
 * qualsiasi token appartenente al cluster logistico MAG (`MAG`, `MAGAZZINO`, `QLTY`,
 * `QUALITA`, `QUALITÀ`, `COLLAUDO`, `SUPPORT`, `PACK`, `IMBALLO`, `QLTY_PACK`)
 * espande all'intero cluster `MAG_CLUSTER_DEPARTMENTS`.
 */
export function expandOperatorDepartments(reparti?: string[] | string | null): string[] {
  const rawList = normalizeRepartiInput(reparti);
  const expanded = new Set<string>();

  for (const r of rawList) {
    const clean = String(r ?? '').trim();
    if (!clean) continue;

    expanded.add(clean);
    const upper = clean.toUpperCase();
    expanded.add(upper);

    if (MAG_CLUSTER_TRIGGER_SET.has(upper)) {
      for (const token of MAG_CLUSTER_DEPARTMENTS) {
        expanded.add(token);
      }
    }
  }

  return Array.from(expanded);
}

/**
 * Verifica se l'operatore (o la lista reparti) appartiene al cluster logistico MAG.
 */
export function hasLogisticsDepartment(reparti?: string[] | string | null): boolean {
  const expanded = expandOperatorDepartments(reparti);
  return expanded.some((r) => MAG_CLUSTER_TRIGGER_SET.has(String(r ?? '').trim().toUpperCase()));
}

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
