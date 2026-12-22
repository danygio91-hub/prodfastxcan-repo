import { describe, it, expect } from 'vitest';
import {
  normalizeInventoryMaterialType,
  parseInventorySearchTerms,
  matchesInventorySearch,
  buildDuplicateScanCountMap,
  buildInventoryPairKey,
  filterTab1ActiveLots,
  filterTab2Records,
  filterTab3UnscannedLots,
  buildMaterialTypeOptionsWithCounts,
} from './inventory-register-filters';

describe('inventory-register-filters (FASE 149)', () => {
  describe('normalizeInventoryMaterialType', () => {
    it('normalizza varianti legacy e standard in badge compatti (Bobina/BOB -> BOB, Barra/BAR -> BAR, Tubi -> TUB, ecc.)', () => {
      expect(normalizeInventoryMaterialType('Bobina').code).toBe('BOB');
      expect(normalizeInventoryMaterialType('BOB').code).toBe('BOB');
      expect(normalizeInventoryMaterialType('Barra').code).toBe('BAR');
      expect(normalizeInventoryMaterialType('BARRA').code).toBe('BAR');
      expect(normalizeInventoryMaterialType('Tubi').code).toBe('TUB');
      expect(normalizeInventoryMaterialType('TUBI').code).toBe('TUB');
      expect(normalizeInventoryMaterialType('Guaina').code).toBe('GUA');
      expect(normalizeInventoryMaterialType('Lamina').code).toBe('LAM');
      expect(normalizeInventoryMaterialType('Semilavorato').code).toBe('SEM');
      expect(normalizeInventoryMaterialType('').code).toBe('ALTRO');
      expect(normalizeInventoryMaterialType(undefined).code).toBe('ALTRO');
    });
  });

  describe('parseInventorySearchTerms & matchesInventorySearch', () => {
    it('supporta ricerca singolo codice, lotto, operatore, tolleranza punteggiatura e multi-codice in logica OR', () => {
      expect(parseInventorySearchTerms('32X1X5R, 24X1X3SN')).toEqual(['32X1X5R', '24X1X3SN']);
      expect(parseInventorySearchTerms('32X1X5R 24X1X3SN')).toEqual(['32X1X5R', '24X1X3SN']);

      const rowA = {
        materialCode: '32X1X5R',
        lotto: 'F0013-26',
        materialDescription: 'BARRA RAME 32X1X5',
        operatorName: 'Claudio',
      };
      const rowB = {
        materialCode: '24X1X3SN',
        lotto: 'F0099-26',
        materialDescription: 'BARRA STAGNATA',
        operatorName: 'Florian',
      };
      const rowC = {
        materialCode: '100X020X42FT',
        lotto: 'B0500-26',
        materialDescription: 'TRECCIA RAME',
        operatorName: 'Mattia',
      };

      // Singolo codice, lotto (tollerante a trattini/spazi), operatore
      expect(matchesInventorySearch(rowA, '32x1x5r')).toBe(true);
      expect(matchesInventorySearch(rowA, 'F0013 26')).toBe(true);
      expect(matchesInventorySearch(rowA, 'f0013.26')).toBe(true);
      expect(matchesInventorySearch(rowA, 'claudio')).toBe(true);

      // Multi-codice OR separato da virgola o spazio
      expect(matchesInventorySearch(rowA, '32X1X5R, 24X1X3SN')).toBe(true);
      expect(matchesInventorySearch(rowB, '32X1X5R, 24X1X3SN')).toBe(true);
      expect(matchesInventorySearch(rowC, '32X1X5R, 24X1X3SN')).toBe(false);
    });
  });

  describe('rilevazione doppie battute (buildDuplicateScanCountMap)', () => {
    it('flagga entrambe le righe quando 24X1X3SN + F0013-26 compare 2 volte e NON flagga lotti distinti dello stesso materiale', () => {
      const records = [
        { id: 'r1', materialCode: '24X1X3SN', lotto: 'F0013-26' },
        { id: 'r2', materialCode: '24x1x3sn ', lotto: ' f0013-26' },
        { id: 'r3', materialCode: '24X1X3SN', lotto: 'F0014-26' },
        { id: 'r4', materialCode: '32X1X5R', lotto: 'F0013-26' },
      ];

      const counts = buildDuplicateScanCountMap(records);
      expect(counts.get(buildInventoryPairKey('24X1X3SN', 'F0013-26'))).toBe(2);
      expect(counts.get(buildInventoryPairKey('24X1X3SN', 'F0014-26'))).toBe(1);
      expect(counts.get(buildInventoryPairKey('32X1X5R', 'F0013-26'))).toBe(1);
    });
  });

  describe('filtri rapidi combinati con Tipologia, Operatore e Ricerca', () => {
    const sampleRecords = [
      {
        id: '1',
        materialCode: '24X1X3SN',
        materialDescription: 'Barra 24',
        materialType: 'BARRA',
        lotto: 'F0013-26',
        operatorName: 'Claudio',
        status: 'pending',
        liveTheoreticalUnits: 100,
        liveDeltaUnits: -10, // Ammanco
      },
      {
        id: '2',
        materialCode: '24X1X3SN',
        materialDescription: 'Barra 24',
        materialType: 'Barra',
        lotto: 'F0013-26',
        operatorName: 'Florian',
        status: 'pending',
        liveTheoreticalUnits: 100,
        liveDeltaUnits: 5, // Integrazione + doppia battuta con id=1
      },
      {
        id: '3',
        materialCode: '100X020X42FT',
        materialDescription: 'Treccia',
        materialType: 'BOB',
        lotto: 'B0100-26',
        operatorName: 'Claudio',
        status: 'pending',
        liveTheoreticalUnits: 50,
        liveDeltaUnits: 0, // Allineato
      },
      {
        id: '4',
        materialCode: '100X020X42FT',
        materialDescription: 'Treccia',
        materialType: 'Bobina',
        lotto: 'B0200-26',
        operatorName: 'Mattia',
        status: 'pending',
        liveTheoreticalUnits: 0, // Nuovo lotto
        liveDeltaUnits: 25,
      },
    ];

    it('filtra Tab 2 per Ammanco, Integrazione, Allineati, Nuovi Lotti, Doppie Battute, Tipologia e Operatore', () => {
      const shortage = filterTab2Records(sampleRecords, {
        statusFilter: 'pending',
        searchTerm: '',
        materialTypeFilter: 'BAR',
        operatorFilter: 'Claudio',
        quickFilter: 'shortage',
      });
      expect(shortage.map((r) => r.id)).toEqual(['1']);

      const surplus = filterTab2Records(sampleRecords, {
        statusFilter: 'pending',
        searchTerm: '',
        materialTypeFilter: 'ALL',
        operatorFilter: 'ALL',
        quickFilter: 'surplus',
      });
      expect(surplus.map((r) => r.id)).toEqual(['2', '4']);

      const aligned = filterTab2Records(sampleRecords, {
        statusFilter: 'pending',
        searchTerm: '',
        materialTypeFilter: 'BOB',
        operatorFilter: 'ALL',
        quickFilter: 'aligned',
      });
      expect(aligned.map((r) => r.id)).toEqual(['3']);

      const newLots = filterTab2Records(sampleRecords, {
        statusFilter: 'pending',
        searchTerm: '',
        materialTypeFilter: 'ALL',
        operatorFilter: 'ALL',
        quickFilter: 'new_lots',
      });
      expect(newLots.map((r) => r.id)).toEqual(['4']);

      const duplicates = filterTab2Records(sampleRecords, {
        statusFilter: 'pending',
        searchTerm: '',
        materialTypeFilter: 'ALL',
        operatorFilter: 'ALL',
        quickFilter: 'duplicates',
      });
      expect(duplicates.map((r) => r.id)).toEqual(['1', '2']);
    });

    it('filtra Tab 1 (Battuti, Non Battuti, Giacenza Negativa) e Tab 3 (Giacenza > 0, Negativa) con Tipologia', () => {
      const lots = [
        { materialCode: 'A1', materialType: 'BOB', lotto: 'L1', theoreticalUnits: 10, scanStatus: 'SCANNED_PENDING', lotTemporalStatus: 'PRE_EXISTING' },
        { materialCode: 'B1', materialType: 'BARRA', lotto: 'L2', theoreticalUnits: 5, scanStatus: 'UNSCANNED', lotTemporalStatus: 'PRE_EXISTING' },
        { materialCode: 'C1', materialType: 'TUBI', lotto: 'L3', theoreticalUnits: -12, scanStatus: 'UNSCANNED', lotTemporalStatus: 'POST_SESSION_OPENED' },
      ];

      expect(
        filterTab1ActiveLots(lots, { searchTerm: '', materialTypeFilter: 'ALL', quickFilter: 'scanned' }).map((l) => l.materialCode)
      ).toEqual(['A1']);
      expect(
        filterTab1ActiveLots(lots, { searchTerm: '', materialTypeFilter: 'ALL', quickFilter: 'unscanned' }).map((l) => l.materialCode)
      ).toEqual(['B1', 'C1']);
      expect(
        filterTab1ActiveLots(lots, { searchTerm: '', materialTypeFilter: 'TUB', quickFilter: 'negative' }).map((l) => l.materialCode)
      ).toEqual(['C1']);

      expect(
        filterTab3UnscannedLots(lots, { ghostSubFilter: 'all', searchTerm: '', materialTypeFilter: 'ALL', quickFilter: 'positive' }).map((l) => l.materialCode)
      ).toEqual(['A1', 'B1']);
      expect(
        filterTab3UnscannedLots(lots, { ghostSubFilter: 'all', searchTerm: '', materialTypeFilter: 'ALL', quickFilter: 'negative' }).map((l) => l.materialCode)
      ).toEqual(['C1']);

      const typeCounts = buildMaterialTypeOptionsWithCounts(lots);
      expect(typeCounts.map((t) => `${t.code}:${t.count}`)).toEqual(['BAR:1', 'BOB:1', 'TUB:1']);
    });

    it('filtra per Con Note (with_notes) su Tab 1, Tab 2 e Tab 3 combinato con tipologia e ricerca (FASE 153)', () => {
      const tab2WithNotes = [
        { ...sampleRecords[0], operatorNote: 'attenzione spezzoni irregolari' },
        { ...sampleRecords[1], operatorNote: '   ' },
        { ...sampleRecords[2], operatorNote: 'spezzoni generici' },
        { ...sampleRecords[3] },
      ];

      expect(
        filterTab2Records(tab2WithNotes, {
          statusFilter: 'pending',
          searchTerm: '',
          materialTypeFilter: 'ALL',
          operatorFilter: 'ALL',
          quickFilter: 'with_notes',
        }).map((r) => r.id)
      ).toEqual(['1', '3']);

      expect(
        filterTab2Records(tab2WithNotes, {
          statusFilter: 'pending',
          searchTerm: '100X020X42FT',
          materialTypeFilter: 'BOB',
          operatorFilter: 'ALL',
          quickFilter: 'with_notes',
        }).map((r) => r.id)
      ).toEqual(['3']);

      const lotsWithNotes = [
        {
          materialCode: 'A1',
          materialType: 'BOB',
          lotto: 'L1',
          theoreticalUnits: 10,
          scanStatus: 'SCANNED_APPROVED',
          lotTemporalStatus: 'PRE_EXISTING',
          lotNote: 'bobina parziale',
        },
        {
          materialCode: 'B1',
          materialType: 'BARRA',
          lotto: 'L2',
          theoreticalUnits: 5,
          scanStatus: 'UNSCANNED',
          lotTemporalStatus: 'PRE_EXISTING',
        },
        {
          materialCode: 'C1',
          materialType: 'BARRA',
          lotto: 'L3',
          theoreticalUnits: 8,
          scanStatus: 'UNSCANNED',
          lotTemporalStatus: 'PRE_EXISTING',
          lotNote: 'spezzoni irregolari',
        },
      ];

      expect(
        filterTab1ActiveLots(lotsWithNotes, {
          searchTerm: '',
          materialTypeFilter: 'BAR',
          quickFilter: 'with_notes',
        }).map((l) => l.materialCode)
      ).toEqual(['C1']);

      expect(
        filterTab3UnscannedLots(lotsWithNotes, {
          ghostSubFilter: 'all',
          searchTerm: 'C1',
          materialTypeFilter: 'ALL',
          quickFilter: 'with_notes',
        }).map((l) => l.materialCode)
      ).toEqual(['C1']);
    });
  });
});

