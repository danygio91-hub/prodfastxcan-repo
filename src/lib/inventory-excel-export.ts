import ExcelJS from 'exceljs';
import { format } from 'date-fns';
import { it } from 'date-fns/locale';
import type { InventoryCountingSession, InventoryRecord, UnitOfMeasure } from '@/types';
import {
  normInventoryLot,
  type AggregatedMaterialLot,
  type EvaluatedSessionLotItem,
  type LotSessionScanStatus,
} from './inventory-ledger-logic';
import {
  LEGACY_ARCHIVE_SESSION_ID,
  buildMaterialLotKey,
  normalizeInventorySessionScope,
  normalizeInventorySessionStatus,
  type LastLotInventoryInfo,
} from './inventory-session-utils';
import { parseRobustDate } from './utils';

export interface InventoryExportRecordLike extends Partial<InventoryRecord> {
  id: string;
  materialDescription?: string;
  materialType?: string;
  uom?: UnitOfMeasure;
  countedUnits?: number;
  liveTheoreticalUnits?: number;
  liveDeltaUnits?: number | null;
  lotLoadDate?: string;
  lotLoadYear?: number;
  missingConversionFactor?: boolean;
  isDirectCount?: boolean;
  hasWeightEstimate?: boolean;
  anomalyReason?: string;
}

export interface InventoryCodeSummaryRow {
  codice: string;
  descrizione: string;
  categoria: string;
  udm: string;
  numLottiAttivi: number;
  giacenzaTeoricaTotale: number;
  numLottiBattuti: number;
  totaleRilevato: number;
  deltaNetto: number;
  ultimoInventario: string;
}

export interface InventoryCampaignExportInput {
  session: InventoryCountingSession;
  records: InventoryExportRecordLike[];
  allActiveLots: Array<EvaluatedSessionLotItem<any>>;
  unscannedLots: Array<EvaluatedSessionLotItem<any>>;
  lastInventoryByLot?: Record<string, LastLotInventoryInfo>;
  exportedAt?: Date;
}

export interface InventorySnapshotExportInput {
  baseLots: AggregatedMaterialLot[];
  lastInventoryByLot?: Record<string, LastLotInventoryInfo>;
  exportedAt?: Date;
}

function round4(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Number(val.toFixed(4));
}

function toFiniteOrZero(val: unknown): number {
  const num = Number(val);
  return Number.isFinite(num) ? round4(num) : 0;
}

function formatDateTimeIt(val?: unknown): string {
  if (!val) return '-';
  const parsed = parseRobustDate(val);
  if (!parsed || Number.isNaN(parsed.getTime())) return '-';
  return format(parsed, 'dd/MM/yyyy HH:mm', { locale: it });
}

function formatDateOnlyIt(isoDate?: string | null, year?: number): string {
  if (isoDate) {
    const parsed = parseRobustDate(isoDate);
    if (parsed && !Number.isNaN(parsed.getTime()) && parsed.getFullYear() > 1975) {
      if (isoDate.endsWith('-01-01T00:00:00.000Z') && year && parsed.getUTCFullYear() === year) {
        return `Anno ${year}`;
      }
      return format(parsed, 'dd/MM/yyyy', { locale: it });
    }
  }
  if (year) return `Anno ${year}`;
  return '-';
}

export function formatLastInventoryLabel(info?: LastLotInventoryInfo | null): string {
  if (!info || !info.date) return 'Mai inventariato';
  const parsed = parseRobustDate(info.date);
  const datePart =
    parsed && !Number.isNaN(parsed.getTime())
      ? format(parsed, 'dd/MM/yyyy', { locale: it })
      : '-';
  return `${datePart} · ${info.sessionName || '-'}`;
}

export function sanitizeExcelFilenamePart(name?: string | null): string {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/[\/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_\.]+|[_\.]+$/g, '');
  return cleaned || 'Campagna';
}

