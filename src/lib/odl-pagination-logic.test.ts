import { describe, it, expect } from 'vitest';
import {
  paginateOdlSectionsByHeight,
  estimateInitialOdlPaginationInput,
  computeMeasuredHeightMm,
  DEFAULT_CONTINUATION_HEADER_MM,
} from './odl-pagination-logic';
import {
  DEFAULT_ODL_CONFIG,
  resolveOdlLegacyCategorySplitThreshold,
  resolveOdlSectionPageBreakMode,
  type ODLConfig,
} from './odl-config';

describe('odl-pagination-logic (FASE 107-QUINQUIES & FASE 115-BIS Step A)', () => {
  it('mantiene Treccia + Tubi + Guaina su 1 pagina con Footer quando entrano comodamente nello spazio utile (modalità packable)', () => {
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 86, // capacità Pagina 1 = 195.5 - 86 = 109.5 mm
      subsequentHeaderMm: 13.5,
      footerMm: 22.5,
      sections: [
        { sectionType: 'treccia', categoryName: 'Componenti Treccia/Corda', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9] },
        { sectionType: 'tubi', categoryName: 'Componenti Tubi', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9] },
        { sectionType: 'guaina', categoryName: 'Componenti Guaina', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9] },
      ],
    });

    // 3 * 23 = 69 mm + 22.5 footer = 91.5 mm <= 109.5 mm -> tutto su Pagina 1
    expect(pages).toHaveLength(1);
    expect(pages[0].chunks).toHaveLength(3);
    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia', 'tubi', 'guaina']);
    expect(pages[0].chunks.every((c) => c.isContinuation === false)).toBe(true);
    expect(pages[0].hasFooter).toBe(true);
    expect(pages[0].stationMode).toBe('packable');
  });

  it('caso reale 793/PF.2: sposta GUAINA intera a Pagina 2 se GUAINA + Footer sfora anche di 3 mm su Pagina 1', () => {
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 95.5, // capacità Pagina 1 = 195.5 - 95.5 = 100.0 mm
      subsequentHeaderMm: 13.5, // capacità Pagina 2 = 182.0 mm
      footerMm: 24,
      sections: [
        { sectionType: 'treccia', categoryName: 'Componenti Treccia/Corda', sectionHeaderMm: 6.8, tableHeaderMm: 8.2, rowHeightsMm: [11] }, // 26 mm
        { sectionType: 'tubi', categoryName: 'Componenti Tubi', sectionHeaderMm: 6.8, tableHeaderMm: 8.2, rowHeightsMm: [11] }, // 26 mm (cumulato 52 mm)
        { sectionType: 'guaina', categoryName: 'Componenti Guaina', sectionHeaderMm: 6.8, tableHeaderMm: 8.2, rowHeightsMm: [12] }, // 27 mm -> +24 footer = 103 mm (> 100 mm di 3 mm!)
      ],
    });

    expect(pages).toHaveLength(2);
    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia', 'tubi']);
    expect(pages[0].hasFooter).toBe(false);
    expect(pages[1].chunks).toEqual([
      {
        sectionType: 'guaina',
        categoryName: 'Componenti Guaina',
        isContinuation: false,
        rowIndices: [0],
      },
    ]);
    expect(pages[1].hasFooter).toBe(true);
  });

  it('anti-footer-orfano: se le 3 sezioni entrano ma il Footer da solo sforerebbe, sposta GUAINA insieme al Footer su Pagina 2', () => {
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 100.5, // capacità Pagina 1 = 95.0 mm
      subsequentHeaderMm: 13.5,
      footerMm: 24,
      sections: [
        { sectionType: 'treccia', categoryName: 'Componenti Treccia/Corda', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [11] }, // 25 mm
        { sectionType: 'tubi', categoryName: 'Componenti Tubi', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [11] }, // 25 mm
        { sectionType: 'guaina', categoryName: 'Componenti Guaina', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [11] }, // 25 mm -> 75 <= 95, ma 75+24 = 99 > 95!
      ],
    });

    expect(pages).toHaveLength(2);
    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia', 'tubi']);
    expect(pages[0].hasFooter).toBe(false);
    expect(pages[1].chunks.map((c) => c.sectionType)).toEqual(['guaina']);
    expect(pages[1].chunks[0].rowIndices).toEqual([0]);
    expect(pages[1].hasFooter).toBe(true);
  });

  it('sezione gigante (> 1 pagina intera): splitta al confine esatto della riga <tr> con isContinuation, pageMetaFooterMm e senza Footer orfano', () => {
    // usable = 195.5; pageMetaFooterMm = 5
    // Capacità Pagina 1 = 195.5 - 95.5 - 5 = 95 mm; overhead = 15 mm -> 8 righe da 10 mm (= 95 mm)
    // Capacità Pagina 2 = 195.5 - 20.5 - 5 = 170 mm; overhead = 15 mm; footer = 25 mm ->
    // 15 righe su Pagina 2 = 165 mm <= 170 mm (ma 165 + 25 footer = 190 > 170)
    // Anti-footer-orfano deve trattenere 1 riga (14 righe su Pagina 2 con hasFooter=false, riga 22 + Footer su Pagina 3)
    const twentyThreeRows = Array.from({ length: 23 }, () => 10);
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 95.5,
      subsequentHeaderMm: 20.5,
      footerMm: 25,
      pageMetaFooterMm: 5,
      sections: [
        {
          sectionType: 'treccia',
          categoryName: 'Componenti Treccia/Corda',
          sectionHeaderMm: 7,
          tableHeaderMm: 8,
          rowHeightsMm: twentyThreeRows,
          pageBreakMode: 'packable',
        },
      ],
    });

    expect(pages).toHaveLength(3);
    expect(pages[0].chunks[0].isContinuation).toBe(false);
    expect(pages[0].chunks[0].rowIndices).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(pages[0].hasFooter).toBe(false);

    expect(pages[1].chunks[0].isContinuation).toBe(true);
    expect(pages[1].chunks[0].rowIndices).toHaveLength(14);
    expect(pages[1].chunks[0].rowIndices[0]).toBe(8);
    expect(pages[1].chunks[0].rowIndices[13]).toBe(21);
    expect(pages[1].hasFooter).toBe(false);

    expect(pages[2].chunks[0].isContinuation).toBe(true);
    expect(pages[2].chunks[0].rowIndices).toEqual([22]);
    expect(pages[2].hasFooter).toBe(true);
  });

  it('rispetta splitByCategoryThreshold solo quando attivata esplicitamente (useLegacyCategorySplitThreshold)', () => {
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 85, // cap 110.5
      subsequentHeaderMm: 13.5, // cap 182
      footerMm: 22,
      splitByCategoryThreshold: 2, // 4 righe > soglia 2 -> separa per categoria
      sections: [
        { sectionType: 'treccia', categoryName: 'Componenti Treccia/Corda', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9, 9] },
        { sectionType: 'tubi', categoryName: 'Componenti Tubi', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9] },
        { sectionType: 'guaina', categoryName: 'Componenti Guaina', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9] },
      ],
    });

    expect(pages).toHaveLength(3);
    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia']);
    expect(pages[1].chunks.map((c) => c.sectionType)).toEqual(['tubi']);
    expect(pages[2].chunks.map((c) => c.sectionType)).toEqual(['guaina']);
  });

  it('FASE 115-BIS caso 1010/PF: 1 riga TRECCIA + 2 righe TUBI aggregabili restano su 1 pagina unica anche con vecchio splitByCategoryThreshold: 2', () => {
    const legacySavedConfig: ODLConfig = {
      ...DEFAULT_ODL_CONFIG,
      layout: {
        ...DEFAULT_ODL_CONFIG.layout,
        splitByCategoryThreshold: 2,
        useLegacyCategorySplitThreshold: false,
      },
    };

    expect(resolveOdlLegacyCategorySplitThreshold(legacySavedConfig)).toBeUndefined();
    expect(resolveOdlSectionPageBreakMode(legacySavedConfig, 'treccia')).toBe('packable');
    expect(resolveOdlSectionPageBreakMode(legacySavedConfig, 'tubi')).toBe('packable');
    expect(resolveOdlSectionPageBreakMode(legacySavedConfig, 'guaina')).toBe('dedicated_page');

    const initialInput = estimateInitialOdlPaginationInput(legacySavedConfig, [
      { sectionType: 'treccia', categoryName: 'Componenti Treccia/Corda', items: [{ note: '' }], hasNotes: false },
      { sectionType: 'tubi', categoryName: 'Componenti Tubi', items: [{ note: '' }, { note: '' }], hasNotes: false },
    ]);

    expect(initialInput.splitByCategoryThreshold).toBeUndefined();

    const pages = paginateOdlSectionsByHeight(initialInput);

    expect(pages).toHaveLength(1);
    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia', 'tubi']);
    expect(pages[0].chunks[0].rowIndices).toEqual([0]);
    expect(pages[0].chunks[1].rowIndices).toEqual([0, 1]);
    expect(pages[0].hasFooter).toBe(true);
    expect(pages[0].stationMode).toBe('packable');
  });

  it('FASE 115-BIS stazione separata: TRECCIA + TUBI + GUAINA (dedicated_page) genera 2 pagine con Footer su entrambe le stazioni', () => {
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 86,
      subsequentHeaderMm: 20,
      footerMm: 23,
      pageMetaFooterMm: 5.5,
      repeatFooterOnDedicatedPages: true,
      sections: [
        { sectionType: 'treccia', categoryName: 'Componenti Treccia/Corda', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9], pageBreakMode: 'packable' },
        { sectionType: 'tubi', categoryName: 'Componenti Tubi', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9, 9], pageBreakMode: 'packable' },
        { sectionType: 'guaina', categoryName: 'Componenti Guaina', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9], pageBreakMode: 'dedicated_page' },
      ],
    });

    expect(pages).toHaveLength(2);

    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia', 'tubi']);
    expect(pages[0].hasFooter).toBe(true);
    expect(pages[0].stationMode).toBe('packable');

    expect(pages[1].chunks.map((c) => c.sectionType)).toEqual(['guaina']);
    expect(pages[1].chunks[0].isContinuation).toBe(false);
    expect(pages[1].chunks[0].rowIndices).toEqual([0]);
    expect(pages[1].hasFooter).toBe(true);
    expect(pages[1].stationMode).toBe('dedicated_page');

    // Se repeatFooterOnDedicatedPages === false, solo l'ultima stazione ha il Footer
    const pagesSingleFooter = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 86,
      subsequentHeaderMm: 20,
      footerMm: 23,
      pageMetaFooterMm: 5.5,
      repeatFooterOnDedicatedPages: false,
      sections: [
        { sectionType: 'treccia', categoryName: 'Componenti Treccia/Corda', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9], pageBreakMode: 'packable' },
        { sectionType: 'tubi', categoryName: 'Componenti Tubi', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9, 9], pageBreakMode: 'packable' },
        { sectionType: 'guaina', categoryName: 'Componenti Guaina', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9], pageBreakMode: 'dedicated_page' },
      ],
    });

    expect(pagesSingleFooter).toHaveLength(2);
    expect(pagesSingleFooter[0].hasFooter).toBe(false);
    expect(pagesSingleFooter[1].hasFooter).toBe(true);
  });

  it('FASE 115-BIS sola GUAINA (dedicated_page): resta su Pagina 1 di 1 senza generare alcuna pagina vuota', () => {
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 86,
      subsequentHeaderMm: 20,
      footerMm: 23,
      pageMetaFooterMm: 5.5,
      sections: [
        { sectionType: 'guaina', categoryName: 'Componenti Guaina', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [9, 9], pageBreakMode: 'dedicated_page' },
      ],
    });

    expect(pages).toHaveLength(1);
    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['guaina']);
    expect(pages[0].chunks[0].rowIndices).toEqual([0, 1]);
    expect(pages[0].hasFooter).toBe(true);
    expect(pages[0].stationMode).toBe('dedicated_page');
  });

  it('FASE 115-BIS overflow packable + stazione separata: TRECCIA + TUBI troppo alti + GUAINA genera 3 pagine', () => {
    // Pagina 1 cap = 195.5 - 90 - 5 = 100.5 mm
    // TRECCIA = 14 + 4*12 = 62 mm (entra)
    // TUBI = 14 + 3*12 = 50 mm -> 62 + 50 = 112 mm > 100.5 mm -> TUBI va a Pag. 2 con hasFooter=true
    // GUAINA (dedicated_page) -> Pag. 3 isolata con hasFooter=true
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 90,
      subsequentHeaderMm: 20,
      footerMm: 23,
      pageMetaFooterMm: 5,
      repeatFooterOnDedicatedPages: true,
      sections: [
        { sectionType: 'treccia', categoryName: 'Componenti Treccia/Corda', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [12, 12, 12, 12], pageBreakMode: 'packable' },
        { sectionType: 'tubi', categoryName: 'Componenti Tubi', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [12, 12, 12], pageBreakMode: 'packable' },
        { sectionType: 'guaina', categoryName: 'Componenti Guaina', sectionHeaderMm: 6.5, tableHeaderMm: 7.5, rowHeightsMm: [12, 12], pageBreakMode: 'dedicated_page' },
      ],
    });

    expect(pages).toHaveLength(3);

    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia']);
    expect(pages[0].hasFooter).toBe(false);
    expect(pages[0].stationMode).toBe('packable');

    expect(pages[1].chunks.map((c) => c.sectionType)).toEqual(['tubi']);
    expect(pages[1].hasFooter).toBe(true);
    expect(pages[1].stationMode).toBe('packable');

    expect(pages[2].chunks.map((c) => c.sectionType)).toEqual(['guaina']);
    expect(pages[2].hasFooter).toBe(true);
    expect(pages[2].stationMode).toBe('dedicated_page');
  });

  it('FASE 118 caso PROVA.14: box disegno + note + 1 riga TRECCIA + 1 riga TUBI + 1 riga GUAINA -> esattamente 2 pagine (Pag.1 TRECCIA+TUBI+Footer, Pag.2 GUAINA+Footer)', () => {
    // Box disegno + note attivi (~63mm) + intestazione Pagina 1 (~45mm) = 108mm
    // Capacità utile Pagina 1 = (197 - 1.5) - 108 - 5.7 = 81.8mm
    // TRECCIA (1 riga reale, senza doppio conteggio header) = 6.5 + 8.0 + 9.5 = 24.0mm
    // TUBI (1 riga reale, senza doppio conteggio header) = 6.5 + 8.0 + 9.5 = 24.0mm
    // Footer = 23.0mm -> Totale 24 + 24 + 23 = 71.0mm <= 81.8mm -> entra comodamente su Pagina 1!
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 108,
      subsequentHeaderMm: DEFAULT_CONTINUATION_HEADER_MM,
      footerMm: 23,
      pageMetaFooterMm: 5.7,
      repeatFooterOnDedicatedPages: true,
      sections: [
        {
          sectionType: 'treccia',
          categoryName: 'Componenti Treccia/Corda',
          sectionHeaderMm: 6.5,
          tableHeaderMm: 8.0,
          rowHeightsMm: [9.5],
          pageBreakMode: 'packable',
        },
        {
          sectionType: 'tubi',
          categoryName: 'Componenti Tubi',
          sectionHeaderMm: 6.5,
          tableHeaderMm: 8.0,
          rowHeightsMm: [9.5],
          pageBreakMode: 'packable',
        },
        {
          sectionType: 'guaina',
          categoryName: 'Componenti Guaina',
          sectionHeaderMm: 6.5,
          tableHeaderMm: 8.0,
          rowHeightsMm: [9.5],
          pageBreakMode: 'dedicated_page',
        },
      ],
    });

    expect(pages).toHaveLength(2);

    // Pagina 1: TRECCIA + TUBI aggregati con Footer firma
    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia', 'tubi']);
    expect(pages[0].chunks[0].isContinuation).toBe(false);
    expect(pages[0].chunks[0].rowIndices).toEqual([0]);
    expect(pages[0].chunks[1].isContinuation).toBe(false);
    expect(pages[0].chunks[1].rowIndices).toEqual([0]);
    expect(pages[0].hasFooter).toBe(true);
    expect(pages[0].stationMode).toBe('packable');

    // Pagina 2: GUAINA dedicata su foglio separato con proprio Footer firma
    expect(pages[1].chunks.map((c) => c.sectionType)).toEqual(['guaina']);
    expect(pages[1].chunks[0].isContinuation).toBe(false);
    expect(pages[1].chunks[0].rowIndices).toEqual([0]);
    expect(pages[1].hasFooter).toBe(true);
    expect(pages[1].stationMode).toBe('dedicated_page');
  });

  it('FASE 118 caso overflow: 1 riga TRECCIA + 10 righe TUBI + GUAINA con header continuazione QR 25mm -> TUBI intera a Pag. 2 e GUAINA a Pag. 3', () => {
    // Pagina 1 cap = 195.5 - 108 - 5.7 = 81.8mm -> TRECCIA (24mm) entra; TUBI (14.5 + 10*9.5 = 109.5mm) + 23mm footer non entra -> TUBI intera a Pag. 2
    // Pagina 2 cap con QR ingrandito (DEFAULT_CONTINUATION_HEADER_MM = 30.5mm) = 195.5 - 30.5 - 5.7 = 159.3mm
    // TUBI (109.5mm) + Footer (23mm) = 132.5mm <= 159.3mm -> tutta su Pagina 2 con hasFooter=true
    // GUAINA (dedicated_page) -> Pagina 3 con hasFooter=true
    const tenTubiRows = Array.from({ length: 10 }, () => 9.5);
    const pages = paginateOdlSectionsByHeight({
      usablePageHeightMm: 197,
      safetyMarginMm: 1.5,
      page1HeaderPlusDetailsMm: 108,
      subsequentHeaderMm: DEFAULT_CONTINUATION_HEADER_MM,
      footerMm: 23,
      pageMetaFooterMm: 5.7,
      repeatFooterOnDedicatedPages: true,
      sections: [
        {
          sectionType: 'treccia',
          categoryName: 'Componenti Treccia/Corda',
          sectionHeaderMm: 6.5,
          tableHeaderMm: 8.0,
          rowHeightsMm: [9.5],
          pageBreakMode: 'packable',
        },
        {
          sectionType: 'tubi',
          categoryName: 'Componenti Tubi',
          sectionHeaderMm: 6.5,
          tableHeaderMm: 8.0,
          rowHeightsMm: tenTubiRows,
          pageBreakMode: 'packable',
        },
        {
          sectionType: 'guaina',
          categoryName: 'Componenti Guaina',
          sectionHeaderMm: 6.5,
          tableHeaderMm: 8.0,
          rowHeightsMm: [9.5],
          pageBreakMode: 'dedicated_page',
        },
      ],
    });

    expect(DEFAULT_CONTINUATION_HEADER_MM).toBeGreaterThanOrEqual(29);
    expect(pages).toHaveLength(3);

    expect(pages[0].chunks.map((c) => c.sectionType)).toEqual(['treccia']);
    expect(pages[0].chunks[0].rowIndices).toEqual([0]);
    expect(pages[0].hasFooter).toBe(false);
    expect(pages[0].stationMode).toBe('packable');

    expect(pages[1].chunks.map((c) => c.sectionType)).toEqual(['tubi']);
    expect(pages[1].chunks[0].isContinuation).toBe(false);
    expect(pages[1].chunks[0].rowIndices).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(pages[1].hasFooter).toBe(true);
    expect(pages[1].stationMode).toBe('packable');

    expect(pages[2].chunks.map((c) => c.sectionType)).toEqual(['guaina']);
    expect(pages[2].chunks[0].isContinuation).toBe(false);
    expect(pages[2].chunks[0].rowIndices).toEqual([0]);
    expect(pages[2].hasFooter).toBe(true);
    expect(pages[2].stationMode).toBe('dedicated_page');
  });

  it('FASE 118 computeMeasuredHeightMm restituisce valori identici tra #odl-pdf-pages (1:1) e ODLPreviewModal (scalato/animato)', () => {
    const pxPerMm = 96 / 25.4;
    const rulerUnscaledPx = 197 * pxPerMm;
    const targetHeightMm = 24.3;
    const elUnscaledPx = targetHeightMm * pxPerMm;

    // 1. Contenitore stampa #odl-pdf-pages (scala 1.0)
    const printMm = computeMeasuredHeightMm({
      elRectHeight: elUnscaledPx,
      elOffsetHeight: Math.round(elUnscaledPx),
      rulerRectHeight: rulerUnscaledPx,
      rulerOffsetHeight: Math.round(rulerUnscaledPx),
      usablePageHeightMm: 197,
      fallbackMm: 10,
    });

    // 2. Anteprima ODLPreviewModal (transform: scale(0.75))
    const previewScaledMm = computeMeasuredHeightMm({
      elRectHeight: elUnscaledPx * 0.75,
      elOffsetHeight: Math.round(elUnscaledPx),
      rulerRectHeight: rulerUnscaledPx * 0.75,
      rulerOffsetHeight: Math.round(rulerUnscaledPx),
      usablePageHeightMm: 197,
      fallbackMm: 10,
    });

    // 3. Animazione di apertura Dialog con rect temporaneamente a 0 -> fallback pulito su offsetHeight
    const zeroRectMm = computeMeasuredHeightMm({
      elRectHeight: 0,
      elOffsetHeight: Math.round(elUnscaledPx),
      rulerRectHeight: 0,
      rulerOffsetHeight: Math.round(rulerUnscaledPx),
      usablePageHeightMm: 197,
      fallbackMm: 10,
    });

    // 4. Distorsione asimmetrica (rect sporco vs offsetHeight pulito) -> prevale offsetHeight
    const distortedRectMm = computeMeasuredHeightMm({
      elRectHeight: elUnscaledPx * 1.4,
      elOffsetHeight: Math.round(elUnscaledPx),
      rulerRectHeight: rulerUnscaledPx * 0.75,
      rulerOffsetHeight: Math.round(rulerUnscaledPx),
      usablePageHeightMm: 197,
      fallbackMm: 10,
    });

    expect(printMm).toBeCloseTo(targetHeightMm, 2);
    expect(previewScaledMm).toBeCloseTo(printMm, 2);
    expect(zeroRectMm).toBeCloseTo(targetHeightMm, 0);
    expect(distortedRectMm).toBeCloseTo(targetHeightMm, 0);
  });
});
