import React, { useMemo } from 'react';
import QRCode from 'react-qr-code';
import { format, isValid, parseISO } from 'date-fns';
import type {
  Article,
  Department,
  JobOrder,
  KitPosition,
  RawMaterial,
} from '@/types';
import { DEFAULT_ODL_CONFIG, type ODLConfig } from '@/lib/odl-config';
import { findMaterialTypeConfig, type GlobalSettings } from '@/lib/settings-types';
import { calculateBOMRequirement } from '@/lib/inventory-utils';
import { isUnifiedOdlNumber } from '@/lib/odl-unification-utils';
import {
  formatKitDualInstruction,
  getVisibleKitPrintColumns,
  groupKitPositionsByComponent,
  normalizeKitComponentCode,
  resolveJobKitInfo,
  sortKitPositions,
  type KitComponentGroup,
  type KitGroupedRow,
} from '@/lib/kit-article-utils';

export type KitOdlGroupMode = 'byComponent' | 'byPosition';

export interface KitOdlPrintTemplateProps {
  job: JobOrder;
  article: Article | null;
  materials: RawMaterial[];
  printDate?: Date;
  config?: ODLConfig;
  qrRule?: string;
  globalSettings?: GlobalSettings | null;
  departments?: Department[];
  materialsByCode?: Record<string, RawMaterial>;
  articlesByCode?: Record<string, Article>;
  omitRootId?: boolean;
  groupMode?: KitOdlGroupMode;
}

const A4_PORTRAIT_WIDTH_MM = 210;
const A4_PORTRAIT_HEIGHT_MM = 297;
const PAGE_PADDING_MM = 6.5;
const USABLE_PORTRAIT_HEIGHT_MM = A4_PORTRAIT_HEIGHT_MM - PAGE_PADDING_MM * 2; // 284mm

const PORTRAIT_PAGE_STYLE: React.CSSProperties = {
  width: `${A4_PORTRAIT_WIDTH_MM}mm`,
  height: `${A4_PORTRAIT_HEIGHT_MM}mm`,
  maxHeight: `${A4_PORTRAIT_HEIGHT_MM}mm`,
  padding: `${PAGE_PADDING_MM}mm`,
  backgroundColor: '#ffffff',
  color: '#000000',
  fontFamily: "'PT Sans', 'Calibri', Arial, sans-serif",
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  position: 'relative',
  pageBreakAfter: 'always',
};

const KIT_ROOT_WRAPPER_STYLE: React.CSSProperties = {
  width: `${A4_PORTRAIT_WIDTH_MM}mm`,
  position: 'relative',
};

function formatDateSafe(dateInput: any): string {
  if (!dateInput) return '---';
  try {
    const d =
      typeof dateInput === 'string'
        ? dateInput.includes('T')
          ? parseISO(dateInput)
          : new Date(dateInput)
        : dateInput.toDate
          ? dateInput.toDate()
          : new Date(dateInput);
    return isValid(d) ? format(d, 'dd/MM/yyyy') : '---';
  } catch {
    return '---';
  }
}

function buildQrValue(job: JobOrder, qrRule?: string): string {
  const ordinePF = (job.ordinePF || '').trim();
  const odl = (job.numeroODLInterno || job.numeroODL || '').trim();
  const codice = (job.details || (job as any).articleCode || '').trim();
  const qta = String(job.qta || 1);

  if (qrRule && qrRule.trim()) {
    const replaced = qrRule
      .replace(/\{ORDINE_PF\}/gi, ordinePF)
      .replace(/\{ODL\}/gi, odl || ordinePF)
      .replace(/\{CODICE\}/gi, codice)
      .replace(/\{QTA\}/gi, qta)
      .trim();
    if (replaced) return replaced;
  }
  return ordinePF || job.id || 'ODL';
}

type PrintTableItem =
  | { kind: 'groupHeader'; group: KitComponentGroup; isContinuation?: boolean; estMm: number }
  | { kind: 'row'; row: KitGroupedRow; groupComponent: string; estMm: number };

function estimateRowHeightMm(row: KitGroupedRow): number {
  const drill = formatKitDualInstruction(row.drillingSame, row.drillingSx, row.drillingDx);
  const mark = formatKitDualInstruction(row.markingSame, row.markingSx, row.markingDx);
  const noteLen = (row.note || '').trim().length;
  const maxLines = Math.max(
    drill.mode === 'split' ? 2 : 1,
    mark.mode === 'split' ? 2 : 1,
    noteLen > 28 ? Math.ceil(noteLen / 26) : 1,
    row.figureRef ? 2 : 1
  );
  // Base 7.5mm + 3.6mm per extra wrapped line
  return 7.5 + Math.max(0, maxLines - 1) * 3.6;
}

/**
 * Impaginazione deterministica in mm su A4 Verticale (~284mm utili):
 * impedisce tagli di riga o sforamenti su KIT da 20–50+ posizioni,
 * ripetendo intestazione compatta e header di gruppo quando necessario.
 */
