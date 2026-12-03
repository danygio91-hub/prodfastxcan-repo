export const US_KEYBOARD_LAYOUT_WARNING =
  "Pistola configurata in layout US: spara il codice 'Italian Keyboard' dal manuale Tera.";

export type ScannerInputMode = 'camera' | 'gun';

export const SCANNER_MODE_STORAGE_KEY = 'prodfast_scanner_mode_v1';
export const LAST_LOGIN_TARGET_STORAGE_KEY = 'prodfast_last_login_target';
export const SCANNER_MODE_COOKIE_MAX_AGE_SECONDS = 31536000; // 1 anno

/**
 * Chiavi hardware/dispositivo che NON devono mai essere cancellate al logout o cambio operatore.
 */
export const PRESERVED_DEVICE_STORAGE_KEYS = [
  SCANNER_MODE_STORAGE_KEY,
  LAST_LOGIN_TARGET_STORAGE_KEY,
  'theme',
] as const;

export interface ScannerStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
  clear?(): void;
}

export interface ScannerDocumentCookieLike {
  cookie: string;
}

export interface ScannerPersistenceEnv {
  storage?: ScannerStorageLike | null;
  cookieDoc?: ScannerDocumentCookieLike | null;
}

function resolveDefaultPersistenceEnv(env?: ScannerPersistenceEnv): {
  storage: ScannerStorageLike | null;
  cookieDoc: ScannerDocumentCookieLike | null;
} {
  if (env) {
    return {
      storage: env.storage ?? null,
      cookieDoc: env.cookieDoc ?? null,
    };
  }
  if (typeof window === 'undefined') {
    return { storage: null, cookieDoc: null };
  }
  let storage: ScannerStorageLike | null = null;
  try {
    storage = window.localStorage ?? null;
  } catch {
    storage = null;
  }
  const cookieDoc: ScannerDocumentCookieLike | null =
    typeof document !== 'undefined' ? document : null;
  return { storage, cookieDoc };
}

export function normalizeScannerInputMode(raw: unknown): ScannerInputMode | null {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (val === 'gun' || val === 'camera') return val;
  return null;
}

export function parseScannerModeFromCookieString(
  cookieString: string | null | undefined
): ScannerInputMode | null {
  if (!cookieString) return null;
  const parts = String(cookieString).split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const name = trimmed.slice(0, eqIdx).trim();
    if (name !== SCANNER_MODE_STORAGE_KEY) continue;
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    try {
      const decoded = decodeURIComponent(rawVal);
      return normalizeScannerInputMode(decoded);
    } catch {
      return normalizeScannerInputMode(rawVal);
    }
  }
  return null;
}

export function buildScannerModeCookieHeader(mode: ScannerInputMode): string {
  return `${SCANNER_MODE_STORAGE_KEY}=${mode}; path=/; max-age=${SCANNER_MODE_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax`;
}

/**
 * FASE 117-TER: Scrive la sola preferenza hardware `'gun' | 'camera'` sia in `localStorage`
 * sia in un cookie locale leggero di backup (1 anno, `path=/; SameSite=Lax`).
 */
export function writePersistedScannerMode(
  mode: ScannerInputMode,
  env?: ScannerPersistenceEnv
): void {
  const normalized = normalizeScannerInputMode(mode);
  if (!normalized) return;

  const { storage, cookieDoc } = resolveDefaultPersistenceEnv(env);

  if (storage) {
    try {
      storage.setItem(SCANNER_MODE_STORAGE_KEY, normalized);
    } catch {
      // ignora storage bloccato (es. navigazione privata / WebView restrittiva)
    }
  }

  if (cookieDoc) {
    try {
      cookieDoc.cookie = buildScannerModeCookieHeader(normalized);
    } catch {
      // ignora cookie bloccati
    }
  }
}

/**
 * FASE 117-TER: Legge la preferenza hardware `'gun' | 'camera'` con doppia persistenza:
 * 1) `localStorage` (`prodfast_scanner_mode_v1`)
 * 2) fallback cookie locale (`prodfast_scanner_mode_v1=...`) con ripristino automatico su `localStorage`.
 * Se nessuno dei due è valorizzato, restituisce `'camera'` SENZA scrivere nulla su storage/cookie.
 */
export function readPersistedScannerMode(env?: ScannerPersistenceEnv): ScannerInputMode {
  const { storage, cookieDoc } = resolveDefaultPersistenceEnv(env);

  let fromStorage: ScannerInputMode | null = null;
  if (storage) {
    try {
      fromStorage = normalizeScannerInputMode(storage.getItem(SCANNER_MODE_STORAGE_KEY));
    } catch {
      fromStorage = null;
    }
  }

  let fromCookie: ScannerInputMode | null = null;
  if (cookieDoc) {
    try {
      fromCookie = parseScannerModeFromCookieString(cookieDoc.cookie);
    } catch {
      fromCookie = null;
    }
  }

  if (fromStorage) {
    if (cookieDoc && fromCookie !== fromStorage) {
      try {
        cookieDoc.cookie = buildScannerModeCookieHeader(fromStorage);
      } catch {
        // ignora cookie bloccati
      }
    }
    return fromStorage;
  }

  if (fromCookie) {
    if (storage) {
      try {
        storage.setItem(SCANNER_MODE_STORAGE_KEY, fromCookie);
      } catch {
        // ignora storage bloccato
      }
    }
    return fromCookie;
  }

  return 'camera';
}

/**
 * FASE 117-TER: Svuota i dati di sessione in `localStorage` al logout/cambio operatore
 * preservando e ripristinando sempre le preferenze hardware del dispositivo
 * (`prodfast_scanner_mode_v1`, `prodfast_last_login_target`, `theme`).
 */
export function clearStoragePreservingDevicePrefs(
  storage?: ScannerStorageLike | null,
  options?: {
    keysToPreserve?: readonly string[];
    cookieDoc?: ScannerDocumentCookieLike | null;
  }
): void {
  const targetStorage =
    storage !== undefined
      ? storage
      : typeof window !== 'undefined'
        ? (() => {
            try {
              return window.localStorage ?? null;
            } catch {
              return null;
            }
          })()
        : null;

  if (!targetStorage) return;

  const keysToPreserve = options?.keysToPreserve ?? PRESERVED_DEVICE_STORAGE_KEYS;
  const cookieDoc =
    options?.cookieDoc !== undefined
      ? options.cookieDoc
      : typeof document !== 'undefined'
        ? document
        : null;

  const preservedValues = new Map<string, string>();
  for (const key of keysToPreserve) {
    try {
      const value = targetStorage.getItem(key);
      if (value !== null) {
        preservedValues.set(key, value);
      }
    } catch {
      // ignora errori di lettura
    }
  }

  if (!preservedValues.has(SCANNER_MODE_STORAGE_KEY) && cookieDoc) {
    try {
      const fromCookie = parseScannerModeFromCookieString(cookieDoc.cookie);
      if (fromCookie) {
        preservedValues.set(SCANNER_MODE_STORAGE_KEY, fromCookie);
      }
    } catch {
      // ignora
    }
  }

  try {
    targetStorage.clear?.();
  } catch {
    // ignora errori di clear
  }

  for (const [key, value] of preservedValues.entries()) {
    try {
      targetStorage.setItem(key, value);
    } catch {
      // ignora errori di scrittura
    }
  }
}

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

