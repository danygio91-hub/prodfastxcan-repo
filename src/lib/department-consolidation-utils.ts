import type { Article, Department, JobPhase } from '@/types';

/**
 * Codici reparto obsoleti / doppioni da consolidare verso `'MAG'`.
 * NON include `'QLTY_PACK'` (che è una MacroArea e uno Status canonico, non un codice reparto).
 */
export const LEGACY_DEPARTMENT_TOKENS_TO_MAG = [
  'QLTY',
  'SUPPORT',
  'MAG+QLTY+PACK',
  'COLLAUDO',
  'OFFICINA',
] as const;

const LEGACY_TOKEN_SET = new Set<string>(LEGACY_DEPARTMENT_TOKENS_TO_MAG);

export function isLegacyDepartmentToken(value?: string | null): boolean {
  const clean = String(value ?? '').trim().toUpperCase();
  if (!clean) return false;
  return LEGACY_TOKEN_SET.has(clean);
}

/**
 * Rimappa un singolo codice reparto obsoleto verso `'MAG'`.
 * Non tocca codici validi (`CP`, `CG`, `BF`, `MAG`) né stringhe vuote.
 */
export function remapDepartmentCodeToMag(value?: string | null): {
  next: string;
  changed: boolean;
} {
  const raw = String(value ?? '').trim();
  if (!raw) return { next: '', changed: false };
  if (isLegacyDepartmentToken(raw)) {
    return { next: 'MAG', changed: raw !== 'MAG' };
  }
  return { next: raw, changed: false };
}

/**
 * Rimappa e deduplica un array di codici reparto consolidando gli obsoleti in `'MAG'`.
 */
export function remapDepartmentCodeArrayToMag(codes?: ReadonlyArray<string> | null): {
  next: string[];
  changed: boolean;
} {
  const input = Array.isArray(codes) ? codes : [];
  const next: string[] = [];
  const seen = new Set<string>();
  let changed = false;

  for (const item of input) {
    const trimmed = String(item ?? '').trim();
    if (!trimmed) {
      if (item !== undefined && item !== null) changed = true;
      continue;
    }
    const mapped = remapDepartmentCodeToMag(trimmed);
    if (mapped.changed) changed = true;
    const dedupeKey = mapped.next.toUpperCase();
    if (seen.has(dedupeKey)) {
      changed = true;
      continue;
    }
    seen.add(dedupeKey);
    next.push(mapped.next);
  }

  return { next, changed };
}

export function isLegacyDepartmentDocument(dept: Partial<Department> & { id?: string }): boolean {
  return (
    isLegacyDepartmentToken(dept.id) ||
    isLegacyDepartmentToken(dept.code) ||
    isLegacyDepartmentToken(dept.name)
  );
}

export function consolidateArticleDepartments(article: Partial<Article>): {
  patch: Partial<Article>;
  changed: boolean;
} {
  const patch: Partial<Article> = {};
  let changed = false;

  if (typeof article.department === 'string') {
    const res = remapDepartmentCodeToMag(article.department);
    if (res.changed) {
      patch.department = res.next;
      changed = true;
    }
  }

  if (typeof article.defaultDepartmentId === 'string') {
    const res = remapDepartmentCodeToMag(article.defaultDepartmentId);
    if (res.changed) {
      patch.defaultDepartmentId = res.next;
      changed = true;
    }
  }

  if (typeof article.defaultDepartmentCode === 'string') {
    const res = remapDepartmentCodeToMag(article.defaultDepartmentCode);
    if (res.changed) {
      patch.defaultDepartmentCode = res.next;
      changed = true;
    }
  }

  return { patch, changed };
}

/**
 * Consolida `department` e `phases[].departmentCodes` su `JobOrder` o `WorkGroup`
 * lasciando categoricamente intatti `status` (es. `'QLTY_PACK'`) e `macroArea` (es. `'QLTY_PACK'`).
 */
export function consolidateJobOrGroupDepartments<
  T extends { department?: string; phases?: JobPhase[] }
>(item: T): { patch: Partial<T>; changed: boolean } {
  const patch: Partial<T> = {};
  let changed = false;

  if (typeof item.department === 'string') {
    const deptRes = remapDepartmentCodeToMag(item.department);
    if (deptRes.changed) {
      patch.department = deptRes.next;
      changed = true;
    }
  }

  if (Array.isArray(item.phases)) {
    let phasesChanged = false;
    const nextPhases = item.phases.map((phase) => {
      if (!Array.isArray(phase.departmentCodes)) return phase;
      const mappedCodes = remapDepartmentCodeArrayToMag(phase.departmentCodes);
      if (!mappedCodes.changed) return phase;
      phasesChanged = true;
      return {
        ...phase,
        departmentCodes: mappedCodes.next,
      };
    });

    if (phasesChanged) {
      patch.phases = nextPhases;
      changed = true;
    }
  }

  return { patch, changed };
}

/**
 * Verifica se un documento `capacityBuckets` o `settings/default_capacity_*` appartiene ad un codice reparto obsoleto.
 */
export function parseLegacyCapacityDocTarget(
  docId: string,
  data?: Record<string, any> | null
): { isLegacy: boolean; targetMagDocId: string | null } {
  const bucketMatch = /^([^_]+)_(\d{4}_W\d+)$/i.exec(docId);
  if (bucketMatch && isLegacyDepartmentToken(bucketMatch[1])) {
    return { isLegacy: true, targetMagDocId: `MAG_${bucketMatch[2]}` };
  }

  const defaultMatch = /^default_capacity_(.+)$/i.exec(docId);
  if (defaultMatch && isLegacyDepartmentToken(defaultMatch[1])) {
    return { isLegacy: true, targetMagDocId: 'default_capacity_MAG' };
  }

  if (data && (isLegacyDepartmentToken(data.dept) || isLegacyDepartmentToken(data.department))) {
    return { isLegacy: true, targetMagDocId: null };
  }

  return { isLegacy: false, targetMagDocId: null };
}

