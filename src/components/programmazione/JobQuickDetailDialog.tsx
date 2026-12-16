'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  Factory,
  Loader2,
  PauseCircle,
  Pencil,
  PlayCircle,
  RotateCcw,
  Save,
  ShoppingCart,
  StickyNote,
  Truck,
  Users,
  X,
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/components/auth/AuthProvider';
import { useMasterData } from '@/contexts/MasterDataProvider';
import type {
  Article,
  JobOrder,
  JobPhase,
  Operator,
  PurchaseOrder,
  RawMaterial,
  WorkPhaseTemplate,
} from '@/types';
import type { GlobalSettings } from '@/lib/settings-types';
import type { PhaseTypeConfig } from '@/lib/phase-utils';
import {
  getJobComponentWithdrawnQty,
  isBOMItemPhaseCompleted,
  type MRPTimelineEntry,
} from '@/lib/mrp-utils';

type WithdrawalIndexParam = Parameters<typeof getJobComponentWithdrawnQty>[2];
import { calculateBOMRequirement } from '@/lib/inventory-utils';
import { getDerivedJobStatus, getJobDisplayStatus } from '@/lib/job-status';
import { cn, parseRobustDate } from '@/lib/utils';
import {
  isoToLocalDateTimeInput,
  localDateTimeInputToIso,
  validateWorkPeriodTimeRange,
} from '@/lib/operator-fleet-utils';
import {
  checkPhaseReopenEligibility,
  computePhaseQuickSummary,
  computeWorkPeriodDurationMs,
  formatQuickDurationMs,
  isJobLive,
  type PhaseAreaTag,
} from '@/lib/job-quick-detail-utils';
import {
  editOperatorWorkPeriodTime,
  reopenJobPhaseForAdmin,
} from '@/app/actions/operator-fleet-actions';

export interface QuickDetailMrpSummary {
  state: string;
  label: string;
  badgeClass: string;
  dotClass: string;
  details: string[];
}

export interface JobQuickDetailDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job: JobOrder | null;
  article?: Article | null;
  mrpSummary?: QuickDetailMrpSummary | null;
  materialsMap?: Map<string, RawMaterial>;
  poMap?: Map<string, PurchaseOrder[]>;
  mrpTimelines?: Map<string, MRPTimelineEntry[]>;
  withdrawalIndex?: WithdrawalIndexParam | null;
  activeSessions?: any[];
  phaseTemplates?: WorkPhaseTemplate[];
  globalSettings?: GlobalSettings | null;
  operators?: Operator[];
  onJobPatched?: (
    jobId: string,
    patch: Partial<JobOrder>,
    serverUpdatedAt?: string
  ) => void;
  onOpenTimeReport?: (job: JobOrder) => void;
  onPreviewODL?: (job: JobOrder) => void;
  onOpenEditModal?: (job: JobOrder) => void;
}

interface EditingPeriodState {
  phaseId: string;
  workPeriodIndex: number;
  startLocal: string;
  endLocal: string;
  isOpenPeriod: boolean;
}

interface MrpDisplayRow {
  key: string;
  code: string;
  description: string;
  unit: string;
  requiredQty: number;
  physicalStock: number | null;
  projectedBalance: number | null;
  statusKind:
    | 'WITHDRAWN'
    | 'EXTERNALIZED'
    | 'SESSION_OPEN'
    | 'GREEN'
    | 'LOW_STOCK'
    | 'ORDERED'
    | 'EXPEDITE_NEEDED'
    | 'SUPPLIER_LATE'
    | 'LATE'
    | 'RED'
    | 'LOADING';
  statusLabel: string;
  statusBadgeClass: string;
  detailText: string;
  openPOs: Array<{
    id: string;
    orderNumber: string;
    supplierName?: string;
    remainingQty: number;
    expectedDateStr: string;
  }>;
  actionMode: 'NONE' | 'ORDER' | 'EXPEDITE';
}

function formatDateIt(raw?: unknown): string {
  if (!raw) return '—';
  const d = parseRobustDate(raw);
  if (!d) return typeof raw === 'string' && raw.trim() ? raw : '—';
  return format(d, 'dd/MM/yyyy');
}

function formatDateTimeIt(raw?: unknown): string {
  if (!raw) return '—';
  const d = parseRobustDate(raw);
  if (!d) return '—';
  return format(d, 'dd/MM HH:mm');
}

function formatQty(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/\.?0+$/, '');
}

function getAreaBadgeClass(tag: PhaseAreaTag): string {
  switch (tag) {
    case 'MAG':
      return 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/40';
    case 'FIN':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40';
    case 'EST':
      return 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/40';
    default:
      return 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40';
  }
}

function getPhaseStatusMeta(status: JobPhase['status']): {
  label: string;
  badgeClass: string;
  icon: React.ReactNode;
} {
  switch (status) {
    case 'in-progress':
      return {
        label: 'In Corso',
        badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40',
        icon: <PlayCircle className="h-4 w-4 text-emerald-500 animate-pulse" />,
      };
    case 'paused':
      return {
        label: 'In Pausa',
        badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
        icon: <PauseCircle className="h-4 w-4 text-amber-500" />,
      };
    case 'completed':
      return {
        label: 'Completata',
        badgeClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40',
        icon: <CheckCircle2 className="h-4 w-4 text-blue-500" />,
      };
    case 'skipped':
      return {
        label: 'Saltata',
        badgeClass: 'bg-muted text-muted-foreground border-border',
        icon: <EyeOff className="h-4 w-4 text-muted-foreground" />,
      };
    default:
      return {
        label: 'In Attesa',
        badgeClass: 'bg-muted/70 text-muted-foreground border-border',
        icon: <Clock className="h-4 w-4 text-muted-foreground" />,
      };
  }
}

