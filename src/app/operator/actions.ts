
'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import type { Department } from '@/types';
import { requireAuthenticatedOperator } from '@/lib/server-auth';
import { isAdminOrSupervisor } from '@/lib/permissions-utils';

const PRIVACY_DOC_ID = "currentPolicy";
const CONFIG_COLLECTION = "configuration";


export async function signPrivacyPolicy(operatorId: string): Promise<{ success: boolean; message: string }> {
  let verifiedOp;
  try {
    verifiedOp = await requireAuthenticatedOperator();
  } catch (authErr: any) {
    return { success: false, message: authErr?.message || 'Accesso Negato.' };
  }

  const isSelf =
    verifiedOp.id === operatorId ||
    (Boolean(verifiedOp.uid) && verifiedOp.uid === operatorId);
  if (!isSelf && !isAdminOrSupervisor(verifiedOp)) {
    return { success: false, message: 'Operazione negata: puoi firmare solo la tua informativa.' };
  }

  const targetOperatorId = isSelf ? verifiedOp.id : operatorId;
  const operatorRef = adminDb.collection("operators").doc(targetOperatorId);
  const policyRef = adminDb.collection(CONFIG_COLLECTION).doc(PRIVACY_DOC_ID);

  try {
    const operatorSnap = await operatorRef.get();
    const policySnap = await policyRef.get();
    if (!operatorSnap.exists) {
      return { success: false, message: 'Operatore non trovato.' };
    }

    const lastUpdated = policySnap.exists ? (policySnap.data() as any)?.lastUpdated : null;
    const policyVersion =
      lastUpdated && typeof lastUpdated.toMillis === 'function' ? lastUpdated.toMillis() : 0;

    await operatorRef.update({
      privacySigned: true,
      privacyVersion: policyVersion, // Store the version of the policy they signed
    });

    // Revalidate paths to show updated data
    revalidatePath('/admin/operator-management');
    revalidatePath('/operator');
    
    return { success: true, message: 'Informativa sulla privacy firmata con successo.' };
  } catch (error) {
    console.error("Error signing privacy policy:", error);
    return { success: false, message: 'Errore durante la firma dell\'informativa.' };
  }
}


export async function getDepartmentMap(): Promise<Record<string, string>> {
    const snapshot = await adminDb.collection("departments").get();
    if (snapshot.empty) {
        return {};
    }
    const departmentMap: Record<string, string> = {};
    snapshot.docs.forEach(d => {
        const data = d.data() as Department;
        departmentMap[data.code] = data.name;
    });
    return departmentMap;
}

export async function getPrivacyPolicyContent(): Promise<string> {
    const docSnap = await adminDb.collection(CONFIG_COLLECTION).doc(PRIVACY_DOC_ID).get();
    if (docSnap.exists) {
        return docSnap.data()?.content || '';
    }
    // Return a default policy if it doesn't exist
    return `<h1>Informativa sulla Riservatezza e Diritti di Proprietà</h1><p><strong>Power Flex S.r.l.</strong> detiene tutti i diritti esclusivi e la piena proprietà intellettuale sull'applicazione ProdFastXcan e su ogni suo componente, contenuto, algoritmo e dato in essa integrato o da essa generato.</p><p>È severamente vietata qualsiasi forma di divulgazione, riproduzione, distribuzione o utilizzo esterno di ProdFastXcan, in parte o per intero, senza la preventiva autorizzazione scritta di <strong>Power Flex S.r.l.</strong> Questo include, ma non si limita a, la condivisione di schermate, dati, funzionalità o logiche operative.</p><p>L'utilizzo di ProdFastXcan è esclusivamente concesso per fini interni all'azienda <strong>Power Flex S.r.l.</strong> e per le sole attività connesse ai processi di produzione. Ogni altro uso è espressamente proibito.</p><p><strong>La presente informativa è da intendersi accettata e vincolante per tutti gli utenti e collaboratori che accedono o utilizzano l'applicazione ProdFastXcan.</strong></p>`;
}
