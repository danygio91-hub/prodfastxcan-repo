"use client";

import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { format } from 'date-fns';
import { it } from 'date-fns/locale';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Check,
  X,
  RotateCcw,
  Search,
  RefreshCw,
  Loader2,
  ClipboardCheck,
  AlertTriangle,
  Ghost,
  ShieldCheck,
  CheckCheck,
  Trash2,
  Package,
  Calendar,
  PlusCircle,
  Lock,
  FolderOpen,
  Pencil,
  Unlock,
  Archive,
  PauseCircle,
  FileSpreadsheet,
  StickyNote,
} from 'lucide-react';
import { useAuth } from '@/components/auth/AuthProvider';
import { useMasterData } from '@/contexts/MasterDataProvider';
import { useToast } from '@/hooks/use-toast';
import { cn, formatDisplayStock } from '@/lib/utils';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  computeInventoryMetrics,
  evaluateLotPackagingChange,
  evaluateLotsForInventorySession,
  getAllowedInventoryInputUnits,
  normInventoryLot,
} from '@/lib/inventory-ledger-logic';
import {
  buildDuplicateScanCountMap,
  buildInventoryPairKey,
  buildMaterialTypeOptionsWithCounts,
  filterTab1ActiveLots,
  filterTab2Records,
  filterTab3UnscannedLots,
  normalizeInventoryMaterialType,
  type Tab1QuickFilter,
  type Tab2QuickFilter,
  type Tab3QuickFilter,
} from '@/lib/inventory-register-filters';
import {
  exportInventoryCampaignToExcel,
  exportInventorySnapshotToExcel,
} from '@/lib/inventory-excel-export';
import {
  LEGACY_ARCHIVE_SESSION_ID,
  buildMaterialLotKey,
  canOpenNewInventorySession,
  countPendingRecordsInSession,
  createLegacyArchiveSession,
  isSessionReadOnly,
  normalizeInventorySessionScope,
  normalizeInventorySessionStatus,
} from '@/lib/inventory-session-utils';
import type {
  InventoryCountingSession,
  InventorySessionScope,
  Packaging,
  UnitOfMeasure,
} from '@/types';
import {
  approveLedgerInventoryRecord,
  approveMultipleLedgerInventoryRecords,
  archiveInventorySession,
  createInventorySession,
  deleteInventoryCountingSession,
  finishInventoryCounting,
  getInventoryLedgerData,
  rejectLedgerInventoryRecord,
  rejectMultipleLedgerInventoryRecords,
  reopenInventoryCounting,
  revertLedgerInventoryRecord,
  updateInventoryNoteAction,
  updatePendingLedgerInventoryRecord,
  writeOffUnscannedLots,
  type EnrichedLedgerInventoryRecord,
  type InventoryLedgerPageData,
  type LedgerLotCheckoffItem,
} from './actions';

interface InventoryLedgerClientPageProps {
  initialData: InventoryLedgerPageData;
}

function formatSafeDate(val: unknown): string {
  if (!val) return '---';
  try {
    const d = val instanceof Date ? val : new Date(val as string | number);
    if (Number.isNaN(d.getTime())) return '---';
    return format(d, 'dd/MM/yyyy HH:mm', { locale: it });
  } catch {
    return '---';
  }
}

function formatLotLoadDateShort(isoDate?: string, year?: number): string {
  if (isoDate) {
    try {
      const d = new Date(isoDate);
      if (!Number.isNaN(d.getTime()) && d.getFullYear() > 1975) {
        // Check if it was a synthetic Jan 1 fallback from inferred year
        if (
          isoDate.endsWith('-01-01T00:00:00.000Z') &&
          year &&
          d.getUTCFullYear() === year
        ) {
          return `Anno ${year}`;
        }
        return format(d, 'dd/MM/yyyy', { locale: it });
      }
    } catch {
      // Fallback below
    }
  }
  if (year) return `Anno ${year}`;
  return '---';
}

const REST_STATE_VALUE = '__REST_STATE__';

function formatShortDateOnly(iso?: string | null): string {
  if (!iso) return '---';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '---';
    return format(d, 'dd/MM/yyyy', { locale: it });
  } catch {
    return '---';
  }
}

