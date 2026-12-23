import type { Department, JobOrder } from '@/types';
import { getJobDepartmentGroup, type MacroDepartmentCode } from './capacity-utils';
import { getDerivedJobStatus } from './job-status';
import {
  getMagFinishingStageInfo,
  getMagPrepStageInfo,
  type MagFinishingStageInfo,
  type MagPrepStageInfo,
  type MagSubView,
} from './mag-projection-utils';
import {
  isProductionPhase,
  resolveDepartmentDependsOnPreparation,
  type PhaseTypeConfig,
} from './phase-utils';
import type { ProductionPhaseBreakdownResult } from './programming-phase-breakdown';

export type JobCurrentOwnerStatusCode =
  | 'CLOSED_OR_SHIPPED'
  | 'IN_FINISHING_MAG'
  | 'READY_FINISHING_MAG'
  | 'IN_PRODUCTION_DEPT'
  | 'WAITING_MATERIALS'
  | 'IN_PREP_MAG'
  | 'WAITING_PREP_MAG'
  | 'READY_PRODUCTION_DEPT';

export type JobOwnerDept = 'MAG' | 'CP' | 'CG' | 'BF' | 'NONE';

export type JobCurrentOwnerTone = 'slate' | 'cyan' | 'emerald' | 'blue' | 'red' | 'amber' | 'purple';

export interface JobCurrentOwnerStatus {
  code: JobCurrentOwnerStatusCode;
  label: string;
  ownerDept: JobOwnerDept;
  tone: JobCurrentOwnerTone;
  nextAction: string;
  isExecutableNowInTab: (activeTab: MacroDepartmentCode, magSubTab?: MagSubView) => boolean;
}

export interface ResolveJobCurrentOwnerParams {
  job: JobOrder;
  deptCode?: string | null;
  mrpSummary?: { state?: string | null } | null;
  magPrepInfo?: MagPrepStageInfo | null;
  magFinishingInfo?: MagFinishingStageInfo | null;
  departments?: ReadonlyArray<Partial<Department>> | null;
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
  todayRefDate?: Date;
}

export type ProductionQueueFilter =
  | 'ALL'
  | 'READY_PROD'
  | 'IN_PROGRESS'
  | 'WAITING_UPSTREAM'
  | 'INCOMPLETE_TIME';

export interface ProductionQueueBucket {
  key: Exclude<ProductionQueueFilter, 'ALL'>;
  label: string;
  count: number;
  hours: number;
  jobIds: Set<string>;
}

export interface ProductionQueueBucketsSummary {
  readyProd: ProductionQueueBucket;
  inProgress: ProductionQueueBucket;
  waitingUpstream: ProductionQueueBucket;
  incompleteTime: ProductionQueueBucket;
}

const MISSING_MRP_STATES = new Set([
  'RED',
  'SUPPLIER_LATE',
  'EXPEDITE_NEEDED',
  'LATE',
  'ORDERED',
]);

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normalizeOwnerDept(rawDept?: string | null): JobOwnerDept {
  const clean = String(rawDept ?? '').trim().toUpperCase();
  if (clean === 'CP' || clean === 'CG' || clean === 'BF' || clean === 'MAG') {
    return clean;
  }
  return 'NONE';
}

function isJobExplicitlyClosed(job: JobOrder, derivedStatus: string): boolean {
  const statusUpper = String(job.status || '').toUpperCase().trim();
  return (
    derivedStatus === 'CHIUSO' ||
    Boolean(job.packingListId) ||
    Boolean(job.forcedCompletion) ||
    statusUpper.includes('SPEDIT') ||
    statusUpper === 'SHIPPED' ||
    statusUpper === 'CHIUSO' ||
    statusUpper === 'CLOSED' ||
    statusUpper === 'ARCHIVIATA' ||
    statusUpper === 'COMPLETATA' ||
    statusUpper === 'CONCLUSA' ||
    statusUpper.includes('ANNULLAT') ||
    statusUpper.includes('CANCEL')
  );
}

