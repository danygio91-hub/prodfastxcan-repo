'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { it } from 'date-fns/locale';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ArrowLeft,
  BarChart3,
  Calendar,
  CheckCircle2,
  Circle,
  Clock,
  Copy,
  Hourglass,
  Loader2,
  Package,
  Pencil,
  Plus,
  RefreshCcw,
  Save,
  ShieldAlert,
  ThumbsDown,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '@/components/auth/AuthProvider';
import { useMasterData } from '@/contexts/MasterDataProvider';
import { useToast } from '@/hooks/use-toast';
import type { JobOrder, JobPhase, Operator, WorkPeriod } from '@/types';
import {
  getJobDetailReport,
  updateWorkPeriodsForPhase,
} from '@/app/admin/reports/actions';
import { getJobDisplayStatus } from '@/lib/job-status';
import { cn, parseRobustDate } from '@/lib/utils';
import {
  isoToLocalDateTimeInput,
  localDateTimeInputToIso,
} from '@/lib/operator-fleet-utils';
import {
  computePhaseQuickSummary,
  formatDurationHmsSafe,
} from '@/lib/job-quick-detail-utils';

export interface JobTimeReportDialogProps {
  open: boolean;
  onClose: () => void;
  job: JobOrder | null;
  operators?: Operator[];
  showBackToQuickDetail?: boolean;
  onPhasesUpdated?: (
    jobId: string,
    updatedPhases: JobPhase[],
    serverUpdatedAt?: string
  ) => void;
}

interface EditablePeriodRow {
  operatorId: string;
  startLocal: string;
  endLocal: string;
  isOpen: boolean;
  reason?: string;
}

type JobDetailReportResult = Awaited<ReturnType<typeof getJobDetailReport>>;

function getPhaseIcon(status: JobPhase['status'], qualityResult?: JobPhase['qualityResult']) {
  if (status === 'completed') {
    if (qualityResult === 'failed') return <ThumbsDown className="h-4 w-4 text-destructive" />;
    return <CheckCircle2 className="h-4 w-4 text-emerald-500" />;
  }
  switch (status) {
    case 'in-progress':
      return <Hourglass className="h-4 w-4 text-emerald-500 animate-spin" />;
    case 'paused':
      return <Hourglass className="h-4 w-4 text-amber-500" />;
    default:
      return <Circle className="h-4 w-4 text-muted-foreground" />;
  }
}

function getPhaseStatusLabel(status?: JobPhase['status']): string {
  switch (status) {
    case 'in-progress':
      return 'In Corso';
    case 'paused':
      return 'In Pausa';
    case 'completed':
      return 'Completata';
    case 'skipped':
      return 'Saltata';
    default:
      return 'In Attesa';
  }
}

function toDatetimeLocalInput(raw: unknown): string {
  const d = parseRobustDate(raw);
  if (!d) return '';
  return isoToLocalDateTimeInput(d);
}

