'use client';

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Eye, Layers, ListOrdered, Printer } from 'lucide-react';
import type { Article, Department, JobOrder, RawMaterial, WorkCycle, WorkPhaseTemplate } from '@/types';
import type { ODLConfig } from '@/lib/odl-config';
import type { GlobalSettings } from '@/lib/settings-types';
import ODLPrintTemplate from '@/components/odl/ODLPrintTemplate';
import KitOdlPrintTemplate, { type KitOdlGroupMode } from '@/components/odl/KitOdlPrintTemplate';
import { resolveJobKitInfo } from '@/lib/kit-article-utils';

export interface OdlPreviewPayload {
  originalJob: JobOrder;
  previewJob: JobOrder;
  article: Article | null;
  materials: RawMaterial[];
  contoLavoroMap?: Record<string, string[]>;
  materialsByCode?: Record<string, RawMaterial>;
  articlesByCode?: Record<string, Article>;
  displayOdlNumber: string | null;
  printDate: Date;
}

export interface ODLPreviewModalProps {
  open: boolean;
  onClose: () => void;
  previewData: OdlPreviewPayload | null;
  odlConfig?: ODLConfig;
  qrRule?: string;
  globalSettings?: GlobalSettings | null;
  departments?: Department[];
  phaseTemplates?: WorkPhaseTemplate[];
  workCycles?: WorkCycle[];
  onConfirmPrint: (originalJob: JobOrder, kitGroupMode?: KitOdlGroupMode) => void;
}

const DEFAULT_A4_LANDSCAPE_WIDTH_PX = 1122.52;
const DEFAULT_A4_LANDSCAPE_HEIGHT_PX = 793.7;
const DEFAULT_A4_PORTRAIT_WIDTH_PX = 793.7;
const DEFAULT_A4_PORTRAIT_HEIGHT_PX = 1122.52;

