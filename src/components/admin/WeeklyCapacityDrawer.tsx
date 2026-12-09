'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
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
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  Users,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  ChevronsRight,
  Save,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  CalendarOff,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Department } from '@/types';
import {
  AGGREGATE_PRODUCTION_DEPTS,
  CAPACITY_DAY_KEYS,
  EMPTY_CAPACITY_BUCKET,
  HOURS_PER_WORKER_DAY,
  calculateWeeklyAvailableHours,
  formatCompactHours,
  type CapacityDayKey,
  type DayCapacityConfigData,
  type ProductionDepartmentCode,
} from '@/lib/capacity-utils';
import {
  applyCalendarClosuresToWeekConfig,
  getIsoWeekWeekdaySlots,
  type CompanyClosure,
} from '@/lib/company-calendar-utils';
import {
  computeDepartmentAndAggregatePreview,
  getIsoWeeksInYear,
  getRemainingIsoWeeksInYear,
  sanitizeCapacityConfig,
} from '@/lib/capacity-drawer-utils';
import { STANDARD_DEPARTMENT_LABELS } from '@/lib/department-utils';
import {
  propagateWeeklyCapacityToYearEnd,
  saveWeeklyCapacitiesBatch,
} from '@/app/admin/programmazione/actions';
import { CompanyClosuresDialog } from './CompanyClosuresDialog';

export interface WeeklyCapacityDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  year: number;
  week: number;
  weekDateLabel?: string;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onCurrentWeek: () => void;
  departments?: Department[];
  capacitiesByBucket: Record<string, DayCapacityConfigData>;
  openLoadByDepartment: Record<string, number>;
  magLoadBreakdown?: { prepHours: number; finishingHours: number };
  highlightedDept?: ProductionDepartmentCode | 'MAG' | null;
  companyClosures?: CompanyClosure[];
  onCapacitiesUpdated: (updatedBuckets: Record<string, DayCapacityConfigData>) => void;
  onCompanyClosuresUpdated?: (
    saved: CompanyClosure[],
    updatedBuckets?: Record<string, DayCapacityConfigData>
  ) => void;
}

const DAY_COLUMN_LABELS: Record<CapacityDayKey, string> = {
  L: 'Lun',
  M: 'Mar',
  Me: 'Mer',
  G: 'Gio',
  V: 'Ven',
};

