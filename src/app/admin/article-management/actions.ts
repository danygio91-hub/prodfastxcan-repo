
'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import type { Article, ArticlePhaseTime, Department, WorkCycle, RawMaterial, JobOrder } from '@/types';
import * as z from 'zod';
import { syncJobBOMItems } from '@/lib/inventory-utils';
import { getGlobalSettings } from '@/lib/settings-actions';
import { findMaterialTypeConfig } from '@/lib/settings-types';
import { updateArticleHistoricalTimes } from '@/lib/production-time-server-utils';
import { getWorkPhaseTemplates } from '../work-phase-management/actions';
import { isJobEligibleForArticleSync, computeArticleCycleSyncForJob } from '@/lib/article-cycle-sync';
import type { PhaseTypeConfig } from '@/lib/phase-utils';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import { normalizeDepartmentCode } from '@/lib/department-utils';
import {
    doesMaterialRequireCutLength,
    optionalCutLengthMmSchema,
    optionalScrapPercentageSchema,
} from '@/lib/bom-import-utils';
import {
    parseUnifiedArticlesSheets,
    stripUndefinedDeep,
    validateUnifiedArticlesImportData,
    type UnifiedArticlesValidationReport,
    type ValidatedUnifiedArticleItem,
} from '@/lib/article-import-utils';
import { ensureAdmin } from '@/lib/server-auth';
import { invalidateOdlArticleMemoCache } from '@/app/admin/programmazione/actions';
import {
    aggregateKitPositionsToBom,
    normalizeKitComponentCode,
    sanitizeKitPositionsForFirestore,
    type KitRawMaterialMeta,
} from '@/lib/kit-article-utils';
import type { ArticleMasterData } from '@/lib/quick-article-cache';
export type { ArticleMasterData };

async function fetchJobDocsByArticleKeys(articleId: string, articleCode: string): Promise<admin.firestore.QueryDocumentSnapshot[]> {
    const cleanCode = (articleCode || articleId || '').toString().trim();
    const cleanId = (articleId || articleCode || '').toString().trim();
    const upperCode = cleanCode.toUpperCase();
    const lowerCode = cleanCode.toLowerCase();

    const searchKeys = Array.from(new Set([
        cleanId,
        cleanId.toUpperCase(),
        cleanCode,
        upperCode,
        lowerCode,
        `${upperCode} `,
        ` ${upperCode}`,
    ].filter(Boolean))).slice(0, 30);

    if (searchKeys.length === 0) return [];

    // FASE 95: Query allargata su articleCode, details, articolo e articleId per catturare anche commesse manuali (es. REINTEGRO.NC)
    const [snapByArticleCode, snapByDetails, snapByArticolo, snapByArticleId] = await Promise.all([
        adminDb.collection('jobOrders').where('articleCode', 'in', searchKeys).get(),
        adminDb.collection('jobOrders').where('details', 'in', searchKeys).get(),
        adminDb.collection('jobOrders').where('articolo', 'in', searchKeys).get(),
        adminDb.collection('jobOrders').where('articleId', 'in', searchKeys).get(),
    ]);

    const docsMap = new Map<string, admin.firestore.QueryDocumentSnapshot>();
    snapByArticleCode.docs.forEach(d => docsMap.set(d.id, d));
    snapByDetails.docs.forEach(d => docsMap.set(d.id, d));
    snapByArticolo.docs.forEach(d => docsMap.set(d.id, d));
    snapByArticleId.docs.forEach(d => docsMap.set(d.id, d));
    return Array.from(docsMap.values());
}

const bomItemSchema = z.object({
    component: z.string().min(1, "Componente obbligatorio."),
    unit: z.enum(['n', 'mt', 'kg']),
    quantity: z.coerce.number().positive("Quantità obbligatoria."),
    lunghezzaTaglioMm: optionalCutLengthMmSchema,
    scrapPercentage: optionalScrapPercentageSchema,
    note: z.string().optional(),
});

const kitPositionSchema = z.object({
    id: z.string().optional(),
    positionCode: z.string().min(1, "Posizione obbligatoria."),
    figureRef: z.string().optional(),
    component: z.string().min(1, "Componente obbligatorio."),
    unit: z.enum(['n', 'mt', 'kg']).optional().default('mt'),
    quantityPerKit: z.coerce.number().positive("Quantità per KIT deve essere positiva."),
    lunghezzaTaglioMm: optionalCutLengthMmSchema,
    drillingSame: z.boolean().optional(),
    drillingSx: z.string().optional(),
    drillingDx: z.string().optional(),
    markingSame: z.boolean().optional(),
    markingSx: z.string().optional(),
    markingDx: z.string().optional(),
    note: z.string().optional(),
    scrapPercentage: optionalScrapPercentageSchema,
    drawingUrl: z.string().optional(),
});

const articleSchema = z.object({
    id: z.string().optional(),
    code: z.string().min(3, "Il codice articolo è obbligatorio."),
    defaultDepartmentId: z.string().nullable().optional(),
    defaultDepartmentCode: z.string().nullable().optional(),
    department: z.string().nullable().optional(),
    billOfMaterials: z.array(bomItemSchema).optional().default([]),
    isKit: z.boolean().optional(),
    kitPositions: z.array(kitPositionSchema).optional(),
    workCycleId: z.string().optional(),
    secondaryWorkCycleId: z.string().optional(),
    expectedMinutesDefault: z.coerce.number().optional(),
    expectedMinutesSecondary: z.coerce.number().optional(),
    technicalNotes: z.string().optional().default(''),
    technicalDrawingUrl: z.string().optional().default(''),
    packagingType: z.string().optional(),
    packingInstructions: z.string().optional(),
    unitWeightKg: z.coerce.number().min(0).optional(),
    packagingTareWeightKg: z.coerce.number().min(0).optional(),
});

