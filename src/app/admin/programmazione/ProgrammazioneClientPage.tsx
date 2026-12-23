"use client";

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { getNcShippingReasonLabel } from '@/lib/nc-utils';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  RefreshCw,
  Search,
  Printer,
  Play,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  FileSpreadsheet,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  CalendarCheck,
  PlusCircle,
  Upload,
  Combine,
  BellRing,
  BellOff,
  Bell,
  HelpCircle,
  Loader2,
  Zap,
  CornerDownLeft,
  CalendarDays,
  Layers,
  Calendar,
  Clock,
  Truck,
  Download,
  AlertCircle,
  PackageCheck,
  Pencil,
  RotateCcw,
  Undo2,
  Lock,
  Trash2,
  Calculator,
  Circle,
  PauseCircle,
  Eye,
  EyeOff,
  Hourglass,
  Activity,
  Target,
  Split,
  ChevronDown,
  Users,
  FastForward,
  BarChart3,
  Settings2
} from 'lucide-react';
import { format, startOfISOWeek, endOfISOWeek, getISOWeek, getISOWeekYear, addWeeks, subWeeks } from 'date-fns';
import { it } from 'date-fns/locale';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { MaskedDatePicker } from '@/components/ui/masked-date-picker';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuPortal,
} from "@/components/ui/dropdown-menu";
import { useToast } from '@/hooks/use-toast';
import { parseRobustDate, formatToDateInputMask, commitDateInputMask, cn } from '@/lib/utils';
import { classifyBulkSelection } from '@/lib/programmazione-bulk-utils';
import { isJobEligibleForBomResync } from '@/lib/job-bom-resync';
import {
  computeEarlyCompletionSchedulePatch,
  computeRollbackSchedulePatch,
  toClientJobSchedulePatch,
  type EarlyCompletionSchedulePatch,
  type RollbackSchedulePatch,
} from '@/lib/early-completion-utils';
import { mergeServerAndLocalJobForOdlPrint } from '@/lib/bom-import-utils';
import type { JobOrder, Department, RawMaterial, PurchaseOrder, Article, WorkCycle, JobPhase, WorkPhaseTemplate, MaterialWithdrawal, JobBillOfMaterialsItem } from '@/types';
import type { GlobalSettings } from '@/lib/settings-types';
import {
  calculateMRPTimelines,
  type MRPTimelineEntry,
  classifyGlobalMRPAlarms,
  isBOMItemPhaseCompleted,
  buildJobComponentWithdrawalIndex,
  getJobComponentWithdrawnQty,
} from '@/lib/mrp-utils';
import { isJobEligibleForArticleSync, computeArticleCycleSyncForJob, buildInitialJobPhasesFromMaster } from '@/lib/article-cycle-sync';
import { syncJobBOMItems, calculateBOMRequirement } from '@/lib/inventory-utils';
import { getCleanOdlValue, getJobCleanOdl } from '@/lib/odl-numerator';
import { isSameJobAnnoCompetenza } from '@/lib/odl-unification-utils';
import { evaluateJobStartEligibility } from '@/lib/job-status';
import { quickArticleCache } from '@/lib/quick-article-cache';
import {
  withNetworkRetry,
  withSilentNetworkRetry,
  handleFirestoreListenerError,
  emitNetworkStatus,
  PROGRAMMAZIONE_SWR_CONFIG,
} from '@/lib/network-resilience';
import {
  printOdlContainerViaIframe,
  generateOptimizedOdlPdf,
  waitForOdlContainerReady,
  buildSingleOdlDocumentTitle,
  buildBulkOdlDocumentTitle,
} from '@/lib/odl-print-engine';
import {
  resolveBulkPrintSelection,
  toggleSelectedJobId,
} from '@/lib/odl-bulk-print-utils';
import ODLPrintTemplate from '@/components/odl/ODLPrintTemplate';
import KitOdlPrintTemplate, { type KitOdlGroupMode } from '@/components/odl/KitOdlPrintTemplate';
import ODLPreviewModal, { type OdlPreviewPayload } from '@/components/admin/ODLPreviewModal';
import { resolveJobKitInfo } from '@/lib/kit-article-utils';
import { LocalDrawingToolbarIndicator } from '@/components/admin/LocalDrawingFolderCard';
import { resolveLocalDrawingsBatch } from '@/lib/local-drawing-store';
import { ODLConfig, DEFAULT_ODL_CONFIG } from '@/lib/odl-config';
import { SmartJobModal } from '@/components/mrp/SmartJobModal';
import { SmartPasteModal } from '@/components/mrp/SmartPasteModal';
import { ExcelImportModal } from '@/components/mrp/ExcelImportModal';
import { ManualMultiAddModal } from '@/components/mrp/ManualMultiAddModal';
import { EditStandardJobModal } from '@/components/mrp/EditStandardJobModal';
import { ContoLavoroModal } from '@/components/mrp/ContoLavoroModal';
import { QuickArticleEditDrawer } from '@/components/mrp/QuickArticleEditDrawer';
import { WeeklyCapacityDrawer } from '@/components/admin/WeeklyCapacityDrawer';
import { WorkloadReportDrawer } from '@/components/admin/WorkloadReportDrawer';
import JobQuickDetailDialog from '@/components/programmazione/JobQuickDetailDialog';
import JobTimeReportDialog from '@/components/programmazione/JobTimeReportDialog';
import {
  INITIAL_QUICK_DETAIL_NAV_STATE,
  closeQuickDetailModal,
  closeSubModalAndRestoreQuickDetail,
  isJobLive,
  openQuickDetailModal,
  openSubModalFromQuickDetail,
  openSubModalFromTable,
  remapQuickDetailNavigationJobId,
  type QuickDetailNavigationState,
} from '@/lib/job-quick-detail-utils';
import type { CompanyClosure } from '@/lib/company-calendar-utils';
import { MagProgrammingHeader, type MagWeeklyCapacitySummary } from '@/components/admin/MagProgrammingHeader';
import { useAuth } from '@/components/auth/AuthProvider';
import { syncJobOrderDates } from '@/app/admin/data-management/actions';
import {
  computeMagDashboardSummary,
  countActiveMagJobs,
  getMagFinishingStageInfo,
  getMagPrepStageInfo,
  getProductionHandoffBadge,
  type MagFilterOption,
  type MagFinishingStageInfo,
  type MagPrepStageInfo,
  type MagSubView,
  type ProductionHandoffBadge,
} from '@/lib/mag-projection-utils';
import { computeMagAreaHours } from '@/lib/mag-time-utils';
import {
  aggregateOpenHoursByProductionPhase,
  breakdownHasOpenProductionPhase,
  computeProductionPhaseBreakdown,
  resolvePhaseTargetMinutesForJob,
  summarizeDepartmentTimeQuality,
  type ProductionPhaseBreakdownResult,
} from '@/lib/programming-phase-breakdown';
import {
  computeProductionQueueBuckets,
  matchesProductionQueueFilter,
  resolveJobCurrentOwnerStatus,
  type JobCurrentOwnerStatus,
  type ProductionQueueFilter,
} from '@/lib/job-current-owner-status';
import {
  isFinishingPhase,
  isPreparationPhase,
  isProductionPhase,
  type PhaseTypeConfig,
} from '@/lib/phase-utils';
import { SplitJobDialog } from '@/components/mrp/SplitJobDialog';
import { ConfirmOdlDialog } from '@/components/mrp/ConfirmOdlDialog';
import { EditJobNoteDialog } from '@/components/mrp/EditJobNoteDialog';
import {
  getJobOrders,
  getActiveJobOrders,
  fetchCompletedJobOrdersAction,
  getMrpSyncMeta,
  getTargetedMRPData,
  forceRecalculateMRPAction,
  toggleJobPrinted,
  markJobAsPrinted,
  markJobAsPrintedAndInProduction,
  startJobProduction,
  getNextOdlNumber,
  updateJobExecutionStatus,
  updateJobOdlNumber,
  checkUniqueODL,
  assignUnifiedOdlForPrint,
  updateJobStatus,
  updateJobNote,
  updateJobDeliveryDate,
  updateJobAssignedWeek,
  bulkUpdateJobDeliveryDate,
  bulkShipJobs,
  bulkStartProductionAndPrint,
  bulkStartProduction,
  bulkMarkJobsAsPrinted,
  getCapacityBuckets,
  saveCapacityBucket,
  propagateCapacityForward,
  exportPlanningReportAction,
  deleteJobOrder,
  bulkDeleteJobOrders,
  muteMaterialOnJob,
  unmuteMaterialOnJob,
  toggleExternalizedMaterial,
  updateExternalizedMaterials,
  getOdlPrintData,
  resyncJobsBomFromCatalog,
  getCompanyCalendarSettings,
  type DayCapacityConfigData
} from './actions';
import {
  AGGREGATE_PRODUCTION_DEPTS,
  CAPACITY_DAY_KEYS,
  EMPTY_CAPACITY_BUCKET,
  aggregateCompanyCapacity,
  calculateWeeklyAvailableHours,
  computeDynamicViewSummary,
  computePrimaryCapacityDashboard,
  formatCompactHours,
  getJobDepartmentGroup,
  isCapacityPeriodAtOrAfter,
  type CapacityDayKey,
  type MacroDepartmentCode,
  type ProductionDepartmentCode,
} from '@/lib/capacity-utils';
export { getJobDepartmentGroup, type MacroDepartmentCode };
import { collection, onSnapshot, getDocs, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { getJobDisplayStatus, getDerivedJobStatus, rollbackLastCompletedPhase, type JobDisplayStatus } from '@/lib/job-status';
import { resolveJobWeekAndYear } from '@/lib/job-week-utils';
import {
  DEFAULT_JOB_MUTATION_SHIELD_TTL_MS,
  createPendingJobMutationEntry,
  isAlreadyInProductionErrorMessage,
  mergeIncomingJobsWithPendingMutations,
  shouldAcceptAsyncFetch,
  type PendingJobMutationEntry,
} from '@/lib/jobs-state-sync-utils';
import {
  DEFAULT_MRP_SYNC_META,
  normalizeMrpSyncMeta,
  evaluateMrpSyncDiff,
  acknowledgeLocalMrpSyncMeta,
  collectGlobalMrpCodes,
  upsertPurchaseOrdersIntoCache,
  hasFullStockHydration,
  type MrpSyncMeta,
  type MrpSyncDomain,
} from '@/lib/mrp-sync-utils';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';

interface ProgrammazioneClientPageProps {
  initialJobs: JobOrder[];
  initialDepartments: Department[];
  initialArticles?: Article[];
  initialWorkCycles?: WorkCycle[];
  initialPhaseTemplates?: WorkPhaseTemplate[];
  initialGlobalSettings?: GlobalSettings | null;
  initialOdlConfig?: ODLConfig;
  initialCapacities?: Record<string, DayCapacityConfigData>;
  initialMaterialSessions?: any[];
  initialNextOdl?: string;
  initialMrpSyncMeta?: MrpSyncMeta;
  initialCompanyClosures?: CompanyClosure[];
}

// 5 Macro-Gruppi Reparti (CP, CG, BF + MAG)
interface MacroDepartment {
  code: MacroDepartmentCode;
  label: string;
  badge: string;
}

const MACRO_DEPARTMENTS: MacroDepartment[] = [
  { code: 'ALL', label: 'TUTTI', badge: 'ALL' },
  { code: 'CP', label: 'CONNESSIONI PICCOLE (CP)', badge: 'CP' },
  { code: 'CG', label: 'CONNESSIONI GRANDI (CG)', badge: 'CG' },
  { code: 'BF', label: 'REPARTO BARRE (BF)', badge: 'BF' },
  { code: 'MAG', label: 'MAGAZZINO (MAG)', badge: 'MAG' },
];

export type JobStatusOption = JobDisplayStatus;
export type StatusFilterOption = 'ALL' | 'Pianificata' | 'In Produzione' | 'Completato Prod.' | 'Spedita';

export function normalizeJobStatus(jobOrStatus: JobOrder | string | undefined): JobStatusOption {
  if (!jobOrStatus) return 'Pianificata';
  if (typeof jobOrStatus === 'object') {
    return getJobDisplayStatus(jobOrStatus);
  }
  const s = String(jobOrStatus).toUpperCase().trim();
  if (s.includes('SPEDIT') || s === 'SHIPPED') return 'Spedito';
  if (s.includes('FINE') || s.includes('COMPLET') || s === 'CLOSED' || s === 'CHIUSO') return 'Completato Prod.';
  if (s.includes('PROD') || s.includes('LAVORAZ') || s.includes('ATTIV') || s.includes('ACTIVE') || s.includes('IN_PROGRESS') || s === 'DA_INIZIARE') return 'In Produzione';
  return 'Pianificata';
}

export function isJobFinished(jobOrStatus: JobOrder | string | undefined): boolean {
  if (!jobOrStatus) return false;
  if (typeof jobOrStatus === 'object') {
    const norm = getJobDisplayStatus(jobOrStatus);
    return norm === 'Completato Prod.' || norm === 'Spedito';
  }
  const norm = normalizeJobStatus(jobOrStatus);
  return norm === 'Completato Prod.' || norm === 'Spedito';
}

import {
  calculateJobHours,
  getTimeReliabilityStatus,
  getTimeReliabilityMeta,
  type TimeReliabilityStatus,
  type TimeReliabilityMeta
} from '@/lib/time-reliability';

import {
  STATUS_WEIGHTS,
  getJobStatusPriority,
  defaultJobStatusComparator,
} from '@/lib/job-sorting';

export {
  calculateJobHours,
  getTimeReliabilityStatus,
  getTimeReliabilityMeta,
  type TimeReliabilityStatus,
  type TimeReliabilityMeta,
  STATUS_WEIGHTS,
  getJobStatusPriority,
  defaultJobStatusComparator,
};

export interface WeekOption {
  value: string;
  weekNumber: number;
  year: number;
  label: string;
  shortLabel: string;
  date: Date;
}

/**
 * FASE 48: Generatore Dinamico delle Opzioni Settimana (Standard ISO 8601)
 * Analizza TUTTE le commesse caricate (jobs), estrae il minimo e massimo delle date (consegna / fine prep. / assegnata),
 * e genera ininterrottamente tutte le settimane dell'intervallo garantendo:
 * - Baseline minima (almeno da -4 a +12 settimane rispetto alla data corrente) per pianificazione rapida
 * - Copertura dinamica continua per qualsiasi commessa distante nel futuro (es. Marzo anno successivo)
 * - Inclusione dell'anno (es. "Sett. 1 / 2027") se l'elenco scavalca l'anno corrente o tocca più anni
 */
export function generateAvailableWeeksFromJobs(jobs: JobOrder[] = []): WeekOption[] {
  const now = new Date();
  const currentIsoWeek = getISOWeek(now);
  const currentIsoYear = getISOWeekYear(now);
  const currentMonday = startOfISOWeek(now);
  currentMonday.setHours(12, 0, 0, 0);

  // Baseline minima per navigazione immediata attorno ad oggi
  let minDate = addWeeks(currentMonday, -4);
  let maxDate = addWeeks(currentMonday, 12);

  // Analizza TUTTE le commesse caricate
  for (const job of jobs) {
    const candidates = [
      job.assignedDate,
      job.dataConsegnaFinale,
      job.dataFinePreparazione,
    ];

    for (const cand of candidates) {
      if (!cand || typeof cand !== 'string' || !cand.trim()) continue;
      const d = parseRobustDate(cand);
      if (d && !isNaN(d.getTime())) {
        const y = d.getFullYear();
        if (y >= 2020 && y <= 2040) {
          if (d.getTime() < minDate.getTime()) minDate = d;
          if (d.getTime() > maxDate.getTime()) maxDate = d;
        }
      }
    }

    // Se la commessa ha un targetWeek esplicito nel formato YYYY-Www
    if (job.targetWeek && typeof job.targetWeek === 'string') {
      const match = job.targetWeek.match(/^(\d{4})-W(\d{1,2})$/i);
      if (match) {
        const y = parseInt(match[1], 10);
        const w = parseInt(match[2], 10);
        if (y >= 2020 && y <= 2040 && w >= 1 && w <= 53) {
          const jan4 = new Date(y, 0, 4, 12, 0, 0);
          const mondayW1 = startOfISOWeek(jan4);
          const mondayTarget = addWeeks(mondayW1, w - 1);
          if (mondayTarget.getTime() < minDate.getTime()) minDate = mondayTarget;
          if (mondayTarget.getTime() > maxDate.getTime()) maxDate = mondayTarget;
        }
      }
    }
  }

  // Aggiungi un buffer di 2 settimane dopo la data massima per consentire slittamenti futuri
  maxDate = addWeeks(maxDate, 2);

  const startMonday = startOfISOWeek(minDate);
  startMonday.setHours(12, 0, 0, 0);

  const endMonday = startOfISOWeek(maxDate);
  endMonday.setHours(12, 0, 0, 0);

  const minYear = getISOWeekYear(startMonday);
  const maxYear = getISOWeekYear(endMonday);
  const hasMultipleYears = minYear !== maxYear || minYear !== currentIsoYear || maxYear !== currentIsoYear;

  const options: WeekOption[] = [];
  let cursor = new Date(startMonday);
  const maxIterations = 260; // Failsafe (fino a 5 anni di settimane continue)
  let iterations = 0;

  while (cursor.getTime() <= endMonday.getTime() && iterations < maxIterations) {
    iterations++;
    const w = getISOWeek(cursor);
    const y = getISOWeekYear(cursor);
    const start = startOfISOWeek(cursor);
    const end = endOfISOWeek(cursor);
    const isCurrent = w === currentIsoWeek && y === currentIsoYear;

    const startDay = format(start, 'dd');
    const startMonth = format(start, 'MMM', { locale: it }).slice(0, 3);
    const endDay = format(end, 'dd');
    const endMonth = format(end, 'MMM', { locale: it }).slice(0, 3);

    const capitalizedStartMonth = startMonth.charAt(0).toUpperCase() + startMonth.slice(1);
    const capitalizedEndMonth = endMonth.charAt(0).toUpperCase() + endMonth.slice(1);

    const rangeLabel = `${startDay} ${capitalizedStartMonth} - ${endDay} ${capitalizedEndMonth}`;
    const yearSuffix = (hasMultipleYears || y !== currentIsoYear) ? ` / ${y}` : '';

    options.push({
      value: `${y}-W${w}`,
      weekNumber: w,
      year: y,
      label: `Sett. ${w}${yearSuffix} ${isCurrent ? '(Corrente)' : ''} • ${rangeLabel}`,
      shortLabel: `Sett. ${w}${yearSuffix} (${rangeLabel})`,
      date: new Date(cursor),
    });

    cursor = addWeeks(cursor, 1);
  }

  return options;
}

/**
 * FASE 48 & FASE 123-BIS: Risoluzione Settimana e Anno Commessa tramite SSoT condivisa `resolveJobWeekAndYear`.
 * Nei reparti produttivi fa fede esclusivamente `dataConsegnaFinale` (salvo override manuale esplicito da dropdown Settimana);
 * `dataFinePreparazione` non influisce mai sul secchiello settimanale produttivo.
 */
export function getJobWeekAndYear(job: JobOrder): { week: number; year: number } | null {
  return resolveJobWeekAndYear(job);
}

/**
 * FASE 16 & FASE 57: Roll-over (Time-shifting) per commesse attive in ritardo e ancoraggio commesse completate.
 * - Se la commessa è attiva (non completata/spedita) ed ha data antecedente alla settimana in corso,
 *   viene forzata e visualizzata nel secchiello della Settimana Corrente.
 * - Se la commessa è completata/spedita ma è stata chiusa in una settimana successiva rispetto alla data prevista
 *   (es. commessa rollata al presente e completata nella settimana corrente o successiva),
 *   rimane ancorata alla settimana effettiva di completamento senza saltare indietro nel passato.
 */
export function getJobEffectiveWeek(job: JobOrder, now: Date = new Date()): { week: number; year: number; isRolledOver: boolean } | null {
  const weekInfo = getJobWeekAndYear(job);
  if (!weekInfo) return null;

  const currentIsoWeek = getISOWeek(now);
  const currentIsoYear = getISOWeekYear(now);

  const isActive = !isJobFinished(job);
  const isPastWeek = weekInfo.year < currentIsoYear || (weekInfo.year === currentIsoYear && weekInfo.week < currentIsoWeek);

  if (isActive && isPastWeek) {
    return {
      week: currentIsoWeek,
      year: currentIsoYear,
      isRolledOver: true,
    };
  }

  // FASE 57: Se la commessa è conclusa/spedita, verifichiamo la data effettiva di completamento
  // per mantenerla ancorata alla settimana di esecuzione se successiva a quella originariamente pianificata
  if (!isActive && isPastWeek) {
    const completionRaw = job.overallEndTime || (job as any).lastStatusChange || job.updatedAt;
    if (completionRaw) {
      const dCompletion = parseRobustDate(completionRaw);
      if (dCompletion && !isNaN(dCompletion.getTime())) {
        const compWeek = getISOWeek(dCompletion);
        const compYear = getISOWeekYear(dCompletion);
        const isCompLater = compYear > weekInfo.year || (compYear === weekInfo.year && compWeek > weekInfo.week);
        if (isCompLater) {
          return {
            week: compWeek,
            year: compYear,
            isRolledOver: true,
          };
        }
      }
    }
  }

  return {
    ...weekInfo,
    isRolledOver: false,
  };
}

interface DayCapacityConfig {
  L: number;
  M: number;
  Me: number;
  G: number;
  V: number;
  overtime: number;
}

const DEFAULT_CAPACITY: DayCapacityConfig = {
  L: 4,
  M: 4,
  Me: 4,
  G: 4,
  V: 4,
  overtime: 0,
};

type SortField = 'ordinePF' | 'cliente' | 'dataConsegna' | 'statoCommessa';

export function formatDateForDisplay(isoOrStr?: string): string {
  if (!isoOrStr) return '';
  const d = parseRobustDate(isoOrStr);
  if (!d) return isoOrStr;
  return format(d, 'dd/MM/yyyy');
}

export type JobMRPSummary = {
  state: 'RED' | 'SUPPLIER_LATE' | 'EXPEDITE_NEEDED' | 'LATE' | 'ORDERED' | 'GREEN' | 'NO_BOM' | 'LOADING' | 'COMPLETED' | 'SESSION_OPEN' | 'READY';
  label: string;
  badgeClass: string;
  dotClass: string;
  details: string[];
};

// =========================================================================
// OTTIMIZZAZIONE PERFORMANCE: ISOLAMENTO STATO LOCALE E SALVATAGGIO DIFFERITO
// =========================================================================

interface InlineDeliveryDateCellProps {
  job: JobOrder;
  onSaveDeliveryDate: (job: JobOrder, isoFormatted: string, parsedDate?: Date) => Promise<void> | void;
}

const InlineDeliveryDateCell = React.memo(function InlineDeliveryDateCell({
  job,
  onSaveDeliveryDate,
}: InlineDeliveryDateCellProps) {
  const { toast } = useToast();
  const initialDisplay = formatDateForDisplay(job.dataConsegnaFinale);
  const [localText, setLocalText] = useState<string>(initialDisplay);
  const isSubmittingRef = useRef(false);

  // Sincronizza lo stato locale se la data della commessa cambia dall'esterno (es. modale di modifica, azione massiva o fetch)
  useEffect(() => {
    setLocalText(formatDateForDisplay(job.dataConsegnaFinale));
  }, [job.dataConsegnaFinale]);

  // FASE 16: Guardrail & Allarmi Data Consegna
  const isDeliveryDateMissing = !job.dataConsegnaFinale || !job.dataConsegnaFinale.trim();

  let isDeliveryDateExpired = false;
  if (!isDeliveryDateMissing) {
    const d = parseRobustDate(job.dataConsegnaFinale);
    if (d && !isNaN(d.getTime())) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const dMid = new Date(d);
      dMid.setHours(0, 0, 0, 0);
      // Data nel passato E non completata/spedita
      isDeliveryDateExpired = dMid < today && !isJobFinished(job);
    }
  }

  const handleCommit = async () => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    try {
      const trimmed = localText.trim();
      const originalFormatted = formatDateForDisplay(job.dataConsegnaFinale);

      // Se il valore locale all'onBlur è identico al valore originale della commessa, non fare assolutamente nulla (evita chiamate a vuoto)
      if (trimmed === originalFormatted) {
        return;
      }

      // Se il campo è stato completamente svuotato
      if (!trimmed) {
        if (!job.dataConsegnaFinale) {
          setLocalText('');
          return;
        }
        await onSaveDeliveryDate(job, '');
        return;
      }

      // Parsing flessibile GG/MM/AAAA, GG/MM/AA o YYYY-MM-DD
      const { committedDate } = commitDateInputMask(trimmed);
      const parsed = committedDate || parseRobustDate(trimmed);
      if (!parsed || isNaN(parsed.getTime())) {
        toast({
          variant: "destructive",
          title: "Formato Data Errato",
          description: `Inserisci la data in formato GG/MM/AAAA (es. 25/11/2026).`,
        });
        // Revert al valore originale
        setLocalText(originalFormatted);
        return;
      }

      const isoFormatted = format(parsed, 'yyyy-MM-dd');
      if (isoFormatted === job.dataConsegnaFinale) {
        // Data equivalente, uniforma solo la visualizzazione locale
        setLocalText(format(parsed, 'dd/MM/yyyy'));
        return;
      }

      // Aggiorna subito la visualizzazione locale al formato pulito dd/MM/yyyy
      setLocalText(format(parsed, 'dd/MM/yyyy'));

      // Chiamata differita (onBlur o Invio) al genitore per operazioni pesanti e salvataggio DB
      await onSaveDeliveryDate(job, isoFormatted, parsed);
    } finally {
      isSubmittingRef.current = false;
    }
  };

  return (
    <div className="relative flex items-center">
      {isDeliveryDateMissing && (
        <span
          className="absolute left-1.5 top-1/2 -translate-y-1/2 pointer-events-none text-red-500"
          title="Data mancante: obbligatoria per avviare la commessa!"
        >
          <AlertCircle className="h-3.5 w-3.5 animate-pulse text-red-500" />
        </span>
      )}
      {isDeliveryDateExpired && !isDeliveryDateMissing && (
        <span
          className="absolute left-1.5 top-1/2 -translate-y-1/2 pointer-events-none text-red-500"
          title="Attenzione: Commessa scaduta/in ritardo!"
        >
          <AlertTriangle className="h-3 w-3 text-red-500" />
        </span>
      )}
      <input
        type="text"
        inputMode="numeric"
        maxLength={10}
        value={localText}
        placeholder={isDeliveryDateMissing ? "Manca Data!" : "GG/MM/AAAA"}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          // Isolamento dello stato locale: auto-slash in tempo reale senza propagazione al genitore
          setLocalText(formatToDateInputMask(e.target.value));
        }}
        onBlur={handleCommit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setLocalText(formatDateForDisplay(job.dataConsegnaFinale));
            e.currentTarget.blur();
          }
        }}
        className={cn(
          "h-6 text-[11px] font-mono font-semibold text-center px-1 py-0 w-full rounded border transition-colors",
          "hover:border-primary/50 focus:border-primary focus:ring-1 focus:ring-primary",
          isDeliveryDateMissing && "border-red-500 bg-red-500/10 text-red-600 dark:text-red-400 placeholder:text-red-500 font-bold pl-5",
          isDeliveryDateExpired && "border-red-500 bg-red-50/20 dark:bg-red-950/20 text-red-600 dark:text-red-400 font-bold pl-5",
          !isDeliveryDateMissing && !isDeliveryDateExpired && (
            !job.dataConsegnaFinale
              ? "border-dashed border-muted-foreground/40 bg-muted/20 text-muted-foreground"
              : "border-border bg-background text-foreground"
          )
        )}
        title={
          isDeliveryDateMissing
            ? "Data Mancante! È severamente vietato avviare senza Data Consegna."
            : isDeliveryDateExpired
              ? "Data Scaduta nel passato! Commessa in ritardo."
              : "Clicca per modificare la data (GG/MM/AAAA) e premi Invio"
        }
      />
    </div>
  );
});

interface InlinePrepDateCellProps {
  job: JobOrder;
  prepInfo: MagPrepStageInfo;
  onSavePrepDate: (job: JobOrder, isoFormatted: string, parsedDate?: Date) => Promise<void> | void;
}

const InlinePrepDateCell = React.memo(function InlinePrepDateCell({
  job,
  prepInfo,
  onSavePrepDate,
}: InlinePrepDateCellProps) {
  const { toast } = useToast();
  const initialDisplay = formatDateForDisplay(job.dataFinePreparazione);
  const [localText, setLocalText] = useState<string>(initialDisplay);
  const isSubmittingRef = useRef(false);

  useEffect(() => {
    setLocalText(formatDateForDisplay(job.dataFinePreparazione));
  }, [job.dataFinePreparazione]);

  const deliveryShort = useMemo(() => {
    if (!job.dataConsegnaFinale) return '';
    const d = parseRobustDate(job.dataConsegnaFinale);
    return d && !isNaN(d.getTime()) ? format(d, 'dd/MM') : '';
  }, [job.dataConsegnaFinale]);

  const handleCommit = async () => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    try {
      const trimmed = localText.trim();
      const originalFormatted = formatDateForDisplay(job.dataFinePreparazione);
      if (trimmed === originalFormatted) return;

      if (!trimmed) {
        if (!job.dataFinePreparazione) {
          setLocalText('');
          return;
        }
        await onSavePrepDate(job, '');
        return;
      }

      const { committedDate } = commitDateInputMask(trimmed);
      const parsed = committedDate || parseRobustDate(trimmed);
      if (!parsed || isNaN(parsed.getTime())) {
        toast({
          variant: "destructive",
          title: "Formato Data Errato",
          description: `Inserisci la data in formato GG/MM/AAAA (es. 04/12/2026).`,
        });
        setLocalText(originalFormatted);
        return;
      }

      const isoFormatted = format(parsed, 'yyyy-MM-dd');
      if (isoFormatted === job.dataFinePreparazione) {
        setLocalText(format(parsed, 'dd/MM/yyyy'));
        return;
      }

      setLocalText(format(parsed, 'dd/MM/yyyy'));
      await onSavePrepDate(job, isoFormatted, parsed);
    } finally {
      isSubmittingRef.current = false;
    }
  };

  return (
    <div className="flex flex-col items-center gap-0.5">
      <input
        type="text"
        inputMode="numeric"
        maxLength={10}
        value={localText}
        placeholder="GG/MM/AAAA"
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setLocalText(formatToDateInputMask(e.target.value))}
        onBlur={handleCommit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setLocalText(formatDateForDisplay(job.dataFinePreparazione));
            e.currentTarget.blur();
          }
        }}
        className={cn(
          "h-6 text-[11px] font-mono font-semibold text-center px-1 py-0 w-full rounded border transition-colors",
          "hover:border-primary/50 focus:border-primary focus:ring-1 focus:ring-primary",
          prepInfo.isMissingPrepDate
            ? "border-dashed border-amber-500/70 bg-amber-500/10 text-amber-700 dark:text-amber-300"
            : "border-border bg-background text-foreground"
        )}
        title="Data Fine Preparazione (Magazzino): aggiorna il secchiello MAG senza alterare i reparti CP/CG/BF"
      />
      <div className="flex items-center justify-center gap-1 flex-wrap leading-none">
        {prepInfo.isMissingPrepDate && (
          <span className="text-[9px] font-semibold px-1 py-0 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
            Prep. mancante
          </span>
        )}
        {deliveryShort && (
          <span className="text-[9px] font-mono text-muted-foreground">
            Cons: {deliveryShort}
          </span>
        )}
      </div>
    </div>
  );
});

interface InlineOdlCellProps {
  job: JobOrder;
  onSaveOdl: (job: JobOrder, newOdl: string) => Promise<boolean | void> | void;
}

export { getCleanOdlValue, getJobCleanOdl };

const InlineOdlCell = React.memo(function InlineOdlCell({
  job,
  onSaveOdl,
}: InlineOdlCellProps) {
  const currentOdl = getJobCleanOdl(job);
  const [localVal, setLocalVal] = useState<string>(currentOdl);
  const [isError, setIsError] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const isSubmittingRef = useRef(false);

  useEffect(() => {
    setLocalVal(getJobCleanOdl(job));
    setIsError(false);
  }, [job]);

  const handleCommit = async () => {
    if (isSubmittingRef.current) return;
    const trimmed = localVal.trim();
    const cleanToSave = getCleanOdlValue(trimmed);
    const currentClean = getJobCleanOdl(job);
    if (cleanToSave === currentClean) {
      setLocalVal(currentClean);
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      const success = await onSaveOdl(job, cleanToSave);
      if (success === false) {
        setIsError(true);
        setLocalVal(currentClean);
        setTimeout(() => setIsError(false), 2500);
      }
    } catch {
      setIsError(true);
      setLocalVal(currentClean);
      setTimeout(() => setIsError(false), 2500);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <input
      type="text"
      value={localVal}
      placeholder="N/D"
      disabled={isSubmitting}
      onChange={(e) => {
        if (isError) setIsError(false);
        setLocalVal(e.target.value);
      }}
      onBlur={handleCommit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          setLocalVal(getJobCleanOdl(job));
          setIsError(false);
          e.currentTarget.blur();
        }
      }}
      className={cn(
        "h-6 text-[11px] font-mono font-bold text-center px-1 py-0 w-full rounded border transition-colors",
        "placeholder:text-gray-400 dark:placeholder:text-gray-500 placeholder:font-normal placeholder:opacity-80",
        "hover:border-primary/50 focus:border-primary focus:ring-1 focus:ring-primary",
        isError && "border-red-500 bg-red-500/10 text-red-500 ring-1 ring-red-500",
        !isError && !localVal && "border-dashed border-muted-foreground/30 bg-muted/10 text-muted-foreground",
        !isError && localVal && "border-border bg-background text-foreground",
        isSubmitting && "opacity-60 cursor-wait"
      )}
    />
  );
});

// =========================================================================
// FASE 68: TORRE DI CONTROLLO AVANZAMENTO FASI (POPOVER & PROGRESS BAR)
// =========================================================================

function formatPhaseSeconds(seconds: number): string {
  if (!seconds || seconds <= 0) return '0s';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s > 0 ? `${s}s` : ''}`.trim();
  return `${s}s`;
}

function calculatePhaseActualTime(phase: JobPhase): { seconds: number; isActive: boolean; formatted: string } {
  if (!phase.workPeriods || !Array.isArray(phase.workPeriods)) {
    return { seconds: 0, isActive: false, formatted: '0s' };
  }
  let totalMs = 0;
  let isActive = false;
  phase.workPeriods.forEach((wp) => {
    if (!wp) return;
    if (wp.start) {
      const startMs = new Date(wp.start).getTime();
      if (!isNaN(startMs)) {
        if (wp.end) {
          const endMs = new Date(wp.end).getTime();
          if (!isNaN(endMs) && endMs > startMs) {
            totalMs += endMs - startMs;
          }
        } else {
          isActive = true;
          const currentMs = Date.now();
          if (currentMs > startMs) {
            totalMs += currentMs - startMs;
          }
        }
      }
    }
  });
  const seconds = Math.floor(totalMs / 1000);
  return { seconds, isActive, formatted: formatPhaseSeconds(seconds) };
}

function calculatePhaseTargetMinutes(phase: JobPhase, jobQta?: number, article?: Article): number | null {
  return resolvePhaseTargetMinutesForJob(phase, jobQta, article);
}

function getPhaseStatusConfig(status?: JobPhase['status']) {
  const normStatus = (status || 'pending').toLowerCase().replace('_', '-');
  switch (normStatus) {
    case 'completed':
      return {
        label: 'Completato',
        badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 font-semibold',
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-600 dark:text-emerald-400',
        icon: CheckCircle2,
      };
    case 'in-progress':
      return {
        label: 'In Corso',
        badgeClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30 font-semibold animate-pulse',
        dotClass: 'bg-blue-500 animate-ping',
        textClass: 'text-blue-600 dark:text-blue-400 font-medium',
        icon: Hourglass,
      };
    case 'paused':
      return {
        label: 'In Pausa',
        badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 font-semibold',
        dotClass: 'bg-amber-500',
        textClass: 'text-amber-600 dark:text-amber-400 font-medium',
        icon: PauseCircle,
      };
    case 'skipped':
      return {
        label: 'Saltato',
        badgeClass: 'bg-muted/80 text-muted-foreground border-border/60',
        dotClass: 'bg-muted-foreground',
        textClass: 'line-through text-muted-foreground',
        icon: EyeOff,
      };
    case 'pending':
    default:
      return {
        label: 'Da Iniziare',
        badgeClass: 'bg-muted/60 text-muted-foreground border-border/40',
        dotClass: 'bg-muted-foreground/60',
        textClass: 'text-foreground/80',
        icon: Circle,
      };
  }
}

interface JobPhasesProgressCellProps {
  job: JobOrder;
  article?: Article;
  selectedDept?: MacroDepartmentCode;
  isMagTab?: boolean;
  magSubView?: MagSubView;
  magPrepInfo?: MagPrepStageInfo;
  magFinishingInfo?: MagFinishingStageInfo;
  handoffBadge?: ProductionHandoffBadge | null;
  currentOwnerStatus?: JobCurrentOwnerStatus | null;
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
}

const JobPhasesProgressCell = React.memo(function JobPhasesProgressCell({
  job,
  article,
  selectedDept = 'ALL',
  isMagTab = false,
  magSubView,
  magPrepInfo,
  magFinishingInfo,
  handoffBadge,
  currentOwnerStatus,
  phaseTypes,
}: JobPhasesProgressCellProps) {
  const phases = job.phases || [];

  const sortedPhases = useMemo(() => {
    return [...phases].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  }, [phases]);

  const targetPhasesForCounter = useMemo(() => {
    if (isMagTab && magSubView === 'PREP') {
      const prepOnly = sortedPhases.filter((p) => isPreparationPhase(p.type, phaseTypes));
      if (prepOnly.length > 0) return prepOnly;
    }
    if (isMagTab && magSubView === 'FINISHING') {
      const finOnly = sortedPhases.filter((p) => isFinishingPhase(p.type, phaseTypes));
      if (finOnly.length > 0) return finOnly;
    }
    return sortedPhases;
  }, [isMagTab, magSubView, sortedPhases, phaseTypes]);

  const handoffPill = !isMagTab && handoffBadge ? (
    <span
      title={handoffBadge.tooltip}
      className={cn(
        "inline-flex items-center justify-center max-w-full px-1.5 py-0 rounded text-[9px] font-bold border whitespace-nowrap truncate",
        handoffBadge.tone === 'amber' && "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40",
        handoffBadge.tone === 'emerald' && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40",
        handoffBadge.tone === 'cyan' && "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/40"
      )}
    >
      {handoffBadge.label}
    </span>
  ) : null;

  const hasIndependentPrepBadge =
    isMagTab && magSubView === 'PREP' && (magPrepInfo?.openIndependentPrepCount || 0) > 0;

  if (phases.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center text-muted-foreground/40 text-[11px] font-mono select-none">
        <span title="Nessuna fase operativa configurata">-</span>
        {handoffPill}
      </div>
    );
  }

  const total = targetPhasesForCounter.length;
  const completed = targetPhasesForCounter.filter((p) => p.status === 'completed').length;
  const skipped = targetPhasesForCounter.filter((p) => p.status === 'skipped').length;
  const doneCount = completed + skipped;
  const inProgress = targetPhasesForCounter.filter(
    (p) => p.status === 'in-progress' || (p.status as any) === 'in_progress'
  ).length;
  const paused = targetPhasesForCounter.filter((p) => p.status === 'paused').length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;
  const isAllDone = doneCount === total && total > 0;
  const overallDoneCount = sortedPhases.filter(
    (p) => p.status === 'completed' || p.status === 'skipped'
  ).length;
  const isScopedCounter = targetPhasesForCounter.length < sortedPhases.length;
  const counterSuffix = isMagTab && magSubView === 'PREP' && (magPrepInfo?.hasPrepPhases ?? false)
    ? ' Prep'
    : isMagTab && magSubView === 'FINISHING' && (magFinishingInfo?.hasFinishingPhases ?? false)
      ? ' Q/P'
      : '';
  const scopeHighlightMode: 'MAG_PREP' | 'MAG_FINISHING' | 'PROD_DEPT' | 'ALL' =
    selectedDept === 'MAG'
      ? (magSubView === 'FINISHING' ? 'MAG_FINISHING' : 'MAG_PREP')
      : (selectedDept === 'CP' || selectedDept === 'CG' || selectedDept === 'BF')
        ? 'PROD_DEPT'
        : 'ALL';

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex flex-col items-center justify-center gap-1 w-full px-1.5 py-1 rounded hover:bg-muted/40 transition-colors cursor-pointer group text-left outline-none focus-visible:ring-1 focus-visible:ring-primary"
          title="Clicca per aprire la Torre di Controllo Avanzamento Fasi"
        >
          {/* Riga 1: Contatore + Micro Progress Bar */}
          <div className="w-full space-y-1">
            <div className="flex items-center justify-between w-full text-[10px] font-mono leading-none gap-1">
              <span className="flex items-center gap-1 font-semibold text-foreground/90 whitespace-nowrap">
                {inProgress > 0 && (
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-500"></span>
                  </span>
                )}
                {paused > 0 && inProgress === 0 && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500 inline-block shrink-0" />
                )}
                {isAllDone && (
                  <CheckCircle2 className="h-2.5 w-2.5 text-emerald-500 shrink-0" />
                )}
                <span>{doneCount}/{total}{counterSuffix}</span>
              </span>
              <span
                className={cn(
                  "font-bold text-[10px] shrink-0",
                  isAllDone
                    ? "text-emerald-600 dark:text-emerald-400"
                    : inProgress > 0
                      ? "text-blue-600 dark:text-blue-400"
                      : paused > 0
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-muted-foreground"
                )}
              >
                {pct}%
              </span>
            </div>

            <div className="w-full bg-muted/80 rounded-full h-1.5 overflow-hidden border border-border/40">
              <div
                className={cn(
                  "h-full transition-all duration-300 rounded-full",
                  isAllDone
                    ? "bg-emerald-500"
                    : inProgress > 0
                      ? "bg-blue-500 animate-pulse"
                      : paused > 0
                        ? "bg-amber-500"
                        : pct > 0
                          ? "bg-primary/80"
                          : "bg-muted-foreground/30"
                )}
                style={{ width: `${Math.max(pct, pct > 0 ? 5 : 0)}%` }}
              />
            </div>
          </div>

          {/* Riga 2: Badge Stato / Indip. compatto senza sbordi */}
          {(hasIndependentPrepBadge || handoffPill) && (
            <div className="w-full flex items-center justify-center gap-1 min-w-0">
              {hasIndependentPrepBadge && (
                <span className="inline-flex items-center max-w-full px-1 py-0 rounded text-[9px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 whitespace-nowrap truncate">
                  +{magPrepInfo!.openIndependentPrepCount} Indip.
                </span>
              )}
              {handoffPill}
            </div>
          )}
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="center"
        side="top"
        sideOffset={6}
        className="w-[336px] max-w-[92vw] p-3 bg-popover/95 backdrop-blur-md border border-border shadow-xl rounded-lg z-50 text-xs"
      >
        {/* Header Popover */}
        <div className="border-b pb-2 mb-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-bold text-sm text-foreground">
              <Activity className="h-4 w-4 text-primary" />
              <span>Avanzamento Fasi</span>
            </div>
            <span
              className={cn(
                "px-2 py-0.5 rounded-full text-[10px] font-bold border font-mono",
                isAllDone
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30"
                  : inProgress > 0
                    ? "bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30 animate-pulse"
                    : paused > 0
                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30"
                      : "bg-muted/70 text-muted-foreground border-border"
              )}
            >
              {doneCount}/{total}{counterSuffix} completate ({pct}%)
            </span>
          </div>

          {currentOwnerStatus && (
            <div
              className="flex items-center justify-between gap-2 text-[11px] bg-muted/40 border border-border/60 rounded px-2 py-1"
              title={`Prossima azione: ${currentOwnerStatus.nextAction}`}
            >
              <span className="text-muted-foreground font-medium shrink-0">In carico ora:</span>
              <span
                className={cn(
                  "font-semibold px-1.5 py-0 rounded text-[10px] border whitespace-nowrap truncate",
                  currentOwnerStatus.tone === 'emerald' && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35",
                  currentOwnerStatus.tone === 'blue' && "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35",
                  currentOwnerStatus.tone === 'cyan' && "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/35",
                  currentOwnerStatus.tone === 'amber' && "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35",
                  currentOwnerStatus.tone === 'red' && "bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/35",
                  currentOwnerStatus.tone === 'purple' && "bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/35",
                  currentOwnerStatus.tone === 'slate' && "bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/35"
                )}
              >
                {currentOwnerStatus.label}
              </span>
            </div>
          )}

          <div className="flex items-center justify-between text-[11px] text-muted-foreground gap-2">
            <span className="font-mono font-medium text-foreground/90 truncate max-w-[165px]">
              ODL: {job.ordinePF || job.numeroODLInterno || job.id}
            </span>
            <div className="flex items-center gap-2 shrink-0">
              {isScopedCounter && (
                <span className="font-mono text-[10px] text-muted-foreground" title="Avanzamento complessivo su tutte le fasi dell'ODL">
                  ODL: {overallDoneCount}/{sortedPhases.length}
                </span>
              )}
              {job.qta ? <span>Q.tà: {job.qta} pz</span> : null}
            </div>
          </div>

          {/* Progress Bar Espansa */}
          <div className="w-full bg-muted/80 rounded-full h-2 overflow-hidden border border-border/50">
            <div
              className={cn(
                "h-full transition-all duration-300 rounded-full",
                isAllDone
                  ? "bg-emerald-500"
                  : inProgress > 0
                    ? "bg-blue-500 animate-pulse"
                    : paused > 0
                      ? "bg-amber-500"
                      : "bg-primary/80"
              )}
              style={{ width: `${Math.max(pct, pct > 0 ? 5 : 0)}%` }}
            />
          </div>
        </div>

        {/* Timeline / Elenco Fasi */}
        <div
          className={cn(
            "max-h-64 overflow-y-auto pr-1 space-y-1.5",
            scopeHighlightMode === 'ALL' && "divide-y divide-border/40"
          )}
        >
          {sortedPhases.map((phase, idx) => {
            const cfg = getPhaseStatusConfig(phase.status);
            const StatusIcon = cfg.icon;
            const actual = calculatePhaseActualTime(phase);
            const targetMin = calculatePhaseTargetMinutes(phase, job.qta, article);
            const isHighlighted =
              scopeHighlightMode === 'MAG_PREP'
                ? isPreparationPhase(phase.type, phaseTypes)
                : scopeHighlightMode === 'MAG_FINISHING'
                  ? isFinishingPhase(phase.type, phaseTypes)
                  : scopeHighlightMode === 'PROD_DEPT'
                    ? isProductionPhase(phase.type, phaseTypes)
                    : false;

            return (
              <div
                key={phase.id || idx}
                className={cn(
                  "p-1.5 rounded transition-colors",
                  scopeHighlightMode === 'ALL' && "pt-1.5 first:pt-0",
                  scopeHighlightMode === 'ALL' && phase.status === 'in-progress' && "bg-blue-500/10 border border-blue-500/30",
                  scopeHighlightMode === 'ALL' && phase.status === 'paused' && "bg-amber-500/10 border border-amber-500/25",
                  scopeHighlightMode === 'MAG_PREP' && isHighlighted && "border border-purple-500/80 bg-purple-500/10 ring-1 ring-purple-500/30",
                  scopeHighlightMode === 'MAG_FINISHING' && isHighlighted && "border border-emerald-500/80 bg-emerald-500/10 ring-1 ring-emerald-500/30",
                  scopeHighlightMode === 'PROD_DEPT' && isHighlighted && "border border-sky-500/80 bg-sky-500/10 ring-1 ring-sky-500/30",
                  scopeHighlightMode !== 'ALL' && !isHighlighted && "border border-border/35 bg-muted/15 opacity-70"
                )}
              >
                <div className="flex items-center justify-between gap-1 mb-1">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <StatusIcon
                      className={cn(
                        "h-3.5 w-3.5 shrink-0",
                        phase.status === 'in-progress' && "text-blue-500 animate-spin",
                        phase.status === 'completed' && "text-emerald-500",
                        phase.status === 'paused' && "text-amber-500",
                        phase.status === 'skipped' && "text-muted-foreground",
                        phase.status === 'pending' && "text-muted-foreground/60"
                      )}
                    />
                    <span
                      className={cn(
                        "text-xs font-semibold truncate",
                        cfg.textClass
                      )}
                      title={phase.name}
                    >
                      {phase.name}
                    </span>
                    {phase.type && (
                      <span className="text-[9px] font-mono uppercase px-1 py-0 rounded bg-muted/60 text-muted-foreground shrink-0">
                        {isPreparationPhase(phase.type, phaseTypes)
                          ? 'Prep'
                          : isFinishingPhase(phase.type, phaseTypes)
                            ? 'Qlty/Pack'
                            : 'Prod'}
                      </span>
                    )}
                    {scopeHighlightMode === 'MAG_PREP' && phase.isIndependent === true && (
                      <span
                        className="text-[9px] font-bold px-1 py-0 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/40 shrink-0"
                        title="Fase indipendente: non blocca l'avvio produzione del reparto"
                      >
                        Indip.
                      </span>
                    )}
                  </div>

                  <span
                    className={cn(
                      "text-[9px] font-medium px-1.5 py-0.5 rounded-full border shrink-0 font-mono",
                      cfg.badgeClass
                    )}
                  >
                    {cfg.label}
                  </span>
                </div>

                {/* Dettaglio Tempi (Effettivo vs Target) */}
                <div className="flex items-center justify-between text-[10px] text-muted-foreground font-mono pl-5">
                  <span className="flex items-center gap-1">
                    <Clock className="h-2.5 w-2.5 text-muted-foreground/70" />
                    <span>
                      Eff: <strong className={actual.seconds > 0 ? "text-foreground" : "text-muted-foreground"}>{actual.formatted}</strong>
                      {actual.isActive && <span className="text-blue-500 font-bold ml-0.5">●</span>}
                    </span>
                  </span>

                  {targetMin !== null ? (
                    <span className="flex items-center gap-1">
                      <Target className="h-2.5 w-2.5 text-muted-foreground/70" />
                      <span>Tgt: <strong>{targetMin}m</strong></span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground/50">-</span>
                  )}
                </div>

                {/* Motivo Pausa se presente */}
                {phase.status === 'paused' && phase.pauseReason && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 pl-5 pt-0.5 italic">
                    Pausa: {phase.pauseReason}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
});

// =========================================================================
// MEMOIZATION RIGA TABELLA (React.memo)
// =========================================================================

interface JobTableRowProps {
  job: JobOrder;
  isSelected: boolean;
  isDownloadingPdf: boolean;
  isPreviewingOdl: boolean;
  isResyncingBom: boolean;
  isStartingProduction?: boolean;
  weekOptions: WeekOption[];
  getJobMRPStatus: (job: JobOrder) => JobMRPSummary;
  onToggleSelect: (jobId: string, checked: boolean) => void;
  onSaveDeliveryDate: (job: JobOrder, isoFormatted: string, parsedDate?: Date) => Promise<void> | void;
  onSaveOdl: (job: JobOrder, newOdl: string) => Promise<boolean | void> | void;
  onAssignJobWeek: (job: JobOrder, newWeekVal: string) => void;
  onStatusChange: (job: JobOrder, newStatus: JobStatusOption) => void;
  onTogglePrintODL: (job: JobOrder) => void;
  onDownloadODLPdf: (job: JobOrder) => void;
  onPreviewODL: (job: JobOrder) => void;
  onResyncBom: (job: JobOrder) => void;
  onStartProduction: (job: JobOrder) => void;
  onRollbackJob: (job: JobOrder) => void;
  onOpenEditModal: (job: JobOrder) => void;
  onOpenSplitModal: (job: JobOrder) => void;
  onDeleteJob: (job: JobOrder) => void;
  onOpenContoLavoroModal: (job: JobOrder) => void;
  onOpenArticleQuickEdit: (articleCode: string) => void;
  onOpenNoteModal: (job: JobOrder) => void;
  onOpenQuickDetail: (job: JobOrder) => void;
  article?: Article;
  selectedDept?: MacroDepartmentCode;
  isMagTab?: boolean;
  magSubView?: MagSubView;
  departments?: Department[];
  phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
  todayRefDate?: Date;
  onSavePrepDate?: (job: JobOrder, isoFormatted: string, parsedDate?: Date) => Promise<void> | void;
}

const JobTableRow = React.memo(function JobTableRow({
  job,
  isSelected,
  isDownloadingPdf,
  isPreviewingOdl,
  isResyncingBom,
  isStartingProduction = false,
  weekOptions,
  getJobMRPStatus,
  onToggleSelect,
  onSaveDeliveryDate,
  onSaveOdl,
  onAssignJobWeek,
  onStatusChange,
  onTogglePrintODL,
  onDownloadODLPdf,
  onPreviewODL,
  onResyncBom,
  onStartProduction,
  onRollbackJob,
  onOpenEditModal,
  onOpenSplitModal,
  onDeleteJob,
  onOpenContoLavoroModal,
  onOpenArticleQuickEdit,
  onOpenNoteModal,
  onOpenQuickDetail,
  article,
  selectedDept = 'ALL',
  isMagTab = false,
  magSubView = 'PREP',
  departments = [],
  phaseTypes = null,
  todayRefDate,
  onSavePrepDate,
}: JobTableRowProps) {
  const hours = calculateJobHours(job, article);
  const timeReliability = getTimeReliabilityStatus(job, article);
  const reliabilityMeta = getTimeReliabilityMeta(timeReliability);
  const weekInfo = getJobWeekAndYear(job);
  const matchedOpt = useMemo(() => {
    if (!weekInfo) return null;
    return weekOptions.find((o) =>
      (o.year === weekInfo.year && o.weekNumber === weekInfo.week) ||
      o.value === `${weekInfo.year}-W${weekInfo.week}` ||
      o.value === `${weekInfo.year}-W${String(weekInfo.week).padStart(2, '0')}` ||
      (job.targetWeek && (o.value === job.targetWeek || `${o.year}-W${o.weekNumber}` === job.targetWeek))
    );
  }, [weekOptions, weekInfo, job.targetWeek]);
  const currentJobWeekVal = matchedOpt ? matchedOpt.value : (weekInfo ? `${weekInfo.year}-W${weekInfo.week}` : 'Non ass.');
  const mrp = getJobMRPStatus(job);
  const deptGroup = getJobDepartmentGroup(job);
  const currentStatus = normalizeJobStatus(job);
  const isPrinted = Boolean((job as any).odlPrinted || job.isPrinted);
  const isDeliveryDateMissing = !job.dataConsegnaFinale || !job.dataConsegnaFinale.trim();
  const hasWorkCycle =
    (Array.isArray(job.phases) && job.phases.length > 0) ||
    Boolean(job.workCycleId && job.workCycleId.trim()) ||
    Boolean(article?.workCycleId && article.workCycleId.trim());
  const isStartBlocked = isDeliveryDateMissing || !hasWorkCycle;
  const effectiveWeekInfo = getJobEffectiveWeek(job, todayRefDate);
  const hasExternalized = Boolean(job.externalizedMaterials && job.externalizedMaterials.length > 0);
  const isFinished = currentStatus === 'Completato Prod.' || currentStatus === 'Spedito';
  const canResyncBom = isJobEligibleForBomResync(job);

  const magPrepInfo = useMemo(
    () => (isMagTab && magSubView === 'PREP' ? getMagPrepStageInfo(job, phaseTypes, todayRefDate) : undefined),
    [isMagTab, magSubView, job, phaseTypes, todayRefDate]
  );
  const magFinishingInfo = useMemo(
    () => (isMagTab && magSubView === 'FINISHING' ? getMagFinishingStageInfo(job, phaseTypes, todayRefDate) : undefined),
    [isMagTab, magSubView, job, phaseTypes, todayRefDate]
  );
  const handoffBadge = useMemo(
    () => (!isMagTab ? getProductionHandoffBadge(job, departments, phaseTypes) : null),
    [isMagTab, job, departments, phaseTypes]
  );
  const magTime = useMemo(
    () =>
      isMagTab
        ? computeMagAreaHours(
            job,
            article,
            magSubView === 'FINISHING' ? 'QLTY_PACK' : 'PREPARAZIONE',
            phaseTypes
          )
        : null,
    [isMagTab, job, article, magSubView, phaseTypes]
  );
  const prodBreakdown = useMemo(
    () => (!isMagTab ? computeProductionPhaseBreakdown(job, article, phaseTypes) : null),
    [isMagTab, job, article, phaseTypes]
  );
  const currentOwnerStatus = useMemo(
    () =>
      resolveJobCurrentOwnerStatus({
        job,
        deptCode: deptGroup,
        mrpSummary: mrp,
        magPrepInfo,
        magFinishingInfo,
        departments,
        phaseTypes,
        todayRefDate,
      }),
    [job, deptGroup, mrp, magPrepInfo, magFinishingInfo, departments, phaseTypes, todayRefDate]
  );

  return (
    <tr
      className={cn(
        "divide-x divide-border hover:bg-muted/30 transition-colors group",
        isFinished && "opacity-60 bg-muted/10 hover:opacity-85 text-muted-foreground",
        isSelected && "bg-blue-500/10 hover:bg-blue-500/15"
      )}
    >
      {/* 0. CHECKBOX RIGA */}
      <td className="py-1.5 px-2 text-center align-middle">
        <div className="flex items-center justify-center">
          <Checkbox
            checked={isSelected}
            onCheckedChange={(checked) => onToggleSelect(job.id, Boolean(checked))}
            aria-label={`Seleziona commessa ${job.ordinePF}`}
            className="h-3.5 w-3.5 translate-y-[1px]"
          />
        </div>
      </td>

      {/* 1. REPARTO (Solo il badge dedicato) */}
      <td className="py-1.5 px-1.5 text-center align-middle">
        {deptGroup === 'CP' && (
          <span className="bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30 font-bold font-mono text-[10px] px-1 py-0.5 rounded-xs">
            CP
          </span>
        )}
        {deptGroup === 'CG' && (
          <span className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 font-bold font-mono text-[10px] px-1 py-0.5 rounded-xs">
            CG
          </span>
        )}
        {deptGroup === 'BF' && (
          <span className="bg-sky-500/15 text-sky-700 dark:text-sky-400 border border-sky-500/30 font-bold font-mono text-[10px] px-1 py-0.5 rounded-xs">
            BF
          </span>
        )}
        {deptGroup === 'MAG' && (
          <span className="bg-purple-500/15 text-purple-700 dark:text-purple-400 border border-purple-500/30 font-bold font-mono text-[10px] px-1 py-0.5 rounded-xs">
            MAG
          </span>
        )}
        {deptGroup === 'OTHER' && (
          <span className="bg-slate-500/15 text-slate-700 dark:text-slate-400 border border-slate-500/30 font-bold font-mono text-[9px] px-1 py-0.5 rounded-xs truncate max-w-[45px] inline-block">
            {job.department || 'N/D'}
          </span>
        )}
      </td>

      {/* 2. ORDINE (Link a Console Produzione + Tasto Destro per Nota Rapida con Highlight e Tooltip - FASE 93) */}
      <td
        className="py-1.5 px-2.5 align-middle"
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpenNoteModal(job);
        }}
      >
        {(() => {
          const jobNote = (job.note || '').trim();
          const hasJobNote = jobNote.length > 0;
          const isNc = Boolean(job.isNcOrder || job.sourceNcCode);
          const ncReasonLabel = getNcShippingReasonLabel(job.ncShippingReason);
          const ncTooltipText = ncReasonLabel
            ? `Commessa NC${job.sourceNcCode ? ` (${job.sourceNcCode})` : ''} • ${ncReasonLabel}`
            : `Commessa di Risoluzione NC${job.sourceNcCode ? ` (${job.sourceNcCode})` : ''}`;

          const ncBadge = isNc ? (
            <Tooltip delayDuration={100}>
              <TooltipTrigger asChild>
                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/50 shrink-0 cursor-help">
                  NC
                </span>
              </TooltipTrigger>
              <TooltipContent side="top" className="text-xs bg-amber-950 text-amber-100 border border-amber-500/50 z-50">
                {ncTooltipText}
              </TooltipContent>
            </Tooltip>
          ) : null;

          if (!hasJobNote) {
            return (
              <div className="inline-flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => onOpenQuickDetail(job)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenNoteModal(job);
                  }}
                  className="font-mono font-bold text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:underline cursor-pointer tracking-tight transition-colors inline-block text-left bg-transparent border-0 p-0"
                  title={`Apri scheda rapida commessa ${job.ordinePF || ''} (Tasto destro per nota rapida)`}
                >
                  {job.ordinePF || 'N/A'}
                </button>
                {ncBadge}
              </div>
            );
          }

          return (
            <div className="inline-flex items-center gap-1.5 flex-wrap">
              <Tooltip delayDuration={100}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => onOpenQuickDetail(job)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onOpenNoteModal(job);
                    }}
                    className="font-mono font-extrabold bg-amber-500/20 text-amber-600 dark:text-amber-300 border border-amber-500/50 hover:bg-amber-500/30 px-1.5 py-0.5 rounded shadow-2xs hover:underline cursor-pointer tracking-tight transition-colors inline-flex items-center gap-1"
                  >
                    <span>{job.ordinePF || 'N/A'}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  side="top"
                  align="start"
                  className="max-w-xs bg-amber-950 text-amber-100 border border-amber-500/50 text-xs whitespace-pre-wrap break-words shadow-xl z-50"
                >
                  <div className="font-bold text-amber-400 text-[10px] uppercase tracking-wider mb-0.5">
                    Nota Commessa {job.ordinePF}
                  </div>
                  <div>{jobNote}</div>
                </TooltipContent>
              </Tooltip>
              {ncBadge}
            </div>
          );
        })()}
      </td>

      {/* 3. CLIENTE */}
      <td className="py-1.5 px-2.5 align-middle">
        <span className="text-[11px] text-foreground font-medium truncate block max-w-[130px]" title={job.cliente}>
          {job.cliente || 'Non specificato'}
        </span>
      </td>

      {/* 4. ARTICOLO (Quick-Edit Drawer - no redirect) */}
      <td className="py-1.5 px-3 align-middle">
        {((job as any).articolo || job.details) ? (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onOpenArticleQuickEdit(((job as any).articolo || job.details || '').trim());
            }}
            className="font-semibold text-blue-400 hover:text-blue-300 hover:underline cursor-pointer transition-colors truncate block max-w-[250px] text-left"
            title={`Modifica rapida tempi e distinta per ${((job as any).articolo || job.details)}`}
          >
            {((job as any).articolo || job.details)}
          </button>
        ) : (
          <span className="font-semibold text-muted-foreground truncate block max-w-[250px]">
            Articolo non indicato
          </span>
        )}
      </td>

      {/* 5. Q.TÀ */}
      <td className="py-1.5 px-2 text-right align-middle font-mono font-bold text-foreground">
        {(job.qta || 0).toLocaleString('it-IT')}
      </td>

      {/* 6. ORE PREV. (In MAG calcola esclusivamente le fasi del perimetro Prep o Finitura) */}
      <td className="py-1.5 px-2 text-right align-middle font-mono text-[11px]">
        {isMagTab && magTime ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <div
                className={cn(
                  "inline-flex items-center justify-end gap-1 font-semibold cursor-help transition-colors",
                  magTime.status === 'HISTORICAL' && "text-emerald-400",
                  magTime.status === 'MANUAL' && "text-sky-400",
                  magTime.status === 'MISSING' && "text-red-400 font-bold"
                )}
              >
                {magTime.status === 'MISSING' && (
                  <AlertTriangle className="h-3 w-3 text-red-400 shrink-0" />
                )}
                {magTime.status === 'MANUAL' && magTime.hasPartialMissing && (
                  <AlertTriangle
                    className="h-3 w-3 text-amber-400 shrink-0"
                    aria-label="Copertura fasi MAG parziale"
                  />
                )}
                <span>{magTime.totalHours.toFixed(1)} h</span>
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" className="min-w-[320px] max-w-[420px] w-auto text-xs p-2.5 space-y-1.5">
              <div className="font-bold border-b pb-1 flex items-center justify-between gap-3 text-[11px]">
                <span className="shrink-0">
                  {magSubView === 'FINISHING' ? 'Fasi Finitura & Imballo' : 'Fasi Preparazione MAG'}
                </span>
                <span
                  className={cn(
                    "font-mono text-[10px] shrink-0 whitespace-nowrap",
                    magTime.status === 'HISTORICAL' && "text-emerald-400",
                    magTime.status === 'MANUAL' && "text-sky-400",
                    magTime.status === 'MISSING' && "text-red-400"
                  )}
                >
                  {magTime.coveredCount}/{magTime.totalTrackableCount} coperte · {magTime.totalHours.toFixed(1)}h
                </span>
              </div>
              {magTime.phasesBreakdown.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">
                  Nessuna fase tracciabile presente nell&apos;area.
                </div>
              ) : (
                <ul className="space-y-1 text-[11px]">
                  {magTime.phasesBreakdown.map((item) => (
                    <li key={item.phaseId} className="flex items-center justify-between gap-4">
                      <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
                        <span
                          className={cn(
                            "h-2 w-2 rounded-full shrink-0",
                            item.source === 'HISTORICAL' && "bg-emerald-400",
                            item.source === 'MANUAL' && "bg-sky-400",
                            item.source === 'MISSING' && "bg-red-400"
                          )}
                        />
                        <span className="truncate">{item.phaseName}</span>
                        {item.isIndependent && (
                          <span className="text-[9px] px-1 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                            Indip.
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[10px] shrink-0 whitespace-nowrap text-right">
                        {item.source === 'MISSING' ? (
                          <span className="text-red-400 font-semibold whitespace-nowrap">Mancante</span>
                        ) : (
                          <span className="whitespace-nowrap">
                            {item.minutesPerPiece.toFixed(2)}m/pz · <strong>{item.hours.toFixed(2)}h</strong>{' '}
                            <span className="text-muted-foreground whitespace-nowrap">
                              ({item.source === 'HISTORICAL' ? 'Storico' : 'Manuale'})
                            </span>
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              {timeReliability === 'MISSING' && (!prodBreakdown || prodBreakdown.allMissing) ? (
                <div
                  className={cn("inline-flex items-center justify-end gap-1 font-bold cursor-help", reliabilityMeta.colorClass)}
                >
                  <AlertTriangle className="h-3 w-3 text-red-500 shrink-0 animate-pulse" />
                  <span>0.0 h</span>
                  {prodBreakdown && prodBreakdown.totalTrackableCount > 0 && (
                    <span className="text-[9px] font-mono text-red-400/90">
                      0/{prodBreakdown.totalTrackableCount}
                    </span>
                  )}
                </div>
              ) : (
                <div
                  className={cn(
                    "inline-flex items-center justify-end gap-1 font-semibold cursor-help transition-colors",
                    prodBreakdown && !prodBreakdown.hasPartialMissing && !prodBreakdown.allMissing && prodBreakdown.manualHours <= 0 && prodBreakdown.historicalHours > 0
                      ? "text-emerald-400"
                      : prodBreakdown && (prodBreakdown.hasPartialMissing || prodBreakdown.allMissing)
                        ? "text-sky-400"
                        : reliabilityMeta.colorClass
                  )}
                >
                  {prodBreakdown && (prodBreakdown.hasPartialMissing || prodBreakdown.allMissing) && (
                    <AlertTriangle
                      className="h-3 w-3 text-amber-400 shrink-0"
                      aria-label="Copertura fasi produttive parziale"
                    />
                  )}
                  <span>{hours.toFixed(1)} h</span>
                  {prodBreakdown && prodBreakdown.totalTrackableCount > 0 && (prodBreakdown.hasPartialMissing || prodBreakdown.allMissing) && (
                    <span className="text-[9px] font-mono text-amber-500/90">
                      {prodBreakdown.coveredCount}/{prodBreakdown.totalTrackableCount}
                    </span>
                  )}
                </div>
              )}
            </TooltipTrigger>
            <TooltipContent side="top" className="min-w-[330px] max-w-[440px] w-auto text-xs p-2.5 space-y-1.5">
              <div className="font-bold border-b pb-1 flex items-center justify-between gap-3 text-[11px]">
                <span className="shrink-0">Fasi Produttive</span>
                <span
                  className={cn(
                    "font-mono text-[10px] shrink-0 whitespace-nowrap",
                    !prodBreakdown || prodBreakdown.allMissing
                      ? "text-red-400"
                      : prodBreakdown.hasPartialMissing
                        ? "text-amber-400"
                        : prodBreakdown.manualHours <= 0
                          ? "text-emerald-400"
                          : "text-sky-400"
                  )}
                >
                  {prodBreakdown
                    ? `${prodBreakdown.coveredCount}/${prodBreakdown.totalTrackableCount} coperte · ${prodBreakdown.knownHours.toFixed(1)}h note`
                    : `${hours.toFixed(1)}h`}
                </span>
              </div>
              {prodBreakdown && hours > 0 && Math.abs(hours - prodBreakdown.knownHours) >= 0.1 && (
                <div className="text-[10px] text-amber-400/90 font-mono">
                  Stima commessa totale: {hours.toFixed(1)}h (include default/stima articolo)
                </div>
              )}
              {!prodBreakdown || prodBreakdown.phases.length === 0 ? (
                <div className="text-[11px] text-muted-foreground">
                  Nessuna fase produttiva tracciabile presente nel ciclo.
                </div>
              ) : (
                <ul className="space-y-1.5 text-[11px]">
                  {prodBreakdown.phases.map((item) => {
                    const statusMark =
                      item.status === 'completed'
                        ? '✓'
                        : item.status === 'in-progress' || item.status === 'paused'
                          ? '●'
                          : '○';
                    const statusMarkClass =
                      item.status === 'completed'
                        ? 'text-emerald-400'
                        : item.status === 'in-progress'
                          ? 'text-blue-400'
                          : item.status === 'paused'
                            ? 'text-amber-400'
                            : 'text-muted-foreground/70';

                    return (
                      <li key={item.id} className="space-y-0.5">
                        <div className="flex items-center justify-between gap-3">
                          <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
                            <span className={cn("font-mono text-[10px] w-2.5 text-center shrink-0", statusMarkClass)}>
                              {statusMark}
                            </span>
                            <span
                              className={cn(
                                "h-2 w-2 rounded-full shrink-0",
                                item.source === 'HISTORICAL' && "bg-emerald-400",
                                item.source === 'MANUAL' && "bg-sky-400",
                                item.source === 'MISSING' && "bg-red-400"
                              )}
                            />
                            <span className="truncate">{item.name}</span>
                            {item.isIndependent && (
                              <span className="text-[9px] px-1 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
                                Indip.
                              </span>
                            )}
                          </span>
                          <span className="font-mono text-[10px] shrink-0 whitespace-nowrap text-right">
                            {item.source === 'MISSING' ? (
                              <span className="text-red-400 font-semibold whitespace-nowrap">Mancante</span>
                            ) : (
                              <span className="whitespace-nowrap">
                                {item.minutesPerPiece.toFixed(2)}m/pz → <strong>{item.targetHours.toFixed(2)}h</strong>{' '}
                                <span
                                  className={cn(
                                    "whitespace-nowrap",
                                    item.source === 'HISTORICAL' ? "text-emerald-400" : "text-sky-400"
                                  )}
                                >
                                  ({item.source === 'HISTORICAL' ? 'Storico' : 'Manuale'})
                                </span>
                              </span>
                            )}
                          </span>
                        </div>
                        {item.actualMinutes > 0 && (
                          <div className="pl-6 text-[10px] font-mono text-muted-foreground flex items-center justify-between">
                            <span>
                              Eff: <strong className="text-foreground">{item.actualHours.toFixed(2)}h</strong>
                              {item.isActiveNow && <span className="text-blue-400 ml-1">● live</span>}
                            </span>
                            <span>
                              vs Prev: {item.source === 'MISSING' ? 'N/D' : `${item.targetHours.toFixed(2)}h`}
                            </span>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {prodBreakdown && prodBreakdown.totalActualHours > 0 && (
                <div className="border-t pt-1 flex items-center justify-between text-[10px] font-mono text-muted-foreground">
                  <span>Consuntivo timbrature:</span>
                  <strong className="text-foreground">{prodBreakdown.totalActualHours.toFixed(2)}h</strong>
                </div>
              )}
            </TooltipContent>
          </Tooltip>
        )}
      </td>

      {/* 7. DATA CONS. / DATA FINE PREP. (in MAG -> Preparazione editabile in sicurezza) */}
      <td className="py-1 px-1.5 text-center align-middle">
        {isMagTab && magSubView === 'PREP' && magPrepInfo && onSavePrepDate ? (
          <InlinePrepDateCell job={job} prepInfo={magPrepInfo} onSavePrepDate={onSavePrepDate} />
        ) : (
          <InlineDeliveryDateCell job={job} onSaveDeliveryDate={onSaveDeliveryDate} />
        )}
      </td>

      {/* 8. N° ODL (Isolamento Stato Locale) */}
      <td className="py-1 px-1.5 text-center align-middle">
        <InlineOdlCell job={job} onSaveOdl={onSaveOdl} />
      </td>

      {/* 9. STATO MRP */}
      <td className="py-1.5 px-1.5 text-center align-middle">
        <div className="flex flex-col items-center justify-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <div className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] border cursor-help ${mrp.badgeClass}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${mrp.dotClass}`}></span>
                <span>{mrp.label}</span>
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-[340px] text-xs p-2.5">
              <div className="font-bold border-b pb-1 mb-1 text-[11px] flex items-center justify-between">
                <span>Fabbisogni MRP • {job.ordinePF}</span>
                <span className="font-normal text-muted-foreground text-[10px]">{mrp.label}</span>
              </div>
              <ul className="space-y-1 text-[10px]">
                {mrp.details.map((d, idx) => (
                  <li key={idx} className="leading-tight">
                    {d}
                  </li>
                ))}
              </ul>
            </TooltipContent>
          </Tooltip>

          {/* FASE 45: Badge C.to Lavoro se presenti materiali esternalizzati */}
          {hasExternalized && (
            <Badge
              variant="outline"
              onClick={() => onOpenContoLavoroModal(job)}
              className="bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30 text-[9px] font-bold py-0 px-1.5 gap-1 inline-flex items-center cursor-pointer hover:bg-purple-500/25 transition-colors"
              title={`C.to Lavoro: ${job.externalizedMaterials!.join(', ')} esternalizzati. Clicca per gestire.`}
            >
              <Truck className="h-2.5 w-2.5 text-purple-600 dark:text-purple-400" />
              <span>C.to Lavoro ({job.externalizedMaterials!.length})</span>
            </Badge>
          )}
        </div>
      </td>

      {/* 10. SETTIMANA ASSEGNATA (In MAG -> PREP mostra il secchiello Fine Prep. senza toccare CP/CG/BF) */}
      <td className="py-1 px-1.5 text-center align-middle">
        {isMagTab && magSubView === 'PREP' && magPrepInfo ? (
          <div className="flex flex-col items-center gap-0.5">
            {magPrepInfo.plannedWeek ? (
              <Badge
                variant="outline"
                className="text-[10px] font-mono px-1.5 py-0 bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/30"
                title={
                  magPrepInfo.isMissingPrepDate
                    ? "Fallback su settimana Data Consegna (inserire Data Fine Prep.)"
                    : "Secchiello basato su Data Fine Preparazione"
                }
              >
                Sett. {magPrepInfo.plannedWeek.week}
                {magPrepInfo.isMissingPrepDate ? '*' : ''}
              </Badge>
            ) : (
              <span className="text-[10px] text-muted-foreground font-mono">Non ass.</span>
            )}
            {magPrepInfo.effectiveWeek?.isRolledOver && (
              <Badge
                variant="outline"
                className="text-[9px] px-1 py-0 font-bold bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 whitespace-nowrap"
                title={`Roll-over MAG Prep: preparazione scaduta (Sett. ${magPrepInfo.plannedWeek?.week}) spostata alla Settimana Corrente W${magPrepInfo.effectiveWeek.week}`}
              >
                Roll-over W{magPrepInfo.effectiveWeek.week}
              </Badge>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-0.5">
            <Select
              value={currentJobWeekVal}
              onValueChange={(newWeekVal) => {
                onAssignJobWeek(job, newWeekVal);
              }}
            >
              <SelectTrigger className="h-6 text-[11px] font-mono py-0 px-1.5 w-full justify-between">
                <SelectValue placeholder="Settimana" />
              </SelectTrigger>
              <SelectContent>
                {weekOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value} className="text-xs font-mono">
                    {opt.shortLabel}
                  </SelectItem>
                ))}
                {!matchedOpt && weekInfo && (
                  <SelectItem value={currentJobWeekVal} className="text-xs font-mono">
                    Sett. {weekInfo.week} / {weekInfo.year}
                  </SelectItem>
                )}
                <SelectItem value="Non ass." className="text-xs font-mono">Non assegnata</SelectItem>
              </SelectContent>
            </Select>
            {(isMagTab && magSubView === 'FINISHING' ? magFinishingInfo?.effectiveWeek?.isRolledOver : effectiveWeekInfo?.isRolledOver) && (
              <Badge
                variant="outline"
                className="text-[9px] px-1 py-0 font-bold bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 whitespace-nowrap"
                title={`Roll-over: commessa in ritardo (scaduta in W${weekInfo?.week}) spostata alla Settimana Corrente W${(isMagTab && magSubView === 'FINISHING' ? magFinishingInfo?.effectiveWeek?.week : effectiveWeekInfo?.week)}`}
              >
                Roll-over W{isMagTab && magSubView === 'FINISHING' ? magFinishingInfo?.effectiveWeek?.week : effectiveWeekInfo?.week}
              </Badge>
            )}
          </div>
        )}
      </td>

      {/* 11. STATO COMMESSA (In MAG mostra badge dedicato Preparazione / Finitura) */}
      <td className="py-1 px-1.5 text-center align-middle">
        {isMagTab && magSubView === 'PREP' && magPrepInfo ? (
          <div className="flex flex-col items-center gap-0.5">
            <span
              className={cn(
                "inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap",
                magPrepInfo.prepStatus === 'DA_PREPARARE' && "bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-500/30",
                magPrepInfo.prepStatus === 'IN_PREPARAZIONE' && "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40",
                magPrepInfo.prepStatus === 'PREP_PARZIALE_INDIP' && "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40",
                magPrepInfo.prepStatus === 'PREPARATA' && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40"
              )}
              title={
                magPrepInfo.prepStatus === 'PREP_PARZIALE_INDIP'
                  ? "Preparazioni obbligatorie completate (produzione sbloccata), resta da completare una fase indipendente"
                  : undefined
              }
            >
              {magPrepInfo.prepStatus === 'DA_PREPARARE' && 'Da Preparare'}
              {magPrepInfo.prepStatus === 'IN_PREPARAZIONE' && 'In Preparazione'}
              {magPrepInfo.prepStatus === 'PREP_PARZIALE_INDIP' && 'Prep. Parz. (Indip.)'}
              {magPrepInfo.prepStatus === 'PREPARATA' && 'Passata a Prod.'}
            </span>
            <span
              className={cn(
                "text-[9px] font-medium px-1.5 py-0 rounded border whitespace-nowrap max-w-[140px] truncate",
                currentOwnerStatus.isExecutableNowInTab('MAG', 'PREP')
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                  : "bg-muted/50 text-muted-foreground border-border/60"
              )}
              title={`Prossima azione: ${currentOwnerStatus.nextAction}`}
            >
              Ora: {currentOwnerStatus.label}
            </span>
          </div>
        ) : isMagTab && magSubView === 'FINISHING' && magFinishingInfo ? (
          <div className="flex flex-col items-center gap-0.5">
            <span
              className={cn(
                "inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border whitespace-nowrap",
                magFinishingInfo.finishingStatus === 'PRONTA_FINITURA' && "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/50 shadow-2xs",
                magFinishingInfo.finishingStatus === 'IN_FINITURA' && "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40",
                magFinishingInfo.finishingStatus === 'IN_ATTESA_PROD' && "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30",
                magFinishingInfo.finishingStatus === 'COMPLETATA_SPEDITA' && "bg-purple-500/20 text-purple-700 dark:text-purple-300 border-purple-500/50"
              )}
            >
              {magFinishingInfo.finishingStatus === 'PRONTA_FINITURA' && 'Pronta per Finitura'}
              {magFinishingInfo.finishingStatus === 'IN_FINITURA' && 'In Finitura'}
              {magFinishingInfo.finishingStatus === 'IN_ATTESA_PROD' && 'In Attesa Prod.'}
              {magFinishingInfo.finishingStatus === 'COMPLETATA_SPEDITA' && (currentStatus === 'Spedito' ? 'Spedito' : 'Completata')}
            </span>
            <span
              className={cn(
                "text-[9px] font-medium px-1.5 py-0 rounded border whitespace-nowrap max-w-[140px] truncate",
                currentOwnerStatus.isExecutableNowInTab('MAG', 'FINISHING')
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                  : "bg-muted/50 text-muted-foreground border-border/60"
              )}
              title={`Prossima azione: ${currentOwnerStatus.nextAction}`}
            >
              Ora: {currentOwnerStatus.label}
            </span>
          </div>
        ) : (
          <Select
            value={currentStatus}
            onValueChange={(val: JobStatusOption) => onStatusChange(job, val)}
          >
            <SelectTrigger className={cn(
              "h-6 text-[11px] font-semibold py-0 px-1.5 w-full justify-between rounded border cursor-pointer opacity-100",
              isDeliveryDateMissing && currentStatus === 'Pianificata' && "border-dashed border-red-500/50 bg-red-50/10 text-red-600 dark:text-red-400",
              currentStatus === 'Pianificata' && !isDeliveryDateMissing && "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30",
              currentStatus === 'In Produzione' && "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 font-bold",
              currentStatus === 'Completato Prod.' && "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/50 font-bold shadow-2xs",
              currentStatus === 'Spedito' && "bg-purple-500/20 text-purple-700 dark:text-purple-300 border-purple-500/50 font-bold shadow-2xs"
            )}
              title={isDeliveryDateMissing && currentStatus === 'Pianificata' ? "Inserire Data di Consegna per sbloccare l'avanzamento" : undefined}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Pianificata" className="text-xs font-medium text-blue-600 cursor-pointer">
                Pianificata
              </SelectItem>
              <SelectItem value="In Produzione" disabled={isDeliveryDateMissing} className="text-xs font-bold text-amber-600 cursor-pointer">
                In Produzione
              </SelectItem>
              <SelectItem value="Completato Prod." disabled={isDeliveryDateMissing} className="text-xs font-bold text-emerald-600 cursor-pointer">
                Completato Prod.
              </SelectItem>
              <SelectItem value="Spedito" disabled={isDeliveryDateMissing} className="text-xs font-medium text-purple-600 cursor-pointer">
                Spedito
              </SelectItem>
            </SelectContent>
          </Select>
        )}
      </td>

      {/* 11-bis. AVANZAMENTO FASI */}
      <td className="py-1 px-1.5 text-center align-middle min-w-[132px]">
        <JobPhasesProgressCell
          job={job}
          article={article}
          selectedDept={selectedDept}
          isMagTab={isMagTab}
          magSubView={magSubView}
          magPrepInfo={magPrepInfo}
          magFinishingInfo={magFinishingInfo}
          handoffBadge={handoffBadge}
          currentOwnerStatus={currentOwnerStatus}
          phaseTypes={phaseTypes}
        />
      </td>

      {/* 12. AZIONI */}
      <td className="py-1 px-1.5 text-center align-middle">
        <div className="flex items-center justify-center gap-1">
          {/* Anteprima ODL in Sola Lettura (FASE 112: zero scritture / zero flag verde) */}
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-block">
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={isPreviewingOdl || isDownloadingPdf}
                  onClick={() => onPreviewODL(job)}
                  title="Anteprima ODL (senza segnare come stampato)"
                  className="h-7 w-7 text-muted-foreground hover:text-sky-500 hover:bg-sky-500/10 transition-colors"
                >
                  {isPreviewingOdl ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-500" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              Anteprima ODL (senza segnare come stampato)
            </TooltipContent>
          </Tooltip>

          {/* Stampa ODL (Vettoriale Istantanea 2A + Dropdown Scarica PDF Livello 1) */}
          <div className="inline-flex items-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-block">
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={isDeliveryDateMissing || isDownloadingPdf}
                    onClick={() => onTogglePrintODL(job)}
                    className={cn(
                      "h-7 w-7 transition-colors",
                      isDeliveryDateMissing && "opacity-30 cursor-not-allowed",
                      !isDeliveryDateMissing && isPrinted
                        ? "text-green-500 hover:text-green-600 bg-green-500/10 hover:bg-green-500/20"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted"
                    )}
                  >
                    {isDownloadingPdf ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                    ) : (
                      <Printer className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {isDeliveryDateMissing
                  ? "Inserire Data di Consegna per avviare"
                  : isDownloadingPdf
                    ? "Preparazione stampa / PDF ODL..."
                    : isPrinted
                      ? "ODL stampato (clicca per ristampare subito)"
                      : "Stampa ODL (richiede N° ODL)"}
              </TooltipContent>
            </Tooltip>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={isDeliveryDateMissing || isDownloadingPdf}
                  title="Opzioni stampa ODL (Stampa Istantanea / Scarica PDF)"
                  className={cn(
                    "h-7 w-4 px-0 transition-colors",
                    isDeliveryDateMissing && "opacity-30 cursor-not-allowed",
                    !isDeliveryDateMissing && isPrinted
                      ? "text-green-500 hover:text-green-600 hover:bg-green-500/20"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted"
                  )}
                >
                  <ChevronDown className="h-3 w-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem
                  onClick={() => { setTimeout(() => onTogglePrintODL(job), 0); }}
                  className="text-xs cursor-pointer gap-2"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>Stampa ODL (Istantanea)</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => { setTimeout(() => onDownloadODLPdf(job), 0); }}
                  className="text-xs cursor-pointer gap-2"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Scarica PDF (.pdf)</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {/* FASE 19 / FASE 72: Pulsante di Azione Dinamico (Avvia Play / Ripristina Undo) */}
          {currentStatus === 'Pianificata' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-block">
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => onStartProduction(job)}
                    disabled={isStartBlocked || isStartingProduction}
                    className={cn(
                      "h-7 w-7 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-500/10 cursor-pointer",
                      (isStartBlocked || isStartingProduction) && "opacity-30 cursor-not-allowed"
                    )}
                  >
                    {isStartingProduction ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {isStartingProduction
                  ? "Avvio commessa in corso..."
                  : isDeliveryDateMissing && !hasWorkCycle
                    ? "Inserire Data di Consegna e ciclo di lavorazione per avviare"
                    : isDeliveryDateMissing
                      ? "Inserire Data di Consegna per avviare"
                      : !hasWorkCycle
                        ? "Nessun ciclo di lavorazione presente"
                        : "Avvia ODL in Produzione"}
              </TooltipContent>
            </Tooltip>
          )}

          {(currentStatus === 'In Produzione' || currentStatus === 'Completato Prod.') && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => onRollbackJob(job)}
                  className="h-7 w-7 text-amber-500 hover:text-amber-600 hover:bg-amber-500/15 cursor-pointer transition-colors"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                Ripristina a Pianificata (Annulla avvio ODL)
              </TooltipContent>
            </Tooltip>
          )}

          {currentStatus === 'Spedito' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-block">
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled
                    className="h-7 w-7 text-muted-foreground opacity-30 cursor-not-allowed"
                  >
                    <Lock className="h-3.5 w-3.5" />
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                Commessa Spedita (non modificabile)
              </TooltipContent>
            </Tooltip>
          )}

          {/* FASE 116: Riallinea BOM da Anagrafica Articolo (icona dedicata azzurra/ciano su ogni riga aperta) */}
          {canResyncBom && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-block">
                  <Button
                    variant="ghost"
                    size="icon"
                    disabled={isResyncingBom}
                    onClick={() => onResyncBom(job)}
                    title="Riallinea BOM dall'anagrafica articolo"
                    aria-label={`Riallinea BOM commessa ${job.ordinePF || job.id}`}
                    className="h-7 w-7 text-cyan-600 dark:text-cyan-400 hover:text-cyan-700 dark:hover:text-cyan-300 hover:bg-cyan-500/15 cursor-pointer transition-colors"
                  >
                    {isResyncingBom ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-500" />
                    ) : (
                      <Layers className="h-3.5 w-3.5" />
                    )}
                  </Button>
                </span>
              </TooltipTrigger>
              <TooltipContent>
                Riallinea BOM dall&apos;anagrafica articolo
              </TooltipContent>
            </Tooltip>
          )}

          {/* FASE 126: Azioni rapide Finitura & Imballo in tab MAG */}
          {isMagTab && magSubView === 'FINISHING' && magFinishingInfo?.finishingStatus !== 'COMPLETATA_SPEDITA' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={isDeliveryDateMissing}
                  onClick={() => onStatusChange(job, 'Spedito')}
                  className={cn(
                    "h-7 w-7 text-purple-600 hover:text-purple-700 hover:bg-purple-500/15 cursor-pointer transition-colors",
                    isDeliveryDateMissing && "opacity-30 cursor-not-allowed"
                  )}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {isDeliveryDateMissing
                  ? "Inserire Data Consegna per segnare come Spedito"
                  : "Segna Spedito (congela nella settimana corrente senza rollover)"}
              </TooltipContent>
            </Tooltip>
          )}

          {/* Modifica Commessa (FASE 17: Modale Modifica Completa) */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => onOpenEditModal(job)}
                className="h-7 w-7 text-blue-500 hover:text-blue-600 hover:bg-blue-500/10 cursor-pointer"
              >
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              Modifica dettagli commessa
            </TooltipContent>
          </Tooltip>

          {/* FASE 83: Split Commessa (Produzione Parziale - solo commesse non concluse) */}
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-block">
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={isFinished || (job.qta || 0) <= 1}
                  onClick={() => onOpenSplitModal(job)}
                  className={cn(
                    "h-7 w-7 text-amber-500 hover:text-amber-600 hover:bg-amber-500/15 cursor-pointer transition-colors",
                    (isFinished || (job.qta || 0) <= 1) && "opacity-30 cursor-not-allowed"
                  )}
                >
                  <Split className="h-3.5 w-3.5" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {isFinished
                ? "Commessa conclusa (non divisibile)"
                : (job.qta || 0) <= 1
                  ? "Quantità non divisibile"
                  : "Split Commessa (dividi produzione parziale)"}
            </TooltipContent>
          </Tooltip>

          {/* FASE 28: Elimina Commessa Singola (solo stato Pianificata) */}
          {currentStatus === 'Pianificata' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => onDeleteJob(job)}
                  className="h-7 w-7 text-red-500 hover:text-red-700 hover:bg-red-500/15 cursor-pointer transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                Elimina commessa pianificata
              </TooltipContent>
            </Tooltip>
          )}

          {/* FASE 45: Gestione C.to Lavoro (Terzista) */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => onOpenContoLavoroModal(job)}
                className={cn(
                  "h-7 w-7 cursor-pointer transition-colors",
                  hasExternalized
                    ? "text-purple-600 dark:text-purple-400 bg-purple-500/15 hover:bg-purple-500/25"
                    : "text-muted-foreground hover:text-purple-600 hover:bg-purple-500/10"
                )}
              >
                <Truck className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {hasExternalized
                ? `C.to Lavoro (${job.externalizedMaterials!.length} materiali esternalizzati)`
                : "Gestione C.to Lavoro (esternalizzazione materiali)"}
            </TooltipContent>
          </Tooltip>
        </div>
      </td>
    </tr>
  );
});

export default function ProgrammazioneClientPage({
  initialJobs,
  initialDepartments,
  initialArticles = [],
  initialWorkCycles = [],
  initialPhaseTemplates = [],
  initialGlobalSettings = null,
  initialOdlConfig,
  initialCapacities = {},
  initialMaterialSessions = [],
  initialNextOdl = '',
  initialMrpSyncMeta = DEFAULT_MRP_SYNC_META,
  initialCompanyClosures = [],
}: ProgrammazioneClientPageProps) {
  const { toast } = useToast();
  const router = useRouter();
  const { user } = useAuth();

  // Dati Commesse
  const [jobs, setJobs] = useState<JobOrder[]>(initialJobs || []);
  const [nextOdlPreview, setNextOdlPreview] = useState<string>(initialNextOdl || '');
  const [departments] = useState<Department[]>(initialDepartments || []);
  const [articles, setArticles] = useState<Article[]>(initialArticles || []);
  const [workCycles] = useState<WorkCycle[]>(initialWorkCycles || []);
  const [phaseTemplates] = useState<WorkPhaseTemplate[]>(initialPhaseTemplates || []);
  const [globalSettings] = useState<GlobalSettings | null>(initialGlobalSettings);
  const [activeSessions, setActiveSessions] = useState<any[]>(initialMaterialSessions || []);

  // FASE 56: Mappa O(1) Articoli per codice e ID per calcoli istantanei ore e lookup
  const articleMap = useMemo(() => {
    const map = new Map<string, Article>();
    articles.forEach((a) => {
      if (a.code) map.set(a.code.trim().toUpperCase(), a);
      if (a.id) map.set(a.id.trim().toUpperCase(), a);
    });
    return map;
  }, [articles]);

  const [odlConfig] = useState<ODLConfig>(initialOdlConfig || DEFAULT_ODL_CONFIG);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState<string | null>(null);
  const [previewingJobId, setPreviewingJobId] = useState<string | null>(null);
  const [odlPreviewData, setOdlPreviewData] = useState<OdlPreviewPayload | null>(null);
  const [pdfProgress, setPdfProgress] = useState<{ current: number; total: number } | null>(null);
  const [pdfData, setPdfData] = useState<Array<{
    job: JobOrder;
    article: Article | null;
    materials: RawMaterial[];
    printDate: Date;
    contoLavoroMap?: Record<string, string[]>;
    materialsByCode?: Record<string, RawMaterial>;
    articlesByCode?: Record<string, Article>;
  }> | null>(null);

  const qrRule = globalSettings?.jobOrderQrCodeRule || (globalSettings as any)?.qrCodeRule || "{ordinePF}@{details}@{qta}";

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isRecalculatingMrp, setIsRecalculatingMrp] = useState(false);

  // Modali Inserimento
  const [isSmartJobOpen, setIsSmartJobOpen] = useState(false);
  const [isSmartPasteOpen, setIsSmartPasteOpen] = useState(false);
  const [isExcelImportOpen, setIsExcelImportOpen] = useState(false);
  const [isManualCreateOpen, setIsManualCreateOpen] = useState(false);

  // FASE 27: Esportazione Report Excel (Programmazione Settimanale)
  const [isExportingReport, setIsExportingReport] = useState(false);

  // FASE 100-BIS: Version Token MRP (`settings/mrp_sync_meta`) - 1 sola lettura al rientro/focus con cooldown 8.5s
  const MRP_VERSION_CHECK_COOLDOWN_MS = 8500;
  const lastSyncedMetaRef = useRef<MrpSyncMeta>(normalizeMrpSyncMeta(initialMrpSyncMeta));
  const lastVersionCheckAtRef = useRef<number>(0);
  const isCheckingSyncVersionRef = useRef<boolean>(false);
  const mrpFetchFailedRef = useRef<boolean>(false);
  const [mrpFetchRetryNonce, setMrpFetchRetryNonce] = useState(0);
  const refreshStockAndPoSilentlyRef = useRef<((remoteMeta?: MrpSyncMeta) => Promise<void>) | null>(null);

  const acknowledgeLocalMutation = useCallback(
    (domains: MrpSyncDomain | MrpSyncDomain[] = 'jobsBom', source?: string, delta: number = 1) => {
      lastSyncedMetaRef.current = acknowledgeLocalMrpSyncMeta(
        lastSyncedMetaRef.current,
        domains,
        source,
        delta
      );
    },
    []
  );

  // FASE 17: Modale di Modifica Completa (Edit Job)
  const [isEditStandardModalOpen, setIsEditStandardModalOpen] = useState(false);
  const [jobToEdit, setJobToEdit] = useState<JobOrder | null>(null);

  // FASE 142-B & 142-C: Scheda Rapida Commessa + stack di ritorno automatico (senza doppi Dialog sovrapposti)
  const [quickDetailNav, setQuickDetailNav] = useState<QuickDetailNavigationState>(
    INITIAL_QUICK_DETAIL_NAV_STATE
  );

  const handleOpenQuickDetail = useCallback((job: JobOrder) => {
    setQuickDetailNav((prev) => openQuickDetailModal(prev, job.id));
  }, []);

  const handleOpenEditModal = useCallback((job: JobOrder) => {
    setQuickDetailNav((prev) => openSubModalFromTable(prev, 'edit', job.id));
    setJobToEdit(job);
    setIsEditStandardModalOpen(true);
  }, []);

  const handleOpenEditFromQuickDetail = useCallback((job: JobOrder) => {
    setQuickDetailNav((prev) => openSubModalFromQuickDetail(prev, 'edit', job.id));
    setJobToEdit(job);
    setIsEditStandardModalOpen(true);
  }, []);

  const handleOpenTimeReportFromQuickDetail = useCallback((job: JobOrder) => {
    setQuickDetailNav((prev) => openSubModalFromQuickDetail(prev, 'time-report', job.id));
  }, []);

  // FASE 85 & FASE 135: Scudo anti-effetto elastico / anti-race basato su updatedAt e fetchSeqRef
  const pendingMutationsRef = useRef<Map<string, PendingJobMutationEntry>>(new Map());
  const jobsRef = useRef<JobOrder[]>(jobs);
  jobsRef.current = jobs;
  const fetchSeqRef = useRef<number>(0);
  const prevInitialJobsRef = useRef<JobOrder[] | null>(initialJobs);
  const startingJobIdsRef = useRef<Set<string>>(new Set());
  const [startingJobIds, setStartingJobIds] = useState<string[]>([]);

  const recordPendingJobMutation = useCallback(
    (params: {
      jobId: string;
      patch: Partial<JobOrder>;
      prevJob?: Partial<JobOrder> | null;
      replacedJobId?: string;
      serverUpdatedAt?: unknown;
      deleted?: boolean;
      created?: boolean;
    }) => {
      const existing = pendingMutationsRef.current.get(params.jobId);
      const entry = createPendingJobMutationEntry({
        ...params,
        existingEntry: existing,
        ttlMs: DEFAULT_JOB_MUTATION_SHIELD_TTL_MS,
      });
      pendingMutationsRef.current.set(params.jobId, entry);
      if (params.replacedJobId && params.replacedJobId !== params.jobId) {
        pendingMutationsRef.current.delete(params.replacedJobId);
      }
    },
    []
  );

  const reconcileIncomingJobs = useCallback((incomingJobs: JobOrder[]): JobOrder[] => {
    const { mergedJobs, remainingMutations } = mergeIncomingJobsWithPendingMutations(
      incomingJobs,
      jobsRef.current,
      pendingMutationsRef.current
    );
    pendingMutationsRef.current = remainingMutations;
    return mergedJobs;
  }, []);

  const handleJobUpdated = useCallback(
    (
      updatedJob: JobOrder,
      meta?: { phase?: 'optimistic' | 'confirmed' | 'rollback'; replacedJobId?: string }
    ) => {
      const oldId = meta?.replacedJobId || jobToEdit?.id;
      const matchId = oldId || updatedJob.id;
      const prevJob = jobsRef.current.find((j) => j.id === matchId || j.id === updatedJob.id);

      if (meta?.phase === 'rollback') {
        pendingMutationsRef.current.delete(updatedJob.id);
        if (oldId && oldId !== updatedJob.id) {
          pendingMutationsRef.current.delete(oldId);
        }
        setJobs((prev) =>
          prev.map((j) => (j.id === oldId || j.id === updatedJob.id ? { ...j, ...updatedJob } : j))
        );
        return;
      }

      const isRename = Boolean(oldId && oldId !== updatedJob.id);
      recordPendingJobMutation({
        jobId: updatedJob.id,
        patch: updatedJob,
        prevJob: prevJob || jobToEdit || null,
        ...(isRename ? { replacedJobId: oldId } : {}),
        ...(meta?.phase === 'confirmed' ? { serverUpdatedAt: updatedJob.updatedAt } : {}),
      });

      setJobs((prev) =>
        prev.map((j) => (j.id === oldId || j.id === updatedJob.id ? { ...j, ...updatedJob } : j))
      );

      if (isRename && oldId) {
        setSelectedJobIds((prev) =>
          prev.includes(oldId) ? prev.map((id) => (id === oldId ? updatedJob.id : id)) : prev
        );
        setQuickDetailNav((prev) => remapQuickDetailNavigationJobId(prev, oldId, updatedJob.id));
      }

      if (meta?.phase !== 'optimistic') {
        acknowledgeLocalMutation('jobsBom', 'local:handleJobUpdated');
      }
    },
    [jobToEdit, acknowledgeLocalMutation, recordPendingJobMutation]
  );

  // FASE 83: Modale di Split Commessa (Produzione Parziale)
  const [isSplitModalOpen, setIsSplitModalOpen] = useState(false);
  const [jobToSplit, setJobToSplit] = useState<JobOrder | null>(null);

  const handleOpenSplitModal = useCallback((job: JobOrder) => {
    if (isJobFinished(job)) {
      toast({
        variant: "destructive",
        title: "Azione non consentita",
        description: "Impossibile dividere una commessa già conclusa.",
      });
      return;
    }
    setJobToSplit(job);
    setIsSplitModalOpen(true);
  }, [toast]);

  // FASE 54: Quick-Edit Anagrafica Articolo in sovrimpressione (No Redirect)
  const [quickEditArticleCode, setQuickEditArticleCode] = useState<string | null>(null);
  const [isQuickEditDrawerOpen, setIsQuickEditDrawerOpen] = useState(false);

  const handleOpenArticleQuickEdit = useCallback((articleCode: string) => {
    if (!articleCode) return;
    setQuickEditArticleCode(articleCode.trim());
    setIsQuickEditDrawerOpen(true);
  }, []);

  // FASE 87 & FASE 91: Configurazione SWR resiliente per Programmazione (keepPreviousData: true, revalidateOnFocus: false)
  const swrRetryConfig = PROGRAMMAZIONE_SWR_CONFIG;
  const isRefreshingJobsRef = useRef(false);
  const lastJobsRefreshAtRef = useRef(0);

  const refreshJobsFromServer = useCallback(async (force: boolean = false) => {
    const nowMs = Date.now();
    const dedupeMs = swrRetryConfig.dedupingInterval ?? 10000;
    if (isRefreshingJobsRef.current) return;
    if (!force && nowMs - lastJobsRefreshAtRef.current < dedupeMs) return;

    const reqSeq = ++fetchSeqRef.current;
    isRefreshingJobsRef.current = true;
    try {
      const { ok, data } = await withSilentNetworkRetry(
        'refreshJobsFromServer',
        () =>
          Promise.all([
            getActiveJobOrders(),
            getNextOdlNumber().catch(() => ''),
          ]),
        null as [JobOrder[], string] | null,
        swrRetryConfig
      );
      if (!shouldAcceptAsyncFetch(reqSeq, fetchSeqRef.current)) return;
      if (ok && data) {
        const [freshJobs, freshNextOdl] = data;
        if (Array.isArray(freshJobs)) {
          setJobs(reconcileIncomingJobs(freshJobs));
          lastJobsRefreshAtRef.current = Date.now();
        }
        if (freshNextOdl) {
          setNextOdlPreview(freshNextOdl);
        }
      }
      // Se !ok, keepPreviousData: true -> i dati precedenti in stato rimangono intatti senza eccezioni
    } catch (err) {
      console.warn("Errore sincronizzazione commesse silenziato (keepPreviousData: true):", err);
    } finally {
      isRefreshingJobsRef.current = false;
    }
  }, [reconcileIncomingJobs, swrRetryConfig]);

  const mutateJobs = useCallback(
    (
      updater: (currentJobs: JobOrder[]) => JobOrder[],
      options: {
        revalidate?: boolean;
        patchedJobId?: string;
        patch?: Partial<JobOrder>;
        clearPatchId?: string;
        prevJob?: Partial<JobOrder> | null;
        replacedJobId?: string;
        serverUpdatedAt?: unknown;
        deleted?: boolean;
        created?: boolean;
      } = {
        revalidate: false,
      }
    ) => {
      if (options.clearPatchId) {
        pendingMutationsRef.current.delete(options.clearPatchId);
      }
      if (options.patchedJobId && (options.patch || options.deleted)) {
        const prevSnapshot =
          options.prevJob !== undefined
            ? options.prevJob
            : jobsRef.current.find((j) => j.id === options.patchedJobId) || null;
        recordPendingJobMutation({
          jobId: options.patchedJobId,
          patch: options.patch || {},
          prevJob: prevSnapshot,
          replacedJobId: options.replacedJobId,
          serverUpdatedAt: options.serverUpdatedAt,
          deleted: options.deleted,
          created: options.created,
        });
      }
      setJobs((currentJobs) => updater(currentJobs));
      if (options.revalidate) {
        void refreshJobsFromServer();
      }
    },
    [refreshJobsFromServer, recordPendingJobMutation]
  );

  // FASE 93: Gestione Note Rapide Commesse con Optimistic UI (mutateJobs)
  const [isNoteDialogOpen, setIsNoteDialogOpen] = useState(false);
  const [jobForNote, setJobForNote] = useState<JobOrder | null>(null);

  const handleOpenNoteModal = useCallback((job: JobOrder) => {
    setJobForNote(job);
    setIsNoteDialogOpen(true);
  }, []);

  const handleSaveJobNote = useCallback(
    async (targetJob: JobOrder, newNote: string) => {
      const cleanNote = (newNote || '').trim();
      const previousNote = targetJob.note || '';

      // 1. Optimistic UI istantanea tramite mutateJobs (senza attendere refetch globale)
      mutateJobs(
        (prev) =>
          prev.map((j) => (j.id === targetJob.id ? { ...j, note: cleanNote } : j)),
        { revalidate: false, patchedJobId: targetJob.id, patch: { note: cleanNote } }
      );

      setIsNoteDialogOpen(false);
      setJobForNote(null);

      try {
        const res = await updateJobNote(targetJob.id, cleanNote);
        if (!res.success) {
          // Rollback in caso di errore server
          mutateJobs(
            (prev) =>
              prev.map((j) => (j.id === targetJob.id ? { ...j, note: previousNote } : j)),
            { revalidate: false, patchedJobId: targetJob.id, patch: { note: previousNote } }
          );
          toast({
            variant: 'destructive',
            title: 'Errore Salvataggio Nota',
            description: res.message,
          });
          return;
        }

        acknowledgeLocalMutation('jobsBom', 'local:updateJobNote');
        toast({
          title: cleanNote ? 'Nota Salvata' : 'Nota Rimossa',
          description: cleanNote
            ? `Nota aggiornata per la commessa ${targetJob.ordinePF || targetJob.id}.`
            : `Nota rimossa dalla commessa ${targetJob.ordinePF || targetJob.id}.`,
        });
      } catch (err: any) {
        mutateJobs(
          (prev) =>
            prev.map((j) => (j.id === targetJob.id ? { ...j, note: previousNote } : j)),
          { revalidate: false, patchedJobId: targetJob.id, patch: { note: previousNote } }
        );
        toast({
          variant: 'destructive',
          title: 'Errore Salvataggio Nota',
          description: err?.message || 'Impossibile salvare la nota commessa.',
        });
      }
    },
    [mutateJobs, toast]
  );

  useEffect(() => {
    let isCancelled = false;
    if (!nextOdlPreview) {
      withSilentNetworkRetry(
        'getNextOdlNumber',
        () => getNextOdlNumber(),
        '',
        { ...swrRetryConfig, errorRetryCount: 2 }
      ).then(({ ok, data }) => {
        if (!isCancelled && ok && data) setNextOdlPreview(data);
      });
    }
    return () => {
      isCancelled = true;
    };
  }, [nextOdlPreview, swrRetryConfig]);

  // FASE 84: Modale Conferma / Sovrascrittura N° ODL in Avvio Commessa
  const [isConfirmOdlModalOpen, setIsConfirmOdlModalOpen] = useState(false);
  const [jobToConfirmOdl, setJobToConfirmOdl] = useState<JobOrder | null>(null);

  const handleJobSplitSuccess = useCallback((updatedOriginalJob: JobOrder, childJob: JobOrder) => {
    const prevOrig = jobsRef.current.find((j) => j.id === updatedOriginalJob.id) || null;
    recordPendingJobMutation({
      jobId: updatedOriginalJob.id,
      patch: updatedOriginalJob,
      prevJob: prevOrig,
      serverUpdatedAt: updatedOriginalJob.updatedAt,
    });
    recordPendingJobMutation({
      jobId: childJob.id,
      patch: childJob,
      prevJob: null,
      serverUpdatedAt: childJob.updatedAt,
      created: true,
    });
    mutateJobs((prev) => {
      const next: JobOrder[] = [];
      let insertedChild = false;
      for (const j of prev) {
        if (j.id === updatedOriginalJob.id) {
          next.push({ ...j, ...updatedOriginalJob });
          next.push(childJob);
          insertedChild = true;
        } else if (j.id !== childJob.id) {
          next.push(j);
        }
      }
      if (!insertedChild) {
        return [childJob, ...next];
      }
      return next;
    }, { revalidate: false });
    acknowledgeLocalMutation('jobsBom', 'local:splitJobOrder');
    setMrpCacheVersion((v) => v + 1);
  }, [mutateJobs, acknowledgeLocalMutation, recordPendingJobMutation]);

  const handleArticleUpdated = useCallback((updatedArticle: Article) => {
    // 1. Aggiorna cache locale degli articoli e SWR cache rapida
    setArticles((prev) => {
      const exists = prev.some((a) => a.id === updatedArticle.id || a.code === updatedArticle.code);
      if (exists) {
        return prev.map((a) => (a.id === updatedArticle.id || a.code === updatedArticle.code ? { ...a, ...updatedArticle } : a));
      }
      return [updatedArticle, ...prev];
    });
    const normArtCode = (updatedArticle.code || updatedArticle.id || '').trim().toUpperCase();
    if (normArtCode) {
      articlesCacheRef.current.set(normArtCode, updatedArticle);
      quickArticleCache.updateArticle(updatedArticle, {
        workCycles,
        phaseTemplates,
        globalSettings,
      });
    }

    // 2. FASE 90 & FASE 95: Optimistic Mutate SWR-style su tutte le commesse non concluse associate all'articolo
    const targetCode = (updatedArticle.code || '').trim().toUpperCase();
    const targetId = (updatedArticle.id || '').trim().toUpperCase();
    const cachedRawMaterials = Array.from(materialsCacheRef.current.values());

    mutateJobs(
      (prevJobs) =>
        prevJobs.map((j) => {
          const jobArtCandidates = [
            (j as any).articleCode,
            j.details,
            (j as any).articolo,
            (j as any).articleId,
          ]
            .map((v) => String(v || '').trim().toUpperCase())
            .filter(Boolean);

          const isMatchingArticle = jobArtCandidates.some(
            (candidate) => (targetCode && candidate === targetCode) || (targetId && candidate === targetId)
          );
          if (!isMatchingArticle) return j;

          // FASE 95: Esclude solo le commesse concluse
          if (!isJobEligibleForArticleSync(j)) {
            return j;
          }

          const syncResult = computeArticleCycleSyncForJob({
            job: j,
            article: updatedArticle,
            workCycles,
            phaseTemplates,
            departments,
            phaseTypes: globalSettings?.phaseTypes as PhaseTypeConfig[] | undefined,
          });

          let nextBOM = j.billOfMaterials;
          if (Array.isArray(updatedArticle.billOfMaterials) && globalSettings) {
            const syncedBOMRaw = syncJobBOMItems(
              j.qta,
              j.billOfMaterials || [],
              updatedArticle.billOfMaterials,
              cachedRawMaterials,
              globalSettings
            );
            nextBOM = syncedBOMRaw.map((item) => ({
              ...item,
              lunghezzaTaglioMm: item.lunghezzaTaglioMm ?? null,
              fabbisognoTotale: item.fabbisognoTotale ?? 0,
              fabbisognoNetto: item.fabbisognoNetto ?? item.fabbisognoTotale ?? 0,
              pesoStimato: item.pesoStimato ?? 0,
              pesoNettoStimato: item.pesoNettoStimato ?? item.pesoStimato ?? 0,
              scrapPercentage: item.scrapPercentage ?? null,
              note: item.note ?? '',
            }));
          }

          const patch: Partial<JobOrder> = {
            billOfMaterials: nextBOM,
            phases: syncResult.phases,
            workCycleId: syncResult.workCycleId,
            expectedMinutesDefault: syncResult.expectedMinutesDefault,
            orePreviste: syncResult.orePreviste,
            ...( { expectedHours: syncResult.expectedHours } as any ),
          };

          recordPendingJobMutation({
            jobId: j.id,
            patch,
            prevJob: j,
          });

          return {
            ...j,
            ...patch,
          };
        }),
      { revalidate: false }
    );

    acknowledgeLocalMutation('jobsBom', 'local:handleArticleUpdated');
    setMrpCacheVersion((v) => v + 1);
  }, [workCycles, phaseTemplates, globalSettings, mutateJobs, acknowledgeLocalMutation, recordPendingJobMutation]);

  // FASE 45: Modale di Gestione Conto Lavoro (C.to Lavoro)
  const [isContoLavoroModalOpen, setIsContoLavoroModalOpen] = useState(false);
  const [contoLavoroJob, setContoLavoroJob] = useState<JobOrder | null>(null);

  const handleOpenContoLavoroModal = useCallback((job: JobOrder) => {
    setContoLavoroJob(job);
    setIsContoLavoroModalOpen(true);
  }, []);

  // FASE 53 & FASE 85: Salvataggio in blocco (Batch Save) dei materiali C.to Lavoro con Optimistic Mutate
  const handleSaveContoLavoro = useCallback(async (jobId: string, updatedMaterials: string[]): Promise<boolean> => {
    if (!jobId) return false;
    const cleanList = Array.from(new Set(updatedMaterials.map((c) => (c || '').trim().toUpperCase()).filter(Boolean)));
    const prevJob = jobs.find((j) => j.id === jobId);

    // Optimistic Update su lista jobs (revalidate: false)
    mutateJobs(
      (prev) =>
        prev.map((j) => {
          if (j.id !== jobId) return j;
          return { ...j, externalizedMaterials: cleanList };
        }),
      { revalidate: false, patchedJobId: jobId, patch: { externalizedMaterials: cleanList } }
    );

    // Optimistic Update sul job attivo nel modale
    setContoLavoroJob((prev) => {
      if (!prev || prev.id !== jobId) return prev;
      return { ...prev, externalizedMaterials: cleanList };
    });

    const res = await updateExternalizedMaterials(jobId, cleanList);
    if (res.success) {
      acknowledgeLocalMutation('jobsBom', 'local:updateExternalizedMaterials');
      toast({
        title: "C.to Lavoro Aggiornato",
        description: res.message,
      });
      return true;
    } else {
      if (prevJob) {
        mutateJobs(
          (prev) => prev.map((j) => (j.id === jobId ? prevJob : j)),
          { revalidate: false, clearPatchId: jobId }
        );
      }
      toast({
        variant: "destructive",
        title: "Errore C.to Lavoro",
        description: res.message,
      });
      return false;
    }
  }, [jobs, toast, mutateJobs]);


  // FASE 44: Gestione Silenziamento e Riattivazione Allarmi MRP per Singola Commessa
  const handleMuteMaterial = useCallback(async (jobId: string, materialCode: string) => {
    if (!jobId || !materialCode) return;
    const cleanCode = materialCode.trim().toUpperCase();

    // Optimistic Update locale per far sparire immediatamente la riga a schermo
    setJobs(prevJobs => prevJobs.map(j => {
      if (j.id === jobId) {
        const currentMuted = j.mutedMaterials || [];
        if (!currentMuted.includes(cleanCode)) {
          return {
            ...j,
            mutedMaterials: [...currentMuted, cleanCode]
          };
        }
      }
      return j;
    }));

    try {
      const res = await muteMaterialOnJob(jobId, cleanCode);
      if (res.success) {
        const target = jobsRef.current.find((j) => j.id === jobId);
        if (target) {
          recordPendingJobMutation({
            jobId,
            patch: { mutedMaterials: target.mutedMaterials },
            prevJob: target,
          });
        }
        acknowledgeLocalMutation('jobsBom', 'local:muteMaterialOnJob');
        toast({
          title: "Allarme silenziato",
          description: `Allarme per ${cleanCode} silenziato su questa commessa.`
        });
      } else {
        // Rollback
        setJobs(prevJobs => prevJobs.map(j => {
          if (j.id === jobId) {
            return {
              ...j,
              mutedMaterials: (j.mutedMaterials || []).filter(m => m !== cleanCode)
            };
          }
          return j;
        }));
        toast({
          variant: "destructive",
          title: "Errore",
          description: res.message || "Impossibile silenziare l'allarme."
        });
      }
    } catch (err: any) {
      // Rollback
      setJobs(prevJobs => prevJobs.map(j => {
        if (j.id === jobId) {
          return {
            ...j,
            mutedMaterials: (j.mutedMaterials || []).filter(m => m !== cleanCode)
          };
        }
        return j;
      }));
      toast({
        variant: "destructive",
        title: "Errore",
        description: err?.message || "Errore imprevisto durante il silenziamento."
      });
    }
  }, [toast, acknowledgeLocalMutation]);

  const handleUnmuteMaterial = useCallback(async (jobId: string, materialCode: string) => {
    if (!jobId || !materialCode) return;
    const cleanCode = materialCode.trim().toUpperCase();

    // Optimistic Update locale per ripristinare immediatamente l'allarme
    setJobs(prevJobs => prevJobs.map(j => {
      if (j.id === jobId) {
        return {
          ...j,
          mutedMaterials: (j.mutedMaterials || []).filter(m => m !== cleanCode)
        };
      }
      return j;
    }));

    try {
      const res = await unmuteMaterialOnJob(jobId, cleanCode);
      if (res.success) {
        const target = jobsRef.current.find((j) => j.id === jobId);
        if (target) {
          recordPendingJobMutation({
            jobId,
            patch: { mutedMaterials: target.mutedMaterials },
            prevJob: target,
          });
        }
        acknowledgeLocalMutation('jobsBom', 'local:unmuteMaterialOnJob');
        toast({
          title: "Allarme riattivato",
          description: `Allarme per ${cleanCode} ripristinato per questa commessa.`
        });
      } else {
        // Rollback
        setJobs(prevJobs => prevJobs.map(j => {
          if (j.id === jobId) {
            const currentMuted = j.mutedMaterials || [];
            if (!currentMuted.includes(cleanCode)) {
              return {
                ...j,
                mutedMaterials: [...currentMuted, cleanCode]
              };
            }
          }
          return j;
        }));
        toast({
          variant: "destructive",
          title: "Errore",
          description: res.message || "Impossibile riattivare l'allarme."
        });
      }
    } catch (err: any) {
      // Rollback
      setJobs(prevJobs => prevJobs.map(j => {
        if (j.id === jobId) {
          const currentMuted = j.mutedMaterials || [];
          if (!currentMuted.includes(cleanCode)) {
            return {
              ...j,
              mutedMaterials: [...currentMuted, cleanCode]
            };
          }
        }
        return j;
      }));
      toast({
        variant: "destructive",
        title: "Errore",
        description: err?.message || "Errore imprevisto durante la riattivazione."
      });
    }
  }, [toast, acknowledgeLocalMutation]);

  // FASE 16 & FASE 113: Selezione Multipla (Checkbox) e Azioni Massive Contestuali
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);
  const [isBulkPrinting, setIsBulkPrinting] = useState(false);
  const [bulkPrintMode, setBulkPrintMode] = useState<'print' | 'pdf' | null>(null);
  const printExecutionLockRef = useRef<boolean>(false);
  const [isBulkDateOpen, setIsBulkDateOpen] = useState(false);
  const [bulkDateValue, setBulkDateValue] = useState<Date | null>(null);
  const [bulkDateRawInput, setBulkDateRawInput] = useState('');
  const [isBulkRestoreConfirmOpen, setIsBulkRestoreConfirmOpen] = useState(false);
  const [resyncingBomJobId, setResyncingBomJobId] = useState<string | null>(null);
  const [isBulkResyncingBom, setIsBulkResyncingBom] = useState(false);

  const bulkSelectionClassification = useMemo(() => {
    if (selectedJobIds.length === 0) return classifyBulkSelection([]);
    const selectedIdSet = new Set(selectedJobIds);
    const selectedJobs = jobs.filter((j) => selectedIdSet.has(j.id));
    return classifyBulkSelection(selectedJobs);
  }, [jobs, selectedJobIds]);

  // FASE 147: Anagrafica articoli inizializzata da SSR (initialArticles) e aggiornata localmente
  // su salvataggi da QuickArticleEditDrawer / SmartJobModal senza listener onSnapshot su tutta la collezione.

  // =========================================================================
  // FASE 67 & FASE 91: LIVE DATA FEED SESSIONI ATTIVE MATERIALI (Real-Time Listener)
  // =========================================================================
  useEffect(() => {
    let unsub: (() => void) | null = null;
    try {
      const q = query(
        collection(db, "materialSessions"),
        where("status", "==", "open")
      );
      unsub = onSnapshot(
        q,
        (snapshot) => {
          try {
            emitNetworkStatus({ reconnecting: false });
            const liveSessions = snapshot.docs.map((docSnap) => ({
              id: docSnap.id,
              ...docSnap.data(),
            }));
            setActiveSessions(liveSessions);
          } catch (snapErr) {
            handleFirestoreListenerError('materialSessions:parse', snapErr);
          }
        },
        (error) => {
          // FASE 91: Calo connessione / Connection closed silenziato verso React
          handleFirestoreListenerError('materialSessions', error);
        }
      );
    } catch (subErr) {
      handleFirestoreListenerError('materialSessions:subscribe', subErr);
    }

    return () => {
      try {
        unsub?.();
      } catch {
        // Ignora errori in fase di cleanup listener
      }
    };
  }, []);

  // =========================================================================
  // FASE 13: MACRO-SWITCH VISTE E LAZY LOADING
  // =========================================================================
  const [viewMode, setViewMode] = useState<'settimana' | 'globale'>('settimana');
  const [globalTab, setGlobalTab] = useState<'PIANIFICATE' | 'AVVIATE' | 'CONCLUSE'>('PIANIFICATE');
  const [hasFetchedConcluse, setHasFetchedConcluse] = useState(false);
  const [isLoadingConcluse, setIsLoadingConcluse] = useState(false);

  // Lazy Loading On-Demand per le Commesse Concluse
  const handleSelectGlobalTab = async (tab: 'PIANIFICATE' | 'AVVIATE' | 'CONCLUSE') => {
    setGlobalTab(tab);
    if (tab === 'CONCLUSE' && !hasFetchedConcluse) {
      setIsLoadingConcluse(true);
      try {
        const concluseJobs = await fetchCompletedJobOrdersAction();
        setJobs((prev) => {
          const existingIds = new Set(prev.map(j => j.id));
          const newUnique = concluseJobs.filter(j => !existingIds.has(j.id));
          return [...prev, ...newUnique];
        });
        setHasFetchedConcluse(true);
        toast({
          title: "Commesse Concluse Caricate",
          description: `Scaricati ${concluseJobs.length} record storici da Firestore.`,
        });
      } catch (e: any) {
        toast({
          variant: "destructive",
          title: "Errore Caricamento Storico",
          description: e?.message || "Impossibile scaricare le commesse concluse.",
        });
      } finally {
        setIsLoadingConcluse(false);
      }
    }
  };

  // Filtro Reparto (5 Macro-Gruppi: ALL, CP, CG, BF, MAG)
  const [selectedDept, setSelectedDept] = useState<MacroDepartmentCode>('ALL');
  // FASE 126: Sotto-vista e filtro rapido coordinati per il tab MAGAZZINO (MAG)
  const [magSubView, setMagSubView] = useState<MagSubView>('PREP');
  const [magFilter, setMagFilter] = useState<MagFilterOption>('TODO');

  // Filtro Settimana
  const [currentDateReference, setCurrentDateReference] = useState<Date>(new Date());
  const [showAllWeeks, setShowAllWeeks] = useState(false);

  // FASE 102: Data odierna per il calcolo disponibilità residua giorno per giorno (aggiornata al cambio giorno)
  const [todayRefDate, setTodayRefDate] = useState<Date>(() => new Date());
  useEffect(() => {
    const syncTodayIfChanged = () => {
      const now = new Date();
      setTodayRefDate((prev) =>
        prev.getFullYear() === now.getFullYear() &&
        prev.getMonth() === now.getMonth() &&
        prev.getDate() === now.getDate()
          ? prev
          : now
      );
    };
    const handleVisibilityDayCheck = () => {
      if (document.visibilityState === 'visible') {
        syncTodayIfChanged();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityDayCheck);
    return () => document.removeEventListener('visibilitychange', handleVisibilityDayCheck);
  }, []);

  // Filtro Ricerca
  const [searchQuery, setSearchQuery] = useState('');

  // FASE 34: Filtro Stato Commessa (Default: 'ALL' / Tutti gli stati)
  const [statusFilter, setStatusFilter] = useState<StatusFilterOption>('ALL');

  // FASE 142-B: Filtro rapido Solo LIVE (commesse con fasi/timbrature attualmente in corso)
  const [onlyLive, setOnlyLive] = useState<boolean>(false);

  // FASE 155-B: Filtri coda operativa produzione (CP/CG/BF/TUTTI) e spaccato fasi collassabile
  const [productionQueueFilter, setProductionQueueFilter] = useState<ProductionQueueFilter>('ALL');
  const [selectedPhaseFilterKey, setSelectedPhaseFilterKey] = useState<string | null>(null);
  const [showPhaseBreakdownBar, setShowPhaseBreakdownBar] = useState<boolean>(false);

  // Reset automatico dei filtri coda/fase produzione al passaggio sul tab MAG
  useEffect(() => {
    if (selectedDept === 'MAG') {
      setProductionQueueFilter('ALL');
      setSelectedPhaseFilterKey(null);
    }
  }, [selectedDept]);

  // Ordinamento Colonne (Default: null -> FASE 71 Ordinamento Gerarchico Automatico Stato Commessa)
  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

  // Capacità Giornaliera per Secchiello (con Persistenza Firestore)
  const [capacitiesByBucket, setCapacitiesByBucket] = useState<Record<string, DayCapacityConfig>>(initialCapacities || {});

  const selectedWeekNumber = useMemo(() => {
    return getISOWeek(currentDateReference);
  }, [currentDateReference]);

  const selectedYear = useMemo(() => {
    return getISOWeekYear(currentDateReference);
  }, [currentDateReference]);

  // FASE 140: Reset automatico di selectedJobIds al cambio di vista/reparto/tab/settimana
  // (preserva la selezione solo durante searchQuery / statusFilter nello stesso tab per trasparenza)
  const selectionContextKey = `${viewMode}::${selectedDept}::${globalTab}::${magSubView}::${showAllWeeks ? 'ALLW' : `${selectedYear}-W${selectedWeekNumber}`}`;
  const prevSelectionContextKeyRef = useRef<string>(selectionContextKey);
  useEffect(() => {
    if (prevSelectionContextKeyRef.current !== selectionContextKey) {
      prevSelectionContextKeyRef.current = selectionContextKey;
      setSelectedJobIds((prev) => (prev.length === 0 ? prev : []));
    }
  }, [selectionContextKey]);

  const reportCurrentIsoWeek = selectedWeekNumber;
  const reportNextIsoWeek = useMemo(() => {
    const nextDate = addWeeks(currentDateReference, 1);
    return getISOWeek(nextDate);
  }, [currentDateReference]);

  const handleExportReport = async (scope: 'current' | 'next' | 'both', dept: 'ALL' | 'CP' | 'CG' | 'BF') => {
    setIsExportingReport(true);
    try {
      toast({
        title: "Generazione Report Excel",
        description: "Estrazione commesse e formattazione foglio di lavoro in corso...",
      });

      const res = await exportPlanningReportAction({
        scope,
        dept,
        referenceDateIso: currentDateReference.toISOString(),
        clientJobs: jobs,
      });

      if (!res.success) {
        toast({
          title: "Errore Esportazione",
          description: res.message || "Impossibile generare il report Excel.",
          variant: "destructive",
        });
        return;
      }

      if (!res.base64 || (res.totalJobs ?? 0) === 0) {
        toast({
          title: "Nessun Dato",
          description: "Non ci sono commesse pianificate o in produzione per i criteri selezionati.",
          variant: "default",
        });
        return;
      }

      // Download file Excel da base64
      const byteCharacters = atob(res.base64);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = res.filename || 'Report_Planning.xlsx';
      document.body.appendChild(link);
      link.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(link);

      toast({
        title: "Report Scaricato",
        description: `Generato con successo "${res.filename}" (${res.totalJobs} commesse).`,
      });
    } catch (error) {
      console.error("Errore export report Excel:", error);
      toast({
        title: "Errore Esportazione",
        description: "Si è verificato un errore durante la generazione del report Excel.",
        variant: "destructive",
      });
    } finally {
      setIsExportingReport(false);
    }
  };

  // Caricamento aggiornato chiusure aziendali al mount client (senza toccare UI)
  useEffect(() => {
    let active = true;
    getCompanyCalendarSettings()
      .then((res) => {
        if (active && Array.isArray(res?.closures)) {
          setCompanyClosures(res.closures);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Caricamento asincrono capacità al cambio settimana (FASE 91: silenziatore errori rete + keepPreviousData)
  useEffect(() => {
    let isMounted = true;
    withSilentNetworkRetry(
      'getCapacityBuckets',
      () => getCapacityBuckets(selectedYear, selectedWeekNumber),
      {} as Record<string, DayCapacityConfigData>,
      swrRetryConfig
    ).then(({ ok, data }) => {
      if (isMounted && ok && data && Object.keys(data).length > 0) {
        setCapacitiesByBucket((prev) => ({ ...prev, ...data }));
      }
    });
    return () => {
      isMounted = false;
    };
  }, [selectedYear, selectedWeekNumber, swrRetryConfig]);

  const bucketKey = useMemo(() => {
    return `${selectedDept}_${selectedYear}_W${selectedWeekNumber}`;
  }, [selectedDept, selectedYear, selectedWeekNumber]);

  // FASE 18 & FASE 92: Aggregazione Capacità Aziendale per Tab "TUTTI" (Esclusivamente CP + CG + BF, ignora MAG)
  const ACTIVE_PRODUCTION_DEPTS = AGGREGATE_PRODUCTION_DEPTS;
  const [isPropagatingCapacity, setIsPropagatingCapacity] = useState(false);

  const aggregatedCapacity = useMemo(() => {
    return aggregateCompanyCapacity(capacitiesByBucket, selectedYear, selectedWeekNumber);
  }, [capacitiesByBucket, selectedYear, selectedWeekNumber]);

  const currentCapacity = useMemo(() => {
    if (selectedDept === 'ALL') {
      return aggregatedCapacity;
    }
    return capacitiesByBucket[bucketKey] || DEFAULT_CAPACITY;
  }, [selectedDept, aggregatedCapacity, capacitiesByBucket, bucketKey]);

  const handleCapacityChange = (field: keyof DayCapacityConfig, value: number) => {
    if (selectedDept === 'ALL') return; // Read-only per tab TUTTI
    const safeValue = Math.max(0, isNaN(value) ? 0 : value);
    const newConfig: DayCapacityConfig = {
      ...(capacitiesByBucket[bucketKey] || DEFAULT_CAPACITY),
      [field]: safeValue,
    };
    setCapacitiesByBucket((prev) => ({
      ...prev,
      [bucketKey]: newConfig,
    }));
    // Salvataggio persistente su Firestore (Fire and forget con log)
    saveCapacityBucket(selectedDept, selectedYear, selectedWeekNumber, newConfig).catch((err) => {
      console.error("Errore salvataggio capacità su Firestore:", err);
    });
  };

  // FASE 92: Propagazione "Da qui in avanti" degli addetti giornalieri sulla baseline e sulle settimane future
  const handlePropagateCapacityForward = async () => {
    if (selectedDept === 'ALL' || isPropagatingCapacity) return;

    const workersPayload = {
      L: Math.max(0, Number(currentCapacity.L) || 0),
      M: Math.max(0, Number(currentCapacity.M) || 0),
      Me: Math.max(0, Number(currentCapacity.Me) || 0),
      G: Math.max(0, Number(currentCapacity.G) || 0),
      V: Math.max(0, Number(currentCapacity.V) || 0),
    };

    const confirmed = window.confirm(
      `Applicare gli addetti giornalieri (${workersPayload.L}-${workersPayload.M}-${workersPayload.Me}-${workersPayload.G}-${workersPayload.V}) al reparto "${selectedDept}" dalla Settimana ${selectedWeekNumber}/${selectedYear} in avanti?\n\nVerrà aggiornata la baseline del reparto e tutte le settimane future già presenti, preservando le settimane passate.`
    );
    if (!confirmed) return;

    setIsPropagatingCapacity(true);
    try {
      const res = await propagateCapacityForward(
        selectedDept,
        selectedYear,
        selectedWeekNumber,
        workersPayload
      );

      if (!res.success) {
        toast({
          variant: "destructive",
          title: "Errore Propagazione",
          description: res.message,
        });
        return;
      }

      // Aggiorna ottimisticamente in memoria tutte le settimane >= (selectedYear, selectedWeekNumber) del reparto
      setCapacitiesByBucket((prev) => {
        const next: Record<string, DayCapacityConfig> = { ...prev };
        next[bucketKey] = {
          ...(next[bucketKey] || DEFAULT_CAPACITY),
          ...workersPayload,
        };
        Object.keys(next).forEach((k) => {
          const match = /^([A-Z]+)_(\d+)_W(\d+)$/.exec(k);
          if (!match) return;
          const [, kDept, kYearStr, kWeekStr] = match;
          const kYear = Number(kYearStr);
          const kWeek = Number(kWeekStr);
          if (kDept === selectedDept && isCapacityPeriodAtOrAfter(kYear, kWeek, selectedYear, selectedWeekNumber)) {
            next[k] = {
              ...next[k],
              ...workersPayload,
            };
          }
        });
        return next;
      });

      toast({
        title: "Addetti Propagati",
        description: res.message,
      });
    } catch (err: any) {
      console.error("Errore propagazione addetti:", err);
      toast({
        variant: "destructive",
        title: "Errore Propagazione",
        description: err?.message || "Impossibile propagare gli addetti alle settimane successive.",
      });
    } finally {
      setIsPropagatingCapacity(false);
    }
  };

  // FASE 122 & 126-TER: Stato Drawer "Capacità & Addetti Reparti" a comparsa da sinistra (include evidenziazione MAG)
  const [isCapacityDrawerOpen, setIsCapacityDrawerOpen] = useState(false);
  const [capacityDrawerHighlightDept, setCapacityDrawerHighlightDept] =
    useState<ProductionDepartmentCode | 'MAG' | null>(null);

  // FASE 133: Stato Drawer "Report & Simulatore Carichi" + chiusure aziendali
  const [isWorkloadReportOpen, setIsWorkloadReportOpen] = useState(false);
  const [companyClosures, setCompanyClosures] = useState<CompanyClosure[]>(
    initialCompanyClosures
  );

  const handleOpenCapacityDrawer = useCallback(
    (dept?: ProductionDepartmentCode | 'MAG' | null) => {
      if (dept) {
        setCapacityDrawerHighlightDept(dept);
      } else if (
        selectedDept === 'CP' ||
        selectedDept === 'CG' ||
        selectedDept === 'BF' ||
        selectedDept === 'MAG'
      ) {
        setCapacityDrawerHighlightDept(selectedDept);
      } else {
        setCapacityDrawerHighlightDept(null);
      }
      setIsCapacityDrawerOpen(true);
    },
    [selectedDept]
  );

  const handleCapacitiesUpdatedFromDrawer = useCallback(
    (updatedBuckets: Record<string, DayCapacityConfigData>) => {
      setCapacitiesByBucket((prev) => ({
        ...prev,
        ...updatedBuckets,
      }));
    },
    []
  );

  const weekInterval = useMemo(() => {
    const start = startOfISOWeek(currentDateReference);
    const end = endOfISOWeek(currentDateReference);
    return {
      start,
      end,
      label: `${format(start, 'dd MMM', { locale: it })} - ${format(end, 'dd MMM yyyy', { locale: it })}`,
    };
  }, [currentDateReference]);

  // Navigazione Settimane
  const handlePrevWeek = () => {
    setCurrentDateReference((prev) => subWeeks(prev, 1));
    setShowAllWeeks(false);
  };

  const handleNextWeek = () => {
    setCurrentDateReference((prev) => addWeeks(prev, 1));
    setShowAllWeeks(false);
  };

  const handleCurrentWeek = () => {
    const now = new Date();
    const currentMonday = startOfISOWeek(now);
    currentMonday.setHours(12, 0, 0, 0);
    setCurrentDateReference(currentMonday);
    setShowAllWeeks(false);
  };

  // Refresh Commesse, Articoli e controllo Version Token MRP (Lazy-Aware)
  const handleRefresh = async () => {
    const reqSeq = ++fetchSeqRef.current;
    setIsRefreshing(true);
    try {
      const [updatedJobs, freshArticlesSnap, remoteSyncMeta] = await Promise.all([
        hasFetchedConcluse ? getJobOrders() : getActiveJobOrders(),
        getDocs(collection(db, "articles")),
        getMrpSyncMeta().catch(() => null),
      ]);
      if (!shouldAcceptAsyncFetch(reqSeq, fetchSeqRef.current)) return;
      setJobs(reconcileIncomingJobs(updatedJobs));
      lastJobsRefreshAtRef.current = Date.now();
      const freshArticles = freshArticlesSnap.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          ...data,
          id: docSnap.id,
          code: (data.code || docSnap.id || '').trim(),
        } as Article;
      });
      setArticles(freshArticles);
      freshArticles.forEach((art) => {
        if (art.code) {
          articlesCacheRef.current.set(art.code.toUpperCase().trim(), art);
        }
      });

      // FASE 100-BIS: Se il Version Token MRP è avanzato (o un fetch precedente era fallito), riallinea anche l'MRP
      const syncDiff = evaluateMrpSyncDiff(lastSyncedMetaRef.current, remoteSyncMeta);
      if (syncDiff.needsRefresh || mrpFetchFailedRef.current) {
        await refreshStockAndPoSilentlyRef.current?.(remoteSyncMeta || undefined);
      } else if (remoteSyncMeta) {
        lastSyncedMetaRef.current = normalizeMrpSyncMeta(remoteSyncMeta);
      }

      toast({
        title: "Dati aggiornati",
        description: `Caricate ${updatedJobs.length} commesse e ${freshArticles.length} articoli dal database.`,
      });
    } catch (error) {
      console.error("Errore refresh:", error);
      toast({
        title: "Errore di caricamento",
        description: "Impossibile aggiornare i dati delle commesse e degli articoli.",
        variant: "destructive",
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  // FASE 37, FASE 91 & FASE 100-BIS: Ricalcolo Completo MRP con retry silenzioso e mantenimento dati precedenti (keepPreviousData: true)
  const isRecalculatingMrpRef = useRef(false);
  const handleRecalculateMRP = useCallback(async (options?: { silentBackground?: boolean }) => {
    const isSilent = options?.silentBackground === true;
    if (isRecalculatingMrpRef.current) return;
    const reqSeq = ++fetchSeqRef.current;
    isRecalculatingMrpRef.current = true;
    if (!isSilent) setIsRecalculatingMrp(true);
    try {
      const result = await withNetworkRetry(
        () => forceRecalculateMRPAction(),
        swrRetryConfig
      );
      if (!result.success) {
        if (isSilent) {
          console.warn("[Programmazione] Ricalcolo MRP background non completato (keepPreviousData: true):", result.message);
          return;
        }
        throw new Error(result.message);
      }

      if (result.jobs && result.jobs.length > 0 && shouldAcceptAsyncFetch(reqSeq, fetchSeqRef.current)) {
        setJobs(reconcileIncomingJobs(result.jobs));
        lastJobsRefreshAtRef.current = Date.now();
      }

      // Svuota e ripopola la cache delle materie prime con lo stock aggiornato da Firestore
      materialsCacheRef.current.clear();
      result.rawMaterials.forEach((m) => {
        if (m.code && hasFullStockHydration(m)) {
          materialsCacheRef.current.set(m.code.trim().toUpperCase(), m);
        }
      });

      // FASE 100-BIS: Ripopola la cache degli ordini fornitore deduplicata per po.id
      upsertPurchaseOrdersIntoCache(poCacheRef.current, result.purchaseOrders, { replaceAll: true });

      // FASE 97-TER: Svuota e ripopola la cache degli scarichi materiali attivi (status !== 'cancelled')
      withdrawalsCacheRef.current.clear();
      (result.materialWithdrawals || []).forEach((w) => {
        if (w && w.id && String(w.status || '').toLowerCase() !== 'cancelled') {
          withdrawalsCacheRef.current.set(w.id, w);
        }
      });

      // Aggiorna gli articoli
      if (result.articles && result.articles.length > 0) {
        setArticles(result.articles);
        result.articles.forEach((art) => {
          if (art.code) {
            articlesCacheRef.current.set(art.code.trim().toUpperCase(), art);
          }
        });
      }

      // FASE 100-BIS: Sincronizza anche activeSessions aperte in officina/magazzino
      if (Array.isArray(result.activeSessions)) {
        setActiveSessions(result.activeSessions);
      }

      if (result.globalSettings) {
        globalSettingsRef.current = result.globalSettings;
      }

      if (result.syncMeta) {
        lastSyncedMetaRef.current = normalizeMrpSyncMeta(result.syncMeta);
      }
      mrpFetchFailedRef.current = false;

      // Incrementa versione per forzare ricalcolo reattivo di mrpTimelines e semafori
      setMrpCacheVersion((v) => v + 1);

      if (!isSilent) {
        toast({
          title: "MRP Ricalcolato",
          description: result.message,
        });
      }
    } catch (error: any) {
      if (isSilent) {
        console.warn("[Programmazione] Errore rete silenziato su sync background MRP (keepPreviousData: true):", error);
      } else {
        console.warn("Errore ricalcolo MRP:", error);
        toast({
          title: "Errore Ricalcolo MRP",
          description: error?.message || "Impossibile ricalcolare l'MRP.",
          variant: "destructive",
        });
      }
    } finally {
      isRecalculatingMrpRef.current = false;
      if (!isSilent) setIsRecalculatingMrp(false);
    }
  }, [toast, swrRetryConfig, reconcileIncomingJobs]);

  // Sincronizzazione props in caso di soft reload (protetta contro rollback e snapshot stantii FASE 135)
  useEffect(() => {
    if (!initialJobs || prevInitialJobsRef.current === initialJobs) return;
    prevInitialJobsRef.current = initialJobs;
    setJobs(reconcileIncomingJobs(initialJobs));
  }, [initialJobs, reconcileIncomingJobs]);

  useEffect(() => {
    if (initialArticles && initialArticles.length > 0) {
      setArticles(initialArticles);
      initialArticles.forEach((art) => {
        if (art.code) {
          articlesCacheRef.current.set(art.code.toUpperCase().trim(), art);
        }
      });
      setMrpCacheVersion((v) => v + 1);
    }
  }, [initialArticles]);

  // FASE 100-BIS: Sincronizzazione activeSessions su aggiornamento props SSR
  useEffect(() => {
    if (Array.isArray(initialMaterialSessions)) {
      setActiveSessions(initialMaterialSessions);
    }
  }, [initialMaterialSessions]);

  // Ascolta l'evento di Soft Reload globale dalla Top Nav / NetworkResilienceBanner
  useEffect(() => {
    const handleGlobalRefresh = (ev: Event) => {
      const detail = (ev as CustomEvent<{ silentBackground?: boolean }>)?.detail;
      void handleRecalculateMRP({ silentBackground: detail?.silentBackground ?? false });
    };
    window.addEventListener('app:refresh', handleGlobalRefresh);
    return () => {
      window.removeEventListener('app:refresh', handleGlobalRefresh);
    };
  }, [handleRecalculateMRP]);

  // Ordinamento Colonne
  const handleSort = (field: SortField) => {
    if (sortField === field) {
      if (sortDirection === 'asc') {
        setSortDirection('desc');
      } else {
        // Terzo click: ripristina ordinamento gerarchico predefinito (FASE 71)
        setSortField(null);
        setSortDirection('asc');
      }
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  // Helper comune per filtri base non dipendenti da reparto/settimana (ricerca, stato, vista globale)
  const matchesBaseFilters = useCallback(
    (job: JobOrder) => {
      if (searchQuery.trim() !== '') {
        const q = searchQuery.toLowerCase().trim();
        const matchPf = (job.ordinePF || '').toLowerCase().includes(q);
        const matchCliente = (job.cliente || '').toLowerCase().includes(q);
        const matchArticle = (job.details || '').toLowerCase().includes(q);
        const matchOdl = (job.numeroODLInterno || job.numeroODL || '').toLowerCase().includes(q);
        if (!matchPf && !matchCliente && !matchArticle && !matchOdl) {
          return false;
        }
      }

      if (statusFilter !== 'ALL') {
        const jobStatus: string = normalizeJobStatus(job);
        const matchesSpedita = statusFilter === 'Spedita' && (jobStatus === 'Spedito' || jobStatus === 'Spedita');
        const matchesCompletato = statusFilter === 'Completato Prod.' && (jobStatus === 'Completato Prod.' || jobStatus === 'Completata' || jobStatus === 'completed');
        if (!matchesSpedita && !matchesCompletato && jobStatus !== statusFilter) {
          return false;
        }
      }

      if (viewMode === 'globale') {
        const status = normalizeJobStatus(job);
        if (globalTab === 'PIANIFICATE') {
          return status === 'Pianificata';
        } else if (globalTab === 'AVVIATE') {
          return status === 'In Produzione' || status === 'Completato Prod.';
        } else if (globalTab === 'CONCLUSE') {
          return status === 'Spedito' || ['closed', 'chiuso'].includes((job.status || '').toLowerCase().trim());
        }
      }

      return true;
    },
    [searchQuery, statusFilter, viewMode, globalTab]
  );

  const getArticleForJob = useCallback(
    (job: JobOrder) => {
      const artKey = ((job as any).articolo || job.details || '').trim().toUpperCase();
      return articleMap.get(artKey);
    },
    [articleMap]
  );

  // FASE 126 & 126-TER: Secchielli MAG coordinati (Preparazione su Data Fine Prep. / Finitura & Imballo su Data Cons. + ore granulari)
  const magBuckets = useMemo(() => {
    const phaseTypes = globalSettings?.phaseTypes;
    const prepBucketJobs: JobOrder[] = [];
    const finishingBucketJobs: JobOrder[] = [];

    if (selectedDept !== 'MAG') {
      return {
        prepBucketJobs,
        finishingBucketJobs,
        summary: computeMagDashboardSummary([], [], phaseTypes, todayRefDate, getArticleForJob),
      };
    }

    for (const job of jobs) {
      if (!matchesBaseFilters(job)) continue;

      const prepInfo = getMagPrepStageInfo(job, phaseTypes, todayRefDate);
      if (prepInfo.includedInMagPrep) {
        const matchesWeek =
          viewMode !== 'settimana' ||
          showAllWeeks ||
          (prepInfo.effectiveWeek !== null &&
            prepInfo.effectiveWeek.week === selectedWeekNumber &&
            prepInfo.effectiveWeek.year === selectedYear);
        if (matchesWeek) {
          prepBucketJobs.push(job);
        }
      }

      const finInfo = getMagFinishingStageInfo(job, phaseTypes, todayRefDate);
      if (finInfo.includedInMagFinishing) {
        const matchesWeek =
          viewMode !== 'settimana' ||
          showAllWeeks ||
          (finInfo.effectiveWeek !== null &&
            finInfo.effectiveWeek.week === selectedWeekNumber &&
            finInfo.effectiveWeek.year === selectedYear);
        if (matchesWeek) {
          finishingBucketJobs.push(job);
        }
      }
    }

    return {
      prepBucketJobs,
      finishingBucketJobs,
      summary: computeMagDashboardSummary(
        prepBucketJobs,
        finishingBucketJobs,
        phaseTypes,
        todayRefDate,
        getArticleForJob
      ),
    };
  }, [
    jobs,
    selectedDept,
    matchesBaseFilters,
    globalSettings?.phaseTypes,
    todayRefDate,
    viewMode,
    showAllWeeks,
    selectedWeekNumber,
    selectedYear,
    getArticleForJob,
  ]);

  // Filtraggio Commesse Lato Client (Supporto Vista Settimana, Vista Globale e Vista Coordinata MAG)
  const filteredJobsBeforeLive = useMemo(() => {
    const phaseTypes = globalSettings?.phaseTypes;

    if (selectedDept === 'MAG') {
      if (magSubView === 'PREP') {
        return magBuckets.prepBucketJobs.filter((job) => {
          const prepInfo = getMagPrepStageInfo(job, phaseTypes, todayRefDate);
          if (magFilter === 'TODO') return prepInfo.prepStatus !== 'PREPARATA';
          if (magFilter === 'READY') return prepInfo.prepStatus === 'PREPARATA';
          return true;
        });
      }

      return magBuckets.finishingBucketJobs.filter((job) => {
        const finInfo = getMagFinishingStageInfo(job, phaseTypes, todayRefDate);
        if (magFilter === 'TODO') return finInfo.finishingStatus !== 'COMPLETATA_SPEDITA';
        if (magFilter === 'READY') return finInfo.finishingStatus === 'PRONTA_FINITURA';
        return true;
      });
    }

    return jobs.filter((job) => {
      // 1. Filtro Macro-Reparto (ALL, CP, CG, BF)
      if (selectedDept !== 'ALL') {
        const group = getJobDepartmentGroup(job);
        if (group !== selectedDept) return false;
      }

      if (!matchesBaseFilters(job)) {
        return false;
      }

      // 4. Bivio: Vista per Settimana vs Vista Globale
      if (viewMode === 'settimana') {
        if (!showAllWeeks) {
          // FASE 16 & FASE 57: Roll-over al presente per commesse attive in ritardo e ancoraggio commesse completate
          const effectiveWeek = getJobEffectiveWeek(job, todayRefDate);
          if (!effectiveWeek) return false;
          if (effectiveWeek.week !== selectedWeekNumber || effectiveWeek.year !== selectedYear) {
            return false;
          }
        }
      }

      return true;
    });
  }, [
    jobs,
    selectedDept,
    magSubView,
    magFilter,
    magBuckets,
    matchesBaseFilters,
    globalSettings?.phaseTypes,
    todayRefDate,
    viewMode,
    showAllWeeks,
    selectedWeekNumber,
    selectedYear,
  ]);

  // FASE 142-B: Contatore LIVE nel tab/reparto corrente + filtro rapido Solo LIVE
  const liveCountInCurrentView = useMemo(
    () => filteredJobsBeforeLive.filter((job) => isJobLive(job)).length,
    [filteredJobsBeforeLive]
  );

  const filteredJobs = useMemo(
    () => (onlyLive ? filteredJobsBeforeLive.filter((job) => isJobLive(job)) : filteredJobsBeforeLive),
    [filteredJobsBeforeLive, onlyLive]
  );

  // Ordinamento Risultati (FASE 71 + FASE 126: Ordinamento prioritario dedicato in MAG)
  const sortedAndFilteredJobs = useMemo(() => {
    const list = [...filteredJobs];
    const phaseTypes = globalSettings?.phaseTypes;

    if (!sortField) {
      if (selectedDept === 'MAG') {
        list.sort((a, b) => {
          if (magSubView === 'PREP') {
            const pOrder: Record<string, number> = {
              DA_PREPARARE: 0,
              IN_PREPARAZIONE: 1,
              PREP_PARZIALE_INDIP: 2,
              PREPARATA: 3,
            };
            const sA = pOrder[getMagPrepStageInfo(a, phaseTypes, todayRefDate).prepStatus] ?? 9;
            const sB = pOrder[getMagPrepStageInfo(b, phaseTypes, todayRefDate).prepStatus] ?? 9;
            if (sA !== sB) return sA - sB;
          } else {
            const fOrder: Record<string, number> = {
              PRONTA_FINITURA: 0,
              IN_FINITURA: 1,
              IN_ATTESA_PROD: 2,
              COMPLETATA_SPEDITA: 3,
            };
            const sA = fOrder[getMagFinishingStageInfo(a, phaseTypes, todayRefDate).finishingStatus] ?? 9;
            const sB = fOrder[getMagFinishingStageInfo(b, phaseTypes, todayRefDate).finishingStatus] ?? 9;
            if (sA !== sB) return sA - sB;
          }
          return defaultJobStatusComparator(a, b);
        });
        return list;
      }

      list.sort(defaultJobStatusComparator);
      return list;
    }

    list.sort((a, b) => {
      let res = 0;
      if (sortField === 'ordinePF') {
        const pfA = String(a.ordinePF || '');
        const pfB = String(b.ordinePF || '');
        res = pfA.localeCompare(pfB, undefined, { numeric: true, sensitivity: 'base' });
      } else if (sortField === 'cliente') {
        const clA = String(a.cliente || '');
        const clB = String(b.cliente || '');
        res = clA.localeCompare(clB, undefined, { sensitivity: 'base' });
      } else if (sortField === 'dataConsegna') {
        const rawA = selectedDept === 'MAG' && magSubView === 'PREP' ? (a.dataFinePreparazione || a.dataConsegnaFinale) : a.dataConsegnaFinale;
        const rawB = selectedDept === 'MAG' && magSubView === 'PREP' ? (b.dataFinePreparazione || b.dataConsegnaFinale) : b.dataConsegnaFinale;
        const dateA = rawA ? parseRobustDate(rawA)?.getTime() || 0 : 0;
        const dateB = rawB ? parseRobustDate(rawB)?.getTime() || 0 : 0;
        res = dateA - dateB;
      } else if (sortField === 'statoCommessa') {
        const pA = getJobStatusPriority(a);
        const pB = getJobStatusPriority(b);
        res = pA - pB;
      }

      if (res === 0) {
        // A parità di ordinamento primario manuale, fallback su ordinamento secondario naturale
        return defaultJobStatusComparator(a, b);
      }

      return sortDirection === 'asc' ? res : -res;
    });

    return list;
  }, [filteredJobs, sortField, sortDirection, selectedDept, magSubView, globalSettings?.phaseTypes, todayRefDate]);

  // Helper SSoT per ore previste della singola commessa (100% tempo totale previsto)
  const resolveJobHours = useCallback(
    (job: JobOrder) => {
      const artKey = ((job as any).articolo || job.details || '').trim().toUpperCase();
      return calculateJobHours(job, articleMap.get(artKey));
    },
    [articleMap]
  );

  // FASE 102 — Specchietto 1: Cruscotto Capacità Reale (Primario)
  // Calcolato ESCLUSIVAMENTE su (Settimana selezionata + Reparto selezionato) usando SOLO commesse aperte
  // (MAG escluso in vista TUTTI da entrambi i lati). Completamente insensibile a ricerca, filtro stato, ordinamenti e selezioni.
  const primaryCapacity = useMemo(() => {
    return computePrimaryCapacityDashboard({
      allJobs: jobs,
      selectedDept,
      selectedYear,
      selectedWeekNumber,
      showAllWeeks,
      capacitiesByBucket,
      getJobHours: resolveJobHours,
      getJobWeek: (job) => getJobEffectiveWeek(job, todayRefDate),
      referenceDate: todayRefDate,
      companyClosures,
    });
  }, [
    jobs,
    selectedDept,
    selectedYear,
    selectedWeekNumber,
    showAllWeeks,
    capacitiesByBucket,
    resolveJobHours,
    todayRefDate,
    companyClosures,
  ]);

  // FASE 126-TER: Carico aperto settimanale del Magazzino (Prep + Finitura, separato da CP+CG+BF)
  const magWeeklyLoadBreakdown = useMemo(() => {
    const phaseTypes = globalSettings?.phaseTypes;
    let rawPrep = 0;
    let rawFinishing = 0;
    let rawAllWeeksPrep = 0;
    let rawAllWeeksFinishing = 0;

    for (const job of jobs) {
      const statusLower = String(job.status || '').toLowerCase();
      if (statusLower.includes('annullat') || statusLower.includes('cancel')) continue;
      const article = getArticleForJob(job);

      const prepInfo = getMagPrepStageInfo(job, phaseTypes, todayRefDate);
      if (prepInfo.includedInMagPrep && prepInfo.prepStatus !== 'PREPARATA') {
        const prepH = computeMagAreaHours(job, article, 'PREPARAZIONE', phaseTypes).totalHours;
        rawAllWeeksPrep += prepH;
        if (
          prepInfo.effectiveWeek !== null &&
          prepInfo.effectiveWeek.week === selectedWeekNumber &&
          prepInfo.effectiveWeek.year === selectedYear
        ) {
          rawPrep += prepH;
        }
      }

      const finInfo = getMagFinishingStageInfo(job, phaseTypes, todayRefDate);
      if (finInfo.includedInMagFinishing && finInfo.finishingStatus !== 'COMPLETATA_SPEDITA') {
        const finH = computeMagAreaHours(job, article, 'QLTY_PACK', phaseTypes).totalHours;
        rawAllWeeksFinishing += finH;
        if (
          finInfo.effectiveWeek !== null &&
          finInfo.effectiveWeek.week === selectedWeekNumber &&
          finInfo.effectiveWeek.year === selectedYear
        ) {
          rawFinishing += finH;
        }
      }
    }

    const prepHours = Math.round(rawPrep * 10) / 10;
    const finishingHours = Math.round(rawFinishing * 10) / 10;
    const allWeeksPrepHours = Math.round(rawAllWeeksPrep * 10) / 10;
    const allWeeksFinishingHours = Math.round(rawAllWeeksFinishing * 10) / 10;

    return {
      prepHours,
      finishingHours,
      totalHours: Math.round((prepHours + finishingHours) * 10) / 10,
      allWeeksPrepHours,
      allWeeksFinishingHours,
      allWeeksTotalHours: Math.round((allWeeksPrepHours + allWeeksFinishingHours) * 10) / 10,
    };
  }, [jobs, globalSettings?.phaseTypes, todayRefDate, selectedWeekNumber, selectedYear, getArticleForJob]);

  const magWeeklyCapacitySummary: MagWeeklyCapacitySummary = useMemo(() => {
    if (showAllWeeks) {
      return {
        showAllWeeks: true,
        availableHours: null,
        fullWeekHours: null,
        prepHours: magWeeklyLoadBreakdown.allWeeksPrepHours,
        finishingHours: magWeeklyLoadBreakdown.allWeeksFinishingHours,
        totalLoadHours: magWeeklyLoadBreakdown.allWeeksTotalHours,
        saturationPct: null,
        balanceHours: null,
        isOverloaded: false,
        isCapacityUnconfigured: false,
      };
    }

    const magBucketCap =
      capacitiesByBucket[`MAG_${selectedYear}_W${selectedWeekNumber}`] || EMPTY_CAPACITY_BUCKET;
    const magAvail = calculateWeeklyAvailableHours(
      magBucketCap,
      selectedYear,
      selectedWeekNumber,
      todayRefDate,
      companyClosures
    );
    const availableHours = magAvail.remainingHours;
    const isCapacityUnconfigured = magAvail.fullWeekHours <= 0;
    const totalLoadHours = magWeeklyLoadBreakdown.totalHours;
    const balanceHours = isCapacityUnconfigured
      ? null
      : Math.round((availableHours - totalLoadHours) * 10) / 10;
    const isOverloaded = !isCapacityUnconfigured && totalLoadHours > availableHours;
    const saturationPct = isCapacityUnconfigured
      ? null
      : availableHours > 0
        ? Math.round((totalLoadHours / availableHours) * 100)
        : totalLoadHours > 0
          ? null
          : 0;

    return {
      showAllWeeks: false,
      availableHours,
      fullWeekHours: magAvail.fullWeekHours,
      prepHours: magWeeklyLoadBreakdown.prepHours,
      finishingHours: magWeeklyLoadBreakdown.finishingHours,
      totalLoadHours,
      saturationPct,
      balanceHours,
      isOverloaded,
      isCapacityUnconfigured,
    };
  }, [
    showAllWeeks,
    capacitiesByBucket,
    selectedYear,
    selectedWeekNumber,
    todayRefDate,
    companyClosures,
    magWeeklyLoadBreakdown,
  ]);

  // FASE 122 & 126-TER: Carico aperto per reparto produttivo (CP, CG, BF) + MAG per WeeklyCapacityDrawer
  const drawerOpenLoadByDepartment = useMemo(() => {
    const breakdowns =
      !showAllWeeks && primaryCapacity.departmentBreakdowns.length > 0
        ? primaryCapacity.departmentBreakdowns
        : computePrimaryCapacityDashboard({
            allJobs: jobs,
            selectedDept: 'ALL',
            selectedYear,
            selectedWeekNumber,
            showAllWeeks: false,
            capacitiesByBucket,
            getJobHours: resolveJobHours,
            getJobWeek: (job) => getJobEffectiveWeek(job, todayRefDate),
            referenceDate: todayRefDate,
          }).departmentBreakdowns;

    const map: Record<string, number> = {};
    breakdowns.forEach((b) => {
      map[b.dept] = b.openLoadedHours;
    });
    map['MAG'] = magWeeklyLoadBreakdown.totalHours;
    return map;
  }, [
    showAllWeeks,
    primaryCapacity.departmentBreakdowns,
    jobs,
    selectedYear,
    selectedWeekNumber,
    capacitiesByBucket,
    resolveJobHours,
    todayRefDate,
    magWeeklyLoadBreakdown.totalHours,
  ]);

  const magVisibleGlobalHours = useMemo(() => {
    if (selectedDept !== 'MAG' || viewMode !== 'globale') return 0;
    const area = magSubView === 'FINISHING' ? 'QLTY_PACK' : 'PREPARAZIONE';
    let raw = 0;
    for (const job of sortedAndFilteredJobs) {
      raw += computeMagAreaHours(
        job,
        getArticleForJob(job),
        area,
        globalSettings?.phaseTypes
      ).totalHours;
    }
    return Math.round(raw * 10) / 10;
  }, [selectedDept, viewMode, magSubView, sortedAndFilteredJobs, getArticleForJob, globalSettings?.phaseTypes]);

  const hasActiveUiFilter =
    searchQuery.trim() !== '' ||
    statusFilter !== 'ALL' ||
    onlyLive ||
    (selectedDept !== 'MAG' && (productionQueueFilter !== 'ALL' || selectedPhaseFilterKey !== null));

  const handleResetUiFilters = useCallback(() => {
    setStatusFilter('ALL');
    setSearchQuery('');
    setOnlyLive(false);
    setProductionQueueFilter('ALL');
    setSelectedPhaseFilterKey(null);
  }, []);

  // Conteggi per macro-reparti (Sensibili alla vista corrente + FASE 126 conteggio MAG coordinato)
  const deptCounts = useMemo(() => {
    const counts: Record<MacroDepartmentCode, number> = { ALL: 0, CP: 0, CG: 0, BF: 0, MAG: 0 };
    jobs.forEach((job) => {
      if (viewMode === 'settimana') {
        if (!showAllWeeks) {
          // FASE 16: Roll-over al presente per commesse attive in ritardo
          const effectiveWeek = getJobEffectiveWeek(job, todayRefDate);
          if (!effectiveWeek || effectiveWeek.week !== selectedWeekNumber || effectiveWeek.year !== selectedYear) {
            return;
          }
        }
      } else {
        const st = normalizeJobStatus(job);
        if (globalTab === 'PIANIFICATE' && st !== 'Pianificata') return;
        if (globalTab === 'AVVIATE' && st !== 'In Produzione' && st !== 'Completato Prod.') return;
        if (globalTab === 'CONCLUSE' && st !== 'Spedito' && !['closed', 'chiuso'].includes((job.status || '').toLowerCase().trim())) return;
      }
      counts.ALL++;
      const group = getJobDepartmentGroup(job);
      if (group === 'CP') counts.CP++;
      else if (group === 'CG') counts.CG++;
      else if (group === 'BF') counts.BF++;
    });

    if (viewMode === 'settimana') {
      const magScopedJobs = showAllWeeks
        ? jobs
        : jobs.filter((job) => {
            const pInfo = getMagPrepStageInfo(job, globalSettings?.phaseTypes, todayRefDate);
            const fInfo = getMagFinishingStageInfo(job, globalSettings?.phaseTypes, todayRefDate);
            const inPrep =
              pInfo.includedInMagPrep &&
              pInfo.effectiveWeek?.week === selectedWeekNumber &&
              pInfo.effectiveWeek?.year === selectedYear;
            const inFin =
              fInfo.includedInMagFinishing &&
              fInfo.effectiveWeek?.week === selectedWeekNumber &&
              fInfo.effectiveWeek?.year === selectedYear;
            return inPrep || inFin;
          });
      counts.MAG = countActiveMagJobs(magScopedJobs, globalSettings?.phaseTypes, todayRefDate);
    } else {
      const magGlobalJobs = jobs.filter((job) => {
        const st = normalizeJobStatus(job);
        if (globalTab === 'PIANIFICATE') return st === 'Pianificata';
        if (globalTab === 'AVVIATE') return st === 'In Produzione' || st === 'Completato Prod.';
        if (globalTab === 'CONCLUSE') return st === 'Spedito' || ['closed', 'chiuso'].includes((job.status || '').toLowerCase().trim());
        return false;
      });
      counts.MAG = magGlobalJobs.filter((job) => {
        const pInfo = getMagPrepStageInfo(job, globalSettings?.phaseTypes, todayRefDate);
        const fInfo = getMagFinishingStageInfo(job, globalSettings?.phaseTypes, todayRefDate);
        return pInfo.includedInMagPrep || fInfo.includedInMagFinishing;
      }).length;
    }

    return counts;
  }, [jobs, viewMode, globalTab, showAllWeeks, selectedWeekNumber, selectedYear, globalSettings?.phaseTypes, todayRefDate]);

  // Conteggio commesse per i 3 macro-tab della Vista Globale (SSoT)
  const globalTabCounts = useMemo(() => {
    let pianificate = 0;
    let avviate = 0;
    let concluse = 0;

    jobs.forEach((job) => {
      if (selectedDept === 'MAG') {
        const hasMagWork =
          magSubView === 'PREP'
            ? getMagPrepStageInfo(job, globalSettings?.phaseTypes, todayRefDate).includedInMagPrep
            : getMagFinishingStageInfo(job, globalSettings?.phaseTypes, todayRefDate).includedInMagFinishing;
        if (!hasMagWork) return;
      } else if (selectedDept !== 'ALL') {
        const group = getJobDepartmentGroup(job);
        if (group !== selectedDept) return;
      }
      const st = normalizeJobStatus(job);
      if (st === 'Pianificata') {
        pianificate++;
      } else if (st === 'In Produzione' || st === 'Completato Prod.') {
        avviate++;
      } else if (st === 'Spedito' || ['closed', 'chiuso'].includes((job.status || '').toLowerCase().trim())) {
        concluse++;
      }
    });

    return { pianificate, avviate, concluse };
  }, [jobs, selectedDept, magSubView, globalSettings?.phaseTypes, todayRefDate]);

  // =========================================================================
  // TARGETED MRP IN BACKGROUND - SCOPE GLOBALE (COMMESSE PIANIFICATE + IN PRODUZIONE)
  // =========================================================================
  const materialsCacheRef = useRef<Map<string, RawMaterial>>(new Map());
  // FASE 100-BIS (Fix #1): Cache isolata per metadati stampa ODL (.select() parziale senza stock)
  // NON scrivere mai proiezioni parziali di getOdlPrintData dentro materialsCacheRef!
  const odlPrintMaterialsCacheRef = useRef<Map<string, RawMaterial>>(new Map());
  const poCacheRef = useRef<Map<string, PurchaseOrder[]>>(new Map());
  const withdrawalsCacheRef = useRef<Map<string, MaterialWithdrawal>>(new Map());
  const articlesCacheRef = useRef<Map<string, Article>>(new Map());
  const globalSettingsRef = useRef<GlobalSettings | null>(globalSettings);

  const [mrpCacheVersion, setMrpCacheVersion] = useState(0);
  const [isMrpLoading, setIsMrpLoading] = useState(false);

  // Inizializza articoli passati da server
  useEffect(() => {
    if (articles.length > 0) {
      articles.forEach(a => {
        if (a.code) articlesCacheRef.current.set(a.code.trim().toUpperCase(), a);
      });
    }
  }, [articles]);

  // Commesse Globali Attive (Pianificata o In Produzione) - Short-circuit per escludere completati/spediti
  const activeGlobalJobs = useMemo(() => {
    return jobs.filter((j) => !isJobFinished(j));
  }, [jobs]);

  // FASE 100-BIS (Fix #2): Fabbisogni materiali e articoli con risoluzione BOM da articleMap/articlesCacheRef
  // anche per commesse prive di job.billOfMaterials inline.
  const { globalMaterialCodes, globalArticleCodes } = useMemo(
    () => collectGlobalMrpCodes(activeGlobalJobs, articleMap, articlesCacheRef.current, isJobFinished),
    [activeGlobalJobs, articleMap]
  );

  const globalMaterialCodesRef = useRef<string[]>(globalMaterialCodes);
  const globalArticleCodesRef = useRef<string[]>(globalArticleCodes);
  globalMaterialCodesRef.current = globalMaterialCodes;
  globalArticleCodesRef.current = globalArticleCodes;

  // FASE 100-BIS: Refresh granulare silenzioso (solo Stock, PO, Prelievi e Sessioni Aperte) senza flicker.
  // Svuota e sostituisce le cache SOLO dopo l'arrivo della risposta (keepPreviousData: true).
  const isRefreshingStockPoRef = useRef(false);
  const refreshStockAndPoSilently = useCallback(
    async (remoteMeta?: MrpSyncMeta) => {
      if (isRefreshingStockPoRef.current || isRecalculatingMrpRef.current) return;
      const matCodes = globalMaterialCodesRef.current;
      const artCodes = globalArticleCodesRef.current;
      if (matCodes.length === 0 && artCodes.length === 0) {
        if (remoteMeta) {
          lastSyncedMetaRef.current = normalizeMrpSyncMeta(remoteMeta);
        }
        return;
      }

      isRefreshingStockPoRef.current = true;
      try {
        const { ok, data } = await withSilentNetworkRetry(
          'getTargetedMRPData:versionSync',
          () => getTargetedMRPData(matCodes, artCodes, { includeOpenSessions: true }),
          {
            rawMaterials: [],
            purchaseOrders: [],
            articles: [],
            globalSettings: null,
            materialWithdrawals: [],
            activeSessions: undefined,
            syncMeta: { ...DEFAULT_MRP_SYNC_META },
          },
          swrRetryConfig
        );

        if (!ok) {
          mrpFetchFailedRef.current = true;
          return;
        }

        // Swap atomico in memoria post-fetch: zero schermate vuote o flicker "In Verifica"
        materialsCacheRef.current.clear();
        data.rawMaterials.forEach((m) => {
          if (m.code && hasFullStockHydration(m)) {
            materialsCacheRef.current.set(m.code.trim().toUpperCase(), m);
          }
        });

        upsertPurchaseOrdersIntoCache(poCacheRef.current, data.purchaseOrders, { replaceAll: true });

        withdrawalsCacheRef.current.clear();
        (data.materialWithdrawals || []).forEach((w) => {
          if (w && w.id && String(w.status || '').toLowerCase() !== 'cancelled') {
            withdrawalsCacheRef.current.set(w.id, w);
          }
        });

        data.articles.forEach((a) => {
          if (a.code) articlesCacheRef.current.set(a.code.trim().toUpperCase(), a);
        });

        if (data.globalSettings) {
          globalSettingsRef.current = data.globalSettings;
        }

        if (Array.isArray(data.activeSessions)) {
          setActiveSessions(data.activeSessions);
        }

        const effectiveMeta =
          data.syncMeta && data.syncMeta.version >= (remoteMeta?.version ?? 0)
            ? data.syncMeta
            : remoteMeta || data.syncMeta;
        if (effectiveMeta) {
          lastSyncedMetaRef.current = normalizeMrpSyncMeta(effectiveMeta);
        }
        mrpFetchFailedRef.current = false;
        setMrpCacheVersion((v) => v + 1);
      } finally {
        isRefreshingStockPoRef.current = false;
      }
    },
    [swrRetryConfig]
  );
  refreshStockAndPoSilentlyRef.current = refreshStockAndPoSilently;

  // FASE 100-BIS: Verifica intelligente Version Token (`settings/mrp_sync_meta`) -> 1 sola lettura Firestore!
  const checkAndSyncMrpVersion = useCallback(
    async (options?: { force?: boolean; silentBackground?: boolean }) => {
      const nowMs = Date.now();
      if (!options?.force && nowMs - lastVersionCheckAtRef.current < MRP_VERSION_CHECK_COOLDOWN_MS) {
        return;
      }
      if (isCheckingSyncVersionRef.current || isRecalculatingMrpRef.current || isRefreshingStockPoRef.current) {
        return;
      }

      isCheckingSyncVersionRef.current = true;
      lastVersionCheckAtRef.current = nowMs;
      try {
        const { ok, data: remoteMeta } = await withSilentNetworkRetry(
          'getMrpSyncMeta',
          () => getMrpSyncMeta(),
          null as MrpSyncMeta | null,
          { ...swrRetryConfig, errorRetryCount: 1 }
        );

        if (!ok || !remoteMeta) {
          return;
        }

        const diff = evaluateMrpSyncDiff(lastSyncedMetaRef.current, remoteMeta);
        if (!diff.needsRefresh) {
          // Versione invariata -> 0 query MRP. Riprova solo se un fetch precedente era fallito in rete.
          if (mrpFetchFailedRef.current) {
            setMrpFetchRetryNonce((n) => n + 1);
          }
          return;
        }

        if (diff.scope === 'full') {
          quickArticleCache.syncJobsBomVersion(remoteMeta.jobsBomVersion);
        }

        if (diff.scope === 'stock_po') {
          await refreshStockAndPoSilently(remoteMeta);
        } else {
          await handleRecalculateMRP({ silentBackground: options?.silentBackground ?? true });
        }
      } finally {
        isCheckingSyncVersionRef.current = false;
      }
    },
    [swrRetryConfig, refreshStockAndPoSilently, handleRecalculateMRP]
  );

  // FASE 100-BIS: Controllo leggero (1 read, cooldown 8.5s) al rientro su finestra/tab
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkAndSyncMrpVersion({ silentBackground: true });
      }
    };
    const handleFocus = () => {
      if (document.visibilityState === 'visible') {
        void checkAndSyncMrpVersion({ silentBackground: true });
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [checkAndSyncMrpVersion]);

  // FASE 100-BIS: Se in navigazione soft arrivano nuove props SSR con Version Token avanzato, riallinea l'MRP
  useEffect(() => {
    if (!initialMrpSyncMeta) return;
    const diff = evaluateMrpSyncDiff(lastSyncedMetaRef.current, initialMrpSyncMeta);
    if (diff.needsRefresh) {
      if (diff.scope === 'full') {
        quickArticleCache.syncJobsBomVersion(initialMrpSyncMeta.jobsBomVersion);
      }
      if (diff.scope === 'stock_po') {
        void refreshStockAndPoSilently(initialMrpSyncMeta);
      } else {
        lastSyncedMetaRef.current = normalizeMrpSyncMeta(initialMrpSyncMeta);
        void refreshStockAndPoSilently(initialMrpSyncMeta);
      }
    }
  }, [initialMrpSyncMeta, refreshStockAndPoSilently]);

  useEffect(() => {
    let isCancelled = false;

    const missingMaterials = globalMaterialCodes.filter(
      (code) => !materialsCacheRef.current.has(code)
    );
    const missingArticles = globalArticleCodes.filter(
      (code) => !articlesCacheRef.current.has(code)
    );

    if (missingMaterials.length === 0 && missingArticles.length === 0) {
      return;
    }

    setIsMrpLoading(true);

    withSilentNetworkRetry(
      'getTargetedMRPData',
      () => getTargetedMRPData(missingMaterials, missingArticles),
      {
        rawMaterials: [],
        purchaseOrders: [],
        articles: [],
        globalSettings: null,
        materialWithdrawals: [],
        syncMeta: { ...DEFAULT_MRP_SYNC_META },
      },
      swrRetryConfig
    )
      .then(({ ok, data }) => {
        if (isCancelled) return;
        if (!ok) {
          // FASE 100-BIS: Segna il fallimento così i codici mancanti verranno ritentati al giro successivo
          mrpFetchFailedRef.current = true;
          return;
        }

        data.rawMaterials.forEach((m) => {
          if (m.code && hasFullStockHydration(m)) {
            materialsCacheRef.current.set(m.code.trim().toUpperCase(), m);
          }
        });

        // FASE 100-BIS: Deduplicazione PO per po.id
        upsertPurchaseOrdersIntoCache(poCacheRef.current, data.purchaseOrders);

        (data.materialWithdrawals || []).forEach((w) => {
          if (w && w.id && String(w.status || '').toLowerCase() !== 'cancelled') {
            withdrawalsCacheRef.current.set(w.id, w);
          }
        });

        data.articles.forEach((a) => {
          if (a.code) articlesCacheRef.current.set(a.code.trim().toUpperCase(), a);
        });

        if (data.globalSettings) {
          globalSettingsRef.current = data.globalSettings;
        }

        if (data.syncMeta && data.syncMeta.version > lastSyncedMetaRef.current.version) {
          lastSyncedMetaRef.current = normalizeMrpSyncMeta(data.syncMeta);
        }
        mrpFetchFailedRef.current = false;

        setMrpCacheVersion((v) => v + 1);
      })
      .finally(() => {
        if (!isCancelled) setIsMrpLoading(false);
      });

    return () => {
      isCancelled = true;
    };
  }, [globalMaterialCodes, globalArticleCodes, mrpFetchRetryNonce, swrRetryConfig]);

  // FASE 97-TER: Pre-indicizzazione O(1) in memoria di tutti i materialWithdrawals attivi per coppia (Commessa, Componente)
  const withdrawalIndex = useMemo(() => {
    const cachedWithdrawals = Array.from(withdrawalsCacheRef.current.values());
    const cachedMaterials = Array.from(materialsCacheRef.current.values());
    return buildJobComponentWithdrawalIndex(cachedWithdrawals, cachedMaterials);
  }, [mrpCacheVersion]);

  const mrpTimelines = useMemo(() => {
    if (activeGlobalJobs.length === 0) {
      return new Map<string, MRPTimelineEntry[]>();
    }

    const enrichedJobs: JobOrder[] = activeGlobalJobs.map((job) => {
      if ((!job.billOfMaterials || job.billOfMaterials.length === 0) && job.details) {
        const article = articlesCacheRef.current.get(job.details.trim().toUpperCase());
        if (article && article.billOfMaterials && article.billOfMaterials.length > 0) {
          return {
            ...job,
            billOfMaterials: article.billOfMaterials.map((ab) => ({
              ...ab,
              component: ab.component,
              quantity: ab.quantity,
              unit: ab.unit,
              status: 'pending',
              isFromTemplate: true,
            })),
          };
        }
      }
      return job;
    });

    const cachedMaterials = Array.from(materialsCacheRef.current.values());
    const allCachedPOs = Array.from(poCacheRef.current.values()).flat();
    const cachedArticles = Array.from(articlesCacheRef.current.values());

    return calculateMRPTimelines(
      enrichedJobs,
      cachedMaterials,
      allCachedPOs,
      [],
      cachedArticles,
      globalSettingsRef.current,
      activeSessions,
      withdrawalIndex
    );
  }, [activeGlobalJobs, mrpCacheVersion, activeSessions, withdrawalIndex]);

  // SSoT: Classificazione centralizzata universale allarmi MRP per Programmazione Commesse
  const classifiedMRPAlarms = useMemo(() => {
    const cachedMaterials = Array.from(materialsCacheRef.current.values());
    const allCachedPOs = Array.from(poCacheRef.current.values()).flat();

    return classifyGlobalMRPAlarms({
      mrpTimelines,
      allJobs: activeGlobalJobs,
      rawMaterials: cachedMaterials,
      purchaseOrders: allCachedPOs,
    });
  }, [mrpTimelines, activeGlobalJobs, mrpCacheVersion]);

  // Backward compatibility alias per criticalMaterialsTimeline (solo veri allarmi)
  const criticalMaterialsTimeline = useMemo(() => {
    const criticals = new Map<string, { entry: MRPTimelineEntry; job: JobOrder | undefined }[]>();
    classifiedMRPAlarms.alarmMaterials.forEach((item) => {
      criticals.set(item.matCode, item.entriesWithVisual.map(e => ({ entry: e.entry, job: e.job })));
    });
    return criticals;
  }, [classifiedMRPAlarms]);

  // Stato Semaforo Singola Commessa con Gestione Visiva Corretta "In Verifica" e Short-circuit per Completate
  const getJobMRPStatus = useCallback((job: JobOrder): JobMRPSummary => {
    // 0. SHORT-CIRCUIT A MONTE: Se la commessa è completata o spedita, bypassa completamente il calcolo MRP
    if (isJobFinished(job)) {
      const isShipped = normalizeJobStatus(job) === 'Spedito';
      return {
        state: 'COMPLETED',
        label: isShipped ? 'Spedito' : 'Completato',
        badgeClass: 'bg-slate-500/10 text-slate-500 dark:text-slate-400 border-slate-300 dark:border-slate-700/60 font-medium',
        dotClass: 'bg-slate-400 dark:bg-slate-500',
        details: [
          isShipped
            ? '⚪ Commessa Spedita: Nessun fabbisogno o impegno magazzino attivo.'
            : '⚪ Produzione Completata: Nessun fabbisogno o impegno magazzino attivo.'
        ],
      };
    }

    let bom = job.billOfMaterials || [];
    if (bom.length === 0 && job.details) {
      const art = articlesCacheRef.current.get(job.details.trim().toUpperCase());
      if (art && art.billOfMaterials) {
        bom = art.billOfMaterials.map((ab) => ({
          ...ab,
          component: ab.component,
          quantity: ab.quantity,
          unit: ab.unit,
          status: 'pending',
          isFromTemplate: true,
        }));
      }
    }

    if (bom.length === 0) {
      return {
        state: 'NO_BOM',
        label: 'No BOM',
        badgeClass: 'bg-muted/70 text-muted-foreground border-border',
        dotClass: 'bg-muted-foreground/50',
        details: ['Nessuna distinta base configurata per questo articolo.'],
      };
    }

    const extMaterials: string[] = (job.externalizedMaterials || []).map((m) => (m || '').toUpperCase().trim());
    const isExternalized = (code: string) => extMaterials.includes((code || '').toUpperCase().trim());

    // FASE 94 & FASE 97-TER: Precedenza assoluta allo stato della fase produttiva associata al componente
    // e agli scarichi diretti a magazzino (manuali/storici) registrati in materialWithdrawals.
    const withdrawnItems: typeof bom = [];
    const pendingItems: typeof bom = [];
    const externalizedItems: typeof bom = [];
    const phaseCompletedPhaseByCode = new Map<string, string>();
    const directWithdrawnByCode = new Set<string>();
    const remainingWithdrawnByCode = new Map<string, number>();

    bom.forEach((item) => {
      const compCode = (item.component || '').trim().toUpperCase();
      if (isExternalized(compCode)) {
        externalizedItems.push(item);
        return;
      }

      const rawMat = materialsCacheRef.current.get(compCode);
      const phaseCheck = isBOMItemPhaseCompleted(job, item, rawMat, phaseTemplates);
      const isSatisfied = item.status === 'withdrawn' || item.withdrawn === true || phaseCheck.completed;

      if (isSatisfied) {
        withdrawnItems.push(item);
        if (phaseCheck.completed && phaseCheck.phaseName) {
          phaseCompletedPhaseByCode.set(compCode, phaseCheck.phaseName);
        }
        return;
      }

      // FASE 97-TER: Controllo saturazione tramite scarichi storici / manuali a magazzino (lookup O(1))
      if (compCode) {
        if (!remainingWithdrawnByCode.has(compCode)) {
          remainingWithdrawnByCode.set(
            compCode,
            getJobComponentWithdrawnQty(job, compCode, withdrawalIndex)
          );
        }
        const remWithdrawn = remainingWithdrawnByCode.get(compCode) || 0;
        if (remWithdrawn > 0.0001) {
          const currentSettings = globalSettingsRef.current || globalSettings;
          const config = (currentSettings?.rawMaterialTypes || []).find((t) => t.id === rawMat?.type) || {
            defaultUnit: rawMat?.unitOfMeasure || item.unit || 'n',
          };
          const req = calculateBOMRequirement(job.qta, item, rawMat as any, config as any);
          const reqQty =
            item.fabbisognoTotale !== undefined && item.fabbisognoTotale !== null && Number(item.fabbisognoTotale) > 0
              ? Number(item.fabbisognoTotale)
              : req.totalInBaseUnits;

          if (reqQty > 0 && remWithdrawn >= reqQty - 0.001) {
            // Saturazione 100%: componente interamente coperto da scarico diretto a magazzino
            remainingWithdrawnByCode.set(compCode, Math.max(0, remWithdrawn - reqQty));
            directWithdrawnByCode.add(compCode);
            withdrawnItems.push(item);
            return;
          } else if (reqQty > 0) {
            // Saturazione parziale: la quota residua resta in pendingItems (già decurtata in calculateMRPTimelines)
            remainingWithdrawnByCode.set(compCode, 0);
          }
        }
      }

      pendingItems.push(item);
    });

    const formatWithdrawnDetail = (i: (typeof bom)[number]) => {
      const compCode = (i.component || '').trim().toUpperCase();
      const completedPhaseName = phaseCompletedPhaseByCode.get(compCode);
      if (completedPhaseName) {
        return `✅ ${i.component} - Prelevato (Fase "${completedPhaseName}" completata)`;
      }
      if (directWithdrawnByCode.has(compCode)) {
        return `✅ ${i.component} - Prelevato (tramite scarico diretto a magazzino)`;
      }
      return `✅ ${i.component} - Prelevato`;
    };

    // Tutti i componenti già prelevati, assolti da fase completata o esternalizzati in C.to Lavoro
    if (pendingItems.length === 0) {
      const isAllExternalized = externalizedItems.length > 0 && withdrawnItems.length === 0;
      return {
        state: 'GREEN',
        label: isAllExternalized ? 'C.to Lavoro' : 'Mat. Pronto',
        badgeClass: isAllExternalized
          ? 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30 font-semibold'
          : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 font-semibold',
        dotClass: isAllExternalized ? 'bg-purple-500' : 'bg-emerald-500',
        details: [
          ...withdrawnItems.map(formatWithdrawnDetail),
          ...externalizedItems.map((i) => `🚚 ${i.component} - Inviato a terzista (C.to Lavoro)`),
        ],
      };
    }

    // Raccogli entry MRP solo per i componenti effettivamente ancora pendenti
    const entries: { component: string; entry?: MRPTimelineEntry }[] = [];
    let hasMissingData = false;
    const pendingCodesSet = new Set<string>();

    pendingItems.forEach((item) => {
      const matCode = (item.component || '').trim().toUpperCase();
      pendingCodesSet.add(matCode);
      const timeline = mrpTimelines.get(matCode) || [];
      const entry = timeline.find((e) => e.jobId === job.id);
      if (entry) {
        entries.push({ component: matCode, entry });
      } else {
        hasMissingData = true;
      }
    });

    // FASE 67 & FASE 94: SHORT-CIRCUIT AVANZAMENTO PREPARAZIONE E SESSIONI ATTIVE
    // Controlla sessioni aperte SOLO per i componenti la cui fase non è ancora completata (pendingCodesSet).
    const derivedStatus = getDerivedJobStatus(job);
    const PREP_FINISHED_STATUSES = ['PRONTO_PROD', 'IN_PRODUZIONE', 'FINE_PRODUZIONE', 'QLTY_PACK', 'CHIUSO'];
    const isPrepFinished = PREP_FINISHED_STATUSES.includes(derivedStatus) ||
      ['PRONTO', 'PRONTO PROD', 'IN PROD', 'FINE PROD'].includes((job.status || '').toUpperCase().trim());

    if (isPrepFinished) {
      const hasJobActiveSession = activeSessions.some((s) => {
        if (s.status !== 'open') return false;
        const sessMatCode = (s.materialCode || '').trim().toUpperCase();
        if (sessMatCode && !pendingCodesSet.has(sessMatCode)) {
          return false;
        }
        const ids = s.linkedJobOrderIds || [];
        const pfs = s.linkedJobOrderPFs || [];
        return (
          ids.includes(job.id) ||
          (job.ordinePF && (ids.includes(job.ordinePF) || pfs.includes(job.ordinePF))) ||
          (job.numeroODLInterno && ids.includes(job.numeroODLInterno))
        );
      });

      if (hasJobActiveSession) {
        return {
          state: 'SESSION_OPEN',
          label: 'Sessione in Macchina',
          badgeClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30 font-semibold animate-pulse',
          dotClass: 'bg-blue-500 animate-ping',
          details: [
            '⏳ Materiale in lavorazione, in attesa di pesata finale.',
            ...withdrawnItems.map(formatWithdrawnDetail),
            ...pendingItems.map((i) => `🧵 ${i.component} - In lavorazione in sessione attiva`),
          ],
        };
      }

      return {
        state: 'READY',
        label: 'Mat. Pronto',
        badgeClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 font-semibold',
        dotClass: 'bg-emerald-500',
        details: [
          '✅ Preparazione completata / Materiale già prelevato.',
          ...withdrawnItems.map(formatWithdrawnDetail),
          ...pendingItems.map((i) => `⚡ ${i.component} - Assolto in preparazione`),
        ],
      };
    }

    // STATO "IN VERIFICA": Gestione visiva con loader pulsante se dati non ancora caricati
    if (entries.length === 0 && (hasMissingData || isMrpLoading)) {
      return {
        state: 'LOADING',
        label: 'In Verifica',
        badgeClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30 animate-pulse font-semibold',
        dotClass: 'bg-amber-500 animate-ping',
        details: ['Verifica disponibilità magazzino e ordini aperti in corso...'],
      };
    }

    // MAPPATURA RIGOROSA DEGLI STATI MRP (HIERARCHY):
    // 1. MANCANTE (Red): Stock Proiettato < 0 E nessun PO a copertura. Azione: comprare.
    // 2. RITARDO FORNITORE (Supplier Late): Coperto da PO con data < oggi scaduto non consegnato. Azione: sollecitare fornitore.
    // 3. DA ANTICIPARE (Expedite Needed): Coperto da PO futuro ma successivo a consegna commessa. Azione: anticipare fornitura o riprogrammare.
    // 4. ORDINATO / IN ARRIVO (Indigo): Coperto da PO in arrivo entro la data consegna.
    // 5. PRONTO (Green): Coperto da stock fisico o prelevato.
    let hasRed = false;
    let hasSupplierLate = false;
    let hasExpediteNeeded = false;
    let hasLate = false;
    let hasOrderedInTime = false;

    const details: string[] = [
      ...withdrawnItems.map(formatWithdrawnDetail),
      ...externalizedItems.map((i) => `🚚 ${i.component} - Inviato a terzista (C.to Lavoro)`),
      ...entries.map((e) => {
        if (!e.entry) return `📦 ${e.component}: Verifica disponibilità`;
        const matCode = (e.component || '').trim().toUpperCase();
        const pos = poCacheRef.current.get(matCode) || [];
        const hasAnyPO = pos.length > 0 || (e.entry.totalPO || 0) > 0;
        const isUncovered = e.entry.projectedBalance < -0.001;

        let statusText: string;
        if (e.entry.status === 'RED') {
          hasRed = true;
          statusText = '🔴 MANCANTE (Stock fisico e ordini fornitore insufficienti)';
        } else if (e.entry.status === 'SUPPLIER_LATE') {
          hasSupplierLate = true;
          statusText = '🔴 RITARDO FORNITORE (Ordine scaduto non ancora consegnato)';
        } else if (e.entry.status === 'EXPEDITE_NEEDED') {
          hasExpediteNeeded = true;
          statusText = '🟠 ARRIVO LUNGO / DA ANTICIPARE (Ordine in arrivo dopo la consegna commessa)';
        } else if (e.entry.status === 'LATE') {
          hasLate = true;
          statusText = '🟠 RITARDO MATERIALE (Fornitore in ritardo o consegna successiva)';
        } else if (e.entry.status === 'ORDERED' || e.entry.status === 'AMBER') {
          hasOrderedInTime = true;
          statusText = '💜 IN ARRIVO (Coperto da ordine fornitore in tempo)';
        } else if (e.entry.status === 'LOW_STOCK') {
          statusText = '⚠️ SOTTOSCORTA (Disponibile da stock, ma sotto scorta)';
        } else {
          statusText = '🟢 DISPONIBILE (Stock fisico)';
        }

        const dList = e.entry.details || [];
        const dDetail = dList.length > 0 ? ` (${dList.filter(d => !d.startsWith(' [DBG:') && !d.startsWith('Fabbisogno:')).join('; ')})` : '';
        const balDetail = ` [Saldo al bisogno: ${e.entry.projectedBalance.toFixed(2)}]`;
        return `📦 ${e.component}: ${statusText}${dDetail}${balDetail}`;
      }),
    ];

    if (hasRed) {
      return {
        state: 'RED',
        label: 'Mancante',
        badgeClass: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-500/20 font-bold',
        dotClass: 'bg-red-500',
        details,
      };
    }

    if (hasSupplierLate) {
      return {
        state: 'SUPPLIER_LATE',
        label: 'RITARDO FORN.',
        badgeClass: 'bg-red-600/15 text-red-600 dark:text-red-400 border-red-600/30 font-bold',
        dotClass: 'bg-red-600 animate-pulse',
        details,
      };
    }

    if (hasExpediteNeeded) {
      return {
        state: 'EXPEDITE_NEEDED',
        label: 'DA ANTICIPARE',
        badgeClass: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30 font-bold',
        dotClass: 'bg-amber-500',
        details,
      };
    }

    if (hasLate) {
      return {
        state: 'LATE',
        label: 'In Ritardo',
        badgeClass: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20 font-semibold',
        dotClass: 'bg-amber-500',
        details,
      };
    }

    if (hasOrderedInTime) {
      return {
        state: 'ORDERED',
        label: 'In Arrivo',
        badgeClass: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20 font-semibold',
        dotClass: 'bg-indigo-500',
        details,
      };
    }

    return {
      state: 'GREEN',
      label: 'Mat. Pronto',
      badgeClass: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20 font-semibold',
      dotClass: 'bg-emerald-500',
      details,
    };
  }, [mrpTimelines, isMrpLoading, activeSessions, phaseTemplates, withdrawalIndex, globalSettings]);

  // =========================================================================
  // FASE 155-B: CODE OPERATIVE PRODUZIONE, SPACCATO FASI & SPECCHIETTI DINAMICI
  // =========================================================================
  const productionAnalytics = useMemo(() => {
    if (selectedDept === 'MAG') {
      return null;
    }

    const phaseTypes = globalSettings?.phaseTypes;
    const breakdownMap = new Map<string, ProductionPhaseBreakdownResult>();
    const ownerStatusMap = new Map<string, JobCurrentOwnerStatus>();
    const allBreakdowns: ProductionPhaseBreakdownResult[] = [];
    const openBreakdowns: ProductionPhaseBreakdownResult[] = [];

    for (const job of sortedAndFilteredJobs) {
      const breakdown = computeProductionPhaseBreakdown(job, getArticleForJob(job), phaseTypes);
      const ownerStatus = resolveJobCurrentOwnerStatus({
        job,
        mrpSummary: getJobMRPStatus(job),
        departments,
        phaseTypes,
        todayRefDate,
      });
      breakdownMap.set(job.id, breakdown);
      ownerStatusMap.set(job.id, ownerStatus);
      allBreakdowns.push(breakdown);
      if (ownerStatus.code !== 'CLOSED_OR_SHIPPED') {
        openBreakdowns.push(breakdown);
      }
    }

    const queueBuckets = computeProductionQueueBuckets(
      sortedAndFilteredJobs,
      ownerStatusMap,
      breakdownMap
    );
    const deptTimeQuality = summarizeDepartmentTimeQuality(allBreakdowns);
    const openPhaseLoads = aggregateOpenHoursByProductionPhase(openBreakdowns);

    return {
      breakdownMap,
      ownerStatusMap,
      queueBuckets,
      deptTimeQuality,
      openPhaseLoads,
    };
  }, [
    selectedDept,
    sortedAndFilteredJobs,
    getArticleForJob,
    getJobMRPStatus,
    departments,
    globalSettings?.phaseTypes,
    todayRefDate,
  ]);

  const deptTimeQuality = productionAnalytics?.deptTimeQuality ?? null;

  const displayedJobs = useMemo(() => {
    if (selectedDept === 'MAG' || !productionAnalytics) {
      return sortedAndFilteredJobs;
    }
    if (productionQueueFilter === 'ALL' && !selectedPhaseFilterKey) {
      return sortedAndFilteredJobs;
    }
    return sortedAndFilteredJobs.filter((job) => {
      if (!matchesProductionQueueFilter(job.id, productionQueueFilter, productionAnalytics.queueBuckets)) {
        return false;
      }
      if (
        selectedPhaseFilterKey &&
        !breakdownHasOpenProductionPhase(
          productionAnalytics.breakdownMap.get(job.id),
          selectedPhaseFilterKey
        )
      ) {
        return false;
      }
      return true;
    });
  }, [
    selectedDept,
    productionAnalytics,
    sortedAndFilteredJobs,
    productionQueueFilter,
    selectedPhaseFilterKey,
  ]);

  // FASE 102 & FASE 140: Specchietto Selezione deduplicata nell'ordine esatto di tabella + conteggio fuori filtro
  const bulkPrintSelectionSummary = useMemo(
    () =>
      resolveBulkPrintSelection({
        selectedJobIds,
        visibleSortedJobs: displayedJobs,
        allJobs: jobs,
      }),
    [selectedJobIds, displayedJobs, jobs]
  );

  const selectedJobsList = bulkPrintSelectionSummary.orderedSelectedJobs;

  const dynamicViewSummary = useMemo(() => {
    return computeDynamicViewSummary({
      visibleJobs: displayedJobs,
      selectedJobs: selectedJobsList,
      getJobHours: resolveJobHours,
    });
  }, [displayedJobs, selectedJobsList, resolveJobHours]);

  // FASE 102-BIS: Pezzi totali selezionati + Incidenza % dinamica sulle ore disponibili della settimana
  const selectedTotalPieces = useMemo(() => {
    return selectedJobsList.reduce((acc, j) => acc + (Number(j.qta) || 0), 0);
  }, [selectedJobsList]);

  const dynamicIncidence = useMemo(() => {
    const avail = primaryCapacity.availableHours;
    if (primaryCapacity.showAllWeeks || primaryCapacity.isCapacityUnconfigured || avail === null) {
      return {
        percent: null as number | null,
        mode: 'none' as 'selection' | 'filter' | 'none',
        hours: 0,
        isOver: false,
      };
    }

    if (dynamicViewSummary.selectedCount > 0) {
      const h = dynamicViewSummary.selectedTotalHours;
      if (avail <= 0) {
        return { percent: h > 0 ? null : 0, mode: 'selection' as const, hours: h, isOver: h > 0 };
      }
      return {
        percent: Math.round((h / avail) * 100),
        mode: 'selection' as const,
        hours: h,
        isOver: h > avail,
      };
    }

    if (hasActiveUiFilter) {
      const h = dynamicViewSummary.visibleOpenHours;
      if (avail <= 0) {
        return { percent: h > 0 ? null : 0, mode: 'filter' as const, hours: h, isOver: h > 0 };
      }
      return {
        percent: Math.round((h / avail) * 100),
        mode: 'filter' as const,
        hours: h,
        isOver: h > avail,
      };
    }

    return { percent: null as number | null, mode: 'none' as const, hours: 0, isOver: false };
  }, [
    primaryCapacity.showAllWeeks,
    primaryCapacity.isCapacityUnconfigured,
    primaryCapacity.availableHours,
    dynamicViewSummary,
    hasActiveUiFilter,
  ]);

  // =========================================================================
  // 1. INLINE EDITING: DATA CONSEGNA (GG/MM/AAAA) - SALVATAGGIO DIFFERITO (FASE 85 OPTIMISTIC MUTATE)
  // =========================================================================
  const handleSaveDeliveryDate = useCallback(async (job: JobOrder, isoFormatted: string, parsedDate?: Date) => {
    const prevJob = { ...job };

    if (!isoFormatted) {
      // Data azzerata (Optimistic Update)
      const emptyPatch: Partial<JobOrder> = {
        dataConsegnaFinale: '',
        assignedDate: undefined,
        isManualWeekOverride: false,
        isoWeek: null,
        weekYear: null,
        targetWeek: null,
      };
      mutateJobs(
        (currentJobs) => currentJobs.map((j) => (j.id === job.id ? { ...j, ...emptyPatch } : j)),
        { revalidate: false, patchedJobId: job.id, patch: emptyPatch }
      );
      try {
        const res = await updateJobDeliveryDate(job.id, '');
        if (res.success) {
          const confirmedEmptyPatch = { ...emptyPatch, ...(res.updatedFields || {}) };
          mutateJobs(
            (currentJobs) =>
              currentJobs.map((j) =>
                j.id === job.id ? { ...j, ...confirmedEmptyPatch } : j
              ),
            {
              revalidate: false,
              patchedJobId: job.id,
              patch: confirmedEmptyPatch,
              prevJob,
              serverUpdatedAt: res.updatedFields?.updatedAt,
            }
          );
          acknowledgeLocalMutation('jobsBom', 'local:updateJobDeliveryDate');
          toast({
            title: "Data Consegna Rimossa",
            description: `Commessa ${job.ordinePF}: data di consegna azzerata.`,
          });
        } else {
          mutateJobs(
            (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
            { revalidate: false, clearPatchId: job.id }
          );
          toast({
            variant: "destructive",
            title: "Errore Data",
            description: res.message || "Impossibile rimuovere la data.",
          });
        }
      } catch (e: any) {
        mutateJobs(
          (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
          { revalidate: false, clearPatchId: job.id }
        );
        toast({
          variant: "destructive",
          title: "Errore Data",
          description: e?.message || "Impossibile rimuovere la data.",
        });
      }
      return;
    }

    const parsed = parsedDate || parseRobustDate(isoFormatted);
    if (!parsed || isNaN(parsed.getTime())) return;

    const newWeek = getISOWeek(parsed);
    const newYear = getISOWeekYear(parsed);
    const newTargetWeek = `${newYear}-W${String(newWeek).padStart(2, '0')}`;

    const optimisticPatch: Partial<JobOrder> = {
      dataConsegnaFinale: isoFormatted,
      assignedDate: undefined,
      isManualWeekOverride: false,
      isoWeek: newWeek,
      weekYear: newYear,
      targetWeek: newTargetWeek,
    };

    // 1. Aggiornamento Ottimistico immediato (revalidate: false)
    mutateJobs(
      (currentJobs) =>
        currentJobs.map((j) => (j.id === job.id ? { ...j, ...optimisticPatch } : j)),
      { revalidate: false, patchedJobId: job.id, patch: optimisticPatch, prevJob }
    );

    try {
      const res = await updateJobDeliveryDate(job.id, isoFormatted);
      if (res.success) {
        const confirmedPatch: Partial<JobOrder> = {
          ...optimisticPatch,
          ...(res.updatedFields || {}),
          dataConsegnaFinale: isoFormatted,
        };
        mutateJobs(
          (currentJobs) =>
            currentJobs.map((j) => (j.id === job.id ? { ...j, ...confirmedPatch } : j)),
          {
            revalidate: false,
            patchedJobId: job.id,
            patch: confirmedPatch,
            prevJob,
            serverUpdatedAt: res.updatedFields?.updatedAt,
          }
        );
        acknowledgeLocalMutation('jobsBom', 'local:updateJobDeliveryDate');
        toast({
          title: "Data Consegna Salvata",
          description: `Commessa ${job.ordinePF}: consegna aggiornata al ${format(parsed, 'dd/MM/yyyy')}.`,
        });
      } else {
        mutateJobs(
          (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
          { revalidate: false, clearPatchId: job.id }
        );
        toast({
          variant: "destructive",
          title: "Errore Data",
          description: res.message || "Impossibile salvare la nuova data.",
        });
      }
    } catch (e: any) {
      mutateJobs(
        (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
        { revalidate: false, clearPatchId: job.id }
      );
      toast({
        variant: "destructive",
        title: "Errore Data",
        description: e?.message || "Impossibile salvare la nuova data.",
      });
    }
  }, [toast, mutateJobs]);

  // FASE 126: Aggiornamento inline Data Fine Preparazione (solo MAG Preparazione — non sposta i secchielli CP/CG/BF)
  const handleSavePrepDate = useCallback(async (job: JobOrder, isoFormatted: string, parsedDate?: Date) => {
    const prevJob = { ...job };
    const prepPatch: Partial<JobOrder> = {
      dataFinePreparazione: isoFormatted,
    };

    mutateJobs(
      (currentJobs) =>
        currentJobs.map((j) => (j.id === job.id ? { ...j, ...prepPatch } : j)),
      { revalidate: false, patchedJobId: job.id, patch: prepPatch, prevJob }
    );

    try {
      const res = await syncJobOrderDates(job.id, isoFormatted, 'prep', user?.uid);
      if (res.success) {
        acknowledgeLocalMutation('jobsBom', 'local:syncJobPrepDate');
        toast({
          title: isoFormatted ? "Data Preparazione Salvata" : "Data Preparazione Rimossa",
          description: isoFormatted && parsedDate
            ? `Commessa ${job.ordinePF}: fine preparazione al ${format(parsedDate, 'dd/MM/yyyy')}.`
            : `Commessa ${job.ordinePF}: data fine preparazione azzerata.`,
        });
      } else {
        mutateJobs(
          (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
          { revalidate: false, clearPatchId: job.id }
        );
        toast({
          variant: "destructive",
          title: "Errore Data Preparazione",
          description: res.message || "Impossibile salvare la data fine preparazione.",
        });
      }
    } catch (e: any) {
      mutateJobs(
        (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
        { revalidate: false, clearPatchId: job.id }
      );
      toast({
        variant: "destructive",
        title: "Errore Data Preparazione",
        description: e?.message || "Impossibile salvare la data fine preparazione.",
      });
    }
  }, [toast, mutateJobs, acknowledgeLocalMutation, user?.uid]);

  // Aggiornamento N° ODL (on blur / Enter differito con validazione unicità anti-doppione e Optimistic Mutate FASE 85)
  const handleSaveOdl = useCallback(async (job: JobOrder, draftVal: string): Promise<boolean> => {
    const currentClean = getJobCleanOdl(job);
    const cleanDraft = getCleanOdlValue(draftVal);
    if (cleanDraft === currentClean) return true;

    // Se l'utente imposta un valore ODL, convalida l'unicità
    if (cleanDraft) {
      // 1. Controllo rapido in memoria locale sulle commesse caricate dello stesso annoCompetenza
      const localConflict = jobs.find(
        (j) =>
          j.id !== job.id &&
          isSameJobAnnoCompetenza(j, job) &&
          getJobCleanOdl(j).toLowerCase() === cleanDraft.toLowerCase()
      );
      if (localConflict) {
        toast({
          variant: "destructive",
          title: "Errore N° ODL",
          description: `Errore: Il numero ODL '${cleanDraft}' è già assegnato a un'altra commessa (${localConflict.ordinePF || localConflict.id}).`,
        });
        return false;
      }

      // 2. Controllo Firestore globale escludendo la commessa corrente
      try {
        const checkRes = await checkUniqueODL(cleanDraft, job.id);
        if (!checkRes.isUnique) {
          toast({
            variant: "destructive",
            title: "Errore N° ODL",
            description: checkRes.message || `Errore: Il numero ODL '${cleanDraft}' è già assegnato a un'altra commessa.`,
          });
          return false;
        }
      } catch (err: any) {
        toast({
          variant: "destructive",
          title: "Errore Verifica N° ODL",
          description: err?.message || "Impossibile verificare l'univocità del N° ODL.",
        });
        return false;
      }
    }

    const odlPatch: Partial<JobOrder> = {
      numeroODLInterno: cleanDraft || null,
      numeroODL: cleanDraft || null,
    };

    // 1. Optimistic Update immediato (revalidate: false)
    mutateJobs(
      (currentJobs) =>
        currentJobs.map((j) => (j.id === job.id ? { ...j, ...odlPatch } : j)),
      { revalidate: false, patchedJobId: job.id, patch: odlPatch, prevJob: job }
    );

    try {
      const res = await updateJobOdlNumber(job.id, cleanDraft);
      if (res.success) {
        if (res.nextOdl) {
          setNextOdlPreview(res.nextOdl);
        }
        const serverUpdatedAt = (res as any).updatedAt;
        const confirmedOdlPatch: Partial<JobOrder> = {
          ...odlPatch,
          ...(serverUpdatedAt ? { updatedAt: serverUpdatedAt } : {}),
        };
        mutateJobs(
          (currentJobs) =>
            currentJobs.map((j) => (j.id === job.id ? { ...j, ...confirmedOdlPatch } : j)),
          {
            revalidate: false,
            patchedJobId: job.id,
            patch: confirmedOdlPatch,
            prevJob: job,
            serverUpdatedAt,
          }
        );
        acknowledgeLocalMutation('jobsBom', 'local:updateJobOdlNumber');
        toast({
          title: "N° ODL Aggiornato",
          description: cleanDraft
            ? `Commessa ${job.ordinePF}: impostato ODL "${cleanDraft}".`
            : `Commessa ${job.ordinePF}: ODL rimosso.`,
        });
        return true;
      } else {
        // Ripristino ottimistico in caso di rifiuto server
        mutateJobs(
          (currentJobs) =>
            currentJobs.map((j) =>
              j.id === job.id
                ? { ...j, numeroODLInterno: currentClean || null, numeroODL: currentClean || null }
                : j
            ),
          { revalidate: false, clearPatchId: job.id }
        );
        toast({
          variant: "destructive",
          title: "Errore N° ODL",
          description: res.message || "Impossibile salvare il N° ODL.",
        });
        return false;
      }
    } catch (e: any) {
      mutateJobs(
        (currentJobs) =>
          currentJobs.map((j) =>
            j.id === job.id
              ? { ...j, numeroODLInterno: currentClean || null, numeroODL: currentClean || null }
              : j
          ),
        { revalidate: false, clearPatchId: job.id }
      );
      toast({
        variant: "destructive",
        title: "Errore N° ODL",
        description: e?.message || "Impossibile salvare il N° ODL.",
      });
      return false;
    }
  }, [jobs, toast, mutateJobs]);

  // Modifica Stato Commessa (4 stati SSoT rigorosi + Optimistic Mutate FASE 85)
  const handleStatusChange = useCallback(async (job: JobOrder, newStatus: JobStatusOption, isConfirmed?: boolean) => {
    // FASE 16: Guardrail Data Consegna Obbligatoria
    if ((!job.dataConsegnaFinale || !job.dataConsegnaFinale.trim()) && newStatus !== 'Pianificata') {
      toast({
        variant: "destructive",
        title: "Data di Consegna Mancante",
        description: "Inserire Data di Consegna per avviare o modificare lo stato.",
      });
      return;
    }

    const prevJob = { ...job };
    const currentStatus = normalizeJobStatus(job);
    if (currentStatus === newStatus) return;

    // FASE 19: Alert di conferma al rollback (se non già confermato tramite tasto Undo)
    if (newStatus === 'Pianificata' && !isConfirmed && (currentStatus === 'In Produzione' || currentStatus === 'Completato Prod.' || currentStatus === 'Spedito')) {
      const confirmReset = window.confirm(
        `Vuoi davvero annullare l'avvio e riportare la commessa ${job.ordinePF || job.id} in 'Pianificata'?\n\nLe fasi torneranno in attesa e i timer di produzione verranno azzerati.`
      );
      if (!confirmReset) return;
    }

    let optimisticStatusPatch: Partial<JobOrder> = {};
    if (newStatus === 'Pianificata') {
      const rollbackSchedule = computeRollbackSchedulePatch(job);
      optimisticStatusPatch = {
        status: 'IN_PIANIFICAZIONE',
        forcedCompletion: false,
        packingListId: undefined,
        overallStartTime: undefined as any,
        overallEndTime: undefined as any,
        odlCreationDate: undefined as any,
        isProblemReported: false,
        ...(rollbackSchedule.restoredOriginal ? toClientJobSchedulePatch(rollbackSchedule.patch) : {}),
        phases: (job.phases || []).map((p) => ({
          ...p,
          status: 'pending' as const,
          workPeriods: [],
          materialConsumptions: [],
          qualityResult: null,
          materialReady: p.isIndependent || p.type === 'preparation',
        })),
      };
    } else if (newStatus === 'In Produzione') {
      if (currentStatus === 'Completato Prod.' || currentStatus === 'Spedito') {
        const { updatedPhases } = rollbackLastCompletedPhase(job.phases || []);
        const rollbackSchedule = computeRollbackSchedulePatch(job);
        optimisticStatusPatch = {
          status: 'IN_PRODUZIONE',
          phases: updatedPhases,
          forcedCompletion: false,
          overallEndTime: undefined as any,
          packingListId: undefined,
          ...(rollbackSchedule.restoredOriginal ? toClientJobSchedulePatch(rollbackSchedule.patch) : {}),
        };
      } else {
        optimisticStatusPatch = {
          status: 'DA_INIZIARE',
          forcedCompletion: false,
          overallEndTime: undefined as any,
          packingListId: undefined,
        };
      }
    } else if (newStatus === 'Completato Prod.') {
      const earlyPreview = computeEarlyCompletionSchedulePatch(job, 'Completato Prod.');
      optimisticStatusPatch = {
        status: 'completed',
        forcedCompletion: true,
        overallEndTime: new Date().toISOString() as any,
        ...(earlyPreview.movedEarly ? toClientJobSchedulePatch(earlyPreview.patch) : {}),
        phases: (job.phases || []).map((p) => ({
          ...p,
          status: 'completed' as const,
          forced: true,
        })),
      };
    } else if (newStatus === 'Spedito') {
      const earlyPreview = computeEarlyCompletionSchedulePatch(job, 'Spedito');
      optimisticStatusPatch = {
        status: 'SPEDITA',
        forcedCompletion: true,
        overallEndTime: new Date().toISOString() as any,
        ...(earlyPreview.movedEarly ? toClientJobSchedulePatch(earlyPreview.patch) : {}),
        phases: (job.phases || []).map((p) => ({
          ...p,
          status: 'completed' as const,
          forced: true,
        })),
      };
    }

    // 1. Aggiornamento ottimistico immediato (revalidate: false)
    mutateJobs(
      (currentJobs) =>
        currentJobs.map((j) => (j.id === job.id ? { ...j, ...optimisticStatusPatch } : j)),
      { revalidate: false, patchedJobId: job.id, patch: optimisticStatusPatch }
    );

    try {
      const res = await updateJobExecutionStatus(job.id, newStatus);
      if (!res.success) {
        mutateJobs(
          (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
          { revalidate: false, clearPatchId: job.id }
        );
        toast({
          variant: "destructive",
          title: "Operazione Non Riuscita",
          description: res.message,
        });
        return;
      }

      if (res.nextOdl) {
        setNextOdlPreview(res.nextOdl);
      }

      const confirmedStatusPatch: Partial<JobOrder> = {
        ...optimisticStatusPatch,
        ...(res.updatedStatus ? { status: res.updatedStatus as any } : {}),
        ...(res.updatedPhases ? { phases: res.updatedPhases } : {}),
        ...(res.odlNumber ? { numeroODL: res.odlNumber, numeroODLInterno: res.odlNumber } : {}),
        ...(res.schedulePatch ? toClientJobSchedulePatch(res.schedulePatch) : {}),
        ...(res.updatedAt ? { updatedAt: res.updatedAt as any } : {}),
      };

      // 2. Iniezione diretta in cache del risultato confermato senza revalidate/router.refresh conflittuale
      mutateJobs(
        (currentJobs) =>
          currentJobs.map((j) => (j.id === job.id ? { ...j, ...confirmedStatusPatch } : j)),
        {
          revalidate: false,
          patchedJobId: job.id,
          patch: confirmedStatusPatch,
          prevJob,
          serverUpdatedAt: res.updatedAt,
        }
      );
      acknowledgeLocalMutation('jobsBom', 'local:updateJobExecutionStatus');

      if (res.movedEarly && res.earlyTargetDateDisplay && res.earlyTargetWeekLabel) {
        toast({
          title: newStatus === 'Spedito' ? "Commessa Spedita in Anticipo" : "Commessa Completata in Anticipo",
          description: `Anticipo rilevato: data consegna aggiornata al ${res.earlyTargetDateDisplay} e commessa spostata in ${res.earlyTargetWeekLabel}.`,
        });
      } else {
        toast({
          title: newStatus === 'Pianificata' ? "Commessa Ripristinata" : "Stato Commessa Modificato",
          description: res.message,
        });
      }
    } catch (e: any) {
      mutateJobs(
        (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
        { revalidate: false, clearPatchId: job.id }
      );
      toast({
        variant: "destructive",
        title: "Errore Aggiornamento Stato",
        description: e?.message || "Impossibile aggiornare lo stato.",
      });
    }
  }, [toast, mutateJobs]);

  // FASE 19: Handler dedicato per Rollback rapido da pulsante Undo/RotateCcw
  const handleRollbackJob = useCallback(async (job: JobOrder) => {
    const confirmReset = window.confirm(
      `Vuoi davvero annullare l'avvio e riportare la commessa ${job.ordinePF || job.id} in 'Pianificata'?\n\nLe fasi torneranno in attesa e i timer di produzione verranno azzerati.`
    );
    if (!confirmReset) return;
    await handleStatusChange(job, 'Pianificata', true);
  }, [handleStatusChange]);

  // FASE 28: Handler dedicato per eliminazione singola commessa (solo stato Pianificata)
  const handleDeleteJob = useCallback(async (job: JobOrder) => {
    const status = normalizeJobStatus(job);
    if (status !== 'Pianificata') {
      toast({
        variant: "destructive",
        title: "Azione non consentita",
        description: "Solo le commesse in stato 'Pianificata' possono essere eliminate. Esegui prima il rollback.",
      });
      return;
    }

    const confirmDelete = window.confirm(
      `Sei sicuro di voler eliminare la commessa ${job.ordinePF ? `"${job.ordinePF}"` : ''}? L'azione è irreversibile.`
    );
    if (!confirmDelete) return;

    // Optimistic UI: rimuovi subito la commessa e registra tombstone anti-rientro
    const previousJobs = [...jobsRef.current];
    mutateJobs(
      (prev) => prev.filter((j) => j.id !== job.id),
      { revalidate: false, patchedJobId: job.id, patch: {}, prevJob: job, deleted: true }
    );
    setSelectedJobIds((prev) => prev.filter((id) => id !== job.id));

    try {
      const res = await deleteJobOrder(job.id);
      if (!res.success) {
        pendingMutationsRef.current.delete(job.id);
        setJobs(previousJobs);
        toast({
          variant: "destructive",
          title: "Errore durante l'eliminazione",
          description: res.message || "Impossibile eliminare la commessa su Firestore.",
        });
      } else {
        acknowledgeLocalMutation('jobsBom', 'local:deleteJobOrder');
        toast({
          title: "Commessa eliminata",
          description: `La commessa ${job.ordinePF || ''} è stata eliminata definitivamente.`,
        });
      }
    } catch (error: any) {
      pendingMutationsRef.current.delete(job.id);
      setJobs(previousJobs);
      console.error("Errore handleDeleteJob:", error);
      toast({
        variant: "destructive",
        title: "Errore imprevisto",
        description: error?.message || "Si è verificato un errore durante l'eliminazione.",
      });
    }
  }, [jobs, toast]);

  // 4. Workflow Avvio Produzione: richiama createODL transazionale (con guard doppio-click & auto-guarigione FASE 135)
  const executeStartProduction = useCallback(async (job: JobOrder, chosenOdl?: string): Promise<{ ok: boolean; error?: string }> => {
    if (startingJobIdsRef.current.has(job.id)) {
      return { ok: false, error: "Avvio già in corso per questa commessa." };
    }

    startingJobIdsRef.current.add(job.id);
    setStartingJobIds(Array.from(startingJobIdsRef.current));
    const prevJob = jobsRef.current.find((j) => j.id === job.id) || job;

    try {
      const res = await startJobProduction(job.id, chosenOdl);
      if (!res.success) {
        const errText = res.error || res.message || "Impossibile avviare la commessa.";
        const canAutoHeal = Boolean(res.alreadyStarted || isAlreadyInProductionErrorMessage(errText));

        if (canAutoHeal) {
          if (res.nextOdl) {
            setNextOdlPreview(res.nextOdl);
          }
          const finalOdl =
            res.job?.numeroODL ||
            res.job?.numeroODLInterno ||
            chosenOdl ||
            prevJob.numeroODL ||
            prevJob.numeroODLInterno;
          const serverUpdatedAt = res.job?.updatedAt || new Date().toISOString();
          const healPatch: Partial<JobOrder> = {
            status: (res.job?.status as any) || 'DA_INIZIARE',
            numeroODL: finalOdl,
            numeroODLInterno: finalOdl,
            odlCreationDate: res.job?.odlCreationDate || prevJob.odlCreationDate || new Date().toISOString(),
            ...(res.job?.odlCounter !== undefined ? { odlCounter: res.job.odlCounter } : {}),
            ...(Array.isArray(res.job?.phases) && res.job.phases.length > 0 ? { phases: res.job.phases } : {}),
            updatedAt: serverUpdatedAt as any,
          };

          mutateJobs(
            (currentJobs) =>
              currentJobs.map((j) => (j.id === job.id ? { ...j, ...healPatch } : j)),
            {
              revalidate: false,
              patchedJobId: job.id,
              patch: healPatch,
              prevJob,
              serverUpdatedAt: res.job?.updatedAt || serverUpdatedAt,
            }
          );
          acknowledgeLocalMutation('jobsBom', 'local:startJobProduction:autoHeal');
          toast({
            title: "Commessa Già Avviata in Produzione",
            description: `${job.ordinePF || job.id} era già in produzione: stato riallineato con il database.`,
          });
          return { ok: true };
        }

        toast({
          variant: "destructive",
          title: "Impossibile Avviare Commessa",
          description: errText,
        });
        return { ok: false, error: errText };
      }

      if (res.nextOdl) {
        setNextOdlPreview(res.nextOdl);
      } else {
        getNextOdlNumber()
          .then((freshOdl) => {
            if (freshOdl) setNextOdlPreview(freshOdl);
          })
          .catch(() => {});
      }

      toast({
        title: "Commessa Avviata in Produzione",
        description: res.message,
      });

      const finalOdl = res.job?.numeroODL || res.job?.numeroODLInterno || chosenOdl || job.numeroODL || job.numeroODLInterno;
      const serverUpdatedAt = res.job?.updatedAt || new Date().toISOString();
      const startPatch: Partial<JobOrder> = {
        status: (res.job?.status as any) || 'DA_INIZIARE',
        numeroODL: finalOdl,
        numeroODLInterno: finalOdl,
        odlCreationDate: res.job?.odlCreationDate || new Date().toISOString(),
        ...(res.job?.odlCounter !== undefined ? { odlCounter: res.job.odlCounter } : {}),
        ...(Array.isArray(res.job?.phases) && res.job.phases.length > 0 ? { phases: res.job.phases } : {}),
        updatedAt: serverUpdatedAt as any,
      };

      mutateJobs(
        (currentJobs) =>
          currentJobs.map((j) => (j.id === job.id ? { ...j, ...startPatch } : j)),
        {
          revalidate: false,
          patchedJobId: job.id,
          patch: startPatch,
          prevJob,
          serverUpdatedAt: res.job?.updatedAt || serverUpdatedAt,
        }
      );
      acknowledgeLocalMutation('jobsBom', 'local:startJobProduction');
      return { ok: true };
    } catch (e: any) {
      const errText = e?.message || "Errore sconosciuto";
      toast({
        variant: "destructive",
        title: "Errore durante l'avvio",
        description: errText,
      });
      return { ok: false, error: errText };
    } finally {
      startingJobIdsRef.current.delete(job.id);
      setStartingJobIds(Array.from(startingJobIdsRef.current));
    }
  }, [toast, mutateJobs, acknowledgeLocalMutation]);

  const handleStartProduction = useCallback(async (job: JobOrder) => {
    const artKey = ((job as any).articolo || job.details || '').trim().toUpperCase();
    const relatedArticle = artKey ? articleMap.get(artKey) : undefined;
    const eligibility = evaluateJobStartEligibility(job, {
      hasArticleWorkCycle: Boolean(relatedArticle?.workCycleId && relatedArticle.workCycleId.trim()),
    });

    if (!eligibility.eligible) {
      if (eligibility.skipCategory === 'no_date') {
        toast({
          variant: "destructive",
          title: "Data di Consegna Mancante",
          description: "Inserire Data di Consegna per avviare.",
        });
      } else if (eligibility.skipCategory === 'no_cycle') {
        toast({
          variant: "destructive",
          title: "Ciclo di Lavorazione Mancante",
          description: "Nessun ciclo di lavorazione presente.",
        });
      } else {
        toast({
          variant: "destructive",
          title: "Impossibile Avviare Commessa",
          description: `La commessa ${job.ordinePF || job.id} non può essere avviata (${eligibility.reason}).`,
        });
      }
      return;
    }

    // FASE 84 & FASE 98-BIS: Usa lo stesso identico helper della colonna N° ODL in tabella.
    // Se l'ODL è già assegnato (es. 2309-26), avvia mantenendo l'ODL esistente senza incrementare il numeratore;
    // solo se è vuoto/N/D apre ConfirmOdlDialog con la proposta dal numeratore.
    const existingOdl = getJobCleanOdl(job);
    if (existingOdl) {
      await executeStartProduction(job, existingOdl);
    } else {
      setJobToConfirmOdl(job);
      setIsConfirmOdlModalOpen(true);
    }
  }, [articleMap, toast, executeStartProduction]);

  // =========================================================================
  // FASE 16: GESTIONE SELEZIONE MULTIPLA E AZIONI MASSIVE (BULK ACTIONS)
  // =========================================================================
  const allVisibleIds = useMemo(() => {
    return displayedJobs.map((j) => j.id);
  }, [displayedJobs]);

  const isAllSelected = useMemo(() => {
    return allVisibleIds.length > 0 && allVisibleIds.every((id) => selectedJobIds.includes(id));
  }, [allVisibleIds, selectedJobIds]);

  const isSomeSelected = useMemo(() => {
    return allVisibleIds.some((id) => selectedJobIds.includes(id)) && !isAllSelected;
  }, [allVisibleIds, selectedJobIds, isAllSelected]);

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedJobIds((prev) => Array.from(new Set([...prev, ...allVisibleIds])));
    } else {
      setSelectedJobIds((prev) => prev.filter((id) => !allVisibleIds.includes(id)));
    }
  };

  const handleToggleSelect = useCallback((jobId: string, checked: boolean) => {
    setSelectedJobIds((prev) => toggleSelectedJobId(prev, jobId, checked));
  }, []);

  // FASE 88: Bulk Pre-fetcher Parallelo e Costruzione Dizionari O(1) in memoria per Stampa ODL
  // Elimina completamente le query N+1 / waterfall nel ciclo di stampa massiva
  const prepareBulkJobsForPrint = useCallback(async (targetJobs: JobOrder[]) => {
    const jobIds = targetJobs.map((j) => j.id).filter(Boolean);

    // 1. Estrai array unico di tutti gli articleCode dalle commesse selezionate
    const allArticleCodesSet = new Set<string>();
    const allMaterialCodesSet = new Set<string>();

    targetJobs.forEach((j) => {
      const artCode = ((j as any).articolo || j.details || (j as any).articleCode || '').trim().toUpperCase();
      if (artCode) {
        allArticleCodesSet.add(artCode);
        const cachedArt = articleMap.get(artCode) || articlesCacheRef.current.get(artCode);
        if (cachedArt?.billOfMaterials) {
          cachedArt.billOfMaterials.forEach((b) => {
            if (b?.component) allMaterialCodesSet.add(b.component.trim().toUpperCase());
          });
        }
      }
      (j.billOfMaterials || []).forEach((b) => {
        if (b?.component) allMaterialCodesSet.add(b.component.trim().toUpperCase());
      });
    });

    const requestedArticleCodes = Array.from(allArticleCodesSet);
    const missingMaterialCodes = Array.from(allMaterialCodesSet).filter(
      (code) => !materialsCacheRef.current.has(code) && !odlPrintMaterialsCacheRef.current.has(code)
    );

    // 2. Singola chiamata Bulk Pre-fetch parallela su Server Action (zero query N+1 nel loop)
    let serverBulkData: Awaited<ReturnType<typeof getOdlPrintData>> = {
      jobsById: {},
      articlesByCode: {},
      materialsByCode: {},
      contoLavoroMap: {},
    };

    try {
      // FASE 105-BIS: Richiede sempre gli articoli coinvolti nella stampa (deduplicati lato server con memo cache invalidabile)
      serverBulkData = await getOdlPrintData(
        jobIds,
        requestedArticleCodes,
        missingMaterialCodes
      );

      // Idrata la cache articoli e la cache ISOLATA per la stampa ODL (MAI materialsCacheRef: getOdlPrintData omette le giacenze SSoT!)
      // Merge non distruttivo: preserva campi extra (historicalTimes, phaseTimesSecondary) se già in articlesCacheRef
      Object.values(serverBulkData.articlesByCode).forEach((art) => {
        if (art?.code) {
          const codeKey = art.code.trim().toUpperCase();
          const prevArt = articlesCacheRef.current.get(codeKey);
          articlesCacheRef.current.set(codeKey, prevArt ? { ...prevArt, ...art } : art);
        }
        if (art?.id) {
          const idKey = art.id.trim().toUpperCase();
          const prevArt = articlesCacheRef.current.get(idKey);
          articlesCacheRef.current.set(idKey, prevArt ? { ...prevArt, ...art } : art);
        }
      });
      Object.values(serverBulkData.materialsByCode).forEach((mat) => {
        if (mat?.code) odlPrintMaterialsCacheRef.current.set(mat.code.trim().toUpperCase(), mat);
      });
    } catch (e) {
      console.warn("Avviso bulk pre-fetch stampa ODL (uso fallback cache in memoria):", e);
    }

    // 3. Costruisci Dizionari O(1) completi unendo cache locale + risposta bulk server (deduplicati in memoria)
    const articlesByCode: Record<string, Article> = { ...serverBulkData.articlesByCode };
    allArticleCodesSet.forEach((code) => {
      if (!articlesByCode[code]) {
        const localArt = articleMap.get(code) || articlesCacheRef.current.get(code);
        if (localArt) {
          articlesByCode[code] = localArt;
          if (localArt.code) articlesByCode[localArt.code.trim().toUpperCase()] = localArt;
          if (localArt.id) articlesByCode[localArt.id.trim().toUpperCase()] = localArt;
        }
      }
    });

    // Raccogli tutti i codici componente anche dalle BOM degli articoli risolti
    Object.values(articlesByCode).forEach((art) => {
      (art?.billOfMaterials || []).forEach((b) => {
        if (b?.component) allMaterialCodesSet.add(b.component.trim().toUpperCase());
      });
    });

    const materialsByCode: Record<string, RawMaterial> = { ...serverBulkData.materialsByCode };
    allMaterialCodesSet.forEach((code) => {
      if (!materialsByCode[code]) {
        const cachedMat = materialsCacheRef.current.get(code) || odlPrintMaterialsCacheRef.current.get(code);
        if (cachedMat) {
          materialsByCode[code] = cachedMat;
        }
      }
    });

    const contoLavoroMap: Record<string, string[]> = { ...serverBulkData.contoLavoroMap };
    targetJobs.forEach((localJob) => {
      const freshServerJob = serverBulkData.jobsById[localJob.id];
      const extSource =
        freshServerJob?.externalizedMaterials ??
        localJob.externalizedMaterials ??
        [];
      const normalizedExt = Array.from(
        new Set(extSource.map((m) => (m || '').trim().toUpperCase()).filter(Boolean))
      );
      // Se l'utente ha appena aggiornato ottimisticamente il Conto Lavoro in UI, preserva lo shield locale
      const shielded = pendingMutationsRef.current.get(localJob.id)?.patch?.externalizedMaterials;
      const finalExt = shielded
        ? Array.from(new Set(shielded.map((m) => (m || '').trim().toUpperCase()).filter(Boolean)))
        : normalizedExt;

      contoLavoroMap[localJob.id] = finalExt;
      if (localJob.ordinePF) {
        contoLavoroMap[localJob.ordinePF] = finalExt;
      }
    });

    // FASE 115-TER: Risoluzione parallela disegni locali PC senza bloccare il fetch server
    const drawingCandidateCodesSet = new Set<string>();
    targetJobs.forEach((j) => {
      const candidates = [(j as any).articolo, j.details, (j as any).articleCode];
      candidates.forEach((c) => {
        const clean = typeof c === 'string' ? c.trim() : '';
        if (clean) drawingCandidateCodesSet.add(clean);
      });
    });
    Object.values(articlesByCode).forEach((art) => {
      const clean = art?.code ? art.code.trim() : '';
      if (clean) drawingCandidateCodesSet.add(clean);
    });
    const localDrawingsByCode = await resolveLocalDrawingsBatch(Array.from(drawingCandidateCodesSet));

    // 4. Risoluzione sincrona in memoria O(1) per ogni commessa selezionata
    return targetJobs.map((localJob) => {
      const serverJob = serverBulkData.jobsById[localJob.id];
      const mergedJob: JobOrder = mergeServerAndLocalJobForOdlPrint(
        localJob,
        serverJob,
        contoLavoroMap[localJob.id] || localJob.externalizedMaterials || []
      );

      const rawArticleCode = ((mergedJob as any).articolo || mergedJob.details || (mergedJob as any).articleCode || '').trim();
      const articleCode = rawArticleCode.toUpperCase();
      const article = (articleCode ? articlesByCode[articleCode] : null) || null;
      const localDrawingUrl =
        (rawArticleCode ? localDrawingsByCode[rawArticleCode] : undefined) ||
        (articleCode ? localDrawingsByCode[articleCode] : undefined) ||
        (article?.code ? localDrawingsByCode[article.code.trim()] || localDrawingsByCode[article.code.trim().toUpperCase()] : undefined);

      const effectiveArticle = article && localDrawingUrl ? { ...article, technicalDrawingUrl: localDrawingUrl } : article;
      const effectiveArticlesByCode =
        effectiveArticle && localDrawingUrl
          ? {
              ...articlesByCode,
              ...(articleCode ? { [articleCode]: effectiveArticle } : {}),
              ...(effectiveArticle.code ? { [effectiveArticle.code.trim().toUpperCase()]: effectiveArticle } : {}),
            }
          : articlesByCode;

      let bomItems = mergedJob.billOfMaterials || [];
      if ((!bomItems || bomItems.length === 0) && article?.billOfMaterials) {
        bomItems = article.billOfMaterials.map((item) => ({
          ...item,
          status: 'pending' as const,
          isFromTemplate: true,
        }));
      }

      // FASE 96: Passa solo i materiali pertinenti alla BOM della commessa invece dell'intera cache globale
      const jobMaterials: RawMaterial[] = [];
      const seenJobMatCodes = new Set<string>();
      bomItems.forEach((b) => {
        const compCode = (b?.component || '').trim().toUpperCase();
        if (compCode && !seenJobMatCodes.has(compCode)) {
          seenJobMatCodes.add(compCode);
          const mat = materialsByCode[compCode];
          if (mat) jobMaterials.push(mat);
        }
      });

      let jobPhases = mergedJob.phases || [];
      if ((!jobPhases || jobPhases.length === 0) && (mergedJob.workCycleId || article?.workCycleId)) {
        const cycleId = mergedJob.workCycleId || article?.workCycleId;
        const cycle = workCycles.find((c) => c.id === cycleId);
        if (cycle && (cycle as any).phases) {
          jobPhases = (cycle as any).phases;
        } else if (cycle && phaseTemplates.length > 0) {
          jobPhases = buildInitialJobPhasesFromMaster({
            cycle,
            phaseTemplates,
            article,
            workCycleId: cycleId,
            departmentCode: mergedJob.department,
            departments,
            phaseTypes: (globalSettingsRef.current || globalSettings)?.phaseTypes,
          });
        }
      }

      const currentOdl = getJobCleanOdl(mergedJob);
      const enrichedJob: JobOrder = {
        ...mergedJob,
        numeroODL: currentOdl,
        numeroODLInterno: currentOdl,
        billOfMaterials: bomItems,
        phases: jobPhases,
        externalizedMaterials: contoLavoroMap[mergedJob.id] || [],
        ...(localDrawingUrl ? { technicalDrawingUrl: localDrawingUrl } : {}),
      };

      return {
        enrichedJob,
        article: effectiveArticle,
        materials: jobMaterials,
        contoLavoroMap,
        materialsByCode,
        articlesByCode: effectiveArticlesByCode,
        currentOdl,
      };
    });
  }, [articleMap, workCycles, phaseTemplates, departments, globalSettings]);

  // FASE 96, FASE 107-BIS, FASE 107-QUINQUIES & FASE 140: Attende tutti i template montati/misurati + immagini
  const waitForOdlDomAndImagesReady = useCallback((expectedTemplateCount: number = 1) => {
    return waitForOdlContainerReady('odl-pdf-pages', 2000, {
      expectedTemplateCount,
    });
  }, []);

  // FASE 33 & FASE 88: Helper per singola commessa basato sul motore Bulk O(1)
  const prepareJobForPrint = useCallback(async (job: JobOrder) => {
    const [singlePrepared] = await prepareBulkJobsForPrint([job]);
    return singlePrepared;
  }, [prepareBulkJobsForPrint]);

  // FASE 112: Preparazione dati 100% read-only per Anteprima ODL (zero scritture, zero incremento Prossimo ODL, zero flag verde)
  const buildOdlPreviewData = useCallback(async (job: JobOrder): Promise<OdlPreviewPayload> => {
    const prepared = await prepareJobForPrint(job);
    const rawCleanOdl = getJobCleanOdl(prepared.enrichedJob);
    const cleanOdl = rawCleanOdl.toUpperCase() === 'BOZZA' ? '' : rawCleanOdl;
    const previewJob: JobOrder = {
      ...prepared.enrichedJob,
      numeroODL: cleanOdl || 'BOZZA',
      numeroODLInterno: cleanOdl || 'BOZZA',
    };

    return {
      originalJob: job,
      previewJob,
      article: prepared.article,
      materials: prepared.materials,
      contoLavoroMap: prepared.contoLavoroMap,
      materialsByCode: prepared.materialsByCode,
      articlesByCode: prepared.articlesByCode,
      displayOdlNumber: cleanOdl || null,
      printDate: new Date(),
    };
  }, [prepareJobForPrint]);

  // 1. FASE 107-BIS & FASE 140: Pipeline Ibrida Stampa Massiva ODL con lock sincrono, ordine fedele e reset selezione
  const executeBulkOdl = async (mode: 'print' | 'pdf') => {
    if (printExecutionLockRef.current || selectedJobIds.length === 0 || isBulkProcessing || isDownloadingPdf) {
      return;
    }

    const selectedJobs = bulkPrintSelectionSummary.orderedSelectedJobs;
    if (selectedJobs.length === 0) return;

    // FASE 146: Per commesse prive di ODL (vuoto/N/D/BOZZA), verifica la presenza di ordinePF per l'assegnazione unificata automatica
    const missingOdlJobs = selectedJobs.filter((j) => {
      const c = getJobCleanOdl(j);
      return !c || c.toUpperCase() === 'BOZZA';
    });
    const missingPfJobs = missingOdlJobs.filter((j) => !String(j.ordinePF || '').trim());
    if (missingPfJobs.length > 0) {
      toast({
        variant: "destructive",
        title: "Attenzione: Ordine PF Mancante",
        description: `Impossibile assegnare automaticamente il N° ODL per commesse prive di Ordine PF (${missingPfJobs.map(j => j.id).join(', ')}).`,
      });
      return;
    }

    printExecutionLockRef.current = true;
    setIsBulkProcessing(true);
    setIsBulkPrinting(true);
    setBulkPrintMode(mode);
    setPdfProgress(null);

    try {
      let effectiveSelectedJobs = selectedJobs;
      if (missingOdlJobs.length > 0) {
        const assignRes = await assignUnifiedOdlForPrint(missingOdlJobs.map((j) => j.id));
        if (!assignRes.success) {
          throw new Error(assignRes.message || "Impossibile assegnare automaticamente il N° ODL.");
        }
        const assignedById = new Map(assignRes.assignments.map((a) => [a.id, a]));
        effectiveSelectedJobs = selectedJobs.map((j) => {
          const assigned = assignedById.get(j.id);
          if (!assigned) return j;
          return {
            ...j,
            numeroODL: assigned.numeroODLInterno,
            numeroODLInterno: assigned.numeroODLInterno,
            updatedAt: assigned.updatedAt as any,
          };
        });

        assignRes.assignments.forEach((a) => {
          const prev = jobsRef.current.find((j) => j.id === a.id) || null;
          recordPendingJobMutation({
            jobId: a.id,
            patch: { numeroODL: a.numeroODLInterno, numeroODLInterno: a.numeroODLInterno },
            prevJob: prev,
            serverUpdatedAt: a.updatedAt,
          });
        });
        setJobs((prev) =>
          prev.map((j) => {
            const assigned = assignedById.get(j.id);
            return assigned
              ? {
                  ...j,
                  numeroODL: assigned.numeroODLInterno,
                  numeroODLInterno: assigned.numeroODLInterno,
                  updatedAt: assigned.updatedAt as any,
                }
              : j;
          })
        );
        acknowledgeLocalMutation('jobsBom', 'local:assignUnifiedOdlForPrint', assignRes.assignments.length);
      }

      toast({
        title: mode === 'print' ? "Preparazione Stampa ODL" : "Generazione PDF ODL in corso",
        description: `Pre-caricamento massivo parallelo per ${effectiveSelectedJobs.length} commesse...`,
      });

      const preparedJobsBatch = await prepareBulkJobsForPrint(effectiveSelectedJobs);
      const printTimestamp = new Date();
      const effectiveById = new Map(effectiveSelectedJobs.map((j) => [j.id, j]));

      setPdfData(
        preparedJobsBatch.map((item) => {
          const effectiveSource = effectiveById.get(item.enrichedJob.id);
          const resolvedOdl =
            (effectiveSource && getJobCleanOdl(effectiveSource)) ||
            getJobCleanOdl(item.enrichedJob);
          const enrichedJobWithOdl: JobOrder = resolvedOdl
            ? {
                ...item.enrichedJob,
                numeroODL: resolvedOdl,
                numeroODLInterno: resolvedOdl,
              }
            : item.enrichedJob;
          return {
            job: enrichedJobWithOdl,
            article: item.article,
            materials: item.materials,
            contoLavoroMap: item.contoLavoroMap,
            materialsByCode: item.materialsByCode,
            articlesByCode: item.articlesByCode,
            printDate: printTimestamp,
          };
        })
      );

      const container = await waitForOdlDomAndImagesReady(preparedJobsBatch.length);
      if (!container) {
        throw new Error("Template di stampa ODL non trovato nel DOM.");
      }

      const documentTitle =
        effectiveSelectedJobs.length === 1
          ? buildSingleOdlDocumentTitle(getJobCleanOdl(effectiveSelectedJobs[0]), effectiveSelectedJobs[0].ordinePF)
          : buildBulkOdlDocumentTitle(effectiveSelectedJobs.length, printTimestamp);

      const allKitInBulk =
        preparedJobsBatch.length > 0 &&
        preparedJobsBatch.every((item) => resolveJobKitInfo(item.enrichedJob, item.article).isKit);
      const bulkOrientation = allKitInBulk ? 'portrait' : 'landscape';

      if (mode === 'print') {
        await printOdlContainerViaIframe(container, { documentTitle, orientation: bulkOrientation });
      } else {
        await generateOptimizedOdlPdf(container, {
          fileName: `${documentTitle}.pdf`,
          scale: 1.5,
          jpegQuality: 0.85,
          orientation: bulkOrientation,
          onProgress: (current, total) => setPdfProgress({ current, total }),
        });
      }

      // Aggiorna stato locale e optimistic shield senza bloccare o lanciare router.refresh()
      const printedIds = selectedJobs.map((j) => j.id);
      const printedSet = new Set(printedIds);

      printedIds.forEach((id) => {
        const prev = jobsRef.current.find((j) => j.id === id) || null;
        recordPendingJobMutation({
          jobId: id,
          patch: { isPrinted: true, odlPrinted: true },
          prevJob: prev,
        });
      });

      setJobs((prev) =>
        prev.map((j) =>
          printedSet.has(j.id)
            ? {
                ...j,
                isPrinted: true,
                odlPrinted: true,
              }
            : j
        )
      );

      // FASE 140: Svuota sempre la selezione al termine della stampa/PDF per evitare ristampe accidentali 3-4x
      setSelectedJobIds([]);

      toast({
        title: mode === 'print' ? "Stampa ODL Avviata" : "PDF Massivo Scaricato",
        description:
          mode === 'print'
            ? `${selectedJobs.length} ODL pronti nella finestra di stampa vettoriale.`
            : `${selectedJobs.length} ODL esportati in PDF e contrassegnati come stampati.`,
      });

      void bulkMarkJobsAsPrinted(printedIds).catch((err) => {
        console.warn("Avviso persistenza bulkMarkJobsAsPrinted:", err);
      });
    } catch (error: any) {
      console.error("Errore stampa/PDF massivo ODL:", error);
      toast({
        variant: "destructive",
        title: "Errore Stampa Massiva ODL",
        description: error?.message || "Impossibile completare la stampa o generare il file PDF.",
      });
    } finally {
      printExecutionLockRef.current = false;
      setPdfData(null);
      setPdfProgress(null);
      setIsBulkPrinting(false);
      setBulkPrintMode(null);
      setIsBulkProcessing(false);
    }
  };

  const handleBulkPrintODL = () => executeBulkOdl('print');
  const handleBulkDownloadODLPdf = () => executeBulkOdl('pdf');

  // 2. FASE 33, FASE 81, FASE 84-BIS & FASE 113: Avvio Massivo in Produzione (solo commesse realmente avviabili)
  const handleBulkStartProduction = async () => {
    const startableIds = bulkSelectionClassification.startableJobs.map((j) => j.id);
    if (startableIds.length === 0) return;

    setIsBulkProcessing(true);
    setIsBulkPrinting(false);
    try {
      const res = await bulkStartProduction(startableIds).then(async (bulkRes) => {
        if (bulkRes.nextOdl) {
          setNextOdlPreview(bulkRes.nextOdl);
        } else {
          await getNextOdlNumber()
            .then((freshOdl) => {
              if (freshOdl) setNextOdlPreview(freshOdl);
            })
            .catch(() => {});
        }
        return bulkRes;
      });
      const detailError = res.error || res.message;

      if (!res.success) {
        toast({
          variant: "destructive",
          title: "Errore Avvio Massivo",
          description: detailError || "Impossibile completare l'avvio massivo in produzione.",
        });
        return;
      }

      const startedIdsSet = new Set((res.startedJobs || []).map((s) => s.id));
      const startedMap = new Map((res.startedJobs || []).map((s) => [s.id, s]));

      setJobs((prev) =>
        prev.map((j) => {
          if (startedIdsSet.has(j.id)) {
            const startedInfo = startedMap.get(j.id);
            const assignedOdl = startedInfo?.numeroODLInterno || getJobCleanOdl(j) || j.numeroODLInterno || j.numeroODL;
            const patch: Partial<JobOrder> = {
              status: 'DA_INIZIARE',
              numeroODL: assignedOdl,
              numeroODLInterno: assignedOdl,
              ...(startedInfo?.updatedAt ? { updatedAt: startedInfo.updatedAt as any } : {}),
            };
            recordPendingJobMutation({
              jobId: j.id,
              patch,
              prevJob: j,
              serverUpdatedAt: startedInfo?.updatedAt,
            });
            return {
              ...j,
              ...patch,
            };
          }
          return j;
        })
      );

      // Deseleziona le commesse avviate con successo
      setSelectedJobIds((prev) => prev.filter((id) => !startedIdsSet.has(id)));
      acknowledgeLocalMutation('jobsBom', 'local:bulkStartProduction', res.startedJobs.length);

      const hasSkipped = (res.skippedNoCycle && res.skippedNoCycle.length > 0) || 
                         (res.skippedNoDate && res.skippedNoDate.length > 0) ||
                         (res.skippedOther && res.skippedOther.length > 0);

      toast({
        title: hasSkipped ? "Avvio Parziale Completato" : "Avvio Produzione Completato",
        description: res.message,
      });

      if (res.skippedNoCycle && res.skippedNoCycle.length > 0) {
        toast({
          variant: "destructive",
          title: "Ciclo di Lavorazione Mancante",
          description: `${res.skippedNoCycle.length} ${res.skippedNoCycle.length === 1 ? 'commessa non avviata' : 'commesse non avviate'} (nessun ciclo configurato): ${res.skippedNoCycle.join(', ')}.`,
        });
      }

      if (res.skippedNoDate && res.skippedNoDate.length > 0) {
        toast({
          variant: "destructive",
          title: "Data di Consegna Mancante",
          description: `${res.skippedNoDate.length} ${res.skippedNoDate.length === 1 ? 'commessa esclusa' : 'commesse escluse'} (priva di data di consegna): ${res.skippedNoDate.join(', ')}.`,
        });
      }

      if (res.skippedOther && res.skippedOther.length > 0) {
        toast({
          variant: "destructive",
          title: "Commesse Escluse dall'Avvio",
          description: res.skippedOther.map((o) => o.reason).join('; '),
        });
      }
    } catch (e: any) {
      toast({
        variant: "destructive",
        title: "Errore Operazione Massiva",
        description: e?.message || "Impossibile completare l'avvio massivo in produzione.",
      });
    } finally {
      setIsBulkProcessing(false);
    }
  };

  // Backward compatibility alias
  const handleBulkStartAndPrint = handleBulkStartProduction;

  // 2. Bulk Change Delivery Date (FASE 113: MaskedDatePicker con auto-slash e invio rapido)
  const handleBulkChangeDeliveryDate = async (committedDateOverride?: Date | null) => {
    if (selectedJobIds.length === 0) return;

    let parsedDate: Date | null =
      committedDateOverride && !isNaN(committedDateOverride.getTime())
        ? committedDateOverride
        : null;

    if (!parsedDate && bulkDateRawInput.trim()) {
      const { committedDate } = commitDateInputMask(bulkDateRawInput.trim());
      parsedDate = committedDate || parseRobustDate(bulkDateRawInput.trim());
    }

    if (!parsedDate && bulkDateValue && !isNaN(bulkDateValue.getTime()) && !bulkDateRawInput.trim()) {
      parsedDate = bulkDateValue;
    }

    if (!parsedDate || isNaN(parsedDate.getTime())) {
      const isEmpty = !bulkDateRawInput.trim() && !bulkDateValue && !committedDateOverride;
      toast({
        variant: "destructive",
        title: isEmpty ? "Data Richiesta" : "Data Non Valida",
        description: isEmpty
          ? "Inserire una data valida (es. GG/MM/AAAA)."
          : "Formato data non riconosciuto. Usa il formato GG/MM/AAAA.",
      });
      return;
    }

    const isoFormatted = format(parsedDate, 'yyyy-MM-dd');
    const newWeek = getISOWeek(parsedDate);
    const newYear = getISOWeekYear(parsedDate);
    const newTargetWeek = `${newYear}-W${String(newWeek).padStart(2, '0')}`;

    setIsBulkProcessing(true);
    try {
      const res = await bulkUpdateJobDeliveryDate(selectedJobIds, isoFormatted);
      if (!res.success) {
        toast({
          variant: "destructive",
          title: "Errore Modifica Date",
          description: res.message,
        });
        return;
      }

      const selectedSet = new Set(selectedJobIds);
      const serverUpdatedAt = res.updatedAt || new Date().toISOString();
      setJobs((prev) =>
        prev.map((j) => {
          if (selectedSet.has(j.id)) {
            const datePatch: Partial<JobOrder> = {
              dataConsegnaFinale: isoFormatted,
              assignedDate: undefined,
              isManualWeekOverride: false,
              isoWeek: newWeek,
              weekYear: newYear,
              targetWeek: newTargetWeek,
              updatedAt: serverUpdatedAt as any,
            };
            recordPendingJobMutation({
              jobId: j.id,
              patch: datePatch,
              prevJob: j,
              serverUpdatedAt,
            });
            return {
              ...j,
              ...datePatch,
            };
          }
          return j;
        })
      );

      acknowledgeLocalMutation('jobsBom', 'local:bulkUpdateJobDeliveryDate');
      toast({
        title: "Data Consegna Aggiornata",
        description: `Data impostata al ${format(parsedDate, 'dd/MM/yyyy')} su ${res.updatedCount} commesse.`,
      });

      setBulkDateValue(null);
      setBulkDateRawInput('');
      setIsBulkDateOpen(false);
      setSelectedJobIds([]);
    } catch (e: any) {
      toast({
        variant: "destructive",
        title: "Errore Aggiornamento Massivo Data",
        description: e?.message || "Impossibile aggiornare le date.",
      });
    } finally {
      setIsBulkProcessing(false);
    }
  };

  // FASE 116: Helper stato locale post-riallineamento BOM (Optimistic Shield + MRP refresh)
  const applyResyncedBomsToLocalState = useCallback(
    (updatedBomsByJobId: Record<string, JobBillOfMaterialsItem[]>) => {
      const updatedIds = Object.keys(updatedBomsByJobId || {});
      if (updatedIds.length === 0) return;

      let hasUncachedMaterial = false;
      for (const jobId of updatedIds) {
        const nextBom = updatedBomsByJobId[jobId];
        const prevJob = jobsRef.current.find((j) => j.id === jobId) || null;
        recordPendingJobMutation({
          jobId,
          patch: { billOfMaterials: nextBom },
          prevJob,
        });
        for (const item of nextBom || []) {
          const compCode = String(item?.component || '').trim().toUpperCase();
          if (compCode && !materialsCacheRef.current.has(compCode)) {
            hasUncachedMaterial = true;
          }
        }
      }

      mutateJobs(
        (prev) =>
          prev.map((j) =>
            updatedBomsByJobId[j.id]
              ? { ...j, billOfMaterials: updatedBomsByJobId[j.id] }
              : j
          ),
        { revalidate: false }
      );

      acknowledgeLocalMutation('jobsBom', 'local:resyncJobsBomFromCatalog');
      setMrpCacheVersion((v) => v + 1);

      if (hasUncachedMaterial) {
        void handleRecalculateMRP({ silentBackground: true });
      }
    },
    [mutateJobs, acknowledgeLocalMutation, handleRecalculateMRP, recordPendingJobMutation]
  );

  // FASE 116: Riallinea BOM Singola Riga (aperta: Pianificata o In Produzione)
  const handleResyncSingleJobBom = useCallback(
    async (job: JobOrder) => {
      if (!isJobEligibleForBomResync(job)) {
        toast({
          variant: "destructive",
          title: "Commessa non riallineabile",
          description: "Solo le commesse aperte (Pianificata o In Produzione) possono riallineare la BOM.",
        });
        return;
      }
      if (resyncingBomJobId || isBulkResyncingBom) return;

      setResyncingBomJobId(job.id);
      try {
        const res = await resyncJobsBomFromCatalog([job.id]);
        if (res.updatedCount > 0) {
          applyResyncedBomsToLocalState(res.updatedBomsByJobId);
          toast({
            title: "BOM Riallineata",
            description: res.message,
          });
        } else if (res.unchangedCount > 0) {
          toast({
            title: "BOM Già Allineata",
            description: res.message,
          });
        } else {
          toast({
            variant: "destructive",
            title: "Riallineamento BOM non eseguito",
            description: res.message,
          });
        }
      } catch (e: any) {
        toast({
          variant: "destructive",
          title: "Errore Riallineamento BOM",
          description: e?.message || "Impossibile riallineare la BOM dall'anagrafica articolo.",
        });
      } finally {
        setResyncingBomJobId(null);
      }
    },
    [resyncingBomJobId, isBulkResyncingBom, applyResyncedBomsToLocalState, toast]
  );

  // FASE 116: Riallinea BOM Massivo (tutte le commesse aperte selezionate nella barra flottante)
  const handleBulkResyncBom = async () => {
    const targetJobs = bulkSelectionClassification.resyncableJobs;
    if (targetJobs.length === 0) {
      toast({
        variant: "destructive",
        title: "Nessuna commessa aperta selezionata",
        description: "Seleziona almeno una commessa Pianificata o In Produzione per riallineare la BOM.",
      });
      return;
    }

    const targetIds = targetJobs.map((j) => j.id);
    setIsBulkResyncingBom(true);
    setIsBulkProcessing(true);
    setIsBulkPrinting(false);
    try {
      const res = await resyncJobsBomFromCatalog(targetIds);
      if (res.updatedCount > 0) {
        applyResyncedBomsToLocalState(res.updatedBomsByJobId);
        const resyncedSet = new Set(targetIds);
        setSelectedJobIds((prev) => prev.filter((id) => !resyncedSet.has(id)));
        toast({
          title: "Riallineamento BOM Completato",
          description: res.message,
        });
      } else if (res.unchangedCount > 0) {
        toast({
          title: "BOM Già Allineate",
          description: res.message,
        });
      } else {
        toast({
          variant: "destructive",
          title: "Riallineamento BOM non eseguito",
          description: res.message,
        });
      }
    } catch (e: any) {
      toast({
        variant: "destructive",
        title: "Errore Riallineamento BOM Massivo",
        description: e?.message || "Impossibile riallineare le BOM selezionate.",
      });
    } finally {
      setIsBulkResyncingBom(false);
      setIsBulkProcessing(false);
    }
  };

  // 3. Bulk Ship Jobs (FASE 113: agisce solo sulle commesse non ancora spedite/annullate)
  const handleBulkShip = async () => {
    const shippableIds = bulkSelectionClassification.shippableJobs.map((j) => j.id);
    if (shippableIds.length === 0) return;

    if (!window.confirm(`Sei sicuro di voler contrassegnare come SPEDITE ${shippableIds.length} ${shippableIds.length === 1 ? 'commessa selezionata' : 'commesse selezionate'}?`)) {
      return;
    }

    setIsBulkProcessing(true);
    try {
      const res = await bulkShipJobs(shippableIds);
      if (!res.success) {
        toast({
          variant: "destructive",
          title: "Errore Spedizione Massiva",
          description: res.message,
        });
        return;
      }

      const shippableSet = new Set(shippableIds);
      const updatedSchedules = res.updatedSchedules || {};
      const nowIso = res.updatedAt || new Date().toISOString();
      setJobs((prev) =>
        prev.map((j) => {
          if (shippableSet.has(j.id)) {
            const earlyPatch = updatedSchedules[j.id]
              ? toClientJobSchedulePatch(updatedSchedules[j.id])
              : {};
            const shipPatch: Partial<JobOrder> = {
              status: 'SPEDITA',
              forcedCompletion: true,
              overallEndTime: nowIso as any,
              updatedAt: nowIso as any,
              ...earlyPatch,
            };
            recordPendingJobMutation({
              jobId: j.id,
              patch: shipPatch,
              prevJob: j,
              serverUpdatedAt: res.updatedAt,
            });
            return {
              ...j,
              ...shipPatch,
            };
          }
          return j;
        })
      );

      acknowledgeLocalMutation('jobsBom', 'local:bulkShipJobs');
      if (res.movedEarlyCount && res.movedEarlyCount > 0 && res.earlyTargetDateDisplay && res.earlyTargetWeekLabel) {
        const earlyText =
          res.movedEarlyCount === 1
            ? `Anticipo rilevato: 1 commessa aggiornata al ${res.earlyTargetDateDisplay} e spostata in ${res.earlyTargetWeekLabel}.`
            : `Anticipo rilevato: ${res.movedEarlyCount} commesse aggiornate al ${res.earlyTargetDateDisplay} e spostate in ${res.earlyTargetWeekLabel}.`;
        toast({
          title: "Spedizione Massiva Completata",
          description: `${res.message} ${earlyText}`,
        });
      } else {
        toast({
          title: "Spedizione Massiva Completata",
          description: res.message,
        });
      }

      setSelectedJobIds((prev) => prev.filter((id) => !shippableSet.has(id)));
    } catch (e: any) {
      toast({
        variant: "destructive",
        title: "Errore Spedizione",
        description: e?.message || "Impossibile completare la spedizione massiva.",
      });
    } finally {
      setIsBulkProcessing(false);
    }
  };

  // FASE 113: Ripristino Massivo in Pianificata (coerente con il tasto Undo/RotateCcw di riga, protetto da modale di conferma)
  const handleConfirmBulkRestore = async () => {
    const restorableJobs = bulkSelectionClassification.restorableJobs;
    if (restorableJobs.length === 0) {
      setIsBulkRestoreConfirmOpen(false);
      return;
    }

    setIsBulkProcessing(true);
    setIsBulkPrinting(false);
    try {
      const restoredIds = new Set<string>();
      const restoredPhasesMap = new Map<string, JobPhase[]>();
      const restoredScheduleMap = new Map<string, EarlyCompletionSchedulePatch | RollbackSchedulePatch>();
      const restoredUpdatedAtMap = new Map<string, string>();
      const failedLabels: string[] = [];

      for (const job of restorableJobs) {
        const res = await updateJobExecutionStatus(job.id, 'Pianificata');
        if (res.success) {
          restoredIds.add(job.id);
          if (res.updatedPhases) {
            restoredPhasesMap.set(job.id, res.updatedPhases);
          }
          if (res.schedulePatch) {
            restoredScheduleMap.set(job.id, res.schedulePatch);
          }
          if (res.updatedAt) {
            restoredUpdatedAtMap.set(job.id, res.updatedAt);
          }
        } else {
          failedLabels.push(`${job.ordinePF || job.id}: ${res.message}`);
        }
      }

      if (restoredIds.size > 0) {
        setJobs((prev) =>
          prev.map((j) => {
            if (!restoredIds.has(j.id)) return j;
            const updatedPhases =
              restoredPhasesMap.get(j.id) ||
              (j.phases || []).map((p) => ({
                ...p,
                status: 'pending' as const,
                forced: false,
                workPeriods: [],
                materialConsumptions: [],
                qualityResult: null,
                materialReady: p.isIndependent || p.type === 'preparation',
              }));
            const schedulePatch = restoredScheduleMap.get(j.id);
            const serverUpdatedAt = restoredUpdatedAtMap.get(j.id);
            const restorePatch: Partial<JobOrder> = {
              status: 'IN_PIANIFICAZIONE',
              forcedCompletion: false,
              packingListId: undefined,
              overallStartTime: undefined as any,
              overallEndTime: undefined as any,
              odlCreationDate: undefined as any,
              isProblemReported: false,
              ...(schedulePatch ? toClientJobSchedulePatch(schedulePatch) : {}),
              phases: updatedPhases,
              ...(serverUpdatedAt ? { updatedAt: serverUpdatedAt as any } : {}),
            };
            recordPendingJobMutation({
              jobId: j.id,
              patch: restorePatch,
              prevJob: j,
              serverUpdatedAt,
            });
            return {
              ...j,
              ...restorePatch,
            };
          })
        );
        setSelectedJobIds((prev) => prev.filter((id) => !restoredIds.has(id)));
        acknowledgeLocalMutation('jobsBom', 'local:bulkRestoreToPlanned', restoredIds.size);
      }

      setIsBulkRestoreConfirmOpen(false);

      if (failedLabels.length === 0) {
        toast({
          title: "Ripristino Massivo Completato",
          description: `${restoredIds.size} ${restoredIds.size === 1 ? 'commessa riportata' : 'commesse riportate'} in stato 'Pianificata'.`,
        });
      } else if (restoredIds.size > 0) {
        toast({
          variant: "destructive",
          title: "Ripristino Parziale",
          description: `Ripristinate ${restoredIds.size} commesse. Errori (${failedLabels.length}): ${failedLabels.slice(0, 3).join('; ')}.`,
        });
      } else {
        toast({
          variant: "destructive",
          title: "Errore Ripristino Massivo",
          description: failedLabels.slice(0, 3).join('; ') || "Impossibile ripristinare le commesse selezionate.",
        });
      }
    } catch (e: any) {
      toast({
        variant: "destructive",
        title: "Errore Ripristino Massivo",
        description: e?.message || "Impossibile completare il ripristino massivo.",
      });
    } finally {
      setIsBulkProcessing(false);
    }
  };

  // FASE 28: Bulk Delete Jobs (solo stato Pianificata)
  const handleBulkDelete = async () => {
    if (selectedJobIds.length === 0) return;

    // Filtra commesse selezionate che sono effettivamente in stato 'Pianificata'
    const selectedJobs = jobs.filter((j) => selectedJobIds.includes(j.id));
    const plannedJobs = selectedJobs.filter((j) => normalizeJobStatus(j) === 'Pianificata');
    const nonPlannedCount = selectedJobs.length - plannedJobs.length;

    if (plannedJobs.length === 0) {
      toast({
        variant: "destructive",
        title: "Nessuna commessa eliminabile",
        description: "Nessuna delle commesse selezionate è in stato 'Pianificata'. Solo le commesse pianificate possono essere eliminate.",
      });
      return;
    }

    let confirmMsg = `Sei sicuro di voler eliminare definitivamente le ${plannedJobs.length} commesse pianificate selezionate? L'azione è irreversibile.`;
    if (nonPlannedCount > 0) {
      confirmMsg += `\n\nNota: ${nonPlannedCount} commesse selezionate NON verranno eliminate perché già avviate, completate o spedite.`;
    }

    const confirmed = window.confirm(confirmMsg);
    if (!confirmed) return;

    setIsBulkProcessing(true);

    const plannedIds = plannedJobs.map((j) => j.id);
    const previousJobs = [...jobsRef.current];

    // Optimistic UI: rimuovi subito le commesse pianificate eliminate e registra tombstone anti-rientro
    plannedJobs.forEach((pj) => {
      recordPendingJobMutation({
        jobId: pj.id,
        patch: {},
        prevJob: pj,
        deleted: true,
      });
    });
    setJobs((prev) => prev.filter((j) => !plannedIds.includes(j.id)));
    setSelectedJobIds((prev) => prev.filter((id) => !plannedIds.includes(id)));

    try {
      const res = await bulkDeleteJobOrders(plannedIds);
      if (!res.success) {
        plannedIds.forEach((id) => pendingMutationsRef.current.delete(id));
        setJobs(previousJobs);
        toast({
          variant: "destructive",
          title: "Errore eliminazione massiva",
          description: res.message || "Impossibile eliminare le commesse selezionate.",
        });
      } else {
        acknowledgeLocalMutation('jobsBom', 'local:bulkDeleteJobOrders');
        toast({
          title: "Eliminazione completata",
          description: res.message,
        });
      }
    } catch (error: any) {
      plannedIds.forEach((id) => pendingMutationsRef.current.delete(id));
      setJobs(previousJobs);
      console.error("Errore handleBulkDelete:", error);
      toast({
        variant: "destructive",
        title: "Errore imprevisto",
        description: error?.message || "Si è verificato un errore durante l'eliminazione massiva.",
      });
    } finally {
      setIsBulkProcessing(false);
    }
  };

  // =========================================================================
  // STAMPA ODL SINGOLA (FASE 107-BIS: Stampa Vettoriale 2A + Scarica PDF Livello 1)
  // =========================================================================
  const [activeKitPrintGroupMode, setActiveKitPrintGroupMode] = useState<KitOdlGroupMode>('byComponent');

  const executeSingleOdl = useCallback(async (job: JobOrder, mode: 'print' | 'pdf', kitGroupModeOverride?: KitOdlGroupMode) => {
    // FASE 16: Guardrail Data Consegna Obbligatoria
    if (!job.dataConsegnaFinale || !job.dataConsegnaFinale.trim()) {
      toast({
        variant: "destructive",
        title: "Data di Consegna Mancante",
        description: "Inserire Data di Consegna per avviare.",
      });
      return;
    }

    // FASE 146: Se la commessa ha N° ODL vuoto/N/D/BOZZA, assegna automaticamente ordinePF su Firestore prima della stampa
    const rawOdl = getJobCleanOdl(job);
    let currentOdl = rawOdl.toUpperCase() === 'BOZZA' ? '' : rawOdl;

    if (!currentOdl && (!job.ordinePF || !String(job.ordinePF).trim())) {
      toast({
        variant: "destructive",
        title: "Ordine PF Mancante",
        description: "Impossibile assegnare automaticamente il N° ODL senza Ordine PF.",
      });
      return;
    }

    if (printExecutionLockRef.current || isDownloadingPdf || isBulkPrinting || isBulkProcessing) return;

    printExecutionLockRef.current = true;
    setIsDownloadingPdf(job.id);
    setPdfProgress(null);

    try {
      let effectiveJobForPrint = job;
      if (!currentOdl) {
        const assignRes = await assignUnifiedOdlForPrint([job.id]);
        if (!assignRes.success || assignRes.assignments.length === 0) {
          throw new Error(assignRes.message || "Impossibile assegnare automaticamente il N° ODL.");
        }
        const assigned = assignRes.assignments[0];
        currentOdl = assigned.numeroODLInterno;
        effectiveJobForPrint = {
          ...job,
          numeroODL: currentOdl,
          numeroODLInterno: currentOdl,
          updatedAt: assigned.updatedAt as any,
        };

        const prevBeforeAssign = jobsRef.current.find((j) => j.id === job.id) || job;
        recordPendingJobMutation({
          jobId: job.id,
          patch: { numeroODL: currentOdl, numeroODLInterno: currentOdl },
          prevJob: prevBeforeAssign,
          serverUpdatedAt: assigned.updatedAt,
        });
        setJobs((prevJobs) =>
          prevJobs.map((j) =>
            j.id === job.id
              ? {
                  ...j,
                  numeroODL: currentOdl,
                  numeroODLInterno: currentOdl,
                  updatedAt: assigned.updatedAt as any,
                }
              : j
          )
        );
        acknowledgeLocalMutation('jobsBom', 'local:assignUnifiedOdlForPrint');
      }

      const {
        enrichedJob,
        article,
        materials,
        contoLavoroMap,
        materialsByCode,
        articlesByCode,
      } = await prepareJobForPrint(effectiveJobForPrint);

      const finalEnrichedJob: JobOrder = {
        ...enrichedJob,
        numeroODL: currentOdl,
        numeroODLInterno: currentOdl,
      };

      const isKitJob = resolveJobKitInfo(finalEnrichedJob, article).isKit;
      setActiveKitPrintGroupMode(kitGroupModeOverride ?? 'byComponent');

      setPdfData([
        {
          job: finalEnrichedJob,
          article,
          materials,
          contoLavoroMap,
          materialsByCode,
          articlesByCode,
          printDate: new Date(),
        },
      ]);

      const container = await waitForOdlDomAndImagesReady(1);
      if (!container) {
        throw new Error("Template di stampa ODL non trovato nel DOM.");
      }

      const documentTitle = buildSingleOdlDocumentTitle(currentOdl, job.ordinePF);
      const singleOrientation = isKitJob ? 'portrait' : 'landscape';
      if (mode === 'print') {
        await printOdlContainerViaIframe(container, { documentTitle, orientation: singleOrientation });
      } else {
        await generateOptimizedOdlPdf(container, {
          fileName: `${documentTitle}.pdf`,
          scale: 1.5,
          jpegQuality: 0.85,
          orientation: singleOrientation,
          onProgress: (current, total) => setPdfProgress({ current, total }),
        });
      }

      const printPatch: Partial<JobOrder> = {
        numeroODL: currentOdl,
        numeroODLInterno: currentOdl,
        isPrinted: true,
        odlPrinted: true,
      };
      const prevForPrint = jobsRef.current.find((j) => j.id === job.id) || job;
      recordPendingJobMutation({
        jobId: job.id,
        patch: printPatch,
        prevJob: prevForPrint,
      });

      setJobs((prevJobs) =>
        prevJobs.map((j) =>
          j.id === job.id
            ? {
                ...j,
                ...printPatch,
              }
            : j
        )
      );

      toast({
        title: mode === 'print' ? "Stampa ODL Avviata" : "ODL Scaricato in PDF",
        description:
          mode === 'print'
            ? `Commessa ${job.ordinePF}: finestra di stampa pronta. Icona verde attiva.`
            : `Commessa ${job.ordinePF}: PDF scaricato. Icona verde di stampa attiva.`,
      });

      // Persiste su Firestore in background senza bloccare la stampa né fare router.refresh()
      void markJobAsPrinted(job.id).catch((err) => {
        console.warn("Avviso persistenza markJobAsPrinted:", err);
      });
    } catch (error: any) {
      console.error("Errore stampa/PDF ODL:", error);
      toast({
        variant: "destructive",
        title: `Errore Stampa ODL ${job.ordinePF}`,
        description: error?.message || "Impossibile stampare o generare il file PDF.",
      });
    } finally {
      printExecutionLockRef.current = false;
      setPdfData(null);
      setPdfProgress(null);
      setIsDownloadingPdf(null);
    }
  }, [prepareJobForPrint, waitForOdlDomAndImagesReady, toast, isDownloadingPdf, isBulkPrinting, isBulkProcessing, recordPendingJobMutation, acknowledgeLocalMutation]);

  const handleTogglePrintODL = useCallback((job: JobOrder) => {
    return executeSingleOdl(job, 'print');
  }, [executeSingleOdl]);

  const handleDownloadSingleODLPdf = useCallback((job: JobOrder) => {
    return executeSingleOdl(job, 'pdf');
  }, [executeSingleOdl]);

  const handlePreviewODL = useCallback(async (job: JobOrder) => {
    if (previewingJobId) return;
    setQuickDetailNav((prev) => openSubModalFromTable(prev, 'odl-preview', job.id));
    setPreviewingJobId(job.id);
    try {
      const payload = await buildOdlPreviewData(job);
      setOdlPreviewData(payload);
    } catch (error: any) {
      console.error("Errore caricamento anteprima ODL:", error);
      setQuickDetailNav((prev) => closeSubModalAndRestoreQuickDetail(prev));
      toast({
        variant: "destructive",
        title: `Errore Anteprima ODL ${job.ordinePF}`,
        description: error?.message || "Impossibile preparare l'anteprima in sola lettura.",
      });
    } finally {
      setPreviewingJobId(null);
    }
  }, [previewingJobId, buildOdlPreviewData, toast]);

  const handlePreviewOdlFromQuickDetail = useCallback(async (job: JobOrder) => {
    if (previewingJobId) return;
    setQuickDetailNav((prev) => openSubModalFromQuickDetail(prev, 'odl-preview', job.id));
    setPreviewingJobId(job.id);
    try {
      const payload = await buildOdlPreviewData(job);
      setOdlPreviewData(payload);
    } catch (error: any) {
      console.error("Errore caricamento anteprima ODL:", error);
      setQuickDetailNav((prev) => closeSubModalAndRestoreQuickDetail(prev));
      toast({
        variant: "destructive",
        title: `Errore Anteprima ODL ${job.ordinePF}`,
        description: error?.message || "Impossibile preparare l'anteprima in sola lettura.",
      });
    } finally {
      setPreviewingJobId(null);
    }
  }, [previewingJobId, buildOdlPreviewData, toast]);

  const handleCloseOdlPreview = useCallback(() => {
    setOdlPreviewData(null);
    setQuickDetailNav((prev) => closeSubModalAndRestoreQuickDetail(prev));
  }, []);

  const handleConfirmPrintFromPreview = useCallback((originalJob: JobOrder, kitGroupMode?: KitOdlGroupMode) => {
    setOdlPreviewData(null);
    setQuickDetailNav((prev) => closeSubModalAndRestoreQuickDetail(prev));
    setTimeout(() => {
      void executeSingleOdl(originalJob, 'print', kitGroupMode);
    }, 0);
  }, [executeSingleOdl]);

  // Settimane per il dropdown rapido (Standard ISO 8601 - Generate dinamicamente da tutte le commesse)
  const weekOptions = useMemo(() => {
    return generateAvailableWeeksFromJobs(jobs);
  }, [jobs]);

  // Riassegnazione manuale settimana per una commessa (con Optimistic Mutate FASE 85)
  const handleAssignJobWeek = useCallback(async (job: JobOrder, newWeekVal: string) => {
    const prevJob = { ...job };

    if (newWeekVal === 'Non ass.') {
      const unassignPatch: Partial<JobOrder> = {
        targetWeek: 'unassigned',
        assignedDate: undefined,
        isManualWeekOverride: false,
        isoWeek: null,
        weekYear: null,
      };
      mutateJobs(
        (currentJobs) => currentJobs.map((j) => (j.id === job.id ? { ...j, ...unassignPatch } : j)),
        { revalidate: false, patchedJobId: job.id, patch: unassignPatch, prevJob }
      );
      try {
        const res = await updateJobAssignedWeek(job.id, null, null, null, 'unassigned');
        if (res.success) {
          const confirmedUnassignPatch = {
            ...unassignPatch,
            ...(res.updatedFields || {}),
          };
          mutateJobs(
            (currentJobs) =>
              currentJobs.map((j) => (j.id === job.id ? { ...j, ...confirmedUnassignPatch } : j)),
            {
              revalidate: false,
              patchedJobId: job.id,
              patch: confirmedUnassignPatch,
              prevJob,
              serverUpdatedAt: res.updatedFields?.updatedAt,
            }
          );
          acknowledgeLocalMutation('jobsBom', 'local:updateJobAssignedWeek');
          toast({
            title: "Settimana Rimossa",
            description: `Commessa ${job.ordinePF} non assegnata a nessun secchiello.`,
          });
        } else {
          mutateJobs(
            (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
            { revalidate: false, clearPatchId: job.id }
          );
        }
      } catch {
        mutateJobs(
          (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
          { revalidate: false, clearPatchId: job.id }
        );
      }
      return;
    }

    const opt = weekOptions.find((o) =>
      o.value === newWeekVal ||
      `W${o.weekNumber}` === newWeekVal ||
      `${o.year}-W${String(o.weekNumber).padStart(2, '0')}` === newWeekVal
    );
    if (!opt) return;

    // Lunedì della settimana alle 12:00
    const mondayIso = format(startOfISOWeek(opt.date), 'yyyy-MM-dd');
    const targetWeekStr = `${opt.year}-W${String(opt.weekNumber).padStart(2, '0')}`;

    const assignPatch: Partial<JobOrder> = {
      assignedDate: mondayIso,
      isManualWeekOverride: true,
      isoWeek: opt.weekNumber,
      weekYear: opt.year,
      targetWeek: targetWeekStr,
    };

    mutateJobs(
      (currentJobs) => currentJobs.map((j) => (j.id === job.id ? { ...j, ...assignPatch } : j)),
      { revalidate: false, patchedJobId: job.id, patch: assignPatch, prevJob }
    );

    toast({
      title: "Spostamento Commessa",
      description: `Commessa ${job.ordinePF} riassegnata a ${opt.shortLabel}.`,
    });

    try {
      const res = await updateJobAssignedWeek(
        job.id,
        mondayIso,
        opt.weekNumber,
        opt.year,
        targetWeekStr
      );
      if (res.success) {
        const confirmedAssignPatch = {
          ...assignPatch,
          ...(res.updatedFields || {}),
        };
        mutateJobs(
          (currentJobs) =>
            currentJobs.map((j) => (j.id === job.id ? { ...j, ...confirmedAssignPatch } : j)),
          {
            revalidate: false,
            patchedJobId: job.id,
            patch: confirmedAssignPatch,
            prevJob,
            serverUpdatedAt: res.updatedFields?.updatedAt,
          }
        );
        acknowledgeLocalMutation('jobsBom', 'local:updateJobAssignedWeek');
      } else {
        mutateJobs(
          (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
          { revalidate: false, clearPatchId: job.id }
        );
      }
    } catch (e) {
      mutateJobs(
        (currentJobs) => currentJobs.map((j) => (j.id === job.id ? prevJob : j)),
        { revalidate: false, clearPatchId: job.id }
      );
      console.error("Errore salvataggio riassegnazione settimana:", e);
    }
  }, [weekOptions, toast, mutateJobs, acknowledgeLocalMutation]);

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-3 pb-8">
        {/* =========================================================================
            HEADER & HUB INSERIMENTO (COMMAND PANEL) + ALLERTATORE MRP
        ========================================================================== */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 border-b pb-2.5">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="h-6 w-6 text-primary" />
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold font-headline tracking-tight">
                  Programmazione Commesse
                </h1>
                <Badge variant="outline" className="border-blue-500/40 text-blue-500 text-[10px] px-1.5 py-0 font-medium">
                  Master Panel
                </Badge>
                <Badge
                  variant="outline"
                  className="border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[11px] px-2 py-0.5 font-mono font-bold"
                  title="Prossimo numero ODL standard proposto dal numeratore automatico"
                >
                  Prossimo ODL: {nextOdlPreview || '---'}
                </Badge>
                {isMrpLoading && (
                  <span className="flex items-center gap-1 text-[11px] text-amber-500 animate-pulse font-medium">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Targeted MRP...
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* 2 & 3. HUB INSERIMENTO + ALLERTATORE MRP */}
          <div className="flex items-center gap-2 flex-wrap">
            {/* 3. Allertatore Intelligente MRP (Sheet Drawer) */}
            <Sheet>
              <SheetTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="relative h-8 text-xs gap-1.5 border-red-500/30 hover:bg-red-500/10 text-red-600 dark:text-red-400"
                >
                  <BellRing className="h-3.5 w-3.5" />
                  <span>Allarmi MRP</span>
                  {classifiedMRPAlarms.alarmCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 bg-red-600 text-white text-[10px] font-bold px-1.5 py-0.2 rounded-full shadow-xs animate-in zoom-in">
                      {classifiedMRPAlarms.alarmCount}
                    </span>
                  )}
                </Button>
              </SheetTrigger>
              <SheetContent className="w-[420px] sm:w-[580px] overflow-y-auto">
                <SheetHeader>
                  <SheetTitle className="flex items-center gap-2 text-red-600">
                    <AlertTriangle className="h-5 w-5" />
                    Allertatore Intelligente MRP (Globale)
                  </SheetTitle>
                  <SheetDescription>
                    Mancanze materiali e ritardi di fornitura per le {activeGlobalJobs.length} commesse attive aziendali (Pianificate e In Produzione).
                  </SheetDescription>
                </SheetHeader>

                <div className="mt-4 space-y-4">
                  {classifiedMRPAlarms.alarmCount === 0 ? (
                    <div className="text-center p-6 text-muted-foreground bg-emerald-500/10 rounded-lg border border-emerald-500/20">
                      <CheckCircle2 className="h-8 w-8 mx-auto text-emerald-500 mb-2" />
                      <p className="font-semibold text-emerald-600">Nessuna criticità materiali urgente!</p>
                      <p className="text-xs text-muted-foreground mt-1">
                        Tutte le commesse attive risultano coperte da giacenza o ordini fornitore nei tempi previsti.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {classifiedMRPAlarms.groupedAlarms.map(({ category, worstCategoryStatus, materials }) => (
                        <div key={category} className="space-y-2">
                          {/* Intestazione Categoria/Famiglia Merceologica con ordinamento visivo (Mancanti in cima, poi Ritardi) */}
                          <div className="flex items-center gap-2 mb-2 mt-2">
                            <div className="h-px bg-border flex-1"></div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-bold text-muted-foreground tracking-wider uppercase">{category}</span>
                              <Badge
                                variant="outline"
                                className={cn(
                                  "text-[9px] py-0 px-1 font-bold",
                                  worstCategoryStatus === 'RED'
                                    ? "border-red-400 text-red-600 bg-red-50/50 dark:bg-red-950/20"
                                    : worstCategoryStatus === 'SUPPLIER_LATE'
                                      ? "border-red-500 text-red-600 bg-red-50/50 dark:bg-red-950/20"
                                      : "border-amber-400 text-amber-600 bg-amber-50/50 dark:bg-amber-950/20"
                                )}
                              >
                                {worstCategoryStatus === 'RED'
                                  ? '🔴 MANCANTI'
                                  : worstCategoryStatus === 'SUPPLIER_LATE'
                                    ? '🔴 RITARDO FORNITORE'
                                    : '🟠 DA ANTICIPARE'}
                              </Badge>
                            </div>
                            <div className="h-px bg-border flex-1"></div>
                          </div>

                          {/* Accordion Materiali della Categoria */}
                          <Accordion type="single" collapsible className="w-full space-y-2">
                            {materials.map((mat) => {
                              const worstLabel =
                                mat.worstStatus === 'RED' ? 'MANCANTE' :
                                  mat.worstStatus === 'SUPPLIER_LATE' ? 'RITARDO FORN.' :
                                    mat.worstStatus === 'EXPEDITE_NEEDED' ? 'DA ANTICIPARE' :
                                      mat.worstStatus === 'LATE' ? 'IN RITARDO' : 'ORDINATO';

                              const worstBadgeClass =
                                mat.worstStatus === 'RED' || mat.worstStatus === 'SUPPLIER_LATE'
                                  ? 'bg-red-600 text-white font-bold'
                                  : 'bg-amber-500 text-white font-bold';

                              return (
                                <AccordionItem key={mat.matCode} value={mat.matCode} className="border rounded-md px-2">
                                  <AccordionTrigger className="hover:no-underline py-2">
                                    <div className="flex items-center justify-between w-full pr-3 text-left">
                                      <div className="flex flex-col items-start gap-0.5">
                                        <div className="flex items-center gap-2">
                                          <span className="font-mono font-bold text-xs">{mat.matCode}</span>
                                          <Badge className={`text-[9px] py-0 px-1.5 font-bold ${worstBadgeClass}`}>
                                            {worstLabel}
                                          </Badge>
                                        </div>
                                        {/* FASE 46: Sostituzione Descrizione con Data Critica (First Needed Date) */}
                                        {mat.criticalDateFormatted ? (
                                          <div className="flex items-center gap-1.5 mt-0.5">
                                            <span className={cn(
                                              "text-[10.5px] font-mono flex items-center gap-1",
                                              mat.isCriticalDateUrgent
                                                ? "text-red-600 dark:text-red-400 font-bold"
                                                : "text-muted-foreground font-medium"
                                            )}>
                                              <span>Richiesto per il: <strong className={cn(mat.isCriticalDateUrgent && "underline underline-offset-2")}>{mat.criticalDateFormatted}</strong></span>
                                            </span>
                                            {mat.isCriticalDateUrgent && (
                                              <span className="text-[9px] uppercase tracking-wider bg-red-600 text-white dark:bg-red-500/20 dark:text-red-300 px-1 py-0.2 rounded-xs font-extrabold animate-pulse">
                                                URGENTE
                                              </span>
                                            )}
                                          </div>
                                        ) : (
                                          <span className="text-[10px] text-muted-foreground font-normal mt-0.5">
                                            Data non specificata
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-[10px] font-mono flex items-center gap-1.5">
                                        {mat.countRed > 0 && (
                                          <span className="text-red-500 font-bold">{mat.countRed} mancanti</span>
                                        )}
                                        {mat.countSupplierLate > 0 && (
                                          <span className="text-red-600 dark:text-red-400 font-bold">{mat.countSupplierLate} ritardo forn.</span>
                                        )}
                                        {mat.countExpediteNeeded > 0 && (
                                          <span className="text-amber-500 font-bold">{mat.countExpediteNeeded} da anticipare</span>
                                        )}
                                        {mat.countLate > 0 && mat.countSupplierLate === 0 && mat.countExpediteNeeded === 0 && (
                                          <span className="text-amber-500 font-bold">{mat.countLate} in ritardo</span>
                                        )}
                                        <span className="text-muted-foreground">su {mat.entriesWithVisual.length}</span>
                                      </div>
                                    </div>
                                  </AccordionTrigger>
                                  <AccordionContent className="pt-1 pb-2 space-y-2 text-xs">
                                    {mat.entriesWithVisual.map(({ entry, job, visualStatus }, idx) => (
                                      <div
                                        key={idx}
                                        className={cn(
                                          "p-2.5 rounded-md border text-[11px] space-y-1.5 transition-colors",
                                          visualStatus === 'RED' || visualStatus === 'SUPPLIER_LATE'
                                            ? "border-red-200 bg-red-50/40 dark:border-red-900/50 dark:bg-red-950/20"
                                            : visualStatus === 'EXPEDITE_NEEDED' || visualStatus === 'LATE'
                                              ? "border-amber-200 bg-amber-50/40 dark:border-amber-900/50 dark:bg-amber-950/20"
                                              : visualStatus === 'ORDERED'
                                                ? "border-indigo-200 bg-indigo-50/30 dark:border-indigo-900/40 dark:bg-indigo-950/15"
                                                : "border-border bg-muted/20 text-muted-foreground"
                                        )}
                                      >
                                        <div className="flex items-center justify-between font-mono">
                                          <div className="flex items-center gap-1.5">
                                            <span className={cn(
                                              "font-bold",
                                              visualStatus === 'RED' || visualStatus === 'SUPPLIER_LATE' ? "text-red-700 dark:text-red-300" :
                                                visualStatus === 'EXPEDITE_NEEDED' || visualStatus === 'LATE' ? "text-amber-700 dark:text-amber-300" :
                                                  visualStatus === 'ORDERED' ? "text-indigo-700 dark:text-indigo-300" :
                                                    "text-foreground"
                                            )}>
                                              {job?.ordinePF || entry.jobId}
                                            </span>
                                            {job && (
                                              <Badge variant="outline" className="text-[9px] py-0 px-1 font-bold">
                                                {getJobDepartmentGroup(job)}
                                              </Badge>
                                            )}
                                          </div>
                                          <span className="text-muted-foreground truncate max-w-[150px]">{job?.cliente}</span>
                                        </div>

                                        <div className="flex items-center justify-between text-[10px]">
                                          <span>
                                            Data Cons: <strong className="text-foreground">{job?.dataConsegnaFinale ? formatDateForDisplay(job.dataConsegnaFinale) : 'N/D'}</strong>
                                          </span>
                                          <div className="flex items-center gap-1.5">
                                            <span className={cn(
                                              "font-bold uppercase text-[9px] px-1.5 py-0.2 rounded-xs",
                                              visualStatus === 'RED' || visualStatus === 'SUPPLIER_LATE'
                                                ? "bg-red-500/20 text-red-700 dark:text-red-300"
                                                : visualStatus === 'EXPEDITE_NEEDED' || visualStatus === 'LATE'
                                                  ? "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                                                  : visualStatus === 'ORDERED'
                                                    ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-400"
                                                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                            )}>
                                              {visualStatus === 'RED'
                                                ? '🔴 Mancante'
                                                : visualStatus === 'SUPPLIER_LATE'
                                                  ? '🔴 Ritardo Forn.'
                                                  : visualStatus === 'EXPEDITE_NEEDED'
                                                    ? '🟠 Da Anticipare'
                                                    : visualStatus === 'LATE'
                                                      ? '🟠 In Ritardo'
                                                      : visualStatus === 'ORDERED'
                                                        ? '💜 Ordinato'
                                                        : '🟢 Coperto'
                                              }
                                            </span>

                                            {/* FASE 44: Bottone Silenzia Allarme per singola commessa */}
                                            {job && (
                                              <Tooltip>
                                                <TooltipTrigger asChild>
                                                  <Button
                                                    size="icon"
                                                    variant="ghost"
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      handleMuteMaterial(job.id, mat.matCode);
                                                    }}
                                                    className="h-5 w-5 p-0 text-muted-foreground hover:text-red-600 hover:bg-red-500/15 dark:hover:text-red-400 rounded-sm"
                                                  >
                                                    <BellOff className="h-3 w-3" />
                                                  </Button>
                                                </TooltipTrigger>
                                                <TooltipContent side="top" className="text-xs">
                                                  Silenzia per questa commessa
                                                </TooltipContent>
                                              </Tooltip>
                                            )}
                                          </div>
                                        </div>

                                        <div className="flex items-center justify-between text-[11px] pt-1 border-t border-border/40 font-mono">
                                          <span className="text-muted-foreground text-[10.5px]">
                                            Fabbisogno: <strong className="text-foreground">{entry.requiredQty.toFixed(2)}</strong>
                                          </span>
                                          <span className={cn(
                                            "font-bold text-[11px]",
                                            visualStatus === 'RED' || visualStatus === 'SUPPLIER_LATE'
                                              ? "text-red-600 dark:text-red-400"
                                              : visualStatus === 'EXPEDITE_NEEDED' || visualStatus === 'LATE'
                                                ? "text-amber-600 dark:text-amber-400"
                                                : visualStatus === 'ORDERED'
                                                  ? "text-indigo-600 dark:text-indigo-400"
                                                  : "text-emerald-600 dark:text-emerald-400"
                                          )}>
                                            Stock Proiettato: {entry.projectedBalance.toFixed(2)}
                                          </span>
                                        </div>

                                        {entry.details.length > 0 && (
                                          <div className="text-[9.5px] text-muted-foreground/80 leading-tight">
                                            {entry.details.filter(d => !d.startsWith(' [DBG:') && !d.startsWith('Fabbisogno:')).join(' • ')}
                                          </div>
                                        )}
                                      </div>
                                    ))}
                                  </AccordionContent>
                                </AccordionItem>
                              );
                            })}
                          </Accordion>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Sezione Separata "Sotto Controllo" (Materiali coperte da PO nei tempi corretti) */}
                  {classifiedMRPAlarms.underControlCount > 0 && (
                    <div className="mt-8 pt-4 border-t border-dashed">
                      <Accordion type="single" collapsible className="w-full">
                        <AccordionItem value="sotto-controllo-prog" className="border-indigo-200/60 dark:border-indigo-900/50 bg-indigo-50/20 dark:bg-indigo-950/20 rounded-lg px-2.5 border">
                          <AccordionTrigger className="hover:no-underline py-2.5">
                            <div className="flex items-center justify-between w-full pr-2 text-left">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300">
                                  💜 Sotto Controllo (In Arrivo nei Tempi)
                                </span>
                                <Badge className="bg-indigo-500 text-white text-[10px] font-bold py-0 px-1.5">
                                  {classifiedMRPAlarms.underControlCount}
                                </Badge>
                              </div>
                              <span className="text-[11px] text-muted-foreground">
                                Coperte da ordini fornitore
                              </span>
                            </div>
                          </AccordionTrigger>
                          <AccordionContent className="pt-2 pb-4">
                            <p className="text-xs text-muted-foreground mb-3">
                              Questi materiali non costituiscono allarme: tutti i fabbisogni sono coperti da ordini fornitore con data di consegna allineata al piano di produzione.
                            </p>
                            <div className="space-y-4">
                              {classifiedMRPAlarms.groupedUnderControl.map(({ category, materials }) => (
                                <div key={category}>
                                  <div className="text-[11px] font-bold text-muted-foreground uppercase mb-1.5 tracking-wider">{category}</div>
                                  <div className="space-y-1.5">
                                    {materials.map(mat => (
                                      <div key={mat.matCode} className="p-2 rounded border border-indigo-100 dark:border-indigo-900/40 bg-card text-xs flex justify-between items-center">
                                        <div>
                                          <span className="font-bold text-indigo-900 dark:text-indigo-200 mr-2">{mat.matCode}</span>
                                          {mat.criticalDateFormatted ? (
                                            <span className="text-muted-foreground text-[11px] font-mono">
                                              In arrivo per il: <strong>{mat.criticalDateFormatted}</strong>
                                            </span>
                                          ) : (
                                            <span className="text-muted-foreground text-[11px]">{mat.materialName}</span>
                                          )}
                                        </div>
                                        <Badge className="bg-indigo-500 text-white text-[9px] py-0 px-1.5 font-bold">
                                          ORDINATO ({mat.entriesWithVisual.length})
                                        </Badge>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    </div>
                  )}

                  {/* FASE 44: Sezione Accordion "Allarmi Silenziati (Gestiti offline)" */}
                  {classifiedMRPAlarms.mutedCount > 0 && (
                    <div className="mt-6 pt-4 border-t border-dashed">
                      <Accordion type="single" collapsible className="w-full">
                        <AccordionItem value="allarmi-silenziati-prog" className="border-slate-300 dark:border-slate-700 bg-slate-100/50 dark:bg-slate-800/30 rounded-lg px-2.5 border">
                          <AccordionTrigger className="hover:no-underline py-2.5">
                            <div className="flex items-center justify-between w-full pr-2 text-left">
                              <div className="flex items-center gap-2">
                                <BellOff className="h-4 w-4 text-slate-500" />
                                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                                  Allarmi Silenziati (Gestiti offline)
                                </span>
                                <Badge variant="secondary" className="text-[10px] font-bold py-0 px-1.5">
                                  {classifiedMRPAlarms.mutedCount}
                                </Badge>
                              </div>
                              <span className="text-[11px] text-muted-foreground">
                                Allarmi esclusi manualmente
                              </span>
                            </div>
                          </AccordionTrigger>
                          <AccordionContent className="pt-2 pb-4">
                            <p className="text-[11px] text-muted-foreground mb-3">
                              Questi fabbisogni sono stati silenziati specificamente per la singola commessa indicata (es. prelievo manuale già effettuato). Non incidono sul conteggio allarmi globale.
                            </p>
                            <div className="space-y-2">
                              {classifiedMRPAlarms.mutedAlarms.map((item, idx) => (
                                <div
                                  key={`${item.jobId}-${item.matCode}-${idx}`}
                                  className="p-2.5 rounded-md border border-slate-200 dark:border-slate-700/60 bg-card text-xs flex justify-between items-center gap-3"
                                >
                                  <div className="space-y-1 min-w-0 flex-1">
                                    <div className="flex items-center gap-2 font-mono">
                                      <span className="font-bold text-foreground truncate max-w-[150px]">
                                        {item.job?.ordinePF || item.jobId}
                                      </span>
                                      {item.job && (
                                        <Badge variant="outline" className="text-[9px] py-0 px-1 font-bold">
                                          {getJobDepartmentGroup(item.job)}
                                        </Badge>
                                      )}
                                      <span className="text-muted-foreground text-[10px] truncate max-w-[120px]">
                                        {item.job?.cliente}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2 font-mono text-[11px]">
                                      <span className="font-bold text-blue-600 dark:text-blue-400">
                                        {item.matCode}
                                      </span>
                                      {item.materialName && (
                                        <span className="text-muted-foreground text-[10px] truncate max-w-[180px]">
                                          {item.materialName}
                                        </span>
                                      )}
                                    </div>
                                    {item.jobDate && (
                                      <div className="text-[10px] text-muted-foreground">
                                        Data Cons: <strong className="text-foreground">{formatDateForDisplay(item.jobDate)}</strong>
                                        {item.requiredQty > 0 && (
                                          <span className="ml-2">Fabbisogno: {item.requiredQty.toFixed(2)}</span>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => handleUnmuteMaterial(item.jobId, item.matCode)}
                                    className="h-7 text-xs gap-1 border-blue-500/30 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 shrink-0"
                                  >
                                    <Bell className="h-3.5 w-3.5" />
                                    <span>Riattiva</span>
                                  </Button>
                                </div>
                              ))}
                            </div>
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    </div>
                  )}
                </div>
              </SheetContent>
            </Sheet>

            {/* 2. Nuova Commessa Rapida (SmartJobModal) */}
            <Button
              size="sm"
              onClick={() => setIsSmartJobOpen(true)}
              className="h-8 text-xs gap-1.5 bg-blue-600 hover:bg-blue-700 text-white shadow-xs"
            >
              <Zap className="h-3.5 w-3.5" />
              <span>+ Commessa Rapida</span>
            </Button>

            {/* 2. Smart Paste Commesse (Import Excel da testo) */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsSmartPasteOpen(true)}
              className="h-8 text-xs gap-1.5 border-primary/30 text-primary hover:bg-primary/5"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Smart Paste</span>
            </Button>

            {/* 3. Importa Excel (File nativo .xlsx / .xls con validazione completa) */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsExcelImportOpen(true)}
              className="h-8 text-xs gap-1.5 border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-400 dark:hover:bg-emerald-950/30"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>Importa Excel</span>
            </Button>

            {/* 4. Nuova Commessa Manuale */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsManualCreateOpen(true)}
              className="h-8 text-xs gap-1.5"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              <span>+ Manuale</span>
            </Button>

            {/* 5. Scarica Report Excel (Dropdown Settimane e Reparti) */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isExportingReport}
                  className="h-8 text-xs gap-1.5 border-blue-300 text-blue-700 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-400 dark:hover:bg-blue-950/30 shadow-xs"
                >
                  {isExportingReport ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                  ) : (
                    <Download className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                  )}
                  <span>Scarica Report</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="text-blue-600 dark:text-blue-400 uppercase tracking-tighter font-black text-xs">
                  Scarica Report Excel
                </DropdownMenuLabel>
                <DropdownMenuSeparator />

                {/* SETTIMANA CORRENTE */}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="cursor-pointer">
                    <Calendar className="mr-2 h-4 w-4 text-blue-500" />
                    <span>Settimana Corrente (W{reportCurrentIsoWeek})</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent className="w-56">
                      <DropdownMenuItem
                        className="cursor-pointer font-bold focus:bg-blue-600 focus:text-white"
                        onClick={() => handleExportReport('current', 'ALL')}
                      >
                        TUTTI I REPARTI (Combinato)
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="cursor-pointer focus:bg-orange-600 focus:text-white"
                        onClick={() => handleExportReport('current', 'CP')}
                      >
                        CONNESSIONI PICCOLE (CP)
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="cursor-pointer focus:bg-emerald-600 focus:text-white"
                        onClick={() => handleExportReport('current', 'CG')}
                      >
                        CONNESSIONI GRANDI (CG)
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="cursor-pointer focus:bg-sky-600 focus:text-white"
                        onClick={() => handleExportReport('current', 'BF')}
                      >
                        REPARTO BARRE (BF)
                      </DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                {/* SETTIMANA PROSSIMA */}
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="cursor-pointer">
                    <Calendar className="mr-2 h-4 w-4 text-indigo-400 opacity-80" />
                    <span>Settimana Prossima (W{reportNextIsoWeek})</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent className="w-56">
                      <DropdownMenuItem
                        className="cursor-pointer font-bold focus:bg-blue-600 focus:text-white"
                        onClick={() => handleExportReport('next', 'ALL')}
                      >
                        TUTTI I REPARTI (Combinato)
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="cursor-pointer focus:bg-orange-600 focus:text-white"
                        onClick={() => handleExportReport('next', 'CP')}
                      >
                        CONNESSIONI PICCOLE (CP)
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="cursor-pointer focus:bg-emerald-600 focus:text-white"
                        onClick={() => handleExportReport('next', 'CG')}
                      >
                        CONNESSIONI GRANDI (CG)
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="cursor-pointer focus:bg-sky-600 focus:text-white"
                        onClick={() => handleExportReport('next', 'BF')}
                      >
                        REPARTO BARRE (BF)
                      </DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>

                <DropdownMenuSeparator />

                {/* DUE SETTIMANE COMBINATE */}
                <DropdownMenuLabel className="text-[10px] text-muted-foreground uppercase py-1 px-2 font-black tracking-widest">
                  Due Settimane Combinate
                </DropdownMenuLabel>
                <DropdownMenuItem
                  className="cursor-pointer font-bold focus:bg-blue-600 focus:text-white"
                  onClick={() => handleExportReport('both', 'ALL')}
                >
                  <FileSpreadsheet className="mr-2 h-4 w-4 text-blue-500" />
                  TUTTI I REPARTI (Totale)
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-pointer focus:bg-orange-600 focus:text-white"
                  onClick={() => handleExportReport('both', 'CP')}
                >
                  <FileSpreadsheet className="mr-2 h-4 w-4 text-orange-500" />
                  CONNESSIONI PICCOLE (CP)
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-pointer focus:bg-emerald-600 focus:text-white"
                  onClick={() => handleExportReport('both', 'CG')}
                >
                  <FileSpreadsheet className="mr-2 h-4 w-4 text-emerald-500" />
                  CONNESSIONI GRANDI (CG)
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="cursor-pointer focus:bg-sky-600 focus:text-white"
                  onClick={() => handleExportReport('both', 'BF')}
                >
                  <FileSpreadsheet className="mr-2 h-4 w-4 text-sky-500" />
                  REPARTO BARRE (BF)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Spia Cartella Predefinita Disegni PC (FASE 115-TER) */}
            <LocalDrawingToolbarIndicator />

            {/* Ricalcola MRP (FASE 37) */}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleRecalculateMRP()}
              disabled={isRecalculatingMrp || isRefreshing}
              className="h-8 text-xs gap-1.5 px-3 border-amber-500/30 hover:border-amber-500/60 bg-amber-500/5 hover:bg-amber-500/10 text-amber-500 dark:text-amber-400 font-semibold transition-all shadow-sm"
              title="Forza rilettura completa stock, ordini fornitore e ricalcola semafori MRP"
            >
              {isRecalculatingMrp ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-500" />
              ) : (
                <Calculator className="h-3.5 w-3.5 text-amber-500" />
              )}
              <span>{isRecalculatingMrp ? 'Ricalcolo...' : 'Ricalcola MRP'}</span>
            </Button>
          </div>
        </div>

        {/* =========================================================================
            TOP BAR: TAB REPARTI (4 MACRO-GRUPPI)
        ========================================================================== */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 border-b no-scrollbar">
          {MACRO_DEPARTMENTS.map((dept) => {
            const isActive = selectedDept === dept.code;
            const count = deptCounts[dept.code];
            const tabTooltip =
              dept.code === 'MAG'
                ? `MAG: ${count} commesse uniche con almeno un'attività aperta (Preparazione o Finitura) nel periodo — una commessa può comparire in entrambe le sotto-code`
                : `${dept.label}: ${count} commesse uniche nel periodo`;
            return (
              <button
                key={dept.code}
                onClick={() => setSelectedDept(dept.code)}
                title={tabTooltip}
                className={`flex items-center gap-2 px-3 py-1 rounded-md text-xs font-semibold tracking-wider transition-all whitespace-nowrap ${isActive
                    ? 'bg-primary text-primary-foreground shadow-xs font-bold'
                    : 'bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
              >
                <span>{dept.label}</span>
                <span className={`text-[10px] px-1.5 py-0 rounded-full font-mono font-bold ${isActive ? 'bg-primary-foreground/20 text-primary-foreground' : 'bg-muted-foreground/20 text-muted-foreground'
                  }`}>
                  {dept.code === 'MAG' ? `${count} comm.` : count}
                </span>
              </button>
            );
          })}
        </div>

        {/* =========================================================================
            1. MACRO-SWITCH DI VISUALIZZAZIONE: VISTA PER SETTIMANA vs VISTA GLOBALE
        ========================================================================== */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-muted/40 p-1.5 rounded-lg border shadow-2xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setViewMode('settimana')}
              className={cn(
                "flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-bold transition-all border cursor-pointer",
                viewMode === 'settimana'
                  ? "bg-primary text-primary-foreground border-primary shadow-xs"
                  : "bg-background/80 text-muted-foreground border-border hover:bg-background hover:text-foreground"
              )}
            >
              <Calendar className="h-3.5 w-3.5" />
              <span>Vista per Settimana</span>
              {!showAllWeeks && (
                <span className={cn(
                  "text-[10px] px-1.5 py-0 rounded-full font-mono font-bold",
                  viewMode === 'settimana' ? "bg-primary-foreground/20 text-primary-foreground" : "bg-muted text-muted-foreground"
                )}>
                  Sett. {selectedWeekNumber}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setViewMode('globale')}
              className={cn(
                "flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-bold transition-all border cursor-pointer",
                viewMode === 'globale'
                  ? "bg-primary text-primary-foreground border-primary shadow-xs"
                  : "bg-background/80 text-muted-foreground border-border hover:bg-background hover:text-foreground"
              )}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Vista Globale</span>
              <span className={cn(
                "text-[10px] px-1.5 py-0 rounded-full font-mono font-bold",
                viewMode === 'globale' ? "bg-primary-foreground/20 text-primary-foreground" : "bg-muted text-muted-foreground"
              )}>
                {globalTabCounts.pianificate + globalTabCounts.avviate + (hasFetchedConcluse ? globalTabCounts.concluse : 0)}
              </span>
            </button>
          </div>

          <div className="text-[11px] text-muted-foreground flex items-center gap-2 px-1 flex-wrap">
            {selectedDept === 'MAG' ? (
              <span>Vista coordinata Magazzino su commessa madre (Preparazione su Data Fine Prep. · Finitura &amp; Imballo su Data Consegna)</span>
            ) : viewMode === 'settimana' ? (
              <span>Visualizzazione a secchielli di carico settimanale con bilancio ore</span>
            ) : (
              <span>Panoramica complessiva aziendale per stato (Pianificate, Avviate, Concluse)</span>
            )}
            {(selectedDept === 'MAG' || viewMode === 'globale') && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsWorkloadReportOpen(true)}
                className="h-7 px-2.5 text-xs font-bold gap-1.5 border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 hover:border-indigo-500/60 transition-colors shrink-0 cursor-pointer"
                title="Apri Report & Simulatore Carichi con festività italiane e What-If"
              >
                <BarChart3 className="h-3.5 w-3.5" />
                <span>Report &amp; Simulatore</span>
              </Button>
            )}
          </div>
        </div>

        {/* =========================================================================
            2 & 3. VISTA GLOBALE (3 SUB-TAB SSoT + LAZY LOADING) vs VISTA PER SETTIMANA
        ========================================================================== */}
        {viewMode === 'globale' ? (
          <div className="space-y-2">
            {/* 3 Sotto-Tab SSoT: PIANIFICATE, AVVIATE, CONCLUSE + RICERCA */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 bg-card border rounded-md px-3 py-1.5 shadow-2xs">
              <div className="flex items-center gap-2 flex-wrap">
                {/* TAB 1: PIANIFICATE */}
                <button
                  type="button"
                  onClick={() => handleSelectGlobalTab('PIANIFICATE')}
                  className={cn(
                    "flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-bold transition-all border cursor-pointer",
                    globalTab === 'PIANIFICATE'
                      ? "bg-blue-600 text-white border-blue-600 shadow-xs"
                      : "bg-muted/30 text-muted-foreground border-transparent hover:bg-muted hover:text-foreground"
                  )}
                  title="Mostra solo le commesse con stato Pianificata"
                >
                  <Clock className="h-3.5 w-3.5" />
                  <span>PIANIFICATE</span>
                  <span className={cn(
                    "text-[10px] px-1.5 py-0 rounded-full font-mono font-bold",
                    globalTab === 'PIANIFICATE' ? "bg-white/20 text-white" : "bg-muted text-muted-foreground"
                  )}>
                    {globalTabCounts.pianificate}
                  </span>
                </button>

                {/* TAB 2: AVVIATE (In Produzione + Completato Prod.) */}
                <button
                  type="button"
                  onClick={() => handleSelectGlobalTab('AVVIATE')}
                  className={cn(
                    "flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-bold transition-all border cursor-pointer",
                    globalTab === 'AVVIATE'
                      ? "bg-amber-600 text-white border-amber-600 shadow-xs"
                      : "bg-muted/30 text-muted-foreground border-transparent hover:bg-muted hover:text-foreground"
                  )}
                  title="Mostra le commesse In Produzione e Completato Prod. (attive fisicamente in azienda)"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>AVVIATE</span>
                  <span className={cn(
                    "text-[10px] px-1.5 py-0 rounded-full font-mono font-bold",
                    globalTab === 'AVVIATE' ? "bg-white/20 text-white" : "bg-muted text-muted-foreground"
                  )}>
                    {globalTabCounts.avviate}
                  </span>
                </button>

                {/* TAB 3: CONCLUSE (Spedito / Chiuso) - Lazy Loading */}
                <button
                  type="button"
                  onClick={() => handleSelectGlobalTab('CONCLUSE')}
                  disabled={isLoadingConcluse}
                  className={cn(
                    "flex items-center gap-2 px-3.5 py-1.5 rounded-md text-xs font-bold transition-all border cursor-pointer",
                    globalTab === 'CONCLUSE'
                      ? "bg-slate-700 text-white border-slate-700 shadow-xs"
                      : "bg-muted/30 text-muted-foreground border-transparent hover:bg-muted hover:text-foreground"
                  )}
                  title="Mostra le commesse Spedite o concluse definitivamente (Lazy Loading da Firestore)"
                >
                  {isLoadingConcluse ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  ) : (
                    <Truck className="h-3.5 w-3.5" />
                  )}
                  <span>CONCLUSE</span>
                  <span className={cn(
                    "text-[10px] px-1.5 py-0 rounded-full font-mono font-bold",
                    globalTab === 'CONCLUSE' ? "bg-white/20 text-white" : "bg-muted text-muted-foreground"
                  )}>
                    {!hasFetchedConcluse ? (isLoadingConcluse ? 'Caricamento...' : 'Scarica') : globalTabCounts.concluse}
                  </span>
                </button>
              </div>

              {/* Ricerca Rapida e Filtro Stato */}
              <div className="flex items-center gap-2 w-full md:w-auto flex-wrap md:flex-nowrap">
                <Button
                  type="button"
                  variant={onlyLive ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setOnlyLive((prev) => !prev)}
                  title="Filtra solo le commesse con fasi attualmente LIVE in officina"
                  className={cn(
                    'h-7 text-xs px-2.5 gap-1.5 shrink-0 cursor-pointer transition-colors',
                    onlyLive
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                      : 'bg-background hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-300'
                  )}
                >
                  <span
                    className={cn(
                      'h-2 w-2 rounded-full shrink-0',
                      onlyLive
                        ? 'bg-white animate-pulse'
                        : liveCountInCurrentView > 0
                          ? 'bg-emerald-500 animate-pulse'
                          : 'bg-muted-foreground/40'
                    )}
                  />
                  <span className="font-semibold">LIVE</span>
                  <span
                    className={cn(
                      'text-[10px] px-1.5 py-0 rounded-full font-mono font-bold',
                      onlyLive
                        ? 'bg-white/20 text-white'
                        : liveCountInCurrentView > 0
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-muted text-muted-foreground'
                    )}
                  >
                    {liveCountInCurrentView}
                  </span>
                </Button>

                <Select value={statusFilter} onValueChange={(val: StatusFilterOption) => setStatusFilter(val)}>
                  <SelectTrigger
                    className={cn(
                      "h-7 text-xs w-[165px] shrink-0 bg-background",
                      selectedDept === 'MAG' && statusFilter !== 'ALL' && "border-amber-500/60"
                    )}
                    title={
                      selectedDept === 'MAG'
                        ? "Stato Commessa (generale): filtra lo stato della commessa madre, non la sotto-coda interna MAG"
                        : "Filtra le commesse per Stato Commessa"
                    }
                  >
                    <SelectValue placeholder="Stato Commessa" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL" className="text-xs">Stato Comm.: Tutti</SelectItem>
                    <SelectItem value="Pianificata" className="text-xs text-blue-600 dark:text-blue-400 font-medium">Pianificata</SelectItem>
                    <SelectItem value="In Produzione" className="text-xs text-amber-600 dark:text-amber-400 font-medium">In Produzione</SelectItem>
                    <SelectItem value="Completato Prod." className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">Completato Prod.</SelectItem>
                    <SelectItem value="Spedita" className="text-xs text-purple-600 dark:text-purple-400 font-medium">Spedita</SelectItem>
                  </SelectContent>
                </Select>

                <div className="relative w-full md:w-64">
                  <Search className="absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    type="text"
                    placeholder="Cerca PF, cliente, articolo, ODL..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-7 h-7 text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Header Riassuntivo Vista Globale */}
            {globalTab === 'CONCLUSE' && !hasFetchedConcluse ? (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-md p-3.5 text-center flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
                <div className="text-left space-y-0.5">
                  <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 font-bold text-xs">
                    <Truck className="h-4 w-4" />
                    <span>Storico Commesse Concluse (Lazy Loading Attivo)</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Per ottimizzare le letture su Firestore, lo storico delle commesse completate e spedite viene scaricato solo su richiesta.
                  </p>
                </div>
                <Button
                  onClick={() => handleSelectGlobalTab('CONCLUSE')}
                  disabled={isLoadingConcluse}
                  size="sm"
                  className="gap-2 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold shrink-0 shadow-xs cursor-pointer"
                >
                  {isLoadingConcluse ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Scaricamento da Firestore...</span>
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" />
                      <span>Scarica Storico Concluse</span>
                    </>
                  )}
                </Button>
              </div>
            ) : (
              <div className="bg-card border rounded-md px-3 py-2 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Badge variant="outline" className={cn(
                    "text-xs px-2 py-0.5 font-bold",
                    globalTab === 'PIANIFICATE' ? "border-blue-500/40 text-blue-600 bg-blue-500/10" :
                      globalTab === 'AVVIATE' ? "border-amber-500/40 text-amber-600 bg-amber-500/10" :
                        "border-slate-500/40 text-slate-700 dark:text-slate-300 bg-slate-500/10"
                  )}>
                    {globalTab === 'PIANIFICATE' && 'Commesse Pianificate'}
                    {globalTab === 'AVVIATE' && 'Commesse Avviate in Produzione'}
                    {globalTab === 'CONCLUSE' && 'Commesse Concluse / Spedite'}
                  </Badge>
                  <span className="text-xs text-muted-foreground hidden lg:inline">
                    {globalTab === 'PIANIFICATE' && 'Commesse confermate in attesa di emissione e stampa ODL.'}
                    {globalTab === 'AVVIATE' && 'Commesse attive fisicamente in azienda (In Lavorazione o Completate a bordo macchina).'}
                    {globalTab === 'CONCLUSE' && 'Commesse consegnate, spedite al cliente o archiviate a storico.'}
                  </span>
                </div>

                <div className="flex items-center gap-4 text-xs font-mono">
                  <div>
                    <span className="text-muted-foreground text-[10px] uppercase font-sans font-semibold block leading-none">
                      Commesse
                    </span>
                    <span className="font-bold text-sm text-foreground mt-0.5 block">
                      {dynamicViewSummary.visibleCount}
                    </span>
                  </div>
                  <div className="border-l pl-4">
                    <span className="text-muted-foreground text-[10px] uppercase font-sans font-semibold block leading-none">
                      Pezzi Totali
                    </span>
                    <span className="font-bold text-sm text-foreground mt-0.5 block">
                      {dynamicViewSummary.visibleTotalPieces.toLocaleString('it-IT')}
                    </span>
                  </div>
                  <div className="border-l pl-4">
                    <span className="text-muted-foreground text-[10px] uppercase font-sans font-semibold block leading-none">
                      {selectedDept === 'MAG'
                        ? magSubView === 'FINISHING'
                          ? 'Ore Finitura MAG'
                          : 'Ore Prep. MAG'
                        : 'Ore Previste'}
                    </span>
                    <span className="font-bold text-sm text-foreground mt-0.5 block">
                      {(selectedDept === 'MAG'
                        ? magVisibleGlobalHours
                        : dynamicViewSummary.visibleTotalHours
                      ).toFixed(1)}{' '}
                      h
                    </span>
                  </div>
                </div>
              </div>
            )}

            {selectedDept === 'MAG' && hasFetchedConcluse === false && globalTab === 'CONCLUSE' ? null : (
              selectedDept === 'MAG' && (
                <MagProgrammingHeader
                  subView={magSubView}
                  onChangeSubView={setMagSubView}
                  filter={magFilter}
                  onChangeFilter={setMagFilter}
                  summary={magBuckets.summary}
                  visibleCount={sortedAndFilteredJobs.length}
                  selectedWeekLabel="Vista Globale"
                  hasActiveFilters={hasActiveUiFilter}
                  onResetFilters={handleResetUiFilters}
                />
              )
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {/* WEEK SELECTOR + RICERCA RAPIDA */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 bg-card border rounded-md px-3 py-1.5 shadow-2xs">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="flex items-center border rounded-md bg-background shadow-2xs">
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={handlePrevWeek}
                    disabled={showAllWeeks}
                    className="h-7 w-7 rounded-r-none"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <div className="px-2.5 text-xs font-bold tracking-tight text-center min-w-[155px]">
                    {showAllWeeks ? (
                      <span className="text-amber-600 font-semibold">Tutte le Settimane</span>
                    ) : (
                      <div>
                        <span className="text-foreground">Settimana {selectedWeekNumber} / {selectedYear}</span>
                        <span className="block text-[10px] font-normal text-muted-foreground leading-tight">
                          {weekInterval.label}
                        </span>
                      </div>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={handleNextWeek}
                    disabled={showAllWeeks}
                    className="h-7 w-7 rounded-l-none"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>

                <Button
                  variant={!showAllWeeks ? "secondary" : "ghost"}
                  size="sm"
                  onClick={handleCurrentWeek}
                  className="h-7 text-xs px-2"
                >
                  Questa Settimana
                </Button>

                <Select
                  value={`${selectedYear}-W${selectedWeekNumber}`}
                  onValueChange={(val) => {
                    const opt = weekOptions.find((o) => o.value === val);
                    if (opt) {
                      setCurrentDateReference(opt.date);
                      setShowAllWeeks(false);
                    }
                  }}
                >
                  <SelectTrigger className="h-7 text-xs w-[175px]">
                    <SelectValue placeholder="Salta a..." />
                  </SelectTrigger>
                  <SelectContent>
                    {weekOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-xs">
                        {opt.label}
                      </SelectItem>
                    ))}
                    {!weekOptions.some((o) => o.value === `${selectedYear}-W${selectedWeekNumber}`) && (
                      <SelectItem value={`${selectedYear}-W${selectedWeekNumber}`} className="text-xs">
                        Sett. {selectedWeekNumber} / {selectedYear}
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>

                <Button
                  variant={showAllWeeks ? "default" : "outline"}
                  size="sm"
                  onClick={() => setShowAllWeeks(!showAllWeeks)}
                  className="h-7 text-xs px-2"
                >
                  {showAllWeeks ? "Usa Secchiello" : "Tutte le Settimane"}
                </Button>
              </div>

              <div className="flex items-center gap-2 w-full md:w-auto flex-wrap md:flex-nowrap">
                <Button
                  type="button"
                  variant={onlyLive ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setOnlyLive((prev) => !prev)}
                  title="Filtra solo le commesse con fasi attualmente LIVE in officina"
                  className={cn(
                    'h-7 text-xs px-2.5 gap-1.5 shrink-0 cursor-pointer transition-colors',
                    onlyLive
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600'
                      : 'bg-background hover:bg-emerald-500/10 hover:text-emerald-700 dark:hover:text-emerald-300'
                  )}
                >
                  <span
                    className={cn(
                      'h-2 w-2 rounded-full shrink-0',
                      onlyLive
                        ? 'bg-white animate-pulse'
                        : liveCountInCurrentView > 0
                          ? 'bg-emerald-500 animate-pulse'
                          : 'bg-muted-foreground/40'
                    )}
                  />
                  <span className="font-semibold">LIVE</span>
                  <span
                    className={cn(
                      'text-[10px] px-1.5 py-0 rounded-full font-mono font-bold',
                      onlyLive
                        ? 'bg-white/20 text-white'
                        : liveCountInCurrentView > 0
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-muted text-muted-foreground'
                    )}
                  >
                    {liveCountInCurrentView}
                  </span>
                </Button>

                <Select value={statusFilter} onValueChange={(val: StatusFilterOption) => setStatusFilter(val)}>
                  <SelectTrigger
                    className={cn(
                      "h-7 text-xs w-[165px] shrink-0 bg-background",
                      selectedDept === 'MAG' && statusFilter !== 'ALL' && "border-amber-500/60"
                    )}
                    title={
                      selectedDept === 'MAG'
                        ? "Stato Commessa (generale): filtra lo stato della commessa madre, non la sotto-coda interna MAG"
                        : "Filtra le commesse per Stato Commessa"
                    }
                  >
                    <SelectValue placeholder="Stato Commessa" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL" className="text-xs">Stato Comm.: Tutti</SelectItem>
                    <SelectItem value="Pianificata" className="text-xs text-blue-600 dark:text-blue-400 font-medium">Pianificata</SelectItem>
                    <SelectItem value="In Produzione" className="text-xs text-amber-600 dark:text-amber-400 font-medium">In Produzione</SelectItem>
                    <SelectItem value="Completato Prod." className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">Completato Prod.</SelectItem>
                    <SelectItem value="Spedita" className="text-xs text-purple-600 dark:text-purple-400 font-medium">Spedita</SelectItem>
                  </SelectContent>
                </Select>

                <div className="relative w-full md:w-64">
                  <Search className="absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    type="text"
                    placeholder="Cerca PF, cliente, articolo, ODL..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="pl-7 h-7 text-xs"
                  />
                </div>
              </div>
            </div>

            {/* FASE 126 & 126-TER: In tab MAG mostra MagProgrammingHeader con ore granulari e capacità settimanale MAG */}
            {selectedDept === 'MAG' ? (
              <MagProgrammingHeader
                subView={magSubView}
                onChangeSubView={setMagSubView}
                filter={magFilter}
                onChangeFilter={setMagFilter}
                summary={magBuckets.summary}
                visibleCount={sortedAndFilteredJobs.length}
                selectedWeekLabel={showAllWeeks ? 'Tutte le Settimane' : `Sett. ${selectedWeekNumber}/${selectedYear}`}
                isWeeklyView={true}
                weeklyCapacity={magWeeklyCapacitySummary}
                onOpenMagCapacityDrawer={() => handleOpenCapacityDrawer('MAG')}
                hasActiveFilters={hasActiveUiFilter}
                onResetFilters={handleResetUiFilters}
              />
            ) : (
            /* FASE 102 & FASE 122 — SPECCHIETTO 1: CRUSCOTTO CAPACITÀ REALE + PULSANTE DRAWER CAPACITÀ & ADDETTI */
            <div className="bg-card border rounded-md px-3 py-2 shadow-2xs flex flex-col gap-2">
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 flex-wrap text-xs">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleOpenCapacityDrawer()}
                    className="h-8 px-3 text-xs font-bold gap-1.5 border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-500/20 hover:border-blue-500/60 transition-colors shrink-0 cursor-pointer"
                    title={`Apri la scheda rapida Capacità & Addetti per la Sett. ${selectedWeekNumber}/${selectedYear}`}
                  >
                    <Users className="h-3.5 w-3.5" />
                    <span>Capacità &amp; Addetti</span>
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setIsWorkloadReportOpen(true)}
                    className="h-8 px-3 text-xs font-bold gap-1.5 border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 hover:border-indigo-500/60 transition-colors shrink-0 cursor-pointer"
                    title="Apri Report & Simulatore Carichi con festività italiane, chiusure e simulazione What-If"
                  >
                    <BarChart3 className="h-3.5 w-3.5" />
                    <span>Report &amp; Simulatore</span>
                  </Button>

                  {!showAllWeeks && primaryCapacity.departmentBreakdowns.length > 0 ? (
                    <div className="flex items-center flex-wrap gap-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mr-0.5">
                        Bilancio reparti produttivi:
                      </span>
                      {primaryCapacity.departmentBreakdowns.map((item) => {
                        const isActiveDeptTab = selectedDept === item.dept;
                        if (item.isCapacityUnconfigured) {
                          return (
                            <button
                              key={item.dept}
                              type="button"
                              onClick={() => handleOpenCapacityDrawer(item.dept)}
                              className={cn(
                                "inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-sans text-[11px] font-semibold transition-colors cursor-pointer",
                                "border-slate-500/35 bg-slate-500/10 text-muted-foreground hover:bg-slate-500/20 hover:text-foreground",
                                isActiveDeptTab && "ring-1 ring-primary/60"
                              )}
                              title={`${item.dept}: Capacità non configurata (0.0 h settimanali) · Carico aperto ${item.openLoadedHours.toFixed(1)}h (${item.openJobsCount} com.) · Clicca per configurare addetti e calendario su ${item.dept}`}
                            >
                              <Settings2 className="h-3 w-3 shrink-0" />
                              <span className="font-mono font-bold">{item.dept}:</span>
                              <span>Non config.</span>
                            </button>
                          );
                        }

                        const satText =
                          item.saturationPercent !== null
                            ? `${item.saturationPercent}%`
                            : item.isOverloaded
                              ? '>100%'
                              : '0%';
                        const balText = `${item.balanceHours >= 0 ? '+' : ''}${formatCompactHours(item.balanceHours)}`;
                        const chipClass =
                          item.isOverloaded || item.balanceHours < 0
                            ? "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400 hover:bg-red-500/20"
                            : (item.saturationPercent ?? 0) > 85
                              ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400 hover:bg-amber-500/20"
                              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/20";

                        return (
                          <button
                            key={item.dept}
                            type="button"
                            onClick={() => handleOpenCapacityDrawer(item.dept)}
                            className={cn(
                              "inline-flex items-center gap-1.5 px-2 py-0.5 rounded border font-mono text-[11px] font-semibold transition-colors cursor-pointer",
                              chipClass,
                              isActiveDeptTab && "ring-1 ring-primary/60"
                            )}
                            title={`${item.dept}: Disponibili residue ${item.availableHours.toFixed(1)}h (Sett. tot ${formatCompactHours(item.fullWeekHours)}) · Carico aperto ${item.openLoadedHours.toFixed(1)}h (${item.openJobsCount} com.) · Clicca per aprire la scheda Capacità & Addetti su ${item.dept}`}
                          >
                            <span className="font-bold">{item.dept}:</span>
                            <span>{satText}</span>
                            <span>({balText})</span>
                            {item.zeroHourOpenJobsCount > 0 && (
                              <span className="text-[10px] font-sans text-amber-600 dark:text-amber-400">
                                ⚠ {item.zeroHourOpenJobsCount} a 0h
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <Badge variant="outline" className="text-[10px] bg-muted/50 text-muted-foreground font-medium px-2 py-0.5">
                      Vista tutte le settimane · Clicca Capacità &amp; Addetti per modificare Sett. {selectedWeekNumber}/{selectedYear}
                    </Badge>
                  )}
                </div>

                {/* BOX KPI CAPACITÀ REALE (INSENSIBILE A RICERCA / FILTRO STATO / SELEZIONI) */}
                <div
                  className={cn(
                    "rounded-md px-3.5 py-1.5 shadow-md flex items-center divide-x transition-all duration-300 shrink-0",
                    "bg-slate-900 text-white divide-slate-700/80 border-2",
                    primaryCapacity.showAllWeeks || primaryCapacity.isCapacityUnconfigured
                      ? "border-slate-600 shadow-slate-900/20"
                      : primaryCapacity.isOverloaded
                        ? "border-red-500 shadow-red-500/20"
                        : (primaryCapacity.saturationPercent ?? 0) > 85
                          ? "border-amber-500 shadow-amber-500/20"
                          : "border-emerald-500 shadow-emerald-500/20"
                  )}
                  title="Cruscotto Capacità Reale: calcolato esclusivamente su Settimana + Reparto selezionati usando le sole commesse aperte (insensibile a ricerca, filtro stato o selezioni)."
                >
                  {!primaryCapacity.showAllWeeks && primaryCapacity.isCapacityUnconfigured ? (
                    <>
                      {/* Carico Aperto comunque visibile */}
                      <div
                        className="pr-3 text-left"
                        title={`Carico Aperto (${selectedDept === 'ALL' ? 'CP + CG + BF, MAG escluso' : selectedDept}): solo commesse aperte al 100% del tempo previsto; le commesse chiuse/spedite contribuiscono 0 h.`}
                      >
                        <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold leading-none flex items-center justify-between gap-1.5">
                          <span>Carico Aperto</span>
                          <span className="text-[9px] text-slate-400 font-normal">({primaryCapacity.openJobsCount} com.)</span>
                        </div>
                        <div className="text-sm font-mono font-black text-white mt-0.5 leading-tight">
                          {primaryCapacity.openLoadedHours.toFixed(1)}{" "}
                          <span className="text-[10px] font-normal text-slate-400">h</span>
                        </div>
                        {primaryCapacity.zeroHourOpenJobsCount > 0 && (
                          <div
                            className="text-[9px] font-sans font-semibold text-amber-400 leading-tight mt-0.5"
                            title={`${primaryCapacity.zeroHourOpenJobsCount} commesse aperte non hanno un tempo previsto valorizzato (0.0 h)`}
                          >
                            ⚠ {primaryCapacity.zeroHourOpenJobsCount} a 0h
                          </div>
                        )}
                      </div>

                      {/* Stato Neutro Cliccabile */}
                      <div className="pl-3 flex items-center">
                        <button
                          type="button"
                          onClick={() =>
                            handleOpenCapacityDrawer(
                              selectedDept === 'ALL' ? undefined : selectedDept
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-500/60 bg-slate-800/90 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors cursor-pointer"
                          title="Nessun addetto o calendario configurato per questa settimana (0.0 h settimanali). Clicca per aprire Capacità & Addetti."
                        >
                          <Settings2 className="h-3.5 w-3.5 text-slate-300 shrink-0" />
                          <span>Capacità non configurata</span>
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      {/* 1. DISPONIBILI (Residue + riferimento intera settimana) */}
                      <div
                        className="pr-3 text-left"
                        title={
                          primaryCapacity.showAllWeeks
                            ? "Non calcolabile su 'Tutte le Settimane': seleziona una singola settimana per confrontare il carico con la disponibilità settimanale."
                            : primaryCapacity.availability.weekState === 'past'
                              ? `Settimana trascorsa: disponibilità residua 0.0 h (Capacità intera settimana originaria: ${primaryCapacity.availability.fullWeekHours.toFixed(1)} h)`
                              : primaryCapacity.availability.weekState === 'current'
                                ? `Settimana corrente: disponibilità residua da oggi a Venerdì + straordinari = ${primaryCapacity.availability.remainingHours.toFixed(1)} h (Capacità intera settimana: ${primaryCapacity.availability.fullWeekHours.toFixed(1)} h)`
                                : `Settimana futura: tutti i 5 giorni lavorativi (L–V) + straordinari = ${primaryCapacity.availability.fullWeekHours.toFixed(1)} h`
                        }
                      >
                        <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold leading-none">
                          Disponibili
                        </div>
                        <div className="text-sm font-mono font-black text-white mt-0.5 leading-tight">
                          {primaryCapacity.showAllWeeks || primaryCapacity.availableHours === null ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <>
                              {primaryCapacity.availableHours.toFixed(1)}{" "}
                              <span className="text-[10px] font-normal text-slate-400">h</span>
                            </>
                          )}
                        </div>
                        {!primaryCapacity.showAllWeeks && primaryCapacity.fullWeekHours !== null && (
                          <div className="text-[9px] font-mono text-slate-400 leading-tight mt-0.5">
                            Sett. tot: {formatCompactHours(primaryCapacity.fullWeekHours)}
                          </div>
                        )}
                      </div>

                      {/* 2. CARICO APERTO (Solo commesse aperte 100%, chiuse 0%) */}
                      <div
                        className="px-3 text-left"
                        title={
                          primaryCapacity.showAllWeeks
                            ? `Carico Aperto Totale su tutte le settimane (${selectedDept === 'ALL' ? 'CP + CG + BF, MAG escluso' : selectedDept}): ${primaryCapacity.openJobsCount} commesse aperte, ${primaryCapacity.openLoadedHours.toFixed(1)} h.`
                            : `Carico Aperto (${selectedDept === 'ALL' ? 'CP + CG + BF, MAG escluso' : selectedDept}): solo commesse aperte al 100% del tempo previsto; le commesse chiuse/spedite contribuiscono 0 h.`
                        }
                      >
                        <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold leading-none flex items-center justify-between gap-1.5">
                          <span>{primaryCapacity.showAllWeeks ? 'Carico Aperto Tot.' : 'Carico Aperto'}</span>
                          <span className="text-[9px] text-slate-400 font-normal">({primaryCapacity.openJobsCount} com.)</span>
                        </div>
                        <div className="text-sm font-mono font-black text-white mt-0.5 leading-tight">
                          {primaryCapacity.openLoadedHours.toFixed(1)}{" "}
                          <span className="text-[10px] font-normal text-slate-400">h</span>
                        </div>
                        {primaryCapacity.zeroHourOpenJobsCount > 0 && (
                          <div
                            className="text-[9px] font-sans font-semibold text-amber-400 leading-tight mt-0.5"
                            title={`${primaryCapacity.zeroHourOpenJobsCount} commesse aperte non hanno un tempo previsto valorizzato (0.0 h)`}
                          >
                            ⚠ {primaryCapacity.zeroHourOpenJobsCount} a 0h
                          </div>
                        )}
                      </div>

                      {/* 3. SATURAZIONE % */}
                      <div
                        className="px-3 text-left"
                        title={
                          primaryCapacity.showAllWeeks
                            ? "Seleziona una singola settimana per calcolare la saturazione %."
                            : primaryCapacity.saturationPercent === null && primaryCapacity.isOverloaded
                              ? "Sforamento: carico aperto presente con 0.0 h residue disponibili."
                              : undefined
                        }
                      >
                        <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold leading-none">
                          Saturazione
                        </div>
                        <div
                          className={cn(
                            "text-sm font-mono font-black mt-0.5 leading-tight",
                            primaryCapacity.showAllWeeks
                              ? "text-slate-400"
                              : primaryCapacity.isOverloaded
                                ? "text-red-400"
                                : (primaryCapacity.saturationPercent ?? 0) > 85
                                  ? "text-amber-400"
                                  : "text-emerald-400"
                          )}
                        >
                          {primaryCapacity.showAllWeeks
                            ? '—'
                            : primaryCapacity.saturationPercent !== null
                              ? `${primaryCapacity.saturationPercent}%`
                              : '>100%'}
                        </div>
                      </div>

                      {/* 4. BILANCIO */}
                      <div className="pl-3 text-left">
                        <div className="text-[9px] uppercase tracking-wider text-slate-400 font-semibold leading-none">
                          Bilancio
                        </div>
                        <div
                          className={cn(
                            "text-sm font-mono font-black mt-0.5 leading-tight",
                            primaryCapacity.showAllWeeks || primaryCapacity.balanceHours === null
                              ? "text-slate-400"
                              : primaryCapacity.balanceHours < 0
                                ? "text-red-400"
                                : "text-emerald-400"
                          )}
                        >
                          {primaryCapacity.showAllWeeks || primaryCapacity.balanceHours === null
                            ? '—'
                            : primaryCapacity.balanceHours >= 0
                              ? `+${primaryCapacity.balanceHours.toFixed(1)} h`
                              : `${primaryCapacity.balanceHours.toFixed(1)} h`}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* FASE 102-BIS & FASE 122 — SECONDA RIGA: CONTESTO REPARTO/SETTIMANA (SX) + SPECCHIETTO DINAMICO FILTRO/SELEZIONE (DX) */}
              <div className="border-t border-border/60 pt-2 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
                <div className="flex items-center flex-wrap gap-2 text-[11px]">
                  <span className="text-[10px] font-medium text-muted-foreground">
                    {showAllWeeks
                      ? 'Vista multi-settimana: usa lo specchietto dinamico a destra per analisi su filtri e selezioni.'
                      : selectedDept === 'ALL'
                        ? `Aggregato Aziendale (CP + CG + BF) · Clicca una pillola reparto o "Capacità & Addetti" per bilanciare gli addetti.`
                        : `Reparto attivo: ${selectedDept} · Clicca "Capacità & Addetti" per bilanciare tutti i reparti senza cambiare tab.`}
                  </span>
                  {deptTimeQuality && deptTimeQuality.totalJobs > 0 && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={() =>
                            setProductionQueueFilter((prev) =>
                              prev === 'INCOMPLETE_TIME' ? 'ALL' : 'INCOMPLETE_TIME'
                            )
                          }
                          className={cn(
                            "inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono font-semibold cursor-pointer transition-colors",
                            productionQueueFilter === 'INCOMPLETE_TIME'
                              ? "border-amber-500 bg-amber-500/25 text-amber-800 dark:text-amber-200 ring-1 ring-amber-500/50"
                              : deptTimeQuality.incompleteJobsCount > 0
                                ? "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
                                : "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
                          )}
                        >
                          <Clock className="h-3 w-3 shrink-0" />
                          <span>Copertura tempi: {deptTimeQuality.avgCoveragePct}%</span>
                          {deptTimeQuality.incompleteJobsCount > 0 && (
                            <span className="font-sans">
                              · {deptTimeQuality.incompleteJobsCount} comm. incomplete
                            </span>
                          )}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs p-2.5 space-y-1 max-w-[320px]">
                        <div className="font-bold border-b pb-1 text-[11px]">
                          Affidabilità Tempi Produttivi (clicca per filtrare le incomplete)
                        </div>
                        <div className="flex items-center justify-between gap-4 font-mono text-[11px]">
                          <span className="text-emerald-400">Storico reale:</span>
                          <strong>
                            {deptTimeQuality.historicalHoursPct}% ({deptTimeQuality.historicalHours.toFixed(1)}h)
                          </strong>
                        </div>
                        <div className="flex items-center justify-between gap-4 font-mono text-[11px]">
                          <span className="text-sky-400">Stima manuale:</span>
                          <strong>
                            {deptTimeQuality.manualHoursPct}% ({deptTimeQuality.manualHours.toFixed(1)}h)
                          </strong>
                        </div>
                        <div className="flex items-center justify-between gap-4 font-mono text-[10px] text-muted-foreground border-t pt-1">
                          <span>Fasi coperte:</span>
                          <span>
                            {deptTimeQuality.totalCoveredPhases}/{deptTimeQuality.totalTrackablePhases} · {deptTimeQuality.completeJobsCount}/{deptTimeQuality.totalJobs} comm. complete
                          </span>
                        </div>
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {productionAnalytics && productionAnalytics.openPhaseLoads.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowPhaseBreakdownBar((prev) => !prev)}
                      className={cn(
                        "inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer transition-colors",
                        showPhaseBreakdownBar || selectedPhaseFilterKey
                          ? "border-indigo-500/50 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                          : "border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
                      )}
                      title="Mostra o nascondi lo spaccato delle ore residue aperte per singola fase produttiva"
                    >
                      <Layers className="h-3 w-3 shrink-0" />
                      <span>Spaccato per Fase ({productionAnalytics.openPhaseLoads.length})</span>
                      <ChevronDown
                        className={cn(
                          "h-3 w-3 shrink-0 transition-transform",
                          showPhaseBreakdownBar && "rotate-180"
                        )}
                      />
                    </button>
                  )}
                </div>

                {/* Lato Destro: SPECCHIETTO 2 — CONTATORE DINAMICO (FILTRO / SELEZIONE) ALLINEATO SOTTO CAPACITÀ REALE */}
                <div
                  className={cn(
                    "rounded-md px-3.5 py-1.5 flex items-center divide-x transition-all duration-200 shrink-0 shadow-xs",
                    "border bg-sky-950/15 dark:bg-sky-950/35 divide-sky-500/25",
                    dynamicViewSummary.selectedCount > 0
                      ? "border-sky-400/70 ring-1 ring-sky-400/20"
                      : "border-sky-500/40"
                  )}
                  title="Specchietto Dinamico: si aggiorna in tempo reale con ricerca testuale, filtro stato e righe selezionate, senza alterare il cruscotto Capacità Reale soprastante."
                >
                  {/* 1. VISTA / FILTRO */}
                  <div className="pr-3 text-left">
                    <div className="text-[9px] uppercase tracking-wider text-sky-700 dark:text-sky-300/80 font-semibold leading-none flex items-center gap-1">
                      <span>Vista / Filtro</span>
                      <span className="font-normal opacity-80">({dynamicViewSummary.visibleCount} com.)</span>
                    </div>
                    <div className="text-sm font-mono font-black text-foreground mt-0.5 leading-tight">
                      {dynamicViewSummary.visibleTotalHours.toFixed(1)}{" "}
                      <span className="text-[10px] font-normal text-muted-foreground">h</span>
                    </div>
                    <div className="text-[9px] font-mono text-muted-foreground leading-tight mt-0.5 whitespace-nowrap">
                      <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                        Aperte: {dynamicViewSummary.visibleOpenCount} ({dynamicViewSummary.visibleOpenHours.toFixed(1)} h)
                      </span>
                      {dynamicViewSummary.visibleClosedCount > 0 && (
                        <>
                          {" · "}
                          <span>
                            Chiuse: {dynamicViewSummary.visibleClosedCount} ({dynamicViewSummary.visibleClosedHours.toFixed(1)} h)
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* 2. SELEZIONATE */}
                  <div
                    className={cn(
                      "px-3 text-left transition-colors",
                      dynamicViewSummary.selectedCount > 0 && "bg-sky-500/10 dark:bg-sky-400/10 rounded-xs"
                    )}
                    title={
                      dynamicViewSummary.selectedCount > 0
                        ? `Selezionate ${dynamicViewSummary.selectedCount} commesse (${selectedTotalPieces.toLocaleString('it-IT')} pz) · Aperte: ${dynamicViewSummary.selectedOpenCount} (${dynamicViewSummary.selectedOpenHours.toFixed(1)} h)${dynamicViewSummary.selectedClosedCount > 0 ? ` · Chiuse: ${dynamicViewSummary.selectedClosedCount} (${dynamicViewSummary.selectedClosedHours.toFixed(1)} h)` : ''}`
                        : "Spunta una o più commesse in tabella per calcolare ore e pezzi selezionati."
                    }
                  >
                    <div
                      className={cn(
                        "text-[9px] uppercase tracking-wider font-semibold leading-none flex items-center gap-1",
                        dynamicViewSummary.selectedCount > 0
                          ? "text-sky-600 dark:text-sky-300"
                          : "text-muted-foreground/80"
                      )}
                    >
                      <span>Selezionate</span>
                      <span className="font-normal opacity-80">({dynamicViewSummary.selectedCount} com.)</span>
                    </div>
                    {dynamicViewSummary.selectedCount > 0 ? (
                      <>
                        <div className="text-sm font-mono font-black text-sky-600 dark:text-sky-300 mt-0.5 leading-tight">
                          {dynamicViewSummary.selectedTotalHours.toFixed(1)}{" "}
                          <span className="text-[10px] font-normal text-sky-600/80 dark:text-sky-300/80">h</span>
                        </div>
                        <div className="text-[9px] font-mono text-sky-700/80 dark:text-sky-300/80 leading-tight mt-0.5 whitespace-nowrap">
                          {selectedTotalPieces.toLocaleString('it-IT')} pz
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-mono font-bold text-muted-foreground/60 mt-0.5 leading-tight">
                          0 · —
                        </div>
                        <div className="text-[9px] font-sans text-muted-foreground/60 leading-tight mt-0.5">
                          Nessuna spunta
                        </div>
                      </>
                    )}
                  </div>

                  {/* 3. INCIDENZA % (su Disp.) */}
                  <div
                    className="pl-3 text-left"
                    title={
                      dynamicIncidence.mode === 'selection'
                        ? `Le ${dynamicViewSummary.selectedCount} commesse selezionate (${dynamicIncidence.hours.toFixed(1)} h) pesano per ${dynamicIncidence.percent !== null ? `${dynamicIncidence.percent}%` : '>100%'} sulle ore disponibili residue della settimana (${primaryCapacity.availableHours?.toFixed(1)} h).`
                        : dynamicIncidence.mode === 'filter'
                          ? `Le commesse aperte filtrate (${dynamicIncidence.hours.toFixed(1)} h) pesano per ${dynamicIncidence.percent !== null ? `${dynamicIncidence.percent}%` : '>100%'} sulle ore disponibili residue della settimana (${primaryCapacity.availableHours?.toFixed(1)} h).`
                          : "Seleziona una o più righe o applica un filtro/ricerca per vedere l'incidenza % sulle ore disponibili."
                    }
                  >
                    <div className="text-[9px] uppercase tracking-wider text-sky-700 dark:text-sky-300/80 font-semibold leading-none whitespace-nowrap">
                      Incidenza %
                    </div>
                    {dynamicIncidence.mode !== 'none' ? (
                      <>
                        <div
                          className={cn(
                            "text-sm font-mono font-black mt-0.5 leading-tight",
                            dynamicIncidence.isOver
                              ? "text-red-500 dark:text-red-400"
                              : (dynamicIncidence.percent ?? 0) > 85
                                ? "text-amber-600 dark:text-amber-400"
                                : dynamicIncidence.mode === 'selection'
                                  ? "text-sky-600 dark:text-sky-300"
                                  : "text-cyan-700 dark:text-cyan-300"
                          )}
                        >
                          {dynamicIncidence.percent !== null ? `${dynamicIncidence.percent}%` : '>100%'}
                        </div>
                        <div className="text-[9px] font-sans text-muted-foreground leading-tight mt-0.5 whitespace-nowrap">
                          {dynamicIncidence.mode === 'selection' ? 'sel. su disp.' : 'su disp.'}
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-sm font-mono font-bold text-muted-foreground/60 mt-0.5 leading-tight">
                          —
                        </div>
                        <div className="text-[9px] font-sans text-muted-foreground/60 leading-tight mt-0.5 whitespace-nowrap">
                          su disp.
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* FASE 155-B — TERZA RIGA: 4 PILLOLE CLICCABILI CODA OPERATIVA + SPACCATO PER FASE (COLLASSABILE) */}
              {productionAnalytics && (
                <div className="border-t border-border/60 pt-2 space-y-2">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 flex-1">
                      {([
                        {
                          bucket: productionAnalytics.queueBuckets.readyProd,
                          idleClass: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20',
                          activeClass: 'bg-emerald-600 border-emerald-600 text-white shadow-xs ring-1 ring-emerald-400/50',
                          tooltip: 'Commesse eseguibili subito in reparto (materiale e preparazione MAG pronti)',
                        },
                        {
                          bucket: productionAnalytics.queueBuckets.inProgress,
                          idleClass: 'bg-blue-500/10 border-blue-500/30 text-blue-700 dark:text-blue-300 hover:bg-blue-500/20',
                          activeClass: 'bg-blue-600 border-blue-600 text-white shadow-xs ring-1 ring-blue-400/50',
                          tooltip: 'Commesse con fasi produttive già avviate / in corso in reparto',
                        },
                        {
                          bucket: productionAnalytics.queueBuckets.waitingUpstream,
                          idleClass: 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20',
                          activeClass: 'bg-amber-600 border-amber-600 text-white shadow-xs ring-1 ring-amber-400/50',
                          tooltip: 'Commesse ferme a monte (in attesa preparazione MAG o materiali mancanti MRP)',
                        },
                        {
                          bucket: productionAnalytics.queueBuckets.incompleteTime,
                          idleClass: 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20',
                          activeClass: 'bg-rose-600 border-rose-600 text-white shadow-xs ring-1 ring-rose-400/50',
                          tooltip: 'Commesse con almeno una fase produttiva priva di tempo o 0.0 h note',
                        },
                      ] as const).map(({ bucket, idleClass, activeClass, tooltip }) => {
                        const isActive = productionQueueFilter === bucket.key;
                        return (
                          <button
                            key={bucket.key}
                            type="button"
                            onClick={() =>
                              setProductionQueueFilter((prev) =>
                                prev === bucket.key ? 'ALL' : bucket.key
                              )
                            }
                            title={`${tooltip} · Clicca per filtrare la tabella`}
                            className={cn(
                              "rounded border px-2.5 py-1 flex items-center justify-between gap-2 transition-colors cursor-pointer text-left",
                              isActive ? activeClass : idleClass
                            )}
                          >
                            <span className="text-[10px] font-bold uppercase tracking-wide truncate">
                              {bucket.label}
                            </span>
                            <span className="font-mono text-[11px] font-bold whitespace-nowrap shrink-0">
                              {bucket.count} comm. · {bucket.hours.toFixed(1)} h
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {(productionQueueFilter !== 'ALL' || selectedPhaseFilterKey !== null) && (
                      <button
                        type="button"
                        onClick={() => {
                          setProductionQueueFilter('ALL');
                          setSelectedPhaseFilterKey(null);
                        }}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-muted/50 hover:bg-muted text-[11px] font-semibold text-foreground cursor-pointer shrink-0 self-start lg:self-center"
                        title="Rimuovi il filtro rapido di coda o fase"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Reset coda</span>
                      </button>
                    )}
                  </div>

                  {/* Spaccato compatto ore residue per singola fase produttiva (chiuso di default) */}
                  {showPhaseBreakdownBar && productionAnalytics.openPhaseLoads.length > 0 && (
                    <div className="rounded border border-indigo-500/25 bg-indigo-500/[0.04] px-2.5 py-2 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                        <span className="font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                          Ore Residue Aperte per Fase Produttiva (clicca una fase per filtrare)
                        </span>
                        {selectedPhaseFilterKey && (
                          <button
                            type="button"
                            onClick={() => setSelectedPhaseFilterKey(null)}
                            className="text-[10px] font-semibold text-primary hover:underline cursor-pointer"
                          >
                            Mostra tutte le fasi
                          </button>
                        )}
                      </div>
                      <div className="flex items-center flex-wrap gap-1.5">
                        {productionAnalytics.openPhaseLoads.map((phaseLoad) => {
                          const isSelectedPhase = selectedPhaseFilterKey === phaseLoad.phaseKey;
                          return (
                            <button
                              key={phaseLoad.phaseKey}
                              type="button"
                              onClick={() =>
                                setSelectedPhaseFilterKey((prev) =>
                                  prev === phaseLoad.phaseKey ? null : phaseLoad.phaseKey
                                )
                              }
                              title={`${phaseLoad.phaseName}: ${phaseLoad.openHours.toFixed(1)} h residue note su ${phaseLoad.jobsCount} commesse aperte${phaseLoad.missingTimeCount > 0 ? ` (${phaseLoad.missingTimeCount} senza tempo su questa fase)` : ''}`}
                              className={cn(
                                "inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-mono transition-colors cursor-pointer",
                                isSelectedPhase
                                  ? "bg-indigo-600 text-white border-indigo-600 shadow-xs"
                                  : "bg-background/80 text-foreground border-border hover:border-indigo-500/50 hover:bg-indigo-500/10"
                              )}
                            >
                              <span className="font-sans font-semibold">{phaseLoad.phaseName}</span>
                              <span className="opacity-60">·</span>
                              <strong>{phaseLoad.openHours.toFixed(1)} h</strong>
                              <span className="opacity-60">·</span>
                              <span className="text-[10px] opacity-85">{phaseLoad.jobsCount} comm.</span>
                              {phaseLoad.missingTimeCount > 0 && (
                                <span
                                  className={cn(
                                    "text-[9px] font-sans font-bold px-1 rounded",
                                    isSelectedPhase
                                      ? "bg-white/20 text-white"
                                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  )}
                                >
                                  ⚠ {phaseLoad.missingTimeCount}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
            )}
          </div>
        )}

        {/* =========================================================================
            DATAGRID (STILE EXCEL): RIGA VUOTA RAPIDA + SEPARAZIONE COLONNE + INLINE EDIT
        ========================================================================== */}
        <div className="border rounded-md bg-card shadow-xs overflow-hidden">
          <div className="bg-muted/40 px-3 py-1.5 border-b flex items-center justify-between text-xs text-muted-foreground font-medium">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-foreground">
                {viewMode === 'settimana'
                  ? (showAllWeeks ? 'Tutte le Settimane' : `Commesse Nel Secchiello (Sett. ${selectedWeekNumber})`)
                  : `Vista Globale • ${globalTab}`}
              </span>
              <span>•</span>
              <span>
                Visualizzate <strong>{displayedJobs.length}</strong> su <strong>{jobs.length}</strong> totali
              </span>
            </div>
            <div className="flex items-center gap-2 text-[11px] shrink-0">
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-emerald-500 inline-block"></span> Mat. Pronto
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-amber-500 inline-block"></span> In Arrivo
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-red-500 inline-block"></span> Mancante
              </span>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[640px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-muted/70 sticky top-0 z-10 border-b shadow-2xs backdrop-blur-xs">
                <tr className="divide-x divide-border font-semibold text-foreground">
                  {/* 0. CHECKBOX (SELEZIONA TUTTO) */}
                  <th className="py-2 px-2 text-center w-[38px] bg-muted/80">
                    <div className="flex items-center justify-center">
                      <Checkbox
                        checked={isAllSelected ? true : isSomeSelected ? "indeterminate" : false}
                        onCheckedChange={(checked) => handleSelectAll(Boolean(checked))}
                        aria-label="Seleziona tutte le commesse"
                        className="h-3.5 w-3.5 translate-y-[1px]"
                      />
                    </div>
                  </th>

                  {/* 1. REPARTO */}
                  <th className="py-2 px-2 text-center w-[55px]">Rep.</th>

                  {/* 2. ORDINE */}
                  <th
                    onClick={() => handleSort('ordinePF')}
                    className="py-2 px-2.5 text-left w-[105px] cursor-pointer select-none hover:bg-muted/90 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span>Ordine</span>
                      {sortField === 'ordinePF' ? (
                        sortDirection === 'asc' ? <ArrowUp className="h-3 w-3 text-primary" /> : <ArrowDown className="h-3 w-3 text-primary" />
                      ) : (
                        <ArrowUpDown className="h-3 w-3 text-muted-foreground/60" />
                      )}
                    </div>
                  </th>

                  {/* 3. CLIENTE */}
                  <th
                    onClick={() => handleSort('cliente')}
                    className="py-2 px-2.5 text-left w-[135px] cursor-pointer select-none hover:bg-muted/90 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span>Cliente</span>
                      {sortField === 'cliente' ? (
                        sortDirection === 'asc' ? <ArrowUp className="h-3 w-3 text-primary" /> : <ArrowDown className="h-3 w-3 text-primary" />
                      ) : (
                        <ArrowUpDown className="h-3 w-3 text-muted-foreground/60" />
                      )}
                    </div>
                  </th>

                  {/* 4. ARTICOLO */}
                  <th className="py-2 px-3 text-left min-w-[190px]">Articolo</th>

                  {/* 5. Q.TÀ (Separata) */}
                  <th className="py-2 px-2 text-right w-[75px]">Q.tà</th>

                  {/* 6. ORE PREV. (In MAG calcola solo Prep o Finitura/Imballo) */}
                  <th
                    className="py-2 px-2 text-right w-[82px] select-none"
                    title={
                      selectedDept === 'MAG'
                        ? 'Ore note sulle fasi MAG con tempo configurato; ⚠ indica fasi mancanti a 0 h (Verde: Storico reale | Azzurro: Manuale/Parziale | Rosso: Mancante)'
                        : 'Ore note sulle fasi con tempo configurato; ⚠ indica fasi mancanti a 0 h (Verde: Storico/Completo | Azzurro: Manuale/Parziale | Rosso: Mancante)'
                    }
                  >
                    Ore Prev.
                  </th>

                  {/* 7. DATA CONS. / DATA FINE PREP. (Ordinabile e Inline Editable) */}
                  <th
                    onClick={() => handleSort('dataConsegna')}
                    className="py-2 px-2 text-center w-[115px] cursor-pointer select-none hover:bg-muted/90 transition-colors"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>
                        {selectedDept === 'MAG' && magSubView === 'PREP' ? 'Fine Prep.' : 'Data Cons.'}
                      </span>
                      {sortField === 'dataConsegna' ? (
                        sortDirection === 'asc' ? <ArrowUp className="h-3 w-3 text-primary" /> : <ArrowDown className="h-3 w-3 text-primary" />
                      ) : (
                        <ArrowUpDown className="h-3 w-3 text-muted-foreground/60" />
                      )}
                    </div>
                  </th>

                  {/* 8. N° ODL */}
                  <th className="py-2 px-2 text-center w-[115px] bg-muted/80">N° ODL</th>

                  {/* 9. STATO MRP */}
                  <th className="py-2 px-2 text-center w-[115px] bg-muted/80">Stato MRP</th>

                  {/* 10. SETTIMANA */}
                  <th className="py-2 px-2 text-center w-[125px] bg-muted/80">Settimana</th>

                  {/* 11. STATO COMMESSA (FASE 71: Ordinamento Gerarchico) */}
                  <th
                    onClick={() => handleSort('statoCommessa')}
                    className="py-2 px-2 text-center w-[145px] bg-muted/80 cursor-pointer select-none hover:bg-muted/90 transition-colors"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>Stato Commessa</span>
                      {sortField === 'statoCommessa' ? (
                        sortDirection === 'asc' ? <ArrowUp className="h-3 w-3 text-primary" /> : <ArrowDown className="h-3 w-3 text-primary" />
                      ) : (
                        <ArrowUpDown className="h-3 w-3 text-muted-foreground/60" />
                      )}
                    </div>
                  </th>

                  {/* 11-bis. AVANZAMENTO FASI */}
                  <th className="py-2 px-2 text-center min-w-[132px] bg-muted/80">Avanzamento</th>

                  {/* 12. AZIONI */}
                  <th className="py-2 px-2 text-center min-w-[195px] w-[195px] bg-muted/80">Azioni</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border font-normal">
                {/* =========================================================================
                    RIGHE COMMESSE EFFETTIVE
                ========================================================================== */}
                {displayedJobs.length === 0 ? (
                  <tr>
                    <td colSpan={14} className="py-12 text-center text-muted-foreground">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <Layers className="h-7 w-7 text-muted-foreground/40" />
                        <p className="text-sm font-medium">
                          {viewMode === 'globale' && globalTab === 'CONCLUSE' && !hasFetchedConcluse
                            ? 'Lo storico delle commesse concluse non è ancora stato scaricato da Firestore.'
                            : viewMode === 'globale'
                              ? `Nessuna commessa trovata per la sezione ${globalTab}.`
                              : 'Nessuna commessa trovata nel secchiello corrente.'}
                        </p>
                        {viewMode === 'globale' && globalTab === 'CONCLUSE' && !hasFetchedConcluse ? (
                          <Button
                            onClick={() => handleSelectGlobalTab('CONCLUSE')}
                            disabled={isLoadingConcluse}
                            size="sm"
                            className="gap-2 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold mt-1 shadow-xs cursor-pointer"
                          >
                            {isLoadingConcluse ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                            <span>Scarica Storico Concluse da Firestore</span>
                          </Button>
                        ) : (
                          <>
                            <p className="text-xs text-muted-foreground max-w-sm">
                              Puoi inserire una nuova commessa compilando la riga in alto o reimpostando i filtri.
                            </p>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setSelectedDept('ALL');
                                if (viewMode === 'settimana') {
                                  setShowAllWeeks(true);
                                }
                                setSearchQuery('');
                                setStatusFilter('ALL');
                                setOnlyLive(false);
                                setProductionQueueFilter('ALL');
                                setSelectedPhaseFilterKey(null);
                              }}
                              className="mt-1 text-xs h-7 cursor-pointer"
                            >
                              Azzera tutti i filtri
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : (
                  displayedJobs.map((job) => {
                    const artKey = ((job as any).articolo || job.details || '').trim().toUpperCase();
                    return (
                      <JobTableRow
                        key={job.id}
                        job={job}
                        article={articleMap.get(artKey)}
                        isSelected={selectedJobIds.includes(job.id)}
                        isDownloadingPdf={isDownloadingPdf === job.id}
                        isPreviewingOdl={previewingJobId === job.id}
                        isResyncingBom={resyncingBomJobId === job.id}
                        isStartingProduction={startingJobIds.includes(job.id)}
                        weekOptions={weekOptions}
                        selectedDept={selectedDept}
                        isMagTab={selectedDept === 'MAG'}
                        magSubView={magSubView}
                        departments={departments}
                        phaseTypes={globalSettings?.phaseTypes}
                        todayRefDate={todayRefDate}
                        onSavePrepDate={handleSavePrepDate}
                        getJobMRPStatus={getJobMRPStatus}
                        onToggleSelect={handleToggleSelect}
                        onSaveDeliveryDate={handleSaveDeliveryDate}
                        onSaveOdl={handleSaveOdl}
                        onAssignJobWeek={handleAssignJobWeek}
                        onStatusChange={handleStatusChange}
                        onTogglePrintODL={handleTogglePrintODL}
                        onDownloadODLPdf={handleDownloadSingleODLPdf}
                        onPreviewODL={handlePreviewODL}
                        onResyncBom={handleResyncSingleJobBom}
                        onStartProduction={handleStartProduction}
                        onRollbackJob={handleRollbackJob}
                        onOpenEditModal={handleOpenEditModal}
                        onOpenSplitModal={handleOpenSplitModal}
                        onDeleteJob={handleDeleteJob}
                        onOpenContoLavoroModal={handleOpenContoLavoroModal}
                        onOpenArticleQuickEdit={handleOpenArticleQuickEdit}
                        onOpenNoteModal={handleOpenNoteModal}
                        onOpenQuickDetail={handleOpenQuickDetail}
                      />
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* =========================================================================
            FASE 16: BARRA DELLE AZIONI RAPIDE (FLOATING BULK ACTIONS BAR)
        ========================================================================== */}
        {selectedJobIds.length > 0 && (
          <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 bg-slate-900/95 dark:bg-slate-900/95 backdrop-blur-md text-white border border-slate-700/80 shadow-2xl rounded-2xl px-4 py-2.5 flex items-center gap-3 animate-in fade-in slide-in-from-bottom-5 duration-200">
            <div className="flex items-center gap-2 pr-3 border-r border-slate-700">
              <Badge className="bg-primary hover:bg-primary text-white font-mono font-bold text-xs px-2 py-0.5">
                {bulkPrintSelectionSummary.deduplicatedIds.length}
              </Badge>
              <span className="text-xs font-semibold text-slate-200 hidden sm:inline">
                {bulkPrintSelectionSummary.deduplicatedIds.length === 1 ? 'selezionata' : 'selezionate'}
              </span>
              {bulkPrintSelectionSummary.hiddenByFilterCount > 0 && (
                <Badge
                  variant="outline"
                  className="bg-amber-500/15 text-amber-300 border-amber-400/50 font-semibold text-[11px] px-2 py-0.5"
                  title="Alcune commesse selezionate sono attualmente nascoste dalla ricerca o dal filtro stato attivo in questa scheda e verranno comunque incluse nella stampa"
                >
                  di cui {bulkPrintSelectionSummary.hiddenByFilterCount} fuori filtro
                </Badge>
              )}
              <Badge
                variant="outline"
                className="bg-blue-500/15 text-blue-300 border-blue-400/40 font-mono font-bold text-xs px-2 py-0.5"
                title={
                  dynamicViewSummary.selectedClosedCount > 0
                    ? `Aperte: ${dynamicViewSummary.selectedOpenCount} com. (${dynamicViewSummary.selectedOpenHours.toFixed(1)} h) · Chiuse/Spedite: ${dynamicViewSummary.selectedClosedCount} com. (${dynamicViewSummary.selectedClosedHours.toFixed(1)} h)`
                    : `Monte ore previsto delle ${dynamicViewSummary.selectedCount} commesse selezionate`
                }
              >
                {dynamicViewSummary.selectedTotalHours.toFixed(1)} h
              </Badge>
              <button
                type="button"
                onClick={() => setSelectedJobIds([])}
                className="text-[11px] text-slate-400 hover:text-white underline ml-1 cursor-pointer"
                title="Deseleziona tutte"
              >
                {bulkPrintSelectionSummary.hiddenByFilterCount > 0 ? 'Deseleziona tutto' : 'Annulla'}
              </button>
            </div>

            {/* 1. Stampa ODL Ibrida (Primario: Vettoriale Istantanea 2A | Secondario: Scarica PDF Livello 1) */}
            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                size="sm"
                disabled={isBulkProcessing || Boolean(isDownloadingPdf)}
                onClick={handleBulkPrintODL}
                className="h-8 gap-1.5 bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs shadow-md cursor-pointer shrink-0"
                title="Stampa vettoriale istantanea per le commesse selezionate (richiede N° ODL compilato)"
              >
                {isBulkProcessing && isBulkPrinting && bulkPrintMode === 'print' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Printer className="h-3.5 w-3.5" />
                )}
                <span>Stampa ODL</span>
              </Button>

              <Button
                size="sm"
                variant="outline"
                disabled={isBulkProcessing || Boolean(isDownloadingPdf)}
                onClick={handleBulkDownloadODLPdf}
                className="h-8 gap-1.5 bg-slate-800 hover:bg-slate-700 text-blue-300 border-blue-500/40 font-semibold text-xs shadow-md cursor-pointer shrink-0"
                title="Genera e scarica 1 PDF unico multipagina ottimizzato (richiede N° ODL compilato)"
              >
                {isBulkProcessing && isBulkPrinting && bulkPrintMode === 'pdf' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Download className="h-3.5 w-3.5" />
                )}
                <span>
                  {isBulkProcessing && isBulkPrinting && bulkPrintMode === 'pdf'
                    ? pdfProgress
                      ? `Pagina ${pdfProgress.current} di ${pdfProgress.total}`
                      : 'Generazione PDF...'
                    : 'Scarica PDF'}
                </span>
              </Button>
            </div>

            {/* 2. Avvia Produzione (FASE 113: nascosto se nessuna commessa selezionata è avviabile; contatore se selezione mista) */}
            {bulkSelectionClassification.showStartButton && (
              <Button
                size="sm"
                disabled={isBulkProcessing}
                onClick={handleBulkStartProduction}
                className="h-8 gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md cursor-pointer shrink-0"
                title={
                  bulkSelectionClassification.startableJobs.length < bulkSelectionClassification.totalSelected
                    ? `Avvia in produzione solo le ${bulkSelectionClassification.startableJobs.length} commesse in stato Pianificata (richiede Data di Consegna e Ciclo)`
                    : "Avvia in produzione le commesse selezionate (richiede Data di Consegna e Ciclo di Lavorazione)"
                }
              >
                {isBulkProcessing && !isBulkPrinting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                <span>{bulkSelectionClassification.startButtonLabel}</span>
              </Button>
            )}

            {/* 2B. Ripristina in Pianificata (FASE 113: mostrato al posto di Avvia quando nessuna selezionata è avviabile ma ci sono commesse ripristinabili) */}
            {bulkSelectionClassification.showRestoreButton && (
              <Button
                size="sm"
                disabled={isBulkProcessing}
                onClick={() => setIsBulkRestoreConfirmOpen(true)}
                className="h-8 gap-1.5 bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs shadow-md cursor-pointer shrink-0"
                title="Riporta in stato Pianificata le commesse selezionate già avviate o completate (richiede conferma)"
              >
                {isBulkProcessing && !isBulkPrinting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>{bulkSelectionClassification.restoreButtonLabel}</span>
              </Button>
            )}

            {/* 3. Cambia Data Consegna (FASE 113: MaskedDatePicker con auto-slash in tempo reale) */}
            <Popover
              open={isBulkDateOpen}
              onOpenChange={(open) => {
                setIsBulkDateOpen(open);
                if (!open) {
                  setBulkDateValue(null);
                  setBulkDateRawInput('');
                }
              }}
            >
              <PopoverTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={isBulkProcessing}
                  className="h-8 gap-1.5 bg-slate-800 hover:bg-slate-700 text-slate-100 border-slate-600 font-medium text-xs cursor-pointer shrink-0"
                  title="Applica la stessa data di consegna a tutte le commesse selezionate"
                >
                  <CalendarDays className="h-3.5 w-3.5 text-blue-400" />
                  <span>Cambia Data Cons.</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent
                className="w-72 p-3 space-y-3 bg-slate-900 border-slate-700 text-white shadow-xl"
                align="center"
                side="top"
                onInteractOutside={(e) => {
                  const target = e.target as HTMLElement | null;
                  if (target?.closest('[data-masked-date-calendar="true"]')) {
                    e.preventDefault();
                  }
                }}
                onPointerDownOutside={(e) => {
                  const target = e.target as HTMLElement | null;
                  if (target?.closest('[data-masked-date-calendar="true"]')) {
                    e.preventDefault();
                  }
                }}
              >
                <div className="space-y-1">
                  <h4 className="font-bold text-xs text-white">Aggiorna Data Consegna Massiva</h4>
                  <p className="text-[11px] text-slate-400">
                    Imposta la stessa data su tutte le {selectedJobIds.length} commesse selezionate.
                  </p>
                </div>
                <div className="space-y-2">
                  <MaskedDatePicker
                    value={bulkDateValue}
                    onChange={(d) => setBulkDateValue(d ?? null)}
                    onRawChange={setBulkDateRawInput}
                    placeholder="GG/MM/AAAA"
                    autoFocus
                    disabled={isBulkProcessing}
                    className="h-8 text-xs bg-slate-800 border-slate-600 text-white dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-500 font-mono"
                    calendarButtonClassName="hover:bg-slate-700 text-slate-300"
                    onKeyDown={(e, committedDate) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleBulkChangeDeliveryDate(committedDate);
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setIsBulkDateOpen(false);
                      }
                    }}
                  />
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setIsBulkDateOpen(false)}
                      className="h-7 text-xs text-slate-400 hover:text-white hover:bg-slate-800"
                    >
                      Annulla
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => handleBulkChangeDeliveryDate()}
                      disabled={isBulkProcessing || (!bulkDateValue && !bulkDateRawInput.trim())}
                      className="h-7 text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white"
                    >
                      {isBulkProcessing ? <Loader2 className="h-3 w-3 animate-spin" /> : "Applica"}
                    </Button>
                  </div>
                </div>
              </PopoverContent>
            </Popover>

            {/* 3B. Riallinea BOM (FASE 116: visibile accanto a Cambia Data Cons. quando sono selezionate commesse aperte) */}
            {bulkSelectionClassification.showResyncBomButton && (
              <Button
                size="sm"
                variant="outline"
                disabled={isBulkProcessing || isBulkResyncingBom}
                onClick={handleBulkResyncBom}
                className="h-8 gap-1.5 bg-cyan-950/80 hover:bg-cyan-900 text-cyan-300 border-cyan-500/50 font-semibold text-xs shadow-md cursor-pointer shrink-0"
                title={
                  bulkSelectionClassification.resyncableJobs.length < bulkSelectionClassification.totalSelected
                    ? `Riallinea la distinta base dall'anagrafica articolo per le ${bulkSelectionClassification.resyncableJobs.length} commesse aperte selezionate`
                    : "Riallinea la distinta base dall'anagrafica articolo per le commesse aperte selezionate"
                }
              >
                {isBulkResyncingBom ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                ) : (
                  <Layers className="h-3.5 w-3.5 text-cyan-400" />
                )}
                <span>{bulkSelectionClassification.resyncBomButtonLabel}</span>
              </Button>
            )}

            {/* 4. Spedisci (FASE 113: nascosto se tutte le selezionate sono già spedite/annullate; contatore se selezione mista) */}
            {bulkSelectionClassification.showShipButton && (
              <Button
                size="sm"
                disabled={isBulkProcessing}
                onClick={handleBulkShip}
                className="h-8 gap-1.5 bg-purple-700 hover:bg-purple-600 text-white font-bold text-xs shadow-md cursor-pointer shrink-0"
                title={
                  bulkSelectionClassification.shippableJobs.length < bulkSelectionClassification.totalSelected
                    ? `Contrassegna come Spedite solo le ${bulkSelectionClassification.shippableJobs.length} commesse non ancora spedite`
                    : "Contrassegna tutte le commesse selezionate come Spedite"
                }
              >
                {isBulkProcessing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Truck className="h-3.5 w-3.5" />
                )}
                <span>{bulkSelectionClassification.shipButtonLabel}</span>
              </Button>
            )}

            {/* 4. FASE 28: Elimina Selezionate (solo commesse Pianificate) */}
            <Button
              size="sm"
              variant="destructive"
              disabled={isBulkProcessing}
              onClick={handleBulkDelete}
              className="h-8 gap-1.5 bg-red-600 hover:bg-red-500 text-white font-bold text-xs shadow-md cursor-pointer shrink-0"
              title="Elimina definitivamente le commesse selezionate in stato Pianificata"
            >
              {isBulkProcessing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              <span>Elimina Selezionate</span>
            </Button>
          </div>
        )}

        {/* =========================================================================
            MODALI HUB INSERIMENTO
        ========================================================================== */}
        {/* 1. SmartJobModal (Nuova Commessa Rapida) */}
        {globalSettings && (
          <SmartJobModal
            isOpen={isSmartJobOpen}
            onClose={() => setIsSmartJobOpen(false)}
            settings={globalSettings}
            onJobSaved={(newJob, savedArticle) => {
              if (savedArticle) {
                const normalizedSaved = savedArticle as Article;
                const savedKey = (normalizedSaved.code || normalizedSaved.id || '').trim().toUpperCase();
                setArticles((prev) => {
                  const exists = prev.some(
                    (a) =>
                      (normalizedSaved.id && a.id === normalizedSaved.id) ||
                      (normalizedSaved.code && a.code === normalizedSaved.code)
                  );
                  if (exists) {
                    return prev.map((a) =>
                      (normalizedSaved.id && a.id === normalizedSaved.id) ||
                      (normalizedSaved.code && a.code === normalizedSaved.code)
                        ? { ...a, ...normalizedSaved }
                        : a
                    );
                  }
                  return [normalizedSaved, ...prev];
                });
                if (savedKey) {
                  articlesCacheRef.current.set(savedKey, normalizedSaved);
                  quickArticleCache.updateArticle(normalizedSaved, {
                    workCycles,
                    phaseTemplates,
                    globalSettings,
                  });
                }
              }
              recordPendingJobMutation({
                jobId: newJob.id,
                patch: newJob,
                prevJob: jobsRef.current.find((j) => j.id === newJob.id) || null,
                serverUpdatedAt: newJob.updatedAt,
                created: true,
              });
              setJobs((prev) => {
                const exists = prev.some((j) => j.id === newJob.id);
                if (exists) return prev.map((j) => (j.id === newJob.id ? { ...j, ...newJob } : j));
                return [newJob, ...prev];
              });
              acknowledgeLocalMutation('jobsBom', 'local:smartJobSaved');
              const weekInfo = getJobWeekAndYear(newJob);
              if (weekInfo && (weekInfo.week !== selectedWeekNumber || weekInfo.year !== selectedYear)) {
                toast({
                  title: "Commessa Creata",
                  description: `Ordine ${newJob.ordinePF} inserito per Settimana ${weekInfo.week}/${weekInfo.year}.`,
                });
              }
            }}
          />
        )}

        {/* 2. SmartPasteModal (Import da Excel via testo) */}
        <SmartPasteModal
          isOpen={isSmartPasteOpen}
          onClose={() => setIsSmartPasteOpen(false)}
          articles={articles}
          departments={departments}
          onJobsCreated={(newJobs) => {
            newJobs.forEach((nj) => {
              recordPendingJobMutation({
                jobId: nj.id,
                patch: nj,
                prevJob: jobsRef.current.find((j) => j.id === nj.id) || null,
                serverUpdatedAt: nj.updatedAt,
                created: true,
              });
            });
            setJobs((prev) => [...newJobs, ...prev]);
            acknowledgeLocalMutation('jobsBom', 'local:smartPasteCreated', newJobs.length);
            toast({
              title: "Commesse Importate",
              description: `${newJobs.length} commesse inserite con successo.`,
            });
          }}
        />

        {/* 2.1. ExcelImportModal (Import da file Excel .xlsx/.xls con Analisi e Validazione SSoT) */}
        <ExcelImportModal
          isOpen={isExcelImportOpen}
          onClose={() => setIsExcelImportOpen(false)}
          departments={departments}
          onJobsCreated={(newJobs) => {
            newJobs.forEach((nj) => {
              recordPendingJobMutation({
                jobId: nj.id,
                patch: nj,
                prevJob: jobsRef.current.find((j) => j.id === nj.id) || null,
                serverUpdatedAt: nj.updatedAt,
                created: true,
              });
            });
            setJobs((prev) => [...newJobs, ...prev]);
            acknowledgeLocalMutation('jobsBom', 'local:excelImportCreated', newJobs.length);
            toast({
              title: "Commesse Caricate da Excel",
              description: `${newJobs.length} commesse inserite con successo con stato Pianificata.`,
            });
          }}
        />

        {/* 3. Inserimento Manuale Multiplo Commesse (FASE 26: Stile Foglio di Calcolo) */}
        <ManualMultiAddModal
          isOpen={isManualCreateOpen}
          onClose={() => setIsManualCreateOpen(false)}
          articles={articles}
          departments={departments}
          defaultDepartment={selectedDept !== 'ALL' ? selectedDept : 'CP'}
          onJobsCreated={(newJobs) => {
            newJobs.forEach((nj) => {
              recordPendingJobMutation({
                jobId: nj.id,
                patch: nj,
                prevJob: jobsRef.current.find((j) => j.id === nj.id) || null,
                serverUpdatedAt: nj.updatedAt,
                created: true,
              });
            });
            setJobs((prev) => {
              const existingIds = new Set(prev.map((j) => j.id));
              const uniqueNew = newJobs.filter((j) => !existingIds.has(j.id));
              return [...uniqueNew, ...prev];
            });
            acknowledgeLocalMutation('jobsBom', 'local:manualMultiCreated', newJobs.length);

            // Se l'utente è nella vista settimanale, naviga alla data di consegna della nuova commessa
            if (viewMode === 'settimana' && newJobs.length > 0 && newJobs[0].dataConsegnaFinale) {
              const d = parseRobustDate(newJobs[0].dataConsegnaFinale);
              if (d) setCurrentDateReference(d);
            } else if (viewMode === 'globale') {
              setGlobalTab('PIANIFICATE');
            }

            // Ricalcolo immediato MRP per le nuove righe
            handleRecalculateMRP();

            toast({
              title: "Commesse Inserite",
              description: `${newJobs.length} commesse create con successo con stato Pianificata.`,
            });
          }}
        />

        {/* =========================================================================
            4. TEMPLATE PDF NASCOSTO PER STAMPA ODL (FASE 9, 96, 107-QUINQUIES & 154 KIT A4 Verticale)
        ========================================================================== */}
        <div
          id="odl-pdf-pages"
          aria-hidden="true"
          style={{
            position: 'fixed',
            top: '200%',
            left: 0,
            zIndex: -1,
            width:
              pdfData &&
              pdfData.length > 0 &&
              pdfData.every((item) => resolveJobKitInfo(item.job, item.article).isKit)
                ? '210mm'
                : '297mm',
            pointerEvents: 'none',
          }}
        >
          {pdfData && pdfData.length > 0 && pdfData.map((item, idx) => {
            const isKitItem = resolveJobKitInfo(item.job, item.article).isKit;
            if (isKitItem) {
              return (
                <KitOdlPrintTemplate
                  key={item.job.id || idx}
                  job={item.job}
                  article={item.article}
                  materials={item.materials}
                  printDate={item.printDate}
                  config={odlConfig}
                  qrRule={qrRule}
                  globalSettings={globalSettingsRef.current || globalSettings}
                  departments={departments}
                  materialsByCode={item.materialsByCode}
                  articlesByCode={item.articlesByCode}
                  groupMode={activeKitPrintGroupMode}
                  omitRootId={true}
                />
              );
            }
            return (
              <ODLPrintTemplate
                key={item.job.id || idx}
                job={item.job}
                article={item.article}
                materials={item.materials}
                printDate={item.printDate}
                config={odlConfig}
                qrRule={qrRule}
                globalSettings={globalSettingsRef.current || globalSettings}
                departments={departments}
                phaseTemplates={phaseTemplates}
                workCycles={workCycles}
                contoLavoroMap={item.contoLavoroMap}
                materialsByCode={item.materialsByCode}
                articlesByCode={item.articlesByCode}
                omitRootId={true}
              />
            );
          })}
        </div>

        {/* =========================================================================
            5. MODALE MODIFICA COMMESSA COMPLETA (FASE 17 & FASE 142-C)
        ========================================================================== */}
        <EditStandardJobModal
          isOpen={isEditStandardModalOpen}
          onClose={() => {
            setIsEditStandardModalOpen(false);
            setJobToEdit(null);
            setQuickDetailNav((prev) => closeSubModalAndRestoreQuickDetail(prev));
          }}
          job={jobToEdit}
          workCycles={workCycles}
          departments={departments}
          articles={articles}
          onJobUpdated={handleJobUpdated}
        />

        {/* =========================================================================
            5-BIS. SCHEDA RAPIDA COMMESSA & REPORT TEMPI IN SOVRAIMPRESSIONE (FASE 142-B / 142-C)
        ========================================================================== */}
        {(() => {
          const quickDetailJob = quickDetailNav.quickDetailJobId
            ? jobs.find((j) => j.id === quickDetailNav.quickDetailJobId) || null
            : null;
          const quickDetailArt = quickDetailJob ? getArticleForJob(quickDetailJob) || null : null;
          const quickDetailMrp = quickDetailJob ? getJobMRPStatus(quickDetailJob) : null;

          const timeReportJob =
            quickDetailNav.activeSubModal === 'time-report' && quickDetailNav.activeSubModalJobId
              ? jobs.find((j) => j.id === quickDetailNav.activeSubModalJobId) || null
              : null;

          const patchJobInMemory = (
            jobId: string,
            patch: Partial<JobOrder>,
            serverUpdatedAt?: string
          ) => {
            const prevJob = jobsRef.current.find((j) => j.id === jobId);
            mutateJobs(
              (currentJobs) =>
                currentJobs.map((j) => (j.id === jobId ? { ...j, ...patch } : j)),
              {
                revalidate: false,
                patchedJobId: jobId,
                patch,
                prevJob,
                serverUpdatedAt,
              }
            );
            acknowledgeLocalMutation('jobsBom', 'local:quickDetailPatch');
          };

          return (
            <>
              <JobQuickDetailDialog
                open={Boolean(quickDetailJob)}
                onOpenChange={(isOpen) => {
                  if (!isOpen) {
                    setQuickDetailNav((prev) => closeQuickDetailModal(prev));
                  }
                }}
                job={quickDetailJob}
                article={quickDetailArt}
                mrpSummary={quickDetailMrp}
                materialsMap={materialsCacheRef.current}
                poMap={poCacheRef.current}
                mrpTimelines={mrpTimelines}
                withdrawalIndex={withdrawalIndex}
                activeSessions={activeSessions}
                phaseTemplates={phaseTemplates}
                globalSettings={globalSettingsRef.current || globalSettings}
                onJobPatched={patchJobInMemory}
                onOpenTimeReport={handleOpenTimeReportFromQuickDetail}
                onPreviewODL={handlePreviewOdlFromQuickDetail}
                onOpenEditModal={handleOpenEditFromQuickDetail}
              />

              <JobTimeReportDialog
                open={Boolean(timeReportJob)}
                onClose={() => {
                  setQuickDetailNav((prev) => closeSubModalAndRestoreQuickDetail(prev));
                }}
                job={timeReportJob}
                showBackToQuickDetail={Boolean(quickDetailNav.returnToQuickDetailJobId)}
                onPhasesUpdated={(jobId, updatedPhases, serverUpdatedAt) => {
                  patchJobInMemory(
                    jobId,
                    {
                      phases: updatedPhases,
                      ...(serverUpdatedAt ? { updatedAt: serverUpdatedAt as any } : {}),
                    },
                    serverUpdatedAt
                  );
                }}
              />
            </>
          );
        })()}

        {/* =========================================================================
            6. MODALE GESTIONE CONTO LAVORO (FASE 45)
        ========================================================================== */}
        <ContoLavoroModal
          isOpen={isContoLavoroModalOpen}
          onClose={() => {
            setIsContoLavoroModalOpen(false);
            setContoLavoroJob(null);
          }}
          job={contoLavoroJob}
          articles={articles}
          rawMaterials={Array.from(materialsCacheRef.current.values())}
          onSave={handleSaveContoLavoro}
        />

        {/* =========================================================================
            7. QUICK-EDIT ANAGRAFICA ARTICOLO DA DATAGRID (FASE 54 & FASE 90)
        ========================================================================== */}
        <QuickArticleEditDrawer
          key={quickEditArticleCode ? `quick-article-${quickEditArticleCode.trim().toUpperCase()}` : 'quick-article-closed'}
          isOpen={isQuickEditDrawerOpen}
          onClose={() => {
            setIsQuickEditDrawerOpen(false);
            setQuickEditArticleCode(null);
          }}
          articleCode={quickEditArticleCode}
          articles={articles}
          departments={departments}
          phaseTemplates={phaseTemplates}
          workCycles={workCycles}
          globalSettings={globalSettings}
          onArticleUpdated={handleArticleUpdated}
        />

        {/* =========================================================================
            7-BIS. SCHEDA RAPIDA CAPACITÀ & ADDETTI REPARTI DA SINISTRA (FASE 122)
        ========================================================================== */}
        <WeeklyCapacityDrawer
          isOpen={isCapacityDrawerOpen}
          onClose={() => {
            setIsCapacityDrawerOpen(false);
            setCapacityDrawerHighlightDept(null);
          }}
          year={selectedYear}
          week={selectedWeekNumber}
          weekDateLabel={weekInterval.label}
          onPrevWeek={handlePrevWeek}
          onNextWeek={handleNextWeek}
          onCurrentWeek={handleCurrentWeek}
          departments={departments}
          capacitiesByBucket={capacitiesByBucket}
          openLoadByDepartment={drawerOpenLoadByDepartment}
          magLoadBreakdown={{
            prepHours: magWeeklyLoadBreakdown.prepHours,
            finishingHours: magWeeklyLoadBreakdown.finishingHours,
          }}
          highlightedDept={capacityDrawerHighlightDept}
          companyClosures={companyClosures}
          onCapacitiesUpdated={handleCapacitiesUpdatedFromDrawer}
          onCompanyClosuresUpdated={(savedClosures, updatedBuckets) => {
            setCompanyClosures(savedClosures);
            if (updatedBuckets && Object.keys(updatedBuckets).length > 0) {
              handleCapacitiesUpdatedFromDrawer(updatedBuckets);
            }
          }}
        />

        {/* =========================================================================
            7-TER. DRAWER REPORT & SIMULATORE CARICHI DA DESTRA (FASE 133 / 133-BIS / 151)
        ========================================================================== */}
        <WorkloadReportDrawer
          isOpen={isWorkloadReportOpen}
          onClose={() => setIsWorkloadReportOpen(false)}
          jobs={jobs}
          articles={articles}
          phaseTypes={globalSettings?.phaseTypes as PhaseTypeConfig[] | undefined}
          capacitiesByBucket={capacitiesByBucket}
          officialClosures={companyClosures}
          mrpBlockedJobIds={
            isWorkloadReportOpen
              ? new Set(
                  jobs
                    .filter((j) => {
                      if (j.status === 'Manca Materiale') return true;
                      const st = getJobMRPStatus(j).state;
                      return (
                        st === 'RED' ||
                        st === 'SUPPLIER_LATE' ||
                        st === 'EXPEDITE_NEEDED' ||
                        st === 'LATE'
                      );
                    })
                    .map((j) => j.id)
                )
              : undefined
          }
        />

        {/* =========================================================================
            8. MODALE SPLIT COMMESSA (FASE 83)
        ========================================================================== */}
        <SplitJobDialog
          isOpen={isSplitModalOpen}
          onClose={() => {
            setIsSplitModalOpen(false);
            setJobToSplit(null);
          }}
          job={jobToSplit}
          article={
            jobToSplit
              ? articleMap.get(((jobToSplit as any).articolo || jobToSplit.details || '').trim().toUpperCase())
              : undefined
          }
          existingOrdiniPF={jobs
            .filter((j) => !jobToSplit || isSameJobAnnoCompetenza(j, jobToSplit))
            .map((j) => j.ordinePF)
            .filter(Boolean)}
          onSplitSuccess={handleJobSplitSuccess}
        />

        {/* =========================================================================
            9. MODALE CONFERMA / SOVRASCRITTURA N° ODL IN AVVIO (FASE 84)
        ========================================================================== */}
        <ConfirmOdlDialog
          isOpen={isConfirmOdlModalOpen}
          onClose={() => {
            setIsConfirmOdlModalOpen(false);
            setJobToConfirmOdl(null);
          }}
          job={jobToConfirmOdl}
          initialProposedOdl={nextOdlPreview}
          onConfirmStart={async (targetJob, chosenOdl) => {
            return await executeStartProduction(targetJob, chosenOdl);
          }}
        />

        {/* =========================================================================
            10. MODALE NOTA RAPIDA COMMESSA DA TASTO DESTRO (FASE 93)
        ========================================================================== */}
        <EditJobNoteDialog
          isOpen={isNoteDialogOpen}
          onClose={() => {
            setIsNoteDialogOpen(false);
            setJobForNote(null);
          }}
          job={jobForNote}
          onSave={handleSaveJobNote}
        />

        {/* =========================================================================
            11. MODALE ANTEPRIMA ODL IN SOLA LETTURA (FASE 112)
        ========================================================================== */}
        <ODLPreviewModal
          open={!!odlPreviewData}
          onClose={handleCloseOdlPreview}
          previewData={odlPreviewData}
          odlConfig={odlConfig}
          qrRule={qrRule}
          globalSettings={globalSettingsRef.current || globalSettings}
          departments={departments}
          phaseTemplates={phaseTemplates}
          workCycles={workCycles}
          onConfirmPrint={handleConfirmPrintFromPreview}
        />

        {/* =========================================================================
            12. MODALE CONFERMA RIPRISTINO MASSIVO IN PIANIFICATA (FASE 113)
        ========================================================================== */}
        <Dialog
          open={isBulkRestoreConfirmOpen}
          onOpenChange={(open) => {
            if (!isBulkProcessing) setIsBulkRestoreConfirmOpen(open);
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-amber-500">
                <RotateCcw className="h-5 w-5" />
                Conferma Ripristino in Pianificata
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-3 text-sm text-muted-foreground">
              <p>
                Stai per annullare l&apos;avvio e riportare in stato <strong className="text-foreground">Pianificata</strong>{' '}
                <strong className="text-foreground">{bulkSelectionClassification.restorableJobs.length}</strong>{' '}
                {bulkSelectionClassification.restorableJobs.length === 1 ? 'commessa' : 'commesse'}.
              </p>
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-200">
                Le fasi torneranno in attesa (<code>pending</code>), eventuali operatori attivi verranno scollegati e i timer di produzione verranno azzerati.
              </div>
              {bulkSelectionClassification.restorableJobs.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {bulkSelectionClassification.restorableJobs.slice(0, 8).map((j) => (
                    <Badge key={j.id} variant="secondary" className="font-mono text-[11px]">
                      {j.ordinePF || j.id}
                    </Badge>
                  ))}
                  {bulkSelectionClassification.restorableJobs.length > 8 && (
                    <Badge variant="outline" className="text-[11px]">
                      +{bulkSelectionClassification.restorableJobs.length - 8} altre
                    </Badge>
                  )}
                </div>
              )}
            </div>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                disabled={isBulkProcessing}
                onClick={() => setIsBulkRestoreConfirmOpen(false)}
              >
                Annulla
              </Button>
              <Button
                type="button"
                disabled={isBulkProcessing}
                onClick={handleConfirmBulkRestore}
                className="bg-amber-600 hover:bg-amber-500 text-white font-semibold"
              >
                {isBulkProcessing ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    Ripristino in corso...
                  </>
                ) : (
                  <>
                    <RotateCcw className="h-4 w-4 mr-1.5" />
                    Conferma Ripristino
                  </>
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
