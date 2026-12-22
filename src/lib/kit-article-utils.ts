import type {
  Article,
  BillOfMaterialsItem,
  JobOrder,
  KitPosition,
  UnitOfMeasure,
} from '@/types';

export interface KitRawMaterialMeta {
  unitOfMeasure?: UnitOfMeasure;
  requiresCutLength?: boolean;
}

export interface KitGroupedRow extends KitPosition {
  totalQtyForOrder: number;
  totalMmPerKit: number;
  totalMmForOrder: number;
}

export interface KitComponentGroup {
  component: string;
  unit: UnitOfMeasure;
  positionCodes: string[];
  totalPiecesPerKit: number;
  totalPiecesForOrder: number;
  totalMmPerKit: number;
  totalMmForOrder: number;
  rows: KitGroupedRow[];
}

export interface KitDualInstruction {
  mode: 'none' | 'single' | 'split';
  single?: string;
  sx?: string;
  dx?: string;
}

export interface ResolvedJobKitInfo {
  isKit: boolean;
  kitPositions: KitPosition[];
}

function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function normalizeKitComponentCode(code?: string | null): string {
  return String(code ?? '').trim().toUpperCase();
}

export function createEmptyKitPosition(
  positionCode: string,
  component: string = '',
  unit: UnitOfMeasure = 'mt'
): KitPosition {
  return {
    id: `kitpos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    positionCode,
    figureRef: '',
    component: normalizeKitComponentCode(component),
    unit,
    quantityPerKit: 1,
    lunghezzaTaglioMm: undefined,
    drillingSame: true,
    drillingSx: '',
    drillingDx: '',
    markingSame: true,
    markingSx: '',
    markingDx: '',
    note: '',
    scrapPercentage: null,
    drawingUrl: '',
  };
}

/**
 * Confronto naturale alfanumerico su `positionCode` ("1", "2", "10" invece di "1", "10", "2").
 */
export function compareKitPositionCodes(a?: string | null, b?: string | null): number {
  const strA = String(a ?? '').trim();
  const strB = String(b ?? '').trim();
  if (strA === strB) return 0;
  if (!strA) return 1;
  if (!strB) return -1;

  return strA.localeCompare(strB, 'it', { numeric: true, sensitivity: 'base' });
}

/**
 * Restituisce una copia delle posizioni ordinata naturalmente per `positionCode`.
 */
export function sortKitPositions<T extends Pick<KitPosition, 'positionCode'>>(
  positions: readonly T[] | null | undefined
): T[] {
  if (!Array.isArray(positions)) return [];
  return [...positions].sort((a, b) =>
    compareKitPositionCodes(a?.positionCode, b?.positionCode)
  );
}

/**
 * Suggerisce il prossimo `positionCode` numerico progressivo (es. "6" dopo "5").
 */
export function getNextKitPositionCode(
  positions: ReadonlyArray<Pick<KitPosition, 'positionCode'>>
): string {
  let maxNum = 0;
  for (const pos of positions || []) {
    const raw = String(pos?.positionCode ?? '').trim();
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return String(maxNum + 1);
}

/**
 * Formatta istruzioni duali SX/DX (Foratura o Marcatura) senza ripetizioni:
 * - entrambi vuoti -> mode: 'none'
 * - same !== false (o DX vuoto o identico a SX) -> mode: 'single'
 * - same === false e valori diversi -> mode: 'split'
 */
export function formatKitDualInstruction(
  same?: boolean,
  sx?: string | null,
  dx?: string | null
): KitDualInstruction {
  const cleanSx = String(sx ?? '').trim();
  const cleanDx = String(dx ?? '').trim();

  if (same !== false) {
    if (!cleanSx) return { mode: 'none' };
    return { mode: 'single', single: cleanSx };
  }

  if (!cleanSx && !cleanDx) {
    return { mode: 'none' };
  }

  if (cleanSx && cleanDx && cleanSx.toUpperCase() === cleanDx.toUpperCase()) {
    return { mode: 'single', single: cleanSx };
  }

  return {
    mode: 'split',
    sx: cleanSx || '—',
    dx: cleanDx || '—',
  };
}

export interface KitPositionExtrasSummary {
  hasAny: boolean;
  hasFigure: boolean;
  hasDrilling: boolean;
  hasMarking: boolean;
  hasNote: boolean;
  hasDrawing: boolean;
  tags: string[];
}

/**
 * Rileva se una posizione KIT contiene dettagli di lavorazione opzionali
 * (Rif. Fig., Foratura, Marcatura, Note, Disegno posizione).
 */
export function getKitPositionExtrasSummary(
  pos?: Partial<KitPosition> | null
): KitPositionExtrasSummary {
  if (!pos) {
    return {
      hasAny: false,
      hasFigure: false,
      hasDrilling: false,
      hasMarking: false,
      hasNote: false,
      hasDrawing: false,
      tags: [],
    };
  }

  const hasFigure = Boolean(String(pos.figureRef ?? '').trim());
  const hasDrilling =
    formatKitDualInstruction(pos.drillingSame, pos.drillingSx, pos.drillingDx).mode !== 'none';
  const hasMarking =
    formatKitDualInstruction(pos.markingSame, pos.markingSx, pos.markingDx).mode !== 'none';
  const hasNote = Boolean(String(pos.note ?? '').trim());
  const hasDrawing = Boolean(String(pos.drawingUrl ?? '').trim());

  const tags: string[] = [];
  if (hasFigure) tags.push('Fig.');
  if (hasDrilling) tags.push('For.');
  if (hasMarking) tags.push('Marc.');
  if (hasNote) tags.push('Nota');
  if (hasDrawing) tags.push('PDF');

  return {
    hasAny: tags.length > 0,
    hasFigure,
    hasDrilling,
    hasMarking,
    hasNote,
    hasDrawing,
    tags,
  };
}

export function hasKitPositionExtras(pos?: Partial<KitPosition> | null): boolean {
  return getKitPositionExtrasSummary(pos).hasAny;
}

export interface VisibleKitPrintColumns {
  showDrilling: boolean;
  showMarking: boolean;
  showNote: boolean;
}

/**
 * Determina dinamicamente quali colonne opzionali stampare in KitOdlPrintTemplate:
 * se nessuna posizione del KIT ha Foratura / Marcatura / Note valorizzati, la colonna viene omessa.
 */
export function getVisibleKitPrintColumns(
  positions: readonly Partial<KitPosition>[] | null | undefined
): VisibleKitPrintColumns {
  const safe = Array.isArray(positions) ? positions : [];
  let showDrilling = false;
  let showMarking = false;
  let showNote = false;

  for (const pos of safe) {
    if (!showDrilling && formatKitDualInstruction(pos?.drillingSame, pos?.drillingSx, pos?.drillingDx).mode !== 'none') {
      showDrilling = true;
    }
    if (!showMarking && formatKitDualInstruction(pos?.markingSame, pos?.markingSx, pos?.markingDx).mode !== 'none') {
      showMarking = true;
    }
    if (!showNote && Boolean(String(pos?.note ?? '').trim())) {
      showNote = true;
    }
    if (showDrilling && showMarking && showNote) break;
  }

  return { showDrilling, showMarking, showNote };
}

/**
 * Aggrega le posizioni di un KIT BF in righe `BillOfMaterialsItem[]` 100% compatibili con
 * `calculateBOMRequirement` e il motore MRP esistente:
 * - raggruppa per `component` normalizzato (anche per posizioni incrociate 1, 4, 5);
 * - per materiali con taglio (`requiresCutLength === true` o `lunghezzaTaglioMm > 0` su `mt`/`kg`):
 *   emette `quantity: 1` e `lunghezzaTaglioMm: sum(quantityPerKit * lunghezzaTaglioMm)` così
 *   `calculateBOMRequirement` calcola esattamente `(jobQta * 1 * totalMm) / 1000` metri netti;
 * - se le posizioni di uno stesso componente hanno `scrapPercentage` diversi, calcola lo scarto
 *   ponderato esatto `sum(peso_i * scrap_i) / sum(peso_i)` affinché `net * (1 + weightedScrap/100)`
 *   coincida matematicamente con `sum(net_i * (1 + scrap_i/100))`;
 * - per materiali a pezzo (`unit === 'n'` senza taglio): `quantity = sum(quantityPerKit)`.
 */
export function aggregateKitPositionsToBom(
  positions: readonly KitPosition[] | null | undefined,
  rawMaterialMap?: Map<string, KitRawMaterialMeta> | Record<string, KitRawMaterialMeta>
): BillOfMaterialsItem[] {
  const safePositions = Array.isArray(positions) ? positions : [];
  if (safePositions.length === 0) return [];

  const getMeta = (compCode: string): KitRawMaterialMeta | undefined => {
    if (!rawMaterialMap) return undefined;
    if (rawMaterialMap instanceof Map) {
      return rawMaterialMap.get(compCode);
    }
    return rawMaterialMap[compCode];
  };

  interface Accumulator {
    component: string;
    unit: UnitOfMeasure;
    requiresCut: boolean;
    positionCodes: string[];
    totalPiecesPerKit: number;
    totalMmPerKit: number;
    weightedScrapNumerator: number;
    weightedScrapDenominator: number;
    hasAnyCutLength: boolean;
  }

  const accMap = new Map<string, Accumulator>();

  for (const pos of safePositions) {
    const component = normalizeKitComponentCode(pos?.component);
    if (!component) continue;

    const qty = Number(pos.quantityPerKit);
    if (!Number.isFinite(qty) || qty <= 0) continue;

    const cutMm =
      pos.lunghezzaTaglioMm !== undefined &&
      pos.lunghezzaTaglioMm !== null &&
      Number.isFinite(Number(pos.lunghezzaTaglioMm)) &&
      Number(pos.lunghezzaTaglioMm) > 0
        ? Number(pos.lunghezzaTaglioMm)
        : 0;

    const scrap =
      pos.scrapPercentage !== undefined &&
      pos.scrapPercentage !== null &&
      Number.isFinite(Number(pos.scrapPercentage)) &&
      Number(pos.scrapPercentage) > 0
        ? Number(pos.scrapPercentage)
        : 0;

    const meta = getMeta(component);
    const resolvedUnit: UnitOfMeasure = meta?.unitOfMeasure || pos.unit || 'n';
    const metaRequiresCut =
      meta?.requiresCutLength !== undefined
        ? meta.requiresCutLength
        : cutMm > 0 && resolvedUnit !== 'n';

    let acc = accMap.get(component);
    if (!acc) {
      acc = {
        component,
        unit: resolvedUnit,
        requiresCut: metaRequiresCut,
        positionCodes: [],
        totalPiecesPerKit: 0,
        totalMmPerKit: 0,
        weightedScrapNumerator: 0,
        weightedScrapDenominator: 0,
        hasAnyCutLength: false,
      };
      accMap.set(component, acc);
    }

    const posCode = String(pos.positionCode ?? '').trim();
    if (posCode) {
      acc.positionCodes.push(posCode);
    }

    acc.totalPiecesPerKit += qty;
    if (cutMm > 0) {
      acc.hasAnyCutLength = true;
      const lineMm = qty * cutMm;
      acc.totalMmPerKit += lineMm;
      acc.weightedScrapNumerator += lineMm * scrap;
      acc.weightedScrapDenominator += lineMm;
    } else {
      acc.weightedScrapNumerator += qty * scrap;
      acc.weightedScrapDenominator += qty;
    }
  }

  const result: BillOfMaterialsItem[] = [];

  for (const acc of accMap.values()) {
    const sortedPosCodes = [...acc.positionCodes].sort(compareKitPositionCodes);
    const totalPiecesRounded = roundTo(acc.totalPiecesPerKit, 4);
    const posSummary =
      sortedPosCodes.length > 0 ? ` (${sortedPosCodes.join(', ')})` : '';
    const note = `KIT: ${acc.positionCodes.length} pos.${posSummary} — ${totalPiecesRounded} pz tot.`;

    const weightedScrap =
      acc.weightedScrapDenominator > 0 && acc.weightedScrapNumerator > 0
        ? roundTo(acc.weightedScrapNumerator / acc.weightedScrapDenominator, 4)
        : null;

    const useCutAggregation =
      acc.hasAnyCutLength && (acc.requiresCut || acc.unit === 'mt' || acc.unit === 'kg');

    if (useCutAggregation) {
      result.push({
        component: acc.component,
        unit: acc.unit,
        quantity: 1,
        lunghezzaTaglioMm: roundTo(acc.totalMmPerKit, 3),
        scrapPercentage: weightedScrap,
        note,
      });
    } else {
      result.push({
        component: acc.component,
        unit: acc.unit,
        quantity: totalPiecesRounded,
        lunghezzaTaglioMm: undefined,
        scrapPercentage: weightedScrap,
        note,
      });
    }
  }

  return result;
}

/**
 * Raggruppa le posizioni del KIT per materia prima (`component`), mantenendo
 * l'ordine naturale delle posizioni dentro ciascun gruppo e calcolando i totali
 * sia per 1 KIT sia per l'intera commessa (`kitOrderQuantity`).
 */
export function groupKitPositionsByComponent(
  positions: readonly KitPosition[] | null | undefined,
  kitOrderQuantity: number = 1
): KitComponentGroup[] {
  const safeOrderQty = Number.isFinite(Number(kitOrderQuantity)) && Number(kitOrderQuantity) > 0
    ? Number(kitOrderQuantity)
    : 1;
  const sorted = sortKitPositions(positions);
  const groupMap = new Map<string, KitComponentGroup>();

  for (const pos of sorted) {
    const component = normalizeKitComponentCode(pos.component);
    if (!component) continue;

    const qtyPerKit = Number(pos.quantityPerKit) || 0;
    const cutMm =
      pos.lunghezzaTaglioMm !== undefined &&
      pos.lunghezzaTaglioMm !== null &&
      Number.isFinite(Number(pos.lunghezzaTaglioMm)) &&
      Number(pos.lunghezzaTaglioMm) > 0
        ? Number(pos.lunghezzaTaglioMm)
        : 0;

    const totalQtyForOrder = roundTo(qtyPerKit * safeOrderQty, 4);
    const totalMmPerKit = roundTo(qtyPerKit * cutMm, 3);
    const totalMmForOrder = roundTo(totalQtyForOrder * cutMm, 3);

    let group = groupMap.get(component);
    if (!group) {
      group = {
        component,
        unit: pos.unit || 'mt',
        positionCodes: [],
        totalPiecesPerKit: 0,
        totalPiecesForOrder: 0,
        totalMmPerKit: 0,
        totalMmForOrder: 0,
        rows: [],
      };
      groupMap.set(component, group);
    }

    const posCode = String(pos.positionCode ?? '').trim();
    if (posCode) {
      group.positionCodes.push(posCode);
    }
    group.totalPiecesPerKit = roundTo(group.totalPiecesPerKit + qtyPerKit, 4);
    group.totalPiecesForOrder = roundTo(group.totalPiecesForOrder + totalQtyForOrder, 4);
    group.totalMmPerKit = roundTo(group.totalMmPerKit + totalMmPerKit, 3);
    group.totalMmForOrder = roundTo(group.totalMmForOrder + totalMmForOrder, 3);
    group.rows.push({
      ...pos,
      component,
      totalQtyForOrder,
      totalMmPerKit,
      totalMmForOrder,
    });
  }

  return Array.from(groupMap.values());
}

function parseFlexiblePositiveNumber(raw?: string | null): number | undefined {
  const clean = String(raw ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!clean) return undefined;
  const n = Number(clean);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function looksLikeHeaderRow(cols: string[]): boolean {
  const joined = cols.join(' ').toLowerCase();
  const hasPosWord = /\b(pos|pos\.|posizione|rif)\b/i.test(cols[0] || '');
  const hasOtherHeader =
    joined.includes('componente') ||
    joined.includes('materiale') ||
    joined.includes('taglio') ||
    joined.includes('foratura') ||
    joined.includes('marcatura') ||
    joined.includes('q.tà') ||
    joined.includes('qta');
  return hasPosWord && hasOtherHeader;
}

function parseDualInstructionCell(raw?: string | null): {
  same: boolean;
  sx: string;
  dx: string;
} {
  const text = String(raw ?? '').trim();
  if (!text) return { same: true, sx: '', dx: '' };

  // Supporta sintassi esplicita "SX: ... / DX: ..." o "SX ... | DX ..."
  const splitMatch = text.match(/sx\s*[:=-]?\s*([^/|;]+?)\s*[/|;]\s*dx\s*[:=-]?\s*(.+)/i);
  if (splitMatch) {
    const sx = splitMatch[1].trim();
    const dx = splitMatch[2].trim();
    if (sx.toUpperCase() === dx.toUpperCase()) {
      return { same: true, sx, dx: '' };
    }
    return { same: false, sx, dx };
  }

  return { same: true, sx: text, dx: '' };
}

/**
 * Parser tollerante da incolla Excel/tabella (separatore TAB o `;`).
 * Formato atteso colonne:
 * `Pos | Componente | Q.tà | L.Taglio | Foratura | Marcatura | Note`
 * (tollera anche righe intestazione, righe vuote, o 6 colonne senza Componente se `defaultComponent` è fornito).
 */
export function parseKitPositionsFromPaste(
  tsvText: string,
  defaultComponent?: string
): KitPosition[] {
  const rawLines = String(tsvText ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');

  const cleanDefaultComp = normalizeKitComponentCode(defaultComponent);
  const parsed: KitPosition[] = [];
  let seqIndex = 1;

  for (const rawLine of rawLines) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) continue;

    const delimiter = rawLine.includes('\t') ? '\t' : ';';
    const cols = rawLine.split(delimiter).map((c) => c.trim());

    if (cols.every((c) => !c)) continue;
    if (parsed.length === 0 && looksLikeHeaderRow(cols)) continue;

    const posCode = cols[0] || String(seqIndex);

    // Se la seconda colonna è numerica e abbiamo un defaultComponent, trattiamo come formato compatto:
    // Pos | Q.tà | L.Taglio | Foratura | Marcatura | Note
    const col1IsNumber = parseFlexiblePositiveNumber(cols[1]) !== undefined && !/[a-zA-Z]/.test(cols[1] || '');
    const isCompactWithoutComponent = col1IsNumber && Boolean(cleanDefaultComp);

    let component: string;
    let qtyStr: string;
    let cutStr: string;
    let drillStr: string;
    let markStr: string;
    let noteStr: string;

    if (isCompactWithoutComponent) {
      component = cleanDefaultComp;
      qtyStr = cols[1] || '1';
      cutStr = cols[2] || '';
      drillStr = cols[3] || '';
      markStr = cols[4] || '';
      noteStr = cols[5] || '';
    } else {
      component = normalizeKitComponentCode(cols[1]) || cleanDefaultComp;
      qtyStr = cols[2] || '1';
      cutStr = cols[3] || '';
      drillStr = cols[4] || '';
      markStr = cols[5] || '';
      noteStr = cols[6] || '';
    }

    const quantityPerKit = parseFlexiblePositiveNumber(qtyStr) ?? 1;
    const lunghezzaTaglioMm = parseFlexiblePositiveNumber(cutStr);
    const drilling = parseDualInstructionCell(drillStr);
    const marking = parseDualInstructionCell(markStr);

    parsed.push({
      id: `kitpos-paste-${seqIndex}-${Math.random().toString(36).slice(2, 6)}`,
      positionCode: posCode,
      figureRef: '',
      component,
      unit: lunghezzaTaglioMm ? 'mt' : 'n',
      quantityPerKit,
      lunghezzaTaglioMm,
      drillingSame: drilling.same,
      drillingSx: drilling.sx,
      drillingDx: drilling.dx,
      markingSame: marking.same,
      markingSx: marking.sx,
      markingDx: marking.dx,
      note: noteStr,
      scrapPercentage: null,
      drawingUrl: '',
    });
    seqIndex++;
  }

  return parsed;
}

/**
 * Determina in modo coerente se una commessa va gestita/stampata come Articolo KIT,
 * dando priorità allo snapshot salvato su `job` e usando `article` come fallback retrocompatibile.
 */
export function resolveJobKitInfo(
  job?: Partial<JobOrder> | null,
  article?: Partial<Article> | null
): ResolvedJobKitInfo {
  if (job?.isKit && Array.isArray(job.kitPositions) && job.kitPositions.length > 0) {
    return {
      isKit: true,
      kitPositions: sortKitPositions(job.kitPositions),
    };
  }
  if (article?.isKit && Array.isArray(article.kitPositions) && article.kitPositions.length > 0) {
    return {
      isKit: true,
      kitPositions: sortKitPositions(article.kitPositions),
    };
  }
  return {
    isKit: false,
    kitPositions: [],
  };
}

/**
 * Sanitizza e normalizza le posizioni KIT prima del salvataggio su Firestore (nessun `undefined`).
 */
export function sanitizeKitPositionsForFirestore(
  positions: readonly Partial<KitPosition>[] | null | undefined,
  resolveUnit?: (component: string, fallback: UnitOfMeasure) => UnitOfMeasure
): KitPosition[] {
  if (!Array.isArray(positions)) return [];
  const cleaned: KitPosition[] = [];

  positions.forEach((raw, idx) => {
    const component = normalizeKitComponentCode(raw?.component);
    if (!component) return;

    const qty = Number(raw?.quantityPerKit);
    const safeQty = Number.isFinite(qty) && qty > 0 ? roundTo(qty, 4) : 1;
    const rawCut = Number(raw?.lunghezzaTaglioMm);
    const safeCut = Number.isFinite(rawCut) && rawCut > 0 ? roundTo(rawCut, 3) : undefined;
    const rawScrap = Number(raw?.scrapPercentage);
    const safeScrap = Number.isFinite(rawScrap) && rawScrap > 0 ? roundTo(rawScrap, 3) : null;

    const drillingSame = raw?.drillingSame !== false;
    const drillingSx = String(raw?.drillingSx ?? '').trim();
    const drillingDx = drillingSame ? '' : String(raw?.drillingDx ?? '').trim();

    const markingSame = raw?.markingSame !== false;
    const markingSx = String(raw?.markingSx ?? '').trim();
    const markingDx = markingSame ? '' : String(raw?.markingDx ?? '').trim();

    const baseUnit: UnitOfMeasure = (raw?.unit as UnitOfMeasure) || (safeCut ? 'mt' : 'n');
    const finalUnit = resolveUnit ? resolveUnit(component, baseUnit) : baseUnit;

    const item: KitPosition = {
      id: String(raw?.id || '').trim() || `kitpos-${idx + 1}`,
      positionCode: String(raw?.positionCode ?? '').trim() || String(idx + 1),
      component,
      unit: finalUnit,
      quantityPerKit: safeQty,
      drillingSame,
      markingSame,
      scrapPercentage: safeScrap,
    };

    const figureRef = String(raw?.figureRef ?? '').trim();
    if (figureRef) item.figureRef = figureRef;
    if (safeCut !== undefined) item.lunghezzaTaglioMm = safeCut;
    if (drillingSx) item.drillingSx = drillingSx;
    if (drillingDx) item.drillingDx = drillingDx;
    if (markingSx) item.markingSx = markingSx;
    if (markingDx) item.markingDx = markingDx;
    const note = String(raw?.note ?? '').trim();
    if (note) item.note = note;
    const drawingUrl = String(raw?.drawingUrl ?? '').trim();
    if (drawingUrl) item.drawingUrl = drawingUrl;

    cleaned.push(item);
  });

  return sortKitPositions(cleaned);
}

