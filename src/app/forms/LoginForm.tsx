
"use client";

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Image from 'next/image';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';

import { login } from '@/lib/auth';
import { useAuth } from '@/components/auth/AuthProvider';
import { useHardwareQrScanner, useScannerMode } from '@/hooks/useHardwareQrScanner';
import { parseOperatorLoginQr } from '@/lib/qr-scanner-utils';
import { DualModeScannerPanel, ScannerModeToggle } from '@/components/scanner/DualModeScannerPanel';

import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { QrCode, Lock, LogIn, User, Loader2, KeyRound, Clock, ScanLine, Download, PackagePlus, ScanBarcode } from 'lucide-react';


// Add type for the install prompt event
interface BeforeInstallPromptEvent extends Event {
    readonly platforms: Array<string>;
    readonly userChoice: Promise<{
        outcome: 'accepted' | 'dismissed';
        platform: string;
    }>;
    prompt(): Promise<void>;
}


const manualLoginSchema = z.object({
  username: z.string().min(1, { message: "Il nome utente è obbligatorio." }),
  password: z.string().min(1, { message: "La password è obbligatoria." }),
});

type LoginStep = 'initial' | 'camera' | 'logging_in' | 'manual_login';

const LAST_LOGIN_TARGET_KEY = 'prodfast_last_login_target';

