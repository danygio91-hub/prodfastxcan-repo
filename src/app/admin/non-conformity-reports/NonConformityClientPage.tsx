"use client";

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { format, addDays } from 'date-fns';
import { it } from 'date-fns/locale';
import { useRouter } from 'next/navigation';

import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  ShieldAlert,
  Loader2,
  Warehouse,
  AlertCircle,
  PackageCheck,
  Undo2,
  Trash2,
  ShieldCheck,
  ShieldX,
  CheckCircle2,
  Plus,
  Search,
  Factory,
  FileCheck2,
  ClipboardList,
  ExternalLink,
} from 'lucide-react';
import {
  approveNonConformity,
  closeNcCase,
  confirmReturn,
  createNcCase,
  createProductionJobFromNc,
  deleteIncomingNonConformityReports,
  deleteNcCases,
  deleteProductionProblemReports,
  getNcCases,
  getNcCreationCatalog,
  resolveNcWithoutProduction,
  resolveProductionProblemReport,
  type NcCreationCatalogData,
} from './actions';
import {
  NC_ADMIN_RESOLUTION_OPTIONS,
  NC_ORIGIN_LABELS,
  NC_SHIPPING_REASON_OPTIONS,
  NC_STATUS_LABELS,
  getNcAdminResolutionLabel,
  getNcShippingReasonLabel,
  type NcAdminResolutionReason,
  type NcOrigin,
  type NcShippingReason,
} from '@/lib/nc-utils';
import { getProblemTypesForScope } from '@/lib/settings-types';
import type { NonConformityCase, NonConformityReport, ProductionProblemReport } from '@/types';

interface NonConformityClientPageProps {
  initialIncomingReports: NonConformityReport[];
  initialProductionReports: ProductionProblemReport[];
}

type JobModalTarget =
  | { kind: 'ncCase'; ncCase: NonConformityCase }
  | { kind: 'productionProblem'; report: ProductionProblemReport };

function getDefaultDeliveryDateIso(): string {
  return format(addDays(new Date(), 7), 'yyyy-MM-dd');
}

function formatSafeDate(val?: Date | string): string {
  if (!val) return '—';
  const d = new Date(val);
  if (isNaN(d.getTime())) return '—';
  return format(d, 'dd/MM/yyyy HH:mm', { locale: it });
}

function isShippedOrCompletedStatus(status?: string): boolean {
  if (!status) return false;
  const s = status.trim().toLowerCase();
  return ['spedita', 'spedito', 'shipped', 'completata', 'completed', 'chiuso', 'closed'].includes(s);
}

