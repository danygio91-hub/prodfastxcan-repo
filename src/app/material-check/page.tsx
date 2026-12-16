
"use client";

import React, { useState, useRef, useCallback, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { format, parseISO } from 'date-fns';
import { it } from 'date-fns/locale';

import AuthGuard from '@/components/AuthGuard';
import AppShell from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogClose } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge as UiBadge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useToast } from "@/hooks/use-toast";
import { useAuth } from '@/components/auth/AuthProvider';
import { canAccessMaterialCheck } from '@/lib/permissions-utils';

import { getRawMaterialByCode, findLastWeightForLotto, getLotInfoForMaterial } from '@/app/scan-job/actions';
import { getMaterialWithdrawalsForMaterial } from '@/app/admin/raw-material-management/actions';
import { extractHydratedLots, normStockLot, type HydratedLotInfo as LotInfo } from '@/lib/stock-logic';
import type { RawMaterial } from '@/types';
import { db } from '@/lib/firebase';
import { collection, getDocs } from 'firebase/firestore';
import { QrCode, AlertTriangle, SearchCheck, Send, Loader2, Keyboard, History, ArrowUpCircle, ArrowDownCircle, Barcode, Package, Info, Boxes, ScanBarcode } from 'lucide-react';
import { useHardwareQrScanner, useScannerMode } from '@/hooks/useHardwareQrScanner';
import { DualModeScannerPanel } from '@/components/scanner/DualModeScannerPanel';
import { sanitizeHidScanFrame } from '@/lib/qr-scanner-utils';
import { cn, formatDisplayStock, parseRobustDate } from '@/lib/utils';
import { Separator } from '@/components/ui/separator';

type Movement = {
  type: 'Carico' | 'Scarico';
  date: string;
  description: string;
  quantity: number;
  unit: string;
  secondaryWeightKg?: number;
  id: string;
};

type Step = 'initial' | 'scanning_material' | 'scanning_lotto' | 'manual_input' | 'result';

