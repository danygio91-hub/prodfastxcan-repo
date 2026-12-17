import { getCleanOdlValue, getJobCleanOdl } from './odl-numerator';
import { extractAnnoCompetenza } from './utils';

const CONCLUDED_JOB_STATUSES = new Set([
  'COMPLETED',
  'COMPLETATA',
  'COMPLETATO',
  'CHIUSO',
  'CHIUSA',
  'CLOSED',
  'FINE PRODUZIONE',
  'FINE_PRODUZIONE',
  'FINE PROD.',
  'SPEDITA',
  'SPEDITO',
  'SHIPPED',
  'ANNULLATA',
  'ANNULLATO',
  'CANCELLED',
  'ARCHIVIATO',
  'ARCHIVIATA',
]);

/**
 * Restituisce `true` quando `numeroODLInterno` normalizzato è valorizzato,
 * diverso da `'BOZZA'` / `'N/D'` (e altri placeholder) e coincide (trim + case-insensitive) con `ordinePF`.
 */
export function isUnifiedOdlNumber(
  ordinePF?: string | null,
  numeroODLInterno?: string | null
): boolean {
  const pf = String(ordinePF ?? '').trim();
  if (!pf) return false;

  const cleanOdl = getCleanOdlValue(numeroODLInterno);
  if (!cleanOdl) return false;
  if (cleanOdl.toUpperCase() === 'BOZZA') return false;

  return cleanOdl.toLowerCase() === pf.toLowerCase();
}

/**
 * Restituisce il valore ODL pulito già presente sulla commessa se valido (escludendo `'BOZZA'` e placeholder),
 * altrimenti `job.ordinePF.trim()`.
 */
export function resolveDefaultOdlForJob(job?: Record<string, any> | null): string {
  if (!job) return '';
  const existing = getJobCleanOdl(job);
  if (existing && existing.toUpperCase() !== 'BOZZA') {
    return existing;
  }
  return String(job.ordinePF ?? '').trim();
}

function parseCssDimension(raw?: string | null): { value: number; unit: string } | null {
  if (!raw) return null;
  const match = String(raw).trim().match(/^(\d+(?:\.\d+)?)\s*(%|mm|px|rem|em|pt)?$/i);
  if (!match) return null;
  const value = parseFloat(match[1]);
  if (!Number.isFinite(value)) return null;
  return { value, unit: match[2] || '' };
}

function sumColumnWidths(w1?: string, w2?: string): string {
  const p1 = parseCssDimension(w1);
  const p2 = parseCssDimension(w2);
  if (p1 && p2 && (p1.unit === p2.unit || !p1.unit || !p2.unit)) {
    const unit = p1.unit || p2.unit || '%';
    const sum = Number((p1.value + p2.value).toFixed(2));
    return `${sum}${unit}`;
  }
  return w1 || w2 || '';
}

export interface HeaderColumnLike {
  id: string;
  label: string;
  width: string;
  field: string;
  visible: boolean;
  isAuxiliary?: boolean;
  fontSize?: number;
}

/**
 * Se `isUnified === true` e nella configurazione sono visibili sia `ordinePf` sia `numeroOdl`,
 * fonde le due colonne in una sola cella sommando le relative `width` (es. `30% + 30% = 60%`)
 * con etichetta `"NUMERO ORDINE PF"`, senza mutare l'oggetto originale salvato dal Designer ODL.
 * Se `isUnified === false`, restituisce le colonne invariate.
 */
export function mergeUnifiedHeaderColumns<T extends HeaderColumnLike>(
  columns: readonly T[],
  isUnified: boolean
): T[] {
  if (!Array.isArray(columns)) return [];
  if (!isUnified) {
    return [...columns];
  }

  const ordinePfIdx = columns.findIndex((c) => c.visible && c.field === 'ordinePf');
  const numeroOdlIdx = columns.findIndex((c) => c.visible && c.field === 'numeroOdl');

  if (ordinePfIdx === -1 || numeroOdlIdx === -1) {
    return [...columns];
  }

  const pfCol = columns[ordinePfIdx];
  const odlCol = columns[numeroOdlIdx];
  const mergedCol: T = {
    ...pfCol,
    label: 'NUMERO ORDINE PF',
    width: sumColumnWidths(pfCol.width, odlCol.width),
  };

  const keepIdx = Math.min(ordinePfIdx, numeroOdlIdx);
  const dropIdx = Math.max(ordinePfIdx, numeroOdlIdx);

  const result: T[] = [];
  for (let i = 0; i < columns.length; i++) {
    if (i === dropIdx) continue;
    if (i === keepIdx) {
      result.push(mergedCol);
    } else {
      result.push(columns[i]);
    }
  }
  return result;
}

