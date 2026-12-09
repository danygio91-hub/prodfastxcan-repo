import * as z from 'zod';
import type { Operator } from '@/types';

export const AUTH_EMAIL_DOMAIN = 'prodfastxcan.app';

export const operatorFormSchema = z
  .object({
    id: z.string().optional(),
    nome: z.string().trim().min(1, 'Il nome è obbligatorio.'),
    email: z
      .string()
      .trim()
      .email('Formato email non valido.')
      .refine((email) => email.toLowerCase().endsWith(`@${AUTH_EMAIL_DOMAIN}`), {
        message: `L'email deve terminare con @${AUTH_EMAIL_DOMAIN}`,
      }),
    reparto: z.array(z.string()).optional(),
    role: z.enum(['admin', 'supervisor', 'operator'], {
      errorMap: () => ({ message: 'Selezionare un ruolo valido.' }),
    }),
    canAccessInventory: z.boolean().optional(),
    canAccessMaterialWithdrawal: z.boolean().optional(),
    canManageMaterialSessions: z.boolean().optional(),
    canManagePackingList: z.boolean().optional(),
    isReal: z.boolean().optional(),
  })
  .refine(
    (data) => {
      if (data.role === 'operator') {
        return Array.isArray(data.reparto) && data.reparto.length > 0;
      }
      return true;
    },
    {
      message: 'Selezionare almeno un reparto per il ruolo operatore.',
      path: ['reparto'],
    }
  );

export type OperatorFormValues = z.infer<typeof operatorFormSchema>;

export interface OperatorPresetConfig {
  id: 'production' | 'mag_base' | 'mag_full';
  label: string;
  reparto: string[];
  canAccessInventory: boolean;
  canAccessMaterialWithdrawal: boolean;
  canManageMaterialSessions: boolean;
  canManagePackingList: boolean;
}

export const OPERATOR_PRESETS: OperatorPresetConfig[] = [
  {
    id: 'production',
    label: 'Produzione',
    reparto: ['CP', 'CG'],
    canAccessInventory: false,
    canAccessMaterialWithdrawal: false,
    canManageMaterialSessions: false,
    canManagePackingList: false,
  },
  {
    id: 'mag_base',
    label: 'Magazzino Base',
    reparto: ['MAG'],
    canAccessInventory: false,
    canAccessMaterialWithdrawal: true,
    canManageMaterialSessions: false,
    canManagePackingList: false,
  },
  {
    id: 'mag_full',
    label: 'Magazzino & Spedizioni',
    reparto: ['MAG'],
    canAccessInventory: true,
    canAccessMaterialWithdrawal: true,
    canManageMaterialSessions: true,
    canManagePackingList: true,
  },
];

/**
 * Verifica l'unicità di `nome_normalized` ed `email` tra gli operatori esistenti,
 * escludendo il record corrente in caso di modifica.
 */
export function findDuplicateOperatorConflict(
  existingOperators: Array<Partial<Operator>>,
  candidate: { id?: string | null; nome: string; email: string }
): string | null {
  const targetNomeNorm = candidate.nome.trim().toLowerCase();
  const targetEmailNorm = candidate.email.trim().toLowerCase();

  for (const op of existingOperators) {
    if (candidate.id && op.id === candidate.id) continue;

    const existingNomeNorm = (op.nome_normalized || op.nome || '').trim().toLowerCase();
    if (targetNomeNorm && existingNomeNorm === targetNomeNorm) {
      return `Esiste già un operatore registrato con il nome "${candidate.nome.trim()}".`;
    }

    const existingEmailNorm = (op.email || '').trim().toLowerCase();
    if (targetEmailNorm && existingEmailNorm === targetEmailNorm) {
      return `Esiste già un operatore registrato con l'email "${candidate.email.trim().toLowerCase()}".`;
    }
  }

  return null;
}

