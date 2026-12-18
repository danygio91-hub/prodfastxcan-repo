import { describe, it, expect } from 'vitest';
import {
  formatNcCode,
  getNcAdminResolutionLabel,
  getNcCounterDocId,
  getNcShippingReasonLabel,
} from './nc-utils';

describe('FASE 120-TER — nc-utils numerazione annuale e causali', () => {
  it('formatta correttamente il codice progressivo annuale NC con padding a 3 cifre', () => {
    expect(formatNcCode(1, 2026)).toBe('NC-001/26');
    expect(formatNcCode(12, 2026)).toBe('NC-012/26');
    expect(formatNcCode(105, 2027)).toBe('NC-105/27');
    expect(formatNcCode(1234, 2026)).toBe('NC-1234/26');
  });

  it('cambia chiave contatore automaticamente al cambio d\'anno solare (31 dic → 1 gen)', () => {
    const endOf2026 = getNcCounterDocId(new Date('2026-12-31T23:59:59'));
    const startOf2027 = getNcCounterDocId(new Date('2027-01-01T00:00:01'));

    expect(endOf2026).toBe('nc_register_2026');
    expect(startOf2027).toBe('nc_register_2027');
    expect(endOf2026).not.toBe(startOf2027);
  });

  it('risolve correttamente le etichette di causale spedizione e chiusura amministrativa', () => {
    expect(getNcShippingReasonLabel('RESO_GARANZIA')).toBe('Reso in Garanzia');
    expect(getNcShippingReasonLabel('REINTEGRO_NC')).toBe('Reintegro NC');
    expect(getNcShippingReasonLabel('SOSTITUZIONE_NC')).toBe('Sostituzione NC');
    expect(getNcShippingReasonLabel('CUSTOM_CODE')).toBe('CUSTOM_CODE');
    expect(getNcShippingReasonLabel('')).toBe('');

    expect(getNcAdminResolutionLabel('NOTA_CREDITO')).toBe('Nota di Credito');
    expect(getNcAdminResolutionLabel('STORNO_FATTURA')).toBe('Storno Fattura');
    expect(getNcAdminResolutionLabel('ACCETTATA_DEROGA')).toBe('Accettata in Deroga');
  });
});

