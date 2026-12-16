'use server';

import { revalidatePath } from 'next/cache';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import type { JobOrder, JobPhase, WorkCycle, WorkPhaseTemplate, Article, JobBillOfMaterialsItem, Department, RawMaterial, Client, BillOfMaterialsItem } from '@/types';
import { convertTimestampsToDates, normalizeDateStr, parseRobustDate, extractAnnoCompetenza, generateJobDocumentId, parseSafeDecimal, serializeForClient } from '@/lib/utils';
import { getISOWeek, getISOWeekYear } from 'date-fns';
import { fetchInChunks, checkJobOrderExists, getJobOrderRefAndSnap } from '@/lib/firestore-utils';
import { distributeTheoreticalTimes } from '@/lib/production-time-server-utils';
import { buildJobBOMItemsFromArticle, calculateBOMRequirement, syncJobBOMItems } from '@/lib/inventory-utils';
import { GlobalSettings } from '@/lib/settings-types';
import { getJobDisplayStatus, evaluateJobStartEligibility } from '@/lib/job-status';
import { ensureAdmin } from '@/lib/server-auth';
import {
    normalizePhasesForFirestore,
    sanitizeForFirestorePreservingTimestamps,
} from '@/lib/firestore-timestamp-server-utils';
import { computeWeekFieldsFromDeliveryDate } from '@/lib/job-week-utils';
import { formatBulkStartFeedback } from '@/lib/bulk-start-feedback';
import { bumpMrpSyncVersion } from '@/lib/mrp-sync';
import {
    getArticleDefaultDepartment,
    normalizeDepartmentCode,
    resolveDepartmentForNewJob,
} from '@/lib/department-utils';
import { buildInitialJobPhasesFromMaster } from '@/lib/article-cycle-sync';
import {
    resolveDepartmentDependsOnPreparation,
    updatePhasesMaterialReadiness,
    type PhaseTypeConfig,
} from '@/lib/phase-utils';
import {
    parseStandardOdl,
    formatStandardOdl,
    extractMaxStandardOdl,
    computeNextStandardOdl,
    getCleanOdlValue,
    getJobCleanOdl,
} from '@/lib/odl-numerator';

export async function checkJobExists(ordinePF: string, annoCompetenza?: number) {
    const year = annoCompetenza ?? new Date().getFullYear();
    return await checkJobOrderExists(adminDb, ordinePF, year);
}
export { checkJobOrderExists };

function sanitizeDocumentId(id: string): string {
    return id.replace(/\//g, '-');
}

/**
 * Utility to deeply sanitize objects for Firestore, 
 * converting undefined to null and removing undefined keys.
 */
function sanitizeFirestoreData(data: any): any {
    if (data === undefined) return null;
    if (data === null) return null;
    if (Array.isArray(data)) return data.map(sanitizeFirestoreData);
    if (typeof data === 'object' && data.constructor === Object) {
        const sanitized: any = {};
        for (const key in data) {
            const val = data[key];
            if (val !== undefined) {
                sanitized[key] = sanitizeFirestoreData(val);
            }
        }
        return sanitized;
    }
    return data;
}


export interface CreatePhasesFromCycleOptions {
    templatesMap?: Map<string, WorkPhaseTemplate>;
    templatesList?: WorkPhaseTemplate[];
    cycle?: WorkCycle | null;
    cyclesMap?: Map<string, WorkCycle>;
    article?: Partial<Article> | null;
    departmentCode?: string | null;
    departments?: ReadonlyArray<Partial<Department>> | null;
    phaseTypes?: ReadonlyArray<PhaseTypeConfig> | null;
    dependsOnPreparation?: boolean;
    distributeExpectedMinutes?: number;
    qta?: number;
}

export async function createPhasesFromCycle(
    cycleId: string,
    templatesOrOptions?: Map<string, WorkPhaseTemplate> | CreatePhasesFromCycleOptions
): Promise<JobPhase[]> {
    const opts: CreatePhasesFromCycleOptions =
        templatesOrOptions instanceof Map
            ? { templatesMap: templatesOrOptions }
            : (templatesOrOptions || {});

    const cleanCycleId = String(cycleId || '').trim();
    const hasManualArticleTimes = Boolean(
        (!cleanCycleId || cleanCycleId === 'manual') &&
        opts.article?.phaseTimes &&
        Object.keys(opts.article.phaseTimes).length > 0
    );

    if (!cleanCycleId && !opts.cycle && !hasManualArticleTimes) {
        return [];
    }

    let resolvedCycle: Partial<WorkCycle> | null = opts.cycle || null;
    if (!resolvedCycle && cleanCycleId && cleanCycleId !== 'manual') {
        if (opts.cyclesMap?.has(cleanCycleId)) {
            resolvedCycle = opts.cyclesMap.get(cleanCycleId)!;
        } else {
            const cycleSnap = await adminDb.collection("workCycles").doc(cleanCycleId).get();
            if (cycleSnap.exists) {
                resolvedCycle = { ...(cycleSnap.data() as WorkCycle), id: cycleSnap.id };
            }
        }
    }

    if (
        (!resolvedCycle || !Array.isArray(resolvedCycle.phaseTemplateIds) || resolvedCycle.phaseTemplateIds.length === 0) &&
        !hasManualArticleTimes
    ) {
        return [];
    }

    const needsTemplates = !opts.templatesList && !opts.templatesMap;
    const needsDepts = opts.dependsOnPreparation === undefined && !opts.departments;
    const needsPhaseTypes = !opts.phaseTypes;

    const [templatesSnap, deptsSnap, settingsSnap] = await Promise.all([
        needsTemplates ? adminDb.collection("workPhaseTemplates").get() : Promise.resolve(null),
        needsDepts ? adminDb.collection("departments").get() : Promise.resolve(null),
        needsPhaseTypes ? adminDb.collection("settings").doc("global").get() : Promise.resolve(null),
    ]);

    const phaseTemplates: WorkPhaseTemplate[] = opts.templatesList
        ? opts.templatesList
        : opts.templatesMap
            ? Array.from(opts.templatesMap.entries()).map(([id, data]) => ({ ...data, id: data.id || id }))
            : (templatesSnap?.docs || []).map(d => ({ ...(d.data() as WorkPhaseTemplate), id: d.id }));

    const departments: Department[] | ReadonlyArray<Partial<Department>> =
        opts.departments ||
        (deptsSnap?.docs || []).map(d => ({ ...(d.data() as Department), id: d.id }));

    const phaseTypes: ReadonlyArray<PhaseTypeConfig> | undefined =
        opts.phaseTypes ||
        (settingsSnap?.exists ? ((settingsSnap.data() as Partial<GlobalSettings>)?.phaseTypes as ReadonlyArray<PhaseTypeConfig> | undefined) : undefined);

    const distributeMins = Number(opts.distributeExpectedMinutes ?? 0);
    const qtaNum = Number(opts.qta ?? 1) || 1;
    const historicalAverages = opts.article?.historicalTimes?.averagePhaseTimes || [];

    return buildInitialJobPhasesFromMaster({
        cycle: resolvedCycle,
        phaseTemplates,
        article: opts.article,
        workCycleId: cleanCycleId,
        departmentCode: opts.departmentCode,
        departments,
        phaseTypes,
        dependsOnPreparation: opts.dependsOnPreparation,
        applyTimeDistribution:
            distributeMins > 0
                ? (rawPhases) => distributeTheoreticalTimes(distributeMins, rawPhases, historicalAverages, qtaNum)
                : undefined,
    });
}

export async function getJobOrders(): Promise<JobOrder[]> {
    const snap = await adminDb.collection("jobOrders").get();
    return snap.docs.map(doc => ({ ...convertTimestampsToDates(doc.data() as any), id: doc.id } as JobOrder));
}

export async function getPlannedJobOrders(): Promise<JobOrder[]> {
    const snap = await adminDb.collection("jobOrders")
        .where("status", "in", [
            "Pianificata",
            "pianificata",
            "PIANIFICATA",
            "planned",
            "PLANNED",
            "IN_ATTESA",
            "In Pianificazione",
            "IN_PIANIFICAZIONE",
            "PIANIFICATE",
            "PIANIFICATO",
            "PREP",
            "CONFIRMED"
        ])
        .get();
    return snap.docs.map(doc => serializeForClient({ ...convertTimestampsToDates(doc.data() as any), id: doc.id } as JobOrder));
}

export async function getProductionJobOrders(): Promise<JobOrder[]> {
    const snap = await adminDb.collection("jobOrders")
        .where("status", "in", [
            "DA_INIZIARE", "IN_PREPARAZIONE", "PRONTO_PROD", "IN_PRODUZIONE", "FINE_PRODUZIONE", "QLTY_PACK",
            "Da Iniziare", "In Preparazione", "Pronto per Produzione", "In Lavorazione", "Fine Produzione", "Pronto per Finitura",
            "DA INIZIARE", "IN PREP.", "PRONTO PROD.", "IN PROD.", "FINE PROD.", "QLTY & PACK", "PRONTO",
            "Manca Materiale", "Problema", "Sospesa", "PRODUCTION", "PAUSED", "SUSPENDED",
            "ATTIVO", "ACTIVE", "IN_PROGRESS", "IN_LAVORAZIONE"
        ])
        .get();
    return snap.docs.map(doc => serializeForClient({ ...convertTimestampsToDates(doc.data() as any), id: doc.id } as JobOrder));
}

export async function getCompletedJobOrders(): Promise<JobOrder[]> {
    const snap = await adminDb.collection("jobOrders")
        .where("status", "in", [
            "Completata",
            "CHIUSO",
            "completed",
            "shipped",
            "closed",
            "COMPLETATA",
            "FINE PROD",
            "SPEDITA",
            "Spedita",
            "Spedito",
            "Completato Prod."
        ])
        .get();
    return snap.docs.map(doc => serializeForClient({ ...convertTimestampsToDates(doc.data() as any), id: doc.id } as JobOrder));
}


export async function getRequiredDataForJobs(jobs: JobOrder[]): Promise<{ articles: Article[], materials: RawMaterial[] }> {
    const arrArticleCodes = new Set<string>();
    const directMaterialCodes = new Set<string>();

    jobs.forEach(j => {
        if (j.details) arrArticleCodes.add(j.details.toUpperCase());
        j.billOfMaterials?.forEach(b => {
            if (b.component) directMaterialCodes.add(b.component.toUpperCase().trim());
        });
    });

    const uniqueArticles = [...arrArticleCodes];
    const articlesRes = await fetchInChunks<Article>(
        adminDb.collection("articles"),
        "code",
        uniqueArticles
    );

    articlesRes.forEach(a => {
        // Add components from fetched articles
        a.billOfMaterials?.forEach(b => {
            if (b.component) directMaterialCodes.add(b.component.toUpperCase().trim());
        });
    });

    const uniqueMaterials = [...directMaterialCodes];
    const materialsRes = await fetchInChunks<RawMaterial>(
        adminDb.collection("rawMaterials"),
        "code",
        uniqueMaterials
    );

    return { articles: articlesRes, materials: materialsRes };
}

export async function getDepartments(): Promise<Department[]> {
    const snap = await adminDb.collection("departments").orderBy("name").get();
    return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Department));
}

