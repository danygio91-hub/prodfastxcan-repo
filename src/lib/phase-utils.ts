import type { Department, JobPhase, WorkCycle, WorkPhaseTemplate } from '@/types';
import { DEFAULT_GLOBAL_SETTINGS, type GlobalSettings } from './settings-types';

export type PhaseMacroArea = 'PREPARAZIONE' | 'PRODUZIONE' | 'QLTY_PACK' | 'ESTERNA';

/**
 * Cluster unico logistico MAG (bidirezionale / simmetrico).
 * Tutti i codici storici e le etichette equivalenti convergono nello stesso cluster operativo.
 */
export const MAG_CLUSTER_DEPARTMENTS = [
  'MAG',
  'MAGAZZINO',
  'QLTY',
  'QUALITA',
  'QUALITÀ',
  'COLLAUDO',
  'SUPPORT',
  'PACK',
  'IMBALLO',
  'QLTY_PACK',
] as const;

const MAG_CLUSTER_TRIGGER_SET = new Set<string>([
  ...MAG_CLUSTER_DEPARTMENTS,
  'MAGAZZINIERE',
]);

function normalizeRepartiInput(reparti?: string[] | string | null): string[] {
  if (Array.isArray(reparti)) return reparti;
  if (typeof reparti === 'string' && reparti.trim() !== '') return [reparti];
  return [];
}

/**
 * Espande i reparti in modo simmetrico e case-insensitive rispetto al cluster logistico MAG.
 */
export function expandOperatorDepartments(reparti?: string[] | string | null): string[] {
  const rawList = normalizeRepartiInput(reparti);
  const expanded = new Set<string>();

  for (const r of rawList) {
    const clean = String(r ?? '').trim();
    if (!clean) continue;

    expanded.add(clean);
    const upper = clean.toUpperCase();
    expanded.add(upper);

    if (MAG_CLUSTER_TRIGGER_SET.has(upper)) {
      for (const token of MAG_CLUSTER_DEPARTMENTS) {
        expanded.add(token);
      }
    }
  }

  return Array.from(expanded);
}

/**
 * Verifica se un operatore o una fase appartiene al cluster logistico MAG.
 */
export function hasLogisticsDepartment(reparti?: string[] | string | null): boolean {
  const expanded = expandOperatorDepartments(reparti);
  return expanded.some((r) => MAG_CLUSTER_TRIGGER_SET.has(String(r ?? '').trim().toUpperCase()));
}

export type PhaseTypeConfig = {
  id: string;
  label?: string;
  isExternalRouting?: boolean;
  isTerminal?: boolean;
  macroArea: PhaseMacroArea;
};

const VALID_MACRO_AREAS: ReadonlySet<PhaseMacroArea> = new Set([
  'PREPARAZIONE',
  'PRODUZIONE',
  'QLTY_PACK',
  'ESTERNA',
]);

const DEFAULT_PHASE_TYPES: PhaseTypeConfig[] = DEFAULT_GLOBAL_SETTINGS.phaseTypes;

function normalizeToken(value?: string | null): string {
  return String(value ?? '').trim().toLowerCase();
}

export function findPhaseTypeConfig(
  phaseType?: string | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): PhaseTypeConfig | undefined {
  const raw = String(phaseType ?? '').trim();
  if (!raw) return undefined;
  const lower = raw.toLowerCase();

  const searchLists = [
    Array.isArray(phaseTypes) && phaseTypes.length > 0 ? phaseTypes : null,
    DEFAULT_PHASE_TYPES,
  ].filter(Boolean) as ReadonlyArray<PhaseTypeConfig>[];

  for (const list of searchLists) {
    const exactId = list.find((pt) => pt && pt.id === raw);
    if (exactId) return exactId;

    const ciId = list.find((pt) => pt && normalizeToken(pt.id) === lower);
    if (ciId) return ciId;

    const ciLabel = list.find((pt) => pt && pt.label && normalizeToken(pt.label) === lower);
    if (ciLabel) return ciLabel;
  }

  return undefined;
}

/**
 * Risolve la macro-area operativa di un tipo di fase leggendo `GlobalSettings.phaseTypes`,
 * con fallback ai 4 ID standard (`preparation`, `production`, `quality`, `packaging`)
 * e agli alias storici italiani/inglesi.
 */
