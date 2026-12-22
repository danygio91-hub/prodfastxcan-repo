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
  evaluateLotPackagingChange,
  getAggregatedLotsForMaterial,
  getAllowedInventoryInputUnits,
  normInventoryLot,
  normalizePackagingId,
} from '@/lib/inventory-ledger-logic';
import {
  normalizeInventorySession,
  normalizeInventorySessionScope,
  normalizeInventorySessionStatus,
} from '@/lib/inventory-session-utils';
import {
  parseInventoryScanInput,
  resolveHydratedLotCandidates,
  resolveLotMatchesAcrossMaterials,
  type InventoryScanTargetResult,
} from '@/lib/inventory-scan-utils';
import { requireInventoryOperator } from '@/lib/server-auth';
import { sanitizeLotNote } from '@/lib/lot-notes-utils';
import {
  getCachedRawMaterialsLookupIndex,
  invalidateRawMaterialsLookupCache,
  matchMaterialsInLookupIndex,
  resolveLotLookupCandidatesWithFallback,
} from '@/lib/raw-materials-lookup-cache';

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
 * returning hydrated materials with live SSoT batch quantities — without uncached full-collection scans.
 */
export async function searchInventoryMaterials(query: string): Promise<RawMaterial[]> {
  const cleanQuery = (query || '').trim().toLowerCase();
  if (cleanQuery.length < 2) {
    return [];
  }

  const cleanQueryUpper = cleanQuery.toUpperCase();
  const materialsCol = adminDb.collection('rawMaterials');

  const [codePrefixSnap, lotIndexedSnap, lookupIndex] = await Promise.all([
    materialsCol
      .where('code_normalized', '>=', cleanQuery)
      .where('code_normalized', '<=', cleanQuery + '\uf8ff')
      .limit(30)
      .get(),
    materialsCol
      .where('lotCodesNormalized', 'array-contains', cleanQueryUpper)
      .limit(20)
      .get(),
    getCachedRawMaterialsLookupIndex(),
  ]);

  const liveById = new Map<string, RawMaterial>();
  for (const doc of [...codePrefixSnap.docs, ...lotIndexedSnap.docs]) {
    if (!liveById.has(doc.id)) {
      liveById.set(doc.id, { ...(doc.data() as RawMaterial), id: doc.id });
    }
  }

  // Integra match su descrizione e sui 560+ materiali storici privi di lotCodesNormalized tramite indice leggero in cache (TTL 3 min)
  const indexMatches = matchMaterialsInLookupIndex(lookupIndex, cleanQuery, 30);
  const missingIds = indexMatches
    .map((entry) => entry.id)
    .filter((id) => !liveById.has(id))
    .slice(0, Math.max(0, 30 - liveById.size));

  if (missingIds.length > 0) {
    const refs = missingIds.map((id) => materialsCol.doc(id));
    const missingSnaps = await adminDb.getAll(...refs);
    for (const snap of missingSnaps) {
      if (snap.exists && !liveById.has(snap.id)) {
        liveById.set(snap.id, { ...(snap.data() as RawMaterial), id: snap.id });
      }
    }
  }

  const topMaterials = Array.from(liveById.values())
    .sort((a, b) => (a.code || '').localeCompare(b.code || ''))
    .slice(0, 30);
  if (topMaterials.length === 0) return [];

  const results = await hydrateMaterialsList(topMaterials);
  return serializeFirestoreData(results);
}

async function hydrateMaterialsList(materials: RawMaterial[]): Promise<RawMaterial[]> {
  if (materials.length === 0) return [];
  const matIds = Array.from(new Set(materials.map((m) => m.id).filter(Boolean)));
  const withdrawalsByMaterial = new Map<string, MaterialWithdrawal[]>();

  for (let i = 0; i < matIds.length; i += 30) {
    const chunk = matIds.slice(i, i + 30);
    const snap = await adminDb
      .collection('materialWithdrawals')
      .where('materialId', 'in', chunk)
      .get();
    snap.docs.forEach((doc) => {
      const data = doc.data() as MaterialWithdrawal;
      if (!data.materialId || data.status === 'cancelled') return;
      const list = withdrawalsByMaterial.get(data.materialId) || [];
      list.push({ ...data, id: doc.id });
      withdrawalsByMaterial.set(data.materialId, list);
    });
  }

  return materials.map((raw) =>
    hydrateMaterialWithWithdrawals(raw, withdrawalsByMaterial.get(raw.id) || [])
  );
}