function buildExecutableChecker(
  code: JobCurrentOwnerStatusCode,
  ownerDept: JobOwnerDept
): (activeTab: MacroDepartmentCode, magSubTab?: MagSubView) => boolean {
  return (activeTab: MacroDepartmentCode, magSubTab?: MagSubView): boolean => {
    if (code === 'CLOSED_OR_SHIPPED' || code === 'WAITING_MATERIALS') {
      return false;
    }

    if (activeTab === 'MAG') {
      if (magSubTab === 'PREP') {
        return code === 'WAITING_PREP_MAG' || code === 'IN_PREP_MAG';
      }
      if (magSubTab === 'FINISHING') {
        return code === 'READY_FINISHING_MAG' || code === 'IN_FINISHING_MAG';
      }
      return (
        code === 'WAITING_PREP_MAG' ||
        code === 'IN_PREP_MAG' ||
        code === 'READY_FINISHING_MAG' ||
        code === 'IN_FINISHING_MAG'
      );
    }

    const isProdWork = code === 'READY_PRODUCTION_DEPT' || code === 'IN_PRODUCTION_DEPT';
    if (!isProdWork) return false;

    if (activeTab === 'ALL') {
      return true;
    }

    return ownerDept === activeTab;
  };
}

/**
 * Determina un unico stato reale attuale ("In carico ora a...") indipendente dal tab aperto
 * usando esclusivamente dati già presenti in memoria (0 query Firestore).
 */
