'use server';

import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { revalidatePath } from 'next/cache';
import { ensureAdmin } from '@/lib/server-auth';
import { hydrateMaterialWithWithdrawals, stripDerivedBatchFields } from '@/lib/stock-logic';
import { recalculateMaterialStock } from '@/lib/stock-sync';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import { getGlobalSettings } from '@/lib/settings-actions';
import { parseRobustDate } from '@/lib/utils';
import { toFirestoreTimestampOrNull } from '@/lib/firestore-timestamp-server-utils';
import {
  applyLotNoteToMap,
  mergeApprovalLotNote,
  sanitizeLotNote,
} from '@/lib/lot-notes-utils';
import {
  applyPackagingUpdateToLotBatches,
  computeInventoryMetrics,
  computePositiveAdjustmentBatchPlan,
  convertUnitsToWeightKg,
  evaluateLotPackagingChange,
  evaluateLotsForInventorySession,
  formatPackagingDisplayLabel,
  getAggregatedLotsForMaterial,
  getAllowedInventoryInputUnits,
  normInventoryLot,
  normalizePackagingId,
  resolveRecordMetrics,
  restoreBatchPackagingsFromSnapshot,
  toSafeFiniteNumber,
  toSafeUom,
  type AggregatedMaterialLot,
  type LotSessionScanStatus,
  type LotTemporalStatus,
} from '@/lib/inventory-ledger-logic';
import {
  LEGACY_ARCHIVE_SESSION_ID,
  canArchiveInventorySession,
  canFinishCountingSession,
  canOpenNewInventorySession,
  canReopenCountingSession,
  computeLastInventoryByLot,
  createLegacyArchiveSession,
  normalizeInventorySession,
  normalizeInventorySessionScope,
  normalizeInventorySessionStatus,
  resolveStrictRecordSessionId,
  selectDefaultAdminSessionId,
  type LastLotInventoryInfo,
} from '@/lib/inventory-session-utils';
import type {
  InventoryCountingSession,
  InventoryRecord,
  InventorySessionScope,
  MaterialWithdrawal,
  Packaging,
  PreviousBatchPackagingSnapshot,
  RawMaterial,
  RawMaterialBatch,
  UnitOfMeasure,
} from '@/types';

function convertTimestamps(obj: any): any {
  if (obj === null || obj === undefined || typeof obj !== 'object') return obj;
  if (obj instanceof Date) {
    return Number.isNaN(obj.getTime()) ? null : obj.toISOString();
  }
  if (typeof obj.toDate === 'function') {
    try {
      const d = obj.toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
    } catch {
      return null;
    }
  }
  if (typeof obj._seconds === 'number') {
    return new Date(obj._seconds * 1000).toISOString();
  }
  if (typeof obj.seconds === 'number') {
    return new Date(obj.seconds * 1000).toISOString();
  }
  if (Array.isArray(obj)) return obj.map(convertTimestamps);
  const res: Record<string, any> = {};
  for (const k of Object.keys(obj)) {
    res[k] = convertTimestamps(obj[k]);
  }
  return res;
}

export interface EnrichedLedgerInventoryRecord extends InventoryRecord {
  materialDescription: string;
  materialType?: string;
  uom: UnitOfMeasure;
  countedUnits: number;
  liveTheoreticalUnits: number;
  liveDeltaUnits: number | null;
  resolvedSessionId: string;
  lotLoadDate?: string;
  lotLoadYear?: number;
  isDirectCount: boolean;
  hasWeightEstimate: boolean;
  missingConversionFactor: boolean;
  appliedFactor: number;
  liveConversionFactor?: number;
  liveRapportoKgMt?: number;
  isAnomaly?: boolean;
  anomalyReason?: string;
  hasNegativeNetWarning?: boolean;
}

export interface LedgerLotCheckoffItem extends AggregatedMaterialLot {
  scanStatus: LotSessionScanStatus;
  lotTemporalStatus: LotTemporalStatus;
  latestRecord?: EnrichedLedgerInventoryRecord | null;
}

export interface InventoryLedgerPageData {
  sessions: InventoryCountingSession[];
  defaultSessionId: string | null;
  baseLots: AggregatedMaterialLot[];
  allActiveLots: LedgerLotCheckoffItem[];
  unscannedLots: LedgerLotCheckoffItem[];
  records: EnrichedLedgerInventoryRecord[];
  lastInventoryByLot: Record<string, LastLotInventoryInfo>;
  packagingItems?: Packaging[];
}

/**
 * Loads the complete SSoT Inventory Ledger state:
 * 1. All active lots across all materials (hydrated via hydrateMaterialWithWithdrawals)
 * 2. All operator scan records enriched with live SSoT theoretical stock, delta, and resolvedSessionId
 * 3. Counting sessions (real Firestore sessions + virtual 2025 / Free 2026 sessions)
 * 4. Initial evaluation of active lots and unscanned lots for the default session
 * Never throws on dirty/malformed historical records; isolates anomalies to individual rows.
 */