async function findRawMaterialByExactCodeFast(code: string): Promise<RawMaterial | null> {
  const trimmed = (code || '').trim();
  if (!trimmed) return null;

  const snap = await adminDb
    .collection('rawMaterials')
    .where('code_normalized', '==', trimmed.toLowerCase())
    .limit(1)
    .get();
  if (!snap.empty) {
    const doc = snap.docs[0];
    return { ...(doc.data() as RawMaterial), id: doc.id };
  }

  const upper = trimmed.toUpperCase();
  const candidates = Array.from(new Set([trimmed, upper]));
  const fallbackSnap = await adminDb
    .collection('rawMaterials')
    .where('code', 'in', candidates)
    .limit(1)
    .get();
  if (!fallbackSnap.empty) {
    const doc = fallbackSnap.docs[0];
    return { ...(doc.data() as RawMaterial), id: doc.id };
  }

  return null;
}

/**
 * Risolve una scansione (fotocamera o pistola USB) in Step 1A di /inventory:
 * 1) Lookup veloce Materia Prima (`code_normalized` / `code`)
 * 2) Supporto QR composito (`CODICE@LOTTO` o JSON)
 * 3) Fallback ricerca esatta nei lotti (`batches[].lotto` / `batches[].id`) con priorità ai lotti attivi,
 *    fallback su lotti esauriti e gestione esplicita di lotti ambigui su più materiali.
 */