export function resolvePhaseMacroArea(
  phaseType?: string | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): PhaseMacroArea {
  const matched = findPhaseTypeConfig(phaseType, phaseTypes);
  if (matched && VALID_MACRO_AREAS.has(matched.macroArea)) {
    return matched.macroArea;
  }

  const norm = normalizeToken(phaseType);
  if (!norm) {
    return 'PRODUZIONE';
  }

  if (['preparation', 'preparazione', 'prep', 'prep.'].includes(norm)) {
    return 'PREPARAZIONE';
  }

  if (['production', 'produzione', 'prod', 'prod.'].includes(norm)) {
    return 'PRODUZIONE';
  }

  if (
    [
      'quality',
      'qualita',
      'qualità',
      'qlty',
      'collaudo',
      'packaging',
      'imballaggio',
      'imballo',
      'confezionamento',
      'pack',
      'qlty_pack',
      'qlty-pack',
    ].includes(norm)
  ) {
    return 'QLTY_PACK';
  }

  if (['esterna', 'external', 'conto_lavorazione', 'conto lavorazione', 'c.to lavorazione'].includes(norm)) {
    return 'ESTERNA';
  }

  return 'PRODUZIONE';
}

export function isPreparationPhase(
  phaseType?: string | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!normalizeToken(phaseType)) return false;
  return resolvePhaseMacroArea(phaseType, phaseTypes) === 'PREPARAZIONE';
}

export function isProductionPhase(
  phaseType?: string | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!normalizeToken(phaseType)) return false;
  return resolvePhaseMacroArea(phaseType, phaseTypes) === 'PRODUZIONE';
}

export function isFinishingPhase(
  phaseType?: string | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!normalizeToken(phaseType)) return false;
  return resolvePhaseMacroArea(phaseType, phaseTypes) === 'QLTY_PACK';
}

export function isExternalPhase(
  phaseType?: string | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!normalizeToken(phaseType)) return false;
  const matched = findPhaseTypeConfig(phaseType, phaseTypes);
  if (matched?.isExternalRouting) return true;
  return resolvePhaseMacroArea(phaseType, phaseTypes) === 'ESTERNA';
}

/**
 * FASE 127-BIS: Restituisce `true` se la fase supporta l'associazione/prelievo di materie prime
 * (qualsiasi fase di PREPARAZIONE oppure una fase di altro tipo — es. PRODUZIONE come Taglio Barra —
 * configurata con `allowedMaterialTypes` non vuoto).
 */
export function phaseSupportsMaterialAssociation(
  phase?: Pick<JobPhase, 'type' | 'allowedMaterialTypes'> | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!phase) return false;
  if (isPreparationPhase(phase.type, phaseTypes)) return true;
  return Array.isArray(phase.allowedMaterialTypes) && phase.allowedMaterialTypes.length > 0;
}

/**
 * FASE 127-BIS: Cintura di sicurezza per proiezione e calcolo ore MAG:
 * restituisce `true` se la fase non ha reparti espliciti (retrocompatibilità storica)
 * oppure include almeno un reparto del cluster logistico MAG (inclusi casi misti es. MAG + CP/CG/BF),
 * escludendo categoricamente fasi assegnate esclusivamente a reparti produttivi.
 */
export function isPhaseAssignedToMag(
  phase?: Pick<JobPhase, 'departmentCodes'> | null
): boolean {
  if (!phase) return false;
  if (!Array.isArray(phase.departmentCodes) || phase.departmentCodes.length === 0) {
    return true;
  }
  return hasLogisticsDepartment(phase.departmentCodes);
}

/**
 * Distingue se una fase di finitura (`QLTY_PACK`) apre il dialog di Qualità
 * oppure quello di Imballaggio/Dichiarazione quantità (inclusi tipi custom es.
 * "Qualità per C.to Lav" / "Imballaggio per C.to Lav").
 */
export function resolveFinishingSubKind(
  phase: Pick<JobPhase, 'id' | 'name' | 'type'>,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): 'quality' | 'packaging' | null {
  if (!isFinishingPhase(phase.type, phaseTypes)) {
    return null;
  }

  const matched = findPhaseTypeConfig(phase.type, phaseTypes);
  const typeNorm = normalizeToken(phase.type);
  const labelNorm = normalizeToken(matched?.label);
  const nameNorm = normalizeToken(phase.name);

  if (
    typeNorm === 'packaging' ||
    matched?.isTerminal === true ||
    /imball|pack|confez|sped/.test(typeNorm) ||
    /imball|pack|confez|sped/.test(labelNorm)
  ) {
    return 'packaging';
  }

  if (
    typeNorm === 'quality' ||
    /qualit|qlty|collaud|verif/.test(typeNorm) ||
    /qualit|qlty|collaud|verif/.test(labelNorm)
  ) {
    return 'quality';
  }

  if (/imball|pack|confez|sped/.test(nameNorm)) {
    return 'packaging';
  }

  return 'quality';
}