export default function NonConformityClientPage({
  initialIncomingReports,
  initialProductionReports,
}: NonConformityClientPageProps) {
  const [ncCases, setNcCases] = useState<NonConformityCase[]>([]);
  const [isLoadingCases, setIsLoadingCases] = useState(true);
  const [incomingReports, setIncomingReports] = useState<NonConformityReport[]>(initialIncomingReports);
  const [productionReports, setProductionReports] = useState<ProductionProblemReport[]>(initialProductionReports);

  const [isPending, setIsPending] = useState(false);
  const [activeTab, setActiveTab] = useState<string>('cases');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);

  const [selectedCaseRows, setSelectedCaseRows] = useState<string[]>([]);
  const [selectedIncomingRows, setSelectedIncomingRows] = useState<string[]>([]);
  const [selectedProductionRows, setSelectedProductionRows] = useState<string[]>([]);

  // Catalogo per modali (+ Aggiungi NC e Crea Commessa NC)
  const [catalog, setCatalog] = useState<NcCreationCatalogData | null>(null);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState(false);

  // Modale "+ Aggiungi NC"
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addOrigin, setAddOrigin] = useState<NcOrigin>('client');
  const [addOriginalJobId, setAddOriginalJobId] = useState<string>('__none__');
  const [addJobSearch, setAddJobSearch] = useState('');
  const [addCustomerName, setAddCustomerName] = useState('');
  const [addArticleSearch, setAddArticleSearch] = useState('');
  const [addArticleId, setAddArticleId] = useState<string>('__free__');
  const [addArticleCodeFree, setAddArticleCodeFree] = useState('');
  const [addQuantity, setAddQuantity] = useState('');
  const [addReason, setAddReason] = useState('');
  const [addNotes, setAddNotes] = useState('');
  const [addWithJobMode, setAddWithJobMode] = useState(false);
  const [addDeliveryDate, setAddDeliveryDate] = useState(getDefaultDeliveryDateIso());
  const [addShippingReason, setAddShippingReason] = useState<NcShippingReason>('RESO_GARANZIA');
  const [addDepartment, setAddDepartment] = useState<string>('__auto__');

  // Modale "Crea Commessa NC" (da ncCase oppure da productionProblemReport)
  const [jobModalTarget, setJobModalTarget] = useState<JobModalTarget | null>(null);
  const [jobArticleSearch, setJobArticleSearch] = useState('');
  const [jobArticleId, setJobArticleId] = useState('');
  const [jobCustomerName, setJobCustomerName] = useState('');
  const [jobQuantity, setJobQuantity] = useState('1');
  const [jobDeliveryDate, setJobDeliveryDate] = useState(getDefaultDeliveryDateIso());
  const [jobShippingReason, setJobShippingReason] = useState<NcShippingReason>('RESO_GARANZIA');
  const [jobDepartment, setJobDepartment] = useState<string>('__auto__');
  const [jobNotes, setJobNotes] = useState('');

  // Modale "Risolvi senza Produzione" (amministrativa)
  const [adminResolveTarget, setAdminResolveTarget] = useState<NonConformityCase | null>(null);
  const [adminReason, setAdminReason] = useState<NcAdminResolutionReason>('NOTA_CREDITO');
  const [adminResolveNotes, setAdminResolveNotes] = useState('');

  // Modale "Chiudi NC" (da in_production)
  const [closeNcTarget, setCloseNcTarget] = useState<NonConformityCase | null>(null);
  const [closeNcNotes, setCloseNcNotes] = useState('');

  // Modale "Risolvi & Sblocca Segnalazione Officina"
  const [resolvingReport, setResolvingReport] = useState<ProductionProblemReport | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState('');

  const { user } = useAuth();
  const { toast } = useToast();
  const router = useRouter();

  const notifyHeaderBadge = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('nc:updated'));
    }
  };

  const fetchNcCasesList = useCallback(async () => {
    if (!user?.uid) return;
    setIsLoadingCases(true);
    try {
      const list = await getNcCases(user.uid);
      setNcCases(list);
    } catch (error) {
      console.error('Errore caricamento ncCases:', error);
    } finally {
      setIsLoadingCases(false);
    }
  }, [user?.uid]);

  const ensureCatalogLoaded = useCallback(async (): Promise<NcCreationCatalogData | null> => {
    if (catalog) return catalog;
    if (!user?.uid) return null;
    setIsLoadingCatalog(true);
    try {
      const data = await getNcCreationCatalog(user.uid);
      setCatalog(data);
      return data;
    } catch (error) {
      toast({
        title: 'Errore caricamento catalogo',
        description: 'Impossibile caricare articoli e parametri per la creazione NC.',
        variant: 'destructive',
      });
      return null;
    } finally {
      setIsLoadingCatalog(false);
    }
  }, [catalog, toast, user?.uid]);

  const refreshAll = useCallback(async () => {
    router.refresh();
    await fetchNcCasesList();
    notifyHeaderBadge();
  }, [fetchNcCasesList, router]);

  useEffect(() => {
    setIncomingReports(initialIncomingReports);
    setProductionReports(initialProductionReports);
  }, [initialIncomingReports, initialProductionReports]);

  useEffect(() => {
    fetchNcCasesList();
  }, [fetchNcCasesList]);

  useEffect(() => {
    const onGlobalRefresh = () => {
      fetchNcCasesList();
    };
    window.addEventListener('app:refresh', onGlobalRefresh);
    return () => window.removeEventListener('app:refresh', onGlobalRefresh);
  }, [fetchNcCasesList]);

  // --- Contatori & Filtri ---
  const openCasesCount = useMemo(
    () => ncCases.filter((c) => c.status !== 'resolved').length,
    [ncCases]
  );
  const openIncomingCount = useMemo(
    () => incomingReports.filter((r) => r.status === 'pending').length,
    [incomingReports]
  );
  const openProductionCount = useMemo(
    () => productionReports.filter((r) => r.status === 'open').length,
    [productionReports]
  );

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const filteredCases = useMemo(() => {
    return ncCases.filter((c) => {
      if (onlyOpen && c.status === 'resolved') return false;
      if (!normalizedSearch) return true;
      const hay = [
        c.ncCode,
        c.customerName,
        c.articleCode,
        c.reason,
        c.notes,
        c.originalOrderPF,
        c.linkedOrderPF,
        c.shippingReason,
        getNcShippingReasonLabel(c.shippingReason),
        getNcAdminResolutionLabel(c.adminResolutionReason),
        NC_ORIGIN_LABELS[c.origin],
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(normalizedSearch);
    });
  }, [ncCases, onlyOpen, normalizedSearch]);

  const filteredIncoming = useMemo(() => {
    return incomingReports.filter((r) => {
      if (onlyOpen && r.status !== 'pending') return false;
      if (!normalizedSearch) return true;
      const hay = [
        r.materialCode,
        r.lotto,
        r.reason,
        r.notes,
        r.operatorName,
        r.purchaseOrderNumber,
        r.supplierName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(normalizedSearch);
    });
  }, [incomingReports, onlyOpen, normalizedSearch]);

  const filteredProduction = useMemo(() => {
    return productionReports.filter((r) => {
      if (onlyOpen && r.status !== 'open') return false;
      if (!normalizedSearch) return true;
      const hay = [
        r.jobOrderPF,
        r.phaseName,
        r.problemType,
        r.notes,
        r.resolutionNotes,
        r.operatorName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(normalizedSearch);
    });
  }, [productionReports, onlyOpen, normalizedSearch]);

  // --- Opzioni dinamiche modale "+ Aggiungi NC" ---
  const addModalReasons = useMemo(() => {
    const scope = addOrigin === 'client' ? 'client' : 'production';
    return getProblemTypesForScope(catalog?.globalSettings, scope);
  }, [addOrigin, catalog?.globalSettings]);

  const filteredCatalogArticlesForAdd = useMemo(() => {
    const list = catalog?.articles || [];
    const q = addArticleSearch.trim().toLowerCase();
    if (!q) return list.slice(0, 80);
    return list
      .filter(
        (a) =>
          a.code.toLowerCase().includes(q) ||
          (a.description || '').toLowerCase().includes(q)
      )
      .slice(0, 80);
  }, [catalog?.articles, addArticleSearch]);

  const filteredCatalogJobsForAdd = useMemo(() => {
    const list = catalog?.recentJobs || [];
    const q = addJobSearch.trim().toLowerCase();
    if (!q) return list.slice(0, 60);
    return list
      .filter(
        (j) =>
          j.ordinePF.toLowerCase().includes(q) ||
          j.cliente.toLowerCase().includes(q) ||
          j.details.toLowerCase().includes(q)
      )
      .slice(0, 60);
  }, [catalog?.recentJobs, addJobSearch]);

  const filteredCatalogArticlesForJobModal = useMemo(() => {
    const list = catalog?.articles || [];
    const q = jobArticleSearch.trim().toLowerCase();
    if (!q) return list.slice(0, 80);
    return list
      .filter(
        (a) =>
          a.code.toLowerCase().includes(q) ||
          (a.description || '').toLowerCase().includes(q)
      )
      .slice(0, 80);
  }, [catalog?.articles, jobArticleSearch]);

  // --- Apertura modali ---
  const handleOpenAddModal = async () => {
    setAddOrigin('client');
    setAddOriginalJobId('__none__');
    setAddJobSearch('');
    setAddCustomerName('');
    setAddArticleSearch('');
    setAddArticleId('__free__');
    setAddArticleCodeFree('');
    setAddQuantity('');
    setAddReason('');
    setAddNotes('');
    setAddWithJobMode(false);
    setAddDeliveryDate(getDefaultDeliveryDateIso());
    setAddShippingReason('RESO_GARANZIA');
    setAddDepartment('__auto__');
    setIsAddModalOpen(true);
    await ensureCatalogLoaded();
  };

  const handleSelectOriginalJobInAddModal = (jobIdValue: string) => {
    setAddOriginalJobId(jobIdValue);
    if (jobIdValue === '__none__') return;
    const job = catalog?.recentJobs.find((j) => j.id === jobIdValue);
    if (!job) return;
    if (job.cliente) setAddCustomerName(job.cliente);
    if (job.qta > 0) setAddQuantity(String(job.qta));
    if (job.details) {
      const matchedArt = catalog?.articles.find(
        (a) => a.code.toUpperCase() === job.details.trim().toUpperCase()
      );
      if (matchedArt) {
        setAddArticleId(matchedArt.id);
        setAddArticleCodeFree(matchedArt.code);
      } else {
        setAddArticleId('__free__');
        setAddArticleCodeFree(job.details);
      }
    }
  };

  const handleOpenCreateJobModal = async (target: JobModalTarget) => {
    const loadedCatalog = await ensureCatalogLoaded();
    const articles = loadedCatalog?.articles || [];
    const recentJobs = loadedCatalog?.recentJobs || [];

    if (target.kind === 'ncCase') {
      const nc = target.ncCase;
      const matchedArt =
        articles.find((a) => a.id === nc.articleId) ||
        articles.find((a) => nc.articleCode && a.code.toUpperCase() === nc.articleCode.toUpperCase());

      setJobArticleId(matchedArt?.id || '');
      setJobArticleSearch(matchedArt?.code || nc.articleCode || '');
      setJobCustomerName(nc.customerName || '');
      setJobQuantity(nc.quantity && nc.quantity > 0 ? String(nc.quantity) : '1');
      setJobDeliveryDate(getDefaultDeliveryDateIso());
      setJobShippingReason(
        (nc.shippingReason as NcShippingReason) ||
          (nc.origin === 'client' ? 'RESO_GARANZIA' : 'REINTEGRO_NC')
      );
      setJobDepartment('__auto__');
      setJobNotes(nc.notes || '');
    } else {
      const rep = target.report;
      const matchedJob = recentJobs.find(
        (j) =>
          (rep.jobId && j.id === rep.jobId) ||
          (rep.jobOrderPF && j.ordinePF.toUpperCase() === rep.jobOrderPF.trim().toUpperCase())
      );
      const matchedArt = matchedJob?.details
        ? articles.find((a) => a.code.toUpperCase() === matchedJob.details.trim().toUpperCase())
        : undefined;

      setJobArticleId(matchedArt?.id || '');
      setJobArticleSearch(matchedArt?.code || matchedJob?.details || '');
      setJobCustomerName(matchedJob?.cliente || '');
      setJobQuantity(matchedJob && matchedJob.qta > 0 ? String(matchedJob.qta) : '1');
      setJobDeliveryDate(getDefaultDeliveryDateIso());
      setJobShippingReason('REINTEGRO_NC');
      setJobDepartment('__auto__');
      setJobNotes(rep.notes || `Origine segnalazione officina: ${rep.problemType}`);
    }

    setJobModalTarget(target);
  };

  // --- Handlers Azioni NC Cases ---
  const handleSubmitAddNc = async (createJobImmediately: boolean) => {
    if (!user?.uid) {
      toast({ title: 'Accesso richiesto', description: 'Sessione amministratore non trovata.', variant: 'destructive' });
      return;
    }

    if (createJobImmediately && !addWithJobMode) {
      setAddWithJobMode(true);
      toast({
        title: 'Completa i dati di programmazione',
        description: 'Verifica articolo da catalogo, quantità, data consegna e causale spedizione, poi conferma.',
      });
      return;
    }

    const selectedArticle =
      addArticleId !== '__free__'
        ? catalog?.articles.find((a) => a.id === addArticleId)
        : undefined;
    const effectiveArticleCode = selectedArticle?.code || addArticleCodeFree.trim().toUpperCase();
    const numericQty = Number(addQuantity);

    if (createJobImmediately) {
      if (!selectedArticle) {
        toast({
          title: 'Articolo da catalogo richiesto',
          description: 'Per creare subito la Commessa NC seleziona un articolo presente in anagrafica.',
          variant: 'destructive',
        });
        return;
      }
      if (!Number.isFinite(numericQty) || numericQty <= 0) {
        toast({
          title: 'Quantità non valida',
          description: 'Inserisci una quantità maggiore di zero per creare la Commessa NC.',
          variant: 'destructive',
        });
        return;
      }
      if (!addDeliveryDate) {
        toast({
          title: 'Data consegna mancante',
          description: 'Seleziona la data di consegna prevista per la Commessa NC.',
          variant: 'destructive',
        });
        return;
      }
    }

    const selectedOrigJob =
      addOriginalJobId !== '__none__'
        ? catalog?.recentJobs.find((j) => j.id === addOriginalJobId)
        : undefined;

    setIsPending(true);
    try {
      const createRes = await createNcCase(user.uid, {
        origin: addOrigin,
        customerName: addCustomerName.trim() || undefined,
        articleId: selectedArticle?.id,
        articleCode: effectiveArticleCode || undefined,
        quantity: Number.isFinite(numericQty) && numericQty > 0 ? numericQty : undefined,
        reason: addReason.trim() || undefined,
        notes: addNotes.trim() || undefined,
        originalJobId: selectedOrigJob?.id,
        originalOrderPF: selectedOrigJob?.ordinePF,
        shippingReason: createJobImmediately ? addShippingReason : undefined,
      });

      if (!createRes.success || !createRes.ncCase) {
        toast({ title: 'Errore', description: createRes.message, variant: 'destructive' });
        return;
      }

      if (createJobImmediately && selectedArticle) {
        const jobRes = await createProductionJobFromNc(user.uid, {
          ncId: createRes.ncCase.id,
          articleId: selectedArticle.id,
          customerName: addCustomerName.trim() || 'N/D',
          quantity: numericQty,
          dataConsegnaFinale: addDeliveryDate,
          department: addDepartment !== '__auto__' ? addDepartment : undefined,
          ncShippingReason: addShippingReason,
          notes: addNotes.trim() || undefined,
        });

        if (jobRes.success) {
          toast({
            title: 'NC e Commessa Create',
            description: `${createRes.ncCase.ncCode} registrata e inserita in Programmazione Commesse.`,
          });
          setIsAddModalOpen(false);
          setActiveTab('cases');
          await refreshAll();
        } else {
          toast({
            title: 'NC salvata, errore commessa',
            description: `${createRes.ncCase.ncCode} creata come Aperta, ma: ${jobRes.message}`,
            variant: 'destructive',
          });
          setIsAddModalOpen(false);
          await refreshAll();
        }
      } else {
        toast({
          title: 'NC Registrata',
          description: createRes.message,
        });
        setIsAddModalOpen(false);
        setActiveTab('cases');
        await refreshAll();
      }
    } finally {
      setIsPending(false);
    }
  };

  const handleConfirmCreateJobFromModal = async () => {
    if (!jobModalTarget || !user?.uid) return;
    const qty = Number(jobQuantity);
    if (!jobArticleId) {
      toast({ title: 'Articolo obbligatorio', description: 'Seleziona un articolo dal catalogo.', variant: 'destructive' });
      return;
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      toast({ title: 'Quantità non valida', description: 'Inserisci una quantità > 0.', variant: 'destructive' });
      return;
    }
    if (!jobDeliveryDate) {
      toast({ title: 'Data mancante', description: 'Seleziona la data di consegna.', variant: 'destructive' });
      return;
    }

    setIsPending(true);
    try {
      const res = await createProductionJobFromNc(user.uid, {
        ...(jobModalTarget.kind === 'ncCase'
          ? { ncId: jobModalTarget.ncCase.id }
          : { productionProblemId: jobModalTarget.report.id }),
        articleId: jobArticleId,
        customerName: jobCustomerName.trim() || 'N/D',
        quantity: qty,
        dataConsegnaFinale: jobDeliveryDate,
        department: jobDepartment !== '__auto__' ? jobDepartment : undefined,
        ncShippingReason: jobShippingReason,
        notes: jobNotes.trim() || undefined,
      });

      toast({
        title: res.success ? 'Commessa NC Creata' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });

      if (res.success) {
        setJobModalTarget(null);
        setActiveTab('cases');
        await refreshAll();
      }
    } finally {
      setIsPending(false);
    }
  };

  const handleConfirmAdminResolve = async () => {
    if (!adminResolveTarget || !user?.uid) return;
    setIsPending(true);
    try {
      const res = await resolveNcWithoutProduction(user.uid, adminResolveTarget.id, {
        adminResolutionReason: adminReason,
        resolutionNotes: adminResolveNotes,
      });
      toast({
        title: res.success ? 'NC Chiusa' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) {
        setAdminResolveTarget(null);
        setAdminResolveNotes('');
        await refreshAll();
      }
    } finally {
      setIsPending(false);
    }
  };

  const handleConfirmCloseNc = async () => {
    if (!closeNcTarget || !user?.uid) return;
    setIsPending(true);
    try {
      const res = await closeNcCase(user.uid, closeNcTarget.id, closeNcNotes);
      toast({
        title: res.success ? 'NC Risolta' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) {
        setCloseNcTarget(null);
        setCloseNcNotes('');
        await refreshAll();
      }
    } finally {
      setIsPending(false);
    }
  };

  const handleDeleteCasesSelected = async () => {
    if (!user?.uid) return;
    setIsPending(true);
    try {
      const res = await deleteNcCases(user.uid, selectedCaseRows);
      toast({
        title: res.success ? 'Operazione Completata' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) {
        setSelectedCaseRows([]);
        await refreshAll();
      }
    } finally {
      setIsPending(false);
    }
  };

  // --- Handlers NC in Ingresso & Officina ---
  const handleApprove = async (reportId: string) => {
    if (!user?.uid) {
      toast({ title: 'Accesso richiesto', description: 'Sessione amministratore non trovata.', variant: 'destructive' });
      return;
    }
    setIsPending(true);
    const result = await approveNonConformity(reportId, user.uid);
    toast({
      title: result.success ? 'Operazione Completata' : 'Errore',
      description: result.message,
      variant: result.success ? 'default' : 'destructive',
    });
    if (result.success) {
      await refreshAll();
    }
    setIsPending(false);
  };

  const handleConfirmReturn = async (reportId: string) => {
    if (!user?.uid) {
      toast({ title: 'Accesso richiesto', description: 'Sessione amministratore non trovata.', variant: 'destructive' });
      return;
    }
    setIsPending(true);
    const result = await confirmReturn(reportId, user.uid);
    toast({
      title: result.success ? 'Operazione Completata' : 'Errore',
      description: result.message,
      variant: result.success ? 'default' : 'destructive',
    });
    if (result.success) {
      await refreshAll();
    }
    setIsPending(false);
  };

  const handleDeleteIncomingSelected = async () => {
    if (!user?.uid) {
      toast({ title: 'Accesso richiesto', description: 'Sessione amministratore non trovata.', variant: 'destructive' });
      return;
    }
    setIsPending(true);
    const result = await deleteIncomingNonConformityReports(selectedIncomingRows, user.uid);
    toast({
      title: result.success ? 'Operazione Completata' : 'Errore',
      description: result.message,
      variant: result.success ? 'default' : 'destructive',
    });
    if (result.success) {
      setSelectedIncomingRows([]);
      await refreshAll();
    }
    setIsPending(false);
  };

  const handleDeleteProductionSelected = async () => {
    if (!user?.uid) {
      toast({ title: 'Accesso richiesto', description: 'Sessione amministratore non trovata.', variant: 'destructive' });
      return;
    }
    setIsPending(true);
    const result = await deleteProductionProblemReports(selectedProductionRows, user.uid);
    toast({
      title: result.success ? 'Operazione Completata' : 'Errore',
      description: result.message,
      variant: result.success ? 'default' : 'destructive',
    });
    if (result.success) {
      setSelectedProductionRows([]);
      await refreshAll();
    }
    setIsPending(false);
  };

  const handleResolveProductionReport = async () => {
    if (!resolvingReport) return;
    if (!user?.uid) {
      toast({ title: 'Accesso richiesto', description: 'Sessione amministratore non trovata.', variant: 'destructive' });
      return;
    }
    setIsPending(true);
    const result = await resolveProductionProblemReport(
      resolvingReport.id,
      user.uid,
      resolutionNotes
    );
    toast({
      title: result.success ? 'Segnalazione Risolta' : 'Errore',
      description: result.message,
      variant: result.success ? 'default' : 'destructive',
    });
    if (result.success) {
      setResolvingReport(null);
      setResolutionNotes('');
      await refreshAll();
    }
    setIsPending(false);
  };

  // --- Selezione Righe ---
  const handleSelectAllCases = (checked: boolean | 'indeterminate') => {
    setSelectedCaseRows(checked === true ? filteredCases.map((c) => c.id) : []);
  };
  const handleSelectCaseRow = (id: string) => {
    setSelectedCaseRows((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSelectAllIncoming = (checked: boolean | 'indeterminate') => {
    setSelectedIncomingRows(checked === true ? filteredIncoming.map((r) => r.id) : []);
  };
  const handleSelectIncomingRow = (id: string) => {
    setSelectedIncomingRows((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSelectAllProduction = (checked: boolean | 'indeterminate') => {
    setSelectedProductionRows(checked === true ? filteredProduction.map((r) => r.id) : []);
  };
  const handleSelectProductionRow = (id: string) => {
    setSelectedProductionRows((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // --- Render Tab 1: Registro NC & Clienti ---
  const renderNcCasesTab = () => (
    <Card>
      <CardHeader>
        <div className="flex justify-between items-center flex-wrap gap-2">
          <div>
            <CardTitle>Registro NC &amp; Ritorni Cliente</CardTitle>
            <CardDescription>
              Numerazione progressiva annuale (es. NC-001/26). Risolvi amministrativamente o genera direttamente la Commessa NC in Programmazione.
            </CardDescription>
          </div>
          {selectedCaseRows.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" size="sm" disabled={isPending}>
                  <Trash2 className="mr-2 h-4 w-4" />
                  Elimina Selezionate ({selectedCaseRows.length})
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Eliminare {selectedCaseRows.length} schede NC?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Questa operazione rimuove le schede dal registro NC (eventuali commesse già create in Programmazione non vengono eliminate).
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Annulla</AlertDialogCancel>
                  <AlertDialogAction onClick={handleDeleteCasesSelected} className="bg-destructive hover:bg-destructive/90">
                    Sì, elimina
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {isLoadingCases ? (
          <div className="flex items-center justify-center py-12 text-muted-foreground gap-2">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Caricamento registro NC...</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead padding="checkbox">
                    <Checkbox
                      checked={
                        filteredCases.length > 0 && selectedCaseRows.length > 0
                          ? selectedCaseRows.length === filteredCases.length
                            ? true
                            : 'indeterminate'
                          : false
                      }
                      onCheckedChange={handleSelectAllCases}
                      aria-label="Seleziona tutte le NC"
                    />
                  </TableHead>
                  <TableHead>Codice NC</TableHead>
                  <TableHead>Data</TableHead>
                  <TableHead>Stato</TableHead>
                  <TableHead>Cliente</TableHead>
                  <TableHead>Articolo / Q.tà</TableHead>
                  <TableHead>Motivo &amp; Dettagli</TableHead>
                  <TableHead className="text-right">Azioni</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredCases.length > 0 ? (
                  filteredCases.map((nc) => {
                    const shippedOrDone = isShippedOrCompletedStatus(nc.linkedJobStatus);
                    return (
                      <TableRow key={nc.id} data-state={selectedCaseRows.includes(nc.id) && 'selected'}>
                        <TableCell padding="checkbox">
                          <Checkbox
                            checked={selectedCaseRows.includes(nc.id)}
                            onCheckedChange={() => handleSelectCaseRow(nc.id)}
                            aria-label={`Seleziona ${nc.ncCode}`}
                          />
                        </TableCell>
                        <TableCell>
                          <div className="font-mono font-bold text-sm">{nc.ncCode}</div>
                          <Badge
                            variant="outline"
                            className={`mt-1 text-[10px] ${
                              nc.origin === 'client'
                                ? 'border-blue-500/40 text-blue-700 dark:text-blue-300 bg-blue-500/10'
                                : 'border-amber-500/40 text-amber-700 dark:text-amber-300 bg-amber-500/10'
                            }`}
                          >
                            {NC_ORIGIN_LABELS[nc.origin] || nc.origin}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs">
                          {formatSafeDate(nc.createdAt)}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1 items-start">
                            <Badge
                              variant={
                                nc.status === 'open'
                                  ? 'destructive'
                                  : nc.status === 'in_production'
                                  ? 'secondary'
                                  : 'default'
                              }
                              className={
                                nc.status === 'in_production'
                                  ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/40'
                                  : ''
                              }
                            >
                              {NC_STATUS_LABELS[nc.status] || nc.status}
                            </Badge>
                            {nc.linkedOrderPF && (
                              <Link
                                href={
                                  nc.linkedJobId
                                    ? `/admin/reports/${encodeURIComponent(nc.linkedJobId)}`
                                    : '/admin/programmazione'
                                }
                                className="inline-flex items-center gap-1 text-[11px] font-mono text-primary hover:underline"
                                title={
                                  nc.linkedJobId
                                    ? 'Apri report commessa collegata'
                                    : 'Apri Programmazione Commesse'
                                }
                              >
                                <span>{nc.linkedOrderPF}</span>
                                <ExternalLink className="h-3 w-3" />
                              </Link>
                            )}
                            {nc.linkedJobStatus && (
                              <Badge
                                variant="outline"
                                className={`text-[10px] ${
                                  shippedOrDone
                                    ? 'border-green-500/50 text-green-700 dark:text-green-300 bg-green-500/10'
                                    : 'border-sky-500/40 text-sky-700 dark:text-sky-300 bg-sky-500/10'
                                }`}
                              >
                                Commessa: {nc.linkedJobStatus}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="font-medium">
                          <div>{nc.customerName || '—'}</div>
                          {nc.originalOrderPF && (
                            <div className="text-[11px] text-muted-foreground font-mono">
                              Orig: {nc.originalOrderPF}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="font-mono text-xs font-semibold">{nc.articleCode || '—'}</div>
                          {nc.quantity ? (
                            <div className="text-xs text-muted-foreground">Q.tà: {nc.quantity}</div>
                          ) : null}
                        </TableCell>
                        <TableCell className="max-w-xs">
                          <div className="font-medium text-sm">{nc.reason || '—'}</div>
                          {nc.notes && (
                            <div className="text-xs text-muted-foreground italic line-clamp-2">{nc.notes}</div>
                          )}
                          {nc.shippingReason && (
                            <Badge variant="outline" className="mt-1 text-[10px] bg-amber-500/10 border-amber-500/40 text-amber-700 dark:text-amber-300">
                              Causale: {getNcShippingReasonLabel(nc.shippingReason)}
                            </Badge>
                          )}
                          {nc.adminResolutionReason && (
                            <div className="text-xs text-green-700 dark:text-green-400 mt-0.5">
                              Chiusura: {getNcAdminResolutionLabel(nc.adminResolutionReason)}
                            </div>
                          )}
                          {nc.resolutionNotes && (
                            <div className="text-xs text-green-700 dark:text-green-400 mt-0.5">
                              Note: {nc.resolutionNotes}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <div className="flex justify-end gap-1.5 flex-wrap">
                            {nc.status === 'open' && (
                              <>
                                <Button
                                  size="sm"
                                  variant="default"
                                  disabled={isPending}
                                  onClick={() => handleOpenCreateJobModal({ kind: 'ncCase', ncCase: nc })}
                                  className="gap-1.5"
                                >
                                  <Factory className="h-3.5 w-3.5" /> Crea Commessa NC
                                </Button>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={isPending}
                                  onClick={() => {
                                    setAdminResolveTarget(nc);
                                    setAdminReason('NOTA_CREDITO');
                                    setAdminResolveNotes('');
                                  }}
                                  className="gap-1.5"
                                >
                                  <FileCheck2 className="h-3.5 w-3.5" /> Risolvi (senza prod.)
                                </Button>
                              </>
                            )}
                            {nc.status === 'in_production' && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-green-600 border-green-600 hover:bg-green-100 hover:text-green-700 dark:hover:bg-green-900/50 gap-1.5"
                                disabled={isPending}
                                onClick={() => {
                                  setCloseNcTarget(nc);
                                  setCloseNcNotes('');
                                }}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" /> Chiudi
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                ) : (
                  <TableRow>
                    <TableCell colSpan={8} className="h-24 text-center text-muted-foreground">
                      Nessuna NC nel registro per i filtri selezionati. Usa &quot;+ Aggiungi NC&quot; per registrarne una nuova.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );

  // --- Render Tab 2: NC in Ingresso (Fornitori) ---
  const renderIncomingReports = () => (
    <Card>
      <CardHeader>
        <div className="flex justify-between items-center flex-wrap gap-2">
          <div>
            <CardTitle>Segnalazioni da Carico Merce (Fornitori)</CardTitle>
            <CardDescription>
              Elenco delle non conformità segnalate al ricevimento materie prime. Approva il carico (SSoT) o conferma il reso al fornitore.
            </CardDescription>
          </div>
          {selectedIncomingRows.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" size="sm" disabled={isPending}>
                  <Trash2 className="mr-2 h-4 w-4" />
                  Elimina Selezionate ({selectedIncomingRows.length})
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Sei sicuro di voler eliminare?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Stai per eliminare {selectedIncomingRows.length} segnalazioni. Questa operazione è irreversibile.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Annulla</AlertDialogCancel>
                  <AlertDialogAction onClick={handleDeleteIncomingSelected} className="bg-destructive hover:bg-destructive/90">
                    Sì, elimina
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead padding="checkbox">
                  <Checkbox
                    checked={
                      filteredIncoming.length > 0 && selectedIncomingRows.length > 0
                        ? selectedIncomingRows.length === filteredIncoming.length
                          ? true
                          : 'indeterminate'
                        : false
                    }
                    onCheckedChange={handleSelectAllIncoming}
                    aria-label="Seleziona tutte"
                  />
                </TableHead>
                <TableHead>Data</TableHead>
                <TableHead>Stato</TableHead>
                <TableHead>Materiale / ODA</TableHead>
                <TableHead>Lotto</TableHead>
                <TableHead>Q.tà</TableHead>
                <TableHead>Motivo</TableHead>
                <TableHead>Operatore</TableHead>
                <TableHead className="text-right">Azioni</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredIncoming.length > 0 ? (
                filteredIncoming.map((report) => (
                  <TableRow key={report.id} data-state={selectedIncomingRows.includes(report.id) && 'selected'}>
                    <TableCell padding="checkbox">
                      <Checkbox
                        checked={selectedIncomingRows.includes(report.id)}
                        onCheckedChange={() => handleSelectIncomingRow(report.id)}
                        aria-label={`Seleziona report ${report.id}`}
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{formatSafeDate(report.reportDate)}</TableCell>
                    <TableCell>
                      <Badge variant={report.status === 'pending' ? 'destructive' : report.status === 'approved' ? 'default' : 'secondary'}>
                        {report.status === 'pending' ? 'In Attesa' : report.status === 'approved' ? 'Approvato' : 'Reso Confermato'}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-medium">
                      <div>{report.materialCode}</div>
                      {(report.purchaseOrderNumber || report.supplierName) && (
                        <div className="text-xs text-muted-foreground font-normal">
                          {report.purchaseOrderNumber ? `ODA ${report.purchaseOrderNumber}` : ''}
                          {report.purchaseOrderNumber && report.supplierName ? ' · ' : ''}
                          {report.supplierName || ''}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>{report.lotto}</TableCell>
                    <TableCell>{report.quantity}</TableCell>
                    <TableCell>
                      {report.reason}
                      {report.notes && <span className="text-muted-foreground italic"> - {report.notes}</span>}
                    </TableCell>
                    <TableCell>{report.operatorName}</TableCell>
                    <TableCell className="text-right space-x-2 whitespace-nowrap">
                      {report.status === 'pending' && (
                        <>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-green-600 border-green-600 hover:bg-green-100 hover:text-green-700 dark:hover:bg-green-900/50"
                                disabled={isPending}
                              >
                                <PackageCheck className="mr-1.5 h-4 w-4" /> Approva Carico
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Sei sicuro?</AlertDialogTitle>
                                <AlertDialogDescription>
                                  Approvare il carico di {report.quantity} unità per il lotto {report.lotto}? Il materiale verrà aggiunto allo stock SSoT.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Annulla</AlertDialogCancel>
                                <AlertDialogAction onClick={() => handleApprove(report.id)} className="bg-green-600 hover:bg-green-700">
                                  Sì, approva
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button size="sm" variant="destructive" disabled={isPending}>
                                <Undo2 className="mr-1.5 h-4 w-4" /> Conferma Reso
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Sei sicuro?</AlertDialogTitle>
                                <AlertDialogDescription>
                                  Confermare il reso per il lotto {report.lotto}? Il materiale non verrà caricato a magazzino.
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Annulla</AlertDialogCancel>
                                <AlertDialogAction onClick={() => handleConfirmReturn(report.id)} className="bg-destructive hover:bg-destructive/90">
                                  Sì, conferma reso
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={9} className="h-24 text-center text-muted-foreground">
                    Nessuna segnalazione di non conformità in ingresso trovata.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );

  // --- Render Tab 3: Segnalazioni Officina ---
  const renderOutgoingReports = () => (
    <Card>
      <CardHeader>
        <div className="flex justify-between items-center flex-wrap gap-2">
          <div>
            <CardTitle>Segnalazioni Officina</CardTitle>
            <CardDescription>
              Problemi segnalati dagli operatori in reparto o in pausa fase. Puoi risolverli (sbloccando la commessa) o promuoverli a Commessa NC.
            </CardDescription>
          </div>
          {selectedProductionRows.length > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" size="sm" disabled={isPending}>
                  <Trash2 className="mr-2 h-4 w-4" />
                  Elimina Selezionate ({selectedProductionRows.length})
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Sei sicuro di voler eliminare?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Stai per eliminare {selectedProductionRows.length} segnalazioni. Questa operazione è irreversibile.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Annulla</AlertDialogCancel>
                  <AlertDialogAction onClick={handleDeleteProductionSelected} className="bg-destructive hover:bg-destructive/90">
                    Sì, elimina
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead padding="checkbox">
                  <Checkbox
                    checked={
                      filteredProduction.length > 0 && selectedProductionRows.length > 0
                        ? selectedProductionRows.length === filteredProduction.length
                          ? true
                          : 'indeterminate'
                        : false
                    }
                    onCheckedChange={handleSelectAllProduction}
                    aria-label="Seleziona tutte"
                  />
                </TableHead>
                <TableHead>Data</TableHead>
                <TableHead>Stato</TableHead>
                <TableHead>Commessa</TableHead>
                <TableHead>Fase</TableHead>
                <TableHead>Tipo Problema</TableHead>
                <TableHead>Note</TableHead>
                <TableHead>Operatore</TableHead>
                <TableHead className="text-right">Azioni</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredProduction.length > 0 ? (
                filteredProduction.map((report) => (
                  <TableRow key={report.id} data-state={selectedProductionRows.includes(report.id) && 'selected'}>
                    <TableCell padding="checkbox">
                      <Checkbox
                        checked={selectedProductionRows.includes(report.id)}
                        onCheckedChange={() => handleSelectProductionRow(report.id)}
                        aria-label={`Seleziona report ${report.id}`}
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">{formatSafeDate(report.reportDate)}</TableCell>
                    <TableCell>
                      <Badge variant={report.status === 'open' ? 'destructive' : 'default'}>
                        {report.status === 'open' ? <ShieldX className="mr-1 h-3 w-3" /> : <ShieldCheck className="mr-1 h-3 w-3" />}
                        {report.status === 'open' ? 'Da Risolvere' : 'Risolto'}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-medium font-mono">{report.jobOrderPF || '—'}</TableCell>
                    <TableCell>{report.phaseName || '—'}</TableCell>
                    <TableCell>{report.problemType.replace(/_/g, ' ')}</TableCell>
                    <TableCell className="text-muted-foreground italic max-w-xs">
                      <div>{report.notes || 'N/D'}</div>
                      {report.resolutionNotes && (
                        <div className="text-xs text-green-700 dark:text-green-400 not-italic mt-0.5">
                          Risoluzione: {report.resolutionNotes}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>{report.operatorName}</TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {report.status === 'open' && (
                        <div className="flex justify-end gap-1.5 flex-wrap">
                          <Button
                            size="sm"
                            variant="default"
                            disabled={isPending}
                            onClick={() => handleOpenCreateJobModal({ kind: 'productionProblem', report })}
                            className="gap-1.5"
                          >
                            <Factory className="h-3.5 w-3.5" /> Crea Commessa NC
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-green-600 border-green-600 hover:bg-green-100 hover:text-green-700 dark:hover:bg-green-900/50 gap-1.5"
                            disabled={isPending}
                            onClick={() => {
                              setResolvingReport(report);
                              setResolutionNotes('');
                            }}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Risolvi &amp; Sblocca
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={9} className="h-24 text-center text-muted-foreground">
                    Nessuna segnalazione dall&apos;officina trovata.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3">
            <ShieldAlert className="h-8 w-8 text-destructive" />
            Registro Non Conformità
          </h1>
          <p className="text-muted-foreground mt-1">
            Gestisci ritorni cliente, NC interne, segnalazioni fornitori e anomalie di reparto con creazione rapida di Commesse NC.
          </p>
        </div>
        <Button onClick={handleOpenAddModal} className="gap-2 self-start sm:self-auto" size="default">
          <Plus className="h-4 w-4" />
          Aggiungi NC
        </Button>
      </header>

      {/* Barra di ricerca + filtro rapido Solo Aperte / Tutte */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            type="search"
            placeholder="Cerca codice NC, cliente, articolo, commessa, lotto, motivo..."
            className="pl-9"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <div className="inline-flex items-center rounded-lg border bg-muted/40 p-1 self-start sm:self-auto">
          <Button
            type="button"
            size="sm"
            variant={onlyOpen ? 'default' : 'ghost'}
            className="h-8 text-xs"
            onClick={() => setOnlyOpen(true)}
          >
            Solo Aperte ({openCasesCount + openIncomingCount + openProductionCount})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={!onlyOpen ? 'default' : 'ghost'}
            className="h-8 text-xs"
            onClick={() => setOnlyOpen(false)}
          >
            Tutte
          </Button>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="grid w-full grid-cols-1 sm:grid-cols-3 h-auto">
          <TabsTrigger value="cases" className="gap-2 py-2">
            <ClipboardList className="h-4 w-4" />
            <span>Registro NC &amp; Clienti</span>
            {openCasesCount > 0 && (
              <Badge variant="destructive" className="ml-1 h-5 px-1.5 text-[10px]">
                {openCasesCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="incoming" className="gap-2 py-2">
            <Warehouse className="h-4 w-4" />
            <span>NC in Ingresso (Fornitori)</span>
            {openIncomingCount > 0 && (
              <Badge variant="destructive" className="ml-1 h-5 px-1.5 text-[10px]">
                {openIncomingCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="outgoing" className="gap-2 py-2">
            <AlertCircle className="h-4 w-4" />
            <span>Segnalazioni Officina</span>
            {openProductionCount > 0 && (
              <Badge variant="destructive" className="ml-1 h-5 px-1.5 text-[10px]">
                {openProductionCount}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="cases" className="pt-2">
          {renderNcCasesTab()}
        </TabsContent>
        <TabsContent value="incoming" className="pt-2">
          {renderIncomingReports()}
        </TabsContent>
        <TabsContent value="outgoing" className="pt-2">
          {renderOutgoingReports()}
        </TabsContent>
      </Tabs>

      {/* MODALE 1: + Aggiungi NC */}
      <Dialog open={isAddModalOpen} onOpenChange={setIsAddModalOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plus className="h-5 w-5 text-primary" />
              Nuova Non Conformità
            </DialogTitle>
            <DialogDescription>
              Assegna automaticamente il prossimo codice progressivo annuale (es. NC-001/26). I riferimenti originali sono opzionali se non rintracciabili.
            </DialogDescription>
          </DialogHeader>

          {isLoadingCatalog ? (
            <div className="flex items-center justify-center py-10 gap-2 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Caricamento anagrafiche...</span>
            </div>
          ) : (
            <div className="space-y-4 py-2">
              {/* Origine */}
              <div className="space-y-1.5">
                <Label>Origine NC</Label>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant={addOrigin === 'client' ? 'default' : 'outline'}
                    onClick={() => {
                      setAddOrigin('client');
                      setAddShippingReason('RESO_GARANZIA');
                      setAddReason('');
                    }}
                  >
                    Ritorno Cliente
                  </Button>
                  <Button
                    type="button"
                    variant={addOrigin === 'internal' ? 'default' : 'outline'}
                    onClick={() => {
                      setAddOrigin('internal');
                      setAddShippingReason('REINTEGRO_NC');
                      setAddReason('');
                    }}
                  >
                    NC Interna
                  </Button>
                </div>
              </div>

              {/* Commessa originale (opzionale) */}
              <div className="space-y-1.5">
                <Label>Commessa Originale (Opzionale)</Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Input
                    placeholder="Filtra PF, cliente o articolo..."
                    value={addJobSearch}
                    onChange={(e) => setAddJobSearch(e.target.value)}
                  />
                  <Select value={addOriginalJobId} onValueChange={handleSelectOriginalJobInAddModal}>
                    <SelectTrigger>
                      <SelectValue placeholder="Non rintracciabile / nessuna" />
                    </SelectTrigger>
                    <SelectContent className="max-h-60">
                      <SelectItem value="__none__">Nessuna / Non rintracciabile</SelectItem>
                      {filteredCatalogJobsForAdd.map((j) => (
                        <SelectItem key={j.id} value={j.id}>
                          {j.ordinePF} · {j.cliente || 'N/D'} ({j.details})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Cliente & Quantità */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2 space-y-1.5">
                  <Label>Cliente</Label>
                  <Input
                    placeholder="Es. Rossi Srl (opzionale)"
                    value={addCustomerName}
                    onChange={(e) => setAddCustomerName(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Quantità</Label>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    placeholder="Es. 10"
                    value={addQuantity}
                    onChange={(e) => setAddQuantity(e.target.value)}
                  />
                </div>
              </div>

              {/* Articolo da catalogo o libero */}
              <div className="space-y-1.5">
                <Label>Articolo (da Catalogo oppure codice libero)</Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Input
                    placeholder="Cerca codice articolo in catalogo..."
                    value={addArticleSearch}
                    onChange={(e) => setAddArticleSearch(e.target.value)}
                  />
                  <Select
                    value={addArticleId}
                    onValueChange={(val) => {
                      setAddArticleId(val);
                      if (val !== '__free__') {
                        const art = catalog?.articles.find((a) => a.id === val);
                        if (art) setAddArticleCodeFree(art.code);
                      }
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Seleziona articolo" />
                    </SelectTrigger>
                    <SelectContent className="max-h-60">
                      <SelectItem value="__free__">— Codice libero / Non a catalogo —</SelectItem>
                      {filteredCatalogArticlesForAdd.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.code}{a.description ? ` — ${a.description}` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {addArticleId === '__free__' && (
                  <Input
                    placeholder="Codice articolo libero (es. ART-OLD-01)"
                    value={addArticleCodeFree}
                    onChange={(e) => setAddArticleCodeFree(e.target.value)}
                    className="mt-1.5"
                  />
                )}
              </div>

              {/* Motivo da Parametri Globali */}
              <div className="space-y-1.5">
                <Label>Motivo Non Conformità</Label>
                <Select value={addReason} onValueChange={setAddReason}>
                  <SelectTrigger>
                    <SelectValue placeholder="Seleziona motivo..." />
                  </SelectTrigger>
                  <SelectContent>
                    {addModalReasons.map((r) => (
                      <SelectItem key={r.id} value={r.label}>
                        {r.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Note */}
              <div className="space-y-1.5">
                <Label>Note</Label>
                <Textarea
                  rows={2}
                  placeholder="Descrizione difetto, riferimento DDT cliente, dettagli utili..."
                  value={addNotes}
                  onChange={(e) => setAddNotes(e.target.value)}
                />
              </div>

              {/* Sezione opzionale Creazione Immediata Commessa NC */}
              <div className="rounded-lg border p-3 bg-amber-500/5 border-amber-500/30 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="add-with-job-toggle"
                      checked={addWithJobMode}
                      onCheckedChange={(v) => setAddWithJobMode(v === true)}
                    />
                    <Label htmlFor="add-with-job-toggle" className="cursor-pointer font-semibold text-sm">
                      Crea subito la Commessa NC in Programmazione
                    </Label>
                  </div>
                </div>

                {addWithJobMode && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    <div className="space-y-1">
                      <Label className="text-xs">Data Consegna *</Label>
                      <Input
                        type="date"
                        value={addDeliveryDate}
                        onChange={(e) => setAddDeliveryDate(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Causale Spedizione *</Label>
                      <Select
                        value={addShippingReason}
                        onValueChange={(v) => setAddShippingReason(v as NcShippingReason)}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {NC_SHIPPING_REASON_OPTIONS.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Reparto (opz.)</Label>
                      <Select value={addDepartment} onValueChange={setAddDepartment}>
                        <SelectTrigger>
                          <SelectValue placeholder="Da articolo" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__auto__">Automatico da Articolo</SelectItem>
                          {(catalog?.departments || []).map((d) => (
                            <SelectItem key={d.id} value={d.code}>
                              {d.name} ({d.code})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button variant="outline" onClick={() => setIsAddModalOpen(false)} disabled={isPending}>
              Annulla
            </Button>
            <Button
              variant="secondary"
              onClick={() => handleSubmitAddNc(false)}
              disabled={isPending || isLoadingCatalog}
            >
              {isPending && !addWithJobMode && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Salva come Aperta
            </Button>
            <Button
              onClick={() => handleSubmitAddNc(true)}
              disabled={isPending || isLoadingCatalog}
              className="gap-1.5"
            >
              {isPending && addWithJobMode ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Factory className="h-4 w-4" />
              )}
              Salva e Crea Commessa NC
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODALE 2: Crea Commessa NC (da ncCase esistente o da Segnalazione Officina) */}
      <Dialog open={!!jobModalTarget} onOpenChange={(open) => { if (!open) setJobModalTarget(null); }}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Factory className="h-5 w-5 text-primary" />
              {jobModalTarget?.kind === 'ncCase'
                ? `Crea Commessa NC (${jobModalTarget.ncCase.ncCode})`
                : 'Promuovi Segnalazione a Commessa NC'}
            </DialogTitle>
            <DialogDescription>
              {jobModalTarget?.kind === 'ncCase'
                ? `Verrà creata una commessa in Programmazione con codice ${jobModalTarget.ncCase.ncCode}, BOM SSoT e fasi dall'articolo.`
                : 'Verrà allocato un nuovo codice NC annuale progressivo e creata la commessa di risoluzione in Programmazione.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Articolo da Catalogo *</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  placeholder="Filtra codice articolo..."
                  value={jobArticleSearch}
                  onChange={(e) => setJobArticleSearch(e.target.value)}
                />
                <Select value={jobArticleId} onValueChange={setJobArticleId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Seleziona articolo..." />
                  </SelectTrigger>
                  <SelectContent className="max-h-60">
                    {filteredCatalogArticlesForJobModal.map((a) => (
                      <SelectItem key={a.id} value={a.id}>
                        {a.code}{a.description ? ` — ${a.description}` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Cliente *</Label>
                <Input
                  placeholder="Es. Rossi Srl"
                  value={jobCustomerName}
                  onChange={(e) => setJobCustomerName(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Quantità *</Label>
                <Input
                  type="number"
                  min="1"
                  step="any"
                  value={jobQuantity}
                  onChange={(e) => setJobQuantity(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label>Data Consegna *</Label>
                <Input
                  type="date"
                  value={jobDeliveryDate}
                  onChange={(e) => setJobDeliveryDate(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Causale Spedizione *</Label>
                <Select
                  value={jobShippingReason}
                  onValueChange={(v) => setJobShippingReason(v as NcShippingReason)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {NC_SHIPPING_REASON_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Reparto (opz.)</Label>
                <Select value={jobDepartment} onValueChange={setJobDepartment}>
                  <SelectTrigger>
                    <SelectValue placeholder="Da articolo" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__auto__">Automatico da Articolo</SelectItem>
                    {(catalog?.departments || []).map((d) => (
                      <SelectItem key={d.id} value={d.code}>
                        {d.name} ({d.code})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Note Commessa (opzionale)</Label>
              <Textarea
                rows={2}
                placeholder="Note visibili sulla commessa in Programmazione..."
                value={jobNotes}
                onChange={(e) => setJobNotes(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setJobModalTarget(null)} disabled={isPending}>
              Annulla
            </Button>
            <Button onClick={handleConfirmCreateJobFromModal} disabled={isPending} className="gap-1.5">
              {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Factory className="h-4 w-4" />}
              Crea Commessa in Programmazione
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODALE 3: Risolvi senza Produzione */}
      <Dialog open={!!adminResolveTarget} onOpenChange={(open) => { if (!open) setAdminResolveTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Risolvi NC senza Produzione ({adminResolveTarget?.ncCode})</DialogTitle>
            <DialogDescription>
              Chiude la NC con causale amministrativa senza generare una nuova commessa in officina.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label>Causale Chiusura Amministrativa</Label>
              <Select
                value={adminReason}
                onValueChange={(v) => setAdminReason(v as NcAdminResolutionReason)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {NC_ADMIN_RESOLUTION_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Note di chiusura (opzionale)</Label>
              <Textarea
                rows={3}
                placeholder="Es. Emessa nota di credito n. 123, accordo commerciale con il cliente..."
                value={adminResolveNotes}
                onChange={(e) => setAdminResolveNotes(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdminResolveTarget(null)} disabled={isPending}>
              Annulla
            </Button>
            <Button onClick={handleConfirmAdminResolve} disabled={isPending} className="bg-green-600 hover:bg-green-700 text-white">
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Conferma Chiusura
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODALE 4: Chiudi NC (da in_production) */}
      <Dialog open={!!closeNcTarget} onOpenChange={(open) => { if (!open) setCloseNcTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Chiudi NC {closeNcTarget?.ncCode}</DialogTitle>
            <DialogDescription>
              Marca definitivamente la scheda NC come risolta.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label>Note finali (opzionale)</Label>
            <Textarea
              rows={3}
              placeholder="Es. Merce rispedita al cliente con PL..."
              value={closeNcNotes}
              onChange={(e) => setCloseNcNotes(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCloseNcTarget(null)} disabled={isPending}>
              Annulla
            </Button>
            <Button onClick={handleConfirmCloseNc} disabled={isPending} className="bg-green-600 hover:bg-green-700 text-white">
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Chiudi NC
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MODALE 5: Risolvi & Sblocca Segnalazione Officina */}
      <Dialog open={!!resolvingReport} onOpenChange={(open) => { if (!open) setResolvingReport(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Risolvi Segnalazione Officina</DialogTitle>
            <DialogDescription>
              {resolvingReport?.jobOrderPF
                ? `Chiudendo la segnalazione per ${resolvingReport.jobOrderPF}, l'eventuale blocco sulla commessa verrà rimosso automaticamente.`
                : 'La segnalazione verrà archiviata come risolta.'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="nc-resolution-notes">Note di risoluzione (opzionale)</Label>
            <Textarea
              id="nc-resolution-notes"
              placeholder="Es. Materiale reintegrato, attrezzatura ripristinata..."
              value={resolutionNotes}
              onChange={(e) => setResolutionNotes(e.target.value)}
              rows={3}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setResolvingReport(null)} disabled={isPending}>
              Annulla
            </Button>
            <Button
              onClick={handleResolveProductionReport}
              disabled={isPending}
              className="bg-green-600 hover:bg-green-700 text-white"
            >
              {isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Conferma Risoluzione
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