export default function MaterialCheckPage() {
    const { operator, loading: authLoading } = useAuth();
    const router = useRouter();
    const { toast } = useToast();

    const { isGunMode } = useScannerMode();
    const [step, setStep] = useState<Step>('initial');
    const [foundMaterial, setFoundMaterial] = useState<RawMaterial | null>(null);
    const [foundLotInfo, setFoundLotInfo] = useState<LotInfo | null>(null);
    const [allLots, setAllLots] = useState<LotInfo[]>([]);
    const [manualCode, setManualCode] = useState('');
    const [isSearching, setIsSearching] = useState(false);
    
    const [isHistoryDialogOpen, setIsHistoryDialogOpen] = useState(false);
    const [materialMovements, setMaterialMovements] = useState<Movement[]>([]);

    useEffect(() => {
        if (!authLoading && operator && !canAccessMaterialCheck(operator)) {
            toast({ variant: 'destructive', title: 'Accesso Negato', description: 'Non hai i permessi per accedere a questa pagina.' });
            router.replace('/dashboard');
        }
    }, [operator, authLoading, router, toast]);

    const fetchMaterialDetails = async (material: RawMaterial, specificLotto?: string) => {
        try {
            const hydratedLots = extractHydratedLots(material);
            const lots = hydratedLots.length > 0 ? hydratedLots : await getLotInfoForMaterial(material.id);
            setAllLots(lots);
            if (specificLotto) {
                const targetNorm = normStockLot(specificLotto);
                const matched = lots.find(l => normStockLot(l.lotto) === targetNorm);
                setFoundLotInfo(matched || null);
            } else {
                setFoundLotInfo(null);
            }
        } catch (e) {
            console.error("Error fetching lots:", e);
        }
    };

    const handleCodeSubmit = useCallback(async (code: string) => {
        const trimmedCode = sanitizeHidScanFrame(code).trim();
        if (!trimmedCode) {
            toast({ variant: 'destructive', title: "Codice Vuoto", description: "Inserisci un codice valido." });
            return;
        }
        setIsSearching(true);
        
        if (step === 'scanning_lotto') {
            const lottoData = await findLastWeightForLotto(undefined, trimmedCode);
            if (lottoData?.material) {
                setFoundMaterial(lottoData.material);
                await fetchMaterialDetails(lottoData.material, trimmedCode);
                setStep('result');
            } else {
                toast({ variant: 'destructive', title: 'Lotto non trovato', description: 'Nessuna corrispondenza trovata per questo lotto.' });
                setStep('initial');
            }
        } else {
            // Sempre query server idratata SSoT per evitare dati statici non idratati in cache
            const result = await getRawMaterialByCode(trimmedCode);
            if ('error' in result) {
                toast({ variant: 'destructive', title: result.title || "Errore", description: result.error });
                setStep('initial');
            } else {
                setFoundMaterial(result);
                await fetchMaterialDetails(result);
                setStep('result');
            }
        }
        setIsSearching(false);
    }, [toast, step]);

    // FASE 117-BIS: Sparata diretta da schermata iniziale (cerca Materiale, altrimenti Lotto)
    const handleAutoCheckScan = useCallback(async (raw: string) => {
        const trimmedCode = sanitizeHidScanFrame(raw).trim();
        if (!trimmedCode) return;
        setIsSearching(true);
        try {
            const matRes = await getRawMaterialByCode(trimmedCode);
            if (!('error' in matRes)) {
                setFoundMaterial(matRes);
                await fetchMaterialDetails(matRes);
                setStep('result');
                return;
            }
            const lottoData = await findLastWeightForLotto(undefined, trimmedCode);
            if (lottoData?.material) {
                setFoundMaterial(lottoData.material);
                await fetchMaterialDetails(lottoData.material, trimmedCode);
                setStep('result');
                return;
            }
            toast({
                variant: 'destructive',
                title: 'Nessuna Corrispondenza',
                description: `Nessun materiale o lotto trovato per "${trimmedCode}".`,
            });
        } finally {
            setIsSearching(false);
        }
    }, [toast]);

    useHardwareQrScanner({
        enabled: step === 'initial' && !isSearching && !isHistoryDialogOpen,
        priority: 5,
        onScan: handleAutoCheckScan,
    });
    
    const resetFlow = () => {
        setFoundMaterial(null);
        setFoundLotInfo(null);
        setAllLots([]);
        setManualCode('');
        setStep('initial');
    };

    const handleOpenHistoryDialog = async () => {
        if (!foundMaterial) return;
        setIsHistoryDialogOpen(true);
        const withdrawals = await getMaterialWithdrawalsForMaterial(foundMaterial.id);
        const uomLower = (foundMaterial.unitOfMeasure || 'kg').toLowerCase();
        const uomUpper = uomLower.toUpperCase();
        const isKgMaterial = uomLower === 'kg';

        const combinedMovements: Movement[] = [
            ...(foundMaterial.batches || []).map(b => ({
                type: 'Carico' as const,
                date: parseRobustDate(b.date)?.toISOString() || String(b.date || ''),
                description: `Lotto: ${b.lotto || 'N/D'} - DDT: ${b.ddt}`,
                quantity: b.netQuantity,
                unit: uomUpper,
                secondaryWeightKg: !isKgMaterial && Number(b.grossWeight) > 0
                    ? Number(Math.max(0, (b.grossWeight || 0) - (b.tareWeight || 0)).toFixed(3))
                    : undefined,
                id: b.id
            })),
            ...withdrawals.map(w => {
                const primaryUnits = isKgMaterial
                    ? Number(w.consumedWeight || 0)
                    : Number(w.consumedUnits ?? w.consumedWeight ?? 0);
                const weightKg = Number(w.consumedWeight || 0);
                return {
                    type: 'Scarico' as const,
                    date: parseRobustDate(w.withdrawalDate)?.toISOString() || new Date().toISOString(),
                    description: `Commesse: ${(w.jobOrderPFs || []).join(', ')}`,
                    quantity: -primaryUnits,
                    unit: uomUpper,
                    secondaryWeightKg: !isKgMaterial && weightKg > 0 ? weightKg : undefined,
                    id: w.id
                };
            })
        ];
        combinedMovements.sort((a, b) => (parseRobustDate(b.date)?.getTime() || 0) - (parseRobustDate(a.date)?.getTime() || 0));
        setMaterialMovements(combinedMovements);
    };

    if (authLoading || !operator || !canAccessMaterialCheck(operator)) {
        return <AppShell><div className="flex items-center justify-center h-full"><Loader2 className="h-12 w-12 animate-spin text-primary" /></div></AppShell>;
    }
    
    return (
        <AuthGuard>
            <AppShell>
                <div className="space-y-6 max-w-2xl mx-auto">
                    {step === 'initial' && (
                         <Card>
                            <CardHeader>
                                <CardTitle className="flex items-center gap-3"><SearchCheck className="h-7 w-7 text-primary" /> Verifica Materiale</CardTitle>
                                <CardDescription>Cerca una materia prima per codice o lotto per visualizzare stock e dettagli.</CardDescription>
                            </CardHeader>
                            <CardContent className="grid grid-cols-1 gap-4 pt-4">
                                <div className={cn(
                                    "flex items-center justify-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold",
                                    isGunMode
                                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                                      : "bg-muted/40 border-border text-muted-foreground"
                                )}>
                                    <ScanBarcode className="h-4 w-4 shrink-0" />
                                    <span>
                                        {isGunMode
                                          ? 'Pistola pronta — Spara un materiale o un lotto per verificare subito'
                                          : 'Pistola USB attiva — Spara un codice oppure scegli Fotocamera'}
                                    </span>
                                </div>
                                <Button onClick={() => setStep('scanning_material')} className="h-16 text-lg" variant="default">
                                    <QrCode className="mr-2 h-6 w-6" />
                                    Scansione Materiale
                                </Button>
                                <Button onClick={() => setStep('scanning_lotto')} className="h-16 text-lg" variant="secondary">
                                    <Barcode className="mr-2 h-6 w-6" />
                                    Scansione Lotto
                                </Button>
                                <Separator className="my-2" />
                                <Button onClick={() => setStep('manual_input')} variant="outline">
                                    <Keyboard className="mr-2 h-5 w-5" />
                                    Inserimento Manuale
                                </Button>
                            </CardContent>
                        </Card>
                    )}

                     {step === 'manual_input' && (
                        <Card>
                            <CardHeader>
                                <CardTitle>Ricerca Manuale</CardTitle>
                                <CardDescription>Inserisci il codice della materia prima.</CardDescription>
                            </CardHeader>
                            <CardContent className="space-y-4">
                                <div className="space-y-2">
                                    <Label htmlFor="manualCode">Codice Materiale</Label>
                                    <div className="flex items-center gap-2">
                                        <Input
                                            id="manualCode"
                                            value={manualCode}
                                            onChange={(e) => setManualCode(e.target.value)}
                                            placeholder="Es. BOB-123"
                                            autoFocus
                                        />
                                        <Button onClick={() => handleCodeSubmit(manualCode)} disabled={!manualCode || isSearching}>
                                            {isSearching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                                        </Button>
                                    </div>
                                </div>
                            </CardContent>
                            <CardFooter>
                                <Button variant="outline" onClick={() => setStep('initial')} className="w-full">Annulla</Button>
                            </CardFooter>
                        </Card>
                    )}

                    {(step === 'scanning_material' || step === 'scanning_lotto') && (
                        <Card>
                            <CardHeader>
                                <CardTitle className="text-center">
                                  {step === 'scanning_lotto' ? 'Scansione Lotto' : 'Scansione Materiale'}
                                </CardTitle>
                            </CardHeader>
                            <CardContent>
                                <DualModeScannerPanel
                                    priority={15}
                                    active={step === 'scanning_material' || step === 'scanning_lotto'}
                                    formats={['qr_code', 'code_128', 'ean_13', 'code_39']}
                                    scanButtonLabel="Scansiona Ora"
                                    onScan={handleCodeSubmit}
                                    onCancel={() => setStep('initial')}
                                    cancelLabel="Annulla"
                                />
                            </CardContent>
                        </Card>
                    )}

                    {step === 'result' && foundMaterial && (
                        <div className="space-y-4">
                            <Card className="border-primary/20 shadow-md">
                                <CardHeader className="bg-muted/30 pb-4">
                                    <div className="flex justify-between items-start">
                                        <div>
                                            <CardTitle className="text-2xl font-bold">{foundMaterial.code}</CardTitle>
                                            <CardDescription className="text-foreground/70">{foundMaterial.description}</CardDescription>
                                        </div>
                                        <UiBadge variant="outline">{foundMaterial.type}</UiBadge>
                                    </div>
                                </CardHeader>
                                <CardContent className="pt-6 space-y-6">
                                    {foundLotInfo && (
                                        <Alert className="bg-primary/5 border-primary/20">
                                            <Info className="h-4 w-4 text-primary" />
                                            <AlertTitle className="font-bold text-primary">Lotto Selezionato: {foundLotInfo.lotto}</AlertTitle>
                                            <AlertDescription className="text-base font-semibold">
                                                Disponibilità: {formatDisplayStock(foundLotInfo.available, foundMaterial.unitOfMeasure)} {foundMaterial.unitOfMeasure.toUpperCase()}
                                            </AlertDescription>
                                        </Alert>
                                    )}

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <div className="p-4 rounded-lg border bg-background text-center space-y-1">
                                            <Label className="text-muted-foreground uppercase text-[10px] font-bold tracking-wider">Stock Totale ({foundMaterial.unitOfMeasure.toUpperCase()})</Label>
                                            <p className="text-2xl font-black text-primary">{formatDisplayStock(foundMaterial.currentStockUnits, foundMaterial.unitOfMeasure)}</p>
                                        </div>
                                        <div className="p-4 rounded-lg border bg-background text-center space-y-1">
                                            <Label className="text-muted-foreground uppercase text-[10px] font-bold tracking-wider">Peso Netto Totale (KG)</Label>
                                            <p className="text-2xl font-black text-primary">{formatDisplayStock(foundMaterial.currentWeightKg, 'kg')}</p>
                                        </div>
                                    </div>

                                    <div className="space-y-3">
                                        <h4 className="font-bold flex items-center gap-2"><Boxes className="h-4 w-4 text-muted-foreground" /> Breakdown Lotti Disponibili</h4>
                                        <ScrollArea className="h-48 border rounded-md">
                                            <Table>
                                                <TableHeader className="bg-muted/50">
                                                    <TableRow>
                                                        <TableHead>Lotto</TableHead>
                                                        <TableHead className="text-right">Residuo ({foundMaterial.unitOfMeasure.toUpperCase()})</TableHead>
                                                    </TableRow>
                                                </TableHeader>
                                                <TableBody>
                                                    {allLots.length > 0 ? allLots.map(lot => (
                                                        <TableRow key={lot.lotto} className={cn(lot.lotto === foundLotInfo?.lotto && "bg-primary/5")}>
                                                            <TableCell className="font-mono font-bold">{lot.lotto}</TableCell>
                                                            <TableCell className="text-right font-semibold">{formatDisplayStock(lot.available, foundMaterial.unitOfMeasure)}</TableCell>
                                                        </TableRow>
                                                    )) : (
                                                        <TableRow><TableCell colSpan={2} className="text-center py-4 text-muted-foreground italic">Nessun lotto con stock positivo.</TableCell></TableRow>
                                                    )}
                                                </TableBody>
                                            </Table>
                                        </ScrollArea>
                                    </div>
                                </CardContent>
                                <CardFooter className="bg-muted/30 pt-6 flex flex-col sm:flex-row gap-2">
                                    <Button onClick={handleOpenHistoryDialog} variant="secondary" className="flex-1">
                                        <History className="mr-2 h-4 w-4" />
                                        Storico Movimenti
                                    </Button>
                                    <Button onClick={resetFlow} className="flex-1">Nuova Ricerca</Button>
                                </CardFooter>
                            </Card>
                        </div>
                    )}
                </div>

                <Dialog open={isHistoryDialogOpen} onOpenChange={setIsHistoryDialogOpen}>
                    <DialogContent className="sm:max-w-4xl">
                        <DialogHeader>
                            <DialogTitle>Storico Movimenti: {foundMaterial?.code}</DialogTitle>
                        </DialogHeader>
                        <ScrollArea className="max-h-[60vh]">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Data</TableHead>
                                        <TableHead>Tipo</TableHead>
                                        <TableHead>Descrizione</TableHead>
                                        <TableHead className="text-right">Quantità</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {materialMovements.map((mov, idx) => {
                                        const movDate = parseRobustDate(mov.date);
                                        return (
                                        <TableRow key={mov.id || idx}>
                                            <TableCell>{movDate ? format(movDate, 'dd/MM/yyyy HH:mm', { locale: it }) : 'N/D'}</TableCell>
                                            <TableCell>
                                                <UiBadge variant={mov.type === 'Carico' ? 'default' : 'destructive'}>{mov.type}</UiBadge>
                                            </TableCell>
                                            <TableCell className="text-xs truncate max-w-sm">{mov.description}</TableCell>
                                            <TableCell className={cn("text-right font-mono font-bold", mov.type === 'Carico' ? 'text-green-600' : 'text-destructive')}>
                                                <div>{formatDisplayStock(mov.quantity, mov.unit.toLowerCase() as any)} {mov.unit}</div>
                                                {mov.secondaryWeightKg !== undefined && (
                                                    <div className="text-[11px] font-normal text-muted-foreground">
                                                        ({mov.type === 'Scarico' ? '-' : ''}{mov.secondaryWeightKg.toFixed(2)} KG)
                                                    </div>
                                                )}
                                            </TableCell>
                                        </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </ScrollArea>
                        <DialogFooter>
                            <DialogClose asChild><Button variant="outline">Chiudi</Button></DialogClose>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </AppShell>
        </AuthGuard>
    );
}
