'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import type { Article, Department, JobOrder, MacroArea, Operator, WorkGroup, WorkPhaseTemplate, Workstation } from '@/types';
import { ensureStrictAdmin } from '@/lib/server-auth';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import {
  consolidateArticleDepartments,
  consolidateJobOrGroupDepartments,
  isLegacyDepartmentDocument,
  isLegacyDepartmentToken,
  parseLegacyCapacityDocTarget,
  remapDepartmentCodeArrayToMag,
  remapDepartmentCodeToMag,
} from '@/lib/department-consolidation-utils';

export interface DepartmentConsolidationCounts {
  departments: number;
  operators: number;
  workPhaseTemplates: number;
  articles: number;
  jobOrders: number;
  workGroups: number;
  workstations: number;
  capacityBuckets: number;
  settings: number;
}

export interface DepartmentConsolidationPreview {
  success: boolean;
  message?: string;
  totalRecords: number;
  legacyTokensFound: string[];
  counts: DepartmentConsolidationCounts;
}

export async function getDepartments(): Promise<Department[]> {
  const snapshot = await adminDb.collection('departments').get();
  if (snapshot.empty) {
    return [];
  }
  return snapshot.docs.map((d) => ({ ...d.data(), id: d.id } as Department));
}

export async function saveDepartment(formData: FormData): Promise<{ success: boolean; message: string }> {
  try {
    await ensureStrictAdmin();
    const id = String(formData.get('id') || '').trim();
    const rawCode = String(formData.get('code') || '')
      .trim()
      .toUpperCase();
    const name = String(formData.get('name') || '').trim();
    const rawMacroAreas = formData.getAll('macroAreas').map((v) => String(v)) as MacroArea[];
    const allowedMacroSet = new Set<MacroArea>(['PREPARAZIONE', 'PRODUZIONE', 'QLTY_PACK']);
    const macroAreas = Array.from(new Set(rawMacroAreas.filter((m) => allowedMacroSet.has(m))));
    if (macroAreas.length === 0) {
      macroAreas.push('PRODUZIONE');
    }

    const dependsOnPreparation = macroAreas.includes('PREPARAZIONE')
      ? false
      : formData.get('dependsOnPreparation') === 'on';

    if (!name || (!id && !rawCode)) {
      return { success: false, message: 'Codice e Nome sono obbligatori.' };
    }

    const docId = id || rawCode;
    const docRef = adminDb.collection('departments').doc(docId);
    let finalCode = rawCode;

    if (id) {
      const existingDoc = await docRef.get();
      if (existingDoc.exists) {
        const existingData = existingDoc.data() as Department;
        const lockedCode = String(existingData.code || id).trim().toUpperCase();
        if (rawCode && rawCode !== lockedCode) {
          return {
            success: false,
            message: 'Il codice reparto non può essere modificato dopo la creazione.',
          };
        }
        finalCode = existingData.code || lockedCode;
      }
    } else {
      const [existingDoc, duplicateCodeSnap] = await Promise.all([
        docRef.get(),
        adminDb.collection('departments').where('code', '==', rawCode).limit(1).get(),
      ]);
      if (existingDoc.exists || !duplicateCodeSnap.empty) {
        return { success: false, message: `Un reparto con codice '${rawCode}' esiste già.` };
      }
    }

    const data: Department = {
      id: docId,
      code: finalCode,
      name,
      macroAreas,
      dependsOnPreparation,
    };
    await docRef.set(data, { merge: true });

    revalidatePath('/admin/department-management');
    revalidatePath('/admin/operator-management');
    revalidatePath('/admin/work-phase-management');
    revalidatePath('/admin/programmazione');

    return { success: true, message: 'Reparto salvato con successo.' };
  } catch (error: any) {
    return {
      success: false,
      message: error?.message || 'Si è verificato un errore durante il salvataggio.',
    };
  }
}

