import ExcelJS from 'exceljs';
import { format } from 'date-fns';
import { it } from 'date-fns/locale';
import type { WorkloadSimulationResult } from './workload-simulator-utils';

function formatShortDateIt(isoDate?: string | null): string {
  if (!isoDate) return '-';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  return isoDate;
}

function styleHeaderAndFitColumns(
  ws: ExcelJS.Worksheet,
  headerRowIdx: number,
  options?: { autoFilterLastCol?: string }
): void {
  const headerRow = ws.getRow(headerRowIdx);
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
    ws.autoFilter = `A${headerRowIdx}:${options.autoFilterLastCol}${headerRowIdx}`;
  }

  ws.views = [{ state: 'frozen', ySplit: headerRowIdx }];

  ws.columns.forEach((col) => {
    if (!col) return;
    let maxLen = typeof col.width === 'number' ? col.width : 14;
    if (col.eachCell) {
      col.eachCell({ includeEmpty: false }, (cell) => {
        const val = cell.value === null || cell.value === undefined ? '' : String(cell.value);
        maxLen = Math.max(maxLen, Math.min(48, val.length + 3));
      });
    }
    col.width = maxLen;
  });
}

export function buildWorkloadReportFileName(
  startDate: string,
  endDate: string
): string {
  const safeStart = String(startDate || '').replace(/[^0-9-]/g, '') || 'start';
  const safeEnd = String(endDate || '').replace(/[^0-9-]/g, '') || 'end';
  return `Report_Carichi_${safeStart}_${safeEnd}.xlsx`;
}

/**
 * Genera il Workbook Excel completo del Report & Simulatore Carichi con 3 fogli ordinati:
 * 1. Riepilogo & Simulazione
 * 2. Spaccato Settimanale
 * 3. Commesse nel Carico
 */
