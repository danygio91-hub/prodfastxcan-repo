"use client";

import React, { useState, useEffect, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useToast } from '@/hooks/use-toast';
import * as XLSX from 'xlsx';

import { type Operator, type Department, type StatoOperatore, type OperatorRole } from '@/types';
import { saveOperator, deleteOperator, setOperatorArchivedStatus } from './actions';
import {
  operatorFormSchema,
  OPERATOR_PRESETS,
  type OperatorFormValues,
  type OperatorPresetConfig,
} from '@/lib/operator-validation-utils';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage, FormDescription } from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import {
  Users,
  PlusCircle,
  Edit,
  Trash2,
  CheckCircle2,
  ShieldAlert,
  Download,
  Mail,
  Loader2,
  Warehouse,
  MinusSquare,
  UserCheck,
  UserX,
  LayoutDashboard,
  Truck,
  Sparkles,
  Archive,
  RotateCcw,
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useRouter } from 'next/navigation';
import { Switch } from '@/components/ui/switch';

const StatusBadge = ({ status }: { status: StatoOperatore }) => (
  <Badge
    className={cn(
      'text-xs font-semibold',
      status === 'attivo' && 'bg-green-500/20 text-green-700 border-green-400',
      status === 'inattivo' && 'bg-gray-500/20 text-gray-700 border-gray-400',
      status === 'in pausa' && 'bg-orange-500/20 text-orange-700 border-orange-400'
    )}
    variant="outline"
  >
    {status.charAt(0).toUpperCase() + status.slice(1)}
  </Badge>
);

