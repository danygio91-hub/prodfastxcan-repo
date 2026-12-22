'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { Timer, Layers, Package, Loader2, AlertCircle, CheckCircle2 } from 'lucide-react';
import type { Article, Department, WorkPhaseTemplate, WorkCycle, RawMaterial } from '@/types';
import type { GlobalSettings } from '@/lib/settings-types';
import ArticleTimesDialog from '@/app/admin/article-management/ArticleTimesDialog';
import ArticleFormDialog from '@/app/admin/article-management/ArticleFormDialog';
import { getArticleMasterData } from '@/app/admin/article-management/actions';
import { quickArticleCache, type ArticleMasterData } from '@/lib/quick-article-cache';
import { withNetworkRetry, DEFAULT_NETWORK_RETRY_CONFIG } from '@/lib/network-resilience';
import { getArticleDefaultDepartment } from '@/lib/department-utils';

export interface QuickArticleEditDrawerProps {
  isOpen: boolean;
  onClose: (refreshed?: boolean) => void;
  articleCode: string | null;
  mode?: 'create' | 'edit';
  initialTab?: 'times' | 'bom';
  articles?: Article[];
  departments?: Department[];
  phaseTemplates?: WorkPhaseTemplate[];
  workCycles?: WorkCycle[];
  globalSettings?: GlobalSettings | null;
  onArticleUpdated?: (updatedArticle: Article) => void;
}

interface UseQuickArticleSWROptions {
  keepPreviousData?: boolean;
  initialDepartments?: Department[];
  initialPhaseTemplates?: WorkPhaseTemplate[];
  initialWorkCycles?: WorkCycle[];
  initialGlobalSettings?: GlobalSettings | null;
  fetchNonce?: number;
}

/**
 * FASE 90 & FASE 121: Hook di caricamento isolato dei dati freschi dell'articolo da Firestore.
 * - Al cambio articolo o ad ogni riapertura (`fetchNonce`), rilegge sempre il documento fresco da Firestore
 *   (insieme a cicli, reparti, template fasi e settings) evitando di esporre stati parziali o cache stantie.
 * - Mantiene i fallback iniziali in ref per evitare refetch spuri dovuti a nuovi riferimenti `[]` del padre.
 */
