import { describe, it, expect } from 'vitest';
import type { EvaluatedSessionLotItem, AggregatedMaterialLot } from './inventory-ledger-logic';
import {
  buildCodeSummaryRows,
  buildInventoryCampaignWorkbook,
  buildInventoryExportFileName,
  buildInventorySnapshotWorkbook,
  type InventoryExportRecordLike,
} from './inventory-excel-export';
import { buildMaterialLotKey, normalizeInventorySession } from './inventory-session-utils';

function makeEvaluatedLot(
  overrides: Partial<EvaluatedSessionLotItem<any>> = {}
): EvaluatedSessionLotItem<any> {
  return {
    materialId: 'mat-1',
    materialCode: 'CU-100',
    materialDescription: 'Cavo Rame 10mm',
    materialType: 'CAVO',
    uom: 'kg',
    lotto: 'L-01',
    normLotto: 'L-01',
    initialUnits: 60,
    theoreticalUnits: 60,
    theoreticalWeightKg: 60,
    tareWeight: 0,
    latestDate: '2026-11-10T08:00:00.000Z',
    lotLoadDate: '2026-11-10T08:00:00.000Z',
    lotLoadYear: 2026,
    isExhausted: false,
    batchCount: 1,
    scanStatus: 'SCANNED_APPROVED',
    lotTemporalStatus: 'PRE_EXISTING',
    latestRecord: null,
    ...overrides,
  };
}