export function JobTimeReportDialog({
  open,
  onClose,
  job,
  operators: operatorsProp,
  showBackToQuickDetail = true,
  onPhasesUpdated,
}: JobTimeReportDialogProps) {
  const { user, operator } = useAuth();
  const { toast } = useToast();
  const masterData = useMasterData();
  const { ensureOperatorsLoaded } = masterData;

  useEffect(() => {
    if (!open) return;
    if (!operatorsProp || operatorsProp.length === 0) {
      void ensureOperatorsLoaded();
    }
  }, [open, operatorsProp, ensureOperatorsLoaded]);

  const operatorsList = useMemo(
    () => (operatorsProp && operatorsProp.length > 0 ? operatorsProp : masterData.operators || []),
    [operatorsProp, masterData.operators]
  );

  const activeSelectableOperators = useMemo(() => {
    return [...operatorsList]
      .filter((op) => op && op.id && !op.isArchived)
      .sort((a, b) => (a.nome || a.id).localeCompare(b.nome || b.id, 'it'));
  }, [operatorsList]);

  const operatorsMap = useMemo(() => {
    const map = new Map<string, string>();
    operatorsList.forEach((op) => {
      if (op.id) map.set(op.id, op.nome || op.id);
      if (op.uid) map.set(op.uid, op.nome || op.id);
    });
    return map;
  }, [operatorsList]);

  const [report, setReport] = useState<JobDetailReportResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  // Stato editor inline dei workPeriods per singola fase (evita doppi Radix Dialog sovrapposti)
  const [editingPhase, setEditingPhase] = useState<JobPhase | null>(null);
  const [editablePeriods, setEditablePeriods] = useState<EditablePeriodRow[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  const isSupervisorOrAdmin = operator?.role === 'admin' || operator?.role === 'supervisor';

  const loadReport = useCallback(async (targetJobId: string) => {
    setIsLoading(true);
    try {
      const data = await getJobDetailReport(targetJobId);
      setReport(data);
    } catch (err) {
      console.error('[JobTimeReportDialog] Errore caricamento report:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !job?.id) {
      setEditingPhase(null);
      setEditablePeriods([]);
      setReport(null);
      return;
    }
    setEditingPhase(null);
    setEditablePeriods([]);
    void loadReport(job.id);
  }, [open, job?.id, loadReport]);

  const effectiveJob: JobOrder | null = (report as JobOrder | null) || job;

  const sortedPhases = useMemo(() => {
    const list = (effectiveJob?.phases || []) as Array<
      JobPhase & { timeElapsed?: string; operators?: string }
    >;
    return [...list].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  }, [effectiveJob?.phases]);

  // Calcolo fallback sicuro (zero NaN) se il server report sta ancora caricando
  const computedFallbackTotals = useMemo(() => {
    let totalMs = 0;
    const perPhaseHms = new Map<string, string>();
    const perPhaseOps = new Map<string, string>();

    sortedPhases.forEach((p) => {
      const summary = computePhaseQuickSummary(p, Date.now());
      perPhaseHms.set(p.id, formatDurationHmsSafe(summary.closedMs));
      if (p.tracksTime !== false) {
        totalMs += summary.closedMs;
      }
      const names = summary.operatorIds.map((id) => {
        const fromReport = report?.operatorsMap?.[id];
        return fromReport || operatorsMap.get(id) || id;
      });
      perPhaseOps.set(p.id, names.join(', '));
    });

    return {
      totalHms: formatDurationHmsSafe(totalMs),
      perPhaseHms,
      perPhaseOps,
    };
  }, [sortedPhases, report?.operatorsMap, operatorsMap]);

  if (!job) return null;

  const displayStatus = getJobDisplayStatus(effectiveJob || job);
  const totalTimeDisplay =
    report?.totalTimeElapsed && !report.totalTimeElapsed.includes('NaN')
      ? report.totalTimeElapsed
      : computedFallbackTotals.totalHms;

  const timeTrackingPhases = sortedPhases.filter((p) => p.tracksTime !== false);
  const isTimeReliable =
    timeTrackingPhases.length > 0 &&
    timeTrackingPhases.every((p) => {
      const t =
        p.timeElapsed && !p.timeElapsed.includes('NaN')
          ? p.timeElapsed
          : computedFallbackTotals.perPhaseHms.get(p.id) || '00:00:00';
      return t !== '00:00:00';
    });

  const formattedDeliveryDate = (() => {
    const raw = effectiveJob?.dataConsegnaFinale || job.dataConsegnaFinale;
    const parsed = raw ? parseRobustDate(raw) : null;
    return parsed ? format(parsed, 'dd MMM yyyy', { locale: it }) : 'N/D';
  })();

  const handleCopyArticle = () => {
    const code = effectiveJob?.details || job.details || '';
    if (!code) return;
    navigator.clipboard.writeText(code);
    toast({ title: 'Copiato!', description: `Codice "${code}" copiato negli appunti.` });
  };

  const handleOpenPhaseEditor = (phase: JobPhase) => {
    setEditingPhase(phase);
    const rows: EditablePeriodRow[] = (phase.workPeriods || []).map((wp) => {
      const isOpen = wp.end === null || wp.end === undefined || wp.end === '';
      return {
        operatorId: wp.operatorId || activeSelectableOperators[0]?.id || '',
        startLocal: toDatetimeLocalInput(wp.start),
        endLocal: isOpen ? '' : toDatetimeLocalInput(wp.end),
        isOpen,
        reason: wp.reason,
      };
    });
    setEditablePeriods(rows);
  };

  const handleAddPeriodRow = () => {
    const now = new Date();
    const thirtyMinAgo = new Date(now.getTime() - 30 * 60 * 1000);
    setEditablePeriods((prev) => [
      ...prev,
      {
        operatorId: activeSelectableOperators[0]?.id || '',
        startLocal: isoToLocalDateTimeInput(thirtyMinAgo),
        endLocal: isoToLocalDateTimeInput(now),
        isOpen: false,
      },
    ]);
  };

  const handleRemovePeriodRow = (idx: number) => {
    setEditablePeriods((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleUpdatePeriodField = (
    idx: number,
    field: 'operatorId' | 'startLocal' | 'endLocal',
    value: string
  ) => {
    setEditablePeriods((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        if (field === 'endLocal') {
          return { ...row, endLocal: value, isOpen: value.trim() === '' };
        }
        return { ...row, [field]: value };
      })
    );
  };

  const handleSavePhasePeriods = async () => {
    if (!editingPhase || !job) return;

    const periodsToSave: WorkPeriod[] = [];
    for (let i = 0; i < editablePeriods.length; i++) {
      const row = editablePeriods[i];
      if (!row.operatorId.trim()) {
        toast({
          variant: 'destructive',
          title: 'Operatore mancante',
          description: `Seleziona un operatore per il turno #${i + 1}.`,
        });
        return;
      }
      const startIso = localDateTimeInputToIso(row.startLocal);
      if (!startIso) {
        toast({
          variant: 'destructive',
          title: 'Orario inizio non valido',
          description: `Inserisci una data/ora di inizio valida per il turno #${i + 1}.`,
        });
        return;
      }
      const startDate = new Date(startIso);
      let endDate: Date | null = null;
      if (!row.isOpen && row.endLocal.trim() !== '') {
        const endIso = localDateTimeInputToIso(row.endLocal);
        if (!endIso) {
          toast({
            variant: 'destructive',
            title: 'Orario fine non valido',
            description: `Inserisci una data/ora di fine valida per il turno #${i + 1}.`,
          });
          return;
        }
        endDate = new Date(endIso);
        if (endDate.getTime() < startDate.getTime()) {
          toast({
            variant: 'destructive',
            title: 'Intervallo non valido',
            description: `Nel turno #${i + 1} l'orario di fine precede l'inizio.`,
          });
          return;
        }
      }

      periodsToSave.push({
        operatorId: row.operatorId,
        start: startDate,
        end: endDate,
        ...(row.reason ? { reason: row.reason } : {}),
      });
    }

    setIsSaving(true);
    try {
      const targetId = effectiveJob?.id || job.id;
      const res = await updateWorkPeriodsForPhase(
        targetId,
        editingPhase.id,
        periodsToSave,
        user?.uid || operator?.uid || ''
      );

      toast({
        title: res.success ? 'Tempi aggiornati' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });

      if (res.success) {
        if (res.updatedPhases && onPhasesUpdated) {
          onPhasesUpdated(job.id, res.updatedPhases, res.updatedAt);
        }
        setEditingPhase(null);
        setEditablePeriods([]);
        await loadReport(job.id);
      }
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Errore salvataggio',
        description: err?.message || 'Impossibile salvare i periodi di lavoro.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen && !isSaving) {
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-5xl w-[96vw] max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden">
        {/* TESTATA REPORT TEMPI */}
        <DialogHeader className="px-6 pt-5 pb-4 border-b bg-muted/20 space-y-3 text-left">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <div className="flex flex-wrap items-center gap-2.5">
              {showBackToQuickDetail && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs gap-1.5"
                  disabled={isSaving}
                  onClick={onClose}
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Torna alla Scheda Commessa
                </Button>
              )}
              <DialogTitle className="flex items-center gap-2 text-lg font-bold">
                <BarChart3 className="h-5 w-5 text-primary" />
                Report Tempi:{' '}
                <span className="font-mono font-black">{job.ordinePF || job.id}</span>
              </DialogTitle>
            </div>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 text-xs gap-1.5"
              disabled={isLoading || isSaving}
              onClick={() => void loadReport(job.id)}
            >
              <RefreshCcw className={cn('h-3.5 w-3.5', isLoading && 'animate-spin')} />
              Aggiorna
            </Button>
          </div>

          <DialogDescription className="sr-only">
            Report tempi e modifica periodi di lavoro della commessa {job.ordinePF || job.id}
          </DialogDescription>

          {/* RIEPILOGO COMPATTO COMMESSA */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 pt-1 text-xs">
            <div className="rounded-md border bg-background px-3 py-2 flex items-start gap-2">
              <Package className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="text-[10px] uppercase text-muted-foreground font-semibold">Articolo</div>
                <button
                  type="button"
                  onClick={handleCopyArticle}
                  title="Clicca per copiare il codice articolo"
                  className="font-mono font-bold text-foreground hover:text-primary inline-flex items-center gap-1 truncate max-w-full"
                >
                  <span className="truncate">{effectiveJob?.details || 'N/D'}</span>
                  <Copy className="h-3 w-3 shrink-0 opacity-60" />
                </button>
              </div>
            </div>

            <div className="rounded-md border bg-background px-3 py-2 flex items-start gap-2">
              <User className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-[10px] uppercase text-muted-foreground font-semibold">Cliente</div>
                <div className="font-semibold text-foreground truncate" title={effectiveJob?.cliente || ''}>
                  {effectiveJob?.cliente || 'N/D'}
                </div>
              </div>
            </div>

            <div className="rounded-md border bg-background px-3 py-2 flex items-start gap-2">
              <Calendar className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-[10px] uppercase text-muted-foreground font-semibold">Consegna</div>
                <div className="font-semibold text-foreground">{formattedDeliveryDate}</div>
              </div>
            </div>

            <div className="rounded-md border bg-background px-3 py-2 flex items-start gap-2">
              <div className="min-w-0">
                <div className="text-[10px] uppercase text-muted-foreground font-semibold">Stato Globale</div>
                <div className="mt-0.5">
                  <Badge variant="outline" className="text-[11px] font-semibold">
                    {displayStatus}
                  </Badge>
                </div>
              </div>
            </div>

            <div className="rounded-md border bg-background px-3 py-2 flex items-start gap-2">
              <Clock className="h-4 w-4 text-primary shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="text-[10px] uppercase text-muted-foreground font-semibold">Tempo Totale</div>
                <div
                  className={cn(
                    'font-mono font-bold',
                    isTimeReliable ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'
                  )}
                >
                  {totalTimeDisplay}
                  <span className="text-[10px] font-sans font-normal ml-1">
                    ({isTimeReliable ? 'Affidabile' : 'Parziale'})
                  </span>
                </div>
              </div>
            </div>
          </div>

          {effectiveJob?.isProblemReported && (
            <div className="flex items-center gap-2 text-xs text-destructive font-semibold">
              <ShieldAlert className="h-4 w-4" />
              <span>Problema Segnalato sulla Commessa</span>
            </div>
          )}
        </DialogHeader>

        {/* CONTENUTO PRINCIPALE: EDITOR WORKPERIODS O TABELLA FASI */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {editingPhase ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b">
                <div>
                  <h3 className="text-sm font-bold">
                    Modifica Periodi di Lavoro — <span className="text-primary">{editingPhase.name}</span>
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Modifica, aggiungi o elimina i turni operatore registrati per questa fase.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs gap-1.5"
                    disabled={isSaving}
                    onClick={handleAddPeriodRow}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Aggiungi Turno
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-8 text-xs gap-1"
                    disabled={isSaving}
                    onClick={() => {
                      setEditingPhase(null);
                      setEditablePeriods([]);
                    }}
                  >
                    <X className="h-3.5 w-3.5" />
                    Torna alle Fasi
                  </Button>
                </div>
              </div>

              {editablePeriods.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted-foreground border border-dashed rounded-lg space-y-2">
                  <div>Nessun turno registrato su questa fase.</div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1.5"
                    onClick={handleAddPeriodRow}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Aggiungi Primo Turno
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  {editablePeriods.map((row, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border bg-card p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
                    >
                      <div className="md:col-span-4 space-y-1.5">
                        <Label className="text-[11px] font-semibold">Operatore (Turno #{idx + 1})</Label>
                        <Select
                          value={row.operatorId}
                          onValueChange={(val) => handleUpdatePeriodField(idx, 'operatorId', val)}
                          disabled={isSaving}
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue placeholder="Seleziona operatore" />
                          </SelectTrigger>
                          <SelectContent>
                            {row.operatorId &&
                              !activeSelectableOperators.some((op) => op.id === row.operatorId) && (
                                <SelectItem value={row.operatorId} className="text-xs">
                                  {report?.operatorsMap?.[row.operatorId] ||
                                    operatorsMap.get(row.operatorId) ||
                                    row.operatorId}
                                </SelectItem>
                              )}
                            {activeSelectableOperators.map((op) => (
                              <SelectItem key={op.id} value={op.id} className="text-xs">
                                {op.nome}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="md:col-span-3 space-y-1.5">
                        <Label className="text-[11px] font-semibold">Inizio</Label>
                        <Input
                          type="datetime-local"
                          value={row.startLocal}
                          onChange={(e) => handleUpdatePeriodField(idx, 'startLocal', e.target.value)}
                          className="h-8 text-xs font-mono"
                          disabled={isSaving}
                        />
                      </div>

                      <div className="md:col-span-4 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <Label className="text-[11px] font-semibold">Fine</Label>
                          {row.isOpen && (
                            <Badge
                              variant="outline"
                              className="text-[10px] py-0 px-1.5 text-emerald-600 border-emerald-500/40"
                            >
                              Aperto (lascia vuoto o inserisci fine)
                            </Badge>
                          )}
                        </div>
                        <Input
                          type="datetime-local"
                          value={row.endLocal}
                          onChange={(e) => handleUpdatePeriodField(idx, 'endLocal', e.target.value)}
                          className="h-8 text-xs font-mono"
                          disabled={isSaving}
                        />
                      </div>

                      <div className="md:col-span-1 flex justify-end">
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                          title="Elimina turno"
                          disabled={isSaving}
                          onClick={() => handleRemovePeriodRow(idx)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isSaving}
                  onClick={() => {
                    setEditingPhase(null);
                    setEditablePeriods([]);
                  }}
                >
                  Annulla
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={isSaving}
                  onClick={handleSavePhasePeriods}
                  className="gap-1.5"
                >
                  {isSaving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Salva Modifiche Tempi
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold">Dettaglio Fasi</h3>
                  <p className="text-xs text-muted-foreground">
                    Analisi dei tempi e degli operatori per ogni fase di lavorazione.
                  </p>
                </div>
                {isLoading && (
                  <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Sincronizzazione report...</span>
                  </div>
                )}
              </div>

              <div className="rounded-lg border overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40">
                      <TableHead className="text-xs font-bold">Fase</TableHead>
                      <TableHead className="text-xs font-bold">Stato</TableHead>
                      <TableHead className="text-xs font-bold">Esito</TableHead>
                      <TableHead className="text-xs font-bold">Tempo Impiegato</TableHead>
                      <TableHead className="text-xs font-bold">Operatori</TableHead>
                      {isSupervisorOrAdmin && (
                        <TableHead className="text-xs font-bold text-right">Azioni</TableHead>
                      )}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sortedPhases.length > 0 ? (
                      sortedPhases.map((phase) => {
                        const timeLabel =
                          phase.timeElapsed && !phase.timeElapsed.includes('NaN')
                            ? phase.timeElapsed
                            : computedFallbackTotals.perPhaseHms.get(phase.id) || '00:00:00';
                        const opsLabel =
                          typeof phase.operators === 'string' && phase.operators.length > 0
                            ? phase.operators
                            : computedFallbackTotals.perPhaseOps.get(phase.id) || '—';

                        return (
                          <TableRow key={phase.id}>
                            <TableCell className="text-xs font-semibold">{phase.name}</TableCell>
                            <TableCell className="text-xs">
                              <div className="flex items-center gap-2">
                                {getPhaseIcon(phase.status, phase.qualityResult)}
                                <span>{getPhaseStatusLabel(phase.status)}</span>
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              {phase.qualityResult === 'passed' && (
                                <Badge className="bg-emerald-600 hover:bg-emerald-700 text-[10px]">
                                  Superato
                                </Badge>
                              )}
                              {phase.qualityResult === 'failed' && (
                                <Badge variant="destructive" className="text-[10px]">
                                  Fallito
                                </Badge>
                              )}
                              {!phase.qualityResult && (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </TableCell>
                            <TableCell className="text-xs font-mono font-semibold">
                              {phase.tracksTime !== false ? (
                                timeLabel
                              ) : (
                                <span className="font-sans font-normal text-muted-foreground italic">
                                  Non tracciato
                                </span>
                              )}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{opsLabel}</TableCell>
                            {isSupervisorOrAdmin && (
                              <TableCell className="text-right">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="icon"
                                  className="h-7 w-7"
                                  title={`Modifica / aggiungi / elimina turni per ${phase.name}`}
                                  onClick={() => handleOpenPhaseEditor(phase)}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                  <span className="sr-only">Modifica tempi fase {phase.name}</span>
                                </Button>
                              </TableCell>
                            )}
                          </TableRow>
                        );
                      })
                    ) : (
                      <TableRow>
                        <TableCell
                          colSpan={isSupervisorOrAdmin ? 6 : 5}
                          className="text-center h-24 text-xs text-muted-foreground"
                        >
                          Nessuna fase definita per questa commessa.
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default JobTimeReportDialog;

