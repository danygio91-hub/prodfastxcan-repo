'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import {
  AlertTriangle,
  BarChart3,
  CalendarDays,
  CalendarOff,
  CheckCircle2,
  Download,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Article, JobOrder } from '@/types';
import type { PhaseTypeConfig } from '@/lib/phase-utils';
import {
  HOURS_PER_WORKER_DAY,
  type DayCapacityConfigData,
  type DefaultCapacityBaselineData,
} from '@/lib/capacity-utils';
import {
  getDateRangeForPreset,
  getWorkingDaysBreakdown,
  isValidIsoDateString,
  type CompanyClosure,
  type CompanyClosureType,
  type DateRangePresetKey,
} from '@/lib/company-calendar-utils';
import {
  SIMULATOR_PRODUCTION_DEPTS,
  enumerateIsoWeeksInDateRange,
  simulateWorkloadReport,
  type SimulatorDept,
  type SimulatorHoursMode,
  type SimulatorProductionDept,
  type WeeklyStaffAdjustments,
  type WhatIfAdjustment,
} from '@/lib/workload-simulator-utils';
import {
  buildCapacitySimulatorMatrix,
  getExtendedSimulatorDateRange,
  type CellSeverity,
  type ExtendedSimulatorPresetKey,
} from '@/lib/capacity-simulator-matrix';
import { exportWorkloadReportToExcel } from '@/lib/workload-report-excel-export';
import { getCapacityBucketsForWeeks } from '@/app/admin/programmazione/actions';

interface WorkloadReportDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  jobs: JobOrder[];
  articles: Article[];
  phaseTypes?: PhaseTypeConfig[] | null;
  capacitiesByBucket: Record<string, DayCapacityConfigData>;
  officialClosures?: CompanyClosure[];
  mrpBlockedJobIds?: ReadonlySet<string> | Readonly<Record<string, boolean>>;
}

const PRESET_OPTIONS: Array<{ key: ExtendedSimulatorPresetKey; label: string }> = [
  { key: 'WEEK_END', label: 'Fine Settimana' },
  { key: 'NEXT_7_DAYS', label: 'Prossimi 7 gg' },
  { key: 'NEXT_15_DAYS', label: 'Prossimi 15 gg' },
  { key: 'MONTH_END', label: 'Fine Mese' },
  { key: 'NEXT_MONTH', label: 'Mese Prossimo' },
  { key: 'NEXT_4_WEEKS', label: 'Prossime 4 Sett.' },
];

function getSeverityBarClass(severity: CellSeverity): string {
  if (severity === 'overload') return 'bg-red-500';
  if (severity === 'warning') return 'bg-amber-500';
  if (severity === 'ok') return 'bg-emerald-500';
  return 'bg-muted-foreground/30';
}

function formatEqOps(eq: number | null): string {
  if (eq === null || !Number.isFinite(eq)) return '';
  const sign = eq > 0 ? '+' : '';
  const prefix = eq < 0 ? '≈ ' : '';
  return `(${prefix}${sign}${eq.toFixed(1)} add.)`;
}