export default function LoginForm() {
    const [step, setStep] = useState<LoginStep>('initial');

    const { toast } = useToast();
    const { user, operator, loading: authLoading } = useAuth();
    const { isGunMode } = useScannerMode();

    const manualForm = useForm<z.infer<typeof manualLoginSchema>>({
        resolver: zodResolver(manualLoginSchema),
        defaultValues: { username: "", password: "" },
    });

    const performLogin = useCallback(async (username: string, password_used: string) => {
        setStep('logging_in');
        try {
            await login(username, password_used);
            // On success, the AuthProvider's onAuthStateChanged listener will handle the redirect.
        } catch (error) {
            localStorage.removeItem('login_redirect_path');
            const errorMessage = error instanceof Error ? error.message : "Credenziali non valide o utente non trovato.";
            toast({
                title: "Accesso Fallito",
                description: errorMessage,
                variant: "destructive",
            });
            setStep('manual_login');
        }
    }, [toast]);

    const handleQrBadgeScan = useCallback(
      (raw: string, applySavedTargetIfInitial: boolean = false) => {
        const parsed = parseOperatorLoginQr(raw);
        if (!parsed.ok) {
          toast({
            variant: 'destructive',
            title: parsed.isLayoutAnomaly ? 'Layout Tastiera Pistola Non Valido' : 'Dati QR non Validi',
            description: parsed.error,
          });
          return;
        }

        if (applySavedTargetIfInitial && typeof window !== 'undefined') {
          const savedTarget = localStorage.getItem(LAST_LOGIN_TARGET_KEY);
          if (savedTarget) {
            localStorage.setItem('login_redirect_path', savedTarget);
          } else {
            localStorage.removeItem('login_redirect_path');
          }
        }

        void performLogin(parsed.username, parsed.password);
      },
      [performLogin, toast]
    );

    // FASE 117-BIS: Ascolto "spara subito" sul badge direttamente dalla schermata iniziale
    useHardwareQrScanner({
      enabled: step === 'initial',
      priority: 5,
      onScan: (raw) => handleQrBadgeScan(raw, true),
    });
    
    const handleQrLoginClick = (targetPath: string | null) => {
      if (targetPath) {
        localStorage.setItem('login_redirect_path', targetPath);
        localStorage.setItem(LAST_LOGIN_TARGET_KEY, targetPath);
      } else {
        localStorage.removeItem('login_redirect_path');
        localStorage.removeItem(LAST_LOGIN_TARGET_KEY);
      }
      setStep('camera');
    };


    const onManualSubmit = (values: z.infer<typeof manualLoginSchema>) => {
        localStorage.removeItem('login_redirect_path');
        performLogin(values.username, values.password);
    };

    const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

    useEffect(() => {
        const handleBeforeInstallPrompt = (e: Event) => {
            e.preventDefault();
            setInstallPrompt(e as BeforeInstallPromptEvent);
        };

        window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
        return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    }, []);

    const handleInstallClick = async () => {
        if (!installPrompt) return;
        await installPrompt.prompt();
        const { outcome } = await installPrompt.userChoice;
        if (outcome === 'accepted') {
            setInstallPrompt(null);
        }
    };

    const renderStep = () => {
        switch (step) {
            case 'initial':
                return (
                    <>
                        <CardHeader className="items-center text-center relative space-y-2">
                            <div className="w-full flex justify-end">
                              <ScannerModeToggle compact />
                            </div>
                            <Image src="/logo.png" alt="PFXcan Logo" width={150} height={100} unoptimized={true} priority={true} />
                            <CardTitle className="text-2xl font-headline">Benvenuto in PFXcan</CardTitle>
                            <CardDescription className="text-muted-foreground">Seleziona una modalità di accesso o spara il badge.</CardDescription>
                        </CardHeader>
                        <CardContent className="flex flex-col gap-4">
                            <div className={cn(
                              "flex items-center justify-center gap-2 px-3 py-2 rounded-lg border text-xs font-semibold",
                              isGunMode
                                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                                : "bg-muted/40 border-border text-muted-foreground"
                            )}>
                              <ScanBarcode className="h-4 w-4 shrink-0" />
                              <span>
                                {isGunMode
                                  ? 'Pistola pronta — Spara il tuo badge per entrare'
                                  : 'Pistola USB attiva — Spara il badge oppure usa i pulsanti'}
                              </span>
                            </div>
                            <Button onClick={() => handleQrLoginClick(null)} size="lg" className="h-14 text-lg">
                               <QrCode className="mr-3 h-6 w-6" />
                                Accesso Standard (QR)
                            </Button>

                             <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <Button variant="secondary" className="h-20 flex-col gap-1 text-secondary-foreground opacity-50 cursor-not-allowed" disabled>
                                    <Clock className="h-6 w-6" />
                                    Timbratura
                                </Button>
                                <Button onClick={() => handleQrLoginClick('/scan-job')} className="h-20 flex-col gap-1 bg-green-600 text-white hover:bg-green-700">
                                    <ScanLine className="h-6 w-6" />
                                    Produzione
                                </Button>
                                 <Button onClick={() => handleQrLoginClick('/material-loading')} className="h-20 flex-col gap-1 bg-amber-500 text-white hover:bg-amber-600">
                                    <PackagePlus className="h-6 w-6" />
                                    Carico Merce
                                </Button>
                            </div>
                            
                            <div className="relative flex py-2 items-center">
                                <div className="flex-grow border-t border-muted-foreground/20"></div>
                                <span className="flex-shrink mx-4 text-xs text-muted-foreground">OPPURE</span>
                                <div className="flex-grow border-t border-muted-foreground/20"></div>
                            </div>

                            <Button onClick={() => setStep('manual_login')} variant="outline">
                                <KeyRound className="mr-2 h-4 w-4" />
                                Accedi con Password
                            </Button>

                            {installPrompt && (
                                <Button 
                                    onClick={handleInstallClick} 
                                    variant="default" 
                                    className="mt-2 bg-blue-600 hover:bg-blue-700 text-white animate-pulse"
                                >
                                    <Download className="mr-2 h-4 w-4" />
                                    Installa l'App sul dispositivo
                                </Button>
                            )}
                        </CardContent>
                    </>
                );
            case 'camera':
                return (
                    <div>
                         <CardHeader className="space-y-2">
                            <div className="flex justify-end">
                              <ScannerModeToggle compact />
                            </div>
                            <CardTitle className="text-center font-headline">Scansione Badge QR</CardTitle>
                            <CardDescription className="text-center">Inquadra il QR code oppure spara direttamente il badge.</CardDescription>
                        </CardHeader>
                        <CardContent>
                          <DualModeScannerPanel
                            priority={15}
                            active={step === 'camera'}
                            formats={['qr_code']}
                            aspectClassName="aspect-square"
                            scanButtonLabel="Scansiona"
                            onScan={(raw) => handleQrBadgeScan(raw, false)}
                            onCancel={() => setStep('initial')}
                          />
                        </CardContent>
                    </div>
                );
            case 'manual_login':
                 return (
                     <div>
                        <Form {...manualForm}>
                            <form onSubmit={manualForm.handleSubmit(onManualSubmit)}>
                                 <CardHeader className="items-center text-center">
                                    <Image src="/logo.png" alt="PFXcan Logo" width={120} height={80} unoptimized={true} />
                                    <CardTitle>Accesso Manuale</CardTitle>
                                    <CardDescription className="text-muted-foreground">Inserisci le tue credenziali.</CardDescription>
                                 </CardHeader>
                                <CardContent className="space-y-6">
                                    <FormField control={manualForm.control} name="username" render={({ field }) => ( <FormItem> <FormLabel className="flex items-center"><User className="mr-2 h-5 w-5" />Nome Utente</FormLabel> <FormControl><Input placeholder="Es. Daniel" {...field} /></FormControl> <FormMessage /> </FormItem> )} />
                                    <FormField control={manualForm.control} name="password" render={({ field }) => ( <FormItem> <FormLabel className="flex items-center"><Lock className="mr-2 h-5 w-5" />Password</FormLabel> <FormControl><Input type="password" placeholder="••••••••" {...field} /></FormControl> <FormMessage /> </FormItem> )} />
                                </CardContent>
                                <CardFooter className="flex-col gap-4">
                                    <Button type="submit" className="w-full" disabled={authLoading}>
                                        {authLoading ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <LogIn className="mr-2 h-5 w-5" />}
                                        {authLoading ? "Verifica..." : "Accedi"}
                                    </Button>
                                    <Button variant="link" size="sm" onClick={() => setStep('initial')}>Torna all'accesso rapido</Button>
                                </CardFooter>
                            </form>
                        </Form>
                     </div>
                 );
            case 'logging_in':
                return (
                     <div className="flex flex-col items-center justify-center p-12 gap-4 aspect-video">
                        <Loader2 className="h-16 w-16 animate-spin text-primary" />
                        <p className="text-xl font-semibold">Accesso in corso...</p>
                    </div>
                );
        }
    };

    return (
        <>
            <Card className="w-full max-w-md shadow-xl border-border/50 bg-card overflow-hidden">
                {renderStep()}
            </Card>
        </>
    );
}
