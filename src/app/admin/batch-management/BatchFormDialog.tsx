
"use client";

import React, { useState, useEffect, useCallback } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { format } from 'date-fns';
import { useToast } from '@/hooks/use-toast';
import { useMasterData } from '@/contexts/MasterDataProvider';
import { convertBatchQuantityStrictly } from '@/lib/batch-mutation-guards';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Save, Weight, PackagePlus, Scale } from 'lucide-react';
import { type EnrichedBatch, type GroupedBatches } from './actions';
import { addBatchToRawMaterial, updateBatchInRawMaterial } from '../raw-material-management/actions';
import { getPackagingItems } from '../../material-loading/actions';
import { Packaging } from '@/types';

const batchFormSchema = z.object({
  materialId: z.string().min(1, "ID Materiale mancante."),
  batchId: z.string().optional(),
  lotto: z.string().optional(),
  date: z.string().refine((val) => !isNaN(Date.parse(val)), { message: "Data non valida"}),
  ddt: z.string().min(1, "Il DDT è obbligatorio."),
  grossWeight: z.coerce.number().min(0, "Il peso lordo non può essere negativo."),
  packagingId: z.string().optional(),
  netQuantity: z.coerce.number().min(0, "La quantità non può essere negativa."),
});
type BatchFormValues = z.infer<typeof batchFormSchema>;

interface BatchFormDialogProps {
  isOpen: boolean;
  onClose: (refresh?: boolean) => void;
  material: GroupedBatches;
  batch: EnrichedBatch | null;
}

