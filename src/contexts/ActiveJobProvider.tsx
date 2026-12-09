
"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import type { JobOrder, WorkGroup, Operator } from '@/types';
import { db } from '@/lib/firebase';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { useAuth } from '@/components/auth/AuthProvider';
import { handleFirestoreListenerError } from '@/lib/network-resilience';


interface ActiveJobContextType {
  activeJob: JobOrder | null;
  setActiveJob: (job: JobOrder | null) => void;
  setActiveJobId: (jobId: string | null) => void;
  isLoading: boolean;
  isStatusBarHighlighted: boolean;
  setIsStatusBarHighlighted: (isHighlighted: boolean) => void;
  refreshJob: () => void;
  hasPendingUpdates: boolean;
  clearUpdatesIndicator: () => void;
}



const ActiveJobContext = createContext<ActiveJobContextType | undefined>(undefined);

export const ActiveJobProvider = ({ children }: { children: ReactNode }) => {
  const [activeJob, setActiveJobState] = useState<JobOrder | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const { operator, loading: authLoading } = useAuth();
  const [isStatusBarHighlighted, setIsStatusBarHighlightedState] = useState(false);
  const [hasPendingUpdates, setHasPendingUpdates] = useState(false);
  const syncPulseRef = React.useRef<number | undefined>(operator?.syncPulse);

  
  const [localViewedJobId, setLocalViewedJobId] = useState<string | null>(null);

  // The source of truth for the active job ID is local (scanned) or the operator context (active work)
  const activeJobId = localViewedJobId || operator?.activeJobDocId || operator?.activeJobId || null;

  const setActiveJobId = useCallback(async (jobId: string | null) => {
    if (!operator) return;
    try {
        if (jobId === null) {
            // FASE 76: Abbandono esplicito — chiude eventuali workPeriods aperti (end === null) nel DB prima di azzerare activeJobId
            const previousJobId = localViewedJobId || operator.activeJobDocId || operator.activeJobId || null;
            setLocalViewedJobId(null);
            setActiveJobState(null);
            try {
                const { abandonOperatorActiveJob } = await import('@/app/scan-job/actions');
                await abandonOperatorActiveJob(operator.id, previousJobId);
            } catch {
                const operatorRef = doc(db, "operators", operator.id);
                await updateDoc(operatorRef, {
                    activeJobId: null,
                    activeJobDocId: null,
                    activePhaseName: null,
                    activeSessionStart: null,
                    stato: 'inattivo',
                });
            }
        } else {
            // Just scanning/viewing: ONLY update local state. Do NOT mutate DB!
            setLocalViewedJobId(jobId);
        }
    } catch (error) {
        console.error("Failed to update active job ID on operator profile", error);
    }
  }, [operator, localViewedJobId]);


  const [refreshKey, setRefreshKey] = useState(0);

  const fetchJobById = useCallback(async (id: string) => {
    // This function is kept for signature compatibility but we rely on onSnapshot now.
  }, []);

  const refreshJob = useCallback(() => {
    setRefreshKey(prev => prev + 1);
  }, []);

  useEffect(() => {
    if (authLoading) {
      setIsLoading(true);
      return;
    }

    if (!activeJobId) {
        setActiveJobState(null);
        setIsLoading(false);
        return;
    }
    
    let unsubscribe: (() => void) | null = null;
    let isCancelled = false;

    const setupListener = async () => {
        setIsLoading(true);
        try {
            // BACKEND CALL: Resolve visual string (e.g., '241/PF.1-1') to TRUE Document ID (e.g., '241-PF1-1')
            const { getTrueJobId } = await import('@/app/scan-job/actions');
            const result = await getTrueJobId(activeJobId);
            
            if (isCancelled) return;

            if (result.success && result.trueId) {
                const isWorkGroup = result.trueId.startsWith('group-');
                const collectionName = isWorkGroup ? 'workGroups' : 'jobOrders';
                const { onSnapshot, doc } = await import('firebase/firestore');
                
                const jobRef = doc(db, collectionName, result.trueId);
                
                unsubscribe = onSnapshot(jobRef, (docSnap) => {
                    if (docSnap.exists()) {
                        const data = docSnap.data();
                        const jobWithDates: any = JSON.parse(JSON.stringify(data), (key, value) => {
                             if ((key === 'start' || key === 'end' || key === 'overallStartTime' || key === 'overallEndTime' || key === 'odlCreationDate' || key === 'createdAt') && value && value.seconds !== undefined) {
                                return new Date(value.seconds * 1000);
                             }
                             return value;
                        });
                        
                        const jobToSet: JobOrder = isWorkGroup 
                          ? {
                              id: docSnap.id,
                              ordinePF: jobWithDates.jobOrderPFs?.join(', ') || 'Gruppo',
                              qta: jobWithDates.totalQuantity || 0,
                              cliente: jobWithDates.cliente,
                              department: jobWithDates.department,
                              details: jobWithDates.details,
                              numeroODLInterno: jobWithDates.numeroODLInterno,
                              numeroODL: jobWithDates.numeroODL,
                              dataConsegnaFinale: jobWithDates.dataConsegnaFinale,
                              postazioneLavoro: 'Multi-Commessa',
                              phases: jobWithDates.phases || [],
                              status: jobWithDates.status,
                              workCycleId: jobWithDates.workCycleId,
                              workGroupId: docSnap.id,
                              jobOrderIds: jobWithDates.jobOrderIds || [],
                              jobOrderPFs: jobWithDates.jobOrderPFs || [],
                              overallStartTime: jobWithDates.overallStartTime,
                              overallEndTime: jobWithDates.overallEndTime,
                              isProblemReported: jobWithDates.isProblemReported,
                              problemType: jobWithDates.problemType,
                              problemNotes: jobWithDates.problemNotes,
                              problemReportedBy: jobWithDates.problemReportedBy,
                          }
                          : jobWithDates;
            
                        setActiveJobState(jobToSet);
                    } else {
                        setActiveJobId(null);
                        setActiveJobState(null);
                    }
                    setIsLoading(false);
                }, (error) => {
                    handleFirestoreListenerError('ActiveJobProvider:job', error);
                    setIsLoading(false);
                });
            } else {
                setActiveJobId(null);
                setActiveJobState(null);
                setIsLoading(false);
            }
        } catch (error) {
            console.error("Error setting up active job listener:", error);
            setIsLoading(false);
        }
    };

    setupListener();

    return () => {
        isCancelled = true;
        if (unsubscribe) {
            unsubscribe();
        }
    };
  }, [activeJobId, setActiveJobId, authLoading, refreshKey]);

  
  const setActiveJob = useCallback((job: JobOrder | null) => {
    setActiveJobState(job);
  }, []);

  const setIsStatusBarHighlighted = (isHighlighted: boolean) => {
    setIsStatusBarHighlightedState(isHighlighted);
    if (isHighlighted) {
        setTimeout(() => setIsStatusBarHighlightedState(false), 3000); // Auto-remove highlight after 3s
    }
  };

  const clearUpdatesIndicator = useCallback(() => {
    setHasPendingUpdates(false);
    if (operator) syncPulseRef.current = operator.syncPulse;
  }, [operator]);

  // Effect to watch for syncPulse from admin
  useEffect(() => {
    if (!operator || authLoading) return;
    
    // Initial mount or session change
    if (syncPulseRef.current === undefined) {
      syncPulseRef.current = operator.syncPulse;
      return;
    }
    
    // Pulse detected
    if (operator.syncPulse && operator.syncPulse !== syncPulseRef.current) {
        setHasPendingUpdates(true);
        syncPulseRef.current = operator.syncPulse;
    }
  }, [operator?.syncPulse, authLoading]);


  return (
    <ActiveJobContext.Provider value={{ 
      activeJob, 
      setActiveJob, 
      setActiveJobId, 
      isLoading, 
      isStatusBarHighlighted, 
      setIsStatusBarHighlighted, 
      refreshJob,
      hasPendingUpdates,
      clearUpdatesIndicator
    }}>

      {children}
    </ActiveJobContext.Provider>

  );
};

export const useActiveJob = (): ActiveJobContextType => {
  const context = useContext(ActiveJobContext);
  if (context === undefined) {
    throw new Error('useActiveJob must be used within an ActiveJobProvider');
  }
  return context;
};
