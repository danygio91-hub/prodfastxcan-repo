'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Edit,
  Loader2,
  PlusCircle,
  RefreshCcw,
  Save,
  Trash2,
  XCircle,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { normalizeDepartmentCode } from '@/lib/department-utils';
import { findMaterialTypeConfig } from '@/lib/settings-types';
import {
  IMPORT_CYCLE_KEEP,
  IMPORT_CYCLE_MANUAL,
  IMPORT_DEPT_KEEP,
  IMPORT_DEPT_NONE,
  addEditableItemBomRow,
  partitionEditableImportItems,
  removeEditableItemBomRow,
  toggleEditableItemExcluded,
  updateEditableItemBomRow,
  updateEditableItemCycle,
  updateEditableItemDepartment,
  updateEditableItemExpectedMinutes,
  type ArticleImportPreviewCatalogs,
  type EditableArticleImportItem,
} from '@/lib/article-import-preview-utils';
import type { ValidatedUnifiedArticleItem } from '@/lib/article-import-utils';
import { cn } from '@/lib/utils';

const SECTION_BADGE_LABELS: Record<string, string> = {
  BOM: 'BOM',
  REPARTO: 'Reparto',
  CICLI_TEMPI: 'Ciclo/Tempo',
};

interface ArticleImportPreviewDialogProps {
  open: boolean;
  detectedFormat?: string;
  editableItems: EditableArticleImportItem[];
  catalogs: ArticleImportPreviewCatalogs;
  isLoadingRawMaterials?: boolean;
  isSavingBulk: boolean;
  onUpdateItem: (
    key: string,
    updater: (item: EditableArticleImportItem) => EditableArticleImportItem
  ) => void;
  onClose: () => void;
  onConfirm: (readyToCommitItems: ValidatedUnifiedArticleItem[]) => void;
}

