'use client';

import React, { useMemo, useRef, useState } from 'react';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { storage } from '@/lib/firebase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import {
  Check,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Layers,
  ListOrdered,
  Loader2,
  Plus,
  PlusCircle,
  Trash2,
  Upload,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import type { KitPosition, RawMaterial, UnitOfMeasure } from '@/types';
import { findMaterialTypeConfig, type GlobalSettings } from '@/lib/settings-types';
import { calculateBOMRequirement } from '@/lib/inventory-utils';
import {
  doesMaterialRequireCutLength,
  getCutLengthGuardrailStatus,
} from '@/lib/bom-import-utils';
import {
  aggregateKitPositionsToBom,
  createEmptyKitPosition,
  getNextKitPositionCode,
  groupKitPositionsByComponent,
  normalizeKitComponentCode,
  parseKitPositionsFromPaste,
  sortKitPositions,
  type KitRawMaterialMeta,
} from '@/lib/kit-article-utils';
import { getMaterialsByCodes, getRawMaterials } from '../raw-material-management/actions';
import { useToast } from '@/hooks/use-toast';

export interface KitPositionsEditorProps {
  articleCode: string;
  positions: KitPosition[];
  onChange: (next: KitPosition[]) => void;
  materialCache: Record<string, RawMaterial>;
  onMaterialsResolved: (mats: RawMaterial[]) => void;
  globalSettings: GlobalSettings | null;
  missingCutPositionIds?: Set<string>;
}

