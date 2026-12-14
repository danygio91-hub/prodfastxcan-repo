import { describe, it, expect } from 'vitest';
import {
  computeOdlImageDecodeTimeoutMs,
  computeOdlMountTimeoutMs,
  deduplicateJobIds,
  isOdlBatchContainerReady,
  resolveBulkPrintSelection,
  toggleSelectedJobId,
} from './odl-bulk-print-utils';

interface MockJob {
  id: string;
  ordinePF: string;
}

describe('FASE 140: odl-bulk-print-utils', () => {
  it('deduplica selectedJobIds su toggle ripetuti e simula svuotamento dopo la stampa (zero ri-stampe)', () => {
    let selected: string[] = [];

    selected = toggleSelectedJobId(selected, 'job-a', true);
    selected = toggleSelectedJobId(selected, 'job-a', true); // doppio toggle on -> nessun duplicato
    selected = toggleSelectedJobId(selected, 'job-b', true);
    selected = toggleSelectedJobId(selected, 'job-b', true);
    expect(selected).toEqual(['job-a', 'job-b']);

    selected = toggleSelectedJobId(selected, 'job-a', false);
    expect(selected).toEqual(['job-b']);

    expect(deduplicateJobIds(['job-1', 'job-2', 'job-1', '  ', 'job-2', 'job-3'])).toEqual([
      'job-1',
      'job-2',
      'job-3',
    ]);

    // Dopo executeBulkOdl -> setSelectedJobIds([])
    const afterPrintCleared: string[] = [];
    const secondBatchSelection = toggleSelectedJobId(afterPrintCleared, 'job-c', true);
    const allJobs: MockJob[] = [
      { id: 'job-a', ordinePF: '100/PF' },
      { id: 'job-b', ordinePF: '101/PF' },
      { id: 'job-c', ordinePF: '102/PF' },
    ];
    const resolvedSecondBatch = resolveBulkPrintSelection({
      selectedJobIds: secondBatchSelection,
      visibleSortedJobs: allJobs,
      allJobs,
    });
    expect(resolvedSecondBatch.deduplicatedIds).toEqual(['job-c']);
    expect(resolvedSecondBatch.orderedSelectedJobs.map((j) => j.ordinePF)).toEqual(['102/PF']);
  });

  it('rispetta esattamente l’ordine visibile di sortedAndFilteredJobs, deduplica e calcola hiddenByFilterCount', () => {
    // allJobs ha un ordine grezzo diverso dalla tabella ordinata
    const allJobs: MockJob[] = [
      { id: 'j4', ordinePF: '104/PF' },
      { id: 'j1', ordinePF: '101/PF' },
      { id: 'j3', ordinePF: '103/PF' }, // nascosta dal filtro ricerca/stato corrente
      { id: 'j2', ordinePF: '102/PF' },
    ];

    // Tabella visibile ordinata: j1 -> j2 -> j4 (j3 esclusa dal filtro ricerca)
    const visibleSortedJobs: MockJob[] = [allJobs[1], allJobs[3], allJobs[0]];

    const resolved = resolveBulkPrintSelection({
      selectedJobIds: ['j4', 'j3', 'j1', 'j4', 'j3'],
      visibleSortedJobs,
      allJobs,
    });

    // Prima i visibili nell'ordine della tabella (j1, j4), poi in coda gli eventuali fuori filtro (j3), tutti deduplicati
    expect(resolved.deduplicatedIds).toEqual(['j1', 'j4', 'j3']);
    expect(resolved.orderedSelectedJobs.map((j) => j.ordinePF)).toEqual([
      '101/PF',
      '104/PF',
      '103/PF',
    ]);
    expect(resolved.visibleSelectedCount).toBe(2);
    expect(resolved.hiddenByFilterCount).toBe(1);
  });

  it('calcola timeout proporzionati per batch piccolo (1 ODL) e batch grande (20 ODL / 25 immagini)', () => {
    // Batch piccolo: 1 ODL, 1 immagine
    expect(computeOdlMountTimeoutMs(1)).toBe(4000);
    expect(computeOdlImageDecodeTimeoutMs(1)).toBe(2000);

    // Batch grande: 20 ODL -> 8000ms mount; 25 immagini -> 7500ms decode; 60 immagini -> cap 12000ms
    expect(computeOdlMountTimeoutMs(20)).toBe(8000);
    expect(computeOdlImageDecodeTimeoutMs(25)).toBe(7500);
    expect(computeOdlImageDecodeTimeoutMs(60)).toBe(12000);
  });

  it('condizione di pronto expectedTemplateCount: 1 ODL da 2 pagine su batch di 2 ODL NON fa scattare pronto finché il 2° template non è ready', () => {
    // ODL #1 è già pronto e ha generato 2 pagine (.odl-page = 2), ma ODL #2 è ancora false
    expect(
      isOdlBatchContainerReady({
        expectedTemplateCount: 2,
        totalTemplateRootCount: 2,
        readyTemplateRootCount: 1,
        pendingMeasureCount: 1,
        livePageCount: 2,
      })
    ).toBe(false);

    // ODL #2 non ancora montato nel DOM (totalTemplateRootCount = 1), ma livePageCount è già 2 -> NON pronto
    expect(
      isOdlBatchContainerReady({
        expectedTemplateCount: 2,
        totalTemplateRootCount: 1,
        readyTemplateRootCount: 1,
        pendingMeasureCount: 0,
        livePageCount: 2,
      })
    ).toBe(false);

    // Entrambi i template sono montati e data-odl-ready="true" con pendingMeasureCount = 0 -> PRONTO
    expect(
      isOdlBatchContainerReady({
        expectedTemplateCount: 2,
        totalTemplateRootCount: 2,
        readyTemplateRootCount: 2,
        pendingMeasureCount: 0,
        livePageCount: 3,
      })
    ).toBe(true);
  });
});