export async function getInventoryLedgerData(): Promise<InventoryLedgerPageData> {
  try {
    const [materialsSnap, withdrawalsSnap, recordsSnap, sessionsSnap, packagingSnap] = await Promise.all([
      adminDb.collection('rawMaterials').get(),
      adminDb.collection('materialWithdrawals').get(),
      adminDb.collection('inventoryRecords').orderBy('recordedAt', 'desc').get(),
      adminDb
        .collection('inventoryCountingSessions')
        .get()
        .catch(() => null),
      adminDb
        .collection('packaging')
        .orderBy('name')
        .get()
        .catch(() => null),
    ]);

    const packagingItems: Packaging[] =
      packagingSnap && !packagingSnap.empty
        ? packagingSnap.docs.map((pDoc) => ({
          ...(convertTimestamps(pDoc.data()) as Packaging),
          id: pDoc.id,
        }))
        : [];

    const withdrawalsByMaterial = new Map<string, MaterialWithdrawal[]>();
    withdrawalsSnap.docs.forEach((doc) => {
      try {
        const data = doc.data() as MaterialWithdrawal;
        if (!data || !data.materialId) return;
        const list = withdrawalsByMaterial.get(data.materialId) || [];
        list.push({ ...data, id: doc.id });
        withdrawalsByMaterial.set(data.materialId, list);
      } catch {
        // Ignore single malformed withdrawal doc
      }
    });

    const hydratedMaterialsMap = new Map<string, RawMaterial>();
    const lotMapByMaterialAndNormLot = new Map<string, AggregatedMaterialLot>();

    for (const doc of materialsSnap.docs) {
      try {
        const raw = { ...(doc.data() as RawMaterial), id: doc.id };
        const matWithdrawals = withdrawalsByMaterial.get(raw.id) || [];
        const hydrated = hydrateMaterialWithWithdrawals(raw, matWithdrawals);
        hydratedMaterialsMap.set(raw.id, hydrated);

        const lots = getAggregatedLotsForMaterial(hydrated);
        for (const lot of lots) {
          lotMapByMaterialAndNormLot.set(`${raw.id}::${lot.normLotto}`, lot);
        }
      } catch {
        // Isolate malformed rawMaterial doc so other materials continue loading
      }
    }

    const enrichedRecords: EnrichedLedgerInventoryRecord[] = [];
    const anyRecordLotKeys = new Set<string>();

    for (const doc of recordsSnap.docs) {
      try {
        const rawRec = convertTimestamps({ ...doc.data(), id: doc.id }) as InventoryRecord;
        const mat = rawRec.materialId ? hydratedMaterialsMap.get(rawRec.materialId) : undefined;
        const resolvedMetrics = resolveRecordMetrics(rawRec, mat);
        const uom: UnitOfMeasure = resolvedMetrics.uom;

        const normLot = normInventoryLot(rawRec.lotto);
        const lotKey = `${rawRec.materialId || 'UNKNOWN'}::${normLot}`;
        const matchedLot = lotMapByMaterialAndNormLot.get(lotKey);

        const countedUnits = toSafeFiniteNumber(resolvedMetrics.countedUnits, 0);
        const missingConversionFactor = Boolean(resolvedMetrics.missingConversionFactor);

        // If pending, compare against live SSoT theoretical stock; if approved, show historical or live
        const hasApprovedTheoretical =
          rawRec.status === 'approved' &&
          typeof rawRec.theoreticalUnitsAtApproval === 'number' &&
          Number.isFinite(rawRec.theoreticalUnitsAtApproval);

        const liveTheoreticalUnits = hasApprovedTheoretical
          ? toSafeFiniteNumber(rawRec.theoreticalUnitsAtApproval, 0)
          : matchedLot
            ? toSafeFiniteNumber(matchedLot.theoreticalUnits, 0)
            : toSafeFiniteNumber(rawRec.theoreticalUnitsAtScan, 0);

        const hasApprovedDelta =
          rawRec.status === 'approved' &&
          typeof rawRec.deltaApplied === 'number' &&
          Number.isFinite(rawRec.deltaApplied);

        const liveDeltaUnits = hasApprovedDelta
          ? toSafeFiniteNumber(rawRec.deltaApplied, 0)
          : missingConversionFactor
            ? null
            : Number((countedUnits - liveTheoreticalUnits).toFixed(4));

        const missingMaterialAnomaly = !mat;
        const isAnomaly = Boolean(resolvedMetrics.isAnomaly || missingMaterialAnomaly);
        const anomalyReason =
          resolvedMetrics.anomalyReason ||
          (missingMaterialAnomaly ? 'Materia prima non presente in anagrafica' : undefined);

        const resolvedSessionId = resolveStrictRecordSessionId(rawRec);

        const hasExplicitPkgFlag = typeof rawRec.packagingChanged === 'boolean';
        const effectiveInputQtyForPkg =
          rawRec.inputQuantity !== undefined && rawRec.inputQuantity !== null
            ? toSafeFiniteNumber(rawRec.inputQuantity, 0)
            : countedUnits;
        const livePkgCheck =
          !hasExplicitPkgFlag &&
            rawRec.status === 'pending' &&
            !resolvedMetrics.isDirectCount &&
            matchedLot
            ? evaluateLotPackagingChange({
              inputQuantity: effectiveInputQtyForPkg,
              matchingLot: matchedLot,
              newPackagingId: rawRec.packagingId,
              newTareWeight: toSafeFiniteNumber(rawRec.tareWeight, 0),
              newTareName: rawRec.tareName,
            })
            : null;
        const resolvedPackagingChanged = hasExplicitPkgFlag
          ? Boolean(rawRec.packagingChanged)
          : Boolean(livePkgCheck?.packagingChanged);

        const enriched: EnrichedLedgerInventoryRecord = {
          ...rawRec,
          id: doc.id,
          materialId: rawRec.materialId || '',
          materialCode: String(rawRec.materialCode ?? mat?.code ?? 'N/D'),
          materialDescription: String(mat?.description ?? ''),
          materialType: mat?.type,
          lotto: String(rawRec.lotto ?? '').trim() || 'SENZA_LOTTO',
          operatorName: String(rawRec.operatorName ?? 'Operatore'),
          uom,
          inputUnit: resolvedMetrics.inputUnit,
          inputQuantity: toSafeFiniteNumber(rawRec.inputQuantity, 0),
          grossWeight: toSafeFiniteNumber(rawRec.grossWeight, resolvedMetrics.grossWeight),
          tareWeight: toSafeFiniteNumber(rawRec.tareWeight, resolvedMetrics.tareWeight),
          netWeight: Math.max(0, toSafeFiniteNumber(resolvedMetrics.netWeight, 0)),
          countedUnits: Number(countedUnits.toFixed(4)),
          liveTheoreticalUnits: Number(liveTheoreticalUnits.toFixed(4)),
          liveDeltaUnits: liveDeltaUnits === null ? null : Number(liveDeltaUnits.toFixed(4)),
          resolvedSessionId,
          lotLoadDate: matchedLot?.lotLoadDate,
          lotLoadYear: matchedLot?.lotLoadYear,
          isDirectCount: resolvedMetrics.isDirectCount,
          hasWeightEstimate: resolvedMetrics.hasWeightEstimate,
          missingConversionFactor,
          appliedFactor: resolvedMetrics.appliedFactor,
          liveConversionFactor: mat?.conversionFactor ?? undefined,
          liveRapportoKgMt: mat?.rapportoKgMt ?? undefined,
          isAnomaly,
          hasNegativeNetWarning: resolvedMetrics.hasNegativeNetWarning,
          packagingChanged: resolvedPackagingChanged,
          ...(resolvedPackagingChanged
            ? {
              previousPackagingId:
                rawRec.previousPackagingId ??
                livePkgCheck?.previousPackagingId ??
                matchedLot?.packagingId,
              previousTareName:
                rawRec.previousTareName ??
                livePkgCheck?.previousTareName ??
                (matchedLot
                  ? formatPackagingDisplayLabel(matchedLot.tareName, matchedLot.tareWeight)
                  : 'Nessuna Tara'),
              previousTareWeight:
                rawRec.previousTareWeight ??
                livePkgCheck?.previousTareWeight ??
                toSafeFiniteNumber(matchedLot?.tareWeight, 0),
              tareName:
                rawRec.tareName ??
                formatPackagingDisplayLabel(
                  undefined,
                  toSafeFiniteNumber(rawRec.tareWeight, 0)
                ),
            }
            : {}),
          ...(anomalyReason ? { anomalyReason } : {}),
          ...(sanitizeLotNote(rawRec.operatorNote)
            ? { operatorNote: sanitizeLotNote(rawRec.operatorNote) }
            : {}),
        };

        enrichedRecords.push(enriched);

        if (rawRec.status !== 'rejected') {
          anyRecordLotKeys.add(lotKey);
        }
      } catch {
        const rawFallback = doc.data() || {};
        enrichedRecords.push({
          id: doc.id,
          materialId: String(rawFallback.materialId ?? ''),
          materialCode: String(rawFallback.materialCode ?? 'CORROTTO'),
          materialDescription: 'Record storico non leggibile',
          lotto: String(rawFallback.lotto ?? 'SENZA_LOTTO'),
          grossWeight: 0,
          tareWeight: 0,
          netWeight: 0,
          operatorId: String(rawFallback.operatorId ?? ''),
          operatorName: String(rawFallback.operatorName ?? 'N/D'),
          recordedAt: null,
          status:
            rawFallback.status === 'approved' || rawFallback.status === 'rejected'
              ? rawFallback.status
              : 'pending',
          inputUnit: 'kg',
          inputQuantity: 0,
          uom: 'kg',
          countedUnits: 0,
          liveTheoreticalUnits: 0,
          liveDeltaUnits: 0,
          resolvedSessionId: LEGACY_ARCHIVE_SESSION_ID,
          isDirectCount: false,
          hasWeightEstimate: true,
          missingConversionFactor: false,
          appliedFactor: 1,
          isAnomaly: true,
          anomalyReason: 'Record storico malformato',
        });
      }
    }

    // Build baseLots (all lots with positive stock OR with at least one scan record)
    const baseLots: AggregatedMaterialLot[] = [];
    for (const [lotKey, lot] of lotMapByMaterialAndNormLot.entries()) {
      const hasPositiveStock = lot.theoreticalUnits > 0.001;
      const hasRecord = anyRecordLotKeys.has(lotKey);
      if (!hasPositiveStock && !hasRecord) continue;
      baseLots.push(lot);
    }

    baseLots.sort((a, b) => {
      const codeCmp = (a.materialCode || '').localeCompare(b.materialCode || '');
      if (codeCmp !== 0) return codeCmp;
      return (a.lotto || '').localeCompare(b.lotto || '');
    });

    // Build sessions list (real Firestore sessions normalized + __LEGACY_ARCHIVE__ at bottom)
    const realSessions: InventoryCountingSession[] = [];
    if (sessionsSnap && !sessionsSnap.empty) {
      for (const sDoc of sessionsSnap.docs) {
        try {
          const rawS = convertTimestamps({ ...sDoc.data(), id: sDoc.id }) as InventoryCountingSession;
          realSessions.push(normalizeInventorySession({ ...rawS, id: sDoc.id }));
        } catch {
          // Ignore malformed session doc
        }
      }
    }

    realSessions.sort((a, b) => (b.openedAt || '').localeCompare(a.openedAt || ''));

    for (const s of realSessions) {
      s.recordCount = enrichedRecords.filter((r) => r.resolvedSessionId === s.id).length;
    }

    const legacyCount = enrichedRecords.filter(
      (r) => r.resolvedSessionId === LEGACY_ARCHIVE_SESSION_ID
    ).length;
    const legacyArchiveSession = createLegacyArchiveSession(legacyCount);

    const sessions: InventoryCountingSession[] = [...realSessions, legacyArchiveSession];
    const sessionsById = new Map(sessions.map((s) => [s.id, s]));
    const lastInventoryByLot = computeLastInventoryByLot(enrichedRecords, sessionsById);

    // Default selection: OPEN -> REVIEW -> null (A Riposo — mai Archivio Storico)
    const defaultSessionId = selectDefaultAdminSessionId(realSessions);
    const defaultSession = defaultSessionId
      ? sessions.find((s) => s.id === defaultSessionId) || null
      : null;

    const evaluated = defaultSession
      ? evaluateLotsForInventorySession({
        baseLots,
        records: enrichedRecords,
        session: defaultSession,
        includePreviousPending: false,
      })
      : { allActiveLots: [], unscannedLots: [], sessionRecords: [], recordsForTab2: [] };

    return JSON.parse(
      JSON.stringify({
        sessions,
        defaultSessionId,
        baseLots,
        allActiveLots: evaluated.allActiveLots,
        unscannedLots: evaluated.unscannedLots,
        records: enrichedRecords,
        lastInventoryByLot,
        packagingItems,
      })
    );
  } catch (err) {
    console.error('Errore in getInventoryLedgerData:', err);
    return {
      sessions: [createLegacyArchiveSession(0)],
      defaultSessionId: null,
      baseLots: [],
      allActiveLots: [],
      unscannedLots: [],
      records: [],
      lastInventoryByLot: {},
      packagingItems: [],
    };
  }
}

/**
 * Approves a single InventoryRecord using SSoT Ledger Reconciliation:
 * Delta = Q_rilevata - Q_teorica_live
 * - Delta === 0 -> marks approved, no ledger movement
 * - Delta > 0   -> appends immutable batch with type: 'RETTIFICA_INVENTARIO'
 * - Delta < 0   -> creates append-only withdrawal in materialWithdrawals with type: 'RETTIFICA_INVENTARIO', source: 'inventory_reconciliation'
 * Always invokes recalculateMaterialStock within the transaction.
 */
