import React, { Suspense } from 'react';
import AdminAuthGuard from '@/components/AdminAuthGuard';
import AppShell from '@/components/layout/AppShell';
import { Loader2 } from 'lucide-react';
import MrpSimulationClientPage from './MrpSimulationClientPage';
import { getPlannedJobOrders, getProductionJobOrders, getCompletedJobOrders, getRequiredDataForJobs } from '../data-management/actions';
import { getPurchaseOrders } from '../purchase-orders/actions';
import { getGlobalSettings } from '@/lib/settings-actions';
import { getDrafts } from './actions';
import { adminDb } from '@/lib/firebase-admin';
import { hasValidAdminSession } from '@/lib/server-auth';
import { Article, RawMaterial } from '@/types';
import { convertTimestampsToDates } from '@/lib/utils';

export const dynamic = 'force-dynamic';

async function getAllRawMaterialsForSimulation() {
    console.log("[MRP-FETCH] Inizio scaricamento globale anagrafica materiali con idratazione SSoT...");
    
    // FETCH SSoT: Materials + Withdrawals for perfect stock parity
    const [materialsSnap, withdrawalsSnap] = await Promise.all([
        adminDb.collection("rawMaterials").get(),
        adminDb.collection("materialWithdrawals").get()
    ]);
    
    // Group withdrawals by materialId
    const withdrawalsByMaterial = new Map<string, any[]>();
    withdrawalsSnap.docs.forEach(doc => {
        const data = doc.data();
        const mid = data.materialId;
        if (!mid) return;
        if (!withdrawalsByMaterial.has(mid)) withdrawalsByMaterial.set(mid, []);
        withdrawalsByMaterial.get(mid)!.push({ ...convertTimestampsToDates(data), id: doc.id });
    });

    // Dynamically import hydration logic to keep page clean
    const { hydrateMaterialWithWithdrawals } = await import('@/lib/stock-logic');
    
    const materials = materialsSnap.docs.map(doc => {
        try {
            const rawMat = { 
                ...convertTimestampsToDates(doc.data()), 
                id: doc.id 
            } as RawMaterial;
            
            const matWithdrawals = withdrawalsByMaterial.get(doc.id) || [];
            
            // HYDRATION: Apply SSoT logic to recalculate currentQuantity per batch and totalStock
            return hydrateMaterialWithWithdrawals(rawMat, matWithdrawals);
        } catch (err) {
            console.error(`[MRP-FETCH] ERRORE idratazione materiale ${doc.id}:`, err);
            return { id: doc.id, code: 'ERROR', currentStockUnits: 0, batches: [] } as any as RawMaterial;
        }
    });
    
    console.log(`[MRP-FETCH] Scaricati e idratati ${materials.length} materiali.`);
    return { materials };
}

export default async function AdminMrpSimulationPage() {
    const canLoadSsrData = await hasValidAdminSession();
    if (!canLoadSsrData) {
        return (
            <AdminAuthGuard>
                <AppShell>
                    <Suspense fallback={
                        <div className="flex flex-col items-center justify-center h-64 gap-4">
                            <Loader2 className="h-8 w-8 animate-spin text-primary" />
                            <p className="text-muted-foreground">Caricamento simulatore MRP...</p>
                        </div>
                    }>
                        <MrpSimulationClientPage
                            initialArticles={[]}
                            initialMaterials={[]}
                            allJobs={[]}
                            purchaseOrders={[]}
                            globalSettings={null}
                            initialDrafts={[]}
                        />
                    </Suspense>
                </AppShell>
            </AdminAuthGuard>
        );
    }

    const planned = await getPlannedJobOrders();
    const production = await getProductionJobOrders();
    // SOURCE OF TRUTH (SSoT): Escludiamo i completati che non impegnano più stock
    const allJobs = [...planned, ...production];

    // Identifichiamo i materiali necessari
    const requiredData = await getRequiredDataForJobs(allJobs);
    const materialCodes = requiredData.materials.map((m: any) => m.code);
    
    // Scarichiamo tutti gli ordini fornitore attivi per garantire la copertura PO a qualsiasi articolo simulato
    const allPOs = await getPurchaseOrders();
    const purchaseOrders = allPOs.filter(po => {
        const status = (po.status || '').toLowerCase();
        return status !== 'completed' && status !== 'cancelled' && status !== 'received';
    });
    const globalSettings = await getGlobalSettings();
    const drafts = await getDrafts();

    // Ottimizzazione: scarichiamo l'anagrafica materiali idratata (SSoT)
    const { materials } = await getAllRawMaterialsForSimulation();

    return (
        <AdminAuthGuard>
            <AppShell>
                <Suspense fallback={
                    <div className="flex flex-col items-center justify-center h-64 gap-4">
                        <Loader2 className="h-8 w-8 animate-spin text-primary" />
                        <p className="text-muted-foreground">Caricamento simulatore MRP...</p>
                    </div>
                }>
                    <MrpSimulationClientPage
                        initialArticles={[]}
                        initialMaterials={JSON.parse(JSON.stringify(materials))}
                        allJobs={JSON.parse(JSON.stringify(allJobs))}
                        purchaseOrders={JSON.parse(JSON.stringify(purchaseOrders))}
                        globalSettings={JSON.parse(JSON.stringify(globalSettings))}
                        initialDrafts={JSON.parse(JSON.stringify(drafts))}
                    />
                </Suspense>
            </AppShell>
        </AdminAuthGuard>
    );
}
