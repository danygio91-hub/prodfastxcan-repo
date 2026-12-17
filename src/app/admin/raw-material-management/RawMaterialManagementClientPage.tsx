
"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import * as XLSX from 'xlsx';
import * as z from 'zod';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useToast } from '@/hooks/use-toast';
import { format, parseISO } from 'date-fns';
import { useAuth } from '@/components/auth/AuthProvider';
import { getMaterialTypeBadgeClasses, getMaterialTypeDotClasses } from '@/lib/material-type-colors';
import PurchaseOrderDrawer from '@/components/admin/PurchaseOrderDrawer';
import { useMasterData } from '@/contexts/MasterDataProvider';

import {
  type InventoryRecord,
  type MaterialWithdrawal,
  type RawMaterial,
  type RawMaterialType,
  type ScrapRecord,
} from '@/types';
import { buildMaterialHistoryMovements } from '@/lib/material-history-utils';
import { isMaterialCriticalOrLowStock } from '@/lib/batch-view-utils';
import { Checkbox } from '@/components/ui/checkbox';

import {
  saveRawMaterial,
  deleteRawMaterial,
  getMaterialWithdrawalsForMaterial,
  getMaterialInventoryChecks,
  getScrapsForMaterial,
  searchMaterialsAndGetStatus,
  type MaterialStatus,
  getMaterialCommitmentDetails,
  type CommitmentDetail,
  getMaterialOrderedDetails,
  type OrderedDetail,
  adjustRawMaterialStock,
  validateRawMaterialsImport,
  bulkUpdateRawMaterials,
  getBatchesForReturn,
  returnMaterialToBatch
} from './actions';
import {
  buildRawMaterialsTemplateWorkbook,
  type RawMaterialsValidationReport,
} from '@/lib/raw-material-import-utils';
import { parseItalianDecimal } from '@/lib/article-import-utils';
import { findMaterialTypeConfig, type GlobalSettings } from '@/lib/settings-types';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogClose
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
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator
} from "@/components/ui/dropdown-menu";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from '@/components/ui/textarea';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Boxes,
  PlusCircle,
  MoreVertical,
  History,
  Search,
  ArrowUpCircle,
  ArrowDownCircle,
  Loader2,
  Truck,
  Copy,
  Calendar,
  ClipboardList,
  Edit,
  Trash2,
  PackagePlus,
  TestTube,
  Save,
  Send,
  Upload,
  FileSpreadsheet,
  XCircle,
  RefreshCcw,
  AlertTriangle,
  Package
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn, parseRobustDate } from '@/lib/utils';
import { formatDisplayStock } from '@/lib/utils';
import BatchFormDialog from '../batch-management/BatchFormDialog';
import { type GroupedBatches } from '../batch-management/actions';
import { useDebounce } from '../../../hooks/use-debounce';

const optionalDecimalTextSchema = z
  .string()
  .optional()
  .nullable()
  .refine((val) => {
    const p = parseItalianDecimal(val);
    return p.isEmpty || (p.valid && p.value !== null && p.value >= 0);
  }, 'Inserisci un numero valido >= 0 (es. 0,54 o 0.54).');

const rawMaterialFormSchema = z.object({
  id: z.string().optional(),
  code: z.string().trim().min(2, 'Il codice deve avere almeno 2 caratteri.'),
  type: z.string().min(1, 'Seleziona una tipologia.'),
  description: z.string().trim().min(3, 'La descrizione è obbligatoria (minimo 3 caratteri).'),
  unitOfMeasure: z.string().min(1, 'Seleziona un\'unità di misura.'),
  conversionValue: optionalDecimalTextSchema,
  minStockLevel: optionalDecimalTextSchema,
  reorderLot: optionalDecimalTextSchema,
  leadTimeDays: optionalDecimalTextSchema,
});