export async function getArticles(searchTerm?: string, lastCode?: string, limitCount: number = 50): Promise<Article[]> {
    await ensureAdmin();
    let q: admin.firestore.Query = adminDb.collection('articles');
    const searchPart = (searchTerm || '').toUpperCase().trim();
    if (searchPart.length >= 1) {
        q = q.where('code', '>=', searchPart).where('code', '<=', searchPart + '\uf8ff').limit(100);
    } else if (searchTerm !== undefined && searchTerm.trim() !== '') {
        return [];
    } else {
        q = q.orderBy("code");
        if (lastCode) {
            q = q.startAfter(lastCode.toUpperCase().trim());
        }
        q = q.limit(limitCount);
    }
    const articlesSnapshot = await q.get();
    let articles = articlesSnapshot.docs.map(d => ({ ...d.data(), id: d.id } as Article));

    // Fallback: se la query a prefisso non ha trovato corrispondenze, prova ricerca diretta per ID documento
    if (articles.length === 0 && searchPart) {
        const docSnap = await adminDb.collection('articles').doc(searchPart).get();
        if (docSnap.exists) {
            articles = [{ ...docSnap.data(), id: docSnap.id } as Article];
        }
    }

    return JSON.parse(JSON.stringify(articles));
}

export async function saveArticle(data: any): Promise<{ success: boolean; message: string; article?: Article }> {
    try {
        await ensureAdmin();
        // Filter out empty components before validation to allow partial forms and ensure uppercase
        if (data.billOfMaterials && Array.isArray(data.billOfMaterials)) {
            data.billOfMaterials = data.billOfMaterials
                .filter((item: any) => item.component && item.component.trim() !== '')
                .map((item: any) => ({ ...item, component: item.component.toUpperCase().trim() }));
        }
        if (data.kitPositions && Array.isArray(data.kitPositions)) {
            data.kitPositions = data.kitPositions
                .filter((pos: any) => pos.component && String(pos.component).trim() !== '')
                .map((pos: any, idx: number) => ({
                    ...pos,
                    positionCode: String(pos.positionCode ?? '').trim() || String(idx + 1),
                    component: String(pos.component).toUpperCase().trim(),
                }));
        }

        const validatedFields = articleSchema.safeParse(data);
        if (!validatedFields.success) {
            console.error('Validation error:', validatedFields.error.format());
            return { success: false, message: 'Dati non validi: ' + validatedFields.error.errors.map(e => e.message).join(', ') };
        }

        const {
            code, defaultDepartmentId, defaultDepartmentCode, department,
            billOfMaterials, isKit, kitPositions, workCycleId, secondaryWorkCycleId,
            expectedMinutesDefault, expectedMinutesSecondary,
            technicalNotes, technicalDrawingUrl,
            packagingType, packingInstructions, unitWeightKg, packagingTareWeightKg
        } = validatedFields.data;

        const isKitArticle = isKit === true;
        if (isKitArticle && (!kitPositions || kitPositions.length === 0)) {
            return {
                success: false,
                message: 'Un Articolo KIT deve contenere almeno una posizione valida.',
            };
        }

        // Check if components exist in rawMaterials and resolve their canonical unitOfMeasure
        const uniqueCodes = isKitArticle
            ? [...new Set((kitPositions || []).map(p => normalizeKitComponentCode(p.component)).filter(Boolean))]
            : [...new Set(billOfMaterials.map(i => i.component).filter(Boolean))];
        const materialCodes = new Set<string>();
        const materialByCodeMap = new Map<string, RawMaterial>();

        for (let i = 0; i < uniqueCodes.length; i += 30) {
            const chunk = uniqueCodes.slice(i, i + 30);
            const snap = await adminDb.collection("rawMaterials").where("code", "in", chunk).get();
            snap.forEach(d => {
                const matData = { ...d.data(), id: d.id } as RawMaterial;
                const upper = (matData.code || '').toUpperCase().trim();
                if (upper) {
                    materialCodes.add(upper);
                    materialByCodeMap.set(upper, matData);
                }
            });
        }

        const invalidCodes = uniqueCodes.filter(c => c && !materialCodes.has(c.toUpperCase()));
        if (invalidCodes.length > 0) {
            return { success: false, message: `Componenti non trovati in anagrafica: ${invalidCodes.join(', ')}` };
        }

        const canonicalCode = code.toUpperCase().trim();
        // FASE 121: Risolve l'ID documento canonico esistente (evita duplicazione su articoli con ID diverso da code)
        let docId = canonicalCode;
        const requestedId = typeof data.id === 'string' ? data.id.trim() : '';
        if (requestedId && requestedId !== canonicalCode) {
            const reqSnap = await adminDb.collection('articles').doc(requestedId).get();
            if (reqSnap.exists) {
                docId = reqSnap.id;
            }
        }
        if (docId === canonicalCode) {
            const canonicalSnap = await adminDb.collection('articles').doc(canonicalCode).get();
            if (!canonicalSnap.exists) {
                const byCodeSnap = await adminDb
                    .collection('articles')
                    .where('code', '==', canonicalCode)
                    .limit(1)
                    .get();
                if (!byCodeSnap.empty) {
                    docId = byCodeSnap.docs[0].id;
                }
            }
        }

        const globalSettings = await getGlobalSettings();

        let normalizedBillOfMaterials: any[] = [];
        let normalizedKitPositions: ReturnType<typeof sanitizeKitPositionsForFirestore> | undefined = undefined;

        if (isKitArticle) {
            const kitMetaMap = new Map<string, KitRawMaterialMeta>();
            for (const pos of kitPositions || []) {
                const compUpper = normalizeKitComponentCode(pos.component);
                const mat = materialByCodeMap.get(compUpper);
                const typeConfig = findMaterialTypeConfig(mat?.type, globalSettings);
                const resolvedUnit = (mat?.unitOfMeasure as 'n' | 'mt' | 'kg') || pos.unit || 'mt';
                const requiresCut = doesMaterialRequireCutLength(mat, typeConfig, resolvedUnit);
                kitMetaMap.set(compUpper, {
                    unitOfMeasure: resolvedUnit,
                    requiresCutLength: requiresCut,
                });
                const cutVal = typeof pos.lunghezzaTaglioMm === 'number' ? pos.lunghezzaTaglioMm : 0;
                if (requiresCut && (!Number.isFinite(cutVal) || cutVal <= 0)) {
                    return {
                        success: false,
                        message: `Posizione ${pos.positionCode} (${compUpper}): L. Taglio (mm) obbligatoria per calcolare i kg.`,
                    };
                }
            }

            normalizedKitPositions = sanitizeKitPositionsForFirestore(
                (kitPositions || []).map((pos) => {
                    const compUpper = normalizeKitComponentCode(pos.component);
                    const mat = materialByCodeMap.get(compUpper);
                    const typeConfig = findMaterialTypeConfig(mat?.type, globalSettings);
                    const rawScrap = Number(pos.scrapPercentage);
                    return {
                        ...pos,
                        lunghezzaTaglioMm: pos.lunghezzaTaglioMm ?? undefined,
                        scrapPercentage:
                            typeConfig?.enableScrap === true && Number.isFinite(rawScrap) && rawScrap > 0
                                ? rawScrap
                                : null,
                    };
                }),
                (comp, fallback) => (materialByCodeMap.get(comp)?.unitOfMeasure as 'n' | 'mt' | 'kg') || fallback
            );

            // SSoT lato server: ricalcola sempre billOfMaterials aggregata dalle posizioni KIT
            const aggregatedBom = aggregateKitPositionsToBom(normalizedKitPositions, kitMetaMap);
            normalizedBillOfMaterials = aggregatedBom.map((item) => ({
                ...item,
                lunghezzaTaglioMm: item.lunghezzaTaglioMm ?? null,
                scrapPercentage: item.scrapPercentage ?? null,
                note: item.note ?? '',
            }));
        } else {
            // FASE 147: Guardrail lato server su L. Taglio (mm) obbligatoria per kg/mt (es. BOB)
            for (const item of billOfMaterials) {
                const compUpper = item.component.toUpperCase().trim();
                const mat = materialByCodeMap.get(compUpper);
                const typeConfig = findMaterialTypeConfig(mat?.type, globalSettings);
                const resolvedUnit = (mat?.unitOfMeasure as 'n' | 'mt' | 'kg') || item.unit;
                const requiresCut = doesMaterialRequireCutLength(mat, typeConfig, resolvedUnit);
                const cutVal = typeof item.lunghezzaTaglioMm === 'number' ? item.lunghezzaTaglioMm : 0;

                if (requiresCut && (!Number.isFinite(cutVal) || cutVal <= 0)) {
                    return {
                        success: false,
                        message: `Componente ${compUpper}: L. Taglio (mm) obbligatoria per calcolare i kg.`,
                    };
                }
            }

            normalizedBillOfMaterials = billOfMaterials.map((item) => {
                const compUpper = item.component.toUpperCase().trim();
                const mat = materialByCodeMap.get(compUpper);
                const typeConfig = findMaterialTypeConfig(mat?.type, globalSettings);
                const resolvedUnit = (mat?.unitOfMeasure as 'n' | 'mt' | 'kg') || item.unit;
                const requiresCut = doesMaterialRequireCutLength(mat, typeConfig, resolvedUnit);
                const validCut =
                    requiresCut && typeof item.lunghezzaTaglioMm === 'number' && item.lunghezzaTaglioMm > 0
                        ? item.lunghezzaTaglioMm
                        : null;
                const rawScrap = Number(item.scrapPercentage);
                const validScrap =
                    typeConfig?.enableScrap === true && Number.isFinite(rawScrap) && rawScrap > 0
                        ? rawScrap
                        : null;
                return {
                    ...item,
                    component: compUpper,
                    unit: resolvedUnit,
                    lunghezzaTaglioMm: validCut,
                    scrapPercentage: validScrap,
                };
            });
        }

        // Build articleData carefully to avoid undefined values
        const articleData: any = {
            id: docId,
            code: canonicalCode,
            billOfMaterials: normalizedBillOfMaterials,
            technicalNotes: technicalNotes ?? '',
            technicalDrawingUrl: technicalDrawingUrl ?? '',
        };

        if (isKitArticle && normalizedKitPositions) {
            articleData.isKit = true;
            articleData.kitPositions = normalizedKitPositions;
        } else if (isKit === false) {
            articleData.isKit = false;
            articleData.kitPositions = [];
        }

        if (
            defaultDepartmentId !== undefined ||
            defaultDepartmentCode !== undefined ||
            department !== undefined
        ) {
            const normalizedDept = normalizeDepartmentCode(
                defaultDepartmentId ?? defaultDepartmentCode ?? department
            );
            articleData.defaultDepartmentId = normalizedDept || null;
            articleData.defaultDepartmentCode = normalizedDept || null;
            articleData.department = normalizedDept || '';
        }

        if (workCycleId !== undefined) articleData.workCycleId = workCycleId;
        if (secondaryWorkCycleId !== undefined) articleData.secondaryWorkCycleId = secondaryWorkCycleId;
        if (expectedMinutesDefault !== undefined) articleData.expectedMinutesDefault = expectedMinutesDefault;
        if (expectedMinutesSecondary !== undefined) articleData.expectedMinutesSecondary = expectedMinutesSecondary;
        if (packagingType !== undefined) articleData.packagingType = packagingType;
        if (packingInstructions !== undefined) articleData.packingInstructions = packingInstructions;
        if (unitWeightKg !== undefined) articleData.unitWeightKg = unitWeightKg;
        if (packagingTareWeightKg !== undefined) articleData.packagingTareWeightKg = packagingTareWeightKg;

        await adminDb.collection('articles').doc(docId).set(articleData, { merge: true });
        const savedArticleSnap = await adminDb.collection('articles').doc(docId).get();
        const savedArticle: Article = savedArticleSnap.exists
            ? ({ ...savedArticleSnap.data(), id: savedArticleSnap.id } as Article)
            : ({ ...articleData, id: docId, code: canonicalCode } as Article);

        // --- AUTO-SYNC JOBS LISTENER (Solo commesse PIANIFICATA - Ciclo Congelato) ---
        try {
            const shouldSyncCycles =
                workCycleId !== undefined ||
                secondaryWorkCycleId !== undefined ||
                expectedMinutesDefault !== undefined ||
                expectedMinutesSecondary !== undefined;

            const [linkedJobDocs, workCycles, phaseTemplates, deptsSnap] = await Promise.all([
                fetchJobDocsByArticleKeys(docId, canonicalCode),
                shouldSyncCycles ? getWorkCycles() : Promise.resolve([] as WorkCycle[]),
                shouldSyncCycles ? getWorkPhaseTemplates() : Promise.resolve([]),
                shouldSyncCycles ? adminDb.collection('departments').get() : Promise.resolve(null),
            ]);
            const departmentsList = deptsSnap
                ? deptsSnap.docs.map(d => ({ ...(d.data() as Department), id: d.id }))
                : [];
            const phaseTypes = (globalSettings as { phaseTypes?: PhaseTypeConfig[] } | null)?.phaseTypes;

            const plannedJobDocs = linkedJobDocs.filter(doc =>
                isJobEligibleForArticleSync(doc.data() as JobOrder)
            );

            if (plannedJobDocs.length > 0) {
                // FASE 90: Carica solo i materiali effettivamente coinvolti nelle distinte delle commesse pianificate
                const neededMaterialCodes = new Set<string>(uniqueCodes.map(c => c.toUpperCase()));
                plannedJobDocs.forEach(doc => {
                    const job = doc.data() as JobOrder;
                    (job.billOfMaterials || []).forEach(item => {
                        if (item.component) neededMaterialCodes.add(item.component.trim().toUpperCase());
                    });
                });

                const neededCodesArr = Array.from(neededMaterialCodes).filter(Boolean);
                const matChunks: string[][] = [];
                for (let i = 0; i < neededCodesArr.length; i += 30) {
                    matChunks.push(neededCodesArr.slice(i, i + 30));
                }
                const matSnaps = await Promise.all(
                    matChunks.map(chunk =>
                        adminDb.collection("rawMaterials")
                            .where("code", "in", chunk)
                            .select("code", "description", "type", "unitOfMeasure", "conversionFactor", "rapportoKgMt")
                            .get()
                    )
                );
                const rawMaterials = matSnaps.flatMap(snap =>
                    snap.docs.map(d => ({ ...d.data(), id: d.id, batches: [] } as unknown as RawMaterial))
                );

                const mergedArticle: Partial<Article> = {
                    ...savedArticle,
                    id: docId,
                    code: canonicalCode,
                };

                for (let i = 0; i < plannedJobDocs.length; i += 450) {
                    const chunk = plannedJobDocs.slice(i, i + 450);
                    const batch = adminDb.batch();

                    chunk.forEach(doc => {
                        const job = doc.data() as JobOrder;
                        const syncedBOMRaw = syncJobBOMItems(
                            job.qta,
                            job.billOfMaterials || [],
                            normalizedBillOfMaterials,
                            rawMaterials,
                            globalSettings
                        );

                        // Sanitizzazione Payload per Firestore (No undefined)
                        const syncedBOM = syncedBOMRaw.map(item => ({
                            ...item,
                            lunghezzaTaglioMm: item.lunghezzaTaglioMm ?? null,
                            fabbisognoTotale: item.fabbisognoTotale ?? 0,
                            fabbisognoNetto: item.fabbisognoNetto ?? item.fabbisognoTotale ?? 0,
                            pesoStimato: item.pesoStimato ?? 0,
                            pesoNettoStimato: item.pesoNettoStimato ?? item.pesoStimato ?? 0,
                            scrapPercentage: item.scrapPercentage ?? null,
                            note: item.note ?? ""
                        }));

                        const updatePayload: Record<string, any> = {
                            billOfMaterials: syncedBOM,
                            ...(isKitArticle && normalizedKitPositions
                                ? { isKit: true, kitPositions: normalizedKitPositions }
                                : isKit === false
                                    ? { isKit: false, kitPositions: [] }
                                    : {}),
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        };

                        if (shouldSyncCycles) {
                            const cycleSync = computeArticleCycleSyncForJob({
                                job,
                                article: mergedArticle,
                                workCycles,
                                phaseTemplates,
                                departments: departmentsList,
                                phaseTypes,
                            });
                            updatePayload.phases = cycleSync.phases;
                            updatePayload.workCycleId = cycleSync.workCycleId;
                            updatePayload.expectedMinutesDefault = cycleSync.expectedMinutesDefault;
                            updatePayload.orePreviste = cycleSync.orePreviste;
                            updatePayload.expectedHours = cycleSync.expectedHours;
                        }

                        updatePayload.articleCode = canonicalCode;
                        updatePayload.details = canonicalCode;
                        updatePayload.articolo = canonicalCode;

                        batch.update(doc.ref, updatePayload);
                    });

                    await batch.commit();
                }
            }
        } catch (syncError) {
            console.error("Auto-sync jobs error:", syncError);
            // Non blocchiamo il salvataggio dell'articolo se fallisce la sync delle commesse, 
            // ma logghiamo l'errore.
        }
        // -------------------------------
        // FASE 90 & FASE 105-BIS: Invalida memo cache ODL e aggiorna version token MRP
        await invalidateOdlArticleMemoCache(canonicalCode);
        await bumpMrpSyncVersion('jobsBom', 'article-management:saveArticle');

        return {
            success: true,
            message: 'Articolo salvato e impegni commesse sincronizzati.',
            article: JSON.parse(JSON.stringify(savedArticle)),
        };
    } catch (error: any) {
        console.error('Error in saveArticle:', error);
        return { success: false, message: "Errore durante il salvataggio: " + (error.message || "Errore sconosciuto") };
    }
}