export function buildInventoryExportFileName(params: {
  mode: 'campaign' | 'snapshot';
  campaignName?: string | null;
  exportedAt?: Date;
}): string {
  const date = params.exportedAt instanceof Date && !Number.isNaN(params.exportedAt.getTime())
    ? params.exportedAt
    : new Date();
  const ts = format(date, 'yyyy-MM-dd_HHmm');
  if (params.mode === 'snapshot') {
    return `Fotografia_Magazzino_SSoT_${ts}.xlsx`;
  }
  const safeName = sanitizeExcelFilenamePart(params.campaignName);
  return `Inventario_${safeName}_${ts}.xlsx`;
}

function formatSessionStatusLabel(session: InventoryCountingSession): string {
  if (session.id === LEGACY_ARCHIVE_SESSION_ID || session.isVirtual) {
    return 'ARCHIVIO PRE-SESSIONI';
  }
  const st = normalizeInventorySessionStatus(session.status);
  if (st === 'OPEN') return 'APERTA';
  if (st === 'REVIEW') return 'IN REVISIONE';
  return 'CHIUSA';
}

function formatScanStatusLabel(scanStatus?: LotSessionScanStatus, theoreticalUnits = 0): string {
  if (scanStatus === 'SCANNED_APPROVED') return 'Battuto (Approvato)';
  if (scanStatus === 'SCANNED_PENDING') return 'Battuto (Da Approvare)';
  if (scanStatus === 'POST_INVENTORY') return 'Caricato Post-Inventario';
  if (scanStatus === 'UNSCANNED') return 'Non Battuto';
  return theoreticalUnits > 0.001 ? 'Attivo' : 'Esaurito';
}

function formatRecordStatusLabel(status?: InventoryRecord['status']): string {
  if (status === 'approved') return 'Approvato';
  if (status === 'rejected') return 'Rifiutato';
  return 'Da Approvare';
}

function styleTableHeaderAndAutoWidth(
  worksheet: ExcelJS.Worksheet,
  headerRowIndex: number,
  options?: { autoFilterLastCol?: string }
): void {
  const headerRow = worksheet.getRow(headerRowIndex);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'medium', color: { argb: 'FF94A3B8' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
  });

  if (options?.autoFilterLastCol) {
    worksheet.autoFilter = `A${headerRowIndex}:${options.autoFilterLastCol}${headerRowIndex}`;
  }

  worksheet.views = [{ state: 'frozen', ySplit: headerRowIndex }];

  worksheet.columns.forEach((col) => {
    if (!col) return;
    let maxLen = typeof col.width === 'number' ? col.width : 14;
    if (col.eachCell) {
      col.eachCell({ includeEmpty: false }, (cell) => {
        const val = cell.value === null || cell.value === undefined ? '' : String(cell.value);
        maxLen = Math.max(maxLen, Math.min(46, val.length + 3));
      });
    }
    col.width = maxLen;
  });
}

/**
 * Aggrega i lotti e le eventuali rilevazioni di campagna per Codice Materiale,
 * producendo numeri veri per Excel (`typeof === 'number'`).
 */
