

"use client";

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import * as z from 'zod';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useToast } from '@/hooks/use-toast';

import { type WorkCycle, type WorkPhaseTemplate } from '@/types';
import { getWorkCycles, saveWorkCycle, deleteWorkCycle, getWorkPhaseTemplates, deleteSelectedWorkCycles } from './actions';
import { getGlobalSettings } from '@/lib/settings-actions';
import { DEFAULT_GLOBAL_SETTINGS, type GlobalSettings } from '@/lib/settings-types';
import { isPreparationPhase, resolveCyclePrepOverrideMode, type CyclePrepOverrideMode } from '@/lib/phase-utils';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage, FormDescription } from "@/components/ui/form";
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { GitMerge, PlusCircle, Edit, Trash2, Loader2, ArrowLeft, ArrowRight, ChevronsUpDown, ArrowUp, ArrowDown, Timer, X, Save, RefreshCw } from 'lucide-react';
import { cn } from '@/lib/utils';
import AdminAuthGuard from '@/components/AdminAuthGuard';
import AppShell from '@/components/layout/AppShell';

const workCycleSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(3, 'Il nome del ciclo deve avere almeno 3 caratteri.'),
  description: z.string().min(10, 'La descrizione è obbligatoria.'),
  phaseTemplateIds: z.array(z.string()).min(1, 'Selezionare almeno una fase di lavorazione.'),
  phaseWeights: z.array(z.number()).min(1),
  blockingPrepPhaseIds: z.array(z.string()).default([]).optional(),
  nonBlockingPrepPhaseIds: z.array(z.string()).default([]).optional(),
});

type WorkCycleFormValues = z.infer<typeof workCycleSchema>;
type SelectedCyclePhaseItem = WorkPhaseTemplate & {
  theoreticalWeight: number;
  overrideMode: CyclePrepOverrideMode;
};

