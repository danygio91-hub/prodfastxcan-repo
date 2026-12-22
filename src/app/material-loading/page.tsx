
"use client";

import React, { useState, useRef, useCallback, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useRouter } from 'next/navigation';
import { format } from 'date-fns';

import AuthGuard from '@/components/AuthGuard';
import AppShell from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from '@/components/ui/switch';
import { useToast } from "@/hooks/use-toast";
import { useAuth } from '@/components/auth/AuthProvider';
import { canAccessMaterialLoading } from '@/lib/permissions-utils';
import { addBatchToRawMaterial, reportNonConformity, getPackagingItems, getOpenPurchaseOrdersForMaterial } from './actions';
import { getRawMaterialByCode } from '@/app/scan-job/actions';
import { getGlobalSettings } from '@/lib/settings-actions';
import {
    DEFAULT_INCOMING_PROBLEM_TYPES,
    getProblemTypesForScope,
    type ProductionProblemType,
} from '@/lib/settings-types';
import { calculateInventoryMovement } from '@/lib/inventory-utils';
import { generateClientRequestId } from '@/lib/batch-idempotency-utils';
import { resolvePurchaseOrderYear } from '@/lib/purchase-order-utils';
import type { RawMaterial, Packaging, PurchaseOrder } from '@/types';
import { QrCode, AlertTriangle, Boxes, Send, Loader2, Package, Barcode, PlayCircle, Weight, Check, X, ArrowLeft, ThumbsDown, ThumbsUp, MessageSquare, Archive, TestTube, Truck, ClipboardList, Calendar } from 'lucide-react';
import { DualModeScannerPanel } from '@/components/scanner/DualModeScannerPanel';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';

const batchFormSchema = z.object({
  materialId: z.string().min(1),
  lotto: z.string().min(1, "Il lotto è obbligatorio."),
  date: z.string().refine((val) => !isNaN(Date.parse(val)), { message: "Data non valida"}),
  ddt: z.string().optional(),
  quantity: z.coerce.number().positive("La quantità deve essere un numero positivo."),
  packagingId: z.string().optional(),
  unit: z.enum(['n', 'kg', 'mt']),
  purchaseOrderId: z.string().optional(),
});
type BatchFormValues = z.infer<typeof batchFormSchema>;

const ncReportFormSchema = z.object({
    quantity: z.coerce.number().positive("La quantità è obbligatoria."),
    reason: z.string().min(1, "Seleziona un motivo."),
    notes: z.string().optional(),
});
type NcReportFormValues = z.infer<typeof ncReportFormSchema>;

type Step = 'scan_material' | 'select_order' | 'validate' | 'scan_lotto' | 'enter_quantity' | 'saving' | 'success';

// New isolated component for scanning UI (Dual-Mode Fotocamera + Pistola USB HID)
const ScanUI = ({ title, onScan, onCancel }: { title: string, onScan: (code: string) => void, onCancel: () => void }) => {
    return (
        <DualModeScannerPanel
            priority={15}
            active={true}
            title={title}
            formats={['qr_code', 'code_128', 'ean_13']}
            scanButtonLabel="Scansiona Ora"
            onScan={onScan}
            onCancel={onCancel}
            cancelLabel="Annulla"
        />
    );
};