export function buildCodeSummaryRows(params: {
  allLots: AggregatedMaterialLot[];
  records: InventoryExportRecordLike[];
  lastInventoryByLot?: Record<string, LastLotInventoryInfo>;
}): InventoryCodeSummaryRow[] {
  const { allLots, records, lastInventoryByLot = {} } = params;

  interface CodeBucket {
    codice: string;
    descrizione: string;
    categoria: string;
    udm: string;
    numLottiAttivi: number;
    giacenzaTeoricaTotale: number;
    latestLastInvTimeMs: number;
    latestLastInvLabel: string;
    latestRecordByLot: Map<string, { timeMs: number; rec: InventoryExportRecordLike }>;
  }

  const buckets = new Map<string, CodeBucket>();

  const ensureBucket = (
    code: string,
    desc?: string,
    cat?: string,
    uom?: string
  ): CodeBucket => {
    const cleanCode = String(code || '').trim().toUpperCase() || 'N/D';
    let b = buckets.get(cleanCode);
    if (!b) {
      b = {
        codice: cleanCode,
        descrizione: String(desc || ''),
        categoria: String(cat || ''),
        udm: String(uom || 'kg').toUpperCase(),
        numLottiAttivi: 0,
        giacenzaTeoricaTotale: 0,
        latestLastInvTimeMs: -1,
        latestLastInvLabel: 'Mai inventariato',
        latestRecordByLot: new Map(),
      };
      buckets.set(cleanCode, b);
    } else {
      if (!b.descrizione && desc) b.descrizione = String(desc);
      if (!b.categoria && cat) b.categoria = String(cat);
    }
    return b;
  };

  for (const lot of allLots || []) {
    const b = ensureBucket(lot.materialCode, lot.materialDescription, lot.materialType, lot.uom);
    const theoretical = toFiniteOrZero(lot.theoreticalUnits);
    if (!lot.isExhausted && theoretical > 0.001) {
      b.numLottiAttivi += 1;
    }
    b.giacenzaTeoricaTotale = round4(b.giacenzaTeoricaTotale + theoretical);

    const lastInv = lastInventoryByLot[buildMaterialLotKey(lot.materialCode, lot.lotto)];
    if (lastInv?.date) {
      const timeMs = parseRobustDate(lastInv.date)?.getTime() ?? 0;
      if (timeMs > b.latestLastInvTimeMs) {
        b.latestLastInvTimeMs = timeMs;
        b.latestLastInvLabel = formatLastInventoryLabel(lastInv);
      }
    }
  }

  for (const rec of records || []) {
    if (!rec || rec.status === 'rejected') continue;
    const cleanCode = String(rec.materialCode ?? '').trim().toUpperCase();
    if (!cleanCode) continue;

    const b = ensureBucket(cleanCode, rec.materialDescription, rec.materialType, rec.uom);
    const normLot = normInventoryLot(rec.lotto);
    const recTime = parseRobustDate(rec.recordedAt)?.getTime() ?? 0;
    const prev = b.latestRecordByLot.get(normLot);
    if (!prev || recTime >= prev.timeMs) {
      b.latestRecordByLot.set(normLot, { timeMs: recTime, rec });
    }
  }

  const rows: InventoryCodeSummaryRow[] = [];
  for (const b of buckets.values()) {
    let numLottiBattuti = 0;
    let totaleRilevato = 0;
    let deltaNetto = 0;

    for (const { rec } of b.latestRecordByLot.values()) {
      numLottiBattuti += 1;
      const counted =
        typeof rec.countedUnits === 'number' && Number.isFinite(rec.countedUnits)
          ? rec.countedUnits
          : toFiniteOrZero(rec.inputQuantity);
      totaleRilevato = round4(totaleRilevato + counted);

      const recDelta =
        typeof rec.deltaApplied === 'number' && Number.isFinite(rec.deltaApplied)
          ? rec.deltaApplied
          : typeof rec.liveDeltaUnits === 'number' && Number.isFinite(rec.liveDeltaUnits)
            ? rec.liveDeltaUnits
            : typeof rec.deltaUnits === 'number' && Number.isFinite(rec.deltaUnits)
              ? rec.deltaUnits
              : 0;
      deltaNetto = round4(deltaNetto + recDelta);
    }

    rows.push({
      codice: b.codice,
      descrizione: b.descrizione,
      categoria: b.categoria,
      udm: b.udm,
      numLottiAttivi: b.numLottiAttivi,
      giacenzaTeoricaTotale: round4(b.giacenzaTeoricaTotale),
      numLottiBattuti,
      totaleRilevato: round4(totaleRilevato),
      deltaNetto: round4(deltaNetto),
      ultimoInventario: b.latestLastInvLabel,
    });
  }

  rows.sort((a, b) => a.codice.localeCompare(b.codice));
  return rows;
}

