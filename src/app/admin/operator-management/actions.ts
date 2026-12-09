'use server';

import { revalidatePath } from 'next/cache';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { type Operator, type Department } from '@/types';
import { ensureAdmin } from '@/lib/server-auth';
import {
  assertCanManageOperatorTarget,
  assertCanArchiveOperator,
  assertCanDeleteOperator,
} from '@/lib/server-auth-guards';
import {
  operatorFormSchema,
  findDuplicateOperatorConflict,
  type OperatorFormValues,
} from '@/lib/operator-validation-utils';

async function hasOpenMaterialSessionsForOperator(
  operatorDocId: string,
  operatorUid?: string | null
): Promise<boolean> {
  const identityIds = Array.from(
    new Set([operatorDocId, operatorUid].filter(Boolean) as string[])
  );
  if (identityIds.length === 0) return false;

  const openSessionsSnap = await adminDb
    .collection('materialSessions')
    .where('status', '==', 'open')
    .get();

  return openSessionsSnap.docs.some((doc) =>
    identityIds.includes(String(doc.data()?.operatorId || '').trim())
  );
}

async function syncFirebaseAuthDisabledState(
  target: Partial<Operator>,
  disabled: boolean
): Promise<void> {
  let authUid: string | null = target.uid ? String(target.uid).trim() : null;
  try {
    if (!authUid && target.email) {
      const userRecord = await adminAuth.getUserByEmail(target.email.trim().toLowerCase());
      authUid = userRecord.uid;
    }
    if (!authUid) return;

    await adminAuth.updateUser(authUid, { disabled });
    if (disabled) {
      await adminAuth.revokeRefreshTokens(authUid);
    }
  } catch (authError) {
    console.warn(
      `Avviso sincronizzazione Firebase Auth (disabled=${disabled}) per operatore ${target.id || target.email}:`,
      authError
    );
  }
}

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
      revalidatePath('/admin/reports');
      return { success: true, message: 'Operatore aggiornato con successo.' };
    } else {
      const newId = `op-${Date.now()}`;
      const newOperator: Operator = {
        id: newId,
        ...dataToSave,
        stato: 'inattivo',
        privacySigned: false,
        isArchived: false,
        archivedAt: null,
      } as Operator;
      await adminDb.collection('operators').doc(newId).set(newOperator);
      revalidatePath('/admin/operator-management');
      revalidatePath('/admin/reports');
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

export async function setOperatorArchivedStatus(
  id: string,
  archived: boolean
): Promise<{ success: boolean; message: string }> {
  try {
    const actor = await ensureAdmin();
    const targetRef = adminDb.collection('operators').doc(id);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) {
      return { success: false, message: 'Operatore non trovato.' };
    }

    const targetData = { ...targetSnap.data(), id: targetSnap.id } as Operator;

    assertCanArchiveOperator({
      actor,
      targetId: id,
      target: targetData,
      archived,
    });

    if (archived) {
      const hasOpenSession = await hasOpenMaterialSessionsForOperator(id, targetData.uid);
      if (hasOpenSession) {
        return {
          success: false,
          message:
            "Impossibile dismettere: l'operatore ha sessioni materiale aperte. Chiudile prima dalle Sessioni Globali.",
        };
      }

      await targetRef.update({
        isArchived: true,
        archivedAt: new Date().toISOString(),
        stato: 'inattivo',
        activeJobId: null,
        activeJobDocId: null,
        activePhaseName: null,
        activeSessionStart: null,
        syncPulse: Date.now(),
      });

      await syncFirebaseAuthDisabledState(targetData, true);

      revalidatePath('/admin/operator-management');
      revalidatePath('/admin/reports');
      revalidatePath('/admin/privacy-management');
      revalidatePath('/admin/production-console');
      return {
        success: true,
        message: 'Operatore dismesso. Accesso bloccato e dati storici conservati integralmente.',
      };
    }

    await targetRef.update({
      isArchived: false,
      archivedAt: null,
    });

    await syncFirebaseAuthDisabledState(targetData, false);

    revalidatePath('/admin/operator-management');
    revalidatePath('/admin/reports');
    revalidatePath('/admin/privacy-management');
    revalidatePath('/admin/production-console');
    return { success: true, message: 'Operatore riattivato con successo.' };
  } catch (error: any) {
    console.error('Error updating operator archive status:', error);
    return {
      success: false,
      message: error?.message || "Errore durante l'aggiornamento dello stato dell'operatore.",
    };
  }
}

export async function deleteOperator(id: string): Promise<{ success: boolean; message: string }> {
  try {
    const actor = await ensureAdmin();
    const targetRef = adminDb.collection('operators').doc(id);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) {
      return { success: false, message: 'Operatore non trovato.' };
    }
    const targetData = { ...targetSnap.data(), id: targetSnap.id } as Operator;

    assertCanDeleteOperator({
      actor,
      targetId: id,
      target: targetData,
    });

    const hasOpenSession = await hasOpenMaterialSessionsForOperator(id, targetData.uid);
    if (hasOpenSession) {
      return {
        success: false,
        message:
          "Impossibile eliminare: l'operatore ha sessioni materiale aperte. Chiudile prima di procedere.",
      };
    }

    await targetRef.delete();
    revalidatePath('/admin/operator-management');
    revalidatePath('/admin/reports');
    return { success: true, message: 'Operatore eliminato definitivamente.' };
  } catch (error: any) {
    console.error('Error deleting operator:', error);
    return {
      success: false,
      message: error?.message || "Errore durante l'eliminazione dell'operatore.",
    };
  }
}