export async function approveLedgerInventoryRecord(
  recordId: string,
  adminUid: string,
  options?: { skipSideEffects?: boolean }
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);
    const globalSettings = await getGlobalSettings();

    let resultMsg = '';

    await adminDb.runTransaction(async (transaction) => {
      // 1. ALL READS FIRST
      const recordRef = adminDb.collection('inventoryRecords').doc(recordId);
      const recordDoc = await transaction.get(recordRef);

      if (!recordDoc.exists) {
        throw new Error('Registrazione inventario non trovata.');
      }

      const record = { ...(recordDoc.data() as InventoryRecord), id: recordDoc.id };
      if (record.status !== 'pending') {
        throw new Error(`Questa rilevazione è già stata ${record.status === 'approved' ? 'approvata' : 'rifiutata'}.`);
      }

      const explicitSessionId = String(record.sessionId ?? '').trim();
      if (!explicitSessionId || explicitSessionId === LEGACY_ARCHIVE_SESSION_ID) {
        throw new Error('Archivio Storico Pre-Sessioni è in sola lettura: impossibile approvare rilevazioni pre-sessione.');
      }

      const sessionRef = adminDb.collection('inventoryCountingSessions').doc(explicitSessionId);
      const materialRef = adminDb.collection('rawMaterials').doc(record.materialId);
      const withdrawalsQuery = adminDb
        .collection('materialWithdrawals')
        .where('materialId', '==', record.materialId);

      const [sessionDoc, materialDoc, withdrawalsSnap] = await Promise.all([
        transaction.get(sessionRef),
        transaction.get(materialRef),
        transaction.get(withdrawalsQuery),
      ]);

      if (
        sessionDoc.exists &&
        normalizeInventorySessionStatus(sessionDoc.data()?.status) === 'CLOSED'
      ) {
        throw new Error('Campagna chiusa e archiviata (sola lettura): impossibile approvare rilevazioni.');
      }

      if (!materialDoc.exists) {
        throw new Error('Materia prima associata non trovata.');
      }

      const rawDetectionDate =
        (record as any).timestamp ??
        (record as any).countedAt ??
        record.recordedAt;
      const detectionDate = parseRobustDate(rawDetectionDate) ?? new Date();
      const detectionTimestamp =
        toFirestoreTimestampOrNull(rawDetectionDate) ??
        admin.firestore.Timestamp.fromDate(detectionDate);

      // 2. SSoT LIVE HYDRATION & DELTA CALCULATION
      const rawMaterial = { ...(materialDoc.data() as RawMaterial), id: materialDoc.id };
      const withdrawals: MaterialWithdrawal[] = withdrawalsSnap.docs.map((d) => ({
        ...(d.data() as MaterialWithdrawal),
        id: d.id,
      }));

      const hydrated = hydrateMaterialWithWithdrawals(rawMaterial, withdrawals, globalSettings);
      const metrics = resolveRecordMetrics(record, hydrated);

      if (metrics.missingConversionFactor) {
        throw new Error(
          'Impossibile approvare: manca il fattore di conversione kg/mt o kg/pz in anagrafica.'
        );
      }
      if (metrics.hasNegativeNetWarning) {
        throw new Error('Impossibile approvare: tara superiore al peso lordo.');
      }

      const aggregatedLots = getAggregatedLotsForMaterial(hydrated);

      const cleanLotto = (record.lotto || '').trim() || 'SENZA_LOTTO';
      const targetNormLot = normInventoryLot(cleanLotto);
      const matchingLot = aggregatedLots.find((l) => l.normLotto === targetNormLot);

      const theoreticalUnitsLive = matchingLot ? matchingLot.theoreticalUnits : 0;
      const countedUnits = metrics.countedUnits;
      const delta = Number((countedUnits - theoreticalUnitsLive).toFixed(4));
      const deltaWeightKg = convertUnitsToWeightKg(delta, hydrated, globalSettings);
      const uom = hydrated.unitOfMeasure;

      // FASE 138: Packaging / Tare propagation evaluation (applies across NONE, ADD_BATCH, WITHDRAWAL)
      const effectiveInputQty =
        record.inputQuantity !== undefined && record.inputQuantity !== null
          ? toSafeFiniteNumber(record.inputQuantity, 0)
          : countedUnits;
      const hasExplicitPackaging =
        typeof record.packagingChanged === 'boolean' || !metrics.isDirectCount;
      const recordCleanPkgId = normalizePackagingId(record.packagingId);
      const recordTareWeight = recordCleanPkgId
        ? Math.max(0, toSafeFiniteNumber(record.tareWeight, 0))
        : typeof record.packagingChanged === 'boolean'
          ? 0
          : Math.max(0, toSafeFiniteNumber(record.tareWeight, 0));
      const recordTareName =
        recordTareWeight <= 0.0001
          ? 'Nessuna Tara'
          : formatPackagingDisplayLabel(record.tareName, recordTareWeight);

      const livePkgEval = evaluateLotPackagingChange({
        inputQuantity: effectiveInputQty,
        matchingLot,
        newPackagingId: recordCleanPkgId,
        newTareWeight: recordTareWeight,
        newTareName: recordTareName,
      });

      const shouldUpdateLotPackaging =
        hasExplicitPackaging &&
        effectiveInputQty > 0 &&
        countedUnits > 0 &&
        Boolean(record.packagingChanged || livePkgEval.packagingChanged);

      const targetLotPackaging = {
        packagingId: recordCleanPkgId ?? 'none',
        tareWeight: recordTareWeight,
        tareName: recordTareName,
      };
      const pkgMsgSuffix = shouldUpdateLotPackaging
        ? ` Imballo lotto aggiornato a "${recordTareName}".`
        : '';

      // FASE 153: Propagazione opzionale di operatorNote in rawMaterials.lotNotes[normalizedLot]
      const cleanOperatorNote = sanitizeLotNote(record.operatorNote);
      const mergedLotNotesForApproval = cleanOperatorNote
        ? mergeApprovalLotNote(rawMaterial.lotNotes, cleanLotto, cleanOperatorNote)
        : null;

      // 3. WRITES BASED ON DELTA
      if (Math.abs(delta) <= 0.0001) {
        // Delta = 0: Lot is already aligned (apply lot packaging change if requested)
        let baseBatches = stripDerivedBatchFields(hydrated.batches || []);
        let previousBatchPackagings: PreviousBatchPackagingSnapshot[] | undefined = undefined;

        if (shouldUpdateLotPackaging) {
          const pkgRes = applyPackagingUpdateToLotBatches(
            hydrated.batches || [],
            cleanLotto,
            targetLotPackaging,
            hydrated
          );
          baseBatches = pkgRes.updatedBatches;
          if (pkgRes.previousBatchPackagings.length > 0) {
            previousBatchPackagings = pkgRes.previousBatchPackagings;
          }
        }

        await recalculateMaterialStock(rawMaterial.id, transaction, {
          material: { ...rawMaterial, batches: baseBatches },
          withdrawals,
          globalSettings,
        });

        if (mergedLotNotesForApproval) {
          transaction.update(materialRef, { lotNotes: mergedLotNotesForApproval });
        }

        transaction.update(recordRef, {
          status: 'approved',
          approvedBy: adminUid,
          approvedAt: admin.firestore.Timestamp.now(),
          uom,
          countedUnits,
          theoreticalUnitsAtApproval: theoreticalUnitsLive,
          deltaApplied: 0,
          missingConversionFactor: false,
          ledgerActionType: 'NONE',
          ledgerRefId: null,
          ...(previousBatchPackagings ? { previousBatchPackagings } : {}),
        });

        resultMsg = `Lotto ${cleanLotto} (${rawMaterial.code}) già allineato (${countedUnits} ${uom.toUpperCase()}).${pkgMsgSuffix || ' Nessuna rettifica necessaria.'}`;
      } else if (delta > 0.0001) {
        // Delta > 0: Append immutable RETTIFICA_INVENTARIO batch (+ update existing active sub-batches if packaging changed)
        const newBatchId = `batch-inv-ssot-${record.id}`;
        const priorBatches = (hydrated.batches || []).filter((b) => b.id !== newBatchId);
        let existingBatches = stripDerivedBatchFields(priorBatches);
        let previousBatchPackagings: PreviousBatchPackagingSnapshot[] | undefined = undefined;

        if (shouldUpdateLotPackaging) {
          const pkgRes = applyPackagingUpdateToLotBatches(
            priorBatches,
            cleanLotto,
            targetLotPackaging,
            hydrated
          );
          existingBatches = pkgRes.updatedBatches;
          if (pkgRes.previousBatchPackagings.length > 0) {
            previousBatchPackagings = pkgRes.previousBatchPackagings;
          }
        }

        const batchPkgId = hasExplicitPackaging
          ? recordCleanPkgId
          : normalizePackagingId(matchingLot?.packagingId);
        const tareWeightForBatch = hasExplicitPackaging
          ? recordTareWeight
          : Math.max(0, toSafeFiniteNumber(matchingLot?.tareWeight, 0));
        const tareNameForBatch =
          tareWeightForBatch <= 0.0001
            ? 'Nessuna Tara'
            : formatPackagingDisplayLabel(
              hasExplicitPackaging ? recordTareName : matchingLot?.tareName,
              tareWeightForBatch
            );

        const batchPlan = computePositiveAdjustmentBatchPlan({
          batches: priorBatches,
          withdrawals,
          lotto: cleanLotto,
          targetCountedUnits: countedUnits,
          delta,
        });
        const batchWeightKg = convertUnitsToWeightKg(
          batchPlan.batchNetQuantity,
          hydrated,
          globalSettings
        );

        const newBatch: RawMaterialBatch = {
          id: newBatchId,
          inventoryRecordId: record.id,
          date: detectionDate.toISOString(),
          ddt: 'RETTIFICA-INV',
          type: 'RETTIFICA_INVENTARIO',
          isReturn: true,
          lotto: cleanLotto,
          netQuantity: batchPlan.batchNetQuantity,
          grossWeight: Number((batchWeightKg + tareWeightForBatch).toFixed(4)),
          tareWeight: tareWeightForBatch,
          tareName: tareNameForBatch,
          ...(batchPkgId ? { packagingId: batchPkgId } : {}),
          isExhausted: false,
        };

        const updatedBatches = [...existingBatches, newBatch];

        // FASE 119-BIS & 138: unica scrittura atomica del documento materiale (batches puliti + stock) via recalculateMaterialStock
        await recalculateMaterialStock(rawMaterial.id, transaction, {
          material: { ...rawMaterial, batches: updatedBatches },
          withdrawals,
          globalSettings,
        });

        if (mergedLotNotesForApproval) {
          transaction.update(materialRef, { lotNotes: mergedLotNotesForApproval });
        }

        transaction.update(recordRef, {
          status: 'approved',
          approvedBy: adminUid,
          approvedAt: admin.firestore.Timestamp.now(),
          uom,
          countedUnits,
          theoreticalUnitsAtApproval: theoreticalUnitsLive,
          deltaApplied: Number(delta.toFixed(4)),
          ...(batchPlan.deficitCompensatedUnits > 0
            ? {
              deficitCompensatedUnits: batchPlan.deficitCompensatedUnits,
              batchNetQuantityApplied: batchPlan.batchNetQuantity,
            }
            : {}),
          missingConversionFactor: false,
          ledgerActionType: 'ADD_BATCH',
          ledgerRefId: newBatchId,
          ...(previousBatchPackagings ? { previousBatchPackagings } : {}),
        });

        const deficitSuffix =
          batchPlan.deficitCompensatedUnits > 0
            ? ` (compensato deficit FIFO storico: +${batchPlan.deficitCompensatedUnits} ${uom.toUpperCase()})`
            : '';
        resultMsg = `Rettifica Positiva (+${delta} ${uom.toUpperCase()}) applicata sul Lotto ${cleanLotto} (${rawMaterial.code}). Nuova giacenza lotto: ${countedUnits} ${uom.toUpperCase()}.${deficitSuffix}${pkgMsgSuffix}`;
      } else {
        // Delta < 0: Create append-only withdrawal in materialWithdrawals (+ update active remaining sub-batches if packaging changed)
        const withdrawalId = `w-inv-ssot-${record.id}`;
        const withdrawalRef = adminDb.collection('materialWithdrawals').doc(withdrawalId);
        const absDelta = Number(Math.abs(delta).toFixed(4));

        const newWithdrawal: Omit<MaterialWithdrawal, 'id'> = {
          type: 'RETTIFICA_INVENTARIO',
          source: 'inventory_reconciliation',
          materialId: rawMaterial.id,
          materialCode: rawMaterial.code,
          lotto: cleanLotto,
          consumedUnits: absDelta,
          consumedWeight: deltaWeightKg,
          inventoryRecordId: record.id,
          status: 'completed',
          operatorId: adminUid,
          operatorName: 'Rettifica Inventario SSoT',
          withdrawalDate: detectionTimestamp,
          jobIds: [],
          jobOrderPFs: [],
          notes: `Rettifica Inventario SSoT: da ${theoreticalUnitsLive} a ${countedUnits} ${uom.toUpperCase()}`,
        };

        transaction.set(withdrawalRef, newWithdrawal);

        const updatedWithdrawals: MaterialWithdrawal[] = [
          ...withdrawals.filter((w) => w.id !== withdrawalId),
          { ...newWithdrawal, id: withdrawalId },
        ];
        const rehydrated = hydrateMaterialWithWithdrawals(rawMaterial, updatedWithdrawals, globalSettings);
        let batchesAfterWithdrawal = stripDerivedBatchFields(rehydrated.batches || []);
        let previousBatchPackagings: PreviousBatchPackagingSnapshot[] | undefined = undefined;

        if (shouldUpdateLotPackaging) {
          const pkgRes = applyPackagingUpdateToLotBatches(
            rehydrated.batches || [],
            cleanLotto,
            targetLotPackaging,
            rehydrated
          );
          batchesAfterWithdrawal = pkgRes.updatedBatches;
          if (pkgRes.previousBatchPackagings.length > 0) {
            previousBatchPackagings = pkgRes.previousBatchPackagings;
          }
        }

        // FASE 119-BIS & 138: unica scrittura atomica del documento materiale (batches puliti + stock) via recalculateMaterialStock
        await recalculateMaterialStock(rawMaterial.id, transaction, {
          material: { ...rawMaterial, batches: batchesAfterWithdrawal },
          withdrawals: updatedWithdrawals,
          globalSettings,
        });

        if (mergedLotNotesForApproval) {
          transaction.update(materialRef, { lotNotes: mergedLotNotesForApproval });
        }

        transaction.update(recordRef, {
          status: 'approved',
          approvedBy: adminUid,
          approvedAt: admin.firestore.Timestamp.now(),
          uom,
          countedUnits,
          theoreticalUnitsAtApproval: theoreticalUnitsLive,
          deltaApplied: Number(delta.toFixed(4)),
          missingConversionFactor: false,
          ledgerActionType: 'WITHDRAWAL',
          ledgerRefId: withdrawalId,
          ...(previousBatchPackagings ? { previousBatchPackagings } : {}),
        });

        resultMsg = `Rettifica Negativa (${delta} ${uom.toUpperCase()}) registrata nel Ledger per Lotto ${cleanLotto} (${rawMaterial.code}). Nuova giacenza lotto: ${countedUnits} ${uom.toUpperCase()}.${pkgMsgSuffix}`;
      }
    });

    if (!options?.skipSideEffects) {
      await bumpMrpSyncVersion('stock', 'inventory-ledger:approveLedgerInventoryRecord');
      revalidatePath('/admin/inventory-ledger');
      revalidatePath('/admin/inventory-management');
      revalidatePath('/admin/raw-material-management');
      revalidatePath('/admin/batch-management');
    }
    return { success: true, message: resultMsg };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante l\'approvazione SSoT.',
    };
  }
}

