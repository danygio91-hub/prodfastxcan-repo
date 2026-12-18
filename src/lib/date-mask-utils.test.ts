import { describe, it, expect } from 'vitest';
import {
  formatToDateInputMask,
  stepDateInputMask,
  commitDateInputMask,
  parseRobustDate,
} from './utils';

describe('Date Mask & Auto-Slash Utilities (FASE 113)', () => {
  it('1. formatta progressivamente le cifre inserendo automaticamente gli slash (/)', () => {
    expect(formatToDateInputMask('')).toBe('');
    expect(formatToDateInputMask('1')).toBe('1');
    expect(formatToDateInputMask('12')).toBe('12');
    expect(formatToDateInputMask('121')).toBe('12/1');
    expect(formatToDateInputMask('1212')).toBe('12/12');
    expect(formatToDateInputMask('12122')).toBe('12/12/2');
    expect(formatToDateInputMask('121220')).toBe('12/12/20');
    expect(formatToDateInputMask('1212202')).toBe('12/12/202');
    expect(formatToDateInputMask('12122026')).toBe('12/12/2026');
    // Taglia eventuali cifre oltre le 8
    expect(formatToDateInputMask('1212202699')).toBe('12/12/2026');
  });

  it('2. rimuove caratteri non numerici e supporta incolla ISO YYYY-MM-DD', () => {
    expect(formatToDateInputMask('12a-12.2026')).toBe('12/12/2026');
    expect(formatToDateInputMask('04/12/26')).toBe('04/12/26');
    expect(formatToDateInputMask('2026-12-12')).toBe('12/12/2026');
  });

  it('3. mantiene fluida la cancellazione con Backspace senza restare bloccato sullo slash', () => {
    expect(formatToDateInputMask('12/12/202')).toBe('12/12/202');
    expect(formatToDateInputMask('12/12/2')).toBe('12/12/2');
    // Eliminando l'ultima cifra dopo il secondo slash non resta uno slash pendente
    expect(formatToDateInputMask('12/12/')).toBe('12/12');
    expect(formatToDateInputMask('12/1')).toBe('12/1');
    // Eliminando l'ultima cifra dopo il primo slash non resta uno slash pendente
    expect(formatToDateInputMask('12/')).toBe('12');
    expect(formatToDateInputMask('1')).toBe('1');
  });

  it('4. supporta sostituzione da prima cifra su data precompilata senza perdere la prima cifra', () => {
    // Simulazione: data preesistente 24/11/2026 selezionata al focus -> utente digita 1, 2, 1, 2, 2, 0, 2, 6
    const s1 = stepDateInputMask('1');
    expect(s1.formatted).toBe('1');
    expect(s1.completeDate).toBeNull();

    const s2 = stepDateInputMask('12');
    expect(s2.formatted).toBe('12');
    expect(s2.completeDate).toBeNull();

    const s3 = stepDateInputMask('121');
    expect(s3.formatted).toBe('12/1');
    expect(s3.completeDate).toBeNull();

    const s4 = stepDateInputMask('12/12');
    expect(s4.formatted).toBe('12/12');
    expect(s4.completeDate).toBeNull();

    const s5 = stepDateInputMask('12/12/2');
    expect(s5.formatted).toBe('12/12/2');
    expect(s5.completeDate).toBeNull();

    const s8 = stepDateInputMask('12122026');
    expect(s8.formatted).toBe('12/12/2026');
    expect(s8.completeDate).not.toBeNull();
    expect(s8.completeDate!.getFullYear()).toBe(2026);
    expect(s8.completeDate!.getMonth()).toBe(11);
    expect(s8.completeDate!.getDate()).toBe(12);
  });

  it('5. converte e conferma correttamente date a 6 cifre (041226 -> 04/12/2026) e 8 cifre (12122026 -> 12/12/2026)', () => {
    const shortStep = stepDateInputMask('041226');
    expect(shortStep.formatted).toBe('04/12/26');
    expect(shortStep.completeDate).toBeNull();

    const shortCommit = commitDateInputMask('041226');
    expect(shortCommit.formatted).toBe('04/12/2026');
    expect(shortCommit.committedDate).not.toBeNull();
    expect(shortCommit.committedDate!.getFullYear()).toBe(2026);
    expect(shortCommit.committedDate!.getMonth()).toBe(11);
    expect(shortCommit.committedDate!.getDate()).toBe(4);

    const fullCommit = commitDateInputMask('12122026');
    expect(fullCommit.formatted).toBe('12/12/2026');
    expect(fullCommit.committedDate).not.toBeNull();
    expect(fullCommit.committedDate!.getFullYear()).toBe(2026);
    expect(fullCommit.committedDate!.getMonth()).toBe(11);
    expect(fullCommit.committedDate!.getDate()).toBe(12);

    const parsedRaw6 = parseRobustDate('041226');
    expect(parsedRaw6?.getFullYear()).toBe(2026);
    expect(parsedRaw6?.getMonth()).toBe(11);
    expect(parsedRaw6?.getDate()).toBe(4);
  });

  it('6. rifiuta date calendario inesistenti e gestisce correttamente input incompleti con o senza fallback', () => {
    const invalidCalendar = commitDateInputMask('31/02/2026');
    expect(invalidCalendar.committedDate).toBeNull();
    expect(invalidCalendar.formatted).toBe('');

    const fallback = new Date(2026, 10, 24, 12, 0, 0);
    const partialWithFallback = commitDateInputMask('12/1', fallback);
    expect(partialWithFallback.formatted).toBe('24/11/2026');
    expect(partialWithFallback.committedDate?.getTime()).toBe(fallback.getTime());

    const partialWithoutFallback = commitDateInputMask('12/1', null);
    expect(partialWithoutFallback.formatted).toBe('');
    expect(partialWithoutFallback.committedDate).toBeNull();
  });
});

