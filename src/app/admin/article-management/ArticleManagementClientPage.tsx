"use client";

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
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
  RefreshCcw,
  Timer,
  FileSpreadsheet,
  Download,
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
import type { Article, Department, WorkCycle, WorkPhaseTemplate } from '@/types';
import type { GlobalSettings } from '@/lib/settings-types';
import QuickArticleEditDrawer from '@/components/mrp/QuickArticleEditDrawer';
import ArticleImportPreviewDialog from '@/components/mrp/ArticleImportPreviewDialog';
import {
  initEditableImportItems,
  type ArticleImportPreviewCatalogs,
  type EditableArticleImportItem,
} from '@/lib/article-import-preview-utils';
import type { ValidatedUnifiedArticleItem } from '@/lib/article-import-utils';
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

import { Badge } from '@/components/ui/badge';

interface ArticleManagementClientPageProps {
  initialArticles: Article[];
  initialDepartments?: Department[];
  initialWorkCycles?: WorkCycle[];
  initialPhaseTemplates?: WorkPhaseTemplate[];
  initialGlobalSettings?: GlobalSettings | null;
}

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
  const {
    globalSettings: masterGlobalSettings,
    rawMaterials: masterRawMaterials,
    ensureRawMaterialsLoaded,
    refreshMasterData,
  } = useMasterData();
  const isAdmin = operator?.role === 'admin';
  const effectiveGlobalSettings = masterGlobalSettings ?? initialGlobalSettings;

  const [importReport, setImportReport] = useState<UnifiedArticlesValidationReport | null>(null);
  const [editableImportItems, setEditableImportItems] = useState<EditableArticleImportItem[]>([]);
  const [isLoadingImportMaterials, setIsLoadingImportMaterials] = useState(false);

  const previewCatalogs = useMemo<ArticleImportPreviewCatalogs>(
    () => ({
      departments: initialDepartments,
      workCycles: initialWorkCycles,
      rawMaterials: masterRawMaterials,
      globalSettings: effectiveGlobalSettings,
    }),
    [initialDepartments, initialWorkCycles, masterRawMaterials, effectiveGlobalSettings]
  );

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
      XLSX.writeFile(wb, "template_import_articoli.xlsx");
      toast({
        title: "Template Articoli Scaricato",
        description: "Include i 2 fogli essenziali: Articoli e Distinta_Base_BOM.",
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
    toast({ title: "Analisi File Articoli...", description: "Validazione fogli Articoli e Distinta_Base_BOM in corso." });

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

      setIsLoadingImportMaterials(true);
      const [report, loadedMats] = await Promise.all([
        validateUnifiedArticlesImport(sheetsData),
        ensureRawMaterialsLoaded().finally(() => setIsLoadingImportMaterials(false)),
      ]);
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
        const catalogsWithMats: ArticleImportPreviewCatalogs = {
          departments: initialDepartments,
          workCycles: initialWorkCycles,
          rawMaterials: loadedMats,
          globalSettings: effectiveGlobalSettings,
        };
        setEditableImportItems(initEditableImportItems(report, catalogsWithMats));
        setImportReport(report);
      }
    } catch {
      toast({ variant: "destructive", title: "Errore File", description: "Impossibile leggere il file Excel." });
    } finally {
      setIsImportingUnified(false);
      setIsLoadingImportMaterials(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleUpdatePreviewItem = useCallback(
    (key: string, updater: (item: EditableArticleImportItem) => EditableArticleImportItem) => {
      setEditableImportItems((prev) =>
        prev.map((it) => (it.key === key ? updater(it) : it))
      );
    },
    []
  );

  const handleConfirmUnifiedImport = async (readyToCommitItems: ValidatedUnifiedArticleItem[]) => {
    if (!importReport || !user || readyToCommitItems.length === 0) return;

    setIsSavingBulk(true);
    try {
      const result = await commitUnifiedArticlesImport(readyToCommitItems, user.uid);
      toast({
        title: result.success ? "Importazione Unificata Completata" : "Errore",
        description: result.message,
        variant: result.success ? "default" : "destructive",
      });
      if (result.success) {
        setImportReport(null);
        setEditableImportItems([]);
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

      <ArticleImportPreviewDialog
        open={!!importReport}
        detectedFormat={importReport?.detectedFormat}
        editableItems={editableImportItems}
        catalogs={previewCatalogs}
        isLoadingRawMaterials={isLoadingImportMaterials}
        isSavingBulk={isSavingBulk}
        onUpdateItem={handleUpdatePreviewItem}
        onClose={() => {
          setImportReport(null);
          setEditableImportItems([]);
        }}
        onConfirm={handleConfirmUnifiedImport}
      />
    </>
  );
}
