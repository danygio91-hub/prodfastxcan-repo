'use server';

import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import type {
  RawMaterial,
  Packaging,
  InventoryRecord,
  MaterialWithdrawal,
  InventoryCountingSession,
} from '@/types';
import * as z from 'zod';
import { revalidatePath } from 'next/cache';
import { hydrateMaterialWithWithdrawals } from '@/lib/stock-logic';
import {
  computeInventoryMetrics,
  getAggregatedLotsForMaterial,
  getAllowedInventoryInputUnits,
  normInventoryLot,
} from '@/lib/inventory-ledger-logic';
import {
  normalizeInventorySession,
  normalizeInventorySessionScope,
  normalizeInventorySessionStatus,
} from '@/lib/inventory-session-utils';
import { requireInventoryOperator } from '@/lib/server-auth';

function serializeFirestoreData<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

export interface ActiveOperatorInventorySessionInfo {
  activeSession: {
    id: string;
    name: string;
    scope: 'FULL' | 'PARTIAL';
    openedAt: string;
  } | null;
  reviewSessionName: string | null;
}

async function resolveCurrentInventorySessionStates(): Promise<ActiveOperatorInventorySessionInfo> {
  const snap = await adminDb.collection('inventoryCountingSessions').get();
  if (snap.empty) {
    return { activeSession: null, reviewSessionName: null };
  }

  const sessions = snap.docs
    .map((d) => normalizeInventorySession({ ...(d.data() || {}), id: d.id }))
    .sort((a, b) => (b.openedAt || '').localeCompare(a.openedAt || ''));

  const openSession = sessions.find(
    (s) => normalizeInventorySessionStatus(s.status) === 'OPEN'
  );
  const reviewSession = sessions.find(
    (s) => normalizeInventorySessionStatus(s.status) === 'REVIEW'
  );

  return {
    activeSession: openSession
      ? {
          id: openSession.id,
          name: openSession.name,
          scope: normalizeInventorySessionScope(openSession.scope),
          openedAt: openSession.openedAt,
        }
      : null,
    reviewSessionName: reviewSession ? reviewSession.name : null,
  };
}

export async function getActiveOperatorInventorySession(): Promise<ActiveOperatorInventorySessionInfo> {
  await requireInventoryOperator();
  try {
    return await resolveCurrentInventorySessionStates();
  } catch {
    return { activeSession: null, reviewSessionName: null };
  }
}

export async function getActiveInventoryCountingSession(): Promise<InventoryCountingSession | null> {
  try {
    const { activeSession } = await resolveCurrentInventorySessionStates();
    if (!activeSession) return null;
    return {
      id: activeSession.id,
      name: activeSession.name,
      year: new Date(activeSession.openedAt).getFullYear() || new Date().getFullYear(),
      status: 'OPEN',
      scope: activeSession.scope,
      openedAt: activeSession.openedAt,
      closedAt: null,
    };
  } catch {
    return null;
  }
}

export async function getPackagingItems(): Promise<Packaging[]> {
  const snapshot = await adminDb.collection('packaging').orderBy('name').get();
  return snapshot.docs.map((doc) => ({ ...(doc.data() as Packaging), id: doc.id }));
}

/**
 * Fallback search for Operator Inventory: searches materials by code, description, or lot number,
 * returning hydrated materials with live SSoT batch quantities.
 */