export async function resolveInventoryScanTarget(
  rawCode: string
): Promise<InventoryScanTargetResult> {
  try {
    await requireInventoryOperator();
  } catch (authError: any) {
    return {
      kind: 'not_found',
      message: authError?.message || 'Accesso negato.',
    };
  }

  const parsed = parseInventoryScanInput(rawCode);
  if (!parsed.clean) {
    return {
      kind: 'not_found',
      message: 'Il codice scansionato è vuoto o non valido.',
    };
  }

  // 1. Payload composito (es. CODICE@LOTTO o JSON con materialCode + lotto)
  if (parsed.isComposite && parsed.materialHint) {
    const hintedMat = await findRawMaterialByExactCodeFast(parsed.materialHint);
    if (hintedMat) {
      const [hydrated] = await hydrateMaterialsList([hintedMat]);
      const aggregated = getAggregatedLotsForMaterial(hydrated);
      const targetNorm = normInventoryLot(parsed.lotToken);
      const matchedLot = aggregated.find((l) => l.normLotto === targetNorm);
      return serializeFirestoreData({
        kind: 'lot' as const,
        material: hydrated,
        lotto: matchedLot?.lotto || parsed.lotToken,
        isExhausted: matchedLot ? matchedLot.isExhausted : false,
      });
    }
  }

  // 2. Lookup veloce Materia Prima (1-2 letture) se non ha prefisso esplicito LOT:
  if (!parsed.hasExplicitLotPrefix) {
    const directMaterial = await findRawMaterialByExactCodeFast(parsed.primaryCode);
    if (directMaterial) {
      const [hydrated] = await hydrateMaterialsList([directMaterial]);
      return serializeFirestoreData({
        kind: 'material' as const,
        material: hydrated,
      });
    }
  }

  // 3. Fallback Lookup Lotto esatto (indice Firestore -> indice leggero cachato TTL 3 min -> rilettura live dei soli doc matchati)
  const lotSearchToken = parsed.lotToken;
  if (!lotSearchToken) {
    return {
      kind: 'not_found',
      message: `Nessun materiale o lotto trovato per "${parsed.clean}".`,
    };
  }

  const targetNormLot = normInventoryLot(lotSearchToken);
  const targetIdLower = lotSearchToken.toLowerCase();
  const isExplicitSenzaLotto = lotSearchToken.toUpperCase() === 'SENZA_LOTTO';
  const materialsCol = adminDb.collection('rawMaterials');

  const { materials: candidateMaterials } = await resolveLotLookupCandidatesWithFallback<RawMaterial>({
    targetLot: lotSearchToken,
    fetchIndexedByLot: async (lotUpper) => {
      const indexedSnap = await materialsCol
        .where('lotCodesNormalized', 'array-contains', lotUpper)
        .limit(5)
        .get();
      return indexedSnap.docs.map(
        (doc) => ({ ...(doc.data() as RawMaterial), id: doc.id })
      );
    },
    fetchCachedLookupIndex: () => getCachedRawMaterialsLookupIndex(),
    fetchMaterialsByIds: async (ids) => {
      const uniqueIds = Array.from(new Set(ids)).slice(0, 30);
      if (uniqueIds.length === 0) return [];
      const refs = uniqueIds.map((id) => materialsCol.doc(id));
      const snaps = await adminDb.getAll(...refs);
      return snaps
        .filter((s) => s.exists)
        .map((s) => ({ ...(s.data() as RawMaterial), id: s.id }));
    },
  });

  // Verifica puntuale sui batches[] live dei soli materiali candidati
  const rawMatchingMaterials = candidateMaterials.filter((mat) =>
    (mat.batches || []).some((b) => {
      if (!b) return false;
      if (b.id && b.id.trim().toLowerCase() === targetIdLower) return true;
      const rawLot = (b.lotto || '').trim();
      if (!rawLot && !isExplicitSenzaLotto) return false;
      return normInventoryLot(rawLot) === targetNormLot;
    })
  );

  if (rawMatchingMaterials.length === 0) {
    return {
      kind: 'not_found',
      message: `Nessun materiale o lotto trovato per "${parsed.clean}".`,
    };
  }

  // Idrata solo i materiali candidati con i relativi prelievi SSoT e ri-valuta attivo vs esaurito
  const hydratedCandidates = await hydrateMaterialsList(rawMatchingMaterials.slice(0, 30));
  const candidatePairs = hydratedCandidates.map((mat) => {
    const batchMatch =
      (mat.batches || []).find(
        (b) => !b.isExhausted && (normInventoryLot(b.lotto) === targetNormLot || b.id?.trim().toLowerCase() === targetIdLower)
      ) ||
      (mat.batches || []).find(
        (b) => normInventoryLot(b.lotto) === targetNormLot || b.id?.trim().toLowerCase() === targetIdLower
      );
    return {
      material: mat,
      lotto: batchMatch?.lotto?.trim() || lotSearchToken,
    };
  });

  const resolved = resolveHydratedLotCandidates(candidatePairs);
  if (resolved.kind === 'lot') {
    return serializeFirestoreData({
      kind: 'lot' as const,
      material: resolved.material,
      lotto: resolved.lotto,
      isExhausted: resolved.isExhausted,
    });
  }

  if (resolved.kind === 'ambiguous_lot') {
    return serializeFirestoreData({
      kind: 'ambiguous_lot' as const,
      lotto: resolved.lotto,
      matches: resolved.matches,
    });
  }

  // Fallback ulteriore sul match puro nel caso estremo di batch senza lotti
  const pureRes = resolveLotMatchesAcrossMaterials(hydratedCandidates, lotSearchToken);
  if (pureRes.kind === 'lot') {
    return serializeFirestoreData({
      kind: 'lot' as const,
      material: pureRes.material,
      lotto: pureRes.lotto,
      isExhausted: pureRes.isExhausted,
    });
  }
  if (pureRes.kind === 'ambiguous_lot') {
    return serializeFirestoreData({
      kind: 'ambiguous_lot' as const,
      lotto: pureRes.lotto,
      matches: pureRes.matches,
    });
  }

  return {
    kind: 'not_found',
    message: `Nessun materiale o lotto trovato per "${parsed.clean}".`,
  };
}

