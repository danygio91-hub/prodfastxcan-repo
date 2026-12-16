
import AdminAuthGuard from '@/components/AdminAuthGuard';
import AppShell from '@/components/layout/AppShell';
import NonConformityClientPage from './NonConformityClientPage';
import { getIncomingNonConformityReports, getProductionProblemReports } from './actions';
import { hasValidAdminSession } from '@/lib/server-auth';
import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function NonConformityReportsPage() {
  const canLoadSsrData = await hasValidAdminSession();
  const [incomingReports, productionReports] = canLoadSsrData
    ? await Promise.all([
        getIncomingNonConformityReports(),
        getProductionProblemReports(),
      ])
    : [[], []];

  return (
    <AdminAuthGuard>
      <AppShell>
        <Suspense fallback={
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="ml-4 text-muted-foreground">Caricamento non conformità...</p>
          </div>
        }>
          <NonConformityClientPage 
            initialIncomingReports={incomingReports} 
            initialProductionReports={productionReports}
         />
        </Suspense>
      </AppShell>
    </AdminAuthGuard>
  );
}
