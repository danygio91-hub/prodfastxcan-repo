
"use client";

import React from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { LogOut, RefreshCw, LayoutDashboard, ListChecks, Briefcase, BarChart3, Settings, Building2, Boxes, ShieldAlert, Timer, Combine, ClipboardList, Warehouse, Package, Upload, Truck, CalendarDays, Bell, Activity, ArrowRightLeft, ShieldCheck, Calculator, FileSpreadsheet } from 'lucide-react';
import { useAuth } from '@/components/auth/AuthProvider';
import { useActiveJob } from '@/contexts/ActiveJobProvider';
import { useToast } from '@/hooks/use-toast';
import { getReorderAlerts } from '@/app/admin/raw-material-management/actions';
import { getOpenNcCount } from '@/app/admin/non-conformity-reports/actions';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { ScannerModeToggle } from '@/components/scanner/DualModeScannerPanel';
import { cn } from '@/lib/utils';

const adminNavItems = [
  { href: '/admin/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/admin/programmazione', label: 'Programmazione Commesse', icon: FileSpreadsheet },
  { href: '/admin/mrp-simulation', label: 'Simulatore MRP', icon: Calculator },
  // { href: '/admin/data-management', label: 'Gestione Dati Commesse', icon: ListChecks }, // FASE 62: Deprecato - Sostituito da Programmazione Commesse
  { href: '/admin/raw-material-management', label: 'Materie Prime', icon: Boxes },
  { href: '/admin/reorder-alerts', label: 'Alert Riordino', icon: Bell },
  { href: '/admin/purchase-orders', label: 'Ordini Fornitore', icon: Truck },
  { href: '/admin/material-import', label: 'Carico/Scarico da File', icon: Upload },
  { href: '/admin/batch-management', label: 'Gestione Lotti', icon: Package },
  { href: '/admin/article-management', label: 'Anagrafica Articoli', icon: ClipboardList },
  // Feature Hiding: Moduli avanzati di pianificazione temporaneamente nascosti dalla UI
  // { href: '/admin/attendance-calendar', label: 'Calendario Presenze', icon: CalendarDays },
  // { href: '/admin/resource-planning', label: 'Pianificazione Risorse', icon: Activity },
  { href: '/admin/work-group-management', label: 'Gruppi Commesse', icon: Combine },
  { href: '/admin/inventory-ledger', label: 'Registro Inventario (Nuovo)', icon: ListChecks },
  { href: '/admin/reports', label: 'Report', icon: BarChart3 },
  { href: '/admin/production-time-analysis', label: 'Analisi Tempi', icon: Timer },
  { href: '/admin/non-conformity-reports', label: 'Non Conformità', icon: ShieldAlert },
  { href: '/admin/data-healing', label: 'Audit Corruzione', icon: ShieldCheck },
  { href: '/admin/settings', label: 'Configurazione Azienda', icon: Building2 },
  { href: '/admin/app-settings', label: 'Gestione App', icon: Settings },
];

const supervisorNavItems = [
  { href: '/supervisor/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  // Feature Hiding: Moduli avanzati di pianificazione temporaneamente nascosti dalla UI
  // { href: '/admin/resource-planning', label: 'Pianificazione Risorse', icon: Activity },
  // { href: '/admin/attendance-calendar', label: 'Calendario Presenze', icon: CalendarDays },
  { href: '/admin/programmazione', label: 'Programmazione Commesse', icon: FileSpreadsheet },
  // { href: '/admin/data-management', label: 'Gestione ODL', icon: ListChecks }, // FASE 62: Deprecato
];

const REORDER_ALERTS_CLIENT_CACHE_KEY = 'pfx_header_reorder_alerts_v1';
const REORDER_ALERTS_CLIENT_TTL_MS = 5 * 60 * 1000;

interface ReorderAlertsClientCacheEntry {
  hasAlerts: boolean;
  count: number;
  expiresAt: number;
}

let memoryReorderAlertsCache: ReorderAlertsClientCacheEntry | null = null;
let inFlightReorderAlertsPromise: Promise<ReorderAlertsClientCacheEntry> | null = null;

function readReorderAlertsClientCache(): ReorderAlertsClientCacheEntry | null {
  const now = Date.now();
  if (memoryReorderAlertsCache && now < memoryReorderAlertsCache.expiresAt) {
    return memoryReorderAlertsCache;
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.sessionStorage.getItem(REORDER_ALERTS_CLIENT_CACHE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ReorderAlertsClientCacheEntry;
        if (
          parsed &&
          typeof parsed.hasAlerts === 'boolean' &&
          typeof parsed.expiresAt === 'number' &&
          now < parsed.expiresAt
        ) {
          memoryReorderAlertsCache = parsed;
          return parsed;
        }
        window.sessionStorage.removeItem(REORDER_ALERTS_CLIENT_CACHE_KEY);
      }
    } catch {
      // sessionStorage non disponibile o corrotto: fallback silenzioso
    }
  }
  return null;
}