function appendRiepilogoPerCodiceSheet(
  workbook: ExcelJS.Workbook,
  rows: InventoryCodeSummaryRow[]
): ExcelJS.Worksheet {
  const ws = workbook.addWorksheet('Riepilogo per Codice');
  ws.columns = [
    { header: 'Codice', key: 'codice', width: 18 },
    { header: 'Descrizione', key: 'descrizione', width: 32 },
    { header: 'Categoria', key: 'categoria', width: 16 },
    { header: 'UdM', key: 'udm', width: 8 },
    { header: 'N° Lotti Attivi', key: 'numLottiAttivi', width: 16 },
    { header: 'Giacenza Teorica Totale', key: 'giacenzaTeoricaTotale', width: 22 },
    { header: 'N° Lotti Battuti', key: 'numLottiBattuti', width: 16 },
    { header: 'Totale Rilevato', key: 'totaleRilevato', width: 18 },
    { header: 'Delta Netto', key: 'deltaNetto', width: 16 },
    { header: 'Ultimo Inventario', key: 'ultimoInventario', width: 28 },
  ];

  for (const r of rows) {
    ws.addRow(r);
  }

  styleTableHeaderAndAutoWidth(ws, 1, { autoFilterLastCol: 'J' });
  return ws;
}

function appendFotografiaLottiSheet(
  workbook: ExcelJS.Workbook,
  lots: Array<AggregatedMaterialLot | EvaluatedSessionLotItem<any>>,
  lastInventoryByLot: Record<string, LastLotInventoryInfo>
): ExcelJS.Worksheet {
  const ws = workbook.addWorksheet('Fotografia Lotti SSoT');
  ws.columns = [
    { header: 'Codice', key: 'codice', width: 18 },
    { header: 'Descrizione', key: 'descrizione', width: 32 },
    { header: 'Categoria', key: 'categoria', width: 16 },
    { header: 'Lotto', key: 'lotto', width: 18 },
    { header: 'Data Carico', key: 'dataCarico', width: 14 },
    { header: 'UdM', key: 'udm', width: 8 },
    { header: 'Giacenza Attuale', key: 'giacenzaAttuale', width: 18 },
    { header: 'Stato Lotto', key: 'statoLotto', width: 22 },
    { header: 'Ultimo Inventario', key: 'ultimoInventario', width: 28 },
  ];

  const sorted = [...lots].sort((a, b) => {
    const c = (a.materialCode || '').localeCompare(b.materialCode || '');
    return c !== 0 ? c : (a.lotto || '').localeCompare(b.lotto || '');
  });

  for (const lot of sorted) {
    const scanStatus = 'scanStatus' in lot ? lot.scanStatus : undefined;
    const theoretical = toFiniteOrZero(lot.theoreticalUnits);
    const lastInv = lastInventoryByLot[buildMaterialLotKey(lot.materialCode, lot.lotto)];
    ws.addRow({
      codice: lot.materialCode || '',
      descrizione: lot.materialDescription || '',
      categoria: lot.materialType || '',
      lotto: lot.lotto || '',
      dataCarico: formatDateOnlyIt(lot.lotLoadDate, lot.lotLoadYear),
      udm: String(lot.uom || 'kg').toUpperCase(),
      giacenzaAttuale: theoretical,
      statoLotto: formatScanStatusLabel(scanStatus, theoretical),
      ultimoInventario: formatLastInventoryLabel(lastInv),
    });
  }

  styleTableHeaderAndAutoWidth(ws, 1, { autoFilterLastCol: 'I' });
  return ws;
}

/**
 * Genera il Workbook Excel multi-foglio completo per una Campagna Inventario (5 fogli):
 * 1. Riepilogo
 * 2. Rilevazioni Operatori
 * 3. Riepilogo per Codice
 * 4. Non Battuti (Fantasmi)
 * 5. Fotografia Lotti SSoT
 */
