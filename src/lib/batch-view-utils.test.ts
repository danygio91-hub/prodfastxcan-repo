import { describe, it, expect } from 'vitest';
import {
  classifyLotViewStatus,
  filterLotsByStatus,
  formatBatchTareLabel,
  isMaterialCriticalOrLowStock,
  shouldShowSecondaryWeight,
} from './batch-view-utils';

describe('FASE 145-C: batch-view-utils', () => {
  const lotsFixture = [
    { id: 'active', available: 25.5, totalLoaded: 30, totalWithdrawn: 4.5 },
    { id: 'exhausted', available: 0, totalLoaded: 50, totalWithdrawn: 50 },
    { id: 'anomalous', available: -3.2, totalLoaded: 10, totalWithdrawn: 13.2 },
  ];

  it('classifica e filtra correttamente i lotti in ALL / ACTIVE / EXHAUSTED / ANOMALOUS', () => {
    expect(classifyLotViewStatus(lotsFixture[0])).toBe('ACTIVE');
    expect(classifyLotViewStatus(lotsFixture[1])).toBe('EXHAUSTED');
    expect(classifyLotViewStatus(lotsFixture[2])).toBe('ANOMALOUS');

    expect(filterLotsByStatus(lotsFixture, 'ALL')).toHaveLength(3);
    expect(filterLotsByStatus(lotsFixture, 'ACTIVE').map((l) => l.id)).toEqual(['active']);
    expect(filterLotsByStatus(lotsFixture, 'EXHAUSTED').map((l) => l.id)).toEqual(['exhausted']);
    expect(filterLotsByStatus(lotsFixture, 'ANOMALOUS').map((l) => l.id)).toEqual(['anomalous']);
  });

  it('nasconde il peso secondario su materiali in KG e lo mostra su N/MT solo con conversione attiva', () => {
    expect(
      shouldShowSecondaryWeight({
        unitOfMeasure: 'kg',
        conversionFactor: 1,
        currentWeightKg: 45.8,
      })
    ).toBe(false);

    expect(
      shouldShowSecondaryWeight({
        unitOfMeasure: 'mt',
        rapportoKgMt: 0.45,
        currentWeightKg: 12,
      })
    ).toBe(true);

    expect(
      shouldShowSecondaryWeight({
        unitOfMeasure: 'n',
        conversionFactor: null,
        currentWeightKg: 0,
      })
    ).toBe(false);
  });

  it('formatta tara a 2 decimali ed esclude etichette vuote / "Nessuna Tara"', () => {
    expect(
      formatBatchTareLabel({ tareWeight: 3, tareName: 'Bobina 3 kg' })
    ).toEqual({ weightText: '3.00', tareNameText: 'Bobina 3 kg' });

    expect(
      formatBatchTareLabel({ tareWeight: 0, tareName: 'Nessuna Tara' })
    ).toEqual({ weightText: '0.00', tareNameText: null });

    expect(formatBatchTareLabel({ tareWeight: null, tareName: undefined })).toEqual({
      weightText: '-',
      tareNameText: null,
    });
  });

  it('identifica correttamente i materiali critici o sottoscorta', () => {
    expect(isMaterialCriticalOrLowStock({ stock: 10, disponibile: 0, minStockLevel: 5 })).toBe(true);
    expect(isMaterialCriticalOrLowStock({ stock: 4, disponibile: 4, minStockLevel: 10 })).toBe(true);
    expect(isMaterialCriticalOrLowStock({ stock: 20, disponibile: 8, minStockLevel: 10 })).toBe(true);
    expect(isMaterialCriticalOrLowStock({ stock: 20, disponibile: 15, minStockLevel: 10 })).toBe(false);
    expect(isMaterialCriticalOrLowStock({ stock: 10, disponibile: 10, minStockLevel: null })).toBe(false);
  });
});

