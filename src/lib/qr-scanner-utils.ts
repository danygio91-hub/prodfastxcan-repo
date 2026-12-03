export const US_KEYBOARD_LAYOUT_WARNING =
  "Pistola configurata in layout US: spara il codice 'Italian Keyboard' dal manuale Tera.";

export const MODIFIER_KEYS = new Set<string>([
  'Shift',
  'Control',
  'Alt',
  'AltGraph',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Dead',
  'Process',
  'Unidentified',
]);

export type HidBurstKeyEventResult =
  | { type: 'modifier' }
  | { type: 'buffering'; bufferLength: number }
  | { type: 'scan'; payload: string; interceptEvent: true }
  | { type: 'ignored' };

export interface HidBurstTrackerOptions {
  maxInterKeyMs?: number;
  maxTerminatorDelayMs?: number;
  minLength?: number;
}

export type ParseOperatorLoginQrResult =
  | { ok: true; username: string; password: string }
  | { ok: false; error: string; isLayoutAnomaly?: boolean };

export type ParseJobOrderQrResult =
  | { ok: true; ordinePF: string; codice: string; qta: string }
  | { ok: false; error: string; isLayoutAnomaly?: boolean };

export type ExtractOrderPfTokenResult =
  | { ok: true; ordinePF: string }
  | { ok: false; error: string; isLayoutAnomaly?: boolean };

/**
 * Rimuove caratteri di controllo (\r, \n, \t, ASCII < 32 e DEL),
 * preservando eventuali spazi interni validi nei codici articolo.
 */
export function sanitizeHidScanFrame(raw: string): string {
  if (raw === null || raw === undefined) return '';
  return String(raw).replace(/[\r\n\t\x00-\x1F\x7F]+/g, '');
}

/**
 * Rileva i pattern tipici di una pistola 2D rimasta su layout US collegata a un sistema IT
 * (`"` o `ò` al posto di `@` nel payload login o ODL).
 */
