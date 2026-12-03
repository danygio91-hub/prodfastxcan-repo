'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  ScanBarcode,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { useCameraStream } from '@/hooks/use-camera-stream';
import {
  useHardwareQrScanner,
  useScannerMode,
} from '@/hooks/useHardwareQrScanner';
import { sanitizeHidScanFrame } from '@/lib/qr-scanner-utils';
import { cn } from '@/lib/utils';

export interface ScannerModeToggleProps {
  compact?: boolean;
  className?: string;
}

/**
 * Selettore discreto persistente per commutare tra modalità Fotocamera e Pistola 2D USB HID sul singolo tablet.
 */
export function ScannerModeToggle({
  compact = false,
  className,
}: ScannerModeToggleProps) {
  const { isGunMode, setMode } = useScannerMode();
  const { toast } = useToast();

  const handleToggle = () => {
    const next = isGunMode ? 'camera' : 'gun';
    setMode(next);
    toast({
      title: next === 'gun' ? 'Modalità Pistola USB Attiva' : 'Modalità Fotocamera Attiva',
      description:
        next === 'gun'
          ? 'La fotocamera resterà spenta: spara direttamente i codici con il lettore.'
          : 'La scansione aprirà la fotocamera del dispositivo (la pistola USB resta comunque attiva).',
      duration: 3000,
    });
  };

  return (
    <Button
      type="button"
      variant="outline"
      size={compact ? 'sm' : 'default'}
      onClick={handleToggle}
      className={cn(
        'gap-1.5 font-semibold transition-colors shrink-0',
        isGunMode
          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25'
          : 'border-border bg-background/80 text-muted-foreground hover:text-foreground',
        compact ? 'h-9 px-2.5 text-xs' : 'h-10 px-3 text-xs sm:text-sm',
        className
      )}
      title={
        isGunMode
          ? 'Pistola USB attiva su questo dispositivo — Clicca per passare a Fotocamera'
          : 'Fotocamera attiva su questo dispositivo — Clicca per passare a Pistola USB'
      }
      aria-label={isGunMode ? 'Passa a modalità Fotocamera' : 'Passa a modalità Pistola USB'}
      suppressHydrationWarning
    >
      {isGunMode ? (
        <ScanBarcode className="h-4 w-4 shrink-0" />
      ) : (
        <Camera className="h-4 w-4 shrink-0" />
      )}
      <span suppressHydrationWarning>{isGunMode ? 'Pistola USB' : compact ? 'Fotocamera' : 'Modalità Fotocamera'}</span>
    </Button>
  );
}

export interface DualModeScannerPanelProps {
  onScan: (rawValue: string) => void | Promise<void>;
  priority?: number;
  active?: boolean;
  formats?: string[];
  title?: string;
  description?: string;
  scanButtonLabel?: string;
  onCancel?: () => void;
  cancelLabel?: string;
  className?: string;
  aspectClassName?: string;
  darkSurface?: boolean;
}

/**
 * Pannello scanner unificato Dual-Mode:
 * - In modalità 'camera': identico al flusso esistente (useCameraStream + BarcodeDetector) con listener pistola attivo in background.
 * - In modalità 'gun': non avvia la fotocamera (niente popup permessi), mostra stato "Pistola pronta" + pulsante 1-clic per aprire la fotocamera.
 */
