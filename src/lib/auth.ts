

import { collection, getDocs, doc, setDoc, query, where, updateDoc } from 'firebase/firestore';
import { db, auth } from './firebase';
import type { Operator } from './mock-data';
import { signInWithEmailAndPassword, signOut, type User } from 'firebase/auth';

const AUTH_KEY = 'prodtime_tracker_auth';
const AUTH_EMAIL_DOMAIN = 'prodfastxcan.app';

// Helper to store operator data in local storage
export const storeOperator = (operator: Operator | null) => {
    if (typeof window !== 'undefined') {
        if (operator === null) {
            localStorage.removeItem(AUTH_KEY);
        } else {
            // Do not store password in local storage
            const { password, ...operatorToStore } = operator;
            localStorage.setItem(AUTH_KEY, JSON.stringify(operatorToStore));
        }
    }
};

/**
 * Attempts to sign in a user with Firebase Auth using their operator profile data.
 * The onAuthStateChanged listener in AuthProvider is responsible for handling the result.
 */
export async function login(username: string, password_used: string): Promise<void> {
    const lowerCaseUsername = username.trim().toLowerCase();

    // Find operator by normalized name first to get their full email
    let querySnapshot = await getDocs(
      query(collection(db, "operators"), where("nome_normalized", "==", lowerCaseUsername))
    );

    if (querySnapshot.empty && lowerCaseUsername.includes('@')) {
      querySnapshot = await getDocs(
        query(collection(db, "operators"), where("email", "==", lowerCaseUsername))
      );
    }

    if (querySnapshot.empty) {
        throw new Error("Nome utente non trovato.");
    }

    const candidates = querySnapshot.docs.map((d) => ({ ...d.data(), id: d.id } as Operator));
    const operatorData = candidates.find((c) => c.isArchived !== true) ?? candidates[0];

    if (operatorData.isArchived === true) {
        throw new Error("Account dismesso: contatta l'amministrazione.");
    }

    if (!operatorData.email) {
        throw new Error("Profilo operatore incompleto, email mancante. Contattare l'amministratore.");
    }
    
    // Use the exact email from the operator's profile for authentication.
    await signInWithEmailAndPassword(auth, operatorData.email, password_used);
}


/**
 * Signs the user out of Firebase. The operator's active state is intentionally NOT cleared here
 * to allow them to resume their work upon re-login.
 */
export async function logout(): Promise<void> {
  try {
    // We no longer clear the operator's activeJobId here.
    // The state should persist across login sessions.
    // If an operator needs to be freed, it should happen when they pause or complete a task.
    await auth.signOut();
  } catch (error) {
    console.error("Error signing out from Firebase:", error);
    throw error;
  }
}

export function getOperator(): Operator | null {
    if (typeof window !== 'undefined') {
      const authDataString = localStorage.getItem(AUTH_KEY);
      if (authDataString) {
        try {
          return JSON.parse(authDataString) as Operator;
        } catch (e) {
          console.error("Failed to parse auth data from localStorage", e);
          localStorage.removeItem(AUTH_KEY);
          return null;
        }
      }
    }
    return null;
}
