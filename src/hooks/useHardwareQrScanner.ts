'use client';

import * as React from 'react';
import {
  HidBurstTracker,
  createScannerPriorityRegistry,
  SCANNER_MODE_STORAGE_KEY,
  LAST_LOGIN_TARGET_STORAGE_KEY,
  PRESERVED_DEVICE_STORAGE_KEYS,
  readPersistedScannerMode,
  writePersistedScannerMode,
  clearStoragePreservingDevicePrefs,
  type ScannerInputMode,
  type ScannerPersistenceEnv,
} from '@/lib/qr-scanner-utils';

export {
  SCANNER_MODE_STORAGE_KEY,
  LAST_LOGIN_TARGET_STORAGE_KEY,
  PRESERVED_DEVICE_STORAGE_KEYS,
  readPersistedScannerMode,
  writePersistedScannerMode,
  clearStoragePreservingDevicePrefs,
  type ScannerInputMode,
  type ScannerPersistenceEnv,
};

export const SCANNER_MODE_CHANGED_EVENT = 'prodfast:scanner-mode-changed';
export const HID_SCAN_EVENT = 'prodfast:hid-scan';

const globalBurstTracker = new HidBurstTracker({
  maxInterKeyMs: 80,
  maxTerminatorDelayMs: 120,
  minLength: 3,
});
const globalScannerRegistry = createScannerPriorityRegistry();

let activeSubscribersCount = 0;
let isWindowListenerAttached = false;
let subscriberAutoId = 1;
let sharedAudioCtx: AudioContext | null = null;
const scannerModeStoreListeners = new Set<() => void>();

function notifyScannerModeListeners(): void {
  for (const listener of scannerModeStoreListeners) {
    try {
      listener();
    } catch {
      // ignora errori nei singoli subscriber React
    }
  }
}

export function getScannerMode(): ScannerInputMode {
  return readPersistedScannerMode();
}

export function setScannerMode(mode: ScannerInputMode): void {
  writePersistedScannerMode(mode);
  notifyScannerModeListeners();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ScannerInputMode>(SCANNER_MODE_CHANGED_EVENT, { detail: mode })
    );
  }
}

/**
 * Feedback acustico sintetico breve (880Hz) senza asset esterni.
 * Racchiuso in try/catch sicuro per non bloccare mai il flusso su browser con audio bloccato.
 */
export function playHardwareScanBeep(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }

    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, sharedAudioCtx.currentTime);

    gain.gain.setValueAtTime(0.08, sharedAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + 0.065);

    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start();
    osc.stop(sharedAudioCtx.currentTime + 0.07);
  } catch {
    // Audio disattivato o bloccato dalle policy del browser: ignora silenziosamente
  }
}

function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.getAttribute('data-hid-passthrough') === 'true') return false;

  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;

  if (tag === 'INPUT') {
    const inputType = (el as HTMLInputElement).type?.toLowerCase() || 'text';
    const nonTextTypes = new Set([
      'button',
      'submit',
      'reset',
      'checkbox',
      'radio',
      'file',
      'image',
      'range',
      'color',
    ]);
    return !nonTextTypes.has(inputType);
  }

  return false;
}

function handleGlobalHidKeyDown(e: KeyboardEvent): void {
  const activeWinner = globalScannerRegistry.getActiveWinner();
  if (!activeWinner) {
    globalBurstTracker.reset();
    return;
  }

  // Non interferisce mai con digitazione in input/textarea/select/contenteditable
  const targetEl = (e.target as Element | null) || (typeof document !== 'undefined' ? document.activeElement : null);
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  if (isEditableElement(activeEl) || isEditableElement(targetEl)) {
    globalBurstTracker.reset();
    return;
  }

  const timestampMs = Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : performance.now();
  const res = globalBurstTracker.feedKey({ key: e.key, timestampMs });

  if (res.type === 'scan') {
    if (res.interceptEvent) {
      e.preventDefault();
      e.stopPropagation();
    }

    const dispatched = globalScannerRegistry.dispatch(res.payload);
    if (dispatched.handled && !dispatched.debounced) {
      playHardwareScanBeep();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent<{ payload: string; timestamp: number }>(HID_SCAN_EVENT, {
            detail: { payload: res.payload, timestamp: Date.now() },
          })
        );
      }
    }
  }
}

function attachGlobalHidListenerIfNeeded(): void {
  if (typeof window === 'undefined' || isWindowListenerAttached) return;
  window.addEventListener('keydown', handleGlobalHidKeyDown, { capture: true });
  isWindowListenerAttached = true;
}