describe('inventory-excel-export (FASE 132-BIS)', () => {
  it('1) Aggrega correttamente Riepilogo per Codice multi-lotto (somma teorica, lotti battuti, delta netto) con valori numerici veri', () => {
    const lot1 = makeEvaluatedLot({
      lotto: 'L-01',
      normLotto: 'L-01',
      theoreticalUnits: 60,
      scanStatus: 'SCANNED_APPROVED',
    });
    const lot2 = makeEvaluatedLot({
      lotto: 'L-02',
      normLotto: 'L-02',
      theoreticalUnits: 40,
      scanStatus: 'SCANNED_PENDING',
    });
    const lot3Ghost = makeEvaluatedLot({
      lotto: 'L-03',
      normLotto: 'L-03',
      theoreticalUnits: 25,
      scanStatus: 'UNSCANNED',
    });
    const otherCodeLot = makeEvaluatedLot({
      materialId: 'mat-2',
      materialCode: 'GU-200',
      materialDescription: 'Guaina Termo',
      materialType: 'GUAINA',
      uom: 'mt',
      lotto: 'G-10',
      normLotto: 'G-10',
      theoreticalUnits: 200,
      theoreticalWeightKg: 0,
      scanStatus: 'UNSCANNED',
    });

    const records: InventoryExportRecordLike[] = [
      {
        id: 'rec-1',
        materialId: 'mat-1',
        materialCode: 'CU-100',
        materialDescription: 'Cavo Rame 10mm',
        materialType: 'CAVO',
        lotto: 'L-01',
        uom: 'kg',
        status: 'approved',
        countedUnits: 65,
        liveTheoreticalUnits: 60,
        deltaApplied: 5,
        recordedAt: '2026-12-08T10:00:00.000Z',
      },
      {
        id: 'rec-2',
        materialId: 'mat-1',
        materialCode: 'CU-100',
        materialDescription: 'Cavo Rame 10mm',
        materialType: 'CAVO',
        lotto: 'L-02',
        uom: 'kg',
        status: 'pending',
        countedUnits: 30,
        liveTheoreticalUnits: 40,
        liveDeltaUnits: -10,
        recordedAt: '2026-12-08T11:00:00.000Z',
      },
      {
        id: 'rec-rejected',
        materialId: 'mat-2',
        materialCode: 'GU-200',
        lotto: 'G-10',
        uom: 'mt',
        status: 'rejected',
        countedUnits: 999,
        liveDeltaUnits: 799,
        recordedAt: '2026-12-08T12:00:00.000Z',
      },
    ];

    const lastInventoryByLot = {
      [buildMaterialLotKey('GU-200', 'G-10')]: {
        date: '2026-07-15T10:00:00.000Z',
        sessionName: 'Inv. Luglio 2026',
        quantity: 220,
        uom: 'mt',
      },
    };

    const summary = buildCodeSummaryRows({
      allLots: [lot1, lot2, lot3Ghost, otherCodeLot],
      records,
      lastInventoryByLot,
    });

    expect(summary).toHaveLength(2);
    const cu = summary.find((r) => r.codice === 'CU-100')!;
    expect(cu.numLottiAttivi).toBe(3);
    expect(cu.giacenzaTeoricaTotale).toBe(125); // 60 + 40 + 25
    expect(cu.numLottiBattuti).toBe(2); // L-01 + L-02
    expect(cu.totaleRilevato).toBe(95); // 65 + 30
    expect(cu.deltaNetto).toBe(-5); // +5 - 10
    expect(cu.ultimoInventario).toBe('Mai inventariato');

    expect(typeof cu.numLottiAttivi).toBe('number');
    expect(typeof cu.giacenzaTeoricaTotale).toBe('number');
    expect(typeof cu.numLottiBattuti).toBe('number');
    expect(typeof cu.totaleRilevato).toBe('number');
    expect(typeof cu.deltaNetto).toBe('number');

    const gu = summary.find((r) => r.codice === 'GU-200')!;
    expect(gu.numLottiBattuti).toBe(0); // record rejected escluso
    expect(gu.deltaNetto).toBe(0);
    expect(gu.ultimoInventario).toBe('15/07/2026 · Inv. Luglio 2026');
  });

  it('2) Genera workbook Campagna con esattamente 5 fogli, Ultimo Inventario sui fantasmi, celle numeriche vere e filename sanitizzato', async () => {
    const exportedAt = new Date(2026, 11, 9, 15, 30, 0, 0);
    const fileName = buildInventoryExportFileName({
      mode: 'campaign',
      campaignName: 'Inventario Dicembre / 2026: Rame*',
      exportedAt,
    });
    expect(fileName).toBe('Inventario_Inventario_Dicembre_2026_Rame_2026-12-09_1530.xlsx');
    expect(fileName).not.toMatch(/[/:*?"<>| ]/);

    const session = normalizeInventorySession({
      id: 'sess-dec',
      name: 'Inventario Dicembre / 2026',
      year: 2026,
      status: 'CLOSED',
      scope: 'FULL',
      openedAt: '2026-12-01T08:00:00.000Z',
      countingClosedAt: '2026-12-08T17:00:00.000Z',
      closedAt: '2026-12-09T15:00:00.000Z',
      notes: 'Chiusura annuale',
    });

    const scannedLot = makeEvaluatedLot({
      lotto: 'L-01',
      normLotto: 'L-01',
      theoreticalUnits: 60,
      scanStatus: 'SCANNED_APPROVED',
    });
    const ghostWithHistory = makeEvaluatedLot({
      materialId: 'mat-2',
      materialCode: 'GU-200',
      materialDescription: 'Guaina Termo',
      materialType: 'GUAINA',
      uom: 'mt',
      lotto: 'G-10',
      normLotto: 'G-10',
      theoreticalUnits: 200,
      scanStatus: 'UNSCANNED',
    });
    const ghostNeverScanned = makeEvaluatedLot({
      materialId: 'mat-3',
      materialCode: 'IN-300',
      materialDescription: 'Inserto Ottone',
      materialType: 'INSERTI',
      uom: 'n',
      lotto: 'I-99',
      normLotto: 'I-99',
      theoreticalUnits: 500,
      scanStatus: 'UNSCANNED',
    });

    const records: InventoryExportRecordLike[] = [
      {
        id: 'rec-1',
        materialId: 'mat-1',
        materialCode: 'CU-100',
        materialDescription: 'Cavo Rame 10mm',
        lotto: 'L-01',
        uom: 'kg',
        status: 'approved',
        operatorName: 'Paola',
        recordedAt: '2026-12-05T10:00:00.000Z',
        grossWeight: 67,
        tareWeight: 2,
        netWeight: 65,
        countedUnits: 65,
        liveTheoreticalUnits: 60,
        deltaApplied: 5,
      },
    ];

    const lastInventoryByLot = {
      [buildMaterialLotKey('GU-200', 'G-10')]: {
        date: '2026-06-20T10:00:00.000Z',
        sessionName: 'Inv. Giugno 2026',
        quantity: 200,
        uom: 'mt',
      },
    };

    const wb = buildInventoryCampaignWorkbook({
      session,
      records,
      allActiveLots: [scannedLot, ghostWithHistory, ghostNeverScanned],
      unscannedLots: [ghostWithHistory, ghostNeverScanned],
      lastInventoryByLot,
      exportedAt,
    });

    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Riepilogo',
      'Rilevazioni Operatori',
      'Riepilogo per Codice',
      'Non Battuti (Fantasmi)',
      'Fotografia Lotti SSoT',
    ]);

    // Verifica numeri veri su Rilevazioni Operatori
    const wsRec = wb.getWorksheet('Rilevazioni Operatori')!;
    const recRow2 = wsRec.getRow(2);
    expect(typeof recRow2.getCell('giacenzaTeorica').value).toBe('number');
    expect(typeof recRow2.getCell('qtaRilevata').value).toBe('number');
    expect(typeof recRow2.getCell('delta').value).toBe('number');
    expect(recRow2.getCell('delta').value).toBe(5);

    // Verifica Ultimo Inventario su Non Battuti (Fantasmi)
    const wsGhosts = wb.getWorksheet('Non Battuti (Fantasmi)')!;
    expect(wsGhosts.getRow(2).getCell('codice').value).toBe('GU-200');
    expect(wsGhosts.getRow(2).getCell('ultimoInventario').value).toBe('20/06/2026 · Inv. Giugno 2026');
    expect(typeof wsGhosts.getRow(2).getCell('giacenzaTeorica').value).toBe('number');
    expect(wsGhosts.getRow(3).getCell('codice').value).toBe('IN-300');
    expect(wsGhosts.getRow(3).getCell('ultimoInventario').value).toBe('Mai inventariato');

    const buf = await wb.xlsx.writeBuffer();
    expect(buf.byteLength).toBeGreaterThan(1000);
  });

  it('3) Genera workbook Snapshot A Riposo con 3 fogli e numeri veri per backup giacenze', async () => {
    const exportedAt = new Date(2026, 11, 9, 16, 5, 0, 0);
    const snapName = buildInventoryExportFileName({
      mode: 'snapshot',
      exportedAt,
    });
    expect(snapName).toBe('Fotografia_Magazzino_SSoT_2026-12-09_1605.xlsx');

    const baseLots: AggregatedMaterialLot[] = [
      makeEvaluatedLot({
        lotto: 'L-01',
        normLotto: 'L-01',
        theoreticalUnits: 120.5,
      }),
    ];

    const wb = buildInventorySnapshotWorkbook({
      baseLots,
      lastInventoryByLot: {},
      exportedAt,
    });

    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Riepilogo Snapshot',
      'Riepilogo per Codice',
      'Fotografia Lotti SSoT',
    ]);

    const wsSnapLots = wb.getWorksheet('Fotografia Lotti SSoT')!;
    const lotCellVal = wsSnapLots.getRow(2).getCell('giacenzaAttuale').value;
    expect(typeof lotCellVal).toBe('number');
    expect(lotCellVal).toBe(120.5);

    const buf = await wb.xlsx.writeBuffer();
    expect(buf.byteLength).toBeGreaterThan(800);
  });
});

