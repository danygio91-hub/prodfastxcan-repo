import { describe, it, expect } from 'vitest';
import type { RawMaterial } from '@/types';
import {
  extractLotCodeForActiveMaterial,
  parseInventoryScanInput,
  resolveHydratedLotCandidates,
  resolveLotMatchesAcrossMaterials,
} from './inventory-scan-utils';

function makeMaterial(overrides: Partial<RawMaterial>): RawMaterial {
  return {
    id: overrides.id || 'mat-1',
    type: overrides.type || 'BARRA',
    code: overrides.code || 'MAT-001',
    code_normalized: (overrides.code || 'MAT-001').toLowerCase(),
    description: overrides.description || 'Materiale Test',
    details: {},
    unitOfMeasure: overrides.unitOfMeasure || 'kg',
    currentStockUnits: overrides.currentStockUnits ?? 0,
    currentWeightKg: overrides.currentWeightKg ?? 0,
    batches: overrides.batches || [],
    ...overrides,
  };
}

describe('inventory-scan-utils', () => {
  describe('parseInventoryScanInput', () => {
    it('riconosce codice semplice, prefisso LOT: e rimuove caratteri HID', () => {
      const plain = parseInventoryScanInput('  L2026-01\r\n');
      expect(plain.clean).toBe('L2026-01');
      expect(plain.isComposite).toBe(false);
      expect(plain.hasExplicitLotPrefix).toBe(false);
      expect(plain.primaryCode).toBe('L2026-01');
      expect(plain.lotToken).toBe('L2026-01');

      const prefixed = parseInventoryScanInput('LOT: L2026-02 ');
      expect(prefixed.isComposite).toBe(false);
      expect(prefixed.hasExplicitLotPrefix).toBe(true);
      expect(prefixed.lotToken).toBe('L2026-02');
    });

    it('riconosce QR composito CODICE@LOTTO e payload JSON', () => {
      const atPayload = parseInventoryScanInput('CU-20X10@L2026-99');
      expect(atPayload.isComposite).toBe(true);
      expect(atPayload.materialHint).toBe('CU-20X10');
      expect(atPayload.lotToken).toBe('L2026-99');

      const jsonPayload = parseInventoryScanInput(
        '{"materialCode":"BAR-30","lotto":"LOT-77"}'
      );
      expect(jsonPayload.isComposite).toBe(true);
      expect(jsonPayload.materialHint).toBe('BAR-30');
      expect(jsonPayload.lotToken).toBe('LOT-77');
    });

    it('extractLotCodeForActiveMaterial estrae la sola parte lotto e segnala eventuale mismatch materiale', () => {
      const ok = extractLotCodeForActiveMaterial('CU-20X10@L2026-99', 'cu-20x10');
      expect(ok).toEqual({ lotto: 'L2026-99', materialMismatch: false, materialHint: 'CU-20X10' });

      const mismatch = extractLotCodeForActiveMaterial('ALTRO-MAT@L2026-99', 'CU-20X10');
      expect(mismatch).toEqual({ lotto: 'L2026-99', materialMismatch: true, materialHint: 'ALTRO-MAT' });

      const simple = extractLotCodeForActiveMaterial('L2026-05', 'CU-20X10');
      expect(simple).toEqual({ lotto: 'L2026-05', materialMismatch: false, materialHint: null });
    });
  });

  describe('resolveLotMatchesAcrossMaterials', () => {
    it('dà priorità al materiale con lotto attivo rispetto a un altro materiale dove lo stesso lotto è esaurito', () => {
      const matExhausted = makeMaterial({
        id: 'm-ex',
        code: 'A-OLD',
        batches: [
          {
            id: 'b-1',
            date: '2026-01-01',
            ddt: '10',
            netQuantity: 50,
            grossWeight: 52,
            tareWeight: 2,
            lotto: 'L-SHARED',
            isExhausted: true,
          },
        ],
      });
      const matActive = makeMaterial({
        id: 'm-act',
        code: 'B-NEW',
        batches: [
          {
            id: 'b-2',
            date: '2026-06-01',
            ddt: '22',
            netQuantity: 40,
            grossWeight: 42,
            tareWeight: 2,
            lotto: 'L-SHARED',
            isExhausted: false,
          },
        ],
      });

      const res = resolveLotMatchesAcrossMaterials([matExhausted, matActive], 'l-shared');
      expect(res.kind).toBe('lot');
      if (res.kind === 'lot') {
        expect(res.material.id).toBe('m-act');
        expect(res.lotto).toBe('L-SHARED');
        expect(res.isExhausted).toBe(false);
      }
    });

    it('esegue fallback pulito su lotto esaurito (isExhausted: true) se nessun lotto attivo corrisponde', () => {
      const matExhausted = makeMaterial({
        id: 'm-ex-only',
        code: 'CU-EX',
        batches: [
          {
            id: 'b-ex-1',
            date: '2026-01-01',
            ddt: '10',
            netQuantity: 50,
            grossWeight: 52,
            tareWeight: 2,
            lotto: 'L-ZERO',
            isExhausted: true,
          },
        ],
      });

      const res = resolveLotMatchesAcrossMaterials([matExhausted], 'L-ZERO');
      expect(res.kind).toBe('lot');
      if (res.kind === 'lot') {
        expect(res.material.id).toBe('m-ex-only');
        expect(res.lotto).toBe('L-ZERO');
        expect(res.isExhausted).toBe(true);
      }
    });

    it('supporta anche il match per batch.id', () => {
      const mat = makeMaterial({
        id: 'm-bid',
        code: 'PIATTO-10',
        batches: [
          {
            id: 'BATCH-XYZ-123',
            date: '2026-07-01',
            ddt: '45',
            netQuantity: 30,
            grossWeight: 31,
            tareWeight: 1,
            lotto: 'L-2607',
            isExhausted: false,
          },
        ],
      });

      const res = resolveLotMatchesAcrossMaterials([mat], 'batch-xyz-123');
      expect(res.kind).toBe('lot');
      if (res.kind === 'lot') {
        expect(res.material.id).toBe('m-bid');
        expect(res.lotto).toBe('L-2607');
        expect(res.isExhausted).toBe(false);
      }
    });

    it('restituisce ambiguous_lot ordinato per codice se lo stesso codice lotto è attivo su 2 materiali diversi', () => {
      const matB = makeMaterial({
        id: 'm-b',
        code: 'Z-MAT',
        batches: [
          {
            id: 'b-b',
            date: '2026-05-01',
            ddt: '1',
            netQuantity: 10,
            grossWeight: 11,
            tareWeight: 1,
            lotto: 'DUP-26',
            isExhausted: false,
          },
        ],
      });
      const matA = makeMaterial({
        id: 'm-a',
        code: 'A-MAT',
        batches: [
          {
            id: 'b-a',
            date: '2026-05-02',
            ddt: '2',
            netQuantity: 20,
            grossWeight: 21,
            tareWeight: 1,
            lotto: 'DUP-26',
            isExhausted: false,
          },
        ],
      });

      const res = resolveLotMatchesAcrossMaterials([matB, matA], 'DUP-26');
      expect(res.kind).toBe('ambiguous_lot');
      if (res.kind === 'ambiguous_lot') {
        expect(res.lotto).toBe('DUP-26');
        expect(res.matches.map((m) => m.material.code)).toEqual(['A-MAT', 'Z-MAT']);
      }
    });

    it('restituisce not_found se nessun lotto corrisponde', () => {
      const mat = makeMaterial({ id: 'm-1', code: 'A-1', batches: [] });
      expect(resolveLotMatchesAcrossMaterials([mat], 'NON-ESISTE')).toEqual({
        kind: 'not_found',
      });
      expect(resolveLotMatchesAcrossMaterials([mat], '   ')).toEqual({
        kind: 'not_found',
      });
    });

    it('resolveHydratedLotCandidates ri-applica la priorità dopo idratazione SSoT', () => {
      const m1 = makeMaterial({
        id: 'm1',
        code: 'MAT-1',
        batches: [
          {
            id: 'b1',
            date: '2026-01-01',
            ddt: '1',
            netQuantity: 10,
            grossWeight: 10,
            tareWeight: 0,
            lotto: 'L1',
            isExhausted: false,
            currentQuantity: 0,
          },
        ],
      });
      const m2 = makeMaterial({
        id: 'm2',
        code: 'MAT-2',
        batches: [
          {
            id: 'b2',
            date: '2026-02-01',
            ddt: '2',
            netQuantity: 15,
            grossWeight: 15,
            tareWeight: 0,
            lotto: 'L1',
            isExhausted: false,
            currentQuantity: 15,
          },
        ],
      });

      const res = resolveHydratedLotCandidates([
        { material: m1, lotto: 'L1' },
        { material: m2, lotto: 'L1' },
      ]);
      expect(res.kind).toBe('lot');
      if (res.kind === 'lot') {
        expect(res.material.id).toBe('m2');
        expect(res.isExhausted).toBe(false);
      }
    });
  });
});