const formatArchivedDate = (isoDate?: string | null): string => {
  if (!isoDate) return '-';
  const parsed = new Date(isoDate);
  if (isNaN(parsed.getTime())) return '-';
  return parsed.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

interface OperatorManagementClientPageProps {
  initialOperators: Operator[];
  initialDepartments: Department[];
}

export default function OperatorManagementClientPage({
  initialOperators,
  initialDepartments,
}: OperatorManagementClientPageProps) {
  const [operators, setOperators] = useState<Operator[]>(initialOperators);
  const [departments, setDepartments] = useState<Department[]>(initialDepartments);
  const [viewFilter, setViewFilter] = useState<'active' | 'archived'>('active');
  const [busyRowId, setBusyRowId] = useState<string | null>(null);
  const [confirmPermanentDeleteId, setConfirmPermanentDeleteId] = useState<string | null>(null);
  const [confirmPermanentChecked, setConfirmPermanentChecked] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [editingOperator, setEditingOperator] = useState<Operator | null>(null);
  const { toast } = useToast();
  const router = useRouter();

  const activeOperators = useMemo(
    () => operators.filter((op) => op.isArchived !== true),
    [operators]
  );
  const archivedOperators = useMemo(
    () => operators.filter((op) => op.isArchived === true),
    [operators]
  );
  const visibleOperators = viewFilter === 'active' ? activeOperators : archivedOperators;

  const form = useForm<OperatorFormValues>({
    resolver: zodResolver(operatorFormSchema),
    defaultValues: {
      id: undefined,
      nome: '',
      email: '',
      reparto: [],
      role: 'operator',
      canAccessInventory: false,
      canAccessMaterialWithdrawal: false,
      canManageMaterialSessions: false,
      canManagePackingList: false,
      isReal: true,
    },
  });

  const watchedRole = form.watch('role');
  const roles: OperatorRole[] = ['admin', 'supervisor', 'operator'];

  useEffect(() => {
    setOperators(initialOperators);
    setDepartments(initialDepartments);
  }, [initialOperators, initialDepartments]);

  useEffect(() => {
    if (watchedRole === 'admin' || watchedRole === 'supervisor') {
      form.setValue('reparto', []);
    }
  }, [watchedRole, form]);

  const refreshData = () => {
    router.refresh();
  };

  const applyPreset = (preset: OperatorPresetConfig) => {
    const availableCodes = new Set(departments.map((d) => d.code));
    const filteredDepts = preset.reparto.filter((code) => availableCodes.has(code));
    form.setValue('reparto', filteredDepts.length > 0 ? filteredDepts : preset.reparto, {
      shouldValidate: true,
    });
    form.setValue('canAccessInventory', preset.canAccessInventory);
    form.setValue('canAccessMaterialWithdrawal', preset.canAccessMaterialWithdrawal);
    form.setValue('canManageMaterialSessions', preset.canManageMaterialSessions);
    form.setValue('canManagePackingList', preset.canManagePackingList);
  };

  const handleOpenDialog = (operator: Operator | null = null) => {
    setEditingOperator(operator);
    if (operator) {
      form.reset({
        id: operator.id,
        nome: operator.nome,
        email: operator.email || '',
        reparto: operator.reparto || [],
        role: operator.role,
        canAccessInventory: operator.canAccessInventory || false,
        canAccessMaterialWithdrawal: operator.canAccessMaterialWithdrawal || false,
        canManageMaterialSessions: operator.canManageMaterialSessions || false,
        canManagePackingList: operator.canManagePackingList || false,
        isReal: operator.isReal !== undefined ? operator.isReal : true,
      });
    } else {
      form.reset({
        id: undefined,
        nome: '',
        email: '',
        reparto: [],
        role: 'operator',
        canAccessInventory: false,
        canAccessMaterialWithdrawal: false,
        canManageMaterialSessions: false,
        canManagePackingList: false,
        isReal: true,
      });
    }
    setIsDialogOpen(true);
  };

  const handleCloseDialog = () => {
    setIsDialogOpen(false);
    setEditingOperator(null);
    form.reset();
  };

  const onSubmit = async (values: OperatorFormValues) => {
    const result = await saveOperator(values);

    if (result.success) {
      toast({ title: 'Successo', description: result.message });
      refreshData();
      handleCloseDialog();
    } else {
      toast({
        variant: 'destructive',
        title: 'Errore',
        description: result.message || "Impossibile salvare l'operatore.",
      });
    }
  };

  const handleDelete = async (id: string) => {
    setBusyRowId(id);
    try {
      const result = await deleteOperator(id);
      if (result.success) {
        toast({ title: 'Successo', description: result.message });
        setConfirmPermanentDeleteId(null);
        setConfirmPermanentChecked(false);
        refreshData();
      } else {
        toast({ variant: 'destructive', title: 'Errore', description: result.message });
      }
    } finally {
      setBusyRowId(null);
    }
  };

  const handleToggleArchive = async (id: string, archived: boolean) => {
    setBusyRowId(id);
    try {
      const result = await setOperatorArchivedStatus(id, archived);
      if (result.success) {
        toast({ title: 'Successo', description: result.message });
        refreshData();
      } else {
        toast({ variant: 'destructive', title: 'Errore', description: result.message });
      }
    } finally {
      setBusyRowId(null);
    }
  };

  const handleExport = () => {
    const dataToExport = operators.map((op) => ({
      ID: op.id,
      Nome: op.nome,
      Email: op.email,
      Reparto:
        op.role === 'operator'
          ? (op.reparto || []).map((r) => departments.find((d) => d.code === r)?.name || r).join(', ')
          : op.role === 'supervisor'
            ? 'Supervisore'
            : 'Amministratore',
      Ruolo: op.role,
      Stato: op.stato,
      'Stato Account': op.isArchived === true ? 'Dismesso' : 'Operativo',
      'Operatore Reale': op.isReal !== false ? 'Sì' : 'No',
      'Privacy Firmata': op.privacySigned ? 'Sì' : 'No',
      'Accesso Inventario': op.role !== 'operator' || op.canAccessInventory ? 'Sì' : 'No',
      'Accesso Scarico Materiale':
        op.role !== 'operator' || op.canAccessMaterialWithdrawal ? 'Sì' : 'No',
      'Gestione Sessioni Globali':
        op.role !== 'operator' || op.canManageMaterialSessions ? 'Sì' : 'No',
      'Gestione Packing List': op.role !== 'operator' || op.canManagePackingList ? 'Sì' : 'No',
    }));
    const ws = XLSX.utils.json_to_sheet(dataToExport);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Operatori');
    XLSX.writeFile(wb, 'elenco_operatori.xlsx');
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-start gap-4 flex-wrap">
        <header>
          <h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3">
            <Users className="h-8 w-8 text-primary" />
            Gestione Operatori
          </h1>
          <p className="text-muted-foreground mt-1">
            Aggiungi, modifica o elimina gli account degli operatori.
          </p>
        </header>
        <div className="flex items-center gap-2 pt-2">
          <Button onClick={handleExport} variant="outline" disabled={operators.length === 0}>
            <Download className="mr-2 h-4 w-4" />
            Esporta Operatori
          </Button>
          <Button onClick={() => handleOpenDialog()}>
            <PlusCircle className="mr-2 h-4 w-4" />
            Aggiungi Operatore
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <CardTitle>Elenco Operatori</CardTitle>
            <CardDescription>
              {viewFilter === 'active'
                ? 'Operatori attivi ed abilitati all’accesso in officina.'
                : 'Operatori dismessi: accesso bloccato ma storico timbrature e report integralmente conservati.'}
            </CardDescription>
          </div>
          <div className="inline-flex items-center rounded-lg border bg-muted/40 p-1 w-fit">
            <Button
              type="button"
              size="sm"
              variant={viewFilter === 'active' ? 'default' : 'ghost'}
              className="h-8 px-3 text-xs font-semibold"
              onClick={() => setViewFilter('active')}
            >
              Operativi ({activeOperators.length})
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewFilter === 'archived' ? 'default' : 'ghost'}
              className="h-8 px-3 text-xs font-semibold"
              onClick={() => setViewFilter('archived')}
            >
              Dismessi ({archivedOperators.length})
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Reale</TableHead>
                  <TableHead>Nome</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Reparto</TableHead>
                  <TableHead>Ruolo</TableHead>
                  <TableHead>{viewFilter === 'archived' ? 'Stato Account' : 'Stato'}</TableHead>
                  <TableHead>Privacy</TableHead>
                  <TableHead>Permessi</TableHead>
                  <TableHead className="text-right">Azioni</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleOperators.length > 0 ? (
                  visibleOperators.map((op) => {
                    const opReparti = op.reparto || [];
                    const isPrivilegedRole = op.role === 'admin' || op.role === 'supervisor';
                    const isRowBusy = busyRowId === op.id;

                    return (
                      <TableRow key={op.id}>
                        <TableCell className="text-center">
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <div className="flex justify-center">
                                  {op.isReal !== false ? (
                                    <UserCheck className="h-5 w-5 text-green-500" />
                                  ) : (
                                    <UserX className="h-5 w-5 text-muted-foreground opacity-50" />
                                  )}
                                </div>
                              </TooltipTrigger>
                              <TooltipContent>
                                <p>
                                  {op.isReal !== false
                                    ? 'Lavoratore Reale (Incluso in Flotta/KPI)'
                                    : 'Profilo Sviluppo/Test'}
                                </p>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        </TableCell>
                        <TableCell className="font-medium">{op.nome}</TableCell>
                        <TableCell>{op.email}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {op.role === 'supervisor' ? (
                              <Badge variant="secondary">Supervisore</Badge>
                            ) : op.role === 'admin' ? (
                              <Badge variant="outline">Sistema</Badge>
                            ) : (
                              opReparti.map((r) => (
                                <Badge key={r} variant="secondary">
                                  {departments.find((d) => d.code === r)?.name || r}
                                </Badge>
                              ))
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="capitalize">{op.role}</TableCell>
                        <TableCell>
                          {op.isArchived === true ? (
                            <div className="flex flex-col gap-0.5">
                              <Badge
                                variant="secondary"
                                className="w-fit text-xs font-semibold bg-muted text-muted-foreground border border-border"
                              >
                                Dismesso
                              </Badge>
                              {op.archivedAt && (
                                <span className="text-[11px] text-muted-foreground">
                                  dal {formatArchivedDate(op.archivedAt)}
                                </span>
                              )}
                            </div>
                          ) : (
                            <StatusBadge status={op.stato} />
                          )}
                        </TableCell>
                        <TableCell>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <div className="flex items-center justify-center">
                                  {op.privacySigned ? (
                                    <CheckCircle2 className="h-5 w-5 text-green-500" />
                                  ) : (
                                    <ShieldAlert className="h-5 w-5 text-yellow-500" />
                                  )}
                                </div>
                              </TooltipTrigger>
                              <TooltipContent>
                                <p>{op.privacySigned ? 'Informativa Firmata' : 'Informativa Non Firmata'}</p>
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        </TableCell>
                        <TableCell>
                          {isPrivilegedRole ? (
                            <div className="flex justify-center">
                              <Badge variant="secondary" className="text-xs font-semibold">
                                Accesso Completo
                              </Badge>
                            </div>
                          ) : (
                            <div className="flex items-center justify-center gap-2">
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div>
                                      {op.canAccessInventory ? (
                                        <Warehouse className="h-5 w-5 text-primary" />
                                      ) : (
                                        <Warehouse className="h-5 w-5 text-muted-foreground opacity-30" />
                                      )}
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>
                                      {op.canAccessInventory
                                        ? 'Accesso Inventario Abilitato'
                                        : 'Accesso Inventario Disabilitato'}
                                    </p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div>
                                      {op.canAccessMaterialWithdrawal ? (
                                        <MinusSquare className="h-5 w-5 text-primary" />
                                      ) : (
                                        <MinusSquare className="h-5 w-5 text-muted-foreground opacity-30" />
                                      )}
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>
                                      {op.canAccessMaterialWithdrawal
                                        ? 'Accesso Scarico Materiale Abilitato'
                                        : 'Accesso Scarico Materiale Disabilitato'}
                                    </p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div>
                                      {op.canManageMaterialSessions ? (
                                        <LayoutDashboard className="h-5 w-5 text-primary" />
                                      ) : (
                                        <LayoutDashboard className="h-5 w-5 text-muted-foreground opacity-30" />
                                      )}
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>
                                      {op.canManageMaterialSessions
                                        ? 'Gestione Sessioni Globali Abilitata'
                                        : 'Gestione Sessioni Globali Disabilitata'}
                                    </p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                              <TooltipProvider>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div>
                                      {op.canManagePackingList ? (
                                        <Truck className="h-5 w-5 text-primary" />
                                      ) : (
                                        <Truck className="h-5 w-5 text-muted-foreground opacity-30" />
                                      )}
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>
                                      {op.canManagePackingList
                                        ? 'Gestione Packing List Abilitata'
                                        : 'Gestione Packing List Disabilitata'}
                                    </p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-2">
                            {viewFilter === 'active' ? (
                              <>
                                <Button
                                  variant="outline"
                                  size="icon"
                                  disabled={isRowBusy}
                                  title="Modifica operatore"
                                  onClick={() => handleOpenDialog(op)}
                                >
                                  <Edit className="h-4 w-4" />
                                  <span className="sr-only">Modifica</span>
                                </Button>

                                <AlertDialog>
                                  <AlertDialogTrigger asChild>
                                    <Button
                                      variant="outline"
                                      size="icon"
                                      disabled={isRowBusy}
                                      title="Dismetti operatore (conserva storico)"
                                      className="border-amber-500/40 text-amber-600 hover:bg-amber-500/10 hover:text-amber-700"
                                    >
                                      {isRowBusy ? (
                                        <Loader2 className="h-4 w-4 animate-spin" />
                                      ) : (
                                        <Archive className="h-4 w-4" />
                                      )}
                                      <span className="sr-only">Dismetti</span>
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>Dismettere l&apos;operatore {op.nome}?</AlertDialogTitle>
                                      <AlertDialogDescription>
                                        L&apos;operatore non potrà più accedere e sparirà dalle viste operative, ma tutto il suo storico timbrature e report resterà intatto.
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>Annulla</AlertDialogCancel>
                                      <AlertDialogAction
                                        onClick={() => handleToggleArchive(op.id, true)}
                                        className="bg-amber-600 text-white hover:bg-amber-700"
                                      >
                                        Conferma Dismissione
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>

                                {op.isReal === false && (
                                  <AlertDialog>
                                    <AlertDialogTrigger asChild>
                                      <Button
                                        variant="destructive"
                                        size="icon"
                                        disabled={isRowBusy}
                                        title="Elimina profilo di test"
                                      >
                                        <Trash2 className="h-4 w-4" />
                                        <span className="sr-only">Elimina</span>
                                      </Button>
                                    </AlertDialogTrigger>
                                    <AlertDialogContent>
                                      <AlertDialogHeader>
                                        <AlertDialogTitle>Eliminare il profilo test {op.nome}?</AlertDialogTitle>
                                        <AlertDialogDescription>
                                          Questa azione non può essere annullata. Il profilo di sviluppo/test verrà eliminato definitivamente.
                                        </AlertDialogDescription>
                                      </AlertDialogHeader>
                                      <AlertDialogFooter>
                                        <AlertDialogCancel>Annulla</AlertDialogCancel>
                                        <AlertDialogAction onClick={() => handleDelete(op.id)}>
                                          Elimina
                                        </AlertDialogAction>
                                      </AlertDialogFooter>
                                    </AlertDialogContent>
                                  </AlertDialog>
                                )}
                              </>
                            ) : (
                              <>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={isRowBusy}
                                  className="border-emerald-500/40 text-emerald-600 hover:bg-emerald-500/10 hover:text-emerald-700"
                                  onClick={() => handleToggleArchive(op.id, false)}
                                >
                                  {isRowBusy ? (
                                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
                                  )}
                                  Riattiva
                                </Button>

                                <AlertDialog
                                  open={confirmPermanentDeleteId === op.id}
                                  onOpenChange={(isOpen) => {
                                    if (isOpen) {
                                      setConfirmPermanentDeleteId(op.id);
                                      setConfirmPermanentChecked(false);
                                    } else {
                                      setConfirmPermanentDeleteId(null);
                                      setConfirmPermanentChecked(false);
                                    }
                                  }}
                                >
                                  <AlertDialogTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      disabled={isRowBusy}
                                      title="Elimina definitivamente (doppia conferma)"
                                      className="text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                                    >
                                      <Trash2 className="h-4 w-4" />
                                      <span className="sr-only">Elimina definitivamente</span>
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>Eliminazione definitiva di {op.nome}</AlertDialogTitle>
                                      <AlertDialogDescription>
                                        Operazione irreversibile: eliminando il documento operatore i vecchi report potrebbero mostrare &quot;Sconosciuto&quot; al posto del nome. Se vuoi solo impedirne l&apos;accesso, lascialo nei Dismessi.
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <label className="flex items-start gap-2.5 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs cursor-pointer select-none">
                                      <Checkbox
                                        checked={confirmPermanentChecked}
                                        onCheckedChange={(checked) => setConfirmPermanentChecked(Boolean(checked))}
                                        className="mt-0.5"
                                      />
                                      <span>
                                        Confermo di voler eliminare definitivamente l&apos;account <strong>{op.nome}</strong> e di aver compreso che l&apos;azione è irreversibile.
                                      </span>
                                    </label>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>Annulla</AlertDialogCancel>
                                      <AlertDialogAction
                                        disabled={!confirmPermanentChecked || isRowBusy}
                                        onClick={() => handleDelete(op.id)}
                                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                      >
                                        Elimina Definitivamente
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              </>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })
                ) : (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center h-24">
                      {viewFilter === 'active'
                        ? 'Nessun operatore operativo trovato.'
                        : 'Nessun operatore dismesso in archivio.'}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent
          className="sm:max-w-2xl max-h-[90vh] flex flex-col"
          onInteractOutside={(e) => {
            if (!form.formState.isSubmitting) {
              e.preventDefault();
              handleCloseDialog();
            }
          }}
          onEscapeKeyDown={(e) => {
            if (!form.formState.isSubmitting) {
              e.preventDefault();
              handleCloseDialog();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{editingOperator ? 'Modifica Operatore' : 'Aggiungi Nuovo Operatore'}</DialogTitle>
            <DialogDescription>
              {editingOperator
                ? "Modifica anagrafica, reparti di competenza e permessi dell'operatore."
                : "Compila i campi per aggiungere un nuovo operatore. L'email deve corrispondere a quella dell'utente creato in Firebase Authentication."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto pr-2 -mr-2">
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6 py-4">
                {/* SEZIONE 1: ANAGRAFICA & RUOLO */}
                <section className="space-y-4 rounded-lg border p-4 bg-muted/10">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    1. Anagrafica &amp; Ruolo
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <FormField
                      control={form.control}
                      name="nome"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Nome</FormLabel>
                          <FormControl>
                            <Input placeholder="Es. Mario" {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name="role"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>Ruolo</FormLabel>
                          <Select onValueChange={field.onChange} value={field.value}>
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder="Seleziona un ruolo" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {roles.map((r) => (
                                <SelectItem key={r} value={r} className="capitalize">
                                  {r}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>
                  <FormField
                    control={form.control}
                    name="email"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="flex items-center">
                          <Mail className="mr-2 h-4 w-4" />
                          Email (per il login)
                        </FormLabel>
                        <FormControl>
                          <Input type="email" placeholder="es. m.rossi@prodfastxcan.app" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="isReal"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3 bg-background">
                        <div className="space-y-0.5">
                          <FormLabel className="text-sm font-semibold flex items-center gap-2">
                            <UserCheck className="h-4 w-4 text-primary" />
                            Lavoratore Reale
                          </FormLabel>
                          <FormDescription className="text-xs">
                            Spegni se il profilo è usato solo per test o sviluppo.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </section>

                {/* SEZIONE 2: REPARTI DI COMPETENZA */}
                {watchedRole === 'operator' && (
                  <section className="space-y-4 rounded-lg border p-4 bg-muted/10">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                          2. Reparti di Competenza
                        </h3>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          Seleziona uno o più reparti abilitati per questo operatore.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {OPERATOR_PRESETS.map((preset) => (
                          <Button
                            key={preset.id}
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2.5 text-xs gap-1"
                            onClick={() => applyPreset(preset)}
                          >
                            <Sparkles className="h-3 w-3 text-primary" />
                            {preset.label}
                          </Button>
                        ))}
                      </div>
                    </div>

                    <FormField
                      control={form.control}
                      name="reparto"
                      render={() => (
                        <FormItem>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {departments.map((item) => (
                              <FormField
                                key={item.id}
                                control={form.control}
                                name="reparto"
                                render={({ field }) => (
                                  <FormItem className="flex flex-row items-center space-x-3 space-y-0 rounded-md border p-2.5 bg-background">
                                    <FormControl>
                                      <Checkbox
                                        checked={field.value?.includes(item.code)}
                                        onCheckedChange={(checked) => {
                                          const currentValue = field.value || [];
                                          const newValue = checked
                                            ? [...currentValue, item.code]
                                            : currentValue.filter((value) => value !== item.code);
                                          field.onChange(newValue);
                                        }}
                                      />
                                    </FormControl>
                                    <FormLabel className="font-normal text-sm cursor-pointer">
                                      <span className="font-mono font-semibold">{item.code}</span> ({item.name})
                                    </FormLabel>
                                  </FormItem>
                                )}
                              />
                            ))}
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </section>
                )}

                {/* SEZIONE 3: PERMESSI SPECIALI MAGAZZINO & SPEDIZIONI */}
                <section className="space-y-3 rounded-lg border p-4 bg-muted/10">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      3. Permessi Speciali Magazzino &amp; Spedizioni
                    </h3>
                    {watchedRole !== 'operator' && (
                      <p className="text-xs text-muted-foreground mt-0.5">
                        I ruoli Admin e Supervisor hanno accesso completo automatico a tutte le funzioni.
                      </p>
                    )}
                  </div>

                  <FormField
                    control={form.control}
                    name="canAccessInventory"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3.5 bg-background">
                        <div className="space-y-0.5 pr-4">
                          <FormLabel className="text-sm font-semibold flex items-center gap-2">
                            <Warehouse className="h-4 w-4 text-primary" />
                            Accesso a Inventario
                          </FormLabel>
                          <FormDescription className="text-xs">
                            Consente di registrare conteggi e lotti nella sezione Inventario.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="canAccessMaterialWithdrawal"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3.5 bg-background">
                        <div className="space-y-0.5 pr-4">
                          <FormLabel className="text-sm font-semibold flex items-center gap-2">
                            <MinusSquare className="h-4 w-4 text-primary" />
                            Accesso Scarico Materiale
                          </FormLabel>
                          <FormDescription className="text-xs">
                            Consente di registrare uno scarico manuale di materia prima.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="canManageMaterialSessions"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3.5 bg-background">
                        <div className="space-y-0.5 pr-4">
                          <FormLabel className="text-sm font-semibold flex items-center gap-2">
                            <LayoutDashboard className="h-4 w-4 text-primary" />
                            Gestione Sessioni Globali
                          </FormLabel>
                          <FormDescription className="text-xs">
                            Consente di visualizzare e chiudere tutte le bobine/sessioni materiale aperte in officina.
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />

                  <FormField
                    control={form.control}
                    name="canManagePackingList"
                    render={({ field }) => (
                      <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3.5 bg-background">
                        <div className="space-y-0.5 pr-4">
                          <FormLabel className="text-sm font-semibold flex items-center gap-2">
                            <Truck className="h-4 w-4 text-primary" />
                            Gestione Packing List
                          </FormLabel>
                          <FormDescription className="text-xs">
                            Consente di creare e gestire Packing List (Spedizioni).
                          </FormDescription>
                        </div>
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                </section>

                <DialogFooter className="pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleCloseDialog}
                    disabled={form.formState.isSubmitting}
                  >
                    Annulla
                  </Button>
                  <Button type="submit" disabled={form.formState.isSubmitting}>
                    {form.formState.isSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {editingOperator ? 'Salva Modifiche' : 'Aggiungi Operatore'}
                  </Button>
                </DialogFooter>
              </form>
            </Form>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
