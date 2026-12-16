"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { collection, getDocs, doc, getDoc } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/components/auth/AuthProvider';
import type {
    Operator,
    Article,
    Department,
    RawMaterial,
    WorkingHoursConfig,
    ProductionSettings,
} from '@/types';
import { GlobalSettings, DEFAULT_GLOBAL_SETTINGS } from '@/lib/settings-types';
import { withNetworkRetry, DEFAULT_NETWORK_RETRY_CONFIG } from '@/lib/network-resilience';

interface MasterDataContextType {
    operators: Operator[];
    articles: Article[];
    articlesMap: Map<string, Article>;
    departments: Department[];
    rawMaterials: RawMaterial[];
    rawMaterialsMap: Map<string, RawMaterial>;
    settings: ProductionSettings | null;
    globalSettings: GlobalSettings | null;
    workingHours: WorkingHoursConfig | null;
    standardTheoreticalHours: number;
    isLoading: boolean;
    refreshMasterData: () => Promise<void>;
    ensureOperatorsLoaded: (force?: boolean) => Promise<Operator[]>;
    ensureRawMaterialsLoaded: (force?: boolean) => Promise<RawMaterial[]>;
    ensureArticlesLoaded: (force?: boolean) => Promise<Article[]>;
}

const MasterDataContext = createContext<MasterDataContextType | undefined>(undefined);

const DEFAULT_PROD_SETTINGS: ProductionSettings = {
    capacityBufferPercent: 85,
    autoUpdateGanttIntervalHours: 1,
    prioritizeActualTime: true,
};

const DEFAULT_WORKING_HOURS: WorkingHoursConfig = {
    workingDays: [1, 2, 3, 4, 5],
    shifts: [],
    efficiencyPercentage: 95,
};

