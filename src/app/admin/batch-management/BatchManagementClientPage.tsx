"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { format } from 'date-fns';
import { it } from 'date-fns/locale';
import { useToast } from '@/hooks/use-toast';
import { useMasterData } from '@/contexts/MasterDataProvider';
import { DEFAULT_GLOBAL_SETTINGS } from '@/lib/settings-types';
import { getMaterialTypeDotClasses } from '@/lib/material-type-colors';
import {
  filterLotsByStatus,
  formatBatchTareLabel,
  shouldShowSecondaryWeight,
  type LotStatusFilter,
} from '@/lib/batch-view-utils';
import {
  getAutoExpandMaterialIdsForLotSearch,
  shouldHighlightLotMatch,
} from '@/lib/batch-search-utils';

import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { 
  Package, 
  PackagePlus,
  Search, 
  Edit, 
  History, 
  Trash2, 
  Loader2, 
  ChevronRight, 
  LinkIcon,
  StickyNote,
} from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  type GroupedBatches,
  type EnrichedBatch,
  type MaterialHistoryPayload,
  getMaterialHistoryData,
  getAllGroupedBatches,
  updateRawMaterialLotNote,
} from './actions';
import { buildMaterialHistoryMovements } from '@/lib/material-history-utils';
import { isInventoryManagedBatch } from '@/lib/batch-mutation-guards';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import Link from 'next/link';
import { 
  AlertDialog, 
  AlertDialogAction, 
  AlertDialogCancel, 
  AlertDialogContent, 
  AlertDialogDescription, 
  AlertDialogFooter, 
  AlertDialogHeader, 
  AlertDialogTitle 
} from '@/components/ui/alert-dialog';
import BatchFormDialog from './BatchFormDialog';
import { 
  Dialog, 
  DialogClose, 
  DialogTitle, 
  DialogHeader, 
  DialogDescription, 
  DialogFooter, 
  DialogContent 
} from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn, formatDisplayStock, parseRobustDate } from '@/lib/utils';
import { deleteSingleWithdrawalAndRestoreStock, deleteBatchFromRawMaterial } from '../raw-material-management/actions';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

interface BatchManagementClientPageProps {
  initialGroupedBatches: GroupedBatches[];
}

