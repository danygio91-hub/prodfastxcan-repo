import { getAvailableJobsForPacking } from './actions';
import PackingClientPage from './PackingClientPage';
import AuthGuard from '@/components/AuthGuard';
import AppShell from '@/components/layout/AppShell';
import PackingAccessGuard from '@/components/operator/PackingAccessGuard';
import { hasValidPackingSession } from '@/lib/server-auth';

export const dynamic = 'force-dynamic';

export const metadata = {
    title: 'Packing List & Spedizioni | MES',
    description: 'Gestione spedizioni e generazione packing list.',
};

export default async function PackingPage() {
    const canLoadSsrData = await hasValidPackingSession();
    const jobs = canLoadSsrData ? await getAvailableJobsForPacking() : [];
    
    const serializedJobs = JSON.parse(JSON.stringify(jobs));

    return (
        <AuthGuard>
            <AppShell>
                <PackingAccessGuard>
                    <PackingClientPage initialJobs={serializedJobs} />
                </PackingAccessGuard>
            </AppShell>
        </AuthGuard>
    );
}