const inventoryBatchSchema = z.object({
  materialId: z.string().min(1, 'ID Materiale mancante.'),
  lotto: z.string().optional(),
  inputQuantity: z.coerce
    .number({ invalid_type_error: 'Inserisci un numero valido (anche 0 per lotto esaurito).' })
    .min(0, 'La quantità inserita non può essere negativa.'),
  packagingId: z.string().optional(),
  inputUnit: z.enum(['n', 'mt', 'kg']),
  operatorNote: z.string().optional(),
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

  const { materialId, lotto, inputQuantity, packagingId, inputUnit, operatorNote } = validatedFields.data;
  const cleanOperatorNote = sanitizeLotNote(operatorNote);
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

    // FASE 138: Resolve selected lot packaging in ALL modes ('kg', 'mt', 'n').
    // For direct counts ('mt'/'n'), countedUnits remains 100% direct count (no tare subtracted),
    // while tracking any explicit lot packaging/tare change for approval.
    let pkgWeightKg = 0;
    let pkgName: string | undefined = undefined;
    const effectivePackagingId = normalizePackagingId(packagingId);

    if (effectivePackagingId) {
      const packagingRef = adminDb.collection('packaging').doc(effectivePackagingId);
      const packagingSnap = await packagingRef.get();
      if (packagingSnap.exists) {
        const pkgData = packagingSnap.data() as Packaging;
        pkgWeightKg = pkgData.weightKg || 0;
        pkgName = pkgData.name;
      }
    }

    const theoreticalUnitsAtScan = matchingLot ? matchingLot.theoreticalUnits : 0;

    const metrics = computeInventoryMetrics({
      material: hydratedMaterial,
      inputQuantity,
      inputUnit,
      tareWeight: inputUnit === 'kg' ? pkgWeightKg : 0,
      theoreticalUnitsAtScan,
    });

    if (metrics.hasNegativeNetWarning) {
      return {
        success: false,
        message:
          'Il peso lordo inserito è inferiore alla tara selezionata. Controllare peso e imballo (oppure inserire 0 per dichiarare il lotto esaurito).',
      };
    }

    const pkgEval = evaluateLotPackagingChange({
      inputQuantity,
      matchingLot,
      newPackagingId: effectivePackagingId,
      newTareWeight: pkgWeightKg,
      newTareName: pkgName,
    });

    const storedTareWeight = inputQuantity > 0 ? pkgEval.newTareWeight : 0;
    const storedGrossWeight = metrics.isDirectCount
      ? metrics.hasWeightEstimate && inputQuantity > 0
        ? Number((metrics.netWeight + storedTareWeight).toFixed(4))
        : 0
      : metrics.grossWeight;

    const newInventoryRecord: Omit<InventoryRecord, 'id'> = {
      materialId,
      materialCode: hydratedMaterial.code,
      lotto: finalLotto,
      grossWeight: storedGrossWeight,
      tareWeight: storedTareWeight,
      ...(inputQuantity > 0 ? { tareName: pkgEval.newTareName } : {}),
      netWeight: metrics.netWeight,
      ...(inputQuantity > 0 && pkgEval.newPackagingId
        ? { packagingId: pkgEval.newPackagingId }
        : {}),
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
      packagingChanged: pkgEval.packagingChanged,
      ...(pkgEval.packagingChanged
        ? {
          ...(pkgEval.previousPackagingId
            ? { previousPackagingId: pkgEval.previousPackagingId }
            : {}),
          previousTareName: pkgEval.previousTareName,
          previousTareWeight: pkgEval.previousTareWeight,
        }
        : {}),
      ...(hydratedMaterial.conversionFactor
        ? { conversionFactor: hydratedMaterial.conversionFactor }
        : {}),
      ...(hydratedMaterial.rapportoKgMt
        ? { rapportoKgMt: hydratedMaterial.rapportoKgMt }
        : {}),
      ...(cleanOperatorNote ? { operatorNote: cleanOperatorNote } : {}),
    };

    await inventoryRef.add(newInventoryRecord);
    invalidateRawMaterialsLookupCache();

    revalidatePath('/admin/inventory-management');
    revalidatePath('/admin/inventory-ledger');

    const pkgChangeSuffix = pkgEval.packagingChanged
      ? ` Cambio imballo lotto: ${pkgEval.previousTareName} → ${pkgEval.newTareName}.`
      : '';

    if (metrics.missingConversionFactor) {
      return {
        success: true,
        message: `Pesata registrata (${metrics.netWeight} kg netti) per Lotto "${finalLotto}" e parcheggiata in attesa di fattore di conversione in ufficio.${pkgChangeSuffix}`,
      };
    }

    const deltaVal = metrics.deltaUnits ?? 0;
    return {
      success: true,
      message: `Inventario registrato per Lotto "${finalLotto}" (Rilevato: ${metrics.countedUnits} ${metrics.uom.toUpperCase()}, Delta: ${deltaVal >= 0 ? '+' : ''}${deltaVal} ${metrics.uom.toUpperCase()}).${pkgChangeSuffix} In attesa di approvazione.`,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore sconosciuto.',
    };
  }
}
