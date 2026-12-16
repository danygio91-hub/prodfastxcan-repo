import type { MaterialWithdrawal } from '@/types';

export type WithdrawalProvenanceKind =
  | 'inventory_adjustment'
  | 'session'
  | 'manual'
  | 'production';

export interface WithdrawalProvenanceInfo {
  kind: WithdrawalProvenanceKind;
  label: string;
  color: string;
  badgeClass?: string;
}

/**
 * Restituisce true se il movimento è uno storno annullato.
 */
export function isCancelledWithdrawal(
  w?: Pick<MaterialWithdrawal, 'status'> | null
): boolean {
  return w?.status === 'cancelled';
}

/**
 * Restituisce true se il movimento è una rettifica di riconciliazione inventario SSoT
 * (mai da confondere con prelievi operativi di produzione o scarichi manuali).
 */
export function isInventoryAdjustmentWithdrawal(
  w?: Pick<MaterialWithdrawal, 'source' | 'type'> | null
): boolean {
  return w?.source === 'inventory_reconciliation' || w?.type === 'RETTIFICA_INVENTARIO';
}

/**
 * Filtra i movimenti per i report prelievi/consumi:
 * - esclude SEMPRE gli storni annullati (`status === 'cancelled'`);
 * - esclude di default le rettifiche inventario (`source === 'inventory_reconciliation' || type === 'RETTIFICA_INVENTARIO'`)
 *   a meno che `includeInventoryAdjustments` non sia esplicitamente `true`.
 */
export function filterWithdrawalsForReport<
  T extends Pick<MaterialWithdrawal, 'status' | 'source' | 'type'>
>(
  withdrawals: readonly T[],
  options?: { includeInventoryAdjustments?: boolean }
): T[] {
  const includeAdj = Boolean(options?.includeInventoryAdjustments);
  return (Array.isArray(withdrawals) ? withdrawals : []).filter((w) => {
    if (!w) return false;
    if (isCancelledWithdrawal(w)) return false;
    if (!includeAdj && isInventoryAdjustmentWithdrawal(w)) return false;
    return true;
  });
}

/**
 * Classifica la provenienza di un movimento in UI.
 * Le rettifiche inventario sono sempre etichettate esplicitamente come "Rettifica Inventario"
 * e MAI come "Scarico Manuale" (anche se `jobIds` è vuoto).
 */
export function getWithdrawalProvenanceInfo(
  w?: Pick<MaterialWithdrawal, 'source' | 'type' | 'sessionId' | 'jobOrderPFs' | 'jobIds'> | null
): WithdrawalProvenanceInfo {
  if (isInventoryAdjustmentWithdrawal(w)) {
    return {
      kind: 'inventory_adjustment',
      label: 'Rettifica Inventario',
      color: 'text-amber-400',
      badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    };
  }
  if (w?.source === 'session' || w?.sessionId) {
    return {
      kind: 'session',
      label: 'Sessione Materiale',
      color: 'text-blue-400',
    };
  }
  if (
    w?.source === 'manual' ||
    (w?.jobOrderPFs || []).includes('SCARICO_MANUALE') ||
    (w?.jobIds && w.jobIds.length === 0)
  ) {
    return {
      kind: 'manual',
      label: 'Scarico Manuale',
      color: 'text-orange-400',
    };
  }
  if (w?.source === 'production') {
    return {
      kind: 'production',
      label: 'Scarico Produzione',
      color: 'text-emerald-400',
    };
  }
  return {
    kind: 'production',
    label: 'Produzione',
    color: 'text-muted-foreground',
  };
}

