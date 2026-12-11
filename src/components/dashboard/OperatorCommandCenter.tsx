"use client";

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { db } from "@/lib/firebase";
import { collection, onSnapshot, query, orderBy } from "firebase/firestore";
import {
  forcePauseOperators,
  getOperatorDashboardData,
  editOperatorWorkPeriodTime,
  reopenOperatorPhase,
} from "@/app/admin/production-console/actions";
import {
  Loader2,
  Pause,
  Edit2,
  RotateCcw,
  Save,
  X,
  Activity,
  Lock,
  Clock,
  AlertTriangle,
  Search,
} from "lucide-react";
import { useAuth } from '@/components/auth/AuthProvider';
import { format, parseISO } from 'date-fns';
import type { Operator } from '@/types';
import {
  filterAndSortFleetOperators,
  computeFleetSummaryCounts,
  isoToLocalDateTimeInput,
  validateWorkPeriodTimeRange,
  getDefaultForcedCloseLocalInput,
  type OperatorFleetStatus,
} from '@/lib/operator-fleet-utils';

const DEPT_FILTERS = ['ALL', 'CP', 'CG', 'BF', 'MAG'] as const;

const STATUS_FILTERS: Array<{ value: 'ALL' | OperatorFleetStatus; label: string }> = [
  { value: 'ALL', label: 'Tutti' },
  { value: 'RUNNING', label: 'Attivi' },
  { value: 'PAUSED', label: 'In Pausa' },
  { value: 'INACTIVE', label: 'Inattivi' },
];

