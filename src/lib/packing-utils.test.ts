import { describe, it, expect } from 'vitest';
import {
  allocatePackingRowItems,
  assertJobsShippableForPacking,
  formatPackingDateOnly,
  formatPackingDateTime,
  isJobEligibleInPackingList,
  parsePackingCreatedAt,
} from './packing-utils';

describe('packing-utils (FASE 144-B2)', () => {
  it('1) alloca le quantità reali di ciascuna commessa raggruppata (es. 60 + 40, mai media 50 + 50) senza moltiplicare peso o colli', () => {
    const allocated = allocatePackingRowItems({
      jobAllocations: [
        { jobId: 'job-1', quantity: 60 },
        { jobId: 'job-2', quantity: 40 },
        { jobId: 'job-3', quantity: 20 },
      ],
      actualWeightKg: 12.55,
      numberOfPackages: 2,
    });

    expect(allocated).toHaveLength(3);

    // Quantità reali esatte (mai totalQty / 3)
    expect(allocated.map((a) => a.quantity)).toEqual([60, 40, 20]);

    // Somma pesi esattamente uguale a 12.55 kg (zero moltiplicazione 3x = 37.65)
    const weightSum = Number(
      allocated.reduce((acc, item) => acc + item.weight, 0).toFixed(2)
    );
    expect(weightSum).toBe(12.55);
    expect(allocated[0].weight).toBeGreaterThan(allocated[1].weight);
    expect(allocated[1].weight).toBeGreaterThan(allocated[2].weight);

    // Numero colli assegnato una sola volta al gruppo/bolla (somma = 2, zero moltiplicazione 3x = 6)
    const pkgSum = allocated.reduce((acc, item) => acc + item.packages, 0);
    expect(pkgSum).toBe(2);
    expect(allocated[0].packages).toBe(2);
    expect(allocated[1].packages).toBe(0);
    expect(allocated[2].packages).toBe(0);
  });

  it('2) rifiuta creazione packing list se almeno una commessa risulta già SPEDITA o ANNULLATA', () => {
    expect(() =>
      assertJobsShippableForPacking([
        { id: 'j-ok', ordinePF: '100/PF.1', status: 'FINE_PRODUZIONE' },
        { id: 'j-shipped', ordinePF: '101/PF.1', status: 'SPEDITA' },
      ])
    ).toThrow(/già nello stato "SPEDITA"/i);

    expect(() =>
      assertJobsShippableForPacking([
        { id: 'j-cancelled', ordinePF: '102/PF.1', status: 'ANNULLATA' },
      ])
    ).toThrow(/ANNULLATA/i);

    expect(() =>
      assertJobsShippableForPacking([
        { id: 'j-1', ordinePF: '103/PF.1', status: 'QLTY_PACK' },
        { id: 'j-2', ordinePF: '104/PF.1', status: 'FINE_PRODUZIONE' },
      ])
    ).not.toThrow();
  });

  it('3) formatta in modo robusto createdAt da ISO string, Date, Timestamp (.toDate) e plain {_seconds} senza mai produrre Invalid Date', () => {
    const iso = '2026-12-16T14:30:00.000Z';
    const fromIso = parsePackingCreatedAt(iso);
    expect(fromIso).toBeInstanceOf(Date);
    expect(formatPackingDateTime(iso)).not.toContain('Invalid');
    expect(formatPackingDateOnly(iso)).toContain('2026');

    const fakeTimestamp = {
      toDate: () => new Date('2026-12-16T09:15:00.000Z'),
    };
    expect(parsePackingCreatedAt(fakeTimestamp)?.toISOString()).toBe('2026-12-16T09:15:00.000Z');
    expect(formatPackingDateTime(fakeTimestamp)).not.toContain('Invalid');

    const plainUnderscoreSeconds = { _seconds: 1797415200, _nanoseconds: 0 };
    expect(parsePackingCreatedAt(plainUnderscoreSeconds)).toBeInstanceOf(Date);
    expect(formatPackingDateTime(plainUnderscoreSeconds)).not.toContain('Invalid');
    expect(formatPackingDateTime(plainUnderscoreSeconds)).not.toBe('N/D');

    expect(formatPackingDateTime(null)).toBe('N/D');
    expect(formatPackingDateTime('non-valida')).toBe('N/D');
    expect(formatPackingDateOnly(undefined)).toBe('N/D');
  });

  it('4) isJobEligibleInPackingList esclude commesse spedite/chiuse/con PL e accetta stati imballabili', () => {
    expect(isJobEligibleInPackingList({ id: '1', status: 'SPEDITA' })).toBe(false);
    expect(isJobEligibleInPackingList({ id: '2', status: 'CHIUSO' })).toBe(false);
    expect(isJobEligibleInPackingList({ id: '3', status: 'FINE_PRODUZIONE', packingListId: 'PL-1' })).toBe(false);
    expect(isJobEligibleInPackingList({ id: '4', status: 'FINE_PRODUZIONE' })).toBe(true);
    expect(isJobEligibleInPackingList({ id: '5', status: 'QLTY & PACK' })).toBe(true);
    expect(isJobEligibleInPackingList({ id: '6', status: 'IN_PRODUZIONE', macroArea: 'QLTY_PACK' })).toBe(true);
  });
});

