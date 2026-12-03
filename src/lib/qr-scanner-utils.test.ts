import { describe, it, expect, vi } from 'vitest';
import {
  HidBurstTracker,
  SCANNER_MODE_STORAGE_KEY,
  LAST_LOGIN_TARGET_STORAGE_KEY,
  buildScannerModeCookieHeader,
  clearStoragePreservingDevicePrefs,
  createScannerPriorityRegistry,
  detectUsKeyboardLayoutAnomaly,
  extractOrderPfToken,
  parseJobOrderQr,
  parseOperatorLoginQr,
  parseScannerModeFromCookieString,
  readPersistedScannerMode,
  sanitizeHidScanFrame,
  US_KEYBOARD_LAYOUT_WARNING,
  writePersistedScannerMode,
  type ScannerDocumentCookieLike,
  type ScannerPersistenceEnv,
  type ScannerStorageLike,
} from './qr-scanner-utils';

function simulateHidBurst(
  tracker: HidBurstTracker,
  text: string,
  options: {
    stepMs: number;
    terminator?: 'Enter' | 'Tab';
    terminatorDelayMs?: number;
    modifierMap?: Record<string, string[]>;
  }
) {
  let ts = 1000;
  let lastResult: ReturnType<HidBurstTracker['feedKey']> = { type: 'ignored' };

  for (const ch of text) {
    const mods = options.modifierMap?.[ch] || (ch >= 'A' && ch <= 'Z' ? ['Shift'] : []);
    for (const mod of mods) {
      // I modificatori non devono mai sporcare il buffer né aggiornare il timestamp
      ts += 2;
      const modRes = tracker.feedKey({ key: mod, timestampMs: ts });
      expect(modRes.type).toBe('modifier');
    }

    ts += options.stepMs;
    lastResult = tracker.feedKey({ key: ch, timestampMs: ts });
    expect(lastResult.type).toBe('buffering');
  }

  ts += options.terminatorDelayMs ?? options.stepMs;
  return tracker.feedKey({
    key: options.terminator ?? 'Enter',
    timestampMs: ts,
  });
}