export async function refreshArticleHistoricalTimes(articleCode: string) {
    try {
        await ensureAdmin();
        await updateArticleHistoricalTimes(articleCode);
        const doc = await adminDb.collection("articles").where("code", "==", articleCode.trim().toUpperCase()).limit(1).get();
        if (doc.empty) return { success: false };
        const data = doc.docs[0].data() as Article;
        return { success: true, historicalTimes: JSON.parse(JSON.stringify(data.historicalTimes || null)) };
    } catch (e) {
        console.error('Error refreshing historical times:', e);
        return { success: false };
    }
}

export async function deleteArticle(id: string): Promise<{ success: boolean; message: string; }> {
    await ensureAdmin();
    await adminDb.collection("articles").doc(id).delete();
    await bumpMrpSyncVersion('jobsBom', 'article-management:deleteArticle');
    revalidatePath('/admin/article-management');
    return { success: true, message: 'Articolo eliminato.' };
}

export async function getArticleImportTemplateData() {
    await ensureAdmin();
    const [deptsSnap, cyclesSnap] = await Promise.all([
        adminDb.collection('departments').get(),
        adminDb.collection('workCycles').orderBy('name').get(),
    ]);

    const departments = deptsSnap.docs.map(d => ({ ...d.data(), id: d.id }));
    const workCycles = cyclesSnap.docs.map(d => ({ ...d.data(), id: d.id } as WorkCycle));

    return JSON.parse(JSON.stringify({
        departments,
        workCycles,
    }));
}

