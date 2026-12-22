export const MAX_LOT_NOTE_LENGTH = 500;

/**
 * Normalizza il codice lotto da usare come chiave in `rawMaterials.lotNotes`.
 */
export function normalizeLotNoteKey(lotto?: string | null): string {
  return String(lotto ?? '').trim().toUpperCase();
}

/**
 * Sanitizza una nota di magazzino/operatore:
 * trim, limite massimo 500 caratteri, stringa vuota se assente o solo spazi.
 */
export function sanitizeLotNote(note?: string | null): string {
  const trimmed = String(note ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= MAX_LOT_NOTE_LENGTH) return trimmed;
  return trimmed.slice(0, MAX_LOT_NOTE_LENGTH).trim();
}

/**
 * Restituisce la nota associata a un lotto dalla mappa `rawMaterials.lotNotes`,
 * oppure `undefined` se assente o vuota.
 */
export function getLotNoteFromMap(
  lotNotes: Record<string, string> | undefined | null,
  lotto?: string | null
): string | undefined {
  if (!lotNotes || typeof lotNotes !== 'object') return undefined;
  const key = normalizeLotNoteKey(lotto);
  if (!key) return undefined;

  const direct = sanitizeLotNote(lotNotes[key]);
  if (direct) return direct;

  // Fallback tollerante per eventuali chiavi non ancora normalizzate
  for (const [k, v] of Object.entries(lotNotes)) {
    if (normalizeLotNoteKey(k) === key) {
      const clean = sanitizeLotNote(v);
      return clean || undefined;
    }
  }
  return undefined;
}

/**
 * Restituisce una nuova mappa `lotNotes` normalizzata impostando la nota se non vuota,
 * oppure rimuovendo la chiave se la nota viene svuotata.
 */
export function applyLotNoteToMap(
  lotNotes: Record<string, string> | undefined | null,
  lotto: string,
  note?: string | null
): Record<string, string> {
  const next: Record<string, string> = {};
  if (lotNotes && typeof lotNotes === 'object') {
    for (const [rawKey, rawVal] of Object.entries(lotNotes)) {
      const k = normalizeLotNoteKey(rawKey);
      const v = sanitizeLotNote(rawVal);
      if (k && v) {
        next[k] = v;
      }
    }
  }

  const key = normalizeLotNoteKey(lotto);
  if (!key) return next;

  const cleanNote = sanitizeLotNote(note);
  if (cleanNote) {
    next[key] = cleanNote;
  } else {
    delete next[key];
  }
  return next;
}

/**
 * Propaga `operatorNote` in fase di approvazione inventario:
 * - se `operatorNote` è non vuota, aggiorna `lotNotes[key]`;
 * - se `operatorNote` è vuota, preserva intatta un'eventuale nota già presente sul lotto.
 */
export function mergeApprovalLotNote(
  existingLotNotes: Record<string, string> | undefined | null,
  lotto: string,
  operatorNote?: string | null
): Record<string, string> {
  const cleanNote = sanitizeLotNote(operatorNote);
  if (!cleanNote) {
    const preserved: Record<string, string> = {};
    if (existingLotNotes && typeof existingLotNotes === 'object') {
      for (const [rawKey, rawVal] of Object.entries(existingLotNotes)) {
        const k = normalizeLotNoteKey(rawKey);
        const v = sanitizeLotNote(rawVal);
        if (k && v) preserved[k] = v;
      }
    }
    return preserved;
  }

  return applyLotNoteToMap(existingLotNotes, lotto, cleanNote);
}