export function ODLPreviewModal({
  open,
  onClose,
  previewData,
  odlConfig,
  qrRule,
  globalSettings,
  departments = [],
  phaseTemplates,
  workCycles,
  onConfirmPrint,
}: ODLPreviewModalProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [kitGroupMode, setKitGroupMode] = useState<KitOdlGroupMode>('byComponent');
  const [stageScale, setStageScale] = useState<number>(0.75);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number }>({
    width: DEFAULT_A4_LANDSCAPE_WIDTH_PX,
    height: DEFAULT_A4_LANDSCAPE_HEIGHT_PX,
  });

  const isKitPreview = resolveJobKitInfo(previewData?.previewJob, previewData?.article).isKit;

  useEffect(() => {
    if (open) {
      setKitGroupMode('byComponent');
    }
  }, [open, previewData?.originalJob?.id]);

  useLayoutEffect(() => {
    if (!open || !previewData) return;

    const fallbackW = isKitPreview ? DEFAULT_A4_PORTRAIT_WIDTH_PX : DEFAULT_A4_LANDSCAPE_WIDTH_PX;
    const fallbackH = isKitPreview ? DEFAULT_A4_PORTRAIT_HEIGHT_PX : DEFAULT_A4_LANDSCAPE_HEIGHT_PX;

    const recomputeMetrics = () => {
      const viewportEl = viewportRef.current;
      const stageEl = stageRef.current;
      if (!viewportEl || !stageEl) return;

      const styles = window.getComputedStyle(viewportEl);
      const padX =
        (parseFloat(styles.paddingLeft || '0') || 0) +
        (parseFloat(styles.paddingRight || '0') || 0);
      const availableWidth = Math.max(280, viewportEl.clientWidth - padX);

      const rawWidth = stageEl.offsetWidth || fallbackW;
      const rawHeight = stageEl.offsetHeight || fallbackH;
      const nextScale = Math.min(1, Math.max(0.25, availableWidth / rawWidth));

      setNaturalSize((prev) =>
        Math.abs(prev.width - rawWidth) > 0.5 || Math.abs(prev.height - rawHeight) > 0.5
          ? { width: rawWidth, height: rawHeight }
          : prev
      );
      setStageScale((prev) => (Math.abs(prev - nextScale) > 0.002 ? nextScale : prev));
    };

    const rafId = requestAnimationFrame(recomputeMetrics);
    const viewportObserver = new ResizeObserver(recomputeMetrics);
    const stageObserver = new ResizeObserver(recomputeMetrics);

    if (viewportRef.current) viewportObserver.observe(viewportRef.current);
    if (stageRef.current) stageObserver.observe(stageRef.current);

    return () => {
      cancelAnimationFrame(rafId);
      viewportObserver.disconnect();
      stageObserver.disconnect();
    };
  }, [open, previewData, odlConfig, isKitPreview, kitGroupMode]);

  useEffect(() => {
    if (!open && viewportRef.current) {
      viewportRef.current.scrollTop = 0;
    }
  }, [open]);

  if (!open || !previewData) return null;

  const orderCode = previewData.originalJob.ordinePF || previewData.originalJob.id || 'N/D';
  const scaledWidthPx = Math.ceil(naturalSize.width * stageScale);
  const scaledHeightPx = Math.ceil(naturalSize.height * stageScale);

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent
        data-odl-preview-modal="true"
        className="max-w-6xl w-[95vw] h-[92vh] max-h-[92vh] p-0 flex flex-col overflow-hidden gap-0"
      >
        <DialogHeader className="shrink-0 px-5 py-3.5 pr-12 border-b bg-muted/30 flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 text-left">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/30 shrink-0">
              <Eye className="h-4 w-4" />
            </div>
            <DialogTitle className="text-base sm:text-lg font-bold tracking-tight">
              Anteprima ODL — {orderCode}
            </DialogTitle>
            {previewData.displayOdlNumber ? (
              <Badge variant="secondary" className="font-mono text-xs px-2 py-0.5">
                ODL {previewData.displayOdlNumber}
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs px-2 py-0.5"
              >
                Bozza / Non assegnato
              </Badge>
            )}
            <Badge
              variant="outline"
              className="text-[11px] font-normal text-muted-foreground border-border bg-background/60"
            >
              Solo Anteprima · Nessuna modifica salvata
            </Badge>
            {isKitPreview && (
              <Badge
                variant="outline"
                className="border-indigo-500/50 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-xs px-2 py-0.5"
              >
                KIT · A4 Verticale
              </Badge>
            )}
            <DialogDescription className="sr-only">
              Anteprima in sola lettura dell&apos;ordine di lavoro senza modificare lo stato di stampa.
            </DialogDescription>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {isKitPreview && (
              <div className="inline-flex rounded-md border bg-background p-0.5 mr-1">
                <Button
                  type="button"
                  size="sm"
                  variant={kitGroupMode === 'byComponent' ? 'default' : 'ghost'}
                  className="h-7 px-2 text-xs gap-1"
                  onClick={() => setKitGroupMode('byComponent')}
                >
                  <Layers className="h-3.5 w-3.5" />
                  Raggruppa per Materiale
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={kitGroupMode === 'byPosition' ? 'default' : 'ghost'}
                  className="h-7 px-2 text-xs gap-1"
                  onClick={() => setKitGroupMode('byPosition')}
                >
                  <ListOrdered className="h-3.5 w-3.5" />
                  Ordine Posizioni (1→N)
                </Button>
              </div>
            )}
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Chiudi
            </Button>
            <Button
              type="button"
              size="sm"
              className="gap-1.5 font-semibold"
              onClick={() => onConfirmPrint(previewData.originalJob, isKitPreview ? kitGroupMode : undefined)}
            >
              <Printer className="h-4 w-4" />
              <span>Stampa Ora</span>
            </Button>
          </div>
        </DialogHeader>

        <div
          ref={viewportRef}
          className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden bg-slate-200/80 dark:bg-slate-900/95 p-4 sm:p-6"
        >
          <style>{`
            .odl-preview-stage [data-odl-template-root="true"] {
              display: flex;
              flex-direction: column;
              gap: 24px;
            }
            .odl-preview-stage .odl-page {
              box-shadow: 0 18px 38px -10px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(15, 23, 42, 0.12);
              border-radius: 2px;
            }
          `}</style>

          <div
            style={{
              width: `${scaledWidthPx}px`,
              height: `${scaledHeightPx}px`,
              margin: '0 auto',
              overflow: 'hidden',
              position: 'relative',
            }}
          >
            <div
              ref={stageRef}
              className="odl-preview-stage"
              style={{
                width: isKitPreview ? '210mm' : '297mm',
                transform: `scale(${stageScale})`,
                transformOrigin: 'top left',
              }}
            >
              {isKitPreview ? (
                <KitOdlPrintTemplate
                  omitRootId={true}
                  job={previewData.previewJob}
                  article={previewData.article}
                  materials={previewData.materials}
                  printDate={previewData.printDate}
                  config={odlConfig}
                  qrRule={qrRule}
                  globalSettings={globalSettings}
                  departments={departments}
                  materialsByCode={previewData.materialsByCode}
                  articlesByCode={previewData.articlesByCode}
                  groupMode={kitGroupMode}
                />
              ) : (
                <ODLPrintTemplate
                  omitRootId={true}
                  job={previewData.previewJob}
                  article={previewData.article}
                  materials={previewData.materials}
                  printDate={previewData.printDate}
                  config={odlConfig}
                  qrRule={qrRule}
                  globalSettings={globalSettings}
                  departments={departments}
                  phaseTemplates={phaseTemplates}
                  workCycles={workCycles}
                  contoLavoroMap={previewData.contoLavoroMap}
                  materialsByCode={previewData.materialsByCode}
                  articlesByCode={previewData.articlesByCode}
                />
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default ODLPreviewModal;

