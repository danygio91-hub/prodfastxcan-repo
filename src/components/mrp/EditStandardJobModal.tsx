'use client';

import React, { useState, useEffect } from 'react';
import { 
  Dialog, DialogContent, DialogDescription, DialogHeader, 
  DialogTitle, DialogFooter 
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { 
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue 
} from '@/components/ui/select';
import { 
  Pencil, Loader2, Save, X, Calendar, Lock
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { JobOrder, WorkCycle, Department } from '@/types';
import { format } from 'date-fns';
import { MaskedDatePicker } from '@/components/ui/masked-date-picker';
import { updateJobOrder } from '@/app/admin/data-management/actions';
import { parseRobustDate, normalizeDateStr, parseSafeDecimal } from '@/lib/utils';
import { buildDepartmentOptions, normalizeDepartmentCode } from '@/lib/department-utils';
import { getJobDisplayStatus } from '@/lib/job-status';
import { computeWeekFieldsFromDeliveryDate } from '@/lib/job-week-utils';
import { useRouter } from 'next/navigation';

interface EditStandardJobModalProps {
  isOpen: boolean;
  onClose: () => void;
  job: JobOrder | null;
  workCycles: WorkCycle[];
  departments: Department[];
  articles?: any[];
  onJobUpdated?: (
    updatedJob: JobOrder,
    meta?: { phase?: 'optimistic' | 'confirmed' | 'rollback'; replacedJobId?: string }
  ) => void;
}

export function EditStandardJobModal({ isOpen, onClose, job, workCycles, departments, onJobUpdated }: EditStandardJobModalProps) {
  const { toast } = useToast();
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  
  // Form State
  const [cliente, setCliente] = useState('');
  const [ordinePF, setOrdinePF] = useState('');
  const [details, setDetails] = useState('');
  const [qta, setQta] = useState('1');
  const [dataConsegna, setDataConsegna] = useState('');
  const [dataPrep, setDataPrep] = useState('');
  const [selectedCycleId, setSelectedCycleId] = useState('');
  const [selectedDept, setSelectedDept] = useState('');
  const [expectedMinutes, setExpectedMinutes] = useState('0');

  const departmentOptions = React.useMemo(() => buildDepartmentOptions(departments), [departments]);
  const displayStatus = job ? getJobDisplayStatus(job) : 'Pianificata';
  const isInProduction = displayStatus === 'In Produzione';
  const isLockedCompleted = displayStatus === 'Completato Prod.' || displayStatus === 'Spedito';
  const structuralDisabled = isInProduction || isLockedCompleted;

  useEffect(() => {
    if (job && isOpen) {
      setCliente(job.cliente || '');
      setOrdinePF(job.ordinePF || '');
      setDetails(job.details || '');
      setQta(job.qta !== undefined && job.qta !== null ? String(job.qta) : '1');
      setDataConsegna(normalizeDateStr(job.dataConsegnaFinale) || job.dataConsegnaFinale || '');
      setDataPrep(normalizeDateStr(job.dataFinePreparazione) || job.dataFinePreparazione || '');
      setSelectedCycleId(job.workCycleId || '');
      
      const deptCode = normalizeDepartmentCode(job.department, departments) || job.department || '';
      setSelectedDept(deptCode);
      
      setExpectedMinutes(job.expectedMinutesDefault !== undefined && job.expectedMinutesDefault !== null ? String(job.expectedMinutesDefault) : '0');
    }
  }, [job, isOpen, departments]);

  const handleSave = async () => {
    if (!job || isLockedCompleted) return;
    const effectiveCycleId = selectedCycleId || job.workCycleId || '';
    if (!isInProduction && (!cliente.trim() || !ordinePF.trim() || !qta || (!effectiveCycleId && job.workCycleId))) {
      toast({ variant: "destructive", title: "Dati mancanti", description: "Compila tutti i campi obbligatori." });
      return;
    }

    // FASE 43, FASE 59 & FASE 123-BIS: Normalizzazione robusta date e riallineamento settimana su cambio dataConsegnaFinale
    const normalizedPrep = normalizeDateStr(dataPrep) || '';
    const normalizedConsegna = normalizeDateStr(dataConsegna) || '';
    const existingConsegna = normalizeDateStr(job.dataConsegnaFinale) || (job.dataConsegnaFinale || '').trim();
    const deliveryChanged = normalizedConsegna !== existingConsegna;
    const weekPatch = deliveryChanged
      ? {
          ...computeWeekFieldsFromDeliveryDate(normalizedConsegna),
          assignedDate: undefined,
          isManualWeekOverride: false,
        }
      : {};

    const parsedQta = parseSafeDecimal(qta, 1);
    const parsedExpectedMinutes = parseSafeDecimal(expectedMinutes, 0);
    const normalizedDept = normalizeDepartmentCode(selectedDept, departments) || selectedDept;

    // Snapshot commessa precedente per rollback in caso di errore
    const previousJob: JobOrder = { ...job };

    // Oggetto ottimistico da visualizzare istantaneamente a schermo
    const optimisticJob: JobOrder = isInProduction
      ? {
          ...job,
          dataFinePreparazione: normalizedPrep,
          dataConsegnaFinale: normalizedConsegna,
          ...weekPatch,
        }
      : {
          ...job,
          cliente: cliente.trim(),
          ordinePF: ordinePF.trim(),
          qta: parsedQta,
          department: normalizedDept,
          workCycleId: effectiveCycleId,
          dataFinePreparazione: normalizedPrep,
          dataConsegnaFinale: normalizedConsegna,
          details: details.trim().toUpperCase() || job.details,
          expectedMinutesDefault: parsedExpectedMinutes,
          ...weekPatch,
        };

    // Applicazione Optimistic UI Update immediata
    if (onJobUpdated) {
      onJobUpdated(optimisticJob, { phase: 'optimistic' });
    }

    setLoading(true);
    try {
      const res = await updateJobOrder(job.id, {
        cliente: isInProduction ? job.cliente : cliente.trim(),
        ordinePF: isInProduction ? job.ordinePF : ordinePF.trim(),
        qta: isInProduction ? job.qta : parsedQta,
        department: isInProduction ? job.department : normalizedDept,
        workCycleId: isInProduction ? (job.workCycleId || '') : effectiveCycleId,
        dataFinePreparazione: normalizedPrep,
        dataConsegnaFinale: normalizedConsegna,
        expectedMinutes: isInProduction ? job.expectedMinutesDefault : parsedExpectedMinutes,
        details: isInProduction ? job.details : (details.trim().toUpperCase() || job.details)
      });

      if (res.success) {
        if (onJobUpdated) {
          const serverFields = ((res as any).updatedFields || {}) as Partial<JobOrder>;
          const manualWeekCleared = deliveryChanged || serverFields.isManualWeekOverride === false;
          const updatedJob: JobOrder = {
            ...optimisticJob,
            ...serverFields,
            ...(manualWeekCleared ? { assignedDate: undefined, isManualWeekOverride: false } : {}),
            id: (res as any).newJobId || job.id
          };
          onJobUpdated(updatedJob, { phase: 'confirmed', replacedJobId: job.id });
        }
        onClose();
        toast({ title: "Successo", description: res.message });
        if (!onJobUpdated) {
          router.refresh();
        }
      } else {
        // FASE 43: Rollback UI Ottimistica in caso di reale fallimento server-side
        if (onJobUpdated) {
          onJobUpdated(previousJob, { phase: 'rollback', replacedJobId: job.id });
        }
        toast({ variant: "destructive", title: "Errore", description: res.message || "Impossibile aggiornare la commessa." });
      }
    } catch (err) {
      // FASE 43: Rollback UI Ottimistica in caso di eccezione
      if (onJobUpdated) {
        onJobUpdated(previousJob, { phase: 'rollback', replacedJobId: job.id });
      }
      toast({ variant: "destructive", title: "Errore", description: err instanceof Error ? err.message : "Impossibile aggiornare la commessa." });
    } finally {
      setLoading(false);
    }
  };

  if (!job) return null;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl bg-slate-900 border-slate-800 text-white shadow-2xl">
        <DialogHeader>
          <div className="flex items-center gap-3 mb-2">
            <div className="p-2 bg-blue-500/20 rounded-lg">
              <Pencil className="h-6 w-6 text-blue-400" />
            </div>
            <div>
              <DialogTitle className="text-xl font-bold">Modifica Commessa</DialogTitle>
              <DialogDescription className="text-slate-400">Aggiorna i dettagli della commessa esistente.</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {isInProduction && (
            <div className="flex items-center gap-2.5 p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-200 text-xs">
              <Lock className="h-4 w-4 text-amber-400 shrink-0" />
              <span>
                <strong>Commessa avviata (In Produzione):</strong> i campi strutturali sono bloccati per proteggere le fasi già lavorate; puoi comunque modificare le date di consegna e preparazione.
              </span>
            </div>
          )}

          {/* Article Section */}
          <div className="p-3 bg-slate-800/50 rounded-lg border border-slate-700/50 space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-slate-400 font-bold uppercase tracking-wider">Articolo / Codice Prodotto</Label>
              {!structuralDisabled && job.details && details.trim() !== job.details.trim() && (
                <span className="text-[10px] text-amber-400 font-mono font-semibold">Modificato</span>
              )}
            </div>
            <Input 
              value={details} 
              disabled={structuralDisabled}
              onChange={(e) => setDetails(e.target.value.toUpperCase())} 
              className="bg-slate-800 border-slate-700 focus:border-blue-500 h-10 font-mono font-bold text-blue-400 uppercase tracking-tight disabled:opacity-50"
              placeholder="Es. ART-001..."
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-xs text-slate-400">Cliente</Label>
              <Input 
                value={cliente} 
                disabled={structuralDisabled}
                onChange={(e) => setCliente(e.target.value)} 
                className="bg-slate-800 border-slate-700 focus:border-blue-500 h-10 disabled:opacity-50"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-xs text-slate-400">Ordine PF</Label>
              <Input 
                value={ordinePF} 
                disabled={structuralDisabled}
                onChange={(e) => setOrdinePF(e.target.value)} 
                className="bg-slate-800 border-slate-700 focus:border-blue-500 h-10 disabled:opacity-50"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6">
            <div className="space-y-2">
              <Label className="text-amber-500 font-black uppercase text-[10px] tracking-widest">Fine Prep. (Magazzino)</Label>
              <MaskedDatePicker 
                value={parseRobustDate(dataPrep)} 
                onChange={(date) => setDataPrep(date ? format(date, 'yyyy-MM-dd') : '')} 
                disabled={isLockedCompleted}
                className="border-amber-500/30 focus:border-amber-500 bg-amber-500/5"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-emerald-500 font-black uppercase text-[10px] tracking-widest">Consegna Finale (Cliente)</Label>
              <MaskedDatePicker 
                value={parseRobustDate(dataConsegna)} 
                onChange={(date) => setDataConsegna(date ? format(date, 'yyyy-MM-dd') : '')} 
                disabled={isLockedCompleted}
                className="border-emerald-500/30 focus:border-emerald-500 bg-emerald-500/5"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6">
            <div className="space-y-2">
              <Label className="text-xs text-slate-400">Quantità</Label>
              <Input 
                type="number" 
                value={qta} 
                disabled={structuralDisabled}
                onChange={(e) => setQta(e.target.value)} 
                className="bg-slate-800 border-slate-700 h-10 disabled:opacity-50"
              />
            </div>
            <div className="space-y-2">
              <Label className="text-xs text-slate-400">Reparto</Label>
              <Select onValueChange={setSelectedDept} value={selectedDept} disabled={structuralDisabled}>
                <SelectTrigger className="bg-slate-800 border-slate-700 h-10 disabled:opacity-50"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {departmentOptions.map(d => (
                    <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-6">
            <div className="space-y-2">
              <Label className="text-xs text-slate-400">Ciclo di Lavoro</Label>
              <Select onValueChange={setSelectedCycleId} value={selectedCycleId} disabled={structuralDisabled}>
                <SelectTrigger className="bg-slate-800 border-blue-500/20 bg-blue-500/5 h-10 disabled:opacity-50">
                  <SelectValue placeholder="Seleziona..." />
                </SelectTrigger>
                <SelectContent>
                  {workCycles.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs text-slate-400">Tempo Previsto Totale (min/pz)</Label>
              <Input 
                type="text"
                inputMode="decimal" 
                value={expectedMinutes} 
                disabled={structuralDisabled}
                onChange={(e) => setExpectedMinutes(e.target.value)} 
                placeholder="Es. 10,5"
                className="bg-slate-800 border-blue-500/30 focus:border-blue-500 h-10 font-bold text-blue-400 disabled:opacity-50"
              />
            </div>
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={onClose} disabled={loading} className="text-slate-400 hover:text-white">Annulla</Button>
          <Button onClick={handleSave} disabled={loading || isLockedCompleted} className="bg-blue-600 hover:bg-blue-500 text-white gap-2">
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {isInProduction ? 'Salva Date' : 'Salva Modifiche'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