/**
 * Risolve se il reparto di una commessa richiede il completamento delle fasi
 * di preparazione obbligatorie prima dell'avvio della produzione (`dependsOnPreparation`).
 * Fallback sicuro se il record reparto non è presente o privo di flag:
 * - false per BF (Reparto Barre)
 * - true per CP, CG e reparti produttivi standard
 */
export function resolveDepartmentDependsOnPreparation(
  departmentCode?: string | null,
  departments?: ReadonlyArray<Partial<Department>> | null
): boolean {
  const norm = String(departmentCode ?? '').trim().toUpperCase();
  if (!norm) return true;

  if (Array.isArray(departments) && departments.length > 0) {
    const matched = departments.find(
      (d) =>
        String(d?.code ?? '').trim().toUpperCase() === norm ||
        String(d?.id ?? '').trim().toUpperCase() === norm ||
        String(d?.name ?? '').trim().toUpperCase() === norm
    );
    if (matched && typeof matched.dependsOnPreparation === 'boolean') {
      return matched.dependsOnPreparation;
    }
  }

  if (norm === 'BF' || norm.includes('BARRE')) {
    return false;
  }

  if (norm === 'CP' || norm === 'CG') {
    return true;
  }

  return true;
}

export interface UpdatePhasesReadinessOptions {
  dependsOnPreparation?: boolean;
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
}

/**
 * SSoT unica per il ricalcolo di `materialReady` su tutte le fasi di una commessa:
 * - Fasi `isIndependent` o di `PREPARAZIONE`: sempre pronte (`materialReady = true`, salvo `materialStatus === 'missing'`).
 * - Se `dependsOnPreparation === true` (CP/CG): le fasi non indipendenti di Produzione/Finitura restano bloccate
 *   finché tutte le fasi di PREPARAZIONE non `isIndependent` e non `postponed` non sono `completed` o `skipped`.
 * - Se `dependsOnPreparation === false` (BF): eventuali fasi di preparazione aperte NON bloccano la produzione;
 *   resta solo la normale sequenza tra fasi produttive/finitura non indipendenti.
 */
export function updatePhasesMaterialReadiness(
  phases: ReadonlyArray<JobPhase>,
  options?: UpdatePhasesReadinessOptions
): JobPhase[] {
  const dependsOnPrep = options?.dependsOnPreparation ?? true;
  const phaseTypes = options?.phaseTypes;

  const sorted = [...(phases || [])]
    .map((p) => ({ ...p }))
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

  const mandatoryPrepPhases = sorted.filter(
    (p) => isPreparationPhase(p.type, phaseTypes) && !p.postponed && !p.isIndependent
  );
  const allMandatoryPrepDone =
    mandatoryPrepPhases.length === 0 ||
    mandatoryPrepPhases.every((p) => p.status === 'completed' || p.status === 'skipped');

  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i];

    if (curr.materialStatus === 'missing') {
      curr.materialReady = false;
      continue;
    }

    if (curr.isIndependent || isPreparationPhase(curr.type, phaseTypes)) {
      curr.materialReady = true;
      continue;
    }

    if (dependsOnPrep && !allMandatoryPrepDone) {
      curr.materialReady = false;
      continue;
    }

    let prev: JobPhase | null = null;
    for (let j = i - 1; j >= 0; j--) {
      const candidate = sorted[j];
      if (candidate.isIndependent) continue;
      if (!dependsOnPrep && isPreparationPhase(candidate.type, phaseTypes)) continue;
      prev = candidate;
      break;
    }

    if (!prev) {
      curr.materialReady = true;
    } else {
      curr.materialReady = ['in-progress', 'completed', 'skipped', 'paused'].includes(prev.status);
    }
  }

  return sorted;
}

export interface PhaseCompletionEligibilityResult {
  canComplete: boolean;
  blockingPhase: JobPhase | null;
}

export type CyclePrepOverrideMode = 'default' | 'blocking' | 'non_blocking';

function templateMatchesCyclePhaseRef(
  template: Pick<WorkPhaseTemplate, 'id'> & { name?: string | null },
  list?: ReadonlyArray<string> | null
): boolean {
  if (!Array.isArray(list) || list.length === 0) return false;
  const phaseId = String(template.id ?? '').trim();
  const phaseNameLower = String(template.name ?? '').trim().toLowerCase();

  for (const rawEntry of list) {
    const clean = String(rawEntry ?? '').trim();
    if (!clean) continue;
    if (phaseId && clean === phaseId) return true;
    if (phaseNameLower && clean.toLowerCase() === phaseNameLower) return true;
  }
  return false;
}