export async function saveManualJobOrder(data: any) {
    await ensureAdmin();
    const { ordinePF, articleCode, qta, cliente, dataConsegnaFinale, dataFinePreparazione, department, workCycleId, numeroODLInterno } = data;

    // Validation
    if (dataFinePreparazione && dataConsegnaFinale && dataFinePreparazione > dataConsegnaFinale) {
        return { success: false, message: "La data fine preparazione non può essere successiva alla consegna finale." };
    }

    const finalDeliveryDate = normalizeDateStr(dataConsegnaFinale) || '';
    const annoCompetenza = extractAnnoCompetenza(finalDeliveryDate);
    const compositeId = generateJobDocumentId(ordinePF, annoCompetenza);

    const checkRes = await checkJobOrderExists(adminDb, ordinePF, annoCompetenza);
    if (checkRes.exists) {
        return { success: false, message: `Esiste già una commessa con questo Ordine PF (${ordinePF}) per l'anno ${annoCompetenza}.` };
    }

    const docRef = adminDb.collection("jobOrders").doc(compositeId);

    const articleSnap = await adminDb.collection("articles").doc(articleCode.toUpperCase()).get();
    if (!articleSnap.exists) {
        return { success: false, message: "Articolo non trovato in anagrafica." };
    }
    const articleData = articleSnap.data() as Article;

    const compCodes = (articleData.billOfMaterials || []).map(item => item.component.toUpperCase().trim());
    const [globalSettingsSnap, deptsSnap, rawMaterials] = await Promise.all([
        adminDb.collection("settings").doc("global").get(),
        adminDb.collection("departments").get(),
        compCodes.length > 0 ? fetchInChunks<RawMaterial>(
            adminDb.collection("rawMaterials"),
            "code",
            compCodes
        ) : Promise.resolve([] as RawMaterial[]),
    ]);
    const globalSettings = globalSettingsSnap.exists ? globalSettingsSnap.data() : null;
    const departmentsList = deptsSnap.docs.map(d => ({ ...(d.data() as Department), id: d.id }));
    const resolvedManualDept = resolveDepartmentForNewJob({
        explicitDepartment: department,
        article: articleData,
        departments: departmentsList,
        fallback: 'N/D',
    });

    const phases = await createPhasesFromCycle(workCycleId || articleData.workCycleId || '', {
        article: articleData,
        departmentCode: resolvedManualDept,
        departments: departmentsList,
        phaseTypes: (globalSettings as Partial<GlobalSettings> | null)?.phaseTypes as PhaseTypeConfig[] | undefined,
        distributeExpectedMinutes: articleData.expectedMinutesDefault || 0,
        qta: Number(qta),
    });
    const jobBOM: JobBillOfMaterialsItem[] = buildJobBOMItemsFromArticle({
        jobQta: Number(qta),
        articleBOM: articleData.billOfMaterials || [],
        rawMaterials,
        globalSettings: globalSettings as Partial<GlobalSettings> | null,
    });

    const now = new Date();
    const shortYear = now.getFullYear().toString().slice(-2);

    let odlToAssign = null;
    if (numeroODLInterno) {
        const rawVal = String(numeroODLInterno).trim();
        const dashIndex = rawVal.indexOf('-');
        if (dashIndex !== -1) {
            const numPart = rawVal.substring(0, dashIndex).match(/\d+/)?.[0] || '';
            const yearPart = rawVal.substring(dashIndex + 1).trim();
            if (numPart) {
                odlToAssign = `${numPart.padStart(4, '0')}-${yearPart}`;
            }
        } else {
            const digits = rawVal.match(/\d+/)?.[0] || '';
            if (digits) {
                odlToAssign = `${digits.padStart(4, '0')}-${shortYear}`;
            }
        }
    }

    let isoWeek: number | null = null;
    let weekYear: number | null = null;
    let targetWeek: string | null = null;
    if (finalDeliveryDate) {
        const d = parseRobustDate(finalDeliveryDate) || new Date(finalDeliveryDate);
        if (d && !isNaN(d.getTime())) {
            isoWeek = getISOWeek(d);
            weekYear = getISOWeekYear(d);
            targetWeek = `${weekYear}-W${String(isoWeek).padStart(2, '0')}`;
        }
    }

    const newJob: any = {
        id: compositeId,
        status: 'Pianificata',
        postazioneLavoro: 'Da Assegnare',
        cliente: cliente || "N/D",
        ordinePF: ordinePF,
        annoCompetenza: annoCompetenza,
        numeroODL: odlToAssign || null,
        numeroODLInterno: odlToAssign || null,
        details: articleCode.toUpperCase(),
        qta: Number(qta),
        billOfMaterials: jobBOM,
        phases: phases,
        dataConsegnaFinale: finalDeliveryDate,
        dataFinePreparazione: normalizeDateStr(dataFinePreparazione) || '',
        department: resolvedManualDept,
        workCycleId: workCycleId || '',
        expectedMinutesDefault: articleData.expectedMinutesDefault || 0,
        isoWeek,
        weekYear,
        targetWeek,
        createdAt: admin.firestore.Timestamp.now(),
        updatedAt: admin.firestore.Timestamp.now()
    };

    try {
        const sanitizedJob = sanitizeForFirestorePreservingTimestamps({
            ...newJob,
            phases: normalizePhasesForFirestore(newJob.phases),
        });
        await docRef.set(sanitizedJob);
        await bumpMrpSyncVersion('jobsBom', 'data-management:saveManualJobOrder');
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/resource-planning');
        revalidatePath('/admin/programmazione');
        return { success: true, message: 'Commessa creata con successo.', job: serializeForClient(sanitizedJob) };
    } catch (error) {
        return { success: false, message: "Errore durante il salvataggio della commessa." };
    }
}

export async function processAndValidateImport(data: any[]): Promise<{
    success: boolean; message: string; newJobs: JobOrder[]; jobsToUpdate: JobOrder[]; blockedJobs: Array<{ row: any; reason: string }>;
}> {
    try {
        await ensureAdmin();
        const newJobs: JobOrder[] = [];
        const jobsToUpdate: JobOrder[] = [];
        const blockedJobs: Array<{ row: any; reason: string }> = [];

        if (!data || !Array.isArray(data) || data.length === 0) {
            return { success: false, message: "Il file è vuoto o non contiene dati validi.", newJobs: [], jobsToUpdate: [], blockedJobs: [] };
        }

        const [articlesSnap, cyclesSnap, templatesSnap, deptsSnap, globalSettingsSnap, rawMaterialsSnap] = await Promise.all([
            adminDb.collection("articles").get(),
            adminDb.collection("workCycles").get(),
            adminDb.collection("workPhaseTemplates").get(),
            adminDb.collection("departments").get(),
            adminDb.collection("settings").doc("global").get(),
            adminDb.collection("rawMaterials").get()
        ]);

        const globalSettings = globalSettingsSnap.exists ? globalSettingsSnap.data() : null;
        const rawMaterialsList = rawMaterialsSnap.docs.map(doc => doc.data() as RawMaterial);

        const articlesMap = new Map(articlesSnap.docs
            .filter(d => d.data()?.code)
            .map(d => [String(d.data().code).toUpperCase().trim(), d.data() as Article])
        );
        const cyclesMap = new Map(cyclesSnap.docs
            .filter(d => d.data()?.name)
            .map(d => [String(d.data().name).toUpperCase().trim(), { ...d.data(), id: d.id } as WorkCycle])
        );
        const templatesMap = new Map(templatesSnap.docs.map(d => [d.id, d.data() as WorkPhaseTemplate]));

        const allDeptsList = deptsSnap.docs.map(d => ({ ...(d.data() as Department), id: d.id }));
        const allowedDepts = allDeptsList
            .filter(d => d.macroAreas.includes('PRODUZIONE') || d.code === 'MAG');
        const cyclesByIdMap = new Map(cyclesSnap.docs.map(d => [d.id, { ...d.data(), id: d.id } as WorkCycle]));
        const templatesList = templatesSnap.docs.map(d => ({ ...(d.data() as WorkPhaseTemplate), id: d.id }));

        const allowedDeptIdentifiers = new Set([
            ...allowedDepts.map(d => d.code.toUpperCase().trim()),
            ...allowedDepts.map(d => d.name.toUpperCase().trim())
        ]);

        // Helper per trovare valori con nomi colonna flessibili
        const getVal = (row: any, candidates: string[]) => {
            const keys = Object.keys(row || {});
            for (const cand of candidates) {
                const found = keys.find(k => k.trim().toLowerCase() === cand.toLowerCase());
                if (found !== undefined) return row[found];
            }
            return undefined;
        };

        const normalizeDateStr = (raw: any): string => {
            if (!raw) return '';

            let year: number, month: string, day: string;

            if (raw instanceof Date) {
                // FIX TIMEZONE SHIFT: Ancoraggio a Mezzogiorno (+12h) ed estrazione in UTC
                const anchoredDate = new Date(raw.getTime() + 12 * 60 * 60 * 1000);
                year = anchoredDate.getUTCFullYear();
                month = String(anchoredDate.getUTCMonth() + 1).padStart(2, '0');
                day = String(anchoredDate.getUTCDate()).padStart(2, '0');
                return `${year}-${month}-${day}`;
            } else if (typeof raw === 'number') {
                // FIX TIMEZONE SHIFT: Excel numeric date, timezone-agnostic in UTC a Mezzogiorno
                const excelEpoch = new Date(Date.UTC(1899, 11, 30));
                const anchoredDate = new Date(excelEpoch.getTime() + Math.round(raw) * 86400 * 1000 + 12 * 60 * 60 * 1000);
                year = anchoredDate.getUTCFullYear();
                month = String(anchoredDate.getUTCMonth() + 1).padStart(2, '0');
                day = String(anchoredDate.getUTCDate()).padStart(2, '0');
                return `${year}-${month}-${day}`;
            } else {
                const s = String(raw).trim();
                if (s.includes('/')) {
                    const parts = s.split('/');
                    if (parts.length === 3) {
                        const dStr = parts[0].padStart(2, '0');
                        const mStr = parts[1].padStart(2, '0');
                        let yStr = parts[2];
                        if (yStr.length === 2) yStr = '20' + yStr;
                        return `${yStr}-${mStr}-${dStr}`;
                    }
                }

                // Fallback fallback: se è una stringa ISO convertibile
                const d = new Date(s);
                if (!isNaN(d.getTime())) {
                    const anchoredDate = new Date(d.getTime() + 12 * 60 * 60 * 1000);
                    year = anchoredDate.getUTCFullYear();
                    month = String(anchoredDate.getUTCMonth() + 1).padStart(2, '0');
                    day = String(anchoredDate.getUTCDate()).padStart(2, '0');
                    return `${year}-${month}-${day}`;
                }
                return s;
            }
        };

        // Identifichiamo tutti gli ID potenziali per caricarli in una volta (bulk existence check)
        const allPotentialIds = data.map(row => {
            const opf = String(getVal(row, ['Ordine PF', 'ordinePF']) || '').trim();
            return opf ? sanitizeDocumentId(opf) : null;
        }).filter((id): id is string => id !== null && id !== '');

        const seenExcelKeys = new Set<string>();

        for (const row of data) {
            if (!row || typeof row !== 'object') continue;

            const rawDepartmentVal = String(getVal(row, ['Reparto', 'department', 'Reparto Predefinito']) || '').trim();
            const hasExplicitDepartment = rawDepartmentVal !== '' && rawDepartmentVal.toUpperCase() !== 'N/D';
            const mappedRow = {
                ordinePF: String(getVal(row, ['Ordine PF', 'ordinePF']) || '').trim(),
                details: String(getVal(row, ['Codice', 'details']) || '').trim(),
                qta: Number(getVal(row, ['Qta', 'qta']) || 0),
                cliente: String(getVal(row, ['Cliente', 'cliente']) || 'N/D').trim(),
                numeroODL: String(getVal(row, ['Ordine Nr Est', 'numeroODL']) || 'N/D').trim(),
                numeroODLInternoImport: String(getVal(row, ['N° ODL', 'numeroODLInternoImport']) || '').trim(),
                dataConsegnaFinale: normalizeDateStr(getVal(row, ['Data Consegna', 'Data Consegna Finale', 'dataConsegnaFinale'])),
                dataFinePreparazione: normalizeDateStr(getVal(row, ['Data Fine Prep', 'Data Fine Preparazione', 'dataFinePreparazione'])),
                department: hasExplicitDepartment ? rawDepartmentVal : 'N/D',
                workCycleName: String(getVal(row, ['Ciclo', 'workCycleName']) || '').trim()
            };

            // 1. Dati Obbligatori Base: PF, Codice Articolo, Quantità
            if (!mappedRow.ordinePF || !mappedRow.details || isNaN(mappedRow.qta) || mappedRow.qta <= 0) {
                blockedJobs.push({ row, reason: "Dati obbligatori mancanti o invalidi (Ordine PF, Codice Articolo o Quantità > 0)." });
                continue;
            }

            // 2. Dati Obbligatori: Cliente
            if (!mappedRow.cliente || mappedRow.cliente === 'N/D') {
                blockedJobs.push({ row, reason: "Cliente mancante o non specificato." });
                continue;
            }

            // 3. Dati Obbligatori: Data Consegna Finale
            if (!mappedRow.dataConsegnaFinale) {
                blockedJobs.push({ row, reason: "Data di consegna mancante o formato non valido (richiesto GG/MM/AAAA o AAAA-MM-GG)." });
                continue;
            }

            // 4. Coerenza Date: Fine Preparazione <= Consegna Finale
            if (mappedRow.dataFinePreparazione && mappedRow.dataFinePreparazione > mappedRow.dataConsegnaFinale) {
                blockedJobs.push({ row, reason: "La data fine preparazione non può essere successiva alla consegna finale." });
                continue;
            }

            // 5. Validità Reparto (se esplicitato nell'Excel)
            let normalizedExplicitDept = '';
            if (hasExplicitDepartment) {
                const deptIdent = mappedRow.department.toUpperCase().trim();
                if (!allowedDeptIdentifiers.has(deptIdent)) {
                    blockedJobs.push({ row, reason: `Reparto "${mappedRow.department}" non valido per nuove commesse.` });
                    continue;
                }
                normalizedExplicitDept = normalizeDepartmentCode(mappedRow.department, allowedDepts);
            }

            // 6. Check Esistenza Articolo in Anagrafica
            const articleCode = mappedRow.details.toUpperCase().trim();
            const articleData = articlesMap.get(articleCode);

            if (!articleData) {
                blockedJobs.push({ row, reason: `Articolo "${articleCode}" non trovato in Anagrafica Articoli.` });
                continue;
            }

            // FASE 101: Se l'Excel non specifica un reparto, eredita il reparto predefinito dell'articolo se presente
            const resolvedDepartment = resolveDepartmentForNewJob({
                explicitDepartment: normalizedExplicitDept || undefined,
                article: articleData,
                departments: allowedDepts,
                fallback: 'N/D',
            });

            // FASE 31: Calcolo Anno di Competenza ed estrazione chiave composita
            const annoCompetenza = extractAnnoCompetenza(mappedRow.dataConsegnaFinale);
            const compositeKey = `${mappedRow.ordinePF.toUpperCase()}__${annoCompetenza}`;

            // Check duplicati interni all'interno del file Excel
            if (seenExcelKeys.has(compositeKey)) {
                blockedJobs.push({ row, reason: `Commessa duplicata all'interno del file Excel per l'anno ${annoCompetenza}.` });
                continue;
            }
            seenExcelKeys.add(compositeKey);

            // 7. Check Commessa Duplicata su Firestore (Unicità Composita per Anno)
            const existsCheck = await checkJobOrderExists(adminDb, mappedRow.ordinePF, annoCompetenza);
            if (existsCheck.exists) {
                blockedJobs.push({ row, reason: `Commessa già presente nel sistema per l'anno ${annoCompetenza} (Duplicata).` });
                continue;
            }

            // 8. Check Ciclo di Lavorazione e Fasi
            let workCycleId = '';
            if (mappedRow.workCycleName) {
                const foundCycle = cyclesMap.get(mappedRow.workCycleName.toUpperCase().trim());
                workCycleId = foundCycle ? foundCycle.id : '';
                if (!workCycleId) {
                    blockedJobs.push({ row, reason: `Ciclo di lavoro "${mappedRow.workCycleName}" indicato nel file non trovato a sistema.` });
                    continue;
                }
            } else {
                workCycleId = articleData.workCycleId || '';
            }

            if (!workCycleId) {
                blockedJobs.push({ row, reason: `Articolo "${articleCode}" privo di Ciclo di Lavorazione associato in Anagrafica.` });
                continue;
            }

            const expectedMins = articleData.expectedMinutesDefault;
            let phases = await createPhasesFromCycle(workCycleId, {
                templatesMap,
                templatesList,
                cyclesMap: cyclesByIdMap,
                article: articleData,
                departmentCode: resolvedDepartment,
                departments: allDeptsList,
                phaseTypes: (globalSettings as Partial<GlobalSettings> | null)?.phaseTypes as PhaseTypeConfig[] | undefined,
                distributeExpectedMinutes: expectedMins && expectedMins > 0 ? expectedMins : 0,
                qta: mappedRow.qta,
            });
            if (!phases || phases.length === 0) {
                blockedJobs.push({ row, reason: `Il ciclo di lavoro associato all'articolo "${articleCode}" non contiene fasi di lavorazione valide.` });
                continue;
            }

            // 9. Check Distinta Base (BOM)
            if (!articleData.billOfMaterials || articleData.billOfMaterials.length === 0) {
                blockedJobs.push({ row, reason: `Articolo "${articleCode}" privo di Distinta Base (BOM) configurata in Anagrafica.` });
                continue;
            }
            const jobBOM: JobBillOfMaterialsItem[] = buildJobBOMItemsFromArticle({
                jobQta: mappedRow.qta,
                articleBOM: articleData.billOfMaterials || [],
                rawMaterials: rawMaterialsList,
                globalSettings: globalSettings as Partial<GlobalSettings> | null,
            });

            let odlToAssign = null;
            if (mappedRow.numeroODLInternoImport) {
                const rawVal = mappedRow.numeroODLInternoImport.trim();
                const dashIndex = rawVal.indexOf('-');
                if (dashIndex !== -1) {
                    const numPart = rawVal.substring(0, dashIndex).match(/\d+/)?.[0] || '';
                    const yearPart = rawVal.substring(dashIndex + 1).trim();
                    if (numPart) odlToAssign = `${numPart.padStart(4, '0')}-${yearPart}`;
                } else {
                    const digits = rawVal.match(/\d+/)?.[0] || '';
                    if (digits) {
                        const shortYear = new Date().getFullYear().toString().slice(-2);
                        odlToAssign = `${digits.padStart(4, '0')}-${shortYear}`;
                    }
                }
            }

            // Calcolo Settimana ISO e targetWeek per collocazione immediata nei secchielli
            let isoWeek: number | null = null;
            let weekYear: number | null = null;
            let targetWeek: string | null = null;
            if (mappedRow.dataConsegnaFinale) {
                const d = parseRobustDate(mappedRow.dataConsegnaFinale) || new Date(mappedRow.dataConsegnaFinale);
                if (d && !isNaN(d.getTime())) {
                    isoWeek = getISOWeek(d);
                    weekYear = getISOWeekYear(d);
                    targetWeek = `${weekYear}-W${String(isoWeek).padStart(2, '0')}`;
                }
            }

            const compositeId = generateJobDocumentId(mappedRow.ordinePF, annoCompetenza);

            newJobs.push({
                id: compositeId,
                status: 'Pianificata',
                postazioneLavoro: 'Da Assegnare',
                cliente: mappedRow.cliente,
                ordinePF: mappedRow.ordinePF,
                annoCompetenza: annoCompetenza,
                numeroODL: odlToAssign || (mappedRow.numeroODL && mappedRow.numeroODL !== 'N/D' ? mappedRow.numeroODL : null),
                numeroODLInterno: odlToAssign,
                details: articleCode,
                qta: mappedRow.qta,
                billOfMaterials: jobBOM,
                phases: phases,
                dataConsegnaFinale: mappedRow.dataConsegnaFinale,
                dataFinePreparazione: mappedRow.dataFinePreparazione,
                department: resolvedDepartment,
                workCycleId: workCycleId,
                expectedMinutesDefault: articleData.expectedMinutesDefault || 0,
                isoWeek,
                weekYear,
                targetWeek,
                createdAt: admin.firestore.Timestamp.now(),
                updatedAt: admin.firestore.Timestamp.now()
            });
        }
        return JSON.parse(JSON.stringify({ success: true, message: "Analisi completata.", newJobs, jobsToUpdate, blockedJobs }));
    } catch (error) {
        console.error("Critical error in processAndValidateImport:", error);
        return {
            success: false,
            message: error instanceof Error ? error.message : "Errore interno durante il caricamento.",
            newJobs: [], jobsToUpdate: [], blockedJobs: []
        };
    }
}