export function DualModeScannerPanel({
  onScan,
  priority = 15,
  active = true,
  formats = ['qr_code', 'code_128', 'ean_13', 'code_39'],
  title,
  description,
  scanButtonLabel = 'Scansiona Ora',
  onCancel,
  cancelLabel = 'Annulla',
  className,
  aspectClassName = 'aspect-video',
  darkSurface = false,
}: DualModeScannerPanelProps) {
  const { toast } = useToast();
  const { mode, setMode, isHydrated } = useScannerMode();
  const [cameraOverride, setCameraOverride] = useState(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const [flash, setFlash] = useState(false);
  const [lastScannedCode, setLastScannedCode] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    if (!active) {
      setCameraOverride(false);
      setIsCapturing(false);
      setFlash(false);
    }
  }, [active]);

  const showCamera = active && isHydrated && (mode === 'camera' || cameraOverride);
  const { hasPermission } = useCameraStream(showCamera, videoRef);

  const handleResolvedScan = useCallback(
    async (raw: string) => {
      const clean = sanitizeHidScanFrame(raw).trim();
      if (!clean) return;
      setLastScannedCode(clean);
      setFlash(true);
      setTimeout(() => setFlash(false), 450);
      await onScan(raw);
    },
    [onScan]
  );

  // Listener pistola USB HID attivo in entrambe le modalità (Fotocamera e Pistola)
  useHardwareQrScanner({
    enabled: active,
    priority,
    onScan: handleResolvedScan,
  });

  const triggerCameraScan = async () => {
    if (!videoRef.current || videoRef.current.paused || videoRef.current.readyState < 2) {
      toast({
        variant: 'destructive',
        title: 'Fotocamera non pronta',
        description: 'Attendere che il video sia attivo.',
      });
      return;
    }
    if (typeof window === 'undefined' || !('BarcodeDetector' in window)) {
      toast({
        variant: 'destructive',
        title: 'Funzionalità non supportata',
        description: 'Il browser non supporta la scansione da fotocamera. Puoi comunque usare la pistola USB.',
      });
      return;
    }

    setIsCapturing(true);
    try {
      const detector = new (window as any).BarcodeDetector({ formats });
      const codes = await detector.detect(videoRef.current);
      if (codes && codes.length > 0 && codes[0]?.rawValue) {
        await handleResolvedScan(codes[0].rawValue);
      } else {
        toast({
          variant: 'destructive',
          title: 'Nessun codice trovato',
          description: 'Inquadra meglio il QR / Barcode e riprova.',
        });
      }
    } catch {
      toast({
        variant: 'destructive',
        title: 'Errore di scansione',
        description: 'Impossibile processare il fotogramma.',
      });
    } finally {
      setIsCapturing(false);
    }
  };

  if (!showCamera) {
    return (
      <div className={cn('space-y-4', className)}>
        {title && (
          <div className="text-center space-y-1">
            <h3 className="text-lg font-bold tracking-tight">{title}</h3>
            {description && (
              <p className="text-xs text-muted-foreground">{description}</p>
            )}
          </div>
        )}

        <div
          className={cn(
            'relative rounded-2xl border-2 border-dashed p-6 sm:p-8 flex flex-col items-center justify-center text-center gap-4 transition-all overflow-hidden',
            flash
              ? 'border-emerald-400 bg-emerald-500/20'
              : darkSurface
                ? 'border-emerald-500/50 bg-emerald-950/30 text-white'
                : 'border-emerald-500/45 bg-emerald-500/5'
          )}
        >
          <div className="relative flex items-center justify-center w-16 h-16 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-500">
            <ScanBarcode className="h-8 w-8" />
            <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500" />
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-center gap-2">
              <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white text-[11px] font-bold uppercase tracking-wider">
                Pistola pronta
              </Badge>
            </div>
            <p className="text-base sm:text-lg font-bold tracking-tight">
              Spara il codice QR / Barcode
            </p>
            <p
              className={cn(
                'text-xs max-w-sm mx-auto',
                darkSurface ? 'text-slate-300' : 'text-muted-foreground'
              )}
            >
              Non serve toccare nessun campo: premi il grilletto della pistola wireless per leggere automaticamente.
            </p>
          </div>

          {lastScannedCode && (
            <div
              className={cn(
                'inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-semibold border',
                darkSurface
                  ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
              )}
            >
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate max-w-[240px]">Ultimo: {lastScannedCode}</span>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => setCameraOverride(true)}
            className="w-full h-11 font-semibold gap-2"
          >
            <Camera className="h-4 w-4" />
            Apri Fotocamera (1 clic)
          </Button>
          <button
            type="button"
            onClick={() => {
              setMode('camera');
              setCameraOverride(true);
            }}
            className="text-xs text-muted-foreground hover:text-foreground underline py-1 cursor-pointer"
          >
            Imposta Fotocamera come predefinita su questo dispositivo
          </button>
          {onCancel && (
            <Button
              type="button"
              variant="outline"
              onClick={onCancel}
              className={cn(
                'w-full h-11',
                darkSurface && 'border-slate-700 text-slate-200 hover:bg-slate-800'
              )}
            >
              {cancelLabel}
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={cn('space-y-4', className)}>
      {title && (
        <div className="text-center space-y-1">
          <h3 className="text-lg font-bold tracking-tight">{title}</h3>
          {description && (
            <p className="text-xs text-muted-foreground">{description}</p>
          )}
        </div>
      )}

      <div
        className={cn(
          'relative bg-black rounded-xl overflow-hidden border-2 border-slate-700/80 shadow-inner grid place-items-center',
          aspectClassName
        )}
      >
        <video
          ref={videoRef}
          className="w-full h-full object-cover"
          autoPlay
          muted
          playsInline
        />

        <div
          className={cn(
            'absolute inset-0 bg-emerald-500/35 transition-opacity duration-300 pointer-events-none',
            flash ? 'opacity-100' : 'opacity-0'
          )}
        />

        {hasPermission === false ? (
          <div className="absolute inset-0 bg-black/85 flex flex-col items-center justify-center text-center p-4 gap-2">
            <AlertTriangle className="h-10 w-10 text-destructive" />
            <p className="text-white font-semibold text-sm">Accesso fotocamera negato</p>
            <p className="text-xs text-slate-300 max-w-xs">
              Controlla i permessi del browser oppure passa alla modalità Pistola USB.
            </p>
          </div>
        ) : (
          <div className="absolute inset-0 grid place-items-center pointer-events-none">
            <div className="w-2/3 h-2/3 relative">
              <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-primary rounded-tl-lg" />
              <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-primary rounded-tr-lg" />
              <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-primary rounded-bl-lg" />
              <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-primary rounded-br-lg" />
              <div className="absolute w-full top-1/2 -translate-y-1/2 h-0.5 bg-red-500/80 shadow-[0_0_4px_1px_#ef4444]" />
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Button
          type="button"
          onClick={triggerCameraScan}
          disabled={isCapturing || hasPermission === false}
          className="w-full h-13 sm:h-14 text-base font-bold"
        >
          {isCapturing ? (
            <Loader2 className="h-5 w-5 animate-spin mr-2" />
          ) : (
            <Camera className="h-5 w-5 mr-2" />
          )}
          <span>{isCapturing ? 'Scansionando...' : scanButtonLabel}</span>
        </Button>

        <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-xs">
          <span className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 font-medium">
            <ScanBarcode className="h-3.5 w-3.5 shrink-0" />
            Pistola USB attiva in parallelo
          </span>
          <button
            type="button"
            onClick={() => {
              if (cameraOverride && mode === 'gun') {
                setCameraOverride(false);
              } else {
                setMode('gun');
                setCameraOverride(false);
              }
            }}
            className="font-bold text-emerald-700 dark:text-emerald-300 underline hover:opacity-80 cursor-pointer shrink-0"
          >
            Passa a modalità Pistola
          </button>
        </div>

        {onCancel && (
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            className={cn(
              'w-full h-11',
              darkSurface && 'border-slate-700 text-slate-200 hover:bg-slate-800'
            )}
          >
            <X className="h-4 w-4 mr-1.5" />
            {cancelLabel}
          </Button>
        )}
      </div>
    </div>
  );
}

