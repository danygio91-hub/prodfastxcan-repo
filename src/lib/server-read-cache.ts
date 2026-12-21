export interface CachedReadEntry<T> {
  value: T;
  expiresAt: number;
}

export interface ServerReadCacheOptions {
  now?: () => number;
}

export const SERVER_CACHE_KEYS = {
  REORDER_ALERTS: 'warehouse:reorder-alerts',
  OPERATIONAL_METRICS_SNAPSHOT: 'warehouse:operational-metrics-snapshot',
  RAW_MATERIALS_LOOKUP: 'warehouse:raw-materials-lookup-index',
} as const;

export const REORDER_ALERTS_CACHE_TTL_MS = 5 * 60 * 1000;
export const OPERATIONAL_METRICS_CACHE_TTL_MS = 60 * 1000;
export const RAW_MATERIALS_LOOKUP_CACHE_TTL_MS = 3 * 60 * 1000;

/**
 * Cache in memoria server-side con TTL e deduplica delle chiamate concorrenti in-flight.
 * Traccia la generazione per chiave così un'invalidazione avvenuta mentre una fetch è in volo
 * non lascia dati obsoleti in cache al termine della Promise precedente.
 */
export class ServerReadCache {
  private readonly now: () => number;
  private readonly entries = new Map<string, CachedReadEntry<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly generations = new Map<string, number>();

  constructor(options?: ServerReadCacheOptions) {
    this.now = options?.now ?? (() => Date.now());
  }

  private getGeneration(key: string): number {
    return this.generations.get(key) ?? 0;
  }

  private bumpGeneration(key: string): number {
    const next = this.getGeneration(key) + 1;
    this.generations.set(key, next);
    return next;
  }

  async getOrLoad<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>
  ): Promise<T> {
    const currentNow = this.now();
    const cached = this.entries.get(key);
    if (cached) {
      if (currentNow < cached.expiresAt) {
        return cached.value as T;
      }
      this.entries.delete(key);
    }

    const existingFlight = this.inFlight.get(key);
    if (existingFlight) {
      return existingFlight as Promise<T>;
    }

    const generationAtStart = this.getGeneration(key);
    let flightPromise!: Promise<T>;
    const cleanupInFlight = () => {
      if (this.inFlight.get(key) === flightPromise) {
        this.inFlight.delete(key);
      }
    };

    flightPromise = (async () => {
      const value = await loader();
      if (ttlMs > 0 && this.getGeneration(key) === generationAtStart) {
        this.entries.set(key, {
          value,
          expiresAt: this.now() + ttlMs,
        });
      }
      return value;
    })();

    this.inFlight.set(key, flightPromise);
    void flightPromise.then(cleanupInFlight, cleanupInFlight);
    return flightPromise;
  }

  invalidate(key: string): void {
    this.bumpGeneration(key);
    this.entries.delete(key);
    this.inFlight.delete(key);
  }

  invalidateByPrefix(prefix: string): void {
    const matchedKeys = new Set<string>();
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) matchedKeys.add(key);
    }
    for (const key of this.inFlight.keys()) {
      if (key.startsWith(prefix)) matchedKeys.add(key);
    }
    for (const key of matchedKeys) {
      this.invalidate(key);
    }
  }

  clear(): void {
    const allKeys = new Set<string>([
      ...this.entries.keys(),
      ...this.inFlight.keys(),
      ...this.generations.keys(),
    ]);
    for (const key of allKeys) {
      this.bumpGeneration(key);
    }
    this.entries.clear();
    this.inFlight.clear();
  }

  getStats(): { cacheSize: number; inFlightSize: number } {
    return {
      cacheSize: this.entries.size,
      inFlightSize: this.inFlight.size,
    };
  }
}

const globalCacheHolder = globalThis as typeof globalThis & {
  __pfxServerReadCache?: ServerReadCache;
};

export function getSharedServerReadCache(): ServerReadCache {
  if (!globalCacheHolder.__pfxServerReadCache) {
    globalCacheHolder.__pfxServerReadCache = new ServerReadCache();
  }
  return globalCacheHolder.__pfxServerReadCache;
}

export function getOrLoadServerCache<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>
): Promise<T> {
  return getSharedServerReadCache().getOrLoad(key, ttlMs, loader);
}

export function invalidateServerCache(key: string): void {
  getSharedServerReadCache().invalidate(key);
}

export function invalidateReorderAlertsCache(): void {
  invalidateServerCache(SERVER_CACHE_KEYS.REORDER_ALERTS);
}

export function invalidateOperationalMetricsSnapshotCache(): void {
  invalidateServerCache(SERVER_CACHE_KEYS.OPERATIONAL_METRICS_SNAPSHOT);
}

export function invalidateRawMaterialsLookupCache(): void {
  invalidateServerCache(SERVER_CACHE_KEYS.RAW_MATERIALS_LOOKUP);
}

export function invalidateAllWarehouseMetricCaches(): void {
  invalidateReorderAlertsCache();
  invalidateOperationalMetricsSnapshotCache();
  invalidateRawMaterialsLookupCache();
}

