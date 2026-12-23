"use client";

import React from 'react';
import { PackageCheck, PackageOpen, CheckCircle2, Clock, Sparkles, Truck, Layers, Users, AlertTriangle, Settings2, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type {
  MagDashboardSummary,
  MagFilterOption,
  MagSubView,
} from '@/lib/mag-projection-utils';

export interface MagWeeklyCapacitySummary {
  showAllWeeks: boolean;
  availableHours: number | null;
  fullWeekHours?: number | null;
  prepHours: number;
  finishingHours: number;
  totalLoadHours: number;
  saturationPct: number | null;
  balanceHours: number | null;
  isOverloaded: boolean;
  isCapacityUnconfigured?: boolean;
}

interface MagProgrammingHeaderProps {
  subView: MagSubView;
  onChangeSubView: (next: MagSubView) => void;
  filter: MagFilterOption;
  onChangeFilter: (next: MagFilterOption) => void;
  summary: MagDashboardSummary;
  visibleCount: number;
  selectedWeekLabel: string;
  isWeeklyView?: boolean;
  weeklyCapacity?: MagWeeklyCapacitySummary;
  onOpenMagCapacityDrawer?: () => void;
  hasActiveFilters?: boolean;
  onResetFilters?: () => void;
}

export function MagProgrammingHeader({
  subView,
  onChangeSubView,
  filter,
  onChangeFilter,
  summary,
  visibleCount,
  selectedWeekLabel,
  isWeeklyView = false,
  weeklyCapacity,
  onOpenMagCapacityDrawer,
  hasActiveFilters = false,
  onResetFilters,
}: MagProgrammingHeaderProps) {
  return (
    <div className="bg-card border rounded-md px-3 py-2.5 shadow-2xs flex flex-col gap-2.5">
      {/* Riga 1: Switch 2 Sotto-Viste (Preparazione vs Finitura & Imballo) + Filtro Rapido MAG */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 flex-wrap">
              <button
            type="button"
            onClick={() => {
              onChangeSubView('PREP');
              if (filter === 'READY') onChangeFilter('TODO');
            }}
            title={`Preparazione MAG: ${summary.prepTabCount} attività nella vista corrente (una commessa può avere attività sia in Preparazione sia in Finitura nella stessa settimana)`}
            className={cn(
              "inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-bold border transition-all cursor-pointer",
              subView === 'PREP'
                ? "bg-purple-600 text-white border-purple-600 shadow-xs"
                : "bg-muted/40 text-muted-foreground border-border hover:bg-muted hover:text-foreground"
            )}
          >
            <PackageOpen className="h-3.5 w-3.5 shrink-0" />
            <span>Preparazione (Inizio)</span>
            <span
              className={cn(
                "text-[10px] px-1.5 py-0 rounded-full font-mono font-bold",
                subView === 'PREP'
                  ? "bg-white/20 text-white"
                  : "bg-muted-foreground/20 text-foreground"
              )}
            >
              {summary.prepTabCount} att.
            </span>
          </button>

          <button
            type="button"
            onClick={() => onChangeSubView('FINISHING')}
            title={`Finitura & Imballo MAG: ${summary.finishingTabCount} attività nella vista corrente (una commessa può avere attività sia in Preparazione sia in Finitura nella stessa settimana)`}
            className={cn(
              "inline-flex items-center gap-2 px-3 py-1.5 rounded-md text-xs font-bold border transition-all cursor-pointer",
              subView === 'FINISHING'
                ? "bg-emerald-600 text-white border-emerald-600 shadow-xs"
                : "bg-muted/40 text-muted-foreground border-border hover:bg-muted hover:text-foreground"
            )}
          >
            <PackageCheck className="h-3.5 w-3.5 shrink-0" />
            <span>Finitura &amp; Imballo (Fine)</span>
            <span
              className={cn(
                "text-[10px] px-1.5 py-0 rounded-full font-mono font-bold",
                subView === 'FINISHING'
                  ? "bg-white/20 text-white"
                  : "bg-muted-foreground/20 text-foreground"
              )}
            >
              {summary.finishingTabCount} att.
            </span>
            {summary.readyForFinishingCount > 0 && (
              <span
                className={cn(
                  "inline-flex items-center gap-1 text-[10px] px-1.5 py-0 rounded-full font-bold border",
                  subView === 'FINISHING'
                    ? "bg-emerald-950/60 text-emerald-100 border-emerald-300/40"
                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40"
                )}
                title={`${summary.readyForFinishingCount} commesse con produzione conclusa pronte per Finitura & Imballo (distinto dallo Stato MRP)`}
              >
                <Sparkles className="h-2.5 w-2.5" />
                {summary.readyForFinishingCount} Pronte
              </span>
            )}
          </button>
        </div>

        {/* Filtro rapido stato MAG */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[10px] uppercase tracking-wider font-semibold text-muted-foreground mr-1">
            Filtro MAG:
          </span>
          <button
            type="button"
            onClick={() => onChangeFilter('ALL')}
            className={cn(
              "px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer",
              filter === 'ALL'
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-background text-muted-foreground border-border hover:bg-muted hover:text-foreground"
            )}
          >
            Tutte
          </button>
          <button
            type="button"
            onClick={() => onChangeFilter('TODO')}
            className={cn(
              "px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer",
              filter === 'TODO'
                ? "bg-amber-600 text-white border-amber-600"
                : "bg-background text-muted-foreground border-border hover:bg-muted hover:text-foreground"
            )}
            title="Mostra solo le commesse con lavoro MAG ancora aperto"
          >
            Solo Da Fare
          </button>
          <button
            type="button"
            onClick={() => {
              if (subView !== 'FINISHING') onChangeSubView('FINISHING');
              onChangeFilter('READY');
            }}
            className={cn(
              "inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer",
              subView === 'FINISHING' && filter === 'READY'
                ? "bg-emerald-600 text-white border-emerald-600"
                : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20"
            )}
            title="Solo commesse con produzione conclusa pronte per finitura/imballo — distinto dallo Stato MRP"
          >
            <CheckCircle2 className="h-3 w-3" />
            <span>Pronte Finitura ({summary.readyForFinishingCount})</span>
          </button>
        </div>
      </div>

      {/* Riga 2: Barra KPI Conteggi + Ore Granulari Area MAG */}
      <div className="border-t border-border/60 pt-2 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
        <div className="flex items-center gap-3 text-[11px] text-muted-foreground flex-wrap">
          <div className="flex items-center gap-2">
            <Layers className="h-3.5 w-3.5 text-purple-500 shrink-0" />
            {subView === 'PREP' ? (
              <span>
                Vista <strong className="text-foreground">Preparazione MAG</strong> ({selectedWeekLabel}) · Secchiello su{' '}
                <strong className="text-foreground">Data Fine Prep.</strong> ·{' '}
                <strong className="text-foreground">{visibleCount}</strong> visibili
              </span>
            ) : (
              <span>
                Vista <strong className="text-foreground">Finitura &amp; Imballo</strong> ({selectedWeekLabel}) · Secchiello su{' '}
                <strong className="text-foreground">Data Consegna</strong> ·{' '}
                <strong className="text-foreground">{visibleCount}</strong> visibili
              </span>
            )}
          </div>

          {/* KPI Ore Aperte della sotto-vista MAG attiva */}
          <div
            className="inline-flex items-center gap-2 rounded border border-border/80 bg-muted/30 px-2.5 py-0.5 font-mono flex-wrap"
            title={
              subView === 'PREP'
                ? 'Formula: somma delle ore delle fasi Preparazione ancora aperte sulle commesse nel perimetro corrente (risente di ricerca e filtro Stato Commessa).'
                : 'Formula: somma delle ore delle fasi Finitura & Imballo ancora aperte sulle commesse nel perimetro corrente (risente di ricerca e filtro Stato Commessa).'
            }
          >
            <Clock className="h-3 w-3 text-purple-500 shrink-0" />
            <span className="text-[10px] font-sans font-semibold uppercase tracking-wide text-muted-foreground">
              {subView === 'PREP' ? 'Ore Prep. Aperte:' : 'Ore Finitura/Imballo Aperte:'}
            </span>
            <strong className="text-xs text-foreground">
              {(subView === 'PREP' ? summary.prepOpenHours : summary.finishingOpenHours).toFixed(1)} h
            </strong>
            {hasActiveFilters && (
              <span className="inline-flex items-center gap-1 font-sans">
                <span
                  className="text-[10px] font-semibold px-1.5 py-0 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30"
                  title="I filtri attivi (ricerca, Stato Commessa o Solo Live) stanno riducendo questo totale rispetto al Carico MAG totale della settimana."
                >
                  (filtrate)
                </span>
                {onResetFilters && (
                  <button
                    type="button"
                    onClick={onResetFilters}
                    className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-primary hover:underline cursor-pointer"
                    title="Azzera ricerca, Stato Commessa e Solo Live per riconciliare al 100% Ore Aperte e Carico MAG Settimana"
                  >
                    <RotateCcw className="h-2.5 w-2.5" />
                    Reset filtri
                  </button>
                )}
              </span>
            )}
            {(subView === 'PREP' ? summary.prepMissingCount : summary.finishingMissingCount) > 0 && (
              <span
                className="inline-flex items-center gap-1 text-[10px] font-sans font-bold px-1.5 py-0 rounded bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/30"
                title="Commesse aperte prive di tempo storico/manuale sulle fasi MAG"
              >
                <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                {subView === 'PREP' ? summary.prepMissingCount : summary.finishingMissingCount} senza tempo
              </span>
            )}
          </div>
        </div>

        {/* KPI Box Conteggi */}
        {subView === 'PREP' ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
            <div className="rounded border bg-slate-500/10 border-slate-500/25 px-2.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Da Preparare
              </span>
              <span className="font-mono font-black text-sm text-foreground">
                {summary.prepCounts.DA_PREPARARE}
              </span>
            </div>
            <div className="rounded border bg-blue-500/10 border-blue-500/30 px-2.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300">
                In Corso
              </span>
              <span className="font-mono font-black text-sm text-blue-700 dark:text-blue-300">
                {summary.prepCounts.IN_PREPARAZIONE}
              </span>
            </div>
            <div className="rounded border bg-amber-500/10 border-amber-500/30 px-2.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                Prep. Parziale (Indip.)
              </span>
              <span className="font-mono font-black text-sm text-amber-700 dark:text-amber-300">
                {summary.prepCounts.PREP_PARZIALE_INDIP}
              </span>
            </div>
            <div className="rounded border bg-emerald-500/10 border-emerald-500/30 px-2.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                Passate a Prod.
              </span>
              <span className="font-mono font-black text-sm text-emerald-700 dark:text-emerald-300">
                {summary.prepCounts.PREPARATA}
              </span>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
            <div className="rounded border bg-emerald-500/15 border-emerald-500/40 px-2.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3" />
                Pronte Finitura
              </span>
              <span className="font-mono font-black text-sm text-emerald-700 dark:text-emerald-300">
                {summary.finishingCounts.PRONTA_FINITURA}
              </span>
            </div>
            <div className="rounded border bg-blue-500/10 border-blue-500/30 px-2.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300">
                In Finitura
              </span>
              <span className="font-mono font-black text-sm text-blue-700 dark:text-blue-300">
                {summary.finishingCounts.IN_FINITURA}
              </span>
            </div>
            <div className="rounded border bg-amber-500/10 border-amber-500/30 px-2.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300 flex items-center gap-1">
                <Clock className="h-3 w-3" />
                In Attesa Prod.
              </span>
              <span className="font-mono font-black text-sm text-amber-700 dark:text-amber-300">
                {summary.finishingCounts.IN_ATTESA_PROD}
              </span>
            </div>
            <div className="rounded border bg-purple-500/10 border-purple-500/30 px-2.5 py-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-purple-700 dark:text-purple-300 flex items-center gap-1">
                <Truck className="h-3 w-3" />
                Completate / Spedite
              </span>
              <span className="font-mono font-black text-sm text-purple-700 dark:text-purple-300">
                {summary.finishingCounts.COMPLETATA_SPEDITA}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Riga 3 (Vista Settimana): Barra Compatta Capacità Settimanale MAG + Pulsante Capacità MAG */}
      {isWeeklyView && weeklyCapacity && (
        <div className="border-t border-border/60 pt-2 flex flex-col md:flex-row md:items-center justify-between gap-2.5 text-xs">
          <div className="flex items-center gap-3 flex-wrap">
            {onOpenMagCapacityDrawer && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenMagCapacityDrawer}
                className="h-7 px-2.5 text-xs font-bold gap-1.5 border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300 hover:bg-purple-500/20 cursor-pointer shrink-0"
              >
                <Users className="h-3.5 w-3.5" />
                <span>Capacità MAG</span>
              </Button>
            )}

            <div className="flex items-center gap-3 font-mono flex-wrap">
              <div
                title="Formula: somma delle ore aperte MAG (Preparazione su Data Fine Prep. + Finitura su Data Consegna) di TUTTE le commesse della settimana, indipendente da ricerca e filtro Stato Commessa."
              >
                <span className="text-[10px] font-sans font-semibold uppercase text-muted-foreground mr-1">
                  Carico MAG (Prep + Fin):
                </span>
                <strong className="text-foreground">
                  {weeklyCapacity.totalLoadHours.toFixed(1)} h
                </strong>
                <span className="text-[10px] text-muted-foreground ml-1">
                  (Prep {weeklyCapacity.prepHours.toFixed(1)}h · Fin {weeklyCapacity.finishingHours.toFixed(1)}h)
                </span>
              </div>

              {!weeklyCapacity.showAllWeeks && weeklyCapacity.isCapacityUnconfigured ? (
                <div className="border-l pl-3">
                  <button
                    type="button"
                    onClick={onOpenMagCapacityDrawer}
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded border border-slate-500/35 bg-slate-500/10 text-muted-foreground hover:bg-slate-500/20 hover:text-foreground font-sans text-[11px] font-semibold transition-colors cursor-pointer"
                    title="Nessun addetto o calendario configurato per MAG in questa settimana (0.0 h settimanali). Clicca per configurare Capacità MAG."
                  >
                    <Settings2 className="h-3 w-3 shrink-0" />
                    <span>Capacità non configurata</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="border-l pl-3">
                    <span className="text-[10px] font-sans font-semibold uppercase text-muted-foreground mr-1">
                      Disp. MAG:
                    </span>
                    <strong className="text-foreground">
                      {!weeklyCapacity.showAllWeeks && weeklyCapacity.availableHours !== null
                        ? `${weeklyCapacity.availableHours.toFixed(1)} h`
                        : '—'}
                    </strong>
                  </div>

                  <div className="border-l pl-3">
                    <span className="text-[10px] font-sans font-semibold uppercase text-muted-foreground mr-1">
                      Sat. %:
                    </span>
                    <strong
                      className={cn(
                        weeklyCapacity.showAllWeeks || weeklyCapacity.availableHours === null
                          ? 'text-muted-foreground'
                          : weeklyCapacity.isOverloaded
                            ? 'text-red-500'
                            : (weeklyCapacity.saturationPct ?? 0) > 85
                              ? 'text-amber-500'
                              : 'text-emerald-500'
                      )}
                    >
                      {weeklyCapacity.showAllWeeks || weeklyCapacity.availableHours === null
                        ? '—'
                        : weeklyCapacity.saturationPct !== null
                          ? `${weeklyCapacity.saturationPct}%`
                          : '>100%'}
                    </strong>
                  </div>

                  <div className="border-l pl-3">
                    <span className="text-[10px] font-sans font-semibold uppercase text-muted-foreground mr-1">
                      Bilancio MAG:
                    </span>
                    {weeklyCapacity.showAllWeeks || weeklyCapacity.balanceHours === null ? (
                      <strong className="text-muted-foreground">—</strong>
                    ) : (
                      <strong
                        className={cn(
                          weeklyCapacity.isOverloaded || weeklyCapacity.balanceHours < 0
                            ? 'text-red-500'
                            : (weeklyCapacity.saturationPct ?? 0) > 85
                              ? 'text-amber-500'
                              : 'text-emerald-500'
                        )}
                      >
                        {weeklyCapacity.balanceHours >= 0
                          ? `+${weeklyCapacity.balanceHours.toFixed(1)} h`
                          : `${weeklyCapacity.balanceHours.toFixed(1)} h`}
                      </strong>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