export async function commitImportedJobOrders(data: { newJobs: JobOrder[], jobsToUpdate: JobOrder[] }) {
    await ensureAdmin();
    const batch = adminDb.batch();
    data.newJobs.forEach(j => {
        const jobData = {
            ...j,
            createdAt: admin.firestore.Timestamp.now(),
            updatedAt: admin.firestore.Timestamp.now()
        };
        batch.set(adminDb.collection("jobOrders").doc(j.id), sanitizeFirestoreData(jobData));
    });
    data.jobsToUpdate.forEach(j => {
        batch.set(adminDb.collection("jobOrders").doc(j.id), sanitizeFirestoreData(j), { merge: true });
    });
    await batch.commit();
    await bumpMrpSyncVersion('jobsBom', 'data-management:commitImportedJobOrders');
    revalidatePath('/admin/data-management');
    revalidatePath('/admin/resource-planning');
    revalidatePath('/admin/programmazione');
    return {
        success: true,
        message: `${data.newJobs.length} commesse caricate con successo.`,
        jobs: JSON.parse(JSON.stringify(data.newJobs))
    };
}

export async function syncJobOrderDates(itemId: string, newDate: string, field: 'delivery' | 'prep', uid?: string) {
    try {
        await ensureAdmin(uid);
        const trimmed = (newDate || '').trim();
        const normalized = trimmed ? normalizeDateStr(trimmed) : '';
        if (field === 'delivery' && !normalized) throw new Error("Data non valida.");
        if (field === 'prep' && trimmed && !normalized) throw new Error("Data non valida.");

        const isGroup = itemId.startsWith('group-');
        const itemRef = adminDb.collection(isGroup ? 'workGroups' : 'jobOrders').doc(itemId);

        const updatePayload: Record<string, any> =
            field === 'delivery'
                ? (() => {
                    const { isoWeek, weekYear, targetWeek } = computeWeekFieldsFromDeliveryDate(normalized!);
                    return {
                        dataConsegnaFinale: normalized,
                        isoWeek,
                        weekYear,
                        targetWeek,
                        assignedDate: admin.firestore.FieldValue.delete(),
                        isManualWeekOverride: false,
                        updatedAt: admin.firestore.Timestamp.now(),
                    };
                })()
                : {
                    dataFinePreparazione: normalized ? normalized : admin.firestore.FieldValue.delete(),
                    updatedAt: admin.firestore.Timestamp.now(),
                };

        await adminDb.runTransaction(async (t) => {
            const snap = await t.get(itemRef);
            if (!snap.exists) throw new Error("Elemento non trovato.");

            t.update(itemRef, updatePayload);

            if (isGroup) {
                const data = snap.data() as any;
                (data.jobOrderIds || []).forEach((id: string) => {
                    t.update(adminDb.collection('jobOrders').doc(id), updatePayload);
                });
            }
        });

        await bumpMrpSyncVersion('jobsBom', 'data-management:syncJobOrderDates');
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/resource-planning');
        revalidatePath('/admin/programmazione');

        return { success: true, message: 'Data sincronizzata con successo.' };
    } catch (error) {
        console.error("Error in syncJobOrderDates:", error);
        return { success: false, message: error instanceof Error ? error.message : "Errore durante la sincronizzazione." };
    }
}

export async function updateJobOrderDeliveryDate(jobId: string, newDate: string) {
    return syncJobOrderDates(jobId, newDate, 'delivery');
}

export async function updateJobOrderPrepDate(jobId: string, newDate: string) {
    return syncJobOrderDates(jobId, newDate, 'prep');
}

/**
 * FASE 84: Inizializza o legge il documento `settings/numerators` su Firestore.
 * Se il documento non esiste (o è relativo a un anno precedente / non inizializzato),
 * interroga `jobOrders` (filtrando con regex standard `/^(\d+)-(\d{2})$/`) e `counters/odl_${year}`
 * per determinare `lastOdlNumber` e `lastOdlYear`.
 */
export async function ensureOdlNumeratorInitialized(): Promise<{
    lastOdlNumber: number;
    lastOdlYear: number;
}> {
    const now = new Date();
    const fullYear = now.getFullYear();
    const shortYearNum = parseInt(String(fullYear).slice(-2), 10);

    const numeratorsRef = adminDb.collection('settings').doc('numerators');
    const numeratorsSnap = await numeratorsRef.get();

    if (numeratorsSnap.exists) {
        const data = numeratorsSnap.data() || {};
        const storedNum = Number(data.lastOdlNumber);
        const storedYear = Number(data.lastOdlYear);
        if (!isNaN(storedNum) && storedNum > 0 && storedYear === shortYearNum) {
            return {
                lastOdlNumber: storedNum,
                lastOdlYear: storedYear,
            };
        }
    }

    // Inizializzazione automatica da jobOrders (ordinando per numeroODL e filtrando con regex standard) + counters legacy
    const candidates: string[] = [];

    try {
        const [topOdlSnap, numericOdlSnap, numericInternoSnap, legacyCounterSnap] = await Promise.all([
            adminDb.collection('jobOrders').orderBy('numeroODL', 'desc').limit(1).get().catch(() => null),
            adminDb
                .collection('jobOrders')
                .where('numeroODL', '>=', '0')
                .where('numeroODL', '<=', '9\uf8ff')
                .select('numeroODL', 'numeroODLInterno')
                .get()
                .catch(() => null),
            adminDb
                .collection('jobOrders')
                .where('numeroODLInterno', '>=', '0')
                .where('numeroODLInterno', '<=', '9\uf8ff')
                .select('numeroODL', 'numeroODLInterno')
                .get()
                .catch(() => null),
            adminDb.collection('counters').doc(`odl_${fullYear}`).get().catch(() => null),
        ]);

        if (topOdlSnap && !topOdlSnap.empty) {
            const d = topOdlSnap.docs[0].data();
            if (d?.numeroODL) candidates.push(String(d.numeroODL));
            if (d?.numeroODLInterno) candidates.push(String(d.numeroODLInterno));
        }

        numericOdlSnap?.docs.forEach((doc) => {
            const d = doc.data();
            if (d?.numeroODL) candidates.push(String(d.numeroODL));
            if (d?.numeroODLInterno) candidates.push(String(d.numeroODLInterno));
        });

        numericInternoSnap?.docs.forEach((doc) => {
            const d = doc.data();
            if (d?.numeroODL) candidates.push(String(d.numeroODL));
            if (d?.numeroODLInterno) candidates.push(String(d.numeroODLInterno));
        });

        const extracted = extractMaxStandardOdl(candidates, shortYearNum);
        const legacyCounterVal =
            legacyCounterSnap && legacyCounterSnap.exists
                ? Number(legacyCounterSnap.data()?.value) || 0
                : 0;

        const initialLastOdl = Math.max(extracted.maxProgressive, legacyCounterVal, 0);

        await numeratorsRef.set(
            {
                lastOdlNumber: initialLastOdl,
                lastOdlYear: shortYearNum,
                updatedAt: admin.firestore.Timestamp.now(),
            },
            { merge: true }
        );

        return {
            lastOdlNumber: initialLastOdl,
            lastOdlYear: shortYearNum,
        };
    } catch (err) {
        console.warn('Impossibile inizializzare settings/numerators da jobOrders, uso default 0:', err);
        return {
            lastOdlNumber: 0,
            lastOdlYear: shortYearNum,
        };
    }
}

/**
 * FASE 84: Restituisce il prossimo ODL standard formattato (es. "2622-26")
 * leggendo il documento `settings/numerators` (o inizializzandolo se assente).
 */
export async function getNextOdlNumber(): Promise<string> {
    const { lastOdlNumber, lastOdlYear } = await ensureOdlNumeratorInitialized();
    const { nextOdl } = computeNextStandardOdl(lastOdlNumber, lastOdlYear, lastOdlYear);
    return nextOdl;
}