function useQuickArticleSWR(
  articleId: string | null,
  options: UseQuickArticleSWROptions = { keepPreviousData: false }
) {
  const {
    keepPreviousData = false,
    initialDepartments = [],
    initialPhaseTemplates = [],
    initialWorkCycles = [],
    initialGlobalSettings = null,
    fetchNonce = 0,
  } = options;
  const { toast } = useToast();

  const fallbacksRef = useRef({
    departments: initialDepartments,
    phaseTemplates: initialPhaseTemplates,
    workCycles: initialWorkCycles,
    globalSettings: initialGlobalSettings,
  });
  fallbacksRef.current = {
    departments: initialDepartments,
    phaseTemplates: initialPhaseTemplates,
    workCycles: initialWorkCycles,
    globalSettings: initialGlobalSettings,
  };

  const [data, setData] = useState<ArticleMasterData | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const requestCounterRef = useRef(0);

  const expectedKey = articleId ? `${articleId.trim().toUpperCase()}#${fetchNonce}` : null;

  useEffect(() => {
    if (!articleId || !expectedKey) {
      setData(null);
      setLoadedKey(null);
      setIsLoading(false);
      return;
    }

    const upper = articleId.trim().toUpperCase();

    if (!keepPreviousData) {
      setData(null);
      setLoadedKey(null);
    }

    // FASE 121: Rilettura sempre fresca da Firestore ad ogni apertura del pannello
    let isCancelled = false;
    const currentReqId = ++requestCounterRef.current;
    setIsLoading(true);

    withNetworkRetry(() => getArticleMasterData(upper), DEFAULT_NETWORK_RETRY_CONFIG)
      .then((masterData) => {
        if (isCancelled || currentReqId !== requestCounterRef.current) return;

        const fb = fallbacksRef.current;
        const normalizedMaster: ArticleMasterData = {
          article: masterData.article,
          workCycles: masterData.workCycles?.length ? masterData.workCycles : fb.workCycles,
          departments: masterData.departments?.length ? masterData.departments : fb.departments,
          phaseTemplates: masterData.phaseTemplates?.length ? masterData.phaseTemplates : fb.phaseTemplates,
          globalSettings: masterData.globalSettings ?? fb.globalSettings,
          materials: masterData.materials || [],
        };

        quickArticleCache.set(upper, normalizedMaster);
        setData(normalizedMaster);
        setLoadedKey(expectedKey);
      })
      .catch((err: any) => {
        console.error('Errore nel caricamento anagrafica rapida articolo:', err);
        if (!isCancelled && currentReqId === requestCounterRef.current) {
          toast({
            variant: 'destructive',
            title: 'Errore Articolo',
            description: "Impossibile recuperare i dettagli dell'articolo.",
          });
        }
      })
      .finally(() => {
        if (!isCancelled && currentReqId === requestCounterRef.current) {
          setIsLoading(false);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [articleId, expectedKey, keepPreviousData, toast]);

  // Mutate locale immediato per l'articolo corrente senza blocco UI
  const mutate = useCallback(
    (
      updater: ArticleMasterData | ((current: ArticleMasterData | null) => ArticleMasterData | null)
    ) => {
      if (!articleId || !expectedKey) return;
      const upper = articleId.trim().toUpperCase();
      setData((prev) => {
        const fb = fallbacksRef.current;
        const base =
          prev ||
          quickArticleCache.get(upper) || {
            article: null,
            workCycles: fb.workCycles,
            departments: fb.departments,
            phaseTemplates: fb.phaseTemplates,
            globalSettings: fb.globalSettings,
            materials: [],
          };
        const next = typeof updater === 'function' ? updater(base) : updater;
        if (next) {
          quickArticleCache.set(upper, next);
          setLoadedKey(expectedKey);
        } else {
          quickArticleCache.invalidate(upper);
        }
        return next;
      });
    },
    [articleId, expectedKey]
  );

  const effectiveData =
    !keepPreviousData && expectedKey && loadedKey !== expectedKey ? null : data;

  return {
    data: effectiveData,
    isLoading: Boolean(expectedKey) && (isLoading || (!effectiveData && loadedKey !== expectedKey)),
    mutate,
  };
}

/**
 * FASE 54 & FASE 90: Quick-Edit Anagrafica Articolo in sovrimpressione da DataGrid.
 * Permette di modificare Standard Tempi / Cicli e Distinta Base (BOM)
 * direttamente in un Drawer laterale senza mai abbandonare la pagina della programmazione,
 * usando Optimistic/Local Mutate senza router.refresh() bloccanti.
 */
export function QuickArticleEditDrawer({
  isOpen,
  onClose,
  articleCode,
  mode = 'edit',
  initialTab,
  departments = [],
  phaseTemplates: initialPhaseTemplates = [],
  workCycles: initialWorkCycles = [],
  globalSettings: initialGlobalSettings = null,
  onArticleUpdated,
}: QuickArticleEditDrawerProps) {
  const [createdArticle, setCreatedArticle] = useState<Article | null>(null);
  const [activeTab, setActiveTab] = useState<'times' | 'bom'>(
    mode === 'create' ? 'bom' : (initialTab ?? 'times')
  );
  const [hasSavedAny, setHasSavedAny] = useState(false);
  const [openFetchNonce, setOpenFetchNonce] = useState(0);

  const isCreateModePending = mode === 'create' && !createdArticle;
  const effectiveCode = createdArticle ? (createdArticle.code || createdArticle.id) : articleCode;
  const cleanCode = (effectiveCode || '').trim();
  const activeArticleKey = isOpen && !isCreateModePending && cleanCode ? cleanCode.toUpperCase() : null;

  // FASE 90 & FASE 121: Fetch fresco ad ogni apertura del pannello
  const { data: masterData, isLoading, mutate: mutateArticle } = useQuickArticleSWR(activeArticleKey, {
    keepPreviousData: false,
    initialDepartments: departments,
    initialPhaseTemplates,
    initialWorkCycles,
    initialGlobalSettings,
    fetchNonce: openFetchNonce,
  });

  // Reset stato locale all'apertura/chiusura o cambio articolo/modalità
  useEffect(() => {
    if (!isOpen) {
      setCreatedArticle(null);
      setHasSavedAny(false);
      return;
    }
    setOpenFetchNonce((n) => n + 1);
    setHasSavedAny(false);
    setCreatedArticle(null);
    if (mode === 'create') {
      setActiveTab('bom');
    } else {
      setActiveTab(initialTab ?? 'times');
    }
  }, [isOpen, mode, articleCode, initialTab]);

  const currentArticle = isCreateModePending ? null : (masterData?.article ?? createdArticle);
  const effectiveDepartments = masterData?.departments?.length ? masterData.departments : departments;
  const workCycles = masterData?.workCycles?.length ? masterData.workCycles : initialWorkCycles;
  const phaseTemplates = masterData?.phaseTemplates?.length ? masterData.phaseTemplates : initialPhaseTemplates;
  const globalSettings = masterData?.globalSettings ?? initialGlobalSettings;
  const preloadedMaterials = masterData?.materials ?? [];

  const handleClose = useCallback(() => {
    onClose(hasSavedAny);
  }, [hasSavedAny, onClose]);

  // FASE 90 & FASE 121: Salvataggio Standard Tempi con merge non distruttivo su cache locale e callback padre
  const handleTimesSaved = useCallback(
    (refresh?: boolean, updatedArticle?: Article) => {
      if (updatedArticle) {
        const mergedArticle: Article = {
          ...(currentArticle || ({} as Article)),
          ...updatedArticle,
        };
        mutateArticle((prev) => ({
          article: { ...(prev?.article || ({} as Article)), ...mergedArticle },
          workCycles: prev?.workCycles?.length ? prev.workCycles : workCycles,
          departments: prev?.departments?.length ? prev.departments : effectiveDepartments,
          phaseTemplates: prev?.phaseTemplates?.length ? prev.phaseTemplates : phaseTemplates,
          globalSettings: prev?.globalSettings ?? globalSettings,
          materials: prev?.materials || [],
        }));
        setHasSavedAny(true);
        onArticleUpdated?.(mergedArticle);
      } else if (refresh) {
        setHasSavedAny(true);
      } else {
        handleClose();
      }
    },
    [currentArticle, mutateArticle, workCycles, effectiveDepartments, phaseTemplates, globalSettings, onArticleUpdated, handleClose]
  );

  // FASE 90, 105-BIS, 110-BIS & 121: Salvataggio BOM con merge non distruttivo e sincronia padre
  const handleBOMSaved = useCallback(
    (refresh?: boolean, updatedArticle?: Article, resolvedMaterials?: RawMaterial[]) => {
      if (updatedArticle) {
        const mergedArticle: Article = {
          ...(currentArticle || ({} as Article)),
          ...updatedArticle,
        };
        const mergedMatsMap = new Map<string, RawMaterial>();
        (masterData?.materials || []).forEach((m) => {
          if (m?.code) mergedMatsMap.set(m.code.trim().toUpperCase(), m);
        });
        (resolvedMaterials || []).forEach((m) => {
          if (m?.code) mergedMatsMap.set(m.code.trim().toUpperCase(), m);
        });

        const nextMasterData: ArticleMasterData = {
          article: mergedArticle,
          workCycles: masterData?.workCycles?.length ? masterData.workCycles : workCycles,
          departments: masterData?.departments?.length ? masterData.departments : effectiveDepartments,
          phaseTemplates: masterData?.phaseTemplates?.length ? masterData.phaseTemplates : phaseTemplates,
          globalSettings: masterData?.globalSettings ?? globalSettings,
          materials: Array.from(mergedMatsMap.values()),
        };

        const newKey = (mergedArticle.code || mergedArticle.id || '').trim().toUpperCase();
        if (newKey) {
          quickArticleCache.set(newKey, nextMasterData);
        }

        if (isCreateModePending) {
          setCreatedArticle(mergedArticle);
        } else {
          mutateArticle(nextMasterData);
        }

        setHasSavedAny(true);
        onArticleUpdated?.(mergedArticle);
      } else if (refresh) {
        setHasSavedAny(true);
      } else {
        handleClose();
      }
    },
    [currentArticle, masterData, isCreateModePending, mutateArticle, workCycles, effectiveDepartments, phaseTemplates, globalSettings, onArticleUpdated, handleClose]
  );

  if (!isOpen) return null;

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && handleClose()}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-4xl p-0 flex flex-col h-full overflow-hidden bg-background border-l border-border shadow-2xl"
      >
        {/* HEADER DRAWER */}
        <SheetHeader className="p-5 pb-3 border-b bg-gradient-to-r from-blue-500/10 via-background to-background">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-blue-500/20 text-blue-600 dark:text-blue-400 border border-blue-500/30 shadow-xs">
                <Package className="h-6 w-6" />
              </div>
              <div>
                <SheetTitle className="text-lg font-bold flex items-center gap-2">
                  <span>{isCreateModePending ? 'Nuovo Articolo' : 'Anagrafica Rapida:'}</span>
                  {!isCreateModePending && (
                    <Badge
                      variant="outline"
                      className="bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30 font-mono text-sm px-2 py-0.5"
                    >
                      {cleanCode || 'N/D'}
                    </Badge>
                  )}
                  {currentArticle && getArticleDefaultDepartment(currentArticle, effectiveDepartments) && (
                    <Badge
                      variant="secondary"
                      className="font-mono text-xs px-2 py-0.5"
                      title="Reparto di appartenenza predefinito"
                    >
                      Rep: {getArticleDefaultDepartment(currentArticle, effectiveDepartments)}
                    </Badge>
                  )}
                  {currentArticle?.isKit && (
                    <Badge
                      variant="outline"
                      className="border-indigo-500/50 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-xs px-2 py-0.5"
                      title="Articolo configurato come KIT multi-posizione"
                    >
                      KIT ({currentArticle.kitPositions?.length || 0} pos.) — modifica in Anagrafica Articoli
                    </Badge>
                  )}
                </SheetTitle>
                <SheetDescription className="text-xs text-muted-foreground mt-1">
                  {isCreateModePending
                    ? 'Compila codice articolo e Distinta Base (BOM). Dopo il salvataggio potrai configurare subito Tempi & Cicli.'
                    : <>Modifica <strong>Tempi Standard</strong> e <strong>Distinta Base</strong> in sovrimpressione. I dati si riflettono istantaneamente sulle commesse collegate.</>}
                </SheetDescription>
              </div>
            </div>

            {hasSavedAny && (
              <Badge className="bg-emerald-600 text-white font-semibold gap-1 text-xs px-2 py-0.5 animate-in fade-in">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Modifiche Salvate</span>
              </Badge>
            )}
          </div>

          {/* TAB BAR SELECTOR */}
          <div className="pt-3">
            <Tabs
              value={activeTab}
              onValueChange={(val) => {
                if (isCreateModePending && val === 'times') return;
                setActiveTab(val as 'times' | 'bom');
              }}
              className="w-full"
            >
              <TabsList className="grid grid-cols-2 max-w-md h-9 bg-muted/60 p-1 border">
                <TabsTrigger
                  value="times"
                  disabled={isCreateModePending}
                  title={isCreateModePending ? "Salva prima il nuovo articolo nella tab BOM" : undefined}
                  className="text-xs font-semibold gap-1.5 data-[state=active]:bg-amber-600 data-[state=active]:text-white transition-all"
                >
                  <Timer className="h-4 w-4" />
                  <span>Standard Tempi & Cicli</span>
                </TabsTrigger>
                <TabsTrigger
                  value="bom"
                  className="text-xs font-semibold gap-1.5 data-[state=active]:bg-blue-600 data-[state=active]:text-white transition-all"
                >
                  <Layers className="h-4 w-4" />
                  <span>Distinta Base (BOM)</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </SheetHeader>

        {/* CONTENUTO PRINCIPALE */}
        <div className="flex-1 overflow-hidden flex flex-col relative">
          {!isCreateModePending && isLoading ? (
            <div className="flex-1 flex flex-col items-center justify-center p-12 text-muted-foreground">
              <Loader2 className="h-8 w-8 animate-spin text-primary mb-3" />
              <p className="text-sm font-medium">Caricamento anagrafica articolo...</p>
            </div>
          ) : !isCreateModePending && !currentArticle ? (
            <div className="flex-1 flex flex-col items-center justify-center p-12 text-muted-foreground text-center">
              <AlertCircle className="h-10 w-10 text-amber-500 mb-2 opacity-80" />
              <p className="text-sm font-semibold text-foreground">Articolo non trovato</p>
              <p className="text-xs text-muted-foreground mt-1 max-w-sm">
                Impossibile trovare o inizializzare l'anagrafica per il codice "{cleanCode}".
              </p>
            </div>
          ) : (
            <div className="flex-1 overflow-hidden flex flex-col">
              {/* TAB 1: STANDARD TEMPI & CICLI */}
              {activeTab === 'times' && currentArticle && (
                <div className="flex-1 overflow-hidden flex flex-col h-full">
                  <ArticleTimesDialog
                    key={`times-${currentArticle.id || currentArticle.code}`}
                    embedded
                    isOpen={isOpen}
                    article={currentArticle}
                    departments={effectiveDepartments}
                    phaseTemplates={phaseTemplates}
                    workCycles={workCycles}
                    onClose={handleTimesSaved}
                  />
                </div>
              )}

              {/* TAB 2: DISTINTA BASE (BOM) */}
              {activeTab === 'bom' && (
                <div className="flex-1 overflow-hidden flex flex-col h-full">
                  <ArticleFormDialog
                    key={currentArticle ? `bom-${currentArticle.id || currentArticle.code}` : 'bom-new'}
                    embedded
                    isOpen={isOpen}
                    article={currentArticle}
                    departments={effectiveDepartments}
                    workCycles={workCycles}
                    globalSettings={globalSettings}
                    preloadedMaterials={preloadedMaterials}
                    onClose={handleBOMSaved}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default QuickArticleEditDrawer;