export async function deleteDepartments(ids: string[]): Promise<{ success: boolean; message: string }> {
  if (!ids || ids.length === 0) {
    return { success: false, message: 'Nessun reparto selezionato.' };
  }
  try {
    await ensureStrictAdmin();

    const deptSnaps = await Promise.all(
      ids.map((id) => adminDb.collection('departments').doc(id).get())
    );
    const targetCodes = new Set<string>();
    deptSnaps.forEach((snap, idx) => {
      const data = snap.exists ? (snap.data() as Department) : null;
      const code = String(data?.code || ids[idx] || '').trim().toUpperCase();
      if (code) targetCodes.add(code);
    });

    const [operatorsSnap, phasesSnap, jobsSnap] = await Promise.all([
      adminDb.collection('operators').get(),
      adminDb.collection('workPhaseTemplates').get(),
      adminDb.collection('jobOrders').get(),
    ]);

    let opRefs = 0;
    operatorsSnap.docs.forEach((doc) => {
      const op = doc.data() as Operator;
      if ((op.reparto || []).some((r) => targetCodes.has(String(r || '').trim().toUpperCase()))) {
        opRefs++;
      }
    });

    let phaseRefs = 0;
    phasesSnap.docs.forEach((doc) => {
      const tpl = doc.data() as WorkPhaseTemplate;
      if ((tpl.departmentCodes || []).some((r) => targetCodes.has(String(r || '').trim().toUpperCase()))) {
        phaseRefs++;
      }
    });

    let jobRefs = 0;
    jobsSnap.docs.forEach((doc) => {
      const job = doc.data() as JobOrder;
      const topMatch = targetCodes.has(String(job.department || '').trim().toUpperCase());
      const phaseMatch = (job.phases || []).some((p) =>
        (p.departmentCodes || []).some((r) => targetCodes.has(String(r || '').trim().toUpperCase()))
      );
      if (topMatch || phaseMatch) {
        jobRefs++;
      }
    });

    if (opRefs > 0 || phaseRefs > 0 || jobRefs > 0) {
      const details: string[] = [];
      if (opRefs > 0) details.push(`${opRefs} operatori`);
      if (phaseRefs > 0) details.push(`${phaseRefs} fasi modello`);
      if (jobRefs > 0) details.push(`${jobRefs} commesse`);
      const codesLabel = Array.from(targetCodes).join(', ');
      return {
        success: false,
        message: `Impossibile eliminare (${codesLabel}): ancora assegnato a ${details.join(', ')}. Se stai rimuovendo reparti legacy, usa prima "Consolida Reparti → MAG".`,
      };
    }

    const batch = adminDb.batch();
    ids.forEach((id) => {
      batch.delete(adminDb.collection('departments').doc(id));
    });
    await batch.commit();

    revalidatePath('/admin/department-management');
    revalidatePath('/admin/operator-management');
    revalidatePath('/admin/work-phase-management');
    revalidatePath('/admin/programmazione');

    return { success: true, message: `${ids.length} reparti eliminati.` };
  } catch (error: any) {
    return {
      success: false,
      message: error?.message || "Si è verificato un errore durante l'eliminazione.",
    };
  }
}