function detachGlobalHidListenerIfUnused(): void {
  if (typeof window === 'undefined' || !isWindowListenerAttached) return;
  if (activeSubscribersCount <= 0) {
    window.removeEventListener('keydown', handleGlobalHidKeyDown, { capture: true });
    isWindowListenerAttached = false;
    globalBurstTracker.reset();
  }
}

function subscribeScannerMode(callback: () => void): () => void {
  scannerModeStoreListeners.add(callback);
  if (typeof window === 'undefined') {
    return () => {
      scannerModeStoreListeners.delete(callback);
    };
  }

  const handleCustom = () => {
    callback();
  };

  const handleStorage = (ev: StorageEvent) => {
    if (ev.key === SCANNER_MODE_STORAGE_KEY || ev.key === null) {
      callback();
    }
  };

  const handlePageShow = () => {
    callback();
  };

  const handleVisibility = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      callback();
    }
  };

  window.addEventListener(SCANNER_MODE_CHANGED_EVENT, handleCustom);
  window.addEventListener('storage', handleStorage);
  window.addEventListener('pageshow', handlePageShow);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }

  return () => {
    scannerModeStoreListeners.delete(callback);
    window.removeEventListener(SCANNER_MODE_CHANGED_EVENT, handleCustom);
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener('pageshow', handlePageShow);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
  };
}

function subscribeHydrationNoop(): () => void {
  return () => {};
}

const getHydratedClient = () => true;
const getHydratedServer = () => false;
const getServerScannerSnapshot = (): ScannerInputMode => 'camera';

/**
 * Hook sincronizzato tramite `useSyncExternalStore` per leggere e commutare
 * la preferenza persistente Pistola / Fotocamera del dispositivo senza flash né reset su reload/SSR.
 * Nessun useEffect scrive su storage al mount: le scritture avvengono solo in setMode / toggleMode.
 */
export function useScannerMode() {
  const mode = React.useSyncExternalStore(
    subscribeScannerMode,
    readPersistedScannerMode,
    getServerScannerSnapshot
  );
  const isHydrated = React.useSyncExternalStore(
    subscribeHydrationNoop,
    getHydratedClient,
    getHydratedServer
  );

  const setMode = React.useCallback((nextMode: ScannerInputMode) => {
    setScannerMode(nextMode);
  }, []);

  const toggleMode = React.useCallback(() => {
    const next: ScannerInputMode = getScannerMode() === 'gun' ? 'camera' : 'gun';
    setScannerMode(next);
    return next;
  }, []);

  return {
    mode,
    setMode,
    toggleMode,
    isGunMode: mode === 'gun',
    isHydrated,
    modeReady: isHydrated,
  };
}

export interface UseHardwareQrScannerOptions {
  enabled?: boolean;
  priority?: number;
  debounceMs?: number;
  onScan: (payload: string) => void | Promise<void>;
}

/**
 * Listener globale capture-phase per lettori USB HID (Tera D5100) con priorità LIFO tra modali e pagine.
 * Non apre alcun <input> nascosto -> la tastiera virtuale dei tablet non si apre mai.
 */
export function useHardwareQrScanner({
  enabled = true,
  priority = 0,
  debounceMs = 800,
  onScan,
}: UseHardwareQrScannerOptions) {
  const subscriberIdRef = React.useRef<string>('');
  if (!subscriberIdRef.current) {
    subscriberIdRef.current = `hid-sub-${subscriberAutoId++}`;
  }

  const onScanRef = React.useRef(onScan);
  onScanRef.current = onScan;

  React.useEffect(() => {
    const id = subscriberIdRef.current;
    activeSubscribersCount++;
    attachGlobalHidListenerIfNeeded();

    const unregister = globalScannerRegistry.register({
      id,
      priority,
      enabled,
      debounceMs,
      onScan: (payload) => onScanRef.current(payload),
    });

    return () => {
      unregister();
      activeSubscribersCount = Math.max(0, activeSubscribersCount - 1);
      detachGlobalHidListenerIfUnused();
    };
    // Registrato al mount e aggiornato tramite .update() sotto
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    globalScannerRegistry.update({
      id: subscriberIdRef.current,
      priority,
      enabled,
      debounceMs,
      onScan: (payload) => onScanRef.current(payload),
    });
  }, [priority, enabled, debounceMs]);
}