function formatDateIt(isoDate: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || '');
  if (!m) return isoDate;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatHours(val: number): string {
  if (!Number.isFinite(val)) return '0';
  const rounded = Math.round(val * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

export function WorkloadReportDrawer({
  isOpen,
  onClose,
  jobs,
  articles,
  phaseTypes,
  capacitiesByBucket,
  officialClosures = [],
  mrpBlockedJobIds,
}: WorkloadReportDrawerProps) {
  const { toast } = useToast();

  // Parametri periodo & filtri report
  const [activePreset, setActivePreset] = useState<ExtendedSimulatorPresetKey | 'CUSTOM'>(
    'NEXT_15_DAYS'
  );
  const [startDate, setStartDate] = useState<string>(
    () => getDateRangeForPreset('NEXT_15_DAYS').startDate
  );
  const [endDate, setEndDate] = useState<string>(
    () => getDateRangeForPreset('NEXT_15_DAYS').endDate
  );
  const [selectedProductionDepts, setSelectedProductionDepts] = useState<
    SimulatorProductionDept[]
  >([...SIMULATOR_PRODUCTION_DEPTS]);
  const [includeMag, setIncludeMag] = useState(false);
  const [includeOverdue, setIncludeOverdue] = useState(true);
  const [hoursMode, setHoursMode] = useState<SimulatorHoursMode>('RESIDUAL');
  // Costante aziendale allineata a Capacity & Addetti (7.6 h/gg per addetto)
  const [hoursPerDayPerOperator, setHoursPerDayPerOperator] = useState<number>(HOURS_PER_WORKER_DAY);

  // Stato What-If 100% temporaneo in memoria (zero scritture su Firestore)
  const [whatIfByDept, setWhatIfByDept] = useState<
    Partial<Record<SimulatorDept, WhatIfAdjustment>>
  >({});
  const [weeklyStaffAdjustments, setWeeklyStaffAdjustments] =
    useState<WeeklyStaffAdjustments>({});
  const [simulatedClosures, setSimulatedClosures] = useState<CompanyClosure[]>([]);
  const [isWhatIfClosuresModalOpen, setIsWhatIfClosuresModalOpen] = useState(false);

  // Campi form aggiunta chiusura ipotetica nella modale leggera
  const [simClosureLabel, setSimClosureLabel] = useState('');
  const [simClosureStart, setSimClosureStart] = useState('');
  const [simClosureEnd, setSimClosureEnd] = useState('');
  const [simClosureType, setSimClosureType] = useState<CompanyClosureType>('COMPANY_CLOSURE');

  // Cache lazy multi-settimana capacità + baseline reparti (sola lettura)
  const [extraBuckets, setExtraBuckets] = useState<Record<string, DayCapacityConfigData>>({});
  const [defaultCapacities, setDefaultCapacities] = useState<
    Partial<Record<SimulatorDept, DefaultCapacityBaselineData>>
  >({});
  const loadedWeekKeysRef = useRef<Set<string>>(new Set());
  const [isLoadingCapacity, setIsLoadingCapacity] = useState(false);

  // Tabs dettagli + ricerca commesse + stato export
  const [bottomTab, setBottomTab] = useState<'WEEKLY' | 'JOBS'>('WEEKLY');
  const [jobSearch, setJobSearch] = useState('');
  const [jobDeptFilter, setJobDeptFilter] = useState<'ALL' | SimulatorDept>('ALL');
  const [isExporting, setIsExporting] = useState(false);

  // Se le chiusure ufficiali salvate cambiano in WeeklyCapacityDrawer, ricarica le settimane già caricate
  const officialClosuresFingerprint = useMemo(
    () => officialClosures.map((c) => `${c.id}:${c.startDate}:${c.endDate}`).join(','),
    [officialClosures]
  );
  useEffect(() => {
    loadedWeekKeysRef.current.clear();
    setExtraBuckets({});
  }, [officialClosuresFingerprint]);

  // Caricamento lazy multi-settimana per tutte le settimane toccate da [startDate, endDate]
  useEffect(() => {
    if (!isOpen || !startDate || !endDate || endDate < startDate) return;

    const weeksInRange = enumerateIsoWeeksInDateRange(startDate, endDate);
    const missingWeeks = weeksInRange.filter(
      ({ year, week }) => !loadedWeekKeysRef.current.has(`${year}-W${week}`)
    );

    if (missingWeeks.length === 0) return;

    let cancelled = false;
    setIsLoadingCapacity(true);
    getCapacityBucketsForWeeks(missingWeeks)
      .then((res) => {
        if (cancelled) return;
        for (const { year, week } of missingWeeks) {
          loadedWeekKeysRef.current.add(`${year}-W${week}`);
        }
        if (res?.buckets) {
          setExtraBuckets((prev) => ({ ...prev, ...res.buckets }));
        }
        if (res?.defaultCapacities) {
          setDefaultCapacities((prev) => ({
            ...prev,
            ...(res.defaultCapacities as Partial<Record<SimulatorDept, DefaultCapacityBaselineData>>),
          }));
        }
      })
      .catch((err) => {
        console.error('[WorkloadReportDrawer] Errore caricamento capacità multi-settimana:', err);
        toast({
          variant: 'destructive',
          title: 'Errore caricamento capacità',
          description: 'Impossibile recuperare la capacità di alcune settimane future.',
        });
      })
      .finally(() => {
        if (!cancelled) setIsLoadingCapacity(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, startDate, endDate, officialClosuresFingerprint, toast]);

  const mergedCapacityBuckets = useMemo(
    () => ({
      ...extraBuckets,
      ...capacitiesByBucket,
    }),
    [extraBuckets, capacitiesByBucket]
  );

  const safeHoursPerDay = useMemo(() => {
    const parsed = Number(hoursPerDayPerOperator);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(24, parsed) : HOURS_PER_WORKER_DAY;
  }, [hoursPerDayPerOperator]);

  // Esecuzione reattiva simulazione pura (zero scritture DB)
  const simulationResult = useMemo(() => {
    const validStart = startDate || getDateRangeForPreset('NEXT_15_DAYS').startDate;
    const validEnd = endDate && endDate >= validStart ? endDate : validStart;

    return simulateWorkloadReport({
      startDate: validStart,
      endDate: validEnd,
      selectedProductionDepts,
      includeMag,
      includeOverdue,
      hoursMode,
      hoursPerDayPerOperator: safeHoursPerDay,
      whatIfByDept,
      weeklyStaffAdjustments,
      jobs,
      articles,
      phaseTypes,
      capacityBuckets: mergedCapacityBuckets,
      defaultCapacities,
      companyClosures: officialClosures,
      simulatedClosures,
    });
  }, [
    startDate,
    endDate,
    selectedProductionDepts,
    includeMag,
    includeOverdue,
    hoursMode,
    safeHoursPerDay,
    whatIfByDept,
    weeklyStaffAdjustments,
    jobs,
    articles,
    phaseTypes,
    mergedCapacityBuckets,
    defaultCapacities,
    officialClosures,
    simulatedClosures,
  ]);

  const weeklyMatrix = useMemo(
    () =>
      buildCapacitySimulatorMatrix({
        simulationResult,
        weeklyStaffAdjustments,
        mrpBlockedJobIds,
      }),
    [simulationResult, weeklyStaffAdjustments, mrpBlockedJobIds]
  );

  const officialHolidaysInPeriod = useMemo(() => {
    const validStart = startDate || getDateRangeForPreset('NEXT_15_DAYS').startDate;
    const validEnd = endDate && endDate >= validStart ? endDate : validStart;
    return getWorkingDaysBreakdown(validStart, validEnd, officialClosures).excludedHolidays;
  }, [startDate, endDate, officialClosures]);

  const activeHeadlineSummary =
    simulationResult.totalWithMag ?? simulationResult.productionSubtotal;

  const hasWhatIfChanges = useMemo(
    () =>
      simulatedClosures.length > 0 ||
      Object.values(whatIfByDept).some(
        (adj) => adj && (adj.deltaOperators !== 0 || adj.extraHours !== 0)
      ) ||
      Object.values(weeklyStaffAdjustments).some((byDept) =>
        Object.values(byDept || {}).some((val) => (val || 0) !== 0)
      ),
    [whatIfByDept, weeklyStaffAdjustments, simulatedClosures]
  );

  const handleSelectPreset = useCallback((preset: ExtendedSimulatorPresetKey) => {
    const nextRange = getExtendedSimulatorDateRange(preset);
    setActivePreset(preset);
    setStartDate(nextRange.startDate);
    setEndDate(nextRange.endDate);
  }, []);

  const handleWeeklyDeltaOperatorChange = useCallback(
    (weekKey: string, dept: SimulatorDept, delta: number) => {
      setWeeklyStaffAdjustments((prev) => {
        const currentWeek = prev[weekKey] ?? {};
        const nextVal = Math.max(-50, Math.min(50, (currentWeek[dept] || 0) + delta));
        const nextWeek = { ...currentWeek, [dept]: nextVal };
        if (nextVal === 0) {
          delete nextWeek[dept];
        }
        const nextAll = { ...prev, [weekKey]: nextWeek };
        if (Object.keys(nextWeek).length === 0) {
          delete nextAll[weekKey];
        }
        return nextAll;
      });
    },
    []
  );

  const handleToggleProdDept = useCallback((dept: SimulatorProductionDept) => {
    setSelectedProductionDepts((prev) => {
      const exists = prev.includes(dept);
      if (exists) {
        return prev.filter((d) => d !== dept);
      }
      return SIMULATOR_PRODUCTION_DEPTS.filter((d) => prev.includes(d) || d === dept);
    });
  }, []);

  const handleDeltaOperatorChange = useCallback((dept: SimulatorDept, delta: number) => {
    setWhatIfByDept((prev) => {
      const current = prev[dept] ?? { deltaOperators: 0, extraHours: 0 };
      const nextVal = Math.max(-50, Math.min(50, (current.deltaOperators || 0) + delta));
      return {
        ...prev,
        [dept]: {
          deltaOperators: nextVal,
          extraHours: current.extraHours || 0,
        },
      };
    });
  }, []);

  const handleExtraHoursChange = useCallback((dept: SimulatorDept, rawVal: string) => {
    const parsed = Number(rawVal);
    const nextExtra = Number.isFinite(parsed) ? Math.max(-5000, Math.min(5000, parsed)) : 0;
    setWhatIfByDept((prev) => {
      const current = prev[dept] ?? { deltaOperators: 0, extraHours: 0 };
      return {
        ...prev,
        [dept]: {
          deltaOperators: current.deltaOperators || 0,
          extraHours: nextExtra,
        },
      };
    });
  }, []);

  const handleAddSimulatedClosure = () => {
    const label = simClosureLabel.trim();
    if (!label) {
      toast({
        variant: 'destructive',
        title: 'Descrizione mancante',
        description: 'Inserisci un nome per la chiusura ipotetica (es. Ponte 24/12 (Ipotesi)).',
      });
      return;
    }
    const start = simClosureStart.trim();
    const end = (simClosureEnd.trim() || start).trim();
    if (!isValidIsoDateString(start) || !isValidIsoDateString(end) || end < start) {
      toast({
        variant: 'destructive',
        title: 'Intervallo date non valido',
        description: 'Inserisci una data inizio valida (e data fine >= inizio se presente).',
      });
      return;
    }
    const nextEntry: CompanyClosure = {
      id: `sim-closure-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      startDate: start,
      endDate: end,
      type: simClosureType,
      isSimulated: true,
    };
    setSimulatedClosures((prev) =>
      [...prev, nextEntry].sort((a, b) => a.startDate.localeCompare(b.startDate))
    );
    setSimClosureLabel('');
    setSimClosureStart('');
    setSimClosureEnd('');
    setSimClosureType('COMPANY_CLOSURE');
  };

  const handleRemoveSimulatedClosure = (id: string) => {
    setSimulatedClosures((prev) => prev.filter((c) => c.id !== id));
  };

  const handleResetWhatIf = useCallback(() => {
    setWhatIfByDept({});
    setWeeklyStaffAdjustments({});
    setSimulatedClosures([]);
  }, []);

  const handleExportExcel = async () => {
    setIsExporting(true);
    try {
      const { fileName } = await exportWorkloadReportToExcel(simulationResult);
      toast({
        title: 'Report Excel esportato',
        description: `Scaricato ${fileName} (3 fogli: Riepilogo, Spaccato Settimanale, Commesse).`,
      });
    } catch (error) {
      console.error('[WorkloadReportDrawer] Errore export Excel:', error);
      toast({
        variant: 'destructive',
        title: 'Errore export Excel',
        description: 'Impossibile generare il file Excel del report carichi.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const filteredIncludedJobs = useMemo(() => {
    const needle = jobSearch.trim().toLowerCase();
    return simulationResult.includedJobs.filter((item) => {
      if (jobDeptFilter !== 'ALL' && item.dept !== jobDeptFilter) return false;
      if (!needle) return true;
      return (
        item.ordinePF.toLowerCase().includes(needle) ||
        item.odlNumber.toLowerCase().includes(needle) ||
        item.cliente.toLowerCase().includes(needle) ||
        item.articleCode.toLowerCase().includes(needle) ||
        item.dept.toLowerCase().includes(needle)
      );
    });
  }, [simulationResult.includedJobs, jobSearch, jobDeptFilter]);

  return (
    <TooltipProvider delayDuration={150}>
      <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <SheetContent
          side="right"
          className="w-[96vw] sm:max-w-[1120px] p-0 flex flex-col gap-0 overflow-hidden"
        >
          {/* HEADER DRAWER */}
          <SheetHeader className="px-5 py-3.5 border-b bg-muted/30 shrink-0">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pr-8">
              <div>
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
                  <SheetTitle className="text-base font-bold">
                    Report &amp; Simulatore Carichi (What-If)
                  </SheetTitle>
                  {isLoadingCapacity && (
                    <Badge variant="outline" className="text-[10px] gap-1 font-normal">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Caricamento settimane...
                    </Badge>
                  )}
                </div>
                <SheetDescription className="text-xs mt-0.5">
                  Confronta ore residue di lavoro e capacità reale ({HOURS_PER_WORKER_DAY}h/gg) su
                  finestra date personalizzata. Le simulazioni restano solo in memoria.
                </SheetDescription>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setIsWhatIfClosuresModalOpen(true)}
                  className={cn(
                    'h-8 px-3 text-xs font-semibold gap-1.5 cursor-pointer',
                    simulatedClosures.length > 0 &&
                      'border-indigo-500/50 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                  )}
                >
                  <CalendarOff className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                  <span>Simula Chiusure (What-If)</span>
                  {simulatedClosures.length > 0 && (
                    <Badge className="text-[10px] px-1.5 py-0 font-mono bg-indigo-600 text-white">
                      +{simulatedClosures.length}
                    </Badge>
                  )}
                </Button>

                <Button
                  type="button"
                  size="sm"
                  onClick={handleExportExcel}
                  disabled={isExporting}
                  className="h-8 px-3.5 text-xs font-bold gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                >
                  {isExporting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>Esporta Excel (.xlsx)</span>
                </Button>
              </div>
            </div>
          </SheetHeader>

          {/* CORPO SCROLLABILE */}
          <div className="flex-1 overflow-y-auto px-5 py-3.5 space-y-4">
            {/* BARRA FILTRI COMPATTA */}
            <div className="border rounded-lg bg-card p-3 space-y-2.5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                {/* PRESET RAPIDI */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mr-1">
                    Periodo:
                  </span>
                  {PRESET_OPTIONS.map((preset) => (
                    <button
                      key={preset.key}
                      type="button"
                      onClick={() => handleSelectPreset(preset.key)}
                      className={cn(
                        'px-2.5 py-1 rounded text-xs font-semibold border transition-colors cursor-pointer',
                        activePreset === preset.key
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-background hover:bg-muted border-border text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                {/* CAMPI DATA MANUALI */}
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="sim-start-date" className="text-[11px] text-muted-foreground">
                      Da
                    </Label>
                    <Input
                      id="sim-start-date"
                      type="date"
                      value={startDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setActivePreset('CUSTOM');
                        setStartDate(val);
                        if (endDate && val && endDate < val) {
                          setEndDate(val);
                        }
                      }}
                      className="h-7 w-[132px] text-xs font-mono px-2"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="sim-end-date" className="text-[11px] text-muted-foreground">
                      A
                    </Label>
                    <Input
                      id="sim-end-date"
                      type="date"
                      value={endDate}
                      min={startDate || undefined}
                      onChange={(e) => {
                        setActivePreset('CUSTOM');
                        setEndDate(e.target.value);
                      }}
                      className="h-7 w-[132px] text-xs font-mono px-2"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t text-xs">
                {/* MULTI-SELEZIONE REPARTI + INCLUDI MAG */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    Reparti:
                  </span>
                  {SIMULATOR_PRODUCTION_DEPTS.map((dept) => {
                    const isActive = selectedProductionDepts.includes(dept);
                    return (
                      <button
                        key={dept}
                        type="button"
                        onClick={() => handleToggleProdDept(dept)}
                        className={cn(
                          'px-2.5 py-0.5 rounded-full text-xs font-bold border transition-colors cursor-pointer',
                          isActive
                            ? 'bg-sky-600 text-white border-sky-600'
                            : 'bg-background text-muted-foreground border-border hover:bg-muted'
                        )}
                      >
                        {dept}
                      </button>
                    );
                  })}

                  <div className="h-4 w-px bg-border mx-1" />

                  <label className="flex items-center gap-1.5 cursor-pointer select-none">
                    <Switch
                      checked={includeMag}
                      onCheckedChange={setIncludeMag}
                      className="scale-90"
                    />
                    <span className="text-xs font-semibold text-foreground">
                      Includi MAG
                    </span>
                    <span className="text-[10px] text-muted-foreground hidden sm:inline">
                      (Prep. + Finitura)
                    </span>
                  </label>
                </div>

                {/* SWITCH ARRETRATO + ORE RESIDUE/TOTALI + H/GG */}
                <div className="flex items-center gap-3 flex-wrap">
                  <label className="flex items-center gap-1.5 cursor-pointer select-none">
                    <Switch
                      checked={includeOverdue}
                      onCheckedChange={setIncludeOverdue}
                      className="scale-90"
                    />
                    <span className="text-xs font-semibold">Includi arretrato</span>
                  </label>

                  <div className="flex items-center border rounded-md overflow-hidden bg-background">
                    <button
                      type="button"
                      onClick={() => setHoursMode('RESIDUAL')}
                      className={cn(
                        'px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer',
                        hoursMode === 'RESIDUAL'
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      Ore Residue
                    </button>
                    <button
                      type="button"
                      onClick={() => setHoursMode('TOTAL')}
                      className={cn(
                        'px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer',
                        hoursMode === 'TOTAL'
                          ? 'bg-primary text-primary-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      Ore Totali
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    <Label htmlFor="sim-hours-day" className="text-[11px] text-muted-foreground">
                      h/gg
                    </Label>
                    <Input
                      id="sim-hours-day"
                      type="number"
                      min={1}
                      max={24}
                      step={0.1}
                      value={hoursPerDayPerOperator}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setHoursPerDayPerOperator(
                          Number.isFinite(val) && val > 0 ? val : HOURS_PER_WORKER_DAY
                        );
                      }}
                      className="h-7 w-16 text-xs font-mono text-center px-1"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* 4 CARD KPI SINTETICHE */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {/* KPI 1: Finestra & Giorni Lavorativi */}
              <div className="border rounded-lg bg-card p-3 flex flex-col justify-between gap-1.5 shadow-2xs">
                <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  <span>Finestra &amp; Giorni Lav.</span>
                  <CalendarDays className="h-3.5 w-3.5 text-primary" />
                </div>
                <div className="text-xl font-black text-foreground font-mono">
                  {simulationResult.workingDaysCount} gg lav.
                </div>
                <div className="flex items-center justify-between gap-1 flex-wrap text-[11px] text-muted-foreground">
                  <span className="font-mono">
                    {formatDateIt(simulationResult.startDate)} →{' '}
                    {formatDateIt(simulationResult.endDate)}
                  </span>
                  {simulationResult.excludedHolidays.length > 0 ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Badge
                          variant="outline"
                          className="text-[10px] px-1.5 py-0 border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300 cursor-help"
                        >
                          {simulationResult.excludedHolidays.length} festivi esclusi
                        </Badge>
                      </TooltipTrigger>
                      <TooltipContent side="bottom" className="max-w-xs text-xs space-y-1">
                        <div className="font-bold">Feriali esclusi dal calcolo:</div>
                        {simulationResult.excludedHolidays.map((ex) => (
                          <div key={ex.date} className="font-mono text-[11px]">
                            {formatDateIt(ex.date)} · {ex.label} (
                            {ex.isSimulated
                              ? 'Simulazione What-If'
                              : ex.source === 'NATIONAL'
                                ? 'Nazionale'
                                : 'Azienda'}
                            )
                          </div>
                        ))}
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    <span className="text-[10px]">0 feriali esclusi</span>
                  )}
                </div>
              </div>

              {/* KPI 2: Carico Totale */}
              <div className="border rounded-lg bg-card p-3 flex flex-col justify-between gap-1.5 shadow-2xs">
                <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  <span>Carico Totale ({hoursMode === 'RESIDUAL' ? 'Residuo' : 'Totale'})</span>
                  {activeHeadlineSummary.missingTimeCount > 0 && (
                    <Badge
                      variant="outline"
                      className="text-[10px] px-1.5 py-0 border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300 gap-0.5"
                    >
                      <AlertTriangle className="h-2.5 w-2.5" />
                      {activeHeadlineSummary.missingTimeCount} senza tempo
                    </Badge>
                  )}
                </div>
                <div className="text-xl font-black text-foreground font-mono">
                  {formatHours(activeHeadlineSummary.totalLoadHours)} h
                </div>
                <div className="text-[11px] text-muted-foreground flex items-center justify-between gap-2 flex-wrap">
                  <span>
                    Nel periodo:{' '}
                    <strong className="font-mono text-foreground">
                      {formatHours(activeHeadlineSummary.inRangeHours)} h
                    </strong>
                  </span>
                  <span>
                    Arretrato:{' '}
                    <strong
                      className={cn(
                        'font-mono',
                        activeHeadlineSummary.overdueHours > 0
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-foreground'
                      )}
                    >
                      {formatHours(activeHeadlineSummary.overdueHours)} h
                    </strong>
                  </span>
                </div>
              </div>

              {/* KPI 3: Capacità Periodo */}
              <div className="border rounded-lg bg-card p-3 flex flex-col justify-between gap-1.5 shadow-2xs">
                <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  <span>Capacità Periodo</span>
                  {hasWhatIfChanges && (
                    <Badge
                      variant="outline"
                      className="text-[10px] px-1.5 py-0 border-indigo-500/50 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 gap-0.5"
                    >
                      <Sparkles className="h-2.5 w-2.5" />
                      What-If
                    </Badge>
                  )}
                </div>
                <div className="text-xl font-black font-mono flex items-baseline gap-1.5 flex-wrap">
                  <span className="text-foreground">
                    {formatHours(activeHeadlineSummary.realCapacity)} h
                  </span>
                  {hasWhatIfChanges && (
                    <span className="text-sm font-bold text-indigo-600 dark:text-indigo-400">
                      → {formatHours(activeHeadlineSummary.simulatedCapacity)} h
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-muted-foreground flex items-center justify-between">
                  <span>Saturazione simulata:</span>
                  <strong className="font-mono text-foreground">
                    {activeHeadlineSummary.saturationSimulatedPct !== null
                      ? `${activeHeadlineSummary.saturationSimulatedPct}%`
                      : activeHeadlineSummary.totalLoadHours > 0
                        ? '>100%'
                        : '0%'}
                  </strong>
                </div>
              </div>

              {/* KPI 4: Bilancio & Verdetto */}
              <div
                className={cn(
                  'border rounded-lg p-3 flex flex-col justify-between gap-1.5 shadow-2xs',
                  activeHeadlineSummary.balanceSimulated < 0
                    ? 'border-red-500/40 bg-red-500/5'
                    : 'border-emerald-500/40 bg-emerald-500/5'
                )}
              >
                <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                  <span>Bilancio &amp; Verdetto</span>
                  {activeHeadlineSummary.balanceSimulated < 0 ? (
                    <AlertTriangle className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  )}
                </div>
                <div
                  className={cn(
                    'text-base sm:text-lg font-black font-mono leading-tight',
                    activeHeadlineSummary.balanceSimulated < 0
                      ? 'text-red-700 dark:text-red-300'
                      : 'text-emerald-700 dark:text-emerald-300'
                  )}
                >
                  {activeHeadlineSummary.balanceSimulated < 0
                    ? `Sotto di ${formatHours(Math.abs(activeHeadlineSummary.balanceSimulated))} h · ≈ +${activeHeadlineSummary.extraOperatorsNeeded} addetti`
                    : `Coperto · +${formatHours(activeHeadlineSummary.balanceSimulated)} h`}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {activeHeadlineSummary.balanceSimulated < 0
                    ? `Fabbisogno stimato: ${activeHeadlineSummary.extraManDaysNeeded} gg/uomo (${safeHoursPerDay}h/gg)`
                    : simulationResult.includeMag
                      ? `Prod. CP/CG/BF: ${simulationResult.productionSubtotal.balanceSimulated >= 0 ? '+' : ''}${formatHours(simulationResult.productionSubtotal.balanceSimulated)} h`
                      : `${activeHeadlineSummary.jobsCount} commesse nel carico`}
                </div>
              </div>
            </div>

            {/* TABELLA SIMULATORE WHAT-IF PER REPARTO */}
            <div className="border rounded-lg bg-card overflow-hidden shadow-2xs">
              <div className="px-3.5 py-2 border-b bg-muted/25 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-bold uppercase tracking-wider text-foreground">
                    Simulatore Interattivo What-If per Reparto
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    Simulazione temporanea — non modifica né capacità né calendario su Firestore
                  </span>
                </div>
                {hasWhatIfChanges && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleResetWhatIf}
                    className="h-7 px-2.5 text-[11px] font-semibold gap-1 cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Reset simulazione</span>
                  </Button>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-muted/40 text-[11px] text-muted-foreground border-b">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Reparto</th>
                      <th className="text-right px-2.5 py-2 font-semibold">Carico Tot.</th>
                      <th className="text-right px-2.5 py-2 font-semibold">Arretr. / Periodo</th>
                      <th className="text-right px-2.5 py-2 font-semibold">Cap. Reale</th>
                      <th className="text-center px-2.5 py-2 font-semibold">± Addetti / gg</th>
                      <th className="text-center px-2.5 py-2 font-semibold">± Ore Extra</th>
                      <th className="text-right px-2.5 py-2 font-semibold">Cap. Simulata</th>
                      <th className="text-right px-3 py-2 font-semibold">Bilancio &amp; Sat.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {simulationResult.departments.length === 0 ? (
                      <tr>
                        <td
                          colSpan={8}
                          className="text-center py-6 text-muted-foreground text-xs"
                        >
                          Seleziona almeno un reparto produttivo oppure attiva &ldquo;Includi MAG&rdquo;.
                        </td>
                      </tr>
                    ) : (
                      simulationResult.departments.map((row) => {
                        const isOverloaded = row.balanceSimulated < 0;
                        const satLabel =
                          row.saturationSimulatedPct !== null
                            ? `${row.saturationSimulatedPct}%`
                            : row.totalLoadHours > 0
                              ? '>100%'
                              : '0%';

                        return (
                          <tr
                            key={row.dept}
                            className={cn(
                              'hover:bg-muted/20 transition-colors',
                              row.dept === 'MAG' && 'bg-purple-500/5'
                            )}
                          >
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    'font-mono font-bold text-[11px]',
                                    row.dept === 'MAG'
                                      ? 'border-purple-500/50 bg-purple-500/10 text-purple-700 dark:text-purple-300'
                                      : 'border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                                  )}
                                >
                                  {row.dept}
                                </Badge>
                                <span className="text-[11px] text-muted-foreground">
                                  {row.jobsCount} comm.
                                </span>
                                {row.missingTimeCount > 0 && (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] px-1 py-0 border-red-500/40 text-red-600 dark:text-red-400"
                                  >
                                    {row.missingTimeCount} s/tempo
                                  </Badge>
                                )}
                              </div>
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono font-bold">
                              {formatHours(row.totalLoadHours)} h
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono text-[11px] text-muted-foreground">
                              {formatHours(row.overdueHours)} / {formatHours(row.inRangeHours)} h
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono">
                              {formatHours(row.realCapacity)} h
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleDeltaOperatorChange(row.dept, -1)}
                                  className="h-6 w-6 rounded border bg-background hover:bg-muted flex items-center justify-center cursor-pointer"
                                  title="Rimuovi 1 addetto simulato"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span
                                  className={cn(
                                    'w-9 text-center font-mono font-bold text-xs',
                                    row.deltaOperators > 0
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : row.deltaOperators < 0
                                        ? 'text-red-600 dark:text-red-400'
                                        : 'text-muted-foreground'
                                  )}
                                >
                                  {row.deltaOperators > 0
                                    ? `+${row.deltaOperators}`
                                    : row.deltaOperators}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleDeltaOperatorChange(row.dept, 1)}
                                  className="h-6 w-6 rounded border bg-background hover:bg-muted flex items-center justify-center cursor-pointer"
                                  title="Aggiungi 1 addetto simulato"
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>
                            </td>
                            <td className="px-2.5 py-2 text-center">
                              <Input
                                type="number"
                                step={1}
                                value={row.extraHours}
                                onChange={(e) =>
                                  handleExtraHoursChange(row.dept, e.target.value)
                                }
                                className="h-7 w-20 mx-auto text-xs font-mono text-center px-1"
                              />
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono font-bold text-indigo-700 dark:text-indigo-300">
                              {formatHours(row.simulatedCapacity)} h
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="flex flex-col items-end">
                                <span
                                  className={cn(
                                    'font-mono font-bold',
                                    isOverloaded
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-emerald-600 dark:text-emerald-400'
                                  )}
                                >
                                  {row.balanceSimulated >= 0 ? '+' : ''}
                                  {formatHours(row.balanceSimulated)} h · {satLabel}
                                </span>
                                {isOverloaded && (
                                  <span className="text-[10px] font-mono text-red-600/90 dark:text-red-400/90">
                                    ≈ +{row.extraOperatorsNeeded} add. ({row.extraManDaysNeeded}{' '}
                                    gg/u)
                                  </span>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {simulationResult.departments.length > 0 && (
                    <tfoot className="border-t-2 bg-muted/35 font-semibold">
                      <tr>
                        <td className="px-3 py-2 text-xs font-bold">
                          {simulationResult.productionSubtotal.label}
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono font-bold">
                          {formatHours(simulationResult.productionSubtotal.totalLoadHours)} h
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono text-[11px] text-muted-foreground">
                          {formatHours(simulationResult.productionSubtotal.overdueHours)} /{' '}
                          {formatHours(simulationResult.productionSubtotal.inRangeHours)} h
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono">
                          {formatHours(simulationResult.productionSubtotal.realCapacity)} h
                        </td>
                        <td className="px-2.5 py-2 text-center text-[11px] text-muted-foreground">
                          —
                        </td>
                        <td className="px-2.5 py-2 text-center text-[11px] text-muted-foreground">
                          —
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono font-bold text-indigo-700 dark:text-indigo-300">
                          {formatHours(simulationResult.productionSubtotal.simulatedCapacity)} h
                        </td>
                        <td className="px-3 py-2 text-right font-mono">
                          <span
                            className={cn(
                              'font-bold',
                              simulationResult.productionSubtotal.balanceSimulated < 0
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            )}
                          >
                            {simulationResult.productionSubtotal.balanceSimulated >= 0 ? '+' : ''}
                            {formatHours(simulationResult.productionSubtotal.balanceSimulated)} h ·{' '}
                            {simulationResult.productionSubtotal.saturationSimulatedPct !== null
                              ? `${simulationResult.productionSubtotal.saturationSimulatedPct}%`
                              : simulationResult.productionSubtotal.totalLoadHours > 0
                                ? '>100%'
                                : '0%'}
                          </span>
                        </td>
                      </tr>

                      {simulationResult.totalWithMag && (
                        <tr className="bg-indigo-500/10 border-t">
                          <td className="px-3 py-2 text-xs font-bold text-indigo-900 dark:text-indigo-200">
                            {simulationResult.totalWithMag.label}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono font-bold">
                            {formatHours(simulationResult.totalWithMag.totalLoadHours)} h
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono text-[11px] text-muted-foreground">
                            {formatHours(simulationResult.totalWithMag.overdueHours)} /{' '}
                            {formatHours(simulationResult.totalWithMag.inRangeHours)} h
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono">
                            {formatHours(simulationResult.totalWithMag.realCapacity)} h
                          </td>
                          <td className="px-2.5 py-2 text-center text-[11px] text-muted-foreground">
                            —
                          </td>
                          <td className="px-2.5 py-2 text-center text-[11px] text-muted-foreground">
                            —
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono font-bold text-indigo-700 dark:text-indigo-300">
                            {formatHours(simulationResult.totalWithMag.simulatedCapacity)} h
                          </td>
                          <td className="px-3 py-2 text-right font-mono">
                            <span
                              className={cn(
                                'font-bold',
                                simulationResult.totalWithMag.balanceSimulated < 0
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              )}
                            >
                              {simulationResult.totalWithMag.balanceSimulated >= 0 ? '+' : ''}
                              {formatHours(simulationResult.totalWithMag.balanceSimulated)} h ·{' '}
                              {simulationResult.totalWithMag.saturationSimulatedPct !== null
                                ? `${simulationResult.totalWithMag.saturationSimulatedPct}%`
                                : simulationResult.totalWithMag.totalLoadHours > 0
                                  ? '>100%'
                                  : '0%'}
                            </span>
                          </td>
                        </tr>
                      )}
                    </tfoot>
                  )}
                </table>
              </div>
            </div>

            {/* MINI-TAB INFERIORI: SPACCATO SETTIMANALE & ELENCO COMMESSE */}
            <div className="border rounded-lg bg-card overflow-hidden shadow-2xs">
              <div className="px-3.5 py-2 border-b bg-muted/25 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setBottomTab('WEEKLY')}
                    className={cn(
                      'px-3 py-1 rounded text-xs font-bold border transition-colors cursor-pointer',
                      bottomTab === 'WEEKLY'
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-background text-muted-foreground border-border hover:text-foreground'
                    )}
                  >
                    Matrice Settimanale ({weeklyMatrix.rows.length} sett.)
                  </button>
                  <button
                    type="button"
                    onClick={() => setBottomTab('JOBS')}
                    className={cn(
                      'px-3 py-1 rounded text-xs font-bold border transition-colors cursor-pointer',
                      bottomTab === 'JOBS'
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-background text-muted-foreground border-border hover:text-foreground'
                    )}
                  >
                    Elenco Commesse ({simulationResult.includedJobs.length})
                  </button>
                </div>

                {bottomTab === 'JOBS' && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="flex items-center gap-1">
                      {(['ALL', 'CP', 'CG', 'BF', ...(includeMag ? (['MAG'] as const) : [])] as const).map(
                        (deptOpt) => (
                          <button
                            key={deptOpt}
                            type="button"
                            onClick={() => setJobDeptFilter(deptOpt)}
                            className={cn(
                              'px-2 py-0.5 rounded text-[11px] font-semibold border cursor-pointer',
                              jobDeptFilter === deptOpt
                                ? 'bg-secondary text-secondary-foreground border-primary/40'
                                : 'bg-background text-muted-foreground border-border hover:text-foreground'
                            )}
                          >
                            {deptOpt === 'ALL' ? 'Tutti' : deptOpt}
                          </button>
                        )
                      )}
                    </div>
                    <div className="relative">
                      <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2 top-1/2 -translate-y-1/2" />
                      <Input
                        value={jobSearch}
                        onChange={(e) => setJobSearch(e.target.value)}
                        placeholder="Cerca Ordine PF, ODL, cliente, articolo..."
                        className="h-7 pl-7 pr-2 text-xs w-[220px] sm:w-[260px]"
                      />
                    </div>
                  </div>
                )}
              </div>

              {bottomTab === 'WEEKLY' ? (
                <div className="overflow-x-auto max-h-[420px]">
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-muted/40 text-[11px] text-muted-foreground border-b sticky top-0 z-10">
                      <tr>
                        <th className="text-left px-3 py-2 font-semibold min-w-[148px]">
                          Settimana
                        </th>
                        {weeklyMatrix.depts.map((dept) => (
                          <th
                            key={dept}
                            className={cn(
                              'text-left px-2.5 py-2 font-semibold min-w-[168px] border-l border-border/50',
                              dept === 'MAG' && 'bg-purple-500/5 text-purple-700 dark:text-purple-300'
                            )}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-mono font-bold">{dept}</span>
                              <span className="text-[10px] font-normal opacity-80">
                                Carico / Cap. Sim.
                              </span>
                            </div>
                          </th>
                        ))}
                        <th className="text-right px-2.5 py-2 font-semibold min-w-[120px] border-l border-border/50">
                          Totale Sett.
                        </th>
                        <th className="text-left px-3 py-2 font-semibold min-w-[145px] border-l border-border/50">
                          Suggerimento
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {weeklyMatrix.rows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={weeklyMatrix.depts.length + 3}
                            className="text-center py-6 text-muted-foreground text-xs"
                          >
                            Nessuna settimana nel periodo selezionato.
                          </td>
                        </tr>
                      ) : (
                        weeklyMatrix.rows.map((wRow) => {
                          const totSatLabel =
                            wRow.weekTotal.saturationPct !== null
                              ? `${wRow.weekTotal.saturationPct}%`
                              : wRow.weekTotal.loadHours > 0
                                ? '>100%'
                                : '0%';
                          const isClosedWeek = wRow.workingDaysCount <= 0;

                          return (
                            <tr
                              key={wRow.weekKey}
                              className={cn(
                                'hover:bg-muted/20 align-top transition-colors',
                                isClosedWeek && 'bg-muted/15'
                              )}
                            >
                              {/* Colonna 1: Settimana + intervallo date + gg lav + chiusure tooltip */}
                              <td className="px-3 py-2">
                                <div className="font-mono font-bold text-foreground leading-tight">
                                  Sett. {wRow.isoWeek} / {wRow.weekYear}
                                </div>
                                <div className="text-[10px] font-mono text-muted-foreground mt-0.5">
                                  {wRow.dateRangeLabel}
                                </div>
                                <div className="flex items-center gap-1 flex-wrap mt-1">
                                  <Badge
                                    variant="secondary"
                                    className="text-[10px] px-1.5 py-0 font-mono"
                                  >
                                    {wRow.workingDaysCount} gg lav.
                                  </Badge>
                                  {wRow.excludedHolidaysCount > 0 && (
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <Badge
                                          variant="outline"
                                          title={wRow.excludedHolidaysLabels.join(', ')}
                                          className="text-[10px] px-1.5 py-0 border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300 cursor-help"
                                        >
                                          {wRow.excludedHolidaysCount}{' '}
                                          {wRow.excludedHolidaysCount === 1
                                            ? 'chiusura'
                                            : 'chiusure'}
                                        </Badge>
                                      </TooltipTrigger>
                                      <TooltipContent side="right" className="max-w-xs text-xs space-y-1">
                                        <div className="font-bold">Festivi / Chiusure nella settimana:</div>
                                        {wRow.excludedHolidaysLabels.map((lbl, idx) => (
                                          <div key={idx} className="font-mono text-[11px]">
                                            • {lbl}
                                          </div>
                                        ))}
                                      </TooltipContent>
                                    </Tooltip>
                                  )}
                                </div>
                              </td>

                              {/* Colonne Reparti (CP, CG, BF + eventuale MAG) */}
                              {weeklyMatrix.depts.map((dept) => {
                                const cell = wRow.cellsByDept[dept];
                                if (!cell) {
                                  return (
                                    <td
                                      key={dept}
                                      className="px-2.5 py-2 border-l border-border/50 text-muted-foreground"
                                    >
                                      —
                                    </td>
                                  );
                                }
                                const satLabel =
                                  cell.saturationPct !== null
                                    ? `${cell.saturationPct}%`
                                    : cell.loadHours > 0
                                      ? '>100%'
                                      : '0%';
                                const barWidthPct =
                                  cell.saturationPct !== null
                                    ? Math.min(100, Math.max(0, cell.saturationPct))
                                    : cell.loadHours > 0
                                      ? 100
                                      : 0;
                                const eqText = formatEqOps(cell.equivalentOperators);

                                return (
                                  <td
                                    key={dept}
                                    className={cn(
                                      'px-2.5 py-2 border-l border-border/50 space-y-1',
                                      dept === 'MAG' && 'bg-purple-500/5',
                                      cell.weeklyDeltaOperators !== 0 &&
                                        'bg-indigo-500/5'
                                    )}
                                  >
                                    {/* Carico / Cap. Sim. + % */}
                                    <div className="flex items-baseline justify-between gap-1 font-mono text-[11px]">
                                      <span>
                                        <strong className="text-foreground">
                                          {formatHours(cell.loadHours)}h
                                        </strong>
                                        <span className="text-muted-foreground">
                                          {' '}
                                          / {formatHours(cell.simulatedCapacity)}h
                                        </span>
                                      </span>
                                      <span
                                        className={cn(
                                          'font-bold text-[10px]',
                                          cell.severity === 'overload'
                                            ? 'text-red-600 dark:text-red-400'
                                            : cell.severity === 'warning'
                                              ? 'text-amber-600 dark:text-amber-400'
                                              : cell.severity === 'ok'
                                                ? 'text-emerald-600 dark:text-emerald-400'
                                                : 'text-muted-foreground'
                                        )}
                                      >
                                        {satLabel}
                                      </span>
                                    </div>

                                    {/* Mini barra saturazione colorata */}
                                    <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                                      <div
                                        className={cn(
                                          'h-full rounded-full transition-all',
                                          getSeverityBarClass(cell.severity)
                                        )}
                                        style={{ width: `${barWidthPct}%` }}
                                      />
                                    </div>

                                    {/* Saldo ore + addetti equivalenti */}
                                    <div
                                      className={cn(
                                        'text-[10px] font-mono font-semibold leading-tight',
                                        cell.balanceSimulated < -0.1
                                          ? 'text-red-600 dark:text-red-400'
                                          : cell.balanceSimulated > 0.1
                                            ? 'text-emerald-600 dark:text-emerald-400'
                                            : 'text-muted-foreground'
                                      )}
                                    >
                                      {cell.balanceSimulated >= 0 ? '+' : ''}
                                      {formatHours(cell.balanceSimulated)} h{' '}
                                      {eqText && (
                                        <span className="font-normal opacity-90">{eqText}</span>
                                      )}
                                    </div>

                                    {/* Badge avvisi operativi (MRP + s/tempo) */}
                                    {(cell.mrpBlockedHours > 0 || cell.missingTimeCount > 0) && (
                                      <div className="flex items-center gap-1 flex-wrap pt-0.5">
                                        {cell.mrpBlockedHours > 0 && (
                                          <Badge
                                            variant="outline"
                                            title={`${formatHours(cell.mrpBlockedHours)} h bloccate da materiale mancante (${cell.mrpBlockedJobsCount} comm.)`}
                                            className="text-[9px] px-1 py-0 h-4 border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-mono"
                                          >
                                            ⚠ {formatHours(cell.mrpBlockedHours)}h MRP
                                          </Badge>
                                        )}
                                        {cell.missingTimeCount > 0 && (
                                          <Badge
                                            variant="outline"
                                            className="text-[9px] px-1 py-0 h-4 border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300 font-mono"
                                          >
                                            {cell.missingTimeCount} s/tempo
                                          </Badge>
                                        )}
                                      </div>
                                    )}

                                    {/* Mini controlli What-If granulari per questa settimana */}
                                    <div className="flex items-center justify-between gap-1 pt-0.5">
                                      <span className="text-[9px] text-muted-foreground">
                                        Sett. ±add:
                                      </span>
                                      <div className="flex items-center gap-0.5">
                                        <button
                                          type="button"
                                          disabled={isClosedWeek}
                                          onClick={() =>
                                            handleWeeklyDeltaOperatorChange(
                                              wRow.weekKey,
                                              dept,
                                              -1
                                            )
                                          }
                                          title={
                                            isClosedWeek
                                              ? 'Settimana chiusa (0 gg lav.)'
                                              : `Rimuovi 1 addetto su ${dept} solo in Sett. ${wRow.isoWeek}`
                                          }
                                          className="h-5 w-5 rounded border bg-background hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
                                        >
                                          <Minus className="h-2.5 w-2.5" />
                                        </button>
                                        <span
                                          className={cn(
                                            'w-7 text-center font-mono text-[10px] font-bold',
                                            cell.weeklyDeltaOperators > 0
                                              ? 'text-emerald-600 dark:text-emerald-400'
                                              : cell.weeklyDeltaOperators < 0
                                                ? 'text-red-600 dark:text-red-400'
                                                : 'text-muted-foreground'
                                          )}
                                        >
                                          {cell.weeklyDeltaOperators > 0
                                            ? `+${cell.weeklyDeltaOperators}`
                                            : cell.weeklyDeltaOperators}
                                        </span>
                                        <button
                                          type="button"
                                          disabled={isClosedWeek}
                                          onClick={() =>
                                            handleWeeklyDeltaOperatorChange(
                                              wRow.weekKey,
                                              dept,
                                              1
                                            )
                                          }
                                          title={
                                            isClosedWeek
                                              ? 'Settimana chiusa (0 gg lav.)'
                                              : `Aggiungi 1 addetto su ${dept} solo in Sett. ${wRow.isoWeek}`
                                          }
                                          className="h-5 w-5 rounded border bg-background hover:bg-muted disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center cursor-pointer"
                                        >
                                          <Plus className="h-2.5 w-2.5" />
                                        </button>
                                      </div>
                                    </div>
                                  </td>
                                );
                              })}

                              {/* Colonna Totale Settimana */}
                              <td className="px-2.5 py-2 text-right font-mono border-l border-border/50">
                                <div className="font-bold text-foreground text-[11px]">
                                  {formatHours(wRow.weekTotal.loadHours)}h /{' '}
                                  {formatHours(wRow.weekTotal.simulatedCapacity)}h
                                </div>
                                <div
                                  className={cn(
                                    'text-[10px] font-bold mt-0.5',
                                    wRow.weekTotal.balanceSimulated < -0.1
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-emerald-600 dark:text-emerald-400'
                                  )}
                                >
                                  {wRow.weekTotal.balanceSimulated >= 0 ? '+' : ''}
                                  {formatHours(wRow.weekTotal.balanceSimulated)}h · {totSatLabel}
                                </div>
                              </td>

                              {/* Colonna Suggerimento Spostamento (solo CP/CG/BF, mai MAG) */}
                              <td className="px-3 py-2 border-l border-border/50">
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    'text-[10px] font-semibold px-2 py-0.5 whitespace-normal text-left leading-tight',
                                    wRow.suggestion.kind === 'transfer' &&
                                      'border-indigo-500/60 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
                                    wRow.suggestion.kind === 'covered' &&
                                      'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                                    wRow.suggestion.kind === 'mrp_deficit' &&
                                      'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300',
                                    wRow.suggestion.kind === 'overload' &&
                                      'border-red-500/50 bg-red-500/10 text-red-700 dark:text-red-300',
                                    wRow.suggestion.kind === 'closed' &&
                                      'border-border bg-muted/50 text-muted-foreground'
                                  )}
                                >
                                  {wRow.suggestion.text}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>

                    {/* RIGA TOTALE PERIODO */}
                    {weeklyMatrix.rows.length > 0 && (
                      <tfoot className="border-t-2 bg-muted/35 font-semibold sticky bottom-0">
                        <tr>
                          <td className="px-3 py-2 font-bold text-foreground">
                            <div>Totale Periodo</div>
                            <div className="text-[10px] font-mono font-normal text-muted-foreground">
                              {simulationResult.workingDaysCount} gg lav.
                            </div>
                          </td>
                          {weeklyMatrix.depts.map((dept) => {
                            const dt = weeklyMatrix.periodTotals.byDept[dept];
                            if (!dt) {
                              return (
                                <td key={dept} className="px-2.5 py-2 border-l border-border/50">
                                  —
                                </td>
                              );
                            }
                            const dtSat =
                              dt.saturationPct !== null
                                ? `${dt.saturationPct}%`
                                : dt.loadHours > 0
                                  ? '>100%'
                                  : '0%';
                            return (
                              <td
                                key={dept}
                                className={cn(
                                  'px-2.5 py-2 border-l border-border/50 font-mono',
                                  dept === 'MAG' && 'bg-purple-500/5'
                                )}
                              >
                                <div className="text-[11px] font-bold text-foreground">
                                  {formatHours(dt.loadHours)}h /{' '}
                                  {formatHours(dt.simulatedCapacity)}h{' '}
                                  <span className="text-[10px] text-muted-foreground">
                                    ({dtSat})
                                  </span>
                                </div>
                                <div
                                  className={cn(
                                    'text-[10px] font-bold',
                                    dt.balanceSimulated < -0.1
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-emerald-600 dark:text-emerald-400'
                                  )}
                                >
                                  {dt.balanceSimulated >= 0 ? '+' : ''}
                                  {formatHours(dt.balanceSimulated)}h{' '}
                                  {formatEqOps(dt.equivalentOperators)}
                                </div>
                              </td>
                            );
                          })}
                          <td className="px-2.5 py-2 text-right font-mono border-l border-border/50">
                            <div className="text-[11px] font-bold text-foreground">
                              {formatHours(weeklyMatrix.periodTotals.grandTotal.loadHours)}h /{' '}
                              {formatHours(weeklyMatrix.periodTotals.grandTotal.simulatedCapacity)}h
                            </div>
                            <div
                              className={cn(
                                'text-[10px] font-bold',
                                weeklyMatrix.periodTotals.grandTotal.balanceSimulated < -0.1
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-emerald-600 dark:text-emerald-400'
                              )}
                            >
                              {weeklyMatrix.periodTotals.grandTotal.balanceSimulated >= 0
                                ? '+'
                                : ''}
                              {formatHours(weeklyMatrix.periodTotals.grandTotal.balanceSimulated)}h
                            </div>
                          </td>
                          <td className="px-3 py-2 border-l border-border/50 text-[10px] text-muted-foreground">
                            {weeklyMatrix.periodTotals.grandTotal.mrpBlockedHours > 0
                              ? `⚠ ${formatHours(weeklyMatrix.periodTotals.grandTotal.mrpBlockedHours)}h bloccate MRP`
                              : 'Riepilogo periodo'}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[280px]">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/40 text-[11px] text-muted-foreground border-b sticky top-0">
                      <tr>
                        <th className="text-left px-3 py-2 font-semibold">Ordine PF / ODL</th>
                        <th className="text-left px-2.5 py-2 font-semibold">Rep. / Area</th>
                        <th className="text-left px-2.5 py-2 font-semibold">Cliente</th>
                        <th className="text-left px-2.5 py-2 font-semibold">Articolo</th>
                        <th className="text-right px-2.5 py-2 font-semibold">Q.tà</th>
                        <th className="text-left px-2.5 py-2 font-semibold">Data Target</th>
                        <th className="text-left px-2.5 py-2 font-semibold">Stato</th>
                        <th className="text-right px-3 py-2 font-semibold">Ore</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {filteredIncludedJobs.length === 0 ? (
                        <tr>
                          <td
                            colSpan={8}
                            className="text-center py-6 text-muted-foreground text-xs"
                          >
                            Nessuna commessa corrisponde ai filtri attuali.
                          </td>
                        </tr>
                      ) : (
                        filteredIncludedJobs.map((item) => (
                          <tr
                            key={`${item.jobId}_${item.dept}_${item.magArea ?? 'PROD'}`}
                            className="hover:bg-muted/20"
                          >
                            <td className="px-3 py-1.5">
                              <div className="font-mono font-bold text-foreground">
                                {item.ordinePF}
                              </div>
                              {item.odlNumber && (
                                <div className="text-[10px] font-mono text-muted-foreground">
                                  ODL {item.odlNumber}
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 py-1.5">
                              <div className="flex items-center gap-1 flex-wrap">
                                <Badge
                                  variant="outline"
                                  className="font-mono text-[10px] px-1.5 py-0"
                                >
                                  {item.dept}
                                </Badge>
                                {item.magArea && (
                                  <span className="text-[10px] text-purple-700 dark:text-purple-300 font-medium">
                                    {item.magArea === 'PREPARAZIONE' ? 'Prep.' : 'Fin.'}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-2.5 py-1.5 max-w-[160px] truncate" title={item.cliente}>
                              {item.cliente}
                            </td>
                            <td
                              className="px-2.5 py-1.5 font-mono max-w-[140px] truncate"
                              title={item.articleCode}
                            >
                              {item.articleCode}
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono">{item.qta}</td>
                            <td className="px-2.5 py-1.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono">{formatDateIt(item.targetDate)}</span>
                                {item.isOverdue && (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] px-1 py-0 border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                                  >
                                    Arretrato
                                  </Badge>
                                )}
                              </div>
                            </td>
                            <td className="px-2.5 py-1.5 text-[11px]">{item.statusLabel}</td>
                            <td className="px-3 py-1.5 text-right font-mono font-bold">
                              <span
                                className={cn(
                                  item.hasMissingTime && 'text-red-600 dark:text-red-400'
                                )}
                              >
                                {formatHours(item.hours)} h
                              </span>
                              {item.hasMissingTime && (
                                <span className="ml-1 text-[10px] text-red-600 dark:text-red-400">
                                  (!)
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* MODALE LEGGERA CHIUSURE IPOTETICHE WHAT-IF (SOLO IN MEMORIA) */}
      <Dialog
        open={isWhatIfClosuresModalOpen}
        onOpenChange={(open) => !open && setIsWhatIfClosuresModalOpen(false)}
      >
        <DialogContent className="sm:max-w-[680px] max-h-[88vh] flex flex-col p-0 gap-0 overflow-hidden">
          <DialogHeader className="px-5 py-3.5 border-b bg-muted/30">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <DialogTitle className="text-base font-bold">
                Simula Chiusure (What-If)
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs">
              Solo simulazione — non modifica i dati salvati. Le chiusure ufficiali si gestiscono
              in <strong>Capacità &amp; Addetti</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
            <div className="rounded-md border border-indigo-500/40 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-900 dark:text-indigo-200 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
              <span>
                <strong>Solo simulazione — non modifica i dati salvati:</strong> l&apos;aggiunta o
                rimozione di ponti ipotetici incide solo sulla <strong>Capacità Simulata</strong>{' '}
                e scompare con <em>Ripristina Reali</em>.
              </span>
            </div>

            {/* FESTIVITA & CHIUSURE UFFICIALI IN SOLA LETTURA NEL PERIODO */}
            <div className="border rounded-md p-3 bg-muted/15 space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Festività &amp; Chiusure Ufficiali nel Periodo ({officialHolidaysInPeriod.length})
              </div>
              {officialHolidaysInPeriod.length === 0 ? (
                <div className="text-xs text-muted-foreground">
                  Nessuna festività o chiusura ufficiale feriale tra {formatDateIt(startDate)} e{' '}
                  {formatDateIt(endDate)}.
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {officialHolidaysInPeriod.map((h) => (
                    <Badge key={h.date} variant="outline" className="text-[11px] font-mono gap-1">
                      <span>{formatDateIt(h.date)}</span>
                      <span>· {h.label}</span>
                      <span className="text-[10px] text-muted-foreground">
                        ({h.source === 'NATIONAL' ? 'Nazionale' : 'Ufficiale'})
                      </span>
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            {/* FORM AGGIUNTA IPOTESI */}
            <div className="border rounded-md p-3 bg-card space-y-2.5">
              <div className="text-xs font-bold uppercase tracking-wider">
                Aggiungi Chiusura / Ponte Ipotetico (in memoria)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="sm:col-span-2 space-y-1">
                  <Label htmlFor="sim-closure-label" className="text-[11px]">
                    Descrizione
                  </Label>
                  <Input
                    id="sim-closure-label"
                    value={simClosureLabel}
                    onChange={(e) => setSimClosureLabel(e.target.value)}
                    placeholder="es. Ponte 24/12 (Ipotesi), Manutenzione Linea..."
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="sim-closure-start" className="text-[11px]">
                    Dal
                  </Label>
                  <Input
                    id="sim-closure-start"
                    type="date"
                    value={simClosureStart}
                    onChange={(e) => setSimClosureStart(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="sim-closure-end" className="text-[11px]">
                    Al (opzionale)
                  </Label>
                  <Input
                    id="sim-closure-end"
                    type="date"
                    value={simClosureEnd}
                    min={simClosureStart || undefined}
                    onChange={(e) => setSimClosureEnd(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSimClosureType('COMPANY_CLOSURE')}
                    className={cn(
                      'px-2.5 py-1 rounded text-[11px] font-semibold border cursor-pointer',
                      simClosureType === 'COMPANY_CLOSURE'
                        ? 'bg-indigo-500/15 border-indigo-500/60 text-indigo-800 dark:text-indigo-300'
                        : 'bg-background border-border text-muted-foreground'
                    )}
                  >
                    Chiusura Ipotetica
                  </button>
                  <button
                    type="button"
                    onClick={() => setSimClosureType('EXTRA_HOLIDAY')}
                    className={cn(
                      'px-2.5 py-1 rounded text-[11px] font-semibold border cursor-pointer',
                      simClosureType === 'EXTRA_HOLIDAY'
                        ? 'bg-purple-500/15 border-purple-500/60 text-purple-800 dark:text-purple-300'
                        : 'bg-background border-border text-muted-foreground'
                    )}
                  >
                    Festa Extra (Ipotesi)
                  </button>
                </div>

                <Button
                  type="button"
                  size="sm"
                  onClick={handleAddSimulatedClosure}
                  className="h-8 px-3 text-xs font-semibold gap-1 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Aggiungi Ipotesi</span>
                </Button>
              </div>
            </div>

            {/* ELENCO CHIUSURE IPOTETICHE ATTIVE */}
            <div className="border rounded-md p-3 bg-muted/10 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider">
                  Chiusure What-If Attive ({simulatedClosures.length})
                </span>
                {simulatedClosures.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setSimulatedClosures([])}
                    className="h-6 px-2 text-[11px] text-destructive hover:text-destructive"
                  >
                    Svuota tutte
                  </Button>
                )}
              </div>

              {simulatedClosures.length === 0 ? (
                <div className="text-xs text-muted-foreground py-4 text-center border border-dashed rounded">
                  Nessuna chiusura ipotetica inserita.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-[160px] overflow-y-auto">
                  {simulatedClosures.map((sc) => (
                    <div
                      key={sc.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border bg-background text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold truncate">{sc.label}</span>
                          <Badge className="text-[10px] px-1.5 py-0 bg-indigo-600 text-white">
                            Simulazione What-If
                          </Badge>
                        </div>
                        <div className="text-[11px] font-mono text-muted-foreground">
                          {sc.startDate === sc.endDate
                            ? formatDateIt(sc.startDate)
                            : `${formatDateIt(sc.startDate)} → ${formatDateIt(sc.endDate)}`}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => handleRemoveSimulatedClosure(sc.id)}
                        className="h-7 w-7 text-destructive hover:text-destructive shrink-0"
                        title="Rimuovi ipotesi"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <DialogFooter className="px-5 py-3 border-t bg-muted/20">
            <Button
              type="button"
              size="sm"
              onClick={() => setIsWhatIfClosuresModalOpen(false)}
              className="h-8 text-xs font-bold"
            >
              Applica alla Simulazione
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}