export function MasterDataProvider({ children }: { children: React.ReactNode }) {
    const { user, loading: authLoading } = useAuth();
    const userUid = user?.uid ?? null;

    const [operators, setOperators] = useState<Operator[]>([]);
    const [articles, setArticles] = useState<Article[]>([]);
    const [articlesMap, setArticlesMap] = useState<Map<string, Article>>(new Map());
    const [departments, setDepartments] = useState<Department[]>([]);
    const [rawMaterials, setRawMaterials] = useState<RawMaterial[]>([]);
    const [rawMaterialsMap, setRawMaterialsMap] = useState<Map<string, RawMaterial>>(new Map());
    const [settings, setSettings] = useState<ProductionSettings | null>(null);
    const [globalSettings, setGlobalSettings] = useState<GlobalSettings | null>(null);
    const [workingHours, setWorkingHours] = useState<WorkingHoursConfig | null>(null);
    const [isLoading, setIsLoading] = useState(false);

    const activeUidRef = useRef<string | null>(userUid);
    activeUidRef.current = userUid;

    const operatorsRef = useRef<Operator[]>(operators);
    operatorsRef.current = operators;
    const rawMaterialsRef = useRef<RawMaterial[]>(rawMaterials);
    rawMaterialsRef.current = rawMaterials;
    const articlesRef = useRef<Article[]>(articles);
    articlesRef.current = articles;

    const loadedFlagsRef = useRef({
        operators: false,
        rawMaterials: false,
        articles: false,
    });

    const inFlightRef = useRef<{
        operators: Promise<Operator[]> | null;
        rawMaterials: Promise<RawMaterial[]> | null;
        articles: Promise<Article[]> | null;
    }>({
        operators: null,
        rawMaterials: null,
        articles: null,
    });

    const resetMasterDataState = useCallback(() => {
        loadedFlagsRef.current = { operators: false, rawMaterials: false, articles: false };
        inFlightRef.current = { operators: null, rawMaterials: null, articles: null };
        setOperators([]);
        setArticles([]);
        setArticlesMap(new Map());
        setDepartments([]);
        setRawMaterials([]);
        setRawMaterialsMap(new Map());
        setSettings(null);
        setGlobalSettings(null);
        setWorkingHours(null);
        setIsLoading(false);
    }, []);

    // Carica SOLO le configurazioni leggere e i reparti essenziali post-login (zero full-scan pre-login o di collezioni pesanti)
    const loadCoreMasterData = useCallback(async (expectedUid: string | null) => {
        if (!expectedUid) {
            resetMasterDataState();
            return;
        }

        setIsLoading(true);
        try {
            const [
                deptsSnap,
                prodSettingsSnap,
                hoursConfigSnap,
                globalSettingsSnap,
            ] = await withNetworkRetry(
                () => Promise.all([
                    getDocs(collection(db, "departments")),
                    getDoc(doc(db, "system", "productionSettings")),
                    getDoc(doc(db, "configuration", "workingHours")),
                    getDoc(doc(db, "settings", "global")),
                ]),
                DEFAULT_NETWORK_RETRY_CONFIG
            );

            if (activeUidRef.current !== expectedUid) return;

            const depts = deptsSnap.docs.map(d => ({ ...d.data(), id: d.id } as Department));
            const prodSettings = prodSettingsSnap.exists()
                ? prodSettingsSnap.data() as ProductionSettings
                : DEFAULT_PROD_SETTINGS;
            const hoursConfig = hoursConfigSnap.exists()
                ? hoursConfigSnap.data() as WorkingHoursConfig
                : DEFAULT_WORKING_HOURS;
            const gSettings = globalSettingsSnap.exists()
                ? { ...DEFAULT_GLOBAL_SETTINGS, ...globalSettingsSnap.data() } as GlobalSettings
                : DEFAULT_GLOBAL_SETTINGS;

            setDepartments(depts);
            setSettings(prodSettings);
            setGlobalSettings(gSettings);
            setWorkingHours(hoursConfig);
        } catch (error) {
            console.error("MasterDataProvider: Errore durante il caricamento delle configurazioni core:", error);
        } finally {
            if (activeUidRef.current === expectedUid) {
                setIsLoading(false);
            }
        }
    }, [resetMasterDataState]);

    const ensureOperatorsLoaded = useCallback(async (force: boolean = false): Promise<Operator[]> => {
        const expectedUid = activeUidRef.current;
        if (!expectedUid) return [];
        if (!force && loadedFlagsRef.current.operators) {
            return operatorsRef.current;
        }
        if (!force && inFlightRef.current.operators) {
            return inFlightRef.current.operators;
        }

        const task = (async () => {
            try {
                const opsSnap = await withNetworkRetry(
                    () => getDocs(collection(db, "operators")),
                    DEFAULT_NETWORK_RETRY_CONFIG
                );
                if (activeUidRef.current !== expectedUid) return [];
                const ops = opsSnap.docs.map(d => ({ ...d.data(), id: d.id } as Operator));
                setOperators(ops);
                loadedFlagsRef.current.operators = true;
                return ops;
            } catch (error) {
                console.error("MasterDataProvider: Errore caricamento lazy operators:", error);
                return operatorsRef.current;
            } finally {
                inFlightRef.current.operators = null;
            }
        })();

        inFlightRef.current.operators = task;
        return task;
    }, []);

    const ensureRawMaterialsLoaded = useCallback(async (force: boolean = false): Promise<RawMaterial[]> => {
        const expectedUid = activeUidRef.current;
        if (!expectedUid) return [];
        if (!force && loadedFlagsRef.current.rawMaterials) {
            return rawMaterialsRef.current;
        }
        if (!force && inFlightRef.current.rawMaterials) {
            return inFlightRef.current.rawMaterials;
        }

        const task = (async () => {
            try {
                const matsSnap = await withNetworkRetry(
                    () => getDocs(collection(db, "rawMaterials")),
                    DEFAULT_NETWORK_RETRY_CONFIG
                );
                if (activeUidRef.current !== expectedUid) return [];
                const mats = matsSnap.docs.map(d => ({ ...d.data(), id: d.id } as RawMaterial));
                const matMap = new Map<string, RawMaterial>();
                mats.forEach((m: RawMaterial) => {
                    if (m.code) matMap.set(m.code.toUpperCase(), m);
                });
                setRawMaterials(mats);
                setRawMaterialsMap(matMap);
                loadedFlagsRef.current.rawMaterials = true;
                return mats;
            } catch (error) {
                console.error("MasterDataProvider: Errore caricamento lazy rawMaterials:", error);
                return rawMaterialsRef.current;
            } finally {
                inFlightRef.current.rawMaterials = null;
            }
        })();

        inFlightRef.current.rawMaterials = task;
        return task;
    }, []);

    const ensureArticlesLoaded = useCallback(async (force: boolean = false): Promise<Article[]> => {
        const expectedUid = activeUidRef.current;
        if (!expectedUid) return [];
        if (!force && loadedFlagsRef.current.articles) {
            return articlesRef.current;
        }
        if (!force && inFlightRef.current.articles) {
            return inFlightRef.current.articles;
        }

        const task = (async () => {
            try {
                const artsSnap = await withNetworkRetry(
                    () => getDocs(collection(db, "articles")),
                    DEFAULT_NETWORK_RETRY_CONFIG
                );
                if (activeUidRef.current !== expectedUid) return [];
                const arts = artsSnap.docs.map(d => ({ ...d.data(), id: d.id } as Article));
                const artMap = new Map<string, Article>();
                arts.forEach((a: Article) => {
                    if (a.code) artMap.set(a.code.toUpperCase(), a);
                });
                setArticles(arts);
                setArticlesMap(artMap);
                loadedFlagsRef.current.articles = true;
                return arts;
            } catch (error) {
                console.error("MasterDataProvider: Errore caricamento lazy articles:", error);
                return articlesRef.current;
            } finally {
                inFlightRef.current.articles = null;
            }
        })();

        inFlightRef.current.articles = task;
        return task;
    }, []);

    const refreshMasterData = useCallback(async () => {
        const expectedUid = activeUidRef.current;
        if (!expectedUid) return;

        const jobs: Promise<any>[] = [loadCoreMasterData(expectedUid)];
        if (loadedFlagsRef.current.operators) jobs.push(ensureOperatorsLoaded(true));
        if (loadedFlagsRef.current.rawMaterials) jobs.push(ensureRawMaterialsLoaded(true));
        if (loadedFlagsRef.current.articles) jobs.push(ensureArticlesLoaded(true));
        await Promise.all(jobs);
    }, [loadCoreMasterData, ensureOperatorsLoaded, ensureRawMaterialsLoaded, ensureArticlesLoaded]);

    useEffect(() => {
        if (authLoading) return;
        if (!userUid) {
            resetMasterDataState();
            return;
        }
        loadedFlagsRef.current = { operators: false, rawMaterials: false, articles: false };
        inFlightRef.current = { operators: null, rawMaterials: null, articles: null };
        void loadCoreMasterData(userUid);
    }, [authLoading, userUid, loadCoreMasterData, resetMasterDataState]);

    const standardTheoreticalHours = React.useMemo(() => {
        let dailyMins = 0;
        if (workingHours?.shifts && workingHours.shifts.length > 0) {
            workingHours.shifts.forEach(shift => {
                const [startH, startM] = shift.startTime.split(':').map(Number);
                const [endH, endM] = shift.endTime.split(':').map(Number);
                const diff = (endH * 60 + endM) - (startH * 60 + startM);
                dailyMins += Math.max(0, diff - (shift.breakMinutes || 0));
            });
        }
        if (dailyMins === 0) dailyMins = 480;
        const eff = (workingHours?.efficiencyPercentage || 95) / 100;
        return Number(((dailyMins / 60) * eff).toFixed(2));
    }, [workingHours]);

    const value = React.useMemo<MasterDataContextType>(() => ({
        operators,
        articles,
        articlesMap,
        departments,
        rawMaterials,
        rawMaterialsMap,
        settings,
        globalSettings,
        workingHours,
        standardTheoreticalHours,
        isLoading,
        refreshMasterData,
        ensureOperatorsLoaded,
        ensureRawMaterialsLoaded,
        ensureArticlesLoaded,
    }), [
        operators,
        articles,
        articlesMap,
        departments,
        rawMaterials,
        rawMaterialsMap,
        settings,
        globalSettings,
        workingHours,
        standardTheoreticalHours,
        isLoading,
        refreshMasterData,
        ensureOperatorsLoaded,
        ensureRawMaterialsLoaded,
        ensureArticlesLoaded,
    ]);

    return (
        <MasterDataContext.Provider value={value}>
            {children}
        </MasterDataContext.Provider>
    );
}

export function useMasterData() {
    const context = useContext(MasterDataContext);
    if (context === undefined) {
        throw new Error('useMasterData must be used within a MasterDataProvider');
    }
    return context;
}
