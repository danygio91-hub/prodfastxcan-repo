
"use client";

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from './auth/AuthProvider';
import { Loader2 } from 'lucide-react';

interface AdminAuthGuardProps {
  children: React.ReactNode;
  allowedRoles?: Array<'admin' | 'supervisor'>;
}

export default function AdminAuthGuard({
  children,
  allowedRoles = ['admin', 'supervisor'],
}: AdminAuthGuardProps) {
  const { operator, loading } = useAuth();
  const router = useRouter();

  const isAuthorized = Boolean(
    operator && allowedRoles.includes(operator.role as 'admin' | 'supervisor')
  );

  useEffect(() => {
    if (!loading && !isAuthorized) {
      if (operator?.role === 'supervisor') {
        router.replace('/supervisor/dashboard');
      } else {
        router.replace('/');
      }
    }
  }, [operator, loading, isAuthorized, router]);

  if (loading || !isAuthorized) {
    return (
      <div className="flex h-screen w-full items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  return <>{children}</>;
}
