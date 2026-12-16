
import AdminAuthGuard from '@/components/AdminAuthGuard';
import AppShell from '@/components/layout/AppShell';
import { getPurchaseOrders } from './actions';
import { getRawMaterials } from '../raw-material-management/actions';
import { hasValidAdminSession } from '@/lib/server-auth';
import PurchaseOrderManagementClientPage from './PurchaseOrderManagementClientPage';
import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function PurchaseOrdersPage() {
  const canLoadSsrData = await hasValidAdminSession();
  const [initialOrders, rawMaterials] = canLoadSsrData
    ? await Promise.all([
        getPurchaseOrders(),
        getRawMaterials(),
      ])
    : [[], []];

  return (
    <AdminAuthGuard>
      <AppShell>
        <Suspense fallback={
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="ml-4 text-muted-foreground">Caricamento ordini fornitore...</p>
          </div>
        }>
          <PurchaseOrderManagementClientPage initialOrders={initialOrders} rawMaterials={rawMaterials} />
        </Suspense>
      </AppShell>
    </AdminAuthGuard>
  );
}