export async function validateUnifiedArticlesImport(
    sheetsData: Record<string, Record<string, any>[]>
): Promise<UnifiedArticlesValidationReport> {
    await ensureAdmin();
    const parsed = parseUnifiedArticlesSheets(sheetsData);

    const articleCodesSet = new Set<string>();
    parsed.articleRows.forEach(r => r.articleCode && articleCodesSet.add(r.articleCode));
    parsed.bomRows.forEach(r => r.articleCode && articleCodesSet.add(r.articleCode));

    const componentCodesSet = new Set<string>();
    parsed.bomRows.forEach(r => r.componentCode && componentCodesSet.add(r.componentCode));

    const uniqueArticleCodes = Array.from(articleCodesSet);
    const uniqueComponentCodes = Array.from(componentCodesSet);

    const articleChunks: string[][] = [];
    for (let i = 0; i < uniqueArticleCodes.length; i += 30) {
        articleChunks.push(uniqueArticleCodes.slice(i, i + 30));
    }

    const materialChunks: string[][] = [];
    for (let i = 0; i < uniqueComponentCodes.length; i += 30) {
        materialChunks.push(uniqueComponentCodes.slice(i, i + 30));
    }

    const [
        articleQuerySnaps,
        materialQuerySnaps,
        deptsSnap,
        cyclesSnap,
        globalSettings,
    ] = await Promise.all([
        Promise.all(
            articleChunks.map(chunk => adminDb.collection('articles').where('code', 'in', chunk).get())
        ),
        Promise.all(
            materialChunks.map(chunk =>
                adminDb
                    .collection('rawMaterials')
                    .where('code', 'in', chunk)
                    .select('code', 'description', 'type', 'unitOfMeasure', 'conversionFactor', 'rapportoKgMt')
                    .get()
            )
        ),
        adminDb.collection('departments').get(),
        adminDb.collection('workCycles').orderBy('name').get(),
        getGlobalSettings(),
    ]);

    const existingArticlesMap = new Map<string, Article>();
    articleQuerySnaps.forEach(snap => {
        snap.docs.forEach(d => {
            existingArticlesMap.set(d.id, { ...d.data(), id: d.id } as Article);
        });
    });

    // Fallback diretto per docId per eventuali articoli dove code non era stato indicizzato con esatto casing
    const foundArticleCodesUpper = new Set(
        Array.from(existingArticlesMap.values()).map(a => (a.code || '').toUpperCase().trim())
    );
    const missingArticleIds = uniqueArticleCodes.filter(c => !foundArticleCodesUpper.has(c));
    if (missingArticleIds.length > 0) {
        const directRefs = missingArticleIds.map(c => adminDb.collection('articles').doc(c));
        const directSnaps = await adminDb.getAll(...directRefs);
        directSnaps.forEach(d => {
            if (d.exists) {
                existingArticlesMap.set(d.id, { ...d.data(), id: d.id } as Article);
            }
        });
    }

    const rawMaterials = materialQuerySnaps.flatMap(snap =>
        snap.docs.map(d => ({ ...d.data(), id: d.id, batches: [] } as unknown as RawMaterial))
    );
    const departments = deptsSnap.docs.map(d => ({ ...d.data(), id: d.id } as any));
    const workCycles = cyclesSnap.docs.map(d => ({ ...d.data(), id: d.id } as WorkCycle));

    const report = validateUnifiedArticlesImportData(parsed, {
        existingArticles: Array.from(existingArticlesMap.values()),
        rawMaterials,
        departments,
        workCycles,
        globalSettings,
    });

    return JSON.parse(JSON.stringify(report));
}

