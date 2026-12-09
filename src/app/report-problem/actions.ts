'use server';

import { revalidatePath } from 'next/cache';
import * as z from 'zod';
import { adminDb } from '@/lib/firebase-admin';
import { getJobOrderRefAndSnap } from '@/lib/firestore-utils';
import { requireAuthenticatedOperator } from '@/lib/server-auth';
import type { ProductionProblemReport } from '@/types';

const createProductionProblemSchema = z.object({
  problemType: z.string().min(1, 'Seleziona un motivo.'),
  notes: z.string().max(500, 'Le note non possono superare i 500 caratteri.').optional(),
  jobOrderPF: z.string().max(80).optional(),
  operatorId: z.string().min(1, 'Operatore non identificato.'),
  operatorName: z.string().min(1, 'Nome operatore mancante.'),
});

export type CreateProductionProblemInput = z.infer<typeof createProductionProblemSchema>;

/**
 * FASE 120-BIS: Registra una segnalazione operatore reale in `productionProblemReports`
 * in stato `open` come pura notifica all'ufficio, SENZA bloccare né sospendere alcuna commessa.
 */
export async function createProductionProblemReport(
  input: CreateProductionProblemInput
): Promise<{ success: boolean; message: string; id?: string }> {
  let verifiedOp;
  try {
    verifiedOp = await requireAuthenticatedOperator();
  } catch (authErr: any) {
    return {
      success: false,
      message: authErr?.message || 'Sessione non valida: effettua nuovamente il login.',
    };
  }
  const parsed = createProductionProblemSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      message: parsed.error.errors[0]?.message || 'Dati della segnalazione non validi.',
    };
  }

  try {
    const { problemType, notes, jobOrderPF, operatorName } = parsed.data;
    const rawOrderPF = (jobOrderPF || '').trim();
    const cleanNotes = (notes || '').trim();

    let resolvedJobId = '';
    let resolvedOrderPF = rawOrderPF;

    // Lookup in SOLA LETTURA per collegare l'eventuale commessa senza MAI modificarla o bloccarla
    if (rawOrderPF) {
      try {
        const { jobSnap } = await getJobOrderRefAndSnap(adminDb, rawOrderPF);
        if (jobSnap.exists) {
          resolvedJobId = jobSnap.id;
          const jobData = jobSnap.data() as any;
          if (jobData?.ordinePF) {
            resolvedOrderPF = String(jobData.ordinePF);
          }
        }
      } catch (lookupErr) {
        console.warn('[createProductionProblemReport] Lookup commessa opzionale fallito:', lookupErr);
      }
    }

    const reportPayload: Omit<ProductionProblemReport, 'id'> = {
      jobId: resolvedJobId,
      jobOrderPF: resolvedOrderPF,
      phaseId: '',
      phaseName: 'Segnalazione Libera',
      problemType: problemType.trim(),
      operatorId: verifiedOp.id,
      operatorName: (verifiedOp.nome || operatorName).trim(),
      reportDate: new Date().toISOString(),
      status: 'open',
      source: 'standalone',
      ...(cleanNotes ? { notes: cleanNotes } : {}),
    };

    const docRef = await adminDb.collection('productionProblemReports').add(reportPayload);
    revalidatePath('/admin/non-conformity-reports');

    return {
      success: true,
      id: docRef.id,
      message: 'Segnalazione registrata e inviata all\'ufficio.',
    };
  } catch (error) {
    console.error('[createProductionProblemReport] Errore salvataggio:', error);
    return {
      success: false,
      message:
        error instanceof Error
          ? error.message
          : 'Errore durante il salvataggio della segnalazione.',
    };
  }
}