export default function InventoryLedgerClientPage({
  initialData,
}: InventoryLedgerClientPageProps) {
  const { user, operator } = useAuth();
  const { globalSettings } = useMasterData();
  const { toast } = useToast();
  const rawMaterialTypes = globalSettings?.rawMaterialTypes ?? null;

  const [data, setData] = useState<InventoryLedgerPageData>(initialData);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(
    initialData?.defaultSessionId ?? null
  );
  const [includePreviousPending, setIncludePreviousPending] = useState<boolean>(false);
  const [ghostSubFilter, setGhostSubFilter] = useState<
    'all' | 'pre_existing' | 'post_opened'
  >('all');

  const [activeTab, setActiveTab] = useState<'all_lots' | 'pending_approvals' | 'unscanned_lots'>(
    'pending_approvals'
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'pending' | 'approved' | 'all'>('pending');
  const [materialTypeFilter, setMaterialTypeFilter] = useState<string>('ALL');
  const [operatorFilter, setOperatorFilter] = useState<string>('ALL');
  const [tab1QuickFilter, setTab1QuickFilter] = useState<Tab1QuickFilter>('all');
  const [tab2QuickFilter, setTab2QuickFilter] = useState<Tab2QuickFilter>('all');
  const [tab3QuickFilter, setTab3QuickFilter] = useState<Tab3QuickFilter>('all');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isMutating, setIsMutating] = useState(false);

  // Dialog state for "+ Apri Nuova Sessione Inventario"
  const [isOpenSessionModalOpen, setIsOpenSessionModalOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState(
    `Inventario ${new Date().getFullYear()} - Campagna 1`
  );
  const [newSessionScope, setNewSessionScope] = useState<InventorySessionScope>('FULL');
  const [newSessionYear, setNewSessionYear] = useState<number>(new Date().getFullYear());
  const [newSessionNotes, setNewSessionNotes] = useState('');

  // Dialog state for "Chiudi & Archivia Inventario"
  const [isArchiveModalOpen, setIsArchiveModalOpen] = useState(false);
  const [forceArchiveWithPending, setForceArchiveWithPending] = useState(false);
  const [autoBackupOnArchive, setAutoBackupOnArchive] = useState(true);
  const [isExportingExcel, setIsExportingExcel] = useState(false);

  // Selections for Tab 2 (Pending Records) and Tab 3 (Unscanned Lots)
  const [selectedRecordIds, setSelectedRecordIds] = useState<string[]>([]);
  const [selectedUnscannedKeys, setSelectedUnscannedKeys] = useState<string[]>([]);
  const [isConfirmBulkRejectOpen, setIsConfirmBulkRejectOpen] = useState(false);

  // Edit Pending Record Dialog State (FASE 106-BIS)
  const [editingPendingRecord, setEditingPendingRecord] =
    useState<EnrichedLedgerInventoryRecord | null>(null);
  const [editLotto, setEditLotto] = useState('');
  const [editInputUnit, setEditInputUnit] = useState<UnitOfMeasure>('kg');
  const [editInputQuantity, setEditInputQuantity] = useState('');
  const [editPackagingId, setEditPackagingId] = useState('none');
  const [editMaterialFactor, setEditMaterialFactor] = useState('');
  const [editOperatorNote, setEditOperatorNote] = useState('');
  const [showAllEditPackaging, setShowAllEditPackaging] = useState(false);

  // Dialog stato lettura/modifica/eliminazione nota (FASE 153)
  const [noteDialogTarget, setNoteDialogTarget] = useState<{
    target: 'record' | 'lot';
    recordId?: string;
    recordStatus?: string;
    materialId: string;
    materialCode: string;
    lotto: string;
    currentNote: string;
  } | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [isSavingNote, setIsSavingNote] = useState(false);

  // Confirmation modal for write-off of unscanned lots
  const [lotsPendingWriteOff, setLotsPendingWriteOff] = useState<
    Array<{ materialId: string; materialCode: string; lotto: string; theoreticalUnits: number; uom: string }>
  >([]);

  const adminUid = user?.uid || operator?.id || '';

  const sessionsList = useMemo<InventoryCountingSession[]>(() => {
    const raw = Array.isArray(data?.sessions) ? data.sessions : [];
    if (raw.length > 0) return raw;
    return [createLegacyArchiveSession(0)];
  }, [data?.sessions]);

  const selectedSession = useMemo<InventoryCountingSession | null>(() => {
    if (!selectedSessionId) return null;
    return sessionsList.find((s) => s.id === selectedSessionId) || null;
  }, [sessionsList, selectedSessionId]);

  const selectedSessionStatus = selectedSession
    ? normalizeInventorySessionStatus(selectedSession.status)
    : null;
  const selectedSessionScope = selectedSession
    ? normalizeInventorySessionScope(selectedSession.scope)
    : 'FULL';
  const isReadOnlySelected = isSessionReadOnly(selectedSession);

  const openSessionCheck = useMemo(
    () => canOpenNewInventorySession(sessionsList),
    [sessionsList]
  );
  const hasOpenRealSession = !openSessionCheck.allowed;
  const reviewSessionWarning = openSessionCheck.reviewSession || null;

  const pendingCountInSelectedSession = useMemo(() => {
    if (!selectedSession) return 0;
    return countPendingRecordsInSession(data?.records || [], selectedSession.id);
  }, [data?.records, selectedSession]);

  // Dynamic evaluation of lots & records for the currently selected session (0 records when a riposo)
  const sessionEvaluated = useMemo(() => {
    if (!selectedSession) {
      return {
        allActiveLots: [] as LedgerLotCheckoffItem[],
        unscannedLots: [] as LedgerLotCheckoffItem[],
        sessionRecords: [] as EnrichedLedgerInventoryRecord[],
        recordsForTab2: [] as EnrichedLedgerInventoryRecord[],
      };
    }
    const baseLots = Array.isArray(data?.baseLots) ? data.baseLots : [];
    const records = Array.isArray(data?.records) ? data.records : [];
    return evaluateLotsForInventorySession({
      baseLots,
      records,
      session: selectedSession,
      includePreviousPending: isReadOnlySelected ? false : includePreviousPending,
    });
  }, [data?.baseLots, data?.records, selectedSession, includePreviousPending, isReadOnlySelected]);

  const refreshData = useCallback(
    async (preferredSessionId?: string | null) => {
      setIsRefreshing(true);
      try {
        const fresh = await getInventoryLedgerData();
        setData(fresh);
        if (preferredSessionId !== undefined) {
          setSelectedSessionId(preferredSessionId);
        } else if (
          selectedSessionId !== null &&
          !fresh.sessions.some((s) => s.id === selectedSessionId)
        ) {
          setSelectedSessionId(fresh.defaultSessionId ?? null);
        }
        setSelectedRecordIds([]);
        setSelectedUnscannedKeys([]);
      } catch {
        toast({
          variant: 'destructive',
          title: 'Errore Aggiornamento',
          description: 'Impossibile ricaricare i dati del Registro Inventario SSoT.',
        });
      } finally {
        setIsRefreshing(false);
      }
    },
    [toast, selectedSessionId]
  );

  useEffect(() => {
    const handler = () => refreshData();
    window.addEventListener('app:refresh', handler);
    return () => window.removeEventListener('app:refresh', handler);
  }, [refreshData]);

  const tab2StatusScopedRecords = useMemo(() => {
    const list = sessionEvaluated.recordsForTab2;
    return statusFilter === 'all'
      ? list
      : list.filter((rec) => rec.status === statusFilter);
  }, [sessionEvaluated.recordsForTab2, statusFilter]);

  const tab2DuplicateCounts = useMemo(
    () => buildDuplicateScanCountMap(tab2StatusScopedRecords),
    [tab2StatusScopedRecords]
  );

  const pendingDuplicateCounts = useMemo(
    () =>
      buildDuplicateScanCountMap(
        sessionEvaluated.recordsForTab2.filter((rec) => rec.status === 'pending')
      ),
    [sessionEvaluated.recordsForTab2]
  );

  const tab2DuplicateRowsCount = useMemo(
    () =>
      tab2StatusScopedRecords.filter(
        (rec) =>
          (tab2DuplicateCounts.get(buildInventoryPairKey(rec.materialCode, rec.lotto)) ?? 0) > 1
      ).length,
    [tab2StatusScopedRecords, tab2DuplicateCounts]
  );

  const tab1NotesCount = useMemo(
    () => sessionEvaluated.allActiveLots.filter((l) => Boolean(String(l.lotNote ?? '').trim())).length,
    [sessionEvaluated.allActiveLots]
  );

  const tab2NotesCount = useMemo(
    () => tab2StatusScopedRecords.filter((rec) => Boolean(String(rec.operatorNote ?? '').trim())).length,
    [tab2StatusScopedRecords]
  );

  const tab3NotesCount = useMemo(
    () => sessionEvaluated.unscannedLots.filter((l) => Boolean(String(l.lotNote ?? '').trim())).length,
    [sessionEvaluated.unscannedLots]
  );

  const availableOperators = useMemo(() => {
    const ops = new Set<string>();
    for (const rec of sessionEvaluated.recordsForTab2) {
      const name = String(rec.operatorName ?? '').trim();
      if (name) ops.add(name);
    }
    return Array.from(ops).sort((a, b) => a.localeCompare(b, 'it'));
  }, [sessionEvaluated.recordsForTab2]);

  // Filtered items for Tab 1: Tutti i Lotti Attivi (Stato Spunta per la sessione selezionata)
  const filteredActiveLots = useMemo<LedgerLotCheckoffItem[]>(
    () =>
      filterTab1ActiveLots(sessionEvaluated.allActiveLots, {
        searchTerm,
        materialTypeFilter,
        quickFilter: tab1QuickFilter,
        rawMaterialTypes,
      }),
    [sessionEvaluated.allActiveLots, searchTerm, materialTypeFilter, tab1QuickFilter, rawMaterialTypes]
  );

  // Filtered items for Tab 2: Rilevazioni Operatori della sessione selezionata (Confronto Delta)
  const filteredRecords = useMemo(
    () =>
      filterTab2Records(sessionEvaluated.recordsForTab2, {
        statusFilter,
        searchTerm,
        materialTypeFilter,
        operatorFilter,
        quickFilter: tab2QuickFilter,
        duplicateCounts: tab2DuplicateCounts,
        rawMaterialTypes,
      }),
    [
      sessionEvaluated.recordsForTab2,
      statusFilter,
      searchTerm,
      materialTypeFilter,
      operatorFilter,
      tab2QuickFilter,
      tab2DuplicateCounts,
      rawMaterialTypes,
    ]
  );

  const pendingRecordsInView = useMemo(
    () => filteredRecords.filter((r) => r.status === 'pending'),
    [filteredRecords]
  );

  // Filtered items for Tab 3: Lotti Non Battuti (Caccia ai Fantasmi nella sessione selezionata)
  const filteredUnscannedLots = useMemo<LedgerLotCheckoffItem[]>(
    () =>
      filterTab3UnscannedLots(sessionEvaluated.unscannedLots, {
        ghostSubFilter,
        searchTerm,
        materialTypeFilter,
        quickFilter: tab3QuickFilter,
        rawMaterialTypes,
      }),
    [
      sessionEvaluated.unscannedLots,
      ghostSubFilter,
      searchTerm,
      materialTypeFilter,
      tab3QuickFilter,
      rawMaterialTypes,
    ]
  );

  const materialTypeOptions = useMemo(() => {
    const sourceItems =
      activeTab === 'all_lots'
        ? sessionEvaluated.allActiveLots
        : activeTab === 'pending_approvals'
          ? tab2StatusScopedRecords
          : sessionEvaluated.unscannedLots;
    return buildMaterialTypeOptionsWithCounts(sourceItems, rawMaterialTypes);
  }, [
    activeTab,
    sessionEvaluated.allActiveLots,
    tab2StatusScopedRecords,
    sessionEvaluated.unscannedLots,
    rawMaterialTypes,
  ]);

  const hasActiveFilters = Boolean(
    searchTerm.trim() ||
      materialTypeFilter !== 'ALL' ||
      operatorFilter !== 'ALL' ||
      tab1QuickFilter !== 'all' ||
      tab2QuickFilter !== 'all' ||
      tab3QuickFilter !== 'all'
  );

  const handleResetFilters = useCallback(() => {
    setSearchTerm('');
    setMaterialTypeFilter('ALL');
    setOperatorFilter('ALL');
    setTab1QuickFilter('all');
    setTab2QuickFilter('all');
    setTab3QuickFilter('all');
  }, []);

  const activeTabCounter = useMemo(() => {
    if (activeTab === 'all_lots') {
      return {
        shown: filteredActiveLots.length,
        total: sessionEvaluated.allActiveLots.length,
      };
    }
    if (activeTab === 'pending_approvals') {
      return {
        shown: filteredRecords.length,
        total: tab2StatusScopedRecords.length,
      };
    }
    return {
      shown: filteredUnscannedLots.length,
      total: sessionEvaluated.unscannedLots.length,
    };
  }, [
    activeTab,
    filteredActiveLots.length,
    sessionEvaluated.allActiveLots.length,
    filteredRecords.length,
    tab2StatusScopedRecords.length,
    filteredUnscannedLots.length,
    sessionEvaluated.unscannedLots.length,
  ]);

  const renderMaterialTypeBadge = useCallback(
    (rawType?: string | null) => {
      const info = normalizeInventoryMaterialType(rawType, rawMaterialTypes);
      return (
        <Badge
          variant="outline"
          title={info.label}
          className={cn(
            'text-[10px] font-bold px-1.5 py-0 h-5 shrink-0 border uppercase tracking-tight',
            info.badgeClass
          )}
        >
          {info.code}
        </Badge>
      );
    },
    [rawMaterialTypes]
  );

  // Summary KPIs for the currently selected session
  const kpiStats = useMemo(() => {
    const activeLots = sessionEvaluated.allActiveLots;
    const unscanned = sessionEvaluated.unscannedLots;
    const records = sessionEvaluated.recordsForTab2;
    const totalLots = activeLots.length;
    const scannedCount = activeLots.filter(
      (l) => l.scanStatus === 'SCANNED_APPROVED' || l.scanStatus === 'SCANNED_PENDING'
    ).length;
    const postInventoryCount = activeLots.filter(
      (l) => l.scanStatus === 'POST_INVENTORY'
    ).length;
    const unscannedCount = unscanned.length;
    const pendingApprovals = records.filter((r) => r.status === 'pending').length;
    return {
      totalLots,
      scannedCount,
      postInventoryCount,
      unscannedCount,
      pendingApprovals,
    };
  }, [sessionEvaluated]);

  const handleOpenNewSessionModal = () => {
    const now = new Date();
    const year = now.getFullYear();
    const realCountThisYear = sessionsList.filter(
      (s) => !s.isVirtual && s.id !== LEGACY_ARCHIVE_SESSION_ID && s.year === year
    ).length;
    const monthName = format(now, 'MMMM yyyy', { locale: it });
    const capitalizedMonth = monthName.charAt(0).toUpperCase() + monthName.slice(1);
    setNewSessionYear(year);
    setNewSessionName(
      realCountThisYear === 0
        ? `Inventario ${capitalizedMonth}`
        : `Inventario ${capitalizedMonth} (${realCountThisYear + 1})`
    );
    setNewSessionScope('FULL');
    setNewSessionNotes('');
    setIsOpenSessionModalOpen(true);
  };

  const handleOpenNewSession = async () => {
    if (!adminUid) return;
    setIsMutating(true);
    try {
      const res = await createInventorySession(
        {
          name: newSessionName,
          scope: newSessionScope,
          year: Number(newSessionYear) || new Date().getFullYear(),
          notes: newSessionNotes,
        },
        adminUid
      );
      toast({
        title: res.success ? 'Campagna Inventario Aperta' : 'Impossibile Aprire Campagna',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success && res.session) {
        setIsOpenSessionModalOpen(false);
        await refreshData(res.session.id);
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleFinishCounting = async () => {
    if (!adminUid || !selectedSession || selectedSession.isVirtual) return;
    setIsMutating(true);
    try {
      const res = await finishInventoryCounting(selectedSession.id, adminUid);
      toast({
        title: res.success ? 'Conteggio Concluso (In Revisione)' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) await refreshData(selectedSession.id);
    } finally {
      setIsMutating(false);
    }
  };

  const handleReopenCounting = async () => {
    if (!adminUid || !selectedSession || selectedSession.isVirtual) return;
    setIsMutating(true);
    try {
      const res = await reopenInventoryCounting(selectedSession.id, adminUid);
      toast({
        title: res.success ? 'Campagna Riaperta agli Operatori' : 'Impossibile Riaprire',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) await refreshData(selectedSession.id);
    } finally {
      setIsMutating(false);
    }
  };

  const handleExportExcel = async () => {
    setIsExportingExcel(true);
    try {
      if (selectedSession) {
        const { fileName } = await exportInventoryCampaignToExcel({
          session: selectedSession,
          records: sessionEvaluated.sessionRecords,
          allActiveLots: sessionEvaluated.allActiveLots,
          unscannedLots: sessionEvaluated.unscannedLots,
          lastInventoryByLot: data?.lastInventoryByLot || {},
        });
        toast({
          title: 'Export Excel Completato',
          description: `File "${fileName}" scaricato (5 fogli).`,
        });
      } else {
        const { fileName } = await exportInventorySnapshotToExcel({
          baseLots: Array.isArray(data?.baseLots) ? data.baseLots : [],
          lastInventoryByLot: data?.lastInventoryByLot || {},
        });
        toast({
          title: 'Fotografia SSoT Esportata',
          description: `File "${fileName}" scaricato (3 fogli).`,
        });
      }
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Errore Export Excel',
        description:
          error instanceof Error
            ? error.message
            : 'Impossibile generare il file Excel.',
      });
    } finally {
      setIsExportingExcel(false);
    }
  };

  const handleArchiveCurrentSession = async () => {
    if (!adminUid || !selectedSession || selectedSession.isVirtual) return;
    setIsMutating(true);
    const shouldAutoBackup = autoBackupOnArchive;
    const targetSessionId = selectedSession.id;
    const fallbackSessionSnapshot: InventoryCountingSession = {
      ...selectedSession,
      status: 'CLOSED',
      closedAt: new Date().toISOString(),
    };
    try {
      const res = await archiveInventorySession(
        targetSessionId,
        { forceWithPending: forceArchiveWithPending },
        adminUid
      );
      toast({
        title: res.success ? 'Campagna Archiviata (Sola Lettura)' : 'Archiviazione Bloccata',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) {
        setIsArchiveModalOpen(false);
        setForceArchiveWithPending(false);
        setIsRefreshing(true);
        let freshData: InventoryLedgerPageData | null = null;
        try {
          freshData = await getInventoryLedgerData();
          setData(freshData);
          setSelectedSessionId(targetSessionId);
          setSelectedRecordIds([]);
          setSelectedUnscannedKeys([]);
        } catch {
          await refreshData(targetSessionId);
        } finally {
          setIsRefreshing(false);
        }

        if (shouldAutoBackup) {
          try {
            const source = freshData || data;
            const closedSession =
              source?.sessions?.find((s) => s.id === targetSessionId) || fallbackSessionSnapshot;
            const evalClosed = evaluateLotsForInventorySession({
              baseLots: Array.isArray(source?.baseLots) ? source.baseLots : [],
              records: Array.isArray(source?.records) ? source.records : [],
              session: closedSession,
              includePreviousPending: false,
            });
            const { fileName } = await exportInventoryCampaignToExcel({
              session: closedSession,
              records: evalClosed.sessionRecords,
              allActiveLots: evalClosed.allActiveLots,
              unscannedLots: evalClosed.unscannedLots,
              lastInventoryByLot: source?.lastInventoryByLot || {},
            });
            toast({
              title: 'Auto-Backup Excel Completato',
              description: `Backup "${fileName}" scaricato automaticamente.`,
            });
          } catch {
            toast({
              variant: 'destructive',
              title: 'Avviso Auto-Backup',
              description:
                'Campagna archiviata correttamente, ma non è stato possibile scaricare il file Excel automatico.',
            });
          }
        }
      }
    } finally {
      setIsMutating(false);
    }
  };

  const handleDeleteCurrentSession = async () => {
    if (!adminUid || !selectedSession || selectedSession.isVirtual) return;
    setIsMutating(true);
    try {
      const res = await deleteInventoryCountingSession(selectedSession.id, adminUid);
      toast({
        title: res.success ? 'Campagna Eliminata' : 'Impossibile Eliminare Campagna',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) await refreshData(null);
    } finally {
      setIsMutating(false);
    }
  };

  const handleApproveSingle = async (recordId: string) => {
    if (!adminUid) return;
    setIsMutating(true);
    try {
      const res = await approveLedgerInventoryRecord(recordId, adminUid);
      toast({
        title: res.success ? 'Riconciliazione SSoT Completata' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) await refreshData(selectedSessionId);
    } finally {
      setIsMutating(false);
    }
  };

  const handleApproveBatch = async () => {
    if (!adminUid || approvableSelectedIds.length === 0) return;
    setIsMutating(true);
    try {
      const res = await approveMultipleLedgerInventoryRecords(approvableSelectedIds, adminUid);
      toast({
        title: res.success ? 'Approvazione Multipla SSoT' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) await refreshData(selectedSessionId);
    } finally {
      setIsMutating(false);
    }
  };

  const handleRevertRecord = async (recordId: string) => {
    if (!adminUid) return;
    setIsMutating(true);
    try {
      const res = await revertLedgerInventoryRecord(recordId, adminUid);
      toast({
        title: res.success ? 'Storno SSoT Eseguito' : 'Errore Storno',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) await refreshData(selectedSessionId);
    } finally {
      setIsMutating(false);
    }
  };

  const handleRejectRecord = async (recordId: string) => {
    if (!adminUid) return;
    setIsMutating(true);
    try {
      const res = await rejectLedgerInventoryRecord(recordId, adminUid);
      toast({
        title: res.success ? 'Rilevazione Rifiutata' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) await refreshData(selectedSessionId);
    } finally {
      setIsMutating(false);
    }
  };

  const handleRejectBatch = async () => {
    if (!adminUid || selectedRecordIds.length === 0) return;
    setIsMutating(true);
    try {
      const res = await rejectMultipleLedgerInventoryRecords(selectedRecordIds, adminUid);
      toast({
        title: res.success ? 'Rifiuto Massivo Completato' : 'Errore',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      setIsConfirmBulkRejectOpen(false);
      if (res.success) await refreshData(selectedSessionId);
    } finally {
      setIsMutating(false);
    }
  };

  const openEditPendingDialog = (rec: EnrichedLedgerInventoryRecord) => {
    const allowed = getAllowedInventoryInputUnits(rec.uom);
    const initialUnit = allowed.includes(rec.inputUnit) ? rec.inputUnit : (allowed[0] || rec.uom);
    const matchedLot = (data?.baseLots || []).find(
      (l) => l.materialId === rec.materialId && l.normLotto === normInventoryLot(rec.lotto)
    );
    let initialPackagingId = 'none';
    if (rec.packagingId) {
      initialPackagingId = rec.packagingId;
    } else if (rec.tareName && rec.tareName.trim().toLowerCase() === 'nessuna tara') {
      initialPackagingId = 'none';
    } else if (typeof rec.packagingChanged !== 'boolean' && rec.isDirectCount && matchedLot?.packagingId) {
      // Legacy pre-FASE-138 direct count record without explicit packaging -> prefill current lot packaging
      initialPackagingId = matchedLot.packagingId;
    }
    setEditingPendingRecord(rec);
    setEditLotto(rec.lotto || '');
    setEditInputUnit(initialUnit);
    setEditInputQuantity(
      rec.inputQuantity !== undefined && rec.inputQuantity !== null
        ? String(rec.inputQuantity)
        : ''
    );
    setEditPackagingId(initialPackagingId);
    const existingFactor =
      rec.uom === 'mt'
        ? rec.liveRapportoKgMt || rec.liveConversionFactor || rec.rapportoKgMt || 0
        : rec.uom === 'n'
          ? rec.liveConversionFactor || rec.conversionFactor || 0
          : 0;
    setEditMaterialFactor(existingFactor > 0 ? String(existingFactor) : '');
    setEditOperatorNote(rec.operatorNote || '');
    setShowAllEditPackaging(false);
  };

  const openNoteDialog = (payload: {
    target: 'record' | 'lot';
    recordId?: string;
    recordStatus?: string;
    materialId: string;
    materialCode: string;
    lotto: string;
    currentNote?: string | null;
  }) => {
    const clean = String(payload.currentNote ?? '').trim();
    setNoteDialogTarget({
      ...payload,
      currentNote: clean,
    });
    setNoteDraft(clean);
  };

  const handleSaveNoteDialog = async (overrideText?: string) => {
    if (!adminUid || !noteDialogTarget) return;
    const textToSave = overrideText !== undefined ? overrideText : noteDraft;
    setIsSavingNote(true);
    try {
      const res = await updateInventoryNoteAction(
        {
          target: noteDialogTarget.target,
          recordId: noteDialogTarget.recordId,
          materialId: noteDialogTarget.materialId,
          lotto: noteDialogTarget.lotto,
          note: textToSave,
        },
        adminUid
      );
      toast({
        title: res.success ? 'Nota Aggiornata' : 'Errore Salvataggio Nota',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) {
        setNoteDialogTarget(null);
        await refreshData(selectedSessionId);
      }
    } finally {
      setIsSavingNote(false);
    }
  };

  const allPackagingItems = useMemo<Packaging[]>(
    () => (Array.isArray(data?.packagingItems) ? data.packagingItems : []),
    [data?.packagingItems]
  );

  const { editCompatiblePackagingItems, editHasFilteredPackaging } = useMemo(() => {
    const matType = String(editingPendingRecord?.materialType || '').trim().toUpperCase();
    if (!matType) {
      return { editCompatiblePackagingItems: allPackagingItems, editHasFilteredPackaging: false };
    }
    const compatible = allPackagingItems.filter((p) => {
      const types = Array.isArray(p.associatedTypes) ? p.associatedTypes : [];
      return types.some((t) => String(t || '').trim().toUpperCase() === matType);
    });
    if (compatible.length === 0) {
      return { editCompatiblePackagingItems: allPackagingItems, editHasFilteredPackaging: false };
    }
    return {
      editCompatiblePackagingItems: compatible,
      editHasFilteredPackaging: compatible.length < allPackagingItems.length,
    };
  }, [allPackagingItems, editingPendingRecord?.materialType]);

  const editDisplayedPackagingItems = useMemo(() => {
    if (showAllEditPackaging || !editHasFilteredPackaging) return allPackagingItems;
    if (editPackagingId && editPackagingId !== 'none') {
      const extra = allPackagingItems.find(
        (p) => p.id === editPackagingId && !editCompatiblePackagingItems.some((c) => c.id === p.id)
      );
      if (extra) return [...editCompatiblePackagingItems, extra];
    }
    return editCompatiblePackagingItems;
  }, [
    showAllEditPackaging,
    editHasFilteredPackaging,
    allPackagingItems,
    editCompatiblePackagingItems,
    editPackagingId,
  ]);

  const editPreviewMetrics = useMemo(() => {
    if (!editingPendingRecord) return null;
    const trimmedQty = editInputQuantity.trim().replace(',', '.');
    if (!trimmedQty || Number.isNaN(Number(trimmedQty))) return null;
    const numericQty = Number(trimmedQty);

    const parsedFactorNum = Number(editMaterialFactor.trim().replace(',', '.'));
    const effectiveFactor = Number.isFinite(parsedFactorNum) && parsedFactorNum > 0 ? parsedFactorNum : 0;

    const cleanLottoNorm = normInventoryLot(editLotto);
    const matchedLot = (data?.baseLots || []).find(
      (l) => l.materialId === editingPendingRecord.materialId && l.normLotto === cleanLottoNorm
    );
    const theoreticalUnits = matchedLot ? matchedLot.theoreticalUnits : 0;

    const tareWeight =
      editInputUnit === 'kg'
        ? allPackagingItems.find((p) => p.id === editPackagingId)?.weightKg || 0
        : 0;

    return computeInventoryMetrics({
      material: {
        unitOfMeasure: editingPendingRecord.uom,
        conversionFactor:
          editingPendingRecord.uom === 'n'
            ? effectiveFactor
            : editingPendingRecord.uom === 'mt'
              ? effectiveFactor
              : editingPendingRecord.liveConversionFactor,
        rapportoKgMt:
          editingPendingRecord.uom === 'mt'
            ? effectiveFactor
            : editingPendingRecord.liveRapportoKgMt,
      },
      inputQuantity: numericQty,
      inputUnit: editInputUnit,
      tareWeight,
      theoreticalUnitsAtScan: theoreticalUnits,
    });
  }, [
    editingPendingRecord,
    editInputQuantity,
    editMaterialFactor,
    editLotto,
    editInputUnit,
    editPackagingId,
    allPackagingItems,
    data?.baseLots,
  ]);

  const editPackagingChangePreview = useMemo(() => {
    if (!editingPendingRecord) return null;
    const cleanLottoNorm = normInventoryLot(editLotto);
    const matchedLot = (data?.baseLots || []).find(
      (l) => l.materialId === editingPendingRecord.materialId && l.normLotto === cleanLottoNorm
    );
    if (!matchedLot) return null;
    const trimmedQty = editInputQuantity.trim().replace(',', '.');
    const isExplicitZero =
      trimmedQty !== '' && !Number.isNaN(Number(trimmedQty)) && Number(trimmedQty) === 0;
    const previewQty = isExplicitZero ? 0 : 1;
    const selectedPkg = allPackagingItems.find((p) => p.id === editPackagingId);
    return evaluateLotPackagingChange({
      inputQuantity: previewQty,
      matchingLot: matchedLot,
      newPackagingId: editPackagingId,
      newTareWeight: selectedPkg?.weightKg ?? 0,
      newTareName: selectedPkg?.name,
    });
  }, [
    editingPendingRecord,
    editLotto,
    editInputQuantity,
    editPackagingId,
    allPackagingItems,
    data?.baseLots,
  ]);

  const handleSaveEditPendingRecord = async () => {
    if (!adminUid || !editingPendingRecord || !editPreviewMetrics) return;
    if (editPreviewMetrics.hasNegativeNetWarning) {
      toast({
        variant: 'destructive',
        title: 'Tara non valida',
        description: 'Il peso lordo inserito è inferiore alla tara selezionata.',
      });
      return;
    }

    const numericQty = Number(editInputQuantity.trim().replace(',', '.'));
    const parsedFactor = Number(editMaterialFactor.trim().replace(',', '.'));

    setIsMutating(true);
    try {
      const res = await updatePendingLedgerInventoryRecord(
        {
          recordId: editingPendingRecord.id,
          lotto: editLotto,
          inputUnit: editInputUnit,
          inputQuantity: numericQty,
          packagingId: editPackagingId || 'none',
          newMaterialFactor:
            (editingPendingRecord.uom === 'mt' || editingPendingRecord.uom === 'n') &&
              editInputUnit === 'kg' &&
              Number.isFinite(parsedFactor) &&
              parsedFactor > 0
              ? parsedFactor
              : null,
          operatorNote: editOperatorNote,
        },
        adminUid
      );
      toast({
        title: res.success ? 'Rilevazione Aggiornata' : 'Errore Modifica',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      if (res.success) {
        setEditingPendingRecord(null);
        await refreshData(selectedSessionId);
      }
    } finally {
      setIsMutating(false);
    }
  };

  const approvableSelectedIds = useMemo(() => {
    const mapById = new Map(sessionEvaluated.recordsForTab2.map((r) => [r.id, r]));
    return selectedRecordIds.filter((id) => {
      const r = mapById.get(id);
      return r && r.status === 'pending' && !r.missingConversionFactor;
    });
  }, [selectedRecordIds, sessionEvaluated.recordsForTab2]);

  const confirmWriteOffLots = async () => {
    if (!adminUid || lotsPendingWriteOff.length === 0) return;
    setIsMutating(true);
    try {
      const payload = lotsPendingWriteOff.map((l) => ({
        materialId: l.materialId,
        lotto: l.lotto,
      }));
      const res = await writeOffUnscannedLots(payload, adminUid, {
        sessionId: selectedSession?.isVirtual ? null : selectedSession?.id,
        sessionName: selectedSession?.isVirtual ? null : selectedSession?.name,
      });
      toast({
        title: res.success ? 'Lotti Non Presenti Scaricati (Portati a 0)' : 'Errore Scarico',
        description: res.message,
        variant: res.success ? 'default' : 'destructive',
      });
      setLotsPendingWriteOff([]);
      if (res.success) await refreshData(selectedSessionId);
    } finally {
      setIsMutating(false);
    }
  };

  const renderDeltaBadge = (delta: number, uom: string) => {
    const safeUom = String(uom || 'kg');
    const safeDelta = Number.isFinite(Number(delta)) ? Number(delta) : 0;
    if (Math.abs(safeDelta) <= 0.0001) {
      return (
        <Badge
          variant="outline"
          className="bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30 font-mono"
        >
          0 ({safeUom.toUpperCase()}) — Allineato
        </Badge>
      );
    }
    if (safeDelta > 0) {
      return (
        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/20 font-mono font-bold">
          +{formatDisplayStock(safeDelta, safeUom as any)} (Integrazione +)
        </Badge>
      );
    }
    return (
      <Badge className="bg-red-500/15 text-red-700 dark:text-red-400 border border-red-500/30 hover:bg-red-500/20 font-mono font-bold">
        {formatDisplayStock(safeDelta, safeUom as any)} (Ammanco / Prelievo -)
      </Badge>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & KPI Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3">
            <ShieldCheck className="h-8 w-8 text-primary" />
            Registro Inventario SSoT (Spunta Lotti & Riconciliazione)
          </h1>
          <p className="text-muted-foreground text-sm">
            Riconciliazione deterministica per Delta matematico (Δ = Q rilevata − Q teorica) append-only compatibile con il Ledger SSoT.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            onClick={() => refreshData(selectedSessionId)}
            disabled={isRefreshing || isMutating}
          >
            <RefreshCw className={cn('mr-2 h-4 w-4', isRefreshing && 'animate-spin')} />
            Aggiorna SSoT
          </Button>
          <Button
            variant="outline"
            onClick={handleExportExcel}
            disabled={isExportingExcel || isRefreshing}
            className="border-emerald-600/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10"
          >
            {isExportingExcel ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="mr-2 h-4 w-4" />
            )}
            {selectedSession ? 'Esporta Excel' : 'Esporta Fotografia (.xlsx)'}
          </Button>
        </div>
      </div>

      {/* BARRA DI CONTROLLO SESSIONE / CAMPAGNA DI INVENTARIO (FASE 132) */}
      <Card className="border-primary/30 bg-primary/5">
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-1">
              <div className="flex items-center gap-2 shrink-0">
                <FolderOpen className="h-5 w-5 text-primary" />
                <span className="font-semibold text-sm">Campagna:</span>
              </div>

              <div className="w-full sm:w-[390px]">
                <Select
                  value={selectedSession?.id ?? REST_STATE_VALUE}
                  onValueChange={(val) => {
                    setSelectedSessionId(val === REST_STATE_VALUE ? null : val);
                    setSelectedRecordIds([]);
                    setSelectedUnscannedKeys([]);
                  }}
                >
                  <SelectTrigger className="bg-background font-medium">
                    <SelectValue placeholder="Seleziona campagna o archivio..." />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={REST_STATE_VALUE}>
                      <span className="text-muted-foreground">
                        — Nessuna campagna attiva (Vista a Riposo) —
                      </span>
                    </SelectItem>
                    {sessionsList.map((s) => {
                      const st = normalizeInventorySessionStatus(s.status);
                      const sc = normalizeInventorySessionScope(s.scope);
                      const isLegacy = s.isVirtual || s.id === LEGACY_ARCHIVE_SESSION_ID;
                      return (
                        <SelectItem key={s.id} value={s.id}>
                          <div className="flex items-center gap-2">
                            <span>{s.name}</span>
                            <Badge
                              variant={st === 'OPEN' ? 'default' : 'secondary'}
                              className={cn(
                                'text-[10px] px-1.5 py-0',
                                !isLegacy && st === 'OPEN' && 'bg-emerald-600 text-white',
                                !isLegacy &&
                                st === 'REVIEW' &&
                                'bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40',
                                (isLegacy || st === 'CLOSED') && 'bg-muted text-muted-foreground'
                              )}
                            >
                              {isLegacy
                                ? 'SOLA LETTURA'
                                : st === 'OPEN'
                                  ? 'APERTA'
                                  : st === 'REVIEW'
                                    ? 'IN REVISIONE'
                                    : 'ARCHIVIATA'}
                            </Badge>
                            {!isLegacy && (
                              <span className="text-[10px] text-muted-foreground uppercase">
                                {sc === 'PARTIAL' ? 'Parziale' : 'Totale'}
                              </span>
                            )}
                            <span className="text-xs text-muted-foreground">
                              ({s.recordCount || 0} rilev.)
                            </span>
                          </div>
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>

              {selectedSession && !isReadOnlySelected && (
                <div className="flex items-center space-x-2 pl-1">
                  <Checkbox
                    id="include-prev-pending"
                    checked={includePreviousPending}
                    onCheckedChange={(checked) => setIncludePreviousPending(Boolean(checked))}
                  />
                  <Label
                    htmlFor="include-prev-pending"
                    className="text-xs text-muted-foreground cursor-pointer"
                  >
                    Mostra anche pendenti da campagne precedenti
                  </Label>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                onClick={handleOpenNewSessionModal}
                disabled={isMutating || hasOpenRealSession}
                title={
                  hasOpenRealSession
                    ? 'Esiste già una campagna aperta agli operatori'
                    : 'Apri una nuova campagna di inventario (Zero Danni sulle giacenze)'
                }
              >
                <PlusCircle className="mr-1.5 h-4 w-4" />
                Apri Nuova Sessione Inventario
              </Button>

              {selectedSession && !selectedSession.isVirtual && selectedSessionStatus === 'OPEN' && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleFinishCounting}
                  disabled={isMutating}
                  className="border-amber-500/60 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
                >
                  <Lock className="mr-1.5 h-4 w-4" />
                  Fine Conteggio (Blocca Operatori)
                </Button>
              )}

              {selectedSession && !selectedSession.isVirtual && selectedSessionStatus === 'REVIEW' && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleReopenCounting}
                    disabled={isMutating || hasOpenRealSession}
                    title={
                      hasOpenRealSession
                        ? "Un'altra campagna è già aperta agli operatori"
                        : 'Riapri il conteggio agli operatori'
                    }
                  >
                    <Unlock className="mr-1.5 h-4 w-4" />
                    Riapri agli Operatori
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      setForceArchiveWithPending(false);
                      setAutoBackupOnArchive(true);
                      setIsArchiveModalOpen(true);
                    }}
                    disabled={isMutating}
                    className="bg-slate-800 hover:bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-white"
                  >
                    <Archive className="mr-1.5 h-4 w-4" />
                    Chiudi &amp; Archivia Inventario
                  </Button>
                </>
              )}

              {selectedSession &&
                !selectedSession.isVirtual &&
                selectedSessionStatus !== 'CLOSED' &&
                (selectedSession.recordCount || 0) === 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={handleDeleteCurrentSession}
                    disabled={isMutating}
                    className="text-destructive hover:text-destructive hover:bg-destructive/10 text-xs"
                  >
                    <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                    Elimina (0 rilev.)
                  </Button>
                )}
            </div>
          </div>

          {selectedSession ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground border-t border-primary/10 pt-2">
              <div className="flex flex-wrap items-center gap-3">
                {selectedSessionStatus === 'OPEN' && !isReadOnlySelected ? (
                  <Badge className="bg-emerald-600 text-white text-[11px]">
                    APERTA (Operatori Attivi)
                  </Badge>
                ) : selectedSessionStatus === 'REVIEW' && !isReadOnlySelected ? (
                  <Badge className="bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40 text-[11px]">
                    IN REVISIONE (Operatori Bloccati)
                  </Badge>
                ) : (
                  <Badge variant="secondary" className="text-[11px]">
                    ARCHIVIATA (Sola Lettura)
                  </Badge>
                )}

                {!selectedSession.isVirtual && (
                  <Badge variant="outline" className="text-[11px]">
                    {selectedSessionScope === 'PARTIAL'
                      ? 'Inventario Parziale / Secondario'
                      : 'Inventario Totale'}
                  </Badge>
                )}

                <span>
                  <strong>Apertura:</strong> {formatSafeDate(selectedSession.openedAt)}
                </span>
                {selectedSession.countingClosedAt && (
                  <span>
                    <strong>Fine conteggio:</strong>{' '}
                    {formatSafeDate(selectedSession.countingClosedAt)}
                  </span>
                )}
                {selectedSession.closedAt && (
                  <span>
                    <strong>Archiviazione:</strong> {formatSafeDate(selectedSession.closedAt)}
                  </span>
                )}
                {selectedSession.notes && (
                  <span className="italic">&ldquo;{selectedSession.notes}&rdquo;</span>
                )}
              </div>
              <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                Regola Zero Danni: aprire/chiudere campagne isola i conteggi senza toccare le giacenze SSoT.
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground border-t border-primary/10 pt-2">
              <span>
                Nessuna campagna aperta o in revisione selezionata. Gli operatori vedono la scheda inventario a riposo.
              </span>
              {reviewSessionWarning && (
                <span className="text-amber-600 dark:text-amber-400 font-medium">
                  Campagna in revisione: {reviewSessionWarning.name}
                </span>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {!selectedSession ? (
        <Card className="border-2 border-dashed">
          <CardContent className="flex flex-col items-center justify-center text-center py-16 px-6 space-y-4">
            <div className="p-4 rounded-full bg-muted text-muted-foreground">
              <PauseCircle className="h-10 w-10" />
            </div>
            <div className="space-y-1.5 max-w-lg">
              <h2 className="text-xl font-bold">A Riposo — Nessun Inventario Attivo</h2>
              <p className="text-sm text-muted-foreground">
                Non ci sono campagne aperte né in revisione in questo momento. Le vecchie rilevazioni restano isolate nell&apos;archivio storico in sola lettura.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <Button onClick={handleOpenNewSessionModal} disabled={isMutating || hasOpenRealSession}>
                <PlusCircle className="mr-2 h-4 w-4" />
                Apri Nuova Sessione Inventario
              </Button>
              <Button
                variant="outline"
                onClick={() => setSelectedSessionId(LEGACY_ARCHIVE_SESSION_ID)}
              >
                <Archive className="mr-2 h-4 w-4" />
                Consulta Archivio Storico Pre-Sessioni
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <>

          {/* KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card>
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground uppercase font-semibold">
                    Totale Lotti Attivi
                  </p>
                  <p className="text-2xl font-bold">{kpiStats.totalLots}</p>
                  {kpiStats.postInventoryCount > 0 && (
                    <p className="text-[11px] text-sky-600 dark:text-sky-400 font-medium">
                      di cui {kpiStats.postInventoryCount} caricati dopo la sessione
                    </p>
                  )}
                </div>
                <Package className="h-8 w-8 text-primary/60" />
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground uppercase font-semibold">
                    Battuti nella Sessione
                  </p>
                  <p className="text-2xl font-bold text-emerald-600">{kpiStats.scannedCount}</p>
                  <p className="text-[11px] text-muted-foreground truncate max-w-[180px]">
                    {selectedSession?.name}
                  </p>
                </div>
                <ClipboardCheck className="h-8 w-8 text-emerald-500/70" />
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground uppercase font-semibold">
                    Rilevazioni da Approvare
                  </p>
                  <p className="text-2xl font-bold text-amber-600">{kpiStats.pendingApprovals}</p>
                </div>
                <AlertTriangle className="h-8 w-8 text-amber-500/70" />
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 flex items-center justify-between">
                <div>
                  <p className="text-xs text-muted-foreground uppercase font-semibold">
                    Non Battuti nella Sessione
                  </p>
                  <p className="text-2xl font-bold text-red-600">{kpiStats.unscannedCount}</p>
                  {selectedSessionStatus === 'CLOSED' && (
                    <p className="text-[11px] text-muted-foreground">
                      Esclusi i lotti caricati dopo il {selectedSession.year}
                    </p>
                  )}
                </div>
                <Ghost className="h-8 w-8 text-red-500/70" />
              </CardContent>
            </Card>
          </div>

          {/* 3 Tab Principali */}
          <Tabs
            value={activeTab}
            onValueChange={(val) =>
              setActiveTab(val as 'all_lots' | 'pending_approvals' | 'unscanned_lots')
            }
            className="space-y-4"
          >
            <TabsList className="grid w-full grid-cols-1 md:grid-cols-3 h-auto gap-1 p-1">
              <TabsTrigger value="all_lots" className="py-2.5 font-semibold">
                {hasActiveFilters
                  ? `1. Tutti i Lotti Attivi (${filteredActiveLots.length} / ${sessionEvaluated.allActiveLots.length})`
                  : `1. Tutti i Lotti Attivi (${sessionEvaluated.allActiveLots.length})`}
              </TabsTrigger>
              <TabsTrigger value="pending_approvals" className="py-2.5 font-semibold">
                {hasActiveFilters
                  ? `2. Rilevazioni da Approvare (${filteredRecords.length} / ${tab2StatusScopedRecords.length})`
                  : `2. Rilevazioni da Approvare (${kpiStats.pendingApprovals})`}
              </TabsTrigger>
              <TabsTrigger value="unscanned_lots" className="py-2.5 font-semibold">
                {hasActiveFilters
                  ? `3. Lotti Non Battuti — Caccia ai Fantasmi (${filteredUnscannedLots.length} / ${sessionEvaluated.unscannedLots.length})`
                  : `3. Lotti Non Battuti — Caccia ai Fantasmi (${sessionEvaluated.unscannedLots.length})`}
              </TabsTrigger>
            </TabsList>

            {/* TOOLBAR RICERCA CODICI POTENZIATA & FILTRI RAPIDI (FASE 149) */}
            <Card className="border-border/80 bg-card/80 shadow-xs">
              <CardContent className="p-3.5 space-y-3">
                {/* Riga 1: Barra di ricerca ampia + Contatore + Reset */}
                <div className="flex flex-col lg:flex-row lg:items-center gap-2.5">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      placeholder="Cerca codice materiale, lotto, descrizione o operatore (anche più codici separati da virgola)..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && searchTerm) {
                          e.preventDefault();
                          setSearchTerm('');
                        }
                      }}
                      className="pl-9 pr-9 h-10 text-sm"
                    />
                    {searchTerm && (
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        aria-label="Pulisci ricerca"
                        title="Pulisci ricerca (Esc)"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-sm text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center justify-between lg:justify-end gap-2 shrink-0">
                    <Badge
                      variant="secondary"
                      className="h-8 px-2.5 text-xs font-mono font-semibold"
                    >
                      Visualizzati {activeTabCounter.shown} di {activeTabCounter.total}
                    </Badge>
                    {hasActiveFilters && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleResetFilters}
                        className="h-8 text-xs gap-1.5"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reset filtri
                      </Button>
                    )}
                  </div>
                </div>

                {/* Riga 2: Filtro Tipologia + Chip Rapidi contestuali al Tab + Operatore (Tab 2) */}
                <div className="flex flex-col gap-2">
                  {/* Pill Tipologie Materiale */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mr-1">
                      Tipologia:
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant={materialTypeFilter === 'ALL' ? 'default' : 'outline'}
                      onClick={() => setMaterialTypeFilter('ALL')}
                      className="h-7 px-2.5 text-xs"
                    >
                      Tutte ({activeTabCounter.total})
                    </Button>
                    {materialTypeOptions.map((opt) => {
                      const isSelected = materialTypeFilter === opt.code;
                      return (
                        <Button
                          key={opt.code}
                          type="button"
                          size="sm"
                          variant={isSelected ? 'default' : 'outline'}
                          title={opt.label}
                          onClick={() =>
                            setMaterialTypeFilter(isSelected ? 'ALL' : opt.code)
                          }
                          className={cn(
                            'h-7 px-2.5 text-xs font-semibold gap-1.5',
                            !isSelected && opt.badgeClass
                          )}
                        >
                          <span>{opt.code}</span>
                          <span className="opacity-75 font-mono text-[11px]">
                            ({opt.count})
                          </span>
                        </Button>
                      );
                    })}
                  </div>

                  {/* Chip Rapidi contestuali al Tab attivo */}
                  <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-border/50">
                    {activeTab === 'pending_approvals' && (
                      <>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mr-1">
                            Filtri rapidi:
                          </span>
                          {(
                            [
                              { id: 'all', label: 'Tutti' },
                              { id: 'shortage', label: 'Ammanco (-)' },
                              { id: 'surplus', label: 'Integrazione (+)' },
                              { id: 'aligned', label: 'Allineati (0)' },
                              { id: 'new_lots', label: 'Nuovi Lotti' },
                              {
                                id: 'duplicates',
                                label:
                                  tab2DuplicateRowsCount > 0
                                    ? `Doppie Battute (${tab2DuplicateRowsCount})`
                                    : 'Doppie Battute',
                              },
                              {
                                id: 'with_notes',
                                label:
                                  tab2NotesCount > 0
                                    ? `Con Note (${tab2NotesCount})`
                                    : 'Con Note',
                              },
                            ] as const
                          ).map((chip) => (
                            <Button
                              key={chip.id}
                              type="button"
                              size="sm"
                              variant={tab2QuickFilter === chip.id ? 'default' : 'outline'}
                              onClick={() => setTab2QuickFilter(chip.id)}
                              className={cn(
                                'h-7 px-2.5 text-xs',
                                chip.id === 'duplicates' &&
                                  tab2DuplicateRowsCount > 0 &&
                                  tab2QuickFilter !== 'duplicates' &&
                                  'border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20',
                                chip.id === 'with_notes' &&
                                  tab2NotesCount > 0 &&
                                  tab2QuickFilter !== 'with_notes' &&
                                  'border-orange-400/75 bg-orange-500/10 text-orange-800 dark:text-orange-300 hover:bg-orange-500/20'
                              )}
                            >
                              {chip.label}
                            </Button>
                          ))}
                        </div>

                        <div className="flex items-center gap-2">
                          <Select
                            value={operatorFilter}
                            onValueChange={setOperatorFilter}
                          >
                            <SelectTrigger className="h-8 w-[190px] text-xs">
                              <SelectValue placeholder="Tutti gli operatori" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="ALL">Tutti gli operatori</SelectItem>
                              {availableOperators.map((op) => (
                                <SelectItem key={op} value={op}>
                                  {op}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </>
                    )}

                    {activeTab === 'all_lots' && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mr-1">
                          Filtri rapidi:
                        </span>
                        {(
                          [
                            { id: 'all', label: 'Tutti' },
                            { id: 'scanned', label: 'Già Battuti' },
                            { id: 'unscanned', label: 'Non Battuti' },
                            { id: 'negative', label: 'Giacenza Negativa (< 0)' },
                            {
                              id: 'with_notes',
                              label:
                                tab1NotesCount > 0
                                  ? `Con Note (${tab1NotesCount})`
                                  : 'Con Note',
                            },
                          ] as const
                        ).map((chip) => (
                          <Button
                            key={chip.id}
                            type="button"
                            size="sm"
                            variant={tab1QuickFilter === chip.id ? 'default' : 'outline'}
                            onClick={() => setTab1QuickFilter(chip.id)}
                            className={cn(
                              'h-7 px-2.5 text-xs',
                              chip.id === 'with_notes' &&
                                tab1NotesCount > 0 &&
                                tab1QuickFilter !== 'with_notes' &&
                                'border-orange-400/75 bg-orange-500/10 text-orange-800 dark:text-orange-300 hover:bg-orange-500/20'
                            )}
                          >
                            {chip.label}
                          </Button>
                        ))}
                      </div>
                    )}

                    {activeTab === 'unscanned_lots' && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground mr-1">
                          Filtri rapidi:
                        </span>
                        {(
                          [
                            { id: 'all', label: 'Tutti' },
                            { id: 'positive', label: 'Giacenza > 0' },
                            { id: 'negative', label: 'Giacenza Negativa (< 0)' },
                            {
                              id: 'with_notes',
                              label:
                                tab3NotesCount > 0
                                  ? `Con Note (${tab3NotesCount})`
                                  : 'Con Note',
                            },
                          ] as const
                        ).map((chip) => (
                          <Button
                            key={chip.id}
                            type="button"
                            size="sm"
                            variant={tab3QuickFilter === chip.id ? 'default' : 'outline'}
                            onClick={() => setTab3QuickFilter(chip.id)}
                            className={cn(
                              'h-7 px-2.5 text-xs',
                              chip.id === 'with_notes' &&
                                tab3NotesCount > 0 &&
                                tab3QuickFilter !== 'with_notes' &&
                                'border-orange-400/75 bg-orange-500/10 text-orange-800 dark:text-orange-300 hover:bg-orange-500/20'
                            )}
                          >
                            {chip.label}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* TAB 1: TUTTI I LOTTI ATTIVI (STATO SPUNTA) */}
            <TabsContent value="all_lots">
              <Card>
                <CardHeader>
                  <CardTitle>
                    Stato Spunta Lotti Attivi — {selectedSession?.name}
                  </CardTitle>
                  <CardDescription>
                    Confronto tra i lotti attivi a magazzino e le rilevazioni effettuate nella sessione selezionata. I lotti caricati dopo la chiusura di una sessione storica sono evidenziati separatamente.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Codice Materiale</TableHead>
                          <TableHead>Descrizione</TableHead>
                          <TableHead>Lotto</TableHead>
                          <TableHead>Data Carico Lotto</TableHead>
                          <TableHead>UdM</TableHead>
                          <TableHead className="text-right">Giacenza Teorica SSoT</TableHead>
                          <TableHead className="text-right">Peso Teorico (KG)</TableHead>
                          <TableHead className="text-center">Stato Spunta Sessione</TableHead>
                          <TableHead className="text-right">Ultima Rilevazione (Sessione)</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredActiveLots.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={9} className="text-center py-10 text-muted-foreground">
                              Nessun lotto attivo trovato.
                            </TableCell>
                          </TableRow>
                        ) : (
                          filteredActiveLots.map((item) => {
                            const lotKey = `${item.materialId}::${item.normLotto}`;
                            const hasLotNote = Boolean(String(item.lotNote ?? '').trim());
                            return (
                              <TableRow
                                key={lotKey}
                                className={cn(
                                  hasLotNote &&
                                    'border-l-4 border-l-orange-400 bg-orange-500/[0.06] ring-1 ring-inset ring-orange-400/45'
                                )}
                              >
                                <TableCell className="font-bold font-mono">
                                  <div className="flex items-center gap-1.5">
                                    {renderMaterialTypeBadge(item.materialType)}
                                    <span>{item.materialCode}</span>
                                  </div>
                                </TableCell>
                                <TableCell className="max-w-[200px] truncate text-xs text-muted-foreground">
                                  {item.materialDescription}
                                </TableCell>
                                <TableCell className="font-mono font-semibold">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span>{item.lotto}</span>
                                    {hasLotNote ? (
                                      <button
                                        type="button"
                                        title={item.lotNote}
                                        onClick={() =>
                                          openNoteDialog({
                                            target: 'lot',
                                            materialId: item.materialId,
                                            materialCode: item.materialCode,
                                            lotto: item.lotto,
                                            currentNote: item.lotNote,
                                          })
                                        }
                                        className="inline-flex items-center gap-1 max-w-[170px] rounded-full border border-orange-400/80 bg-orange-500/15 px-2 py-0.5 text-[10px] font-sans font-semibold text-orange-800 dark:text-orange-200 hover:bg-orange-500/25 transition-colors"
                                      >
                                        <StickyNote className="h-3 w-3 shrink-0" />
                                        <span className="truncate">{item.lotNote}</span>
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        title="Aggiungi nota sul lotto"
                                        onClick={() =>
                                          openNoteDialog({
                                            target: 'lot',
                                            materialId: item.materialId,
                                            materialCode: item.materialCode,
                                            lotto: item.lotto,
                                            currentNote: '',
                                          })
                                        }
                                        className="inline-flex items-center justify-center rounded p-0.5 text-muted-foreground/50 hover:text-orange-600 hover:bg-orange-500/10 transition-colors"
                                      >
                                        <StickyNote className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell className="text-xs">
                                  <div className="flex items-center gap-1.5 font-mono">
                                    <Calendar className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                    <span>
                                      {formatLotLoadDateShort(item.lotLoadDate, item.lotLoadYear)}
                                    </span>
                                    {item.lotLoadYear && (
                                      <Badge variant="outline" className="text-[10px] px-1 py-0">
                                        {item.lotLoadYear}
                                      </Badge>
                                    )}
                                  </div>
                                  {item.ddt && (
                                    <div className="text-[10px] text-muted-foreground truncate max-w-[140px]">
                                      DDT: {item.ddt}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell className="uppercase text-xs font-bold">
                                  {item.uom}
                                </TableCell>
                                <TableCell className="text-right font-semibold">
                                  {formatDisplayStock(item.theoreticalUnits, item.uom)}
                                </TableCell>
                                <TableCell className="text-right text-xs text-muted-foreground">
                                  {formatDisplayStock(item.theoreticalWeightKg, 'kg')}
                                </TableCell>
                                <TableCell className="text-center">
                                  {item.scanStatus === 'SCANNED_APPROVED' ? (
                                    <Badge className="bg-emerald-600 hover:bg-emerald-700 text-white">
                                      BATTUTO / SCANSIONATO (Approvato)
                                    </Badge>
                                  ) : item.scanStatus === 'SCANNED_PENDING' ? (
                                    <Badge className="bg-amber-500 hover:bg-amber-600 text-white">
                                      BATTUTO / SCANSIONATO (In Attesa)
                                    </Badge>
                                  ) : item.scanStatus === 'POST_INVENTORY' ? (
                                    <Badge
                                      variant="outline"
                                      className="border-sky-500/50 text-sky-700 dark:text-sky-300 bg-sky-500/10"
                                    >
                                      Caricato dopo l&apos;inventario ({item.lotLoadYear || 2026})
                                    </Badge>
                                  ) : item.lotTemporalStatus === 'POST_SESSION_OPENED' ? (
                                    <Badge
                                      variant="outline"
                                      className="border-indigo-500/50 text-indigo-700 dark:text-indigo-300 bg-indigo-500/10"
                                    >
                                      Nuovo Arrivo DDT (Da Battere)
                                    </Badge>
                                  ) : (
                                    <Badge
                                      variant="outline"
                                      className="border-red-500/50 text-red-600 dark:text-red-400 bg-red-500/10"
                                    >
                                      NON SCANSIONATO (Da Battere)
                                    </Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-right text-xs">
                                  {item.latestRecord ? (
                                    <div>
                                      <span className="font-bold">
                                        {formatDisplayStock(
                                          item.latestRecord.countedUnits,
                                          item.latestRecord.uom
                                        )}
                                      </span>{' '}
                                      <span className="text-muted-foreground">
                                        da {item.latestRecord.operatorName}
                                      </span>
                                    </div>
                                  ) : (
                                    <span className="text-muted-foreground">---</span>
                                  )}
                                </TableCell>
                              </TableRow>
                            );
                          })
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            {/* TAB 2: RILEVAZIONI DA APPROVARE (CONFRONTO DELTA) */}
            <TabsContent value="pending_approvals">
              <Card>
                <CardHeader>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <CardTitle>
                        Rilevazioni Operatori ({selectedSession?.name}) — Confronto Delta SSoT
                      </CardTitle>
                      <CardDescription>
                        Verifica la differenza tra Giacenza Teorica Live e Rilevato Operatore prima di consolidare nel Ledger.
                      </CardDescription>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <div className="flex rounded-lg border p-1 bg-muted/40">
                        <Button
                          size="sm"
                          variant={statusFilter === 'pending' ? 'default' : 'ghost'}
                          onClick={() => setStatusFilter('pending')}
                          className="h-8 text-xs"
                        >
                          Da Approvare ({kpiStats.pendingApprovals})
                        </Button>
                        <Button
                          size="sm"
                          variant={statusFilter === 'approved' ? 'default' : 'ghost'}
                          onClick={() => setStatusFilter('approved')}
                          className="h-8 text-xs"
                        >
                          Approvate
                        </Button>
                        <Button
                          size="sm"
                          variant={statusFilter === 'all' ? 'default' : 'ghost'}
                          onClick={() => setStatusFilter('all')}
                          className="h-8 text-xs"
                        >
                          Tutte ({sessionEvaluated.recordsForTab2.length})
                        </Button>
                      </div>

                      {selectedRecordIds.length > 0 && !isReadOnlySelected && (
                        <div className="flex items-center gap-2 flex-wrap">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setIsConfirmBulkRejectOpen(true)}
                            disabled={isMutating}
                            className="border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive"
                          >
                            <X className="mr-1.5 h-4 w-4" />
                            Rifiuta Selezionate ({selectedRecordIds.length})
                          </Button>

                          <Button
                            size="sm"
                            onClick={handleApproveBatch}
                            disabled={isMutating || approvableSelectedIds.length === 0}
                            title={
                              approvableSelectedIds.length === 0
                                ? 'Le righe selezionate richiedono un fattore di conversione prima di poter essere approvate'
                                : 'Approva le rilevazioni pronte selezionate'
                            }
                            className="bg-emerald-600 hover:bg-emerald-700 text-white"
                          >
                            {isMutating ? (
                              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            ) : (
                              <CheckCheck className="mr-2 h-4 w-4" />
                            )}
                            Approva Selezionate ({approvableSelectedIds.length})
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10">
                            {!isReadOnlySelected && (
                              <Checkbox
                                checked={
                                  pendingRecordsInView.length > 0 &&
                                  selectedRecordIds.length === pendingRecordsInView.length
                                }
                                onCheckedChange={(checked) => {
                                  if (checked) {
                                    setSelectedRecordIds(pendingRecordsInView.map((r) => r.id));
                                  } else {
                                    setSelectedRecordIds([]);
                                  }
                                }}
                              />
                            )}
                          </TableHead>
                          <TableHead>Data Rilevazione / Operatore</TableHead>
                          <TableHead>Codice Materiale</TableHead>
                          <TableHead>Lotto & Data Carico</TableHead>
                          <TableHead>UdM</TableHead>
                          <TableHead className="text-right">Giacenza Teorica</TableHead>
                          <TableHead className="text-right">
                            Rilevato Operatore (Netto + Tara)
                          </TableHead>
                          <TableHead className="text-center">Delta (+ / -)</TableHead>
                          <TableHead className="text-center">Stato</TableHead>
                          <TableHead className="text-right">Azioni SSoT</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredRecords.length === 0 ? (
                          <TableRow>
                            <TableCell
                              colSpan={10}
                              className="text-center py-10 text-muted-foreground"
                            >
                              Nessuna rilevazione presente in &ldquo;{selectedSession?.name}&rdquo; per il filtro selezionato.
                            </TableCell>
                          </TableRow>
                        ) : (
                          filteredRecords.map((rec) => {
                            const isPending = rec.status === 'pending';
                            const isApproved = rec.status === 'approved';
                            const delta = rec.liveDeltaUnits;
                            const rowHighlight =
                              rec.missingConversionFactor || delta === null
                                ? 'bg-amber-500/10'
                                : Math.abs(delta) <= 0.0001
                                  ? 'bg-blue-500/5'
                                  : delta > 0
                                    ? 'bg-emerald-500/5'
                                    : 'bg-red-500/5';

                            const factorLabel = rec.uom === 'mt' ? 'kg/mt' : 'kg/pz';
                            const hasOperatorNote = Boolean(String(rec.operatorNote ?? '').trim());

                            return (
                              <TableRow
                                key={rec.id}
                                className={cn(
                                  rowHighlight,
                                  hasOperatorNote &&
                                    'border-l-4 border-l-orange-400 bg-orange-500/[0.07] ring-1 ring-inset ring-orange-400/50'
                                )}
                              >
                                <TableCell>
                                  <Checkbox
                                    disabled={!isPending || isReadOnlySelected}
                                    checked={selectedRecordIds.includes(rec.id)}
                                    onCheckedChange={(checked) => {
                                      setSelectedRecordIds((prev) =>
                                        checked
                                          ? [...prev, rec.id]
                                          : prev.filter((id) => id !== rec.id)
                                      );
                                    }}
                                  />
                                </TableCell>
                                <TableCell className="text-xs">
                                  <div className="font-medium">
                                    {formatSafeDate(rec.recordedAt)}
                                  </div>
                                  <div className="text-muted-foreground">{rec.operatorName || '---'}</div>
                                  {rec.sessionName && (
                                    <div className="text-[10px] text-primary font-medium mt-0.5">
                                      {rec.sessionName}
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    {renderMaterialTypeBadge(rec.materialType)}
                                    <span className="font-bold font-mono">{rec.materialCode || 'N/D'}</span>
                                    {(() => {
                                      const pairKey = buildInventoryPairKey(rec.materialCode, rec.lotto);
                                      const dupCount =
                                        isPending
                                          ? (pendingDuplicateCounts.get(pairKey) ?? 0)
                                          : tab2QuickFilter === 'duplicates'
                                            ? (tab2DuplicateCounts.get(pairKey) ?? 0)
                                            : 0;
                                      if (dupCount <= 1) return null;
                                      return (
                                        <Badge
                                          variant="outline"
                                          title={`Coppia ${rec.materialCode} + ${rec.lotto} presente ${dupCount} volte tra le rilevazioni`}
                                          className="text-[10px] px-1.5 py-0 h-5 border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-semibold"
                                        >
                                          {dupCount}x Doppia battuta
                                        </Badge>
                                      );
                                    })()}
                                  </div>
                                  <div className="text-xs text-muted-foreground truncate max-w-[180px]">
                                    {rec.materialDescription}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="font-mono font-bold">{rec.lotto || 'SENZA_LOTTO'}</span>
                                    {hasOperatorNote ? (
                                      <button
                                        type="button"
                                        title={rec.operatorNote}
                                        onClick={() =>
                                          openNoteDialog({
                                            target: 'record',
                                            recordId: rec.id,
                                            recordStatus: rec.status,
                                            materialId: rec.materialId,
                                            materialCode: rec.materialCode || 'N/D',
                                            lotto: rec.lotto || 'SENZA_LOTTO',
                                            currentNote: rec.operatorNote,
                                          })
                                        }
                                        className="inline-flex items-center gap-1 max-w-[180px] rounded-full border border-orange-400/80 bg-orange-500/15 px-2 py-0.5 text-[10px] font-sans font-semibold text-orange-800 dark:text-orange-200 hover:bg-orange-500/25 transition-colors"
                                      >
                                        <StickyNote className="h-3 w-3 shrink-0" />
                                        <span className="truncate">{rec.operatorNote}</span>
                                      </button>
                                    ) : (
                                      !isReadOnlySelected && (
                                        <button
                                          type="button"
                                          title="Aggiungi nota segnalazione"
                                          onClick={() =>
                                            openNoteDialog({
                                              target: 'record',
                                              recordId: rec.id,
                                              recordStatus: rec.status,
                                              materialId: rec.materialId,
                                              materialCode: rec.materialCode || 'N/D',
                                              lotto: rec.lotto || 'SENZA_LOTTO',
                                              currentNote: '',
                                            })
                                          }
                                          className="inline-flex items-center justify-center rounded p-0.5 text-muted-foreground/50 hover:text-orange-600 hover:bg-orange-500/10 transition-colors"
                                        >
                                          <StickyNote className="h-3.5 w-3.5" />
                                        </button>
                                      )
                                    )}
                                  </div>
                                  <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                                    <Calendar className="h-3 w-3" />
                                    Carico: {formatLotLoadDateShort(rec.lotLoadDate, rec.lotLoadYear)}
                                  </div>
                                </TableCell>
                                <TableCell className="uppercase font-bold text-xs">
                                  {rec.uom || 'kg'}
                                </TableCell>
                                <TableCell className="text-right font-mono font-semibold">
                                  {formatDisplayStock(
                                    Number(rec.liveTheoreticalUnits || 0),
                                    (rec.uom || 'kg') as any
                                  )}
                                </TableCell>
                                <TableCell className="text-right">
                                  {rec.missingConversionFactor ? (
                                    <>
                                      <div className="font-bold text-amber-600 dark:text-amber-400 text-xs">
                                        In attesa fattore
                                      </div>
                                      <div className="text-[11px] text-muted-foreground">
                                        Lordo: {Number(rec.grossWeight || 0).toFixed(2)} kg | Tara:{' '}
                                        {Number(rec.tareWeight || 0).toFixed(2)} kg | Netto:{' '}
                                        {Number(rec.netWeight || 0).toFixed(2)} kg
                                      </div>
                                      <div className="mt-1 flex justify-end">
                                        <Badge
                                          variant="outline"
                                          className="border-amber-500/70 bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[10px] gap-1 font-semibold"
                                        >
                                          <AlertTriangle className="h-3 w-3" />
                                          ⚠ MANCA FATTORE ({factorLabel})
                                        </Badge>
                                      </div>
                                    </>
                                  ) : rec.isDirectCount ? (
                                    <>
                                      <div className="font-bold font-mono text-primary">
                                        {formatDisplayStock(
                                          Number(rec.countedUnits || 0),
                                          (rec.uom || 'kg') as any
                                        )}
                                      </div>
                                      <div className="text-[11px] text-muted-foreground">
                                        Conteggio diretto ({(rec.uom || 'kg').toUpperCase()})
                                        {rec.hasWeightEstimate && Number(rec.netWeight || 0) > 0
                                          ? ` | ≈ ${Number(rec.netWeight).toFixed(2)} kg stimati`
                                          : ''}
                                      </div>
                                    </>
                                  ) : (
                                    <>
                                      <div className="font-bold font-mono text-primary">
                                        {formatDisplayStock(
                                          Number(rec.countedUnits || 0),
                                          (rec.uom || 'kg') as any
                                        )}
                                      </div>
                                      <div className="text-[11px] text-muted-foreground">
                                        Lordo: {Number(rec.grossWeight || 0).toFixed(2)} kg | Tara:{' '}
                                        {Number(rec.tareWeight || 0).toFixed(2)} kg | Netto:{' '}
                                        {Number(rec.netWeight || 0).toFixed(2)} kg
                                        {rec.uom !== 'kg' && rec.appliedFactor > 0
                                          ? ` (÷ ${rec.appliedFactor} ${factorLabel})`
                                          : ''}
                                      </div>
                                    </>
                                  )}
                                  {rec.packagingChanged && (
                                    <div className="mt-1 flex justify-end">
                                      <Badge
                                        variant="outline"
                                        className="border-sky-500/60 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-[10px] gap-1 font-semibold"
                                      >
                                        <Archive className="h-3 w-3" />
                                        Imballo: {rec.previousTareName || 'Nessuna Tara'} →{' '}
                                        {rec.tareName || 'Nessuna Tara'}
                                      </Badge>
                                    </div>
                                  )}
                                  {rec.isAnomaly && !rec.missingConversionFactor && (
                                    <div className="mt-1 flex justify-end">
                                      <Badge
                                        variant="outline"
                                        className="border-amber-500/60 bg-amber-500/10 text-amber-700 dark:text-amber-400 text-[10px] gap-1"
                                      >
                                        <AlertTriangle className="h-3 w-3" />
                                        {rec.anomalyReason || 'Anomalia dato storico'}
                                      </Badge>
                                    </div>
                                  )}
                                </TableCell>
                                <TableCell className="text-center">
                                  {rec.missingConversionFactor || delta === null ? (
                                    <Badge
                                      variant="outline"
                                      className="border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-semibold"
                                    >
                                      Da convertire
                                    </Badge>
                                  ) : (
                                    renderDeltaBadge(delta, rec.uom)
                                  )}
                                </TableCell>
                                <TableCell className="text-center">
                                  {isPending && (
                                    <Badge variant="secondary">In Attesa</Badge>
                                  )}
                                  {isApproved && (
                                    <Badge className="bg-emerald-600 text-white">Approvato</Badge>
                                  )}
                                  {rec.status === 'rejected' && (
                                    <Badge variant="destructive">Rifiutato</Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-right">
                                  {isReadOnlySelected ? (
                                    <span className="text-xs text-muted-foreground italic">
                                      Sola lettura
                                    </span>
                                  ) : (
                                    <div className="flex items-center justify-end gap-1.5">
                                      {isPending && (
                                        <>
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => openEditPendingDialog(rec)}
                                            disabled={isMutating}
                                            title="Modifica rilevazione o inserisci fattore mancante"
                                            className="h-8 px-2"
                                          >
                                            <Pencil className="h-3.5 w-3.5" />
                                          </Button>
                                          <Button
                                            size="sm"
                                            onClick={() => handleApproveSingle(rec.id)}
                                            disabled={isMutating || Boolean(rec.missingConversionFactor)}
                                            title={
                                              rec.missingConversionFactor
                                                ? `Impossibile approvare senza fattore ${factorLabel}. Clicca Modifica per inserirlo.`
                                                : 'Approva e consolida nel Ledger SSoT'
                                            }
                                            className="bg-emerald-600 hover:bg-emerald-700 text-white h-8 disabled:opacity-40"
                                          >
                                            <Check className="mr-1 h-3.5 w-3.5" />
                                            Approva
                                          </Button>
                                          <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => handleRejectRecord(rec.id)}
                                            disabled={isMutating}
                                            className="text-destructive hover:text-destructive h-8"
                                          >
                                            <X className="h-3.5 w-3.5" />
                                          </Button>
                                        </>
                                      )}
                                      {isApproved && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          onClick={() => handleRevertRecord(rec.id)}
                                          disabled={isMutating}
                                          className="h-8 text-amber-600 border-amber-500/40 hover:bg-amber-500/10"
                                        >
                                          <RotateCcw className="mr-1 h-3.5 w-3.5" />
                                          Storna SSoT
                                        </Button>
                                      )}
                                    </div>
                                  )}
                                </TableCell>
                              </TableRow>
                            );
                          })
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            {/* TAB 3: LOTTI NON BATTUTI (CACCIA AI FANTASMI) */}
            <TabsContent value="unscanned_lots">
              <Card>
                <CardHeader>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <CardTitle className="flex items-center gap-2 text-red-600 dark:text-red-400">
                        <Ghost className="h-5 w-5" />
                        Lotti Non Battuti nella Sessione ({selectedSession?.name})
                      </CardTitle>
                      <CardDescription>
                        Lotti con giacenza &gt; 0 non scansionati nella sessione selezionata. I lotti caricati dopo la chiusura di una sessione storica (es. lotti 2026 rispetto all&apos;inventario 2025) sono automaticamente esclusi.
                      </CardDescription>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!selectedSession?.isVirtual && selectedSessionStatus !== 'CLOSED' && (
                        <div className="flex rounded-lg border p-1 bg-muted/40">
                          <Button
                            size="sm"
                            variant={ghostSubFilter === 'all' ? 'default' : 'ghost'}
                            onClick={() => setGhostSubFilter('all')}
                            className="h-8 text-xs"
                          >
                            Tutti ({sessionEvaluated.unscannedLots.length})
                          </Button>
                          <Button
                            size="sm"
                            variant={ghostSubFilter === 'pre_existing' ? 'default' : 'ghost'}
                            onClick={() => setGhostSubFilter('pre_existing')}
                            className="h-8 text-xs"
                          >
                            Pre-esistenti all&apos;apertura
                          </Button>
                          <Button
                            size="sm"
                            variant={ghostSubFilter === 'post_opened' ? 'default' : 'ghost'}
                            onClick={() => setGhostSubFilter('post_opened')}
                            className="h-8 text-xs"
                          >
                            Nuovi Arrivi DDT
                          </Button>
                        </div>
                      )}

                      {selectedUnscannedKeys.length > 0 && !isReadOnlySelected && (
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={isMutating}
                          onClick={() => {
                            const chosen = filteredUnscannedLots
                              .filter((l) =>
                                selectedUnscannedKeys.includes(
                                  `${l.materialId}::${l.normLotto}`
                                )
                              )
                              .map((l) => ({
                                materialId: l.materialId,
                                materialCode: l.materialCode,
                                lotto: l.lotto,
                                theoreticalUnits: l.theoreticalUnits,
                                uom: l.uom,
                              }));
                            setLotsPendingWriteOff(chosen);
                          }}
                        >
                          <Trash2 className="mr-2 h-4 w-4" />
                          Scarica Lotti Non Presenti Selezionati ({selectedUnscannedKeys.length})
                        </Button>
                      )}
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  {selectedSessionScope === 'PARTIAL' && !selectedSession.isVirtual && (
                    <Alert className="border-amber-500/60 bg-amber-500/10 text-amber-900 dark:text-amber-200">
                      <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                      <AlertTitle>Inventario Parziale / Secondario</AlertTitle>
                      <AlertDescription>
                        È normale che gli altri lotti risultino non battuti. Usa l&apos;azzeramento solo sui lotti effettivamente verificati.
                      </AlertDescription>
                    </Alert>
                  )}
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-10">
                            {!isReadOnlySelected && (
                              <Checkbox
                                checked={
                                  filteredUnscannedLots.length > 0 &&
                                  selectedUnscannedKeys.length === filteredUnscannedLots.length
                                }
                                onCheckedChange={(checked) => {
                                  if (checked) {
                                    setSelectedUnscannedKeys(
                                      filteredUnscannedLots.map(
                                        (l) => `${l.materialId}::${l.normLotto}`
                                      )
                                    );
                                  } else {
                                    setSelectedUnscannedKeys([]);
                                  }
                                }}
                              />
                            )}
                          </TableHead>
                          <TableHead>Codice Materiale</TableHead>
                          <TableHead>Descrizione</TableHead>
                          <TableHead>Lotto Non Battuto</TableHead>
                          <TableHead>Data Carico Lotto</TableHead>
                          <TableHead>Origine Temporale</TableHead>
                          <TableHead>Ultimo Inventario</TableHead>
                          <TableHead>UdM</TableHead>
                          <TableHead className="text-right">Giacenza Teorica a Sistema</TableHead>
                          <TableHead className="text-right">Peso Teorico (KG)</TableHead>
                          <TableHead className="text-right">Azione Rapida</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredUnscannedLots.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={11} className="text-center py-10 text-muted-foreground">
                              Ottimo! Nessun lotto non battuto per la campagna e il filtro selezionati.
                            </TableCell>
                          </TableRow>
                        ) : (
                          filteredUnscannedLots.map((lot) => {
                            const key = `${lot.materialId}::${lot.normLotto}`;
                            const lastInv =
                              data?.lastInventoryByLot?.[
                              buildMaterialLotKey(lot.materialCode, lot.lotto)
                              ] || null;
                            const hasLotNote = Boolean(String(lot.lotNote ?? '').trim());
                            return (
                              <TableRow
                                key={key}
                                className={cn(
                                  hasLotNote &&
                                    'border-l-4 border-l-orange-400 bg-orange-500/[0.06] ring-1 ring-inset ring-orange-400/45'
                                )}
                              >
                                <TableCell>
                                  <Checkbox
                                    disabled={isReadOnlySelected}
                                    checked={selectedUnscannedKeys.includes(key)}
                                    onCheckedChange={(checked) => {
                                      setSelectedUnscannedKeys((prev) =>
                                        checked
                                          ? [...prev, key]
                                          : prev.filter((k) => k !== key)
                                      );
                                    }}
                                  />
                                </TableCell>
                                <TableCell className="font-bold font-mono">
                                  <div className="flex items-center gap-1.5">
                                    {renderMaterialTypeBadge(lot.materialType)}
                                    <span>{lot.materialCode}</span>
                                  </div>
                                </TableCell>
                                <TableCell className="max-w-[200px] truncate text-xs text-muted-foreground">
                                  {lot.materialDescription}
                                </TableCell>
                                <TableCell className="font-mono font-bold text-red-600 dark:text-red-400">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span>{lot.lotto}</span>
                                    {hasLotNote ? (
                                      <button
                                        type="button"
                                        title={lot.lotNote}
                                        onClick={() =>
                                          openNoteDialog({
                                            target: 'lot',
                                            materialId: lot.materialId,
                                            materialCode: lot.materialCode,
                                            lotto: lot.lotto,
                                            currentNote: lot.lotNote,
                                          })
                                        }
                                        className="inline-flex items-center gap-1 max-w-[170px] rounded-full border border-orange-400/80 bg-orange-500/15 px-2 py-0.5 text-[10px] font-sans font-semibold text-orange-800 dark:text-orange-200 hover:bg-orange-500/25 transition-colors"
                                      >
                                        <StickyNote className="h-3 w-3 shrink-0" />
                                        <span className="truncate">{lot.lotNote}</span>
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        title="Aggiungi nota sul lotto"
                                        onClick={() =>
                                          openNoteDialog({
                                            target: 'lot',
                                            materialId: lot.materialId,
                                            materialCode: lot.materialCode,
                                            lotto: lot.lotto,
                                            currentNote: '',
                                          })
                                        }
                                        className="inline-flex items-center justify-center rounded p-0.5 text-muted-foreground/50 hover:text-orange-600 hover:bg-orange-500/10 transition-colors"
                                      >
                                        <StickyNote className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell className="text-xs font-mono">
                                  <div className="flex items-center gap-1.5">
                                    <Calendar className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                    <span>
                                      {formatLotLoadDateShort(lot.lotLoadDate, lot.lotLoadYear)}
                                    </span>
                                    {lot.lotLoadYear && (
                                      <Badge variant="outline" className="text-[10px] px-1 py-0">
                                        {lot.lotLoadYear}
                                      </Badge>
                                    )}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  {lot.lotTemporalStatus === 'POST_SESSION_OPENED' ? (
                                    <Badge
                                      variant="outline"
                                      className="border-indigo-500/50 text-indigo-700 dark:text-indigo-300 bg-indigo-500/10 text-[11px]"
                                    >
                                      Nuovo Arrivo DDT (Post-Apertura)
                                    </Badge>
                                  ) : (
                                    <Badge
                                      variant="outline"
                                      className="border-amber-500/50 text-amber-700 dark:text-amber-300 bg-amber-500/10 text-[11px]"
                                    >
                                      Pre-esistente (Da Battere / Fantasma)
                                    </Badge>
                                  )}
                                </TableCell>
                                <TableCell className="text-xs">
                                  {lastInv ? (
                                    <div className="space-y-0.5">
                                      <div className="font-medium text-foreground">
                                        {formatShortDateOnly(lastInv.date)} · {lastInv.sessionName}
                                      </div>
                                      <div className="text-[11px] text-muted-foreground font-mono">
                                        Q.tà: {formatDisplayStock(lastInv.quantity, (lastInv.uom || lot.uom) as any)}
                                      </div>
                                    </div>
                                  ) : (
                                    <span className="text-muted-foreground/70 italic">
                                      Mai inventariato
                                    </span>
                                  )}
                                </TableCell>
                                <TableCell className="uppercase text-xs font-bold">
                                  {lot.uom}
                                </TableCell>
                                <TableCell className="text-right font-mono font-bold">
                                  {formatDisplayStock(lot.theoreticalUnits, lot.uom)}
                                </TableCell>
                                <TableCell className="text-right text-xs text-muted-foreground">
                                  {formatDisplayStock(lot.theoreticalWeightKg, 'kg')}
                                </TableCell>
                                <TableCell className="text-right">
                                  {isReadOnlySelected ? (
                                    <span className="text-xs text-muted-foreground italic">
                                      Sola lettura
                                    </span>
                                  ) : (
                                    <Button
                                      size="sm"
                                      variant="destructive"
                                      disabled={isMutating}
                                      onClick={() =>
                                        setLotsPendingWriteOff([
                                          {
                                            materialId: lot.materialId,
                                            materialCode: lot.materialCode,
                                            lotto: lot.lotto,
                                            theoreticalUnits: lot.theoreticalUnits,
                                            uom: lot.uom,
                                          },
                                        ])
                                      }
                                    >
                                      Scarica Lotto Non Presente (Porta a 0)
                                    </Button>
                                  )}
                                </TableCell>
                              </TableRow>
                            );
                          })
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}

      {/* Dialog "+ Apri Nuova Sessione Inventario" (Zero Danni) */}
      <Dialog open={isOpenSessionModalOpen} onOpenChange={setIsOpenSessionModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apri Nuova Campagna di Inventario</DialogTitle>
            <DialogDescription>
              Apre la scheda inventario agli operatori con conteggi a 0 e isolamento completo dallo storico precedente.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-300">
              <strong>Garanzia Zero Danni SSoT:</strong> La nuova campagna parte sempre da 0 rilevazioni senza toccare alcuna giacenza o lotto a magazzino.
            </div>

            {reviewSessionWarning && (
              <Alert className="border-amber-500/50 bg-amber-500/10 text-amber-900 dark:text-amber-200">
                <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <AlertTitle className="text-xs font-bold">Campagna in Revisione ancora aperta</AlertTitle>
                <AlertDescription className="text-xs">
                  La campagna precedente &ldquo;{reviewSessionWarning.name}&rdquo; è ancora in stato <strong>In Revisione</strong>. Ricorda di chiuderla &amp; archiviarla una volta approvate le rilevazioni.
                </AlertDescription>
              </Alert>
            )}

            <div className="space-y-2">
              <Label htmlFor="session-name">Nome Campagna</Label>
              <Input
                id="session-name"
                value={newSessionName}
                onChange={(e) => setNewSessionName(e.target.value)}
                placeholder="Es. Inventario Dicembre 2026"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="session-scope">Tipo Campagna</Label>
              <Select
                value={newSessionScope}
                onValueChange={(val) =>
                  setNewSessionScope(val === 'PARTIAL' ? 'PARTIAL' : 'FULL')
                }
              >
                <SelectTrigger id="session-scope">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="FULL">Inventario Totale</SelectItem>
                  <SelectItem value="PARTIAL">Inventario Parziale / Secondario</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                {newSessionScope === 'FULL'
                  ? 'Totale: verifica completa del magazzino; i lotti non battuti vengono evidenziati in Tab 3.'
                  : 'Parziale / Secondario: conteggio mirato su famiglie o reparti specifici; la Tab 3 mostra un avviso per evitare azzeramenti impropri.'}
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="session-notes">Note (Opzionale)</Label>
              <Input
                id="session-notes"
                value={newSessionNotes}
                onChange={(e) => setNewSessionNotes(e.target.value)}
                placeholder="Es. Verifica fine anno o controllo cavi rame"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setIsOpenSessionModalOpen(false)}
              disabled={isMutating}
            >
              Annulla
            </Button>
            <Button
              onClick={handleOpenNewSession}
              disabled={isMutating || !newSessionName.trim()}
            >
              {isMutating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Apri Campagna agli Operatori
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog Conferma "Chiudi & Archivia Inventario" */}
      <AlertDialog
        open={isArchiveModalOpen}
        onOpenChange={(open) => {
          setIsArchiveModalOpen(open);
          if (!open) setForceArchiveWithPending(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Chiudere e archiviare &ldquo;{selectedSession?.name}&rdquo;?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm">
                <p>
                  Una volta archiviata, la campagna passerà in <strong>Sola Lettura definitiva</strong> (nessuna modifica, approvazione o storno consentiti).
                </p>
                <label className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3 text-xs cursor-pointer select-none">
                  <Checkbox
                    checked={autoBackupOnArchive}
                    onCheckedChange={(checked) => setAutoBackupOnArchive(Boolean(checked))}
                  />
                  <span className="font-medium text-foreground">
                    Scarica automaticamente il backup Excel (.xlsx) alla chiusura
                  </span>
                </label>
                {pendingCountInSelectedSession > 0 && (
                  <div className="rounded-lg border border-amber-500/60 bg-amber-500/10 p-3 space-y-2 text-amber-900 dark:text-amber-200 text-xs">
                    <p className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                      Attenzione: ci sono ancora {pendingCountInSelectedSession} rilevazioni &ldquo;Da Approvare&rdquo;!
                    </p>
                    <p>
                      Ti consigliamo di approvare o rifiutare tutte le righe pendenti in Tab 2 prima di archiviare la campagna.
                    </p>
                    <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
                      <Checkbox
                        checked={forceArchiveWithPending}
                        onCheckedChange={(checked) => setForceArchiveWithPending(Boolean(checked))}
                        className="mt-0.5"
                      />
                      <span>
                        Archivia comunque lasciando {pendingCountInSelectedSession} rilevazioni pendenti non consolidate
                      </span>
                    </label>
                  </div>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isMutating}>Annulla</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleArchiveCurrentSession}
              disabled={
                isMutating || (pendingCountInSelectedSession > 0 && !forceArchiveWithPending)
              }
            >
              {isMutating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Chiudi &amp; Archivia Inventario
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dialog di Conferma Scarico Lotti Non Battuti */}
      <AlertDialog
        open={lotsPendingWriteOff.length > 0}
        onOpenChange={(open) => {
          if (!open) setLotsPendingWriteOff([]);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Conferma Scarico Lotti Non Presenti (Porta a 0)
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm">
                <p>
                  Stai per azzerare nel Ledger SSoT{' '}
                  <span className="font-bold">{lotsPendingWriteOff.length}</span>{' '}
                  {lotsPendingWriteOff.length === 1 ? 'lotto non battuto' : 'lotti non battuti'}.
                  Verrà generato un record tracciato con Q rilevata = 0 e un movimento di scarico{' '}
                  <code>RETTIFICA_INVENTARIO</code> in <code>materialWithdrawals</code> (reversibile tramite Storno).
                </p>
                <div className="max-h-40 overflow-y-auto rounded border p-2 bg-muted/40 space-y-1 font-mono text-xs">
                  {lotsPendingWriteOff.map((l, i) => (
                    <div key={i} className="flex justify-between">
                      <span>
                        {l.materialCode} — Lotto {l.lotto}
                      </span>
                      <span className="text-red-600 font-bold">
                        -{l.theoreticalUnits} {l.uom.toUpperCase()} &rarr; 0
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isMutating}>Annulla</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmWriteOffLots}
              disabled={isMutating}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isMutating ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : null}
              Conferma e Porta a 0
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dialog Conferma Rifiuto Massivo Rilevazioni Pendenti (FASE 106-BIS) */}
      <AlertDialog
        open={isConfirmBulkRejectOpen}
        onOpenChange={setIsConfirmBulkRejectOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confermi il rifiuto massivo delle rilevazioni selezionate?</AlertDialogTitle>
            <AlertDialogDescription>
              Stai per marcare come <strong>Rifiutate</strong>{' '}
              <strong>{selectedRecordIds.length}</strong> rilevazioni selezionate.
              Eventuali righe già approvate verranno ignorate e{' '}
              <strong>nessuna giacenza o lotto a magazzino verrà modificato</strong>.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isMutating}>Annulla</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleRejectBatch}
              disabled={isMutating}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isMutating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Rifiuta Selezionate ({selectedRecordIds.length})
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dialog Modifica Riga Pendente + Sblocco Rapido Fattore Materiale (FASE 106-BIS) */}
      <Dialog
        open={Boolean(editingPendingRecord)}
        onOpenChange={(open) => {
          if (!open && !isMutating) setEditingPendingRecord(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Pencil className="h-5 w-5 text-primary" />
              Modifica Rilevazione Pendente
            </DialogTitle>
            <DialogDescription>
              Correggi lotto, unità, peso lordo/quantità, tara oppure sblocca il fattore di conversione anagrafico prima di approvare.
            </DialogDescription>
          </DialogHeader>

          {editingPendingRecord && (
            <div className="space-y-4 py-2">
              <div className="rounded-lg border bg-muted/40 p-3 flex items-center justify-between gap-2">
                <div>
                  <div className="font-mono font-bold text-sm">
                    {editingPendingRecord.materialCode}
                  </div>
                  <div className="text-xs text-muted-foreground line-clamp-1">
                    {editingPendingRecord.materialDescription}
                  </div>
                </div>
                <Badge className="uppercase">{editingPendingRecord.uom}</Badge>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="edit-pending-lotto">Codice Lotto</Label>
                <Input
                  id="edit-pending-lotto"
                  value={editLotto}
                  onChange={(e) => setEditLotto(e.target.value)}
                  placeholder="Es. L2026-01 (lascia vuoto per SENZA_LOTTO)"
                />
              </div>

              <div className="space-y-1.5">
                <Label>Unità Inserita</Label>
                <div
                  className={cn(
                    'grid gap-2',
                    getAllowedInventoryInputUnits(editingPendingRecord.uom).length === 1
                      ? 'grid-cols-1'
                      : 'grid-cols-2'
                  )}
                >
                  {getAllowedInventoryInputUnits(editingPendingRecord.uom).map((u) => (
                    <Button
                      key={u}
                      type="button"
                      size="sm"
                      variant={editInputUnit === u ? 'default' : 'outline'}
                      onClick={() => {
                        setEditInputUnit(u);
                      }}
                      className="uppercase font-bold"
                    >
                      {u.toUpperCase()}
                      {u === editingPendingRecord.uom ? ' (Diretto)' : ' (Pesatura KG)'}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="edit-pending-qty">
                    {editInputUnit === 'kg'
                      ? 'Peso Lordo (KG)'
                      : `Quantità (${editInputUnit.toUpperCase()})`}
                  </Label>
                  <Input
                    id="edit-pending-qty"
                    type="number"
                    step="any"
                    min="0"
                    value={editInputQuantity}
                    onChange={(e) => setEditInputQuantity(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="edit-pending-packaging">
                      {editInputUnit === 'kg' ? 'Tara (Imballo)' : 'Imballo / Tara Lotto'}
                    </Label>
                    {editHasFilteredPackaging && (
                      <button
                        type="button"
                        onClick={() => setShowAllEditPackaging((prev) => !prev)}
                        className="text-[11px] text-primary hover:underline"
                      >
                        {showAllEditPackaging ? 'Solo compatibili' : 'Mostra tutti'}
                      </button>
                    )}
                  </div>
                  <Select value={editPackagingId} onValueChange={setEditPackagingId}>
                    <SelectTrigger id="edit-pending-packaging">
                      <SelectValue placeholder="Seleziona tara..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Nessuna Tara (0.000 kg)</SelectItem>
                      {editDisplayedPackagingItems.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name} ({p.weightKg.toFixed(3)} kg)
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {editPackagingChangePreview?.packagingChanged && (
                <div className="rounded-lg border border-sky-500/50 bg-sky-500/10 px-3 py-2 flex items-center justify-between gap-2 flex-wrap text-xs text-sky-800 dark:text-sky-200">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Archive className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                    <span>
                      Cambio Imballo:{' '}
                      <span className="font-mono">{editPackagingChangePreview.previousTareName}</span> →{' '}
                      <span className="font-mono underline">
                        {editPackagingChangePreview.newTareName}
                      </span>
                    </span>
                  </div>
                </div>
              )}

              {(editingPendingRecord.uom === 'mt' || editingPendingRecord.uom === 'n') &&
                editInputUnit === 'kg' && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label
                        htmlFor="edit-material-factor"
                        className="text-xs font-semibold text-amber-900 dark:text-amber-300"
                      >
                        Sblocco Rapido Fattore Anagrafica ({editingPendingRecord.uom === 'mt' ? 'kg/mt' : 'kg/pz'})
                      </Label>
                      {(!editMaterialFactor || Number(editMaterialFactor.replace(',', '.')) <= 0) && (
                        <Badge
                          variant="outline"
                          className="border-amber-500 text-amber-700 dark:text-amber-300 text-[10px]"
                        >
                          Fattore mancante
                        </Badge>
                      )}
                    </div>
                    <Input
                      id="edit-material-factor"
                      type="number"
                      step="any"
                      min="0"
                      value={editMaterialFactor}
                      onChange={(e) => setEditMaterialFactor(e.target.value)}
                      placeholder={
                        editingPendingRecord.uom === 'mt'
                          ? 'Es. 0.250 (kg per metro)'
                          : 'Es. 0.045 (kg per pezzo)'
                      }
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Salvando un valore &gt; 0 verrà aggiornata anche l&apos;anagrafica di{' '}
                      <strong>{editingPendingRecord.materialCode}</strong> sbloccando tutte le sue rilevazioni parcheggiate.
                    </p>
                  </div>
                )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="edit-pending-operator-note" className="flex items-center gap-1.5">
                    <StickyNote className="h-3.5 w-3.5 text-orange-500" />
                    Note segnalazione (opzionale)
                  </Label>
                  {editOperatorNote.length > 0 && (
                    <span className="text-[11px] text-muted-foreground font-mono">
                      {editOperatorNote.length}/500
                    </span>
                  )}
                </div>
                <Textarea
                  id="edit-pending-operator-note"
                  rows={2}
                  maxLength={500}
                  value={editOperatorNote}
                  onChange={(e) => setEditOperatorNote(e.target.value)}
                  placeholder="Es. attenzione spezzoni irregolari, spezzoni generici..."
                  className="min-h-[56px] resize-none text-sm"
                />
              </div>

              {editPreviewMetrics?.hasNegativeNetWarning && (
                <Alert variant="destructive">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>Peso Netto Negativo</AlertTitle>
                  <AlertDescription>
                    Il peso lordo inserito è inferiore alla tara selezionata.
                  </AlertDescription>
                </Alert>
              )}

              <div className="rounded-lg border bg-muted/30 p-3 grid grid-cols-3 gap-3 text-center">
                <div>
                  <span className="text-[11px] text-muted-foreground block">
                    Giacenza Rilevata
                  </span>
                  <span className="font-bold font-mono text-sm text-primary">
                    {!editPreviewMetrics
                      ? '---'
                      : editPreviewMetrics.missingConversionFactor
                        ? 'Manca fattore'
                        : formatDisplayStock(
                          editPreviewMetrics.countedUnits,
                          editingPendingRecord.uom
                        )}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-muted-foreground block">
                    Peso Netto (KG)
                  </span>
                  <span className="font-bold font-mono text-sm">
                    {!editPreviewMetrics
                      ? '---'
                      : editPreviewMetrics.isDirectCount && !editPreviewMetrics.hasWeightEstimate
                        ? 'N/D'
                        : formatDisplayStock(editPreviewMetrics.netWeight, 'kg')}
                  </span>
                </div>
                <div>
                  <span className="text-[11px] text-muted-foreground block">
                    Delta Stimato
                  </span>
                  <span className="font-bold font-mono text-sm">
                    {!editPreviewMetrics
                      ? '---'
                      : editPreviewMetrics.missingConversionFactor ||
                        editPreviewMetrics.deltaUnits === null
                        ? 'Da convertire'
                        : `${editPreviewMetrics.deltaUnits > 0 ? '+' : ''}${formatDisplayStock(
                          editPreviewMetrics.deltaUnits,
                          editingPendingRecord.uom
                        )}`}
                  </span>
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setEditingPendingRecord(null)}
              disabled={isMutating}
            >
              Annulla
            </Button>
            <Button
              onClick={handleSaveEditPendingRecord}
              disabled={
                isMutating ||
                !editPreviewMetrics ||
                editPreviewMetrics.hasNegativeNetWarning
              }
            >
              {isMutating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Salva Modifiche (Resta in Attesa)
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog lettura / modifica / eliminazione nota segnalazione (FASE 153) */}
      <Dialog
        open={Boolean(noteDialogTarget)}
        onOpenChange={(open) => {
          if (!open && !isSavingNote) setNoteDialogTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <StickyNote className="h-5 w-5 text-orange-500" />
              Nota Segnalazione Lotto
            </DialogTitle>
            <DialogDescription>
              {noteDialogTarget && (
                <>
                  <span className="font-mono font-bold text-foreground">
                    {noteDialogTarget.materialCode}
                  </span>{' '}
                  · Lotto{' '}
                  <span className="font-mono font-bold text-foreground">
                    {noteDialogTarget.lotto}
                  </span>
                  {noteDialogTarget.target === 'record' && noteDialogTarget.recordStatus === 'approved'
                    ? ' (aggiorna sia la rilevazione approvata sia l’anagrafica del lotto)'
                    : noteDialogTarget.target === 'record'
                      ? ' (aggiorna la nota sulla rilevazione in attesa)'
                      : ' (aggiorna la nota in anagrafica lotto)'}
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 py-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="ledger-lot-note-textarea">Testo nota</Label>
              <span className="text-[11px] text-muted-foreground font-mono">
                {noteDraft.length}/500
              </span>
            </div>
            <Textarea
              id="ledger-lot-note-textarea"
              rows={4}
              maxLength={500}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="Es. attenzione spezzoni irregolari, spezzoni generici..."
            />
          </div>

          <DialogFooter className="flex items-center justify-between sm:justify-between gap-2">
            {noteDialogTarget?.currentNote ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-destructive border-destructive/40 hover:bg-destructive/10"
                disabled={isSavingNote}
                onClick={() => void handleSaveNoteDialog('')}
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" />
                Elimina Nota
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setNoteDialogTarget(null)}
                disabled={isSavingNote}
              >
                Annulla
              </Button>
              <Button
                type="button"
                disabled={isSavingNote}
                onClick={() => void handleSaveNoteDialog()}
              >
                {isSavingNote && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Salva Nota
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

