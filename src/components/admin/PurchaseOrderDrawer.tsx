'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Truck, Loader2, ExternalLink } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useMasterData } from '@/contexts/MasterDataProvider';
import type { PurchaseOrder, RawMaterial } from '@/types';
import { getPurchaseOrders } from '@/app/admin/purchase-orders/actions';
import { getRawMaterials } from '@/app/admin/raw-material-management/actions';
import PurchaseOrderManagementClientPage from '@/app/admin/purchase-orders/PurchaseOrderManagementClientPage';

export interface PurchaseOrderDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOrdersChanged?: () => void;
}

export function PurchaseOrderDrawer({
  open,
  onOpenChange,
  onOrdersChanged,
}: PurchaseOrderDrawerProps) {
  const { toast } = useToast();
  const { rawMaterials: masterRawMaterials } = useMasterData();

  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [fallbackMaterials, setFallbackMaterials] = useState<RawMaterial[]>([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const masterCountRef = useRef(masterRawMaterials.length);
  masterCountRef.current = masterRawMaterials.length;

  const fallbackCountRef = useRef(fallbackMaterials.length);
  fallbackCountRef.current = fallbackMaterials.length;

  useEffect(() => {
    if (!open) return;

    let isCancelled = false;
    setIsLoading(true);

    const needsMaterialsFallback =
      masterCountRef.current === 0 && fallbackCountRef.current === 0;

    Promise.all([
      getPurchaseOrders(),
      needsMaterialsFallback ? getRawMaterials() : Promise.resolve(null),
    ])
      .then(([loadedOrders, loadedMaterials]) => {
        if (isCancelled) return;
        setOrders(loadedOrders);
        if (loadedMaterials) {
          setFallbackMaterials(loadedMaterials);
        }
        setHasLoadedOnce(true);
      })
      .catch((err) => {
        console.error('Errore caricamento ordini fornitore nel cassetto:', err);
        if (!isCancelled) {
          toast({
            variant: 'destructive',
            title: 'Errore Ordini Fornitore',
            description: 'Impossibile caricare gli ordini fornitore.',
          });
        }
      })
      .finally(() => {
        if (!isCancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [open, toast]);

  const effectiveMaterials =
    masterRawMaterials.length > 0 ? masterRawMaterials : fallbackMaterials;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-5xl p-0 flex flex-col h-full overflow-hidden bg-background border-l border-border shadow-2xl"
      >
        <SheetHeader className="p-5 pb-3.5 pr-12 border-b bg-gradient-to-r from-blue-500/10 via-background to-background shrink-0">
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/30 shadow-xs">
                <Truck className="h-5 w-5" />
              </div>
              <div>
                <SheetTitle className="text-lg font-bold">Ordini Fornitore</SheetTitle>
                <SheetDescription className="text-xs text-muted-foreground mt-0.5">
                  Gestisci ordini aperti, evasioni e importazioni Excel in sovrimpressione al Magazzino Live.
                </SheetDescription>
              </div>
            </div>

            <Link
              href="/admin/purchase-orders"
              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-primary transition-colors whitespace-nowrap pt-1"
            >
              <span>Apri pagina intera</span>
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
        </SheetHeader>

        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          {!hasLoadedOnce && isLoading ? (
            <div className="flex-1 flex flex-col items-center justify-center p-12 text-muted-foreground">
              <Loader2 className="h-8 w-8 animate-spin text-primary mb-3" />
              <p className="text-sm font-medium">Caricamento ordini fornitore...</p>
            </div>
          ) : (
            <PurchaseOrderManagementClientPage
              embedded
              initialOrders={orders}
              rawMaterials={effectiveMaterials}
              onOrdersChanged={onOrdersChanged}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default PurchaseOrderDrawer;

