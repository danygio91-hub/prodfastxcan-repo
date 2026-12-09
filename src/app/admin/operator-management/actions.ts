'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import { type Operator, type Department } from '@/types';
import { ensureAdmin } from '@/lib/server-auth';
import { assertCanManageOperatorTarget } from '@/lib/server-auth-guards';
import {
  operatorFormSchema,
  findDuplicateOperatorConflict,
  type OperatorFormValues,
} from '@/lib/operator-validation-utils';

export async function getOperators(): Promise<Operator[]> {
  const operatorSnapshot = await adminDb.collection('operators').get();
  return operatorSnapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id } as Operator));
}

export async function getDepartments(): Promise<Department[]> {
  const snapshot = await adminDb.collection('departments').get();
  if (snapshot.empty) {
    return [];
  }
  return snapshot.docs.map((d) => ({ ...d.data(), id: d.id } as Department));
}

export async function saveOperator(
  rawData: OperatorFormValues
): Promise<{ success: boolean; message: string; errors?: any }> {
  try {
    const actor = await ensureAdmin();
    const validatedFields = operatorFormSchema.safeParse(rawData);

    if (!validatedFields.success) {
      return {
        success: false,
        message: 'Dati del modulo non validi.',
        errors: validatedFields.error.flatten().fieldErrors,
      };
    }

    const { id, email } = validatedFields.data;
    const nome = validatedFields.data.nome.trim();
    const role = validatedFields.data.role;
    const nome_normalized = nome.toLowerCase();
    const emailNormalized = email.trim().toLowerCase();

    const allOperatorsSnap = await adminDb.collection('operators').get();
    const allOperators = allOperatorsSnap.docs.map(
      (doc) => ({ ...doc.data(), id: doc.id } as Operator)
    );

    if (id) {
      const existingOp = allOperators.find((op) => op.id === id);
      assertCanManageOperatorTarget(actor, {
        action: 'update',
        targetExistingRole: existingOp?.role,
        requestedRole: role,
      });
    } else {
      assertCanManageOperatorTarget(actor, {
        action: 'create',
        requestedRole: role,
      });
    }

    const duplicateError = findDuplicateOperatorConflict(allOperators, {
      id,
      nome,
      email: emailNormalized,
    });
    if (duplicateError) {
      return { success: false, message: duplicateError };
    }

    const normalizedReparto =
      role === 'operator'
        ? Array.from(new Set((validatedFields.data.reparto || []).map((r) => r.trim()).filter(Boolean)))
        : [];

    const dataToSave: Partial<Operator> = {
      nome,
      reparto: normalizedReparto,
      role,
      nome_normalized,
      email: emailNormalized,
      canAccessInventory: validatedFields.data.canAccessInventory || false,
      canAccessMaterialWithdrawal: validatedFields.data.canAccessMaterialWithdrawal || false,
      canManageMaterialSessions: validatedFields.data.canManageMaterialSessions || false,
      canManagePackingList: validatedFields.data.canManagePackingList || false,
      isReal: validatedFields.data.isReal ?? true,
    };

    if (id) {
      await adminDb.collection('operators').doc(id).set(dataToSave, { merge: true });
      revalidatePath('/admin/operator-management');
      revalidatePath('/admin/attendance-calendar');
      return { success: true, message: 'Operatore aggiornato con successo.' };
    } else {
      const newId = `op-${Date.now()}`;
      const newOperator: Operator = {
        id: newId,
        ...dataToSave,
        stato: 'inattivo',
        privacySigned: false,
      } as Operator;
      await adminDb.collection('operators').doc(newId).set(newOperator);
      revalidatePath('/admin/operator-management');
      revalidatePath('/admin/attendance-calendar');
      return { success: true, message: 'Operatore aggiunto con successo.' };
    }
  } catch (error: any) {
    console.error('Error saving operator:', error);
    return {
      success: false,
      message: error?.message || "Errore durante il salvataggio dell'operatore.",
    };
  }
}

export async function deleteOperator(id: string): Promise<{ success: boolean; message: string }> {
  try {
    const actor = await ensureAdmin();
    const targetRef = adminDb.collection('operators').doc(id);
    const targetSnap = await targetRef.get();
    const targetData = targetSnap.exists ? (targetSnap.data() as Operator) : undefined;

    assertCanManageOperatorTarget(actor, {
      action: 'delete',
      targetExistingRole: targetData?.role,
    });

    if (actor.id === id || (actor.uid && targetData?.uid && actor.uid === targetData.uid)) {
      return {
        success: false,
        message: 'Operazione negata: non puoi eliminare il tuo stesso account.',
      };
    }

    if (targetData && (targetData.stato === 'attivo' || Boolean(targetData.activePhaseName))) {
      return {
        success: false,
        message:
          "Impossibile eliminare: l'operatore ha una timbratura attiva. Mettilo prima in pausa dalla Torre di Controllo.",
      };
    }

    const identityIds = Array.from(new Set([id, targetData?.uid].filter(Boolean) as string[]));
    if (identityIds.length > 0) {
      const openSessionsSnap = await adminDb
        .collection('materialSessions')
        .where('status', '==', 'open')
        .get();
      const hasOpenSession = openSessionsSnap.docs.some((doc) =>
        identityIds.includes(String(doc.data()?.operatorId || '').trim())
      );
      if (hasOpenSession) {
        return {
          success: false,
          message:
            "Impossibile eliminare: l'operatore ha sessioni materiale aperte. Chiudile prima di procedere.",
        };
      }
    }

    await targetRef.delete();
    revalidatePath('/admin/operator-management');
    revalidatePath('/admin/attendance-calendar');
    return { success: true, message: 'Operatore eliminato con successo.' };
  } catch (error: any) {
    console.error('Error deleting operator:', error);
    return {
      success: false,
      message: error?.message || "Errore durante l'eliminazione dell'operatore.",
    };
  }
}
