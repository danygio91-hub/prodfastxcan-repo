'use client';

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { useToast } from '@/hooks/use-toast';
import {
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Loader2,
  Table as TableIcon,
  ChevronsUpDown,
  Search,
} from 'lucide-react';
import { cn, parseRobustDate, formatToDateInputMask } from '@/lib/utils';
import { saveManualMultiJobOrders, searchArticlesAction } from '@/app/admin/programmazione/actions';
import type { JobOrder, Department, Article } from '@/types';
import {
  buildDepartmentOptions,
  getArticleDefaultDepartment,
} from '@/lib/department-utils';
import { 
  type ManualMultiRow, 
  createInitialRow, 
  isManualMultiRowEmpty 
} from '@/lib/manual-multi-utils';

export { 
  type ManualMultiRow, 
  createInitialRow, 
  isManualMultiRowEmpty 
};

interface ManualMultiAddModalProps {
  isOpen: boolean;
  onClose: () => void;
  articles: Article[];
  departments: Department[];
  onJobsCreated?: (newJobs: JobOrder[]) => void;
  defaultDepartment?: string;
}

/**
 * FASE 29: Componente Cella Ricerca Articolo con Debounce (400ms) e Ricerca Server-Side su Firestore
 */
interface ArticleSearchPopoverCellProps {
  value: string;
  onChange: (val: string, selectedArticle?: Article) => void;
  allKnownArticles: Article[];
  onArticlesDiscovered: (articles: Article[]) => void;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

function ArticleSearchPopoverCell({
  value,
  onChange,
  allKnownArticles,
  onArticlesDiscovered,
  isOpen,
  onOpenChange,
}: ArticleSearchPopoverCellProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [displayedArticles, setDisplayedArticles] = useState<Article[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  // Inizializza elenco quando il dropdown si apre
  useEffect(() => {
    if (isOpen) {
      setSearchQuery('');
      setDisplayedArticles(allKnownArticles.slice(0, 30));
      setIsSearching(false);
    }
  }, [isOpen, allKnownArticles]);

  // Debounced search logic (400ms) con Server Action su Firestore
  useEffect(() => {
    if (!isOpen) return;

    const trimmed = searchQuery.trim();

    // Se meno di 2 caratteri: filtro rapido in memoria locale
    if (trimmed.length < 2) {
      if (!trimmed) {
        setDisplayedArticles(allKnownArticles.slice(0, 30));
      } else {
        const upper = trimmed.toUpperCase();
        const filtered = allKnownArticles
          .filter((art) => {
            const code = String(art.code || art.id).toUpperCase();
            const desc = String(art.description || '').toUpperCase();
            return code.includes(upper) || desc.includes(upper);
          })
          .slice(0, 30);
        setDisplayedArticles(filtered);
      }
      setIsSearching(false);
      return;
    }

    // Termine >= 2 caratteri: feedback visivo immediato di ricerca attiva
    setIsSearching(true);

    const timer = setTimeout(async () => {
      try {
        const serverResults = await searchArticlesAction(trimmed);
        setDisplayedArticles(serverResults);
        if (serverResults && serverResults.length > 0) {
          onArticlesDiscovered(serverResults);
        }
      } catch (err) {
        console.error('Errore durante la ricerca articoli su Firestore:', err);
      } finally {
        setIsSearching(false);
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [searchQuery, isOpen, allKnownArticles, onArticlesDiscovered]);

  const handleSelect = (art: Article) => {
    const code = String(art.code || art.id).trim().toUpperCase();
    onChange(code, art);
    onOpenChange(false);
  };

  return (
    <Popover open={isOpen} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <div className="relative flex items-center w-full">
          <Input
            value={value}
            onChange={(e) => onChange(e.target.value.toUpperCase())}
            placeholder="Seleziona o digita..."
            className="h-7 text-xs font-mono font-bold px-2 pr-7 uppercase py-0"
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="absolute right-0 top-0 h-7 w-7 p-0 text-muted-foreground hover:text-foreground"
            onClick={() => onOpenChange(!isOpen)}
          >
            <ChevronsUpDown className="h-3 w-3" />
          </Button>
        </div>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] p-2" align="start">
        <div className="relative flex items-center mb-1.5">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cerca codice o descrizione..."
            className="pl-8 pr-8 h-8 text-xs font-mono"
            autoFocus
          />
          {isSearching && (
            <Loader2 className="absolute right-2.5 top-2.5 h-3.5 w-3.5 animate-spin text-primary" />
          )}
        </div>

        {/* Indicatore di caricamento o debounce */}
        {isSearching && (
          <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-muted-foreground bg-muted/60 rounded mb-1.5 animate-pulse">
            <Loader2 className="h-3 w-3 animate-spin text-primary" />
            <span>Ricerca su database in corso...</span>
          </div>
        )}

        {!isSearching && searchQuery.trim().length === 1 && (
          <div className="px-2 py-0.5 text-[10px] text-muted-foreground italic mb-1">
            Digita almeno 2 caratteri per la ricerca sul database
          </div>
        )}

        <ScrollArea className="max-h-[220px]">
          {displayedArticles.length === 0 ? (
            <div className="p-4 text-center text-xs text-muted-foreground">
              {isSearching ? (
                <div className="flex items-center justify-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  <span>Ricerca in corso...</span>
                </div>
              ) : (
                <div>
                  <p className="font-medium text-foreground">Nessun articolo trovato</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Nessun riscontro per &quot;{searchQuery}&quot; nel database
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {displayedArticles.map((art) => {
                const code = String(art.code || art.id).trim().toUpperCase();
                const hasBOM = art.billOfMaterials && art.billOfMaterials.length > 0;
                const isSelected = value.toUpperCase() === code;
                return (
                  <div
                    key={art.id || code}
                    onClick={() => handleSelect(art)}
                    className={cn(
                      'flex items-center justify-between p-1.5 rounded cursor-pointer transition-colors text-xs',
                      isSelected ? 'bg-primary/10 border border-primary/20' : 'hover:bg-accent/60'
                    )}
                  >
                    <div className="flex flex-col min-w-0 pr-2">
                      <span className="font-mono font-bold text-foreground truncate">{code}</span>
                      {art.description && (
                        <span className="text-[10px] text-muted-foreground truncate max-w-[210px]">
                          {art.description}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {hasBOM ? (
                        <Badge
                          variant="outline"
                          className="text-[9px] px-1.5 py-0 text-emerald-600 border-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/20"
                        >
                          BOM OK
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="text-[9px] px-1.5 py-0 text-destructive border-destructive/30 bg-destructive/5"
                        >
                          No BOM
                        </Badge>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

export function ManualMultiAddModal({
  isOpen,
  onClose,
  articles = [],
  departments = [],
  onJobsCreated,
  defaultDepartment = 'CP',
}: ManualMultiAddModalProps) {
  const { toast } = useToast();
  const router = useRouter();

  const initialDept = defaultDepartment !== 'ALL' ? defaultDepartment : (departments[0]?.code || 'CP');
  // FASE 70: Inizializzazione a singola riga predefinita all'apertura del modale
  const [rows, setRows] = useState<ManualMultiRow[]>([
    createInitialRow(initialDept),
  ]);
  const [isSaving, setIsSaving] = useState(false);
  const [activeArticlePopoverRowId, setActiveArticlePopoverRowId] = useState<string | null>(null);

  // FASE 70: All'apertura del modale resetta sempre a una singola riga vuota
  useEffect(() => {
    if (isOpen) {
      setRows([createInitialRow(initialDept)]);
      setActiveArticlePopoverRowId(null);
    }
  }, [isOpen, initialDept]);

  // FASE 29: Cache articoli scoperti tramite ricerca server-side su Firestore
  const [discoveredArticles, setDiscoveredArticles] = useState<Map<string, Article>>(new Map());

  const handleArticlesDiscovered = useCallback((newArticles: Article[]) => {
    setDiscoveredArticles((prev) => {
      let changed = false;
      const next = new Map(prev);
      newArticles.forEach((art) => {
        const code = String(art.code || art.id).toUpperCase().trim();
        if (code && !next.has(code)) {
          next.set(code, art);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, []);

  // Mappa di ricerca rapida per codice articolo (prop iniziale + articoli scoperti da Firestore)
  const articlesMap = useMemo(() => {
    const map = new Map<string, Article>();
    articles.forEach((a) => {
      const code = String(a.code || a.id).toUpperCase().trim();
      if (code) map.set(code, a);
    });
    discoveredArticles.forEach((art, code) => {
      if (!map.has(code)) {
        map.set(code, art);
      }
    });
    return map;
  }, [articles, discoveredArticles]);

  // Lista combinata per i dropdown
  const allKnownArticles = useMemo(() => {
    return Array.from(articlesMap.values());
  }, [articlesMap]);

  // Lista codici reparti validi
  const validDepartments = useMemo(() => {
    return buildDepartmentOptions(departments).map((d) => d.value);
  }, [departments]);

  // Validazione Live per ogni singola riga
  const validationResults = useMemo(() => {
    const seenPFs = new Map<string, number>();

    // Conta duplicati di Ordine PF combinati per anno
    rows.forEach((r) => {
      const pf = r.ordinePF.trim().toUpperCase();
      if (pf) {
        const parsedD = parseRobustDate(r.dataConsegnaFinale);
        const year = parsedD && !isNaN(parsedD.getTime()) ? parsedD.getFullYear() : new Date().getFullYear();
        const key = `${pf}__${year}`;
        seenPFs.set(key, (seenPFs.get(key) || 0) + 1);
      }
    });

    return rows.map((r, index) => {
      // FASE 70: Verifica se la riga è completamente vuota/intonsa
      const isCompletelyEmpty = isManualMultiRowEmpty(r);

      // FASE 70: Le righe intonse non generano errori e non bloccano il form
      if (isCompletelyEmpty) {
        return {
          rowIndex: index,
          rowId: r.id,
          isCompletelyEmpty: true,
          isValid: false,
          errors: [],
          warnings: [],
        };
      }

      const errors: string[] = [];
      const warnings: string[] = [];

      const pf = r.ordinePF.trim();
      const parsedD = parseRobustDate(r.dataConsegnaFinale);
      const year = parsedD && !isNaN(parsedD.getTime()) ? parsedD.getFullYear() : new Date().getFullYear();
      const key = `${pf.toUpperCase()}__${year}`;
      if (!pf) {
        errors.push('Ordine PF obbligatorio');
      } else if ((seenPFs.get(key) || 0) > 1) {
        errors.push(`Ordine PF duplicato nella tabella per l'anno ${year}`);
      }

      if (!r.cliente.trim()) {
        errors.push('Cliente obbligatorio');
      }

      const qtaNum = Number(r.qta);
      if (isNaN(qtaNum) || qtaNum <= 0) {
        errors.push('Quantità maggiore di 0 obbligatoria');
      }

      const dateStr = r.dataConsegnaFinale.trim();
      if (!dateStr) {
        errors.push('Data Consegna obbligatoria');
      } else {
        const parsedD = parseRobustDate(dateStr);
        if (!parsedD || isNaN(parsedD.getTime())) {
          errors.push('Data non valida (richiesto GG/MM/AAAA o AAAA-MM-GG)');
        }
      }

      // === REGOLE DI VALIDAZIONE ARTICOLO (FASE 26) ===
      const artCode = r.articleCode.trim().toUpperCase();
      if (!artCode) {
        errors.push('Codice Articolo obbligatorio');
      } else {
        const art = articlesMap.get(artCode);
        if (!art) {
          // Bloccante: Articolo inesistente in anagrafica
          errors.push(`Articolo "${artCode}" non trovato in Anagrafica`);
        } else {
          // Bloccante: Distinta Base (BOM) assente o vuota
          if (!art.billOfMaterials || art.billOfMaterials.length === 0) {
            errors.push(`Articolo "${artCode}" privo di Distinta Base (BOM) configurata`);
          }

          // Tollerato (Warning): Ciclo o tempi assenti
          if (!art.workCycleId) {
            warnings.push('Nessun Ciclo di Lavorazione associato (Tollerato)');
          } else if (!art.expectedMinutesDefault || art.expectedMinutesDefault <= 0) {
            warnings.push('Tempi previsti standard assenti (Tollerato)');
          }
        }
      }

      const isValid = !isCompletelyEmpty && errors.length === 0;

      return {
        rowIndex: index,
        rowId: r.id,
        isCompletelyEmpty,
        isValid,
        errors,
        warnings,
      };
    });
  }, [rows, articlesMap]);

  // Conteggi e stato globale di validità
  const { totalRows, validRows, invalidRows, allValidToSubmit } = useMemo(() => {
    const activeResults = validationResults.filter((v) => !v.isCompletelyEmpty);
    const valid = activeResults.filter((v) => v.isValid);
    const invalid = activeResults.filter((v) => !v.isValid);
    const allValid = activeResults.length > 0 && invalid.length === 0;

    return {
      totalRows: rows.length,
      validRows: valid,
      invalidRows: invalid,
      allValidToSubmit: allValid,
    };
  }, [validationResults, rows.length]);

  const updateRow = (
    id: string,
    field: keyof ManualMultiRow,
    value: any,
    matchedArticleOverride?: Article
  ) => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.id !== id) return r;
        const updated = { ...r, [field]: value };

        // FASE 101: Se l'utente seleziona o digita un articolo con reparto predefinito, pre-selezionalo automaticamente
        // (lasciando comunque il campo liberamente modificabile dall'utente successivamente).
        if (field === 'articleCode' && typeof value === 'string') {
          const matchedArt = matchedArticleOverride || articlesMap.get(value.toUpperCase().trim());
          const artDept = getArticleDefaultDepartment(matchedArt, departments);
          if (artDept && validDepartments.includes(artDept)) {
            updated.department = artDept;
          }
        }

        return updated;
      })
    );
  };

  const handleAddRow = () => {
    setRows((prev) => [...prev, createInitialRow(initialDept)]);
  };

  const handleRemoveRow = (id: string) => {
    if (rows.length === 1) {
      setRows([createInitialRow(initialDept)]);
      return;
    }
    setRows((prev) => prev.filter((r) => r.id !== id));
  };

  const handleClearAll = () => {
    // FASE 70: Resetta sempre a una singola riga vuota
    setRows([createInitialRow(initialDept)]);
    setActiveArticlePopoverRowId(null);
  };

  const handleSave = async () => {
    if (!allValidToSubmit || isSaving) return;

    // FASE 70: Filter preventivo per scartare silenziosamente tutte le righe completamente vuote
    const nonEmptyRows = rows.filter((r) => !isManualMultiRowEmpty(r));
    if (nonEmptyRows.length === 0) return;

    // Filtra solo le righe valide
    const validRowIds = new Set(validRows.map((v) => v.rowId));
    const itemsToSave = nonEmptyRows
      .filter((r) => validRowIds.has(r.id))
      .map((r) => ({
        department: r.department,
        ordinePF: r.ordinePF.trim(),
        cliente: r.cliente.trim(),
        articleCode: r.articleCode.trim().toUpperCase(),
        qta: Number(r.qta),
        dataConsegnaFinale: r.dataConsegnaFinale.trim(),
      }));

    if (itemsToSave.length === 0) return;

    setIsSaving(true);
    try {
      const res = await saveManualMultiJobOrders(itemsToSave);
      if (res.success) {
        toast({
          title: 'Commesse Inserite con Successo',
          description: res.message,
        });

        if (onJobsCreated && res.jobs) {
          onJobsCreated(res.jobs);
        } else {
          router.refresh();
        }

        handleClearAll();
        onClose();
      } else {
        toast({
          variant: 'destructive',
          title: 'Errore Inserimento Commesse',
          description: res.message || 'Impossibile completare il salvataggio.',
        });
      }
    } catch (e: any) {
      console.error('Errore saveManualMultiJobOrders:', e);
      toast({
        variant: 'destructive',
        title: 'Errore Server',
        description: e?.message || 'Si è verificato un errore imprevisto durante il salvataggio.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !isSaving && onClose()}>
      <DialogContent className="max-w-6xl max-h-[92vh] flex flex-col p-6">
        <DialogHeader>
          <div className="flex items-center justify-between">
            <DialogTitle className="flex items-center gap-2.5 text-xl font-bold">
              <TableIcon className="h-6 w-6 text-primary" />
              <span>Inserimento Manuale Multiplo Commesse</span>
            </DialogTitle>
            <div className="flex items-center gap-2 mr-6">
              <Badge variant="outline" className="text-xs font-mono">
                Totale: {totalRows}
              </Badge>
              <Badge variant="outline" className="text-xs font-mono bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-300">
                Pronte: {validRows.length}
              </Badge>
              {invalidRows.length > 0 && (
                <Badge variant="outline" className="text-xs font-mono bg-destructive/10 text-destructive border-destructive/30">
                  Con Errori: {invalidRows.length}
                </Badge>
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            Compila la griglia come un foglio di calcolo. La validazione live verificherà l'esistenza in anagrafica e la distinta base (BOM).
          </p>
        </DialogHeader>

        {/* TABELLA FOGLIO DI CALCOLO DINAMICA */}
        <div className="flex-1 flex flex-col border rounded-lg overflow-hidden mt-2 bg-card">
          <ScrollArea className="h-[460px] w-full">
            <Table>
              <TableHeader className="bg-muted/80 sticky top-0 z-10 shadow-xs">
                <TableRow className="text-xs uppercase font-semibold">
                  <TableHead className="w-[38px] text-center px-1">#</TableHead>
                  <TableHead className="w-[85px] px-2">Reparto</TableHead>
                  <TableHead className="w-[160px] px-2">Ordine PF *</TableHead>
                  <TableHead className="w-[170px] px-2">Cliente *</TableHead>
                  <TableHead className="w-[240px] px-2">Articolo * (BOM Obbligatoria)</TableHead>
                  <TableHead className="w-[95px] text-right px-2">Q.tà *</TableHead>
                  <TableHead className="w-[135px] text-center px-2">Data Cons. *</TableHead>
                  <TableHead className="w-[160px] text-center px-2">Validazione</TableHead>
                  <TableHead className="w-[45px] text-center px-1">Azioni</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, index) => {
                  const val = validationResults[index];
                  const hasErrors = val && val.errors.length > 0;
                  const hasWarnings = val && val.warnings.length > 0;
                  const isValid = val && val.isValid;

                  return (
                    <TableRow
                      key={row.id}
                      className={`hover:bg-muted/30 transition-colors ${
                        hasErrors
                          ? 'bg-destructive/5 dark:bg-destructive/10'
                          : isValid
                          ? 'bg-emerald-500/5 dark:bg-emerald-500/10'
                          : ''
                      }`}
                    >
                      {/* Indice Riga */}
                      <TableCell className="text-center font-mono text-xs text-muted-foreground px-1 py-1.5">
                        {index + 1}
                      </TableCell>

                      {/* Reparto */}
                      <TableCell className="px-1.5 py-1">
                        <Select
                          value={row.department}
                          onValueChange={(val) => updateRow(row.id, 'department', val)}
                        >
                          <SelectTrigger className="h-7 text-xs font-bold font-mono px-2 py-0 w-full text-gray-900 dark:text-gray-100">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {validDepartments.map((dept) => (
                              <SelectItem key={dept} value={dept} className="text-xs font-bold font-mono">
                                {dept}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </TableCell>

                      {/* Ordine PF */}
                      <TableCell className="px-1.5 py-1">
                        <Input
                          value={row.ordinePF}
                          onChange={(e) => updateRow(row.id, 'ordinePF', e.target.value)}
                          placeholder="es. 123/PF.1-1"
                          className={cn(
                            "h-7 text-xs font-mono font-bold px-2 py-0 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500",
                            !val?.isCompletelyEmpty && val?.errors.some(err => err.includes('PF')) && "border-red-400 bg-red-50 text-gray-900 dark:bg-red-950/60 dark:text-red-100 dark:border-red-500 focus-visible:ring-red-500"
                          )}
                        />
                      </TableCell>

                      {/* Cliente */}
                      <TableCell className="px-1.5 py-1">
                        <Input
                          value={row.cliente}
                          onChange={(e) => updateRow(row.id, 'cliente', e.target.value)}
                          placeholder="es. CLIENTE ROSSI"
                          className={cn(
                            "h-7 text-xs px-2 py-0 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500",
                            !val?.isCompletelyEmpty && val?.errors.some(err => err.includes('Cliente')) && "border-red-400 bg-red-50 text-gray-900 dark:bg-red-950/60 dark:text-red-100 dark:border-red-500 focus-visible:ring-red-500"
                          )}
                        />
                      </TableCell>

                      {/* Articolo con Popover Debounced / Ricerca Server Firestore */}
                      <TableCell className="px-1.5 py-1">
                        <ArticleSearchPopoverCell
                          value={row.articleCode}
                          onChange={(val, selectedArt) => updateRow(row.id, 'articleCode', val, selectedArt)}
                          allKnownArticles={allKnownArticles}
                          onArticlesDiscovered={handleArticlesDiscovered}
                          isOpen={activeArticlePopoverRowId === row.id}
                          onOpenChange={(open) => setActiveArticlePopoverRowId(open ? row.id : null)}
                        />
                      </TableCell>

                      {/* Quantità */}
                      <TableCell className="px-1.5 py-1 text-right">
                        <Input
                          type="number"
                          min={1}
                          value={row.qta}
                          onChange={(e) => updateRow(row.id, 'qta', e.target.value)}
                          placeholder="100"
                          className={cn(
                            "h-7 text-xs font-mono font-bold text-right px-2 py-0 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500",
                            !val?.isCompletelyEmpty && val?.errors.some(err => err.includes('Quantità')) && "border-red-400 bg-red-50 text-gray-900 dark:bg-red-950/60 dark:text-red-100 dark:border-red-500 focus-visible:ring-red-500"
                          )}
                        />
                      </TableCell>

                      {/* Data Consegna con auto-formattazione DD/MM/YYYY */}
                      <TableCell className="px-1.5 py-1 text-center">
                        <Input
                          value={row.dataConsegnaFinale}
                          onChange={(e) => updateRow(row.id, 'dataConsegnaFinale', formatToDateInputMask(e.target.value))}
                          placeholder="GG/MM/AAAA"
                          maxLength={10}
                          className={cn(
                            "h-7 text-xs font-mono text-center px-1 py-0 text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500",
                            !val?.isCompletelyEmpty && val?.errors.some(err => err.toLowerCase().includes('data')) && "border-red-400 bg-red-50 text-gray-900 dark:bg-red-950/60 dark:text-red-100 dark:border-red-500 placeholder:text-gray-500 dark:placeholder:text-red-300/60 focus-visible:ring-red-500"
                          )}
                        />
                      </TableCell>

                      {/* Stato Validazione Live */}
                      <TableCell className="px-1.5 py-1 text-center">
                        <TooltipProvider>
                          {val?.isCompletelyEmpty ? (
                            <span className="text-[10px] text-muted-foreground/60 italic">Riga vuota</span>
                          ) : hasErrors ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <div className="inline-flex items-center gap-1 cursor-help">
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] py-0 px-1.5 bg-destructive/10 text-destructive border-destructive/30 max-w-[150px] truncate"
                                  >
                                    <AlertCircle className="h-3 w-3 mr-1 shrink-0" />
                                    <span className="truncate">{val.errors[0]}</span>
                                  </Badge>
                                </div>
                              </TooltipTrigger>
                              <TooltipContent side="top" className="bg-destructive text-destructive-foreground text-xs max-w-xs">
                                <ul className="list-disc pl-4 space-y-0.5">
                                  {val.errors.map((err, i) => (
                                    <li key={i}>{err}</li>
                                  ))}
                                </ul>
                              </TooltipContent>
                            </Tooltip>
                          ) : hasWarnings ? (
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <div className="inline-flex items-center gap-1 cursor-help">
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] py-0 px-1.5 bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-300"
                                  >
                                    <AlertTriangle className="h-3 w-3 mr-1 shrink-0" />
                                    <span>Pronta (Warning)</span>
                                  </Badge>
                                </div>
                              </TooltipTrigger>
                              <TooltipContent side="top" className="text-xs max-w-xs">
                                <p className="font-semibold mb-1">Avvisi non bloccanti:</p>
                                <ul className="list-disc pl-4 space-y-0.5">
                                  {val.warnings.map((w, i) => (
                                    <li key={i}>{w}</li>
                                  ))}
                                </ul>
                              </TooltipContent>
                            </Tooltip>
                          ) : isValid ? (
                            <Badge
                              variant="outline"
                              className="text-[10px] py-0 px-1.5 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-300"
                            >
                              <CheckCircle2 className="h-3 w-3 mr-1" />
                              Pronta
                            </Badge>
                          ) : null}
                        </TooltipProvider>
                      </TableCell>

                      {/* Azione Rimuovi Riga */}
                      <TableCell className="px-1 py-1 text-center">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                          onClick={() => handleRemoveRow(row.id)}
                          title="Rimuovi riga"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </ScrollArea>

          {/* BARRA INSERIMENTO NUOVA RIGA */}
          <div className="flex items-center justify-between p-2.5 bg-muted/40 border-t">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleAddRow}
              className="h-7 text-xs gap-1 border-dashed text-primary hover:bg-primary/5"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Aggiungi Riga</span>
            </Button>

            <span className="text-xs text-muted-foreground">
              Premi <strong>Aggiungi Riga</strong> per inserire ulteriori ordini contemporaneamente.
            </span>
          </div>
        </div>

        {/* FOOTER AZIONI */}
        <DialogFooter className="mt-4 pt-3 border-t flex items-center justify-between sm:justify-between w-full">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleClearAll}
              disabled={isSaving}
              className="text-xs text-muted-foreground hover:text-destructive"
            >
              Svuota tutto
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onClose}
              disabled={isSaving}
            >
              Annulla
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleSave}
              disabled={isSaving || !allValidToSubmit || validRows.length === 0}
              className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs gap-1.5 shadow-sm"
            >
              {isSaving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Salvataggio {validRows.length} commesse...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Conferma e Inserisci ({validRows.length})</span>
                </>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
