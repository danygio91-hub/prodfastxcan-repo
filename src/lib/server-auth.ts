'use server';
import { cookies } from 'next/headers';
import { adminAuth, adminDb } from './firebase-admin';
import type { Operator } from '@/types';
import {
  assertAdminOrSupervisor,
  assertStrictAdmin,
  assertAuthenticatedOperator,
  assertCanAccessInventory,
  assertCanAccessManualWithdrawal,
  assertCanAccessMaterialLoading,
  assertCanFastForwardToFinishing,
  assertCanManagePackingList,
} from './server-auth-guards';

export interface AdminOperator extends Partial<Operator> {
  id: string;
  uid?: string;
  email?: string;
  role?: 'admin' | 'supervisor' | 'operator';
  [key: string]: any;
}

/**
 * Legge il Session Cookie in modo sicuro e invalicabile.
 */
export async function getVerifiedUid(): Promise<string | null> {
  const cookieStore = cookies();
  const sessionCookie = cookieStore.get('session')?.value;
  if (!sessionCookie) return null;

  try {
    const decodedClaims = await adminAuth.verifySessionCookie(sessionCookie, true);
    return decodedClaims.uid;
  } catch (error) {
    return null;
  }
}

async function getOperatorByUid(uid: string): Promise<AdminOperator | null> {
  if (!uid) return null;

  const operatorsRef = adminDb.collection('operators');
  const snapshot = await operatorsRef.where('uid', '==', uid).get();

  if (!snapshot.empty) {
    const docs = snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id } as AdminOperator));
    const activeDoc = docs.find((d) => d.isArchived !== true);
    return activeDoc ?? docs[0];
  }

  // Fallback retrocompatibile nel caso il documento operatore abbia doc.id === uid
  const directDoc = await operatorsRef.doc(uid).get();
  if (directDoc.exists) {
    return { ...directDoc.data(), id: directDoc.id } as AdminOperator;
  }

  return null;
}

/**
 * Risolve e verifica l'operatore autenticato leggendo esclusivamente il Session Cookie
 * server-side e il profilo reale `operators/{id}` su Firestore.
 */
export async function requireAuthenticatedOperator(): Promise<AdminOperator> {
  const trueUid = await getVerifiedUid();
  if (!trueUid) {
    throw new Error('Accesso Negato: Token di sessione assente o scaduto.');
  }

  const operator = await getOperatorByUid(trueUid);
  assertAuthenticatedOperator(operator);
  return operator as AdminOperator;
}

/**
 * Assicurati che l'utente sia un admin o supervisor ignorando argomenti fasulli dal client.
 */
export async function ensureAdmin(
  _clientUID_UNUSED?: string | undefined | null
): Promise<AdminOperator> {
  const operator = await requireAuthenticatedOperator();
  assertAdminOrSupervisor(operator);
  return operator;
}

/**
 * Assicurati che l'utente sia esclusivamente `role === 'admin'` (rifiuta anche `supervisor`).
 */
export async function ensureStrictAdmin(
  _clientUID_UNUSED?: string | undefined | null
): Promise<AdminOperator> {
  const operator = await requireAuthenticatedOperator();
  assertStrictAdmin(operator);
  return operator;
}

export async function requirePackingOperator(): Promise<AdminOperator> {
  const operator = await requireAuthenticatedOperator();
  assertCanManagePackingList(operator);
  return operator;
}

export async function requireInventoryOperator(): Promise<AdminOperator> {
  const operator = await requireAuthenticatedOperator();
  assertCanAccessInventory(operator);
  return operator;
}

export async function requireManualWithdrawalOperator(): Promise<AdminOperator> {
  const operator = await requireAuthenticatedOperator();
  assertCanAccessManualWithdrawal(operator);
  return operator;
}

export async function requireMaterialLoadingOperator(): Promise<AdminOperator> {
  const operator = await requireAuthenticatedOperator();
  assertCanAccessMaterialLoading(operator);
  return operator;
}

export async function requireFastForwardOperator(): Promise<AdminOperator> {
  const operator = await requireAuthenticatedOperator();
  assertCanFastForwardToFinishing(operator);
  return operator;
}

export async function extractUidFromFormData(_formData?: FormData): Promise<string> {
  const trueUid = await getVerifiedUid();
  if (!trueUid) {
    throw new Error('Accesso Negato: Autenticazione richiesta.');
  }
  return trueUid;
}

async function checkServerSession(guardFn: () => Promise<AdminOperator>): Promise<boolean> {
  try {
    await guardFn();
    return true;
  } catch {
    return false;
  }
}

/**
 * Controllo non-bloccante per Server Components Admin/Supervisor:
 * restituisce `false` senza lanciare eccezioni né redirect se il cookie manca o non ha i permessi.
 */
export async function hasValidAdminSession(): Promise<boolean> {
  return checkServerSession(() => ensureAdmin());
}

/**
 * Controllo non-bloccante per Server Components Packing (/operator/packing):
 * restituisce `false` senza lanciare eccezioni né redirect se il cookie manca o non ha il permesso packing.
 */
export async function hasValidPackingSession(): Promise<boolean> {
  return checkServerSession(() => requirePackingOperator());
}
