import { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';

/**
 * Minimal identity contract shared by the current Firebase provider and the
 * future Supabase provider. Only the server-verified provider subject is used
 * as the identity key; caller-supplied IDs, roles and workspace claims are
 * never accepted here.
 */
export interface AuthenticatedPrincipal {
  uid: string;
  /** Supabase Auth UUID; absent for legacy Firebase identities. */
  id?: string;
  email?: string | null;
  name?: string;
}

export interface AuthRequest extends Request {
  user?: AuthenticatedPrincipal;
  /** Original bearer token verified by requireSupabaseAuth; request-scoped only. */
  supabaseAccessToken?: string;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentification requise : jeton manquant.' });
  }

  if (!adminAuth) {
    return res.status(503).json({
      error: 'Service d’authentification serveur non configuré (FIREBASE_PROJECT_ID manquant).',
    });
  }

  const token = authHeader.split('Bearer ')[1];
  try {
    const decodedToken = await adminAuth.verifyIdToken(token);
    req.user = decodedToken;
    next();
  } catch (error) {
    console.error('Erreur de vérification du jeton Firebase:', error);
    return res.status(401).json({ error: 'Authentification invalide ou expirée.' });
  }
};