export async function previewDepartmentConsolidationToMag(): Promise<DepartmentConsolidationPreview> {
  try {
    await ensureStrictAdmin();

    const [
      deptsSnap,
      operatorsSnap,
      phasesSnap,
      articlesSnap,
      jobsSnap,
      groupsSnap,
      workstationsSnap,
      bucketsSnap,
      settingsSnap,
    ] = await Promise.all([
      adminDb.collection('departments').get(),
      adminDb.collection('operators').get(),
      adminDb.collection('workPhaseTemplates').get(),
      adminDb.collection('articles').get(),
      adminDb.collection('jobOrders').get(),
      adminDb.collection('workGroups').get(),
      adminDb.collection('workstations').get(),
      adminDb.collection('capacityBuckets').get(),
      adminDb.collection('settings').get(),
    ]);

    const foundTokens = new Set<string>();
    const collectIfLegacy = (val?: string | null) => {
      const clean = String(val ?? '').trim();
      if (clean && isLegacyDepartmentToken(clean)) {
        foundTokens.add(clean);
      }
    };

    let departments = 0;
    deptsSnap.docs.forEach((doc) => {
      const data = { ...doc.data(), id: doc.id } as Department;
      if (doc.id !== 'MAG' && isLegacyDepartmentDocument(data)) {
        departments++;
        collectIfLegacy(doc.id);
        collectIfLegacy(data.code);
        collectIfLegacy(data.name);
      }
    });

    let operators = 0;
    operatorsSnap.docs.forEach((doc) => {
      const op = doc.data() as Operator;
      const res = remapDepartmentCodeArrayToMag(op.reparto);
      if (res.changed) {
        operators++;
        (op.reparto || []).forEach(collectIfLegacy);
      }
    });

    let workPhaseTemplates = 0;
    phasesSnap.docs.forEach((doc) => {
      const tpl = doc.data() as WorkPhaseTemplate;
      const res = remapDepartmentCodeArrayToMag(tpl.departmentCodes);
      if (res.changed) {
        workPhaseTemplates++;
        (tpl.departmentCodes || []).forEach(collectIfLegacy);
      }
    });

    let articles = 0;
    articlesSnap.docs.forEach((doc) => {
      const art = doc.data() as Article;
      const res = consolidateArticleDepartments(art);
      if (res.changed) {
        articles++;
        collectIfLegacy(art.department);
        collectIfLegacy(art.defaultDepartmentId);
        collectIfLegacy(art.defaultDepartmentCode);
      }
    });

    let jobOrders = 0;
    jobsSnap.docs.forEach((doc) => {
      const job = doc.data() as JobOrder;
      const res = consolidateJobOrGroupDepartments(job);
      if (res.changed) {
        jobOrders++;
        collectIfLegacy(job.department);
        (job.phases || []).forEach((p) => (p.departmentCodes || []).forEach(collectIfLegacy));
      }
    });

    let workGroups = 0;
    groupsSnap.docs.forEach((doc) => {
      const grp = doc.data() as WorkGroup;
      const res = consolidateJobOrGroupDepartments(grp);
      if (res.changed) {
        workGroups++;
        collectIfLegacy(grp.department);
        (grp.phases || []).forEach((p) => (p.departmentCodes || []).forEach(collectIfLegacy));
      }
    });

    let workstations = 0;
    workstationsSnap.docs.forEach((doc) => {
      const ws = doc.data() as Workstation;
      if (remapDepartmentCodeToMag(ws.departmentCode).changed) {
        workstations++;
        collectIfLegacy(ws.departmentCode);
      }
    });

    let capacityBuckets = 0;
    bucketsSnap.docs.forEach((doc) => {
      const parsed = parseLegacyCapacityDocTarget(doc.id, doc.data());
      if (parsed.isLegacy) {
        capacityBuckets++;
        collectIfLegacy(doc.id.split('_')[0]);
        collectIfLegacy(doc.data()?.dept);
      }
    });

    let settings = 0;
    settingsSnap.docs.forEach((doc) => {
      if (!doc.id.startsWith('default_capacity_')) return;
      const parsed = parseLegacyCapacityDocTarget(doc.id, doc.data());
      if (parsed.isLegacy) {
        settings++;
        collectIfLegacy(doc.id.replace(/^default_capacity_/i, ''));
        collectIfLegacy(doc.data()?.dept);
      }
    });

    const counts: DepartmentConsolidationCounts = {
      departments,
      operators,
      workPhaseTemplates,
      articles,
      jobOrders,
      workGroups,
      workstations,
      capacityBuckets,
      settings,
    };

    const totalRecords = Object.values(counts).reduce((acc, v) => acc + v, 0);

    return {
      success: true,
      totalRecords,
      legacyTokensFound: Array.from(foundTokens).sort(),
      counts,
    };
  } catch (error: any) {
    return {
      success: false,
      message: error?.message || "Errore durante l'anteprima del consolidamento reparti.",
      totalRecords: 0,
      legacyTokensFound: [],
      counts: {
        departments: 0,
        operators: 0,
        workPhaseTemplates: 0,
        articles: 0,
        jobOrders: 0,
        workGroups: 0,
        workstations: 0,
        capacityBuckets: 0,
        settings: 0,
      },
    };
  }
}

