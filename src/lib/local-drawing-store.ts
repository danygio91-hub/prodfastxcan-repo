import * as React from 'react';

export const SUPPORTED_DRAWING_EXTENSIONS_REGEX = /\.(png|jpe?g|webp)$/i;
export const LOCAL_DRAWINGS_CHANGED_EVENT = 'prodfast:local-drawings-changed';

const DB_NAME = 'prodfast-local-drawings-db';
const DB_VERSION = 1;
const STORE_NAME = 'handles';
const HANDLE_KEY = 'default_drawing_folder';
const LRU_CACHE_MAX_ENTRIES = 120;

const EXTENSION_PRIORITY: Record<string, number> = {
  png: 4,
  webp: 3,
  jpg: 2,
  jpeg: 1,
};

export type LocalDrawingFolderStatus =
  | 'disconnected'
  | 'needs_permission'
  | 'connected'
  | 'unsupported';

export type LocalDrawingMatchKind = 'exact' | 'windows_safe' | 'revision_fallback';

export interface LocalDrawingFolderState {
  status: LocalDrawingFolderStatus;
  folderName: string | null;
  fileCount: number;
  lastIndexedAt: number | null;
}

export interface LocalDrawingMatchDetail {
  fileName: string;
  matchKind: LocalDrawingMatchKind;
}

export interface LocalDrawingInspectResult {
  matchedFileName: string | null;
  matchKind: LocalDrawingMatchKind | null;
  dataUrl: string | null;
}

/** Verifica se il nome file ha un'estensione immagine supportata (.png, .jpg, .jpeg, .webp). */
export function isSupportedDrawingFileName(fileName: string): boolean {
  const trimmed = String(fileName || '').trim();
  if (!trimmed) return false;
  return SUPPORTED_DRAWING_EXTENSIONS_REGEX.test(trimmed);
}

/** Estrae il basename senza estensione immagine supportata, eseguendo il trim esterno. */
export function extractDrawingBaseName(fileName: string): string | null {
  const trimmed = String(fileName || '').trim();
  if (!trimmed || !SUPPORTED_DRAWING_EXTENSIONS_REGEX.test(trimmed)) {
    return null;
  }
  const base = trimmed.replace(SUPPORTED_DRAWING_EXTENSIONS_REGEX, '').trim();
  return base || null;
}

function getExtensionPriority(fileName: string): number {
  const match = String(fileName || '').trim().match(/\.([a-z0-9]+)$/i);
  if (!match) return 0;
  return EXTENSION_PRIORITY[match[1].toLowerCase()] ?? 0;
}

/**
 * Accetta esclusivamente veri suffissi di revisione CAD/PDM (es. A, B, AA, AB, AD, 1, 12, REV_A, REV-02),
 * escludendo varianti costruttive come R1691.
 */
export function isValidRevisionSuffix(suffix: string): boolean {
  const clean = String(suffix || '').trim();
  if (!clean) return false;
  return /^(?:[A-Z]{1,2}|\d{1,2}|REV[_-]?[A-Z0-9]{1,3})$/i.test(clean);
}

/**
 * Confronta due suffissi di revisione:
 * - per codici alfabetici puri (es. AA, AB, AD, Z) confronta prima la lunghezza (AA > Z) poi lessicograficamente;
 * - altrimenti confronto lessicografico uppercase deterministico.
 */
export function compareRevisionSuffixes(a: string, b: string): number {
  const upperA = String(a || '').trim().toUpperCase();
  const upperB = String(b || '').trim().toUpperCase();
  if (upperA === upperB) return 0;

  const isAlphaA = /^[A-Z]{1,2}$/.test(upperA);
  const isAlphaB = /^[A-Z]{1,2}$/.test(upperB);
  if (isAlphaA && isAlphaB) {
    if (upperA.length !== upperB.length) {
      return upperA.length - upperB.length;
    }
    return upperA < upperB ? -1 : 1;
  }

  return upperA < upperB ? -1 : 1;
}

function buildWindowsSafeVariants(upperCode: string): string[] {
  const variants: string[] = [];
  const seen = new Set<string>([upperCode]);

  const addIfNovel = (candidate: string) => {
    const trimmed = candidate.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      variants.push(trimmed);
    }
  };

  if (/[\/\\]/.test(upperCode)) {
    addIfNovel(upperCode.replace(/[\/\\]+/g, '_'));
    addIfNovel(upperCode.replace(/[\/\\]+/g, '-'));
    addIfNovel(upperCode.replace(/[\/\\]+/g, ' ').replace(/\s+/g, ' '));
  }

  if (/\s{2,}/.test(upperCode)) {
    addIfNovel(upperCode.replace(/\s+/g, ' '));
  }

  return variants;
}