/**
 * Batch version of approveLedgerInventoryRecord.
 * Processes records sequentially so multiple records on the same material/lot
 * see each other's updated SSoT state cleanly, executing bumpMrpSyncVersion and revalidatePath once at the end.
 */
export async function approveMultipleLedgerInventoryRecords(
  recordIds: string[],
  adminUid: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);
    const cleanIds = Array.from(new Set((recordIds || []).filter(Boolean)));
    if (cleanIds.length === 0) {
      return { success: false, message: 'Nessun record selezionato.' };
    }

    let approvedCount = 0;
    const errors: string[] = [];

    for (const id of cleanIds) {
      const res = await approveLedgerInventoryRecord(id, adminUid, { skipSideEffects: true });
      if (res.success) {
        approvedCount++;
      } else {
        errors.push(`${id}: ${res.message}`);
      }
    }

    if (approvedCount > 0) {
      await bumpMrpSyncVersion('stock', 'inventory-ledger:approveMultipleLedgerInventoryRecords');
      revalidatePath('/admin/inventory-ledger');
      revalidatePath('/admin/inventory-management');
      revalidatePath('/admin/raw-material-management');
      revalidatePath('/admin/batch-management');
    }

    if (errors.length > 0) {
      return {
        success: approvedCount > 0,
        message: `Approvate ${approvedCount}/${cleanIds.length} rilevazioni. Bloccate/Errori: ${errors.join('; ')}`,
      };
    }

    return {
      success: true,
      message: `${approvedCount} rilevazioni approvate e riconciliate nel Ledger SSoT.`,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore approvazione multipla.',
    };
  }
}

/**
 * Writes off unscanned lots ("Scarica Lotto Non Presente (Porta a 0)"):
 * Generates a tracked InventoryRecord with countedUnits = 0 and applies the Delta < 0
 * withdrawal in materialWithdrawals, bringing the lot's residual stock to 0 (isExhausted: true).
 */
