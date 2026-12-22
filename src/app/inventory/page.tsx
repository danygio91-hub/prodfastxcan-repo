"use client";

import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useRouter } from 'next/navigation';

import AuthGuard from '@/components/AuthGuard';
import AppShell from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardFooter,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/components/auth/AuthProvider';
import { canAccessInventory } from '@/lib/permissions-utils';
import {
  getActiveOperatorInventorySession,
  getPackagingItems,
  registerInventoryBatch,
  resolveInventoryScanTarget,
  searchInventoryMaterials,
  type ActiveOperatorInventorySessionInfo,
} from './actions';
import {
  extractLotCodeForActiveMaterial,
  type InventoryLotMatchCandidate,
} from '@/lib/inventory-scan-utils';
import { useHardwareQrScanner } from '@/hooks/useHardwareQrScanner';
import type { RawMaterial, Packaging, UnitOfMeasure } from '@/types';
import {
  Warehouse,
  QrCode,
  Loader2,
  AlertTriangle,
  ArrowLeft,
  Weight,
  Archive,
  Send,
  Check,
  Search,
  Package,
  Info,
  XCircle,
  RefreshCw,
  Lock,
  StickyNote,
} from 'lucide-react';
import { cn, formatDisplayStock } from '@/lib/utils';
import { Alert, AlertTitle, AlertDescription } from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { DualModeScannerPanel } from '@/components/scanner/DualModeScannerPanel';
import { sanitizeHidScanFrame } from '@/lib/qr-scanner-utils';
import {
  computeInventoryMetrics,
  evaluateLotPackagingChange,
  getAggregatedLotsForMaterial,
  getAllowedInventoryInputUnits,
  normInventoryLot,
  resolveMaterialConversionFactor,
  type AggregatedMaterialLot,
} from '@/lib/inventory-ledger-logic';

const inventoryFormSchema = z.object({
  materialId: z.string().min(1),
  lotto: z.string().optional(),
  inputQuantity: z.coerce
    .number({ invalid_type_error: 'Inserisci una quantità valida (anche 0).' })
    .min(0, 'La quantità non può essere negativa (0 ammesso per lotto esaurito).'),
  packagingId: z.string().optional(),
  operatorId: z.string(),
  operatorName: z.string(),
  inputUnit: z.enum(['n', 'mt', 'kg']),
  operatorNote: z.string().max(500, 'Massimo 500 caratteri.').optional(),
});
type InventoryFormValues = z.infer<typeof inventoryFormSchema>;

type Step = 'scan_material' | 'form' | 'saving' | 'success';

