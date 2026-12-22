import { describe, expect, it } from 'vitest';
import type { KitPosition } from '@/types';
import { calculateBOMRequirement } from './inventory-utils';
import {
  aggregateKitPositionsToBom,
  formatKitDualInstruction,
  getKitPositionExtrasSummary,
  getNextKitPositionCode,
  getVisibleKitPrintColumns,
  groupKitPositionsByComponent,
  hasKitPositionExtras,
  parseKitPositionsFromPaste,
  resolveJobKitInfo,
  sortKitPositions,
} from './kit-article-utils';

const crossedKitPositions: KitPosition[] = [
  {
    id: 'p1',
    positionCode: '1',
    figureRef: 'Fig. 1',
    component: '32X1X2R',
    unit: 'mt',
    quantityPerKit: 2,
    lunghezzaTaglioMm: 800,
    drillingSame: true,
    drillingSx: '2x Ø8,5',
    markingSame: true,
    markingSx: 'L1',
  },
  {
    id: 'p2',
    positionCode: '2',
    figureRef: 'Fig. 2',
    component: '32X1X5R',
    unit: 'mt',
    quantityPerKit: 1,
    lunghezzaTaglioMm: 1200,
    drillingSame: false,
    drillingSx: '2x Ø10,5',
    drillingDx: '1x Ø12,5',
    markingSame: true,
    markingSx: 'N',
  },
  {
    id: 'p4',
    positionCode: '4',
    figureRef: 'Fig. 4',
    component: '32x1x2r ',
    unit: 'mt',
    quantityPerKit: 3,
    lunghezzaTaglioMm: 1000,
  },
  {
    id: 'p5',
    positionCode: '5',
    figureRef: 'Fig. 5',
    component: '32X1X2R',
    unit: 'mt',
    quantityPerKit: 5,
    lunghezzaTaglioMm: 760,
  },
  {
    id: 'p10',
    positionCode: '10',
    figureRef: 'Fig. 10',
    component: '32X1X5R',
    unit: 'mt',
    quantityPerKit: 2,
    lunghezzaTaglioMm: 500,
  },
];

