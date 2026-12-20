import React, { createContext, useContext, useEffect, useState } from 'react';
import {
  User as FirebaseUser,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import {
  auth as firebaseAuth,
  googleAuthProvider,
  isFirebaseConfigured,
} from '../lib/firebase.ts';

/**
 * Provider-neutral identity consumed by the application.
 *
 * Keep Firebase-specific fields and SDK objects out of the rest of the UI.
 * This boundary allows the auth provider to move to Supabase without forcing
 * workspace controllers and components to depend on either vendor's User type.
 */
export interface AppAuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

export interface AuthContextValue {
  user: AppAuthUser | null;
  loading: boolean;
  authReady: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function toAppAuthUser(user: FirebaseUser): AppAuthUser {
  return {
    uid: user.uid,
    email: user.email,
    displayName: user.displayName,
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AppAuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (!firebaseAuth) {
      setLoading(false);
      setAuthReady(true);
      return;
    }

    const unsubscribe = onAuthStateChanged(firebaseAuth, (firebaseUser) => {
      setUser(firebaseUser ? toAppAuthUser(firebaseUser) : null);
      setLoading(false);
      setAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  const signInWithGoogle = async () => {
    setAuthError(null);
    if (!isFirebaseConfigured || !firebaseAuth || !googleAuthProvider) {
      setAuthError(
        'Connexion Google indisponible : configuration du fournisseur d’authentification manquante.'
      );
      return;
    }
    try {
      await signInWithPopup(firebaseAuth, googleAuthProvider);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Erreur de connexion Google';
      setAuthError(msg);
    }
  };

  const logout = async () => {
    setAuthError(null);
    if (!firebaseAuth) return;
    await signOut(firebaseAuth);
  };

  const getIdToken = async () => {
    if (!firebaseAuth?.currentUser) return null;
    return await firebaseAuth.currentUser.getIdToken();
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, authReady, authError, signInWithGoogle, logout, getIdToken }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