export default function MaterialLoadingPage() {
    const { operator, loading: authLoading } = useAuth();
    const router = useRouter();
    const { toast } = useToast();

    const [step, setStep] = useState<Step>('scan_material');
    const [scannedMaterial, setScannedMaterial] = useState<RawMaterial | null>(null);
    const [openOrders, setOpenOrders] = useState<PurchaseOrder[]>([]);
    const [selectedOrder, setSelectedOrder] = useState<PurchaseOrder | null>(null);
    const [scannedLotto, setScannedLotto] = useState<string | null>(null);
    const [packagingItems, setPackagingItems] = useState<Packaging[]>([]);
    const [showNCReport, setShowNCReport] = useState(false);
    const [incomingReasons, setIncomingReasons] = useState<ProductionProblemType[]>(DEFAULT_INCOMING_PROBLEM_TYPES);
    const [inputUnit, setInputUnit] = useState<'primary' | 'kg'>('primary');
    const [isLoadingOrders, setIsLoadingOrders] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const isSubmittingRef = useRef(false);
    const clientRequestIdRef = useRef<string | null>(null);

    useEffect(() => {
        let active = true;
        getGlobalSettings()
            .then((settings) => {
                if (active) {
                    setIncomingReasons(getProblemTypesForScope(settings, 'incoming'));
                }
            })
            .catch(() => {
                // Mantiene fallback DEFAULT_INCOMING_PROBLEM_TYPES
            });
        return () => {
            active = false;
        };
    }, []);
    
    useEffect(() => {
        if (!authLoading && operator) {
            if (!canAccessMaterialLoading(operator)) {
                toast({ variant: 'destructive', title: 'Accesso Negato', description: 'Non hai i permessi per accedere a questa pagina.' });
                router.replace('/dashboard');
            }
        }
    }, [operator, authLoading, router, toast]);
    
    useEffect(() => {
        if (scannedMaterial) {
            setInputUnit('primary'); 
        }
    }, [scannedMaterial]);

    useEffect(() => {
        if (step === 'enter_quantity') {
            getPackagingItems().then(setPackagingItems);
        }
    }, [step]);

    const form = useForm<BatchFormValues>({
        resolver: zodResolver(batchFormSchema),
        defaultValues: { date: format(new Date(), 'yyyy-MM-dd'), ddt: 'CARICO_RAPIDO' },
    });
    
    const ncForm = useForm<NcReportFormValues>({
        resolver: zodResolver(ncReportFormSchema),
        defaultValues: { reason: '', notes: '' },
    });

    const selectedPackagingId = form.watch('packagingId');
    const enteredQuantity = form.watch('quantity');
    
    const calculatedGrossWeight = React.useMemo(() => {
        if (!scannedMaterial || !enteredQuantity) return 0;
        
        const numEnteredQuantity = parseFloat(String(enteredQuantity));
        if (isNaN(numEnteredQuantity) || numEnteredQuantity <= 0) return 0;

        const selectedTara = packagingItems.find(p => p.id === selectedPackagingId)?.weightKg || 0;
        
        // Use the centralized logic to determine Net Weight in KG
        const { weightToChange: netWeightKg } = calculateInventoryMovement(
            scannedMaterial,
            { defaultUnit: scannedMaterial.unitOfMeasure, hasConversion: true },
            numEnteredQuantity,
            (inputUnit === 'kg' ? 'kg' : scannedMaterial.unitOfMeasure) as any,
            true // isAddition
        );

        // Lordo (KG) = Netto (KG) + Tara (KG)
        return Number((netWeightKg + selectedTara).toFixed(3));
    }, [enteredQuantity, packagingItems, selectedPackagingId, scannedMaterial, inputUnit]);

    
    const handleMaterialScanned = useCallback(async (code: string) => {
        const result = await getRawMaterialByCode(code.trim());
        if ('error' in result) {
            toast({ variant: 'destructive', title: result.title || "Errore", description: result.error });
        } else {
            setScannedMaterial(result);
            clientRequestIdRef.current = null;
            form.setValue('materialId', result.id);
            form.setValue('unit', result.unitOfMeasure);
            setInputUnit('primary');
            
            // Fetch open orders for this material
            setIsLoadingOrders(true);
            setStep('select_order');
            try {
                const orders = await getOpenPurchaseOrdersForMaterial(result.code);
                setOpenOrders(orders);
            } catch (error) {
                console.error("Search error:", error);
                toast({ variant: 'destructive', title: "Errore di Ricerca", description: "Si è verificato un problema durante la ricerca degli ordini." });
            } finally {
                setIsLoadingOrders(false);
            }
        }
    }, [toast, form]);

    const handleSelectOrder = (order: PurchaseOrder | null) => {
        setSelectedOrder(order);
        if (order) {
            form.setValue('purchaseOrderId', order.id);
            form.setValue('ddt', order.orderNumber);
            // Propose remaining quantity
            const remaining = order.quantity - (order.receivedQuantity || 0);
            form.setValue('quantity', remaining > 0 ? remaining : 0);
        } else {
            form.setValue('purchaseOrderId', undefined);
            form.setValue('quantity', 0);
        }
        setStep('validate');
    };

    const handleLottoScanned = (code: string) => {
        setScannedLotto(code.trim());
        form.setValue('lotto', code.trim());
        clientRequestIdRef.current = generateClientRequestId();
        setStep('enter_quantity');
    };

    async function onFinalSubmit(values: BatchFormValues) {
        if (isSubmittingRef.current) return;
        isSubmittingRef.current = true;
        setIsSubmitting(true);
        setStep('saving');

        if (!clientRequestIdRef.current) {
            clientRequestIdRef.current = generateClientRequestId();
        }
        const requestId = clientRequestIdRef.current;

        let succeeded = false;
        try {
            const formData = new FormData();
            Object.entries(values).forEach(([key, value]) => {
              if (value !== undefined) formData.append(key, String(value));
            });

            const finalUnit = inputUnit === 'primary' ? scannedMaterial?.unitOfMeasure : 'kg';
            formData.set('unit', finalUnit || 'n');
            formData.set('idempotencyKey', requestId);

            // Pass trace weights to action
            const packaging = packagingItems.find(p => p.id === values.packagingId);
            const tareWeight = packaging?.weightKg || 0;
            formData.set('tareWeight', String(tareWeight));
            formData.set('tareName', packaging?.name || 'Nessuna Tara');
            formData.set('grossWeight', String(calculatedGrossWeight));
            formData.set('netWeightKg', String(calculatedGrossWeight - tareWeight));

            const result = await addBatchToRawMaterial(formData);

            if (result.success) {
                succeeded = true;
                toast({
                    title: result.alreadyProcessed ? "Carico già registrato" : "Carico Registrato",
                    description: result.alreadyProcessed
                        ? "Carico già registrato — duplicato evitato."
                        : result.message,
                    variant: "default",
                });
                setStep('success');
            } else {
                toast({
                    title: "Errore",
                    description: result.message,
                    variant: "destructive",
                });
                setStep('enter_quantity');
            }
        } catch (error) {
            console.error("Errore di rete in onFinalSubmit:", error);
            toast({
                title: "Errore di Rete",
                description: "Connessione instabile durante il salvataggio. Riprova: il sistema evita duplicati automaticamente.",
                variant: "destructive",
            });
            setStep('enter_quantity');
        } finally {
            if (!succeeded) {
                isSubmittingRef.current = false;
                setIsSubmitting(false);
            }
        }
    };
    
    const handleNonConformityReport = async (values: NcReportFormValues) => {
        if (!scannedMaterial || !operator) return;

        const result = await reportNonConformity({
            materialId: scannedMaterial.id,
            materialCode: scannedMaterial.code,
            lotto: scannedLotto || 'NC_DA_CONVALIDA',
            quantity: values.quantity,
            reason: values.reason,
            notes: values.notes,
            operatorId: operator.id,
            operatorName: operator.nome,
            purchaseOrderId: selectedOrder?.id,
            purchaseOrderNumber: selectedOrder?.orderNumber,
            supplierName: selectedOrder?.supplierName,
        });

        if (result.success) {
            toast({
                title: "Segnalazione Inviata",
                description: `La NC è stata registrata e il materiale è in attesa di revisione.`,
            });
            resetFlow();
        } else {
             toast({
                variant: "destructive",
                title: "Errore Segnalazione",
                description: result.message,
            });
        }
    };

    const resetFlow = () => {
        isSubmittingRef.current = false;
        setIsSubmitting(false);
        clientRequestIdRef.current = null;
        setScannedMaterial(null);
        setScannedLotto(null);
        setSelectedOrder(null);
        setOpenOrders([]);
        setShowNCReport(false);
        ncForm.reset();
        form.reset({ date: format(new Date(), 'yyyy-MM-dd'), ddt: 'CARICO_RAPIDO' });
        setStep('scan_material');
    };

    if (authLoading || !operator || !canAccessMaterialLoading(operator)) {
        return <AppShell><div className="flex items-center justify-center h-full"><Loader2 className="h-12 w-12 animate-spin text-primary" /></div></AppShell>;
    }
    
    const filteredPackagingItems = scannedMaterial
        ? packagingItems.filter(item => item.associatedTypes?.includes(scannedMaterial.type))
        : [];
    const isSavingStep = step === 'saving';
    
    return (
        <AuthGuard>
            <AppShell>
                <div className="space-y-6 max-w-xl mx-auto">
                     <Card>
                        <CardHeader>
                            <CardTitle className="flex items-center gap-3"><Package className="h-7 w-7 text-primary" /> Carico Merce Rapido</CardTitle>
                            <CardDescription>Segui i passaggi per registrare un nuovo lotto di materiale in ingresso.</CardDescription>
                        </CardHeader>
                        
                        <CardContent>
                            <ol className="relative flex items-center justify-between w-full text-sm font-medium text-center text-gray-500 dark:text-gray-400">
                                {['Materiale', 'Ordine', 'Convalida', 'Lotto', 'Q.tà'].map((title, index) => {
                                    const stepNames: Step[] = ['scan_material', 'select_order', 'validate', 'scan_lotto', 'enter_quantity', 'saving', 'success'];
                                    const stepIndex = stepNames.indexOf(step);
                                    const isCompleted = stepIndex > index || step === 'saving' || step === 'success';
                                    const isActive = stepIndex === index;

                                    return (
                                        <li key={title} className={`flex items-center ${index < 4 ? 'w-full' : ''} ${isCompleted ? 'text-primary dark:text-primary after:border-primary dark:after:border-primary' : ''} after:content-[''] after:w-full after:h-1 after:border-b after:border-gray-200 after:border-1 after:inline-block dark:after:border-gray-700`}>
                                            <span className={`flex items-center justify-center w-8 h-8 sm:w-10 sm:h-10 ${isActive || isCompleted ? 'bg-primary/20' : 'bg-muted'} rounded-full shrink-0`}>
                                                {isCompleted ? <Check className="w-4 h-4 sm:w-5 sm:h-5 text-primary" /> : <span className={`${isActive ? 'text-primary' : 'text-muted-foreground'}`}>{index + 1}</span>}
                                            </span>
                                        </li>
                                    );
                                })}
                            </ol>
                            
                            <div className="mt-8">
                                {step === 'scan_material' && (
                                    <ScanUI title="1. Scansiona il Codice Materiale" onScan={handleMaterialScanned} onCancel={resetFlow} />
                                )}

                                {step === 'select_order' && (
                                    <div className="space-y-4">
                                        <h3 className="text-xl font-semibold text-center">2. Seleziona Ordine Fornitore</h3>
                                        <p className="text-center text-sm text-muted-foreground">Materiale: <span className="font-bold">{scannedMaterial?.code}</span></p>
                                        
                                        {isLoadingOrders ? (
                                            <div className="py-10 text-center"><Loader2 className="h-10 w-10 animate-spin mx-auto text-primary"/></div>
                                        ) : (
                                            <div className="space-y-2">
                                                {openOrders.length > 0 ? (
                                                    openOrders.map(order => {
                                                        const remaining = order.quantity - (order.receivedQuantity || 0);
                                                        return (
                                                            <Button 
                                                                key={order.id} 
                                                                variant="outline" 
                                                                className="w-full h-auto p-4 flex flex-col items-start gap-1 text-left hover:border-primary"
                                                                onClick={() => handleSelectOrder(order)}
                                                            >
                                                                <div className="flex justify-between w-full font-bold items-center gap-2">
                                                                    <span className="flex items-center gap-2">
                                                                        <span>Ordine: {order.orderNumber}</span>
                                                                        <Badge variant="outline" className="font-mono text-xs">
                                                                            {resolvePurchaseOrderYear(order)}
                                                                        </Badge>
                                                                    </span>
                                                                    <Badge variant="secondary">{format(new Date(order.expectedDeliveryDate), 'dd/MM/yyyy')}</Badge>
                                                                </div>
                                                                <div className="text-sm text-muted-foreground flex justify-between w-full">
                                                                    <span>Fornitore: {order.supplierName || 'N/D'}</span>
                                                                    <span className="text-primary font-semibold">Residuo: {remaining} {order.unitOfMeasure.toUpperCase()}</span>
                                                                </div>
                                                            </Button>
                                                        );
                                                    })
                                                ) : (
                                                    <Alert>
                                                        <AlertTriangle className="h-4 w-4" />
                                                        <AlertTitle>Nessun Ordine Trovato</AlertTitle>
                                                        <AlertDescription>Non ci sono ordini pendenti per questo materiale. Puoi procedere con un carico libero.</AlertDescription>
                                                    </Alert>
                                                )}
                                                <Button variant="ghost" className="w-full mt-4" onClick={() => handleSelectOrder(null)}>
                                                    Procedi senza ordine (Carico Libero)
                                                </Button>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {step === 'validate' && (
                                     <div className="text-center space-y-4">
                                        <h3 className="text-xl font-semibold">3. Convalida / Segnala Merce</h3>
                                        <p className="text-muted-foreground">Il materiale ricevuto è conforme?</p>
                                        <div className="flex justify-center gap-4 pt-4">
                                            <Button onClick={() => setStep('scan_lotto')} className="h-24 w-32 flex-col gap-2 bg-green-600 hover:bg-green-700 text-lg">
                                                <ThumbsUp className="h-8 w-8" />
                                                OK
                                            </Button>
                                            <Button onClick={() => setShowNCReport(true)} variant="destructive" className="h-24 w-32 flex-col gap-2 text-lg">
                                                <ThumbsDown className="h-8 w-8" />
                                                NC
                                            </Button>
                                        </div>
                                        
                                        {showNCReport && (
                                            <Card className="mt-6 text-left p-4 border-destructive">
                                            <Form {...ncForm}>
                                              <form onSubmit={ncForm.handleSubmit(handleNonConformityReport)} className="space-y-4">
                                                <CardHeader className="p-2">
                                                  <CardTitle className="text-base">Segnala Non Conformità</CardTitle>
                                                  <CardDescription>Specifica il problema e la quantità.</CardDescription>
                                                </CardHeader>
                                                <CardContent className="p-2 space-y-4">
                                                  <FormField
                                                      control={ncForm.control}
                                                      name="reason"
                                                      render={({ field }) => (
                                                          <FormItem>
                                                              <FormLabel>Motivo della Non Conformità</FormLabel>
                                                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                                  {incomingReasons.map((reasonItem) => (
                                                                      <Button
                                                                          key={reasonItem.id}
                                                                          type="button"
                                                                          variant={field.value === reasonItem.label ? 'default' : 'outline'}
                                                                          onClick={() => field.onChange(reasonItem.label)}
                                                                      >
                                                                          {reasonItem.label}
                                                                      </Button>
                                                                  ))}
                                                              </div>
                                                              <FormMessage />
                                                          </FormItem>
                                                      )}
                                                  />

                                                  <FormField
                                                      control={ncForm.control}
                                                      name="quantity"
                                                      render={({ field }) => (
                                                          <FormItem>
                                                              <FormLabel>Quantità NC ({scannedMaterial?.unitOfMeasure.toUpperCase()})</FormLabel>
                                                              <FormControl><Input type="number" step="any" placeholder="Es. 10.5" {...field} value={field.value ?? ''} /></FormControl>
                                                              <FormMessage />
                                                          </FormItem>
                                                      )}
                                                  />

                                                  <FormField
                                                      control={ncForm.control}
                                                      name="notes"
                                                      render={({ field }) => (
                                                          <FormItem>
                                                              <FormLabel>Note Aggiuntive (Opzionale)</FormLabel>
                                                              <FormControl><Input placeholder="Aggiungi dettagli..." {...field} /></FormControl>
                                                              <FormMessage />
                                                          </FormItem>
                                                      )}
                                                  />
                                                </CardContent>
                                                <CardFooter className="p-2">
                                                  <Button type="submit" className="w-full" variant="destructive" disabled={ncForm.formState.isSubmitting}>
                                                    {ncForm.formState.isSubmitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin"/> : <Send className="mr-2 h-4 w-4" />}
                                                    Invia Segnalazione
                                                  </Button>
                                                </CardFooter>
                                              </form>
                                            </Form>
                                          </Card>
                                        )}
                                    </div>
                                )}

                                {step === 'scan_lotto' && (
                                    <ScanUI title="4. Scansiona il Codice del Lotto" onScan={handleLottoScanned} onCancel={resetFlow} />
                                )}

                                {step === 'enter_quantity' && scannedMaterial && (
                                    <div>
                                        <h3 className="text-xl font-semibold text-center mb-4">5. Inserisci Quantità Ricevuta</h3>
                                         <Form {...form}>
                                            <form onSubmit={form.handleSubmit(onFinalSubmit)} className="space-y-6 text-left">
                                                <div className="p-3 bg-muted rounded-md text-sm space-y-1">
                                                    <p>Materiale: <span className="font-bold">{scannedMaterial?.code}</span></p>
                                                    <p>Lotto: <span className="font-bold">{scannedLotto}</span></p>
                                                    {selectedOrder && (
                                                        <p className="text-primary font-semibold flex items-center gap-2"><Truck className="h-4 w-4"/> Ordine: {selectedOrder.orderNumber}</p>
                                                    )}
                                                </div>
                                                
                                                {scannedMaterial.unitOfMeasure !== 'kg' && (
                                                    <div className="flex items-center space-x-2 rounded-lg border p-3 justify-center">
                                                        <Label htmlFor="unit-switch">{scannedMaterial.unitOfMeasure.toUpperCase()}</Label>
                                                        <Switch
                                                        id="unit-switch"
                                                        checked={inputUnit === 'kg'}
                                                        onCheckedChange={(checked) => setInputUnit(checked ? 'kg' : 'primary')}
                                                        />
                                                        <Label htmlFor="unit-switch">KG</Label>
                                                    </div>
                                                )}

                                                 <FormField control={form.control} name="quantity" render={({ field }) => (
                                                    <FormItem>
                                                        <FormLabel>
                                                            {inputUnit === 'kg' ? 'Quantità Netta (KG)' : `Quantità Netta (${scannedMaterial?.unitOfMeasure.toUpperCase()})`}
                                                        </FormLabel>
                                                        <FormControl><Input type="number" step="any" placeholder="Es. 500" {...field} value={field.value ?? ''} autoFocus /></FormControl>
                                                        <FormMessage />
                                                        {selectedOrder && inputUnit === 'primary' && (
                                                            <p className="text-xs text-muted-foreground italic">Quantità proposta basata sul residuo dell'ordine.</p>
                                                        )}
                                                    </FormItem>
                                                )} />

                                                <FormField
                                                  control={form.control}
                                                  name="packagingId"
                                                  render={({ field }) => (
                                                    <FormItem>
                                                      <FormLabel className="flex items-center"><Archive className="mr-2 h-4 w-4" />Imballo (Tara)</FormLabel>
                                                      <Select onValueChange={field.onChange} defaultValue={field.value}>
                                                        <FormControl><SelectTrigger><SelectValue placeholder="Seleziona un imballo..." /></SelectTrigger></FormControl>
                                                        <SelectContent>
                                                            <SelectItem value="none">Nessuna Tara (0.00 kg)</SelectItem>
                                                            {filteredPackagingItems.map(item => (
                                                                <SelectItem key={item.id} value={item.id}>
                                                                    {item.name} ({item.weightKg} kg)
                                                                </SelectItem>
                                                            ))}
                                                        </SelectContent>
                                                      </Select>
                                                      <FormMessage />
                                                    </FormItem>
                                                  )}
                                                />
                                                <div className="p-4 rounded-lg border bg-muted">
                                                    <Label className="text-muted-foreground">Peso Lordo Calcolato (KG)</Label>
                                                    <p className="text-2xl font-bold text-primary">{calculatedGrossWeight > 0 ? calculatedGrossWeight.toFixed(3) : '---'}</p>
                                                </div>
                                                
                                                <Button type="submit" disabled={isSubmitting || isSavingStep} className="w-full h-12 text-lg">
                                                    {isSubmitting ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : null}
                                                    Registra Carico
                                                </Button>
                                            </form>
                                        </Form>
                                    </div>
                                )}
                                {step === 'saving' && (
                                    <div className="text-center py-8">
                                        <Loader2 className="h-12 w-12 animate-spin text-primary mx-auto" />
                                        <p className="mt-4 text-muted-foreground">Registrazione in corso...</p>
                                    </div>
                                )}
                                  {step === 'success' && (
                                    <div className="text-center py-8 space-y-4">
                                        <Check className="h-16 w-16 text-green-500 bg-green-500/10 rounded-full p-2 mx-auto" />
                                        <h3 className="text-xl font-semibold">Carico Registrato con Successo!</h3>
                                        <p className="text-sm text-muted-foreground">Lo stock è stato aggiornato e l'ordine è stato processato.</p>
                                        <Button onClick={resetFlow} className="w-full h-12 text-lg">Carica un Altro Materiale</Button>
                                    </div>
                                 )}
                            </div>
                        </CardContent>

                        <CardFooter className="flex-col gap-4">
                           {step !== 'success' && step !== 'scan_material' && (
                            <div className="w-full flex justify-between items-center">
                                <Button variant="ghost" onClick={resetFlow}><ArrowLeft className="mr-2 h-4 w-4"/>Ricomincia</Button>
                            </div>
                           )}
                        </CardFooter>
                     </Card>
                </div>
            </AppShell>
        </AuthGuard>
    );
}
