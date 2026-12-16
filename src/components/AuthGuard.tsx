"use client";

import React, { useEffect, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from './auth/AuthProvider';
import { Loader2 } from 'lucide-react';
import { getDoc, doc } from 'firebase/firestore';
import { db } from '@/lib/firebase';

interface AuthGuardProps {
  children: React.ReactNode;
}

export default function AuthGuard({ children }: AuthGuardProps) {
    const { user, operator, loading } = useAuth();
    const router = useRouter();
    const pathname = usePathname();
    const [policyVersion, setPolicyVersion] = useState<number | null>(null);
    const loadedPolicyForOperatorRef = useRef<string | null>(null);

    const operatorId = operator?.id ?? null;
    const operatorRole = operator?.role ?? null;
    const isPrivacySigned = Boolean(operator?.privacySigned);
    const operatorPrivacyVersion = operator?.privacyVersion;

    // Carica la versione policy corrente UNA SOLA VOLTA per sessione operatore,
    // riutilizzando i dati live dell'operatore già sincronizzati da AuthProvider (zero getDoc(operators/{id})).
    useEffect(() => {
        if (loading || !user || !operatorId || operatorRole === 'admin') return;
        if (loadedPolicyForOperatorRef.current === operatorId) return;

        let isCancelled = false;
        loadedPolicyForOperatorRef.current = operatorId;

        getDoc(doc(db, "configuration", "currentPolicy"))
            .then((policySnap) => {
                if (isCancelled) return;
                const version = policySnap.exists() ? (policySnap.data().lastUpdated?.toMillis?.() ?? null) : null;
                setPolicyVersion(version);
            })
            .catch((err) => {
                console.warn("Avviso lettura versione privacy policy:", err);
                if (!isCancelled) {
                    loadedPolicyForOperatorRef.current = null;
                }
            });

        return () => {
            isCancelled = true;
        };
    }, [loading, user, operatorId, operatorRole]);

    useEffect(() => {
        if (loading) return;

        if (!user) {
            loadedPolicyForOperatorRef.current = null;
            setPolicyVersion(null);
            router.replace('/');
            return;
        }

        if (operator && operatorRole !== 'admin') {
            const mustSignPrivacy =
                !isPrivacySigned ||
                Boolean(policyVersion && operatorPrivacyVersion && operatorPrivacyVersion < policyVersion);

            if (mustSignPrivacy && pathname !== '/operator') {
                router.replace('/operator');
            }
        }
    }, [
        user,
        operator,
        operatorRole,
        isPrivacySigned,
        operatorPrivacyVersion,
        policyVersion,
        loading,
        router,
        pathname,
    ]);

    if (loading || !user || !operator) {
        return (
            <div className="flex h-screen w-full items-center justify-center">
                <Loader2 className="h-8 w-8 animate-spin" />
            </div>
        );
    }

    const requiresPrivacyRedirect =
        operatorRole !== 'admin' &&
        pathname !== '/operator' &&
        (!isPrivacySigned || Boolean(policyVersion && operatorPrivacyVersion && operatorPrivacyVersion < policyVersion));

    if (requiresPrivacyRedirect) {
         return (
            <div className="flex h-screen w-full items-center justify-center">
                <Loader2 className="h-8 w-8 animate-spin" />
            </div>
        );
    }

    return <>{children}</>;
}