export async function searchInventoryMaterials(query: string): Promise<RawMaterial[]> {
  const cleanQuery = (query || '').trim().toLowerCase();
  const materialsSnap = await adminDb.collection('rawMaterials').get();

  // FASE 119-BIS: filtra prima i materiali corrispondenti (max 30), poi legge gli scarichi SOLO per quei materialId
  const matched: RawMaterial[] = [];
  for (const doc of materialsSnap.docs) {
    const raw = { ...(doc.data() as RawMaterial), id: doc.id };
    const codeMatch = (raw.code || '').toLowerCase().includes(cleanQuery);
    const descMatch = (raw.description || '').toLowerCase().includes(cleanQuery);
    const lotMatch = (raw.batches || []).some((b) =>
      (b.lotto || '').toLowerCase().includes(cleanQuery)
    );
    if (!cleanQuery || codeMatch || descMatch || lotMatch) {
      matched.push(raw);
    }
  }

  matched.sort((a, b) => (a.code || '').localeCompare(b.code || ''));
  const topMaterials = matched.slice(0, 30);
  if (topMaterials.length === 0) return [];

  const matIds = topMaterials.map((m) => m.id);
  const withdrawalsByMaterial = new Map<string, MaterialWithdrawal[]>();
  const idChunks: string[][] = [];
  for (let i = 0; i < matIds.length; i += 30) {
    idChunks.push(matIds.slice(i, i + 30));
  }
  const withdrawalSnaps = await Promise.all(
    idChunks.map((chunk) =>
      adminDb.collection('materialWithdrawals').where('materialId', 'in', chunk).get()
    )
  );
  for (const snap of withdrawalSnaps) {
    snap.docs.forEach((doc) => {
      const data = doc.data() as MaterialWithdrawal;
      if (!data.materialId || data.status === 'cancelled') return;
      const list = withdrawalsByMaterial.get(data.materialId) || [];
      list.push({ ...data, id: doc.id });
      withdrawalsByMaterial.set(data.materialId, list);
    });
  }

  const results = topMaterials.map((raw) =>
    hydrateMaterialWithWithdrawals(raw, withdrawalsByMaterial.get(raw.id) || [])
  );
  return serializeFirestoreData(results);
}

const inventoryBatchSchema = z.object({
  materialId: z.string().min(1, 'ID Materiale mancante.'),
  lotto: z.string().optional(),
  inputQuantity: z.coerce
    .number({ invalid_type_error: 'Inserisci un numero valido (anche 0 per lotto esaurito).' })
    .min(0, 'La quantità inserita non può essere negativa.'),
  packagingId: z.string().optional(),
  inputUnit: z.enum(['n', 'mt', 'kg']),
});