export function buildInventoryCampaignWorkbook(
  input: InventoryCampaignExportInput
): ExcelJS.Workbook {
  const {
    session,
    records,
    allActiveLots,
    unscannedLots,
    lastInventoryByLot = {},
    exportedAt = new Date(),
  } = input;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ProdFast Xcan SSoT';
  workbook.created = exportedAt;

  // --- Calcolo KPI numerici reali ---
  const totalLots = allActiveLots.length;
  const scannedLots = allActiveLots.filter(
    (l) => l.scanStatus === 'SCANNED_APPROVED' || l.scanStatus === 'SCANNED_PENDING'
  ).length;
  const pendingCount = records.filter((r) => r.status === 'pending').length;
  const approvedCount = records.filter((r) => r.status === 'approved').length;
  const unscannedCount = unscannedLots.length;

  let totalPositiveDelta = 0;
  let totalNegativeDelta = 0;
  for (const r of records) {
    if (r.status === 'rejected') continue;
    const delta =
      typeof r.deltaApplied === 'number' && Number.isFinite(r.deltaApplied)
        ? r.deltaApplied
        : typeof r.liveDeltaUnits === 'number' && Number.isFinite(r.liveDeltaUnits)
          ? r.liveDeltaUnits
          : typeof r.deltaUnits === 'number' && Number.isFinite(r.deltaUnits)
            ? r.deltaUnits
            : 0;
    if (delta > 0.0001) {
      totalPositiveDelta = round4(totalPositiveDelta + delta);
    } else if (delta < -0.0001) {
      totalNegativeDelta = round4(totalNegativeDelta + delta);
    }
  }

  // 1. Foglio: Riepilogo
  const wsSummary = workbook.addWorksheet('Riepilogo');
  wsSummary.columns = [
    { header: 'Voce / KPI', key: 'label', width: 34 },
    { header: 'Valore', key: 'value', width: 42 },
  ];

  const isLegacy = session.id === LEGACY_ARCHIVE_SESSION_ID || Boolean(session.isVirtual);
  const scopeLabel = isLegacy
    ? 'Archivio Storico'
    : normalizeInventorySessionScope(session.scope) === 'PARTIAL'
      ? 'Parziale / Secondario'
      : 'Totale';

  const summaryRows: Array<{ label: string; value: string | number }> = [
    { label: 'Nome Campagna', value: session.name },
    { label: 'Tipo', value: scopeLabel },
    { label: 'Stato', value: formatSessionStatusLabel(session) },
    { label: 'Data Apertura', value: formatDateTimeIt(session.openedAt) },
    { label: 'Fine Conteggio (Revisione)', value: formatDateTimeIt(session.countingClosedAt) },
    { label: 'Data Chiusura / Archiviazione', value: formatDateTimeIt(session.closedAt) },
    { label: 'Data/Ora Export', value: formatDateTimeIt(exportedAt) },
    { label: 'Note', value: session.notes || '-' },
    { label: '--- KPI CAMPAGNA ---', value: '' },
    { label: 'Totale Lotti Attivi', value: totalLots },
    { label: 'Lotti Battuti', value: scannedLots },
    { label: 'Rilevazioni Da Approvare', value: pendingCount },
    { label: 'Rilevazioni Approvate', value: approvedCount },
    { label: 'Non Battuti (Fantasmi)', value: unscannedCount },
    { label: 'Totale Delta Positivi', value: totalPositiveDelta },
    { label: 'Totale Delta Negativi', value: totalNegativeDelta },
  ];
  for (const row of summaryRows) {
    wsSummary.addRow(row);
  }
  styleTableHeaderAndAutoWidth(wsSummary, 1);

  // 2. Foglio: Rilevazioni Operatori
  const wsRecords = workbook.addWorksheet('Rilevazioni Operatori');
  wsRecords.columns = [
    { header: 'Data/Ora Rilevazione', key: 'dataRilevazione', width: 20 },
    { header: 'Operatore', key: 'operatore', width: 20 },
    { header: 'Codice Materiale', key: 'codice', width: 18 },
    { header: 'Descrizione', key: 'descrizione', width: 30 },
    { header: 'Lotto', key: 'lotto', width: 16 },
    { header: 'Data Carico', key: 'dataCarico', width: 14 },
    { header: 'UdM', key: 'udm', width: 8 },
    { header: 'Giacenza Teorica', key: 'giacenzaTeorica', width: 18 },
    { header: 'Lordo (kg)', key: 'lordoKg', width: 12 },
    { header: 'Tara (kg)', key: 'taraKg', width: 12 },
    { header: 'Netto (kg)', key: 'nettoKg', width: 12 },
    { header: 'Q.tà Rilevata', key: 'qtaRilevata', width: 16 },
    { header: 'Delta (+/-)', key: 'delta', width: 14 },
    { header: 'Stato', key: 'stato', width: 15 },
    { header: 'Note', key: 'note', width: 28 },
  ];

  for (const rec of records) {
    const deltaVal =
      rec.missingConversionFactor
        ? null
        : typeof rec.liveDeltaUnits === 'number' && Number.isFinite(rec.liveDeltaUnits)
          ? round4(rec.liveDeltaUnits)
          : typeof rec.deltaApplied === 'number' && Number.isFinite(rec.deltaApplied)
            ? round4(rec.deltaApplied)
            : typeof rec.deltaUnits === 'number' && Number.isFinite(rec.deltaUnits)
              ? round4(rec.deltaUnits)
              : 0;

    const noteParts: string[] = [];
    if (rec.missingConversionFactor) noteParts.push('Manca fattore conversione');
    if (rec.isDirectCount) noteParts.push('Conteggio diretto');
    if (rec.anomalyReason) noteParts.push(rec.anomalyReason);

    wsRecords.addRow({
      dataRilevazione: formatDateTimeIt(rec.recordedAt),
      operatore: rec.operatorName || '-',
      codice: rec.materialCode || 'N/D',
      descrizione: rec.materialDescription || '',
      lotto: rec.lotto || 'SENZA_LOTTO',
      dataCarico: formatDateOnlyIt(rec.lotLoadDate, rec.lotLoadYear),
      udm: String(rec.uom || rec.materialUnitOfMeasure || 'kg').toUpperCase(),
      giacenzaTeorica: toFiniteOrZero(rec.liveTheoreticalUnits ?? rec.theoreticalUnitsAtScan),
      lordoKg: toFiniteOrZero(rec.grossWeight),
      taraKg: toFiniteOrZero(rec.tareWeight),
      nettoKg: toFiniteOrZero(rec.netWeight),
      qtaRilevata: toFiniteOrZero(rec.countedUnits ?? rec.inputQuantity),
      delta: deltaVal,
      stato: formatRecordStatusLabel(rec.status),
      note: noteParts.join(' · '),
    });
  }
  styleTableHeaderAndAutoWidth(wsRecords, 1, { autoFilterLastCol: 'O' });

  // 3. Foglio: Riepilogo per Codice
  const codeRows = buildCodeSummaryRows({
    allLots: allActiveLots,
    records,
    lastInventoryByLot,
  });
  appendRiepilogoPerCodiceSheet(workbook, codeRows);

  // 4. Foglio: Non Battuti (Fantasmi)
  const wsUnscanned = workbook.addWorksheet('Non Battuti (Fantasmi)');
  wsUnscanned.columns = [
    { header: 'Codice Materiale', key: 'codice', width: 18 },
    { header: 'Descrizione', key: 'descrizione', width: 32 },
    { header: 'Categoria', key: 'categoria', width: 16 },
    { header: 'Lotto', key: 'lotto', width: 18 },
    { header: 'Data Carico', key: 'dataCarico', width: 14 },
    { header: 'UdM', key: 'udm', width: 8 },
    { header: 'Giacenza Teorica', key: 'giacenzaTeorica', width: 18 },
    { header: 'Ultimo Inventario', key: 'ultimoInventario', width: 30 },
  ];

  const sortedUnscanned = [...unscannedLots].sort((a, b) => {
    const c = (a.materialCode || '').localeCompare(b.materialCode || '');
    return c !== 0 ? c : (a.lotto || '').localeCompare(b.lotto || '');
  });

  for (const lot of sortedUnscanned) {
    const lastInv = lastInventoryByLot[buildMaterialLotKey(lot.materialCode, lot.lotto)];
    wsUnscanned.addRow({
      codice: lot.materialCode || '',
      descrizione: lot.materialDescription || '',
      categoria: lot.materialType || '',
      lotto: lot.lotto || '',
      dataCarico: formatDateOnlyIt(lot.lotLoadDate, lot.lotLoadYear),
      udm: String(lot.uom || 'kg').toUpperCase(),
      giacenzaTeorica: toFiniteOrZero(lot.theoreticalUnits),
      ultimoInventario: formatLastInventoryLabel(lastInv),
    });
  }
  styleTableHeaderAndAutoWidth(wsUnscanned, 1, { autoFilterLastCol: 'H' });

  // 5. Foglio: Fotografia Lotti SSoT
  appendFotografiaLottiSheet(workbook, allActiveLots, lastInventoryByLot);

  return workbook;
}