export async function writeOffUnscannedLots(
  lotsToZero: Array<{ materialId: string; lotto: string }>,
  adminUid: string,
  sessionContext?: { sessionId?: string | null; sessionName?: string | null }
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);
    if (!lotsToZero || lotsToZero.length === 0) {
      return { success: false, message: 'Nessun lotto selezionato per lo scarico.' };
    }

    let zeroedCount = 0;
    const errors: string[] = [];

    const validSessionId =
      sessionContext?.sessionId &&
        sessionContext.sessionId !== LEGACY_ARCHIVE_SESSION_ID
        ? String(sessionContext.sessionId).trim()
        : null;

    if (!validSessionId) {
      return {
        success: false,
        message: 'Seleziona una campagna attiva (Aperta o In Revisione) prima di scaricare lotti non presenti.',
      };
    }

    const sessionSnap = await adminDb
      .collection('inventoryCountingSessions')
      .doc(validSessionId)
      .get();

    if (!sessionSnap.exists) {
      return { success: false, message: 'Campagna inventario selezionata non trovata.' };
    }

    if (normalizeInventorySessionStatus(sessionSnap.data()?.status) === 'CLOSED') {
      return {
        success: false,
        message: 'Campagna chiusa e archiviata (sola lettura): impossibile scaricare lotti non presenti.',
      };
    }

    const validSessionName = String(sessionSnap.data()?.name || sessionContext?.sessionName || '').trim() || null;

    for (const target of lotsToZero) {
      try {
        await adminDb.runTransaction(async (transaction) => {
          const materialRef = adminDb.collection('rawMaterials').doc(target.materialId);
          const withdrawalsQuery = adminDb
            .collection('materialWithdrawals')
            .where('materialId', '==', target.materialId);

          const [materialDoc, withdrawalsSnap] = await Promise.all([
            transaction.get(materialRef),
            transaction.get(withdrawalsQuery),
          ]);

          if (!materialDoc.exists) {
            throw new Error(`Materiale ${target.materialId} non trovato.`);
          }

          const rawMaterial = { ...(materialDoc.data() as RawMaterial), id: materialDoc.id };
          const withdrawals: MaterialWithdrawal[] = withdrawalsSnap.docs.map((d) => ({
            ...(d.data() as MaterialWithdrawal),
            id: d.id,
          }));

          const hydrated = hydrateMaterialWithWithdrawals(rawMaterial, withdrawals);
          const aggregatedLots = getAggregatedLotsForMaterial(hydrated);

          const cleanLotto = (target.lotto || '').trim() || 'SENZA_LOTTO';
          const targetNormLot = normInventoryLot(cleanLotto);
          const matchingLot = aggregatedLots.find((l) => l.normLotto === targetNormLot);

          const theoreticalUnitsLive = matchingLot ? matchingLot.theoreticalUnits : 0;
          if (theoreticalUnitsLive <= 0.0001) {
            return; // Already 0
          }

          const delta = Number((-theoreticalUnitsLive).toFixed(4));
          const absDeltaUnits = Number(theoreticalUnitsLive.toFixed(4));
          const deltaWeightKg = convertUnitsToWeightKg(absDeltaUnits, hydrated);
          const uom = hydrated.unitOfMeasure;

          const recordRef = adminDb.collection('inventoryRecords').doc();
          const withdrawalId = `w-inv-ssot-${recordRef.id}`;
          const withdrawalRef = adminDb.collection('materialWithdrawals').doc(withdrawalId);

          const newRecord: Omit<InventoryRecord, 'id'> = {
            materialId: rawMaterial.id,
            materialCode: rawMaterial.code,
            lotto: cleanLotto,
            grossWeight: 0,
            tareWeight: matchingLot?.tareWeight || 0,
            ...(matchingLot?.tareName ? { tareName: matchingLot.tareName } : {}),
            ...(matchingLot?.packagingId ? { packagingId: matchingLot.packagingId } : {}),
            netWeight: 0,
            operatorId: adminUid,
            operatorName: 'Scarico Lotto Non Presente (Admin)',
            recordedAt: admin.firestore.Timestamp.now(),
            status: 'approved',
            approvedBy: adminUid,
            approvedAt: admin.firestore.Timestamp.now(),
            inputUnit: uom,
            inputQuantity: 0,
            uom,
            materialUnitOfMeasure: uom,
            countedUnits: 0,
            theoreticalUnitsAtScan: theoreticalUnitsLive,
            deltaUnits: delta,
            theoreticalUnitsAtApproval: theoreticalUnitsLive,
            deltaApplied: delta,
            ledgerActionType: 'WRITE_OFF',
            ledgerRefId: withdrawalId,
            ...(validSessionId
              ? { sessionId: validSessionId, sessionName: validSessionName }
              : {}),
          };

          const newWithdrawal: Omit<MaterialWithdrawal, 'id'> = {
            type: 'RETTIFICA_INVENTARIO',
            source: 'inventory_reconciliation',
            materialId: rawMaterial.id,
            materialCode: rawMaterial.code,
            lotto: cleanLotto,
            consumedUnits: absDeltaUnits,
            consumedWeight: deltaWeightKg,
            inventoryRecordId: recordRef.id,
            status: 'completed',
            operatorId: adminUid,
            operatorName: 'Scarico Lotto Non Presente (SSoT)',
            withdrawalDate: admin.firestore.Timestamp.now(),
            jobIds: [],
            jobOrderPFs: [],
            notes: `Scarico Lotto Non Presente in Inventario: azzerato da ${theoreticalUnitsLive} ${uom.toUpperCase()} a 0`,
          };

          transaction.set(recordRef, newRecord);
          transaction.set(withdrawalRef, newWithdrawal);

          const updatedWithdrawals: MaterialWithdrawal[] = [
            ...withdrawals,
            { ...newWithdrawal, id: withdrawalId },
          ];
          const rehydrated = hydrateMaterialWithWithdrawals(rawMaterial, updatedWithdrawals);

          // FASE 119-BIS: unica scrittura atomica del documento materiale via recalculateMaterialStock
          await recalculateMaterialStock(rawMaterial.id, transaction, {
            material: rehydrated,
            withdrawals: updatedWithdrawals,
          });

          zeroedCount++;
        });
      } catch (err) {
        errors.push(
          `${target.lotto}: ${err instanceof Error ? err.message : 'Errore sconosciuto'}`
        );
      }
    }

    if (zeroedCount > 0) {
      await bumpMrpSyncVersion('stock', 'inventory-ledger:writeOffUnscannedLots');
    }
    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/admin/inventory-management');
    revalidatePath('/admin/raw-material-management');
    revalidatePath('/admin/batch-management');

    if (errors.length > 0) {
      return {
        success: zeroedCount > 0,
        message: `Azzerati ${zeroedCount} lotti. Errori: ${errors.join('; ')}`,
      };
    }

    return {
      success: true,
      message: `${zeroedCount} lotti non presenti scaricati e portati a giacenza 0 nel Ledger SSoT.`,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante lo scarico dei lotti.',
    };
  }
}

/**
 * Safely reverts an approved SSoT Ledger InventoryRecord:
 * - Removes the RETTIFICA_INVENTARIO batch if delta > 0
 * - Sets status: 'cancelled' on the materialWithdrawals document if delta < 0
 * - Rehydrates batches and invokes recalculateMaterialStock within the transaction.
 */
export async function revertLedgerInventoryRecord(
  recordId: string,
  adminUid: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);

    await adminDb.runTransaction(async (transaction) => {
      // 1. ALL READS FIRST
      const recordRef = adminDb.collection('inventoryRecords').doc(recordId);
      const recordDoc = await transaction.get(recordRef);

      if (!recordDoc.exists) {
        throw new Error('Record inventario non trovato.');
      }

      const record = { ...(recordDoc.data() as InventoryRecord), id: recordDoc.id };
      if (record.status !== 'approved') {
        throw new Error('Solo i record approvati possono essere stornati.');
      }

      const explicitSessionId = String(record.sessionId ?? '').trim();
      if (!explicitSessionId || explicitSessionId === LEGACY_ARCHIVE_SESSION_ID) {
        throw new Error('Archivio Storico Pre-Sessioni è in sola lettura: impossibile stornare rilevazioni pre-sessione.');
      }

      const sessionRef = adminDb.collection('inventoryCountingSessions').doc(explicitSessionId);
      const materialRef = adminDb.collection('rawMaterials').doc(record.materialId);
      const withdrawalsQuery = adminDb
        .collection('materialWithdrawals')
        .where('materialId', '==', record.materialId);

      const [sessionDoc, materialDoc, withdrawalsSnap] = await Promise.all([
        transaction.get(sessionRef),
        transaction.get(materialRef),
        transaction.get(withdrawalsQuery),
      ]);

      if (
        sessionDoc.exists &&
        normalizeInventorySessionStatus(sessionDoc.data()?.status) === 'CLOSED'
      ) {
        throw new Error('Campagna chiusa e archiviata (sola lettura): impossibile stornare rilevazioni.');
      }

      if (!materialDoc.exists) {
        throw new Error('Materia prima associata non trovata.');
      }

      const rawMaterial = { ...(materialDoc.data() as RawMaterial), id: materialDoc.id };
      let updatedBatches = [...(rawMaterial.batches || [])];
      const updatedWithdrawals: MaterialWithdrawal[] = [];

      const expectedBatchIds = new Set(
        [
          record.ledgerRefId,
          `batch-inv-ssot-${record.id}`,
          `batch-inv-${record.id}`,
        ].filter(Boolean) as string[]
      );

      const expectedWithdrawalIds = new Set(
        [record.ledgerRefId, `w-inv-ssot-${record.id}`].filter(Boolean) as string[]
      );

      // Remove any RETTIFICA_INVENTARIO batch linked to this record
      updatedBatches = updatedBatches.filter(
        (b) =>
          !expectedBatchIds.has(b.id) &&
          !(b.inventoryRecordId === record.id && b.type === 'RETTIFICA_INVENTARIO')
      );

      // FASE 138: Restore original lot packaging / tare / grossWeight if changed during approval
      if (
        Array.isArray(record.previousBatchPackagings) &&
        record.previousBatchPackagings.length > 0
      ) {
        updatedBatches = restoreBatchPackagingsFromSnapshot(
          updatedBatches,
          record.previousBatchPackagings
        );
      }

      // Cancel any withdrawal linked to this record
      for (const wDoc of withdrawalsSnap.docs) {
        const wData = { ...(wDoc.data() as MaterialWithdrawal), id: wDoc.id };
        if (
          expectedWithdrawalIds.has(wDoc.id) ||
          wData.inventoryRecordId === record.id
        ) {
          if (wData.status !== 'cancelled') {
            transaction.update(wDoc.ref, {
              status: 'cancelled',
              cancelledAt: admin.firestore.Timestamp.now(),
              cancelledBy: adminUid,
            });
          }
          updatedWithdrawals.push({ ...wData, status: 'cancelled' });
        } else {
          updatedWithdrawals.push(wData);
        }
      }

      const rehydrated = hydrateMaterialWithWithdrawals(
        { ...rawMaterial, batches: updatedBatches },
        updatedWithdrawals
      );

      // FASE 119-BIS: unica scrittura atomica del documento materiale via recalculateMaterialStock
      await recalculateMaterialStock(rawMaterial.id, transaction, {
        material: rehydrated,
        withdrawals: updatedWithdrawals,
      });

      const wasWriteOff = record.ledgerActionType === 'WRITE_OFF';

      transaction.update(recordRef, {
        status: wasWriteOff ? 'rejected' : 'pending',
        approvedBy: admin.firestore.FieldValue.delete(),
        approvedAt: admin.firestore.FieldValue.delete(),
        theoreticalUnitsAtApproval: admin.firestore.FieldValue.delete(),
        deltaApplied: admin.firestore.FieldValue.delete(),
        ledgerRefId: admin.firestore.FieldValue.delete(),
        ledgerActionType: admin.firestore.FieldValue.delete(),
        previousBatchPackagings: admin.firestore.FieldValue.delete(),
      });
    });

    await bumpMrpSyncVersion('stock', 'inventory-ledger:revertLedgerInventoryRecord');
    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/admin/inventory-management');
    revalidatePath('/admin/raw-material-management');
    revalidatePath('/admin/batch-management');

    return {
      success: true,
      message: 'Approvazione stornata con successo. Giacenza SSoT del lotto ripristinata.',
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante lo storno SSoT.',
    };
  }
}

