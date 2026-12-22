
"use client";

import React, { useEffect, useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import * as z from 'zod';
import { useForm, useFieldArray } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { PlusCircle, Trash2, Save, Loader2, Check, FileText, Upload, Image as ImageIcon, Ship, ExternalLink, Layers } from 'lucide-react';
import { Separator } from '@/components/ui/separator';
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage';
import { storage } from '@/lib/firebase';

import type { Article, Department, KitPosition, RawMaterial, UnitOfMeasure, WorkCycle } from '@/types';
import { saveArticle, getWorkCycles } from './actions';
import { KitPositionsEditor } from './KitPositionsEditor';
import {
  aggregateKitPositionsToBom,
  createEmptyKitPosition,
  normalizeKitComponentCode,
  sanitizeKitPositionsForFirestore,
  type KitRawMaterialMeta,
} from '@/lib/kit-article-utils';
import { getDepartments } from '../department-management/actions';
import { getRawMaterials, getMaterialsByCodes } from '../raw-material-management/actions';
import { getGlobalSettings } from '@/lib/settings-actions';
import { findMaterialTypeConfig, GlobalSettings } from '@/lib/settings-types';
import { calculateBOMRequirement } from '@/lib/inventory-utils';
import {
  NO_DEPARTMENT_VALUE,
  buildDepartmentOptions,
} from '@/lib/department-utils';
import {
  NO_CYCLE_VALUE,
  isValidRadixSelectChange,
  mapArticleToQuickEditForm,
  resolveArticleRoutingFieldsForSave,
} from '@/lib/article-quick-edit-utils';
import {
  doesMaterialRequireCutLength,
  getCutLengthGuardrailStatus,
  optionalCutLengthMmSchema,
  optionalScrapPercentageSchema,
} from '@/lib/bom-import-utils';

const bomItemSchema = z.object({
  component: z.string().optional(),
  unit: z.enum(['n', 'mt', 'kg']),
  quantity: z.coerce.number().positive("La quantità deve essere un numero positivo.").default(1),
  lunghezzaTaglioMm: optionalCutLengthMmSchema,
  scrapPercentage: optionalScrapPercentageSchema,
  note: z.string().optional(),
});


const articleSchema = z.object({
  id: z.string().optional(),
  code: z.string().min(3, "Il codice articolo è obbligatorio."),
  defaultDepartmentId: z.string().optional().default(''),
  billOfMaterials: z.array(bomItemSchema).optional().default([]),
  workCycleId: z.string().optional(),
  secondaryWorkCycleId: z.string().optional(),
  technicalNotes: z.string().optional().default(''),
  technicalDrawingUrl: z.string().optional().default(''),
  packagingType: z.string().optional(),
  packingInstructions: z.string().optional(),
  unitWeightKg: z.coerce.number().min(0).optional(),
  packagingTareWeightKg: z.coerce.number().min(0).optional(),
});

type ArticleFormValues = z.infer<typeof articleSchema>;

interface ArticleFormDialogProps {
  isOpen: boolean;
  onClose: (refresh?: boolean, updatedArticle?: Article, resolvedMaterials?: RawMaterial[]) => void;
  article: Article | null;
  workCycles?: WorkCycle[];
  departments?: Department[];
  globalSettings?: GlobalSettings | null;
  preloadedMaterials?: RawMaterial[];
  embedded?: boolean;
}

export default function ArticleFormDialog({
  isOpen,
  onClose,
  article,
  workCycles: initialWorkCycles,
  departments: initialDepartments,
  globalSettings: initialGlobalSettings,
  preloadedMaterials,
  embedded = false,
}: ArticleFormDialogProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [isPending, setIsPending] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const suggestionRefs = useRef<(HTMLDivElement | null)[]>([]);
  const bomRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const [lastRowAdded, setLastRowAdded] = useState<number | null>(null);

  const [materialCache, setMaterialCache] = useState<Record<string, RawMaterial>>({});
  const [suggestions, setSuggestions] = useState<RawMaterial[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [availableWorkCycles, setAvailableWorkCycles] = useState<WorkCycle[]>(initialWorkCycles || []);
  const [availableDepartments, setAvailableDepartments] = useState<Department[]>(initialDepartments || []);
  const [globalSettings, setGlobalSettings] = useState<GlobalSettings | null>(initialGlobalSettings || null);
  const [cyclesReady, setCyclesReady] = useState<boolean>(Boolean(initialWorkCycles && initialWorkCycles.length > 0));
  const [departmentsReady, setDepartmentsReady] = useState<boolean>(Boolean(initialDepartments && initialDepartments.length > 0));
  const [hydrationVersion, setHydrationVersion] = useState<number>(0);
  const [hydratedFingerprint, setHydratedFingerprint] = useState<string>('');

  // Load initial materials, work cycles, departments and global settings
  useEffect(() => {
    if (!isOpen) return;
    let isCancelled = false;

    if (initialWorkCycles && initialWorkCycles.length > 0) {
      setAvailableWorkCycles(initialWorkCycles);
      setCyclesReady(true);
    } else {
      setCyclesReady(false);
      getWorkCycles()
        .then((cycles) => {
          if (!isCancelled) setAvailableWorkCycles(cycles);
        })
        .catch(() => { })
        .finally(() => {
          if (!isCancelled) setCyclesReady(true);
        });
    }

    if (initialDepartments && initialDepartments.length > 0) {
      setAvailableDepartments(initialDepartments);
      setDepartmentsReady(true);
    } else {
      setDepartmentsReady(false);
      getDepartments()
        .then((depts) => {
          if (!isCancelled) setAvailableDepartments(depts);
        })
        .catch(() => { })
        .finally(() => {
          if (!isCancelled) setDepartmentsReady(true);
        });
    }

    if (initialGlobalSettings) {
      setGlobalSettings(initialGlobalSettings);
    } else {
      getGlobalSettings().then((s) => {
        if (!isCancelled) setGlobalSettings(s);
      }).catch(() => { });
    }

    const preloadedSet = new Set<string>();
    if (preloadedMaterials && preloadedMaterials.length > 0) {
      preloadedMaterials.forEach((m) => {
        if (m.code) preloadedSet.add(m.code.toUpperCase());
      });
      setMaterialCache((prev) => {
        const newC = { ...prev };
        preloadedMaterials.forEach((m) => {
          if (m.code) newC[m.code.toUpperCase()] = m;
        });
        return newC;
      });
    }

    if (article?.billOfMaterials || article?.kitPositions) {
      const missingCodes = Array.from(
        new Set(
          [
            ...(article.billOfMaterials || []).map((i) => (i.component || '').trim().toUpperCase()),
            ...(article.kitPositions || []).map((p) => (p.component || '').trim().toUpperCase()),
          ].filter((code) => code && !preloadedSet.has(code))
        )
      );
      if (missingCodes.length > 0) {
        getMaterialsByCodes(missingCodes).then((mats) => {
          if (isCancelled) return;
          setMaterialCache((prev) => {
            const newC = { ...prev };
            mats.forEach((m) => {
              if (m.code) newC[m.code.toUpperCase()] = m;
            });
            return newC;
          });
        }).catch(() => { });
      }
    }

    return () => {
      isCancelled = true;
    };
  }, [isOpen, article, initialWorkCycles, initialDepartments, initialGlobalSettings, preloadedMaterials]);

  const handleSearch = (term: string) => {
    if (term.length < 2) {
      setSuggestions([]);
      setIsSearching(false);
      return;
    }
    if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
    setIsSearching(true);
    searchTimeoutRef.current = setTimeout(async () => {
      const mats = await getRawMaterials(term);
      setSuggestions(mats);
      setMaterialCache(prev => {
        const newC = { ...prev };
        mats.forEach(m => newC[m.code.toUpperCase()] = m);
        return newC;
      });
      setIsSearching(false);
    }, 300);
  };

  const departmentOptions = React.useMemo(
    () => buildDepartmentOptions(availableDepartments),
    [availableDepartments]
  );

  const form = useForm<ArticleFormValues>({
    resolver: zodResolver(articleSchema),
    defaultValues: {
      code: '',
      defaultDepartmentId: '',
      billOfMaterials: [],
      workCycleId: NO_CYCLE_VALUE,
      secondaryWorkCycleId: NO_CYCLE_VALUE,
      technicalNotes: '',
      technicalDrawingUrl: '',
    },
  });

  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: "billOfMaterials",
  });

  const [isUploadingDrawing, setIsUploadingDrawing] = useState(false);
  const [isRemovingDrawing, setIsRemovingDrawing] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isKit, setIsKit] = useState<boolean>(false);
  const [kitPositions, setKitPositions] = useState<KitPosition[]>([]);
  const [missingCutPositionIds, setMissingCutPositionIds] = useState<Set<string>>(new Set());

  const articleIdentity = article?.id || article?.code || '';
  const expectedFingerprint = React.useMemo(() => {
    if (!isOpen) return '';
    if (!article) return `new|${availableWorkCycles.length}|${availableDepartments.length}`;
    return [
      article.id || '',
      article.code || '',
      article.defaultDepartmentId ?? '',
      article.defaultDepartmentCode ?? '',
      article.department ?? '',
      article.workCycleId ?? '',
      article.secondaryWorkCycleId ?? '',
      article.technicalNotes ?? '',
      article.technicalDrawingUrl ?? '',
      article.packagingType ?? '',
      article.packingInstructions ?? '',
      String(article.unitWeightKg ?? 0),
      String(article.packagingTareWeightKg ?? 0),
      JSON.stringify(article.billOfMaterials || []),
      String(Boolean(article.isKit)),
      JSON.stringify(article.kitPositions || []),
      String(availableWorkCycles.length),
      String(availableDepartments.length),
    ].join('|');
  }, [isOpen, article, availableWorkCycles.length, availableDepartments.length]);

  useEffect(() => {
    setIsPending(false);
    setFocusedIndex(null);
    setSuggestions([]);
    setIsSearching(false);
    setUploadedFileName('');
  }, [articleIdentity]);

  // FASE 121: Idrata il form SOLO dopo che sia l'articolo sia cicli e reparti sono pronti
  useEffect(() => {
    if (!isOpen) {
      setHydratedFingerprint('');
      return;
    }
    if (!cyclesReady || !departmentsReady) return;
    if (hydratedFingerprint === expectedFingerprint) return;

    setUploadedFileName('');
    if (article) {
      const mapped = mapArticleToQuickEditForm(article, availableWorkCycles, availableDepartments);
      setIsKit(mapped.isKit);
      setKitPositions(mapped.kitPositions);
      setMissingCutPositionIds(new Set());
      form.reset({
        id: mapped.id,
        code: mapped.code,
        defaultDepartmentId: mapped.defaultDepartmentId,
        billOfMaterials: mapped.billOfMaterials,
        workCycleId: mapped.workCycleId,
        secondaryWorkCycleId: mapped.secondaryWorkCycleId,
        technicalNotes: mapped.technicalNotes,
        technicalDrawingUrl: mapped.technicalDrawingUrl,
        packagingType: mapped.packagingType,
        packingInstructions: mapped.packingInstructions,
        unitWeightKg: mapped.unitWeightKg,
        packagingTareWeightKg: mapped.packagingTareWeightKg,
      });
    } else {
      setIsKit(false);
      setKitPositions([]);
      setMissingCutPositionIds(new Set());
      const defaultBOM = Array.from({ length: 5 }, () => ({
        component: '',
        unit: 'n' as const,
        quantity: 1,
        lunghezzaTaglioMm: undefined,
        note: '',
      }));
      form.reset({
        id: undefined,
        code: '',
        defaultDepartmentId: '',
        billOfMaterials: defaultBOM,
        workCycleId: NO_CYCLE_VALUE,
        secondaryWorkCycleId: NO_CYCLE_VALUE,
        technicalNotes: '',
        technicalDrawingUrl: '',
        packagingType: '',
        packingInstructions: '',
        unitWeightKg: 0,
        packagingTareWeightKg: 0,
      });
    }
    setHydratedFingerprint(expectedFingerprint);
    setHydrationVersion((v) => v + 1);
  }, [isOpen, cyclesReady, departmentsReady, expectedFingerprint, hydratedFingerprint, article, availableWorkCycles, availableDepartments, form]);

  const isHydrating = isOpen && (!cyclesReady || !departmentsReady || hydratedFingerprint !== expectedFingerprint);

  const handleDrawingFileUpload = async (file: File) => {
    const allowedTypes = ['image/png', 'image/jpeg', 'application/pdf'];
    if (!allowedTypes.includes(file.type)) {
      toast({
        variant: 'destructive',
        title: 'Formato non supportato',
        description: 'Seleziona un file PNG, JPEG o PDF.',
      });
      return;
    }

    const rawCode = (form.getValues('code') || article?.code || article?.id || 'ART').trim().toUpperCase();
    const cleanArticleId = rawCode.replace(/[^A-Z0-9._-]/g, '_') || 'ART';
    const safeFileName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storagePath = `technical_drawings/${cleanArticleId}_${Date.now()}_${safeFileName}`;

    setIsUploadingDrawing(true);
    try {
      const storageRef = ref(storage, storagePath);
      await uploadBytes(storageRef, file);
      const downloadURL = await getDownloadURL(storageRef);

      form.setValue('technicalDrawingUrl', downloadURL, { shouldDirty: true, shouldValidate: true });
      setUploadedFileName(file.name);
      toast({
        title: 'Disegno Caricato',
        description: `Il file "${file.name}" è stato caricato con successo.`,
      });
    } catch (error: any) {
      console.error('Errore upload disegno tecnico:', error);
      toast({
        variant: 'destructive',
        title: 'Errore Upload',
        description: error?.message || 'Impossibile caricare il file su Firebase Storage.',
      });
    } finally {
      setIsUploadingDrawing(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRemoveDrawing = async () => {
    const currentUrl = form.getValues('technicalDrawingUrl');
    if (!currentUrl) return;

    setIsRemovingDrawing(true);
    try {
      try {
        const fileRef = ref(storage, currentUrl);
        await deleteObject(fileRef);
      } catch (storageErr) {
        console.warn('Avviso rimozione file da Firebase Storage (potrebbe non esistere più):', storageErr);
      }
      form.setValue('technicalDrawingUrl', '', { shouldDirty: true, shouldValidate: true });
      setUploadedFileName('');
      toast({
        title: 'Disegno Rimosso',
        description: 'Il disegno tecnico è stato rimosso.',
      });
    } finally {
      setIsRemovingDrawing(false);
    }
  };

  // UX REFINEMENT: SYNC UNIT OF MEASURE ON MATCH (FOR COPY-PASTE)
  const bomData = form.watch("billOfMaterials");
  useEffect(() => {
    bomData.forEach((item, index) => {
      if (item.component) {
        const match = materialCache[item.component.toUpperCase()];
        if (match && match.unitOfMeasure !== item.unit) {
          form.setValue(`billOfMaterials.${index}.unit`, match.unitOfMeasure as any);
        }
      }
    });
  }, [bomData, materialCache, form]);

  // UX REFINEMENT: AUTO-FOCUS NEW ROW
  useEffect(() => {
    if (lastRowAdded !== null) {
      const timer = setTimeout(() => {
        bomRefs.current[`${lastRowAdded}-component`]?.focus();
        setLastRowAdded(null);
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [lastRowAdded]);

  const focusRowField = (index: number, field: string) => {
    bomRefs.current[`${index}-${field}`]?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent, index: number, field: 'component' | 'quantity' | 'lunghezzaTaglioMm' | 'scrapPercentage' | 'note') => {
    if (e.key === 'Enter') {
      e.preventDefault(); // Evita submit form

      if (field === 'component') focusRowField(index, 'quantity');
      else if (field === 'quantity') {
        if (bomRefs.current[`${index}-lunghezzaTaglioMm`]) focusRowField(index, 'lunghezzaTaglioMm');
        else if (bomRefs.current[`${index}-scrapPercentage`]) focusRowField(index, 'scrapPercentage');
        else focusRowField(index, 'note');
      }
      else if (field === 'lunghezzaTaglioMm') {
        if (bomRefs.current[`${index}-scrapPercentage`]) focusRowField(index, 'scrapPercentage');
        else focusRowField(index, 'note');
      }
      else if (field === 'scrapPercentage') focusRowField(index, 'note');
      else if (field === 'note') {
        if (index < fields.length - 1) {
          focusRowField(index + 1, 'component');
        } else {
          // Se siamo all'ultima riga, aggiungine una nuova
          setLastRowAdded(fields.length);
          append({ component: '', unit: 'n', quantity: 1, lunghezzaTaglioMm: undefined, scrapPercentage: undefined, note: '' });
        }
      }
    }
  };

  const onSubmit = async (data: ArticleFormValues) => {
    if (isPending || isHydrating) return;
    setIsPending(true);
    try {
      const routingFields = resolveArticleRoutingFieldsForSave({
        formDepartment: data.defaultDepartmentId,
        formWorkCycleId: data.workCycleId,
        formSecondaryWorkCycleId: data.secondaryWorkCycleId,
        sourceArticle: article,
        availableCycles: availableWorkCycles,
        availableDepartments,
        dirtyFields: {
          defaultDepartmentId: Boolean(form.formState.dirtyFields.defaultDepartmentId),
          workCycleId: Boolean(form.formState.dirtyFields.workCycleId),
          secondaryWorkCycleId: Boolean(form.formState.dirtyFields.secondaryWorkCycleId),
        },
      });

      if (isKit) {
        const nonEmptyKitPositions = kitPositions.filter(
          (p) => normalizeKitComponentCode(p.component).length > 0
        );
        if (nonEmptyKitPositions.length === 0) {
          toast({
            title: "Posizioni KIT mancanti",
            description: "Inserisci almeno una posizione con codice materia prima per salvare un Articolo KIT.",
            variant: "destructive",
          });
          setIsPending(false);
          return;
        }

        const effectiveMaterialCache: Record<string, RawMaterial> = { ...materialCache };
        const missingCodes = Array.from(
          new Set(
            nonEmptyKitPositions
              .map((p) => normalizeKitComponentCode(p.component))
              .filter((code) => code && !effectiveMaterialCache[code])
          )
        );
        if (missingCodes.length > 0) {
          try {
            const fetchedMats = await getMaterialsByCodes(missingCodes);
            fetchedMats.forEach((m) => {
              if (m.code) effectiveMaterialCache[m.code.toUpperCase()] = m;
            });
            setMaterialCache((prev) => ({ ...prev, ...effectiveMaterialCache }));
          } catch (fetchErr) {
            console.warn('Avviso caricamento materiali mancanti pre-submit KIT:', fetchErr);
          }
        }

        const missingCutIds = new Set<string>();
        const metaMap = new Map<string, KitRawMaterialMeta>();
        for (const pos of nonEmptyKitPositions) {
          const compCode = normalizeKitComponentCode(pos.component);
          const material = effectiveMaterialCache[compCode];
          const typeConfig =
            material && globalSettings
              ? findMaterialTypeConfig(material.type, globalSettings)
              : null;
          const resolvedUnit = (material?.unitOfMeasure as UnitOfMeasure) || pos.unit || 'mt';
          const requiresMandatoryCut = doesMaterialRequireCutLength(material, typeConfig, resolvedUnit);
          metaMap.set(compCode, {
            unitOfMeasure: resolvedUnit,
            requiresCutLength: requiresMandatoryCut,
          });
          const cutVal = typeof pos.lunghezzaTaglioMm === 'number' ? pos.lunghezzaTaglioMm : 0;
          if (requiresMandatoryCut && (!Number.isFinite(cutVal) || cutVal <= 0)) {
            missingCutIds.add(pos.id);
          }
        }

        setMissingCutPositionIds(missingCutIds);
        if (missingCutIds.size > 0) {
          toast({
            title: "Verifica Posizioni KIT",
            description: "Compila la L. Taglio (mm) obbligatoria per tutte le posizioni con materiale a lunghezza.",
            variant: "destructive",
          });
          setIsPending(false);
          return;
        }

        const sanitizedPositions = sanitizeKitPositionsForFirestore(
          nonEmptyKitPositions,
          (comp, fallback) =>
            (effectiveMaterialCache[comp]?.unitOfMeasure as UnitOfMeasure) || fallback
        );
        const aggregatedBom = aggregateKitPositionsToBom(sanitizedPositions, metaMap);

        const kitSavePayload = {
          ...data,
          id: article?.id || data.id,
          defaultDepartmentId: routingFields.defaultDepartmentId,
          defaultDepartmentCode: routingFields.defaultDepartmentCode,
          department: routingFields.department,
          workCycleId: routingFields.workCycleId,
          secondaryWorkCycleId: routingFields.secondaryWorkCycleId,
          isKit: true,
          kitPositions: sanitizedPositions,
          billOfMaterials: aggregatedBom,
        };

        const result = await saveArticle(kitSavePayload);
        toast({
          title: result.success ? "Successo" : "Errore",
          description: result.message,
          variant: result.success ? "default" : "destructive",
        });
        if (result.success) {
          const canonicalCode = (data.code || '').toUpperCase().trim();
          const updatedArticle: Article = {
            ...(article || ({} as Article)),
            ...(result.article || {}),
            id: result.article?.id || article?.id || canonicalCode,
            code: result.article?.code || canonicalCode,
            defaultDepartmentId: routingFields.defaultDepartmentId,
            defaultDepartmentCode: routingFields.defaultDepartmentCode,
            department: routingFields.department,
            billOfMaterials: (result.article?.billOfMaterials || aggregatedBom) as Article['billOfMaterials'],
            isKit: true,
            kitPositions: result.article?.kitPositions || sanitizedPositions,
            workCycleId: routingFields.workCycleId,
            secondaryWorkCycleId: routingFields.secondaryWorkCycleId,
            technicalNotes: kitSavePayload.technicalNotes || '',
            technicalDrawingUrl: kitSavePayload.technicalDrawingUrl || '',
            packagingType: data.packagingType,
            packingInstructions: data.packingInstructions,
            unitWeightKg: data.unitWeightKg,
            packagingTareWeightKg: data.packagingTareWeightKg,
          };
          onClose(true, updatedArticle, Object.values(effectiveMaterialCache));
        }
        return;
      }

      const indexedNonEmptyRows = (data.billOfMaterials || [])
        .map((item, origIdx) => ({ item, origIdx }))
        .filter(({ item }) => item.component && item.component.trim() !== '');
      const nonEmptyRows = indexedNonEmptyRows.map(({ item }) => item);

      // FASE 105-BIS: Risolve eventuali componenti non ancora presenti in materialCache prima del salvataggio
      const effectiveMaterialCache: Record<string, RawMaterial> = { ...materialCache };
      const missingCodes = Array.from(
        new Set(
          nonEmptyRows
            .map((item) => (item.component || '').trim().toUpperCase())
            .filter((code) => code && !effectiveMaterialCache[code])
        )
      );
      if (missingCodes.length > 0) {
        try {
          const fetchedMats = await getMaterialsByCodes(missingCodes);
          fetchedMats.forEach((m) => {
            if (m.code) effectiveMaterialCache[m.code.toUpperCase()] = m;
          });
          setMaterialCache((prev) => ({ ...prev, ...effectiveMaterialCache }));
        } catch (fetchErr) {
          console.warn('Avviso caricamento materiali mancanti pre-submit BOM:', fetchErr);
        }
      }

      // FASE 147: Guardrail obbligatorietà L. Taglio su materiali a lunghezza (kg/mt / BOB)
      let hasBomCutLengthError = false;
      for (const { item, origIdx } of indexedNonEmptyRows) {
        const compCode = (item.component || '').trim().toUpperCase();
        const material = effectiveMaterialCache[compCode];
        const typeConfig =
          material && globalSettings
            ? findMaterialTypeConfig(material.type, globalSettings)
            : null;
        const resolvedUnit = (material?.unitOfMeasure as 'n' | 'mt' | 'kg') || item.unit;
        const requiresMandatoryCut = doesMaterialRequireCutLength(material, typeConfig, resolvedUnit);
        const cutVal = typeof item.lunghezzaTaglioMm === 'number' ? item.lunghezzaTaglioMm : 0;

        if (requiresMandatoryCut && (!Number.isFinite(cutVal) || cutVal <= 0)) {
          form.setError(`billOfMaterials.${origIdx}.lunghezzaTaglioMm`, {
            type: 'manual',
            message: 'Obbligatorio per calcolare i kg',
          });
          hasBomCutLengthError = true;
        }
      }

      if (hasBomCutLengthError) {
        toast({
          title: "Verifica Distinta Base",
          description: "Compila la L. Taglio (mm) obbligatoria per i materiali a lunghezza prima di salvare.",
          variant: "destructive",
        });
        setIsPending(false);
        return;
      }

      // Filter out empty rows and ensure codes are uppercase before sending to server
      const filteredData = {
        ...data,
        id: article?.id || data.id,
        defaultDepartmentId: routingFields.defaultDepartmentId,
        defaultDepartmentCode: routingFields.defaultDepartmentCode,
        department: routingFields.department,
        workCycleId: routingFields.workCycleId,
        secondaryWorkCycleId: routingFields.secondaryWorkCycleId,
        isKit: false,
        kitPositions: [],
        billOfMaterials: nonEmptyRows.map((item) => {
          const compCode = (item.component || '').trim().toUpperCase();
          const material = effectiveMaterialCache[compCode];
          const typeConfig =
            material && globalSettings
              ? findMaterialTypeConfig(material.type, globalSettings)
              : null;
          const resolvedUnit = (material?.unitOfMeasure as 'n' | 'mt' | 'kg') || item.unit;
          const requiresCut = doesMaterialRequireCutLength(material, typeConfig, resolvedUnit);
          const enableScrap = typeConfig?.enableScrap === true;
          const validCutLength =
            requiresCut && typeof item.lunghezzaTaglioMm === 'number' && item.lunghezzaTaglioMm > 0
              ? item.lunghezzaTaglioMm
              : null;
          const rawScrap = Number(item.scrapPercentage);
          const validScrapPercentage =
            enableScrap && Number.isFinite(rawScrap) && rawScrap > 0 ? rawScrap : null;

          return {
            ...item,
            component: compCode,
            unit: resolvedUnit,
            lunghezzaTaglioMm: validCutLength,
            scrapPercentage: validScrapPercentage,
          };
        }),
      };
      const result = await saveArticle(filteredData);
      toast({
        title: result.success ? "Successo" : "Errore",
        description: result.message,
        variant: result.success ? "default" : "destructive",
      });
      if (result.success) {
        const canonicalCode = (data.code || '').toUpperCase().trim();
        const updatedArticle: Article = {
          ...(article || ({} as Article)),
          ...(result.article || {}),
          id: result.article?.id || article?.id || canonicalCode,
          code: result.article?.code || canonicalCode,
          defaultDepartmentId: routingFields.defaultDepartmentId,
          defaultDepartmentCode: routingFields.defaultDepartmentCode,
          department: routingFields.department,
          billOfMaterials: (filteredData.billOfMaterials || []) as Article['billOfMaterials'],
          isKit: false,
          kitPositions: [],
          workCycleId: routingFields.workCycleId,
          secondaryWorkCycleId: routingFields.secondaryWorkCycleId,
          technicalNotes: filteredData.technicalNotes || '',
          technicalDrawingUrl: filteredData.technicalDrawingUrl || '',
          packagingType: data.packagingType,
          packingInstructions: data.packingInstructions,
          unitWeightKg: data.unitWeightKg,
          packagingTareWeightKg: data.packagingTareWeightKg,
        };
        onClose(true, updatedArticle, Object.values(effectiveMaterialCache));
      }
    } catch (err: any) {
      console.error("Errore salvataggio distinta base:", err);
      toast({
        title: "Errore",
        description: err?.message || "Impossibile salvare la distinta base.",
        variant: "destructive",
      });
    } finally {
      setIsPending(false);
    }
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (focusedIndex !== null && !suggestionRefs.current[focusedIndex]?.contains(event.target as Node)) {
        setFocusedIndex(null);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [focusedIndex]);

  const innerContent = (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      {!embedded && (
        <DialogHeader className="p-6 pb-2">
          <DialogTitle>{article ? `Modifica Distinta Base: ${article.code}` : 'Crea Nuovo Articolo'}</DialogTitle>
          <DialogDescription>
            Definisci i componenti. Puoi digitare, incollare o selezionare dai suggerimenti.
          </DialogDescription>
        </DialogHeader>
      )}
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="flex-1 flex flex-col overflow-hidden">
          <div className="p-4 border-b space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="code"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Codice Articolo</FormLabel>
                    <FormControl>
                      <Input placeholder="Es. ART-00123" {...field} disabled={!!article} className="font-bold" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="defaultDepartmentId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Reparto di Appartenenza (Predefinito)</FormLabel>
                    <Select
                      key={`bom-dept-${hydrationVersion}-${departmentOptions.length}`}
                      disabled={isHydrating}
                      onValueChange={(val) => {
                        if (!isValidRadixSelectChange(val)) return;
                        field.onChange(val === NO_DEPARTMENT_VALUE ? '' : val);
                      }}
                      value={field.value || NO_DEPARTMENT_VALUE}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Seleziona reparto predefinito..." />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value={NO_DEPARTMENT_VALUE}>Nessuno (usa fallback)</SelectItem>
                        {departmentOptions.map((dept) => (
                          <SelectItem key={dept.value} value={dept.value}>
                            {dept.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="workCycleId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Ciclo Predefinito (Opzionale)</FormLabel>
                    <Select
                      key={`bom-cycle1-${hydrationVersion}-${availableWorkCycles.length}`}
                      disabled={isHydrating}
                      onValueChange={(val) => {
                        if (!isValidRadixSelectChange(val)) return;
                        field.onChange(val);
                      }}
                      value={field.value || NO_CYCLE_VALUE}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Seleziona ciclo..." />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value={NO_CYCLE_VALUE}>Nessun ciclo (Manuale)</SelectItem>
                        {availableWorkCycles.map(c => (
                          <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="secondaryWorkCycleId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Ciclo Secondario (Opzionale)</FormLabel>
                    <Select
                      key={`bom-cycle2-${hydrationVersion}-${availableWorkCycles.length}`}
                      disabled={isHydrating}
                      onValueChange={(val) => {
                        if (!isValidRadixSelectChange(val)) return;
                        field.onChange(val);
                      }}
                      value={field.value || NO_CYCLE_VALUE}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Seleziona ciclo..." />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value={NO_CYCLE_VALUE}>Nessun ciclo (Manuale)</SelectItem>
                        {availableWorkCycles.map(c => (
                          <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            {/* Switch opzionale Articolo KIT BF (FASE 154) */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2">
              <div className="flex items-center gap-2.5">
                <Switch
                  id="article-is-kit-switch"
                  checked={isKit}
                  disabled={embedded && Boolean(article?.isKit)}
                  onCheckedChange={(checked) => {
                    setIsKit(checked);
                    if (checked && kitPositions.length === 0) {
                      setKitPositions([createEmptyKitPosition('1')]);
                    }
                  }}
                />
                <Label
                  htmlFor="article-is-kit-switch"
                  className="text-xs font-semibold cursor-pointer flex items-center gap-1.5"
                >
                  <Layers className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                  Articolo KIT (Multi-posizione)
                </Label>
                {isKit && (
                  <Badge
                    variant="outline"
                    className="border-indigo-500/50 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[10px]"
                  >
                    BOM MRP auto-aggregata · Stampa A4 Verticale
                  </Badge>
                )}
              </div>
              {embedded && article?.isKit && (
                <span className="text-[11px] text-muted-foreground">
                  KIT ({kitPositions.length} pos.) — modifica completa in Anagrafica Articoli
                </span>
              )}
            </div>
          </div>

          <ScrollArea className="flex-1">
            <div className="p-4 space-y-4">
              {isKit ? (
                <KitPositionsEditor
                  articleCode={form.watch('code') || article?.code || 'KIT'}
                  positions={kitPositions}
                  onChange={(next) => {
                    setKitPositions(next);
                    if (missingCutPositionIds.size > 0) setMissingCutPositionIds(new Set());
                  }}
                  materialCache={materialCache}
                  onMaterialsResolved={(mats) => {
                    setMaterialCache((prev) => {
                      const next = { ...prev };
                      mats.forEach((m) => {
                        if (m.code) next[m.code.toUpperCase()] = m;
                      });
                      return next;
                    });
                  }}
                  globalSettings={globalSettings}
                  missingCutPositionIds={missingCutPositionIds}
                />
              ) : (
                <>
                  <h4 className="font-semibold text-sm uppercase tracking-wider text-muted-foreground">Componenti Distinta Base</h4>
                  {fields.map((field, index) => {
                    const currentValue = form.watch(`billOfMaterials.${index}.component`) || '';
                    const rowQty = Number(form.watch(`billOfMaterials.${index}.quantity`)) || 0;
                    const rowCut = Number(form.watch(`billOfMaterials.${index}.lunghezzaTaglioMm`)) || 0;
                    const rowScrap = Number(form.watch(`billOfMaterials.${index}.scrapPercentage`)) || 0;
                    const rowUnit = form.watch(`billOfMaterials.${index}.unit`) || 'n';
                    const componentMaterial = materialCache[currentValue.toUpperCase()];
                    const typeConfig = componentMaterial && globalSettings
                      ? findMaterialTypeConfig(componentMaterial.type, globalSettings)
                      : null;
                    const requiresCut = typeConfig ? typeConfig.requiresCutLength !== false : true;
                    const requiresMandatoryCut =
                      Boolean(componentMaterial) &&
                      doesMaterialRequireCutLength(componentMaterial, typeConfig, rowUnit);
                    const cutGuardrail = getCutLengthGuardrailStatus(rowCut);
                    const isMissingRequiredCut = requiresMandatoryCut && (!rowCut || rowCut <= 0);
                    const enableScrap = typeConfig?.enableScrap === true;

                    return (
                      <div key={field.id} className="grid grid-cols-12 gap-3 p-4 border rounded-lg relative bg-muted/10">
                        <div className={cn("col-span-12", enableScrap && requiresCut ? "sm:col-span-3" : "sm:col-span-4")}>
                          <FormField
                            control={form.control}
                            name={`billOfMaterials.${index}.component`}
                            render={({ field }) => (
                              <FormItem className="relative">
                                <FormLabel className="flex items-center justify-between">
                                  <span>Componente</span>
                                  {componentMaterial && (
                                    <span className="text-[10px] text-green-600 dark:text-green-400 flex items-center font-normal truncate max-w-[150px]" title={componentMaterial.description}>
                                      <Check className="h-3 w-3 mr-1 flex-shrink-0" />
                                      <span className="truncate">{componentMaterial.description}</span>
                                    </span>
                                  )}
                                </FormLabel>
                                <FormControl>
                                  <Input
                                    {...(() => { const { ref: fieldRef, ...rest } = field; return rest; })()}
                                    ref={(el) => {
                                      field.ref(el);
                                      if (el) bomRefs.current[`${index}-component`] = el;
                                    }}
                                    placeholder="Digita o incolla..."
                                    className="font-mono uppercase"
                                    autoComplete="off"
                                    onFocus={() => { setFocusedIndex(index); handleSearch(currentValue); }}
                                    onChange={(e) => {
                                      const val = e.target.value.toUpperCase();
                                      field.onChange(val);
                                      handleSearch(val);
                                    }}
                                    onKeyDown={(e) => handleKeyDown(e, index, 'component')}
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </div>
                        <div className="col-span-6 sm:col-span-2">
                          <FormField
                            control={form.control}
                            name={`billOfMaterials.${index}.quantity`}
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Q.tà per Pz</FormLabel>
                                <FormControl>
                                  <Input
                                    {...(() => { const { ref: fieldRef, ...rest } = field; return rest; })()}
                                    ref={(el) => { field.ref(el); if (el) bomRefs.current[`${index}-quantity`] = el; }}
                                    type="number"
                                    step="any"
                                    onWheel={(e) => e.currentTarget.blur()}
                                    onKeyDown={(e) => handleKeyDown(e, index, 'quantity')}
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </div>

                        {requiresCut && (
                          <div className="col-span-6 sm:col-span-2 animate-in fade-in zoom-in duration-300">
                            <FormField
                              control={form.control}
                              name={`billOfMaterials.${index}.lunghezzaTaglioMm`}
                              render={({ field, fieldState }) => (
                                <FormItem>
                                  <FormLabel className={cn(isMissingRequiredCut && "text-destructive font-semibold")}>
                                    L. Taglio (mm){requiresMandatoryCut ? ' *' : ''}
                                  </FormLabel>
                                  <FormControl>
                                    <Input
                                      {...(() => { const { ref: fieldRef, ...rest } = field; return rest; })()}
                                      ref={(el) => { field.ref(el); if (el) bomRefs.current[`${index}-lunghezzaTaglioMm`] = el; }}
                                      type="number"
                                      step="any"
                                      placeholder="-"
                                      value={field.value ?? ''}
                                      disabled={componentMaterial?.unitOfMeasure === 'n'}
                                      onWheel={(e) => e.currentTarget.blur()}
                                      onKeyDown={(e) => handleKeyDown(e, index, 'lunghezzaTaglioMm')}
                                      className={cn(
                                        (isMissingRequiredCut || fieldState.error) &&
                                        "border-destructive focus-visible:ring-destructive",
                                        !isMissingRequiredCut &&
                                        !fieldState.error &&
                                        cutGuardrail.level === 'warning' &&
                                        "border-amber-500 focus-visible:ring-amber-500"
                                      )}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                  {!fieldState.error && isMissingRequiredCut && (
                                    <p className="text-[11px] font-medium text-destructive">
                                      Obbligatorio per calcolare i kg
                                    </p>
                                  )}
                                  {!fieldState.error && cutGuardrail.level === 'warning' && (
                                    <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                                      {cutGuardrail.message}
                                    </p>
                                  )}
                                </FormItem>
                              )}
                            />
                          </div>
                        )}

                        {enableScrap && (
                          <div className="col-span-6 sm:col-span-2 animate-in fade-in zoom-in duration-300">
                            <FormField
                              control={form.control}
                              name={`billOfMaterials.${index}.scrapPercentage`}
                              render={({ field }) => (
                                <FormItem>
                                  <FormLabel>Scarto (%)</FormLabel>
                                  <FormControl>
                                    <Input
                                      {...(() => { const { ref: fieldRef, ...rest } = field; return rest; })()}
                                      ref={(el) => { field.ref(el); if (el) bomRefs.current[`${index}-scrapPercentage`] = el; }}
                                      type="number"
                                      step="any"
                                      min={0}
                                      placeholder="0"
                                      value={field.value ?? ''}
                                      onWheel={(e) => e.currentTarget.blur()}
                                      onKeyDown={(e) => handleKeyDown(e, index, 'scrapPercentage')}
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </div>
                        )}

                        <div className={cn("col-span-10", enableScrap && requiresCut ? "sm:col-span-2" : "sm:col-span-3")}>
                          <FormField
                            control={form.control}
                            name={`billOfMaterials.${index}.note`}
                            render={({ field }) => (
                              <FormItem>
                                <FormLabel>Note</FormLabel>
                                <FormControl>
                                  <Input
                                    {...(() => { const { ref: fieldRef, ...rest } = field; return rest; })()}
                                    ref={(el) => { field.ref(el); if (el) bomRefs.current[`${index}-note`] = el; }}
                                    placeholder="..."
                                    value={field.value ?? ''}
                                    onKeyDown={(e) => handleKeyDown(e, index, 'note')}
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                        </div>

                        <div className="col-span-2 sm:col-span-1 flex items-end pb-2">
                          <Button type="button" variant="ghost" size="icon" onClick={() => remove(index)} className="text-destructive">
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>

                        {componentMaterial && (() => {
                          const previewReq = calculateBOMRequirement(
                            1,
                            {
                              quantity: rowQty,
                              lunghezzaTaglioMm: requiresCut && rowCut > 0 ? rowCut : undefined,
                              unit: (componentMaterial.unitOfMeasure as any) || rowUnit,
                              scrapPercentage: enableScrap ? rowScrap : 0,
                            },
                            componentMaterial,
                            (typeConfig || { defaultUnit: componentMaterial.unitOfMeasure || rowUnit }) as any
                          );
                          return (
                            <div className="col-span-12 pt-2 border-t border-border/40 text-xs text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="font-mono font-semibold text-foreground/80">
                                1 pz → Netto {previewReq.netInBaseUnits.toFixed(3)} {previewReq.baseUnit}
                              </span>
                              {previewReq.netWeightKg > 0 && previewReq.baseUnit !== 'kg' && (
                                <span className="font-mono text-[11px]">({previewReq.netWeightKg.toFixed(3)} kg)</span>
                              )}
                              {previewReq.appliedScrapPercent > 0 && (
                                <span className="font-mono font-semibold text-amber-600 dark:text-amber-400">
                                  · +{previewReq.appliedScrapPercent}% → Approvv. {previewReq.totalInBaseUnits.toFixed(3)} {previewReq.baseUnit}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </div>
                    )
                  })}
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full mt-4 border-dashed"
                    onClick={() => {
                      setLastRowAdded(fields.length);
                      append({ component: '', unit: 'n', quantity: 1, lunghezzaTaglioMm: undefined, note: '' });
                    }}
                  >
                    <PlusCircle className="mr-2 h-4 w-4" />
                    Aggiungi Riga Componente
                  </Button>
                </>
              )}

              <Separator className="my-8" />

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="font-semibold text-sm uppercase tracking-wider text-muted-foreground flex items-center">
                    <FileText className="mr-2 h-4 w-4" />
                    NOTE TECNICHE E DISEGNO
                  </h4>
                </div>

                <div className="space-y-4 p-4 border rounded-lg bg-muted/10">
                  {/* 1. Note Tecniche Testuali */}
                  <FormField
                    control={form.control}
                    name="technicalNotes"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Note Tecniche / Istruzioni Speciali ODL</FormLabel>
                        <FormControl>
                          <Textarea
                            {...field}
                            value={field.value ?? ''}
                            placeholder="Inserisci note tecniche o istruzioni speciali..."
                            className="min-h-[110px] resize-y"
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* 2. Upload Disegno Tecnico (PNG / JPEG / PDF) su Firebase Storage */}
                  <div className="space-y-2">
                    <FormLabel className="block">Disegno Tecnico / Immagine ODL (PNG, JPEG, PDF)</FormLabel>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png, image/jpeg, application/pdf"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          void handleDrawingFileUpload(file);
                        }
                      }}
                    />

                    {(() => {
                      const currentDrawingUrl = form.watch('technicalDrawingUrl') || '';
                      const isPdfUrl =
                        currentDrawingUrl.toLowerCase().includes('.pdf') ||
                        uploadedFileName.toLowerCase().endsWith('.pdf');

                      let displayFileName = uploadedFileName;
                      if (!displayFileName && currentDrawingUrl) {
                        try {
                          const decoded = decodeURIComponent(currentDrawingUrl);
                          const afterSlash = decoded.split('/').pop() || '';
                          displayFileName = afterSlash.split('?')[0] || 'Disegno caricato';
                        } catch {
                          displayFileName = 'Disegno caricato';
                        }
                      }

                      return (
                        <div className="space-y-3">
                          {!currentDrawingUrl ? (
                            <div
                              onDragOver={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setIsDragOver(true);
                              }}
                              onDragLeave={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setIsDragOver(false);
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setIsDragOver(false);
                                const file = e.dataTransfer.files?.[0];
                                if (file) {
                                  void handleDrawingFileUpload(file);
                                }
                              }}
                              onClick={() => !isUploadingDrawing && fileInputRef.current?.click()}
                              className={cn(
                                "border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors flex flex-col items-center justify-center gap-2",
                                isDragOver
                                  ? "border-primary bg-primary/10"
                                  : "border-muted-foreground/30 hover:border-primary/60 hover:bg-muted/30",
                                isUploadingDrawing && "opacity-60 pointer-events-none"
                              )}
                            >
                              {isUploadingDrawing ? (
                                <>
                                  <Loader2 className="h-7 w-7 animate-spin text-primary" />
                                  <p className="text-sm font-medium">Caricamento disegno su Firebase Storage...</p>
                                </>
                              ) : (
                                <>
                                  <Upload className="h-7 w-7 text-muted-foreground" />
                                  <div className="text-sm font-medium">
                                    Trascina qui il file oppure <span className="text-primary underline">clicca per sfogliare</span>
                                  </div>
                                  <p className="text-xs text-muted-foreground">
                                    Formati supportati: PNG, JPEG, PDF
                                  </p>
                                </>
                              )}
                            </div>
                          ) : (
                            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 p-3 border rounded-lg bg-background">
                              <div className="flex items-center gap-3 min-w-0 flex-1">
                                {!isPdfUrl ? (
                                  <div className="h-20 w-28 rounded border bg-white flex items-center justify-center overflow-hidden shrink-0">
                                    <img
                                      src={currentDrawingUrl}
                                      alt="Anteprima Disegno Tecnico"
                                      className="max-h-full max-w-full object-contain"
                                    />
                                  </div>
                                ) : (
                                  <div className="h-14 w-14 rounded border bg-muted flex items-center justify-center shrink-0">
                                    <FileText className="h-7 w-7 text-primary" />
                                  </div>
                                )}
                                <div className="min-w-0 flex-1 space-y-1">
                                  <p className="text-xs font-mono font-semibold truncate" title={displayFileName}>
                                    {displayFileName}
                                  </p>
                                  <a
                                    href={currentDrawingUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-xs text-blue-500 hover:underline"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                    <span>Apri file originale</span>
                                  </a>
                                </div>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={isUploadingDrawing || isRemovingDrawing}
                                  onClick={() => fileInputRef.current?.click()}
                                >
                                  {isUploadingDrawing ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                                  ) : (
                                    <ImageIcon className="h-3.5 w-3.5 mr-1.5" />
                                  )}
                                  Sostituisci
                                </Button>
                                <Button
                                  type="button"
                                  variant="destructive"
                                  size="sm"
                                  disabled={isRemovingDrawing || isUploadingDrawing}
                                  onClick={handleRemoveDrawing}
                                >
                                  {isRemovingDrawing ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                                  )}
                                  Rimuovi
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>

              <div className="space-y-4 border-t pt-8 pb-8">
                <h4 className="font-semibold text-sm uppercase tracking-wider text-muted-foreground flex items-center">
                  <Ship className="mr-2 h-4 w-4" />
                  Packing & Spedizioni
                </h4>
                <div className="grid grid-cols-2 gap-4">
                  <FormField
                    control={form.control}
                    name="packagingType"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Tipo Imballo (es. Scatola 50pz)</FormLabel>
                        <FormControl><Input {...field} /></FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="unitWeightKg"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Peso Unitario Articolo (Kg)</FormLabel>
                        <FormControl><Input type="number" step="0.001" {...field} /></FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="packagingTareWeightKg"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Peso Tara Imballo (Kg)</FormLabel>
                        <FormControl><Input type="number" step="0.001" {...field} /></FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="packingInstructions"
                    render={({ field }) => (
                      <FormItem className="col-span-2">
                        <FormLabel>Istruzioni Speciali Imballo</FormLabel>
                        <FormControl><Input {...field} placeholder="Es. sigillare con nastro personalizzato..." /></FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </div>
            </div>
          </ScrollArea>

          <DialogFooter className="p-4 border-t sticky bottom-0 bg-background">
            <Button type="button" variant="outline" onClick={() => onClose()}>Annulla</Button>
            <Button type="submit" disabled={isPending || isHydrating}>
              {isPending || isHydrating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              {isHydrating ? 'Caricamento...' : 'Salva Distinta Base'}
            </Button>
          </DialogFooter>
        </form>
      </Form>
    </div>
  );

  if (embedded) {
    return innerContent;
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-5xl h-[90vh] flex flex-col" onOpenAutoFocus={(e) => e.preventDefault()}>
        {innerContent}
      </DialogContent>
    </Dialog>
  );
}
