import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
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
    if (decodedToken.email_verified !== true) {
      return res.status(403).json({
        error: 'Veuillez vérifier votre adresse e-mail avant d’accéder à Nka Wari.',
      });
    }
    req.user = decodedToken;
    next();
  } catch (error) {
    console.error('Erreur de vérification du jeton Firebase:', error);
    return res.status(401).json({ error: 'Authentification invalide ou expirée.' });
  }
};