export async function rejectLedgerInventoryRecord(
  recordId: string,
  adminUid: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);
    const recordRef = adminDb.collection('inventoryRecords').doc(recordId);
    const snap = await recordRef.get();
    if (!snap.exists) {
      return { success: false, message: 'Rilevazione non trovata.' };
    }
    const recSessionId = String(snap.data()?.sessionId ?? '').trim();
    if (!recSessionId || recSessionId === LEGACY_ARCHIVE_SESSION_ID) {
      return {
        success: false,
        message: 'Archivio Storico Pre-Sessioni è in sola lettura: impossibile rifiutare rilevazioni pre-sessione.',
      };
    }
    const sessionSnap = await adminDb
      .collection('inventoryCountingSessions')
      .doc(recSessionId)
      .get();
    if (
      sessionSnap.exists &&
      normalizeInventorySessionStatus(sessionSnap.data()?.status) === 'CLOSED'
    ) {
      return {
        success: false,
        message: 'Campagna chiusa e archiviata (sola lettura): impossibile rifiutare rilevazioni.',
      };
    }
    if (snap.data()?.status === 'approved') {
      return {
        success: false,
        message: 'Impossibile rifiutare un record già approvato. Esegui prima lo Storno.',
      };
    }

    await recordRef.update({
      status: 'rejected',
      approvedBy: adminUid,
      approvedAt: admin.firestore.Timestamp.now(),
    });

    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/admin/inventory-management');
    return { success: true, message: 'Rilevazione rifiutata.' };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante il rifiuto.',
    };
  }
}

/**
 * FASE 106-BIS: Annullamento/Rifiuto massivo di rilevazioni pendenti a chunk (max 400 ops/batch).
 * Ignora eventuali record già approvati; non altera alcuna giacenza di magazzino.
 */
export async function rejectMultipleLedgerInventoryRecords(
  recordIds: string[],
  adminUid: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);
    const cleanIds = Array.from(new Set((recordIds || []).map((id) => String(id).trim()).filter(Boolean)));
    if (cleanIds.length === 0) {
      return { success: false, message: 'Nessuna rilevazione selezionata.' };
    }

    const refsToReject: FirebaseFirestore.DocumentReference[] = [];
    let skippedApprovedCount = 0;
    let skippedReadOnlyCount = 0;

    const allSessionDocs = await adminDb.collection('inventoryCountingSessions').get();
    const closedSessionIds = new Set<string>();
    allSessionDocs.docs.forEach((d) => {
      if (normalizeInventorySessionStatus(d.data()?.status) === 'CLOSED') {
        closedSessionIds.add(d.id);
      }
    });

    for (let i = 0; i < cleanIds.length; i += 200) {
      const refChunk = cleanIds
        .slice(i, i + 200)
        .map((id) => adminDb.collection('inventoryRecords').doc(id));
      const snaps = await adminDb.getAll(...refChunk);
      for (const snap of snaps) {
        if (!snap.exists) continue;
        const data = snap.data() || {};
        const recSessionId = String(data.sessionId ?? '').trim();
        if (
          !recSessionId ||
          recSessionId === LEGACY_ARCHIVE_SESSION_ID ||
          closedSessionIds.has(recSessionId)
        ) {
          skippedReadOnlyCount++;
          continue;
        }
        const status = data.status;
        if (status === 'approved') {
          skippedApprovedCount++;
          continue;
        }
        if (status !== 'rejected') {
          refsToReject.push(snap.ref);
        }
      }
    }

    if (refsToReject.length === 0 && skippedReadOnlyCount > 0) {
      return {
        success: false,
        message: 'Le rilevazioni selezionate appartengono a una campagna archiviata o pre-sessione (sola lettura).',
      };
    }

    const FIRESTORE_BATCH_LIMIT = 400;
    const nowTs = admin.firestore.Timestamp.now();
    for (let i = 0; i < refsToReject.length; i += FIRESTORE_BATCH_LIMIT) {
      const batch = adminDb.batch();
      const chunk = refsToReject.slice(i, i + FIRESTORE_BATCH_LIMIT);
      for (const ref of chunk) {
        batch.update(ref, {
          status: 'rejected',
          approvedBy: adminUid,
          approvedAt: nowTs,
        });
      }
      await batch.commit();
    }

    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/admin/inventory-management');

    const skipSuffix =
      skippedApprovedCount > 0 ? ` (${skippedApprovedCount} già approvate ignorate)` : '';
    return {
      success: true,
      message: `${refsToReject.length} rilevazioni rifiutate con zero modifiche alle giacenze.${skipSuffix}`,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante il rifiuto massivo.',
    };
  }
}

/**
 * FASE 106-BIS: Modifica controllata di una riga inventario in stato `pending` prima dell'approvazione,
 * con eventuale sblocco rapido del fattore di conversione (rapportoKgMt / conversionFactor) sul materiale.
 */