export function KitPositionsEditor({
  articleCode,
  positions,
  onChange,
  materialCache,
  onMaterialsResolved,
  globalSettings,
  missingCutPositionIds,
}: KitPositionsEditorProps) {
  const { toast } = useToast();

  const [viewMode, setViewMode] = useState<'byPosition' | 'byComponent'>('byPosition');
  const [focusedRowId, setFocusedRowId] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<RawMaterial[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Azione rapida "+ N righe stesso componente"
  const [bulkCompCode, setBulkCompCode] = useState('');
  const [bulkRowCount, setBulkRowCount] = useState('3');

  // Box "Incolla da Excel"
  const [isPasteOpen, setIsPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteDefaultComp, setPasteDefaultComp] = useState('');

  // Upload disegno opzionale per singola posizione
  const [uploadingRowId, setUploadingRowId] = useState<string | null>(null);

  const rawMaterialMetaMap = useMemo(() => {
    const map = new Map<string, KitRawMaterialMeta>();
    Object.values(materialCache).forEach((m) => {
      if (!m?.code) return;
      const upper = m.code.trim().toUpperCase();
      const typeCfg = globalSettings ? findMaterialTypeConfig(m.type, globalSettings) : null;
      const uom = (m.unitOfMeasure as UnitOfMeasure) || 'n';
      map.set(upper, {
        unitOfMeasure: uom,
        requiresCutLength: doesMaterialRequireCutLength(m, typeCfg, uom),
      });
    });
    return map;
  }, [materialCache, globalSettings]);

  const usedComponentPills = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of positions) {
      const code = normalizeKitComponentCode(p.component);
      if (!code) continue;
      counts.set(code, (counts.get(code) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([code, count]) => ({ code, count }));
  }, [positions]);

  const aggregatedBomPreview = useMemo(
    () => aggregateKitPositionsToBom(positions, rawMaterialMetaMap),
    [positions, rawMaterialMetaMap]
  );

  const groupedView = useMemo(
    () => groupKitPositionsByComponent(positions, 1),
    [positions]
  );

  const triggerMaterialSearch = (term: string) => {
    const clean = term.trim();
    if (clean.length < 2) {
      setSuggestions([]);
      setIsSearching(false);
      return;
    }
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    setIsSearching(true);
    searchTimeoutRef.current = setTimeout(async () => {
      try {
        const mats = await getRawMaterials(clean);
        setSuggestions(mats);
        if (mats.length > 0) onMaterialsResolved(mats);
      } finally {
        setIsSearching(false);
      }
    }, 280);
  };

  const resolveUnitForCode = (code: string): UnitOfMeasure => {
    const upper = normalizeKitComponentCode(code);
    const mat = materialCache[upper];
    if (mat?.unitOfMeasure) return mat.unitOfMeasure as UnitOfMeasure;
    return 'mt';
  };

  const updateRow = (rowId: string, patch: Partial<KitPosition>) => {
    onChange(positions.map((p) => (p.id === rowId ? { ...p, ...patch } : p)));
  };

  const handleAddSingleRow = (prefillComponent: string = '') => {
    const nextCode = getNextKitPositionCode(positions);
    const cleanComp = normalizeKitComponentCode(prefillComponent);
    const newRow = createEmptyKitPosition(
      nextCode,
      cleanComp,
      cleanComp ? resolveUnitForCode(cleanComp) : 'mt'
    );
    onChange([...positions, newRow]);
  };

  const handleAddBulkRows = async () => {
    const cleanComp = normalizeKitComponentCode(bulkCompCode);
    const count = Math.min(30, Math.max(1, Math.floor(Number(bulkRowCount) || 1)));

    if (cleanComp && !materialCache[cleanComp]) {
      try {
        const fetched = await getMaterialsByCodes([cleanComp]);
        if (fetched.length > 0) onMaterialsResolved(fetched);
      } catch {
        // non bloccante
      }
    }

    const baseList = [...positions];
    const unit = cleanComp ? resolveUnitForCode(cleanComp) : 'mt';
    for (let i = 0; i < count; i++) {
      const nextCode = getNextKitPositionCode(baseList);
      baseList.push(createEmptyKitPosition(nextCode, cleanComp, unit));
    }
    onChange(baseList);
  };

  const handleDuplicateRow = (source: KitPosition) => {
    const nextCode = getNextKitPositionCode(positions);
    const clone: KitPosition = {
      ...source,
      id: `kitpos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      positionCode: nextCode,
    };
    onChange([...positions, clone]);
  };

  const handleDeleteRow = (rowId: string) => {
    onChange(positions.filter((p) => p.id !== rowId));
  };

  const handleImportPaste = async () => {
    const parsed = parseKitPositionsFromPaste(pasteText, pasteDefaultComp);
    if (parsed.length === 0) {
      toast({
        variant: 'destructive',
        title: 'Nessuna riga valida',
        description: 'Incolla almeno una riga separata da TAB o punto e virgola (;).',
      });
      return;
    }

    const missingCodes = Array.from(
      new Set(
        parsed
          .map((p) => normalizeKitComponentCode(p.component))
          .filter((c) => c && !materialCache[c])
      )
    );
    const fetchedByCode: Record<string, RawMaterial> = { ...materialCache };
    if (missingCodes.length > 0) {
      try {
        const fetched = await getMaterialsByCodes(missingCodes);
        fetched.forEach((m) => {
          if (m.code) fetchedByCode[m.code.toUpperCase()] = m;
        });
        if (fetched.length > 0) onMaterialsResolved(fetched);
      } catch {
        // non bloccante
      }
    }

    const normalizedParsed = parsed.map((p) => {
      const mat = fetchedByCode[normalizeKitComponentCode(p.component)];
      return {
        ...p,
        unit: (mat?.unitOfMeasure as UnitOfMeasure) || p.unit,
      };
    });

    onChange([...positions, ...normalizedParsed]);
    setPasteText('');
    setIsPasteOpen(false);
    toast({
      title: 'Posizioni importate',
      description: `Aggiunte ${normalizedParsed.length} posizioni al KIT.`,
    });
  };

  const handleUploadPositionDrawing = async (row: KitPosition, file: File) => {
    setUploadingRowId(row.id);
    try {
      const safeCode = (articleCode || 'KIT').replace(/[^a-zA-Z0-9_-]/g, '_');
      const safePos = (row.positionCode || 'POS').replace(/[^a-zA-Z0-9_-]/g, '_');
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const storageRef = ref(
        storage,
        `technical_drawings/kit_${safeCode}_pos${safePos}_${Date.now()}_${safeName}`
      );
      await uploadBytes(storageRef, file);
      const url = await getDownloadURL(storageRef);
      updateRow(row.id, { drawingUrl: url });
      toast({ title: 'Disegno posizione caricato', description: file.name });
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Errore caricamento file',
        description: err?.message || 'Impossibile caricare il disegno.',
      });
    } finally {
      setUploadingRowId(null);
    }
  };

  const renderPositionCard = (row: KitPosition) => {
    const compUpper = normalizeKitComponentCode(row.component);
    const mat = materialCache[compUpper];
    const typeCfg = mat && globalSettings ? findMaterialTypeConfig(mat.type, globalSettings) : null;
    const resolvedUnit = (mat?.unitOfMeasure as UnitOfMeasure) || row.unit || 'mt';
    const requiresCut = typeCfg ? typeCfg.requiresCutLength !== false : resolvedUnit !== 'n';
    const requiresMandatoryCut =
      Boolean(mat) && doesMaterialRequireCutLength(mat, typeCfg, resolvedUnit);
    const cutVal = Number(row.lunghezzaTaglioMm) || 0;
    const isMissingCut =
      (requiresMandatoryCut && cutVal <= 0) || Boolean(missingCutPositionIds?.has(row.id));
    const cutGuardrail = getCutLengthGuardrailStatus(cutVal);
    const enableScrap = typeCfg?.enableScrap === true;

    const drillingSame = row.drillingSame !== false;
    const markingSame = row.markingSame !== false;

    return (
      <div
        key={row.id}
        className={cn(
          'p-3 rounded-lg border bg-card/80 space-y-2.5 transition-colors',
          isMissingCut && 'border-destructive/70 bg-destructive/[0.03]'
        )}
      >
        {/* Riga 1: Pos, Fig, Componente, Q.tà, L. Taglio, Scarto, Azioni */}
        <div className="grid grid-cols-12 gap-2 items-start">
          <div className="col-span-3 sm:col-span-1">
            <Label className="text-[11px] text-muted-foreground">Pos.</Label>
            <Input
              value={row.positionCode}
              onChange={(e) => updateRow(row.id, { positionCode: e.target.value })}
              placeholder="1"
              className="h-8 text-xs font-mono font-bold px-2"
            />
          </div>

          <div className="col-span-4 sm:col-span-1">
            <Label className="text-[11px] text-muted-foreground">Rif. Fig.</Label>
            <Input
              value={row.figureRef || ''}
              onChange={(e) => updateRow(row.id, { figureRef: e.target.value })}
              placeholder="Fig. 1"
              className="h-8 text-xs px-2"
            />
          </div>

          <div className={cn('col-span-12 relative', enableScrap ? 'sm:col-span-3' : 'sm:col-span-4')}>
            <Label className="text-[11px] text-muted-foreground flex items-center justify-between gap-1">
              <span>Materia Prima</span>
              {mat && (
                <span
                  className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-center truncate max-w-[140px]"
                  title={mat.description}
                >
                  <Check className="h-3 w-3 mr-0.5 shrink-0" />
                  <span className="truncate">{mat.description}</span>
                </span>
              )}
            </Label>
            <Input
              value={row.component}
              onFocus={() => {
                setFocusedRowId(row.id);
                triggerMaterialSearch(row.component);
              }}
              onBlur={() => {
                setTimeout(() => {
                  setFocusedRowId((prev) => (prev === row.id ? null : prev));
                }, 180);
              }}
              onChange={(e) => {
                const upper = e.target.value.toUpperCase();
                const known = materialCache[upper.trim()];
                updateRow(row.id, {
                  component: upper,
                  ...(known?.unitOfMeasure ? { unit: known.unitOfMeasure as UnitOfMeasure } : {}),
                });
                triggerMaterialSearch(upper);
              }}
              placeholder="Es. 32X1X2R..."
              autoComplete="off"
              className="h-8 text-xs font-mono uppercase"
            />
            {focusedRowId === row.id && (suggestions.length > 0 || isSearching) && (
              <div className="absolute left-0 right-0 top-[54px] z-50 max-h-48 overflow-y-auto rounded-md border bg-popover shadow-lg text-xs">
                {isSearching ? (
                  <div className="p-2 text-muted-foreground flex items-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Ricerca...
                  </div>
                ) : (
                  suggestions.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className="w-full text-left px-2.5 py-1.5 hover:bg-accent flex items-center justify-between gap-2"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        updateRow(row.id, {
                          component: m.code.toUpperCase(),
                          unit: (m.unitOfMeasure as UnitOfMeasure) || 'mt',
                        });
                        setFocusedRowId(null);
                      }}
                    >
                      <span className="font-mono font-semibold">{m.code}</span>
                      <span className="text-[11px] text-muted-foreground truncate">
                        {m.description} ({m.unitOfMeasure})
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="col-span-5 sm:col-span-2">
            <Label className="text-[11px] text-muted-foreground">Q.tà / KIT</Label>
            <Input
              type="number"
              step="any"
              min={0}
              value={row.quantityPerKit ?? ''}
              onWheel={(e) => e.currentTarget.blur()}
              onChange={(e) =>
                updateRow(row.id, {
                  quantityPerKit: e.target.value === '' ? 0 : Number(e.target.value),
                })
              }
              className="h-8 text-xs font-mono"
            />
          </div>

          <div className="col-span-7 sm:col-span-2">
            <Label
              className={cn(
                'text-[11px]',
                isMissingCut ? 'text-destructive font-semibold' : 'text-muted-foreground'
              )}
            >
              L. Taglio (mm){requiresMandatoryCut ? ' *' : ''}
            </Label>
            <Input
              type="number"
              step="any"
              min={0}
              disabled={!requiresCut && mat?.unitOfMeasure === 'n'}
              placeholder={requiresCut ? 'Es. 850' : 'N/A'}
              value={row.lunghezzaTaglioMm ?? ''}
              onWheel={(e) => e.currentTarget.blur()}
              onChange={(e) =>
                updateRow(row.id, {
                  lunghezzaTaglioMm:
                    e.target.value === '' ? undefined : Number(e.target.value),
                })
              }
              className={cn(
                'h-8 text-xs font-mono',
                isMissingCut && 'border-destructive focus-visible:ring-destructive',
                !isMissingCut &&
                  cutGuardrail.level === 'warning' &&
                  'border-amber-500 focus-visible:ring-amber-500'
              )}
            />
            {isMissingCut && (
              <p className="text-[10px] font-medium text-destructive mt-0.5">
                Obbligatorio per calcolare i kg
              </p>
            )}
            {!isMissingCut && cutGuardrail.level === 'warning' && (
              <p className="text-[10px] font-medium text-amber-600 dark:text-amber-400 mt-0.5">
                {cutGuardrail.message}
              </p>
            )}
          </div>

          {enableScrap && (
            <div className="col-span-4 sm:col-span-1">
              <Label className="text-[11px] text-muted-foreground">Scarto %</Label>
              <Input
                type="number"
                step="any"
                min={0}
                placeholder="0"
                value={row.scrapPercentage ?? ''}
                onWheel={(e) => e.currentTarget.blur()}
                onChange={(e) =>
                  updateRow(row.id, {
                    scrapPercentage:
                      e.target.value === '' ? null : Number(e.target.value),
                  })
                }
                className="h-8 text-xs font-mono px-2"
              />
            </div>
          )}

          <div className="col-span-12 sm:col-span-2 flex items-end justify-end gap-1 pt-4">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8"
              title="Duplica riga"
              onClick={() => handleDuplicateRow(row)}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-destructive hover:text-destructive"
              title="Elimina posizione"
              onClick={() => handleDeleteRow(row.id)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Riga 2: Foratura SX/DX e Marcatura SX/DX */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1 border-t border-border/40">
          {/* Foratura */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-[11px] font-medium text-muted-foreground">Foratura</Label>
              <label className="flex items-center gap-1.5 text-[11px] cursor-pointer select-none">
                <Switch
                  checked={drillingSame}
                  onCheckedChange={(checked) =>
                    updateRow(row.id, {
                      drillingSame: checked,
                      ...(checked ? { drillingDx: '' } : {}),
                    })
                  }
                  className="scale-75 origin-right"
                />
                <span className="text-muted-foreground">SX = DX</span>
              </label>
            </div>
            {drillingSame ? (
              <Input
                value={row.drillingSx || ''}
                onChange={(e) => updateRow(row.id, { drillingSx: e.target.value })}
                placeholder="Es. 2x Ø10,5 (uguale SX e DX)"
                className="h-8 text-xs"
              />
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  value={row.drillingSx || ''}
                  onChange={(e) => updateRow(row.id, { drillingSx: e.target.value })}
                  placeholder="Foratura SX..."
                  className="h-8 text-xs"
                />
                <Input
                  value={row.drillingDx || ''}
                  onChange={(e) => updateRow(row.id, { drillingDx: e.target.value })}
                  placeholder="Foratura DX..."
                  className="h-8 text-xs"
                />
              </div>
            )}
          </div>

          {/* Marcatura */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-[11px] font-medium text-muted-foreground">Marcatura</Label>
              <label className="flex items-center gap-1.5 text-[11px] cursor-pointer select-none">
                <Switch
                  checked={markingSame}
                  onCheckedChange={(checked) =>
                    updateRow(row.id, {
                      markingSame: checked,
                      ...(checked ? { markingDx: '' } : {}),
                    })
                  }
                  className="scale-75 origin-right"
                />
                <span className="text-muted-foreground">SX = DX</span>
              </label>
            </div>
            {markingSame ? (
              <Input
                value={row.markingSx || ''}
                onChange={(e) => updateRow(row.id, { markingSx: e.target.value })}
                placeholder="Es. L1 / PE (uguale SX e DX)"
                className="h-8 text-xs"
              />
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  value={row.markingSx || ''}
                  onChange={(e) => updateRow(row.id, { markingSx: e.target.value })}
                  placeholder="Marcatura SX..."
                  className="h-8 text-xs"
                />
                <Input
                  value={row.markingDx || ''}
                  onChange={(e) => updateRow(row.id, { markingDx: e.target.value })}
                  placeholder="Marcatura DX..."
                  className="h-8 text-xs"
                />
              </div>
            )}
          </div>
        </div>

        {/* Riga 3: Note posizione + Disegno posizione opzionale */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
          <div className="md:col-span-7">
            <Input
              value={row.note || ''}
              onChange={(e) => updateRow(row.id, { note: e.target.value })}
              placeholder="Note / piegature / lavorazioni posizione..."
              className="h-7 text-xs"
            />
          </div>
          <div className="md:col-span-5 flex items-center gap-1.5">
            <Input
              value={row.drawingUrl || ''}
              onChange={(e) => updateRow(row.id, { drawingUrl: e.target.value })}
              placeholder="URL disegno/PDF pos. (opz.)"
              className="h-7 text-[11px]"
            />
            <label className="shrink-0">
              <input
                type="file"
                accept="image/*,.pdf"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleUploadPositionDrawing(row, file);
                  e.target.value = '';
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-7 w-7 pointer-events-none"
                title="Carica immagine/PDF posizione"
                disabled={uploadingRowId === row.id}
                asChild
              >
                <span className="pointer-events-auto cursor-pointer inline-flex items-center justify-center">
                  {uploadingRowId === row.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                </span>
              </Button>
            </label>
            {row.drawingUrl && (
              <a
                href={row.drawingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center h-7 w-7 rounded border hover:bg-accent text-primary shrink-0"
                title="Apri disegno posizione"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>
      </div>
    );
  };

  const orderedRows = useMemo(() => sortKitPositions(positions), [positions]);

  return (
    <div className="space-y-4">
      {/* Toolbar KIT: Vista + Incolla Excel + + N righe */}
      <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h4 className="font-semibold text-sm uppercase tracking-wider text-foreground">
              Posizioni KIT ({positions.length})
            </h4>
            <div className="inline-flex rounded-md border bg-background p-0.5">
              <Button
                type="button"
                size="sm"
                variant={viewMode === 'byPosition' ? 'default' : 'ghost'}
                className="h-7 px-2 text-xs gap-1"
                onClick={() => setViewMode('byPosition')}
              >
                <ListOrdered className="h-3.5 w-3.5" />
                Ordine Posizioni (1→N)
              </Button>
              <Button
                type="button"
                size="sm"
                variant={viewMode === 'byComponent' ? 'default' : 'ghost'}
                className="h-7 px-2 text-xs gap-1"
                onClick={() => setViewMode('byComponent')}
              >
                <Layers className="h-3.5 w-3.5" />
                Raggruppa per Materiale
              </Button>
            </div>
          </div>

          <Button
            type="button"
            variant={isPasteOpen ? 'secondary' : 'outline'}
            size="sm"
            className="h-7 text-xs gap-1.5"
            onClick={() => setIsPasteOpen((prev) => !prev)}
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            Incolla da Excel
          </Button>
        </div>

        {/* Pillole "Componenti già usati nel KIT" */}
        {usedComponentPills.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground mr-1">
              Componenti già usati:
            </span>
            {usedComponentPills.map((pill) => (
              <Button
                key={pill.code}
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[11px] font-mono bg-background hover:bg-primary/10 hover:border-primary/50"
                onClick={() => handleAddSingleRow(pill.code)}
              >
                <Plus className="h-3 w-3 mr-1" />
                Pos. su {pill.code} ({pill.count})
              </Button>
            ))}
          </div>
        )}

        {/* Azione rapida "+ N righe stesso componente" */}
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-border/50">
          <span className="text-[11px] font-medium text-muted-foreground">
            Inserimento rapido multi-riga:
          </span>
          <Input
            value={bulkCompCode}
            onChange={(e) => setBulkCompCode(e.target.value.toUpperCase())}
            placeholder="Codice componente (es. 32X1X2R)"
            className="h-7 w-44 text-xs font-mono uppercase"
          />
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-muted-foreground">×</span>
            <Input
              type="number"
              min={1}
              max={30}
              value={bulkRowCount}
              onWheel={(e) => e.currentTarget.blur()}
              onChange={(e) => setBulkRowCount(e.target.value)}
              className="h-7 w-14 text-xs font-mono text-center"
            />
            <span className="text-[11px] text-muted-foreground">righe</span>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 text-xs gap-1"
            onClick={() => void handleAddBulkRows()}
          >
            <PlusCircle className="h-3.5 w-3.5" />
            + {Math.min(30, Math.max(1, Math.floor(Number(bulkRowCount) || 1)))} righe stesso componente
          </Button>
        </div>

        {/* Mini-box Incolla da Excel */}
        {isPasteOpen && (
          <div className="rounded-md border bg-background p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Colonne (TAB o <code>;</code>):{' '}
                <strong>Pos | Componente | Q.tà | L.Taglio | Foratura | Marcatura | Note</strong>
              </p>
              <Input
                value={pasteDefaultComp}
                onChange={(e) => setPasteDefaultComp(e.target.value.toUpperCase())}
                placeholder="Componente default (opz.)"
                className="h-7 w-44 text-xs font-mono uppercase"
              />
            </div>
            <Textarea
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={'1\t32X1X2R\t2\t800\t2x Ø8,5\tL1\tPiega 90°\n2\t32X1X5R\t1\t1200\tSX: Ø10 / DX: Ø12\tN\t'}
              className="font-mono text-xs"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setIsPasteOpen(false)}>
                Chiudi
              </Button>
              <Button type="button" size="sm" className="h-7 text-xs" onClick={() => void handleImportPaste()}>
                Importa Righe nel KIT
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Griglia Posizioni */}
      {positions.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground space-y-2">
          <p>Nessuna posizione configurata nel KIT.</p>
          <p>Usa i pulsanti qui sotto o &quot;Incolla da Excel&quot; per aggiungere le posizioni.</p>
        </div>
      ) : viewMode === 'byPosition' ? (
        <div className="space-y-2.5">{orderedRows.map((row) => renderPositionCard(row))}</div>
      ) : (
        <div className="space-y-3">
          {groupedView.map((grp) => (
            <div key={grp.component} className="rounded-lg border bg-muted/15 p-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <Badge variant="secondary" className="font-mono font-bold text-xs">
                    {grp.component}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    Pos. {grp.positionCodes.join(', ')} · {grp.totalPiecesPerKit} pz/KIT
                    {grp.totalMmPerKit > 0
                      ? ` · ${grp.totalMmPerKit.toLocaleString('it-IT')} mm (${(grp.totalMmPerKit / 1000).toFixed(3)} mt)`
                      : ''}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => handleAddSingleRow(grp.component)}
                >
                  <Plus className="h-3 w-3 mr-1" />
                  Aggiungi pos.
                </Button>
              </div>
              <div className="space-y-2">
                {grp.rows.map((r) => {
                  const live = positions.find((p) => p.id === r.id) || r;
                  return renderPositionCard(live);
                })}
              </div>
            </div>
          ))}
          {positions.some((p) => !normalizeKitComponentCode(p.component)) && (
            <div className="rounded-lg border border-dashed p-2.5 space-y-2">
              <p className="text-xs font-medium text-muted-foreground px-1">
                Posizioni senza componente assegnato
              </p>
              {positions
                .filter((p) => !normalizeKitComponentCode(p.component))
                .map((row) => renderPositionCard(row))}
            </div>
          )}
        </div>
      )}

      <Button
        type="button"
        variant="outline"
        className="w-full border-dashed"
        onClick={() => handleAddSingleRow('')}
      >
        <PlusCircle className="mr-2 h-4 w-4" />
        Aggiungi Posizione KIT
      </Button>

      {/* Riepilogo Live Impegni Aggregati (BOM MRP) */}
      <div className="rounded-lg border bg-emerald-500/[0.04] border-emerald-500/30 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h5 className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
            Riepilogo Live Impegni Aggregati (BOM MRP — per 1 KIT)
          </h5>
          <Badge variant="outline" className="text-[10px] font-mono">
            {aggregatedBomPreview.length} materi{aggregatedBomPreview.length === 1 ? 'a prima' : 'e prime'}
          </Badge>
        </div>

        {aggregatedBomPreview.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Compila almeno una posizione con codice materia prima per vedere il fabbisogno MRP aggregato.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b text-muted-foreground text-left">
                  <th className="py-1 pr-2 font-semibold">Materia Prima</th>
                  <th className="py-1 pr-2 font-semibold">Posizioni & Pezzi</th>
                  <th className="py-1 pr-2 font-semibold text-right">Totale / 1 KIT</th>
                  <th className="py-1 font-semibold text-right">Fabbisogno MRP (1 KIT)</th>
                </tr>
              </thead>
              <tbody>
                {aggregatedBomPreview.map((item) => {
                  const mat = materialCache[item.component];
                  const typeCfg =
                    mat && globalSettings ? findMaterialTypeConfig(mat.type, globalSettings) : null;
                  const req = mat
                    ? calculateBOMRequirement(
                        1,
                        item,
                        mat,
                        (typeCfg || { defaultUnit: mat.unitOfMeasure || item.unit }) as any
                      )
                    : null;

                  return (
                    <tr key={item.component} className="border-b border-border/40 last:border-b-0">
                      <td className="py-1.5 pr-2">
                        <div className="font-mono font-bold">{item.component}</div>
                        {mat?.description && (
                          <div className="text-[10px] text-muted-foreground truncate max-w-[180px]">
                            {mat.description}
                          </div>
                        )}
                      </td>
                      <td className="py-1.5 pr-2 text-muted-foreground">{item.note}</td>
                      <td className="py-1.5 pr-2 text-right font-mono">
                        {item.lunghezzaTaglioMm
                          ? `${item.lunghezzaTaglioMm.toLocaleString('it-IT')} mm (${(item.lunghezzaTaglioMm / 1000).toFixed(3)} mt)`
                          : `${item.quantity} ${item.unit}`}
                      </td>
                      <td className="py-1.5 text-right font-mono font-semibold">
                        {req ? (
                          <>
                            {req.totalInBaseUnits.toFixed(3)} {req.baseUnit}
                            {req.appliedScrapPercent > 0 ? ` (+${req.appliedScrapPercent}%)` : ''}
                          </>
                        ) : (
                          <span className="text-muted-foreground font-normal">Non in anagrafica</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

