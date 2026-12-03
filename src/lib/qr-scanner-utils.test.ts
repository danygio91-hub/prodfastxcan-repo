import { describe, it, expect, vi } from 'vitest';
import {
  HidBurstTracker,
  createScannerPriorityRegistry,
  detectUsKeyboardLayoutAnomaly,
  extractOrderPfToken,
  parseJobOrderQr,
  parseOperatorLoginQr,
  sanitizeHidScanFrame,
  US_KEYBOARD_LAYOUT_WARNING,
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