export async function createODL(jobId: string, manualOdlNumberStr?: string): Promise<{ success: boolean; message: string; error?: string; odlNumber?: string; updatedAt?: string }> {
    try {
        await ensureAdmin();
        await ensureOdlNumeratorInitialized();

        const { jobRef, jobSnap: initialSnap } = await getJobOrderRefAndSnap(adminDb, jobId);
        if (!initialSnap.exists) {
            throw new Error("Commessa non trovata.");
        }

        const initialJob = { ...convertTimestampsToDates(initialSnap.data()), id: initialSnap.id } as JobOrder;
        const resolvedDocId = jobRef.id;

        // Eventuale fallback BOM / Ciclo dall'Anagrafica Articolo se la commessa ha fasi o BOM vuote
        let fallbackPhases: JobPhase[] | undefined;
        let fallbackBOM: JobBillOfMaterialsItem[] | undefined;
        const needsPhases = !Array.isArray(initialJob.phases) || initialJob.phases.length === 0;
        const needsBOM = !Array.isArray(initialJob.billOfMaterials) || initialJob.billOfMaterials.length === 0;

        if (needsPhases || needsBOM) {
            const artCode = String((initialJob as any).articolo || initialJob.details || (initialJob as any).articleCode || '')
                .trim()
                .toUpperCase();
            let articleData: Article | null = null;
            if (artCode) {
                const directArtSnap = await adminDb.collection('articles').doc(artCode).get();
                if (directArtSnap.exists) {
                    articleData = directArtSnap.data() as Article;
                } else {
                    const byCodeSnap = await adminDb.collection('articles').where('code', '==', artCode).limit(1).get();
                    if (!byCodeSnap.empty) {
                        articleData = byCodeSnap.docs[0].data() as Article;
                    }
                }
            }

            const targetCycleId = (initialJob.workCycleId || articleData?.workCycleId || '').trim();
            if (needsPhases && (targetCycleId || (articleData?.phaseTimes && Object.keys(articleData.phaseTimes).length > 0))) {
                const expectedMins = Number(initialJob.expectedMinutesDefault || articleData?.expectedMinutesDefault || 0);
                const hydratedPhases = await createPhasesFromCycle(targetCycleId, {
                    article: articleData,
                    departmentCode: initialJob.department,
                    distributeExpectedMinutes: expectedMins > 0 ? expectedMins : 0,
                    qta: Number(initialJob.qta || 1),
                });
                if (hydratedPhases.length > 0) {
                    fallbackPhases = hydratedPhases;
                }
            }

            if (needsBOM && articleData?.billOfMaterials && articleData.billOfMaterials.length > 0) {
                const compCodes = Array.from(
                    new Set(articleData.billOfMaterials.map((b) => String(b.component || '').trim().toUpperCase()).filter(Boolean))
                );
                const [gsSnap, rawMaterials] = await Promise.all([
                    adminDb.collection('settings').doc('global').get().catch(() => null),
                    compCodes.length > 0
                        ? fetchInChunks<RawMaterial>(adminDb.collection('rawMaterials'), 'code', compCodes)
                        : Promise.resolve([] as RawMaterial[]),
                ]);
                const gsData = gsSnap && gsSnap.exists ? (gsSnap.data() as Partial<GlobalSettings>) : null;
                fallbackBOM = buildJobBOMItemsFromArticle({
                    jobQta: Number(initialJob.qta || 1),
                    articleBOM: articleData.billOfMaterials,
                    rawMaterials,
                    globalSettings: gsData,
                });
            }
        }

        const numeratorsRef = adminDb.collection("settings").doc("numerators");
        const now = new Date();
        const year = now.getFullYear();
        const shortYear = year.toString().slice(-2);
        const shortYearNum = parseInt(shortYear, 10);
        const counterRef = adminDb.collection("counters").doc(`odl_${year}`);

        const result = await adminDb.runTransaction(async (t) => {
            const [snap, numeratorsSnap, counterSnap] = await Promise.all([
                t.get(jobRef),
                t.get(numeratorsRef),
                t.get(counterRef),
            ]);
            if (!snap.exists) throw new Error("Commessa non trovata.");

            const jobRaw = snap.data() as JobOrder;
            const effectiveJob: JobOrder = {
                ...jobRaw,
                id: snap.id,
                phases: Array.isArray(jobRaw.phases) && jobRaw.phases.length > 0 ? jobRaw.phases : (fallbackPhases || []),
                billOfMaterials:
                    Array.isArray(jobRaw.billOfMaterials) && jobRaw.billOfMaterials.length > 0
                        ? jobRaw.billOfMaterials
                        : (fallbackBOM || []),
            };

            // FASE 98: Validazione unificata SSoT indipendente da case/traduzione status, MRP o BOM vuota
            const eligibility = evaluateJobStartEligibility(effectiveJob);
            if (!eligibility.eligible) {
                if (eligibility.skipCategory === 'no_cycle') {
                    throw new Error("Nessun ciclo di lavorazione presente.");
                }
                if (eligibility.skipCategory === 'no_date') {
                    throw new Error("Data di consegna mancante.");
                }
                throw new Error(`Impossibile avviare la commessa (${eligibility.reason || `stato attuale: ${jobRaw.status}`}).`);
            }

            const numData = numeratorsSnap.exists ? numeratorsSnap.data() : null;
            const currentLastOdl = numData && typeof numData.lastOdlNumber === 'number' && !isNaN(numData.lastOdlNumber)
                ? numData.lastOdlNumber
                : (counterSnap.exists ? (Number(counterSnap.data()?.value) || 0) : 0);
            const currentLastYear = numData && typeof numData.lastOdlYear === 'number' && !isNaN(numData.lastOdlYear)
                ? numData.lastOdlYear
                : shortYearNum;

            // FASE 98-BIS: Allineamento campo ODL (priorità identica alla tabella: numeroODLInterno -> numeroODL -> odlNumber -> odl)
            const explicitInput = getCleanOdlValue(manualOdlNumberStr);
            const existingOnJob = getJobCleanOdl(effectiveJob);

            let chosenOdl: string;
            let isPreservingExistingOdl = false;
            if (existingOnJob && (!explicitInput || explicitInput === existingOnJob)) {
                chosenOdl = existingOnJob;
                isPreservingExistingOdl = true;
            } else if (explicitInput) {
                chosenOdl = explicitInput;
            } else {
                // Generazione automatica dal contatore SSoT settings/numerators
                chosenOdl = computeNextStandardOdl(currentLastOdl, currentLastYear, shortYearNum).nextOdl;
            }

            // FASE 84-BIS & 98-BIS: Controllo Anti-Duplicato applicato quando si assegna un ODL nuovo o modificato
            if (!isPreservingExistingOdl) {
                const [dupOdlSnap, dupInternoSnap] = await Promise.all([
                    t.get(adminDb.collection("jobOrders").where("numeroODL", "==", chosenOdl)),
                    t.get(adminDb.collection("jobOrders").where("numeroODLInterno", "==", chosenOdl)),
                ]);
                const conflictingDoc =
                    dupOdlSnap.docs.find((d) => d.id !== resolvedDocId) ||
                    dupInternoSnap.docs.find((d) => d.id !== resolvedDocId);

                if (conflictingDoc) {
                    throw new Error("Attenzione: il numero ODL inserito è già in uso su un'altra commessa.");
                }
            }

            // FASE 84 & FASE 98-BIS: Se l'ODL era già assegnato sulla commessa (isPreservingExistingOdl),
            // NON incrementare/toccare il numeratore globale settings/numerators.
            const parsedStandard = parseStandardOdl(chosenOdl);
            const updatePayload: Record<string, any> = {
                status: 'DA_INIZIARE',
                odlCreationDate: admin.firestore.Timestamp.fromDate(now),
                numeroODL: chosenOdl,
                numeroODLInterno: chosenOdl,
                updatedAt: admin.firestore.Timestamp.fromDate(now),
            };
            if (parsedStandard) {
                updatePayload.odlCounter = parsedStandard.progressive;
            }
            if ((!Array.isArray(jobRaw.phases) || jobRaw.phases.length === 0) && fallbackPhases && fallbackPhases.length > 0) {
                updatePayload.phases = fallbackPhases;
            }
            if ((!Array.isArray(jobRaw.billOfMaterials) || jobRaw.billOfMaterials.length === 0) && fallbackBOM && fallbackBOM.length > 0) {
                updatePayload.billOfMaterials = fallbackBOM;
            }

            t.update(jobRef, updatePayload);

            if (!isPreservingExistingOdl && parsedStandard) {
                const progressive = parsedStandard.progressive;
                const odlYear = parsedStandard.yearTwoDigits;
                const newMaxOdl = odlYear === currentLastYear
                    ? Math.max(currentLastOdl, progressive)
                    : progressive;

                t.set(
                    numeratorsRef,
                    {
                        lastOdlNumber: newMaxOdl,
                        lastOdlYear: odlYear,
                        updatedAt: admin.firestore.Timestamp.fromDate(now),
                    },
                    { merge: true }
                );

                if (newMaxOdl > (counterSnap.exists ? (Number(counterSnap.data()?.value) || 0) : 0)) {
                    t.set(
                        counterRef,
                        { value: newMaxOdl, year: year, updatedAt: admin.firestore.Timestamp.fromDate(now) },
                        { merge: true }
                    );
                }
            }

            return chosenOdl;
        });

        await bumpMrpSyncVersion('jobsBom', 'data-management:createODL');
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/programmazione');
        revalidatePath('/admin/resource-planning');

        return {
            success: true,
            message: `ODL #${result} avviato con successo.`,
            odlNumber: result,
            updatedAt: now.toISOString(),
        };
    } catch (error) {
        console.error("Error in createODL:", error);
        const errMsg = error instanceof Error ? error.message : "Errore interno durante l'avvio.";
        return { success: false, message: errMsg, error: errMsg };
    }
}

export async function createMultipleODLs(jobIds: string[]): Promise<{ success: boolean; message: string; error?: string }> {
    await ensureAdmin();
    let success = 0;
    const skippedNoCycle: string[] = [];
    const skippedNoDate: string[] = [];
    const skippedOther: string[] = [];

    for (const id of jobIds) {
        const res = await createODL(id);
        if (res.success) {
            success++;
        } else {
            const msgLower = (res.message || '').toLowerCase();
            if (msgLower.includes('ciclo')) skippedNoCycle.push(id);
            else if (msgLower.includes('data')) skippedNoDate.push(id);
            else skippedOther.push(res.message);
        }
    }

    const feedback = formatBulkStartFeedback({
        startedCount: success,
        skippedNoCycleCount: skippedNoCycle.length,
        skippedNoDateCount: skippedNoDate.length,
        skippedOtherReasons: skippedOther,
    });

    return {
        success: feedback.success,
        message: feedback.message,
        error: feedback.error,
    };
}

export async function cancelODL(jobId: string) {
    try {
        await ensureAdmin();
        const jobRef = adminDb.collection("jobOrders").doc(jobId);
        const jobSnap = await jobRef.get();
        if (!jobSnap.exists) {
            return { success: false, message: "Commessa non trovata." };
        }
        const job = jobSnap.data() as JobOrder;

        const activeOpSnaps = await adminDb.collection("operators")
            .where("activeJobId", "in", [jobId, job.ordinePF].filter(Boolean))
            .get();

        const batch = adminDb.batch();
        activeOpSnaps.forEach(opDoc => {
            batch.update(opDoc.ref, {
                stato: 'inattivo',
                activePhaseName: null,
                activeJobId: null,
                activeJobDocId: null,
                activeSessionStart: null,
            });
        });

        const resetPhases = (job.phases || []).map(p => ({
            ...p,
            status: 'pending' as const,
            workPeriods: [],
            materialConsumptions: [],
            qualityResult: null,
            materialReady: p.isIndependent || p.type === 'preparation'
        }));

        batch.update(jobRef, {
            status: 'IN_PIANIFICAZIONE',
            odlCreationDate: admin.firestore.FieldValue.delete(),
            overallStartTime: admin.firestore.FieldValue.delete(),
            overallEndTime: admin.firestore.FieldValue.delete(),
            forcedCompletion: admin.firestore.FieldValue.delete(),
            packingListId: admin.firestore.FieldValue.delete(),
            isProblemReported: false,
            phases: resetPhases,
            updatedAt: admin.firestore.Timestamp.now()
        });

        await batch.commit();
        await bumpMrpSyncVersion('jobsBom', 'data-management:cancelODL');
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/programmazione');
        revalidatePath('/admin/resource-planning');
        return { success: true, message: `Commessa ${job.ordinePF || jobId} riportata in pianificazione.` };
    } catch (e: any) {
        console.error("Errore in cancelODL:", e);
        return { success: false, message: e?.message || "Errore durante l'annullamento dell'ODL." };
    }
}

export async function deleteSelectedJobOrders(ids: string[]) {
    await ensureAdmin();
    const batch = adminDb.batch();
    ids.forEach(id => batch.delete(adminDb.collection("jobOrders").doc(id)));
    await batch.commit();
    await bumpMrpSyncVersion('jobsBom', 'data-management:deleteSelectedJobOrders');
    revalidatePath('/admin/data-management');
    return { success: true, message: 'Eliminate.' };
}