describe('kit-article-utils (FASE 154)', () => {
  it('aggrega posizioni incrociate in esattamente 1 riga BOM per materia prima con somme mm/mt/pz esatte e parità con calculateBOMRequirement', () => {
    const rawMap = new Map([
      ['32X1X2R', { unitOfMeasure: 'mt' as const, requiresCutLength: true }],
      ['32X1X5R', { unitOfMeasure: 'kg' as const, requiresCutLength: true }],
    ]);

    const bom = aggregateKitPositionsToBom(crossedKitPositions, rawMap);
    expect(bom).toHaveLength(2);

    // 32X1X2R: Pos. 1 (2×800=1600) + Pos. 4 (3×1000=3000) + Pos. 5 (5×760=3800) = 8400 mm, 10 pz
    const row2R = bom.find((r) => r.component === '32X1X2R')!;
    expect(row2R).toBeDefined();
    expect(row2R.unit).toBe('mt');
    expect(row2R.quantity).toBe(1);
    expect(row2R.lunghezzaTaglioMm).toBe(8400);
    expect(row2R.note).toBe('KIT: 3 pos. (1, 4, 5) — 10 pz tot.');

    // 32X1X5R: Pos. 2 (1×1200=1200) + Pos. 10 (2×500=1000) = 2200 mm, 3 pz
    const row5R = bom.find((r) => r.component === '32X1X5R')!;
    expect(row5R).toBeDefined();
    expect(row5R.unit).toBe('kg');
    expect(row5R.quantity).toBe(1);
    expect(row5R.lunghezzaTaglioMm).toBe(2200);
    expect(row5R.note).toBe('KIT: 2 pos. (2, 10) — 3 pz tot.');

    // Verifica parità aritmetica esatta con calculateBOMRequirement (su 3 KIT, rapportoKgMt = 0.72)
    const jobQta = 3;
    const mat5R = { unitOfMeasure: 'kg' as const, rapportoKgMt: 0.72, conversionFactor: null };
    const cfg5R = { defaultUnit: 'kg', requiresCutLength: true, hasConversion: true, conversionType: 'kg/mt' as const };

    const aggReq = calculateBOMRequirement(jobQta, row5R, mat5R, cfg5R);
    const sumIndividualKg = crossedKitPositions
      .filter((p) => p.component === '32X1X5R')
      .reduce((sum, p) => {
        const single = calculateBOMRequirement(
          jobQta,
          { quantity: p.quantityPerKit, lunghezzaTaglioMm: p.lunghezzaTaglioMm, unit: 'kg' },
          mat5R,
          cfg5R
        );
        return sum + single.netInBaseUnits;
      }, 0);

    expect(aggReq.netMeters).toBeCloseTo(6.6, 4); // 2.2 m × 3 KIT
    expect(aggReq.netInBaseUnits).toBeCloseTo(sumIndividualKg, 4);
    expect(aggReq.netInBaseUnits).toBeCloseTo(6.6 * 0.72, 4);
  });

  it('aggrega materiali a pezzo (unit: n senza lunghezza taglio) e scarto ponderato coerente con calculateBOMRequirement', () => {
    const piecePositions: KitPosition[] = [
      { id: 'n1', positionCode: '1', component: 'BULL-M8', unit: 'n', quantityPerKit: 4 },
      { id: 'n2', positionCode: '3', component: 'BULL-M8', unit: 'n', quantityPerKit: 6 },
      {
        id: 'b1',
        positionCode: '2',
        component: 'TRECCIA-50',
        unit: 'kg',
        quantityPerKit: 1,
        lunghezzaTaglioMm: 1000,
        scrapPercentage: 10,
      },
      {
        id: 'b2',
        positionCode: '4',
        component: 'TRECCIA-50',
        unit: 'kg',
        quantityPerKit: 1,
        lunghezzaTaglioMm: 3000,
        scrapPercentage: 2,
      },
    ];

    const rawMap = new Map([
      ['BULL-M8', { unitOfMeasure: 'n' as const, requiresCutLength: false }],
      ['TRECCIA-50', { unitOfMeasure: 'kg' as const, requiresCutLength: true }],
    ]);

    const bom = aggregateKitPositionsToBom(piecePositions, rawMap);
    const bull = bom.find((b) => b.component === 'BULL-M8')!;
    expect(bull.unit).toBe('n');
    expect(bull.quantity).toBe(10);
    expect(bull.lunghezzaTaglioMm).toBeUndefined();

    const bullReq = calculateBOMRequirement(
      4,
      bull,
      { unitOfMeasure: 'n', conversionFactor: 0.05, rapportoKgMt: null },
      { defaultUnit: 'n', requiresCutLength: false, hasConversion: true, conversionType: 'kg/unit' }
    );
    expect(bullReq.totalInBaseUnits).toBe(40);
    expect(bullReq.netWeightKg).toBeCloseTo(2.0, 4);

    // Scarto ponderato: (1000*10 + 3000*2) / 4000 = 4%
    const treccia = bom.find((b) => b.component === 'TRECCIA-50')!;
    expect(treccia.lunghezzaTaglioMm).toBe(4000);
    expect(treccia.scrapPercentage).toBe(4);
    const trecciaReq = calculateBOMRequirement(
      1,
      treccia,
      { unitOfMeasure: 'kg', rapportoKgMt: 0.5, conversionFactor: null },
      { defaultUnit: 'kg', requiresCutLength: true, hasConversion: true, conversionType: 'kg/mt', enableScrap: true }
    );
    // Individual gross: (1m*1.10 + 3m*1.02) = 4.16m -> 2.08 kg
    expect(trecciaReq.totalMeters).toBeCloseTo(4.16, 4);
    expect(trecciaReq.totalInBaseUnits).toBeCloseTo(2.08, 4);
  });

  it('groupKitPositionsByComponent raggruppa con kitOrderQuantity = 3 e ordinamento naturale "1", "2", "10"', () => {
    const unordered = [
      crossedKitPositions[4], // Pos 10
      crossedKitPositions[3], // Pos 5
      crossedKitPositions[1], // Pos 2
      crossedKitPositions[2], // Pos 4
      crossedKitPositions[0], // Pos 1
    ];

    expect(sortKitPositions(unordered).map((p) => p.positionCode)).toEqual(['1', '2', '4', '5', '10']);

    const groups = groupKitPositionsByComponent(unordered, 3);
    expect(groups).toHaveLength(2);

    const g2R = groups.find((g) => g.component === '32X1X2R')!;
    expect(g2R.positionCodes).toEqual(['1', '4', '5']);
    expect(g2R.totalPiecesPerKit).toBe(10);
    expect(g2R.totalPiecesForOrder).toBe(30);
    expect(g2R.totalMmPerKit).toBe(8400);
    expect(g2R.totalMmForOrder).toBe(25200);
    expect(g2R.rows[0].totalQtyForOrder).toBe(6); // Pos 1: 2 × 3

    const g5R = groups.find((g) => g.component === '32X1X5R')!;
    expect(g5R.positionCodes).toEqual(['2', '10']);
    expect(g5R.totalPiecesForOrder).toBe(9);
    expect(g5R.totalMmForOrder).toBe(6600);
  });

  it('formatKitDualInstruction gestisce none, single (SX=DX) e split (SX/DX diverse)', () => {
    expect(formatKitDualInstruction(true, '', '')).toEqual({ mode: 'none' });
    expect(formatKitDualInstruction(false, '  ', '')).toEqual({ mode: 'none' });

    expect(formatKitDualInstruction(true, '2x Ø10,5', 'IGNORATO')).toEqual({
      mode: 'single',
      single: '2x Ø10,5',
    });

    expect(formatKitDualInstruction(false, '2x Ø10,5', '2x Ø10,5')).toEqual({
      mode: 'single',
      single: '2x Ø10,5',
    });

    expect(formatKitDualInstruction(false, '2x Ø10,5', '1x Ø12,5')).toEqual({
      mode: 'split',
      sx: '2x Ø10,5',
      dx: '1x Ø12,5',
    });
  });

  it('parseKitPositionsFromPaste gestisce TAB, punto e virgola, righe vuote/intestazione e componente default', () => {
    const tsv = [
      'Pos\tComponente\tQ.tà\tL.Taglio\tForatura\tMarcatura\tNote',
      '',
      '1\t32X1X2R\t2\t800\t2x Ø8,5\tL1\tPiega 90°',
      '2\t32X1X5R\t1\t1200\tSX: Ø10 / DX: Ø12\tN\t',
    ].join('\n');

    const resTsv = parseKitPositionsFromPaste(tsv);
    expect(resTsv).toHaveLength(2);
    expect(resTsv[0]).toMatchObject({
      positionCode: '1',
      component: '32X1X2R',
      quantityPerKit: 2,
      lunghezzaTaglioMm: 800,
      drillingSame: true,
      drillingSx: '2x Ø8,5',
      markingSame: true,
      markingSx: 'L1',
      note: 'Piega 90°',
    });
    expect(resTsv[1]).toMatchObject({
      positionCode: '2',
      component: '32X1X5R',
      drillingSame: false,
      drillingSx: 'Ø10',
      drillingDx: 'Ø12',
    });

    // Formato punto e virgola con fallback componente default (colonna componente omessa/vuota)
    const semi = [
      '1;;3;650;Ø8;L1;Test',
      '2;4;900;Ø10;L2;',
    ].join('\n');
    const resSemi = parseKitPositionsFromPaste(semi, '32x1x2r');
    expect(resSemi).toHaveLength(2);
    expect(resSemi[0].component).toBe('32X1X2R');
    expect(resSemi[0].quantityPerKit).toBe(3);
    expect(resSemi[0].lunghezzaTaglioMm).toBe(650);
    expect(resSemi[1].component).toBe('32X1X2R');
    expect(resSemi[1].quantityPerKit).toBe(4);
    expect(resSemi[1].lunghezzaTaglioMm).toBe(900);
  });

  it('resolveJobKitInfo dà priorità allo snapshot su job e usa fallback su article', () => {
    const snap = resolveJobKitInfo(
      { isKit: true, kitPositions: [crossedKitPositions[1], crossedKitPositions[0]] },
      { isKit: false, kitPositions: [] }
    );
    expect(snap.isKit).toBe(true);
    expect(snap.kitPositions.map((p) => p.positionCode)).toEqual(['1', '2']);

    const fallback = resolveJobKitInfo(
      { isKit: undefined },
      { isKit: true, kitPositions: [crossedKitPositions[0]] }
    );
    expect(fallback.isKit).toBe(true);
    expect(fallback.kitPositions).toHaveLength(1);

    expect(resolveJobKitInfo({}, {}).isKit).toBe(false);
  });

  it('FASE 154-B: getNextKitPositionCode calcola max + 1 anche su blocchi incrociati (["1", "4", "2"] -> "5")', () => {
    expect(
      getNextKitPositionCode([
        { positionCode: '1' },
        { positionCode: '4' },
        { positionCode: '2' },
      ])
    ).toBe('5');
    expect(getNextKitPositionCode([])).toBe('1');
    expect(getNextKitPositionCode([{ positionCode: 'A1' }, { positionCode: '10' }])).toBe('11');
  });

  it('FASE 154-B: hasKitPositionExtras e getKitPositionExtrasSummary rilevano dettagli opzionali', () => {
    const barePos: KitPosition = {
      id: 'bare',
      positionCode: '1',
      component: '32X1X2R',
      unit: 'mt',
      quantityPerKit: 2,
      lunghezzaTaglioMm: 800,
    };
    expect(hasKitPositionExtras(barePos)).toBe(false);
    expect(getKitPositionExtrasSummary(barePos).tags).toEqual([]);

    const richPos: KitPosition = {
      ...barePos,
      figureRef: 'Fig. 1',
      drillingSame: true,
      drillingSx: '2x Ø8,5',
      note: 'Piega 90°',
    };
    expect(hasKitPositionExtras(richPos)).toBe(true);
    expect(getKitPositionExtrasSummary(richPos)).toMatchObject({
      hasAny: true,
      hasFigure: true,
      hasDrilling: true,
      hasMarking: false,
      hasNote: true,
      hasDrawing: false,
      tags: ['Fig.', 'For.', 'Nota'],
    });
  });

  it('FASE 154-B: getVisibleKitPrintColumns nasconde colonne vuote per kit solo materie prime e le mostra per kit completo', () => {
    const bareKit: KitPosition[] = [
      { id: '1', positionCode: '1', component: '32X1X2R', unit: 'mt', quantityPerKit: 2, lunghezzaTaglioMm: 800 },
      { id: '2', positionCode: '2', component: '32X1X5R', unit: 'mt', quantityPerKit: 1, lunghezzaTaglioMm: 1200 },
    ];
    expect(getVisibleKitPrintColumns(bareKit)).toEqual({
      showDrilling: false,
      showMarking: false,
      showNote: false,
    });

    expect(getVisibleKitPrintColumns(crossedKitPositions)).toEqual({
      showDrilling: true,
      showMarking: true,
      showNote: false,
    });

    expect(
      getVisibleKitPrintColumns([
        ...crossedKitPositions,
        { ...bareKit[0], id: 'n', note: 'Piega a 90°' },
      ])
    ).toEqual({
      showDrilling: true,
      showMarking: true,
      showNote: true,
    });
  });
});

