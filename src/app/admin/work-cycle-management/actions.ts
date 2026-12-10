
'use server';

import { revalidatePath } from 'next/cache';
import * as z from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { type WorkCycle, type WorkPhaseTemplate } from '@/types';
import { ensureAdmin } from '@/lib/server-auth';
import { getGlobalSettings } from '@/lib/settings-actions';
import { isPreparationPhase, type PhaseTypeConfig } from '@/lib/phase-utils';

// --- Schemas ---
const workCycleSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(3, 'Il nome del ciclo deve avere almeno 3 caratteri.'),
  description: z.string().min(10, 'La descrizione è obbligatoria.'),
  phaseTemplateIds: z.array(z.string()).min(1, 'Selezionare almeno una fase di lavorazione.'),
  phaseWeights: z.array(z.number()).optional(),
  blockingPrepPhaseIds: z.array(z.string()).default([]).optional(),
  nonBlockingPrepPhaseIds: z.array(z.string()).default([]).optional(),
});

// --- Actions ---

export async function getWorkPhaseTemplates(): Promise<WorkPhaseTemplate[]> {
  const snapshot = await adminDb.collection('workPhaseTemplates').orderBy("name").get();
  const list = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id } as WorkPhaseTemplate));
  return list;
}

export async function getWorkCycles(): Promise<WorkCycle[]> {
  const snapshot = await adminDb.collection('workCycles').get();
  const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }) as WorkCycle);
  return list;
}

export async function saveWorkCycle(formData: FormData) {
  try {
    await ensureAdmin();
  } catch (error: any) {
    return { success: false, message: error?.message || 'Accesso negato.' };
  }
  const rawData = {
    id: formData.get('id') || undefined,
    name: formData.get('name'),
    description: formData.get('description'),
    phaseTemplateIds: formData.getAll('phaseTemplateIds'),
    phaseWeights: formData.getAll('phaseWeights').map(v => Number(v)),
    blockingPrepPhaseIds: formData.getAll('blockingPrepPhaseIds').map(v => String(v)),
    nonBlockingPrepPhaseIds: formData.getAll('nonBlockingPrepPhaseIds').map(v => String(v)),
  };

  const validatedFields = workCycleSchema.safeParse(rawData);

  if (!validatedFields.success) {
    return {
      success: false,
      message: 'Dati del modulo non validi.',
      errors: validatedFields.error.flatten().fieldErrors,
    };
  }

  const { id, name, description, phaseTemplateIds, phaseWeights, blockingPrepPhaseIds, nonBlockingPrepPhaseIds } = validatedFields.data;

  // Normalizza blockingPrepPhaseIds / nonBlockingPrepPhaseIds alle sole fasi di PREPARAZIONE presenti nel ciclo
  const [templatesSnap, globalSettings] = await Promise.all([
    adminDb.collection('workPhaseTemplates').get(),
    getGlobalSettings(),
  ]);
  const templatesById = new Map<string, WorkPhaseTemplate>(
    templatesSnap.docs.map((d) => [d.id, { ...(d.data() as WorkPhaseTemplate), id: d.id }])
  );
  const phaseTypes = (globalSettings?.phaseTypes || []) as PhaseTypeConfig[];
  const selectedIdsSet = new Set(phaseTemplateIds);
  const normalizePrepOverrideList = (rawIds?: ReadonlyArray<string>): string[] =>
    Array.from(
      new Set(
        (rawIds || [])
          .map((pid) => String(pid || '').trim())
          .filter((pid) => {
            if (!pid || !selectedIdsSet.has(pid)) return false;
            const tpl = templatesById.get(pid);
            return tpl ? isPreparationPhase(tpl.type, phaseTypes) : false;
          })
      )
    );

  const cleanBlockingPrepPhaseIds = normalizePrepOverrideList(blockingPrepPhaseIds);
  const blockingSet = new Set(cleanBlockingPrepPhaseIds);
  const cleanNonBlockingPrepPhaseIds = normalizePrepOverrideList(nonBlockingPrepPhaseIds).filter(
    (pid) => !blockingSet.has(pid)
  );

  const dataToSave: Omit<WorkCycle, 'id'> = {
    name,
    description,
    phaseTemplateIds,
    phaseWeights: phaseWeights || phaseTemplateIds.map(() => 1),
    blockingPrepPhaseIds: cleanBlockingPrepPhaseIds,
    nonBlockingPrepPhaseIds: cleanNonBlockingPrepPhaseIds,
  };

  if (id) {
    // Update existing cycle
    await adminDb.collection("workCycles").doc(id).set(dataToSave, { merge: true });
    revalidatePath('/admin/work-cycle-management');
    revalidatePath('/admin/work-phase-management');
    revalidatePath('/admin/programmazione');
    return { success: true, message: 'Ciclo di lavorazione aggiornato con successo.' };
  } else {
    // Add new cycle
    const newId = `wc-${Date.now()}`;
    await adminDb.collection("workCycles").doc(newId).set(dataToSave);
    revalidatePath('/admin/work-cycle-management');
    revalidatePath('/admin/work-phase-management');
    revalidatePath('/admin/programmazione');
    return { success: true, message: 'Ciclo di lavorazione creato con successo.' };
  }
}

export async function deleteWorkCycle(id: string): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin();
    await adminDb.collection("workCycles").doc(id).delete();
    revalidatePath('/admin/work-cycle-management');
    return { success: true, message: 'Ciclo di lavorazione eliminato con successo.' };
  } catch (error: any) {
    console.error("Error deleting work cycle:", error);
    return { success: false, message: error?.message || "Errore durante l'eliminazione del ciclo." };
  }
}

export async function deleteSelectedWorkCycles(ids: string[]): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin();
    if (!ids || ids.length === 0) {
      return { success: false, message: 'Nessun ID fornito per l\'eliminazione.' };
    }
    const batch = adminDb.batch();
    ids.forEach(id => {
      batch.delete(adminDb.collection("workCycles").doc(id));
    });
    await batch.commit();
    revalidatePath('/admin/work-cycle-management');
    return { success: true, message: `${ids.length} cicli eliminati con successo.` };
  } catch (error: any) {
    console.error("Error deleting selected work cycles:", error);
    return { success: false, message: error?.message || "Errore durante l'eliminazione dei cicli." };
  }
}


