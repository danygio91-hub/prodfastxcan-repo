
import { adminDb } from './firebase-admin';

/**
 * Invia un impulso di sincronizzazione a tutti gli operatori attivi su una determinata commessa o gruppo.
 * Sfrutta il listener già attivo sul profilo dell'operatore (AuthProvider) per zero costi aggiuntivi.
 */
export async function pulseOperatorsForJob(jobId: string | string[]) {
    try {
        const rawIds = Array.isArray(jobId) ? jobId : [jobId];
        const jobIds = Array.from(new Set(rawIds.map((id) => String(id || '').trim()).filter(Boolean)));
        if (jobIds.length === 0) return;

        const docRefsMap = new Map<string, FirebaseFirestore.DocumentReference>();
        for (let i = 0; i < jobIds.length; i += 30) {
            const chunk = jobIds.slice(i, i + 30);
            const [byJobIdSnap, byDocIdSnap] = await Promise.all([
                adminDb.collection("operators").where("activeJobId", "in", chunk).get(),
                adminDb.collection("operators").where("activeJobDocId", "in", chunk).get(),
            ]);
            byJobIdSnap.docs.forEach((doc) => docRefsMap.set(doc.id, doc.ref));
            byDocIdSnap.docs.forEach((doc) => docRefsMap.set(doc.id, doc.ref));
        }

        if (docRefsMap.size === 0) return;

        const batch = adminDb.batch();
        const now = Date.now();

        docRefsMap.forEach((ref) => {
            batch.update(ref, { syncPulse: now });
        });

        await batch.commit();
    } catch (error) {
        console.error("Errore durante l'invio del sync pulse ai lavoratori:", error);
    }
}
