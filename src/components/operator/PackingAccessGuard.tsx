"use client";

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { useAuth } from '@/components/auth/AuthProvider';
import { useToast } from '@/hooks/use-toast';
import { canManagePackingList } from '@/lib/permissions-utils';

/**
 * Protegge la route /operator/packing verificando `canManagePackingList(operator)`
 * ed evitando il render della pagina se l'operatore non e' autorizzato.
 */
export default function PackingAccessGuard({ children }: { children: React.ReactNode }) {
  const { operator, loading } = useAuth();
  const router = useRouter();
  const { toast } = useToast();

  const isAuthorized = canManagePackingList(operator);

  useEffect(() => {
    if (!loading && operator && !isAuthorized) {
      toast({
        variant: 'destructive',
        title: 'Accesso Negato',
        description: 'Non hai i permessi per accedere alla gestione Packing List.',
      });
      router.replace('/dashboard');
    }
  }, [operator, loading, isAuthorized, router, toast]);

  if (loading || !operator || !isAuthorized) {
    return (
      <div className="flex h-64 w-full items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return <>{children}</>;
}

