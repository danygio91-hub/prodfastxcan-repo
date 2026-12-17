import { describe, it, expect, vi } from 'vitest';
import {
  ServerReadCache,
  SERVER_CACHE_KEYS,
  getSharedServerReadCache,
  getOrLoadServerCache,
  invalidateReorderAlertsCache,
  invalidateOperationalMetricsSnapshotCache,
  invalidateAllWarehouseMetricCaches,
} from './server-read-cache';

describe('ServerReadCache (FASE 147)', () => {
  it('esegue il loader una sola volta per hit entro TTL e deduplica richieste concorrenti allo stesso millisecondo', async () => {
    let nowMs = 1_000_000;
    const cache = new ServerReadCache({ now: () => nowMs });

    let resolveLoader!: (val: { count: number }) => void;
    const loader = vi.fn(
      () =>
        new Promise<{ count: number }>((resolve) => {
          resolveLoader = resolve;
        })
    );

    const p1 = cache.getOrLoad('test-key', 60_000, loader);
    const p2 = cache.getOrLoad('test-key', 60_000, loader);
    const p3 = cache.getOrLoad('test-key', 60_000, loader);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(cache.getStats().inFlightSize).toBe(1);

    resolveLoader({ count: 42 });
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toEqual({ count: 42 });
    expect(r2).toEqual({ count: 42 });
    expect(r3).toEqual({ count: 42 });
    expect(cache.getStats().inFlightSize).toBe(0);
    expect(cache.getStats().cacheSize).toBe(1);

    // Chiamata successiva entro TTL: usa la cache senza richiamare il loader
    nowMs += 59_999;
    const r4 = await cache.getOrLoad('test-key', 60_000, loader);
    expect(r4).toEqual({ count: 42 });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('riesegue il loader dopo la scadenza del TTL', async () => {
    let nowMs = 10_000;
    const cache = new ServerReadCache({ now: () => nowMs });
    let seq = 0;
    const loader = vi.fn(async () => ({ version: ++seq }));

    const first = await cache.getOrLoad('ttl-key', 300_000, loader);
    expect(first).toEqual({ version: 1 });
    expect(loader).toHaveBeenCalledTimes(1);

    // Subito prima della scadenza (299.999 ms): cache hit
    nowMs += 299_999;
    const stillValid = await cache.getOrLoad('ttl-key', 300_000, loader);
    expect(stillValid).toEqual({ version: 1 });
    expect(loader).toHaveBeenCalledTimes(1);

    // Alla scadenza esatta (300.000 ms): cache scaduta -> ricarica
    nowMs += 1;
    const refreshed = await cache.getOrLoad('ttl-key', 300_000, loader);
    expect(refreshed).toEqual({ version: 2 });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('invalida immediatamente la cache (incluso protezione da write stale in-flight)', async () => {
    const nowMs = 50_000;
    const cache = new ServerReadCache({ now: () => nowMs });
    const loader = vi.fn(async () => 'v1');

    expect(await cache.getOrLoad('inv-key', 60_000, loader)).toBe('v1');
    expect(loader).toHaveBeenCalledTimes(1);

    cache.invalidate('inv-key');
    expect(cache.getStats().cacheSize).toBe(0);

    const loader2 = vi.fn(async () => 'v2');
    expect(await cache.getOrLoad('inv-key', 60_000, loader2)).toBe('v2');
    expect(loader2).toHaveBeenCalledTimes(1);

    // Test invalidazione mentre una fetch è ancora in-flight: non deve avvelenare la cache
    cache.clear();
    let resolveStale!: (val: string) => void;
    const staleLoader = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveStale = resolve;
        })
    );
    const stalePromise = cache.getOrLoad('race-key', 60_000, staleLoader);
    cache.invalidate('race-key');

    const freshLoader = vi.fn(async () => 'fresh-value');
    const freshResult = await cache.getOrLoad('race-key', 60_000, freshLoader);
    expect(freshResult).toBe('fresh-value');

    resolveStale('stale-value');
    expect(await stalePromise).toBe('stale-value');
    // La cache deve contenere il valore fresco e non quello stantio
    expect(await cache.getOrLoad('race-key', 60_000, vi.fn(async () => 'unexpected'))).toBe('fresh-value');
  });

  it('non mette in cache errori del loader e riprova alla chiamata successiva', async () => {
    const cache = new ServerReadCache({ now: () => 1_000 });
    const failingLoader = vi.fn(async () => {
      throw new Error('Firestore transient error');
    });

    await expect(cache.getOrLoad('err-key', 60_000, failingLoader)).rejects.toThrow('Firestore transient error');
    expect(cache.getStats().cacheSize).toBe(0);
    expect(cache.getStats().inFlightSize).toBe(0);

    const recoveringLoader = vi.fn(async () => 'ok');
    expect(await cache.getOrLoad('err-key', 60_000, recoveringLoader)).toBe('ok');
  });

  it('espone helper condivisi di invalidazione per ReorderAlerts e OperationalMetricsSnapshot', async () => {
    getSharedServerReadCache().clear();

    let alertsCalls = 0;
    let snapshotCalls = 0;

    await getOrLoadServerCache(SERVER_CACHE_KEYS.REORDER_ALERTS, 300_000, async () => {
      alertsCalls += 1;
      return [{ code: 'MAT-1' }];
    });
    await getOrLoadServerCache(SERVER_CACHE_KEYS.OPERATIONAL_METRICS_SNAPSHOT, 60_000, async () => {
      snapshotCalls += 1;
      return { jobs: 10 };
    });

    invalidateReorderAlertsCache();
    await getOrLoadServerCache(SERVER_CACHE_KEYS.REORDER_ALERTS, 300_000, async () => {
      alertsCalls += 1;
      return [{ code: 'MAT-2' }];
    });
    // Operational snapshot ancora valido
    await getOrLoadServerCache(SERVER_CACHE_KEYS.OPERATIONAL_METRICS_SNAPSHOT, 60_000, async () => {
      snapshotCalls += 1;
      return { jobs: 99 };
    });

    expect(alertsCalls).toBe(2);
    expect(snapshotCalls).toBe(1);

    invalidateOperationalMetricsSnapshotCache();
    await getOrLoadServerCache(SERVER_CACHE_KEYS.OPERATIONAL_METRICS_SNAPSHOT, 60_000, async () => {
      snapshotCalls += 1;
      return { jobs: 20 };
    });
    expect(snapshotCalls).toBe(2);

    invalidateAllWarehouseMetricCaches();
    expect(getSharedServerReadCache().getStats().cacheSize).toBe(0);
  });
});