export default function BatchFormDialog({ isOpen, onClose, material, batch }: BatchFormDialogProps) {
  const { toast } = useToast();
  const { globalSettings } = useMasterData();
  const [isPending, setIsPending] = useState(false);
  const [packagingItems, setPackagingItems] = useState<Packaging[]>([]);
  const [conversionNotice, setConversionNotice] = useState<string | null>(null);

  const form = useForm<BatchFormValues>({
    resolver: zodResolver(batchFormSchema),
    defaultValues: {
        packagingId: 'none'
    },
  });

  // Ricalcola il netto SOLO quando l'utente modifica manualmente Lordo o Tara (mai al montaggio/apertura)
  const recomputeNetFromGrossAndPackaging = useCallback(
    (grossVal: number, pkgId: string | undefined) => {
      if (!material || !Number.isFinite(grossVal) || grossVal < 0) return;
      const tareWeight =
        pkgId && pkgId !== 'none'
          ? packagingItems.find((p) => p.id === pkgId)?.weightKg || 0
          : 0;
      const netWeightKg = Math.max(0, grossVal - tareWeight);

      const convRes = convertBatchQuantityStrictly({
        material: {
          id: material.materialId,
          code: material.materialCode,
          unitOfMeasure: material.unitOfMeasure as any,
          conversionFactor: material.conversionFactor,
          rapportoKgMt: material.rapportoKgMt,
        },
        globalSettings,
        quantity: netWeightKg,
        inputUom: 'kg',
      });

      if (convRes.ok) {
        setConversionNotice(null);
        form.setValue('netQuantity', convRes.unitsInBaseUom);
      } else {
        setConversionNotice(convRes.error);
      }
    },
    [material, packagingItems, globalSettings, form]
  );

  useEffect(() => {
    if (isOpen) {
      getPackagingItems().then(setPackagingItems);
    }
  }, [isOpen]);

  useEffect(() => {
    if (material && isOpen) {
      setConversionNotice(null);
      if (batch) {
        const parsedDate = new Date(batch.date);
        const safeDateStr = !Number.isNaN(parsedDate.getTime())
          ? format(parsedDate, 'yyyy-MM-dd')
          : format(new Date(), 'yyyy-MM-dd');
        form.reset({
          materialId: material.materialId,
          batchId: batch.id,
          lotto: batch.lotto || '',
          date: safeDateStr,
          ddt: batch.ddt,
          grossWeight:
            batch.grossWeight !== undefined && batch.grossWeight !== null
              ? batch.grossWeight
              : material.unitOfMeasure === 'kg'
                ? batch.netQuantity
                : 0,
          netQuantity: batch.netQuantity,
          packagingId:
            batch.packagingId && batch.packagingId !== 'none'
              ? batch.packagingId
              : 'none',
        });
      } else {
        form.reset({
          materialId: material.materialId,
          batchId: undefined,
          lotto: '',
          date: format(new Date(), 'yyyy-MM-dd'),
          ddt: '',
          grossWeight: 0,
          netQuantity: 0,
          packagingId: 'none'
        });
      }
    }
  }, [isOpen, material, batch, form]);

  const onSubmit = async (values: BatchFormValues) => {
    setIsPending(true);
    const formData = new FormData();
    
    Object.entries(values).forEach(([key, value]) => {
      if (key === 'packagingId') return;
      if (value !== undefined && value !== null) formData.append(key, String(value));
    });

    const isNonePkg = !values.packagingId || values.packagingId === 'none';
    const pkg = !isNonePkg ? packagingItems.find(p => p.id === values.packagingId) : undefined;
    formData.append('packagingId', pkg ? pkg.id : '');
    formData.append('tareWeight', String(pkg?.weightKg || 0));
    formData.append('tareName', pkg?.name || '');

    const result = batch
      ? await updateBatchInRawMaterial(formData)
      : await addBatchToRawMaterial(formData);

    toast({
      title: result.success ? "Successo" : "Errore",
      description: result.message,
      variant: result.success ? "default" : "destructive",
    });

    if (result.success) {
      onClose(true);
    }
    setIsPending(false);
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{batch ? 'Modifica Lotto' : 'Aggiungi Nuovo Lotto'}</DialogTitle>
          <DialogDescription>
            Stai gestendo un lotto per il materiale: <span className="font-bold text-primary">{material.materialCode}</span>
          </DialogDescription>
          {batch && (
            <p className="text-[11px] text-muted-foreground bg-blue-50/60 dark:bg-blue-950/20 p-2.5 rounded-md border border-blue-200 dark:border-blue-900 mt-2">
              ℹ️ <strong>Modifica SSoT in-place:</strong> aggiorna tara, imballo, DDT o correggi peso/quantità senza duplicare lo stock. Non è consentito rinominare un lotto o ridurlo sotto le quantità già scaricate.
            </p>
          )}
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 py-4">
            <div className="grid grid-cols-2 gap-4">
                <FormField control={form.control} name="lotto" render={({ field }) => ( <FormItem> <FormLabel>N° Lotto</FormLabel> <FormControl><Input placeholder="Lotto" {...field} /></FormControl> <FormMessage /> </FormItem> )} />
                <FormField control={form.control} name="date" render={({ field }) => ( <FormItem> <FormLabel>Data Ricezione</FormLabel> <FormControl><Input type="date" {...field} /></FormControl> <FormMessage /> </FormItem> )} />
            </div>
            
            <FormField control={form.control} name="ddt" render={({ field }) => ( <FormItem> <FormLabel>Documento di Trasporto (DDT)</FormLabel> <FormControl><Input placeholder="Numero DDT" {...field} /></FormControl> <FormMessage /> </FormItem> )} />
            
            <div className="bg-muted/30 p-4 rounded-lg space-y-4 border">
                <h4 className="text-sm font-semibold flex items-center gap-2 mb-2">
                    <Scale className="h-4 w-4 text-primary" /> Calcolo Pesi e Quantità
                </h4>
                
                <FormField
                    control={form.control}
                    name="packagingId"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>Tara Predefinita (Imballo)</FormLabel>
                            <Select
                              onValueChange={(val) => {
                                field.onChange(val);
                                const currentGross = Number(form.getValues('grossWeight'));
                                if (Number.isFinite(currentGross) && currentGross > 0) {
                                  recomputeNetFromGrossAndPackaging(currentGross, val);
                                }
                              }}
                              value={field.value}
                            >
                                <FormControl>
                                    <SelectTrigger>
                                        <SelectValue placeholder="Seleziona una tara" />
                                    </SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                    <SelectItem value="none">Nessuna Tara (0 kg)</SelectItem>
                                    {packagingItems.map((item) => (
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

                <div className="grid grid-cols-2 gap-4">
                    <FormField control={form.control} name="grossWeight" render={({ field }) => (
                        <FormItem>
                            <FormLabel>Peso Lordo (KG)</FormLabel>
                            <FormControl>
                              <Input
                                type="number"
                                step="any"
                                {...field}
                                onChange={(e) => {
                                  field.onChange(e);
                                  const raw = e.target.value;
                                  if (raw !== '') {
                                    const num = Number(raw);
                                    if (Number.isFinite(num) && num >= 0) {
                                      recomputeNetFromGrossAndPackaging(num, form.getValues('packagingId'));
                                    }
                                  }
                                }}
                              />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )} />

                    <FormField control={form.control} name="netQuantity" render={({ field }) => (
                        <FormItem>
                            <FormLabel className="flex items-center text-primary font-bold">
                                {material.unitOfMeasure === 'kg' ? 'Netto (KG)' : `Netto (${material.unitOfMeasure.toUpperCase()})`}
                            </FormLabel>
                            <FormControl><Input type="number" step="any" {...field} /></FormControl>
                            <FormMessage />
                        </FormItem>
                    )} />
                </div>
                <p className="text-[10px] text-muted-foreground italic text-center">
                    Modificando Peso Lordo o Tara, il campo Netto viene ricalcolato automaticamente se la conversione è configurata.
                </p>
                {conversionNotice && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded p-2 text-center">
                    {conversionNotice} Inserisci manualmente il Netto in {material.unitOfMeasure.toUpperCase()}.
                  </p>
                )}
            </div>
            
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onClose()} disabled={isPending}>Annulla</Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                {batch ? 'Salva Modifiche' : 'Aggiungi Lotto'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