export default function BatchManagementClientPage({ initialGroupedBatches }: BatchManagementClientPageProps) {
  const searchParams = useSearchParams();
  const codeFromUrl = searchParams.get('code');
  const { globalSettings } = useMasterData();
  const effectiveGlobalSettings = globalSettings ?? DEFAULT_GLOBAL_SETTINGS;

  const [groupedBatches, setGroupedBatches] = useState<GroupedBatches[]>(initialGroupedBatches);
  const [searchTerm, setSearchTerm] = useState(codeFromUrl || '');
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<string>('ALL');
  const [lotStatusFilter, setLotStatusFilter] = useState<LotStatusFilter>('ALL');
  const [expandedMaterialIds, setExpandedMaterialIds] = useState<string[]>([]);
  const [isDataLoading, setIsDataLoading] = useState(false);
  const fetchSeqRef = useRef(0);
  const [editingBatchInfo, setEditingBatchInfo] = useState<{material: GroupedBatches, batch: EnrichedBatch | null} | null>(null);
  const [batchToDelete, setBatchToDelete] = useState<{materialId: string, batchId: string} | null>(null);
  const [isHistoryDialogOpen, setIsHistoryDialogOpen] = useState(false);
  const [historyDialogData, setHistoryDialogData] = useState<{ material: GroupedBatches, lotto: string | null } | null>(null);
  const [historyPayload, setHistoryPayload] = useState<MaterialHistoryPayload | null>(null);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [showCancelledHistory, setShowCancelledHistory] = useState(false);
  const [withdrawalToDelete, setWithdrawalToDelete] = useState<string | null>(null);
  const [lotNoteModal, setLotNoteModal] = useState<{
    materialId: string;
    materialCode: string;
    lotto: string;
    currentNote: string;
  } | null>(null);
  const [lotNoteDraft, setLotNoteDraft] = useState('');
  const [isSavingLotNote, setIsSavingLotNote] = useState(false);

  const { toast } = useToast();

  const handleOpenHistoryDialog = useCallback(async (material: GroupedBatches, lotto: string | null, isRefresh: boolean = false) => {
    if (!isRefresh) {
      setHistoryDialogData({ material, lotto });
      setHistoryPayload(null);
      setShowCancelledHistory(false);
      setIsHistoryDialogOpen(true);
    }
    setIsHistoryLoading(true);
    try {
      const payload = await getMaterialHistoryData(material.materialId, lotto);
      setHistoryPayload(payload);
    } catch (error) {
      console.error("Errore caricamento storico:", error);
      toast({ variant: 'destructive', title: 'Errore caricamento storico' });
    } finally {
      setIsHistoryLoading(false);
    }
  }, [toast]);

  const historySummary = useMemo(() => {
    if (!historyPayload) return null;
    return buildMaterialHistoryMovements({
      batches: historyPayload.batches,
      withdrawals: historyPayload.withdrawals,
      inventoryRecords: historyPayload.inventoryRecords,
      unitOfMeasure: historyPayload.unitOfMeasure,
      materialType: historyPayload.materialType,
      conversionFactor: historyPayload.conversionFactor,
      rapportoKgMt: historyPayload.rapportoKgMt,
      globalSettings: historyPayload.globalSettings,
      lottoFilter: historyDialogData?.lotto,
      includeCancelled: showCancelledHistory,
    });
  }, [historyPayload, historyDialogData?.lotto, showCancelledHistory]);

  // Sincronizza ?code=... anche su navigazioni successive o cambio query param
  useEffect(() => {
    if (codeFromUrl) {
      setSearchTerm(codeFromUrl);
      setSelectedTypeFilter('ALL');
      setLotStatusFilter('ALL');
    }
  }, [codeFromUrl]);

  const refreshData = useCallback(async () => {
    const trimmed = searchTerm.trim();
    const isUrlExactMatch = Boolean(codeFromUrl && trimmed.toUpperCase() === codeFromUrl.trim().toUpperCase());
    if (trimmed.length >= 2 || isUrlExactMatch || selectedTypeFilter !== 'ALL') {
      const seq = ++fetchSeqRef.current;
      setIsDataLoading(true);
      const results = await getAllGroupedBatches(trimmed, selectedTypeFilter);
      if (seq === fetchSeqRef.current) {
        setGroupedBatches(results);
        setIsDataLoading(false);
      }
    } else {
      setGroupedBatches([]);
    }
    
    if (isHistoryDialogOpen && historyDialogData) {
      await handleOpenHistoryDialog(historyDialogData.material, historyDialogData.lotto, true);
    }
  }, [searchTerm, selectedTypeFilter, codeFromUrl, isHistoryDialogOpen, historyDialogData, handleOpenHistoryDialog]);

  useEffect(() => {
    const trimmed = searchTerm.trim();
    const isUrlExactMatch = Boolean(codeFromUrl && trimmed.toUpperCase() === codeFromUrl.trim().toUpperCase());
    const shouldFetch = trimmed.length >= 2 || (isUrlExactMatch && trimmed.length >= 1) || selectedTypeFilter !== 'ALL';
    if (!shouldFetch) {
      fetchSeqRef.current++;
      setGroupedBatches([]);
      setIsDataLoading(false);
      return;
    }

    const executeFetch = async () => {
      const seq = ++fetchSeqRef.current;
      setIsDataLoading(true);
      try {
        const results = await getAllGroupedBatches(trimmed, selectedTypeFilter);
        if (seq !== fetchSeqRef.current) return;
        setGroupedBatches(results);
        const nextExpandedIds = new Set<string>();
        if (codeFromUrl && isUrlExactMatch) {
          const targetUpper = codeFromUrl.trim().toUpperCase();
          const matched = results.filter(g => g.materialCode.toUpperCase() === targetUpper);
          if (matched.length > 0) {
            matched.forEach(m => nextExpandedIds.add(m.materialId));
          } else if (results.length === 1) {
            nextExpandedIds.add(results[0].materialId);
          }
        }
        getAutoExpandMaterialIdsForLotSearch(results, trimmed).forEach(id => nextExpandedIds.add(id));
        if (nextExpandedIds.size > 0) {
          setExpandedMaterialIds(Array.from(nextExpandedIds));
        }
      } finally {
        if (seq === fetchSeqRef.current) {
          setIsDataLoading(false);
        }
      }
    };

    if (isUrlExactMatch) {
      void executeFetch();
      return;
    }

    const delayDebounceFn = setTimeout(() => {
      void executeFetch();
    }, 400);
    return () => clearTimeout(delayDebounceFn);
  }, [searchTerm, selectedTypeFilter, codeFromUrl]);

  const lotsWithNotesCount = useMemo(
    () =>
      groupedBatches.reduce(
        (acc, g) => acc + g.lots.filter((l) => Boolean(String(l.lotNote ?? '').trim())).length,
        0
      ),
    [groupedBatches]
  );

  const filteredGroupedBatches = useMemo(() => {
    return groupedBatches
      .map(group => ({
        ...group,
        lots: filterLotsByStatus(group.lots, lotStatusFilter),
      }))
      .filter(group => (lotStatusFilter === 'ALL' ? true : group.lots.length > 0));
  }, [groupedBatches, lotStatusFilter]);

  const openLotNoteModal = (materialId: string, materialCode: string, lotto: string, currentNote?: string) => {
    const clean = String(currentNote ?? '').trim();
    setLotNoteModal({ materialId, materialCode, lotto, currentNote: clean });
    setLotNoteDraft(clean);
  };

  const handleSaveLotNote = async (overrideNote?: string) => {
    if (!lotNoteModal) return;
    const textToSave = overrideNote !== undefined ? overrideNote : lotNoteDraft;
    setIsSavingLotNote(true);
    try {
      const res = await updateRawMaterialLotNote({
        materialId: lotNoteModal.materialId,
        lotto: lotNoteModal.lotto,
        note: textToSave,
      });
      toast({
        title: res.success ? 'Successo' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) {
        const targetMatId = lotNoteModal.materialId;
        const targetLotNorm = lotNoteModal.lotto.trim().toUpperCase();
        setGroupedBatches((prev) =>
          prev.map((g) => {
            if (g.materialId !== targetMatId) return g;
            return {
              ...g,
              lots: g.lots.map((l) => {
                if (l.lotto.trim().toUpperCase() !== targetLotNorm) return l;
                if (res.savedNote) {
                  return { ...l, lotNote: res.savedNote };
                }
                const next = { ...l };
                delete next.lotNote;
                return next;
              }),
            };
          })
        );
        setLotNoteModal(null);
      }
    } finally {
      setIsSavingLotNote(false);
    }
  };

  const handleDeleteBatch = async () => {
    if (!batchToDelete) return;
    const { materialId, batchId } = batchToDelete;
    const result = await deleteBatchFromRawMaterial(materialId, batchId);
    toast({ title: result.success ? "Successo" : "Errore", description: result.message, variant: result.success ? "default" : "destructive" });
    if (result.success) refreshData();
    setBatchToDelete(null);
  };
  
  const handleDeleteWithdrawal = async () => {
    if (!withdrawalToDelete) return;
    const result = await deleteSingleWithdrawalAndRestoreStock(withdrawalToDelete);
    toast({ title: result.success ? "Successo" : "Errore", description: result.message, variant: result.success ? "default" : "destructive" });
    if (result.success) refreshData();
    setWithdrawalToDelete(null);
  };

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3">
          <Package className="h-8 w-8 text-primary" />
          Gestione Lotti Materie Prime
        </h1>
        <p className="text-muted-foreground">Visualizza e gestisci i lotti caricati a magazzino.</p>
      </header>
      <Card>
        <CardHeader>
          <div className="flex justify-between items-center flex-wrap gap-4">
            <div><CardTitle>Anagrafica Lotti</CardTitle><CardDescription>Ricerca per codice materiale o lotto, oppure filtra per tipologia.</CardDescription></div>
            <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
              <div className="relative w-full sm:w-auto">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input 
                  placeholder="Cerca materiale o lotto (min 2)..." 
                  className="pl-9 w-full sm:w-64" 
                  value={searchTerm} 
                  onChange={(e) => setSearchTerm(e.target.value)} 
                />
              </div>
              <Select value={selectedTypeFilter} onValueChange={setSelectedTypeFilter}>
                <SelectTrigger className="w-full sm:w-[190px] h-9">
                  <SelectValue placeholder="Tutte le tipologie" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">Tutte le tipologie</SelectItem>
                  {effectiveGlobalSettings.rawMaterialTypes.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      <span className="inline-flex items-center gap-2">
                        <span className={cn("h-2 w-2 rounded-full shrink-0", getMaterialTypeDotClasses(t.id, effectiveGlobalSettings.rawMaterialTypes))} />
                        <span>{t.label}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex items-center rounded-md border bg-muted/40 p-0.5 text-xs">
                {([
                  { id: 'ALL', label: 'Tutti' },
                  { id: 'ACTIVE', label: 'Attivi' },
                  { id: 'EXHAUSTED', label: 'Esauriti' },
                  { id: 'ANOMALOUS', label: 'Anomali' },
                  {
                    id: 'WITH_NOTES',
                    label: lotsWithNotesCount > 0 ? `Con Note (${lotsWithNotesCount})` : 'Con Note',
                  },
                ] as const).map((opt) => (
                  <Button
                    key={opt.id}
                    type="button"
                    size="sm"
                    variant={lotStatusFilter === opt.id ? 'default' : 'ghost'}
                    className={cn(
                      "h-7 px-2.5 text-xs",
                      opt.id === 'WITH_NOTES' &&
                        lotsWithNotesCount > 0 &&
                        lotStatusFilter !== 'WITH_NOTES' &&
                        "text-orange-700 dark:text-orange-300 hover:bg-orange-500/15"
                    )}
                    onClick={() => setLotStatusFilter(opt.id)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <Accordion
            type="multiple"
            value={expandedMaterialIds}
            onValueChange={setExpandedMaterialIds}
            className="w-full space-y-4"
          >
             {isDataLoading ? (
               <div className="flex items-center justify-center h-48 text-muted-foreground gap-2">
                 <Loader2 className="h-5 w-5 animate-spin" />
                 <span>Caricamento lotti...</span>
               </div>
             ) : filteredGroupedBatches.length > 0 ? (
              filteredGroupedBatches.map((group) => {
                const showSecondaryKg = shouldShowSecondaryWeight({
                  unitOfMeasure: group.unitOfMeasure,
                  conversionFactor: group.conversionFactor,
                  rapportoKgMt: group.rapportoKgMt,
                  currentWeightKg: group.currentWeightKg,
                });
                return (
                <AccordionItem value={group.materialId} key={group.materialId} className="border rounded-lg bg-card shadow-sm">
                  <div className="flex items-center justify-between gap-3 pr-4">
                    <div className="flex-1 min-w-0">
                      <AccordionTrigger className="w-full p-4 hover:no-underline">
                        <div className="flex-1 text-left min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-lg truncate">{group.materialCode}</span>
                            <Badge variant="secondary">{group.lots.length} Lotti</Badge>
                          </div>
                          <p className="text-sm text-muted-foreground truncate">{group.materialDescription}</p>
                        </div>
                        <div className="text-right ml-4 shrink-0">
                          <p className="font-bold text-xl">{formatDisplayStock(group.currentStockUnits, group.unitOfMeasure)} <span className="text-sm font-normal text-muted-foreground">{group.unitOfMeasure.toUpperCase()}</span></p>
                          {showSecondaryKg && (
                            <p className="text-xs text-muted-foreground">({formatDisplayStock(group.currentWeightKg, 'kg')} KG)</p>
                          )}
                        </div>
                      </AccordionTrigger>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs"
                        onClick={() => setEditingBatchInfo({ material: group, batch: null })}
                      >
                        <PackagePlus className="mr-1.5 h-3.5 w-3.5" />
                        Carica Lotto
                      </Button>
                      <Button asChild variant="ghost" size="icon" className="h-8 w-8">
                        <Link
                          href={`/admin/raw-material-management?code=${encodeURIComponent(group.materialCode)}`}
                          title="Apri in Gestione Materie Prime"
                          aria-label={`Apri ${group.materialCode} in Gestione Materie Prime`}
                        >
                          <LinkIcon className="h-4 w-4 text-muted-foreground hover:text-primary" />
                        </Link>
                      </Button>
                    </div>
                  </div>
                  <AccordionContent className="p-0 border-t">
                    <div className="space-y-2 p-4 bg-muted/50">
                      {group.lots.length === 0 ? (
                        <div className="rounded-md border border-dashed bg-card px-4 py-6 text-center text-sm text-muted-foreground">
                          Nessun lotto caricato per questo materiale. Usa &quot;Carica Lotto&quot; per registrarne uno.
                        </div>
                      ) : group.lots.map((lotInfo) => {
                        const isLotHighlighted = shouldHighlightLotMatch(group.materialCode, lotInfo.lotto, searchTerm);
                        const hasLotNote = Boolean(String(lotInfo.lotNote ?? '').trim());
                        return (
                        <Collapsible
                          key={lotInfo.lotto}
                          className={cn(
                            "border rounded-md bg-card shadow-sm transition-colors",
                            hasLotNote && !isLotHighlighted && "border-orange-400/75 bg-orange-500/[0.06] ring-1 ring-orange-400/40 dark:border-orange-400/70 dark:bg-orange-500/10",
                            isLotHighlighted && !hasLotNote && "border-amber-500/80 bg-amber-500/10 ring-1 ring-amber-500/40 dark:border-amber-400/70 dark:bg-amber-500/15",
                            isLotHighlighted && hasLotNote && "border-orange-400/85 bg-orange-500/[0.08] ring-2 ring-amber-500/50 dark:border-orange-400/80 dark:bg-orange-500/15"
                          )}
                        >
                            <div className="flex items-center justify-between gap-2 pr-2">
                              <CollapsibleTrigger className="p-3 flex justify-between items-center flex-1 min-w-0 group hover:bg-accent/50 rounded-l-md">
                                <div className="flex items-center gap-4 min-w-0">
                                  <ChevronRight className="h-4 w-4 shrink-0 transition-transform duration-200 group-data-[state=open]:rotate-90" />
                                  <div className="text-left min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <p className="font-semibold font-mono">{lotInfo.lotto}</p>
                                      {isLotHighlighted && (
                                        <Badge variant="outline" className="text-[10px] h-4 px-1.5 border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300">
                                          Lotto cercato
                                        </Badge>
                                      )}
                                      {hasLotNote && (
                                        <Badge
                                          variant="outline"
                                          title={lotInfo.lotNote}
                                          className="text-[10px] h-5 px-2 gap-1 max-w-[240px] border-orange-400/80 bg-orange-500/15 text-orange-800 dark:text-orange-200 font-medium"
                                        >
                                          <StickyNote className="h-3 w-3 shrink-0" />
                                          <span className="truncate">{lotInfo.lotNote}</span>
                                        </Badge>
                                      )}
                                    </div>
                                    <p className="text-xs text-muted-foreground">
                                      Primo carico: {(() => {
                                        const d = parseRobustDate(lotInfo.firstLoadDate);
                                        return d ? format(d, 'dd/MM/yyyy') : 'N/D';
                                      })()}
                                    </p>
                                  </div>
                                </div>
                                <div className="text-right shrink-0 ml-3">
                                  <p className={cn("font-bold", lotInfo.available < 0 && "text-destructive")}>{formatDisplayStock(lotInfo.available, group.unitOfMeasure)} {group.unitOfMeasure.toUpperCase()}</p>
                                  <p className="text-xs text-muted-foreground">Carico: {formatDisplayStock(lotInfo.totalLoaded, group.unitOfMeasure)} | Scarico: {formatDisplayStock(lotInfo.totalWithdrawn, group.unitOfMeasure)}</p>
                                </div>
                              </CollapsibleTrigger>
                              <Button
                                type="button"
                                variant={hasLotNote ? "outline" : "ghost"}
                                size="icon"
                                title={hasLotNote ? `Visualizza / modifica nota: ${lotInfo.lotNote}` : "Aggiungi nota segnalazione"}
                                aria-label={hasLotNote ? `Modifica nota lotto ${lotInfo.lotto}` : `Aggiungi nota lotto ${lotInfo.lotto}`}
                                className={cn(
                                  "h-8 w-8 shrink-0",
                                  hasLotNote
                                    ? "border-orange-400/80 bg-orange-500/15 text-orange-700 hover:bg-orange-500/25 dark:text-orange-200"
                                    : "text-muted-foreground/60 hover:text-orange-600 hover:bg-orange-500/10"
                                )}
                                onClick={() => openLotNoteModal(group.materialId, group.materialCode, lotInfo.lotto, lotInfo.lotNote)}
                              >
                                <StickyNote className="h-4 w-4" />
                              </Button>
                            </div>
                            <CollapsibleContent>
                              <div className="border-t p-2">
                                <div className="flex justify-end p-2">
                                  <Button variant="outline" size="sm" onClick={() => handleOpenHistoryDialog(group, lotInfo.lotto)}>
                                    <History className="mr-2 h-4 w-4" />Storico Lotto
                                  </Button>
                                </div>
                                  <Table>
                                  <TableHeader>
                                    <TableRow>
                                      <TableHead>Data Carico</TableHead>
                                      <TableHead>Origine/DDT</TableHead>
                                      <TableHead>Carico Netto ({group.unitOfMeasure.toUpperCase()})</TableHead>
                                      <TableHead>Giacenza ({group.unitOfMeasure.toUpperCase()})</TableHead>
                                      <TableHead>Lordo (KG)</TableHead>
                                      <TableHead>Tara (KG)</TableHead>
                                      <TableHead className="text-right">Azioni</TableHead>
                                    </TableRow>
                                  </TableHeader>
                                  <TableBody>
                                    {lotInfo.batches.map(batch => {
                                      const isInvBatch = isInventoryManagedBatch(batch);
                                      const isReturn = !isInvBatch && (batch.isReturn || batch.type === 'CARICO_RIENTRO');
                                      const parsedBatchDate = parseRobustDate(batch.date);
                                      const tareInfo = formatBatchTareLabel({
                                        tareWeight: batch.tareWeight,
                                        tareName: batch.tareName,
                                      });

                                      return (
                                        <TableRow key={batch.id} className={cn(batch.isExhausted && "opacity-60 bg-muted/30")}>
                                          <TableCell className="text-xs">{parsedBatchDate ? format(parsedBatchDate, 'dd/MM/yyyy HH:mm', { locale: it }) : 'N/D'}</TableCell>
                                          <TableCell className="text-[10px] max-w-[180px]" title={batch.ddt}>
                                            <div className="flex items-center gap-1 flex-wrap">
                                              <span className="truncate">{batch.ddt}</span>
                                              {batch.purchaseOrderId && (
                                                <Badge variant="outline" className="text-[8px] h-3.5 px-1 font-mono text-muted-foreground">
                                                  PO: {batch.purchaseOrderId}
                                                </Badge>
                                              )}
                                              {isInvBatch && (
                                                <Badge variant="outline" className="text-[8px] h-3.5 px-1 border-indigo-400 text-indigo-600 dark:text-indigo-300">
                                                  RETT. INV.
                                                </Badge>
                                              )}
                                              {isReturn && (
                                                <Badge variant="secondary" className="text-[8px] h-3.5 px-1 bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950 dark:text-amber-300">
                                                  RIENTRO
                                                </Badge>
                                              )}
                                            </div>
                                          </TableCell>
                                          <TableCell className="font-mono font-bold">
                                            {formatDisplayStock(batch.netQuantity, group.unitOfMeasure)}
                                          </TableCell>
                                          <TableCell>
                                            <Badge variant={batch.isExhausted ? "secondary" : "outline"} className={cn("font-mono", !batch.isExhausted && "text-primary border-primary/30 bg-primary/5")}>
                                              {formatDisplayStock(batch.currentQuantity ?? 0, group.unitOfMeasure)}
                                            </Badge>
                                          </TableCell>
                                          <TableCell className="text-xs font-mono">{batch.grossWeight !== undefined && batch.grossWeight !== null ? `${Number(batch.grossWeight).toFixed(2)}` : '-'}</TableCell>
                                          <TableCell className="text-[10px] text-muted-foreground">
                                            <div className="flex flex-col">
                                              <span className="font-mono">{tareInfo.weightText}</span>
                                              {tareInfo.tareNameText && (
                                                <span className="text-[10px] text-foreground/80 truncate max-w-[110px]" title={tareInfo.tareNameText}>
                                                  {tareInfo.tareNameText}
                                                </span>
                                              )}
                                            </div>
                                          </TableCell>
                                          <TableCell className="text-right space-x-1">
                                            <Button variant="outline" size="icon" className="h-7 w-7" onClick={() => setEditingBatchInfo({material: group, batch: batch})}>
                                              <Edit className="h-3 w-3" />
                                            </Button>
                                            <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" onClick={() => setBatchToDelete({ materialId: group.materialId, batchId: batch.id })}>
                                              <Trash2 className="h-3 w-3" />
                                            </Button>
                                          </TableCell>
                                        </TableRow>
                                      );
                                    })}
                                  </TableBody>
                                </Table>
                              </div>
                            </CollapsibleContent>
                        </Collapsible>
                        );
                      })}
                    </div>
                  </AccordionContent>
                </AccordionItem>
                );
              })
            ) : (
              <div className="text-center py-10 text-muted-foreground">
                {searchTerm.trim().length < 2 && selectedTypeFilter === 'ALL'
                  ? "Digita almeno 2 caratteri o seleziona una tipologia per cercare."
                  : "Nessun lotto trovato."}
              </div>
            )}
          </Accordion>
        </CardContent>
      </Card>

      {editingBatchInfo && (
        <BatchFormDialog 
          isOpen={!!editingBatchInfo} 
          onClose={(refresh) => { setEditingBatchInfo(null); if(refresh) refreshData(); }} 
          material={editingBatchInfo.material} 
          batch={editingBatchInfo.batch} 
        />
      )}

      <AlertDialog open={!!batchToDelete} onOpenChange={(open) => !open && setBatchToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminare questo carico?</AlertDialogTitle>
            <AlertDialogDescription>L'azione è irreversibile e ridurrà lo stock attuale.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setBatchToDelete(null)}>Annulla</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteBatch} className="bg-destructive hover:bg-destructive/90">Sì, elimina</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={Boolean(lotNoteModal)}
        onOpenChange={(open) => {
          if (!open && !isSavingLotNote) setLotNoteModal(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <StickyNote className="h-5 w-5 text-orange-500" />
              Nota Segnalazione Lotto
            </DialogTitle>
            <DialogDescription>
              {lotNoteModal && (
                <>
                  <span className="font-mono font-bold text-foreground">{lotNoteModal.materialCode}</span>
                  {' · '}Lotto{' '}
                  <span className="font-mono font-bold text-foreground">{lotNoteModal.lotto}</span>
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="batch-lot-note-textarea">Testo nota</Label>
              <span className="text-[11px] text-muted-foreground font-mono">
                {lotNoteDraft.length}/500
              </span>
            </div>
            <Textarea
              id="batch-lot-note-textarea"
              rows={4}
              maxLength={500}
              value={lotNoteDraft}
              onChange={(e) => setLotNoteDraft(e.target.value)}
              placeholder="Es. attenzione spezzoni irregolari, spezzoni generici..."
            />
          </div>
          <DialogFooter className="flex items-center justify-between sm:justify-between gap-2">
            {lotNoteModal?.currentNote ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive border-destructive/40 hover:bg-destructive/10"
                disabled={isSavingLotNote}
                onClick={() => void handleSaveLotNote('')}
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                Elimina Nota
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setLotNoteModal(null)}
                disabled={isSavingLotNote}
              >
                Annulla
              </Button>
              <Button
                type="button"
                disabled={isSavingLotNote}
                onClick={() => void handleSaveLotNote()}
              >
                {isSavingLotNote && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Salva Nota
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isHistoryDialogOpen} onOpenChange={setIsHistoryDialogOpen}>
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Storico: {historyDialogData?.material.materialCode} {historyDialogData?.lotto && <span className="text-primary ml-2">{historyDialogData.lotto}</span>}</DialogTitle>
            {historySummary && historyDialogData && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-muted-foreground">
                    Carico: <strong className="text-green-600 font-mono">{formatDisplayStock(historySummary.totalLoaded, historyDialogData.material.unitOfMeasure)} {historyDialogData.material.unitOfMeasure.toUpperCase()}</strong>
                  </span>
                  <span className="text-muted-foreground">
                    Scarico: <strong className="text-destructive font-mono">{formatDisplayStock(historySummary.totalWithdrawn, historyDialogData.material.unitOfMeasure)} {historyDialogData.material.unitOfMeasure.toUpperCase()}</strong>
                  </span>
                  <span className="text-muted-foreground">
                    Saldo: <strong className={cn("font-mono", historySummary.hasFifoDeficit ? "text-destructive" : "text-primary")}>{formatDisplayStock(historySummary.balance, historyDialogData.material.unitOfMeasure)} {historyDialogData.material.unitOfMeasure.toUpperCase()}</strong>
                  </span>
                  {historySummary.hasFifoDeficit && (
                    <Badge variant="destructive" className="text-[10px]">Deficit storico FIFO</Badge>
                  )}
                </div>
                {historySummary.cancelledCount > 0 && (
                  <label className="flex items-center gap-2 cursor-pointer select-none text-muted-foreground">
                    <Checkbox
                      checked={showCancelledHistory}
                      onCheckedChange={(v) => setShowCancelledHistory(Boolean(v))}
                    />
                    <span>Mostra storni ({historySummary.cancelledCount})</span>
                  </label>
                )}
              </div>
            )}
          </DialogHeader>
          <ScrollArea className="max-h-[60vh]">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Data</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Descrizione</TableHead>
                  <TableHead className="text-right">Quantità</TableHead>
                  <TableHead className="text-right">Azioni</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isHistoryLoading ? (
                  <TableRow><TableCell colSpan={5} className="h-24 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></TableCell></TableRow>
                ) : historySummary && historySummary.movements.length > 0 ? (
                  historySummary.movements.map(mov => {
                    const parsedDate = parseRobustDate(mov.dateIso);
                    const isCheck = mov.kind === 'INVENTORY_CHECK';
                    const isPositive = mov.signedQuantity >= 0;
                    const badgeClass =
                      isCheck
                        ? 'bg-cyan-100 text-cyan-800 border-cyan-300 dark:bg-cyan-950 dark:text-cyan-300'
                        : mov.kind === 'RIENTRO'
                          ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950 dark:text-amber-300'
                          : mov.kind === 'RETTIFICA_INVENTARIO_POS' || mov.kind === 'RETTIFICA_INVENTARIO_NEG'
                            ? 'bg-indigo-100 text-indigo-800 border-indigo-300 dark:bg-indigo-950 dark:text-indigo-300'
                            : mov.kind === 'AGGIUSTAMENTO_POS' || mov.kind === 'AGGIUSTAMENTO_NEG'
                              ? 'bg-sky-100 text-sky-800 border-sky-300 dark:bg-sky-950 dark:text-sky-300'
                              : '';
                    return (
                      <TableRow key={`${mov.sourceType}-${mov.id}`} className={cn(mov.isCancelled && "opacity-50 line-through", isCheck && "bg-cyan-500/5")}>
                        <TableCell className="text-xs whitespace-nowrap">
                          {parsedDate ? format(parsedDate, 'dd/MM/yyyy HH:mm', { locale: it }) : 'N/D'}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1 flex-wrap">
                            <Badge
                              variant={mov.kind === 'SCARICO' || mov.kind === 'RETTIFICA_INVENTARIO_NEG' ? 'destructive' : (mov.kind === 'CARICO' ? 'default' : 'secondary')}
                              className={badgeClass}
                            >
                              {mov.badgeLabel}
                            </Badge>
                            {isCheck && (
                              <Badge variant="outline" className="text-[10px] border-cyan-400/50 text-cyan-700 dark:text-cyan-300">Allineato</Badge>
                            )}
                            {mov.isCancelled && (
                              <Badge variant="outline" className="text-[10px]">Stornato</Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs whitespace-normal break-words max-w-md" title={mov.description}>{mov.description}</TableCell>
                        <TableCell className={cn("text-right font-mono font-bold whitespace-nowrap", isCheck ? 'text-cyan-700 dark:text-cyan-300' : isPositive ? 'text-green-600' : 'text-destructive')}>
                          {!isCheck && isPositive ? '+' : ''}{formatDisplayStock(mov.signedQuantity, mov.unit.toLowerCase())} {mov.unit}
                        </TableCell>
                        <TableCell className="text-right">
                          {mov.canDelete && (
                            <Button 
                              variant="ghost" 
                              size="icon" 
                              className="text-destructive" 
                              onClick={() => {
                                if (mov.sourceType === 'batch') {
                                  setBatchToDelete({ materialId: historyDialogData!.material.materialId, batchId: mov.id });
                                } else {
                                  setWithdrawalToDelete(mov.id);
                                }
                                setIsHistoryDialogOpen(false);
                              }}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                ) : (
                  <TableRow><TableCell colSpan={5} className="h-24 text-center text-muted-foreground">Nessun movimento registrato.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </ScrollArea>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Chiudi</Button></DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!withdrawalToDelete} onOpenChange={(open) => !open && setWithdrawalToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Eliminare scarico e ripristinare stock?</AlertDialogTitle>
            <AlertDialogDescription>L'operazione è definitiva.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setWithdrawalToDelete(null)}>Annulla</AlertDialogCancel>
            <AlertDialogAction onClick={handleDeleteWithdrawal} className="bg-destructive">Sì, elimina e ripristina</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