describe('qr-scanner-utils (FASE 117-BIS)', () => {
  it('1. riconosce al 100% raffiche HID a 25ms e 65ms anche con Shift, Control e AltGraph nel mezzo (Enter e Tab)', () => {
    const trackerFast = new HidBurstTracker();
    const loginScan = simulateHidBurst(trackerFast, 'Daniel@Segreta123', {
      stepMs: 25,
      terminator: 'Enter',
      modifierMap: {
        D: ['Shift'],
        '@': ['Control', 'AltGraph'],
        S: ['Shift'],
      },
    });
    expect(loginScan).toEqual({
      type: 'scan',
      payload: 'Daniel@Segreta123',
      interceptEvent: true,
    });

    const trackerMedium = new HidBurstTracker();
    const jobScan = simulateHidBurst(
      trackerMedium,
      '1010/PF@2X240.850.50RRT VIS T7@50',
      {
        stepMs: 65,
        terminator: 'Tab',
        terminatorDelayMs: 90,
        modifierMap: {
          '/': ['Shift'],
          '@': ['Control', 'Alt', 'AltGraph'],
        },
      }
    );
    expect(jobScan).toEqual({
      type: 'scan',
      payload: '1010/PF@2X240.850.50RRT VIS T7@50',
      interceptEvent: true,
    });
  });

  it('2. ignora sempre la digitazione umana lenta (150ms per tasto)', () => {
    const tracker = new HidBurstTracker();
    let ts = 5000;

    for (const ch of 'Daniel@Segreta123') {
      ts += 150;
      tracker.feedKey({ key: ch, timestampMs: ts });
    }
    ts += 150;
    const result = tracker.feedKey({ key: 'Enter', timestampMs: ts });
    expect(result.type).toBe('ignored');
  });

  it('3. parseOperatorLoginQr preserva maiuscole/minuscole della password e rimuove \\r\\n', () => {
    const res = parseOperatorLoginQr('  Daniel  @Segreta_123! \r\n');
    expect(res).toEqual({
      ok: true,
      username: 'daniel',
      password: 'Segreta_123! ',
    });

    const exactPass = parseOperatorLoginQr('Marco.Rossi@AbCdEf99\r\n');
    expect(exactPass).toEqual({
      ok: true,
      username: 'marco.rossi',
      password: 'AbCdEf99',
    });

    expect(parseOperatorLoginQr('')).toMatchObject({ ok: false });
    expect(parseOperatorLoginQr('solo-username')).toMatchObject({ ok: false });
  });

  it('4. parseJobOrderQr, extractOrderPfToken e sanitizeHidScanFrame applicano trim senza perdere spazi interni', () => {
    expect(sanitizeHidScanFrame('1010/PF@2X240.850.50RRT VIS T7@50\r\n\t')).toBe(
      '1010/PF@2X240.850.50RRT VIS T7@50'
    );

    expect(parseJobOrderQr(' 1010/PF @ 2X240.850.50RRT VIS T7 @ 50 \r\n')).toEqual({
      ok: true,
      ordinePF: '1010/PF',
      codice: '2X240.850.50RRT VIS T7',
      qta: '50',
    });

    expect(extractOrderPfToken(' 1010/PF@ART-1@10 \r\n')).toEqual({
      ok: true,
      ordinePF: '1010/PF',
    });
    expect(extractOrderPfToken(' 840/PF ')).toEqual({
      ok: true,
      ordinePF: '840/PF',
    });
  });

  it('5. detectUsKeyboardLayoutAnomaly intercetta 1010-PF"ART"50 e Daniel"Pass123', () => {
    expect(detectUsKeyboardLayoutAnomaly('1010-PF"ART"50')).toBe(US_KEYBOARD_LAYOUT_WARNING);
    expect(detectUsKeyboardLayoutAnomaly('1010-PFòARTò50')).toBe(US_KEYBOARD_LAYOUT_WARNING);
    expect(detectUsKeyboardLayoutAnomaly('Daniel"Pass123')).toBe(US_KEYBOARD_LAYOUT_WARNING);
    expect(detectUsKeyboardLayoutAnomaly('Daniel@Pass123')).toBeNull();
    expect(detectUsKeyboardLayoutAnomaly('1010/PF@2X240.850.50RRT VIS T7@50')).toBeNull();

    expect(parseJobOrderQr('1010-PF"ART"50')).toEqual({
      ok: false,
      error: US_KEYBOARD_LAYOUT_WARNING,
      isLayoutAnomaly: true,
    });
    expect(parseOperatorLoginQr('Daniel"Pass123')).toEqual({
      ok: false,
      error: US_KEYBOARD_LAYOUT_WARNING,
      isLayoutAnomaly: true,
    });
  });

  it('6. registro a pila prioritaria: modale priority 30 cattura la sparata bloccando priority 0 sotto, con debounce 800ms', () => {
    const registry = createScannerPriorityRegistry();
    const baseHandler = vi.fn();
    const modalHandler = vi.fn();

    registry.register({
      id: 'base-page',
      priority: 0,
      enabled: true,
      onScan: baseHandler,
    });
    const unsubModal = registry.register({
      id: 'association-dialog',
      priority: 30,
      enabled: true,
      onScan: modalHandler,
    });

    const first = registry.dispatch('BOB-CU-015', 10000);
    expect(first).toEqual({
      handled: true,
      subscriberId: 'association-dialog',
      debounced: false,
    });
    expect(modalHandler).toHaveBeenCalledTimes(1);
    expect(modalHandler).toHaveBeenCalledWith('BOB-CU-015');
    expect(baseHandler).not.toHaveBeenCalled();

    // Debounce anti-doppia-sparata entro 800ms sullo stesso payload
    const duplicate = registry.dispatch('BOB-CU-015', 10300);
    expect(duplicate).toEqual({
      handled: true,
      subscriberId: 'association-dialog',
      debounced: true,
    });
    expect(modalHandler).toHaveBeenCalledTimes(1);

    // Oltre 800ms o dopo chiusura modale, torna attivo il listener sottostante
    unsubModal();
    const afterClose = registry.dispatch('1010/PF@ART@10', 10900);
    expect(afterClose).toEqual({
      handled: true,
      subscriberId: 'base-page',
      debounced: false,
    });
    expect(baseHandler).toHaveBeenCalledTimes(1);
    expect(baseHandler).toHaveBeenCalledWith('1010/PF@ART@10');
  });
});

function createMockScannerPersistenceEnv(): {
  env: ScannerPersistenceEnv;
  store: Map<string, string>;
  cookieMap: Map<string, string>;
  storage: ScannerStorageLike;
  cookieDoc: ScannerDocumentCookieLike;
  setItemSpy: ReturnType<typeof vi.fn>;
} {
  const store = new Map<string, string>();
  const cookieMap = new Map<string, string>();
  const setItemSpy = vi.fn((key: string, value: string) => {
    store.set(key, value);
  });

  const storage: ScannerStorageLike = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: setItemSpy,
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };

  const cookieDoc: ScannerDocumentCookieLike = {
    get cookie() {
      return Array.from(cookieMap.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    },
    set cookie(header: string) {
      const firstSegment = String(header || '').split(';')[0] || '';
      const eqIdx = firstSegment.indexOf('=');
      if (eqIdx === -1) return;
      const name = firstSegment.slice(0, eqIdx).trim();
      const value = firstSegment.slice(eqIdx + 1).trim();
      if (/max-age\s*=\s*0/i.test(header)) {
        cookieMap.delete(name);
      } else {
        cookieMap.set(name, value);
      }
    },
  };

  return {
    env: { storage, cookieDoc },
    store,
    cookieMap,
    storage,
    cookieDoc,
    setItemSpy,
  };
}

