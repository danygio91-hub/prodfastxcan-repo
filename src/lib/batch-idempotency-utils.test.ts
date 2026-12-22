import { describe, expect, it } from 'vitest';
import type { RawMaterialBatch } from '@/types';
import {
  computePurchaseOrderReversal,
  evaluateBatchLoadIdempotency,
  extractBatchCreatedAtMs,
  findBatchByIdempotencyKey,
  findRecentDuplicateBatch,
  RECENT_DUPLICATE_WINDOW_MS,
} from './batch-idempotency-utils';

const BASE_MS = Date.parse('2026-12-22T10:33:36.003Z');

const sampleBatchB1442: RawMaterialBatch = {
  id: `batch-load-${BASE_MS}-g091p`,
  date: '2026-12-22T00:00:00.000Z',
  ddt: '16/CL',
  netQuantity: 296.5,
  tareWeight: 26,
  grossWeight: 322.5,
  tareName: 'BOB-GR-26',
  lotto: 'B1442-26',
  purchaseOrderId: 'po-1796132471428-fbeoixb07',
  isReturn: false,
  type: 'CARICO',
  isExhausted: false,
  idempotencyKey: 'req-uuid-1111',
};

describe('batch-idempotency-utils (FASE 152)', () => {
  describe('extractBatchCreatedAtMs', () => {
    it('estrae il timestamp dal campo createdAt ISO se presente', () => {
      const ts = extractBatchCreatedAtMs({
        id: 'batch-custom-no-ts',
        createdAt: '2026-12-22T10:33:36.003Z',
      });
      expect(ts).toBe(BASE_MS);
    });

    it('estrae il timestamp 13-cifre dal batch.id (batch-load-<ms>-...)', () => {
      expect(extractBatchCreatedAtMs(sampleBatchB1442)).toBe(BASE_MS);
    });

    it('restituisce null se mancano sia createdAt sia timestamp in id (non usa batch.date)', () => {
      expect(
        extractBatchCreatedAtMs({
          id: 'legacy-batch-1',
          date: '2026-12-22T00:00:00.000Z',
        })
      ).toBeNull();
    });
  });

  describe('controllo primario idempotencyKey', () => {
    it('stessa idempotencyKey -> already_processed (nessun doppio batch né doppio incremento PO)', () => {
      const found = findBatchByIdempotencyKey([sampleBatchB1442], 'req-uuid-1111');
      expect(found?.id).toBe(sampleBatchB1442.id);

      const decision = evaluateBatchLoadIdempotency({
        batches: [sampleBatchB1442],
        idempotencyKey: 'req-uuid-1111',
        lotto: 'B1442-26',
        netQuantity: 296.5,
        purchaseOrderId: 'po-1796132471428-fbeoixb07',
        ddt: '16/CL',
        nowMs: BASE_MS + 71_000,
      });

      expect(decision.status).toBe('already_processed');
      if (decision.status === 'already_processed') {
        expect(decision.existingBatch.id).toBe(sampleBatchB1442.id);
      }
    });
  });

  describe('rete di sicurezza temporale anti-duplicato (5 minuti)', () => {
    it('chiavi diverse ma carico identico (caso B1442-26, 71 secondi dopo) -> recent_duplicate bloccato', () => {
      const decision = evaluateBatchLoadIdempotency({
        batches: [sampleBatchB1442],
        idempotencyKey: 'req-uuid-2222-dopo-refresh',
        lotto: ' b1442-26 ',
        netQuantity: 296.5,
        purchaseOrderId: 'po-1796132471428-fbeoixb07',
        ddt: '16/cl',
        nowMs: BASE_MS + 71_000,
      });

      expect(decision.status).toBe('recent_duplicate');
      if (decision.status === 'recent_duplicate') {
        expect(decision.duplicateBatch.id).toBe(sampleBatchB1442.id);
        expect(decision.ageMs).toBe(71_000);
        expect(decision.message).toContain('ultimi 5 minuti');
      }
    });

    it('carico identico oltre 5 minuti -> consentito normalmente', () => {
      const decision = evaluateBatchLoadIdempotency({
        batches: [sampleBatchB1442],
        idempotencyKey: 'req-uuid-3333',
        lotto: 'B1442-26',
        netQuantity: 296.5,
        purchaseOrderId: 'po-1796132471428-fbeoixb07',
        ddt: '16/CL',
        nowMs: BASE_MS + RECENT_DUPLICATE_WINDOW_MS + 1_000,
      });

      expect(decision.status).toBe('allow');
    });

    it('carico con netQuantity diversa o lotto diverso entro 5 minuti -> consentito normalmente', () => {
      const diffQty = evaluateBatchLoadIdempotency({
        batches: [sampleBatchB1442],
        idempotencyKey: 'req-uuid-4444',
        lotto: 'B1442-26',
        netQuantity: 297.0,
        purchaseOrderId: 'po-1796132471428-fbeoixb07',
        ddt: '16/CL',
        nowMs: BASE_MS + 30_000,
      });
      expect(diffQty.status).toBe('allow');

      const diffLot = evaluateBatchLoadIdempotency({
        batches: [sampleBatchB1442],
        idempotencyKey: 'req-uuid-5555',
        lotto: 'B1446-26',
        netQuantity: 296.5,
        purchaseOrderId: 'po-1796132471428-fbeoixb07',
        ddt: '16/CL',
        nowMs: BASE_MS + 30_000,
      });
      expect(diffLot.status).toBe('allow');
    });

    it('rispetta allowDuplicateOverride=true quando passato esplicitamente', () => {
      const dup = findRecentDuplicateBatch({
        batches: [sampleBatchB1442],
        lotto: 'B1442-26',
        netQuantity: 296.5,
        purchaseOrderId: 'po-1796132471428-fbeoixb07',
        ddt: '16/CL',
        nowMs: BASE_MS + 10_000,
        allowDuplicateOverride: true,
      });
      expect(dup).toBeNull();
    });
  });

  describe('computePurchaseOrderReversal (storno atomico PO)', () => {
    it('caso B1442-26: da 2467.5 kg (received) - 296.5 kg su ordine 2200 kg -> 2171.0 kg e partially_received', () => {
      const res = computePurchaseOrderReversal({
        orderedQuantity: 2200,
        currentReceivedQuantity: 2467.5,
        deletedBatchQuantity: 296.5,
        currentStatus: 'received',
      });
      expect(res).toEqual({
        receivedQuantity: 2171,
        status: 'partially_received',
      });
    });

    it('sottrazione totale -> receivedQuantity 0 e status pending', () => {
      const res = computePurchaseOrderReversal({
        orderedQuantity: 500,
        currentReceivedQuantity: 296.5,
        deletedBatchQuantity: 296.5,
        currentStatus: 'partially_received',
      });
      expect(res).toEqual({
        receivedQuantity: 0,
        status: 'pending',
      });
    });

    it('clamp a 0 mai negativo e pulizia residui floating-point', () => {
      const negativeAttempt = computePurchaseOrderReversal({
        orderedQuantity: 500,
        currentReceivedQuantity: 100,
        deletedBatchQuantity: 250.75,
        currentStatus: 'partially_received',
      });
      expect(negativeAttempt).toEqual({
        receivedQuantity: 0,
        status: 'pending',
      });

      const floatResidual = computePurchaseOrderReversal({
        orderedQuantity: 10,
        currentReceivedQuantity: 0.3,
        deletedBatchQuantity: 0.1 + 0.2,
        currentStatus: 'partially_received',
      });
      expect(floatResidual).toEqual({
        receivedQuantity: 0,
        status: 'pending',
      });
    });

    it('mantiene status received se il residuo resta >= ordinato', () => {
      const res = computePurchaseOrderReversal({
        orderedQuantity: 2200,
        currentReceivedQuantity: 2600,
        deletedBatchQuantity: 300,
        currentStatus: 'received',
      });
      expect(res).toEqual({
        receivedQuantity: 2300,
        status: 'received',
      });
    });
  });
});

