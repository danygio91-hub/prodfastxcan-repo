'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  FolderOpen,
  FolderCheck,
  RefreshCw,
  Unlink,
  Search,
  KeyRound,
  AlertTriangle,
  ExternalLink,
  Image as ImageIcon,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import {
  useLocalDrawingFolder,
  inspectLocalDrawingMatch,
  type LocalDrawingInspectResult,
  type LocalDrawingMatchKind,
} from '@/lib/local-drawing-store';

interface LocalDrawingFolderCardProps {
  compact?: boolean;
  className?: string;
}

const MATCH_KIND_LABELS: Record<LocalDrawingMatchKind, string> = {
  exact: 'Match esatto',
  windows_safe: 'Match Windows-safe',
  revision_fallback: 'Fallback revisione',
};

export function LocalDrawingFolderCard({
  compact = false,
  className,
}: LocalDrawingFolderCardProps) {
  const { toast } = useToast();
  const { state, isBusy, connect, reconnect, refresh, disconnect } = useLocalDrawingFolder();
  const [quickCode, setQuickCode] = useState('');
  const [isCheckingCode, setIsCheckingCode] = useState(false);
  const [inspectResult, setInspectResult] = useState<LocalDrawingInspectResult | null>(null);

  useEffect(() => {
    const clean = quickCode.trim();
    if (state.status !== 'connected' || !clean) {
      setInspectResult(null);
      return;
    }

    let cancelled = false;
    setIsCheckingCode(true);
    const timer = setTimeout(() => {
      void inspectLocalDrawingMatch(clean)
        .then((res) => {
          if (!cancelled) setInspectResult(res);
        })
        .finally(() => {
          if (!cancelled) setIsCheckingCode(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [quickCode, state.status, state.lastIndexedAt]);

  const handleConnect = async () => {
    try {
      const { state: next, cancelled } = await connect();
      if (cancelled) return;
      if (next.status === 'connected') {
        toast({
          title: 'Cartella Disegni Collegata',
          description: `"${next.folderName}" impostata come predefinita (${next.fileCount} immagini indicizzate).`,
        });
      }
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Errore Selezione Cartella',
        description: err?.message || 'Impossibile aprire il selettore cartelle.',
      });
    }
  };

  const handleReconnect = async () => {
    const next = await reconnect();
    if (next.status === 'connected') {
      toast({
        title: 'Cartella Riattivata',
        description: `"${next.folderName}" attiva (${next.fileCount} file disponibili).`,
      });
    } else if (next.status === 'needs_permission') {
      toast({
        variant: 'destructive',
        title: 'Permesso Non Concesso',
        description: 'Conferma la lettura della cartella nel prompt del browser per abilitare i disegni.',
      });
    }
  };

  const handleRefresh = async () => {
    const next = await refresh();
    if (next.status === 'connected') {
      toast({
        title: 'Elenco Aggiornato',
        description: `${next.fileCount} file immagine indicizzati in "${next.folderName}".`,
      });
    }
  };

  const handleDisconnect = async () => {
    await disconnect();
    setQuickCode('');
    setInspectResult(null);
    toast({
      title: 'Cartella Scollegata',
      description: 'La cartella predefinita locale è stata rimossa da questo PC.',
    });
  };

  const renderStatusBadge = () => {
    if (state.status === 'connected') {
      return (
        <Badge className="bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40 gap-1.5 font-semibold">
          <FolderCheck className="h-3.5 w-3.5" />
          Collegata · {state.fileCount} file
        </Badge>
      );
    }
    if (state.status === 'needs_permission') {
      return (
        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40 gap-1.5 font-semibold">
          <KeyRound className="h-3.5 w-3.5" />
          In attesa di conferma (1 clic)
        </Badge>
      );
    }
    if (state.status === 'unsupported') {
      return (
        <Badge variant="destructive" className="gap-1.5 font-semibold">
          <AlertTriangle className="h-3.5 w-3.5" />
          Browser non supportato
        </Badge>
      );
    }
    return (
      <Badge variant="secondary" className="gap-1.5 font-medium">
        <FolderOpen className="h-3.5 w-3.5" />
        Non configurata
      </Badge>
    );
  };

  if (compact) {
    return (
      <div
        className={cn(
          'p-4 border rounded-2xl bg-gray-50/80 shadow-sm space-y-3',
          className
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ImageIcon className="h-4 w-4 text-blue-600 shrink-0" />
            <div>
              <div className="text-xs font-bold text-gray-800 uppercase tracking-tight">
                Cartella Disegni Locale PC
              </div>
              <div className="text-[11px] text-gray-500">
                {state.folderName ? `Predefinita: ${state.folderName}` : 'Nessuna cartella predefinita selezionata'}
              </div>
            </div>
          </div>
          {renderStatusBadge()}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {state.status === 'needs_permission' && (
            <Button
              type="button"
              size="sm"
              disabled={isBusy}
              onClick={() => void handleReconnect()}
              className="h-8 text-xs bg-amber-600 hover:bg-amber-500 text-white gap-1.5"
            >
              {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
              Riattiva Ora
            </Button>
          )}
          {state.status !== 'unsupported' && (
            <Button
              type="button"
              size="sm"
              variant={state.status === 'disconnected' ? 'default' : 'outline'}
              disabled={isBusy}
              onClick={() => void handleConnect()}
              className="h-8 text-xs gap-1.5"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              {state.folderName ? 'Cambia Cartella' : 'Scegli Cartella'}
            </Button>
          )}
          {state.status === 'connected' && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isBusy}
              onClick={() => void handleRefresh()}
              className="h-8 text-xs gap-1.5"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isBusy && 'animate-spin')} />
              Aggiorna
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            asChild
            className="h-8 text-xs text-blue-600 hover:text-blue-700 ml-auto gap-1"
          >
            <Link href="/admin/settings/parameters?tab=drawings">
              <span>Verifica in Parametri</span>
              <ExternalLink className="h-3 w-3" />
            </Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Card className={className}>
      <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-lg">
            <ImageIcon className="h-5 w-5 text-primary" />
            Cartella Predefinita Disegni Tecnici (PC Locale)
          </CardTitle>
          <CardDescription>
            La scelta resta salvata come predefinita su questo PC nel browser: i disegni (PNG, JPEG, WEBP) vengono iniettati automaticamente in Anteprima, Stampa Istantanea e Scarica PDF dell&apos;ODL con precedenza su eventuali URL cloud.
          </CardDescription>
        </div>
        <div className="shrink-0">{renderStatusBadge()}</div>
      </CardHeader>

      <CardContent className="space-y-5">
        {/* Riepilogo cartella salvata */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-lg border bg-muted/20">
          <div className="space-y-1 min-w-0">
            <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Cartella Predefinita Memorizzata
            </div>
            <div className="text-sm font-mono font-bold text-foreground truncate">
              {state.folderName ? state.folderName : 'Nessuna cartella selezionata'}
            </div>
            <p className="text-xs text-muted-foreground">
              {state.status === 'connected' &&
                `${state.fileCount} immagini indicizzate (aggiornamento file istantaneo senza upload cloud).`}
              {state.status === 'needs_permission' &&
                'Il percorso predefinito è già memorizzato: clicca "Riattiva Ora" (1 solo clic) per riabilitare la lettura dopo il riavvio del browser.'}
              {state.status === 'disconnected' &&
                'Seleziona la cartella locale o di rete contenente i disegni nominati con il Codice Articolo.'}
              {state.status === 'unsupported' &&
                'Questo browser non espone la File System Access API: usa Google Chrome o Microsoft Edge desktop.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {state.status === 'needs_permission' && (
              <Button
                type="button"
                disabled={isBusy}
                onClick={() => void handleReconnect()}
                className="bg-amber-600 hover:bg-amber-500 text-white font-semibold gap-1.5"
              >
                {isBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <KeyRound className="h-4 w-4" />
                )}
                Riattiva Ora
              </Button>
            )}

            {state.status !== 'unsupported' && (
              <Button
                type="button"
                variant={state.status === 'disconnected' ? 'default' : 'outline'}
                disabled={isBusy}
                onClick={() => void handleConnect()}
                className="gap-1.5"
              >
                <FolderOpen className="h-4 w-4" />
                {state.folderName ? 'Cambia Cartella' : 'Scegli Cartella Predefinita'}
              </Button>
            )}

            {state.status === 'connected' && (
              <Button
                type="button"
                variant="outline"
                disabled={isBusy}
                onClick={() => void handleRefresh()}
                className="gap-1.5"
              >
                <RefreshCw className={cn('h-4 w-4', isBusy && 'animate-spin')} />
                Aggiorna Elenco File
              </Button>
            )}

            {(state.status === 'connected' || state.status === 'needs_permission') && (
              <Button
                type="button"
                variant="ghost"
                disabled={isBusy}
                onClick={() => void handleDisconnect()}
                className="text-destructive hover:text-destructive hover:bg-destructive/10 gap-1.5"
              >
                <Unlink className="h-4 w-4" />
                Scollega
              </Button>
            )}
          </div>
        </div>

        {/* Mini campo Verifica Rapida Codice */}
        {state.status === 'connected' && (
          <div className="p-4 rounded-lg border bg-card space-y-3">
            <div className="space-y-1">
              <Label htmlFor="local-drawing-quick-verify" className="text-sm font-semibold flex items-center gap-2">
                <Search className="h-4 w-4 text-primary" />
                Verifica Rapida Codice Articolo
              </Label>
              <p className="text-xs text-muted-foreground">
                Digita un codice articolo (es. <code className="bg-muted px-1 rounded">ZLH.A0803.1</code> o{' '}
                <code className="bg-muted px-1 rounded">003.E004</code>) per verificare quale file della cartella viene agganciato e visualizzarne l&apos;anteprima.
              </p>
            </div>

            <div className="relative max-w-md">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                id="local-drawing-quick-verify"
                value={quickCode}
                onChange={(e) => setQuickCode(e.target.value)}
                placeholder="Es. ZLH.A0803.1, 003.E004, 2X240.850.50RRT VIS T7..."
                className="pl-9 font-mono text-sm"
              />
            </div>

            {quickCode.trim() && (
              <div className="pt-1">
                {isCheckingCode ? (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Ricerca file nella cartella...
                  </div>
                ) : inspectResult?.matchedFileName ? (
                  <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-3 rounded-md border border-emerald-500/30 bg-emerald-500/5">
                    {inspectResult.dataUrl && (
                      <div className="w-40 h-24 rounded border bg-white p-1 flex items-center justify-center shrink-0 overflow-hidden">
                        <img
                          src={inspectResult.dataUrl}
                          alt={inspectResult.matchedFileName}
                          className="w-full h-full object-contain"
                        />
                      </div>
                    )}
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                        <span className="font-mono text-sm font-bold text-foreground break-all">
                          {inspectResult.matchedFileName}
                        </span>
                        {inspectResult.matchKind && (
                          <Badge variant="outline" className="text-[11px] border-emerald-500/40 text-emerald-600 dark:text-emerald-300">
                            {MATCH_KIND_LABELS[inspectResult.matchKind]}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Questo disegno verrà inserito automaticamente nel box tecnico dell&apos;ODL per l&apos;articolo{' '}
                        <span className="font-mono font-semibold text-foreground">{quickCode.trim()}</span>.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-2 p-2.5 rounded-md border border-amber-500/30 bg-amber-500/5">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    Nessun file PNG/JPEG/WEBP trovato in &quot;{state.folderName}&quot; per il codice{' '}
                    <span className="font-mono font-semibold">{quickCode.trim()}</span>. Verrà usato l&apos;eventuale disegno cloud dell&apos;articolo.
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function LocalDrawingToolbarIndicator({ className }: { className?: string }) {
  const { toast } = useToast();
  const { state, isBusy, connect, reconnect, refresh } = useLocalDrawingFolder();

  if (state.status === 'unsupported') {
    return null;
  }

  if (state.status === 'connected') {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isBusy}
            className={cn(
              'h-8 text-xs gap-1.5 px-2.5 border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-semibold',
              className
            )}
            title={`Cartella disegni locale collegata: ${state.folderName} (${state.fileCount} file)`}
          >
            <FolderCheck className="h-3.5 w-3.5 shrink-0" />
            <span className="max-w-[160px] truncate">
              Disegni: {state.folderName} ({state.fileCount})
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel className="text-xs">
            Cartella PC: <span className="font-mono">{state.folderName}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="cursor-pointer gap-2 text-xs"
            onClick={() => {
              void refresh().then((next) => {
                if (next.status === 'connected') {
                  toast({
                    title: 'Elenco Disegni Aggiornato',
                    description: `${next.fileCount} file indicizzati in "${next.folderName}".`,
                  });
                }
              });
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Aggiorna elenco file
          </DropdownMenuItem>
          <DropdownMenuItem
            className="cursor-pointer gap-2 text-xs"
            onClick={() => void connect()}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Cambia cartella predefinita...
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild className="cursor-pointer gap-2 text-xs">
            <Link href="/admin/settings/parameters?tab=drawings">
              <ExternalLink className="h-3.5 w-3.5" />
              Parametri Globali → Disegni ODL
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  if (state.status === 'needs_permission') {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={isBusy}
        onClick={() => {
          void reconnect().then((next) => {
            if (next.status === 'connected') {
              toast({
                title: 'Disegni Locali Riattivati',
                description: `"${next.folderName}" attiva (${next.fileCount} file pronti per gli ODL).`,
              });
            }
          });
        }}
        className={cn(
          'h-8 text-xs gap-1.5 px-2.5 border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 font-semibold',
          className
        )}
        title={`Clicca per riattivare in 1 clic la cartella disegni "${state.folderName}"`}
      >
        {isBusy ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
        ) : (
          <KeyRound className="h-3.5 w-3.5 shrink-0" />
        )}
        <span className="max-w-[180px] truncate">
          Riattiva Disegni ({state.folderName})
        </span>
      </Button>
    );
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={isBusy}
      onClick={() => {
        void connect().then(({ state: next, cancelled }) => {
          if (!cancelled && next.status === 'connected') {
            toast({
              title: 'Cartella Disegni Collegata',
              description: `"${next.folderName}" predefinita (${next.fileCount} file indicizzati).`,
            });
          }
        });
      }}
      className={cn(
        'h-8 text-xs gap-1.5 px-2.5 border-border text-muted-foreground hover:text-foreground',
        className
      )}
      title="Collega una cartella predefinita su questo PC per caricare i disegni tecnici negli ODL (configurabile anche in Parametri Globali)"
    >
      <FolderOpen className="h-3.5 w-3.5 shrink-0" />
      <span>Configura Disegni PC</span>
    </Button>
  );
}