export function resolveJobCurrentOwnerStatus(
  params: ResolveJobCurrentOwnerParams
): JobCurrentOwnerStatus {
  const {
    job,
    deptCode,
    mrpSummary,
    departments,
    phaseTypes,
    todayRefDate,
  } = params;

  const resolvedGroup = deptCode ? normalizeOwnerDept(deptCode) : normalizeOwnerDept(getJobDepartmentGroup(job));
  const deptLabel = resolvedGroup !== 'NONE' ? resolvedGroup : (String(job.department || '').trim().toUpperCase() || 'Reparto');

  const derivedStatus = getDerivedJobStatus(job, phaseTypes);
  const prepInfo = params.magPrepInfo ?? getMagPrepStageInfo(job, phaseTypes, todayRefDate);
  const finInfo = params.magFinishingInfo ?? getMagFinishingStageInfo(job, phaseTypes, todayRefDate);

  const isClosed =
    isJobExplicitlyClosed(job, derivedStatus) ||
    (finInfo.hasFinishingPhases && finInfo.finishingStatus === 'COMPLETATA_SPEDITA');

  if (isClosed) {
    const code: JobCurrentOwnerStatusCode = 'CLOSED_OR_SHIPPED';
    return {
      code,
      label: 'Spedita / Chiusa',
      ownerDept: 'NONE',
      tone: 'purple',
      nextAction: 'Commessa completata o spedita',
      isExecutableNowInTab: buildExecutableChecker(code, 'NONE'),
    };
  }

  if (finInfo.finishingStatus === 'IN_FINITURA') {
    const code: JobCurrentOwnerStatusCode = 'IN_FINISHING_MAG';
    return {
      code,
      label: 'In Finitura (MAG)',
      ownerDept: 'MAG',
      tone: 'blue',
      nextAction: 'Completare le fasi di controllo qualità / imballo in MAG',
      isExecutableNowInTab: buildExecutableChecker(code, 'MAG'),
    };
  }

  if (finInfo.finishingStatus === 'PRONTA_FINITURA' || derivedStatus === 'FINE_PRODUZIONE') {
    const code: JobCurrentOwnerStatusCode = 'READY_FINISHING_MAG';
    return {
      code,
      label: 'Pronta Finitura (MAG)',
      ownerDept: 'MAG',
      tone: 'cyan',
      nextAction: 'Avviare controllo qualità e imballo in MAG',
      isExecutableNowInTab: buildExecutableChecker(code, 'MAG'),
    };
  }

  const allPhases = Array.isArray(job.phases) ? job.phases : [];
  const prodPhases = allPhases.filter(
    (p) => p && p.status !== 'skipped' && isProductionPhase(p.type, phaseTypes)
  );
  const hasActiveProdPhase = prodPhases.some(
    (p) => p.status === 'in-progress' || (p.status as string) === 'in_progress' || p.status === 'paused'
  );
  const hasStartedProdPhase = prodPhases.some((p) => p.status !== 'pending');

  if (hasActiveProdPhase) {
    const code: JobCurrentOwnerStatusCode = 'IN_PRODUCTION_DEPT';
    return {
      code,
      label: `In Lavorazione (${deptLabel})`,
      ownerDept: resolvedGroup,
      tone: 'blue',
      nextAction: `Completare le fasi produttive in corso in ${deptLabel}`,
      isExecutableNowInTab: buildExecutableChecker(code, resolvedGroup),
    };
  }

  const mrpState = String(mrpSummary?.state ?? '').trim().toUpperCase();
  const isMrpMissing = MISSING_MRP_STATES.has(mrpState);

  if (isMrpMissing && !hasStartedProdPhase) {
    const code: JobCurrentOwnerStatusCode = 'WAITING_MATERIALS';
    return {
      code,
      label: 'Attesa Materiali (MRP)',
      ownerDept: 'NONE',
      tone: 'red',
      nextAction: 'Attendere disponibilità o arrivo materie prime mancanti (MRP)',
      isExecutableNowInTab: buildExecutableChecker(code, 'NONE'),
    };
  }

  if (prepInfo.hasPrepPhases && prepInfo.prepStatus === 'IN_PREPARAZIONE') {
    const code: JobCurrentOwnerStatusCode = 'IN_PREP_MAG';
    return {
      code,
      label: 'In Preparazione (MAG)',
      ownerDept: 'MAG',
      tone: 'amber',
      nextAction: `Completare preparazione MAG prima dell'avvio in ${deptLabel}`,
      isExecutableNowInTab: buildExecutableChecker(code, 'MAG'),
    };
  }

  const dependsOnPrep = resolveDepartmentDependsOnPreparation(
    deptCode ?? job.department,
    departments
  );

  if (dependsOnPrep && prepInfo.hasPrepPhases && !prepInfo.mandatoryPrepDone) {
    const code: JobCurrentOwnerStatusCode = 'WAITING_PREP_MAG';
    return {
      code,
      label: 'Da Preparare (MAG)',
      ownerDept: 'MAG',
      tone: 'amber',
      nextAction: `Completare preparazione MAG prima dell'avvio in ${deptLabel}`,
      isExecutableNowInTab: buildExecutableChecker(code, 'MAG'),
    };
  }

  // Se almeno una fase produttiva è già stata completata e ne restano da fare -> in lavorazione nel reparto
  const hasPartialCompletedProd =
    hasStartedProdPhase && prodPhases.some((p) => p.status === 'pending');

  if (hasPartialCompletedProd) {
    const code: JobCurrentOwnerStatusCode = 'IN_PRODUCTION_DEPT';
    return {
      code,
      label: `In Lavorazione (${deptLabel})`,
      ownerDept: resolvedGroup,
      tone: 'blue',
      nextAction: `Proseguire la fase produttiva successiva in ${deptLabel}`,
      isExecutableNowInTab: buildExecutableChecker(code, resolvedGroup),
    };
  }

  const code: JobCurrentOwnerStatusCode = 'READY_PRODUCTION_DEPT';
  return {
    code,
    label: `Pronta Prod. (${deptLabel})`,
    ownerDept: resolvedGroup,
    tone: 'emerald',
    nextAction: `Avviare lavorazione in ${deptLabel}`,
    isExecutableNowInTab: buildExecutableChecker(code, resolvedGroup),
  };
}