export async function updatePendingLedgerInventoryRecord(
  params: {
    recordId: string;
    lotto: string;
    inputUnit: UnitOfMeasure;
    inputQuantity: number;
    packagingId?: string | null;
    newMaterialFactor?: number | null;
    operatorNote?: string | null;
  },
  adminUid: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);

    const recordId = String(params.recordId || '').trim();
    if (!recordId) {
      return { success: false, message: 'ID rilevazione mancante.' };
    }

    const numericQty = Number(params.inputQuantity);
    if (!Number.isFinite(numericQty) || numericQty < 0) {
      return { success: false, message: 'Inserisci una quantità valida (>= 0).' };
    }

    let didUpdateMaterialFactor = false;
    let finalMessage = 'Rilevazione pendente aggiornata.';

    await adminDb.runTransaction(async (transaction) => {
      // 1. ALL READS FIRST
      const recordRef = adminDb.collection('inventoryRecords').doc(recordId);
      const recordDoc = await transaction.get(recordRef);

      if (!recordDoc.exists) {
        throw new Error('Rilevazione inventario non trovata.');
      }

      const existingRecord = { ...(recordDoc.data() as InventoryRecord), id: recordDoc.id };
      if (existingRecord.status !== 'pending') {
        throw new Error('Solo le rilevazioni in stato "In Attesa" possono essere modificate.');
      }

      const explicitSessionId = String(existingRecord.sessionId ?? '').trim();
      if (!explicitSessionId || explicitSessionId === LEGACY_ARCHIVE_SESSION_ID) {
        throw new Error('Archivio Storico Pre-Sessioni è in sola lettura: impossibile modificare rilevazioni pre-sessione.');
      }

      const sessionRef = adminDb.collection('inventoryCountingSessions').doc(explicitSessionId);
      const materialRef = adminDb.collection('rawMaterials').doc(existingRecord.materialId);
      const withdrawalsQuery = adminDb
        .collection('materialWithdrawals')
        .where('materialId', '==', existingRecord.materialId);

      const cleanPackagingId = normalizePackagingId(params.packagingId) || '';

      const packagingRef = cleanPackagingId
        ? adminDb.collection('packaging').doc(cleanPackagingId)
        : null;

      const [sessionDoc, materialDoc, withdrawalsSnap, packagingDoc] = await Promise.all([
        transaction.get(sessionRef),
        transaction.get(materialRef),
        transaction.get(withdrawalsQuery),
        packagingRef ? transaction.get(packagingRef) : Promise.resolve(null),
      ]);

      if (
        sessionDoc.exists &&
        normalizeInventorySessionStatus(sessionDoc.data()?.status) === 'CLOSED'
      ) {
        throw new Error('Campagna chiusa e archiviata (sola lettura): impossibile modificare rilevazioni.');
      }

      if (!materialDoc.exists) {
        throw new Error('Materia prima associata non trovata.');
      }

      const rawMaterial = { ...(materialDoc.data() as RawMaterial), id: materialDoc.id };
      const allowedUnits = getAllowedInventoryInputUnits(rawMaterial.unitOfMeasure);
      if (!allowedUnits.includes(params.inputUnit)) {
        throw new Error(
          `Unità "${params.inputUnit.toUpperCase()}" non consentita per materiale gestito in ${rawMaterial.unitOfMeasure.toUpperCase()}.`
        );
      }

      const withdrawals: MaterialWithdrawal[] = withdrawalsSnap.docs.map((d) => ({
        ...(d.data() as MaterialWithdrawal),
        id: d.id,
      }));

      // Eventuale aggiornamento rapido del fattore di conversione sul materiale (sinergia Opzione B)
      const factorUpdatePayload: Record<string, number> = {};
      let materialWithUpdatedFactor: RawMaterial = rawMaterial;
      if (
        typeof params.newMaterialFactor === 'number' &&
        Number.isFinite(params.newMaterialFactor) &&
        params.newMaterialFactor > 0 &&
        (rawMaterial.unitOfMeasure === 'mt' || rawMaterial.unitOfMeasure === 'n')
      ) {
        if (rawMaterial.unitOfMeasure === 'mt') {
          const prevFactor = Number(rawMaterial.rapportoKgMt || 0);
          if (Math.abs(prevFactor - params.newMaterialFactor) > 1e-6) {
            factorUpdatePayload.rapportoKgMt = params.newMaterialFactor;
            materialWithUpdatedFactor = { ...rawMaterial, rapportoKgMt: params.newMaterialFactor };
            didUpdateMaterialFactor = true;
          }
        } else {
          const prevFactor = Number(rawMaterial.conversionFactor || 0);
          if (Math.abs(prevFactor - params.newMaterialFactor) > 1e-6) {
            factorUpdatePayload.conversionFactor = params.newMaterialFactor;
            materialWithUpdatedFactor = {
              ...rawMaterial,
              conversionFactor: params.newMaterialFactor,
            };
            didUpdateMaterialFactor = true;
          }
        }
      }

      const hydrated = hydrateMaterialWithWithdrawals(materialWithUpdatedFactor, withdrawals);
      const aggregatedLots = getAggregatedLotsForMaterial(hydrated);

      const cleanLotto = (params.lotto || '').trim() || 'SENZA_LOTTO';
      const targetNormLot = normInventoryLot(cleanLotto);
      const matchingLot = aggregatedLots.find((l) => l.normLotto === targetNormLot);
      const theoreticalUnitsAtScan = matchingLot ? matchingLot.theoreticalUnits : 0;

      let pkgWeightKg = 0;
      let pkgName: string | undefined = undefined;
      if (cleanPackagingId && packagingDoc?.exists) {
        const pkgData = packagingDoc.data() as Packaging;
        pkgWeightKg = pkgData.weightKg || 0;
        pkgName = pkgData.name;
      }

      const metrics = computeInventoryMetrics({
        material: hydrated,
        inputQuantity: numericQty,
        inputUnit: params.inputUnit,
        tareWeight: params.inputUnit === 'kg' ? pkgWeightKg : 0,
        theoreticalUnitsAtScan,
      });

      if (metrics.hasNegativeNetWarning) {
        throw new Error(
          'Il peso lordo inserito è inferiore alla tara selezionata. Correggi peso o imballo.'
        );
      }

      const pkgEval = evaluateLotPackagingChange({
        inputQuantity: numericQty,
        matchingLot,
        newPackagingId: cleanPackagingId || undefined,
        newTareWeight: pkgWeightKg,
        newTareName: pkgName,
      });

      const storedTareWeight = numericQty > 0 ? pkgEval.newTareWeight : 0;
      const storedGrossWeight = metrics.isDirectCount
        ? metrics.hasWeightEstimate && numericQty > 0
          ? Number((metrics.netWeight + storedTareWeight).toFixed(4))
          : 0
        : metrics.grossWeight;

      // 2. WRITES
      if (didUpdateMaterialFactor) {
        transaction.update(materialRef, factorUpdatePayload);
        await recalculateMaterialStock(rawMaterial.id, transaction, {
          material: hydrated,
          withdrawals,
        });
      }

      transaction.update(recordRef, {
        lotto: cleanLotto,
        inputUnit: params.inputUnit,
        inputQuantity: numericQty,
        packagingId:
          numericQty > 0 && pkgEval.newPackagingId
            ? pkgEval.newPackagingId
            : admin.firestore.FieldValue.delete(),
        tareName:
          numericQty > 0
            ? pkgEval.newTareName
            : admin.firestore.FieldValue.delete(),
        tareWeight: storedTareWeight,
        netWeight: metrics.netWeight,
        grossWeight: storedGrossWeight,
        uom: hydrated.unitOfMeasure,
        materialUnitOfMeasure: hydrated.unitOfMeasure,
        countedUnits: metrics.countedUnits,
        theoreticalUnitsAtScan: metrics.theoreticalUnitsAtScan,
        deltaUnits: metrics.deltaUnits,
        missingConversionFactor: metrics.missingConversionFactor,
        isDirectCount: metrics.isDirectCount,
        hasWeightEstimate: metrics.hasWeightEstimate,
        packagingChanged: pkgEval.packagingChanged,
        previousPackagingId:
          pkgEval.packagingChanged && pkgEval.previousPackagingId
            ? pkgEval.previousPackagingId
            : admin.firestore.FieldValue.delete(),
        previousTareName: pkgEval.packagingChanged
          ? pkgEval.previousTareName
          : admin.firestore.FieldValue.delete(),
        previousTareWeight: pkgEval.packagingChanged
          ? pkgEval.previousTareWeight
          : admin.firestore.FieldValue.delete(),
        ...(hydrated.conversionFactor
          ? { conversionFactor: hydrated.conversionFactor }
          : { conversionFactor: admin.firestore.FieldValue.delete() }),
        ...(hydrated.rapportoKgMt
          ? { rapportoKgMt: hydrated.rapportoKgMt }
          : { rapportoKgMt: admin.firestore.FieldValue.delete() }),
        ...(params.operatorNote !== undefined
          ? {
            operatorNote: sanitizeLotNote(params.operatorNote)
              ? sanitizeLotNote(params.operatorNote)
              : admin.firestore.FieldValue.delete(),
          }
          : {}),
      });

      finalMessage = didUpdateMaterialFactor
        ? `Rilevazione e fattore ${hydrated.code} aggiornati (Resta in Attesa di Approvazione).`
        : `Rilevazione aggiornata per Lotto "${cleanLotto}" (Resta in Attesa di Approvazione).`;
    });

    if (didUpdateMaterialFactor) {
      await bumpMrpSyncVersion('stock', 'inventory-ledger:updatePendingLedgerInventoryRecord');
      revalidatePath('/admin/raw-material-management');
      revalidatePath('/admin/batch-management');
    }
    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/admin/inventory-management');

    return { success: true, message: finalMessage };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante la modifica della riga.',
    };
  }
}

/**
 * FASE 153: Aggiornamento mirato della nota testuale di segnalazione da parte dell'admin
 * senza toccare giacenze, batches, MRP o materialWithdrawals:
 * - su rilevazione `pending`: aggiorna solo `inventoryRecords/{id}.operatorNote`;
 * - su rilevazione `approved`: aggiorna sia `inventoryRecords/{id}.operatorNote` sia `rawMaterials/{materialId}.lotNotes[key]`;
 * - su lotto (Tab 1 / Tab 3): aggiorna solo `rawMaterials/{materialId}.lotNotes[key]`.
 */
export async function updateInventoryNoteAction(
  params: {
    target: 'record' | 'lot';
    recordId?: string;
    materialId: string;
    lotto: string;
    note: string;
  },
  adminUid: string
): Promise<{ success: boolean; message: string; savedNote: string }> {
  try {
    await ensureAdmin(adminUid);

    const cleanNote = sanitizeLotNote(params.note);
    const cleanMaterialId = String(params.materialId || '').trim();
    const cleanLotto = String(params.lotto || '').trim() || 'SENZA_LOTTO';

    if (params.target === 'record') {
      const recordId = String(params.recordId || '').trim();
      if (!recordId) {
        return { success: false, message: 'ID rilevazione mancante.', savedNote: cleanNote };
      }

      await adminDb.runTransaction(async (transaction) => {
        const recordRef = adminDb.collection('inventoryRecords').doc(recordId);
        const recordSnap = await transaction.get(recordRef);
        if (!recordSnap.exists) {
          throw new Error('Rilevazione inventario non trovata.');
        }

        const record = recordSnap.data() as InventoryRecord;
        const targetMatId = String(record.materialId || cleanMaterialId).trim();
        const targetLotto = String(record.lotto || cleanLotto).trim() || 'SENZA_LOTTO';

        if (record.status === 'approved' && targetMatId) {
          const materialRef = adminDb.collection('rawMaterials').doc(targetMatId);
          const materialSnap = await transaction.get(materialRef);
          if (materialSnap.exists) {
            const rawMaterial = materialSnap.data() as RawMaterial;
            const nextLotNotes = applyLotNoteToMap(rawMaterial.lotNotes, targetLotto, cleanNote);
            transaction.update(materialRef, { lotNotes: nextLotNotes });
          }
        }

        transaction.update(recordRef, {
          operatorNote: cleanNote ? cleanNote : admin.firestore.FieldValue.delete(),
        });
      });
    } else {
      if (!cleanMaterialId) {
        return { success: false, message: 'ID materiale mancante.', savedNote: cleanNote };
      }

      await adminDb.runTransaction(async (transaction) => {
        const materialRef = adminDb.collection('rawMaterials').doc(cleanMaterialId);
        const materialSnap = await transaction.get(materialRef);
        if (!materialSnap.exists) {
          throw new Error('Materia prima non trovata.');
        }
        const rawMaterial = materialSnap.data() as RawMaterial;
        const nextLotNotes = applyLotNoteToMap(rawMaterial.lotNotes, cleanLotto, cleanNote);
        transaction.update(materialRef, { lotNotes: nextLotNotes });
      });
    }

    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/admin/batch-management');
    return {
      success: true,
      message: cleanNote ? 'Nota salvata correttamente.' : 'Nota rimossa correttamente.',
      savedNote: cleanNote,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante il salvataggio della nota.',
      savedNote: sanitizeLotNote(params.note),
    };
  }
}