export function WeeklyCapacityDrawer({
  isOpen,
  onClose,
  year,
  week,
  weekDateLabel,
  onPrevWeek,
  onNextWeek,
  onCurrentWeek,
  departments = [],
  capacitiesByBucket,
  openLoadByDepartment,
  magLoadBreakdown,
  highlightedDept = null,
  companyClosures = [],
  onCapacitiesUpdated,
  onCompanyClosuresUpdated,
}: WeeklyCapacityDrawerProps) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [isClosuresDialogOpen, setIsClosuresDialogOpen] = useState(false);

  // Elenco ordinato dei reparti produttivi usati da BILANCIO REPARTI PRODUTTIVI (CP, CG, BF)
  const productionDepts = useMemo(() => {
    return AGGREGATE_PRODUCTION_DEPTS.map((code) => {
      const matched = departments.find(
        (d) => (d.code || '').toUpperCase().trim() === code
      );
      return {
        code,
        name: matched?.name || STANDARD_DEPARTMENT_LABELS[code] || code,
      };
    });
  }, [departments]);

  const magDeptInfo = useMemo(() => {
    const matched = departments.find((d) => (d.code || '').toUpperCase().trim() === 'MAG');
    return {
      code: 'MAG' as const,
      name: matched?.name || 'Magazzino (Logistica & Finitura)',
    };
  }, [departments]);

  const allTrackedDeptCodes = useMemo(
    () => [...productionDepts.map((d) => d.code), 'MAG'],
    [productionDepts]
  );

  const buildDraftFromStore = useCallback((): Record<string, DayCapacityConfigData> => {
    const draft: Record<string, DayCapacityConfigData> = {};
    allTrackedDeptCodes.forEach((code) => {
      const key = `${code}_${year}_W${week}`;
      const sanitized = sanitizeCapacityConfig(capacitiesByBucket[key] || EMPTY_CAPACITY_BUCKET);
      draft[code] = applyCalendarClosuresToWeekConfig(
        sanitized,
        year,
        week,
        companyClosures
      ).config;
    });
    return draft;
  }, [allTrackedDeptCodes, year, week, capacitiesByBucket, companyClosures]);

  const [draftByDept, setDraftByDept] = useState<Record<string, DayCapacityConfigData>>(() =>
    buildDraftFromStore()
  );
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isPropagating, setIsPropagating] = useState(false);
  const [lastSavedLabel, setLastSavedLabel] = useState<string | null>(null);

  // Modale di conferma propagazione a fine anno
  const [propagateScopeDept, setPropagateScopeDept] = useState<string | 'ALL' | null>(null);
  const [includeOvertimeOnPropagate, setIncludeOvertimeOnPropagate] = useState(false);

  const periodKey = `${year}_W${week}`;
  const [loadedPeriodKey, setLoadedPeriodKey] = useState<string>(periodKey);

  // Sincronizza il draft all'apertura, al cambio settimana oppure quando arrivano dati freschi da Firestore o chiusure (se non sporco)
  const storeWeekFingerprint = useMemo(() => {
    const bucketFp = allTrackedDeptCodes
      .map((code) => {
        const cap = capacitiesByBucket[`${code}_${year}_W${week}`] || EMPTY_CAPACITY_BUCKET;
        return `${code}:${cap.L},${cap.M},${cap.Me},${cap.G},${cap.V},${cap.overtime}`;
      })
      .join('|');
    const closuresFp = companyClosures
      .map((c) => `${c.id}:${c.startDate}:${c.endDate}`)
      .join(',');
    return `${bucketFp}#${closuresFp}`;
  }, [allTrackedDeptCodes, capacitiesByBucket, year, week, companyClosures]);

  useEffect(() => {
    if (!isOpen) return;
    if (loadedPeriodKey !== periodKey) {
      setDraftByDept(buildDraftFromStore());
      setLoadedPeriodKey(periodKey);
      setIsDirty(false);
      setLastSavedLabel(null);
      return;
    }
    if (!isDirty) {
      setDraftByDept(buildDraftFromStore());
    }
  }, [isOpen, periodKey, loadedPeriodKey, storeWeekFingerprint, isDirty, buildDraftFromStore]);

  // Reset indicatori alla chiusura
  useEffect(() => {
    if (!isOpen) {
      setIsDirty(false);
      setLastSavedLabel(null);
      setPropagateScopeDept(null);
      setIncludeOvertimeOnPropagate(false);
    }
  }, [isOpen]);

  // Slot feriali Lun–Ven con festività nazionali / chiusure aziendali della settimana corrente
  const weekDaySlots = useMemo(
    () => getIsoWeekWeekdaySlots(year, week, companyClosures),
    [year, week, companyClosures]
  );
  const slotByDayKey = useMemo(() => {
    const map: Partial<Record<CapacityDayKey, (typeof weekDaySlots)[number]>> = {};
    for (const s of weekDaySlots) {
      map[s.dayKey] = s;
    }
    return map;
  }, [weekDaySlots]);

  // Stato temporale dei giorni + festivi/chiusure coerente con calculateWeeklyAvailableHours
  const weekTemporalInfo = useMemo(
    () => calculateWeeklyAvailableHours(EMPTY_CAPACITY_BUCKET, year, week, new Date(), companyClosures),
    [year, week, companyClosures]
  );

  // Calcolo anteprima live per ogni reparto produttivo + riga Aggregato Aziendale (esclusivamente CP + CG + BF)
  const preview = useMemo(() => {
    const rows = productionDepts.map(({ code, name }) => ({
      dept: code,
      label: name,
      config: draftByDept[code] || EMPTY_CAPACITY_BUCKET,
    }));
    return computeDepartmentAndAggregatePreview(
      rows,
      openLoadByDepartment,
      HOURS_PER_WORKER_DAY,
      { targetYear: year, targetWeek: week, closures: companyClosures }
    );
  }, [productionDepts, draftByDept, openLoadByDepartment, year, week, companyClosures]);

  // Calcolo live separato per la riga MAG (Logistica & Finitura)
  const magPreview = useMemo(() => {
    return computeDepartmentAndAggregatePreview(
      [
        {
          dept: 'MAG',
          label: magDeptInfo.name,
          config: draftByDept['MAG'] || EMPTY_CAPACITY_BUCKET,
        },
      ],
      openLoadByDepartment,
      HOURS_PER_WORKER_DAY,
      { targetYear: year, targetWeek: week, closures: companyClosures }
    ).departments[0];
  }, [magDeptInfo.name, draftByDept, openLoadByDepartment, year, week, companyClosures]);

  const lastWeekOfYear = useMemo(() => getIsoWeeksInYear(year), [year]);
  const remainingWeeks = useMemo(() => getRemainingIsoWeeksInYear(week, year), [week, year]);

  const handleCellChange = (
    dept: string,
    field: keyof DayCapacityConfigData,
    rawValue: string
  ) => {
    if (field !== 'overtime' && weekTemporalInfo.closedDays[field]) {
      return;
    }
    const parsed = field === 'overtime' ? parseFloat(rawValue) : parseInt(rawValue, 10);
    const safeVal = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;

    setDraftByDept((prev) => ({
      ...prev,
      [dept]: {
        ...(prev[dept] || EMPTY_CAPACITY_BUCKET),
        [field]: safeVal,
      },
    }));
    setIsDirty(true);
    setLastSavedLabel(null);
  };

  const handleSaveWeek = async () => {
    if (!user?.uid) {
      toast({
        variant: 'destructive',
        title: 'Accesso richiesto',
        description: 'Sessione amministratore non disponibile.',
      });
      return;
    }

    setIsSaving(true);
    try {
      const res = await saveWeeklyCapacitiesBatch(user.uid, {
        year,
        week,
        departmentsPayload: draftByDept,
      });

      if (!res.success) {
        toast({
          variant: 'destructive',
          title: 'Errore Salvataggio',
          description: res.message,
        });
        return;
      }

      if (res.updatedBuckets) {
        onCapacitiesUpdated(res.updatedBuckets);
      }
      setIsDirty(false);
      setLastSavedLabel(`Sett. ${week}/${year}`);
      toast({
        title: 'Capacità Salvata',
        description: res.message,
      });
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Errore Salvataggio',
        description: err?.message || 'Impossibile salvare le capacità settimanali.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmPropagate = async () => {
    if (!propagateScopeDept) return;
    if (!user?.uid) {
      toast({
        variant: 'destructive',
        title: 'Accesso richiesto',
        description: 'Sessione amministratore non disponibile.',
      });
      return;
    }

    const targetPayload: Record<string, DayCapacityConfigData> =
      propagateScopeDept === 'ALL'
        ? draftByDept
        : {
            [propagateScopeDept]:
              draftByDept[propagateScopeDept] || EMPTY_CAPACITY_BUCKET,
          };

    setIsPropagating(true);
    try {
      const res = await propagateWeeklyCapacityToYearEnd(user.uid, {
        year,
        fromWeek: week,
        departmentsPayload: targetPayload,
        includeOvertime: includeOvertimeOnPropagate,
      });

      if (!res.success) {
        toast({
          variant: 'destructive',
          title: 'Errore Propagazione',
          description: res.message,
        });
        return;
      }

      if (res.updatedBuckets) {
        onCapacitiesUpdated(res.updatedBuckets);
      }
      if (propagateScopeDept === 'ALL') {
        setIsDirty(false);
      }
      setLastSavedLabel(`Sett. ${week}→${lastWeekOfYear}/${year}`);
      setPropagateScopeDept(null);
      setIncludeOvertimeOnPropagate(false);
      toast({
        title: 'Capacità Propagata',
        description: res.message,
      });
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Errore Propagazione',
        description: err?.message || 'Impossibile propagare la capacità a fine anno.',
      });
    } finally {
      setIsPropagating(false);
    }
  };

  const renderBalanceBadge = (
    balanceHours: number,
    saturationPct: number | null,
    isOverloaded: boolean
  ) => {
    const colorClass =
      isOverloaded || balanceHours < 0
        ? 'text-red-600 dark:text-red-400 bg-red-500/10 border-red-500/30'
        : (saturationPct ?? 0) > 85
          ? 'text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/30'
          : 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/30';

    return (
      <span
        className={cn(
          'inline-flex items-center justify-end px-2 py-0.5 rounded border font-mono text-xs font-bold whitespace-nowrap',
          colorClass
        )}
      >
        {balanceHours >= 0 ? `+${balanceHours.toFixed(1)}h` : `${balanceHours.toFixed(1)}h`}
      </span>
    );
  };

  const renderSaturationCell = (saturationPct: number | null, isOverloaded: boolean) => {
    const colorClass = isOverloaded
      ? 'text-red-600 dark:text-red-400'
      : (saturationPct ?? 0) > 85
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-emerald-600 dark:text-emerald-400';

    return (
      <span className={cn('font-mono text-xs font-bold', colorClass)}>
        {saturationPct !== null ? `${saturationPct}%` : '>100%'}
      </span>
    );
  };

  return (
    <>
      <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <SheetContent
          side="left"
          className="w-[96vw] sm:max-w-[940px] p-0 flex flex-col h-full overflow-hidden bg-background border-r border-border shadow-2xl"
        >
          {/* INTESTAZIONE */}
          <SheetHeader className="p-5 pb-3 border-b bg-gradient-to-r from-blue-500/10 via-background to-background space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pr-6">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/30 shrink-0">
                  <Users className="h-5 w-5" />
                </div>
                <div>
                  <SheetTitle className="text-lg font-bold flex items-center gap-2 flex-wrap">
                    <span>Capacità &amp; Addetti Reparti</span>
                    {isDirty && (
                      <Badge variant="outline" className="text-[10px] border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300">
                        Modifiche non salvate
                      </Badge>
                    )}
                    {!isDirty && lastSavedLabel && (
                      <Badge className="text-[10px] bg-emerald-600 text-white gap-1">
                        <CheckCircle2 className="h-3 w-3" />
                        Salvato ({lastSavedLabel})
                      </Badge>
                    )}
                  </SheetTitle>
                  <SheetDescription className="text-xs text-muted-foreground mt-0.5">
                    Bilancia gli addetti giornalieri ({HOURS_PER_WORKER_DAY}h/gg) e straordinari tra i reparti con ricalcolo istantaneo.
                  </SheetDescription>
                </div>
              </div>

              {/* SELETTORE SETTIMANA SINCRONIZZATO CON PROGRAMMAZIONE */}
              <div className="flex items-center gap-1.5 bg-muted/50 border rounded-lg p-1 self-start sm:self-auto">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={onPrevWeek}
                  disabled={isSaving || isPropagating}
                  title="Settimana precedente"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <div className="px-2 text-center min-w-[125px]">
                  <div className="text-xs font-bold font-mono leading-tight">
                    Sett. {String(week).padStart(2, '0')} / {year}
                  </div>
                  {weekDateLabel && (
                    <div className="text-[10px] text-muted-foreground leading-tight">
                      {weekDateLabel}
                    </div>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={onNextWeek}
                  disabled={isSaving || isPropagating}
                  title="Settimana successiva"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-[11px] font-semibold gap-1 ml-1"
                  onClick={onCurrentWeek}
                  disabled={isSaving || isPropagating}
                >
                  <CalendarDays className="h-3.5 w-3.5" />
                  <span>Questa Sett.</span>
                </Button>
              </div>
            </div>

            {weekTemporalInfo.weekState === 'past' && (
              <div className="flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-md px-3 py-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Settimana già trascorsa: la disponibilità residua è <strong>0.0h</strong> (le modifiche aggiornano comunque lo storico / capacità intera settimana).
                </span>
              </div>
            )}
          </SheetHeader>

          {/* MATRICE COMPATTA STILE EXCEL */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
            <TooltipProvider delayDuration={150}>
              <div className="border rounded-lg overflow-x-auto bg-card shadow-xs">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-muted/60 border-b text-[10px] uppercase tracking-wider text-muted-foreground">
                      <th className="py-2.5 px-3 text-left font-bold min-w-[130px]">Reparto</th>
                      {CAPACITY_DAY_KEYS.map((day) => {
                        const isPast = weekTemporalInfo.pastDays[day];
                        const isToday = weekTemporalInfo.todayDayKey === day;
                        const slot = slotByDayKey[day];
                        const holidayReason = weekTemporalInfo.holidayReasons[day];
                        const isClosed = Boolean(holidayReason);
                        const shortHolidayLabel = holidayReason
                          ? holidayReason.label.length > 10
                            ? `${holidayReason.label.slice(0, 9)}…`
                            : holidayReason.label
                          : null;

                        return (
                          <th
                            key={day}
                            className={cn(
                              'py-2 px-1 text-center font-bold w-[68px] align-top',
                              isClosed && 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
                              !isClosed && isPast && 'line-through opacity-50',
                              !isClosed && isToday && 'text-blue-600 dark:text-blue-400 bg-blue-500/10'
                            )}
                            title={
                              holidayReason
                                ? `${DAY_COLUMN_LABELS[day]} (${slot?.isoDate || ''}): ${holidayReason.label} (${holidayReason.source === 'NATIONAL' ? 'Festività Nazionale' : 'Chiusura Aziendale'}) — impostato a 0`
                                : isPast
                                  ? `${DAY_COLUMN_LABELS[day]} già trascorso (escluso dalle ore residue)`
                                  : isToday
                                    ? `Oggi (${DAY_COLUMN_LABELS[day]})`
                                    : DAY_COLUMN_LABELS[day]
                            }
                          >
                            <div>{DAY_COLUMN_LABELS[day]}</div>
                            {holidayReason && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="mt-0.5 inline-block max-w-[62px] truncate rounded border border-amber-500/40 bg-amber-500/15 px-1 py-0 text-[9px] font-semibold normal-case text-amber-800 dark:text-amber-300 cursor-help">
                                    {shortHolidayLabel}
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="bottom" className="text-xs max-w-[230px]">
                                  <div className="font-bold">{holidayReason.label}</div>
                                  <div className="text-[11px] text-muted-foreground">
                                    {slot?.isoDate} ·{' '}
                                    {holidayReason.source === 'NATIONAL'
                                      ? 'Festività Nazionale'
                                      : 'Chiusura Aziendale'}
                                  </div>
                                </TooltipContent>
                              </Tooltip>
                            )}
                          </th>
                        );
                      })}
                      <th className="py-2.5 px-1.5 text-center font-bold w-[76px]">Straord. (h)</th>
                      <th className="py-2.5 px-2 text-right font-bold w-[78px]">Disp.</th>
                      <th className="py-2.5 px-2 text-right font-bold w-[72px]">Carico</th>
                      <th className="py-2.5 px-2 text-right font-bold w-[62px]">Sat. %</th>
                      <th className="py-2.5 px-2 text-right font-bold w-[88px]">Bilancio</th>
                      <th className="py-2.5 px-2 text-center font-bold w-[46px]" title="Propaga singolo reparto a fine anno">
                        Prop.
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {preview.departments.map((row) => {
                      const isHighlighted = highlightedDept === row.dept;
                      return (
                        <tr
                          key={row.dept}
                          className={cn(
                            'transition-colors hover:bg-muted/30',
                            isHighlighted && 'bg-blue-500/10 ring-1 ring-inset ring-blue-500/40'
                          )}
                        >
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2">
                              <Badge
                                variant={isHighlighted ? 'default' : 'outline'}
                                className="font-mono font-bold text-xs px-1.5 py-0"
                              >
                                {row.dept}
                              </Badge>
                              <span className="text-[11px] text-muted-foreground truncate max-w-[115px]" title={row.label}>
                                {row.label}
                              </span>
                            </div>
                          </td>

                          {CAPACITY_DAY_KEYS.map((day) => {
                            const isPast = weekTemporalInfo.pastDays[day];
                            const isToday = weekTemporalInfo.todayDayKey === day;
                            const holidayReason = weekTemporalInfo.holidayReasons[day];
                            const isClosed = Boolean(holidayReason);
                            return (
                              <td
                                key={day}
                                className={cn(
                                  'py-2 px-1 text-center',
                                  isClosed && 'bg-amber-500/10',
                                  !isClosed && isToday && 'bg-blue-500/5'
                                )}
                              >
                                <input
                                  type="number"
                                  min={0}
                                  max={100}
                                  step={1}
                                  disabled={isClosed}
                                  readOnly={isClosed}
                                  title={
                                    holidayReason
                                      ? `${holidayReason.label}: giorno non lavorativo (forzato a 0)`
                                      : undefined
                                  }
                                  aria-label={`${row.dept} ${DAY_COLUMN_LABELS[day]}`}
                                  value={isClosed ? 0 : row.config[day]}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) => handleCellChange(row.dept, day, e.target.value)}
                                  className={cn(
                                    'w-12 h-8 text-center font-mono font-bold text-xs rounded border bg-background focus:outline-none focus:ring-2 focus:ring-primary/70 transition-shadow [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none',
                                    isClosed &&
                                      'opacity-70 bg-amber-500/15 border-amber-500/40 text-amber-800 dark:text-amber-300 cursor-not-allowed',
                                    !isClosed && isPast && 'opacity-55 bg-muted/40'
                                  )}
                                />
                              </td>
                            );
                          })}

                          <td className="py-2 px-1 text-center">
                            <input
                              type="number"
                              min={0}
                              max={200}
                              step={0.5}
                              aria-label={`${row.dept} Straordinario ore`}
                              value={row.config.overtime}
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => handleCellChange(row.dept, 'overtime', e.target.value)}
                              className="w-14 h-8 text-center font-mono font-bold text-xs rounded border bg-background focus:outline-none focus:ring-2 focus:ring-primary/70 transition-shadow [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            />
                          </td>

                          <td className="py-2 px-2 text-right font-mono">
                            <div className="font-bold text-foreground">{row.dispHours.toFixed(1)}h</div>
                            {weekTemporalInfo.weekState !== 'future' && (
                              <div className="text-[10px] text-muted-foreground leading-tight">
                                tot {formatCompactHours(row.fullWeekHours)}
                              </div>
                            )}
                          </td>

                          <td className="py-2 px-2 text-right font-mono font-semibold text-foreground">
                            {row.openLoadHours.toFixed(1)}h
                          </td>

                          <td className="py-2 px-2 text-right">
                            {renderSaturationCell(row.saturationPct, row.isOverloaded)}
                          </td>

                          <td className="py-2 px-2 text-right">
                            {renderBalanceBadge(row.balanceHours, row.saturationPct, row.isOverloaded)}
                          </td>

                          <td className="py-2 px-1.5 text-center">
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7 text-blue-600 dark:text-blue-400 hover:bg-blue-500/15"
                                  disabled={isSaving || isPropagating}
                                  onClick={() => {
                                    setIncludeOvertimeOnPropagate(false);
                                    setPropagateScopeDept(row.dept);
                                  }}
                                  aria-label={`Propaga solo ${row.dept} fino a fine anno`}
                                >
                                  <ChevronsRight className="h-4 w-4" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent side="left" className="text-xs">
                                Propaga solo <strong>{row.dept}</strong> dalla Sett. {week} alla Sett. {lastWeekOfYear}/{year}
                              </TooltipContent>
                            </Tooltip>
                          </td>
                        </tr>
                      );
                    })}

                    {/* RIGA FINALE IN EVIDENZA: AGGREGATO AZIENDALE (TOTALE) */}
                    <tr className="bg-slate-900 text-white font-bold border-t-2 border-slate-700">
                      <td className="py-3 px-3">
                        <div className="text-xs font-black uppercase tracking-wider text-white">
                          Aggregato Aziendale
                        </div>
                        <div className="text-[10px] font-normal text-slate-400">
                          Totale (CP + CG + BF)
                        </div>
                      </td>
                      {CAPACITY_DAY_KEYS.map((day) => (
                        <td key={day} className="py-3 px-1 text-center font-mono text-xs text-slate-100">
                          {weekTemporalInfo.closedDays[day] ? 0 : preview.aggregate.config[day]}
                        </td>
                      ))}
                      <td className="py-3 px-1 text-center font-mono text-xs text-slate-100">
                        {preview.aggregate.config.overtime > 0
                          ? `+${preview.aggregate.config.overtime.toFixed(1)}`
                          : '0'}
                      </td>
                      <td className="py-3 px-2 text-right font-mono text-xs">
                        <div>{preview.aggregate.dispHours.toFixed(1)}h</div>
                        {weekTemporalInfo.weekState !== 'future' && (
                          <div className="text-[10px] font-normal text-slate-400 leading-tight">
                            tot {formatCompactHours(preview.aggregate.fullWeekHours)}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-2 text-right font-mono text-xs">
                        {preview.aggregate.openLoadHours.toFixed(1)}h
                      </td>
                      <td className="py-3 px-2 text-right">
                        <span
                          className={cn(
                            'font-mono text-xs font-black',
                            preview.aggregate.isOverloaded
                              ? 'text-red-400'
                              : (preview.aggregate.saturationPct ?? 0) > 85
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                          )}
                        >
                          {preview.aggregate.saturationPct !== null
                            ? `${preview.aggregate.saturationPct}%`
                            : '>100%'}
                        </span>
                      </td>
                      <td className="py-3 px-2 text-right font-mono text-xs">
                        <span
                          className={cn(
                            'font-black',
                            preview.aggregate.balanceHours < 0 ? 'text-red-400' : 'text-emerald-400'
                          )}
                        >
                          {preview.aggregate.balanceHours >= 0
                            ? `+${preview.aggregate.balanceHours.toFixed(1)}h`
                            : `${preview.aggregate.balanceHours.toFixed(1)}h`}
                        </span>
                      </td>
                      <td className="py-3 px-1.5 text-center text-[10px] text-slate-400">—</td>
                    </tr>

                    {/* SEPARATORE LOGISTICA & FINITURA MAG */}
                    <tr className="bg-purple-500/10 border-t-2 border-purple-500/30">
                      <td colSpan={12} className="py-1.5 px-3 text-[10px] font-bold uppercase tracking-wider text-purple-700 dark:text-purple-300">
                        Reparto Separato — Logistica &amp; Finitura (non incluso nell&apos;Aggregato CP+CG+BF)
                      </td>
                    </tr>

                    {/* RIGA DEDICATA MAG */}
                    {magPreview && (
                      <tr
                        className={cn(
                          'transition-colors hover:bg-purple-500/10 bg-purple-500/5',
                          highlightedDept === 'MAG' && 'bg-purple-500/15 ring-1 ring-inset ring-purple-500/50'
                        )}
                      >
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-2">
                            <Badge
                              variant={highlightedDept === 'MAG' ? 'default' : 'outline'}
                              className={cn(
                                'font-mono font-bold text-xs px-1.5 py-0',
                                highlightedDept === 'MAG'
                                  ? 'bg-purple-600 text-white border-purple-600'
                                  : 'border-purple-500/40 text-purple-700 dark:text-purple-300 bg-purple-500/10'
                              )}
                            >
                              MAG
                            </Badge>
                            <span className="text-[11px] text-muted-foreground truncate max-w-[140px]" title="Magazzino (Logistica & Finitura)">
                              Magazzino (Logistica &amp; Finitura)
                            </span>
                          </div>
                        </td>

                        {CAPACITY_DAY_KEYS.map((day) => {
                          const isPast = weekTemporalInfo.pastDays[day];
                          const isToday = weekTemporalInfo.todayDayKey === day;
                          const holidayReason = weekTemporalInfo.holidayReasons[day];
                          const isClosed = Boolean(holidayReason);
                          return (
                            <td
                              key={`MAG-${day}`}
                              className={cn(
                                'py-2 px-1 text-center',
                                isClosed && 'bg-amber-500/10',
                                !isClosed && isToday && 'bg-blue-500/5'
                              )}
                            >
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step={1}
                                disabled={isClosed}
                                readOnly={isClosed}
                                title={
                                  holidayReason
                                    ? `${holidayReason.label}: giorno non lavorativo (forzato a 0)`
                                    : undefined
                                }
                                aria-label={`MAG ${DAY_COLUMN_LABELS[day]}`}
                                value={isClosed ? 0 : magPreview.config[day]}
                                onFocus={(e) => e.currentTarget.select()}
                                onChange={(e) => handleCellChange('MAG', day, e.target.value)}
                                className={cn(
                                  'w-12 h-8 text-center font-mono font-bold text-xs rounded border bg-background focus:outline-none focus:ring-2 focus:ring-purple-500/70 transition-shadow [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none',
                                  isClosed &&
                                    'opacity-70 bg-amber-500/15 border-amber-500/40 text-amber-800 dark:text-amber-300 cursor-not-allowed',
                                  !isClosed && isPast && 'opacity-55 bg-muted/40'
                                )}
                              />
                            </td>
                          );
                        })}

                        <td className="py-2 px-1 text-center">
                          <input
                            type="number"
                            min={0}
                            max={200}
                            step={0.5}
                            aria-label="MAG Straordinario ore"
                            value={magPreview.config.overtime}
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) => handleCellChange('MAG', 'overtime', e.target.value)}
                            className="w-14 h-8 text-center font-mono font-bold text-xs rounded border bg-background focus:outline-none focus:ring-2 focus:ring-purple-500/70 transition-shadow [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                        </td>

                        <td className="py-2 px-2 text-right font-mono">
                          <div className="font-bold text-foreground">{magPreview.dispHours.toFixed(1)}h</div>
                          {weekTemporalInfo.weekState !== 'future' && (
                            <div className="text-[10px] text-muted-foreground leading-tight">
                              tot {formatCompactHours(magPreview.fullWeekHours)}
                            </div>
                          )}
                        </td>

                        <td className="py-2 px-2 text-right font-mono font-semibold text-foreground">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="cursor-help underline decoration-dotted decoration-muted-foreground/60">
                                {magPreview.openLoadHours.toFixed(1)}h
                              </span>
                            </TooltipTrigger>
                            <TooltipContent side="left" className="text-xs font-mono">
                              Prep: {(magLoadBreakdown?.prepHours ?? 0).toFixed(1)}h + Finitura: {(magLoadBreakdown?.finishingHours ?? 0).toFixed(1)}h
                            </TooltipContent>
                          </Tooltip>
                        </td>

                        <td className="py-2 px-2 text-right">
                          {renderSaturationCell(magPreview.saturationPct, magPreview.isOverloaded)}
                        </td>

                        <td className="py-2 px-2 text-right">
                          {renderBalanceBadge(magPreview.balanceHours, magPreview.saturationPct, magPreview.isOverloaded)}
                        </td>

                        <td className="py-2 px-1.5 text-center">
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-purple-600 dark:text-purple-400 hover:bg-purple-500/15"
                                disabled={isSaving || isPropagating}
                                onClick={() => {
                                  setIncludeOvertimeOnPropagate(false);
                                  setPropagateScopeDept('MAG');
                                }}
                                aria-label="Propaga solo MAG fino a fine anno"
                              >
                                <ChevronsRight className="h-4 w-4" />
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent side="left" className="text-xs">
                              Propaga solo <strong>MAG</strong> dalla Sett. {week} alla Sett. {lastWeekOfYear}/{year}
                            </TooltipContent>
                          </Tooltip>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </TooltipProvider>

            <div className="text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2 px-1">
              <span>
                Suggerimento: clicca su una cella e usa <kbd className="px-1 py-0.5 border rounded bg-muted font-mono text-[10px]">Tab</kbd> per muoverti velocemente. Ogni addetto = <strong>{HOURS_PER_WORKER_DAY}h/gg</strong>.
              </span>
              <span>
                Anno {year}: <strong>{lastWeekOfYear} settimane ISO</strong> ({remainingWeeks.length} rimanenti da Sett. {week}).
              </span>
            </div>
          </div>

          {/* FOOTER AZIONI */}
          <div className="p-4 border-t bg-muted/20 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={isSaving || isPropagating}
              >
                Chiudi
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsClosuresDialogOpen(true)}
                disabled={isSaving || isPropagating}
                className="gap-1.5 border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20"
              >
                <CalendarOff className="h-4 w-4" />
                <span>Festività &amp; Chiusure</span>
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0 font-mono">
                  {companyClosures.length}
                </Badge>
              </Button>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="gap-1.5 border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-500/20"
                disabled={isSaving || isPropagating || remainingWeeks.length === 0}
                onClick={() => {
                  setIncludeOvertimeOnPropagate(false);
                  setPropagateScopeDept('ALL');
                }}
              >
                <ChevronsRight className="h-4 w-4" />
                <span>
                  Copia fino a fine anno (Sett. {week} → {lastWeekOfYear})
                </span>
              </Button>

              <Button
                type="button"
                onClick={handleSaveWeek}
                disabled={isSaving || isPropagating}
                className="gap-1.5"
              >
                {isSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                <span>Salva Settimana {week}</span>
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      {/* DIALOG DI CONFERMA PROPAGAZIONE A FINE ANNO */}
      <Dialog
        open={propagateScopeDept !== null}
        onOpenChange={(open) => {
          if (!open && !isPropagating) setPropagateScopeDept(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ChevronsRight className="h-5 w-5 text-blue-600" />
              Propaga Capacità fino a Fine Anno
            </DialogTitle>
            <DialogDescription>
              Conferma la copia della dotazione addetti sulle settimane rimanenti dell&apos;anno {year}.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2 text-sm">
            <div className="rounded-lg border bg-muted/30 p-3 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Ambito reparti:</span>
                <span className="font-bold">
                  {propagateScopeDept === 'ALL'
                    ? `Tutti i reparti (${allTrackedDeptCodes.join(', ')})`
                    : `Solo reparto ${propagateScopeDept}`}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Intervallo settimane:</span>
                <span className="font-mono font-bold">
                  Sett. {week} → Sett. {lastWeekOfYear} / {year} ({remainingWeeks.length} sett.)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Settimane passate:</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  Preservate intatte
                </span>
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-lg border p-3">
              <Checkbox
                id="propagate-include-overtime"
                checked={includeOvertimeOnPropagate}
                onCheckedChange={(v) => setIncludeOvertimeOnPropagate(v === true)}
                className="mt-0.5"
              />
              <div className="space-y-0.5">
                <Label htmlFor="propagate-include-overtime" className="text-xs font-semibold cursor-pointer">
                  Includi anche ore straordinario
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Se disattivo (consigliato), le ore straordinario restano solo sulla Sett. {week} e vengono azzerate dalla Sett. {Math.min(week + 1, lastWeekOfYear)} alla {lastWeekOfYear}.
                </p>
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setPropagateScopeDept(null)}
              disabled={isPropagating}
            >
              Annulla
            </Button>
            <Button
              type="button"
              onClick={handleConfirmPropagate}
              disabled={isPropagating}
              className="gap-1.5"
            >
              {isPropagating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ChevronsRight className="h-4 w-4" />
              )}
              <span>Conferma Propagazione</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <CompanyClosuresDialog
        isOpen={isClosuresDialogOpen}
        onClose={() => setIsClosuresDialogOpen(false)}
        closures={companyClosures}
        defaultYear={year}
        onClosuresSaved={(savedClosures, updatedBuckets) => {
          onCompanyClosuresUpdated?.(savedClosures, updatedBuckets);
          if (updatedBuckets && Object.keys(updatedBuckets).length > 0) {
            onCapacitiesUpdated(updatedBuckets);
          }
          setIsDirty(false);
        }}
      />
    </>
  );
}

export default WeeklyCapacityDrawer;

