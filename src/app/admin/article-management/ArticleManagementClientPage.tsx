"use client";

import React, { useState, useEffect, useRef, useCallback } from 'react';
import * as XLSX from 'xlsx';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/components/auth/AuthProvider';
import { useMasterData } from '@/contexts/MasterDataProvider';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import {
  ClipboardList,
  PlusCircle,
  Search,
  Trash2,
  Edit,
  Upload,
  Loader2,
  BarChart3,
  Copy,
  XCircle,
  RefreshCcw,
  Timer,
  Save,
  FileSpreadsheet,
  Download,
  AlertTriangle,
} from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import type { Article, Department, WorkCycle, WorkPhaseTemplate } from '@/types';
import type { GlobalSettings } from '@/lib/settings-types';
import QuickArticleEditDrawer from '@/components/mrp/QuickArticleEditDrawer';
import {
  deleteArticle,
  getArticleImportTemplateData,
  validateUnifiedArticlesImport,
  commitUnifiedArticlesImport,
  getArticles,
  syncAllHistoricalToTargets,
} from './actions';
import { useRouter, useSearchParams } from 'next/navigation';
import { getArticleDefaultDepartment } from '@/lib/department-utils';
import {
  buildUnifiedArticlesTemplateWorkbook,
  type UnifiedArticlesValidationReport,
} from '@/lib/article-import-utils';
import { quickArticleCache } from '@/lib/quick-article-cache';
import { useDebounce } from '../../../hooks/use-debounce';

interface ArticleManagementClientPageProps {
  initialArticles: Article[];
  initialDepartments?: Department[];
  initialWorkCycles?: WorkCycle[];
  initialPhaseTemplates?: WorkPhaseTemplate[];
  initialGlobalSettings?: GlobalSettings | null;
}

const SECTION_BADGE_LABELS: Record<string, string> = {
  BOM: 'BOM',
  REPARTO: 'Reparto',
  CICLI_TEMPI: 'Cicli/Tempi',
  IMBALLO_NOTE: 'Imballo/Note',
};