export default function ArticleImportPreviewDialog({
  open,
  detectedFormat,
  editableItems,
  catalogs,
  isLoadingRawMaterials = false,
  isSavingBulk,
  onUpdateItem,
  onClose,
  onConfirm,
}: ArticleImportPreviewDialogProps) {
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());

  const {
    newItems,
    updatedItems,
    invalidItems,
    warningItems,
    readyToCommitItems,
    validCount,
    excludedCount,
    totalWarningsCount,
  } = useMemo(() => partitionEditableImportItems(editableItems), [editableItems]);

  const departmentOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: Array<{ code: string; label: string }> = [];
    for (const d of catalogs.departments || []) {
      const canonical = normalizeDepartmentCode(
        d.code || d.id || d.name,
        catalogs.departments
      );
      if (!canonical || seen.has(canonical)) continue;
      seen.add(canonical);
      opts.push({
        code: canonical,
        label: d.name && d.name !== canonical ? `${canonical} — ${d.name}` : canonical,
      });
    }
    return opts;
  }, [catalogs.departments]);

  const rawMaterialByCode = useMemo(() => {
    const map = new Map<string, (typeof catalogs.rawMaterials)[number]>();
    for (const m of catalogs.rawMaterials || []) {
      if (m?.code) map.set(m.code.trim().toUpperCase(), m);
    }
    return map;
  }, [catalogs.rawMaterials]);

  const toggleExpanded = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderExpandedPanel = (item: EditableArticleImportItem) => (
    <div className="border-t bg-muted/20 p-4 space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Reparto</Label>
          <Select
            value={item.departmentCode}
            onValueChange={(val) =>
              onUpdateItem(item.key, (curr) =>
                updateEditableItemDepartment(curr, val, catalogs)
              )
            }
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue placeholder="Seleziona reparto" />
            </SelectTrigger>
            <SelectContent>
              {!item.isNew && (
                <SelectItem value={IMPORT_DEPT_KEEP}>
                  Mantieni attuale
                  {item.existingDepartmentCode ? ` (${item.existingDepartmentCode})` : ''}
                </SelectItem>
              )}
              <SelectItem value={IMPORT_DEPT_NONE}>Nessuno</SelectItem>
              {departmentOptions.map((d) => (
                <SelectItem key={d.code} value={d.code}>
                  {d.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Ciclo di Lavorazione</Label>
          <Select
            value={item.workCycleId}
            onValueChange={(val) =>
              onUpdateItem(item.key, (curr) =>
                updateEditableItemCycle(curr, val, catalogs)
              )
            }
          >
            <SelectTrigger className="h-8 text-xs">
              <SelectValue placeholder="Seleziona ciclo" />
            </SelectTrigger>
            <SelectContent>
              {!item.isNew && (
                <SelectItem value={IMPORT_CYCLE_KEEP}>Mantieni attuale</SelectItem>
              )}
              <SelectItem value={IMPORT_CYCLE_MANUAL}>Nessun ciclo (Manuale)</SelectItem>
              {(catalogs.workCycles || []).map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-semibold">Tempo Previsto (min/pz)</Label>
          <Input
            type="text"
            inputMode="decimal"
            placeholder="Es. 4,5"
            className="h-8 text-xs font-mono"
            value={item.expectedMinutesInput}
            onChange={(e) => {
              const val = e.target.value;
              onUpdateItem(item.key, (curr) =>
                updateEditableItemExpectedMinutes(curr, val, catalogs)
              );
            }}
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold">Distinta Base (BOM)</span>
            <Badge variant="outline" className="text-[10px]">
              {item.bomRows.length} comp.
            </Badge>
            {!item.isNew && !item.bomTouched && (
              <span className="text-[11px] text-muted-foreground">
                (BOM esistente preservata finché non modifichi/aggiungi righe)
              </span>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() =>
              onUpdateItem(item.key, (curr) => addEditableItemBomRow(curr, catalogs))
            }
          >
            <PlusCircle className="mr-1.5 h-3.5 w-3.5" />
            Aggiungi componente
          </Button>
        </div>

        {item.bomRows.length === 0 ? (
          <div className="rounded border border-dashed bg-background p-3 text-center text-xs text-muted-foreground">
            Nessun componente in distinta base. Clicca &quot;Aggiungi componente&quot; per inserirne uno.
          </div>
        ) : (
          <div className="rounded-md border bg-background overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="text-[11px]">
                  <TableHead className="min-w-[200px]">Codice Materiale</TableHead>
                  <TableHead className="w-[95px]">Q.tà/Pz</TableHead>
                  <TableHead className="w-[105px]">L. Taglio (mm)</TableHead>
                  <TableHead className="w-[85px]">Scarto (%)</TableHead>
                  <TableHead className="min-w-[130px]">Note</TableHead>
                  <TableHead className="w-10 text-right"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {item.bomRows.map((row) => {
                  const compUpper = row.component.trim().toUpperCase();
                  const mat = compUpper ? rawMaterialByCode.get(compUpper) : undefined;
                  const typeCfg = mat
                    ? findMaterialTypeConfig(mat.type, catalogs.globalSettings)
                    : undefined;
                  const requiresCut = mat
                    ? typeCfg
                      ? typeCfg.requiresCutLength === true
                      : mat.unitOfMeasure !== 'n'
                    : false;
                  const enableScrap = typeCfg?.enableScrap === true;
                  const isUnknown = Boolean(compUpper) && !mat;

                  return (
                    <TableRow key={row.rowId} className={cn(isUnknown && 'bg-amber-500/5')}>
                      <TableCell className="p-1.5">
                        <div className="space-y-1">
                          <Input
                            list="import-raw-materials-datalist"
                            placeholder="Codice materia prima..."
                            value={row.component}
                            className={cn(
                              'h-7 text-xs font-mono',
                              isUnknown && 'border-amber-500'
                            )}
                            onChange={(e) => {
                              const val = e.target.value;
                              onUpdateItem(item.key, (curr) =>
                                updateEditableItemBomRow(
                                  curr,
                                  row.rowId,
                                  { component: val },
                                  catalogs
                                )
                              );
                            }}
                          />
                          <div className="flex items-center gap-1 text-[10px]">
                            {mat ? (
                              <Badge
                                variant="outline"
                                className="h-4 px-1 text-[9px] border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                              >
                                OK • {mat.unitOfMeasure.toUpperCase()}
                              </Badge>
                            ) : compUpper ? (
                              <Badge
                                variant="outline"
                                className="h-4 px-1 text-[9px] border-amber-500 text-amber-700 dark:text-amber-300"
                              >
                                Codice sconosciuto
                              </Badge>
                            ) : (
                              <span className="text-destructive">Obbligatorio</span>
                            )}
                            {mat?.description && (
                              <span className="truncate max-w-[140px] text-muted-foreground" title={mat.description}>
                                {mat.description}
                              </span>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="p-1.5 align-top">
                        <Input
                          type="text"
                          inputMode="decimal"
                          value={row.quantityInput}
                          className="h-7 text-xs font-mono"
                          onChange={(e) => {
                            const val = e.target.value;
                            onUpdateItem(item.key, (curr) =>
                              updateEditableItemBomRow(
                                curr,
                                row.rowId,
                                { quantityInput: val },
                                catalogs
                              )
                            );
                          }}
                        />
                      </TableCell>
                      <TableCell className="p-1.5 align-top">
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder={requiresCut ? 'Obblig.' : 'N/A'}
                          disabled={Boolean(mat) && !requiresCut}
                          value={row.cutLengthInput}
                          className="h-7 text-xs font-mono"
                          onChange={(e) => {
                            const val = e.target.value;
                            onUpdateItem(item.key, (curr) =>
                              updateEditableItemBomRow(
                                curr,
                                row.rowId,
                                { cutLengthInput: val },
                                catalogs
                              )
                            );
                          }}
                        />
                      </TableCell>
                      <TableCell className="p-1.5 align-top">
                        <Input
                          type="text"
                          inputMode="decimal"
                          placeholder={enableScrap || !mat ? '0' : 'N/D'}
                          disabled={Boolean(mat) && !enableScrap}
                          value={row.scrapInput}
                          className="h-7 text-xs font-mono"
                          onChange={(e) => {
                            const val = e.target.value;
                            onUpdateItem(item.key, (curr) =>
                              updateEditableItemBomRow(
                                curr,
                                row.rowId,
                                { scrapInput: val },
                                catalogs
                              )
                            );
                          }}
                        />
                      </TableCell>
                      <TableCell className="p-1.5 align-top">
                        <Input
                          type="text"
                          placeholder="Note..."
                          value={row.note}
                          className="h-7 text-xs"
                          onChange={(e) => {
                            const val = e.target.value;
                            onUpdateItem(item.key, (curr) =>
                              updateEditableItemBomRow(
                                curr,
                                row.rowId,
                                { note: val },
                                catalogs
                              )
                            );
                          }}
                        />
                      </TableCell>
                      <TableCell className="p-1.5 align-top text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-destructive"
                          onClick={() =>
                            onUpdateItem(item.key, (curr) =>
                              removeEditableItemBomRow(curr, row.rowId, catalogs)
                            )
                          }
                          title="Rimuovi componente"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </div>
  );

  const renderEditableRowCard = (
    item: EditableArticleImportItem,
    mode: 'new' | 'update' | 'error'
  ) => {
    const isExpanded = expandedKeys.has(item.key);
    const deptText =
      item.summary.departmentLabel !== undefined
        ? item.summary.departmentLabel || 'Nessuno'
        : undefined;
    const cycleText = item.summary.primaryCycleName;
    const minText =
      item.summary.expectedMinutesDefault !== undefined
        ? `${item.summary.expectedMinutesDefault} min/pz`
        : undefined;

    return (
      <div
        key={item.key}
        className={cn(
          'rounded-md border bg-card transition-colors',
          mode === 'update' && 'bg-blue-500/5 border-blue-500/20',
          mode === 'error' && !item.isValid && 'border-l-4 border-l-destructive bg-destructive/5',
          item.isExcluded && 'opacity-55 bg-muted/40'
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 p-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  'font-mono font-bold text-sm',
                  mode === 'update' && 'text-blue-700 dark:text-blue-300',
                  mode === 'error' && !item.isValid && 'text-destructive'
                )}
              >
                {item.code}
              </span>
              <Badge variant={item.isNew ? 'secondary' : 'outline'} className="text-[10px]">
                {item.isNew ? 'Nuovo' : 'Esistente'}
              </Badge>
              {item.sectionsTouched.map((s) => (
                <Badge
                  key={s}
                  variant={mode === 'update' ? 'outline' : 'secondary'}
                  className={cn(
                    'text-[10px]',
                    mode === 'update' && 'border-blue-400 text-blue-700 dark:text-blue-300'
                  )}
                >
                  {SECTION_BADGE_LABELS[s] || s}
                </Badge>
              ))}
              {item.isManuallyEdited && (
                <Badge className="text-[10px] bg-violet-600 text-white hover:bg-violet-600">
                  Modificato
                </Badge>
              )}
              {item.isExcluded && (
                <Badge variant="outline" className="text-[10px] text-muted-foreground">
                  Escluso
                </Badge>
              )}
            </div>

            <div className="text-xs text-muted-foreground">
              <span>
                {item.isNew || item.bomTouched
                  ? `BOM: ${item.summary.bomCount} comp.`
                  : `BOM esistente (${item.summary.bomCount} comp.)`}
              </span>
              {deptText !== undefined && <span>{` | Rep: ${deptText}`}</span>}
              {cycleText && <span>{` | Ciclo: ${cycleText}`}</span>}
              {minText && <span>{` (${minText})`}</span>}
            </div>

            {item.errors.length > 0 && (
              <ul className="text-xs text-destructive space-y-0.5 pt-0.5">
                {item.errors.map((err, i) => (
                  <li key={i}>• {err}</li>
                ))}
              </ul>
            )}
            {item.warnings.length > 0 && (
              <div className="text-xs text-amber-600 dark:text-amber-400 flex items-start gap-1 pt-0.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                <span>{item.warnings.join(' | ')}</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none border rounded px-2 py-1 hover:bg-muted/40">
              <Checkbox
                checked={Boolean(item.isExcluded)}
                onCheckedChange={(checked) =>
                  onUpdateItem(item.key, (curr) =>
                    toggleEditableItemExcluded(curr, Boolean(checked))
                  )
                }
              />
              <span>Escludi</span>
            </label>
            <Button
              type="button"
              variant={isExpanded ? 'secondary' : 'outline'}
              size="sm"
              className="h-7 text-xs"
              onClick={() => toggleExpanded(item.key)}
            >
              <Edit className="mr-1 h-3 w-3" />
              Modifica / Ispeziona
              {isExpanded ? (
                <ChevronDown className="ml-1 h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="ml-1 h-3.5 w-3.5" />
              )}
            </Button>
          </div>
        </div>

        {isExpanded && renderExpandedPanel(item)}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-5xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between gap-2 flex-wrap pr-6">
            <span className="flex items-center gap-2">
              <ClipboardList className="h-6 w-6 text-primary" />
              Analisi Importazione Articoli
              {detectedFormat === 'legacy_bom_flat' && (
                <Badge variant="secondary" className="text-xs ml-1">
                  Modalità BOM Flat
                </Badge>
              )}
            </span>
            {isLoadingRawMaterials && (
              <span className="text-xs font-normal text-muted-foreground flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Caricamento catalogo materie prime...
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        <datalist id="import-raw-materials-datalist">
          {(catalogs.rawMaterials || []).map((m) => (
            <option key={m.id || m.code} value={m.code}>
              {m.description ? `${m.code} — ${m.description}` : m.code}
            </option>
          ))}
        </datalist>

        <Tabs
          defaultValue={invalidItems.length ? 'errors' : 'new'}
          className="flex-1 overflow-hidden flex flex-col mt-3"
        >
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="new">
              <PlusCircle className="h-4 w-4 text-green-500 mr-2" /> Nuovi ({newItems.length})
            </TabsTrigger>
            <TabsTrigger value="update">
              <RefreshCcw className="h-4 w-4 text-blue-500 mr-2" /> Aggiornati ({updatedItems.length})
            </TabsTrigger>
            <TabsTrigger value="errors">
              <XCircle className="h-4 w-4 text-destructive mr-2" /> Errori / Avvisi (
              {invalidItems.length + (invalidItems.length === 0 ? warningItems.length : 0)})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="new" className="flex-1 overflow-hidden pt-4">
            <ScrollArea className="h-[430px] border rounded-md p-2">
              <div className="space-y-2">
                {newItems.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">
                    Nessun nuovo articolo in anteprima.
                  </p>
                ) : (
                  newItems.map((item) => renderEditableRowCard(item, 'new'))
                )}
              </div>
            </ScrollArea>
          </TabsContent>

          <TabsContent value="update" className="flex-1 overflow-hidden pt-4">
            <ScrollArea className="h-[430px] border rounded-md p-2">
              <div className="space-y-2">
                {updatedItems.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-8">
                    Nessun articolo esistente da aggiornare.
                  </p>
                ) : (
                  updatedItems.map((item) => renderEditableRowCard(item, 'update'))
                )}
              </div>
            </ScrollArea>
          </TabsContent>

          <TabsContent value="errors" className="flex-1 overflow-hidden pt-4">
            <ScrollArea className="h-[430px] border rounded-md p-2">
              <div className="space-y-3">
                {invalidItems.map((item) => renderEditableRowCard(item, 'error'))}
                {warningItems.map((item) => renderEditableRowCard(item, item.isNew ? 'new' : 'update'))}
                {invalidItems.length === 0 && totalWarningsCount === 0 && (
                  <p className="text-sm text-muted-foreground text-center py-8">
                    Nessun errore o avviso rilevato.
                  </p>
                )}
              </div>
            </ScrollArea>
          </TabsContent>
        </Tabs>

        <DialogFooter className="mt-4 border-t pt-4 flex items-center justify-between gap-2 sm:justify-between">
          <div className="text-xs text-muted-foreground">
            {excludedCount > 0 && (
              <span>{excludedCount} articoli esclusi dal caricamento.</span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={onClose} disabled={isSavingBulk}>
              Annulla tutto
            </Button>
            <Button
              onClick={() => onConfirm(readyToCommitItems)}
              disabled={isSavingBulk || validCount === 0}
              className="bg-green-600 hover:bg-green-700 text-white"
            >
              {isSavingBulk ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Save className="mr-2 h-4 w-4" />
              )}
              Conferma Caricamento ({validCount} validi)
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