export function JobQuickDetailDialog({
  open,
  onOpenChange,
  job,
  article = null,
  mrpSummary = null,
  materialsMap,
  poMap,
  mrpTimelines,
  withdrawalIndex = null,
  activeSessions = [],
  phaseTemplates = [],
  globalSettings = null,
  operators: operatorsProp,
  onJobPatched,
  onOpenTimeReport,
  onPreviewODL,
  onOpenEditModal,
}: JobQuickDetailDialogProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const masterData = useMasterData();
  const { ensureOperatorsLoaded, ensureRawMaterialsLoaded } = masterData;
  const operatorsList = operatorsProp && operatorsProp.length > 0 ? operatorsProp : masterData.operators;
  const effectiveMaterialsMap = materialsMap && materialsMap.size > 0 ? materialsMap : masterData.rawMaterialsMap;

  useEffect(() => {
    if (!open) return;
    if (!operatorsProp || operatorsProp.length === 0) {
      void ensureOperatorsLoaded();
    }
    if (!materialsMap || materialsMap.size === 0) {
      void ensureRawMaterialsLoaded();
    }
  }, [open, operatorsProp, materialsMap, ensureOperatorsLoaded, ensureRawMaterialsLoaded]);

  const [activeTab, setActiveTab] = useState<'phases' | 'mrp'>('phases');
  const [expandedPhaseIds, setExpandedPhaseIds] = useState<Set<string>>(() => new Set());
  const [editingPeriod, setEditingPeriod] = useState<EditingPeriodState | null>(null);
  const [savingPeriod, setSavingPeriod] = useState(false);
  const [reopenConfirmPhase, setReopenConfirmPhase] = useState<JobPhase | null>(null);
  const [reopeningPhaseId, setReopeningPhaseId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const live = useMemo(() => isJobLive(job), [job]);
  const phaseTypes: ReadonlyArray<PhaseTypeConfig> | undefined = globalSettings?.phaseTypes;

  // Reset stati interni quando cambia la commessa o si chiude la modale
  useEffect(() => {
    if (!open) {
      setEditingPeriod(null);
      setReopenConfirmPhase(null);
      return;
    }
    setNowMs(Date.now());
    setEditingPeriod(null);
    setReopenConfirmPhase(null);
    setExpandedPhaseIds(new Set());
  }, [open, job?.id]);

  // Ticker locale 100% client-side solo se la modale è aperta e la commessa è LIVE
  useEffect(() => {
    if (!open || !live) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, [open, live]);

  const operatorsMap = useMemo(() => {
    const map = new Map<string, string>();
    (operatorsList || []).forEach((op) => {
      if (op.id) map.set(op.id, op.nome || op.id);
      if (op.uid) map.set(op.uid, op.nome || op.id);
    });
    return map;
  }, [operatorsList]);

  const sortedPhases = useMemo(() => {
    if (!job?.phases) return [];
    return [...job.phases].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  }, [job?.phases]);

  const phaseSummaries = useMemo(() => {
    return sortedPhases.map((phase) => ({
      phase,
      summary: computePhaseQuickSummary(phase, nowMs, phaseTypes),
    }));
  }, [sortedPhases, nowMs, phaseTypes]);

  const totals = useMemo(() => {
    const totalPhases = phaseSummaries.length;
    const completedPhases = phaseSummaries.filter(
      ({ phase }) => phase.status === 'completed' || phase.status === 'skipped'
    ).length;
    const totalMs = phaseSummaries.reduce((acc, item) => acc + item.summary.totalMs, 0);
    const activeOps = new Set<string>();
    phaseSummaries.forEach(({ summary }) => {
      summary.activeOperatorIds.forEach((opId) => activeOps.add(opId));
    });
    return {
      totalPhases,
      completedPhases,
      totalMs,
      activeOpNames: Array.from(activeOps).map((id) => operatorsMap.get(id) || id),
    };
  }, [phaseSummaries, operatorsMap]);

  // Costruzione righe MRP interamente dai dati già in memoria (0 letture Firestore)
  const mrpRows = useMemo<MrpDisplayRow[]>(() => {
    if (!open || !job) return [];

    let bom = job.billOfMaterials || [];
    if (bom.length === 0 && article?.billOfMaterials && article.billOfMaterials.length > 0) {
      bom = article.billOfMaterials.map((ab) => ({
        ...ab,
        component: ab.component,
        quantity: ab.quantity,
        unit: ab.unit,
        status: 'pending',
        isFromTemplate: true,
      }));
    }

    if (bom.length === 0) return [];

    const extSet = new Set(
      (job.externalizedMaterials || []).map((m) => String(m || '').trim().toUpperCase()).filter(Boolean)
    );
    const remainingWithdrawnByCode = new Map<string, number>();
    const rawMatTypes = globalSettings?.rawMaterialTypes || [];

    return bom.map((item, idx) => {
      const code = String(item.component || '').trim().toUpperCase();
      const rawMat = effectiveMaterialsMap?.get(code);
      const config = rawMatTypes.find((t) => t.id === rawMat?.type) || {
        defaultUnit: rawMat?.unitOfMeasure || item.unit || 'n',
      };
      const req = calculateBOMRequirement(job.qta || 0, item, rawMat as any, config as any);
      const requiredQty =
        item.fabbisognoTotale !== undefined &&
        item.fabbisognoTotale !== null &&
        Number(item.fabbisognoTotale) > 0
          ? Number(item.fabbisognoTotale)
          : req.totalInBaseUnits;

      const unit = rawMat?.unitOfMeasure || item.unit || 'n';
      const physicalStock =
        rawMat !== undefined
          ? unit === 'kg'
            ? (rawMat.currentWeightKg ?? rawMat.currentStockUnits ?? 0)
            : (rawMat.currentStockUnits ?? 0)
          : null;

      const matchingPOs = (poMap?.get(code) || [])
        .filter((po) => po.status !== 'received' && po.status !== 'cancelled')
        .map((po) => {
          const ordered = Number(po.quantity || 0);
          const received = Number(po.receivedQuantity || 0);
          const remaining = Math.max(0, ordered - received);
          return {
            id: po.id,
            orderNumber: po.orderNumber || po.id,
            supplierName: po.supplierName,
            remainingQty: remaining,
            expectedDateStr: formatDateIt(po.expectedDeliveryDate),
          };
        })
        .filter((po) => po.remainingQty > 0.0001);

      const timeline = mrpTimelines?.get(code) || [];
      const entry = timeline.find((e) => e.jobId === job.id);

      const baseRow = {
        key: `${code}-${idx}`,
        code: item.component || code || 'N/D',
        description: rawMat?.description || (item as any).description || '—',
        unit,
        requiredQty,
        physicalStock,
        projectedBalance: entry ? entry.projectedBalance : null,
        openPOs: matchingPOs,
      };

      if (extSet.has(code)) {
        return {
          ...baseRow,
          statusKind: 'EXTERNALIZED',
          statusLabel: 'C.to Lavoro',
          statusBadgeClass: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/40',
          detailText: 'Inviato a terzista (C.to Lavoro)',
          actionMode: 'NONE',
        };
      }

      const phaseCheck = isBOMItemPhaseCompleted(job, item, rawMat, phaseTemplates);
      const isDirectlyWithdrawnFlag = item.status === 'withdrawn' || item.withdrawn === true || phaseCheck.completed;

      let isSaturatedByWithdrawal = false;
      if (!isDirectlyWithdrawnFlag && code && withdrawalIndex) {
        if (!remainingWithdrawnByCode.has(code)) {
          remainingWithdrawnByCode.set(code, getJobComponentWithdrawnQty(job, code, withdrawalIndex));
        }
        const rem = remainingWithdrawnByCode.get(code) || 0;
        if (requiredQty > 0 && rem >= requiredQty - 0.001) {
          remainingWithdrawnByCode.set(code, Math.max(0, rem - requiredQty));
          isSaturatedByWithdrawal = true;
        } else if (requiredQty > 0) {
          remainingWithdrawnByCode.set(code, 0);
        }
      }

      if (isDirectlyWithdrawnFlag || isSaturatedByWithdrawal) {
        return {
          ...baseRow,
          statusKind: 'WITHDRAWN',
          statusLabel: 'Prelevato',
          statusBadgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
          detailText: phaseCheck.completed && phaseCheck.phaseName
            ? `Assolto da fase "${phaseCheck.phaseName}"`
            : isSaturatedByWithdrawal
              ? 'Coperto da scarico diretto a magazzino'
              : 'Già prelevato per la commessa',
          actionMode: 'NONE',
        };
      }

      const hasActiveSessionForComp = (activeSessions || []).some((s) => {
        if (s?.status !== 'open') return false;
        const sessCode = String(s.materialCode || '').trim().toUpperCase();
        if (sessCode !== code) return false;
        const ids: string[] = s.linkedJobOrderIds || [];
        const pfs: string[] = s.linkedJobOrderPFs || [];
        return (
          ids.includes(job.id) ||
          (job.ordinePF && (ids.includes(job.ordinePF) || pfs.includes(job.ordinePF)))
        );
      });

      if (hasActiveSessionForComp) {
        return {
          ...baseRow,
          statusKind: 'SESSION_OPEN',
          statusLabel: 'In Macchina',
          statusBadgeClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
          detailText: 'Sessione bobina/materiale aperta in officina',
          actionMode: 'NONE',
        };
      }

      if (!entry) {
        return {
          ...baseRow,
          statusKind: 'LOADING',
          statusLabel: 'In Verifica',
          statusBadgeClass: 'bg-muted text-muted-foreground border-border',
          detailText: 'Stato MRP non calcolato o non pendente',
          actionMode: 'ORDER',
        };
      }

      const cleanDetails = (entry.details || [])
        .filter((d) => !d.startsWith(' [DBG:') && !d.startsWith('Fabbisogno:'))
        .join(' · ');

      if (entry.status === 'RED') {
        return {
          ...baseRow,
          statusKind: 'RED',
          statusLabel: 'Mancante',
          statusBadgeClass: 'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/40 font-bold',
          detailText: cleanDetails || 'Stock e ordini insufficienti',
          actionMode: 'ORDER',
        };
      }
      if (entry.status === 'SUPPLIER_LATE') {
        return {
          ...baseRow,
          statusKind: 'SUPPLIER_LATE',
          statusLabel: 'Ritardo Forn.',
          statusBadgeClass: 'bg-red-600/15 text-red-700 dark:text-red-300 border-red-600/40 font-bold',
          detailText: cleanDetails || 'Ordine fornitore scaduto',
          actionMode: 'EXPEDITE',
        };
      }
      if (entry.status === 'EXPEDITE_NEEDED') {
        return {
          ...baseRow,
          statusKind: 'EXPEDITE_NEEDED',
          statusLabel: 'Da Anticipare',
          statusBadgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40 font-semibold',
          detailText: cleanDetails || 'Arrivo previsto dopo la consegna commessa',
          actionMode: 'EXPEDITE',
        };
      }
      if (entry.status === 'LATE') {
        return {
          ...baseRow,
          statusKind: 'LATE',
          statusLabel: 'Critico / Ritardo',
          statusBadgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40 font-semibold',
          detailText: cleanDetails || 'Copertura in ritardo',
          actionMode: 'EXPEDITE',
        };
      }
      if (entry.status === 'ORDERED' || entry.status === 'AMBER') {
        return {
          ...baseRow,
          statusKind: 'ORDERED',
          statusLabel: 'In Arrivo',
          statusBadgeClass: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
          detailText: cleanDetails || 'Coperto da ordine fornitore in arrivo',
          actionMode: 'EXPEDITE',
        };
      }
      if (entry.status === 'LOW_STOCK') {
        return {
          ...baseRow,
          statusKind: 'LOW_STOCK',
          statusLabel: 'Sottoscorta',
          statusBadgeClass: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
          detailText: cleanDetails || 'Disponibile ma sotto scorta minima',
          actionMode: 'ORDER',
        };
      }

      return {
        ...baseRow,
        statusKind: 'GREEN',
        statusLabel: 'OK (Stock)',
        statusBadgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
        detailText: cleanDetails || 'Disponibile a magazzino',
        actionMode: 'NONE',
      };
    });
  }, [
    open,
    job,
    article,
    effectiveMaterialsMap,
    poMap,
    mrpTimelines,
    withdrawalIndex,
    activeSessions,
    phaseTemplates,
    globalSettings,
  ]);

  const criticalMrpCount = useMemo(
    () =>
      mrpRows.filter((r) =>
        ['RED', 'SUPPLIER_LATE', 'EXPEDITE_NEEDED', 'LATE', 'LOW_STOCK'].includes(r.statusKind)
      ).length,
    [mrpRows]
  );

  if (!job) return null;

  const displayStatus = getJobDisplayStatus(job);
  const derivedStatus = getDerivedJobStatus(job, phaseTypes);
  const jobNote = (job.note || (job as any).notes || '').trim();
  const cleanOdl = job.numeroODLInterno || job.numeroODL || '';

  const toggleExpandPhase = (phaseId: string) => {
    setExpandedPhaseIds((prev) => {
      const next = new Set(prev);
      if (next.has(phaseId)) next.delete(phaseId);
      else next.add(phaseId);
      return next;
    });
  };

  const handleStartEditPeriod = (phase: JobPhase, wpIndex: number) => {
    const wp = phase.workPeriods?.[wpIndex];
    if (!wp) return;
    const startDate = parseRobustDate(wp.start);
    const endDate = wp.end ? parseRobustDate(wp.end) : null;
    const isOpenPeriod = wp.end === null || wp.end === undefined || wp.end === '';
    setEditingPeriod({
      phaseId: phase.id,
      workPeriodIndex: wpIndex,
      startLocal: startDate ? isoToLocalDateTimeInput(startDate) : '',
      endLocal: endDate ? isoToLocalDateTimeInput(endDate) : '',
      isOpenPeriod,
    });
    setExpandedPhaseIds((prev) => new Set(prev).add(phase.id));
  };

  const handleSaveEditedPeriod = async () => {
    if (!editingPeriod || !job) return;

    let startIso = '';
    let endIso = '';

    if (editingPeriod.isOpenPeriod) {
      const parsedStart = localDateTimeInputToIso(editingPeriod.startLocal);
      if (!parsedStart) {
        toast({
          variant: 'destructive',
          title: 'Orario non valido',
          description: 'Inserisci una data e ora di inizio valida.',
        });
        return;
      }
      startIso = parsedStart;
      endIso = '';
    } else {
      const validation = validateWorkPeriodTimeRange(
        editingPeriod.startLocal,
        editingPeriod.endLocal
      );
      if (!validation.valid || !validation.startIso || !validation.endIso) {
        toast({
          variant: 'destructive',
          title: 'Intervallo non valido',
          description: validation.error || "L'orario di fine non può essere precedente all'inizio.",
        });
        return;
      }
      startIso = validation.startIso;
      endIso = validation.endIso;
    }

    setSavingPeriod(true);
    try {
      const res = await editOperatorWorkPeriodTime(
        job.id,
        editingPeriod.phaseId,
        editingPeriod.workPeriodIndex,
        startIso,
        endIso,
        user?.uid
      );
      if (res.success) {
        toast({
          title: 'Timbratura aggiornata',
          description: res.message,
        });
        if (res.updatedPhases && onJobPatched) {
          onJobPatched(
            job.id,
            {
              phases: res.updatedPhases,
              ...(res.updatedAt ? { updatedAt: res.updatedAt as any } : {}),
            },
            res.updatedAt
          );
        }
        setEditingPeriod(null);
      } else {
        toast({
          variant: 'destructive',
          title: 'Errore salvataggio tempo',
          description: res.message,
        });
      }
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Errore salvataggio tempo',
        description: err?.message || 'Impossibile aggiornare il periodo di lavoro.',
      });
    } finally {
      setSavingPeriod(false);
    }
  };

  const handleConfirmReopenPhase = async () => {
    if (!reopenConfirmPhase || !job) return;
    const target = reopenConfirmPhase;
    setReopeningPhaseId(target.id);
    try {
      const res = await reopenJobPhaseForAdmin(job.id, target.id, user?.uid);
      if (res.success) {
        toast({
          title: 'Fase riaperta',
          description: res.message,
        });
        if (onJobPatched && (res.updatedPhases || res.updatedStatus)) {
          onJobPatched(
            job.id,
            {
              ...(res.updatedPhases ? { phases: res.updatedPhases } : {}),
              ...(res.updatedStatus ? { status: res.updatedStatus } : {}),
              forcedCompletion: false,
              overallEndTime: null,
              ...(res.updatedAt ? { updatedAt: res.updatedAt as any } : {}),
            },
            res.updatedAt
          );
        }
      } else {
        toast({
          variant: 'destructive',
          title: 'Impossibile riaprire la fase',
          description: res.message,
        });
      }
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Errore riapertura fase',
        description: err?.message || 'Operazione non riuscita.',
      });
    } finally {
      setReopeningPhaseId(null);
      setReopenConfirmPhase(null);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-5xl w-[96vw] max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden">
          {/* TESTATA COMMESSA */}
          <DialogHeader className="px-6 pt-5 pb-4 border-b bg-muted/20 space-y-3 text-left">
            <div className="flex flex-wrap items-start justify-between gap-3 pr-8">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle className="font-mono text-xl font-black tracking-tight">
                    {job.ordinePF || job.id}
                  </DialogTitle>
                  {cleanOdl && (
                    <Badge variant="outline" className="font-mono text-xs bg-background">
                      ODL {cleanOdl}
                    </Badge>
                  )}
                  {job.department && (
                    <Badge variant="secondary" className="text-xs font-bold">
                      {job.department}
                    </Badge>
                  )}
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-xs font-semibold',
                      displayStatus === 'Spedito' && 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/40',
                      displayStatus === 'Completato Prod.' && 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40',
                      displayStatus === 'In Produzione' && 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40',
                      displayStatus === 'Pianificata' && 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/40'
                    )}
                  >
                    {displayStatus}
                    {derivedStatus && derivedStatus !== 'DA_INIZIARE' && (
                      <span className="ml-1 opacity-75 text-[10px]">({derivedStatus.replace('_', ' ')})</span>
                    )}
                  </Badge>
                  {live && (
                    <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white border-none gap-1.5 text-[11px] font-black tracking-wide animate-pulse">
                      <span className="h-2 w-2 rounded-full bg-white inline-block" />
                      LIVE
                    </Badge>
                  )}
                  {job.isNcOrder && (
                    <Badge className="bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/50 text-[10px] font-black">
                      NC {job.sourceNcCode || ''}
                    </Badge>
                  )}
                </div>

                <DialogDescription className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-semibold text-foreground">{job.cliente || 'Cliente N/D'}</span>
                  <span>•</span>
                  <span className="font-mono font-semibold text-foreground">{job.details || 'Articolo N/D'}</span>
                  {article?.description && (
                    <span className="truncate max-w-[320px]" title={article.description}>
                      ({article.description})
                    </span>
                  )}
                  <span>•</span>
                  <span className="font-bold text-foreground">{job.qta || 0} pz</span>
                </DialogDescription>
              </div>

              {/* AZIONI RAPIDE TESTATA */}
              <div className="flex flex-wrap items-center gap-2">
                {onOpenTimeReport && (
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    className="h-8 text-xs gap-1.5"
                    onClick={() => onOpenTimeReport(job)}
                  >
                    <BarChart3 className="h-3.5 w-3.5" />
                    Report Tempi
                  </Button>
                )}
                {onPreviewODL && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs gap-1.5"
                    onClick={() => onPreviewODL(job)}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Anteprima ODL
                  </Button>
                )}
                {onOpenEditModal && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs gap-1.5"
                    onClick={() => onOpenEditModal(job)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Modifica
                  </Button>
                )}
              </div>
            </div>

            {/* BARRA DATE + NOTE + EVENTUALE PROBLEMA */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
              <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                <CalendarDays className="h-3.5 w-3.5 text-purple-500" />
                <span>Fine Prep. (MAG):</span>
                <span className="font-mono font-semibold text-foreground">
                  {formatDateIt(job.dataFinePreparazione)}
                </span>
              </div>
              <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                <CalendarDays className="h-3.5 w-3.5 text-blue-500" />
                <span>Consegna Finale:</span>
                <span className="font-mono font-semibold text-foreground">
                  {formatDateIt(job.dataConsegnaFinale)}
                </span>
              </div>
              {totals.activeOpNames.length > 0 && (
                <div className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                  <Users className="h-3.5 w-3.5" />
                  <span>In corso ora: {totals.activeOpNames.join(', ')}</span>
                </div>
              )}
            </div>

            {jobNote && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                <StickyNote className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="whitespace-pre-wrap break-words">
                  <span className="font-bold mr-1.5">Nota Commessa:</span>
                  {jobNote}
                </div>
              </div>
            )}

            {job.isProblemReported && (
              <div className="flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-bold">
                    Segnalazione Problema Attiva
                    {job.problemType ? ` (${job.problemType})` : ''}
                    {job.problemReportedBy ? ` · da ${job.problemReportedBy}` : ''}
                  </div>
                  {job.problemNotes && <div className="opacity-90">{job.problemNotes}</div>}
                </div>
              </div>
            )}
          </DialogHeader>

          {/* CORPO CON TAB */}
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as 'phases' | 'mrp')}
            className="flex-1 flex flex-col min-h-0"
          >
            <div className="px-6 pt-3 pb-2 border-b flex flex-wrap items-center justify-between gap-2 bg-background">
              <TabsList className="h-9">
                <TabsTrigger value="phases" className="text-xs gap-1.5">
                  <Factory className="h-3.5 w-3.5" />
                  Avanzamento Fasi &amp; Tempi
                  <Badge variant="secondary" className="ml-1 text-[10px] px-1.5 py-0 font-mono">
                    {totals.completedPhases}/{totals.totalPhases}
                  </Badge>
                </TabsTrigger>
                <TabsTrigger value="mrp" className="text-xs gap-1.5">
                  <Boxes className="h-3.5 w-3.5" />
                  MRP &amp; Materiali
                  {mrpRows.length > 0 && (
                    <Badge
                      variant={criticalMrpCount > 0 ? 'destructive' : 'secondary'}
                      className="ml-1 text-[10px] px-1.5 py-0 font-mono"
                    >
                      {criticalMrpCount > 0 ? `${criticalMrpCount} crit.` : mrpRows.length}
                    </Badge>
                  )}
                </TabsTrigger>
              </TabsList>

              {activeTab === 'phases' && (
                <div className="text-xs text-muted-foreground flex items-center gap-2">
                  <Clock className="h-3.5 w-3.5" />
                  <span>
                    Totale rilevato:{' '}
                    <strong className="font-mono text-foreground">
                      {formatQuickDurationMs(totals.totalMs)}
                    </strong>
                  </span>
                </div>
              )}

              {activeTab === 'mrp' && mrpSummary && (
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px]',
                      mrpSummary.badgeClass
                    )}
                  >
                    <span className={cn('h-2 w-2 rounded-full', mrpSummary.dotClass)} />
                    {mrpSummary.label}
                  </span>
                  <Button asChild size="sm" variant="outline" className="h-7 text-xs gap-1.5">
                    <Link href="/admin/purchase-orders" target="_blank" rel="noopener noreferrer">
                      <ShoppingCart className="h-3.5 w-3.5" />
                      Ordina / Sollecita
                      <ExternalLink className="h-3 w-3 opacity-75" />
                    </Link>
                  </Button>
                </div>
              )}
            </div>

            {/* TAB 1: AVANZAMENTO FASI & TEMPI */}
            <TabsContent
              value="phases"
              className="flex-1 overflow-y-auto px-6 py-4 mt-0 space-y-2.5"
            >
              {phaseSummaries.length === 0 ? (
                <div className="py-12 text-center text-sm text-muted-foreground border border-dashed rounded-lg">
                  Nessuna fase di lavorazione configurata per questa commessa.
                </div>
              ) : (
                phaseSummaries.map(({ phase, summary }, idx) => {
                  const statusMeta = getPhaseStatusMeta(phase.status);
                  const isExpanded = expandedPhaseIds.has(phase.id);
                  const periods = phase.workPeriods || [];
                  const hasPeriods = periods.length > 0;
                  const reopenCheck = checkPhaseReopenEligibility(job, phase);
                  const isReopening = reopeningPhaseId === phase.id;

                  return (
                    <div
                      key={phase.id || `${phase.name}-${idx}`}
                      className={cn(
                        'rounded-lg border bg-card transition-colors',
                        phase.status === 'in-progress' && 'border-emerald-500/50 bg-emerald-500/5'
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {hasPeriods ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 shrink-0"
                              onClick={() => toggleExpandPhase(phase.id)}
                              title={isExpanded ? 'Nascondi timbrature' : 'Mostra / modifica timbrature'}
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </Button>
                          ) : (
                            <span className="w-6 shrink-0 text-center text-[11px] font-mono text-muted-foreground">
                              {idx + 1}.
                            </span>
                          )}

                          {statusMeta.icon}

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-sm truncate">{phase.name}</span>
                              <Badge
                                variant="outline"
                                className={cn('text-[10px] px-1.5 py-0 font-bold', getAreaBadgeClass(summary.areaTag))}
                              >
                                {summary.areaTag}
                              </Badge>
                              {phase.isIndependent && (
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0 text-muted-foreground">
                                  Indip.
                                </Badge>
                              )}
                              <Badge
                                variant="outline"
                                className={cn('text-[10px] px-1.5 py-0', statusMeta.badgeClass)}
                              >
                                {statusMeta.label}
                              </Badge>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground mt-0.5">
                              {summary.operatorIds.length > 0 ? (
                                <span className="inline-flex items-center gap-1">
                                  <Users className="h-3 w-3" />
                                  {summary.operatorIds.map((opId, opIdx) => {
                                    const name = operatorsMap.get(opId) || opId;
                                    const isActiveNow = summary.activeOperatorIds.includes(opId);
                                    return (
                                      <React.Fragment key={opId}>
                                        {opIdx > 0 && ', '}
                                        <span className={cn(isActiveNow && 'text-emerald-600 dark:text-emerald-400 font-semibold')}>
                                          {name}
                                          {isActiveNow ? ' (attivo)' : ''}
                                        </span>
                                      </React.Fragment>
                                    );
                                  })}
                                </span>
                              ) : (
                                <span>Nessuna timbratura registrata</span>
                              )}

                              {phase.status === 'paused' && phase.pauseReason && (
                                <span className="text-amber-600 dark:text-amber-400 font-medium">
                                  · Pausa: {phase.pauseReason}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* TEMPO + AZIONI FASE */}
                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right mr-1">
                            <div
                              className={cn(
                                'font-mono text-xs font-bold',
                                summary.openPeriodsCount > 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-foreground'
                              )}
                            >
                              {phase.tracksTime === false ? (
                                <span className="italic font-normal text-muted-foreground">Non tracciata</span>
                              ) : (
                                summary.formattedTotal
                              )}
                            </div>
                            {hasPeriods && (
                              <div className="text-[10px] text-muted-foreground">
                                {periods.length} {periods.length === 1 ? 'turno' : 'turni'}
                              </div>
                            )}
                          </div>

                          {hasPeriods && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-xs gap-1 text-muted-foreground hover:text-foreground"
                              onClick={() => toggleExpandPhase(phase.id)}
                              title="Espandi o modifica timbrature operatori"
                            >
                              <Pencil className="h-3 w-3" />
                              <span className="hidden sm:inline">Tempi</span>
                            </Button>
                          )}

                          {phase.status === 'completed' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={!reopenCheck.allowed || isReopening}
                              title={
                                reopenCheck.allowed
                                  ? 'Riporta questa fase da Completata a In Pausa senza cancellare i tempi storici'
                                  : reopenCheck.reason
                              }
                              className="h-7 px-2.5 text-xs gap-1 border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10"
                              onClick={() => setReopenConfirmPhase(phase)}
                            >
                              {isReopening ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RotateCcw className="h-3 w-3" />
                              )}
                              Riapri Fase
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* DETTAGLIO TURNI / WORKPERIODS CON EDITING INLINE */}
                      {isExpanded && hasPeriods && (
                        <div className="border-t bg-muted/20 px-4 py-2.5 space-y-2">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Turni Operatore Registrati ({periods.length})
                          </div>
                          <div className="space-y-1.5">
                            {periods.map((wp, wpIdx) => {
                              const opName = operatorsMap.get(wp.operatorId) || wp.operatorId || 'Operatore';
                              const isOpenPeriod = wp.end === null || wp.end === undefined || wp.end === '';
                              const durationMs = computeWorkPeriodDurationMs(wp.start, wp.end, nowMs);
                              const isEditingThis =
                                editingPeriod?.phaseId === phase.id &&
                                editingPeriod?.workPeriodIndex === wpIdx;

                              if (isEditingThis && editingPeriod) {
                                return (
                                  <div
                                    key={wpIdx}
                                    className="rounded-md border border-primary/40 bg-background p-2.5 space-y-2"
                                  >
                                    <div className="flex items-center justify-between text-xs">
                                      <span className="font-semibold">
                                        Modifica turno #{wpIdx + 1} · {opName}
                                      </span>
                                      {editingPeriod.isOpenPeriod && (
                                        <Badge variant="outline" className="text-[10px] text-emerald-600 border-emerald-500/40">
                                          Turno aperto (modifica solo inizio)
                                        </Badge>
                                      )}
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                      <div className="space-y-1">
                                        <label className="text-[10px] uppercase font-semibold text-muted-foreground">
                                          Inizio
                                        </label>
                                        <Input
                                          type="datetime-local"
                                          value={editingPeriod.startLocal}
                                          onChange={(e) =>
                                            setEditingPeriod((prev) =>
                                              prev ? { ...prev, startLocal: e.target.value } : null
                                            )
                                          }
                                          className="h-8 text-xs font-mono"
                                          disabled={savingPeriod}
                                        />
                                      </div>
                                      <div className="space-y-1">
                                        <label className="text-[10px] uppercase font-semibold text-muted-foreground">
                                          Fine
                                        </label>
                                        <Input
                                          type="datetime-local"
                                          value={editingPeriod.endLocal}
                                          onChange={(e) =>
                                            setEditingPeriod((prev) =>
                                              prev ? { ...prev, endLocal: e.target.value } : null
                                            )
                                          }
                                          className="h-8 text-xs font-mono"
                                          disabled={savingPeriod || editingPeriod.isOpenPeriod}
                                        />
                                      </div>
                                    </div>
                                    <div className="flex items-center justify-end gap-2">
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 text-xs gap-1"
                                        disabled={savingPeriod}
                                        onClick={() => setEditingPeriod(null)}
                                      >
                                        <X className="h-3 w-3" />
                                        Annulla
                                      </Button>
                                      <Button
                                        type="button"
                                        size="sm"
                                        className="h-7 text-xs gap-1"
                                        disabled={savingPeriod}
                                        onClick={handleSaveEditedPeriod}
                                      >
                                        {savingPeriod ? (
                                          <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                          <Save className="h-3 w-3" />
                                        )}
                                        Salva Orari
                                      </Button>
                                    </div>
                                  </div>
                                );
                              }

                              return (
                                <div
                                  key={wpIdx}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-background/80 px-3 py-1.5 text-xs"
                                >
                                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                                    <span className="font-medium text-foreground min-w-[120px]">{opName}</span>
                                    <span className="font-mono text-muted-foreground">
                                      {formatDateTimeIt(wp.start)} →{' '}
                                      {isOpenPeriod ? (
                                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                                          In corso
                                        </span>
                                      ) : (
                                        formatDateTimeIt(wp.end)
                                      )}
                                    </span>
                                    {wp.reason && (
                                      <span className="text-[11px] text-amber-600 dark:text-amber-400">
                                        ({wp.reason})
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono font-semibold text-foreground">
                                      {formatQuickDurationMs(durationMs)}
                                    </span>
                                    <Button
                                      type="button"
                                      size="icon"
                                      variant="ghost"
                                      className="h-6 w-6 text-muted-foreground hover:text-primary"
                                      title="Modifica data/ora turno"
                                      onClick={() => handleStartEditPeriod(phase, wpIdx)}
                                    >
                                      <Pencil className="h-3 w-3" />
                                    </Button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </TabsContent>

            {/* TAB 2: MRP & MATERIALI IN GRANDE */}
            <TabsContent
              value="mrp"
              className="flex-1 overflow-y-auto px-6 py-4 mt-0 space-y-3"
            >
              {mrpRows.length === 0 ? (
                <div className="py-12 text-center text-sm text-muted-foreground border border-dashed rounded-lg space-y-2">
                  <Boxes className="h-8 w-8 mx-auto opacity-30" />
                  <div>Nessuna distinta base (BOM) associata a questa commessa o articolo.</div>
                </div>
              ) : (
                <div className="rounded-lg border overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/40">
                        <TableHead className="text-xs font-bold">Codice Mat.</TableHead>
                        <TableHead className="text-xs font-bold">Descrizione</TableHead>
                        <TableHead className="text-xs font-bold text-right">Fabbisogno</TableHead>
                        <TableHead className="text-xs font-bold text-right">Giacenza / Saldo MRP</TableHead>
                        <TableHead className="text-xs font-bold">Stato</TableHead>
                        <TableHead className="text-xs font-bold">Ordini Fornitore / Arrivi</TableHead>
                        <TableHead className="text-xs font-bold text-right">Azione</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {mrpRows.map((row) => (
                        <TableRow key={row.key}>
                          <TableCell className="font-mono text-xs font-bold whitespace-nowrap">
                            {row.code}
                          </TableCell>
                          <TableCell className="text-xs max-w-[220px]">
                            <div className="truncate font-medium" title={row.description}>
                              {row.description}
                            </div>
                            {row.detailText && (
                              <div className="text-[10px] text-muted-foreground truncate" title={row.detailText}>
                                {row.detailText}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-xs font-mono text-right whitespace-nowrap font-semibold">
                            {formatQty(row.requiredQty)} {row.unit}
                          </TableCell>
                          <TableCell className="text-xs font-mono text-right whitespace-nowrap">
                            <div>
                              Stock: <span className="font-semibold">{formatQty(row.physicalStock)} {row.unit}</span>
                            </div>
                            {row.projectedBalance !== null && (
                              <div
                                className={cn(
                                  'text-[10px]',
                                  row.projectedBalance < -0.001
                                    ? 'text-red-600 dark:text-red-400 font-bold'
                                    : 'text-muted-foreground'
                                )}
                              >
                                Saldo: {formatQty(row.projectedBalance)} {row.unit}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <Badge variant="outline" className={cn('text-[10px]', row.statusBadgeClass)}>
                              {row.statusLabel}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs">
                            {row.openPOs.length > 0 ? (
                              <div className="space-y-1">
                                {row.openPOs.slice(0, 3).map((po) => (
                                  <div
                                    key={po.id}
                                    className="inline-flex items-center gap-1.5 text-[11px] bg-muted/50 border rounded px-1.5 py-0.5 mr-1"
                                  >
                                    <Truck className="h-3 w-3 text-indigo-500 shrink-0" />
                                    <span className="font-mono font-semibold">{po.orderNumber}</span>
                                    <span className="text-muted-foreground">
                                      ({formatQty(po.remainingQty)} {row.unit} · {po.expectedDateStr})
                                    </span>
                                  </div>
                                ))}
                                {row.openPOs.length > 3 && (
                                  <span className="text-[10px] text-muted-foreground">
                                    +{row.openPOs.length - 3} altri
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            {row.actionMode !== 'NONE' ? (
                              <Button
                                asChild
                                size="sm"
                                variant={row.statusKind === 'RED' || row.statusKind === 'SUPPLIER_LATE' ? 'destructive' : 'outline'}
                                className="h-7 px-2 text-[11px] gap-1"
                              >
                                <Link
                                  href={`/admin/purchase-orders?materialCode=${encodeURIComponent(row.code)}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={`Apri Ordini Fornitore filtrato su ${row.code}`}
                                >
                                  <ShoppingCart className="h-3 w-3" />
                                  {row.actionMode === 'EXPEDITE' ? 'Sollecita' : 'Ordina'}
                                </Link>
                              </Button>
                            ) : (
                              <span className="inline-flex items-center text-[11px] text-emerald-600 dark:text-emerald-400">
                                <Check className="h-3.5 w-3.5" />
                              </span>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

      {/* CONFERMA LEGGERA RIAPRI FASE */}
      <AlertDialog
        open={Boolean(reopenConfirmPhase)}
        onOpenChange={(isOpen) => {
          if (!isOpen && !reopeningPhaseId) setReopenConfirmPhase(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Riaprire la fase &ldquo;{reopenConfirmPhase?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              La fase verrà riportata dallo stato <strong>Completata</strong> allo stato{' '}
              <strong>In Pausa</strong> senza cancellare né alterare le timbrature storiche. Lo
              stato globale della commessa verrà riallineato automaticamente.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(reopeningPhaseId)}>Annulla</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleConfirmReopenPhase();
              }}
              disabled={Boolean(reopeningPhaseId)}
              className="bg-amber-600 hover:bg-amber-700 text-white"
            >
              {reopeningPhaseId ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Riapertura...
                </>
              ) : (
                'Conferma Riapertura'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default JobQuickDetailDialog;