export default function ArticleManagementClientPage({
  initialArticles,
  initialDepartments = [],
  initialWorkCycles = [],
  initialPhaseTemplates = [],
  initialGlobalSettings = null,
}: ArticleManagementClientPageProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const searchParamFromUrl = searchParams.get('search') || searchParams.get('q') || searchParams.get('code') || '';

  const [searchTerm, setSearchTerm] = useState(searchParamFromUrl);
  const debouncedSearchTerm = useDebounce(searchTerm, 400);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'create' | 'edit'>('edit');
  const [drawerInitialTab, setDrawerInitialTab] = useState<'times' | 'bom'>('times');
  const [drawerArticleCode, setDrawerArticleCode] = useState<string | null>(null);

  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [isImportingUnified, setIsImportingUnified] = useState(false);
  const [isSavingBulk, setIsSavingBulk] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  const { user, operator } = useAuth();
  const { globalSettings: masterGlobalSettings, refreshMasterData } = useMasterData();
  const isAdmin = operator?.role === 'admin';
  const effectiveGlobalSettings = masterGlobalSettings ?? initialGlobalSettings;

  const [importReport, setImportReport] = useState<UnifiedArticlesValidationReport | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  useEffect(() => {
    if (searchParamFromUrl && searchParamFromUrl !== searchTerm) {
      setSearchTerm(searchParamFromUrl);
    }
  }, [searchParamFromUrl]);

  const isInitialMount = useRef(true);
  const [articles, setArticles] = useState<Article[]>(initialArticles);
  const [hasMore, setHasMore] = useState(initialArticles.length >= 50);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedArticleIds, setSelectedArticleIds] = useState<Set<string>>(new Set());

  const lastSearchTermRef = useRef(debouncedSearchTerm);

  const refreshData = useCallback(async (overrideTerm?: string) => {
    const currentSearch = overrideTerm !== undefined ? overrideTerm : debouncedSearchTerm;
    lastSearchTermRef.current = currentSearch;
    setIsSearching(true);

    try {
      const result = await getArticles(currentSearch);
      if (currentSearch === lastSearchTermRef.current) {
        setArticles(result);
        setHasMore(result.length >= 50);
        setIsSearching(false);
      }
    } catch {
      if (currentSearch === lastSearchTermRef.current) {
        setIsSearching(false);
      }
    }
  }, [debouncedSearchTerm]);

  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      if (searchParamFromUrl) {
        const isAlreadyFiltered =
          initialArticles.length > 0 &&
          initialArticles.length < 50 &&
          initialArticles.some((a) => a.code.toUpperCase().includes(searchParamFromUrl.toUpperCase().trim()));

        if (!isAlreadyFiltered) {
          refreshData(searchParamFromUrl);
        }
      }
      return;
    }
    refreshData();
  }, [debouncedSearchTerm, refreshData, searchParamFromUrl, initialArticles]);

  useEffect(() => {
    setArticles(initialArticles);
    setHasMore(initialArticles.length >= 50);
  }, [initialArticles]);

  useEffect(() => {
    const handleGlobalRefresh = () => {
      refreshData();
    };
    window.addEventListener('app:refresh', handleGlobalRefresh);
    return () => window.removeEventListener('app:refresh', handleGlobalRefresh);
  }, [refreshData]);

  const handleLoadMore = async () => {
    if (articles.length === 0) return;
    setIsLoadingMore(true);
    try {
      const lastCode = articles[articles.length - 1].code;
      const nextBatch = await getArticles(searchTerm, lastCode);
      setArticles((prev) => {
        const newIds = new Set(nextBatch.map((a) => a.id));
        const filteredPrev = prev.filter((a) => !newIds.has(a.id));
        return [...filteredPrev, ...nextBatch];
      });
      setHasMore(nextBatch.length >= 50);
    } catch { }
    setIsLoadingMore(false);
  };

  const handleOpenCreateDrawer = () => {
    setDrawerMode('create');
    setDrawerInitialTab('bom');
    setDrawerArticleCode(null);
    setDrawerOpen(true);
  };

  const handleOpenEditDrawer = (article: Article, tab: 'times' | 'bom' = 'times') => {
    setDrawerMode('edit');
    setDrawerInitialTab(tab);
    setDrawerArticleCode(article.code || article.id);
    setDrawerOpen(true);
  };

  const handleDrawerUpdated = useCallback(
    (updatedArticle: Article) => {
      setArticles((prev) => {
        const targetUpper = (updatedArticle.code || updatedArticle.id || '').trim().toUpperCase();
        const exists = prev.some(
          (a) => a.id === updatedArticle.id || (a.code || '').trim().toUpperCase() === targetUpper
        );
        if (exists) {
          return prev.map((a) =>
            a.id === updatedArticle.id || (a.code || '').trim().toUpperCase() === targetUpper
              ? { ...a, ...updatedArticle }
              : a
          );
        }
        return [updatedArticle, ...prev];
      });
      void refreshMasterData();
    },
    [refreshMasterData]
  );

  const handleDrawerClose = useCallback(
    (refreshed?: boolean) => {
      setDrawerOpen(false);
      if (refreshed) {
        void refreshData();
      }
    },
    [refreshData]
  );

  const handleDelete = async (articleId: string) => {
    const result = await deleteArticle(articleId);
    toast({
      title: result.success ? "Successo" : "Errore",
      description: result.message,
      variant: result.success ? "default" : "destructive",
    });
    if (result.success) {
      setArticles((prev) => prev.filter((a) => a.id !== articleId));
      quickArticleCache.invalidate();
      void refreshMasterData();
      router.refresh();
    }
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedArticleIds(new Set(articles.map((a) => a.id)));
    } else {
      setSelectedArticleIds(new Set());
    }
  };

  const handleSelectArticle = (id: string, checked: boolean) => {
    const newSelected = new Set(selectedArticleIds);
    if (checked) {
      newSelected.add(id);
    } else {
      newSelected.delete(id);
    }
    setSelectedArticleIds(newSelected);
  };

  const handleExportBOM = () => {
    const articlesToExport = articles.filter((a) => selectedArticleIds.has(a.id));
    const flatBOM: any[] = [];

    for (const article of articlesToExport) {
      if (!article.billOfMaterials || article.billOfMaterials.length === 0) continue;
      for (const item of article.billOfMaterials) {
        flatBOM.push({
          "Articolo Padre": article.code,
          "Componente": item.component,
          "Unità di Misura": item.unit || "",
          "Q.tà per Pz": item.quantity,
          "L. Taglio (mm)": item.lunghezzaTaglioMm || "",
          "Scarto (%)": item.scrapPercentage && Number(item.scrapPercentage) > 0 ? Number(item.scrapPercentage) : "",
          "Note": item.note || "",
        });
      }
    }

    if (flatBOM.length === 0) {
      toast({ title: "Nessun dato", description: "Gli articoli selezionati non hanno componenti nella distinta base." });
      return;
    }

    const ws = XLSX.utils.json_to_sheet(flatBOM);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Distinta_Base_BOM");
    XLSX.writeFile(wb, "BOM_Esportate.xlsx");
    toast({ title: "Esportazione Completata", description: `Esportate ${flatBOM.length} righe BOM per ${articlesToExport.length} articoli.` });
  };

  const handleDownloadUnifiedTemplate = async () => {
    setIsDownloadingTemplate(true);
    try {
      const catalogs = await getArticleImportTemplateData();
      const wb = buildUnifiedArticlesTemplateWorkbook(catalogs);
      XLSX.writeFile(wb, "template_import_articoli_unificato.xlsx");
      toast({
        title: "Template Articoli Scaricato",
        description: "Include i fogli Articoli_Cicli, Distinta_Base_BOM, Tempi_Fasi e Legenda_Valori_Validi.",
      });
    } catch {
      toast({ variant: "destructive", title: "Errore", description: "Impossibile generare il template articoli." });
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const handleUnifiedFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setIsImportingUnified(true);
    toast({ title: "Analisi File Articoli...", description: "Validazione fogli BOM, reparti, cicli e tempi in corso." });

    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data, { type: 'array' });
      const sheetsData: Record<string, Record<string, any>[]> = {};
      for (const sheetName of workbook.SheetNames) {
        const ws = workbook.Sheets[sheetName];
        if (ws) {
          sheetsData[sheetName] = XLSX.utils.sheet_to_json(ws, { raw: true, defval: '' });
        }
      }

      const report = await validateUnifiedArticlesImport(sheetsData);
      if (
        report.newArticles.length === 0 &&
        report.updatedArticles.length === 0 &&
        report.invalidArticles.length === 0
      ) {
        toast({
          variant: "destructive",
          title: "Nessuna riga valida trovata",
          description: "Controlla i nomi delle colonne o scarica il Template Articoli.",
        });
      } else {
        setImportReport(report);
      }
    } catch {
      toast({ variant: "destructive", title: "Errore File", description: "Impossibile leggere il file Excel." });
    } finally {
      setIsImportingUnified(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleConfirmUnifiedImport = async () => {
    if (!importReport || !user) return;
    const allValid = [...importReport.newArticles, ...importReport.updatedArticles];
    if (allValid.length === 0) return;

    setIsSavingBulk(true);
    try {
      const result = await commitUnifiedArticlesImport(allValid, user.uid);
      toast({
        title: result.success ? "Importazione Unificata Completata" : "Errore",
        description: result.message,
        variant: result.success ? "default" : "destructive",
      });
      if (result.success) {
        setImportReport(null);
        quickArticleCache.invalidate();
        await Promise.all([refreshData(), refreshMasterData()]);
        router.refresh();
      }
    } finally {
      setIsSavingBulk(false);
    }
  };

  const handleMassiveSync = async () => {
    if (!isAdmin) return;
    setIsSyncing(true);
    try {
      const res = await syncAllHistoricalToTargets();
      toast({
        title: res.success ? "Sincronizzazione Completata" : "Errore",
        description: res.message,
        variant: res.success ? "default" : "destructive",
      });
      if (res.success) {
        quickArticleCache.invalidate();
        void refreshMasterData();
        router.refresh();
      }
    } catch {
      toast({ variant: "destructive", title: "Errore", description: "Si è verificato un errore durante la sincronizzazione." });
    } finally {
      setIsSyncing(false);
    }
  };

  const totalWarningsCount = importReport
    ? [...importReport.newArticles, ...importReport.updatedArticles, ...importReport.invalidArticles].filter(
      (x) => x.warnings.length > 0
    ).length
    : 0;

  return (
    <>
      <div className="space-y-6">
        <header className="flex flex-col sm:flex-row justify-between items-start gap-4">
          <div>
            <h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3">
              <ClipboardList className="h-8 w-8 text-primary" />
              Anagrafica Articoli
            </h1>
            <p className="text-muted-foreground mt-1">Gestisci distinta base, reparti, cicli e tempi standard da un'unica vista.</p>
          </div>
          <div className="flex items-center gap-2 pt-2 w-full sm:w-auto flex-wrap justify-end">
            <input type="file" ref={fileInputRef} onChange={handleUnifiedFileChange} accept=".xlsx, .xls" className="hidden" />

            <Button
              onClick={handleDownloadUnifiedTemplate}
              variant="outline"
              size="sm"
              disabled={isDownloadingTemplate}
              className="bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/50 text-amber-700 dark:text-amber-400 h-9 px-3"
            >
              {isDownloadingTemplate ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileSpreadsheet className="mr-2 h-4 w-4" />}
              Scarica Template Articoli
            </Button>

            <Button
              onClick={() => fileInputRef.current?.click()}
              variant="outline"
              size="sm"
              disabled={isImportingUnified}
              className="h-9 px-3"
            >
              {isImportingUnified ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
              Importa Articoli (Excel)
            </Button>

            {isAdmin && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="outline" size="sm" disabled={isSyncing} className="bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/50 text-emerald-700 dark:text-emerald-400 h-9 px-3">
                    {isSyncing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCcw className="mr-2 h-4 w-4" />}
                    Sincronizza Target dallo Storico
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Conferma Sincronizzazione Massiva</AlertDialogTitle>
                    <AlertDialogDescription>
                      Questa azione sovrascriverà i tempi previsti (Target) di TUTTI gli articoli con le medie storiche reali calcolate, ove disponibili.
                      <br /><br />
                      <strong className="text-destructive text-sm italic">L'operazione è massiva e non può essere annullata facilmente.</strong>
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Annulla</AlertDialogCancel>
                    <AlertDialogAction onClick={handleMassiveSync} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                      Procedi con la Sincronizzazione
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}

            <Button
              onClick={handleExportBOM}
              variant="outline"
              size="sm"
              disabled={selectedArticleIds.size === 0}
              className="bg-blue-500/10 hover:bg-blue-500/20 border-blue-500/50 text-blue-700 dark:text-blue-400 h-9 px-3"
            >
              <Download className="mr-2 h-4 w-4" /> Esporta BOM Flat ({selectedArticleIds.size})
            </Button>

            <div className="relative w-full sm:w-48 lg:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Cerca..." className="pl-9 h-9" value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
            </div>
            <Button onClick={handleOpenCreateDrawer} className="bg-primary hover:bg-primary/90 text-primary-foreground h-9 px-4">
              <PlusCircle className="mr-2 h-4 w-4" />Aggiungi
            </Button>
          </div>
        </header>

        <Card>
          <CardHeader><CardTitle>Elenco Articoli</CardTitle></CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-12 text-center">
                      <Checkbox
                        checked={articles.length > 0 && selectedArticleIds.size === articles.length}
                        onCheckedChange={(checked) => handleSelectAll(checked as boolean)}
                        aria-label="Seleziona tutti"
                      />
                    </TableHead>
                    <TableHead>Codice Articolo</TableHead>
                    <TableHead>Reparto Predefinito</TableHead>
                    <TableHead>N° Componenti</TableHead>
                    <TableHead>Ciclo Predefinito</TableHead>
                    <TableHead className="text-right">Azioni</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isSearching ? (
                    <TableRow><TableCell colSpan={6} className="h-24 text-center"><Loader2 className="h-6 w-6 animate-spin mx-auto text-primary" /></TableCell></TableRow>
                  ) : articles.length > 0 ? (
                    articles.map((article) => {
                      const defaultDept = getArticleDefaultDepartment(article, initialDepartments);
                      return (
                        <TableRow key={article.id || article.code}>
                          <TableCell className="text-center">
                            <Checkbox
                              checked={selectedArticleIds.has(article.id)}
                              onCheckedChange={(checked) => handleSelectArticle(article.id, checked as boolean)}
                              aria-label={`Seleziona ${article.code}`}
                            />
                          </TableCell>
                          <TableCell>
                            <ContextMenu>
                              <ContextMenuTrigger asChild>
                                <button
                                  type="button"
                                  onClick={() => handleOpenEditDrawer(article, 'times')}
                                  className="font-medium hover:text-primary hover:underline cursor-pointer text-left"
                                >
                                  {article.code}
                                </button>
                              </ContextMenuTrigger>
                              <ContextMenuContent>
                                <ContextMenuItem onSelect={() => handleOpenEditDrawer(article, 'times')}>
                                  <Timer className="mr-2 h-4 w-4 text-amber-500" /> Apri Standard Tempi & Cicli
                                </ContextMenuItem>
                                <ContextMenuItem onSelect={() => handleOpenEditDrawer(article, 'bom')}>
                                  <Edit className="mr-2 h-4 w-4 text-blue-500" /> Apri Distinta Base (BOM)
                                </ContextMenuItem>
                                <ContextMenuItem onSelect={() => router.push(`/admin/production-time-analysis?articleCode=${encodeURIComponent(article.code)}`)}>
                                  <BarChart3 className="mr-2 h-4 w-4" /> Analisi Tempi
                                </ContextMenuItem>
                                <ContextMenuItem onSelect={() => navigator.clipboard.writeText(article.code).then(() => toast({ title: "Copiato!" }))}>
                                  <Copy className="mr-2 h-4 w-4" /> Copia Codice
                                </ContextMenuItem>
                              </ContextMenuContent>
                            </ContextMenu>
                          </TableCell>
                          <TableCell>
                            {defaultDept ? (
                              <Badge variant="secondary" className="font-mono text-[10px] uppercase">
                                {defaultDept}
                              </Badge>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell>{article.billOfMaterials?.length || 0}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="font-mono text-[10px] uppercase">
                              {article.workCycleId ? "Assegnato" : "Non impostato"}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right space-x-2">
                            <Button variant="outline" size="sm" onClick={() => handleOpenEditDrawer(article, 'times')}>
                              <Timer className="mr-2 h-4 w-4 text-amber-500" /> Cicli/Tempi
                            </Button>
                            <Button variant="outline" size="sm" onClick={() => handleOpenEditDrawer(article, 'bom')}>
                              <Edit className="mr-2 h-4 w-4 text-blue-500" /> BOM
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger asChild><Button variant="destructive" size="sm"><Trash2 className="mr-2 h-4 w-4" /> Elimina</Button></AlertDialogTrigger>
                              <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Eliminare l'articolo?</AlertDialogTitle><AlertDialogDescription>L'azione è irreversibile.</AlertDialogDescription></AlertDialogHeader>
                                <AlertDialogFooter><AlertDialogCancel>Annulla</AlertDialogCancel><AlertDialogAction onClick={() => handleDelete(article.id)}>Sì, elimina</AlertDialogAction></AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  ) : (
                    <TableRow><TableCell colSpan={6} className="h-24 text-center">Nessun articolo trovato.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
              {hasMore && !isSearching && (
                <div className="p-4 flex justify-center border-t">
                  <Button variant="outline" onClick={handleLoadMore} disabled={isLoadingMore}>
                    {isLoadingMore && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Carica Altri
                  </Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <QuickArticleEditDrawer
        isOpen={drawerOpen}
        onClose={handleDrawerClose}
        mode={drawerMode}
        initialTab={drawerInitialTab}
        articleCode={drawerArticleCode}
        departments={initialDepartments}
        workCycles={initialWorkCycles}
        phaseTemplates={initialPhaseTemplates}
        globalSettings={effectiveGlobalSettings}
        onArticleUpdated={handleDrawerUpdated}
      />

      <Dialog open={!!importReport} onOpenChange={(o) => !o && setImportReport(null)}>
        <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ClipboardList className="h-6 w-6 text-primary" />
              Analisi Importazione Unificata Articoli
              {importReport?.detectedFormat === 'legacy_bom_flat' && (
                <Badge variant="secondary" className="text-xs ml-2">Modalità BOM Flat Retrocompatibile</Badge>
              )}
            </DialogTitle>
          </DialogHeader>
          <Tabs defaultValue={importReport?.invalidArticles.length ? 'errors' : 'new'} className="flex-1 overflow-hidden flex flex-col mt-4">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="new">
                <PlusCircle className="h-4 w-4 text-green-500 mr-2" /> Nuovi ({importReport?.newArticles.length || 0})
              </TabsTrigger>
              <TabsTrigger value="update">
                <RefreshCcw className="h-4 w-4 text-blue-500 mr-2" /> Aggiornati ({importReport?.updatedArticles.length || 0})
              </TabsTrigger>
              <TabsTrigger value="errors">
                <XCircle className="h-4 w-4 text-destructive mr-2" /> Errori / Avvisi ({(importReport?.invalidArticles.length || 0) + (totalWarningsCount > 0 && !(importReport?.invalidArticles.length) ? totalWarningsCount : 0)})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="new" className="flex-1 overflow-hidden pt-4">
              <ScrollArea className="h-[400px] border rounded-md p-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Codice</TableHead>
                      <TableHead>Sezioni Create</TableHead>
                      <TableHead>Dettagli</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {importReport?.newArticles.map((art, idx) => (
                      <TableRow key={idx}>
                        <TableCell className="font-mono font-bold">{art.code}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {art.sectionsTouched.map((s) => (
                              <Badge key={s} variant="secondary" className="text-[10px]">
                                {SECTION_BADGE_LABELS[s] || s}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground space-y-0.5">
                          <div>
                            BOM: <strong>{art.summary.bomCount}</strong> comp.
                            {art.summary.departmentLabel ? ` | Rep: ${art.summary.departmentLabel}` : ''}
                            {art.summary.primaryCycleName ? ` | Ciclo: ${art.summary.primaryCycleName}` : ''}
                            {art.summary.expectedMinutesDefault !== undefined ? ` (${art.summary.expectedMinutesDefault} min/pz)` : ''}
                          </div>
                          {art.warnings.length > 0 && (
                            <div className="text-amber-600 flex items-center gap-1">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>{art.warnings.join(' | ')}</span>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="update" className="flex-1 overflow-hidden pt-4">
              <ScrollArea className="h-[400px] border rounded-md p-2">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Codice Esistente</TableHead>
                      <TableHead>Sezioni Aggiornate</TableHead>
                      <TableHead>Dettagli (Preservazione Selettiva)</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {importReport?.updatedArticles.map((art, idx) => (
                      <TableRow key={idx} className="bg-blue-500/5">
                        <TableCell className="font-mono font-bold text-blue-700">{art.code}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {art.sectionsTouched.map((s) => (
                              <Badge key={s} variant="outline" className="text-[10px] border-blue-400 text-blue-700 dark:text-blue-300">
                                {SECTION_BADGE_LABELS[s] || s}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground space-y-0.5">
                          <div>
                            {art.bomTouched ? `BOM aggiornata (${art.summary.bomCount} comp.)` : 'BOM esistente preservata'}
                            {art.summary.departmentLabel !== undefined ? ` | Rep: ${art.summary.departmentLabel || 'Nessuno'}` : ''}
                            {art.summary.primaryCycleName ? ` | Ciclo: ${art.summary.primaryCycleName}` : ''}
                            {art.summary.expectedMinutesDefault !== undefined ? ` (${art.summary.expectedMinutesDefault} min/pz)` : ''}
                          </div>
                          {art.warnings.length > 0 && (
                            <div className="text-amber-600 flex items-center gap-1">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              <span>{art.warnings.join(' | ')}</span>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </TabsContent>

            <TabsContent value="errors" className="flex-1 overflow-hidden pt-4">
              <ScrollArea className="h-[400px] border rounded-md p-2">
                <div className="space-y-3">
                  {importReport?.invalidArticles.map((item, idx) => (
                    <div key={idx} className="p-3 border-l-4 border-destructive bg-destructive/5">
                      <p className="font-bold text-destructive font-mono">{item.code} (Bloccato)</p>
                      <ul className="text-xs mt-1 space-y-0.5">
                        {item.errors.map((err, eIdx) => <li key={eIdx}>• {err}</li>)}
                      </ul>
                    </div>
                  ))}
                  {[...(importReport?.newArticles || []), ...(importReport?.updatedArticles || [])]
                    .filter((a) => a.warnings.length > 0)
                    .map((item, idx) => (
                      <div key={`w-${idx}`} className="p-3 border-l-4 border-amber-500 bg-amber-500/5">
                        <p className="font-bold text-amber-700 font-mono">{item.code} (Avviso non bloccante)</p>
                        <ul className="text-xs mt-1 space-y-0.5 text-amber-700 dark:text-amber-400">
                          {item.warnings.map((w, wIdx) => <li key={wIdx}>• {w}</li>)}
                        </ul>
                      </div>
                    ))}
                  {!importReport?.invalidArticles.length && totalWarningsCount === 0 && (
                    <p className="text-sm text-muted-foreground text-center py-8">Nessun errore o avviso rilevato.</p>
                  )}
                </div>
              </ScrollArea>
            </TabsContent>
          </Tabs>
          <DialogFooter className="mt-6 border-t pt-4">
            <Button variant="outline" onClick={() => setImportReport(null)}>Annulla tutto</Button>
            <Button
              onClick={handleConfirmUnifiedImport}
              disabled={isSavingBulk || (!importReport?.newArticles.length && !importReport?.updatedArticles.length)}
              className="bg-green-600 hover:bg-green-700 text-white"
            >
              {isSavingBulk ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Conferma Caricamento ({(importReport?.newArticles.length || 0) + (importReport?.updatedArticles.length || 0)} validi)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
