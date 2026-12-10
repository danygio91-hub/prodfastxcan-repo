
"use client"

import React, { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { Loader2, AlertCircle, Printer } from 'lucide-react';
import { getOptimizedODLData } from '@/app/admin/data-management/actions';
import { Button } from '@/components/ui/button';
import AdminAuthGuard from '@/components/AdminAuthGuard';
import type { JobOrder, RawMaterial, Article, WorkCycle, WorkPhaseTemplate } from '@/types';
import type { GlobalSettings } from '@/lib/settings-types';
import ODLPrintTemplate from '@/components/production-console/ODLPrintTemplate';
import { getODLConfig } from '@/app/admin/settings/odl-actions';
import { getGlobalSettings } from '@/lib/settings-actions';
import { getDepartments } from '@/app/admin/department-management/actions';
import { getWorkPhaseTemplates } from '@/app/admin/work-phase-management/actions';
import { getWorkCycles } from '@/app/admin/programmazione/actions';
import { ODLConfig, DEFAULT_ODL_CONFIG } from '@/lib/odl-config';

function PrintPageContent() {
  const searchParams = useSearchParams();
  const jobId = searchParams.get('jobId');

  const [job, setJob] = useState<JobOrder | null>(null);
  const [article, setArticle] = useState<Article | null>(null);
  const [materials, setMaterials] = useState<RawMaterial[]>([]);
  const [contoLavoroMap, setContoLavoroMap] = useState<Record<string, string[]>>({});
  const [materialsByCode, setMaterialsByCode] = useState<Record<string, RawMaterial>>({});
  const [departments, setDepartments] = useState<any[]>([]);
  const [globalSettings, setGlobalSettings] = useState<GlobalSettings | null>(null);
  const [phaseTemplates, setPhaseTemplates] = useState<WorkPhaseTemplate[]>([]);
  const [workCycles, setWorkCycles] = useState<WorkCycle[]>([]);
  const [config, setConfig] = useState<ODLConfig>(DEFAULT_ODL_CONFIG);
  const [qrRule, setQrRule] = useState<string>("{ordinePF}@{details}@{qta}");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchData() {
      if (!jobId) {
        setError('ID Commessa non fornito.');
        setLoading(false);
        return;
      }

      try {
        const [odlData, odlConfig, loadedGlobalSettings, depts, loadedPhaseTemplates, loadedWorkCycles] = await Promise.all([
          getOptimizedODLData(jobId),
          getODLConfig(),
          getGlobalSettings(),
          getDepartments(),
          getWorkPhaseTemplates(),
          getWorkCycles(),
        ]);

        setConfig(odlConfig);
        setDepartments(depts);
        setGlobalSettings(loadedGlobalSettings);
        setPhaseTemplates(loadedPhaseTemplates || []);
        setWorkCycles(loadedWorkCycles || []);
        if (loadedGlobalSettings?.jobOrderQrCodeRule) {
          setQrRule(loadedGlobalSettings.jobOrderQrCodeRule);
        }

        if (odlData && odlData.job) {
          setJob(odlData.job);
          setArticle(odlData.article as Article | null);
          setMaterials(odlData.materials as RawMaterial[]);
          if (odlData.contoLavoroMap) setContoLavoroMap(odlData.contoLavoroMap);
          if (odlData.materialsByCode) setMaterialsByCode(odlData.materialsByCode);
        } else {
          setError('Commessa non trovata.');
        }
      } catch (err) {
        console.error("Errore fetch stampa:", err);
        setError('Errore durante il recupero dei dati.');
      } finally {
        setLoading(false);
      }
    }

    fetchData();
  }, [jobId]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4">
        <Loader2 className="h-12 w-12 animate-spin text-primary" />
        <p className="text-muted-foreground font-medium">Generazione Scheda di Lavorazione...</p>
      </div>
    );
  }

  if (error || !job) {
    return (
      <div className="flex flex-col items-center justify-center h-screen gap-4 p-4 text-center">
        <AlertCircle className="h-16 w-16 text-destructive" />
        <h1 className="text-2xl font-bold">{error || 'Errore di sistema'}</h1>
        <Button onClick={() => window.close()} variant="outline">Chiudi</Button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-100 py-8 print:bg-white print:py-0">
      {/* Print specific control header - hidden during print */}
      <div className="max-w-[29.7cm] mx-auto mb-6 print:hidden bg-slate-800 text-white p-4 rounded-lg flex justify-between items-center shadow-lg">
        <div className="space-y-1">
          <h3 className="font-bold text-lg">Anteprima Scheda Lavorazione (ODL)</h3>
          <p className="text-xs opacity-70">Verifica i dati. La stampa è ottimizzata per A4 Orizzontale.</p>
        </div>
        <div className="flex gap-2 text-black">
          <Button variant="secondary" onClick={() => window.close()} size="sm" className="bg-slate-700 hover:bg-slate-600 text-white border-0">Chiudi</Button>
          <Button onClick={() => window.print()} size="sm" className="text-white"><Printer className="mr-2 h-4 w-4" />Stampa Ora</Button>
        </div>
      </div>

      {/* Main Print Container */}
      <div className="mx-auto bg-white shadow-2xl print:shadow-none print:w-full print:h-full">
        <ODLPrintTemplate
          job={job}
          article={article}
          materials={materials}
          config={config}
          qrRule={qrRule}
          globalSettings={globalSettings}
          departments={departments}
          phaseTemplates={phaseTemplates}
          workCycles={workCycles}
          contoLavoroMap={contoLavoroMap}
          materialsByCode={materialsByCode}
        />
      </div>

      <style jsx global>{`
        @page {
          size: landscape;
          margin: 0;
        }
        @media print {
          body {
            background-color: white !important;
            -webkit-print-color-adjust: exact;
            margin: 0;
            padding: 0;
          }
          .print\:hidden {
            display: none !important;
          }
        }
      `}</style>
    </div>
  );
}

export default function ODLPrintPage() {
  return (
    <AdminAuthGuard>
      <Suspense fallback={
        <div className="flex flex-col items-center justify-center h-screen gap-4">
          <Loader2 className="h-12 w-12 animate-spin text-primary" />
          <p className="text-muted-foreground animate-pulse">Caricamento...</p>
        </div>
      }>
        <PrintPageContent />
      </Suspense>
    </AdminAuthGuard>
  );
}