function writeReorderAlertsClientCache(count: number): ReorderAlertsClientCacheEntry {
  const entry: ReorderAlertsClientCacheEntry = {
    hasAlerts: count > 0,
    count,
    expiresAt: Date.now() + REORDER_ALERTS_CLIENT_TTL_MS,
  };
  memoryReorderAlertsCache = entry;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(REORDER_ALERTS_CLIENT_CACHE_KEY, JSON.stringify(entry));
    } catch {
      // Ignora errori di quota/storage privato
    }
  }
  return entry;
}

function clearReorderAlertsClientCache(): void {
  memoryReorderAlertsCache = null;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(REORDER_ALERTS_CLIENT_CACHE_KEY);
    } catch {
      // Ignora errori storage
    }
  }
}

export default function Header() {
  const { operator, user, logout } = useAuth();
  const { activeJob } = useActiveJob();
  const pathname = usePathname();
  const router = useRouter();
  const { toast } = useToast();
  const [isGlobalRefreshing, setIsGlobalRefreshing] = React.useState(false);

  const handleRefresh = () => {
    setIsGlobalRefreshing(true);
    // FASE 91: Su /admin/programmazione evita router.refresh() RSC concorrente con app:refresh
    if (!pathname.startsWith('/admin/programmazione')) {
      router.refresh();
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('app:refresh'));
    }
    toast({
      title: "Aggiornamento in corso...",
      description: "Sincronizzazione dati in tempo reale della pagina corrente."
    });
    setTimeout(() => {
      setIsGlobalRefreshing(false);
    }, 800);
  };

  const handleExitJobScreen = () => {
    if (!activeJob) return;
    toast({ title: "Sei uscito dalla schermata della commessa", description: "La fase attiva rimane in corso in background." });
  };

  const getInitials = (name: string | null) => {
    if (!name) return 'OP';
    const names = name.split(' ');
    const firstInitial = names[0]?.[0] || '';
    const lastInitial = names.length > 1 ? names[names.length - 1][0] : (names[0]?.[1] || '');
    return `${firstInitial}${lastInitial}`.toUpperCase();
  };

  const operatorName = operator ? operator.nome : null;
  const isAdmin = operator?.role === 'admin';
  const isSupervisor = operator?.role === 'supervisor';
  const isManagement = isAdmin || isSupervisor;
  const [hasAlerts, setHasAlerts] = React.useState(false);
  const [openNcCount, setOpenNcCount] = React.useState(0);

  const isAdminPage = pathname.startsWith('/admin') || pathname.startsWith('/supervisor');
  const isReorderAlertsPage = pathname.startsWith('/admin/reorder-alerts');

  React.useEffect(() => {
    if (!isAdminPage || !isAdmin || !user?.uid) {
      setHasAlerts(false);
      return;
    }

    let active = true;

    const loadHeaderAlerts = (forceFresh: boolean) => {
      if (!forceFresh) {
        const cached = readReorderAlertsClientCache();
        if (cached) {
          setHasAlerts(cached.hasAlerts);
          return;
        }
      } else {
        clearReorderAlertsClientCache();
      }

      const pending =
        !forceFresh && inFlightReorderAlertsPromise
          ? inFlightReorderAlertsPromise
          : (() => {
              const p = getReorderAlerts({ bypassCache: forceFresh })
                .then((alerts: any[]) => writeReorderAlertsClientCache(Array.isArray(alerts) ? alerts.length : 0))
                .finally(() => {
                  if (inFlightReorderAlertsPromise === p) {
                    inFlightReorderAlertsPromise = null;
                  }
                });
              inFlightReorderAlertsPromise = p;
              return p;
            })();

      pending
        .then((entry) => {
          if (active) setHasAlerts(entry.hasAlerts);
        })
        .catch((err: any) => console.error("Error fetching alerts for header:", err));
    };

    if (isReorderAlertsPage) {
      const cached = readReorderAlertsClientCache();
      if (cached) {
        setHasAlerts(cached.hasAlerts);
      }
    } else {
      loadHeaderAlerts(false);
    }

    const handleExplicitRefresh = (ev: Event) => {
      const detail = (ev as CustomEvent<{ silentBackground?: boolean }>)?.detail;
      if (detail?.silentBackground) return;
      loadHeaderAlerts(true);
    };

    const handleReorderAlertsUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ count?: number }>)?.detail;
      if (typeof detail?.count === 'number') {
        const entry = writeReorderAlertsClientCache(detail.count);
        if (active) setHasAlerts(entry.hasAlerts);
      } else {
        loadHeaderAlerts(true);
      }
    };

    window.addEventListener('app:refresh', handleExplicitRefresh);
    window.addEventListener('reorder-alerts:updated', handleReorderAlertsUpdated);
    return () => {
      active = false;
      window.removeEventListener('app:refresh', handleExplicitRefresh);
      window.removeEventListener('reorder-alerts:updated', handleReorderAlertsUpdated);
    };
  }, [isAdminPage, isAdmin, user?.uid, isReorderAlertsPage]);

  React.useEffect(() => {
    if (!isAdminPage || !isAdmin || !user?.uid) {
      setOpenNcCount(0);
      return;
    }
    let active = true;
    const fetchNcCount = () => {
      getOpenNcCount(user.uid)
        .then((res) => {
          if (active) setOpenNcCount(res.total || 0);
        })
        .catch(() => {
          // silenzioso
        });
    };
    fetchNcCount();
    const handleRefreshEvent = () => fetchNcCount();
    window.addEventListener('nc:updated', handleRefreshEvent);
    window.addEventListener('app:refresh', handleRefreshEvent);
    return () => {
      active = false;
      window.removeEventListener('nc:updated', handleRefreshEvent);
      window.removeEventListener('app:refresh', handleRefreshEvent);
    };
  }, [isAdminPage, isAdmin, user?.uid, pathname]);

  const avatarName = operator ? operator.nome : 'Operatore';
  const displayInitials = getInitials(avatarName);

  const showExitButton = pathname === '/scan-job' && activeJob;

  const homeLink = isAdmin
    ? '/admin/dashboard'
    : (isSupervisor ? '/supervisor/dashboard' : '/dashboard');

  return (
    <header className="bg-card border-b border-border shadow-sm sticky top-0 z-40">
      <div className="w-full max-w-full px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Link href={homeLink} className="flex items-center text-xl font-bold font-headline text-primary">
            <Image src="/logo.png" alt="PFXcan Logo" width={50} height={33} unoptimized={true} />
          </Link>
        </div>

        {isAdminPage && (
          <div className="flex-1 hidden md:flex items-center justify-center">
            <TooltipProvider delayDuration={0}>
              <div className="flex items-center justify-center p-2 gap-2 flex-wrap">
                {(isAdmin ? adminNavItems : supervisorNavItems).map((item) => {
                  const isActive = pathname.startsWith(item.href) ||
                    (item.href === '/admin/article-management' && pathname.startsWith('/admin/anagrafica-articoli'));
                  const showDot = item.icon === Bell && hasAlerts;
                  const showNcBadge = item.icon === ShieldAlert && openNcCount > 0;
                  return (
                    <Tooltip key={item.href}>
                      <TooltipTrigger asChild>
                        <Link href={item.href} passHref>
                          <Button
                            variant={isActive ? 'default' : 'ghost'}
                            size="icon"
                            className={cn(
                              "h-10 w-10 relative",
                              !isActive && "text-muted-foreground hover:bg-muted/50"
                            )}
                            aria-label={item.label}
                          >
                            <item.icon className="h-5 w-5" />
                            {showDot && (
                              <span className="absolute top-2 right-2 flex h-2.5 w-2.5">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-destructive opacity-75"></span>
                                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-destructive"></span>
                              </span>
                            )}
                            {showNcBadge && (
                              <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-destructive text-destructive-foreground text-[10px] font-bold leading-none flex items-center justify-center shadow-sm">
                                {openNcCount > 99 ? '99+' : openNcCount}
                              </span>
                            )}
                          </Button>
                        </Link>
                      </TooltipTrigger>
                      <TooltipContent>
                        <p>{showNcBadge ? `${item.label} (${openNcCount} aperte)` : item.label}</p>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
            </TooltipProvider>
          </div>
        )}

        <div className="flex items-center space-x-2">
          {!isAdminPage && <ScannerModeToggle compact />}
          <TooltipProvider delayDuration={0}>
            {showExitButton && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button asChild size="icon" className="h-10 w-10 bg-orange-600 hover:bg-orange-700 text-white" onClick={handleExitJobScreen} aria-label="Esci dalla commessa">
                    <Link href="/dashboard">
                      <LogOut className="h-5 w-5" />
                    </Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>Esci dalla schermata della commessa</p>
                </TooltipContent>
              </Tooltip>
            )}

            {/* Integrated Text+Icon View Switcher - ONLY FOR SUPERVISORS */}
            {isSupervisor && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    asChild
                    variant="default"
                    className={cn(
                      "h-10 px-4 font-black uppercase text-[11px] gap-2 hidden md:flex min-w-[140px]",
                      isAdminPage
                        ? "bg-slate-800 hover:bg-slate-900 text-white"
                        : "bg-blue-600 hover:bg-blue-700 text-white"
                    )}
                  >
                    <Link href={isAdminPage ? '/dashboard' : (isAdmin ? '/admin/dashboard' : '/supervisor/dashboard')}>
                      {isAdminPage ? (
                        <>
                          <ArrowRightLeft className="h-4 w-4" />
                          <span>Vista Officina</span>
                        </>
                      ) : (
                        <>
                          <LayoutDashboard className="h-4 w-4" />
                          <span>Vista Gestione</span>
                        </>
                      )}
                    </Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{isAdminPage ? 'Passa alla visualizzazione operativa' : 'Torna al pannello di controllo gestionale'}</p>
                </TooltipContent>
              </Tooltip>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={handleRefresh}
                  disabled={isGlobalRefreshing}
                  aria-label="Aggiorna pagina"
                  className="text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw className={cn("h-5 w-5 transition-transform", isGlobalRefreshing && "animate-spin text-primary")} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Aggiorna dati pagina (Soft Reload)</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="relative h-10 w-10 rounded-full">
                <Avatar className="h-10 w-10">
                  <AvatarImage src={`https://placehold.co/100x100.png?text=${displayInitials}`} alt={avatarName} data-ai-hint="avatar persona" />
                  <AvatarFallback>{displayInitials}</AvatarFallback>
                </Avatar>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-56" align="end" forceMount>
              <DropdownMenuLabel className="font-normal">
                <div className="flex flex-col space-y-1">
                  <p className="text-sm font-medium leading-none">Accesso come</p>
                  <p className="text-xs leading-none text-muted-foreground">
                    {operatorName || "Operatore"}
                  </p>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {isSupervisor && !isAdminPage && (
                <DropdownMenuItem asChild className="cursor-pointer md:hidden">
                  <Link href={isAdmin ? '/admin/dashboard' : '/supervisor/dashboard'} className="flex items-center w-full">
                    <LayoutDashboard className="mr-2 h-4 w-4" />
                    <span>Vista Gestionale</span>
                  </Link>
                </DropdownMenuItem>
              )}
              {isSupervisor && isAdminPage && (
                <DropdownMenuItem asChild className="cursor-pointer">
                  <Link href="/dashboard" className="flex items-center w-full">
                    <ArrowRightLeft className="mr-2 h-4 w-4" />
                    <span>Vista Operatore</span>
                  </Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={logout} className="cursor-pointer">
                <LogOut className="mr-2 h-4 w-4" />
                <span>Esci</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  );
}