/**
 * Genera il Workbook Excel leggero a 3 fogli per la vista A Riposo (Nessuna campagna attiva):
 * 1. Riepilogo Snapshot
 * 2. Riepilogo per Codice
 * 3. Fotografia Lotti SSoT
 */
export function buildInventorySnapshotWorkbook(
  input: InventorySnapshotExportInput
): ExcelJS.Workbook {
  const { baseLots, lastInventoryByLot = {}, exportedAt = new Date() } = input;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ProdFast Xcan SSoT';
  workbook.created = exportedAt;

  const codeRows = buildCodeSummaryRows({
    allLots: baseLots,
    records: [],
    lastInventoryByLot,
  });

  const activePositiveLots = baseLots.filter((l) => toFiniteOrZero(l.theoreticalUnits) > 0.001).length;

  // 1. Foglio: Riepilogo Snapshot
  const wsSummary = workbook.addWorksheet('Riepilogo Snapshot');
  wsSummary.columns = [
    { header: 'Voce / KPI Snapshot', key: 'label', width: 34 },
    { header: 'Valore', key: 'value', width: 38 },
  ];

  wsSummary.addRow({ label: 'Tipo Report', value: 'Fotografia Giacenze Magazzino SSoT (A Riposo)' });
  wsSummary.addRow({ label: 'Data/Ora Export', value: formatDateTimeIt(exportedAt) });
  wsSummary.addRow({ label: '--- RIEPILOGO CONSISTENZA ---', value: '' });
  wsSummary.addRow({ label: 'Totale Codici Materiale', value: codeRows.length });
  wsSummary.addRow({ label: 'Totale Lotti in Snapshot', value: baseLots.length });
  wsSummary.addRow({ label: 'Lotti con Giacenza > 0', value: activePositiveLots });

  styleTableHeaderAndAutoWidth(wsSummary, 1);

  // 2. Foglio: Riepilogo per Codice
  appendRiepilogoPerCodiceSheet(workbook, codeRows);

  // 3. Foglio: Fotografia Lotti SSoT
  appendFotografiaLottiSheet(workbook, baseLots, lastInventoryByLot);

  return workbook;
}