/**
 * ZERO-DAMAGE SESSION MANAGEMENT (FASE 132):
 * Creates a new InventoryCountingSession in `inventoryCountingSessions` (`status: 'OPEN'`).
 * NEVER modifies, zeroes out, or touches `rawMaterials`, `batches`, or `materialWithdrawals`.
 */
export async function createInventorySession(
  params: { name: string; scope?: InventorySessionScope; year?: number; notes?: string },
  adminUid?: string
): Promise<{ success: boolean; message: string; session?: InventoryCountingSession }> {
  try {
    const actor = await ensureAdmin(adminUid);

    const cleanName = String(params.name ?? '').trim();
    if (!cleanName) {
      return { success: false, message: 'Inserisci un nome valido per la campagna di inventario.' };
    }

    const scope = normalizeInventorySessionScope(params.scope);
    const sessionYear =
      typeof params.year === 'number' && params.year >= 2020 && params.year <= 2099
        ? params.year
        : new Date().getFullYear();

    const allSnap = await adminDb.collection('inventoryCountingSessions').get();
    const existingSessions = allSnap.docs.map((d) =>
      normalizeInventorySession({ ...(d.data() || {}), id: d.id })
    );

    const openCheck = canOpenNewInventorySession(existingSessions);
    if (!openCheck.allowed) {
      return {
        success: false,
        message: openCheck.reason || 'Esiste già una campagna di inventario aperta.',
      };
    }

    const nowIso = new Date().toISOString();
    const docRef = adminDb.collection('inventoryCountingSessions').doc();
    const openedBy = actor.nome || actor.id || actor.uid || 'Admin';

    const newSessionData = {
      name: cleanName,
      year: sessionYear,
      status: 'OPEN' as const,
      scope,
      openedAt: nowIso,
      openedBy,
      countingClosedAt: null,
      reopenedAt: null,
      closedAt: null,
      notes: String(params.notes ?? '').trim(),
      createdBy: actor.id || actor.uid || adminUid || '',
    };

    await docRef.set(newSessionData);

    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/inventory');

    const createdSession: InventoryCountingSession = {
      id: docRef.id,
      ...newSessionData,
      isVirtual: false,
      recordCount: 0,
    };

    const reviewSuffix = openCheck.reviewSession
      ? ` (Nota: "${openCheck.reviewSession.name}" è ancora in stato In Revisione).`
      : '';

    return {
      success: true,
      message: `Campagna "${cleanName}" (${scope === 'FULL' ? 'Totale' : 'Parziale'}) aperta agli operatori con zero rilevazioni.${reviewSuffix}`,
      session: createdSession,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : "Errore durante l'apertura della campagna.",
    };
  }
}

export const openInventoryCountingSession = createInventorySession;

/**
 * Transitions a campaign from `'OPEN'` -> `'REVIEW'` (Fine Conteggio — Blocca Operatori).
 */
export async function finishInventoryCounting(
  sessionId: string,
  adminUid?: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);

    if (!sessionId || sessionId === LEGACY_ARCHIVE_SESSION_ID) {
      return { success: false, message: 'Operazione non valida su una sessione virtuale.' };
    }

    const docRef = adminDb.collection('inventoryCountingSessions').doc(sessionId);
    const snap = await docRef.get();
    if (!snap.exists) {
      return { success: false, message: 'Campagna di inventario non trovata.' };
    }

    const session = normalizeInventorySession({ ...(snap.data() || {}), id: snap.id });
    const check = canFinishCountingSession(session);
    if (!check.allowed) {
      return { success: false, message: check.reason || 'Transizione non consentita.' };
    }

    await docRef.update({
      status: 'REVIEW',
      countingClosedAt: new Date().toISOString(),
    });

    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/inventory');

    return {
      success: true,
      message: `Conteggio concluso per "${session.name}". Gli operatori sono bloccati; la campagna è ora In Revisione Admin.`,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante la chiusura del conteggio.',
    };
  }
}

/**
 * Transitions a campaign from `'REVIEW'` -> `'OPEN'` (Riapri agli Operatori).
 */
export async function reopenInventoryCounting(
  sessionId: string,
  adminUid?: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);

    if (!sessionId || sessionId === LEGACY_ARCHIVE_SESSION_ID) {
      return { success: false, message: 'Operazione non valida su una sessione virtuale.' };
    }

    const allSnap = await adminDb.collection('inventoryCountingSessions').get();
    const allSessions = allSnap.docs.map((d) =>
      normalizeInventorySession({ ...(d.data() || {}), id: d.id })
    );
    const target = allSessions.find((s) => s.id === sessionId);
    if (!target) {
      return { success: false, message: 'Campagna di inventario non trovata.' };
    }

    const check = canReopenCountingSession(target, allSessions);
    if (!check.allowed) {
      return { success: false, message: check.reason || 'Impossibile riaprire la campagna.' };
    }

    await adminDb.collection('inventoryCountingSessions').doc(sessionId).update({
      status: 'OPEN',
      reopenedAt: new Date().toISOString(),
    });

    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/inventory');

    return {
      success: true,
      message: `Campagna "${target.name}" riaperta agli operatori.`,
    };
  } catch (error) {
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Errore durante la riapertura della campagna.',
    };
  }
}

/**
 * Transitions a campaign from `'REVIEW'` (or `'OPEN'`) -> `'CLOSED'` (Chiudi & Archivia Inventario — Sola Lettura).
 */
export async function archiveInventorySession(
  sessionId: string,
  options?: { forceWithPending?: boolean },
  adminUid?: string
): Promise<{ success: boolean; message: string; pendingCount?: number }> {
  try {
    const actor = await ensureAdmin(adminUid);

    if (!sessionId || sessionId === LEGACY_ARCHIVE_SESSION_ID) {
      return { success: false, message: 'Impossibile archiviare una sessione virtuale di sistema.' };
    }

    const docRef = adminDb.collection('inventoryCountingSessions').doc(sessionId);
    const [snap, linkedRecordsSnap] = await Promise.all([
      docRef.get(),
      adminDb.collection('inventoryRecords').where('sessionId', '==', sessionId).get(),
    ]);

    if (!snap.exists) {
      return { success: false, message: 'Campagna di inventario non trovata.' };
    }

    const session = normalizeInventorySession({ ...(snap.data() || {}), id: snap.id });
    const pendingCount = linkedRecordsSnap.docs.filter(
      (d) => d.data()?.status === 'pending'
    ).length;

    const check = canArchiveInventorySession(
      session,
      pendingCount,
      Boolean(options?.forceWithPending)
    );
    if (!check.allowed) {
      return {
        success: false,
        pendingCount,
        message: check.reason || 'Impossibile archiviare la campagna.',
      };
    }

    const nowIso = new Date().toISOString();
    await docRef.update({
      status: 'CLOSED',
      closedAt: nowIso,
      closedBy: actor.nome || actor.id || actor.uid || adminUid || 'Admin',
      ...(!session.countingClosedAt ? { countingClosedAt: nowIso } : {}),
    });

    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/inventory');

    return {
      success: true,
      pendingCount,
      message: `Campagna "${session.name}" chiusa e archiviata in sola lettura.`,
    };
  } catch (error) {
    return {
      success: false,
      pendingCount: 0,
      message: error instanceof Error ? error.message : "Errore durante l'archiviazione della campagna.",
    };
  }
}

export async function closeInventoryCountingSession(
  sessionId: string,
  adminUid?: string
): Promise<{ success: boolean; message: string }> {
  return archiveInventorySession(sessionId, { forceWithPending: false }, adminUid);
}

/**
 * ZERO-DAMAGE SESSION MANAGEMENT:
 * Deletes/cancels an InventoryCountingSession opened by mistake (only if it has 0 non-rejected records and is not CLOSED).
 * NEVER modifies `rawMaterials`, `batches`, or `materialWithdrawals`.
 */
export async function deleteInventoryCountingSession(
  sessionId: string,
  adminUid?: string
): Promise<{ success: boolean; message: string }> {
  try {
    await ensureAdmin(adminUid);

    if (!sessionId || sessionId === LEGACY_ARCHIVE_SESSION_ID) {
      return { success: false, message: 'Impossibile eliminare una sessione storica o virtuale.' };
    }

    const docRef = adminDb.collection('inventoryCountingSessions').doc(sessionId);
    const snap = await docRef.get();
    if (!snap.exists) {
      return { success: false, message: 'Sessione non trovata.' };
    }

    if (normalizeInventorySessionStatus(snap.data()?.status) === 'CLOSED') {
      return {
        success: false,
        message: 'Impossibile eliminare una campagna già archiviata in sola lettura.',
      };
    }

    const linkedRecordsSnap = await adminDb
      .collection('inventoryRecords')
      .where('sessionId', '==', sessionId)
      .get();

    const activeRecordsCount = linkedRecordsSnap.docs.filter(
      (d) => d.data()?.status !== 'rejected'
    ).length;

    if (activeRecordsCount > 0) {
      return {
        success: false,
        message: `Impossibile eliminare la sessione: contiene già ${activeRecordsCount} rilevazioni associate. Usa "Chiudi & Archivia" invece di eliminarla.`,
      };
    }

    const sessionName = snap.data()?.name || sessionId;
    await docRef.delete();

    revalidatePath('/admin/inventory-ledger');
    revalidatePath('/inventory');

    return {
      success: true,
      message: `Campagna "${sessionName}" annullata ed eliminata con zero effetti sul magazzino.`,
    };
  } catch (error) {
    return {
      success: false,
      message:
        error instanceof Error ? error.message : "Errore durante l'eliminazione della sessione.",
    };
  }
}