export async function updateJobOrderCycle(jobId: string, cycleId: string) {
    await ensureAdmin();
    const jobSnap = await adminDb.collection("jobOrders").doc(jobId).get();
    const jobData = jobSnap.exists ? (jobSnap.data() as JobOrder) : undefined;
    const phases = await createPhasesFromCycle(cycleId, {
        departmentCode: jobData?.department,
        distributeExpectedMinutes: jobData?.expectedMinutesDefault || 0,
        qta: Number(jobData?.qta || 1),
    });
    const sanitizedPayload = sanitizeFirestoreData({ workCycleId: cycleId, phases });
    await adminDb.collection("jobOrders").doc(jobId).update(sanitizedPayload);
    await bumpMrpSyncVersion('jobsBom', 'data-management:updateJobOrderCycle');
    revalidatePath('/admin/data-management');
    return { success: true, message: 'Ciclo aggiornato.' };
}

export async function getWorkCycles(): Promise<WorkCycle[]> {
    const snap = await adminDb.collection('workCycles').get();
    return snap.docs.map(doc => ({ ...doc.data(), id: doc.id }) as WorkCycle);
}

export async function markJobAsPrinted(jobId: string) {
    try {
        await ensureAdmin();
        await adminDb.collection("jobOrders").doc(jobId).update({ isPrinted: true });
        revalidatePath('/admin/data-management');
        return { success: true, message: 'Commessa segnata come stampata.' };
    } catch (error) { return { success: false, message: "Errore." }; }
}

export async function updateJobOrderOdlNumber(jobId: string, newOdl: string) {
    try {
        await ensureAdmin();
        const val = (newOdl || '').trim();
        const isPlaceholderVal = !val || val === 'N/D' || val === 'N/A' || val === 'MANUALE' || val === '---';
        const finalVal = isPlaceholderVal ? null : val;

        if (finalVal) {
            const [snapInterno, snapOdl] = await Promise.all([
                adminDb.collection("jobOrders").where("numeroODLInterno", "==", finalVal).get(),
                adminDb.collection("jobOrders").where("numeroODL", "==", finalVal).get()
            ]);
            const conflict = snapInterno.docs.find(d => d.id !== jobId) || snapOdl.docs.find(d => d.id !== jobId);
            if (conflict) {
                const conflictData = conflict.data();
                const pf = conflictData?.ordinePF ? ` (${conflictData.ordinePF})` : '';
                return { success: false, message: `Errore: Il numero ODL '${finalVal}' è già assegnato a un'altra commessa${pf}.` };
            }
        }

        await adminDb.collection("jobOrders").doc(jobId).update({
            numeroODLInterno: finalVal,
            numeroODL: finalVal,
            updatedAt: admin.firestore.Timestamp.now()
        });
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/resource-planning');
        revalidatePath('/admin/programmazione');
        return { success: true, message: 'N° ODL aggiornato.' };
    } catch (error) {
        console.error("Error updating ODL:", error);
        return { success: false, message: "Errore durante l'aggiornamento dell'ODL." };
    }
}

export async function getClients(): Promise<Client[]> {
    const snap = await adminDb.collection('clients').orderBy('name').get();
    return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as Client));
}

export async function checkArticleExists(code: string): Promise<boolean> {
    const doc = await adminDb.collection('articles').doc(code.toUpperCase().trim()).get();
    return doc.exists;
}

export async function getArticlePreviewByCode(code: string): Promise<{
    exists: boolean;
    article: {
        id: string;
        code: string;
        defaultDepartmentId?: string | null;
        defaultDepartmentCode?: string | null;
        department?: string;
        workCycleId?: string;
        billOfMaterials?: BillOfMaterialsItem[];
        expectedMinutesDefault?: number;
    } | null;
}> {
    const upper = (code || '').toUpperCase().trim();
    if (!upper) return { exists: false, article: null };

    const snap = await adminDb.collection('articles').doc(upper).get();
    if (!snap.exists) {
        return { exists: false, article: null };
    }
    const data = snap.data() || {};
    return {
        exists: true,
        article: {
            id: snap.id,
            code: String(data.code || snap.id).trim(),
            defaultDepartmentId: data.defaultDepartmentId ?? data.defaultDepartmentCode ?? data.department ?? null,
            defaultDepartmentCode: data.defaultDepartmentCode ?? data.defaultDepartmentId ?? data.department ?? null,
            department: getArticleDefaultDepartment(data as Partial<Article>) || data.department || '',
            workCycleId: data.workCycleId || '',
            billOfMaterials: Array.isArray(data.billOfMaterials) ? data.billOfMaterials : [],
            expectedMinutesDefault: typeof data.expectedMinutesDefault === 'number' ? data.expectedMinutesDefault : undefined,
        },
    };
}