export default function InventoryPage() {
  const { operator, loading: authLoading } = useAuth();
  const router = useRouter();
  const { toast } = useToast();

  const [step, setStep] = useState<Step>('scan_material');
  const [scannedMaterial, setScannedMaterial] = useState<RawMaterial | null>(null);
  const [packagingItems, setPackagingItems] = useState<Packaging[]>([]);
  const [sessionInfo, setSessionInfo] = useState<ActiveOperatorInventorySessionInfo | null>(null);
  const [isLoadingSession, setIsLoadingSession] = useState(true);
  const [isRefreshingSession, setIsRefreshingSession] = useState(false);
  const [isLottoScanOpen, setIsLottoScanOpen] = useState(false);
  const [ambiguousLotDialog, setAmbiguousLotDialog] = useState<{
    lotto: string;
    matches: InventoryLotMatchCandidate[];
  } | null>(null);
  const [showAllPackaging, setShowAllPackaging] = useState(false);
  const lastSyncedLotNormRef = useRef<string>('');
  const quantityInputRef = useRef<HTMLInputElement | null>(null);

  const focusQuantityInput = useCallback(() => {
    setTimeout(() => {
      quantityInputRef.current?.focus();
      quantityInputRef.current?.select?.();
    }, 60);
  }, []);

  const resolveLotPackagingId = useCallback(
    (lot?: AggregatedMaterialLot | null): string => {
      if (lot?.packagingId) return lot.packagingId;
      if (lot && lot.tareWeight > 0 && lot.tareName) {
        const cleanName = lot.tareName.trim().toLowerCase();
        const byName = packagingItems.find(
          (p) => p.name.trim().toLowerCase() === cleanName
        );
        if (byName) return byName.id;
      }
      return 'none';
    },
    [packagingItems]
  );

  // Manual search / autocomplete state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<RawMaterial[]>([]);
  const [isSearchingMaterials, setIsSearchingMaterials] = useState(false);

  const form = useForm<InventoryFormValues>({
    resolver: zodResolver(inventoryFormSchema),
    defaultValues: {
      materialId: '',
      lotto: '',
      packagingId: 'none',
      operatorId: '',
      operatorName: '',
      inputUnit: 'kg',
      inputQuantity: undefined,
    },
  });

  const selectedPackagingId = form.watch('packagingId');
  const rawEnteredQuantity = form.watch('inputQuantity');
  const watchedLotto = form.watch('lotto');
  const inputUnit = form.watch('inputUnit');

  // Aggregated lots calculated via SSoT (hydrateMaterialWithWithdrawals already applied by server action)
  const aggregatedLots = useMemo<AggregatedMaterialLot[]>(() => {
    if (!scannedMaterial) return [];
    return getAggregatedLotsForMaterial(scannedMaterial);
  }, [scannedMaterial]);

  // Currently selected/matched lot live identikit
  const activeLotIdentikit = useMemo<AggregatedMaterialLot | null>(() => {
    if (!scannedMaterial) return null;
    const targetNorm = normInventoryLot(watchedLotto);
    return aggregatedLots.find((l) => l.normLotto === targetNorm) || null;
  }, [scannedMaterial, aggregatedLots, watchedLotto]);

  // Live SSoT calculation of countedUnits, netWeight, and deltaUnits
  const liveMetrics = useMemo(() => {
    if (!scannedMaterial) return null;
    if (
      rawEnteredQuantity === undefined ||
      rawEnteredQuantity === null ||
      String(rawEnteredQuantity).trim() === '' ||
      Number.isNaN(Number(rawEnteredQuantity))
    ) {
      return null;
    }

    const numericQty = Number(rawEnteredQuantity);
    const effectiveUnit = inputUnit || scannedMaterial.unitOfMeasure;
    const selectedTara =
      effectiveUnit === 'kg'
        ? packagingItems.find((p) => p.id === selectedPackagingId)?.weightKg || 0
        : 0;
    const theoreticalUnitsAtScan = activeLotIdentikit
      ? activeLotIdentikit.theoreticalUnits
      : 0;

    try {
      return computeInventoryMetrics({
        material: scannedMaterial,
        inputQuantity: numericQty,
        inputUnit: effectiveUnit,
        tareWeight: selectedTara,
        theoreticalUnitsAtScan,
      });
    } catch {
      return null;
    }
  }, [
    scannedMaterial,
    rawEnteredQuantity,
    inputUnit,
    packagingItems,
    selectedPackagingId,
    activeLotIdentikit,
  ]);

  useEffect(() => {
    if (!authLoading && operator && !canAccessInventory(operator)) {
      toast({
        variant: 'destructive',
        title: 'Accesso Negato',
        description: 'Non hai i permessi per accedere alla pagina Inventario.',
      });
      router.replace('/dashboard');
    }
  }, [operator, authLoading, router, toast]);

  const refreshSessionStatus = useCallback(async () => {
    setIsRefreshingSession(true);
    try {
      const info = await getActiveOperatorInventorySession();
      setSessionInfo(info);
    } catch {
      setSessionInfo({ activeSession: null, reviewSessionName: null });
    } finally {
      setIsLoadingSession(false);
      setIsRefreshingSession(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || !operator || !canAccessInventory(operator)) return;
    getPackagingItems().then(setPackagingItems);
    void refreshSessionStatus();
  }, [authLoading, operator, refreshSessionStatus]);

  // Debounced manual search for materials & lots (solo a campagna OPEN attiva e query >= 2 caratteri)
  useEffect(() => {
    if (authLoading || !operator || !canAccessInventory(operator)) return;
    if (!sessionInfo?.activeSession) return;
    if (step !== 'scan_material') return;

    const trimmedQuery = searchQuery.trim();
    if (trimmedQuery.length < 2) {
      setSearchResults([]);
      setIsSearchingMaterials(false);
      return;
    }

    let isCancelled = false;
    const timer = setTimeout(async () => {
      setIsSearchingMaterials(true);
      try {
        const res = await searchInventoryMaterials(trimmedQuery);
        if (!isCancelled) {
          setSearchResults(res);
        }
      } catch {
        if (!isCancelled) {
          setSearchResults([]);
        }
      } finally {
        if (!isCancelled) {
          setIsSearchingMaterials(false);
        }
      }
    }, 450);
    return () => {
      isCancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, step, authLoading, operator, sessionInfo?.activeSession]);

  const selectMaterialAndLot = useCallback(
    (material: RawMaterial, preselectedLotto?: string) => {
      setScannedMaterial(material);
      setShowAllPackaging(false);
      const lots = getAggregatedLotsForMaterial(material);
      const activeLots = lots.filter((l) => !l.isExhausted);

      let chosenLotto = (preselectedLotto || '').trim();
      if (!chosenLotto && activeLots.length === 1) {
        chosenLotto = activeLots[0].lotto;
      }

      const matchedLot = chosenLotto
        ? lots.find((l) => l.normLotto === normInventoryLot(chosenLotto))
        : null;

      const allowedUnits = getAllowedInventoryInputUnits(material.unitOfMeasure);
      const defaultUnit = allowedUnits[0] || material.unitOfMeasure;
      lastSyncedLotNormRef.current = matchedLot
        ? matchedLot.normLotto
        : normInventoryLot(chosenLotto);

      if (operator) {
        form.reset({
          materialId: material.id,
          lotto: chosenLotto,
          packagingId: resolveLotPackagingId(matchedLot),
          operatorId: operator.id,
          operatorName: operator.nome,
          inputUnit: defaultUnit,
          inputQuantity: undefined,
          operatorNote: '',
        });
      }
      setStep('form');
    },
    [form, operator, resolveLotPackagingId]
  );

  const handleMaterialScanned = useCallback(
    async (code: string) => {
      setIsLottoScanOpen(false);
      const clean = sanitizeHidScanFrame(code).trim();
      if (!clean) return;

      const result = await resolveInventoryScanTarget(code);

      if (result.kind === 'material') {
        selectMaterialAndLot(result.material);
        return;
      }

      if (result.kind === 'lot') {
        selectMaterialAndLot(result.material, result.lotto);
        toast({
          title: result.isExhausted ? 'Lotto Esaurito Riconosciuto' : 'Lotto Riconosciuto',
          description: result.isExhausted
            ? `${result.material.code} · Lotto "${result.lotto}" (esaurito a sistema — reintegro +).`
            : `${result.material.code} · Lotto "${result.lotto}" pre-associato.`,
        });
        focusQuantityInput();
        return;
      }

      if (result.kind === 'ambiguous_lot') {
        setAmbiguousLotDialog({
          lotto: result.lotto,
          matches: result.matches,
        });
        return;
      }

      toast({
        variant: 'destructive',
        title: 'Codice Non Trovato',
        description: result.message || `Nessun materiale o lotto trovato per "${clean}".`,
      });
      setStep('scan_material');
    },
    [toast, selectMaterialAndLot, focusQuantityInput]
  );

  const handleSelectLotChip = useCallback(
    (lot: AggregatedMaterialLot) => {
      lastSyncedLotNormRef.current = lot.normLotto;
      form.setValue('lotto', lot.lotto, { shouldValidate: true });
      form.setValue('packagingId', resolveLotPackagingId(lot), { shouldValidate: true });
    },
    [form, resolveLotPackagingId]
  );

  const handleLottoScanned = useCallback(
    (code: string) => {
      const extracted = extractLotCodeForActiveMaterial(code, scannedMaterial?.code);
      if (!extracted.lotto) return;

      if (extracted.materialMismatch) {
        toast({
          variant: 'destructive',
          title: 'Materiale Diverso nel QR',
          description: `Il QR appartiene a "${extracted.materialHint}" mentre è aperto "${scannedMaterial?.code}". Cambia materiale oppure scansiona il lotto corretto.`,
        });
        return;
      }

      const normCode = normInventoryLot(extracted.lotto);
      const matched = aggregatedLots.find((l) => l.normLotto === normCode);
      const canonicalLotto = matched?.lotto || extracted.lotto;

      lastSyncedLotNormRef.current = normCode;
      form.setValue('lotto', canonicalLotto, { shouldValidate: true });
      form.setValue('packagingId', resolveLotPackagingId(matched), { shouldValidate: true });
      setIsLottoScanOpen(false);
      toast({
        title: matched ? 'Lotto Selezionato' : 'Nuovo Lotto Inserito',
        description: matched
          ? `Lotto "${canonicalLotto}" selezionato${matched.isExhausted ? ' (esaurito a sistema — reintegro +)' : ''}.`
          : `Lotto "${canonicalLotto}" impostato per la rilevazione.`,
      });
      focusQuantityInput();
    },
    [form, toast, aggregatedLots, resolveLotPackagingId, scannedMaterial?.code, focusQuantityInput]
  );

  // Step 2: Pistola USB a mani libere per scansionare direttamente il lotto dopo la scelta del materiale
  useHardwareQrScanner({
    enabled: step === 'form' && !isLottoScanOpen && !ambiguousLotDialog,
    priority: 20,
    onScan: handleLottoScanned,
  });

  const onSubmit = async (values: InventoryFormValues) => {
    if (!operator || !scannedMaterial) {
      toast({
        variant: 'destructive',
        title: 'Errore',
        description: 'Dati operatore o materiale mancanti.',
      });
      return;
    }

    if (liveMetrics?.hasNegativeNetWarning) {
      toast({
        variant: 'destructive',
        title: 'Peso Netto Negativo',
        description:
          'Il peso lordo inserito è inferiore alla tara selezionata. Correggi il peso o imposta 0 se il lotto è esaurito.',
      });
      return;
    }

    setStep('saving');
    const formData = new FormData();
    Object.entries(values).forEach(([key, value]) => {
      if (value !== undefined && value !== null) {
        formData.append(key, String(value));
      }
    });

    const result = await registerInventoryBatch(formData);

    toast({
      title: result.success ? 'Inventario Registrato' : 'Operazione Fallita',
      description: result.message,
      variant: result.success ? 'default' : 'destructive',
    });

    if (result.success) {
      setStep('success');
    } else {
      void refreshSessionStatus();
      setStep('form');
    }
  };

  const resetFlow = () => {
    setScannedMaterial(null);
    setAmbiguousLotDialog(null);
    setShowAllPackaging(false);
    lastSyncedLotNormRef.current = '';
    form.reset();
    setStep('scan_material');
  };

  // FASE 138: Sincronizza automaticamente l'imballo predefinito quando l'operatore digita un diverso lotto esistente,
  // senza mai azzerare silenziosamente packagingId nei conteggi diretti (n / mt).
  useEffect(() => {
    if (step !== 'form' || !activeLotIdentikit) return;
    if (lastSyncedLotNormRef.current === activeLotIdentikit.normLotto) return;
    lastSyncedLotNormRef.current = activeLotIdentikit.normLotto;
    form.setValue('packagingId', resolveLotPackagingId(activeLotIdentikit), {
      shouldValidate: true,
    });
  }, [step, activeLotIdentikit, form, resolveLotPackagingId]);

  const livePackagingChange = useMemo(() => {
    if (!scannedMaterial || !activeLotIdentikit) return null;
    const isExplicitZero =
      rawEnteredQuantity !== undefined &&
      rawEnteredQuantity !== null &&
      String(rawEnteredQuantity).trim() !== '' &&
      Number(rawEnteredQuantity) === 0;
    const previewQty = isExplicitZero ? 0 : 1;
    const selectedPkg = packagingItems.find((p) => p.id === selectedPackagingId);
    return evaluateLotPackagingChange({
      inputQuantity: previewQty,
      matchingLot: activeLotIdentikit,
      newPackagingId: selectedPackagingId,
      newTareWeight: selectedPkg?.weightKg ?? 0,
      newTareName: selectedPkg?.name,
    });
  }, [
    scannedMaterial,
    activeLotIdentikit,
    rawEnteredQuantity,
    packagingItems,
    selectedPackagingId,
  ]);

  // Available units for universal input selector (guidato dalla matrice SSoT)
  const availableInputUnits = useMemo<UnitOfMeasure[]>(() => {
    if (!scannedMaterial) return ['kg'];
    return getAllowedInventoryInputUnits(scannedMaterial.unitOfMeasure);
  }, [scannedMaterial]);

  const { compatiblePackagingItems, hasFilteredPackagingSubset } = useMemo(() => {
    const matType = String(scannedMaterial?.type || '').trim().toUpperCase();
    if (!matType) {
      return { compatiblePackagingItems: packagingItems, hasFilteredPackagingSubset: false };
    }
    const compatible = packagingItems.filter((p) => {
      const types = Array.isArray(p.associatedTypes) ? p.associatedTypes : [];
      return types.some((t) => String(t || '').trim().toUpperCase() === matType);
    });
    if (compatible.length === 0) {
      return { compatiblePackagingItems: packagingItems, hasFilteredPackagingSubset: false };
    }
    return {
      compatiblePackagingItems: compatible,
      hasFilteredPackagingSubset: compatible.length < packagingItems.length,
    };
  }, [packagingItems, scannedMaterial?.type]);

  const displayedPackagingItems = useMemo(() => {
    if (showAllPackaging || !hasFilteredPackagingSubset) return packagingItems;
    if (selectedPackagingId && selectedPackagingId !== 'none') {
      const extra = packagingItems.find(
        (p) => p.id === selectedPackagingId && !compatiblePackagingItems.some((c) => c.id === p.id)
      );
      if (extra) return [...compatiblePackagingItems, extra];
    }
    return compatiblePackagingItems;
  }, [
    showAllPackaging,
    hasFilteredPackagingSubset,
    packagingItems,
    compatiblePackagingItems,
    selectedPackagingId,
  ]);

  const liveMaterialFactor = useMemo(() => {
    if (!scannedMaterial) return 0;
    return resolveMaterialConversionFactor(scannedMaterial, scannedMaterial.unitOfMeasure);
  }, [scannedMaterial]);

  const isMissingFactorForWeightMode = Boolean(
    scannedMaterial &&
    inputUnit === 'kg' &&
    scannedMaterial.unitOfMeasure !== 'kg' &&
    liveMaterialFactor <= 0
  );

  if (authLoading || !operator || !canAccessInventory(operator)) {
    return (
      <AppShell>
        <div className="flex items-center justify-center h-full">
          <Loader2 className="h-12 w-12 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  return (
    <AuthGuard>
      <AppShell>
        <div className="space-y-6 max-w-3xl mx-auto">
          <header className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3">
                <Warehouse className="h-8 w-8 text-primary" />
                Registrazione Inventario
              </h1>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void refreshSessionStatus()}
                disabled={isRefreshingSession}
              >
                <RefreshCw className={cn('mr-1.5 h-4 w-4', isRefreshingSession && 'animate-spin')} />
                Aggiorna stato
              </Button>
            </div>

            {sessionInfo?.activeSession && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="font-bold text-sm text-emerald-800 dark:text-emerald-200">
                    Campagna attiva: {sessionInfo.activeSession.name}
                  </span>
                  <Badge
                    className={cn(
                      'text-xs font-semibold',
                      sessionInfo.activeSession.scope === 'PARTIAL'
                        ? 'bg-amber-600 hover:bg-amber-700 text-white'
                        : 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    )}
                  >
                    {sessionInfo.activeSession.scope === 'PARTIAL' ? 'Parziale' : 'Totale'}
                  </Badge>
                </div>
                <span className="text-xs text-emerald-800/80 dark:text-emerald-300/90">
                  Operatori abilitati alla battitura
                </span>
              </div>
            )}

            {sessionInfo?.activeSession && (
              <p className="text-muted-foreground">
                Scansiona il QR/Barcode oppure cerca manualmente il materiale e il lotto per registrare la giacenza fisica rilevata.
              </p>
            )}
          </header>

          {isLoadingSession ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-16 gap-3">
                <Loader2 className="h-10 w-10 animate-spin text-primary" />
                <p className="text-sm text-muted-foreground">Verifica stato campagna inventario...</p>
              </CardContent>
            </Card>
          ) : !sessionInfo?.activeSession ? (
            <Card className="border-2 border-dashed">
              <CardContent className="flex flex-col items-center justify-center text-center py-14 px-6 space-y-4">
                <div
                  className={cn(
                    'p-4 rounded-full',
                    sessionInfo?.reviewSessionName
                      ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                      : 'bg-muted text-muted-foreground'
                  )}
                >
                  {sessionInfo?.reviewSessionName ? (
                    <Lock className="h-10 w-10" />
                  ) : (
                    <Warehouse className="h-10 w-10" />
                  )}
                </div>
                <div className="space-y-1.5 max-w-md">
                  <h2 className="text-xl font-bold">
                    {sessionInfo?.reviewSessionName
                      ? 'Conteggio concluso — Inventario in revisione'
                      : 'Nessun inventario aperto al momento'}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {sessionInfo?.reviewSessionName
                      ? `La campagna «${sessionInfo.reviewSessionName}» è in fase di verifica amministrativa. Se devi registrare altri colli contatta il responsabile.`
                      : "La scheda inventario viene attivata dall'Amministrazione quando parte una campagna di conteggio."}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void refreshSessionStatus()}
                  disabled={isRefreshingSession}
                >
                  <RefreshCw className={cn('mr-2 h-4 w-4', isRefreshingSession && 'animate-spin')} />
                  Aggiorna stato
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              {step === 'scan_material' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  {/* Colonna 1: Scanner QR/Barcode Dual-Mode */}
                  <Card className="flex flex-col justify-between">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <QrCode className="h-5 w-5 text-primary" />
                        1A. Scansione Materiale / Lotto
                      </CardTitle>
                      <CardDescription>
                        Inquadra con la fotocamera o spara con la pistola USB il codice della materia prima oppure direttamente il codice del lotto.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <DualModeScannerPanel
                        priority={10}
                        active={step === 'scan_material' && !isLottoScanOpen && !ambiguousLotDialog}
                        formats={['qr_code', 'code_128', 'ean_13', 'code_39']}
                        scanButtonLabel="Scansiona Materiale / Lotto"
                        onScan={handleMaterialScanned}
                      />
                    </CardContent>
                  </Card>

                  {/* Colonna 2: Fallback di Ricerca Manuale Materiale / Lotto */}
                  <Card className="flex flex-col">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <Search className="h-5 w-5 text-primary" />
                        1B. Ricerca Manuale (Materiale / Lotto)
                      </CardTitle>
                      <CardDescription>
                        Codice a barre danneggiato? Cerca per codice articolo, descrizione o numero di lotto.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4 flex-1">
                      <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <Input
                          placeholder="Cerca codice MP, descrizione o lotto..."
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          className="pl-9"
                        />
                      </div>

                      <div className="max-h-[320px] overflow-y-auto space-y-2 pr-1">
                        {isSearchingMaterials ? (
                          <div className="flex items-center justify-center py-8 text-muted-foreground gap-2">
                            <Loader2 className="h-5 w-5 animate-spin" />
                            <span>Ricerca in corso...</span>
                          </div>
                        ) : searchQuery.trim().length < 2 ? (
                          <div className="text-center py-8 text-sm text-muted-foreground">
                            Scansiona barcode o digita almeno 2 caratteri per cercare un materiale o lotto.
                          </div>
                        ) : searchResults.length === 0 ? (
                          <div className="text-center py-8 text-sm text-muted-foreground">
                            Nessun materiale trovato.
                          </div>
                        ) : (
                          searchResults.map((mat) => {
                            const lots = getAggregatedLotsForMaterial(mat);
                            const activeLots = lots.filter((l) => !l.isExhausted);
                            return (
                              <div
                                key={mat.id}
                                className="p-3 rounded-lg border bg-card hover:border-primary/60 transition-colors space-y-2"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <div className="font-bold text-sm flex items-center gap-2">
                                      <span>{mat.code}</span>
                                      <Badge variant="outline" className="text-[10px] uppercase">
                                        {mat.unitOfMeasure}
                                      </Badge>
                                    </div>
                                    <p className="text-xs text-muted-foreground line-clamp-1">
                                      {mat.description}
                                    </p>
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => selectMaterialAndLot(mat)}
                                  >
                                    Seleziona
                                  </Button>
                                </div>

                                {activeLots.length > 0 && (
                                  <div className="flex flex-wrap gap-1.5 pt-1 border-t border-border/50">
                                    {activeLots.map((l) => (
                                      <button
                                        key={l.normLotto}
                                        type="button"
                                        onClick={() => selectMaterialAndLot(mat, l.lotto)}
                                        className="text-[11px] px-2 py-0.5 rounded bg-primary/10 hover:bg-primary/20 text-primary font-medium transition-colors flex items-center gap-1"
                                      >
                                        <Package className="h-3 w-3" />
                                        <span>Lotto {l.lotto}:</span>
                                        <span className="font-bold">
                                          {formatDisplayStock(l.theoreticalUnits, mat.unitOfMeasure)}
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </CardContent>
                  </Card>
                </div>
              )}

              {step === 'form' && scannedMaterial && (
                <Card>
                  <Form {...form}>
                    <form onSubmit={form.handleSubmit(onSubmit)}>
                      <CardHeader className="border-b bg-muted/20">
                        <div className="flex items-start justify-between gap-4 flex-wrap">
                          <div>
                            <CardTitle className="flex items-center gap-2 text-xl">
                              <span>2. Rilevazione Lotto —</span>
                              <span className="text-primary font-mono">{scannedMaterial.code}</span>
                              <Badge className="uppercase">{scannedMaterial.unitOfMeasure}</Badge>
                            </CardTitle>
                            <CardDescription className="mt-1">
                              {scannedMaterial.description} — Giacenza Totale Materiale (SSoT):{' '}
                              <span className="font-semibold text-foreground">
                                {formatDisplayStock(
                                  scannedMaterial.currentStockUnits,
                                  scannedMaterial.unitOfMeasure
                                )}
                              </span>
                            </CardDescription>
                          </div>
                          <Button type="button" variant="outline" size="sm" onClick={resetFlow}>
                            <ArrowLeft className="mr-1.5 h-4 w-4" />
                            Cambia Materiale
                          </Button>
                        </div>
                      </CardHeader>

                      <CardContent className="space-y-6 pt-6">
                        {/* Selezione rapida lotti esistenti o scansione/inserimento lotto */}
                        <div className="space-y-3">
                          <FormField
                            control={form.control}
                            name="lotto"
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel className="font-semibold">
                                  Numero Lotto (Scansiona, Seleziona dai Lotti Attivi o Digita)
                                </FormLabel>
                                <div className="flex items-center gap-2">
                                  <FormControl>
                                    <Input
                                      placeholder="Es. L2026-01 (lascia vuoto per SENZA_LOTTO)"
                                      {...field}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          const currentVal = (field.value || '').trim();
                                          if (currentVal) {
                                            handleLottoScanned(currentVal);
                                          } else {
                                            focusQuantityInput();
                                          }
                                        }
                                      }}
                                    />
                                  </FormControl>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    onClick={() => setIsLottoScanOpen(true)}
                                    title="Scansiona QR/Barcode Lotto"
                                  >
                                    <QrCode className="h-5 w-5" />
                                  </Button>
                                </div>
                                <FormMessage />
                              </FormItem>
                            )}
                          />

                          {aggregatedLots.length > 0 && (
                            <div className="space-y-1.5">
                              <Label className="text-xs text-muted-foreground">
                                Lotti registrati a sistema per {scannedMaterial.code} (clicca per selezionare):
                              </Label>
                              <div className="flex flex-wrap gap-2">
                                {aggregatedLots.map((lot) => {
                                  const isSelected =
                                    normInventoryLot(watchedLotto) === lot.normLotto;
                                  return (
                                    <button
                                      key={lot.normLotto}
                                      type="button"
                                      onClick={() => handleSelectLotChip(lot)}
                                      className={cn(
                                        'px-3 py-1.5 rounded-md border text-xs font-medium transition-all flex items-center gap-2',
                                        isSelected
                                          ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                                          : lot.isExhausted
                                            ? 'border-dashed border-muted-foreground/40 text-muted-foreground hover:border-primary/50'
                                            : 'border-border bg-muted/40 hover:bg-muted text-foreground'
                                      )}
                                    >
                                      <Package className="h-3.5 w-3.5" />
                                      <span className="font-bold">{lot.lotto}</span>
                                      <span className="opacity-85">
                                        ({formatDisplayStock(lot.theoreticalUnits, lot.uom)})
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* SCHEDA IDENTIKIT LOTTO LIVE (SSoT) */}
                        <div className="rounded-xl border-2 border-primary/20 bg-primary/5 p-4 space-y-3">
                          <div className="flex items-center justify-between flex-wrap gap-2">
                            <div className="flex items-center gap-2 text-sm font-bold text-primary">
                              <Info className="h-4 w-4" />
                              <span>
                                SCHEDA IDENTIKIT LOTTO LIVE (SSoT):{' '}
                                <span className="font-mono underline">
                                  {(watchedLotto || '').trim() || 'SENZA_LOTTO'}
                                </span>
                              </span>
                            </div>
                            {activeLotIdentikit && !activeLotIdentikit.isExhausted ? (
                              <Badge variant="default">
                                Lotto Attivo a Sistema
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="border-amber-500 text-amber-700 dark:text-amber-300 bg-amber-500/10"
                              >
                                Lotto non attivo a sistema — verrà inviato in approvazione come reintegro (+)
                              </Badge>
                            )}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="p-3 rounded-lg bg-background border">
                              <span className="text-xs text-muted-foreground block">
                                Giacenza Teorica Attuale ({scannedMaterial.unitOfMeasure.toUpperCase()})
                              </span>
                              <span className="text-lg font-bold text-foreground">
                                {formatDisplayStock(
                                  activeLotIdentikit ? activeLotIdentikit.theoreticalUnits : 0,
                                  scannedMaterial.unitOfMeasure
                                )}
                              </span>
                            </div>

                            <div className="p-3 rounded-lg bg-background border">
                              <span className="text-xs text-muted-foreground block">
                                Tara Imballo Prevista
                              </span>
                              <span className="text-lg font-bold text-foreground">
                                {activeLotIdentikit && activeLotIdentikit.tareWeight > 0
                                  ? `${activeLotIdentikit.tareWeight.toFixed(3)} kg${activeLotIdentikit.tareName
                                    ? ` (${activeLotIdentikit.tareName})`
                                    : ''
                                  }`
                                  : '0.000 kg (Nessuna)'}
                              </span>
                            </div>

                            <div className="p-3 rounded-lg bg-background border">
                              <span className="text-xs text-muted-foreground block">
                                Peso Netto Teorico (KG)
                              </span>
                              <span className="text-lg font-bold text-foreground">
                                {scannedMaterial.unitOfMeasure !== 'kg' && liveMaterialFactor <= 0
                                  ? 'N/D (nessun fattore peso)'
                                  : formatDisplayStock(
                                    activeLotIdentikit ? activeLotIdentikit.theoreticalWeightKg : 0,
                                    'kg'
                                  )}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Selettore Guidato Unità di Misura (consentite per la UdM nativa) */}
                        <FormField
                          control={form.control}
                          name="inputUnit"
                          render={({ field }) => (
                            <FormItem>
                              <FormLabel className="font-semibold">
                                Unità di Misura della Rilevazione
                              </FormLabel>
                              <div
                                className={cn(
                                  'grid gap-2',
                                  availableInputUnits.length === 1 ? 'grid-cols-1 max-w-xs' : 'grid-cols-2'
                                )}
                              >
                                {availableInputUnits.map((u) => {
                                  const isNative = u === scannedMaterial.unitOfMeasure;
                                  const isSelected = field.value === u;
                                  return (
                                    <Button
                                      key={u}
                                      type="button"
                                      variant={isSelected ? 'default' : 'outline'}
                                      onClick={() => {
                                        field.onChange(u);
                                      }}
                                      className="h-10 font-bold uppercase"
                                    >
                                      {u.toUpperCase()}
                                      {isNative ? ' (Conteggio Diretto / UdM Base)' : ' (Pesatura Bilancia)'}
                                    </Button>
                                  );
                                })}
                              </div>
                            </FormItem>
                          )}
                        />

                        {/* Input Quantità Rilevata (con supporto 0) e Selettore Imballo / Tara Lotto (attivo sia in KG che in Conta Diretta N/MT) */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <FormField
                            control={form.control}
                            name="inputQuantity"
                            render={({ field }) => (
                              <FormItem>
                                <div className="flex items-center justify-between">
                                  <FormLabel className="flex items-center font-semibold">
                                    <Weight className="mr-1.5 h-4 w-4" />
                                    {inputUnit === 'kg'
                                      ? 'Peso Rilevato Lordo (KG)'
                                      : `Quantità Rilevata (${(inputUnit || scannedMaterial.unitOfMeasure).toUpperCase()})`}
                                  </FormLabel>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                                    onClick={() =>
                                      form.setValue('inputQuantity', 0, {
                                        shouldValidate: true,
                                        shouldDirty: true,
                                      })
                                    }
                                  >
                                    <XCircle className="mr-1 h-3.5 w-3.5" />
                                    Lotto Esaurito (0)
                                  </Button>
                                </div>
                                <FormControl>
                                  <Input
                                    type="number"
                                    step="any"
                                    min="0"
                                    placeholder="Es. 15.5 oppure 0 se esaurito"
                                    {...field}
                                    ref={(el) => {
                                      field.ref(el);
                                      quantityInputRef.current = el;
                                    }}
                                    value={field.value ?? ''}
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />

                          <FormField
                            control={form.control}
                            name="packagingId"
                            render={({ field }) => (
                              <FormItem>
                                <div className="flex items-center justify-between gap-2">
                                  <FormLabel className="flex items-center font-semibold">
                                    <Archive className="mr-1.5 h-4 w-4" />
                                    {inputUnit === 'kg'
                                      ? 'Tara (Imballo)'
                                      : 'Imballo / Tara Lotto (opzionale)'}
                                  </FormLabel>
                                  {hasFilteredPackagingSubset && (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                                      onClick={() => setShowAllPackaging((prev) => !prev)}
                                    >
                                      {showAllPackaging ? 'Solo compatibili' : 'Mostra tutti gli imballi'}
                                    </Button>
                                  )}
                                </div>
                                <Select onValueChange={field.onChange} value={field.value || 'none'}>
                                  <FormControl>
                                    <SelectTrigger>
                                      <SelectValue placeholder="Nessuna" />
                                    </SelectTrigger>
                                  </FormControl>
                                  <SelectContent>
                                    <SelectItem value="none">Nessuna Tara (0.000 kg)</SelectItem>
                                    {displayedPackagingItems.map((item) => (
                                      <SelectItem key={item.id} value={item.id}>
                                        {item.name} ({item.weightKg.toFixed(3)} kg)
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </div>

                        {livePackagingChange?.packagingChanged && (
                          <div className="rounded-lg border border-sky-500/50 bg-sky-500/10 px-3 py-2 flex items-center justify-between gap-2 flex-wrap text-xs text-sky-800 dark:text-sky-200">
                            <div className="flex items-center gap-2 font-semibold">
                              <Archive className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />
                              <span>
                                Cambio Imballo Lotto:{' '}
                                <span className="font-mono">{livePackagingChange.previousTareName}</span>{' '}
                                →{' '}
                                <span className="font-mono underline">
                                  {livePackagingChange.newTareName}
                                </span>
                              </span>
                            </div>
                            <Badge
                              variant="outline"
                              className="border-sky-500/60 text-sky-700 dark:text-sky-300 text-[10px]"
                            >
                              {inputUnit === 'kg'
                                ? 'Sottrae nuova tara e aggiorna lotto'
                                : 'Conta diretta invariata · aggiorna imballo lotto'}
                            </Badge>
                          </div>
                        )}

                        {liveMetrics?.hasNegativeNetWarning && (
                          <Alert variant="destructive">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertTitle>Tara superiore al peso lordo</AlertTitle>
                            <AlertDescription>
                              Il peso lordo inserito è inferiore alla tara selezionata. Correggi il peso/imballo oppure premi &quot;Lotto Esaurito (0)&quot; se il lotto è terminato.
                            </AlertDescription>
                          </Alert>
                        )}

                        {(liveMetrics?.missingConversionFactor ||
                          (isMissingFactorForWeightMode &&
                            (rawEnteredQuantity === undefined ||
                              String(rawEnteredQuantity).trim() === ''))) && (
                            <Alert className="border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-300">
                              <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                              <AlertTitle>Pesa e Parcheggia — Fattore Mancante</AlertTitle>
                              <AlertDescription>
                                Fattore{' '}
                                {scannedMaterial.unitOfMeasure === 'mt' ? 'kg/mt' : 'kg/pz'}{' '}
                                mancante in anagrafica: la pesata verrà parcheggiata in attesa di verifica ufficio.
                              </AlertDescription>
                            </Alert>
                          )}

                        {/* Campo opzionale Note segnalazione operatore (FASE 153) */}
                        <FormField
                          control={form.control}
                          name="operatorNote"
                          render={({ field }) => (
                            <FormItem>
                              <div className="flex items-center justify-between gap-2">
                                <FormLabel className="flex items-center text-xs font-semibold text-muted-foreground">
                                  <StickyNote className="mr-1.5 h-3.5 w-3.5 text-orange-500" />
                                  Note segnalazione (opzionale)
                                </FormLabel>
                                {field.value && field.value.length > 0 && (
                                  <span className="text-[11px] text-muted-foreground font-mono">
                                    {field.value.length}/500
                                  </span>
                                )}
                              </div>
                              <FormControl>
                                <Textarea
                                  rows={2}
                                  maxLength={500}
                                  placeholder="Es. attenzione spezzoni irregolari, spezzoni generici..."
                                  className="min-h-[58px] resize-none text-sm"
                                  {...field}
                                  value={field.value ?? ''}
                                />
                              </FormControl>
                              <FormMessage />
                            </FormItem>
                          )}
                        />

                        {/* Riepilogo Calcolo Live: CountedUnits, NetWeight, e Delta rispetto a SSoT */}
                        <div className="p-4 rounded-xl border bg-muted/40 grid grid-cols-1 sm:grid-cols-3 gap-4">
                          <div>
                            <Label className="text-xs text-muted-foreground">
                              Giacenza Rilevata ({scannedMaterial.unitOfMeasure.toUpperCase()})
                            </Label>
                            {liveMetrics?.missingConversionFactor ? (
                              <p className="text-sm font-bold text-amber-600 dark:text-amber-400 mt-1">
                                In attesa fattore (da convertire in ufficio)
                              </p>
                            ) : (
                              <p className="text-xl font-bold text-primary">
                                {liveMetrics !== null
                                  ? formatDisplayStock(
                                    liveMetrics.countedUnits,
                                    scannedMaterial.unitOfMeasure
                                  )
                                  : '---'}
                              </p>
                            )}
                          </div>

                          <div>
                            <Label className="text-xs text-muted-foreground">
                              {liveMetrics?.isDirectCount
                                ? 'Peso Stimato (KG)'
                                : 'Peso Netto Calcolato (KG)'}
                            </Label>
                            <p className="text-xl font-bold text-foreground">
                              {liveMetrics === null
                                ? '---'
                                : liveMetrics.isDirectCount && !liveMetrics.hasWeightEstimate
                                  ? 'N/D (Conteggio diretto)'
                                  : liveMetrics.isDirectCount
                                    ? `≈ ${formatDisplayStock(liveMetrics.netWeight, 'kg')}`
                                    : formatDisplayStock(liveMetrics.netWeight, 'kg')}
                            </p>
                          </div>

                          <div>
                            <Label className="text-xs text-muted-foreground">
                              Delta SSoT Stimato ({scannedMaterial.unitOfMeasure.toUpperCase()})
                            </Label>
                            {liveMetrics?.missingConversionFactor || liveMetrics?.deltaUnits === null ? (
                              <p className="text-sm font-bold text-amber-600 dark:text-amber-400 mt-1">
                                In attesa fattore (da convertire in ufficio)
                              </p>
                            ) : (
                              <p
                                className={cn(
                                  'text-xl font-bold',
                                  !liveMetrics
                                    ? 'text-muted-foreground'
                                    : Math.abs(liveMetrics.deltaUnits) <= 0.001
                                      ? 'text-blue-600'
                                      : liveMetrics.deltaUnits > 0
                                        ? 'text-emerald-600'
                                        : 'text-red-600'
                                )}
                              >
                                {liveMetrics !== null
                                  ? `${liveMetrics.deltaUnits > 0 ? '+' : ''}${formatDisplayStock(
                                    liveMetrics.deltaUnits,
                                    scannedMaterial.unitOfMeasure
                                  )}`
                                  : '---'}
                              </p>
                            )}
                          </div>
                        </div>
                      </CardContent>

                      <CardFooter className="justify-between border-t pt-4">
                        <Button type="button" variant="outline" onClick={resetFlow}>
                          <ArrowLeft className="mr-2 h-4 w-4" />
                          Annulla
                        </Button>
                        <Button
                          type="submit"
                          disabled={
                            liveMetrics === null ||
                            liveMetrics.hasNegativeNetWarning ||
                            form.formState.isSubmitting
                          }
                        >
                          {form.formState.isSubmitting ? (
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          ) : (
                            <Send className="mr-2 h-4 w-4" />
                          )}
                          Salva Registrazione
                        </Button>
                      </CardFooter>
                    </form>
                  </Form>
                </Card>
              )}

              {step === 'saving' && (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-16 gap-4">
                    <Loader2 className="h-16 w-16 animate-spin text-primary" />
                    <p className="text-muted-foreground">Salvataggio rilevazione SSoT in corso...</p>
                  </CardContent>
                </Card>
              )}

              {step === 'success' && (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-16 gap-4">
                    <div className="bg-green-100 p-4 rounded-full">
                      <Check className="h-12 w-12 text-green-600" />
                    </div>
                    <CardTitle>Inventario Registrato</CardTitle>
                    <CardDescription>
                      La rilevazione è stata inviata al Registro Inventario SSoT per l&apos;approvazione.
                    </CardDescription>
                    <Button onClick={resetFlow} className="mt-4">
                      Registra Altro Lotto
                    </Button>
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </div>

        <Dialog open={isLottoScanOpen} onOpenChange={setIsLottoScanOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Scansiona Codice Lotto</DialogTitle>
            </DialogHeader>
            <DualModeScannerPanel
              priority={30}
              active={isLottoScanOpen}
              formats={['qr_code', 'code_128', 'ean_13', 'code_39']}
              scanButtonLabel="Scansiona Lotto"
              onScan={handleLottoScanned}
              onCancel={() => setIsLottoScanOpen(false)}
              cancelLabel="Annulla"
            />
          </DialogContent>
        </Dialog>

        <Dialog
          open={Boolean(ambiguousLotDialog)}
          onOpenChange={(isOpen) => {
            if (!isOpen) setAmbiguousLotDialog(null);
          }}
        >
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Package className="h-5 w-5 text-primary" />
                Lotto presente su più materiali
              </DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              Il lotto{' '}
              <span className="font-mono font-bold text-foreground">
                {ambiguousLotDialog?.lotto}
              </span>{' '}
              è associato a più materie prime. Seleziona il materiale corretto per aprire subito la rilevazione:
            </p>
            <div className="space-y-2 max-h-[320px] overflow-y-auto pr-1">
              {(ambiguousLotDialog?.matches || []).map((match) => (
                <button
                  key={match.material.id}
                  type="button"
                  onClick={() => {
                    const targetLotto = match.lotto || ambiguousLotDialog?.lotto || '';
                    selectMaterialAndLot(match.material, targetLotto);
                    setAmbiguousLotDialog(null);
                    focusQuantityInput();
                  }}
                  className="w-full text-left p-3 rounded-lg border bg-card hover:border-primary hover:bg-primary/5 transition-colors flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-sm text-foreground">
                        {match.material.code}
                      </span>
                      <Badge variant="outline" className="text-[10px] uppercase">
                        {match.material.unitOfMeasure}
                      </Badge>
                      {match.isExhausted && (
                        <Badge
                          variant="outline"
                          className="text-[10px] border-amber-500/60 text-amber-700 dark:text-amber-300 bg-amber-500/10"
                        >
                          Esaurito
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground truncate">
                      {match.material.description}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[10px] text-muted-foreground uppercase">Teorico lotto</div>
                    <div className="text-xs font-bold font-mono text-primary">
                      {formatDisplayStock(
                        match.aggregatedLot?.theoreticalUnits ?? 0,
                        match.material.unitOfMeasure
                      )}
                    </div>
                  </div>
                </button>
              ))}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setAmbiguousLotDialog(null)}
              >
                Annulla
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </AppShell>
    </AuthGuard>
  );
}