function ScrapsDialog({ isOpen, onOpenChange, material }: { isOpen: boolean, onOpenChange: (open: boolean) => void, material: RawMaterial | null }) {
  const [scraps, setScraps] = useState<ScrapRecord[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (isOpen && material) {
      setIsLoading(true);
      getScrapsForMaterial(material.id)
        .then(setScraps)
        .finally(() => setIsLoading(false));
    }
  }, [isOpen, material]);

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Storico Scarti: {material?.code}</DialogTitle>
        </DialogHeader>
        <ScrollArea className="max-h-[60vh] mt-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Data</TableHead>
                <TableHead>Commessa</TableHead>
                <TableHead>Q.tà Scartata</TableHead>
                <TableHead>Operatore</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow>
                  <TableCell colSpan={4} className="text-center h-24">
                    <Loader2 className="h-6 w-6 animate-spin mx-auto text-primary" />
                  </TableCell>
                </TableRow>
              ) : scraps.length > 0 ? (
                scraps.map(s => (
                  <TableRow key={s.id}>
                    <TableCell>{format(parseISO(s.declaredAt), 'dd/MM/yyyy HH:mm')}</TableCell>
                    <TableCell>{s.jobOrderCode}</TableCell>
                    <TableCell>{s.scrappedQuantity} pz</TableCell>
                    <TableCell>{s.operatorName}</TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className="text-center h-24">Nessuno scarto registrato.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

function ReturnMaterialDialog({ isOpen, onOpenChange, material, onConfirm }: { isOpen: boolean, onOpenChange: (open: boolean) => void, material: RawMaterial | null, onConfirm: () => void }) {
  const { toast } = useToast();
  const [isPending, setIsPending] = useState(false);
  const [lots, setLots] = useState<any[]>([]);
  const [isLoadingLots, setIsLoadingLots] = useState(false);

  useEffect(() => {
    if (isOpen && material) {
      setIsLoadingLots(true);
      getBatchesForReturn(material.id)
        .then(setLots)
        .finally(() => setIsLoadingLots(false));
    }
  }, [isOpen, material]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    setIsPending(true);
    const result = await returnMaterialToBatch(formData);
    toast({ title: result.message, variant: result.success ? "default" : "destructive" });
    if (result.success) {
      onConfirm();
      onOpenChange(false);
    }
    setIsPending(false);
  };

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reso da Produzione: {material?.code}</DialogTitle>
          <DialogDescription>Re-immetti a stock materiale avanzato su un lotto esistente.</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-4">
          <input type="hidden" name="materialId" value={material?.id || ''} />
          
          <div className="space-y-2">
            <Label>Seleziona Lotto da Rimpinguare</Label>
            <Select name="lotto" required>
              <SelectTrigger>
                <SelectValue placeholder={isLoadingLots ? "Caricamento lotti..." : "Scegli lotto..."} />
              </SelectTrigger>
              <SelectContent>
                {lots.map(l => (
                  <SelectItem key={l.lotto} value={l.lotto}>
                    {l.lottoLabel} (Residuo: {formatDisplayStock(l.available, material?.unitOfMeasure || 'n')} {(material?.unitOfMeasure || '').toUpperCase()})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Quantità da Rendere</Label>
              <Input type="number" step="any" name="returnedQuantity" required onWheel={(e) => e.currentTarget.blur()} />
            </div>
            <div className="space-y-2">
              <Label>Unità</Label>
              <Select name="returnUnits" defaultValue={material?.unitOfMeasure || 'n'}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="n">PZ</SelectItem>
                  <SelectItem value="mt">MT</SelectItem>
                  <SelectItem value="kg">KG</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-2">
            <Label>Note / Causale Reso</Label>
            <Input name="notes" placeholder="Esempio: Avanzo di produzione ODL 123" />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Annulla</Button>
            <Button type="submit" disabled={isPending || isLoadingLots}>
              {isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowUpCircle className="mr-2 h-4 w-4" />}
              Conferma Reso
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface RawMaterialManagementClientPageProps {
  globalSettings: GlobalSettings;
}

export default function RawMaterialManagementClientPage({
  globalSettings,
}: RawMaterialManagementClientPageProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const codeFromUrl = searchParams.get('code');

  const [searchTerm, setSearchTerm] = useState(codeFromUrl || '');
  const debouncedSearchTerm = useDebounce(searchTerm, 600);
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<string>('ALL');
  const [onlyCritical, setOnlyCritical] = useState(false);
  const [isOrdersDrawerOpen, setIsOrdersDrawerOpen] = useState(false);

  const [isPending, setIsPending] = useState(false);
  const [isCommitmentDialogOpen, setIsCommitmentDialogOpen] = useState(false);
  const [commitmentDetails, setCommitmentDetails] = useState<CommitmentDetail[]>([]);
  const [isLoadingCommitment, setIsLoadingCommitment] = useState(false);
  const [activeMaterialForDetails, setActiveMaterialForDetails] = useState<string | null>(null);
  const [activeMaterialUomForDetails, setActiveMaterialUomForDetails] = useState<string>('n');

  const [isOrderedDialogOpen, setIsOrderedDialogOpen] = useState(false);
  const [orderedDetails, setOrderedDetails] = useState<OrderedDetail[]>([]);
  const [isLoadingOrdered, setIsLoadingOrdered] = useState(false);
  const [activeMaterialForOrderedDetails, setActiveMaterialForOrderedDetails] = useState<string | null>(null);

  const [materialToDelete, setMaterialToDelete] = useState<RawMaterial | null>(null);
  const [rawMaterials, setRawMaterials] = useState<RawMaterial[]>([]);
  const [materialStatus, setMaterialStatus] = useState<MaterialStatus[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [isHistoryDialogOpen, setIsHistoryDialogOpen] = useState(false);
  const [isScrapsDialogOpen, setIsScrapsDialogOpen] = useState(false);
  const [isBatchDialogOpen, setIsBatchDialogOpen] = useState(false);
  const [isAdjustStockDialogOpen, setIsAdjustStockDialogOpen] = useState(false);
  const [isReturnDialogOpen, setIsReturnDialogOpen] = useState(false);
  const [selectedMaterial, setSelectedMaterial] = useState<RawMaterial | null>(null);
  const [historyWithdrawals, setHistoryWithdrawals] = useState<MaterialWithdrawal[]>([]);
  const [historyInventoryRecords, setHistoryInventoryRecords] = useState<InventoryRecord[]>([]);
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [showCancelledHistory, setShowCancelledHistory] = useState(false);
  const [importReport, setImportReport] = useState<RawMaterialsValidationReport | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { user } = useAuth();
  const { globalSettings: masterGlobalSettings, refreshMasterData } = useMasterData();
  const effectiveGlobalSettings = masterGlobalSettings ?? globalSettings;

  const { toast } = useToast();

  const firstConfiguredType = effectiveGlobalSettings.rawMaterialTypes[0];

  const form = useForm<z.infer<typeof rawMaterialFormSchema>>({
    resolver: zodResolver(rawMaterialFormSchema),
    defaultValues: {
      id: undefined,
      code: '',
      description: '',
      type: firstConfiguredType?.id || '',
      unitOfMeasure: firstConfiguredType?.defaultUnit || effectiveGlobalSettings.unitsOfMeasure[0] || 'n',
      conversionValue: '',
      minStockLevel: '',
      reorderLot: '',
      leadTimeDays: '',
    },
  });

  const watchedType = form.watch('type');
  const watchedUOM = form.watch('unitOfMeasure');

  const typeConfig = useMemo(
    () => findMaterialTypeConfig(watchedType, effectiveGlobalSettings),
    [watchedType, effectiveGlobalSettings]
  );

  // Change default unit when type changes (only for new items)
  useEffect(() => {
    if (!form.getValues('id') && typeConfig) {
      form.setValue('unitOfMeasure', typeConfig.defaultUnit);
      if (!typeConfig.hasConversion) {
        form.setValue('conversionValue', '');
      }
    }
  }, [typeConfig, form]);

  const openCreateMaterialDialog = useCallback(() => {
    const firstType = effectiveGlobalSettings.rawMaterialTypes[0];
    setSelectedMaterial(null);
    form.reset({
      id: undefined,
      code: '',
      description: '',
      type: firstType?.id || '',
      unitOfMeasure: firstType?.defaultUnit || effectiveGlobalSettings.unitsOfMeasure[0] || 'n',
      conversionValue: '',
      minStockLevel: '',
      reorderLot: '',
      leadTimeDays: '',
    });
    setIsEditDialogOpen(true);
  }, [effectiveGlobalSettings, form]);

  const openEditMaterialDialog = useCallback((m: RawMaterial) => {
    const cfg = findMaterialTypeConfig(m.type, effectiveGlobalSettings);
    const conv =
      m.unitOfMeasure === 'mt'
        ? (m.rapportoKgMt ?? m.conversionFactor)
        : (m.conversionFactor ?? m.rapportoKgMt);
    setSelectedMaterial(m);
    form.reset({
      id: m.id,
      code: m.code || '',
      description: m.description || '',
      type: cfg?.id || m.type || '',
      unitOfMeasure: m.unitOfMeasure || cfg?.defaultUnit || 'n',
      conversionValue: conv !== null && conv !== undefined ? String(conv) : '',
      minStockLevel: m.minStockLevel !== null && m.minStockLevel !== undefined ? String(m.minStockLevel) : '',
      reorderLot: m.reorderLot !== null && m.reorderLot !== undefined ? String(m.reorderLot) : '',
      leadTimeDays: m.leadTimeDays !== null && m.leadTimeDays !== undefined ? String(m.leadTimeDays) : '',
    });
    setIsEditDialogOpen(true);
  }, [effectiveGlobalSettings, form]);

  const trimmedDebouncedSearch = debouncedSearchTerm.trim();
  const lastQueryKeyRef = useRef<string>(`${trimmedDebouncedSearch}::${selectedTypeFilter}`);
  const lastCompletedFetchKeyRef = useRef<string | null>(null);

  const refreshData = useCallback(async () => {
    const currentSearch = trimmedDebouncedSearch;
    const currentType = selectedTypeFilter;
    const queryKey = `${currentSearch}::${currentType}`;
    lastQueryKeyRef.current = queryKey;
    lastCompletedFetchKeyRef.current = queryKey;
    setIsSearching(true);

    try {
      const result = await searchMaterialsAndGetStatus(currentSearch, undefined, currentType);

      // Staleness guard
      if (queryKey === lastQueryKeyRef.current) {
        setRawMaterials(result.materials);
        setMaterialStatus(result.status);
        setHasMore(result.hasMore ?? (result.materials.length >= 50));
        setIsSearching(false);
      }
    } catch (error) {
      if (queryKey === lastQueryKeyRef.current) {
        if (lastCompletedFetchKeyRef.current === queryKey) {
          lastCompletedFetchKeyRef.current = null;
        }
        setIsSearching(false);
        toast({ variant: 'destructive', title: 'Errore', description: 'Magazzino non caricato.' });
      }
    }
  }, [trimmedDebouncedSearch, selectedTypeFilter, toast]);

  const handleSilentOrdersChanged = useCallback(async () => {
    const currentSearch = trimmedDebouncedSearch;
    const currentType = selectedTypeFilter;
    const queryKey = `${currentSearch}::${currentType}`;
    try {
      const result = await searchMaterialsAndGetStatus(currentSearch, undefined, currentType);
      if (queryKey === lastQueryKeyRef.current) {
        setRawMaterials(result.materials);
        setMaterialStatus(result.status);
        setHasMore(result.hasMore ?? (result.materials.length >= 50));
      }
    } catch {
      // Refresh silenzioso: non disturba il flusso del cassetto laterale aperto
    }
  }, [trimmedDebouncedSearch, selectedTypeFilter]);

  const handleLoadMore = async () => {
    if (rawMaterials.length === 0) return;
    setIsLoadingMore(true);
    try {
      const lastCode = rawMaterials[rawMaterials.length - 1].code;
      const result = await searchMaterialsAndGetStatus(trimmedDebouncedSearch, lastCode, selectedTypeFilter);
      setRawMaterials(prev => {
        const newIds = new Set(result.materials.map((m: RawMaterial) => m.id));
        const filteredPrev = prev.filter(m => !newIds.has(m.id));
        return [...filteredPrev, ...result.materials];
      });
      setMaterialStatus(prev => {
        const newIds = new Set(result.status.map((s: MaterialStatus) => s.id));
        return [...prev.filter(s => !newIds.has(s.id)), ...result.status];
      });
      setHasMore(result.hasMore ?? (result.materials.length >= 50));
    } catch (e) {}
    setIsLoadingMore(false);
  };

  useEffect(() => {
    const queryKey = `${trimmedDebouncedSearch}::${selectedTypeFilter}`;
    if (lastCompletedFetchKeyRef.current === queryKey) {
      return;
    }
    void refreshData();
  }, [trimmedDebouncedSearch, selectedTypeFilter, refreshData]);

  const onEditSubmit = async (values: z.infer<typeof rawMaterialFormSchema>) => {
    const formData = new FormData();
    if (values.id) formData.append('id', values.id);
    formData.append('code', values.code.trim().toUpperCase());
    formData.append('description', values.description.trim());
    formData.append('type', values.type);
    formData.append('unitOfMeasure', values.unitOfMeasure);

    const appendParsedNumber = (field: string, raw: string | null | undefined) => {
      const parsed = parseItalianDecimal(raw);
      if (!parsed.isEmpty && parsed.valid && parsed.value !== null) {
        formData.append(field, String(parsed.value));
      }
    };

    appendParsedNumber('conversionValue', values.conversionValue);
    appendParsedNumber('minStockLevel', values.minStockLevel);
    appendParsedNumber('reorderLot', values.reorderLot);
    appendParsedNumber('leadTimeDays', values.leadTimeDays);

    setIsPending(true);
    try {
      const res = await saveRawMaterial(formData);
      toast({ title: res.message, variant: res.success ? "default" : "destructive" });
      if (res.success) {
        setIsEditDialogOpen(false);
        await Promise.all([refreshData(), refreshMasterData()]);
      }
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Errore',
        description: err?.message || 'Impossibile salvare la materia prima.',
      });
    } finally {
      setIsPending(false);
    }
  };

  const handleOpenHistoryDialog = async (material: RawMaterial) => {
    setSelectedMaterial(material);
    setHistoryWithdrawals([]);
    setHistoryInventoryRecords([]);
    setShowCancelledHistory(false);
    setIsHistoryDialogOpen(true);
    setIsHistoryLoading(true);
    try {
      const [withdrawals, invChecks] = await Promise.all([
        getMaterialWithdrawalsForMaterial(material.id),
        getMaterialInventoryChecks(material.id),
      ]);
      setHistoryWithdrawals(withdrawals);
      setHistoryInventoryRecords(invChecks);
    } catch (error) {
      toast({ variant: 'destructive', title: 'Errore storico' });
    } finally {
      setIsHistoryLoading(false);
    }
  };

  const materialHistorySummary = useMemo(() => {
    if (!selectedMaterial || !isHistoryDialogOpen) return null;
    return buildMaterialHistoryMovements({
      batches: selectedMaterial.batches,
      withdrawals: historyWithdrawals,
      inventoryRecords: historyInventoryRecords,
      unitOfMeasure: selectedMaterial.unitOfMeasure,
      materialType: selectedMaterial.type,
      conversionFactor: selectedMaterial.conversionFactor,
      rapportoKgMt: selectedMaterial.rapportoKgMt,
      globalSettings: effectiveGlobalSettings,
      includeCancelled: showCancelledHistory,
    });
  }, [selectedMaterial, isHistoryDialogOpen, historyWithdrawals, historyInventoryRecords, effectiveGlobalSettings, showCancelledHistory]);

  const handleOpenCommitmentDetails = async (code: string, uom?: string) => {
    setActiveMaterialForDetails(code);
    setActiveMaterialUomForDetails(uom || 'n');
    setIsLoadingCommitment(true);
    setIsCommitmentDialogOpen(true);
    try { const details = await getMaterialCommitmentDetails(code); setCommitmentDetails(details); }
    catch (e) { toast({ variant: 'destructive', title: "Errore impegni" }); setIsCommitmentDialogOpen(false); }
    finally { setIsLoadingCommitment(false); }
  };

  const displayedMaterials = useMemo(() => {
    if (!onlyCritical) return rawMaterials;
    return rawMaterials.filter((m) => {
      const s = materialStatus.find((st) => st.id === m.id);
      return isMaterialCriticalOrLowStock({
        stock: s ? s.stock : m.currentStockUnits,
        disponibile: s ? s.disponibile : m.currentStockUnits,
        minStockLevel: m.minStockLevel,
      });
    });
  }, [rawMaterials, materialStatus, onlyCritical]);

  const handleOpenOrderedDetails = async (code: string) => {
    setActiveMaterialForOrderedDetails(code); setIsLoadingOrdered(true); setIsOrderedDialogOpen(true);
    try { const details = await getMaterialOrderedDetails(code); setOrderedDetails(details); }
    catch (e) { toast({ variant: 'destructive', title: "Errore ordini" }); setIsOrderedDialogOpen(false); }
    finally { setIsLoadingOrdered(false); }
  };

  const groupedBatchMaterial: GroupedBatches | null = useMemo(() => {
    if (!selectedMaterial) return null;
    return {
      materialId: selectedMaterial.id,
      materialCode: selectedMaterial.code,
      materialDescription: selectedMaterial.description,
      unitOfMeasure: selectedMaterial.unitOfMeasure,
      conversionFactor: selectedMaterial.conversionFactor ?? undefined,
      rapportoKgMt: selectedMaterial.rapportoKgMt ?? undefined,
      currentStockUnits: selectedMaterial.currentStockUnits,
      currentWeightKg: selectedMaterial.currentWeightKg,
      lots: [],
    };
  }, [selectedMaterial]);

  const onAdjustStock = async (newStock: number) => {
    if (!selectedMaterial) return;
    setIsPending(true);
    const res = await adjustRawMaterialStock(selectedMaterial.id, newStock);
    toast({ title: res.message, variant: res.success ? "default" : "destructive" });
    if (res.success) {
      refreshData();
      setIsAdjustStockDialogOpen(false);
    }
    setIsPending(false);
  };

  return (
    <>
      <div className="space-y-6">
        <header><h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3"><Boxes className="h-8 w-8 text-primary" />Gestione Materie Prime</h1></header>
        <Card>
              <CardHeader>
                <div className="flex justify-between items-start flex-wrap gap-4">
                  <div className="space-y-1"><CardTitle>Magazzino Live</CardTitle><CardDescription>Giacenze ricalcolate.</CardDescription></div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="relative w-full sm:w-auto"><Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" /><Input placeholder="Cerca..." className="pl-9 w-full sm:w-56" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} /></div>
                    <Select value={selectedTypeFilter} onValueChange={setSelectedTypeFilter}>
                      <SelectTrigger className="w-full sm:w-[190px] h-9">
                        <SelectValue placeholder="Tutte le tipologie" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ALL">Tutte le tipologie</SelectItem>
                        {effectiveGlobalSettings.rawMaterialTypes.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            <span className="inline-flex items-center gap-2">
                              <span
                                className={cn(
                                  "h-2 w-2 rounded-full shrink-0",
                                  getMaterialTypeDotClasses(t.id, effectiveGlobalSettings.rawMaterialTypes)
                                )}
                              />
                              <span>{t.label}</span>
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant={onlyCritical ? 'default' : 'outline'}
                      size="sm"
                      className={cn(
                        "h-9",
                        onlyCritical && "bg-amber-600 hover:bg-amber-700 text-white border-amber-600"
                      )}
                      onClick={() => setOnlyCritical((prev) => !prev)}
                    >
                      <AlertTriangle className="mr-1.5 h-3.5 w-3.5" />
                      Solo Sottoscorta / Critici
                    </Button>
                    <input 
                      type="file" 
                      ref={fileInputRef} 
                      className="hidden" 
                      accept=".xlsx, .xls" 
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file || !user) return;
                        setIsImporting(true);
                        try {
                          const buffer = await file.arrayBuffer();
                          const workbook = XLSX.read(buffer, { type: 'array' });
                          const json = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { raw: true, defval: '' }) as Record<string, any>[];
                          const report = await validateRawMaterialsImport(json, user.uid);
                          setImportReport(report);
                        } catch (err) {
                          toast({ variant: 'destructive', title: 'Errore', description: 'Impossibile validare il file Excel.' });
                        } finally {
                          setIsImporting(false);
                          if (fileInputRef.current) fileInputRef.current.value = '';
                        }
                      }}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const wb = buildRawMaterialsTemplateWorkbook(effectiveGlobalSettings);
                        XLSX.writeFile(wb, 'Template_Import_Materie_Prime.xlsx');
                      }}
                    >
                      <FileSpreadsheet className="mr-2 h-4 w-4" />
                      Scarica Template Excel
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} disabled={isImporting}>
                      {isImporting ? <Loader2 className="mr-2 h-3 w-4 animate-spin" /> : <Upload className="mr-2 h-3 w-4" />}
                      Importa Excel
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setIsOrdersDrawerOpen(true)}>
                      <Truck className="mr-2 h-4 w-4" /> Ordini
                    </Button>
                    <Button onClick={openCreateMaterialDialog} size="sm"><PlusCircle className="mr-2 h-4 w-4" /> Aggiungi</Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader><TableRow><TableHead>Codice</TableHead><TableHead>Descrizione</TableHead><TableHead>Tipologia</TableHead><TableHead>UOM</TableHead><TableHead>Stock</TableHead><TableHead>Sottoscorta</TableHead><TableHead>Impegnato</TableHead><TableHead>Disponibile</TableHead><TableHead>Ordinato</TableHead><TableHead className="text-right">Azioni</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {isSearching ? (
                        <TableRow><TableCell colSpan={10} className="text-center h-32"><Loader2 className="h-8 w-8 animate-spin mx-auto" /></TableCell></TableRow>
                      ) : displayedMaterials.length === 0 ? (
                        <TableRow><TableCell colSpan={10} className="text-center h-24 text-muted-foreground text-sm">Nessun materiale trovato.</TableCell></TableRow>
                      ) : (displayedMaterials.map((m) => {
                        const s = materialStatus.find(st => st.id === m.id);
                        const matTypeCfg = findMaterialTypeConfig(m.type, effectiveGlobalSettings);
                        return (
                          <TableRow key={m.id}>
                            <TableCell className="font-bold">{m.code}</TableCell>
                            <TableCell className="truncate max-w-[200px] text-xs text-muted-foreground">{m.description}</TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                className={cn(
                                  "text-[10px] font-semibold whitespace-nowrap border",
                                  getMaterialTypeBadgeClasses(m.type, effectiveGlobalSettings.rawMaterialTypes)
                                )}
                              >
                                {matTypeCfg?.label || m.type || 'N/D'}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-xs font-medium text-muted-foreground uppercase">{m.unitOfMeasure}</TableCell>
                            <TableCell className="font-semibold">{formatDisplayStock(s ? s.stock : m.currentStockUnits, m.unitOfMeasure)}</TableCell>
                            <TableCell className="text-xs text-muted-foreground">{m.minStockLevel ? formatDisplayStock(m.minStockLevel, m.unitOfMeasure) : '-'}</TableCell>
                            <TableCell><button onClick={() => handleOpenCommitmentDetails(m.code, m.unitOfMeasure)} className="text-amber-600 hover:underline">{s ? formatDisplayStock(s.impegnato, s.unitOfMeasure) : '-'}</button></TableCell>
                            <TableCell className={cn("font-bold", s && s.disponibile < 0 ? 'text-destructive' : 'text-green-600')}>{s ? formatDisplayStock(s.disponibile, s.unitOfMeasure) : '-'}</TableCell>
                            <TableCell><button onClick={() => handleOpenOrderedDetails(m.code)} className="text-blue-600 hover:underline">{s && s.ordinato > 0 ? formatDisplayStock(s.ordinato, s.unitOfMeasure) : '-'}</button></TableCell>
                          <TableCell className="text-right"><DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon"><MoreVertical className="h-4 w-4" /></Button></DropdownMenuTrigger><DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => openEditMaterialDialog(m)}><Edit className="mr-2 h-4 w-4" /> Modifica</DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => {
                                const code = (m.code || '').trim();
                                if (code) {
                                  router.push(`/admin/batch-management?code=${encodeURIComponent(code)}`);
                                }
                              }}
                            >
                              <Package className="mr-2 h-4 w-4" /> Vedi Lotti
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => { setSelectedMaterial(m); setIsBatchDialogOpen(true); }}><PackagePlus className="mr-2 h-4 w-4" /> Carica</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => { setSelectedMaterial(m); setIsReturnDialogOpen(true); }} className="text-teal-600 focus:text-teal-700 focus:bg-teal-50"><ArrowUpCircle className="mr-2 h-4 w-4" /> Reso Merce</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => { setSelectedMaterial(m); setIsAdjustStockDialogOpen(true); }}><History className="mr-2 h-4 w-4 text-amber-600" /> <span className="text-amber-600">Aggiusta Stock</span></DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => handleOpenHistoryDialog(m)}><History className="mr-2 h-4 w-4" /> Storico</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => { setSelectedMaterial(m); setIsScrapsDialogOpen(true); }}><TestTube className="mr-2 h-4 w-4" /> Scarti</DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => setMaterialToDelete(m)} className="text-destructive"><Trash2 className="mr-2 h-4 w-4" /> Elimina</DropdownMenuItem>
                          </DropdownMenuContent></DropdownMenu></TableCell>
                        </TableRow>
                      )
                    })
                    )}
                    </TableBody>
                  </Table>
                  {hasMore && !isSearching && (
                      <div className="p-4 flex justify-center border-t">
                          <Button variant="outline" onClick={handleLoadMore} disabled={isLoadingMore}>
                              {isLoadingMore && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                              Carica Altri
                          </Button>
                      </div>
                  )}
                </div>
              </CardContent>
        </Card>
      </div>

      <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader><DialogTitle>Anagrafica Materia Prima</DialogTitle></DialogHeader>
          <Form {...form}><form onSubmit={form.handleSubmit(onEditSubmit)} className="space-y-4 py-4">
            <FormField control={form.control} name="code" render={({ field }) => (<FormItem><FormLabel>Codice</FormLabel><FormControl><Input {...field} /></FormControl><FormMessage /></FormItem>)} />
            <FormField control={form.control} name="description" render={({ field }) => (<FormItem><FormLabel>Descrizione</FormLabel><FormControl><Textarea {...field} /></FormControl><FormMessage /></FormItem>)} />
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="type"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Tipo</FormLabel>
                    <Select
                      onValueChange={(val) => {
                        field.onChange(val);
                        const nextCfg = findMaterialTypeConfig(val, effectiveGlobalSettings);
                        if (nextCfg) {
                          if (!form.getValues('id')) {
                            form.setValue('unitOfMeasure', nextCfg.defaultUnit, { shouldValidate: true });
                          }
                          if (!nextCfg.hasConversion) {
                            form.setValue('conversionValue', '');
                          }
                        }
                      }}
                      value={field.value}
                    >
                      <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                      <SelectContent>
                        {effectiveGlobalSettings.rawMaterialTypes.map(t => (
                          <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="unitOfMeasure"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>UOM</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl><SelectTrigger><SelectValue /></SelectTrigger></FormControl>
                      <SelectContent>
                        {effectiveGlobalSettings.unitsOfMeasure.map(u => (
                          <SelectItem key={u} value={u}>{u.toUpperCase()}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              {typeConfig?.hasConversion && (
                <FormField
                  control={form.control}
                  name="conversionValue"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>
                        {typeConfig.conversionType === 'kg/mt' ? 'Rapporto KG/MT' :
                         typeConfig.conversionType === 'kg/unit' ? 'Peso Unitario (KG/Pz)' :
                         'Fattore Conversione'}
                      </FormLabel>
                      <FormControl>
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder="Es. 0,54"
                          onWheel={(e) => e.currentTarget.blur()}
                          {...field}
                          value={field.value ?? ''}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              )}
            </div>
            <div className="grid grid-cols-2 gap-4">
               <FormField
                 control={form.control}
                 name="minStockLevel"
                 render={({ field }) => (
                   <FormItem>
                     <FormLabel>Sottoscorta</FormLabel>
                     <FormControl>
                       <Input
                         type="text"
                         inputMode="decimal"
                         placeholder="Soglia allarme"
                         onWheel={(e) => e.currentTarget.blur()}
                         {...field}
                         value={field.value ?? ''}
                       />
                     </FormControl>
                     <FormMessage />
                   </FormItem>
                 )}
               />
               <FormField
                 control={form.control}
                 name="reorderLot"
                 render={({ field }) => (
                   <FormItem>
                     <FormLabel>Lotto Riordino</FormLabel>
                     <FormControl>
                       <Input
                         type="text"
                         inputMode="decimal"
                         placeholder={`${watchedUOM.toUpperCase()} per ordine`}
                         onWheel={(e) => e.currentTarget.blur()}
                         {...field}
                         value={field.value ?? ''}
                       />
                     </FormControl>
                     <FormMessage />
                   </FormItem>
                 )}
               />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="leadTimeDays"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Tempo Approvvigionamento (gg)</FormLabel>
                    <FormControl>
                      <Input
                        type="text"
                        inputMode="numeric"
                        placeholder="Giorni necessari"
                        onWheel={(e) => e.currentTarget.blur()}
                        {...field}
                        value={field.value ?? ''}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setIsEditDialogOpen(false)}>Annulla</Button><Button type="submit" disabled={isPending}>{isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />} Salva</Button></DialogFooter>
          </form></Form>
        </DialogContent>
      </Dialog>

      {isBatchDialogOpen && groupedBatchMaterial && (
        <BatchFormDialog isOpen={isBatchDialogOpen} material={groupedBatchMaterial} batch={null} onClose={(refresh) => { setIsBatchDialogOpen(false); if (refresh) refreshData(); }} />
      )}

      <AlertDialog open={!!materialToDelete} onOpenChange={(open) => !open && setMaterialToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>Elimina Materiale?</AlertDialogTitle><AlertDialogDescription>Azione definitiva.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending}>Annulla</AlertDialogCancel>
            <AlertDialogAction
              onClick={async () => {
                if (!materialToDelete) return;
                setIsPending(true);
                try {
                  const r = await deleteRawMaterial(materialToDelete.id);
                  toast({ title: r.message, variant: r.success ? 'default' : 'destructive' });
                  if (r.success) {
                    await Promise.all([refreshData(), refreshMasterData()]);
                  }
                } catch (err: any) {
                  toast({ variant: 'destructive', title: 'Errore', description: err?.message || 'Errore eliminazione.' });
                } finally {
                  setMaterialToDelete(null);
                  setIsPending(false);
                }
              }}
              className="bg-destructive hover:bg-destructive/90"
              disabled={isPending}
            >
              Sì, elimina
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={isHistoryDialogOpen} onOpenChange={setIsHistoryDialogOpen}>
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Storico: {selectedMaterial?.code}</DialogTitle>
            {materialHistorySummary && selectedMaterial && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-muted-foreground">
                    Carico totale: <strong className="text-green-600 font-mono">{formatDisplayStock(materialHistorySummary.totalLoaded, selectedMaterial.unitOfMeasure)} {selectedMaterial.unitOfMeasure.toUpperCase()}</strong>
                  </span>
                  <span className="text-muted-foreground">
                    Scarico totale: <strong className="text-destructive font-mono">{formatDisplayStock(materialHistorySummary.totalWithdrawn, selectedMaterial.unitOfMeasure)} {selectedMaterial.unitOfMeasure.toUpperCase()}</strong>
                  </span>
                  <span className="text-muted-foreground">
                    Saldo: <strong className={cn("font-mono", materialHistorySummary.hasFifoDeficit ? "text-destructive" : "text-primary")}>{formatDisplayStock(materialHistorySummary.balance, selectedMaterial.unitOfMeasure)} {selectedMaterial.unitOfMeasure.toUpperCase()}</strong>
                  </span>
                  {materialHistorySummary.hasFifoDeficit && (
                    <Badge variant="destructive" className="text-[10px]">Deficit storico FIFO</Badge>
                  )}
                </div>
                {materialHistorySummary.cancelledCount > 0 && (
                  <label className="flex items-center gap-2 cursor-pointer select-none text-muted-foreground">
                    <Checkbox
                      checked={showCancelledHistory}
                      onCheckedChange={(v) => setShowCancelledHistory(Boolean(v))}
                    />
                    <span>Mostra storni ({materialHistorySummary.cancelledCount})</span>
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
                  <TableHead>Lotto</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Descrizione</TableHead>
                  <TableHead className="text-right">Quantità</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isHistoryLoading ? (
                  <TableRow><TableCell colSpan={5} className="h-24 text-center"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></TableCell></TableRow>
                ) : materialHistorySummary && materialHistorySummary.movements.length > 0 ? (
                  materialHistorySummary.movements.map((mov) => {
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
                          {parsedDate ? format(parsedDate, 'dd/MM/yy HH:mm') : 'N/D'}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{mov.lotto}</TableCell>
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
                        <TableCell className={cn("text-right font-mono font-semibold whitespace-nowrap", isCheck ? 'text-cyan-700 dark:text-cyan-300' : isPositive ? 'text-green-600' : 'text-destructive')}>
                          {!isCheck && isPositive ? '+' : ''}{formatDisplayStock(mov.signedQuantity, mov.unit.toLowerCase())} {mov.unit}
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
        </DialogContent>
      </Dialog>

      <Dialog open={isCommitmentDialogOpen} onOpenChange={setIsCommitmentDialogOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader><DialogTitle>Dettaglio Impegnato: {activeMaterialForDetails}</DialogTitle></DialogHeader>
          <ScrollArea className="max-h-[60vh] mt-4"><Table><TableHeader><TableRow><TableHead>Commessa</TableHead><TableHead>Articolo</TableHead><TableHead className="text-right">Quantità</TableHead><TableHead>Consegna</TableHead></TableRow></TableHeader>
            <TableBody>{isLoadingCommitment ? (<TableRow><TableCell colSpan={4} className="text-center h-32"><Loader2 className="h-8 w-8 animate-spin mx-auto" /></TableCell></TableRow>) : commitmentDetails.map((det, idx) => (<TableRow key={idx}><TableCell className="font-mono">{det.jobId}</TableCell><TableCell className="text-xs">{det.articleCode}</TableCell><TableCell className="text-right font-semibold">{formatDisplayStock(det.quantity, activeMaterialUomForDetails)} {activeMaterialUomForDetails.toUpperCase()}</TableCell><TableCell>{det.deliveryDate !== 'N/D' ? format(parseISO(det.deliveryDate), 'dd/MM/yy') : 'N/D'}</TableCell></TableRow>))}</TableBody>
          </Table></ScrollArea>
        </DialogContent>
      </Dialog>

      <Dialog open={isOrderedDialogOpen} onOpenChange={setIsOrderedDialogOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <div className="flex items-center justify-between gap-2 pr-6">
              <DialogTitle>Dettaglio Ordinato: {activeMaterialForOrderedDetails}</DialogTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => {
                  setIsOrderedDialogOpen(false);
                  setIsOrdersDrawerOpen(true);
                }}
              >
                <Truck className="mr-1.5 h-3.5 w-3.5" />
                Gestisci Ordini
              </Button>
            </div>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh] mt-4">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>N° Ordine</TableHead>
                  <TableHead>Fornitore</TableHead>
                  <TableHead className="text-right">Residuo</TableHead>
                  <TableHead>Prevista</TableHead>
                  <TableHead>Stato</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoadingOrdered ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center h-32">
                      <Loader2 className="h-8 w-8 animate-spin mx-auto" />
                    </TableCell>
                  </TableRow>
                ) : orderedDetails.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-6 text-muted-foreground text-xs">
                      Nessun ordine aperto per questo materiale.
                    </TableCell>
                  </TableRow>
                ) : (
                  orderedDetails.map((det, idx) => {
                    const residual = Number(det.quantity || 0) - Number(det.receivedQuantity || 0);
                    const parsedDate = parseRobustDate(det.expectedDeliveryDate);
                    const todayMidnight = new Date();
                    todayMidnight.setHours(0, 0, 0, 0);
                    const isLate = residual > 0 && parsedDate !== null && parsedDate.getTime() < todayMidnight.getTime();

                    return (
                      <TableRow key={idx} className={cn(isLate && "bg-red-500/5 hover:bg-red-500/10")}>
                        <TableCell className="font-mono font-semibold">
                          <div className="flex items-center gap-1.5">
                            <span>{det.orderNumber}</span>
                            <Badge variant="outline" className="font-mono text-[10px] px-1.5 py-0">
                              {det.orderYear || 2026}
                            </Badge>
                          </div>
                        </TableCell>
                        <TableCell className="text-xs">{det.supplierName}</TableCell>
                        <TableCell className="text-right font-bold text-primary">{formatDisplayStock(residual, det.unit || 'n')} {(det.unit || '').toUpperCase()}</TableCell>
                        <TableCell className={cn("font-medium", isLate && "text-red-600 font-bold")}>
                          {parsedDate ? format(parsedDate, 'dd/MM/yy') : (det.expectedDeliveryDate || 'N/D')}
                        </TableCell>
                        <TableCell>
                          {isLate ? (
                            <Badge variant="destructive" className="bg-red-600 hover:bg-red-700 text-white font-bold text-[10px] tracking-wide">
                              IN RITARDO
                            </Badge>
                          ) : residual <= 0 ? (
                            <Badge variant="outline" className="text-emerald-600 border-emerald-300 text-[10px]">
                              Ricevuto
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-amber-600 border-amber-300 text-[10px]">
                              In Attesa
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      <ScrapsDialog isOpen={isScrapsDialogOpen} onOpenChange={setIsScrapsDialogOpen} material={selectedMaterial} />
      <ReturnMaterialDialog isOpen={isReturnDialogOpen} onOpenChange={setIsReturnDialogOpen} material={selectedMaterial} onConfirm={refreshData} />

      <Dialog open={isAdjustStockDialogOpen} onOpenChange={setIsAdjustStockDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Aggiusta Stock: {selectedMaterial?.code}</DialogTitle>
            <DialogDescription>
              Inserisci la nuova giacenza fisica rilevata. Questa operazione sovrascriverà il totale attuale e azzererà i lotti se impostata a 0.
            </DialogDescription>
          </DialogHeader>
          <div className="py-6">
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Nuova Giacenza ({selectedMaterial?.unitOfMeasure.toUpperCase()})</Label>
                <Input 
                  type="text"
                  inputMode="decimal"
                  autoFocus
                  onWheel={(e) => e.currentTarget.blur()}
                  defaultValue={selectedMaterial?.currentStockUnits || 0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const parsed = parseItalianDecimal((e.target as HTMLInputElement).value);
                      if (parsed.valid && parsed.value !== null && parsed.value >= 0) {
                        onAdjustStock(parsed.value);
                      } else {
                        toast({ variant: 'destructive', title: 'Valore non valido', description: 'Inserisci una giacenza numerica >= 0.' });
                      }
                    }
                  }}
                  id="new-stock-input"
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsAdjustStockDialogOpen(false)}>Annulla</Button>
            <Button 
              onClick={() => {
                const val = (document.getElementById('new-stock-input') as HTMLInputElement).value;
                const parsed = parseItalianDecimal(val);
                if (parsed.valid && parsed.value !== null && parsed.value >= 0) {
                  onAdjustStock(parsed.value);
                } else {
                  toast({ variant: 'destructive', title: 'Valore non valido', description: 'Inserisci una giacenza numerica >= 0.' });
                }
              }}
              disabled={isPending}
            >
              {isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Salva Rettifica
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!importReport} onOpenChange={(o) => !o && setImportReport(null)}>
        <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Boxes className="h-5 w-5 text-primary" />
              Anteprima Validazione Import Materie Prime
            </DialogTitle>
            <DialogDescription>
              Verifica nuovi inserimenti, aggiornamenti ed eventuali errori bloccanti prima di scrivere su Firestore.
            </DialogDescription>
          </DialogHeader>
          <Tabs defaultValue={importReport?.invalidMaterials.length ? 'errors' : 'new'} className="flex-1 overflow-hidden flex flex-col mt-2">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="new">
                <PlusCircle className="h-4 w-4 text-green-500 mr-2" /> Nuovi ({importReport?.newMaterials.length || 0})
              </TabsTrigger>
              <TabsTrigger value="update">
                <RefreshCcw className="h-4 w-4 text-blue-500 mr-2" /> Aggiornati ({importReport?.updatedMaterials.length || 0})
              </TabsTrigger>
              <TabsTrigger value="errors">
                <XCircle className="h-4 w-4 text-destructive mr-2" /> Errori / Avvisi ({(importReport?.invalidMaterials.length || 0) + (importReport ? [...importReport.newMaterials, ...importReport.updatedMaterials].filter(i => i.warnings.length > 0).length : 0)})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="new" className="flex-1 overflow-hidden pt-3">
              <ScrollArea className="h-[380px] border rounded-md p-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Codice</TableHead>
                      <TableHead>Descrizione</TableHead>
                      <TableHead>Tipo</TableHead>
                      <TableHead>UOM</TableHead>
                      <TableHead className="text-right">Rapporto</TableHead>
                      <TableHead className="text-right">Sottoscorta / Lotto / GG</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {importReport?.newMaterials.map((item, idx) => (
                      <TableRow key={idx}>
                        <TableCell className="font-mono font-bold">
                          <div>{item.code}</div>
                          {item.warnings.length > 0 && (
                            <div className="text-[10px] font-sans font-normal text-amber-600 flex items-center gap-1 mt-0.5">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>{item.warnings.join(' | ')}</span>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs max-w-[180px] truncate">{item.data.description}</TableCell>
                        <TableCell><Badge variant="secondary" className="text-[10px]">{item.data.type}</Badge></TableCell>
                        <TableCell className="uppercase text-xs">{item.data.unitOfMeasure}</TableCell>
                        <TableCell className="text-right font-mono text-xs">{item.data.rapportoKgMt ?? '-'}</TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {item.data.minStockLevel ?? '-'} / {item.data.reorderLot ?? '-'} / {item.data.leadTimeDays ?? '-'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="update" className="flex-1 overflow-hidden pt-3">
              <ScrollArea className="h-[380px] border rounded-md p-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Codice</TableHead>
                      <TableHead>Tipo / UOM</TableHead>
                      <TableHead className="text-right">Rapporto</TableHead>
                      <TableHead className="text-right">Sottoscorta / Lotto / GG</TableHead>
                      <TableHead>Ricalcolo Stock</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {importReport?.updatedMaterials.map((item, idx) => (
                      <TableRow key={idx} className="bg-blue-500/5">
                        <TableCell className="font-mono font-bold text-blue-700">
                          <div>{item.code}</div>
                          {item.warnings.length > 0 && (
                            <div className="text-[10px] font-sans font-normal text-amber-600 flex items-center gap-1 mt-0.5">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>{item.warnings.join(' | ')}</span>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-xs">
                          <Badge variant="outline" className="mr-1 text-[10px]">{item.data.type}</Badge>
                          <span className="uppercase">{item.data.unitOfMeasure}</span>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs">{item.data.rapportoKgMt ?? '-'}</TableCell>
                        <TableCell className="text-right font-mono text-xs">
                          {item.data.minStockLevel ?? '-'} / {item.data.reorderLot ?? '-'} / {item.data.leadTimeDays ?? '-'}
                        </TableCell>
                        <TableCell className="text-xs">
                          {item.needsStockRecalc ? (
                            <Badge variant="outline" className="text-[10px] border-amber-500 text-amber-700">Sì (UOM/Fattore)</Badge>
                          ) : (
                            <span className="text-muted-foreground">No (Invariato)</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="errors" className="flex-1 overflow-hidden pt-3">
              <ScrollArea className="h-[380px] border rounded-md p-2">
                <div className="space-y-2">
                  {importReport?.invalidMaterials.map((err, idx) => (
                    <div key={idx} className="p-3 border-l-4 border-destructive bg-destructive/5">
                      <p className="font-bold text-destructive font-mono text-xs">Riga {err.rowNumber} — {err.code}</p>
                      <ul className="text-xs mt-1 space-y-0.5">
                        {err.errors.map((e, eIdx) => <li key={eIdx}>• {e}</li>)}
                      </ul>
                    </div>
                  ))}
                  {importReport &&
                    [...importReport.newMaterials, ...importReport.updatedMaterials]
                      .filter((item) => item.warnings.length > 0)
                      .map((item, idx) => (
                        <div key={`warn-${idx}`} className="p-3 border-l-4 border-amber-500 bg-amber-500/5">
                          <p className="font-bold text-amber-700 font-mono text-xs">{item.code} (Avviso non bloccante)</p>
                          <ul className="text-xs mt-1 space-y-0.5 text-amber-700 dark:text-amber-400">
                            {item.warnings.map((w, wIdx) => <li key={wIdx}>• {w}</li>)}
                          </ul>
                        </div>
                      ))}
                  {!importReport?.invalidMaterials.length &&
                    !(importReport && [...importReport.newMaterials, ...importReport.updatedMaterials].some((i) => i.warnings.length > 0)) && (
                    <p className="text-sm text-muted-foreground text-center py-8">Nessun errore o avviso rilevato.</p>
                  )}
                </div>
              </ScrollArea>
            </TabsContent>
          </Tabs>
          <DialogFooter className="pt-4 border-t">
            <Button variant="outline" onClick={() => setImportReport(null)}>Annulla</Button>
            <Button
              onClick={async () => {
                if (!user || !importReport) return;
                const validItems = [...importReport.newMaterials, ...importReport.updatedMaterials];
                if (validItems.length === 0) return;
                setIsPending(true);
                const res = await bulkUpdateRawMaterials(validItems, user.uid);
                toast({ title: res.success ? 'Importazione Completata' : 'Errore', description: res.message, variant: res.success ? 'default' : 'destructive' });
                if (res.success) {
                  setImportReport(null);
                  await Promise.all([refreshData(), refreshMasterData()]);
                }
                setIsPending(false);
              }}
              disabled={isPending || (!importReport?.newMaterials.length && !importReport?.updatedMaterials.length)}
              className="bg-green-600 hover:bg-green-700 text-white"
            >
              {isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Conferma Importazione ({(importReport?.newMaterials.length || 0) + (importReport?.updatedMaterials.length || 0)} validi)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <PurchaseOrderDrawer
        open={isOrdersDrawerOpen}
        onOpenChange={setIsOrdersDrawerOpen}
        onOrdersChanged={handleSilentOrdersChanged}
      />
    </>
  );
}