export function detectUsKeyboardLayoutAnomaly(raw: string): string | null {
  const clean = sanitizeHidScanFrame(raw).trim();
  if (!clean || clean.includes('@')) return null;

  // Pattern ODL 3 segmenti con separatori alterati: es. 1010-PF"ART"50 o 1010-PFòARTò50
  if (/^[^"ò\s]{2,}["ò][^"ò]{1,}["ò]\d+(?:[.,]\d+)?$/.test(clean)) {
    return US_KEYBOARD_LAYOUT_WARNING;
  }

  // Pattern Login 2 segmenti con separatore alterato: es. Daniel"Pass123 o DanielòPass123
  if (/^[A-Za-z0-9._'-]{2,}["ò][^\s"ò]{3,}$/.test(clean)) {
    return US_KEYBOARD_LAYOUT_WARNING;
  }

  return null;
}

/**
 * Parsing sicuro del QR Badge Operatore `{username}@{password}`:
 * - applica `.trim().toLowerCase()` a `username`
 * - rimuove solo terminatori `\r\n` / controllo ai bordi di `password` senza alterarne maiuscole/minuscole
 */
export function parseOperatorLoginQr(raw: string): ParseOperatorLoginQrResult {
  const withoutTrailingTerminators = String(raw ?? '').replace(/^[\r\n\x00-\x1F\x7F]+|[\r\n\x00-\x1F\x7F]+$/g, '');
  if (!withoutTrailingTerminators.trim()) {
    return { ok: false, error: 'Il formato del QR code per il login non è corretto.' };
  }

  const anomaly = detectUsKeyboardLayoutAnomaly(withoutTrailingTerminators);
  if (anomaly) {
    return { ok: false, error: anomaly, isLayoutAnomaly: true };
  }

  const parts = withoutTrailingTerminators.split('@');
  if (parts.length !== 2) {
    return { ok: false, error: 'Il formato del QR code per il login non è corretto.' };
  }

  const username = parts[0].trim().toLowerCase();
  const password = parts[1].replace(/[\r\n\t\x00-\x1F\x7F]+$/g, '');

  if (!username || !password) {
    return { ok: false, error: 'Il formato del QR code per il login non è corretto.' };
  }

  return { ok: true, username, password };
}

/**
 * Parsing sicuro del QR Commessa `{ordinePF}@{details}@{qta}` con trim sui 3 token.
 */
export function parseJobOrderQr(raw: string): ParseJobOrderQrResult {
  const clean = sanitizeHidScanFrame(raw).trim();
  if (!clean) {
    return { ok: false, error: 'QR Code commessa vuoto o non valido.' };
  }

  const anomaly = detectUsKeyboardLayoutAnomaly(clean);
  if (anomaly) {
    return { ok: false, error: anomaly, isLayoutAnomaly: true };
  }

  const parts = clean.split('@');
  if (parts.length !== 3) {
    return { ok: false, error: 'Il QR Code non rispetta il formato ORDINE@CODICE@QTA.' };
  }

  const ordinePF = parts[0].trim();
  const codice = parts[1].trim();
  const qta = parts[2].trim();

  if (!ordinePF) {
    return { ok: false, error: 'Numero Ordine PF mancante nel QR Code.' };
  }

  return { ok: true, ordinePF, codice, qta };
}

/**
 * Estrae `ordinePF` sia da un QR ODL completo (`1010/PF@ART@50`) sia da un codice diretto (`1010/PF`).
 */
export function extractOrderPfToken(raw: string): ExtractOrderPfTokenResult {
  const clean = sanitizeHidScanFrame(raw).trim();
  if (!clean) {
    return { ok: false, error: 'Codice commessa vuoto.' };
  }

  const anomaly = detectUsKeyboardLayoutAnomaly(clean);
  if (anomaly) {
    return { ok: false, error: anomaly, isLayoutAnomaly: true };
  }

  const ordinePF = (clean.includes('@') ? clean.split('@')[0] : clean).trim();
  if (!ordinePF) {
    return { ok: false, error: 'Numero Ordine PF non valido.' };
  }

  return { ok: true, ordinePF };
}

/**
 * State machine pura che distingue raffiche della pistola HID da digitazione umana manuale:
 * - ignora tasti modificatori (`Shift`, `Control`, `Alt`, `AltGraph`, ...) senza alterare buffer né timestamp;
 * - accoda caratteri stampabili entro `maxInterKeyMs` (default 80ms);
 * - emette `{ type: 'scan', interceptEvent: true }` su `Enter`/`Tab` entro `maxTerminatorDelayMs` (default 120ms)
 *   quando `buffer.length >= minLength` (default 3).
 */
export class HidBurstTracker {
  private readonly maxInterKeyMs: number;
  private readonly maxTerminatorDelayMs: number;
  private readonly minLength: number;
  private buffer: string = '';
  private lastCharTimestampMs: number | null = null;

  constructor(options?: HidBurstTrackerOptions) {
    this.maxInterKeyMs = options?.maxInterKeyMs ?? 80;
    this.maxTerminatorDelayMs = options?.maxTerminatorDelayMs ?? 120;
    this.minLength = options?.minLength ?? 3;
  }

  feedKey(input: { key: string; timestampMs: number }): HidBurstKeyEventResult {
    const { key, timestampMs } = input;

    if (MODIFIER_KEYS.has(key)) {
      return { type: 'modifier' };
    }

    if (key === 'Enter' || key === 'Tab') {
      const withinTerminatorWindow =
        this.lastCharTimestampMs !== null &&
        timestampMs - this.lastCharTimestampMs <= this.maxTerminatorDelayMs;

      if (this.buffer.length >= this.minLength && withinTerminatorWindow) {
        const payload = sanitizeHidScanFrame(this.buffer).trim();
        this.reset();
        if (payload.length >= this.minLength) {
          return { type: 'scan', payload, interceptEvent: true };
        }
      }
      this.reset();
      return { type: 'ignored' };
    }

    if (key.length === 1 && key.charCodeAt(0) >= 32) {
      if (
        this.buffer.length > 0 &&
        this.lastCharTimestampMs !== null &&
        timestampMs - this.lastCharTimestampMs <= this.maxInterKeyMs
      ) {
        this.buffer += key;
        this.lastCharTimestampMs = timestampMs;
      } else {
        this.buffer = key;
        this.lastCharTimestampMs = timestampMs;
      }
      return { type: 'buffering', bufferLength: this.buffer.length };
    }

    // Altri tasti di navigazione o cancellazione (Escape, Backspace, Frecce...) resettano la raffica
    this.reset();
    return { type: 'ignored' };
  }

  isBurstActive(timestampMs: number): boolean {
    return (
      this.buffer.length >= this.minLength &&
      this.lastCharTimestampMs !== null &&
      timestampMs - this.lastCharTimestampMs <= this.maxTerminatorDelayMs
    );
  }

  reset(): void {
    this.buffer = '';
    this.lastCharTimestampMs = null;
  }
}

export function createHidBurstTracker(options?: HidBurstTrackerOptions): HidBurstTracker {
  return new HidBurstTracker(options);
}

export interface ScannerPrioritySubscriber {
  id: string;
  priority: number;
  enabled: boolean;
  debounceMs?: number;
  onScan: (payload: string) => void | Promise<void>;
}

interface InternalSubscriber extends ScannerPrioritySubscriber {
  seq: number;
}

/**
 * Registro globale a pila (priority + LIFO) con debounce sullo stesso payload.
 * Garantisce che solo il subscriber attivo a priorità più alta (es. modale in primo piano)
 * riceva la lettura HID.
 */
export function createScannerPriorityRegistry() {
  const subscribers = new Map<string, InternalSubscriber>();
  let nextSeq = 1;
  let lastPayload = '';
  let lastScanAtMs = 0;

  return {
    register(sub: ScannerPrioritySubscriber): () => void {
      const seq = nextSeq++;
      subscribers.set(sub.id, { ...sub, seq });
      return () => {
        subscribers.delete(sub.id);
      };
    },

    update(sub: ScannerPrioritySubscriber): void {
      const existing = subscribers.get(sub.id);
      if (existing) {
        subscribers.set(sub.id, { ...sub, seq: existing.seq });
      } else {
        subscribers.set(sub.id, { ...sub, seq: nextSeq++ });
      }
    },

    unregister(id: string): void {
      subscribers.delete(id);
    },

    getActiveWinner(): ScannerPrioritySubscriber | null {
      let winner: InternalSubscriber | null = null;
      for (const sub of subscribers.values()) {
        if (!sub.enabled) continue;
        if (
          !winner ||
          sub.priority > winner.priority ||
          (sub.priority === winner.priority && sub.seq > winner.seq)
        ) {
          winner = sub;
        }
      }
      return winner;
    },

    dispatch(
      payload: string,
      nowMs: number = Date.now()
    ): { handled: boolean; subscriberId?: string; debounced?: boolean } {
      const winner = this.getActiveWinner();
      if (!winner) {
        return { handled: false };
      }

      const effectiveDebounceMs = winner.debounceMs ?? 800;
      if (
        effectiveDebounceMs > 0 &&
        lastPayload === payload &&
        nowMs - lastScanAtMs < effectiveDebounceMs
      ) {
        return { handled: true, subscriberId: winner.id, debounced: true };
      }

      lastPayload = payload;
      lastScanAtMs = nowMs;
      void winner.onScan(payload);
      return { handled: true, subscriberId: winner.id, debounced: false };
    },

    clear(): void {
      subscribers.clear();
      lastPayload = '';
      lastScanAtMs = 0;
    },
  };
}