function triggerBrowserExcelDownload(buffer: ArrayBuffer | Uint8Array, fileName: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([buffer as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportInventoryCampaignToExcel(
  input: InventoryCampaignExportInput
): Promise<{ fileName: string; buffer: ArrayBuffer }> {
  const exportedAt = input.exportedAt ?? new Date();
  const fileName = buildInventoryExportFileName({
    mode: 'campaign',
    campaignName: input.session.name,
    exportedAt,
  });
  const workbook = buildInventoryCampaignWorkbook({ ...input, exportedAt });
  const rawBuffer = await workbook.xlsx.writeBuffer();
  const arrayBuffer =
    rawBuffer instanceof ArrayBuffer
      ? rawBuffer
      : new Uint8Array(rawBuffer as any).buffer;
  triggerBrowserExcelDownload(arrayBuffer, fileName);
  return { fileName, buffer: arrayBuffer };
}

export async function exportInventorySnapshotToExcel(
  input: InventorySnapshotExportInput
): Promise<{ fileName: string; buffer: ArrayBuffer }> {
  const exportedAt = input.exportedAt ?? new Date();
  const fileName = buildInventoryExportFileName({
    mode: 'snapshot',
    exportedAt,
  });
  const workbook = buildInventorySnapshotWorkbook({ ...input, exportedAt });
  const rawBuffer = await workbook.xlsx.writeBuffer();
  const arrayBuffer =
    rawBuffer instanceof ArrayBuffer
      ? rawBuffer
      : new Uint8Array(rawBuffer as any).buffer;
  triggerBrowserExcelDownload(arrayBuffer, fileName);
  return { fileName, buffer: arrayBuffer };
}

