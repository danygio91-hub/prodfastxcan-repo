'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  ExternalLink,
  Layers,
  ListOrdered,
  Loader2,
  Plus,
  PlusCircle,
  SlidersHorizontal,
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
  getKitPositionExtrasSummary,
  getNextKitPositionCode,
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

interface ParentComponentBlock {
  blockKey: string;
  component: string;
  rows: KitPosition[];
  totalPiecesPerKit: number;
  totalMmPerKit: number;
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

  // Vista predefinita: Per Componente Padre (switchabile a Lista 1→N)
  const [viewMode, setViewMode] = useState<'byComponent' | 'byPosition'>('byComponent');
  // Switch globale Dettagli lavorazione: OFF di default (puramente visivo, non cancella mai dati)
  const [showAllDetails, setShowAllDetails] = useState(false);
  const [expandedRowIds, setExpandedRowIds] = useState<Set<string>>(new Set());

  // Autocomplete materia prima (condiviso tra intestazioni blocco e righe in vista Lista 1→N)
  const [focusedAutocompleteKey, setFocusedAutocompleteKey] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<RawMaterial[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const searchTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Per tracciare blocchi "nuovo componente" ancora senza codice (evita collisioni tra più blocchi vuoti)
  const [draftGroupByRowId, setDraftGroupByRowId] = useState<Record<string, string>>({});

  // Mini-popover "+ N righe" per blocco
  const [bulkAddBlockKey, setBulkAddBlockKey] = useState<string | null>(null);
  const [bulkAddCount, setBulkAddCount] = useState('3');

  // Box "Incolla da Excel"
  const [isPasteOpen, setIsPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteDefaultComp, setPasteDefaultComp] = useState('');

  // Upload disegno opzionale per singola posizione
  const [uploadingRowId, setUploadingRowId] = useState<string | null>(null);

  // Ref focus rapido: Enter su L. Taglio -> focus su L. Taglio della nuova riga; + Componente -> focus input componente
  const cutInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const blockCompInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const pendingFocusCutRowIdRef = useRef<string | null>(null);
  const pendingFocusBlockKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (pendingFocusCutRowIdRef.current) {
      const targetId = pendingFocusCutRowIdRef.current;
      const el = cutInputRefs.current[targetId];
      if (el) {
        el.focus();
        el.select();
        pendingFocusCutRowIdRef.current = null;
      }
    }
    if (pendingFocusBlockKeyRef.current) {
      const targetBlock = pendingFocusBlockKeyRef.current;
      const el = blockCompInputRefs.current[targetBlock];
      if (el) {
        el.focus();
        pendingFocusBlockKeyRef.current = null;
      }
    }
  }, [positions]);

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

  const aggregatedBomPreview = useMemo(
    () => aggregateKitPositionsToBom(positions, rawMaterialMetaMap),
    [positions, rawMaterialMetaMap]
  );

  // Costruzione blocchi Per Componente Padre preservando l'ordine naturale delle posizioni
  const componentBlocks = useMemo<ParentComponentBlock[]>(() => {
    const map = new Map<string, ParentComponentBlock>();
    for (const pos of positions) {
      const compUpper = normalizeKitComponentCode(pos.component);
      const blockKey = compUpper || draftGroupByRowId[pos.id] || '__EMPTY__';
      let block = map.get(blockKey);
      if (!block) {
        block = {
          blockKey,
          component: compUpper,
          rows: [],
          totalPiecesPerKit: 0,
          totalMmPerKit: 0,
        };
        map.set(blockKey, block);
      }
      block.rows.push(pos);
      const qty = Number(pos.quantityPerKit) || 0;
      const cut = Number(pos.lunghezzaTaglioMm) || 0;
      block.totalPiecesPerKit = Number((block.totalPiecesPerKit + qty).toFixed(4));
      block.totalMmPerKit = Number((block.totalMmPerKit + qty * cut).toFixed(3));
    }

    return Array.from(map.values()).map((b) => ({
      ...b,
      rows: sortKitPositions(b.rows),
    }));
  }, [positions, draftGroupByRowId]);

  const orderedRows = useMemo(() => sortKitPositions(positions), [positions]);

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
    }, 250);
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

  const toggleRowExpanded = (rowId: string) => {
    setExpandedRowIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };

  const handleRenameBlockComponent = (block: ParentComponentBlock, nextCodeRaw: string, explicitUnit?: UnitOfMeasure) => {
    const upper = nextCodeRaw.toUpperCase();
    const knownMat = materialCache[upper.trim()];
    const resolvedUnit = explicitUnit || (knownMat?.unitOfMeasure as UnitOfMeasure | undefined);
    const rowIdSet = new Set(block.rows.map((r) => r.id));

    onChange(
      positions.map((p) => {
        if (!rowIdSet.has(p.id)) return p;
        return {
          ...p,
          component: upper,
          ...(resolvedUnit ? { unit: resolvedUnit } : {}),
        };
      })
    );
  };

  const handleAddPositionToBlock = (block: ParentComponentBlock, focusCutAfter = true) => {
    const nextCode = getNextKitPositionCode(positions);
    const cleanComp = normalizeKitComponentCode(block.component);
    const newRow = createEmptyKitPosition(
      nextCode,
      cleanComp,
      cleanComp ? resolveUnitForCode(cleanComp) : 'mt'
    );
    if (!cleanComp && block.blockKey.startsWith('draft-')) {
      setDraftGroupByRowId((prev) => ({ ...prev, [newRow.id]: block.blockKey }));
    }
    if (focusCutAfter) {
      pendingFocusCutRowIdRef.current = newRow.id;
    }
    onChange([...positions, newRow]);
  };

  const handleAddMultipleToBlock = (block: ParentComponentBlock, countRaw: number) => {
    const count = Math.min(30, Math.max(1, Math.floor(countRaw || 1)));
    const cleanComp = normalizeKitComponentCode(block.component);
    const unit = cleanComp ? resolveUnitForCode(cleanComp) : 'mt';
    const nextList = [...positions];
    const draftAdditions: Record<string, string> = {};
    let firstNewId: string | null = null;

    for (let i = 0; i < count; i++) {
      const nextCode = getNextKitPositionCode(nextList);
      const row = createEmptyKitPosition(nextCode, cleanComp, unit);
      if (i === 0) firstNewId = row.id;
      if (!cleanComp && block.blockKey.startsWith('draft-')) {
        draftAdditions[row.id] = block.blockKey;
      }
      nextList.push(row);
    }

    if (Object.keys(draftAdditions).length > 0) {
      setDraftGroupByRowId((prev) => ({ ...prev, ...draftAdditions }));
    }
    if (firstNewId) {
      pendingFocusCutRowIdRef.current = firstNewId;
    }
    onChange(nextList);
    setBulkAddBlockKey(null);
  };

  const handleAddNewComponentBlock = () => {
    const draftKey = `draft-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const nextCode = getNextKitPositionCode(positions);
    const newRow = createEmptyKitPosition(nextCode, '', 'mt');
    setDraftGroupByRowId((prev) => ({ ...prev, [newRow.id]: draftKey }));
    pendingFocusBlockKeyRef.current = draftKey;
    onChange([...positions, newRow]);
  };

  const handleDeleteBlock = (block: ParentComponentBlock) => {
    const rowIdSet = new Set(block.rows.map((r) => r.id));
    onChange(positions.filter((p) => !rowIdSet.has(p.id)));
  };

  const handleDuplicateRow = (source: KitPosition, draftKey?: string) => {
    const nextCode = getNextKitPositionCode(positions);
    const clone: KitPosition = {
      ...source,
      id: `kitpos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      positionCode: nextCode,
    };
    if (!normalizeKitComponentCode(source.component) && draftKey?.startsWith('draft-')) {
      setDraftGroupByRowId((prev) => ({ ...prev, [clone.id]: draftKey }));
    }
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

  const renderDetailsPanel = (row: KitPosition) => {
    const drillingSame = row.drillingSame !== false;
    const markingSame = row.markingSame !== false;

    return (
      <div className="px-3 py-2.5 bg-muted/25 border-t border-border/50 space-y-2">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-start">
          {/* Rif. Figura */}
          <div className="md:col-span-2">
            <Label className="text-[11px] text-muted-foreground">Rif. Fig.</Label>
            <Input
              value={row.figureRef || ''}
              onChange={(e) => updateRow(row.id, { figureRef: e.target.value })}
              placeholder="Es. Fig. 1"
              className="h-7 text-xs px-2 mt-0.5"
            />
          </div>

          {/* Foratura SX/DX */}
          <div className="md:col-span-5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-[11px] text-muted-foreground">Foratura</Label>
              <label className="flex items-center gap-1 text-[10px] cursor-pointer select-none">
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
                className="h-7 text-xs"
              />
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  value={row.drillingSx || ''}
                  onChange={(e) => updateRow(row.id, { drillingSx: e.target.value })}
                  placeholder="Foratura SX..."
                  className="h-7 text-xs"
                />
                <Input
                  value={row.drillingDx || ''}
                  onChange={(e) => updateRow(row.id, { drillingDx: e.target.value })}
                  placeholder="Foratura DX..."
                  className="h-7 text-xs"
                />
              </div>
            )}
          </div>

          {/* Marcatura SX/DX */}
          <div className="md:col-span-5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-[11px] text-muted-foreground">Marcatura</Label>
              <label className="flex items-center gap-1 text-[10px] cursor-pointer select-none">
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
                className="h-7 text-xs"
              />
            ) : (
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  value={row.markingSx || ''}
                  onChange={(e) => updateRow(row.id, { markingSx: e.target.value })}
                  placeholder="Marcatura SX..."
                  className="h-7 text-xs"
                />
                <Input
                  value={row.markingDx || ''}
                  onChange={(e) => updateRow(row.id, { markingDx: e.target.value })}
                  placeholder="Marcatura DX..."
                  className="h-7 text-xs"
                />
              </div>
            )}
          </div>
        </div>

        {/* Note + Disegno opzionale */}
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

  const renderCompactRow = (params: {
    row: KitPosition;
    showComponentField: boolean;
    onEnterOnLastCut?: () => void;
    draftKey?: string;
    enableScrapOverride?: boolean;
  }) => {
    const { row, showComponentField, onEnterOnLastCut, draftKey, enableScrapOverride } = params;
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
    const enableScrap = enableScrapOverride ?? (typeCfg?.enableScrap === true);

    const extras = getKitPositionExtrasSummary(row);
    const isRowExpanded = showAllDetails || expandedRowIds.has(row.id);
    const autoKey = `row-${row.id}`;

    return (
      <div
        key={row.id}
        className={cn(
          'border-b last:border-b-0 transition-colors',
          isMissingCut && 'bg-destructive/[0.04]'
        )}
      >
        <div className="px-2.5 py-1.5 flex flex-wrap sm:flex-nowrap items-center gap-2">
          {/* Pos. (stretto) */}
          <div className="w-16 shrink-0">
            <Input
              value={row.positionCode}
              onChange={(e) => updateRow(row.id, { positionCode: e.target.value })}
              placeholder="1"
              aria-label="Posizione"
              className="h-8 text-xs font-mono font-bold text-center px-1.5"
            />
          </div>

          {/* Materia Prima (solo in vista Lista 1→N) */}
          {showComponentField && (
            <div className="w-40 sm:w-44 relative shrink-0">
              <Input
                value={row.component}
                onFocus={() => {
                  setFocusedAutocompleteKey(autoKey);
                  triggerMaterialSearch(row.component);
                }}
                onBlur={() => {
                  setTimeout(() => {
                    setFocusedAutocompleteKey((prev) => (prev === autoKey ? null : prev));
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
                placeholder="Materia prima..."
                autoComplete="off"
                className="h-8 text-xs font-mono uppercase"
              />
              {focusedAutocompleteKey === autoKey && (suggestions.length > 0 || isSearching) && (
                <div className="absolute left-0 right-0 top-[34px] z-50 max-h-48 overflow-y-auto rounded-md border bg-popover shadow-lg text-xs">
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
                          setFocusedAutocompleteKey(null);
                        }}
                      >
                        <span className="font-mono font-semibold">{m.code}</span>
                        <span className="text-[11px] text-muted-foreground truncate">
                          {m.description}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          {/* Q.tà / KIT (stretto) */}
          <div className="w-20 shrink-0">
            <Input
              type="number"
              step="any"
              min={0}
              value={row.quantityPerKit ?? ''}
              aria-label="Quantità per KIT"
              onWheel={(e) => e.currentTarget.blur()}
              onChange={(e) =>
                updateRow(row.id, {
                  quantityPerKit: e.target.value === '' ? 0 : Number(e.target.value),
                })
              }
              className="h-8 text-xs font-mono text-right px-2"
            />
          </div>

          {/* L. Taglio (mm) */}
          <div className="w-32 sm:w-36 shrink-0">
            <Input
              ref={(el) => {
                cutInputRefs.current[row.id] = el;
              }}
              type="number"
              step="any"
              min={0}
              disabled={!requiresCut && mat?.unitOfMeasure === 'n'}
              placeholder={requiresCut ? 'mm (Enter = +1)' : 'N/A'}
              aria-label="Lunghezza taglio in millimetri"
              value={row.lunghezzaTaglioMm ?? ''}
              onWheel={(e) => e.currentTarget.blur()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && onEnterOnLastCut) {
                  e.preventDefault();
                  onEnterOnLastCut();
                }
              }}
              onChange={(e) =>
                updateRow(row.id, {
                  lunghezzaTaglioMm:
                    e.target.value === '' ? undefined : Number(e.target.value),
                })
              }
              className={cn(
                'h-8 text-xs font-mono text-right px-2',
                isMissingCut && 'border-destructive focus-visible:ring-destructive',
                !isMissingCut &&
                  cutGuardrail.level === 'warning' &&
                  'border-amber-500 focus-visible:ring-amber-500'
              )}
            />
          </div>

          {/* Scarto % (solo se abilitato per la tipologia) */}
          {enableScrap && (
            <div className="w-16 shrink-0">
              <Input
                type="number"
                step="any"
                min={0}
                placeholder="0%"
                aria-label="Scarto percentuale"
                value={row.scrapPercentage ?? ''}
                onWheel={(e) => e.currentTarget.blur()}
                onChange={(e) =>
                  updateRow(row.id, {
                    scrapPercentage: e.target.value === '' ? null : Number(e.target.value),
                  })
                }
                className="h-8 text-xs font-mono text-right px-1.5"
              />
            </div>
          )}

          {/* Indicatori inline (avvisi taglio + pillole dettagli quando compressi) */}
          <div className="flex-1 min-w-[60px] flex items-center gap-1 flex-wrap">
            {isMissingCut && (
              <span className="text-[10px] font-medium text-destructive">
                Taglio obbligatorio
              </span>
            )}
            {!isMissingCut && cutGuardrail.level === 'warning' && (
              <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                {cutGuardrail.message}
              </span>
            )}
            {!isRowExpanded && extras.hasAny && (
              <div className="flex items-center gap-1 flex-wrap">
                {extras.tags.map((tag) => (
                  <Badge
                    key={tag}
                    variant="outline"
                    className="h-5 px-1.5 text-[10px] border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300 font-normal"
                  >
                    {tag}
                  </Badge>
                ))}
              </div>
            )}
          </div>

          {/* Azioni compatte: Dettagli toggle + Duplica + Elimina */}
          <div className="flex items-center gap-1 shrink-0 ml-auto">
            <Button
              type="button"
              variant={isRowExpanded ? 'secondary' : 'ghost'}
              size="icon"
              className="h-7 w-7 relative"
              title={
                isRowExpanded
                  ? 'Nascondi dettagli lavorazione'
                  : extras.hasAny
                    ? `Mostra/modifica dettagli (${extras.tags.join(', ')})`
                    : 'Aggiungi dettagli lavorazione (Foratura, Marcatura, Note...)'
              }
              disabled={showAllDetails}
              onClick={() => toggleRowExpanded(row.id)}
            >
              {isRowExpanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <SlidersHorizontal className="h-3.5 w-3.5" />
              )}
              {!isRowExpanded && extras.hasAny && (
                <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-amber-500" />
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              title="Duplica riga"
              onClick={() => handleDuplicateRow(row, draftKey)}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-destructive hover:text-destructive"
              title="Elimina posizione"
              onClick={() => handleDeleteRow(row.id)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {isRowExpanded && renderDetailsPanel(row)}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Toolbar superiore compatta */}
      <div className="rounded-lg border bg-muted/20 p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-semibold text-sm uppercase tracking-wider text-foreground">
              Posizioni KIT ({positions.length})
            </h4>

            {/* Switch Vista: Per Componente (default) ↔ Lista 1→N */}
            <div className="inline-flex rounded-md border bg-background p-0.5">
              <Button
                type="button"
                size="sm"
                variant={viewMode === 'byComponent' ? 'default' : 'ghost'}
                className="h-7 px-2 text-xs gap-1"
                onClick={() => setViewMode('byComponent')}
              >
                <Layers className="h-3.5 w-3.5" />
                Per Componente
              </Button>
              <Button
                type="button"
                size="sm"
                variant={viewMode === 'byPosition' ? 'default' : 'ghost'}
                className="h-7 px-2 text-xs gap-1"
                onClick={() => setViewMode('byPosition')}
              >
                <ListOrdered className="h-3.5 w-3.5" />
                Lista 1→N
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Switch Globale Dettagli Lavorazione (OFF di default) */}
            <label
              htmlFor="kit-show-all-details-switch"
              title="Rif. Fig., Foratura, Marcatura, Note, Disegno"
              className="flex items-center gap-2 cursor-pointer select-none rounded-md border bg-background px-2.5 py-1"
            >
              <Switch
                id="kit-show-all-details-switch"
                checked={showAllDetails}
                onCheckedChange={setShowAllDetails}
                className="scale-90"
              />
              <div className="leading-tight">
                <span className="text-xs font-medium block">Dettagli lavorazione</span>
                <span className="text-[10px] text-muted-foreground hidden sm:block">
                  Rif. Fig., Foratura, Marcatura, Note, Disegno
                </span>
              </div>
            </label>

            {/* Discreto pulsante Incolla da Excel */}
            <Button
              type="button"
              variant={isPasteOpen ? 'secondary' : 'outline'}
              size="sm"
              className="h-8 text-xs gap-1.5"
              onClick={() => setIsPasteOpen((prev) => !prev)}
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              Incolla da Excel
            </Button>
          </div>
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

      {/* CONTENUTO PRINCIPALE: Vista Per Componente Padre (default) vs Lista 1→N */}
      {positions.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground space-y-2">
          <p>Nessun componente configurato nel KIT.</p>
          <p>Clicca &quot;+ Aggiungi Componente (Materia Prima)&quot; oppure usa &quot;Incolla da Excel&quot;.</p>
        </div>
      ) : viewMode === 'byComponent' ? (
        <div className="space-y-3">
          {componentBlocks.map((block, blockIdx) => {
            const mat = materialCache[block.component];
            const typeCfg =
              mat && globalSettings ? findMaterialTypeConfig(mat.type, globalSettings) : null;
            const enableScrap = typeCfg?.enableScrap === true;
            const autoKey = `block-${blockIdx}`;
            const isBulkOpen = bulkAddBlockKey === block.blockKey;

            return (
              <div
                key={`comp-block-${blockIdx}`}
                className="rounded-lg border bg-card shadow-xs overflow-visible"
              >
                {/* Intestazione Blocco Componente Padre */}
                <div className="px-3 py-2 bg-muted/35 border-b flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
                    <div className="relative w-48 sm:w-56">
                      <Input
                        ref={(el) => {
                          blockCompInputRefs.current[block.blockKey] = el;
                        }}
                        value={block.component}
                        onFocus={() => {
                          setFocusedAutocompleteKey(autoKey);
                          triggerMaterialSearch(block.component);
                        }}
                        onBlur={() => {
                          setTimeout(() => {
                            setFocusedAutocompleteKey((prev) => (prev === autoKey ? null : prev));
                          }, 180);
                        }}
                        onChange={(e) => {
                          const val = e.target.value;
                          handleRenameBlockComponent(block, val);
                          triggerMaterialSearch(val);
                        }}
                        placeholder="Seleziona materia prima..."
                        autoComplete="off"
                        className="h-8 text-xs font-mono font-bold uppercase bg-background"
                      />
                      {focusedAutocompleteKey === autoKey && (suggestions.length > 0 || isSearching) && (
                        <div className="absolute left-0 right-0 top-[34px] z-50 max-h-52 overflow-y-auto rounded-md border bg-popover shadow-lg text-xs">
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
                                  handleRenameBlockComponent(
                                    block,
                                    m.code,
                                    (m.unitOfMeasure as UnitOfMeasure) || 'mt'
                                  );
                                  setFocusedAutocompleteKey(null);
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

                    {mat && (
                      <span
                        className="text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1 truncate max-w-[180px]"
                        title={mat.description}
                      >
                        <Check className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{mat.description}</span>
                      </span>
                    )}

                    {/* Badge compatto subtotale live componente */}
                    <Badge variant="secondary" className="font-mono text-[11px] px-2 py-0.5 font-normal">
                      {block.rows.length} pos. · {block.totalPiecesPerKit} pz
                      {block.totalMmPerKit > 0
                        ? ` · ${block.totalMmPerKit.toLocaleString('it-IT')} mm / ${(block.totalMmPerKit / 1000).toFixed(2).replace('.', ',')} mt`
                        : ''}
                    </Badge>
                  </div>

                  {/* Azioni blocco: + Posizione, + N righe, Elimina blocco */}
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs gap-1 bg-background"
                      onClick={() => handleAddPositionToBlock(block, true)}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Posizione
                    </Button>

                    {isBulkOpen ? (
                      <div className="flex items-center gap-1 bg-background border rounded-md px-1.5 py-0.5">
                        <Input
                          type="number"
                          min={1}
                          max={30}
                          value={bulkAddCount}
                          onWheel={(e) => e.currentTarget.blur()}
                          onChange={(e) => setBulkAddCount(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddMultipleToBlock(block, Number(bulkAddCount));
                            }
                          }}
                          className="h-6 w-11 text-xs font-mono text-center px-1"
                        />
                        <Button
                          type="button"
                          size="sm"
                          className="h-6 px-2 text-[11px]"
                          onClick={() => handleAddMultipleToBlock(block, Number(bulkAddCount))}
                        >
                          OK
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-1 text-[11px]"
                          onClick={() => setBulkAddBlockKey(null)}
                        >
                          ✕
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs text-muted-foreground"
                        title="Aggiungi più righe in blocco"
                        onClick={() => {
                          setBulkAddBlockKey(block.blockKey);
                          setBulkAddCount('3');
                        }}
                      >
                        + N righe
                      </Button>
                    )}

                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7 text-destructive hover:text-destructive"
                      title="Elimina blocco componente e tutte le sue posizioni"
                      onClick={() => handleDeleteBlock(block)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {/* Intestazione colonne compatte della tabella posizioni */}
                <div className="px-2.5 py-1 bg-muted/15 border-b flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <div className="w-16 text-center">Pos.</div>
                  <div className="w-20 text-right">Q.tà / KIT</div>
                  <div className="w-32 sm:w-36 text-right">L. Taglio (mm)</div>
                  {enableScrap && <div className="w-16 text-right">Scarto %</div>}
                  <div className="flex-1">Dettagli / Stato</div>
                  <div className="w-[92px] text-right">Azioni</div>
                </div>

                {/* Righe compatte del blocco */}
                <div>
                  {block.rows.map((row, rowIdx) => {
                    const isLastInBlock = rowIdx === block.rows.length - 1;
                    return renderCompactRow({
                      row,
                      showComponentField: false,
                      draftKey: block.blockKey,
                      enableScrapOverride: enableScrap,
                      onEnterOnLastCut: isLastInBlock
                        ? () => handleAddPositionToBlock(block, true)
                        : undefined,
                    });
                  })}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Vista Lista 1→N (anch'essa compatta a 1 riga quando Dettagli = OFF) */
        <div className="rounded-lg border bg-card shadow-xs overflow-visible">
          <div className="px-2.5 py-1.5 bg-muted/30 border-b flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            <div className="w-16 text-center">Pos.</div>
            <div className="w-40 sm:w-44">Materia Prima</div>
            <div className="w-20 text-right">Q.tà / KIT</div>
            <div className="w-32 sm:w-36 text-right">L. Taglio (mm)</div>
            <div className="flex-1">Dettagli / Stato</div>
            <div className="w-[92px] text-right">Azioni</div>
          </div>
          <div>
            {orderedRows.map((row) =>
              renderCompactRow({
                row,
                showComponentField: true,
              })
            )}
          </div>
        </div>
      )}

      {/* Pulsante principale in fondo ai blocchi */}
      <Button
        type="button"
        variant="outline"
        className="w-full border-dashed"
        onClick={handleAddNewComponentBlock}
      >
        <PlusCircle className="mr-2 h-4 w-4" />
        Aggiungi Componente (Materia Prima)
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
                  <th className="py-1 pr-2 font-semibold">Posizioni &amp; Pezzi</th>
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