export async function applyDepartmentConsolidationToMag(): Promise<{
  success: boolean;
  message: string;
  totalUpdated: number;
  removedDepartments: string[];
}> {
  try {
    await ensureStrictAdmin();

    const [
      deptsSnap,
      operatorsSnap,
      phasesSnap,
      articlesSnap,
      jobsSnap,
      groupsSnap,
      workstationsSnap,
      bucketsSnap,
      settingsSnap,
    ] = await Promise.all([
      adminDb.collection('departments').get(),
      adminDb.collection('operators').get(),
      adminDb.collection('workPhaseTemplates').get(),
      adminDb.collection('articles').get(),
      adminDb.collection('jobOrders').get(),
      adminDb.collection('workGroups').get(),
      adminDb.collection('workstations').get(),
      adminDb.collection('capacityBuckets').get(),
      adminDb.collection('settings').get(),
    ]);

    type QueuedWrite =
      | { kind: 'set'; ref: admin.firestore.DocumentReference; data: any; merge?: boolean }
      | { kind: 'update'; ref: admin.firestore.DocumentReference; data: any }
      | { kind: 'delete'; ref: admin.firestore.DocumentReference };

    const writes: QueuedWrite[] = [];
    let totalUpdated = 0;

    // 1. Assicura l'esistenza di departments/MAG con macroAreas: ['PREPARAZIONE', 'QLTY_PACK']
    const magRef = adminDb.collection('departments').doc('MAG');
    const existingMagDoc = deptsSnap.docs.find((d) => d.id === 'MAG');
    if (!existingMagDoc) {
      writes.push({
        kind: 'set',
        ref: magRef,
        data: {
          id: 'MAG',
          code: 'MAG',
          name: 'Magazzino',
          macroAreas: ['PREPARAZIONE', 'QLTY_PACK'],
          dependsOnPreparation: false,
        },
        merge: true,
      });
      totalUpdated++;
    } else {
      const magData = existingMagDoc.data() as Department;
      const areas = new Set<MacroArea>(magData.macroAreas || []);
      let magChanged = false;
      if (!areas.has('PREPARAZIONE')) {
        areas.add('PREPARAZIONE');
        magChanged = true;
      }
      if (!areas.has('QLTY_PACK')) {
        areas.add('QLTY_PACK');
        magChanged = true;
      }
      if (magChanged || magData.code !== 'MAG') {
        writes.push({
          kind: 'set',
          ref: magRef,
          data: {
            id: 'MAG',
            code: 'MAG',
            macroAreas: Array.from(areas),
          },
          merge: true,
        });
        totalUpdated++;
      }
    }

    // 2. Operators
    operatorsSnap.docs.forEach((doc) => {
      const op = doc.data() as Operator;
      const res = remapDepartmentCodeArrayToMag(op.reparto);
      if (res.changed) {
        writes.push({ kind: 'update', ref: doc.ref, data: { reparto: res.next } });
        totalUpdated++;
      }
    });

    // 3. WorkPhaseTemplates
    phasesSnap.docs.forEach((doc) => {
      const tpl = doc.data() as WorkPhaseTemplate;
      const res = remapDepartmentCodeArrayToMag(tpl.departmentCodes);
      if (res.changed) {
        writes.push({ kind: 'update', ref: doc.ref, data: { departmentCodes: res.next } });
        totalUpdated++;
      }
    });

    // 4. Articles
    articlesSnap.docs.forEach((doc) => {
      const art = doc.data() as Article;
      const res = consolidateArticleDepartments(art);
      if (res.changed) {
        writes.push({ kind: 'update', ref: doc.ref, data: res.patch });
        totalUpdated++;
      }
    });

    // 5. JobOrders (lascia intatti status/macroArea === 'QLTY_PACK')
    jobsSnap.docs.forEach((doc) => {
      const job = doc.data() as JobOrder;
      const res = consolidateJobOrGroupDepartments(job);
      if (res.changed) {
        writes.push({ kind: 'update', ref: doc.ref, data: res.patch });
        totalUpdated++;
      }
    });

    // 6. WorkGroups (lascia intatti status === 'QLTY_PACK')
    groupsSnap.docs.forEach((doc) => {
      const grp = doc.data() as WorkGroup;
      const res = consolidateJobOrGroupDepartments(grp);
      if (res.changed) {
        writes.push({ kind: 'update', ref: doc.ref, data: res.patch });
        totalUpdated++;
      }
    });

    // 7. Workstations
    workstationsSnap.docs.forEach((doc) => {
      const ws = doc.data() as Workstation;
      const res = remapDepartmentCodeToMag(ws.departmentCode);
      if (res.changed) {
        writes.push({ kind: 'update', ref: doc.ref, data: { departmentCode: res.next } });
        totalUpdated++;
      }
    });

    // 8. CapacityBuckets
    const existingBucketIds = new Set(bucketsSnap.docs.map((d) => d.id));
    bucketsSnap.docs.forEach((doc) => {
      const data = doc.data();
      const parsed = parseLegacyCapacityDocTarget(doc.id, data);
      if (!parsed.isLegacy) return;

      if (parsed.targetMagDocId && !existingBucketIds.has(parsed.targetMagDocId)) {
        existingBucketIds.add(parsed.targetMagDocId);
        const { department: _legacyDept, ...rest } = data || {};
        writes.push({
          kind: 'set',
          ref: adminDb.collection('capacityBuckets').doc(parsed.targetMagDocId),
          data: { ...rest, dept: 'MAG' },
          merge: true,
        });
      }
      writes.push({ kind: 'delete', ref: doc.ref });
      totalUpdated++;
    });

    // 9. Settings default_capacity_*
    const existingSettingsIds = new Set(settingsSnap.docs.map((d) => d.id));
    settingsSnap.docs.forEach((doc) => {
      if (!doc.id.startsWith('default_capacity_')) return;
      const data = doc.data();
      const parsed = parseLegacyCapacityDocTarget(doc.id, data);
      if (!parsed.isLegacy) return;

      if (parsed.targetMagDocId && !existingSettingsIds.has(parsed.targetMagDocId)) {
        existingSettingsIds.add(parsed.targetMagDocId);
        writes.push({
          kind: 'set',
          ref: adminDb.collection('settings').doc(parsed.targetMagDocId),
          data: { ...data, dept: 'MAG' },
          merge: true,
        });
      }
      writes.push({ kind: 'delete', ref: doc.ref });
      totalUpdated++;
    });

    // 10. Elimina SOLO AL TERMINE i documenti doppioni da departments
    const removedDepartments: string[] = [];
    deptsSnap.docs.forEach((doc) => {
      const dept = { ...doc.data(), id: doc.id } as Department;
      if (doc.id !== 'MAG' && isLegacyDepartmentDocument(dept)) {
        writes.push({ kind: 'delete', ref: doc.ref });
        removedDepartments.push(dept.code || doc.id);
        totalUpdated++;
      }
    });

    // Commit in chunk <= 400 operazioni
    const CHUNK_SIZE = 400;
    for (let i = 0; i < writes.length; i += CHUNK_SIZE) {
      const chunk = writes.slice(i, i + CHUNK_SIZE);
      const batch = adminDb.batch();
      chunk.forEach((op) => {
        if (op.kind === 'set') {
          if (op.merge) {
            batch.set(op.ref, op.data, { merge: true });
          } else {
            batch.set(op.ref, op.data);
          }
        } else if (op.kind === 'update') {
          batch.update(op.ref, op.data);
        } else {
          batch.delete(op.ref);
        }
      });
      await batch.commit();
    }

    await bumpMrpSyncVersion(['stock', 'jobsBom'], 'department-management:consolidateToMag');
    revalidatePath('/admin/department-management');
    revalidatePath('/admin/operator-management');
    revalidatePath('/admin/work-phase-management');
    revalidatePath('/admin/article-management');
    revalidatePath('/admin/programmazione');
    revalidatePath('/admin/production-console');

    return {
      success: true,
      totalUpdated,
      removedDepartments,
      message:
        removedDepartments.length > 0
          ? `Consolidamento completato: ${totalUpdated} aggiornamenti eseguiti, rimossi i doppioni (${removedDepartments.join(', ')}).`
          : `Consolidamento completato: ${totalUpdated} record allineati verso MAG.`,
    };
  } catch (error: any) {
    console.error('Error applying department consolidation to MAG:', error);
    return {
      success: false,
      totalUpdated: 0,
      removedDepartments: [],
      message: error?.message || 'Errore durante il consolidamento reparti verso MAG.',
    };
  }
}