function WorkCycleManagementContent() {
  const [cycles, setCycles] = useState<WorkCycle[]>([]);
  const [phaseTemplates, setPhaseTemplates] = useState<WorkPhaseTemplate[]>([]);
  const [settings, setSettings] = useState<GlobalSettings | null>(null);
  const [showSyncReminder, setShowSyncReminder] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingCycle, setEditingCycle] = useState<WorkCycle | null>(null);
  const [selectedRows, setSelectedRows] = useState<string[]>([]);
  const [isPending, setIsPending] = useState(false);
  const { toast } = useToast();
  
  // New state for the two-column picker
  const [availablePhases, setAvailablePhases] = useState<WorkPhaseTemplate[]>([]);
  const [selectedPhases, setSelectedPhases] = useState<SelectedCyclePhaseItem[]>([]);

  const totalPercentage = selectedPhases.reduce((sum, p) => sum + (p.theoreticalWeight || 0), 0);
  const isTotalValid = Math.abs(totalPercentage - 100) < 0.01;
  const activePhaseTypes = settings?.phaseTypes || DEFAULT_GLOBAL_SETTINGS.phaseTypes;

  const form = useForm<WorkCycleFormValues>({
    resolver: zodResolver(workCycleSchema),
    defaultValues: {
      id: undefined,
      name: "",
      description: "",
      phaseTemplateIds: [],
      phaseWeights: [],
      blockingPrepPhaseIds: [],
      nonBlockingPrepPhaseIds: [],
    },
  });

  const fetchCycles = async () => {
    setIsLoading(true);
    const data = await getWorkCycles();
    setCycles(data);
    setIsLoading(false);
  };

  useEffect(() => {
    fetchCycles();
    getWorkPhaseTemplates().then(setPhaseTemplates);
    getGlobalSettings().then(setSettings);
  }, []);
  
  useEffect(() => {
    form.setValue('phaseTemplateIds', selectedPhases.map(p => p.id));
    form.setValue('phaseWeights', selectedPhases.map(p => p.theoreticalWeight || 1));
    form.setValue(
      'blockingPrepPhaseIds',
      selectedPhases
        .filter(p => p.overrideMode === 'blocking' && isPreparationPhase(p.type, activePhaseTypes))
        .map(p => p.id)
    );
    form.setValue(
      'nonBlockingPrepPhaseIds',
      selectedPhases
        .filter(p => p.overrideMode === 'non_blocking' && isPreparationPhase(p.type, activePhaseTypes))
        .map(p => p.id)
    );
  }, [selectedPhases, form, activePhaseTypes]);


  const handleOpenDialog = (cycle: WorkCycle | null = null) => {
    setEditingCycle(cycle);
    if (cycle && cycle.phaseTemplateIds) {
      const cyclePhases = cycle.phaseTemplateIds.map((id, idx) => {
          const template = phaseTemplates.find(p => p.id === id);
          if (!template) return null;
          return {
            ...template,
            theoreticalWeight: cycle.phaseWeights?.[idx] || 1,
            overrideMode: resolveCyclePrepOverrideMode(template, cycle, activePhaseTypes),
          };
      }).filter(Boolean) as SelectedCyclePhaseItem[];
      
      setSelectedPhases(cyclePhases);
      setAvailablePhases(phaseTemplates.filter(p => !cycle.phaseTemplateIds.includes(p.id)));
      form.reset({
        id: cycle.id,
        name: cycle.name,
        description: cycle.description,
        phaseTemplateIds: cycle.phaseTemplateIds,
        phaseWeights: cycle.phaseWeights || cycle.phaseTemplateIds.map(() => 1),
        blockingPrepPhaseIds: cycle.blockingPrepPhaseIds || [],
        nonBlockingPrepPhaseIds: cycle.nonBlockingPrepPhaseIds || [],
      });
    } else {
      setAvailablePhases([...phaseTemplates]);
      setSelectedPhases([]);
      form.reset({
        id: undefined,
        name: "",
        description: "",
        phaseTemplateIds: [],
        phaseWeights: [],
        blockingPrepPhaseIds: [],
        nonBlockingPrepPhaseIds: [],
      });
    }
    setIsDialogOpen(true);
  };

  const handleCloseDialog = () => {
    setIsDialogOpen(false);
    setEditingCycle(null);
    form.reset();
  };

  const onSubmit = async (values: WorkCycleFormValues) => {
    const formData = new FormData();
    if (values.id) formData.append('id', values.id);
    formData.append('name', values.name);
    formData.append('description', values.description);
    values.phaseTemplateIds.forEach(id => formData.append('phaseTemplateIds', id));
    values.phaseWeights?.forEach(w => formData.append('phaseWeights', String(w)));
    values.blockingPrepPhaseIds?.forEach(id => formData.append('blockingPrepPhaseIds', id));
    values.nonBlockingPrepPhaseIds?.forEach(id => formData.append('nonBlockingPrepPhaseIds', id));

    setIsPending(true);
    const result = await saveWorkCycle(formData);
    toast({
        title: result.success ? "Successo" : "Errore",
        description: result.success
          ? `${result.message} Se vuoi applicare subito la modifica alle commesse già aperte, apri Gestione Fasi → Riallinea Commesse Aperte.`
          : result.message,
        variant: result.success ? "default" : "destructive",
    });

    if (result.success) {
        setShowSyncReminder(true);
        await fetchCycles();
        handleCloseDialog();
    }
    setIsPending(false);
  };

  const handleDelete = async (id: string) => {
    setIsPending(true);
    const result = await deleteWorkCycle(id);
    toast({
        title: result.success ? "Successo" : "Errore",
        description: result.message,
        variant: result.success ? "default" : "destructive",
    });
    if (result.success) await fetchCycles();
    setIsPending(false);
  };
  
  const handleDeleteSelected = async () => {
    setIsPending(true);
    const result = await deleteSelectedWorkCycles(selectedRows);
    toast({
        title: result.success ? "Successo" : "Errore",
        description: result.message,
        variant: result.success ? "default" : "destructive",
    });
    if (result.success) {
        await fetchCycles();
        setSelectedRows([]);
    }
    setIsPending(false);
  };

  const handleSelectAll = (checked: boolean | 'indeterminate') => {
    setSelectedRows(checked === true ? cycles.map(c => c.id) : []);
  };

  const handleSelectRow = (id: string) => {
    setSelectedRows(prev => prev.includes(id) ? prev.filter(rowId => rowId !== id) : [...prev, id]);
  };
  
  // --- New handlers for two-column picker ---
  const addPhaseToCycle = (phase: WorkPhaseTemplate) => {
    setAvailablePhases(prev => prev.filter(p => p.id !== phase.id));
    setSelectedPhases(prev => [...prev, { ...phase, theoreticalWeight: 1, overrideMode: 'default' }]);
  };

  const removePhaseFromCycle = (phase: WorkPhaseTemplate) => {
    setSelectedPhases(prev => prev.filter(p => p.id !== phase.id));
    setAvailablePhases(prev => [...prev, phase].sort((a,b) => a.name.localeCompare(b.name)));
  };

  const updatePhaseWeight = (index: number, weight: number) => {
    setSelectedPhases(prev => {
        const next = [...prev];
        next[index] = { ...next[index], theoreticalWeight: weight };
        return next;
    });
  };

  const cyclePrepOverrideMode = (index: number) => {
    setSelectedPhases(prev => {
      const next = [...prev];
      const item = next[index];
      if (!item) return prev;
      const defaultIsNonBlocking = Boolean(item.isIndependent);
      const nextMode: CyclePrepOverrideMode =
        item.overrideMode !== 'default'
          ? 'default'
          : defaultIsNonBlocking
            ? 'blocking'
            : 'non_blocking';
      next[index] = { ...item, overrideMode: nextMode };
      return next;
    });
  };
  
  const movePhase = (index: number, direction: 'up' | 'down') => {
    const newSelectedPhases = [...selectedPhases];
    const targetIndex = direction === 'up' ? index - 1 : index + 1;

    if (targetIndex >= 0 && targetIndex < newSelectedPhases.length) {
      const temp = newSelectedPhases[index];
      newSelectedPhases[index] = newSelectedPhases[targetIndex];
      newSelectedPhases[targetIndex] = temp;
      setSelectedPhases(newSelectedPhases);
    }
  };
  
  const renderLoading = () => (
      <TableRow>
          <TableCell colSpan={5} className="h-24 text-center">
              <div className="flex items-center justify-center gap-2 text-muted-foreground">
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>Caricamento cicli...</span>
              </div>
          </TableCell>
      </TableRow>
  );

  return (
        <div className="space-y-6">
          <div className="flex justify-between items-center">
            <header>
              <h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3">
                <GitMerge className="h-8 w-8 text-primary" />
                Gestione Cicli di Lavorazione
              </h1>
              <p className="text-muted-foreground mt-2">
                Crea e ordina le sequenze di fasi da associare alle commesse.
              </p>
            </header>
            <div className="flex items-center gap-2">
                {selectedRows.length > 0 && (
                     <AlertDialog>
                        <AlertDialogTrigger asChild>
                           <Button variant="destructive" disabled={isPending}>
                              {isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin"/> : <Trash2 className="mr-2 h-4 w-4" />}
                              Elimina ({selectedRows.length})
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                            <AlertDialogHeader>
                                <AlertDialogTitle>Sei sicuro?</AlertDialogTitle>
                                <AlertDialogDescription>
                                    Questa azione non può essere annullata. Verranno eliminati definitivamente {selectedRows.length} cicli.
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <AlertDialogCancel>Annulla</AlertDialogCancel>
                                <AlertDialogAction onClick={handleDeleteSelected}>Continua</AlertDialogAction>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                )}
                <Button onClick={() => handleOpenDialog()} disabled={isLoading}>
                    <PlusCircle className="mr-2 h-4 w-4" />
                    Nuovo Ciclo
                </Button>
            </div>
          </div>

          <Card>
            <CardHeader>
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div>
                  <CardTitle>Elenco Cicli di Lavorazione</CardTitle>
                  <CardDescription>Questi cicli possono essere assegnati alle commesse durante la loro creazione.</CardDescription>
                </div>
                {showSyncReminder && (
                  <div className="flex items-center gap-2 rounded-md border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs text-blue-600 dark:text-blue-300">
                    <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      Ciclo aggiornato: per propagare eventuali modifiche alle commesse già aperte usa{' '}
                      <Link href="/admin/work-phase-management" className="font-semibold underline underline-offset-2 hover:text-blue-500">
                        Gestione Fasi → Riallinea Commesse Aperte
                      </Link>.
                    </span>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                       <TableHead padding="checkbox">
                         <Checkbox
                            checked={!isLoading && selectedRows.length > 0 && selectedRows.length === cycles.length ? true : !isLoading && selectedRows.length > 0 ? 'indeterminate' : false}
                            onCheckedChange={handleSelectAll}
                            aria-label="Seleziona tutti"
                            disabled={isLoading}
                          />
                      </TableHead>
                      <TableHead>Nome Ciclo</TableHead>
                      <TableHead>Descrizione</TableHead>
                      <TableHead>N° Fasi</TableHead>
                      <TableHead className="text-right">Azioni</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {isLoading ? renderLoading() : cycles.length > 0 ? (
                      cycles.map((cycle) => (
                        <TableRow key={cycle.id} data-state={selectedRows.includes(cycle.id) && "selected"}>
                           <TableCell padding="checkbox">
                             <Checkbox
                                checked={selectedRows.includes(cycle.id)}
                                onCheckedChange={() => handleSelectRow(cycle.id)}
                                aria-label={`Seleziona il ciclo ${cycle.name}`}
                              />
                          </TableCell>
                          <TableCell className="font-medium">{cycle.name}</TableCell>
                          <TableCell>{cycle.description}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge variant="secondary">{cycle.phaseTemplateIds.length}</Badge>
                              {(cycle.blockingPrepPhaseIds?.length ?? 0) > 0 && (
                                <Badge variant="outline" className="text-[10px] border-purple-500/40 text-purple-600 dark:text-purple-300">
                                  {cycle.blockingPrepPhaseIds!.length} blocca prod.
                                </Badge>
                              )}
                              {(cycle.nonBlockingPrepPhaseIds?.length ?? 0) > 0 && (
                                <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-600 dark:text-amber-300">
                                  {cycle.nonBlockingPrepPhaseIds!.length} posticipabile
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-right space-x-2">
                            <Button variant="outline" size="icon" onClick={() => handleOpenDialog(cycle)}>
                              <Edit className="h-4 w-4" />
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button variant="destructive" size="icon">
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>Sei sicuro?</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    Questa azione non può essere annullata. Il ciclo di lavorazione verrà eliminato.
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>Annulla</AlertDialogCancel>
                                  <AlertDialogAction onClick={() => handleDelete(cycle.id)}>Continua</AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </TableCell>
                        </TableRow>
                      ))
                    ) : (
                      <TableRow>
                        <TableCell colSpan={5} className="text-center h-24">Nessun ciclo di lavorazione trovato.</TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        
        <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
          <DialogContent className="max-w-4xl" onInteractOutside={(e) => {if (isPending) e.preventDefault();}}>
            <DialogHeader>
              <DialogTitle>{editingCycle ? "Modifica Ciclo" : "Aggiungi Nuovo Ciclo"}</DialogTitle>
              <DialogDescription>
                Compila i campi, quindi aggiungi e ordina le fasi per definire la sequenza di questo ciclo.
              </DialogDescription>
            </DialogHeader>
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 py-4 max-h-[70vh] overflow-y-auto pr-6">
                <FormField control={form.control} name="name" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Nome Ciclo</FormLabel>
                    <FormControl><Input placeholder="Es. Ciclo Standard Elettronica" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                <FormField control={form.control} name="description" render={({ field }) => (
                  <FormItem>
                    <FormLabel>Descrizione</FormLabel>
                    <FormControl><Textarea placeholder="Descrivi lo scopo di questo ciclo di lavorazione." {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )} />
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                    {/* Colonna Fasi Disponibili */}
                    <div className="space-y-3">
                        <div className="flex items-center justify-between">
                            <FormLabel className="text-primary font-bold uppercase tracking-widest text-[10px]">Fasi Disponibili</FormLabel>
                            <Badge variant="outline" className="text-[9px] opacity-70">{availablePhases.length} disponibili</Badge>
                        </div>
                        <div className="border border-slate-800 bg-slate-900/50 rounded-xl p-3 space-y-2 min-h-[350px] max-h-[500px] overflow-y-auto custom-scrollbar">
                            {availablePhases.map(phase => (
                                <div key={phase.id} className="flex items-center justify-between p-3 bg-slate-900 border border-slate-800 rounded-lg hover:border-primary/50 transition-all group">
                                    <div className="flex flex-col">
                                        <span className="text-sm font-semibold text-slate-200">{phase.name}</span>
                                        <span className="text-[10px] text-slate-500 uppercase">{phase.type}</span>
                                    </div>
                                    <Button type="button" size="icon" variant="ghost" className="h-8 w-8 hover:bg-primary/20 hover:text-primary transition-colors" onClick={() => addPhaseToCycle(phase)}>
                                        <ArrowRight className="h-4 w-4" />
                                    </Button>
                                </div>
                            ))}
                             {availablePhases.length === 0 && (
                                <div className="flex flex-col items-center justify-center py-12 text-slate-600">
                                    <div className="p-3 bg-slate-800/30 rounded-full mb-2"><PlusCircle className="h-6 w-6 opacity-20" /></div>
                                    <p className="text-xs italic">Tutte le fasi sono state aggiunte.</p>
                                </div>
                             )}
                        </div>
                    </div>
                    
                    {/* Colonna Fasi nel Ciclo */}
                    <div className="space-y-3">
                         <FormField
                            control={form.control}
                            name="phaseTemplateIds"
                            render={() => (
                            <FormItem className="space-y-3">
                               <div className="flex items-center justify-between">
                                    <FormLabel className="text-primary font-bold uppercase tracking-widest text-[10px]">Sequenza Ciclo</FormLabel>
                                    <div className={cn(
                                        "flex items-center gap-2 px-3 py-1 rounded-full text-[11px] font-bold border transition-all",
                                        isTotalValid ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20" : "bg-amber-500/10 text-amber-500 border-amber-500/20 animate-pulse"
                                    )}>
                                        <Timer className="h-3 w-3" />
                                        Totale: {totalPercentage.toFixed(1)}% / 100%
                                    </div>
                               </div>

                               <div className="border border-slate-800 bg-slate-900/50 rounded-xl p-3 space-y-2 min-h-[350px] max-h-[500px] overflow-y-auto custom-scrollbar">
                                   {selectedPhases.map((phase, index) => {
                                       const isPrepPhase = isPreparationPhase(phase.type, activePhaseTypes);
                                       const defaultLabel = phase.isIndependent ? 'Non blocca Prod.' : 'Blocca Prod.';
                                       const isOverrideActive = phase.overrideMode !== 'default';
                                       return (
                                       <div key={`${phase.id}-${index}`} className="flex flex-col gap-2 p-3 bg-slate-900 border border-slate-800 rounded-lg hover:shadow-lg hover:shadow-black/20 transition-all">
                                           <div className="flex items-center justify-between gap-3">
                                             {/* Rimuovi */}
                                             <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-slate-500 hover:text-red-500 hover:bg-red-500/10 flex-shrink-0" onClick={() => removePhaseFromCycle(phase)}>
                                                 <X className="h-4 w-4" />
                                             </Button>

                                             {/* Info Fase */}
                                             <div className="flex-1 min-w-0">
                                                 <div className="text-xs font-bold text-slate-200 truncate flex items-center gap-2">
                                                     <span className="text-primary font-mono opacity-50">{index + 1}.</span>
                                                     {phase.name}
                                                 </div>
                                             </div>

                                             {/* Peso / Percentuale */}
                                             <div className="flex items-center gap-2 flex-shrink-0 bg-slate-950/50 px-2 py-1 rounded-md border border-slate-800/50">
                                                 <Input 
                                                     type="number" 
                                                     step="1" 
                                                     min="0"
                                                     max="100"
                                                     value={phase.theoreticalWeight} 
                                                     onChange={(e) => updatePhaseWeight(index, parseFloat(e.target.value) || 0)}
                                                     className="h-7 w-14 text-xs py-0 px-1 bg-transparent border-none focus-visible:ring-0 text-center font-bold text-emerald-500"
                                                 />
                                                 <span className="text-[10px] font-bold text-slate-600">%</span>
                                             </div>

                                             {/* Ordinamento */}
                                             <div className="flex items-center gap-1 flex-shrink-0 bg-slate-950/50 p-1 rounded-md">
                                                 <Button type="button" size="icon" variant="ghost" className="h-6 w-6 hover:bg-white/5" disabled={index === 0} onClick={() => movePhase(index, 'up')}>
                                                     <ArrowUp className="h-3 w-3" />
                                                 </Button>
                                                 <Button type="button" size="icon" variant="ghost" className="h-6 w-6 hover:bg-white/5" disabled={index === selectedPhases.length - 1} onClick={() => movePhase(index, 'down')}>
                                                     <ArrowDown className="h-3 w-3" />
                                                 </Button>
                                             </div>
                                           </div>

                                           {isPrepPhase && (
                                             <div className="flex items-center justify-between gap-2 pl-11 pt-1 border-t border-slate-800/60">
                                               <button
                                                 type="button"
                                                 onClick={() => cyclePrepOverrideMode(index)}
                                                 title={
                                                   phase.isIndependent
                                                     ? 'Clicca per alternare tra Default (Non blocca Prod.) e Forza: Blocca Prod.'
                                                     : 'Clicca per alternare tra Default (Blocca Prod.) ed Eccezione: Tagliabile dopo'
                                                 }
                                                 className={cn(
                                                   "text-[11px] font-medium px-2.5 py-0.5 rounded border transition-colors text-left cursor-pointer",
                                                   phase.overrideMode === 'blocking'
                                                     ? "bg-purple-500/20 border-purple-500/50 text-purple-200 font-semibold"
                                                     : phase.overrideMode === 'non_blocking'
                                                       ? "bg-amber-500/15 border-amber-500/50 text-amber-300 font-semibold"
                                                       : "bg-slate-950/60 border-slate-700 text-slate-300 hover:border-slate-500"
                                                 )}
                                               >
                                                 {phase.overrideMode === 'blocking'
                                                   ? 'Forza: Blocca Prod.'
                                                   : phase.overrideMode === 'non_blocking'
                                                     ? 'Eccezione: Tagliabile dopo'
                                                     : `Default (${defaultLabel})`}
                                               </button>
                                               <Switch
                                                 checked={isOverrideActive}
                                                 onCheckedChange={() => cyclePrepOverrideMode(index)}
                                                 aria-label={`Override ciclo per ${phase.name}`}
                                               />
                                             </div>
                                           )}
                                       </div>
                                       );
                                   })}
                                    {selectedPhases.length === 0 && (
                                        <div className="flex flex-col items-center justify-center py-12 text-slate-600">
                                            <div className="p-3 bg-slate-800/30 rounded-full mb-2"><ArrowLeft className="h-6 w-6 opacity-20" /></div>
                                            <p className="text-xs italic">Aggiungi fasi per comporre il ciclo.</p>
                                        </div>
                                    )}
                               </div>
                                <FormMessage />
                            </FormItem>
                         )}
                        />
                    </div>
                </div>

                <DialogFooter className="border-t border-slate-800/50 pt-4 mt-2">
                  <Button type="button" variant="ghost" onClick={handleCloseDialog} disabled={isPending} className="text-slate-400 hover:text-white">Annulla</Button>
                  <Button 
                    type="submit" 
                    disabled={isPending || !isTotalValid}
                    className={cn(
                        "min-w-[150px] transition-all duration-300",
                        isTotalValid ? "bg-primary hover:bg-primary/90" : "bg-slate-800 cursor-not-allowed text-slate-500"
                    )}
                  >
                    {isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin"/> : <Save className="mr-2 h-4 w-4" />}
                    {editingCycle ? "Salva Ciclo" : "Crea Ciclo"}
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          </DialogContent>
        </Dialog>
      </div>
  );
}

export default function WorkCycleManagementPage() {
  return (
    <AdminAuthGuard>
      <AppShell>
        <WorkCycleManagementContent />
      </AppShell>
    </AdminAuthGuard>
  );
}

    