/**
 * FASE 136-BIS: Restituisce lo stato effettivo dell'override sul singolo ciclo per una fase
 * di PREPARAZIONE rispetto al default del template ('default' | 'blocking' | 'non_blocking').
 */
export function resolveCyclePrepOverrideMode(
  template?: (Pick<WorkPhaseTemplate, 'id' | 'type' | 'isIndependent'> & { name?: string | null }) | null,
  cycle?: Pick<WorkCycle, 'blockingPrepPhaseIds' | 'nonBlockingPrepPhaseIds'> | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): CyclePrepOverrideMode {
  if (!template || !cycle || !isPreparationPhase(template.type, phaseTypes)) {
    return 'default';
  }
  if (templateMatchesCyclePhaseRef(template, cycle.blockingPrepPhaseIds)) {
    return 'blocking';
  }
  if (templateMatchesCyclePhaseRef(template, cycle.nonBlockingPrepPhaseIds)) {
    return 'non_blocking';
  }
  return 'default';
}

/**
 * FASE 136 & 136-BIS: Risolve in modo bidirezionale se una fase è non bloccante per la Produzione:
 * 1. Se la fase (ID o nome) è in `cycle.blockingPrepPhaseIds` → `false` (Blocca Prod.)
 * 2. Altrimenti se in `cycle.nonBlockingPrepPhaseIds` → `true` (Non blocca Prod.)
 * 3. Altrimenti eredita il default del template (`Boolean(template.isIndependent)`).
 */
export function isPhaseEffectivelyNonBlocking(
  template?: (Pick<WorkPhaseTemplate, 'id' | 'type' | 'isIndependent'> & { name?: string | null }) | null,
  cycle?: Pick<WorkCycle, 'blockingPrepPhaseIds' | 'nonBlockingPrepPhaseIds'> | null,
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null
): boolean {
  if (!template) return false;
  if (!isPreparationPhase(template.type, phaseTypes)) {
    return Boolean(template.isIndependent);
  }

  const mode = resolveCyclePrepOverrideMode(template, cycle, phaseTypes);
  if (mode === 'blocking') return false;
  if (mode === 'non_blocking') return true;
  return Boolean(template.isIndependent);
}

/**
 * SSoT unica (UI + Server) per verificare se una fase può essere completata:
 * - FASE 136 Regola 1: Le fasi di PREPARAZIONE e le fasi `isIndependent === true`
 *   sono sempre avviabili e completabili in parallelo tra loro in qualsiasi ordine.
 * - Per Produzione/Finitura: se `dependsOnPreparation === true`, verifica prima che tutte
 *   le preparazioni bloccanti siano chiuse, poi applica la sequenza sulla precedente fase
 *   non indipendente in ordine di `sequence` crescente.
 */
export function checkPhaseCompletionEligibility(
  phases: ReadonlyArray<JobPhase>,
  targetPhaseId: string,
  options?: UpdatePhasesReadinessOptions
): PhaseCompletionEligibilityResult {
  const sorted = [...(phases || [])].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  const idx = sorted.findIndex((p) => p.id === targetPhaseId);
  if (idx === -1) {
    return { canComplete: false, blockingPhase: null };
  }

  const targetPhase = sorted[idx];
  const phaseTypes = options?.phaseTypes;
  const targetIsPrep = isPreparationPhase(targetPhase.type, phaseTypes);

  if (targetPhase.isIndependent || targetIsPrep) {
    return { canComplete: true, blockingPhase: null };
  }

  const dependsOnPrep = options?.dependsOnPreparation ?? true;
  if (dependsOnPrep) {
    const blockingPrep = sorted.find(
      (p) =>
        p.id !== targetPhase.id &&
        isPreparationPhase(p.type, phaseTypes) &&
        !p.isIndependent &&
        !p.postponed &&
        p.status !== 'completed' &&
        p.status !== 'skipped'
    );
    if (blockingPrep) {
      return { canComplete: false, blockingPhase: blockingPrep };
    }
  }

  let prev: JobPhase | null = null;
  for (let j = idx - 1; j >= 0; j--) {
    const candidate = sorted[j];
    if (candidate.isIndependent) continue;
    if (isPreparationPhase(candidate.type, phaseTypes) && !dependsOnPrep) {
      continue;
    }
    prev = candidate;
    break;
  }

  if (!prev || prev.status === 'completed' || prev.status === 'skipped') {
    return { canComplete: true, blockingPhase: null };
  }

  return { canComplete: false, blockingPhase: prev };
}