function pickHigherPriorityExtension(current: string | null, candidate: string): string {
  if (!current) return candidate;
  const prioDiff = getExtensionPriority(candidate) - getExtensionPriority(current);
  if (prioDiff !== 0) {
    return prioDiff > 0 ? candidate : current;
  }
  return candidate.toUpperCase() < current.toUpperCase() ? candidate : current;
}

/**
 * Motore puro a 3 livelli di priorità per abbinare `articleCode` ai file presenti nella cartella locale:
 * 1. Match esatto (case-insensitive, trim, preserva spazi interni e distingue varianti come `_R1691`).
 * 2. Match Windows-safe (`/` o `\` sostituiti con `_`, `-` o spazio).
 * 3. Fallback revisione `<codice>_<REV>` (solo se 1 e 2 non danno risultati), scegliendo la revisione più alta.
 */
export function matchLocalDrawingDetail(
  articleCode: string,
  fileNames: Iterable<string>
): LocalDrawingMatchDetail | null {
  const cleanCode = String(articleCode || '').trim();
  if (!cleanCode) return null;
  const upperCode = cleanCode.toUpperCase();

  const indexed: Array<{ fileName: string; baseUpper: string }> = [];
  for (const rawName of fileNames) {
    const base = extractDrawingBaseName(rawName);
    if (!base) continue;
    indexed.push({ fileName: rawName, baseUpper: base.toUpperCase() });
  }

  if (indexed.length === 0) return null;

  // Livello 1: Match esatto
  let bestExact: string | null = null;
  for (const entry of indexed) {
    if (entry.baseUpper === upperCode) {
      bestExact = pickHigherPriorityExtension(bestExact, entry.fileName);
    }
  }
  if (bestExact) {
    return { fileName: bestExact, matchKind: 'exact' };
  }

  // Livello 2: Match Windows-safe
  const windowsVariants = buildWindowsSafeVariants(upperCode);
  if (windowsVariants.length > 0) {
    let bestWinSafe: string | null = null;
    for (const variant of windowsVariants) {
      for (const entry of indexed) {
        if (entry.baseUpper === variant) {
          bestWinSafe = pickHigherPriorityExtension(bestWinSafe, entry.fileName);
        }
      }
      if (bestWinSafe) {
        return { fileName: bestWinSafe, matchKind: 'windows_safe' };
      }
    }
  }

  // Livello 3: Fallback suffisso revisione (<codice>_<REV>)
  const prefixes = [upperCode, ...windowsVariants];
  let bestRevCandidate: { fileName: string; rev: string } | null = null;

  for (const prefix of prefixes) {
    const requiredStart = `${prefix}_`;
    for (const entry of indexed) {
      if (!entry.baseUpper.startsWith(requiredStart)) continue;
      const rev = entry.baseUpper.slice(requiredStart.length).trim();
      if (!isValidRevisionSuffix(rev)) continue;

      if (!bestRevCandidate) {
        bestRevCandidate = { fileName: entry.fileName, rev };
      } else {
        const cmp = compareRevisionSuffixes(rev, bestRevCandidate.rev);
        if (cmp > 0) {
          bestRevCandidate = { fileName: entry.fileName, rev };
        } else if (cmp === 0) {
          const picked = pickHigherPriorityExtension(bestRevCandidate.fileName, entry.fileName);
          bestRevCandidate = { fileName: picked, rev: bestRevCandidate.rev };
        }
      }
    }
    if (bestRevCandidate) break;
  }

  if (bestRevCandidate) {
    return { fileName: bestRevCandidate.fileName, matchKind: 'revision_fallback' };
  }

  return null;
}

/** Restituisce il nome file abbinato nella cartella locale oppure `null`. */
export function matchLocalDrawingFileName(
  articleCode: string,
  fileNames: Iterable<string>
): string | null {
  return matchLocalDrawingDetail(articleCode, fileNames)?.fileName ?? null;
}

// =========================================================================
// Singleton browser: File System Access API + IndexedDB + Cache LRU DataURL
// =========================================================================

let currentDirHandle: any | null = null;
const fileHandlesByName = new Map<string, any>();
const lruDataUrlCache = new Map<string, string>();
const listeners = new Set<(state: LocalDrawingFolderState) => void>();

