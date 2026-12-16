"use client";

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { onAuthStateChanged, onIdTokenChanged, type User } from 'firebase/auth';
import { auth, db } from '@/lib/firebase';
import { storeOperator, getOperator, logout as firebaseLogout } from '@/lib/auth';
import type { Operator } from '@/types';
import { useRouter, usePathname } from 'next/navigation';
import { collection, query, where, getDocs, doc, setDoc, onSnapshot } from 'firebase/firestore';
import { withNetworkRetry, emitNetworkStatus, handleFirestoreListenerError } from '@/lib/network-resilience';
import { clearStoragePreservingDevicePrefs } from '@/lib/qr-scanner-utils';
import { toast } from '@/hooks/use-toast';

const LAST_LOGIN_TIMESTAMP_KEY = 'last_login_timestamp';
const SESSION_COOKIE_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 ore per rinnovare il cookie da 5 giorni sui tablet always-on

interface AuthContextType {
  user: User | null;
  operator: Operator | null;
  loading: boolean;
  logout: () => Promise<void>;
  refetchOperator: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [operator, setOperator] = useState<Operator | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  const operatorRef = useRef(operator);
  operatorRef.current = operator;

  const lastSyncedTokenRef = useRef<string | null>(null);
  const lastSyncedUidRef = useRef<string | null>(null);
  const lastSessionSyncAtRef = useRef<number>(0);
  const inFlightSessionSyncRef = useRef<Promise<boolean> | null>(null);

