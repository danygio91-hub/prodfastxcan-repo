
import AdminAuthGuard from '@/components/AdminAuthGuard';
import AppShell from '@/components/layout/AppShell';
import { getArticles, getWorkCycles } from './actions';
import { getDepartments } from '../department-management/actions';
import { getWorkPhaseTemplates } from '../work-phase-management/actions';
import { getGlobalSettings } from '@/lib/settings-actions';
import { hasValidAdminSession } from '@/lib/server-auth';
import ArticleManagementClientPage from './ArticleManagementClientPage';
import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';

export const dynamic = 'force-dynamic';

interface PageProps {
  searchParams?: { [key: string]: string | string[] | undefined };
}

export default async function ArticleManagementPage({ searchParams }: PageProps) {
  const rawSearch = searchParams?.search || searchParams?.q || searchParams?.code;
  const initialSearch = typeof rawSearch === 'string' ? rawSearch.trim() : undefined;

  const canLoadSsrData = await hasValidAdminSession();
  const [
    initialArticles,
    initialDepartments,
    initialWorkCycles,
    initialPhaseTemplates,
    initialGlobalSettings,
  ] = canLoadSsrData
    ? await Promise.all([
        getArticles(initialSearch),
        getDepartments().catch(() => []),
        getWorkCycles().catch(() => []),
        getWorkPhaseTemplates().catch(() => []),
        getGlobalSettings().catch(() => null),
      ])
    : [[], [], [], [], null];

  return (
    <AdminAuthGuard>
      <AppShell>
        <Suspense fallback={
          <div className="flex items-center justify-center h-64">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="ml-4 text-muted-foreground">Caricamento articoli...</p>
          </div>
        }>
          <ArticleManagementClientPage
            initialArticles={initialArticles}
            initialDepartments={initialDepartments}
            initialWorkCycles={initialWorkCycles}
            initialPhaseTemplates={initialPhaseTemplates}
            initialGlobalSettings={initialGlobalSettings}
          />
        </Suspense>
      </AppShell>
    </AdminAuthGuard>
  );
}