function paginateKitItems(params: {
  items: PrintTableItem[];
  page1ReservedMm: number;
  continuationReservedMm: number;
  tableHeaderMm: number;
  lastPageSignatureMm: number;
  footerBarMm: number;
}): PrintTableItem[][] {
  const {
    items,
    page1ReservedMm,
    continuationReservedMm,
    tableHeaderMm,
    lastPageSignatureMm,
    footerBarMm,
  } = params;

  if (items.length === 0) return [[]];

  const safetyMm = 3;
  const pages: PrintTableItem[][] = [];
  let currentPage: PrintTableItem[] = [];
  let isFirstPage = true;

  const getCapacityMm = (first: boolean, reserveSignature: boolean) =>
    USABLE_PORTRAIT_HEIGHT_MM -
    (first ? page1ReservedMm : continuationReservedMm) -
    tableHeaderMm -
    footerBarMm -
    (reserveSignature ? lastPageSignatureMm : 0) -
    safetyMm;

  let usedMm = 0;
  let activeGroup: KitComponentGroup | null = null;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const nextItem = items[i + 1];
    const isLast = i === items.length - 1;

    if (item.kind === 'groupHeader') {
      activeGroup = item.group;
    }

    // Evita header di gruppo orfano in fondo alla pagina (deve entrare con almeno la prima riga)
    const minBlockMm =
      item.kind === 'groupHeader' && nextItem?.kind === 'row'
        ? item.estMm + nextItem.estMm
        : item.estMm;

    const capacity = getCapacityMm(isFirstPage, isLast);

    if (currentPage.length > 0 && usedMm + minBlockMm > capacity) {
      pages.push(currentPage);
      currentPage = [];
      isFirstPage = false;
      usedMm = 0;

      // Se continuiamo una riga dentro un gruppo, ripeti l'header del gruppo in cima alla pagina
      if (item.kind === 'row' && activeGroup) {
        const contHeader: PrintTableItem = {
          kind: 'groupHeader',
          group: activeGroup,
          isContinuation: true,
          estMm: 8.5,
        };
        currentPage.push(contHeader);
        usedMm += contHeader.estMm;
      }
    }

    currentPage.push(item);
    usedMm += item.estMm;
  }

  if (currentPage.length > 0) {
    pages.push(currentPage);
  }

  return pages;
}