export default function OperatorCommandCenter({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [operators, setOperators] = useState<Operator[]>([]);
  const [loading, setLoading] = useState(true);

  // Filtri e ticker locale live (zero query Firestore extra)
  const [deptFilter, setDeptFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | OperatorFleetStatus>('ALL');
  const [search, setSearch] = useState<string>('');
  const [includeAdminAndTest, setIncludeAdminAndTest] = useState<boolean>(false);
  const [nowTick, setNowTick] = useState<Date>(() => new Date());

  // Stato accordion & timeline
  const [expandedOpId, setExpandedOpId] = useState<string>('');
  const [timelineData, setTimelineData] = useState<Record<string, any[]>>({});
  const [activeJobsData, setActiveJobsData] = useState<Record<string, any[]>>({});
  const [loadingTimelines, setLoadingTimelines] = useState<Record<string, boolean>>({});
  const [editingLog, setEditingLog] = useState<{ id: string; startLocal: string; endLocal: string } | null>(null);

  // Stato popover "Chiudi a Orario" e lock azioni riga
  const [closeAtPopoverOpId, setCloseAtPopoverOpId] = useState<string | null>(null);
  const [closeAtInputLocal, setCloseAtInputLocal] = useState<string>('');
  const [busyOpId, setBusyOpId] = useState<string | null>(null);

  // Listener onSnapshot attivo esclusivamente a drawer aperto
  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setNowTick(new Date());
    const q = query(collection(db, 'operators'), orderBy('nome'));
    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const ops = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Operator));
        setOperators(ops);
        setLoading(false);
      },
      (error) => {
        console.warn("Avviso listener real-time operatori CommandCenter (errore di rete gestito):", error);
        setLoading(false);
      }
    );
    return () => unsubscribe();
  }, [open]);

  // Unico ticker locale ogni 30s (solo a drawer aperto, zero query Firestore)
  useEffect(() => {
    if (!open) return;
    const interval = setInterval(() => {
      setNowTick(new Date());
    }, 30_000);
    return () => clearInterval(interval);
  }, [open]);

  const loadTimeline = useCallback(
    async (operatorId: string, activeJobId?: string | null, activePhaseName?: string | null) => {
      setLoadingTimelines((prev) => ({ ...prev, [operatorId]: true }));
      try {
        const data = await getOperatorDashboardData(operatorId, activeJobId, activePhaseName, user?.uid);
        setTimelineData((prev) => ({ ...prev, [operatorId]: data.timeline }));
        setActiveJobsData((prev) => ({ ...prev, [operatorId]: data.activeOrPausedJobs }));
      } catch (err) {
        console.error(err);
        toast({ title: "Errore", description: "Impossibile caricare la timeline.", variant: "destructive" });
      } finally {
        setLoadingTimelines((prev) => ({ ...prev, [operatorId]: false }));
      }
    },
    [toast, user?.uid]
  );

  // Lista base per contatori di reparto (senza filtro stato/ricerca, così i contatori restano visibili)
  const deptScopedItems = useMemo(
    () =>
      filterAndSortFleetOperators(operators, {
        deptFilter,
        statusFilter: 'ALL',
        search: '',
        includeAdminAndTest,
        now: nowTick,
      }),
    [operators, deptFilter, includeAdminAndTest, nowTick]
  );

  const summaryCounts = useMemo(() => computeFleetSummaryCounts(deptScopedItems), [deptScopedItems]);

  const visibleItems = useMemo(
    () =>
      filterAndSortFleetOperators(operators, {
        deptFilter,
        statusFilter,
        search,
        includeAdminAndTest,
        now: nowTick,
      }),
    [operators, deptFilter, statusFilter, search, includeAdminAndTest, nowTick]
  );

  const handleForcePause = async (operator: Operator) => {
    const targetJobId = operator.activeJobDocId || operator.activeJobId;
    if (!targetJobId) {
      toast({ title: "Attenzione", description: "L'operatore non è attivo su nessuna commessa." });
      return;
    }
    setBusyOpId(operator.id);
    try {
      const res = await forcePauseOperators(
        targetJobId,
        [operator.id],
        user?.uid,
        "Pausa Forzata da Admin",
        "Pausa Forzata da Torre di Controllo"
      );
      if (res.success) {
        toast({ title: "Successo", description: res.message || "Operatore messo in pausa." });
        if (expandedOpId === operator.id) {
          await loadTimeline(operator.id, null, null);
        }
      } else {
        toast({ title: "Errore", description: res.message, variant: "destructive" });
      }
    } finally {
      setBusyOpId(null);
    }
  };

  const handleOpenCloseAtPopover = (operator: Operator) => {
    setCloseAtPopoverOpId(operator.id);
    setCloseAtInputLocal(getDefaultForcedCloseLocalInput(operator.activeSessionStart, nowTick));
  };

  const handleConfirmCloseAtTime = async (operator: Operator) => {
    const targetJobId = operator.activeJobDocId || operator.activeJobId;
    if (!targetJobId) {
      toast({ title: "Attenzione", description: "L'operatore non è attivo su nessuna commessa.", variant: "destructive" });
      return;
    }

    const parsedClose = validateWorkPeriodTimeRange(
      operator.activeSessionStart || new Date(0).toISOString(),
      closeAtInputLocal
    );
    if (!parsedClose.valid || !parsedClose.endIso) {
      toast({
        title: "Orario non valido",
        description: parsedClose.error || "Verifica la data e l'ora inserite.",
        variant: "destructive",
      });
      return;
    }

    if (new Date(parsedClose.endIso).getTime() > Date.now()) {
      toast({
        title: "Orario non valido",
        description: "L'orario di chiusura non può essere nel futuro.",
        variant: "destructive",
      });
      return;
    }

    setBusyOpId(operator.id);
    try {
      const res = await forcePauseOperators(
        targetJobId,
        [operator.id],
        user?.uid,
        "Chiusura Fine Turno (Admin)",
        "Chiusura a orario da Torre di Controllo",
        parsedClose.endIso
      );
      if (res.success) {
        toast({ title: "Sessione chiusa", description: "Timbratura chiusa all'orario indicato." });
        setCloseAtPopoverOpId(null);
        if (expandedOpId === operator.id) {
          await loadTimeline(operator.id, null, null);
        }
      } else {
        toast({ title: "Errore", description: res.message, variant: "destructive" });
      }
    } finally {
      setBusyOpId(null);
    }
  };

  const handleSaveTime = async (opId: string, jobId: string, phaseId: string, wpIndex: number) => {
    if (!editingLog) return;
    const validation = validateWorkPeriodTimeRange(editingLog.startLocal, editingLog.endLocal);
    if (!validation.valid || !validation.startIso || !validation.endIso) {
      toast({
        title: "Intervallo orario non valido",
        description: validation.error || "Controlla inizio e fine prima di salvare.",
        variant: "destructive",
      });
      return;
    }

    const res = await editOperatorWorkPeriodTime(
      jobId,
      phaseId,
      wpIndex,
      validation.startIso,
      validation.endIso,
      user?.uid || ''
    );
    if (res.success) {
      toast({ title: "Successo", description: "Tempo aggiornato correttamente." });
      setEditingLog(null);
      const op = operators.find((o) => o.id === opId);
      await loadTimeline(opId, op?.activeJobDocId || op?.activeJobId, op?.activePhaseName);
    } else {
      toast({ title: "Errore", description: res.message, variant: "destructive" });
    }
  };

  const handleReopenPhase = async (opId: string, jobId: string, phaseId: string) => {
    const res = await reopenOperatorPhase(jobId, phaseId, opId, user?.uid || '');
    if (res.success) {
      toast({ title: "Fase Riaperta", description: res.message });
      await loadTimeline(opId, jobId, null);
    } else {
      toast({ title: "Errore", description: res.message, variant: "destructive" });
    }
  };

  const getInitials = (name: string) =>
    (name || '?')
      .split(' ')
      .filter(Boolean)
      .map((n) => n[0])
      .join('')
      .substring(0, 2)
      .toUpperCase();

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent side="right" className="w-full sm:max-w-2xl md:max-w-3xl overflow-y-auto">
        <SheetHeader className="mb-4 border-b pb-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <SheetTitle className="flex items-center gap-2 text-2xl font-bold font-headline">
                <Activity className="h-6 w-6 text-blue-600" />
                Torre di Controllo Operatori
              </SheetTitle>
              <p className="text-xs text-muted-foreground mt-1">
                Monitoraggio live di reparti, sessioni attive e anomalie temporali.
              </p>
            </div>
          </div>

          {/* Mini-contatori live */}
          <div className="flex flex-wrap items-center gap-2 pt-3">
            <Badge className="bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-semibold">
              Attivi: {summaryCounts.running}
            </Badge>
            <Badge className="bg-amber-500/15 text-amber-400 border border-amber-500/30 font-semibold">
              In Pausa: {summaryCounts.paused}
            </Badge>
            <Badge className="bg-slate-800 text-slate-300 border border-slate-700 font-semibold">
              Inattivi: {summaryCounts.inactive}
            </Badge>
            {summaryCounts.anomalies > 0 && (
              <Badge className="bg-red-500/20 text-red-400 border border-red-500/40 font-semibold animate-pulse gap-1">
                <AlertTriangle className="h-3 w-3" />
                Anomalie: {summaryCounts.anomalies}
              </Badge>
            )}
          </div>

          {/* Filtri Reparto + Stato + Ricerca + Toggle Admin/Test */}
          <div className="space-y-2.5 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {DEPT_FILTERS.map((dept) => (
                  <Button
                    key={dept}
                    type="button"
                    size="sm"
                    variant={deptFilter === dept ? 'default' : 'outline'}
                    className="h-7 px-2.5 text-xs font-semibold"
                    onClick={() => setDeptFilter(dept)}
                  >
                    {dept === 'ALL' ? 'TUTTI' : dept}
                  </Button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1">
                {STATUS_FILTERS.map((sf) => (
                  <Button
                    key={sf.value}
                    type="button"
                    size="sm"
                    variant={statusFilter === sf.value ? 'secondary' : 'ghost'}
                    className="h-7 px-2 text-xs"
                    onClick={() => setStatusFilter(sf.value)}
                  >
                    {sf.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cerca operatore, commessa o fase..."
                  className="h-8 pl-8 text-xs"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none px-1">
                <Checkbox
                  checked={includeAdminAndTest}
                  onCheckedChange={(checked) => setIncludeAdminAndTest(Boolean(checked))}
                />
                <span>Mostra Admin / Test</span>
              </label>
            </div>
          </div>
        </SheetHeader>

        {loading ? (
          <div className="flex justify-center p-8">
            <Loader2 className="h-8 w-8 animate-spin text-slate-400" />
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="text-sm text-muted-foreground text-center py-10 border border-dashed rounded-lg">
            Nessun operatore corrisponde ai filtri selezionati.
          </div>
        ) : (
          <Accordion
            type="single"
            collapsible
            value={expandedOpId}
            className="w-full space-y-2"
            onValueChange={(val) => {
              setExpandedOpId(val);
              if (val) {
                const op = operators.find((o) => o.id === val);
                loadTimeline(val, op?.activeJobDocId || op?.activeJobId, op?.activePhaseName);
              }
            }}
          >
            {visibleItems.map(({ operator: op, fleetStatus, anomaly, displayDepartments }) => {
              const isRunning = fleetStatus === 'RUNNING';
              const isPaused = fleetStatus === 'PAUSED';
              const displayStatus = isRunning ? 'ATTIVO' : isPaused ? 'IN PAUSA' : 'INATTIVO';
              const jobLabel = op.activeJobId
                ? decodeURIComponent(op.activeJobId)
                : op.activeJobDocId
                  ? decodeURIComponent(op.activeJobDocId)
                  : '';
              const isBusy = busyOpId === op.id;

              return (
                <AccordionItem
                  key={op.id}
                  value={op.id}
                  className={`rounded-lg px-3 sm:px-4 overflow-hidden border ${
                    isRunning && anomaly.level === 'CRITICAL'
                      ? 'border-red-500/50 bg-red-950/15'
                      : isRunning && anomaly.level === 'LONG'
                        ? 'border-amber-500/40 bg-slate-900/60'
                        : 'border-slate-800 bg-slate-900/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <AccordionTrigger className="flex-1 hover:no-underline py-3 text-left">
                      <div className="flex items-center gap-3 min-w-0 pr-2">
                        <div
                          className={`h-9 w-9 shrink-0 rounded-full flex items-center justify-center text-white text-xs font-bold ${
                            isRunning ? 'bg-emerald-600' : isPaused ? 'bg-amber-500' : 'bg-slate-500'
                          }`}
                        >
                          {getInitials(op.nome)}
                        </div>

                        <div className="flex flex-col items-start min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-100 truncate">{op.nome}</span>
                            {displayDepartments.map((dept) => (
                              <Badge
                                key={dept}
                                variant="outline"
                                className="h-4 px-1.5 text-[10px] font-bold bg-slate-800/80 text-slate-300 border-slate-700"
                              >
                                {dept}
                              </Badge>
                            ))}
                            {op.role !== 'operator' && (
                              <Badge
                                variant="outline"
                                className="h-4 px-1.5 text-[10px] bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                              >
                                {op.role.toUpperCase()}
                              </Badge>
                            )}
                            {op.isReal === false && (
                              <Badge
                                variant="outline"
                                className="h-4 px-1.5 text-[10px] bg-slate-700/50 text-slate-400 border-slate-600"
                              >
                                TEST
                              </Badge>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-xs mt-1">
                            <Badge
                              variant={isRunning ? 'default' : isPaused ? 'secondary' : 'outline'}
                              className={
                                isRunning
                                  ? 'bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30 border-emerald-500/30 text-[10px]'
                                  : isPaused
                                    ? 'bg-amber-500/20 text-amber-400 hover:bg-amber-500/30 border-amber-500/30 text-[10px]'
                                    : 'bg-slate-800 text-slate-400 border-slate-700 text-[10px]'
                              }
                            >
                              {displayStatus}
                            </Badge>

                            {isRunning && op.activePhaseName && (
                              <span
                                className="text-slate-200 font-medium truncate max-w-[220px] sm:max-w-[290px]"
                                title={`${op.activePhaseName}${jobLabel ? ` · ${jobLabel}` : ''}`}
                              >
                                {op.activePhaseName}
                                {jobLabel ? ` · ${jobLabel}` : ''}
                              </span>
                            )}

                            {isRunning && op.activeSessionStart && (
                              <span className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-300">
                                <Clock className="h-3 w-3" />
                                {anomaly.formattedDuration}
                              </span>
                            )}

                            {isRunning && anomaly.level === 'LONG' && (
                              <Badge className="bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px]">
                                &gt; 4h
                              </Badge>
                            )}

                            {isRunning && anomaly.level === 'CRITICAL' && (
                              <Badge className="bg-red-500/25 text-red-300 border border-red-500/50 text-[10px] animate-pulse">
                                {anomaly.startedPreviousDay ? 'Da ieri' : '> 8h'}
                              </Badge>
                            )}

                            {isPaused && jobLabel && (
                              <span className="text-amber-300/80 truncate max-w-[220px]">
                                In pausa su {jobLabel}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </AccordionTrigger>

                    {isRunning && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          className="h-7 px-2 text-xs text-amber-400 border-amber-500/50 hover:bg-amber-500/10 hover:text-amber-300 bg-transparent"
                          onClick={() => handleForcePause(op)}
                        >
                          {isBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Pause className="h-3.5 w-3.5 sm:mr-1" />
                          )}
                          <span className="hidden sm:inline">Pausa Forzata</span>
                        </Button>

                        <Popover
                          open={closeAtPopoverOpId === op.id}
                          onOpenChange={(isOpen) => {
                            if (isOpen) {
                              handleOpenCloseAtPopover(op);
                            } else {
                              setCloseAtPopoverOpId(null);
                            }
                          }}
                        >
                          <PopoverTrigger asChild>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isBusy}
                              className="h-7 px-2 text-xs text-sky-400 border-sky-500/40 hover:bg-sky-500/10 hover:text-sky-300 bg-transparent"
                              title="Chiudi sessione a un orario specifico (es. 17:30 di ieri)"
                            >
                              <Clock className="h-3.5 w-3.5 sm:mr-1" />
                              <span className="hidden md:inline">Chiudi a Orario</span>
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent align="end" className="w-80 space-y-3">
                            <div className="space-y-1">
                              <h4 className="font-semibold text-sm">Chiudi Sessione a Orario</h4>
                              <p className="text-xs text-muted-foreground">
                                Imposta l&apos;orario effettivo di fine turno per {op.nome} (ora locale) senza sporcare le medie storiche.
                              </p>
                            </div>
                            <Input
                              type="datetime-local"
                              value={closeAtInputLocal}
                              onChange={(e) => setCloseAtInputLocal(e.target.value)}
                              className="h-8 text-xs"
                            />
                            <div className="flex justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setCloseAtPopoverOpId(null)}
                              >
                                Annulla
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                disabled={isBusy}
                                onClick={() => handleConfirmCloseAtTime(op)}
                              >
                                Conferma Chiusura
                              </Button>
                            </div>
                          </PopoverContent>
                        </Popover>
                      </div>
                    )}
                  </div>

                  <AccordionContent className="pt-2 pb-4 space-y-4">
                    {/* SEZIONE 1: ATTIVITÀ IN CORSO / IN SOSPESO */}
                    {activeJobsData[op.id]?.length > 0 && (
                      <div className="bg-slate-800/50 rounded-md p-4 border border-slate-700/50">
                        <h4 className="font-semibold text-sm mb-3 text-slate-300">Attività in Corso / In Sospeso</h4>
                        <div className="space-y-3">
                          {activeJobsData[op.id].map((job, idx) => {
                            const jobPaused = job.phaseStatus === 'paused';
                            const percent =
                              job.expectedMinutes > 0
                                ? Math.min(100, (job.detectedMinutes / job.expectedMinutes) * 100)
                                : 0;
                            const remaining = Math.max(0, job.expectedMinutes - job.detectedMinutes);

                            return (
                              <div
                                key={`${job.jobId}-${job.phaseId}-${idx}`}
                                className={`p-3 border rounded-md shadow-sm text-sm ${
                                  jobPaused
                                    ? 'bg-amber-950/20 border-amber-500/30'
                                    : 'bg-slate-800 border-blue-500/30'
                                }`}
                              >
                                <div className="flex justify-between items-start mb-2">
                                  <div>
                                    <div className="font-semibold text-slate-200">
                                      {job.jobOrderPF}{' '}
                                      <span className="text-slate-400 font-normal">| {job.phaseName}</span>
                                    </div>
                                    <div className="text-xs text-slate-400 truncate max-w-[250px]" title={job.details}>
                                      {job.details}
                                    </div>
                                  </div>
                                  <Badge
                                    variant={jobPaused ? 'secondary' : 'default'}
                                    className={
                                      jobPaused
                                        ? 'bg-amber-500/20 text-amber-400 border-amber-500/30'
                                        : 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                                    }
                                  >
                                    {jobPaused ? 'IN PAUSA' : 'IN PRODUZIONE'}
                                  </Badge>
                                </div>
                                <div className="flex justify-between text-xs mb-1 mt-3">
                                  <span className="text-slate-400">
                                    Inizio: {job.sessionStart ? format(parseISO(job.sessionStart), 'dd/MM HH:mm') : 'N/D'}
                                  </span>
                                  <span className="font-medium text-slate-300">
                                    Speso: {Math.round(job.detectedMinutes)}m / {Math.round(job.expectedMinutes)}m
                                    {remaining > 0 && ` (Residuo ~${Math.round(remaining)}m)`}
                                  </span>
                                </div>
                                <div className="w-full bg-slate-700 rounded-full h-1.5 mt-1">
                                  <div
                                    className={`${jobPaused ? 'bg-amber-500' : 'bg-blue-500'} h-1.5 rounded-full`}
                                    style={{ width: `${percent}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* SEZIONE 2: TIMELINE DI OGGI */}
                    <div className="bg-slate-800/50 rounded-md p-4 border border-slate-700/50">
                      <div className="flex justify-between items-center mb-3">
                        <h4 className="font-semibold text-sm text-slate-300">Timeline di Oggi</h4>
                        {timelineData[op.id]?.length > 0 && (
                          <Badge
                            variant="outline"
                            className="bg-slate-900 border-slate-700 text-slate-300 font-normal shadow-sm"
                          >
                            Totale Chiuso:{' '}
                            {(() => {
                              const totalMs = timelineData[op.id].reduce((acc: number, log: any) => {
                                if (log.start && log.end) {
                                  return (
                                    acc +
                                    Math.max(0, new Date(log.end).getTime() - new Date(log.start).getTime())
                                  );
                                }
                                return acc;
                              }, 0);
                              const totalMin = Math.round(totalMs / 60000);
                              return `${Math.floor(totalMin / 60)
                                .toString()
                                .padStart(2, '0')}:${(totalMin % 60).toString().padStart(2, '0')}`;
                            })()}
                          </Badge>
                        )}
                      </div>

                      {loadingTimelines[op.id] ? (
                        <div className="flex justify-center py-4">
                          <Loader2 className="h-5 w-5 animate-spin" />
                        </div>
                      ) : timelineData[op.id]?.length > 0 ? (
                        <div className="space-y-3">
                          {timelineData[op.id].map((log) => {
                            const logId = `${log.jobId}-${log.phaseId}-${log.workPeriodIndex}`;
                            const isEditing = editingLog?.id === logId;

                            return (
                              <div
                                key={logId}
                                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 bg-slate-800 border border-slate-700 rounded-md shadow-sm text-sm"
                              >
                                <div className="flex-1 min-w-0">
                                  <div className="font-medium text-slate-200 truncate">
                                    {log.jobOrderPF}{' '}
                                    <span className="text-slate-400 font-normal">| {log.phaseName}</span>
                                  </div>
                                  <div className="text-xs text-slate-400 truncate" title={log.details}>
                                    {log.details}
                                  </div>
                                </div>

                                {isEditing ? (
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Input
                                      type="datetime-local"
                                      className="h-8 text-xs w-[175px] bg-slate-900 border-slate-600 text-slate-200"
                                      value={editingLog.startLocal}
                                      onChange={(e) =>
                                        setEditingLog({ ...editingLog, startLocal: e.target.value })
                                      }
                                    />
                                    <span className="text-slate-400">-</span>
                                    <Input
                                      type="datetime-local"
                                      className="h-8 text-xs w-[175px] bg-slate-900 border-slate-600 text-slate-200"
                                      value={editingLog.endLocal}
                                      onChange={(e) =>
                                        setEditingLog({ ...editingLog, endLocal: e.target.value })
                                      }
                                    />
                                    <Button
                                      type="button"
                                      size="icon"
                                      variant="ghost"
                                      className="h-8 w-8 text-green-500 hover:text-green-400 hover:bg-slate-700"
                                      onClick={() => handleSaveTime(op.id, log.jobId, log.phaseId, log.workPeriodIndex)}
                                    >
                                      <Save className="h-4 w-4" />
                                    </Button>
                                    <Button
                                      type="button"
                                      size="icon"
                                      variant="ghost"
                                      className="h-8 w-8 text-red-500 hover:text-red-400 hover:bg-slate-700"
                                      onClick={() => setEditingLog(null)}
                                    >
                                      <X className="h-4 w-4" />
                                    </Button>
                                  </div>
                                ) : (
                                  <div className="flex items-center gap-4">
                                    <div
                                      className={`text-xs font-mono px-2 py-1 rounded border flex items-center gap-2 ${
                                        !log.end
                                          ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                                          : 'bg-slate-900 text-slate-300 border-slate-700'
                                      }`}
                                    >
                                      <span>
                                        {format(parseISO(log.start), 'HH:mm')} -{' '}
                                        {log.end ? format(parseISO(log.end), 'HH:mm') : 'In Corso...'}
                                      </span>
                                      {log.end && (() => {
                                        const diffMs = Math.max(
                                          0,
                                          new Date(log.end).getTime() - new Date(log.start).getTime()
                                        );
                                        const diffSec = Math.round(diffMs / 1000);
                                        const durationLabel =
                                          diffMs > 0 && diffSec < 60
                                            ? `< 1 min (${Math.max(1, diffSec)}s)`
                                            : `${Math.round(diffMs / 60000)} min`;
                                        return (
                                          <span className="text-slate-500 font-medium">
                                            • {durationLabel}
                                          </span>
                                        );
                                      })()}
                                    </div>
                                    <div className="flex items-center gap-1">
                                      {!log.end ? (
                                        <div
                                          className="flex items-center gap-1 text-slate-500 px-2"
                                          title="Impossibile modificare un'attività in corso. Usa Pausa Forzata o Chiudi a Orario prima di editare."
                                        >
                                          <Lock className="h-3.5 w-3.5" />
                                        </div>
                                      ) : (
                                        <Button
                                          type="button"
                                          size="icon"
                                          variant="ghost"
                                          className="h-7 w-7 text-slate-400 hover:text-blue-400 hover:bg-slate-700"
                                          title="Modifica Tempo"
                                          onClick={() =>
                                            setEditingLog({
                                              id: logId,
                                              startLocal: isoToLocalDateTimeInput(log.start),
                                              endLocal: isoToLocalDateTimeInput(log.end),
                                            })
                                          }
                                        >
                                          <Edit2 className="h-3.5 w-3.5" />
                                        </Button>
                                      )}
                                      {log.phaseStatus === 'completed' && (
                                        <Button
                                          type="button"
                                          size="icon"
                                          variant="ghost"
                                          className="h-7 w-7 text-slate-400 hover:text-amber-400 hover:bg-slate-700"
                                          title="Riapri Fase"
                                          onClick={() => handleReopenPhase(op.id, log.jobId, log.phaseId)}
                                        >
                                          <RotateCcw className="h-3.5 w-3.5" />
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="text-sm text-slate-500 text-center py-4">
                          Nessuna attività registrata per oggi.
                        </div>
                      )}
                    </div>
                  </AccordionContent>
                </AccordionItem>
              );
            })}
          </Accordion>
        )}
      </SheetContent>
    </Sheet>
  );
}
