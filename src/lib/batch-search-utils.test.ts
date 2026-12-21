import { describe, it, expect } from 'vitest';
import {
  shouldIncludeInventoryFallbackMaterial,
  shouldHighlightLotMatch,
  getAutoExpandMaterialIdsForLotSearch,
} from './batch-search-utils';

describe('batch-search-utils (FASE 148-A)', () => {
  describe('shouldIncludeInventoryFallbackMaterial', () => {
    it('esclude un materiale con batches: [] agganciato solo da Query 3 su F0006-25', () => {
      const material = {
        code: '32X1X8SN',
        code_normalized: '32x1x8sn',
        description: 'BARRA FLESSIBILE RS 32X1X8',
        batches: [],
      };
      expect(shouldIncludeInventoryFallbackMaterial(material, 'F0006-25')).toBe(false);
    });

    it('esclude un materiale con altri lotti in batches che non includono F0006-25', () => {
      const material = {
        code: '20X1X3R',
        code_normalized: '20x1x3r',
        description: 'BARRA RAME 20X1X3',
        batches: [
          { id: 'b1', lotto: 'F0099-26', date: '2026-01-10', ddt: 'DDT1', netQuantity: 10, grossWeight: 10, tareWeight: 0, isExhausted: false },
          { id: 'b2', lotto: 'F0012-25', date: '2025-12-01', ddt: 'DDT2', netQuantity: 5, grossWeight: 5, tareWeight: 0, isExhausted: false },
        ],
      };
      expect(shouldIncludeInventoryFallbackMaterial(material, 'F0006-25')).toBe(false);
    });

    it('include un materiale con lotto reale F0006-25 in batches anche se privo di lotCodesNormalized', () => {
      const material = {
        code: '32X1X8SN',
        code_normalized: '32x1x8sn',
        description: 'BARRA FLESSIBILE RS 32X1X8',
        batches: [
          { id: 'b1', lotto: 'f0006-25 ', date: '2026-01-10', ddt: 'DDT1', netQuantity: 12, grossWeight: 12, tareWeight: 0, isExhausted: false },
        ],
      };
      expect(shouldIncludeInventoryFallbackMaterial(material, 'F0006-25')).toBe(true);
      expect(shouldIncludeInventoryFallbackMaterial(material, 'F0006')).toBe(true);
    });

    it('include un materiale con batches: [] se cercato per codice materiale (32X1X8SN)', () => {
      const material = {
        code: '32X1X8SN',
        code_normalized: '32x1x8sn',
        description: 'BARRA FLESSIBILE RS 32X1X8',
        batches: [],
      };
      expect(shouldIncludeInventoryFallbackMaterial(material, '32X1X8SN')).toBe(true);
      expect(shouldIncludeInventoryFallbackMaterial(material, '32x1x8')).toBe(true);
    });

    it('include un materiale se la descrizione matcha la ricerca testuale', () => {
      const material = {
        code: '32X1X8SN',
        code_normalized: '32x1x8sn',
        description: 'BARRA FLESSIBILE RS 32X1X8',
        batches: [],
      };
      expect(shouldIncludeInventoryFallbackMaterial(material, 'flessibile')).toBe(true);
    });
  });

  describe('shouldHighlightLotMatch & getAutoExpandMaterialIdsForLotSearch', () => {
    it('evidenzia ed espande solo i materiali in cui la ricerca corrisponde a un lotto reale e non al codice materiale', () => {
      const groups = [
        {
          materialId: 'm1',
          materialCode: '32X1X8SN',
          lots: [{ lotto: 'F0006-25' }, { lotto: 'F0012-25' }],
        },
        {
          materialId: 'm2',
          materialCode: 'F0006-25-ALT',
          lots: [{ lotto: 'F0006-25' }],
        },
        {
          materialId: 'm3',
          materialCode: '20X1X3R',
          lots: [{ lotto: 'F0099-26' }],
        },
      ];

      expect(shouldHighlightLotMatch('32X1X8SN', 'F0006-25', 'f0006-25')).toBe(true);
      expect(shouldHighlightLotMatch('32X1X8SN', 'F0012-25', 'f0006-25')).toBe(false);
      // Esclude evidenziazione se la ricerca matcha il codice materiale
      expect(shouldHighlightLotMatch('F0006-25-ALT', 'F0006-25', 'F0006-25')).toBe(false);
      expect(shouldHighlightLotMatch('32X1X8SN', 'F0006-25', '32X1X8SN')).toBe(false);
      expect(shouldHighlightLotMatch('32X1X8SN', 'F0006-25', 'F')).toBe(false);

      expect(getAutoExpandMaterialIdsForLotSearch(groups, 'F0006-25')).toEqual(['m1']);
      expect(getAutoExpandMaterialIdsForLotSearch(groups, '32X1X8SN')).toEqual([]);
    });
  });
});