function KitOdlPrintTemplate({
  job,
  article,
  materials,
  printDate,
  config = DEFAULT_ODL_CONFIG,
  qrRule,
  globalSettings,
  departments = [],
  materialsByCode,
  articlesByCode,
  omitRootId = false,
  groupMode = 'byComponent',
}: KitOdlPrintTemplateProps) {
  const resolvedArticle = useMemo(() => {
    if (article) return article;
    const code = (job.details || (job as any).articleCode || '').trim().toUpperCase();
    return code && articlesByCode ? articlesByCode[code] || null : null;
  }, [article, articlesByCode, job]);

  const kitInfo = useMemo(
    () => resolveJobKitInfo(job, resolvedArticle),
    [job, resolvedArticle]
  );

  const jobQta = Math.max(1, Number(job.qta) || 1);
  const effectivePrintDate = printDate || new Date();

  const materialMap = useMemo(() => {
    const map = new Map<string, RawMaterial>();
    (materials || []).forEach((m) => {
      if (m?.code) map.set(m.code.trim().toUpperCase(), m);
    });
    if (materialsByCode) {
      Object.entries(materialsByCode).forEach(([k, v]) => {
        if (v) map.set(k.trim().toUpperCase(), v);
      });
    }
    return map;
  }, [materials, materialsByCode]);

  const departmentLabel = useMemo(() => {
    const raw = (job.department || '').trim();
    if (!raw) return 'N/D';
    const match = departments.find(
      (d) =>
        d.id === raw ||
        (d.code || '').toUpperCase() === raw.toUpperCase() ||
        (d.name || '').toUpperCase() === raw.toUpperCase()
    );
    return match?.code || raw;
  }, [departments, job.department]);

  const displayOdl = (job.numeroODLInterno || job.numeroODL || 'BOZZA').trim();
  const isUnified = isUnifiedOdlNumber(job.ordinePF, displayOdl);
  const qrValue = buildQrValue(job, qrRule);
  const logoSrc = config?.header?.logoUrl || '/logo.png';

  const technicalNotes = (resolvedArticle?.technicalNotes || job.technicalNotes || '').trim();
  const technicalDrawingUrl = (resolvedArticle?.technicalDrawingUrl || job.technicalDrawingUrl || '').trim();
  const hasDrawingOrNotes = Boolean(technicalNotes || technicalDrawingUrl);

  const componentGroups = useMemo(
    () => groupKitPositionsByComponent(kitInfo.kitPositions, jobQta),
    [kitInfo.kitPositions, jobQta]
  );

  const sortedAllRows = useMemo<KitGroupedRow[]>(() => {
    return sortKitPositions(kitInfo.kitPositions).map((pos) => {
      const qtyPerKit = Number(pos.quantityPerKit) || 0;
      const cutMm = Number(pos.lunghezzaTaglioMm) || 0;
      const totalQtyForOrder = Number((qtyPerKit * jobQta).toFixed(4));
      return {
        ...pos,
        component: normalizeKitComponentCode(pos.component),
        totalQtyForOrder,
        totalMmPerKit: Number((qtyPerKit * cutMm).toFixed(3)),
        totalMmForOrder: Number((totalQtyForOrder * cutMm).toFixed(3)),
      };
    });
  }, [kitInfo.kitPositions, jobQta]);

  // Calcolo stime kg/mt per il box Prelievo Materiali Aggregato (Magazzino)
  const warehouseSummaryRows = useMemo(() => {
    return componentGroups.map((grp) => {
      const mat = materialMap.get(grp.component);
      const typeCfg = mat && globalSettings ? findMaterialTypeConfig(mat.type, globalSettings) : null;
      const req = mat
        ? calculateBOMRequirement(
            jobQta,
            grp.totalMmPerKit > 0
              ? {
                  quantity: 1,
                  lunghezzaTaglioMm: grp.totalMmPerKit,
                  unit: (mat.unitOfMeasure as any) || grp.unit,
                }
              : {
                  quantity: grp.totalPiecesPerKit,
                  unit: (mat.unitOfMeasure as any) || grp.unit,
                },
            mat,
            (typeCfg || { defaultUnit: mat.unitOfMeasure || grp.unit }) as any
          )
        : null;

      return {
        group: grp,
        description: mat?.description || '',
        estimatedKg: req && req.netWeightKg > 0 ? req.netWeightKg : null,
        baseUom: mat?.unitOfMeasure || grp.unit,
      };
    });
  }, [componentGroups, materialMap, globalSettings, jobQta]);

  const printItems = useMemo<PrintTableItem[]>(() => {
    if (groupMode === 'byPosition') {
      return sortedAllRows.map((row) => ({
        kind: 'row',
        row,
        groupComponent: row.component,
        estMm: estimateRowHeightMm(row),
      }));
    }

    const list: PrintTableItem[] = [];
    for (const grp of componentGroups) {
      list.push({
        kind: 'groupHeader',
        group: grp,
        estMm: 8.5,
      });
      for (const row of grp.rows) {
        list.push({
          kind: 'row',
          row,
          groupComponent: grp.component,
          estMm: estimateRowHeightMm(row),
        });
      }
    }
    return list;
  }, [groupMode, componentGroups, sortedAllRows]);

  const phasesList = useMemo(() => {
    return [...(job.phases || [])]
      .filter((p) => p && p.name)
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  }, [job.phases]);

  // Calcolo ingombri stimati Pagina 1 vs Pagina 2+ per paginazione deterministica
  const pages = useMemo(() => {
    const headerPage1Mm = 41;
    const phasesStripMm = phasesList.length > 0 ? 11 : 0;
    const drawingBoxMm = hasDrawingOrNotes ? 33 : 0;
    const warehouseBoxMm = 14 + Math.max(1, warehouseSummaryRows.length) * 6.5;
    const page1ReservedMm = headerPage1Mm + phasesStripMm + drawingBoxMm + warehouseBoxMm + 4;
    const continuationReservedMm = 22;

    return paginateKitItems({
      items: printItems,
      page1ReservedMm,
      continuationReservedMm,
      tableHeaderMm: 8.5,
      lastPageSignatureMm: 16,
      footerBarMm: 7.5,
    });
  }, [printItems, phasesList.length, hasDrawingOrNotes, warehouseSummaryRows.length]);

  const cellBorder = '1px solid #111111';
  const showComponentCol = groupMode === 'byPosition';
  const visibleCols = useMemo(
    () => getVisibleKitPrintColumns(kitInfo.kitPositions),
    [kitInfo.kitPositions]
  );

  // Calcolo percentuali larghezza colonne pulite e bilanciate in base alle sole colonne valorizzate
  const columnWidths = useMemo(() => {
    const { showDrilling, showMarking, showNote } = visibleCols;
    const extrasCount = (showDrilling ? 1 : 0) + (showMarking ? 1 : 0) + (showNote ? 1 : 0);

    if (extrasCount === 0) {
      // Kit compatto "solo materie prime + Q.tà + L. Taglio"
      return showComponentCol
        ? { pos: '14%', comp: '30%', qty: '20%', cut: '26%', drill: '0%', mark: '0%', note: '0%', check: '10%' }
        : { pos: '22%', comp: '0%', qty: '28%', cut: '38%', drill: '0%', mark: '0%', note: '0%', check: '12%' };
    }

    const posW = showComponentCol ? 10 : 11;
    const compW = showComponentCol ? 15 : 0;
    const qtyW = showComponentCol ? 11 : 12;
    const cutW = 12;
    const checkW = 6;
    const remaining = 100 - (posW + compW + qtyW + cutW + checkW);
    const perExtra = Math.floor(remaining / extrasCount);
    const remainder = remaining - perExtra * extrasCount;

    let rem = remainder;
    const alloc = (active: boolean) => {
      if (!active) return '0%';
      const w = perExtra + (rem > 0 ? 1 : 0);
      if (rem > 0) rem--;
      return `${w}%`;
    };

    return {
      pos: `${posW}%`,
      comp: `${compW}%`,
      qty: `${qtyW}%`,
      cut: `${cutW}%`,
      drill: alloc(showDrilling),
      mark: alloc(showMarking),
      note: alloc(showNote),
      check: `${checkW}%`,
    };
  }, [visibleCols, showComponentCol]);

  const totalTableCols =
    4 +
    (showComponentCol ? 1 : 0) +
    (visibleCols.showDrilling ? 1 : 0) +
    (visibleCols.showMarking ? 1 : 0) +
    (visibleCols.showNote ? 1 : 0);

  const renderDualCell = (same?: boolean, sx?: string, dx?: string) => {
    const info = formatKitDualInstruction(same, sx, dx);
    if (info.mode === 'none') {
      return <span style={{ color: '#888' }}>—</span>;
    }
    if (info.mode === 'single') {
      return (
        <div>
          <span style={{ fontWeight: 'bold', fontSize: '7pt' }}>SX=DX: </span>
          <span>{info.single}</span>
        </div>
      );
    }
    return (
      <div style={{ lineHeight: 1.2 }}>
        <div>
          <strong style={{ fontSize: '7pt' }}>SX: </strong>
          {info.sx}
        </div>
        <div>
          <strong style={{ fontSize: '7pt' }}>DX: </strong>
          {info.dx}
        </div>
      </div>
    );
  };

  return (
    <div
      id={omitRootId ? undefined : 'odl-pdf-pages'}
      data-odl-template-root="true"
      data-odl-ready="true"
      data-odl-orientation="portrait"
      style={KIT_ROOT_WRAPPER_STYLE}
    >
      {pages.map((pageItems, pageIdx) => {
        const isFirst = pageIdx === 0;
        const isLast = pageIdx === pages.length - 1;

        return (
          <div
            key={`kit-page-${pageIdx}`}
            className="odl-page"
            data-odl-orientation="portrait"
            style={{
              ...PORTRAIT_PAGE_STYLE,
              pageBreakAfter: isLast ? 'auto' : 'always',
              breakAfter: isLast ? 'auto' : 'page',
            }}
          >
            {/* INTESTAZIONE PAGINA 1 vs CONTINUAZIONE PAGINA 2+ */}
            {isFirst ? (
              <div style={{ flexShrink: 0, marginBottom: '2mm' }}>
                <table
                  style={{
                    width: '100%',
                    borderCollapse: 'collapse',
                    border: '1.5px solid #000',
                    tableLayout: 'fixed',
                  }}
                >
                  <colgroup>
                    <col width="22%" />
                    <col width="59%" />
                    <col width="19%" />
                  </colgroup>
                  <tbody>
                    <tr>
                      <td
                        style={{
                          border: cellBorder,
                          padding: '1.5mm',
                          textAlign: 'center',
                          verticalAlign: 'middle',
                        }}
                      >
                        <img
                          src={logoSrc}
                          alt="Logo"
                          decoding="async"
                          loading="eager"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none';
                          }}
                          style={{ maxHeight: '11mm', maxWidth: '95%', objectFit: 'contain' }}
                        />
                      </td>
                      <td
                        style={{
                          border: cellBorder,
                          backgroundColor: '#111111',
                          color: '#ffffff',
                          textAlign: 'center',
                          verticalAlign: 'middle',
                          padding: '1.5mm 2mm',
                        }}
                      >
                        <div style={{ fontSize: '11.5pt', fontWeight: 'bold', letterSpacing: '0.4px' }}>
                          ODL PRODUZIONE — KIT BARRE FLESSIBILI
                        </div>
                        <div style={{ fontSize: '7.5pt', marginTop: '0.5mm', opacity: 0.9 }}>
                          {groupMode === 'byComponent'
                            ? 'Vista Operatore: Raggruppata per Materiale'
                            : 'Vista Operatore: Ordine Posizioni (1 → N)'}
                        </div>
                      </td>
                      <td
                        rowSpan={3}
                        style={{
                          border: cellBorder,
                          padding: '1mm',
                          textAlign: 'center',
                          verticalAlign: 'middle',
                          backgroundColor: '#ffffff',
                        }}
                      >
                        <div
                          style={{
                            fontSize: '6pt',
                            fontWeight: 'bold',
                            backgroundColor: '#111',
                            color: '#fff',
                            padding: '0.4mm',
                            marginBottom: '1mm',
                          }}
                        >
                          CODICE COMMESSA
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'center' }}>
                          <QRCode value={qrValue} size={66} />
                        </div>
                      </td>
                    </tr>
                    <tr>
                      <td colSpan={2} style={{ padding: 0, border: cellBorder }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                          <tbody>
                            <tr style={{ backgroundColor: '#efefef', fontSize: '6.8pt', fontWeight: 'bold' }}>
                              <td style={{ borderRight: cellBorder, padding: '0.6mm 1.5mm', width: '16%' }}>REPARTO</td>
                              <td style={{ borderRight: cellBorder, padding: '0.6mm 1.5mm', width: '20%' }}>DATA ODL</td>
                              {isUnified ? (
                                <td style={{ borderRight: cellBorder, padding: '0.6mm 1.5mm', width: '40%' }}>
                                  NUMERO ORDINE PF
                                </td>
                              ) : (
                                <>
                                  <td style={{ borderRight: cellBorder, padding: '0.6mm 1.5mm', width: '20%' }}>ORDINE PF</td>
                                  <td style={{ borderRight: cellBorder, padding: '0.6mm 1.5mm', width: '20%' }}>N° ODL</td>
                                </>
                              )}
                              <td style={{ padding: '0.6mm 1.5mm', width: '24%' }}>DATA CONSEGNA</td>
                            </tr>
                            <tr style={{ fontSize: '9.5pt', fontWeight: 'bold' }}>
                              <td style={{ borderRight: cellBorder, borderTop: cellBorder, padding: '1mm 1.5mm' }}>
                                {departmentLabel}
                              </td>
                              <td style={{ borderRight: cellBorder, borderTop: cellBorder, padding: '1mm 1.5mm' }}>
                                {format(effectivePrintDate, 'dd/MM/yyyy')}
                              </td>
                              {isUnified ? (
                                <td
                                  style={{
                                    borderRight: cellBorder,
                                    borderTop: cellBorder,
                                    padding: '1mm 1.5mm',
                                    backgroundColor: '#e8f5e9',
                                  }}
                                >
                                  {job.ordinePF || '---'}
                                </td>
                              ) : (
                                <>
                                  <td
                                    style={{
                                      borderRight: cellBorder,
                                      borderTop: cellBorder,
                                      padding: '1mm 1.5mm',
                                      backgroundColor: '#e8f5e9',
                                    }}
                                  >
                                    {job.ordinePF || '---'}
                                  </td>
                                  <td
                                    style={{
                                      borderRight: cellBorder,
                                      borderTop: cellBorder,
                                      padding: '1mm 1.5mm',
                                      backgroundColor: '#e8f5e9',
                                    }}
                                  >
                                    {displayOdl}
                                  </td>
                                </>
                              )}
                              <td style={{ borderTop: cellBorder, padding: '1mm 1.5mm' }}>
                                {formatDateSafe(job.dataConsegnaFinale)}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </td>
                    </tr>
                    <tr>
                      <td colSpan={2} style={{ padding: 0, border: cellBorder }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                          <tbody>
                            <tr style={{ backgroundColor: '#efefef', fontSize: '6.8pt', fontWeight: 'bold' }}>
                              <td style={{ borderRight: cellBorder, padding: '0.6mm 1.5mm', width: '34%' }}>CLIENTE</td>
                              <td style={{ borderRight: cellBorder, padding: '0.6mm 1.5mm', width: '44%' }}>ARTICOLO KIT</td>
                              <td style={{ padding: '0.6mm 1.5mm', width: '22%', textAlign: 'center' }}>Q.TÀ KIT</td>
                            </tr>
                            <tr style={{ fontSize: '9.5pt', fontWeight: 'bold' }}>
                              <td style={{ borderRight: cellBorder, borderTop: cellBorder, padding: '1mm 1.5mm' }}>
                                {job.cliente || '---'}
                              </td>
                              <td style={{ borderRight: cellBorder, borderTop: cellBorder, padding: '1mm 1.5mm' }}>
                                {job.details || resolvedArticle?.code || '---'}
                              </td>
                              <td
                                style={{
                                  borderTop: cellBorder,
                                  padding: '1mm 1.5mm',
                                  textAlign: 'center',
                                  fontSize: '11pt',
                                  backgroundColor: '#fff8e1',
                                }}
                              >
                                {jobQta} KIT
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : (
              /* Intestazione compatta di continuazione Pagina 2+ */
              <div
                style={{
                  flexShrink: 0,
                  marginBottom: '2mm',
                  border: '1.5px solid #000',
                  padding: '1.5mm 2.5mm',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '3mm',
                  backgroundColor: '#f5f5f5',
                }}
              >
                <div style={{ fontSize: '8.5pt', lineHeight: 1.3 }}>
                  <div style={{ fontWeight: 'bold', fontSize: '9.5pt' }}>
                    ODL KIT BF (CONTINUA) — {isUnified ? `Ordine PF: ${job.ordinePF}` : `PF: ${job.ordinePF} · ODL: ${displayOdl}`}
                  </div>
                  <div>
                    <strong>Articolo:</strong> {job.details || resolvedArticle?.code || '---'} ·{' '}
                    <strong>Cliente:</strong> {job.cliente || '---'} ·{' '}
                    <strong>Q.tà:</strong> {jobQta} KIT ·{' '}
                    <strong>Consegna:</strong> {formatDateSafe(job.dataConsegnaFinale)}
                  </div>
                </div>
                <div style={{ flexShrink: 0, backgroundColor: '#fff', padding: '0.8mm', border: '1px solid #333' }}>
                  <QRCode value={qrValue} size={42} />
                </div>
              </div>
            )}

            {/* FASI CICLO + DISEGNO GENERALE + BOX PRELIEVO AGGREGATO (SOLO PAGINA 1) */}
            {isFirst && (
              <>
                {phasesList.length > 0 && (
                  <div style={{ flexShrink: 0, marginBottom: '2mm' }}>
                    <table
                      style={{
                        width: '100%',
                        borderCollapse: 'collapse',
                        border: cellBorder,
                        fontSize: '7.5pt',
                      }}
                    >
                      <tbody>
                        <tr>
                          <td
                            style={{
                              width: '14%',
                              backgroundColor: '#111',
                              color: '#fff',
                              fontWeight: 'bold',
                              padding: '1mm 1.5mm',
                              borderRight: cellBorder,
                            }}
                          >
                            FASI CICLO
                          </td>
                          {phasesList.map((ph, idx) => (
                            <td
                              key={ph.id || idx}
                              style={{
                                borderRight: idx < phasesList.length - 1 ? cellBorder : 'none',
                                padding: '1mm 1.5mm',
                                textAlign: 'center',
                              }}
                            >
                              <div style={{ fontWeight: 'bold' }}>
                                {idx + 1}. {ph.name}
                              </div>
                              <div style={{ fontSize: '6.5pt', color: '#444', marginTop: '0.3mm' }}>
                                ☐ Op: ________
                              </div>
                            </td>
                          ))}
                        </tr>
                      </tbody>
                    </table>
                  </div>
                )}

                {hasDrawingOrNotes && (
                  <div
                    style={{
                      flexShrink: 0,
                      marginBottom: '2mm',
                      border: cellBorder,
                      padding: '1.5mm 2mm',
                      height: '30mm',
                      maxHeight: '30mm',
                      display: 'flex',
                      gap: '3mm',
                      alignItems: 'center',
                      overflow: 'hidden',
                    }}
                  >
                    {technicalNotes && (
                      <div
                        style={{
                          flex: technicalDrawingUrl ? '0 0 42%' : '1 1 100%',
                          fontSize: '8pt',
                          lineHeight: 1.25,
                          whiteSpace: 'pre-wrap',
                          overflow: 'hidden',
                          alignSelf: 'flex-start',
                        }}
                      >
                        <div style={{ fontSize: '7pt', fontWeight: 'bold', textTransform: 'uppercase', marginBottom: '0.6mm' }}>
                          Note Tecniche KIT
                        </div>
                        {technicalNotes}
                      </div>
                    )}
                    {technicalDrawingUrl && (
                      <div
                        style={{
                          flex: 1,
                          height: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          overflow: 'hidden',
                        }}
                      >
                        <img
                          src={technicalDrawingUrl}
                          alt="Disegno Tecnico KIT"
                          crossOrigin={technicalDrawingUrl.startsWith('data:') ? undefined : 'anonymous'}
                          decoding="async"
                          loading="eager"
                          onError={(e) => {
                            const img = e.currentTarget;
                            if (img.getAttribute('crossorigin')) {
                              img.removeAttribute('crossorigin');
                              img.src = technicalDrawingUrl;
                            } else {
                              img.style.display = 'none';
                            }
                          }}
                          style={{
                            maxWidth: '100%',
                            maxHeight: '100%',
                            objectFit: 'contain',
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Box Prelievo Materiali Aggregato (Magazzino) */}
                <div style={{ flexShrink: 0, marginBottom: '2.5mm' }}>
                  <div
                    style={{
                      backgroundColor: '#222222',
                      color: '#ffffff',
                      fontSize: '8pt',
                      fontWeight: 'bold',
                      padding: '0.9mm 2mm',
                      letterSpacing: '0.3px',
                    }}
                  >
                    PRELIEVO MATERIALI AGGREGATO (MAGAZZINO — TOTALE COMMESSA × {jobQta} KIT)
                  </div>
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      border: cellBorder,
                      fontSize: '7.8pt',
                    }}
                  >
                    <thead>
                      <tr style={{ backgroundColor: '#efefef', fontWeight: 'bold' }}>
                        <th style={{ border: cellBorder, padding: '0.8mm 1.5mm', textAlign: 'left', width: '28%' }}>
                          Materia Prima
                        </th>
                        <th style={{ border: cellBorder, padding: '0.8mm 1.5mm', textAlign: 'left', width: '24%' }}>
                          Posizioni
                        </th>
                        <th style={{ border: cellBorder, padding: '0.8mm 1.5mm', textAlign: 'right', width: '13%' }}>
                          Pezzi Tot.
                        </th>
                        <th style={{ border: cellBorder, padding: '0.8mm 1.5mm', textAlign: 'right', width: '27%' }}>
                          Totale Materiale (Commessa)
                        </th>
                        <th style={{ border: cellBorder, padding: '0.8mm 1.5mm', textAlign: 'center', width: '8%' }}>
                          Prel.
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {warehouseSummaryRows.map(({ group, description, estimatedKg, baseUom }) => (
                        <tr key={group.component}>
                          <td style={{ border: cellBorder, padding: '0.8mm 1.5mm' }}>
                            <strong style={{ fontFamily: 'monospace' }}>{group.component}</strong>
                            {description && (
                              <span style={{ fontSize: '6.8pt', color: '#444', marginLeft: '1.5mm' }}>
                                {description}
                              </span>
                            )}
                          </td>
                          <td style={{ border: cellBorder, padding: '0.8mm 1.5mm' }}>
                            Pos. {group.positionCodes.join(', ')}
                          </td>
                          <td style={{ border: cellBorder, padding: '0.8mm 1.5mm', textAlign: 'right', fontWeight: 'bold' }}>
                            {group.totalPiecesForOrder} pz
                          </td>
                          <td style={{ border: cellBorder, padding: '0.8mm 1.5mm', textAlign: 'right', fontWeight: 'bold' }}>
                            {group.totalMmForOrder > 0 ? (
                              <>
                                {group.totalMmForOrder.toLocaleString('it-IT')} mm ({(group.totalMmForOrder / 1000).toFixed(2)} mt)
                                {estimatedKg !== null ? ` · ${estimatedKg.toFixed(2)} kg` : ''}
                              </>
                            ) : (
                              <>
                                {group.totalPiecesForOrder} {baseUom}
                                {estimatedKg !== null && baseUom !== 'kg' ? ` · ${estimatedKg.toFixed(2)} kg` : ''}
                              </>
                            )}
                          </td>
                          <td style={{ border: cellBorder, padding: '0.8mm 1.5mm', textAlign: 'center', fontSize: '10pt' }}>
                            ☐
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            {/* TABELLA POSIZIONI VERTICALE */}
            <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  border: '1.5px solid #000',
                  fontSize: '7.8pt',
                  tableLayout: 'fixed',
                }}
              >
                <colgroup>
                  <col width={columnWidths.pos} />
                  {showComponentCol && <col width={columnWidths.comp} />}
                  <col width={columnWidths.qty} />
                  <col width={columnWidths.cut} />
                  {visibleCols.showDrilling && <col width={columnWidths.drill} />}
                  {visibleCols.showMarking && <col width={columnWidths.mark} />}
                  {visibleCols.showNote && <col width={columnWidths.note} />}
                  <col width={columnWidths.check} />
                </colgroup>
                <thead>
                  <tr style={{ backgroundColor: '#111111', color: '#ffffff', fontSize: '7.4pt' }}>
                    <th style={{ border: cellBorder, padding: '1mm', textAlign: 'center' }}>Pos. / Fig.</th>
                    {showComponentCol && (
                      <th style={{ border: cellBorder, padding: '1mm', textAlign: 'left' }}>Componente</th>
                    )}
                    <th style={{ border: cellBorder, padding: '1mm', textAlign: 'center' }}>Q.tà Tot.</th>
                    <th style={{ border: cellBorder, padding: '1mm', textAlign: 'right' }}>L. Taglio</th>
                    {visibleCols.showDrilling && (
                      <th style={{ border: cellBorder, padding: '1mm', textAlign: 'left' }}>Foratura</th>
                    )}
                    {visibleCols.showMarking && (
                      <th style={{ border: cellBorder, padding: '1mm', textAlign: 'left' }}>Marcatura</th>
                    )}
                    {visibleCols.showNote && (
                      <th style={{ border: cellBorder, padding: '1mm', textAlign: 'left' }}>Note</th>
                    )}
                    <th style={{ border: cellBorder, padding: '1mm', textAlign: 'center' }}>☐</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((item, idx) => {
                    if (item.kind === 'groupHeader') {
                      const g = item.group;
                      return (
                        <tr
                          key={`grp-${g.component}-${idx}`}
                          style={{
                            backgroundColor: '#e2e8f0',
                            borderTop: '1.5px solid #000',
                            borderBottom: '1.2px solid #000',
                            breakInside: 'avoid',
                          }}
                        >
                          <td
                            colSpan={totalTableCols}
                            style={{
                              padding: '1.1mm 2mm',
                              fontWeight: 'bold',
                              fontSize: '8.2pt',
                              color: '#000',
                            }}
                          >
                            MATERIALE: <span style={{ fontFamily: 'monospace' }}>{g.component}</span>
                            {item.isContinuation ? ' (CONTINUA)' : ''} — Tot.{' '}
                            {g.totalPiecesForOrder} pz
                            {g.totalMmForOrder > 0
                              ? ` / ${g.totalMmForOrder.toLocaleString('it-IT')} mm (${(g.totalMmForOrder / 1000).toFixed(2)} mt)`
                              : ''}{' '}
                            — Pos. {g.positionCodes.join(', ')}
                          </td>
                        </tr>
                      );
                    }

                    const r = item.row;
                    return (
                      <tr
                        key={`row-${r.id}-${idx}`}
                        style={{
                          breakInside: 'avoid',
                          pageBreakInside: 'avoid',
                          backgroundColor: idx % 2 === 1 ? '#fafafa' : '#ffffff',
                        }}
                      >
                        <td
                          style={{
                            border: cellBorder,
                            padding: '1mm',
                            textAlign: 'center',
                            verticalAlign: 'middle',
                          }}
                        >
                          <div style={{ fontWeight: 'bold', fontFamily: 'monospace', fontSize: '9pt' }}>
                            {r.positionCode}
                          </div>
                          {r.figureRef && (
                            <div style={{ fontSize: '6.5pt', color: '#444' }}>{r.figureRef}</div>
                          )}
                        </td>
                        {showComponentCol && (
                          <td
                            style={{
                              border: cellBorder,
                              padding: '1mm',
                              verticalAlign: 'middle',
                              fontFamily: 'monospace',
                              fontWeight: 'bold',
                              fontSize: '7.4pt',
                            }}
                          >
                            <span
                              style={{
                                display: 'inline-block',
                                border: '1px solid #222',
                                padding: '0.3mm 1mm',
                                backgroundColor: '#f1f5f9',
                              }}
                            >
                              {r.component}
                            </span>
                          </td>
                        )}
                        <td
                          style={{
                            border: cellBorder,
                            padding: '1mm',
                            textAlign: 'center',
                            verticalAlign: 'middle',
                          }}
                        >
                          <div style={{ fontWeight: 'bold', fontSize: '8.8pt' }}>
                            {r.totalQtyForOrder} pz
                          </div>
                          {jobQta > 1 && (
                            <div style={{ fontSize: '6.5pt', color: '#444' }}>
                              ({r.quantityPerKit}×{jobQta})
                            </div>
                          )}
                        </td>
                        <td
                          style={{
                            border: cellBorder,
                            padding: '1mm',
                            textAlign: 'right',
                            verticalAlign: 'middle',
                            fontFamily: 'monospace',
                            fontWeight: 'bold',
                            fontSize: '8.5pt',
                          }}
                        >
                          {r.lunghezzaTaglioMm ? `${r.lunghezzaTaglioMm} mm` : '—'}
                        </td>
                        {visibleCols.showDrilling && (
                          <td style={{ border: cellBorder, padding: '1mm', verticalAlign: 'middle', wordBreak: 'break-word' }}>
                            {renderDualCell(r.drillingSame, r.drillingSx, r.drillingDx)}
                          </td>
                        )}
                        {visibleCols.showMarking && (
                          <td style={{ border: cellBorder, padding: '1mm', verticalAlign: 'middle', wordBreak: 'break-word' }}>
                            {renderDualCell(r.markingSame, r.markingSx, r.markingDx)}
                          </td>
                        )}
                        {visibleCols.showNote && (
                          <td style={{ border: cellBorder, padding: '1mm', verticalAlign: 'middle', fontSize: '7.2pt', wordBreak: 'break-word' }}>
                            {r.note || ''}
                          </td>
                        )}
                        <td
                          style={{
                            border: cellBorder,
                            padding: '1mm',
                            textAlign: 'center',
                            verticalAlign: 'middle',
                            fontSize: '11pt',
                          }}
                        >
                          ☐
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* RIQUADRO NOTE / FIRMA OPERATORE SULL'ULTIMA PAGINA */}
            {isLast && (
              <div
                style={{
                  flexShrink: 0,
                  marginTop: '2mm',
                  border: cellBorder,
                  padding: '1.5mm 2mm',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-end',
                  gap: '4mm',
                  height: '13mm',
                  fontSize: '7.5pt',
                }}
              >
                <div style={{ flex: 1 }}>
                  <strong>NOTE / SEGNALAZIONI / MANCANTI:</strong>
                </div>
                <div style={{ width: '58mm', textAlign: 'right' }}>
                  DATA &amp; FIRMA OPERATORE: _____________________
                </div>
              </div>
            )}

            {/* PIÈ DI PAGINA FISSO */}
            <div
              style={{
                flexShrink: 0,
                marginTop: '1.5mm',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '7.5pt',
                borderTop: '1px solid #999',
                paddingTop: '0.8mm',
              }}
            >
              <span>
                <strong>ODL {displayOdl}</strong> · {job.details || resolvedArticle?.code || ''} · KIT ({kitInfo.kitPositions.length} pos.)
              </span>
              <span
                style={{
                  backgroundColor: '#000',
                  color: '#fff',
                  fontWeight: 'bold',
                  padding: '0.4mm 2.5mm',
                  borderRadius: '0.8mm',
                }}
              >
                Pag. {pageIdx + 1} / {pages.length}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default React.memo(KitOdlPrintTemplate);

