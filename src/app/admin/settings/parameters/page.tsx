
"use client";

import React, { useState, useEffect } from 'react';
import AdminAuthGuard from '@/components/AdminAuthGuard';
import AppShell from '@/components/layout/AppShell';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Loader2, Save, Plus, Trash2, Settings2, Boxes, Ruler, AlertCircle, Layers, Workflow, Image as ImageIcon } from 'lucide-react';
import { LocalDrawingFolderCard } from '@/components/admin/LocalDrawingFolderCard';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/components/auth/AuthProvider';
import { useMasterData } from '@/contexts/MasterDataProvider';
import { quickArticleCache } from '@/lib/quick-article-cache';
import { getGlobalSettings, updateGlobalSettings } from '@/lib/settings-actions';
import {
  GlobalSettings,
  ProblemReportScope,
  PROBLEM_SCOPE_LABELS,
  RawMaterialTypeConfig,
  normalizeProblemTypeScopes,
  resolveMaterialOdlSection,
  resolveTabletWithdrawalMode,
} from '@/lib/settings-types';

export default function GlobalParametersPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const { refreshMasterData } = useMasterData();
  const [settings, setSettings] = useState<GlobalSettings | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<string>('materials');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const requestedTab = new URLSearchParams(window.location.search).get('tab');
      if (
        requestedTab &&
        ['materials', 'units', 'problems', 'sessions', 'phasetypes', 'drawings'].includes(requestedTab)
      ) {
        setActiveTab(requestedTab);
      }
    }
    getGlobalSettings().then(setSettings).finally(() => setIsLoading(false));
  }, []);

  const handleSave = async () => {
    if (!settings || !user) return;
    setIsSaving(true);
    const res = await updateGlobalSettings(settings, user.uid);
    if (res.success) {
      quickArticleCache.invalidate();
      await refreshMasterData();
      toast({ title: 'Impostazioni salvate', description: 'I parametri globali sono stati aggiornati e sincronizzati.' });
    } else {
      toast({ variant: 'destructive', title: 'Errore', description: res.message });
    }
    setIsSaving(false);
  };

  const addRawMaterialType = () => {
    if (!settings) return;
    const newType: RawMaterialTypeConfig = {
      id: `NEW_${Date.now()}`,
      label: 'Nuova Tipologia',
      defaultUnit: 'mt',
      hasConversion: false,
      enableScrap: false,
      odlSection: 'TRECCIA',
      tabletWithdrawalMode: 'direct',
    };
    setSettings({ ...settings, rawMaterialTypes: [...settings.rawMaterialTypes, newType] });
  };

  const updateRawMaterialType = (index: number, updates: Partial<RawMaterialTypeConfig>) => {
    if (!settings) return;
    const newTypes = [...settings.rawMaterialTypes];
    newTypes[index] = { ...newTypes[index], ...updates };
    setSettings({ ...settings, rawMaterialTypes: newTypes });
  };

  const removeRawMaterialType = (index: number) => {
    if (!settings) return;
    const newTypes = settings.rawMaterialTypes.filter((_, i) => i !== index);
    setSettings({ ...settings, rawMaterialTypes: newTypes });
  };

  const addListItem = (key: keyof Pick<GlobalSettings, 'unitsOfMeasure' | 'materialSessionCategories'>) => {
    if (!settings) return;
    setSettings({ ...settings, [key]: [...settings[key] as string[], ''] });
  };

  const updateListItem = (key: keyof Pick<GlobalSettings, 'unitsOfMeasure' | 'materialSessionCategories'>, index: number, value: string) => {
    if (!settings) return;
    const newList = [...settings[key] as string[]];
    newList[index] = value;
    setSettings({ ...settings, [key]: newList });
  };

  const removeListItem = (key: keyof Pick<GlobalSettings, 'unitsOfMeasure' | 'materialSessionCategories'>, index: number) => {
    if (!settings) return;
    const newList = (settings[key] as string[]).filter((_, i) => i !== index);
    setSettings({ ...settings, [key]: newList });
  };

  const addProblemType = () => {
    if (!settings) return;
    setSettings({ 
      ...settings, 
      productionProblemTypes: [
        ...settings.productionProblemTypes,
        { id: `PROB_${Date.now()}`, label: 'Nuovo Problema', scopes: ['production'] }
      ] 
    });
  };

  const updateProblemType = (index: number, label: string) => {
    if (!settings) return;
    const newList = [...settings.productionProblemTypes];
    const currentScopes = normalizeProblemTypeScopes(newList[index].scopes);
    newList[index] = { ...newList[index], label, id: label.toUpperCase().replace(/\s+/g, '_'), scopes: currentScopes };
    setSettings({ ...settings, productionProblemTypes: newList });
  };

  const toggleProblemTypeScope = (index: number, scope: ProblemReportScope) => {
    if (!settings) return;
    const newList = [...settings.productionProblemTypes];
    const currentScopes = normalizeProblemTypeScopes(newList[index].scopes);
    const hasScope = currentScopes.includes(scope);
    if (hasScope && currentScopes.length === 1) {
      toast({
        title: "Ambito obbligatorio",
        description: "Ogni motivo deve rimanere attivo in almeno una scheda.",
      });
      return;
    }
    const nextScopes: ProblemReportScope[] = hasScope
      ? currentScopes.filter((s) => s !== scope)
      : [...currentScopes, scope];
    newList[index] = { ...newList[index], scopes: nextScopes };
    setSettings({ ...settings, productionProblemTypes: newList });
  };

  const addPhaseType = () => {
    if (!settings) return;
    setSettings({ 
      ...settings, 
      phaseTypes: [...settings.phaseTypes, { id: `FASE_${Date.now()}`, label: 'Nuova Fase', isExternalRouting: false, isTerminal: false, macroArea: 'PRODUZIONE' }] 
    });
  };

  const updatePhaseType = (index: number, updates: Partial<{ id: string, label: string, isExternalRouting: boolean, isTerminal: boolean, macroArea: 'PREPARAZIONE' | 'PRODUZIONE' | 'QLTY_PACK' | 'ESTERNA' }>) => {
    if (!settings) return;
    const newList = [...settings.phaseTypes];
    newList[index] = { ...newList[index], ...updates };
    setSettings({ ...settings, phaseTypes: newList });
  };

  const removePhaseType = (index: number) => {
    if (!settings) return;
    const newList = settings.phaseTypes.filter((_, i) => i !== index);
    setSettings({ ...settings, phaseTypes: newList });
  };

  if (isLoading) {
    return (
      <AppShell>
        <div className="flex justify-center items-center h-[60vh]">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (!settings) return null;

  return (
    <AdminAuthGuard>
      <AppShell>
        <div className="space-y-6">
          <header className="flex justify-between items-center">
            <div>
              <h1 className="text-3xl font-bold font-headline tracking-tight flex items-center gap-3">
                <Settings2 className="h-8 w-8 text-primary" />
                Parametri Globali
              </h1>
              <p className="text-muted-foreground">Configura le tipologie, le unità di misura e i parametri di sistema dell'officina.</p>
            </div>
            <Button onClick={handleSave} disabled={isSaving} className="gap-2">
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Salva Tutto
            </Button>
          </header>

          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <TabsList className="grid w-full grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 max-w-4xl h-auto">
              <TabsTrigger value="materials" className="gap-2"><Boxes className="h-4 w-4" /> Materiali</TabsTrigger>
              <TabsTrigger value="units" className="gap-2"><Ruler className="h-4 w-4" /> Unità</TabsTrigger>
              <TabsTrigger value="problems" className="gap-2"><AlertCircle className="h-4 w-4" /> Problemi</TabsTrigger>
              <TabsTrigger value="sessions" className="gap-2"><Layers className="h-4 w-4" /> Sessioni</TabsTrigger>
              <TabsTrigger value="phasetypes" className="gap-2"><Workflow className="h-4 w-4" /> Tipi di Fase</TabsTrigger>
              <TabsTrigger value="drawings" className="gap-2"><ImageIcon className="h-4 w-4" /> Disegni ODL</TabsTrigger>
            </TabsList>

            {/* RAW MATERIAL TYPES */}
            <TabsContent value="materials" className="space-y-4 pt-4">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between space-y-0">
                  <div>
                    <CardTitle>Tipologie Materie Prime</CardTitle>
                    <CardDescription>Definisci i tipi di materiale (es. BOB, TUBI) e le loro logiche di default.</CardDescription>
                  </div>
                  <Button variant="outline" size="sm" onClick={addRawMaterialType} className="gap-1">
                    <Plus className="h-4 w-4" /> Aggiungi Tipo
                  </Button>
                </CardHeader>
                <CardContent className="space-y-6">
                  {settings.rawMaterialTypes.map((type, index) => {
                    const effectiveOdlSection = resolveMaterialOdlSection(type, type.id);
                    const effectiveTabletMode = resolveTabletWithdrawalMode(type, type.id);
                    return (
                    <div key={index} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-4 p-4 border rounded-lg bg-muted/5 relative group">
                      <div className="lg:col-span-2 min-w-0 space-y-2">
                        <Label>Codice/ID</Label>
                        <Input value={type.id} onChange={(e) => updateRawMaterialType(index, { id: e.target.value.toUpperCase() })} placeholder="Es. BOB" />
                      </div>
                      <div className="lg:col-span-3 min-w-0 space-y-2">
                        <Label>Etichetta</Label>
                        <Input value={type.label} onChange={(e) => updateRawMaterialType(index, { label: e.target.value })} placeholder="Es. Bobina" />
                      </div>
                      <div className="lg:col-span-2 min-w-0 space-y-2">
                        <Label>Unità Default</Label>
                        <Select value={type.defaultUnit} onValueChange={(val: any) => updateRawMaterialType(index, { defaultUnit: val })}>
                          <SelectTrigger className="w-full min-w-0">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {settings.unitsOfMeasure.map(u => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="sm:col-span-2 lg:col-span-5 min-w-0 flex flex-col justify-end space-y-2.5 pb-1">
                          <div className="flex items-center justify-between gap-3 px-1 min-w-0">
                             <Label className="text-[11px] uppercase font-bold text-muted-foreground leading-tight min-w-0">Usa Conversione</Label>
                             <Switch className="shrink-0" checked={type.hasConversion} onCheckedChange={(val) => updateRawMaterialType(index, { hasConversion: val })} />
                          </div>
                          <div className="flex items-center justify-between gap-3 px-1 min-w-0">
                             <Label className="text-[11px] uppercase font-bold text-muted-foreground leading-tight min-w-0">Richiede Taglio (mm)</Label>
                             <Switch className="shrink-0" checked={type.requiresCutLength ?? false} onCheckedChange={(val) => updateRawMaterialType(index, { requiresCutLength: val })} />
                          </div>
                          <div className="flex items-center justify-between gap-3 px-1 min-w-0">
                             <Label className="text-[11px] uppercase font-bold text-muted-foreground leading-tight min-w-0">Usa Scarto (%)</Label>
                             <Switch className="shrink-0" checked={type.enableScrap ?? false} onCheckedChange={(val) => updateRawMaterialType(index, { enableScrap: val })} />
                          </div>
                          {type.hasConversion && (
                             <Select value={type.conversionType} onValueChange={(val: any) => updateRawMaterialType(index, { conversionType: val })}>
                                 <SelectTrigger className="h-8 text-xs w-full min-w-0">
                                     <SelectValue placeholder="Tipo conv." />
                                 </SelectTrigger>
                                 <SelectContent>
                                     <SelectItem value="kg/mt">Peso specifico (KG/MT)</SelectItem>
                                     <SelectItem value="kg/unit">Peso unitario (KG/PZ)</SelectItem>
                                 </SelectContent>
                             </Select>
                          )}
                      </div>
                      <div className="sm:col-span-1 lg:col-span-6 min-w-0 space-y-1.5">
                        <Label className="text-xs">Sezione Stampa ODL / C.to Lavoro</Label>
                        <Select value={effectiveOdlSection} onValueChange={(val: 'TRECCIA' | 'TUBI' | 'GUAINA') => updateRawMaterialType(index, { odlSection: val })}>
                          <SelectTrigger className="h-9 text-xs w-full min-w-0">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="TRECCIA">Preparazione Trecce / Corde / Barre (TRECCIA)</SelectItem>
                            <SelectItem value="TUBI">Preparazione Tubi (TUBI)</SelectItem>
                            <SelectItem value="GUAINA">Preparazione Componenti Guaina (GUAINA)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="sm:col-span-1 lg:col-span-6 min-w-0 space-y-1.5">
                        <Label className="text-xs">Modalità Scarico Tablet</Label>
                        <Select value={effectiveTabletMode} onValueChange={(val: 'direct' | 'session') => updateRawMaterialType(index, { tabletWithdrawalMode: val })}>
                          <SelectTrigger className="h-9 text-xs w-full min-w-0">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="direct">Scarico Diretto (Metri / Pezzi / Bilancia)</SelectItem>
                            <SelectItem value="session">Sessione Bobina (Apertura / Chiusura)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <Button 
                        variant="ghost" 
                        size="icon" 
                        className="absolute -top-2 -right-2 h-7 w-7 rounded-full bg-destructive/10 text-destructive opacity-0 group-hover:opacity-100 transition-opacity"
                        onClick={() => removeRawMaterialType(index)}
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  );
                  })}
                </CardContent>
              </Card>
            </TabsContent>

            {/* UNITS OF MEASURE */}
            <TabsContent value="units" className="space-y-4 pt-4">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle>Unità di Misura</CardTitle>
                    <CardDescription>Definisci le unità utilizzabili a sistema.</CardDescription>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => addListItem('unitsOfMeasure')} className="gap-1">
                    <Plus className="h-4 w-4" /> Aggiungi Unità
                  </Button>
                </CardHeader>
                <CardContent>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        {settings.unitsOfMeasure.map((unit, index) => (
                            <div key={index} className="flex gap-2">
                                <Input value={unit} onChange={(e) => updateListItem('unitsOfMeasure', index, e.target.value.toLowerCase())} placeholder="es. cm" />
                                <Button variant="ghost" size="icon" onClick={() => removeListItem('unitsOfMeasure', index)} className="text-destructive shrink-0">
                                    <Trash2 className="h-4 w-4" />
                                </Button>
                            </div>
                        ))}
                    </div>
                </CardContent>
              </Card>
            </TabsContent>

            {/* PROBLEM TYPES */}
            <TabsContent value="problems" className="space-y-4 pt-4">
               <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle>Tipi di Problemi &amp; Motivi NC</CardTitle>
                    <CardDescription>Personalizza i motivi di segnalazione e scegli in quali schede renderli disponibili (Ingresso, Produzione, Cliente).</CardDescription>
                  </div>
                  <Button variant="outline" size="sm" onClick={addProblemType} className="gap-1">
                    <Plus className="h-4 w-4" /> Aggiungi Motivo
                  </Button>
                </CardHeader>
                <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {settings.productionProblemTypes.map((prob, index) => {
                        const activeScopes = normalizeProblemTypeScopes(prob.scopes);
                        const scopeOrder: ProblemReportScope[] = ['incoming', 'production', 'client'];
                        return (
                        <div key={index} className="flex flex-col gap-2.5 p-3 border rounded-lg bg-muted/5">
                            <div className="flex gap-2 items-center">
                                <div className="flex-1 space-y-1">
                                    <Label className="text-[10px] uppercase text-muted-foreground">ID: {prob.id}</Label>
                                    <Input value={prob.label} onChange={(e) => updateProblemType(index, e.target.value)} />
                                </div>
                                <Button variant="ghost" size="icon" onClick={() => {
                                    const newList = settings.productionProblemTypes.filter((_, i) => i !== index);
                                    setSettings({ ...settings, productionProblemTypes: newList });
                                }} className="text-destructive mt-4 shrink-0">
                                    <Trash2 className="h-4 w-4" />
                                </Button>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t">
                                <span className="text-[10px] font-semibold uppercase text-muted-foreground mr-1">Schede:</span>
                                {scopeOrder.map((scope) => {
                                    const isActive = activeScopes.includes(scope);
                                    const activeClass =
                                      scope === 'incoming'
                                        ? 'bg-amber-500/15 text-amber-700 border-amber-500/40 dark:text-amber-300'
                                        : scope === 'production'
                                        ? 'bg-red-500/15 text-red-700 border-red-500/40 dark:text-red-300'
                                        : 'bg-blue-500/15 text-blue-700 border-blue-500/40 dark:text-blue-300';
                                    return (
                                      <button
                                        key={scope}
                                        type="button"
                                        onClick={() => toggleProblemTypeScope(index, scope)}
                                        aria-pressed={isActive}
                                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                                          isActive
                                            ? activeClass
                                            : 'bg-background text-muted-foreground border-border hover:bg-muted'
                                        }`}
                                      >
                                        <span className={`inline-block w-1.5 h-1.5 rounded-full ${isActive ? 'bg-current' : 'bg-muted-foreground/40'}`} />
                                        {PROBLEM_SCOPE_LABELS[scope]}
                                      </button>
                                    );
                                })}
                            </div>
                        </div>
                        );
                    })}
                </CardContent>
              </Card>
            </TabsContent>

            {/* PHASE TYPES */}
            <TabsContent value="phasetypes" className="space-y-4 pt-4">
               <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle>Tipi di Fase</CardTitle>
                    <CardDescription>Configura le tipologie di fase (es. Produzione, Conto Lavoro) e le loro regole base.</CardDescription>
                  </div>
                  <Button variant="outline" size="sm" onClick={addPhaseType} className="gap-1">
                    <Plus className="h-4 w-4" /> Aggiungi Tipo
                  </Button>
                </CardHeader>
                <CardContent className="space-y-4">
                    {settings.phaseTypes.map((phaseType, index) => (
                        <div key={index} className="grid grid-cols-1 md:grid-cols-4 gap-4 p-4 border rounded-lg bg-muted/5 relative group">
                            <div className="space-y-2">
                                <Label>Codice/ID</Label>
                                <Input value={phaseType.id} onChange={(e) => updatePhaseType(index, { id: e.target.value.toLowerCase().replace(/\s+/g, '_') })} placeholder="Es. conto_lavoro" />
                            </div>
                            <div className="space-y-2">
                                <Label>Etichetta</Label>
                                <Input value={phaseType.label} onChange={(e) => updatePhaseType(index, { label: e.target.value })} placeholder="Es. Conto Lavoro" />
                            </div>
                            <div className="space-y-2">
                                <Label>Macro Area</Label>
                                <Select value={phaseType.macroArea} onValueChange={(val: any) => updatePhaseType(index, { macroArea: val })}>
                                  <SelectTrigger>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="PREPARAZIONE">Preparazione</SelectItem>
                                    <SelectItem value="PRODUZIONE">Produzione</SelectItem>
                                    <SelectItem value="QLTY_PACK">Qualità & Packaging</SelectItem>
                                    <SelectItem value="ESTERNA">Nessuna / Lavorazione Esterna</SelectItem>
                                  </SelectContent>
                                </Select>
                            </div>
                            <div className="flex flex-col justify-end space-y-3 pb-1">
                                <div className="flex items-center justify-between gap-2 px-1">
                                   <Label className="text-[10px] uppercase font-bold text-muted-foreground">Routing Esterno</Label>
                                   <Switch checked={phaseType.isExternalRouting} onCheckedChange={(val) => updatePhaseType(index, { isExternalRouting: val })} />
                                </div>
                                <div className="flex items-center justify-between gap-2 px-1">
                                   <Label className="text-[10px] uppercase font-bold text-muted-foreground">Fase Terminale (Fine Commessa)</Label>
                                   <Switch checked={phaseType.isTerminal} onCheckedChange={(val) => updatePhaseType(index, { isTerminal: val })} />
                                </div>
                            </div>
                            <Button 
                              variant="ghost" 
                              size="icon" 
                              className="absolute -top-2 -right-2 h-7 w-7 rounded-full bg-destructive/10 text-destructive opacity-0 group-hover:opacity-100 transition-opacity"
                              onClick={() => removePhaseType(index)}
                            >
                              <Trash2 className="h-3 w-3" />
                            </Button>
                        </div>
                    ))}
                </CardContent>
              </Card>
            </TabsContent>

            {/* MATERIAL SESSION CATEGORIES */}
            <TabsContent value="sessions" className="space-y-4 pt-4">
                <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle>Categorie Sessioni Materiale</CardTitle>
                    <CardDescription>Raggruppamenti per la gestione dei carichi attivi dei materiali.</CardDescription>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => addListItem('materialSessionCategories')} className="gap-1">
                    <Plus className="h-4 w-4" /> Aggiungi Categoria
                  </Button>
                </CardHeader>
                <CardContent>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        {settings.materialSessionCategories.map((cat, index) => (
                            <div key={index} className="flex gap-2">
                                <Input value={cat} onChange={(e) => updateListItem('materialSessionCategories', index, e.target.value.toUpperCase())} />
                                <Button variant="ghost" size="icon" onClick={() => removeListItem('materialSessionCategories', index)} className="text-destructive shrink-0">
                                    <Trash2 className="h-4 w-4" />
                                </Button>
                            </div>
                        ))}
                    </div>
                </CardContent>
              </Card>
            </TabsContent>

            {/* DISEGNI ODL (CARTELLA LOCALE PC) */}
            <TabsContent value="drawings" className="space-y-4 pt-4">
              <LocalDrawingFolderCard />
            </TabsContent>

            {/* GENERAL SETTINGS */}
            <TabsContent value="general" className="space-y-4 pt-4">
               <Card>
                <CardHeader>
                  <CardTitle>Impostazioni Generali</CardTitle>
                  <CardDescription>Regole di formattazione e comportamenti globali del sistema.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <div className="space-y-2 border p-4 rounded-lg bg-muted/5 max-w-2xl">
                    <Label className="text-base font-semibold">Regola Generazione QR Code Commessa</Label>
                    <p className="text-sm text-muted-foreground pb-2">
                      Definisci il formato del QR code generato per l'ODL. Puoi usare le variabili: <br />
                      <code className="text-xs bg-muted p-1 rounded">{'{'}ordinePF{'}'}</code>, 
                      <code className="text-xs bg-muted p-1 rounded mx-1">{'{'}details{'}'}</code> (Codice Articolo), 
                      <code className="text-xs bg-muted p-1 rounded mx-1">{'{'}qta{'}'}</code>, 
                      <code className="text-xs bg-muted p-1 rounded">{'{'}numeroODLInterno{'}'}</code>
                    </p>
                    <Input 
                        value={settings.jobOrderQrCodeRule || '{ordinePF}@{details}@{qta}'} 
                        onChange={(e) => setSettings({ ...settings, jobOrderQrCodeRule: e.target.value })} 
                        placeholder="Es. {ordinePF}@{details}@{qta}" 
                        className="font-mono"
                    />
                    <p className="text-xs text-muted-foreground mt-2">
                      Esempio Risultato: {
                        (settings.jobOrderQrCodeRule || '{ordinePF}@{details}@{qta}')
                        .replace('{ordinePF}', 'COM001')
                        .replace('{details}', 'ART123')
                        .replace('{qta}', '100')
                        .replace('{numeroODLInterno}', '0001-26')
                      }
                    </p>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

          </Tabs>
        </div>
      </AppShell>
    </AdminAuthGuard>
  );
}