export async function registerInventoryBatch(
  formData: FormData
): Promise<{ success: boolean; message: string }> {
  let verifiedOp;
  try {
    verifiedOp = await requireInventoryOperator();
  } catch (authError: any) {
    return { success: false, message: authError?.message || 'Accesso negato.' };
  }

  const rawData = Object.fromEntries(formData.entries());

  const validatedFields = inventoryBatchSchema.safeParse(rawData);

  if (!validatedFields.success) {
    const firstError = validatedFields.error.errors[0]?.message || 'Dati non validi.';
    return { success: false, message: firstError };
  }

  const { materialId, lotto, inputQuantity, packagingId, inputUnit } = validatedFields.data;
  const operatorId = verifiedOp.id;
  const operatorName = verifiedOp.nome || (rawData.operatorName as string) || verifiedOp.email || 'Operatore';

  const materialRef = adminDb.collection('rawMaterials').doc(materialId);
  const inventoryRef = adminDb.collection('inventoryRecords');

  try {
    const { activeSession } = await resolveCurrentInventorySessionStates();
    if (!activeSession) {
      return {
        success: false,
        message: "Nessuna sessione di inventario aperta al momento. Contatta l'Amministrazione.",
      };
    }

    const [materialSnap, withdrawalsSnap] = await Promise.all([
      materialRef.get(),
      adminDb.collection('materialWithdrawals').where('materialId', '==', materialId).get(),
    ]);

    if (!materialSnap.exists) {
      return { success: false, message: 'Materia prima non trovata.' };
    }

    const rawMaterial = { ...(materialSnap.data() as RawMaterial), id: materialSnap.id };
    const withdrawals = withdrawalsSnap.docs.map(
      (d) => ({ ...(d.data() as MaterialWithdrawal), id: d.id })
    );

    // Hydrate material via SSoT to read live theoretical lot stock
    const hydratedMaterial = hydrateMaterialWithWithdrawals(rawMaterial, withdrawals);
    const allowedUnits = getAllowedInventoryInputUnits(hydratedMaterial.unitOfMeasure);
    if (!allowedUnits.includes(inputUnit)) {
      return {
        success: false,
        message: `Unità di misura "${inputUnit.toUpperCase()}" non consentita per un materiale gestito in ${hydratedMaterial.unitOfMeasure.toUpperCase()}.`,
      };
    }

    const aggregatedLots = getAggregatedLotsForMaterial(hydratedMaterial);

    const finalLotto = (lotto || '').trim() || 'SENZA_LOTTO';
    const targetNormLot = normInventoryLot(finalLotto);
    const matchingLot = aggregatedLots.find((l) => l.normLotto === targetNormLot);

    // Resolve tareWeight ONLY when inputUnit === 'kg' (direct counts 'mt'/'n' force 0 tare & no packaging)
    let tareWeight = 0;
    let tareName: string | undefined = undefined;
    const effectivePackagingId =
      inputUnit === 'kg' && packagingId && packagingId !== 'none' ? packagingId : undefined;

    if (effectivePackagingId) {
      const packagingRef = adminDb.collection('packaging').doc(effectivePackagingId);
      const packagingSnap = await packagingRef.get();
      if (packagingSnap.exists) {
        const pkgData = packagingSnap.data() as Packaging;
        tareWeight = pkgData.weightKg || 0;
        tareName = pkgData.name;
      }
    }

    const theoreticalUnitsAtScan = matchingLot ? matchingLot.theoreticalUnits : 0;

    const metrics = computeInventoryMetrics({
      material: hydratedMaterial,
      inputQuantity,
      inputUnit,
      tareWeight,
      theoreticalUnitsAtScan,
    });

    if (metrics.hasNegativeNetWarning) {
      return {
        success: false,
        message:
          'Il peso lordo inserito è inferiore alla tara selezionata. Controllare peso e imballo (oppure inserire 0 per dichiarare il lotto esaurito).',
      };
    }

    const newInventoryRecord: Omit<InventoryRecord, 'id'> = {
      materialId,
      materialCode: hydratedMaterial.code,
      lotto: finalLotto,
      grossWeight: metrics.grossWeight,
      tareWeight: metrics.tareWeight,
      ...(tareName ? { tareName } : {}),
      netWeight: metrics.netWeight,
      ...(effectivePackagingId ? { packagingId: effectivePackagingId } : {}),
      operatorId,
      operatorName,
      recordedAt: admin.firestore.Timestamp.now(),
      status: 'pending',
      inputUnit,
      inputQuantity,
      uom: metrics.uom,
      materialUnitOfMeasure: metrics.uom,
      countedUnits: metrics.countedUnits,
      theoreticalUnitsAtScan: metrics.theoreticalUnitsAtScan,
      deltaUnits: metrics.deltaUnits,
      missingConversionFactor: metrics.missingConversionFactor,
      isDirectCount: metrics.isDirectCount,
      hasWeightEstimate: metrics.hasWeightEstimate,
      sessionId: activeSession.id,
      sessionName: activeSession.name,
      ...(hydratedMaterial.conversionFactor
        ? { conversionFactor: hydratedMaterial.conversionFactor }
        : {}),
      ...(hydratedMaterial.rapportoKgMt
        ? { rapportoKgMt: hydratedMaterial.rapportoKgMt }
        : {}),
    };

    await inventoryRef.add(newInventoryRecord);

    revalidatePath('/admin/inventory-management');
    revalidatePath('/admin/inventory-ledger');

    if (metrics.missingConversionFactor) {
      return {
        success: true,
        message: `Pesata registrata (${metrics.netWeight} kg netti) per Lotto "${finalLotto}" e parcheggiata in attesa di fattore di conversione in ufficio.`,
      };
    }

    const deltaVal = metrics.deltaUnits ?? 0;
    return {
      success: true,
      message: `Inventario registrato per Lotto "${finalLotto}" (Rilevato: ${metrics.countedUnits} ${metrics.uom.toUpperCase()}, Delta: ${deltaVal >= 0 ? '+' : ''}${deltaVal} ${metrics.uom.toUpperCase()}). In attesa di approvazione.`,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore sconosciuto.',
    };
  }
}
