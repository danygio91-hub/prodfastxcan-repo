import { describe, expect, it } from 'vitest';
import {
  MAX_LOT_NOTE_LENGTH,
  applyLotNoteToMap,
  getLotNoteFromMap,
  mergeApprovalLotNote,
  normalizeLotNoteKey,
  sanitizeLotNote,
} from './lot-notes-utils';

describe('lot-notes-utils (FASE 153)', () => {
  it('normalizza chiave lotto (trim + uppercase) e sanitizza/tronca la nota a 500 caratteri', () => {
    expect(normalizeLotNoteKey('  b1442-26 ')).toBe('B1442-26');
    expect(normalizeLotNoteKey('')).toBe('');
    expect(normalizeLotNoteKey(null)).toBe('');

    expect(sanitizeLotNote('   ')).toBe('');
    expect(sanitizeLotNote(undefined)).toBe('');
    expect(sanitizeLotNote('  attenzione spezzoni irregolari  ')).toBe(
      'attenzione spezzoni irregolari'
    );

    const overLimit = 'A'.repeat(MAX_LOT_NOTE_LENGTH + 45);
    const sanitized = sanitizeLotNote(overLimit);
    expect(sanitized.length).toBe(MAX_LOT_NOTE_LENGTH);
  });

  it('aggiunge, aggiorna e rimuove pulitamente la chiave quando la nota viene svuotata', () => {
    const created = applyLotNoteToMap(undefined, ' f0013-26 ', 'spezzoni generici');
    expect(created).toEqual({ 'F0013-26': 'spezzoni generici' });
    expect(getLotNoteFromMap(created, 'f0013-26')).toBe('spezzoni generici');

    const updated = applyLotNoteToMap(created, 'F0013-26', 'attenzione spezzoni irregolari');
    expect(updated).toEqual({ 'F0013-26': 'attenzione spezzoni irregolari' });

    const withSecond = applyLotNoteToMap(updated, 'B100-26', 'bobina ammaccata');
    expect(withSecond).toEqual({
      'F0013-26': 'attenzione spezzoni irregolari',
      'B100-26': 'bobina ammaccata',
    });

    const removed = applyLotNoteToMap(withSecond, 'f0013-26', '   ');
    expect(removed).toEqual({ 'B100-26': 'bobina ammaccata' });
    expect(getLotNoteFromMap(removed, 'F0013-26')).toBeUndefined();
  });

  it('mergeApprovalLotNote: propaga operatorNote non vuota e preserva nota precedente se vuota', () => {
    const initial = { 'F0013-26': 'nota precedente in anagrafica' };

    // Nota operatore vuota -> NON cancella la nota precedente
    const preserved = mergeApprovalLotNote(initial, 'f0013-26', '   ');
    expect(preserved).toEqual({ 'F0013-26': 'nota precedente in anagrafica' });

    // Nota operatore valorizzata -> aggiorna la nota sul lotto
    const overwritten = mergeApprovalLotNote(
      initial,
      'f0013-26',
      'attenzione spezzoni irregolari'
    );
    expect(overwritten).toEqual({ 'F0013-26': 'attenzione spezzoni irregolari' });

    // Nuovo lotto con nota operatore -> aggiunge senza perdere gli altri
    const added = mergeApprovalLotNote(initial, 'B200-26', 'spezzoni generici');
    expect(added).toEqual({
      'F0013-26': 'nota precedente in anagrafica',
      'B200-26': 'spezzoni generici',
    });
  });
});