  const syncServerSessionCookie = useCallback(
    async (firebaseUser: User, options?: { force?: boolean }): Promise<boolean> => {
      const uidChanged = lastSyncedUidRef.current !== firebaseUser.uid;
      const elapsed = Date.now() - lastSessionSyncAtRef.current;

      if (!options?.force && !uidChanged && elapsed < SESSION_COOKIE_REFRESH_INTERVAL_MS) {
        return true;
      }

      if (inFlightSessionSyncRef.current) {
        return inFlightSessionSyncRef.current;
      }

      const task = (async () => {
        try {
          const idToken = await firebaseUser.getIdToken();
          if (!options?.force && !uidChanged && lastSyncedTokenRef.current === idToken && elapsed < SESSION_COOKIE_REFRESH_INTERVAL_MS) {
            return true;
          }

          await withNetworkRetry(
            async () => {
              const res = await fetch('/api/auth/session', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ idToken }),
              });
              if (res.status >= 500) {
                throw new Error(`HTTP ${res.status} on session sync`);
              }
              if (!res.ok) {
                throw new Error(`Session sync refused with HTTP ${res.status}`);
              }
              return res;
            },
            { shouldRetryOnError: true, errorRetryCount: 3, errorRetryInterval: 2000 }
          );

          lastSyncedTokenRef.current = idToken;
          lastSyncedUidRef.current = firebaseUser.uid;
          lastSessionSyncAtRef.current = Date.now();
          return true;
        } catch (sessionErr) {
          console.error("Errore sincronizzazione cookie sessione server (/api/auth/session):", sessionErr);
          return false;
        } finally {
          inFlightSessionSyncRef.current = null;
        }
      })();

      inFlightSessionSyncRef.current = task;
      return task;
    },
    []
  );

  const fullLogout = useCallback(async () => {
    lastSyncedTokenRef.current = null;
    lastSyncedUidRef.current = null;
    lastSessionSyncAtRef.current = 0;

    try {
      await firebaseLogout();
    } catch (e) {
      console.error("Error during logout api calls", e);
    }

    if (typeof window !== 'undefined') {
      clearStoragePreservingDevicePrefs(window.localStorage);
      sessionStorage.clear();
      window.location.href = '/';
    }
  }, []);

  const fetchOperatorProfile = useCallback(async (firebaseUser: User): Promise<Operator | null> => {
    // Strategy 1: Find by UID (most efficient and secure)
    const q_uid = query(collection(db, "operators"), where("uid", "==", firebaseUser.uid));
    const uidSnapshot = await getDocs(q_uid);
    if (!uidSnapshot.empty) {
      const candidates = uidSnapshot.docs.map((d) => ({ ...d.data(), id: d.id } as Operator));
      return candidates.find((c) => c.isArchived !== true) ?? candidates[0];
    }

    // Strategy 2: Find by Email (for first login or if UID is missing)
    if (firebaseUser.email) {
      const q_email = query(collection(db, "operators"), where("email", "==", firebaseUser.email.trim().toLowerCase()));
      const emailSnapshot = await getDocs(q_email);
      if (!emailSnapshot.empty) {
        const activeDoc = emailSnapshot.docs.find((d) => d.data()?.isArchived !== true) ?? emailSnapshot.docs[0];
        const data = activeDoc.data() as Operator;
        if (data.isArchived !== true) {
          // Link the UID to the profile for future logins
          await setDoc(activeDoc.ref, { uid: firebaseUser.uid }, { merge: true });
        }
        return { ...data, uid: data.isArchived ? data.uid : firebaseUser.uid, id: activeDoc.id } as Operator;
      }
    }

    return null; // No profile found
  }, []);

  const userRef = useRef(user);
  userRef.current = user;

  const refetchOperator = useCallback(async () => {
    const currentUser = userRef.current;
    if (currentUser) {
      try {
        const operatorProfile = await withNetworkRetry(
          () => fetchOperatorProfile(currentUser),
          { shouldRetryOnError: true, errorRetryCount: 3, errorRetryInterval: 2000 }
        );
        if (operatorProfile) {
          setOperator(operatorProfile);
          storeOperator(operatorProfile);
        }
      } catch (err) {
        console.warn("Avviso refetchOperator (errore di rete gestito):", err);
      }
    }
  }, [fetchOperatorProfile]);

  useEffect(() => {
    // This listener handles the forced logout mechanism.
    const logoutTriggerRef = doc(db, 'system', 'logoutTrigger');

    const unsubscribe = onSnapshot(logoutTriggerRef, (docSnap) => {
      const currentOperator = operatorRef.current;
      // We only care about this if a non-admin user is logged in.
      if (!currentOperator || currentOperator.role === 'admin') {
        return;
      }

      if (docSnap.exists()) {
        const data = docSnap.data();
        const forceLogoutTimestamp = data.timestamp;
        const lastLoginTimestampStr = localStorage.getItem(LAST_LOGIN_TIMESTAMP_KEY);
        const lastLoginTimestamp = lastLoginTimestampStr ? parseInt(lastLoginTimestampStr, 10) : null;

        if (forceLogoutTimestamp && (!lastLoginTimestamp || forceLogoutTimestamp > lastLoginTimestamp)) {
            console.log("Forced logout signal received from admin. Logging out operator.");
            void fullLogout();
        }
      }
    }, (error) => {
      handleFirestoreListenerError('AuthProvider:logoutTrigger', error);
    });

    return () => unsubscribe();
  }, [fullLogout]);

  // Effect for auto-logout on mobile devices when app is backgrounded, plus silent cookie refresh on desktop wake
  useEffect(() => {
    const handleVisibilityChange = () => {
      const isMobile = typeof navigator !== 'undefined' && /Mobi|Android/i.test(navigator.userAgent);
      const currentUser = userRef.current;
      const currentOperator = operatorRef.current;

      if (isMobile && document.visibilityState === 'hidden' && currentUser && currentOperator && currentOperator.role !== 'admin') {
          console.log("App hidden on mobile, logging out user.");
          void fullLogout();
          return;
      }

      if (document.visibilityState === 'visible' && currentUser) {
          void syncServerSessionCookie(currentUser);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [fullLogout, syncServerSessionCookie]);

  // Rinnovo automatico cookie HttpOnly server-side su rotazione token Firebase (tablet always-on > 5gg)
  useEffect(() => {
    const tokenUnsubscribe = onIdTokenChanged(auth, (firebaseUser) => {
      if (!firebaseUser) return;
      void syncServerSessionCookie(firebaseUser);
    });
    return () => tokenUnsubscribe();
  }, [syncServerSessionCookie]);

  // Effect to handle fetching auth state and listening for real-time operator updates
  useEffect(() => {
    let operatorUnsubscribe: (() => void) | null = null;
    let isDisposed = false;

    const authUnsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      // Clean up previous operator listener if it exists
      if (operatorUnsubscribe) {
        operatorUnsubscribe();
        operatorUnsubscribe = null;
      }

      if (firebaseUser) {
        let operatorProfile: Operator | null = null;
        try {
          await syncServerSessionCookie(firebaseUser, {
            force: lastSyncedUidRef.current !== firebaseUser.uid,
          });

          operatorProfile = await withNetworkRetry(
            () => fetchOperatorProfile(firebaseUser),
            { shouldRetryOnError: true, errorRetryCount: 3, errorRetryInterval: 2000 }
          );
        } catch (netErr) {
          console.warn("Avviso recupero profilo operatore durante calo di rete, uso cache locale:", netErr);
          emitNetworkStatus({ reconnecting: true, reason: 'Connessione persa, tentativo di riconnessione...' });
          operatorProfile = operatorRef.current || getOperator();
        }

        if (isDisposed) return;

        if (operatorProfile) {
          if (operatorProfile.isArchived === true) {
            toast({
              variant: 'destructive',
              title: 'Account dismesso',
              description: "Account dismesso: contatta l'amministrazione.",
            });
            await fullLogout();
            if (!isDisposed) setLoading(false);
            return;
          }

          // Set user and operator state immediately to prevent race conditions
          setUser(firebaseUser);
          setOperator(operatorProfile);
          storeOperator(operatorProfile);

          // Then, set up the real-time listener for subsequent updates
          const operatorDocRef = doc(db, 'operators', operatorProfile.id);
          operatorUnsubscribe = onSnapshot(operatorDocRef, (docSnap) => {
            if (isDisposed) return;
            emitNetworkStatus({ reconnecting: false });
            if (docSnap.exists()) {
                const updatedOperator = { ...docSnap.data(), id: docSnap.id } as Operator;
                if (updatedOperator.isArchived === true) {
                  toast({
                    variant: 'destructive',
                    title: 'Account dismesso',
                    description: "Il tuo account è stato dismesso dall'amministrazione. Sessione terminata.",
                  });
                  void fullLogout();
                  return;
                }
                setOperator(updatedOperator);
                storeOperator(updatedOperator);
            } else {
                // The operator document was deleted, force a logout.
                console.error(`Operator document for ${operatorProfile.email} was deleted. Forcing logout.`);
                void fullLogout();
            }
          }, (error) => {
             handleFirestoreListenerError('AuthProvider:operator', error);
          });

          localStorage.setItem(LAST_LOGIN_TIMESTAMP_KEY, Date.now().toString());

          // Perform redirect ONLY when coming from login/root or when an explicit targetPath was saved
          const targetPath = localStorage.getItem('login_redirect_path');
          if (targetPath) {
            localStorage.removeItem('login_redirect_path'); // Clean up
            router.replace(targetPath);
          } else {
            // Check current path to prevent kicking users out of their page on hard reload (F5)
            const currentPath = typeof window !== 'undefined' ? window.location.pathname : (pathnameRef.current || '');
            const isAtRootOrLogin = !currentPath || currentPath === '/' || currentPath === '/login';

            // Only redirect to role home if we are at root/login
            if (isAtRootOrLogin) {
              if (operatorProfile.activeJobId && operatorProfile.role !== 'admin') {
                router.replace('/scan-job');
              } else if (operatorProfile.role === 'admin') {
                router.replace('/admin/dashboard');
              } else if (operatorProfile.role === 'supervisor') {
                router.replace('/supervisor/dashboard');
              } else {
                router.replace('/dashboard');
              }
            }
            // If already on a specific page (e.g. /admin/programmazione), preserve pathname and stay there!
          }

        } else {
          console.error(`Auth consistency error: Firebase user ${firebaseUser.email} exists but has no matching operator profile. Forcing logout.`);
          await fullLogout();
        }
      } else {
        lastSyncedTokenRef.current = null;
        lastSyncedUidRef.current = null;
        lastSessionSyncAtRef.current = 0;
        setUser(null);
        setOperator(null);
        storeOperator(null);
      }
      if (!isDisposed) setLoading(false);
    });

    return () => {
        isDisposed = true;
        authUnsubscribe();
        if (operatorUnsubscribe) {
            operatorUnsubscribe();
        }
    };
  }, [fetchOperatorProfile, fullLogout, router, syncServerSessionCookie]);

  return (
    <AuthContext.Provider value={{ user, operator, loading, logout: fullLogout, refetchOperator }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
