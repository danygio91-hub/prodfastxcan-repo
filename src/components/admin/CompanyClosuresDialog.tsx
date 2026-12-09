'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import {
  CalendarOff,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  getItalianNationalHolidays,
  isValidIsoDateString,
  parseLocalIsoDate,
  validateAndNormalizeCompanyClosures,
  type CompanyClosure,
  type CompanyClosureType,
} from '@/lib/company-calendar-utils';
import { saveCompanyCalendarClosures } from '@/app/admin/programmazione/actions';
import type { DayCapacityConfigData } from '@/lib/capacity-utils';

interface CompanyClosuresDialogProps {
  isOpen: boolean;
  onClose: () => void;
  closures: CompanyClosure[];
  onClosuresSaved: (
    saved: CompanyClosure[],
    updatedBuckets?: Record<string, DayCapacityConfigData>
  ) => void;
  defaultYear?: number;
}

const WEEKDAY_SHORT_IT = ['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'];

function formatItalianDateWithDay(isoDate: string): string {
  const d = parseLocalIsoDate(isoDate);
  if (!d) return isoDate;
  const wd = WEEKDAY_SHORT_IT[d.getDay()] ?? '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${wd} ${dd}/${mm}/${yyyy}`;
}

export function CompanyClosuresDialog({
  isOpen,
  onClose,
  closures,
  onClosuresSaved,
  defaultYear,
}: CompanyClosuresDialogProps) {
  const { toast } = useToast();
  const [selectedYear, setSelectedYear] = useState<number>(
    defaultYear ?? new Date().getFullYear()
  );
  const [draftClosures, setDraftClosures] = useState<CompanyClosure[]>([]);

  // Form aggiunta rapida
  const [newLabel, setNewLabel] = useState('');
  const [newStartDate, setNewStartDate] = useState('');
  const [newEndDate, setNewEndDate] = useState('');
  const [newType, setNewType] = useState<CompanyClosureType>('COMPANY_CLOSURE');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setDraftClosures(closures.map((c) => ({ ...c })));
      setSelectedYear(defaultYear ?? new Date().getFullYear());
      setNewLabel('');
      setNewStartDate('');
      setNewEndDate('');
      setNewType('COMPANY_CLOSURE');
    }
  }, [isOpen, closures, defaultYear]);

  const nationalHolidays = useMemo(
    () => getItalianNationalHolidays(selectedYear),
    [selectedYear]
  );

  const handleAddClosure = () => {
    const trimmedLabel = newLabel.trim();
    if (!trimmedLabel) {
      toast({
        variant: 'destructive',
        title: 'Descrizione mancante',
        description: 'Inserisci una descrizione (es. Chiusura Natalizia, Santo Patrono).',
      });
      return;
    }

    const start = newStartDate.trim();
    const end = (newEndDate.trim() || start).trim();

    if (!isValidIsoDateString(start) || !isValidIsoDateString(end)) {
      toast({
        variant: 'destructive',
        title: 'Date non valide',
        description: 'Seleziona almeno la data iniziale (la data finale è opzionale per giorno singolo).',
      });
      return;
    }

    if (end < start) {
      toast({
        variant: 'destructive',
        title: 'Intervallo non valido',
        description: 'La data finale non può precedere la data iniziale.',
      });
      return;
    }

    const nextEntry: CompanyClosure = {
      id: `closure-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label: trimmedLabel,
      startDate: start,
      endDate: end,
      type: newType,
    };

    setDraftClosures((prev) =>
      [...prev, nextEntry].sort((a, b) => a.startDate.localeCompare(b.startDate))
    );
    setNewLabel('');
    setNewStartDate('');
    setNewEndDate('');
    setNewType('COMPANY_CLOSURE');
  };

  const handleRemoveClosure = (id: string) => {
    setDraftClosures((prev) => prev.filter((item) => item.id !== id));
  };

  const handleSaveAll = async () => {
    const validation = validateAndNormalizeCompanyClosures(draftClosures);
    if (!validation.valid) {
      toast({
        variant: 'destructive',
        title: 'Verifica chiusure',
        description: validation.error || 'Dati chiusure non validi.',
      });
      return;
    }

    setIsSaving(true);
    try {
      const res = await saveCompanyCalendarClosures(validation.closures);
      if (!res.success) {
        toast({
          variant: 'destructive',
          title: 'Errore salvataggio calendario',
          description: res.message,
        });
        return;
      }

      const finalClosures = res.closures ?? validation.closures;
      onClosuresSaved(finalClosures, res.updatedBuckets);
      toast({
        title: 'Calendario aziendale salvato',
        description: res.message,
      });
      onClose();
    } catch (error) {
      console.error('Errore salvataggio chiusure aziendali:', error);
      toast({
        variant: 'destructive',
        title: 'Errore di rete',
        description: 'Impossibile salvare le chiusure aziendali su Firestore.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[780px] max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-6 py-4 border-b bg-muted/30">
          <div className="flex items-center gap-2">
            <CalendarOff className="h-5 w-5 text-amber-600 dark:text-amber-400" />
            <DialogTitle className="text-base font-bold">
              Calendario Festività Italiane &amp; Chiusure Aziendali
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs">
            Le festività nazionali italiane sono calcolate automaticamente. Aggiungi qui ponti,
            chiusure estive/natalizie o festività patronali: saranno escluse dalla capacità reale
            nel Report &amp; Simulatore Carichi.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4 grid grid-cols-1 md:grid-cols-12 gap-5">
          {/* COLONNA SINISTRA: FESTIVITÀ NAZIONALI ITALIANE (SOLA LETTURA) */}
          <div className="md:col-span-5 flex flex-col gap-2.5 border rounded-lg p-3 bg-muted/20">
            <div className="flex items-center justify-between border-b pb-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-primary" />
                <span className="text-xs font-bold uppercase tracking-wider text-foreground">
                  Festività Nazionali
                </span>
              </div>
              <div className="flex items-center gap-1 border rounded-md bg-background px-1 py-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedYear((y) => y - 1)}
                  className="p-0.5 hover:bg-muted rounded cursor-pointer"
                  title="Anno precedente"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="text-xs font-mono font-bold px-1.5">{selectedYear}</span>
                <button
                  type="button"
                  onClick={() => setSelectedYear((y) => y + 1)}
                  className="p-0.5 hover:bg-muted rounded cursor-pointer"
                  title="Anno successivo"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="space-y-1.5 max-h-[340px] overflow-y-auto pr-1">
              {nationalHolidays.map((holiday) => {
                const d = parseLocalIsoDate(holiday.date);
                const isWeekend = d ? d.getDay() === 0 || d.getDay() === 6 : false;
                return (
                  <div
                    key={holiday.date}
                    className={cn(
                      'flex items-center justify-between text-xs px-2.5 py-1.5 rounded border bg-background/80',
                      isWeekend ? 'opacity-65 border-dashed' : 'border-border'
                    )}
                  >
                    <div className="min-w-0 pr-2">
                      <div className="font-semibold text-foreground truncate">{holiday.label}</div>
                      <div className="text-[11px] font-mono text-muted-foreground">
                        {formatItalianDateWithDay(holiday.date)}
                      </div>
                    </div>
                    {isWeekend && (
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 shrink-0">
                        Week-end
                      </Badge>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* COLONNA DESTRA: CHIUSURE AZIENDALI & FESTE EXTRA */}
          <div className="md:col-span-7 flex flex-col gap-3">
            {/* FORM AGGIUNTA RAPIDA */}
            <div className="border rounded-lg p-3 bg-card space-y-2.5">
              <div className="text-xs font-bold uppercase tracking-wider text-foreground">
                Aggiungi Chiusura / Festa Aziendale
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="closure-label" className="text-[11px]">
                    Descrizione
                  </Label>
                  <Input
                    id="closure-label"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder="es. Chiusura Natalizia, Santo Patrono, Ponte..."
                    className="h-8 text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="closure-start" className="text-[11px]">
                    Dal (obbligatorio)
                  </Label>
                  <Input
                    id="closure-start"
                    type="date"
                    value={newStartDate}
                    onChange={(e) => setNewStartDate(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="closure-end" className="text-[11px]">
                    Al (opzionale · giorno singolo se vuoto)
                  </Label>
                  <Input
                    id="closure-end"
                    type="date"
                    value={newEndDate}
                    min={newStartDate || undefined}
                    onChange={(e) => setNewEndDate(e.target.value)}
                    className="h-8 text-xs font-mono"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setNewType('COMPANY_CLOSURE')}
                    className={cn(
                      'px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer',
                      newType === 'COMPANY_CLOSURE'
                        ? 'bg-amber-500/15 border-amber-500/60 text-amber-800 dark:text-amber-300'
                        : 'bg-background border-border text-muted-foreground hover:text-foreground'
                    )}
                  >
                    Chiusura Aziendale
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewType('EXTRA_HOLIDAY')}
                    className={cn(
                      'px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors cursor-pointer',
                      newType === 'EXTRA_HOLIDAY'
                        ? 'bg-purple-500/15 border-purple-500/60 text-purple-800 dark:text-purple-300'
                        : 'bg-background border-border text-muted-foreground hover:text-foreground'
                    )}
                  >
                    Festa Extra / Patrono
                  </button>
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handleAddClosure}
                  className="h-8 px-3 text-xs font-semibold gap-1 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Aggiungi</span>
                </Button>
              </div>
            </div>

            {/* ELENCO CHIUSURE SALVATE */}
            <div className="border rounded-lg p-3 bg-muted/15 flex-1 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-foreground">
                  Chiusure Configurate ({draftClosures.length})
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Salvate in <code className="text-[10px]">settings/companyCalendar</code>
                </span>
              </div>

              {draftClosures.length === 0 ? (
                <div className="text-xs text-muted-foreground py-8 text-center border border-dashed rounded-md bg-background/50">
                  Nessuna chiusura aziendale o ponte configurato.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-[215px] overflow-y-auto pr-1">
                  {draftClosures.map((c) => {
                    const isSingleDay = c.startDate === c.endDate;
                    return (
                      <div
                        key={c.id}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border bg-background text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-foreground truncate">{c.label}</span>
                            <Badge
                              variant="outline"
                              className={cn(
                                'text-[10px] px-1.5 py-0',
                                c.type === 'EXTRA_HOLIDAY'
                                  ? 'border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300'
                                  : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                              )}
                            >
                              {c.type === 'EXTRA_HOLIDAY' ? 'Festa Extra' : 'Chiusura'}
                            </Badge>
                          </div>
                          <div className="text-[11px] font-mono text-muted-foreground mt-0.5">
                            {isSingleDay
                              ? formatItalianDateWithDay(c.startDate)
                              : `${formatItalianDateWithDay(c.startDate)} → ${formatItalianDateWithDay(c.endDate)}`}
                          </div>
                        </div>

                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => handleRemoveClosure(c.id)}
                          className="h-7 w-7 text-destructive hover:text-destructive hover:bg-destructive/10 shrink-0 cursor-pointer"
                          title="Rimuovi chiusura"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        <DialogFooter className="px-6 py-3 border-t bg-muted/20 flex items-center justify-between sm:justify-between gap-2">
          <div className="text-[11px] text-muted-foreground">
            Le modifiche hanno effetto dopo il clic su &ldquo;Salva Chiusure&rdquo;.
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={isSaving}
              className="h-8 text-xs"
            >
              Annulla
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleSaveAll}
              disabled={isSaving}
              className="h-8 px-4 text-xs font-bold gap-1.5 cursor-pointer"
            >
              {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              <span>Salva Chiusure</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