export function buildWorkloadReportWorkbook(
  result: WorkloadSimulationResult,
  exportedAt: Date = new Date()
): ExcelJS.Workbook {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ProdFast Xcan';
  workbook.created = exportedAt;

  // --- 1. RIEPILOGO & SIMULAZIONE ---
  const wsSummary = workbook.addWorksheet('Riepilogo & Simulazione');
  wsSummary.columns = [
    { header: 'Reparto / Voce', key: 'label', width: 32 },
    { header: 'Capacità Reale (h)', key: 'realCapacity', width: 18 },
    { header: '± Addetti', key: 'deltaOperators', width: 12 },
    { header: '± Ore Extra', key: 'extraHours', width: 14 },
    { header: 'Capacità Simulata (h)', key: 'simulatedCapacity', width: 20 },
    { header: 'Arretrato (h)', key: 'overdueHours', width: 15 },
    { header: 'Carico Periodo (h)', key: 'inRangeHours', width: 18 },
    { header: 'Carico Totale (h)', key: 'totalLoadHours', width: 18 },
    { header: 'Bilancio Simulato (h)', key: 'balanceSimulated', width: 20 },
    { header: 'Sat. %', key: 'saturationPct', width: 12 },
    { header: 'Gg/Uomo Mancanti', key: 'extraManDaysNeeded', width: 18 },
    { header: 'Addetti Extra Stimati', key: 'extraOperatorsNeeded', width: 20 },
    { header: 'Commesse Senza Tempo', key: 'missingTimeCount', width: 22 },
  ];

  const holidaysText =
    result.excludedHolidays.length > 0
      ? result.excludedHolidays
          .map(
            (h) =>
              `${formatShortDateIt(h.date)} (${h.label} - ${
                h.source === 'COMPANY' ? 'Aziendale' : 'Nazionale'
              })`
          )
          .join('; ')
      : 'Nessuna festività o chiusura esclusa';

  wsSummary.addRow({
    label: 'Periodo Analisi',
    realCapacity: `${formatShortDateIt(result.startDate)} → ${formatShortDateIt(result.endDate)}`,
  });
  wsSummary.addRow({
    label: 'Giorni Lavorativi Effettivi',
    realCapacity: result.workingDaysCount,
  });
  wsSummary.addRow({
    label: 'Festività / Chiusure Escluse',
    realCapacity: result.excludedHolidays.length,
    deltaOperators: holidaysText,
  });
  wsSummary.addRow({
    label: 'Filtri Applicati',
    realCapacity: `Arretrato: ${result.includeOverdue ? 'Sì' : 'No'} | Modalità: ${
      result.hoursMode === 'RESIDUAL' ? 'Ore Residue' : 'Ore Totali'
    } | Includi MAG: ${result.includeMag ? 'Sì' : 'No'} | Ore/gg: ${
      result.hoursPerDayPerOperator
    }`,
  });
  wsSummary.addRow({
    label: 'Data/Ora Export',
    realCapacity: format(exportedAt, 'dd/MM/yyyy HH:mm', { locale: it }),
  });
  wsSummary.addRow({});

  const tableHeaderRowIdx = wsSummary.rowCount + 1;
  wsSummary.addRow({
    label: 'Reparto',
    realCapacity: 'Capacità Reale (h)',
    deltaOperators: '± Addetti',
    extraHours: '± Ore Extra',
    simulatedCapacity: 'Capacità Simulata (h)',
    overdueHours: 'Arretrato (h)',
    inRangeHours: 'Carico Periodo (h)',
    totalLoadHours: 'Carico Totale (h)',
    balanceSimulated: 'Bilancio Simulato (h)',
    saturationPct: 'Sat. %',
    extraManDaysNeeded: 'Gg/Uomo Mancanti',
    extraOperatorsNeeded: 'Addetti Extra Stimati',
    missingTimeCount: 'Commesse Senza Tempo',
  });

  for (const deptRow of result.departments) {
    wsSummary.addRow({
      label: deptRow.dept,
      realCapacity: deptRow.realCapacity,
      deltaOperators: deptRow.deltaOperators,
      extraHours: deptRow.extraHours,
      simulatedCapacity: deptRow.simulatedCapacity,
      overdueHours: deptRow.overdueHours,
      inRangeHours: deptRow.inRangeHours,
      totalLoadHours: deptRow.totalLoadHours,
      balanceSimulated: deptRow.balanceSimulated,
      saturationPct:
        deptRow.saturationSimulatedPct !== null ? deptRow.saturationSimulatedPct : 0,
      extraManDaysNeeded: deptRow.extraManDaysNeeded,
      extraOperatorsNeeded: deptRow.extraOperatorsNeeded,
      missingTimeCount: deptRow.missingTimeCount,
    });
  }

  // Totale Produzione (sempre separato da MAG)
  const prodSub = result.productionSubtotal;
  const prodRow = wsSummary.addRow({
    label: prodSub.label,
    realCapacity: prodSub.realCapacity,
    deltaOperators: result.departments
      .filter((d) => d.dept !== 'MAG')
      .reduce((s, d) => s + d.deltaOperators, 0),
    extraHours: result.departments
      .filter((d) => d.dept !== 'MAG')
      .reduce((s, d) => s + d.extraHours, 0),
    simulatedCapacity: prodSub.simulatedCapacity,
    overdueHours: prodSub.overdueHours,
    inRangeHours: prodSub.inRangeHours,
    totalLoadHours: prodSub.totalLoadHours,
    balanceSimulated: prodSub.balanceSimulated,
    saturationPct:
      prodSub.saturationSimulatedPct !== null ? prodSub.saturationSimulatedPct : 0,
    extraManDaysNeeded: prodSub.extraManDaysNeeded,
    extraOperatorsNeeded: prodSub.extraOperatorsNeeded,
    missingTimeCount: prodSub.missingTimeCount,
  });
  prodRow.font = { bold: true };

  if (result.includeMag && result.totalWithMag) {
    const totMag = result.totalWithMag;
    const totRow = wsSummary.addRow({
      label: totMag.label,
      realCapacity: totMag.realCapacity,
      deltaOperators: result.departments.reduce((s, d) => s + d.deltaOperators, 0),
      extraHours: result.departments.reduce((s, d) => s + d.extraHours, 0),
      simulatedCapacity: totMag.simulatedCapacity,
      overdueHours: totMag.overdueHours,
      inRangeHours: totMag.inRangeHours,
      totalLoadHours: totMag.totalLoadHours,
      balanceSimulated: totMag.balanceSimulated,
      saturationPct:
        totMag.saturationSimulatedPct !== null ? totMag.saturationSimulatedPct : 0,
      extraManDaysNeeded: totMag.extraManDaysNeeded,
      extraOperatorsNeeded: totMag.extraOperatorsNeeded,
      missingTimeCount: totMag.missingTimeCount,
    });
    totRow.font = { bold: true };
  }

  if (result.excludedHolidays.length > 0) {
    wsSummary.addRow({});
    const holTitleRow = wsSummary.addRow({
      label: 'Dettaglio Festività & Chiusure Escluse',
      realCapacity: 'Motivo',
      deltaOperators: 'Origine',
    });
    holTitleRow.font = { bold: true };
    for (const h of result.excludedHolidays) {
      wsSummary.addRow({
        label: formatShortDateIt(h.date),
        realCapacity: h.isSimulated ? `${h.label} [Simulazione What-If]` : h.label,
        deltaOperators: h.isSimulated
          ? 'Chiusura Ipotetica [Simulazione What-If]'
          : h.source === 'COMPANY'
            ? 'Chiusura Aziendale'
            : 'Festività Nazionale',
      });
    }
  }

  // Elimina la riga header automatica iniziale della sheet riepilogo per mettere lo stile pulito su tableHeaderRowIdx
  styleHeaderAndFitColumns(wsSummary, tableHeaderRowIdx);

  // --- 2. SPACCATO SETTIMANALE ---
  const wsWeekly = workbook.addWorksheet('Spaccato Settimanale');
  wsWeekly.columns = [
    { header: 'Settimana ISO', key: 'weekKey', width: 16 },
    { header: 'Anno', key: 'weekYear', width: 10 },
    { header: 'Sett.', key: 'isoWeek', width: 8 },
    { header: 'Reparto', key: 'dept', width: 12 },
    { header: 'Giorni Lav. Effettivi', key: 'workingDaysCount', width: 20 },
    { header: 'Festività / Chiusure Escluse', key: 'holidaysText', width: 34 },
    { header: 'Capacità Reale (h)', key: 'realCapacity', width: 18 },
    { header: 'Capacità Simulata (h)', key: 'simulatedCapacity', width: 20 },
    { header: 'Arretrato (h)', key: 'overdueHours', width: 14 },
    { header: 'Carico Periodo (h)', key: 'inRangeHours', width: 18 },
    { header: 'Carico Totale (h)', key: 'totalLoadHours', width: 18 },
    { header: 'Bilancio Simulato (h)', key: 'balanceSimulated', width: 20 },
  ];

  for (const wk of result.weeklyBreakdown) {
    wsWeekly.addRow({
      weekKey: wk.weekKey,
      weekYear: wk.weekYear,
      isoWeek: wk.isoWeek,
      dept: wk.dept,
      workingDaysCount: wk.workingDaysCount,
      holidaysText:
        wk.excludedHolidaysLabels.length > 0
          ? wk.excludedHolidaysLabels.join(', ')
          : '-',
      realCapacity: wk.realCapacity,
      simulatedCapacity: wk.simulatedCapacity,
      overdueHours: wk.overdueHours,
      inRangeHours: wk.inRangeHours,
      totalLoadHours: wk.totalLoadHours,
      balanceSimulated: wk.balanceSimulated,
    });
  }
  styleHeaderAndFitColumns(wsWeekly, 1, { autoFilterLastCol: 'L' });

  // --- 3. COMMESSE NEL CARICO ---
  const wsJobs = workbook.addWorksheet('Commesse nel Carico');
  wsJobs.columns = [
    { header: 'Reparto', key: 'dept', width: 12 },
    { header: 'Area MAG', key: 'magArea', width: 16 },
    { header: 'Ordine PF', key: 'ordinePF', width: 18 },
    { header: 'ODL', key: 'odlNumber', width: 14 },
    { header: 'Cliente', key: 'cliente', width: 26 },
    { header: 'Articolo', key: 'articleCode', width: 24 },
    { header: 'Q.tà', key: 'qta', width: 12 },
    { header: 'Data Target', key: 'targetDate', width: 14 },
    { header: 'Arretrato', key: 'isOverdue', width: 12 },
    { header: 'Stato', key: 'statusLabel', width: 18 },
    { header: 'Ore Calcolate', key: 'hours', width: 16 },
    { header: 'Senza Tempo', key: 'hasMissingTime', width: 14 },
  ];

  for (const jobItem of result.includedJobs) {
    wsJobs.addRow({
      dept: jobItem.dept,
      magArea:
        jobItem.magArea === 'PREPARAZIONE'
          ? 'Preparazione'
          : jobItem.magArea === 'QLTY_PACK'
            ? 'Finitura & Imballo'
            : '-',
      ordinePF: jobItem.ordinePF,
      odlNumber: jobItem.odlNumber || '-',
      cliente: jobItem.cliente,
      articleCode: jobItem.articleCode,
      qta: jobItem.qta,
      targetDate: formatShortDateIt(jobItem.targetDate),
      isOverdue: jobItem.isOverdue ? 'Sì' : 'No',
      statusLabel: jobItem.statusLabel,
      hours: jobItem.hours,
      hasMissingTime: jobItem.hasMissingTime ? 'Sì' : 'No',
    });
  }
  styleHeaderAndFitColumns(wsJobs, 1, { autoFilterLastCol: 'L' });

  return workbook;
}

export async function exportWorkloadReportToExcel(
  result: WorkloadSimulationResult,
  exportedAt: Date = new Date()
): Promise<{ fileName: string; buffer: ArrayBuffer }> {
  const fileName = buildWorkloadReportFileName(result.startDate, result.endDate);
  const workbook = buildWorkloadReportWorkbook(result, exportedAt);
  const rawBuffer = await workbook.xlsx.writeBuffer();
  const arrayBuffer =
    rawBuffer instanceof ArrayBuffer
      ? rawBuffer
      : new Uint8Array(rawBuffer as any).buffer;

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([arrayBuffer], {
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

  return { fileName, buffer: arrayBuffer };
}