export async function updateJobOrder(jobId: string, data: {
    cliente: string;
    ordinePF: string;
    qta: number;
    department: string;
    workCycleId: string;
    dataFinePreparazione: string;
    dataConsegnaFinale: string;
    expectedMinutes?: number;
    details?: string;
    articleCode?: string;
    note?: string;
}) {
    try {
        await ensureAdmin();
        const jobRef = adminDb.collection("jobOrders").doc(jobId);

        const [globalSettingsSnap, deptsSnap] = await Promise.all([
            adminDb.collection("settings").doc("global").get(),
            adminDb.collection("departments").get(),
        ]);
        const globalSettings = globalSettingsSnap.exists ? globalSettingsSnap.data() : null;
        const departmentsList = deptsSnap.docs.map(d => ({ ...(d.data() as Department), id: d.id }));
        const phaseTypesList = (globalSettings as Partial<GlobalSettings> | null)?.phaseTypes as PhaseTypeConfig[] | undefined;

        const txResult = await adminDb.runTransaction(async (transaction) => {
            const jobSnap = await transaction.get(jobRef);
            if (!jobSnap.exists) throw new Error("Commessa non trovata.");

            const job = jobSnap.data() as JobOrder;

            // Normalizzazione date nel formato standard YYYY-MM-DD
            const normalizedPrep = normalizeDateStr(data.dataFinePreparazione) || '';
            const normalizedDelivery = normalizeDateStr(data.dataConsegnaFinale) || '';
            const existingDelivery = normalizeDateStr(job.dataConsegnaFinale) || (job.dataConsegnaFinale || '').trim();
            const deliveryChanged = normalizedDelivery !== existingDelivery;

            // FASE 43 & FASE 123-BIS:
            // - Completato Prod. / Spedito: bloccate completamente.
            // - In Produzione: consente l'aggiornamento sicuro di dataConsegnaFinale, dataFinePreparazione (e note)
            //   senza toccare campi strutturali (articolo, qta, ciclo, fasi, tempi).
            const displayStatus = getJobDisplayStatus(job);
            if (displayStatus === 'Completato Prod.' || displayStatus === 'Spedito') {
                return {
                    earlyReturn: {
                        success: false,
                        message: `La commessa si trova nello stato "${displayStatus}" e non può essere modificata.`
                    }
                };
            }

            if (displayStatus === 'In Produzione') {
                const saveNow = new Date();
                const nowIso = saveNow.toISOString();
                const inProdUpdate: Record<string, any> = {
                    dataFinePreparazione: normalizedPrep,
                    dataConsegnaFinale: normalizedDelivery,
                    updatedAt: admin.firestore.Timestamp.fromDate(saveNow),
                };
                const clientUpdatedFields: Partial<JobOrder> = {
                    id: jobId,
                    dataFinePreparazione: normalizedPrep,
                    dataConsegnaFinale: normalizedDelivery,
                    updatedAt: nowIso,
                };

                if (data.note !== undefined) {
                    inProdUpdate.note = data.note;
                    clientUpdatedFields.note = data.note;
                }

                if (deliveryChanged || Boolean(job.assignedDate && !job.isManualWeekOverride)) {
                    const { isoWeek, weekYear, targetWeek } = computeWeekFieldsFromDeliveryDate(normalizedDelivery);
                    inProdUpdate.isoWeek = isoWeek;
                    inProdUpdate.weekYear = weekYear;
                    inProdUpdate.targetWeek = targetWeek;
                    inProdUpdate.assignedDate = admin.firestore.FieldValue.delete();
                    inProdUpdate.isManualWeekOverride = false;

                    clientUpdatedFields.isoWeek = isoWeek;
                    clientUpdatedFields.weekYear = weekYear;
                    clientUpdatedFields.targetWeek = targetWeek;
                    clientUpdatedFields.assignedDate = undefined;
                    clientUpdatedFields.isManualWeekOverride = false;
                }

                transaction.update(jobRef, inProdUpdate);
                return {
                    bumpScope: 'inProductionDates' as const,
                    earlyReturn: {
                        success: true,
                        message: 'Date commessa aggiornate con successo (campi strutturali protetti su commessa avviata).',
                        newJobId: jobId,
                        updatedFields: serializeForClient(clientUpdatedFields),
                    }
                };
            }

            const finalArticle = (data.details || data.articleCode || '').trim().toUpperCase();
            const oldArticle = (job.details || '').trim().toUpperCase();
            const isArticleChanged = Boolean(finalArticle && finalArticle !== oldArticle);

            const parsedQta = parseSafeDecimal(data.qta, 1);
            const parsedExpectedMinutes = data.expectedMinutes !== undefined ? parseSafeDecimal(data.expectedMinutes, 0) : undefined;

            const saveNow = new Date();
            const saveNowIso = saveNow.toISOString();
            const normalizedDept = normalizeDepartmentCode(data.department) || (data.department || '').trim();
            const updatePayload: any = {
                cliente: (data.cliente || '').trim(),
                ordinePF: (data.ordinePF || '').trim(),
                qta: parsedQta,
                department: normalizedDept,
                dataFinePreparazione: normalizedPrep,
                dataConsegnaFinale: normalizedDelivery,
                updatedAt: admin.firestore.Timestamp.fromDate(saveNow)
            };

            if (finalArticle) {
                updatePayload.details = finalArticle;
            }

            const shouldResetManualWeek = deliveryChanged || Boolean(job.assignedDate && !job.isManualWeekOverride);
            if (shouldResetManualWeek) {
                const { isoWeek, weekYear, targetWeek } = computeWeekFieldsFromDeliveryDate(normalizedDelivery);
                updatePayload.isoWeek = isoWeek;
                updatePayload.weekYear = weekYear;
                updatePayload.targetWeek = targetWeek;
                updatePayload.isManualWeekOverride = false;
            } else if (updatePayload.dataConsegnaFinale) {
                const { isoWeek, weekYear, targetWeek } = computeWeekFieldsFromDeliveryDate(updatePayload.dataConsegnaFinale);
                if (isoWeek !== null) {
                    updatePayload.isoWeek = isoWeek;
                    updatePayload.weekYear = weekYear;
                    updatePayload.targetWeek = targetWeek;
                }
            }

            if (data.workCycleId && data.workCycleId !== job.workCycleId) {
                console.log(`Cycle changed from ${job.workCycleId} to ${data.workCycleId}. Regenerating phases...`);
                updatePayload.workCycleId = data.workCycleId;
                updatePayload.phases = await createPhasesFromCycle(data.workCycleId, {
                    departmentCode: updatePayload.department || job.department,
                    departments: departmentsList,
                    phaseTypes: phaseTypesList,
                });
            }

            const targetArtCode = (finalArticle || oldArticle).toUpperCase().trim();
            let articleForTimesAndBOM: Article | null = null;
            if (targetArtCode) {
                const articleRef = adminDb.collection("articles").doc(targetArtCode);
                const articleSnap = await transaction.get(articleRef);
                if (articleSnap.exists) {
                    articleForTimesAndBOM = articleSnap.data() as Article;
                } else {
                    const fallbackArtSnap = await transaction.get(
                        adminDb.collection("articles").where("code", "==", targetArtCode).limit(1)
                    );
                    if (!fallbackArtSnap.empty) {
                        articleForTimesAndBOM = fallbackArtSnap.docs[0].data() as Article;
                    }
                }
            }

            const newExpectedMinutes = parsedExpectedMinutes !== undefined
                ? parsedExpectedMinutes
                : (job.expectedMinutesDefault !== undefined ? parseSafeDecimal(job.expectedMinutesDefault, 0) : undefined);
            if (newExpectedMinutes !== undefined && (parsedExpectedMinutes !== undefined || (data.workCycleId && data.workCycleId !== job.workCycleId))) {
                const historicalAverages = articleForTimesAndBOM?.historicalTimes?.averagePhaseTimes || [];
                const currentPhases = updatePayload.phases || job.phases || [];
                if (currentPhases.length > 0) {
                    updatePayload.phases = distributeTheoreticalTimes(newExpectedMinutes, currentPhases, historicalAverages, updatePayload.qta);
                }
                updatePayload.expectedMinutesDefault = parseSafeDecimal(newExpectedMinutes, 0);
            }

            const phasesForReadiness = updatePayload.phases || (normalizedDept !== job.department ? job.phases : null);
            if (Array.isArray(phasesForReadiness) && phasesForReadiness.length > 0) {
                const dependsOnPrep = resolveDepartmentDependsOnPreparation(
                    updatePayload.department || job.department,
                    departmentsList
                );
                updatePayload.phases = updatePhasesMaterialReadiness(phasesForReadiness, {
                    dependsOnPreparation: dependsOnPrep,
                    phaseTypes: phaseTypesList,
                });
            }

            const hasArticleBOM = Boolean(articleForTimesAndBOM?.billOfMaterials && articleForTimesAndBOM.billOfMaterials.length > 0);
            const baseBOM = isArticleChanged
                ? (hasArticleBOM ? articleForTimesAndBOM!.billOfMaterials : (job.billOfMaterials || []))
                : (job.billOfMaterials && job.billOfMaterials.length > 0 ? job.billOfMaterials : (articleForTimesAndBOM?.billOfMaterials || []));

            const templateBOMForSync = hasArticleBOM ? articleForTimesAndBOM!.billOfMaterials : baseBOM;

            const compCodes = Array.from(new Set([
                ...baseBOM.map((item: any) => item?.component?.toUpperCase()?.trim()),
                ...templateBOMForSync.map((item: any) => item?.component?.toUpperCase()?.trim())
            ].filter(Boolean)));

            const rawMaterials = compCodes.length > 0 ? await fetchInChunks<RawMaterial>(
                adminDb.collection("rawMaterials"),
                "code",
                compCodes
            ) : [];

            if (baseBOM.length > 0 || templateBOMForSync.length > 0) {
                updatePayload.billOfMaterials = syncJobBOMItems(
                    Number(updatePayload.qta),
                    baseBOM,
                    templateBOMForSync,
                    rawMaterials,
                    globalSettings
                );
            }

            const sanitizedPayload = sanitizeForFirestorePreservingTimestamps({
                ...updatePayload,
                ...(Array.isArray(updatePayload.phases)
                    ? { phases: normalizePhasesForFirestore(updatePayload.phases) }
                    : {}),
            });

            const targetDeliveryDate = updatePayload.dataConsegnaFinale || job.dataConsegnaFinale;
            const targetAnno = extractAnnoCompetenza(targetDeliveryDate);
            const newJobId = generateJobDocumentId(updatePayload.ordinePF, targetAnno);

            if (newJobId !== jobId) {
                console.log(`[UPDATE_JOB] Renaming document ID from "${jobId}" to "${newJobId}"`);

                const newDocRef = adminDb.collection("jobOrders").doc(newJobId);
                const legacyId = updatePayload.ordinePF.replace(/\//g, '-').trim();
                const legacyDocRef = legacyId !== newJobId ? adminDb.collection("jobOrders").doc(legacyId) : null;

                const [newDocSnap, samePfYearSnap, legacySnap, workGroupsSnap, withdrawalsSnap1, operatorsSnap, packingListsSnap] = await Promise.all([
                    transaction.get(newDocRef),
                    transaction.get(
                        adminDb.collection('jobOrders')
                            .where('ordinePF', '==', updatePayload.ordinePF)
                            .where('annoCompetenza', '==', targetAnno)
                            .limit(1)
                    ),
                    legacyDocRef ? transaction.get(legacyDocRef) : Promise.resolve(null),
                    transaction.get(adminDb.collection("workGroups").where("jobOrderIds", "array-contains", jobId)),
                    transaction.get(adminDb.collection("materialWithdrawals").where("jobIds", "array-contains", jobId)),
                    transaction.get(adminDb.collection("operators").where("activeJobId", "==", jobId)),
                    transaction.get(adminDb.collection("packingLists")),
                ]);

                const conflictByQuery = !samePfYearSnap.empty && samePfYearSnap.docs[0].id !== jobId;
                const conflictByNewId = newDocSnap.exists && newDocSnap.id !== jobId;
                const conflictByLegacy = Boolean(
                    legacySnap &&
                    legacySnap.exists &&
                    legacySnap.id !== jobId &&
                    (legacySnap.data()?.annoCompetenza ?? extractAnnoCompetenza(legacySnap.data()?.dataConsegnaFinale)) === targetAnno
                );

                if (conflictByQuery || conflictByNewId || conflictByLegacy) {
                    return {
                        earlyReturn: {
                            success: false,
                            message: `Esiste già una commessa con l'Ordine PF specificato per l'anno ${targetAnno}.`,
                        },
                    };
                }

                const migratedJob: Record<string, any> = {
                    ...job,
                    ...sanitizedPayload,
                    id: newJobId,
                    ordinePF: updatePayload.ordinePF,
                    annoCompetenza: targetAnno,
                    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
                };
                if (shouldResetManualWeek) {
                    delete migratedJob.assignedDate;
                    migratedJob.isManualWeekOverride = false;
                }

                const migratedJobSafe = sanitizeForFirestorePreservingTimestamps({
                    ...migratedJob,
                    ...(Array.isArray(migratedJob.phases) ? { phases: normalizePhasesForFirestore(migratedJob.phases) } : {}),
                });
                transaction.set(newDocRef, migratedJobSafe);
                transaction.delete(jobRef);

                workGroupsSnap.forEach(wgDoc => {
                    const groupData = wgDoc.data();
                    const jobOrderIds = (groupData.jobOrderIds || []).map((id: string) => id === jobId ? newJobId : id);
                    const jobOrderPFs = (groupData.jobOrderPFs || []).map((pf: string) => pf === jobId || pf === job.ordinePF ? updatePayload.ordinePF : pf);
                    transaction.update(wgDoc.ref, { jobOrderIds, jobOrderPFs });
                });

                withdrawalsSnap1.forEach(wDoc => {
                    const wData = wDoc.data();
                    const jobIds = (wData.jobIds || []).map((id: string) => id === jobId ? newJobId : id);
                    const jobOrderPFs = (wData.jobOrderPFs || []).map((pf: string) => pf === jobId || pf === job.ordinePF ? updatePayload.ordinePF : pf);
                    transaction.update(wDoc.ref, { jobIds, jobOrderPFs });
                });

                operatorsSnap.forEach(oDoc => {
                    transaction.update(oDoc.ref, { activeJobId: newJobId });
                });

                packingListsSnap.forEach(plDoc => {
                    const plData = plDoc.data();
                    let modified = false;
                    const items = (plData.items || []).map((item: any) => {
                        let itemMod = false;
                        let newJobIdVal = item.jobId;
                        let newOrderPFVal = item.orderPF;
                        if (item.jobId === jobId) {
                            newJobIdVal = newJobId;
                            itemMod = true;
                        }
                        if (item.orderPF === jobId || item.orderPF === job.ordinePF) {
                            newOrderPFVal = updatePayload.ordinePF;
                            itemMod = true;
                        }
                        if (itemMod) {
                            modified = true;
                            return { ...item, jobId: newJobIdVal, orderPF: newOrderPFVal };
                        }
                        return item;
                    });
                    if (modified) {
                        transaction.update(plDoc.ref, { items });
                    }
                });
            } else {
                const inPlacePayload: Record<string, any> = {
                    ...sanitizedPayload,
                    ...(shouldResetManualWeek ? { assignedDate: admin.firestore.FieldValue.delete(), isManualWeekOverride: false } : {}),
                };
                transaction.update(jobRef, inPlacePayload);
            }

            console.log(`[UPDATE_JOB] Saved Job ${newJobId}. Phase[0] expectedMins/pc: ${sanitizedPayload.phases?.[0]?.expectedMinutesPerPiece}`);

            const safeUpdatedFields = serializeForClient({
                ...sanitizedPayload,
                id: newJobId,
                ordinePF: (data.ordinePF || '').trim(),
                details: finalArticle || job.details,
                ...(shouldResetManualWeek ? { isManualWeekOverride: false } : {}),
                updatedAt: saveNowIso
            });
            if (shouldResetManualWeek) {
                (safeUpdatedFields as any).assignedDate = undefined;
            }

            return {
                bumpScope: 'full' as const,
                result: {
                    success: true,
                    message: "Commessa aggiornata con successo.",
                    newJobId: newJobId,
                    updatedFields: safeUpdatedFields
                }
            };
        });

        if (txResult.bumpScope === 'inProductionDates' && txResult.earlyReturn) {
            await bumpMrpSyncVersion('jobsBom', 'data-management:updateJobOrder:inProductionDates');
            revalidatePath('/admin/data-management');
            revalidatePath('/admin/programmazione');
            return txResult.earlyReturn;
        }

        if (txResult.earlyReturn) {
            return txResult.earlyReturn;
        }

        await bumpMrpSyncVersion('jobsBom', 'data-management:updateJobOrder');
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/programmazione');
        return txResult.result!;
    } catch (error) {
        console.error("Error updating job order:", error);
        return { success: false, message: error instanceof Error ? error.message : "Errore durante l'aggiornamento." };
    }
}


export async function saveSmartJobOrder(data: {
    cliente: string;
    ordinePF: string;
    articleCode: string;
    description: string;
    dataConsegnaFinale: string;
    dataFinePreparazione: string;
    workCycleId: string;
    qta: number;
    billOfMaterials?: BillOfMaterialsItem[];
    expectedMinutes?: number;
    fieldValues?: Record<string, string>;
    department?: string;
    isEdit?: boolean;
    overwriteExistingArticleBom?: boolean;
}) {
    const { cliente, ordinePF, articleCode, description, dataConsegnaFinale, dataFinePreparazione, workCycleId, qta, billOfMaterials, expectedMinutes, fieldValues, department, isEdit, overwriteExistingArticleBom } = data;

    try {
        await ensureAdmin();
        const finalDeliveryDate = normalizeDateStr(dataConsegnaFinale) || '';
        const annoCompetenza = extractAnnoCompetenza(finalDeliveryDate);
        const compositeId = generateJobDocumentId(ordinePF, annoCompetenza);
        const jobRef = adminDb.collection("jobOrders").doc(compositeId);

        // Check if job exists
        const existingJob = await jobRef.get();
        if (!isEdit) {
            const checkRes = await checkJobOrderExists(adminDb, ordinePF, annoCompetenza);
            if (checkRes.exists) {
                return { success: false, message: `Esiste già una commessa con questo Ordine PF (${ordinePF}) per l'anno ${annoCompetenza}.` };
            }
        }

        // Data Freeze Security
        if (existingJob.exists && isEdit) {
            const jobData = existingJob.data() as JobOrder;
            if (jobData.status !== 'IN_PIANIFICAZIONE') {
                return { success: false, message: "Data Freeze: Impossibile modificare una commessa già in produzione." };
            }
        }

        // 1. Prepare Article and Phases
        const articleRef = adminDb.collection("articles").doc(articleCode.toUpperCase().trim());
        const [articleSnap, globalSettingsSnap, deptsSnap] = await Promise.all([
            articleRef.get(),
            adminDb.collection("settings").doc("global").get(),
            adminDb.collection("departments").get(),
        ]);
        const article = articleSnap.exists ? articleSnap.data() as Article : null;
        const globalSettings = globalSettingsSnap.exists ? globalSettingsSnap.data() : null;
        const departmentsList = deptsSnap.docs.map(d => ({ ...(d.data() as Department), id: d.id }));
        const resolvedSmartDept = resolveDepartmentForNewJob({
            explicitDepartment: department,
            article,
            departments: departmentsList,
            fallback: "CP",
        });

        // Create phases and distribute times + readiness SSoT
        let phases = await createPhasesFromCycle(workCycleId, {
            article,
            departmentCode: resolvedSmartDept,
            departments: departmentsList,
            phaseTypes: (globalSettings as Partial<GlobalSettings> | null)?.phaseTypes as PhaseTypeConfig[] | undefined,
            distributeExpectedMinutes: expectedMinutes && expectedMinutes > 0 ? expectedMinutes : 0,
            qta,
        });

        // Generate phaseTimes map for the Article
        const phaseTimes: Record<string, any> = {};
        phases.forEach(p => {
            phaseTimes[p.id] = {
                expectedMinutesPerPiece: p.expectedMinutesPerPiece || 0,
                detectedMinutesPerPiece: 0,
                enabled: true
            };
        });

        const effectiveBomForJob: BillOfMaterialsItem[] =
            billOfMaterials && billOfMaterials.length > 0
                ? billOfMaterials
                : (article?.billOfMaterials || []);

        if (!articleSnap.exists) {
            const newArticleData: Partial<Article> = {
                id: articleCode.toUpperCase().trim(),
                code: articleCode.toUpperCase().trim(),
                workCycleId: workCycleId,
                billOfMaterials: effectiveBomForJob,
                expectedMinutesDefault: expectedMinutes,
                phaseTimes: phaseTimes,
            };
            await articleRef.set(newArticleData);
        } else {
            // FASE 105-BIS: Non sovrascrivere MAI billOfMaterials di un articolo esistente da Commessa Rapida
            // a meno che non sia richiesto esplicitamente con una distinta non vuota
            const existingArticleUpdate: Record<string, any> = {
                id: articleCode.toUpperCase().trim(),
                code: articleCode.toUpperCase().trim(),
                workCycleId: workCycleId,
                expectedMinutesDefault: expectedMinutes,
                phaseTimes: phaseTimes,
            };
            if (overwriteExistingArticleBom === true && Array.isArray(billOfMaterials) && billOfMaterials.length > 0) {
                existingArticleUpdate.billOfMaterials = billOfMaterials;
            }
            await articleRef.update(existingArticleUpdate);
        }

        const compCodes = effectiveBomForJob.map(item => item.component.toUpperCase().trim());
        const rawMaterials = compCodes.length > 0 ? await fetchInChunks<RawMaterial>(
            adminDb.collection("rawMaterials"),
            "code",
            compCodes
        ) : [];

        // Map BillOfMaterialsItem to JobBillOfMaterialsItem for the JobOrder snapshot
        const jobBOM: JobBillOfMaterialsItem[] = buildJobBOMItemsFromArticle({
            jobQta: qta,
            articleBOM: effectiveBomForJob,
            rawMaterials,
            globalSettings: globalSettings as Partial<GlobalSettings> | null,
        });

        let isoWeek: number | null = null;
        let weekYear: number | null = null;
        let targetWeek: string | null = null;
        if (finalDeliveryDate) {
            const d = parseRobustDate(finalDeliveryDate) || new Date(finalDeliveryDate);
            if (d && !isNaN(d.getTime())) {
                isoWeek = getISOWeek(d);
                weekYear = getISOWeekYear(d);
                targetWeek = `${weekYear}-W${String(isoWeek).padStart(2, '0')}`;
            }
        }

        const newJob: any = {
            id: compositeId,
            status: 'IN_PIANIFICAZIONE',
            ordinePF: ordinePF,
            annoCompetenza: annoCompetenza,
            numeroODL: "",
            cliente: cliente,
            qta: qta,
            details: articleCode.toUpperCase().trim(),
            department: resolvedSmartDept,
            postazioneLavoro: "Da Assegnare",
            phases: phases,
            billOfMaterials: jobBOM,
            dataConsegnaFinale: finalDeliveryDate,
            dataFinePreparazione: normalizeDateStr(dataFinePreparazione) || '',
            workCycleId: workCycleId,
            isSmartJob: true,
            smartCodeParams: fieldValues || {},
            expectedMinutesDefault: expectedMinutes || 0,
            isoWeek,
            weekYear,
            targetWeek,
            createdAt: admin.firestore.Timestamp.now(),
            updatedAt: admin.firestore.Timestamp.now()
        };

        const finalJobData = sanitizeForFirestorePreservingTimestamps({
            ...newJob,
            phases: normalizePhasesForFirestore(newJob.phases),
        });
        await jobRef.set(finalJobData);
        console.log(`[SAVE_SMART] Saved Job ${ordinePF}. Phase[0] expectedMins/pc: ${finalJobData.phases?.[0]?.expectedMinutesPerPiece}`);

        await bumpMrpSyncVersion('jobsBom', 'data-management:saveSmartJobOrder');
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/resource-planning');
        revalidatePath('/admin/programmazione');

        return { success: true, message: 'Commessa Rapida creata con successo.', job: serializeForClient(finalJobData) };
    } catch (error) {
        console.error("Error saving smart job order:", error);
        return { success: false, message: "Errore durante il salvataggio: " + (error instanceof Error ? error.message : "Errore sconosciuto") };
    }
}

/**
 * RETROACTIVITY TOOL: Recalculates missing estimates for planned jobs
 */
export async function forceRecalculateEstimates() {
    try {
        await ensureAdmin();
        const jobsSnap = await adminDb.collection("jobOrders")
            .where("status", "in", ["Pianificata", "pianificata", "planned", "IN_ATTESA", "In Pianificazione", "IN_PIANIFICAZIONE", "PIANIFICATE", "PIANIFICATA", "PLANNED", "PIANIFICATO"])
            .get();

        if (jobsSnap.empty) return { success: true, message: "Nessuna commessa pianificata da processare." };

        const jobs = jobsSnap.docs.map(doc => ({ ...doc.data(), id: doc.id } as JobOrder));
        const [articlesSnap, cyclesSnap] = await Promise.all([
            adminDb.collection("articles").get(),
            adminDb.collection("workCycles").get()
        ]);

        const articlesMap = new Map(articlesSnap.docs.map(d => [d.id.toUpperCase(), d.data() as Article]));
        const cyclesMap = new Map(cyclesSnap.docs.map(d => [d.id, d.data() as WorkCycle]));

        const batch = adminDb.batch();
        let updatedCount = 0;

        for (const job of jobs) {
            const expectedMins = job.expectedMinutesDefault || 0;
            if (expectedMins <= 0) continue;

            // Check if phases have 0 time
            const needsCalculation = (job.phases || []).every(p => !p.expectedMinutesPerPiece || p.expectedMinutesPerPiece === 0);

            if (needsCalculation && job.phases && job.phases.length > 0) {
                const article = articlesMap.get(job.details.toUpperCase());
                const historicalAverages = article?.historicalTimes?.averagePhaseTimes || [];

                // If the job has a cycle, ensure weights are up to date
                if (job.workCycleId && cyclesMap.has(job.workCycleId)) {
                    const cycle = cyclesMap.get(job.workCycleId)!;
                    job.phases = job.phases.map((p, idx) => ({
                        ...p,
                        theoreticalWeight: cycle.phaseWeights?.[idx] || 1
                    }));
                }

                // MATH FIX: Pass job.qta to ensure minutes-per-piece division
                const updatedPhases = distributeTheoreticalTimes(expectedMins, job.phases, historicalAverages, job.qta);
                console.log(`[MIGRATE] Job ${job.ordinePF} recalculated. Phases[0] time: ${updatedPhases[0]?.expectedMinutesPerPiece}`);

                batch.update(adminDb.collection("jobOrders").doc(job.id), {
                    phases: updatedPhases,
                    updatedAt: admin.firestore.Timestamp.now()
                });
                updatedCount++;
            }
        }

        if (updatedCount > 0) {
            await batch.commit();
            revalidatePath('/admin/data-management');
            revalidatePath('/admin/resource-planning');
        }

        return { success: true, message: `Ricalcolo completato: ${updatedCount} commesse aggiornate.` };
    } catch (error) {
        console.error("Error in forceRecalculateEstimates:", error);
        return { success: false, message: "Errore durante il ricalcolo." };
    }
}

/**
 * Automatically detects and heals any jobOrders whose Document ID does not match
 * the sanitized version of their internal field "ordinePF".
 * It migrates the old document to the new one (if not already existing) and deletes the old one.
 */
export async function healGhostJobOrders(): Promise<{ success: boolean; message: string; healedCount: number }> {
    try {
        await ensureAdmin();
        const jobsSnap = await adminDb.collection("jobOrders").get();
        let healedCount = 0;
        const batch = adminDb.batch();
        let ops = 0;

        for (const doc of jobsSnap.docs) {
            const job = doc.data() as JobOrder;
            if (!job.ordinePF) continue;

            const correctId = sanitizeDocumentId(job.ordinePF);
            const currentId = doc.id;

            if (currentId !== correctId) {
                console.log(`[HEAL_GHOST] Mismatch detected: Document ID "${currentId}", internal ordinePF "${job.ordinePF}" (correct ID: "${correctId}")`);

                // Read correct document to check if it already exists
                const correctDocRef = adminDb.collection("jobOrders").doc(correctId);
                const correctDocSnap = await correctDocRef.get();

                if (!correctDocSnap.exists) {
                    // Migrate data to the correct document ID
                    const migratedJob = {
                        ...job,
                        id: correctId
                    };
                    batch.set(
                        correctDocRef,
                        sanitizeForFirestorePreservingTimestamps({
                            ...migratedJob,
                            ...(Array.isArray(migratedJob.phases) ? { phases: normalizePhasesForFirestore(migratedJob.phases) } : {}),
                        })
                    );
                    ops++;
                }

                // Delete the old mismatched ghost document
                batch.delete(doc.ref);
                ops++;
                healedCount++;

                // Cascade updates to other collections referencing the old ID or old ordinePF
                // 1. workGroups
                const workGroupsSnap = await adminDb.collection("workGroups")
                    .where("jobOrderIds", "array-contains", currentId)
                    .get();
                workGroupsSnap.forEach(wgDoc => {
                    const groupData = wgDoc.data();
                    const jobOrderIds = (groupData.jobOrderIds || []).map((id: string) => id === currentId ? correctId : id);
                    const jobOrderPFs = (groupData.jobOrderPFs || []).map((pf: string) => pf === currentId || pf === job.ordinePF ? job.ordinePF : pf);
                    batch.update(wgDoc.ref, { jobOrderIds, jobOrderPFs });
                    ops++;
                });

                // 2. materialWithdrawals
                const withdrawalsSnap1 = await adminDb.collection("materialWithdrawals")
                    .where("jobIds", "array-contains", currentId)
                    .get();
                withdrawalsSnap1.forEach(wDoc => {
                    const wData = wDoc.data();
                    const jobIds = (wData.jobIds || []).map((id: string) => id === currentId ? correctId : id);
                    const jobOrderPFs = (wData.jobOrderPFs || []).map((pf: string) => pf === currentId || pf === job.ordinePF ? job.ordinePF : pf);
                    batch.update(wDoc.ref, { jobIds, jobOrderPFs });
                    ops++;
                });

                // 4. operators
                const operatorsSnap = await adminDb.collection("operators")
                    .where("activeJobId", "==", currentId)
                    .get();
                operatorsSnap.forEach(oDoc => {
                    batch.update(oDoc.ref, { activeJobId: correctId });
                    ops++;
                });

                // 5. packingLists
                const packingListsSnap = await adminDb.collection("packingLists").get();
                packingListsSnap.forEach(plDoc => {
                    const plData = plDoc.data();
                    let modified = false;
                    const items = (plData.items || []).map((item: any) => {
                        let itemMod = false;
                        let newJobIdVal = item.jobId;
                        let newOrderPFVal = item.orderPF;
                        if (item.jobId === currentId) {
                            newJobIdVal = correctId;
                            itemMod = true;
                        }
                        if (item.orderPF === currentId || item.orderPF === job.ordinePF) {
                            newOrderPFVal = job.ordinePF;
                            itemMod = true;
                        }
                        if (itemMod) {
                            modified = true;
                            return { ...item, jobId: newJobIdVal, orderPF: newOrderPFVal };
                        }
                        return item;
                    });
                    if (modified) {
                        batch.update(plDoc.ref, { items });
                        ops++;
                    }
                });

                // Commit batch if it's getting close to the Firestore limit (500 operations)
                if (ops >= 400) {
                    await batch.commit();
                    ops = 0;
                }
            }
        }

        if (ops > 0) {
            await batch.commit();
        }

        revalidatePath('/admin/data-management');
        revalidatePath('/admin/programmazione');

        return { success: true, message: `Sanificazione completata: ${healedCount} commesse orfane corrette.`, healedCount };
    } catch (error) {
        console.error("Errore durante healGhostJobOrders:", error);
        return { success: false, message: "Errore durante la riparazione: " + (error instanceof Error ? error.message : "Errore sconosciuto"), healedCount: 0 };
    }
}

/**
 * Scans all job orders in Firestore, dynamically checks if any of their string fields contain
 * hyphens instead of slashes in the "-PF" pattern or miss dots (e.g. converting 268-PF1-2/268/PF1-2 to 268/PF.1-2),
 * restores the original slash and dot format, and cascades the correction across all related collections.
 */
export async function healJobOrdersSanitization(): Promise<{ success: boolean; message: string; healedCount: number }> {
    const isMatchingJobId = (restoredVal: string, currentId: string): boolean => {
        const cleanRestored = restoredVal.toLowerCase().replace(/[\/\-\.]/g, '');
        const cleanId = currentId.toLowerCase().replace(/[\/\-\.]/g, '');
        return cleanRestored === cleanId;
    };

    try {
        await ensureAdmin();
        const jobsSnap = await adminDb.collection("jobOrders").get();
        let healedCount = 0;
        let batch = adminDb.batch();
        let ops = 0;

        for (const doc of jobsSnap.docs) {
            const rawData = doc.data();
            const currentId = doc.id;

            let needsHeal = false;
            const updatePayload: Record<string, any> = {};

            // Dynamically scan all string fields of the document for the "-PF" or "/PF" patterns
            for (const key of Object.keys(rawData)) {
                const val = rawData[key];
                if (typeof val === 'string' && (val.includes('-PF') || val.includes('/PF'))) {
                    let restoredVal = val.replace(/-PF/g, "/PF");
                    restoredVal = restoredVal.replace(/\/PF(\d)/g, "/PF.$1");

                    if (restoredVal !== val) {
                        // Apply self-validation only to the primary ordinePF field
                        if (key === 'ordinePF') {
                            if (isMatchingJobId(restoredVal, currentId)) {
                                updatePayload[key] = restoredVal;
                                needsHeal = true;
                            }
                        } else {
                            updatePayload[key] = restoredVal;
                            needsHeal = true;
                        }
                    }
                }
            }

            if (needsHeal) {
                const oldOrdinePF = rawData.ordinePF || currentId;
                let restoredOrdinePF = updatePayload.ordinePF;
                if (!restoredOrdinePF) {
                    restoredOrdinePF = oldOrdinePF.replace(/-PF/g, "/PF");
                    restoredOrdinePF = restoredOrdinePF.replace(/\/PF(\d)/g, "/PF.$1");
                }

                console.log(`[HEAL_SANITIZATION] Healing job ${currentId}:`, updatePayload);

                updatePayload.updatedAt = admin.firestore.Timestamp.now();
                batch.update(doc.ref, updatePayload);
                ops++;
                healedCount++;

                // Build a set of all possible search patterns for reference queries
                const queryKeys = new Set([
                    oldOrdinePF,
                    currentId,
                    oldOrdinePF.replace(/\//g, '-'),
                    oldOrdinePF.replace(/-/g, '/'),
                    oldOrdinePF.replace('/PF.', '/PF'),
                    oldOrdinePF.replace('/PF', '/PF.')
                ]);

                for (const oldVal of queryKeys) {
                    if (!oldVal) continue;

                    // 1. workGroups (jobOrderPFs array field)
                    const workGroupsSnap = await adminDb.collection("workGroups")
                        .where("jobOrderPFs", "array-contains", oldVal)
                        .get();
                    workGroupsSnap.forEach(wgDoc => {
                        const groupData = wgDoc.data();
                        let modified = false;
                        const jobOrderPFs = (groupData.jobOrderPFs || []).map((pf: string) => {
                            if (isMatchingJobId(pf, currentId)) {
                                modified = true;
                                return restoredOrdinePF;
                            }
                            return pf;
                        });
                        if (modified) {
                            batch.update(wgDoc.ref, { jobOrderPFs });
                            ops++;
                        }
                    });

                    // 2. materialWithdrawals (jobOrderPFs array field)
                    const withdrawalsSnap = await adminDb.collection("materialWithdrawals")
                        .where("jobOrderPFs", "array-contains", oldVal)
                        .get();
                    withdrawalsSnap.forEach(wDoc => {
                        const wData = wDoc.data();
                        let modified = false;
                        const jobOrderPFs = (wData.jobOrderPFs || []).map((pf: string) => {
                            if (isMatchingJobId(pf, currentId)) {
                                modified = true;
                                return restoredOrdinePF;
                            }
                            return pf;
                        });
                        if (modified) {
                            batch.update(wDoc.ref, { jobOrderPFs });
                            ops++;
                        }
                    });
                }

                // 4. packingLists (sub-items orderPF field)
                const packingListsSnap = await adminDb.collection("packingLists").get();
                packingListsSnap.forEach(plDoc => {
                    const plData = plDoc.data();
                    let modified = false;
                    const items = (plData.items || []).map((item: any) => {
                        let itemMod = false;
                        let newOrderPF = item.orderPF;
                        if (isMatchingJobId(item.orderPF, currentId)) {
                            newOrderPF = restoredOrdinePF;
                            itemMod = true;
                        }
                        if (itemMod) {
                            modified = true;
                            return { ...item, orderPF: newOrderPF };
                        }
                        return item;
                    });
                    if (modified) {
                        batch.update(plDoc.ref, { items });
                        ops++;
                    }
                });

                // Commit batch if it's getting close to the Firestore limit (500 operations)
                if (ops >= 400) {
                    await batch.commit();
                    batch = adminDb.batch();
                    ops = 0;
                }
            }
        }

        if (ops > 0) {
            await batch.commit();
        }

        revalidatePath('/admin/data-management');
        revalidatePath('/admin/programmazione');
        revalidatePath('/admin/resource-planning');

        return {
            success: true,
            message: `Sanificazione completata con successo: ${healedCount} commesse ripristinate con slashes '/' e punti '.' originari.`,
            healedCount
        };
    } catch (error) {
        console.error("Errore durante healJobOrdersSanitization:", error);
        return {
            success: false,
            message: "Errore durante il ripristino: " + (error instanceof Error ? error.message : "Errore sconosciuto"),
            healedCount: 0
        };
    }
}

export async function saveSmartPastedJobOrders(data: {
    cliente: string;
    ordinePF: string;
    details: string; // Article code
    qta: number;
    dataConsegnaFinale: string;
    dataFinePreparazione: string;
    department: string;
}[]) {
    try {
        await ensureAdmin();
        const [articlesSnap, cyclesSnap, templatesSnap, deptsSnap, globalSettingsSnap, rawMaterialsSnap] = await Promise.all([
            adminDb.collection("articles").get(),
            adminDb.collection("workCycles").get(),
            adminDb.collection("workPhaseTemplates").get(),
            adminDb.collection("departments").get(),
            adminDb.collection("settings").doc("global").get(),
            adminDb.collection("rawMaterials").get()
        ]);

        const globalSettings = globalSettingsSnap.exists ? globalSettingsSnap.data() : null;
        const rawMaterialsList = rawMaterialsSnap.docs.map(doc => doc.data() as RawMaterial);
        const departmentsList = deptsSnap.docs.map(d => ({ ...(d.data() as Department), id: d.id }));
        const cyclesByIdMap = new Map(cyclesSnap.docs.map(d => [d.id, { ...(d.data() as WorkCycle), id: d.id }]));
        const templatesList = templatesSnap.docs.map(d => ({ ...(d.data() as WorkPhaseTemplate), id: d.id }));

        const articlesMap = new Map(articlesSnap.docs
            .map(d => {
                const code = String(d.data()?.code || d.id).toUpperCase().trim();
                return [code, { ...d.data(), id: d.id, code: d.data()?.code || d.id } as Article];
            })
        );

        const templatesMap = new Map(templatesSnap.docs.map(d => [d.id, d.data() as WorkPhaseTemplate]));

        const newJobs: JobOrder[] = [];

        // 1. Controllo duplicati interni nel set incollato (per ordinePF + anno)
        const seenKeys = new Set<string>();
        for (const row of data) {
            const anno = extractAnnoCompetenza(row.dataConsegnaFinale);
            const key = `${row.ordinePF.trim().toUpperCase()}__${anno}`;
            if (seenKeys.has(key)) {
                return { success: false, message: `Ordine PF duplicato nell'elenco incollato per l'anno ${anno}: "${row.ordinePF}".` };
            }
            seenKeys.add(key);
        }

        // 2. Controllo duplicati su Firestore con query composita ordinePF + annoCompetenza
        for (const row of data) {
            const anno = extractAnnoCompetenza(row.dataConsegnaFinale);
            const checkRes = await checkJobOrderExists(adminDb, row.ordinePF, anno);
            if (checkRes.exists) {
                return { success: false, message: `La commessa ${row.ordinePF} esiste già per l'anno ${anno}.` };
            }
        }

        for (const row of data) {
            const annoCompetenza = extractAnnoCompetenza(row.dataConsegnaFinale);
            const compositeId = generateJobDocumentId(row.ordinePF, annoCompetenza);

            const articleCode = row.details.toUpperCase().trim();
            const articleData = articlesMap.get(articleCode);
            if (!articleData) {
                return { success: false, message: `L'articolo ${articleCode} non esiste in anagrafica.` };
            }

            const workCycleId = articleData.workCycleId || '';
            const resolvedSmartPasteDept = resolveDepartmentForNewJob({
                explicitDepartment: row.department,
                article: articleData,
                departments: departmentsList,
                fallback: 'CP',
            });
            const expectedMins = articleData.expectedMinutesDefault;
            let phases = (workCycleId || (articleData.phaseTimes && Object.keys(articleData.phaseTimes).length > 0))
                ? await createPhasesFromCycle(workCycleId, {
                    templatesMap,
                    templatesList,
                    cyclesMap: cyclesByIdMap,
                    article: articleData,
                    departmentCode: resolvedSmartPasteDept,
                    departments: departmentsList,
                    phaseTypes: (globalSettings as Partial<GlobalSettings> | null)?.phaseTypes as PhaseTypeConfig[] | undefined,
                    distributeExpectedMinutes: expectedMins && expectedMins > 0 ? expectedMins : 0,
                    qta: row.qta,
                })
                : [];

            const jobBOM: JobBillOfMaterialsItem[] = buildJobBOMItemsFromArticle({
                jobQta: row.qta,
                articleBOM: articleData.billOfMaterials || [],
                rawMaterials: rawMaterialsList,
                globalSettings: globalSettings as Partial<GlobalSettings> | null,
            });

            let isoWeek: number | null = null;
            let weekYear: number | null = null;
            let targetWeek: string | null = null;
            if (row.dataConsegnaFinale) {
                const d = parseRobustDate(row.dataConsegnaFinale) || new Date(row.dataConsegnaFinale);
                if (d && !isNaN(d.getTime())) {
                    isoWeek = getISOWeek(d);
                    weekYear = getISOWeekYear(d);
                    targetWeek = `${weekYear}-W${String(isoWeek).padStart(2, '0')}`;
                }
            }

            newJobs.push({
                id: compositeId,
                status: 'IN_PIANIFICAZIONE',
                postazioneLavoro: 'Da Assegnare',
                cliente: row.cliente ? row.cliente.trim() : 'N/D',
                ordinePF: row.ordinePF,
                annoCompetenza: annoCompetenza,
                numeroODL: null,
                numeroODLInterno: null,
                details: articleCode,
                qta: row.qta,
                billOfMaterials: jobBOM,
                phases: phases,
                dataConsegnaFinale: row.dataConsegnaFinale,
                dataFinePreparazione: row.dataFinePreparazione,
                department: resolvedSmartPasteDept,
                workCycleId: workCycleId,
                expectedMinutesDefault: articleData.expectedMinutesDefault || 0,
                isoWeek,
                weekYear,
                targetWeek,
                createdAt: admin.firestore.Timestamp.now(),
                updatedAt: admin.firestore.Timestamp.now()
            });
        }

        const batch = adminDb.batch();
        newJobs.forEach(j =>
            batch.set(
                adminDb.collection("jobOrders").doc(j.id),
                sanitizeForFirestorePreservingTimestamps({
                    ...j,
                    phases: normalizePhasesForFirestore(j.phases),
                })
            )
        );
        await batch.commit();

        await bumpMrpSyncVersion('jobsBom', 'data-management:saveSmartPastedJobOrders');
        revalidatePath('/admin/data-management');
        revalidatePath('/admin/resource-planning');
        revalidatePath('/admin/programmazione');
        return { success: true, message: `${newJobs.length} commesse create con successo.`, jobs: JSON.parse(JSON.stringify(newJobs)) };
    } catch (error) {
        console.error("Error in saveSmartPastedJobOrders:", error);
        return { success: false, message: error instanceof Error ? error.message : "Errore interno durante il salvataggio." };
    }
}

export async function getOptimizedODLData(jobId: string) {
    const decodedId = decodeURIComponent(jobId);
    const jobSnap = await adminDb.collection("jobOrders").doc(decodedId).get();

    if (!jobSnap.exists) {
        return null;
    }

    const job = convertTimestampsToDates(jobSnap.data()) as JobOrder;
    job.id = jobSnap.id;

    const extList = Array.from(
        new Set((job.externalizedMaterials || []).map(m => (m || '').toUpperCase().trim()).filter(Boolean))
    );
    const contoLavoroMap: Record<string, string[]> = {
        [job.id]: extList,
        ...(job.ordinePF ? { [job.ordinePF]: extList } : {}),
    };

    const materialCodes = new Set<string>();
    if (job.billOfMaterials) {
        job.billOfMaterials.forEach(item => {
            if (item.component) materialCodes.add(item.component.toUpperCase().trim());
        });
    }

    const uniqueMaterials = Array.from(materialCodes);
    const CHUNK_SIZE = 30;
    const matChunks: string[][] = [];
    for (let i = 0; i < uniqueMaterials.length; i += CHUNK_SIZE) {
        matChunks.push(uniqueMaterials.slice(i, i + CHUNK_SIZE));
    }

    const artCode = (job.details || '').trim().toUpperCase();

    // Parallelizza il fetch dell'Articolo e delle Materie Prime
    const [articleByIdSnap, articleByCodeSnap, matSnapsById, matSnapsByCode] = await Promise.all([
        artCode
            ? adminDb.collection("articles")
                .where(admin.firestore.FieldPath.documentId(), "==", artCode)
                .select("code", "phaseTimes", "billOfMaterials", "technicalNotes", "technicalDrawingUrl")
                .limit(1)
                .get()
            : Promise.resolve(null),
        artCode
            ? adminDb.collection("articles")
                .where("code", "==", artCode)
                .select("code", "phaseTimes", "billOfMaterials", "technicalNotes", "technicalDrawingUrl")
                .limit(1)
                .get()
            : Promise.resolve(null),
        Promise.all(
            matChunks.map(chunk =>
                adminDb.collection("rawMaterials")
                    .where(admin.firestore.FieldPath.documentId(), 'in', chunk)
                    .select('code', 'type', 'unitOfMeasure', 'conversionFactor', 'rapportoKgMt')
                    .get()
            )
        ),
        Promise.all(
            matChunks.map(chunk =>
                adminDb.collection("rawMaterials")
                    .where('code', 'in', chunk)
                    .select('code', 'type', 'unitOfMeasure', 'conversionFactor', 'rapportoKgMt')
                    .get()
            )
        )
    ]);

    let article: Partial<Article> | null = null;
    if (articleByIdSnap && !articleByIdSnap.empty) {
        article = articleByIdSnap.docs[0].data() as Partial<Article>;
    } else if (articleByCodeSnap && !articleByCodeSnap.empty) {
        article = articleByCodeSnap.docs[0].data() as Partial<Article>;
    }

    const materialsByCode: Record<string, RawMaterial> = {};
    const registerMat = (doc: FirebaseFirestore.QueryDocumentSnapshot) => {
        const raw = doc.data();
        const mat = { id: doc.id, ...raw, code: (raw.code || doc.id || '').trim() } as RawMaterial;
        const normCode = mat.code.toUpperCase().trim();
        if (normCode) materialsByCode[normCode] = mat;
    };

    matSnapsById.forEach(snap => snap.forEach(registerMat));
    matSnapsByCode.forEach(snap => snap.forEach(registerMat));

    const materials = Object.values(materialsByCode);

    return { job, article, materials, contoLavoroMap, materialsByCode };
}