/**
 * Calcola i 4 secchielli operativi cliccabili per i reparti produttivi (CP, CG, BF, TUTTI):
 * - Pronte Prod. (`READY_PRODUCTION_DEPT`)
 * - In Lavorazione (`IN_PRODUCTION_DEPT`)
 * - Attesa MAG / Mat. (`WAITING_PREP_MAG` | `IN_PREP_MAG` | `WAITING_MATERIALS`)
 * - Tempi Incompleti / 0h (`hasPartialMissing || allMissing || knownHours <= 0`, ortogonale)
 *
 * I primi 3 secchielli sono mutuamente esclusivi (nessun doppio conteggio).
 */
export function computeProductionQueueBuckets(
  jobs: ReadonlyArray<JobOrder>,
  ownerStatusByJobId: ReadonlyMap<string, JobCurrentOwnerStatus>,
  breakdownsByJobId: ReadonlyMap<string, ProductionPhaseBreakdownResult>
): ProductionQueueBucketsSummary {
  const readyIds = new Set<string>();
  const inProgressIds = new Set<string>();
  const waitingIds = new Set<string>();
  const incompleteIds = new Set<string>();

  let readyHoursRaw = 0;
  let inProgressHoursRaw = 0;
  let waitingHoursRaw = 0;
  let incompleteHoursRaw = 0;

  for (const job of jobs) {
    const owner = ownerStatusByJobId.get(job.id);
    const breakdown = breakdownsByJobId.get(job.id);
    const knownHours = breakdown?.knownHours ?? 0;

    if (owner) {
      if (owner.code === 'READY_PRODUCTION_DEPT') {
        readyIds.add(job.id);
        readyHoursRaw += knownHours;
      } else if (owner.code === 'IN_PRODUCTION_DEPT') {
        inProgressIds.add(job.id);
        inProgressHoursRaw += knownHours;
      } else if (
        owner.code === 'WAITING_PREP_MAG' ||
        owner.code === 'IN_PREP_MAG' ||
        owner.code === 'WAITING_MATERIALS'
      ) {
        waitingIds.add(job.id);
        waitingHoursRaw += knownHours;
      }
    }

    const isIncomplete =
      !breakdown ||
      breakdown.hasPartialMissing ||
      breakdown.allMissing ||
      breakdown.knownHours <= 0;

    if (isIncomplete) {
      incompleteIds.add(job.id);
      incompleteHoursRaw += knownHours;
    }
  }

  return {
    readyProd: {
      key: 'READY_PROD',
      label: 'Pronte Prod.',
      count: readyIds.size,
      hours: round1(readyHoursRaw),
      jobIds: readyIds,
    },
    inProgress: {
      key: 'IN_PROGRESS',
      label: 'In Lavorazione',
      count: inProgressIds.size,
      hours: round1(inProgressHoursRaw),
      jobIds: inProgressIds,
    },
    waitingUpstream: {
      key: 'WAITING_UPSTREAM',
      label: 'Attesa MAG / Mat.',
      count: waitingIds.size,
      hours: round1(waitingHoursRaw),
      jobIds: waitingIds,
    },
    incompleteTime: {
      key: 'INCOMPLETE_TIME',
      label: 'Tempi Incompleti / 0h',
      count: incompleteIds.size,
      hours: round1(incompleteHoursRaw),
      jobIds: incompleteIds,
    },
  };
}

export function matchesProductionQueueFilter(
  jobId: string,
  filter: ProductionQueueFilter,
  buckets: ProductionQueueBucketsSummary | null | undefined
): boolean {
  if (filter === 'ALL' || !buckets) return true;
  switch (filter) {
    case 'READY_PROD':
      return buckets.readyProd.jobIds.has(jobId);
    case 'IN_PROGRESS':
      return buckets.inProgress.jobIds.has(jobId);
    case 'WAITING_UPSTREAM':
      return buckets.waitingUpstream.jobIds.has(jobId);
    case 'INCOMPLETE_TIME':
      return buckets.incompleteTime.jobIds.has(jobId);
    default:
      return true;
  }
}