export async function commitUnifiedArticlesImport(
    validItems: ValidatedUnifiedArticleItem[],
    uid: string
): Promise<{ success: boolean; message: string }> {
    const FIRESTORE_BATCH_LIMIT = 400;
    try {
        await ensureAdmin(uid);

        if (!Array.isArray(validItems) || validItems.length === 0) {
            return { success: false, message: 'Nessun articolo valido da importare.' };
        }

        // 1. Scrittura batch sugli articoli a chunk <= 400 ops (zero undefined, preservazione selettiva)
        const articleDocRefs: FirebaseFirestore.DocumentReference[] = [];
        for (let i = 0; i < validItems.length; i += FIRESTORE_BATCH_LIMIT) {
            const chunk = validItems.slice(i, i + FIRESTORE_BATCH_LIMIT);
            const batch = adminDb.batch();

            chunk.forEach((item) => {
                const docId = (item.targetDocId || item.code).trim();
                const docRef = adminDb.collection('articles').doc(docId);
                articleDocRefs.push(docRef);
                const cleanPayload = stripUndefinedDeep({
                    ...item.payload,
                    id: docId,
                    code: item.code.toUpperCase().trim(),
                });

                if (item.isNew) {
                    batch.set(
                        docRef,
                        {
                            ...cleanPayload,
                            createdAt: admin.firestore.FieldValue.serverTimestamp(),
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        },
                        { merge: true }
                    );
                } else {
                    // batch.update sostituisce esattamente i campi modificati preservando BOM o phaseTimes non toccati
                    batch.update(docRef, {
                        ...cleanPayload,
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                }
            });

            await batch.commit();
        }

        // 2. Sync ottimizzato delle commesse attive (zero N+1: query chunked `in` da 30)
        try {
            const allSearchKeys = new Set<string>();
            const itemByKey = new Map<string, ValidatedUnifiedArticleItem>();

            validItems.forEach((item) => {
                const upperCode = item.code.toUpperCase().trim();
                const docId = item.targetDocId.trim();
                itemByKey.set(upperCode, item);
                itemByKey.set(docId.toUpperCase(), item);
                [upperCode, upperCode.toLowerCase(), docId, docId.toUpperCase()].forEach((k) => {
                    if (k) allSearchKeys.add(k);
                });
            });

            const keyArr = Array.from(allSearchKeys);
            const keyChunks: string[][] = [];
            for (let i = 0; i < keyArr.length; i += 30) {
                keyChunks.push(keyArr.slice(i, i + 30));
            }

            const jobQueryResults = await Promise.all(
                keyChunks.flatMap((chunk) => [
                    adminDb.collection('jobOrders').where('articleCode', 'in', chunk).get(),
                    adminDb.collection('jobOrders').where('details', 'in', chunk).get(),
                    adminDb.collection('jobOrders').where('articolo', 'in', chunk).get(),
                    adminDb.collection('jobOrders').where('articleId', 'in', chunk).get(),
                ])
            );

            const uniqueJobDocs = new Map<string, admin.firestore.QueryDocumentSnapshot>();
            jobQueryResults.forEach((snap) => {
                snap.docs.forEach((d) => uniqueJobDocs.set(d.id, d));
            });

            const eligibleJobs = Array.from(uniqueJobDocs.values()).filter((doc) =>
                isJobEligibleForArticleSync(doc.data() as JobOrder)
            );

            if (eligibleJobs.length > 0) {
                const [updatedArticleSnaps, globalSettings, workCycles, phaseTemplates, deptsSnap] = await Promise.all([
                    articleDocRefs.length > 0 ? adminDb.getAll(...articleDocRefs) : Promise.resolve([]),
                    getGlobalSettings(),
                    getWorkCycles(),
                    getWorkPhaseTemplates(),
                    adminDb.collection('departments').get(),
                ]);
                const departmentsList = deptsSnap.docs.map((d) => ({ ...(d.data() as Department), id: d.id }));
                const phaseTypes = globalSettings?.phaseTypes as PhaseTypeConfig[] | undefined;

                const mergedArticleByKey = new Map<string, Article>();
                updatedArticleSnaps.forEach((snap) => {
                    if (!snap.exists) return;
                    const art = { ...snap.data(), id: snap.id } as Article;
                    if (art.code) mergedArticleByKey.set(art.code.toUpperCase().trim(), art);
                    mergedArticleByKey.set(snap.id.toUpperCase().trim(), art);
                });

                // Raccoglie solo le materie prime necessarie alle distinte coinvolte
                const neededMatCodes = new Set<string>();
                mergedArticleByKey.forEach((art) => {
                    (art.billOfMaterials || []).forEach((b) => {
                        if (b.component) neededMatCodes.add(b.component.toUpperCase().trim());
                    });
                });
                eligibleJobs.forEach((doc) => {
                    const job = doc.data() as JobOrder;
                    (job.billOfMaterials || []).forEach((b) => {
                        if (b.component) neededMatCodes.add(b.component.toUpperCase().trim());
                    });
                });

                const neededMatArr = Array.from(neededMatCodes);
                const matChunks: string[][] = [];
                for (let i = 0; i < neededMatArr.length; i += 30) {
                    matChunks.push(neededMatArr.slice(i, i + 30));
                }
                const matSnaps = await Promise.all(
                    matChunks.map((chunk) =>
                        adminDb
                            .collection('rawMaterials')
                            .where('code', 'in', chunk)
                            .select('code', 'description', 'type', 'unitOfMeasure', 'conversionFactor', 'rapportoKgMt')
                            .get()
                    )
                );
                const rawMaterials = matSnaps.flatMap((snap) =>
                    snap.docs.map((d) => ({ ...d.data(), id: d.id, batches: [] } as unknown as RawMaterial))
                );

                const jobUpdates: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];

                eligibleJobs.forEach((doc) => {
                    const job = doc.data() as JobOrder & {
                        articleCode?: string;
                        articolo?: string;
                        articleId?: string;
                    };
                    const candidates = [job.articleCode, job.details, job.articolo, job.articleId]
                        .map((v) => String(v || '').toUpperCase().trim())
                        .filter(Boolean);

                    let matchedItem: ValidatedUnifiedArticleItem | undefined;
                    let matchedArticle: Article | undefined;
                    for (const key of candidates) {
                        if (!matchedItem) matchedItem = itemByKey.get(key);
                        if (!matchedArticle) matchedArticle = mergedArticleByKey.get(key);
                    }

                    if (!matchedItem || !matchedArticle) return;

                    const updatePayload: Record<string, any> = {
                        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                    };

                    if (matchedItem.bomTouched) {
                        const syncedBOMRaw = syncJobBOMItems(
                            job.qta,
                            job.billOfMaterials || [],
                            matchedArticle.billOfMaterials || [],
                            rawMaterials,
                            globalSettings
                        );

                        updatePayload.billOfMaterials = syncedBOMRaw.map((item) => ({
                            ...item,
                            lunghezzaTaglioMm: item.lunghezzaTaglioMm ?? null,
                            fabbisognoTotale: item.fabbisognoTotale ?? 0,
                            fabbisognoNetto: item.fabbisognoNetto ?? item.fabbisognoTotale ?? 0,
                            pesoStimato: item.pesoStimato ?? 0,
                            pesoNettoStimato: item.pesoNettoStimato ?? item.pesoStimato ?? 0,
                            scrapPercentage: item.scrapPercentage ?? null,
                            note: item.note ?? '',
                        }));
                    }

                    if (matchedItem.cycleOrDeptTouched) {
                        const cycleSync = computeArticleCycleSyncForJob({
                            job,
                            article: matchedArticle,
                            workCycles,
                            phaseTemplates,
                            departments: departmentsList,
                            phaseTypes,
                        });
                        updatePayload.phases = cycleSync.phases;
                        updatePayload.workCycleId = cycleSync.workCycleId;
                        updatePayload.expectedMinutesDefault = cycleSync.expectedMinutesDefault;
                        updatePayload.orePreviste = cycleSync.orePreviste;
                        updatePayload.expectedHours = cycleSync.expectedHours;
                    }

                    if (Object.keys(updatePayload).length > 1) {
                        jobUpdates.push({ ref: doc.ref, data: stripUndefinedDeep(updatePayload) });
                    }
                });

                for (let i = 0; i < jobUpdates.length; i += FIRESTORE_BATCH_LIMIT) {
                    const chunk = jobUpdates.slice(i, i + FIRESTORE_BATCH_LIMIT);
                    const batch = adminDb.batch();
                    chunk.forEach((u) => batch.update(u.ref, u.data));
                    await batch.commit();
                }
            }
        } catch (syncErr) {
            console.error('Errore sync commesse post-import unificato articoli:', syncErr);
        }

        await invalidateOdlArticleMemoCache();
        await bumpMrpSyncVersion('jobsBom', 'articles:unifiedImport');
        revalidatePath('/admin/article-management');
        revalidatePath('/admin/raw-material-management');
        revalidatePath('/admin/resource-planning');
        revalidatePath('/admin/programmazione');
        revalidatePath('/admin/data-management');

        return {
            success: true,
            message: `${validItems.length} articoli importati/aggiornati e commesse attive sincronizzate.`,
        };
    } catch (error: any) {
        console.error('Error in commitUnifiedArticlesImport:', error);
        return {
            success: false,
            message: 'Errore durante il commit importazione articoli: ' + (error?.message || 'Errore sconosciuto'),
        };
    }
}

export async function saveArticleStandardTimes(articleId: string, data: Partial<Article>) {
    try {
        await ensureAdmin();
        const payloadToSave: Partial<Article> = { ...data };
        if (
            data.defaultDepartmentId !== undefined ||
            data.defaultDepartmentCode !== undefined ||
            data.department !== undefined
        ) {
            const normalizedDept = normalizeDepartmentCode(
                data.defaultDepartmentId ?? data.defaultDepartmentCode ?? data.department
            );
            payloadToSave.defaultDepartmentId = normalizedDept || null;
            payloadToSave.defaultDepartmentCode = normalizedDept || null;
            payloadToSave.department = normalizedDept || '';
        }

        await adminDb.collection('articles').doc(articleId).set(payloadToSave, { merge: true });

        let syncedCount = 0;
        let skippedFrozenCount = 0;
        let savedArticleDoc: Article | null = null;
        let resolvedArticleCode = (data.code || articleId || '').toString().trim().toUpperCase();

        // --- FASE 95: PROPAGAZIONE GLOBALE TEMPI/CICLI SU TUTTE LE COMMESSE ATTIVE ---
        // Esclude solo le commesse "Conclusa" e inietta con Hard-Override l'intero array fasi e il ricalcolo ore.
        try {
            const [articleDoc, phaseTemplates, workCycles, deptsSnap, globalSettings] = await Promise.all([
                adminDb.collection('articles').doc(articleId).get(),
                getWorkPhaseTemplates(),
                getWorkCycles(),
                adminDb.collection('departments').get(),
                getGlobalSettings(),
            ]);
            const departmentsList = deptsSnap.docs.map((d) => ({ ...(d.data() as Department), id: d.id }));
            const phaseTypes = globalSettings?.phaseTypes as PhaseTypeConfig[] | undefined;
            const articleDocData = articleDoc.data() || {};
            const articleCode = (data.code || articleDocData.code || articleId || '').toString().trim().toUpperCase();
            resolvedArticleCode = articleCode;
            savedArticleDoc = {
                ...(articleDocData as Article),
                ...payloadToSave,
                id: articleId,
                code: articleCode,
            } as Article;
            const mergedArticle: Partial<Article> = savedArticleDoc;

            const allJobDocs = await fetchJobDocsByArticleKeys(articleId, articleCode);

            if (allJobDocs.length > 0) {
                const eligibleDocs: admin.firestore.QueryDocumentSnapshot[] = [];

                allJobDocs.forEach((doc) => {
                    const job = doc.data() as JobOrder;
                    if (!isJobEligibleForArticleSync(job)) {
                        skippedFrozenCount++;
                        return;
                    }
                    eligibleDocs.push(doc);
                });

                // FASE 95 (3): Partizionamento in chunk da max 450 operazioni e commit parallelo con Promise.all
                const BATCH_CHUNK_SIZE = 450;
                const commitPromises: Promise<admin.firestore.WriteResult[]>[] = [];

                for (let i = 0; i < eligibleDocs.length; i += BATCH_CHUNK_SIZE) {
                    const currentChunk = eligibleDocs.slice(i, i + BATCH_CHUNK_SIZE);
                    const batch = adminDb.batch();

                    currentChunk.forEach((doc) => {
                        const job = doc.data() as JobOrder;
                        const syncResult = computeArticleCycleSyncForJob({
                            job,
                            article: mergedArticle,
                            workCycles,
                            phaseTemplates,
                            departments: departmentsList,
                            phaseTypes,
                        });

                        const updatePayload: Record<string, any> = {
                            phases: syncResult.phases,
                            workCycleId: syncResult.workCycleId,
                            expectedMinutesDefault: syncResult.expectedMinutesDefault,
                            orePreviste: syncResult.orePreviste,
                            expectedHours: syncResult.expectedHours,
                            articleCode,
                            details: articleCode,
                            articolo: articleCode,
                            updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                        };

                        batch.update(doc.ref, updatePayload);
                        syncedCount++;
                    });

                    commitPromises.push(batch.commit());
                }

                if (commitPromises.length > 0) {
                    await Promise.all(commitPromises);
                }
            }
        } catch (syncErr) {
            console.error("Error during mass sync of job expected times:", syncErr);
        }
        // ------------------------------------------------
        // FASE 121: Invalida sempre anche la memo cache ODL oltre al version token MRP
        await invalidateOdlArticleMemoCache(resolvedArticleCode);
        await bumpMrpSyncVersion('jobsBom', 'article-management:saveArticleStandardTimes');

        const freezeSuffix = skippedFrozenCount > 0
            ? ` (${skippedFrozenCount} commesse concluse escluse)`
            : '';
        return {
            success: true,
            message: `Standard Tempi e Cicli aggiornati. ${syncedCount > 0 ? `${syncedCount} commesse attive sincronizzate` : 'Commesse attive sincronizzate'} con successo.${freezeSuffix}`,
            syncedCount,
            skippedFrozenCount,
            article: savedArticleDoc ? JSON.parse(JSON.stringify(savedArticleDoc)) : undefined,
        };
    } catch (e) {
        console.error("Error saving article standard times:", e);
        return { success: false, message: 'Errore durante il salvataggio.' };
    }
}

/**
 * FASE 82 & FASE 90: Caricamento Dati Completi Anagrafica Rapida Articolo (Eliminazione Waterfall).
 * Raggruppa in parallelo via Promise.all() le query per:
 * - Dati Articolo (lettura diretta per docId con fallback su code)
 * - Cicli di lavorazione standard (workCycles)
 * - Template fasi di lavoro (phaseTemplates)
 * - Impostazioni globali (globalSettings)
 * - Pre-caricamento parallelo dei materiali distinti (BOM rawMaterials leggeri senza array batches)
 *
 * ESCLUDE categoricamente qualsiasi interrogazione alla collection 'jobOrders' (Lazy Job Lookup),
 * garantendo tempi di risposta immediati durante il render e l'apertura del modale.
 */
export async function getArticleMasterData(articleCode: string): Promise<ArticleMasterData> {
    await ensureAdmin();
    const cleanCode = (articleCode || '').trim();
    if (!cleanCode) {
        return {
            article: null,
            workCycles: [],
            phaseTemplates: [],
            globalSettings: null,
            materials: [],
        };
    }

    const upper = cleanCode.toUpperCase();

    // 1. Parallelizzazione di tutte le query indipendenti (Eliminazione Waterfall)
    const [articleSnap, articleQuerySnap, workCyclesSnap, departmentsSnap, phaseTemplates, globalSettings] = await Promise.all([
        adminDb.collection('articles').doc(upper).get(),
        adminDb.collection('articles').where('code', '==', upper).limit(1).get(),
        adminDb.collection('workCycles').orderBy('name').get(),
        adminDb.collection('departments').orderBy('name').get(),
        getWorkPhaseTemplates(),
        getGlobalSettings(),
    ]);

    let article: Article | null = null;
    if (articleSnap.exists) {
        article = { ...articleSnap.data(), id: articleSnap.id } as Article;
    } else if (!articleQuerySnap.empty) {
        article = { ...articleQuerySnap.docs[0].data(), id: articleQuerySnap.docs[0].id } as Article;
    }

    const workCycles: WorkCycle[] = workCyclesSnap.docs.map(
        d => ({ ...d.data(), id: d.id } as WorkCycle)
    );
    const departments: Department[] = departmentsSnap.docs.map(
        d => ({ ...d.data(), id: d.id } as Department)
    );

    // 2. Pre-caricamento parallelo dei materiali BOM (senza lo storico pesante dei batches)
    let materials: RawMaterial[] = [];
    if (article?.billOfMaterials && article.billOfMaterials.length > 0) {
        const uniqueComponents = Array.from(
            new Set(article.billOfMaterials.map(i => (i.component || '').trim().toUpperCase()).filter(Boolean))
        );
        if (uniqueComponents.length > 0) {
            const materialChunks: string[][] = [];
            for (let i = 0; i < uniqueComponents.length; i += 30) {
                materialChunks.push(uniqueComponents.slice(i, i + 30));
            }
            const matSnaps = await Promise.all(
                materialChunks.map(chunk =>
                    adminDb.collection('rawMaterials')
                        .where('code', 'in', chunk)
                        .select('code', 'description', 'type', 'unitOfMeasure', 'conversionFactor', 'rapportoKgMt')
                        .get()
                )
            );
            materials = matSnaps.flatMap(s =>
                s.docs.map(d => ({ ...d.data(), id: d.id, batches: [] } as unknown as RawMaterial))
            );
        }
    }

    if (!article) {
        article = {
            id: upper,
            code: upper,
            billOfMaterials: [],
            phaseTimes: {},
        } as Article;
    }

    return JSON.parse(JSON.stringify({
        article,
        workCycles,
        departments,
        phaseTemplates,
        globalSettings,
        materials,
    }));
}

export async function getWorkCycles(): Promise<WorkCycle[]> {
    const snap = await adminDb.collection("workCycles").orderBy("name").get();
    return snap.docs.map(d => ({ ...d.data(), id: d.id } as WorkCycle));
}

export async function syncAllHistoricalToTargets(): Promise<{ success: boolean; message: string; updatedCount: number }> {
    try {
        await ensureAdmin();
        const [articlesSnap, phases] = await Promise.all([
            adminDb.collection('articles').get(),
            getWorkPhaseTemplates()
        ]);

        const phaseMap = new Map(phases.map(p => [p.name.toUpperCase().trim(), p.id]));

        let currentBatch = adminDb.batch();
        let batchCount = 0;
        let totalUpdated = 0;

        for (const doc of articlesSnap.docs) {
            const article = doc.data() as Article;
            if (!article.historicalTimes?.averagePhaseTimes || article.historicalTimes.averagePhaseTimes.length === 0) continue;

            let articleModified = false;
            // Clona la mappa esistente o creane una nuova
            const phaseTimes = article.phaseTimes ? { ...article.phaseTimes } : {};

            article.historicalTimes.averagePhaseTimes.forEach(hist => {
                if (hist.averageMinutesPerPiece > 0) {
                    const phaseId = phaseMap.get(hist.name.toUpperCase().trim());
                    if (phaseId) {
                        // Sovrascriviamo o popoliamo se mancante
                        if (!phaseTimes[phaseId] || phaseTimes[phaseId].expectedMinutesPerPiece !== hist.averageMinutesPerPiece) {
                            phaseTimes[phaseId] = {
                                expectedMinutesPerPiece: hist.averageMinutesPerPiece,
                                detectedMinutesPerPiece: phaseTimes[phaseId]?.detectedMinutesPerPiece || 0,
                                enabled: phaseTimes[phaseId]?.enabled ?? true
                            };
                            articleModified = true;
                        }
                    }
                }
            });

            if (articleModified) {
                currentBatch.update(doc.ref, {
                    phaseTimes,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                });
                batchCount++;
                totalUpdated++;

                if (batchCount === 500) {
                    await currentBatch.commit();
                    currentBatch = adminDb.batch();
                    batchCount = 0;
                }
            }
        }

        if (batchCount > 0) {
            await currentBatch.commit();
        }

        if (totalUpdated > 0) {
            await bumpMrpSyncVersion('jobsBom', 'article-management:syncAllHistoricalToTargets');
        }

        revalidatePath('/admin/article-management');
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/production-time-analysis');

        return {
            success: true,
            message: `Sincronizzazione completata. Aggiornati ${totalUpdated} articoli.`,
            updatedCount: totalUpdated
        };
    } catch (error: any) {
        console.error('Error in syncAllHistoricalToTargets:', error);
        return { success: false, message: "Errore durante la sincronizzazione: " + error.message, updatedCount: 0 };
    }
}