let currentState: LocalDrawingFolderState = {
  status: 'disconnected',
  folderName: null,
  fileCount: 0,
  lastIndexedAt: null,
};

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as any).showDirectoryPicker === 'function' &&
    typeof indexedDB !== 'undefined'
  );
}

function notifyStateChange(nextState: LocalDrawingFolderState): LocalDrawingFolderState {
  currentState = nextState;
  listeners.forEach((listener) => {
    try {
      listener(nextState);
    } catch {
      // ignora errori dei subscriber
    }
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<LocalDrawingFolderState>(LOCAL_DRAWINGS_CHANGED_EVENT, {
        detail: nextState,
      })
    );
  }
  return nextState;
}

function openHandlesDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Errore apertura IndexedDB'));
  });
}

async function readSavedHandleFromIdb(): Promise<any | null> {
  if (!isFileSystemAccessSupported()) return null;
  let db: IDBDatabase | null = null;
  try {
    db = await openHandlesDb();
    return await new Promise<any | null>((resolve, reject) => {
      const tx = db!.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(HANDLE_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

async function writeSavedHandleToIdb(handle: any): Promise<void> {
  if (!isFileSystemAccessSupported()) return;
  const db = await openHandlesDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(handle, HANDLE_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function deleteSavedHandleFromIdb(): Promise<void> {
  if (!isFileSystemAccessSupported()) return;
  const db = await openHandlesDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(HANDLE_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function indexDirectoryHandle(dirHandle: any): Promise<number> {
  fileHandlesByName.clear();
  for await (const entry of dirHandle.values()) {
    if (entry && entry.kind === 'file' && isSupportedDrawingFileName(entry.name)) {
      fileHandlesByName.set(entry.name, entry);
    }
  }
  return fileHandlesByName.size;
}

function readFileAsDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      resolve(typeof reader.result === 'string' ? reader.result : null);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function setLruCacheEntry(key: string, dataUrl: string): void {
  if (lruDataUrlCache.has(key)) {
    lruDataUrlCache.delete(key);
  } else if (lruDataUrlCache.size >= LRU_CACHE_MAX_ENTRIES) {
    const oldestKey = lruDataUrlCache.keys().next().value;
    if (oldestKey) lruDataUrlCache.delete(oldestKey);
  }
  lruDataUrlCache.set(key, dataUrl);
}

/** Restituisce l'ultimo snapshot noto in memoria senza chiamate asincrone. */
export function getCachedLocalDrawingFolderState(): LocalDrawingFolderState {
  if (!isFileSystemAccessSupported()) {
    return {
      status: 'unsupported',
      folderName: null,
      fileCount: 0,
      lastIndexedAt: null,
    };
  }
  return currentState;
}

/** Verifica in IndexedDB l'esistenza della cartella predefinita e i permessi correnti. */
export async function getLocalDrawingFolderState(): Promise<LocalDrawingFolderState> {
  if (!isFileSystemAccessSupported()) {
    return notifyStateChange({
      status: 'unsupported',
      folderName: null,
      fileCount: 0,
      lastIndexedAt: null,
    });
  }

  const savedHandle = currentDirHandle || (await readSavedHandleFromIdb());
  if (!savedHandle) {
    currentDirHandle = null;
    fileHandlesByName.clear();
    return notifyStateChange({
      status: 'disconnected',
      folderName: null,
      fileCount: 0,
      lastIndexedAt: null,
    });
  }

  currentDirHandle = savedHandle;

  try {
    const perm =
      typeof savedHandle.queryPermission === 'function'
        ? await savedHandle.queryPermission({ mode: 'read' })
        : 'granted';

    if (perm === 'granted') {
      const shouldIndex =
        currentState.status !== 'connected' || currentState.lastIndexedAt === null;
      const count = shouldIndex
        ? await indexDirectoryHandle(savedHandle)
        : fileHandlesByName.size;

      return notifyStateChange({
        status: 'connected',
        folderName: savedHandle.name || 'Cartella locale',
        fileCount: count,
        lastIndexedAt: shouldIndex ? Date.now() : currentState.lastIndexedAt,
      });
    }

    fileHandlesByName.clear();
    return notifyStateChange({
      status: 'needs_permission',
      folderName: savedHandle.name || 'Cartella locale',
      fileCount: 0,
      lastIndexedAt: null,
    });
  } catch {
    fileHandlesByName.clear();
    return notifyStateChange({
      status: 'needs_permission',
      folderName: savedHandle.name || 'Cartella locale',
      fileCount: 0,
      lastIndexedAt: null,
    });
  }
}

/** Apre il selettore cartella di Windows/Chrome e memorizza l'handle come cartella predefinita in IndexedDB. */
export async function connectLocalDrawingFolder(): Promise<{
  state: LocalDrawingFolderState;
  cancelled?: boolean;
}> {
  if (!isFileSystemAccessSupported()) {
    const unsupported = notifyStateChange({
      status: 'unsupported',
      folderName: null,
      fileCount: 0,
      lastIndexedAt: null,
    });
    return { state: unsupported };
  }

  try {
    const handle = await (window as any).showDirectoryPicker({
      id: 'prodfast-odl-drawings',
      mode: 'read',
    });

    await writeSavedHandleToIdb(handle);
    currentDirHandle = handle;
    lruDataUrlCache.clear();
    const count = await indexDirectoryHandle(handle);

    const next = notifyStateChange({
      status: 'connected',
      folderName: handle.name || 'Cartella locale',
      fileCount: count,
      lastIndexedAt: Date.now(),
    });
    return { state: next };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { state: currentState, cancelled: true };
    }
    throw err;
  }
}

/** Riattiva con 1 clic i permessi in lettura sulla cartella predefinita già salvata in IndexedDB. */
export async function reconnectLocalDrawingFolder(): Promise<LocalDrawingFolderState> {
  if (!isFileSystemAccessSupported()) {
    return notifyStateChange({
      status: 'unsupported',
      folderName: null,
      fileCount: 0,
      lastIndexedAt: null,
    });
  }

  const savedHandle = currentDirHandle || (await readSavedHandleFromIdb());
  if (!savedHandle) {
    const connected = await connectLocalDrawingFolder();
    return connected.state;
  }

  currentDirHandle = savedHandle;

  try {
    const perm =
      typeof savedHandle.requestPermission === 'function'
        ? await savedHandle.requestPermission({ mode: 'read' })
        : 'granted';

    if (perm === 'granted') {
      const count = await indexDirectoryHandle(savedHandle);
      return notifyStateChange({
        status: 'connected',
        folderName: savedHandle.name || 'Cartella locale',
        fileCount: count,
        lastIndexedAt: Date.now(),
      });
    }

    fileHandlesByName.clear();
    return notifyStateChange({
      status: 'needs_permission',
      folderName: savedHandle.name || 'Cartella locale',
      fileCount: 0,
      lastIndexedAt: null,
    });
  } catch {
    return currentState;
  }
}

/** Riscansiona la cartella predefinita collegata aggiornando la lista file e il contatore. */
export async function refreshLocalDrawingIndex(): Promise<LocalDrawingFolderState> {
  if (!isFileSystemAccessSupported()) {
    return getCachedLocalDrawingFolderState();
  }

  const savedHandle = currentDirHandle || (await readSavedHandleFromIdb());
  if (!savedHandle) {
    return notifyStateChange({
      status: 'disconnected',
      folderName: null,
      fileCount: 0,
      lastIndexedAt: null,
    });
  }

  currentDirHandle = savedHandle;
  const perm =
    typeof savedHandle.queryPermission === 'function'
      ? await savedHandle.queryPermission({ mode: 'read' })
      : 'granted';

  if (perm !== 'granted') {
    fileHandlesByName.clear();
    return notifyStateChange({
      status: 'needs_permission',
      folderName: savedHandle.name || 'Cartella locale',
      fileCount: 0,
      lastIndexedAt: null,
    });
  }

  const count = await indexDirectoryHandle(savedHandle);
  return notifyStateChange({
    status: 'connected',
    folderName: savedHandle.name || 'Cartella locale',
    fileCount: count,
    lastIndexedAt: Date.now(),
  });
}

/** Rimuove la cartella predefinita da IndexedDB e azzera indice e cache locale. */
export async function disconnectLocalDrawingFolder(): Promise<LocalDrawingFolderState> {
  currentDirHandle = null;
  fileHandlesByName.clear();
  lruDataUrlCache.clear();
  await deleteSavedHandleFromIdb().catch(() => {});

  return notifyStateChange({
    status: isFileSystemAccessSupported() ? 'disconnected' : 'unsupported',
    folderName: null,
    fileCount: 0,
    lastIndexedAt: null,
  });
}

async function resolveFromMatchedFileName(
  matchedFileName: string,
  allowReindexRetry: boolean = true
): Promise<string | null> {
  const fileHandle = fileHandlesByName.get(matchedFileName);
  if (!fileHandle) return null;

  try {
    const file: File = await fileHandle.getFile();
    const cacheKey = `${matchedFileName}__${file.lastModified}__${file.size}`;
    const cached = lruDataUrlCache.get(cacheKey);
    if (cached) {
      setLruCacheEntry(cacheKey, cached);
      return cached;
    }

    const dataUrl = await readFileAsDataUrl(file);
    if (dataUrl) {
      setLruCacheEntry(cacheKey, dataUrl);
    }
    return dataUrl;
  } catch (err: any) {
    if (allowReindexRetry && err?.name === 'NotFoundError' && currentDirHandle) {
      await refreshLocalDrawingIndex().catch(() => {});
      return resolveFromMatchedFileName(matchedFileName, false);
    }
    return null;
  }
}

/**
 * Risolve in DataURL (`data:image/...;base64,...`) il disegno locale abbinato ad `articleCode`.
 * Restituisce `null` se la cartella non è connessa o nessun file corrisponde.
 */
export async function resolveLocalDrawingDataUrl(articleCode: string): Promise<string | null> {
  if (!articleCode || currentState.status !== 'connected' || !currentDirHandle) {
    return null;
  }
  const matched = matchLocalDrawingFileName(articleCode, fileHandlesByName.keys());
  if (!matched) return null;
  return await resolveFromMatchedFileName(matched);
}

/**
 * Risolve in parallelo una lista di codici articolo in una mappa `code -> dataUrl`.
 * A costo 0ms quando la cartella non è collegata.
 */
export async function resolveLocalDrawingsBatch(
  articleCodes: string[]
): Promise<Record<string, string>> {
  if (currentState.status !== 'connected' || !currentDirHandle || !articleCodes.length) {
    return {};
  }

  const uniqueCodes = Array.from(
    new Set(articleCodes.map((c) => String(c || '').trim()).filter(Boolean))
  );
  if (uniqueCodes.length === 0) return {};

  const entries = await Promise.all(
    uniqueCodes.map(async (code) => {
      const dataUrl = await resolveLocalDrawingDataUrl(code);
      return { code, dataUrl };
    })
  );

  const result: Record<string, string> = {};
  for (const { code, dataUrl } of entries) {
    if (!dataUrl) continue;
    result[code] = dataUrl;
    result[code.toUpperCase()] = dataUrl;
  }
  return result;
}

/** Verifica rapida per la UI (Parametri Globali): restituisce file agganciato, tipo di match e DataURL. */
export async function inspectLocalDrawingMatch(
  articleCode: string
): Promise<LocalDrawingInspectResult> {
  if (currentState.status !== 'connected' || !currentDirHandle || !String(articleCode || '').trim()) {
    return { matchedFileName: null, matchKind: null, dataUrl: null };
  }

  const detail = matchLocalDrawingDetail(articleCode, fileHandlesByName.keys());
  if (!detail) {
    return { matchedFileName: null, matchKind: null, dataUrl: null };
  }

  const dataUrl = await resolveFromMatchedFileName(detail.fileName);
  return {
    matchedFileName: detail.fileName,
    matchKind: detail.matchKind,
    dataUrl,
  };
}

/** Hook React sincronizzato sullo stato della cartella predefinita locale. */
export function useLocalDrawingFolder() {
  const [state, setState] = React.useState<LocalDrawingFolderState>(() =>
    getCachedLocalDrawingFolderState()
  );
  const [isBusy, setIsBusy] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const handleUpdate = (next: LocalDrawingFolderState) => {
      if (active) setState(next);
    };

    listeners.add(handleUpdate);
    void getLocalDrawingFolderState().then((initial) => {
      if (active) setState(initial);
    });

    return () => {
      active = false;
      listeners.delete(handleUpdate);
    };
  }, []);

  const connect = React.useCallback(async () => {
    setIsBusy(true);
    try {
      return await connectLocalDrawingFolder();
    } finally {
      setIsBusy(false);
    }
  }, []);

  const reconnect = React.useCallback(async () => {
    setIsBusy(true);
    try {
      return await reconnectLocalDrawingFolder();
    } finally {
      setIsBusy(false);
    }
  }, []);

  const refresh = React.useCallback(async () => {
    setIsBusy(true);
    try {
      return await refreshLocalDrawingIndex();
    } finally {
      setIsBusy(false);
    }
  }, []);

  const disconnect = React.useCallback(async () => {
    setIsBusy(true);
    try {
      return await disconnectLocalDrawingFolder();
    } finally {
      setIsBusy(false);
    }
  }, []);

  return {
    state,
    isBusy,
    connect,
    reconnect,
    refresh,
    disconnect,
  };
}