/**
 * Determina se uno stato commessa rappresenta una commessa già conclusa/chiusa/spedita/annullata.
 */
export function isConcludedJobStatus(status?: unknown): boolean {
  const norm = String(status ?? '').trim().toUpperCase();
  if (!norm) return false;
  return CONCLUDED_JOB_STATUSES.has(norm);
}

/**
 * Estrae l'anno di competenza effettivo di una commessa esistente (campo `annoCompetenza`,
 * suffisso `_YYYY` su `id`, `dataConsegnaFinale` o `createdAt`), oppure `null` se non determinabile.
 */
export function resolveJobAnnoCompetenza(job?: Record<string, any> | null): number | null {
  if (!job) return null;

  const explicit = Number(job.annoCompetenza);
  if (Number.isFinite(explicit) && explicit >= 1900 && explicit <= 2999) {
    return Math.trunc(explicit);
  }

  if (typeof job.id === 'string') {
    const idYearMatch = job.id.trim().match(/_(19\d{2}|2\d{3})$/);
    if (idYearMatch) {
      return parseInt(idYearMatch[1], 10);
    }
  }

  if (job.createdAt) {
    const createdYear = extractAnnoCompetenza(job.createdAt, new Date(Date.UTC(1800, 0, 1, 12, 0, 0)));
    if (createdYear >= 1900) return createdYear;
  }

  if (job.dataConsegnaFinale) {
    const deliveryYear = extractAnnoCompetenza(job.dataConsegnaFinale, new Date(Date.UTC(1800, 0, 1, 12, 0, 0)));
    if (deliveryYear >= 1900) return deliveryYear;
  }

  return null;
}

/**
 * Verifica se due commesse appartengono allo stesso `annoCompetenza` (fallback conservativo: `true` se ignoto).
 */
export function isSameJobAnnoCompetenza(
  a?: Record<string, any> | null,
  b?: Record<string, any> | null
): boolean {
  const annoA = resolveJobAnnoCompetenza(a);
  const annoB = resolveJobAnnoCompetenza(b);
  if (annoA !== null && annoB !== null) {
    return annoA === annoB;
  }
  return true;
}

/**
 * Cerca un conflitto ODL limitatamente alle commesse dello stesso `annoCompetenza`
 * (escludendo la commessa corrente).
 */
export function hasOdlConflictInSameYear<T extends Record<string, any>>(
  candidates: ReadonlyArray<T>,
  currentJobId: string,
  targetAnno: number | null,
  additionalExcludedIds: ReadonlyArray<string> = []
): T | undefined {
  const excluded = new Set([currentJobId, ...additionalExcludedIds].filter(Boolean));
  return candidates.find((candidate) => {
    const candidateId = String(candidate?.id ?? '').trim();
    if (candidateId && excluded.has(candidateId)) return false;

    const candidateAnno = resolveJobAnnoCompetenza(candidate);
    if (targetAnno !== null && candidateAnno !== null) {
      return candidateAnno === targetAnno;
    }
    return true;
  });
}

/**
 * Selezione deterministica della commessa migliore in caso di omonimia multi-anno sullo stesso `ordinePF`:
 * 1) Privilegia le commesse attive/non concluse (escludendo CHIUSO, SPEDITA, ANNULLATA, ecc.)
 * 2) A parità di stato (attive o tutte concluse), privilegia quella con `annoCompetenza` maggiore.
 */
export function selectPreferredJobOrderDoc<T extends Record<string, any>>(
  candidates: ReadonlyArray<T>
): T | undefined {
  if (!Array.isArray(candidates) || candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];

  const activeCandidates = candidates.filter((c) => !isConcludedJobStatus(c?.status));
  const pool = activeCandidates.length > 0 ? activeCandidates : candidates;

  const sorted = [...pool].sort((a, b) => {
    const yearA = resolveJobAnnoCompetenza(a) ?? 0;
    const yearB = resolveJobAnnoCompetenza(b) ?? 0;
    return yearB - yearA;
  });

  return sorted[0];
}