describe('persistenza modalità scanner (FASE 117-TER)', () => {
  it("1. writePersistedScannerMode('gun') salva in localStorage e cookie (1 anno) e sopravvive a un rimount/reload", () => {
    const mock = createMockScannerPersistenceEnv();

    expect(buildScannerModeCookieHeader('gun')).toBe(
      `${SCANNER_MODE_STORAGE_KEY}=gun; path=/; max-age=31536000; SameSite=Lax`
    );

    writePersistedScannerMode('gun', mock.env);

    expect(mock.store.get(SCANNER_MODE_STORAGE_KEY)).toBe('gun');
    expect(parseScannerModeFromCookieString(mock.cookieDoc.cookie)).toBe('gun');

    // Simula un rimount / cambio pagina / F5 leggendo dal nuovo environment sugli stessi store
    expect(readPersistedScannerMode(mock.env)).toBe('gun');
  });

  it("2. sopravvivenza se localStorage viene svuotato: readPersistedScannerMode recupera 'gun' dal cookie e ripristina localStorage", () => {
    const mock = createMockScannerPersistenceEnv();
    writePersistedScannerMode('gun', mock.env);

    // Simula cancellazione di localStorage da pulizia esterna / WebView
    mock.store.clear();
    expect(mock.store.has(SCANNER_MODE_STORAGE_KEY)).toBe(false);

    const recovered = readPersistedScannerMode(mock.env);
    expect(recovered).toBe('gun');
    expect(mock.store.get(SCANNER_MODE_STORAGE_KEY)).toBe('gun');
  });

  it("3. sopravvivenza se il cookie viene cancellato mentre localStorage ha 'gun': ripristina il cookie", () => {
    const mock = createMockScannerPersistenceEnv();
    writePersistedScannerMode('gun', mock.env);

    mock.cookieMap.clear();
    expect(parseScannerModeFromCookieString(mock.cookieDoc.cookie)).toBeNull();

    const mode = readPersistedScannerMode(mock.env);
    expect(mode).toBe('gun');
    expect(parseScannerModeFromCookieString(mock.cookieDoc.cookie)).toBe('gun');
  });

  it("4. stato vergine restituisce 'camera' senza scrivere valori di default su localStorage o cookie", () => {
    const mock = createMockScannerPersistenceEnv();

    expect(readPersistedScannerMode(mock.env)).toBe('camera');
    expect(mock.setItemSpy).not.toHaveBeenCalled();
    expect(mock.store.size).toBe(0);
    expect(mock.cookieMap.size).toBe(0);

    // Commutazione esplicita gun -> camera aggiorna entrambi
    writePersistedScannerMode('gun', mock.env);
    expect(readPersistedScannerMode(mock.env)).toBe('gun');
    writePersistedScannerMode('camera', mock.env);
    expect(readPersistedScannerMode(mock.env)).toBe('camera');
    expect(mock.store.get(SCANNER_MODE_STORAGE_KEY)).toBe('camera');
    expect(parseScannerModeFromCookieString(mock.cookieDoc.cookie)).toBe('camera');
  });

  it('5. clearStoragePreservingDevicePrefs al logout pulisce la sessione ma preserva prodfast_scanner_mode_v1, target login e tema', () => {
    const mock = createMockScannerPersistenceEnv();
    writePersistedScannerMode('gun', mock.env);
    mock.store.set(LAST_LOGIN_TARGET_STORAGE_KEY, '/scan-job');
    mock.store.set('theme', 'dark');
    mock.store.set('prodtime_tracker_auth', '{"id":"op-1"}');
    mock.store.set('last_login_timestamp', '1733220000000');
    mock.store.set('login_redirect_path', '/scan-job');
    mock.store.set('prodtime_tracker_active_material_sessions_op1', '["sess-1"]');

    clearStoragePreservingDevicePrefs(mock.storage, { cookieDoc: mock.cookieDoc });

    expect(mock.store.get(SCANNER_MODE_STORAGE_KEY)).toBe('gun');
    expect(mock.store.get(LAST_LOGIN_TARGET_STORAGE_KEY)).toBe('/scan-job');
    expect(mock.store.get('theme')).toBe('dark');

    expect(mock.store.has('prodtime_tracker_auth')).toBe(false);
    expect(mock.store.has('last_login_timestamp')).toBe(false);
    expect(mock.store.has('login_redirect_path')).toBe(false);
    expect(mock.store.has('prodtime_tracker_active_material_sessions_op1')).toBe(false);

    // Anche se localStorage era privo della chiave prima del clear, la recupera dal cookie backup
    mock.store.delete(SCANNER_MODE_STORAGE_KEY);
    clearStoragePreservingDevicePrefs(mock.storage, { cookieDoc: mock.cookieDoc });
    expect(mock.store.get(SCANNER_MODE_STORAGE_KEY)).toBe('gun');
    expect(readPersistedScannerMode(mock.env)).toBe('gun');
  });
});

