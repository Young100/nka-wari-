import { NextFunction, Response, Router } from 'express';
import { db } from '../../../db/index.ts';
import { getOrCreateUser } from '../../../db/users.ts';
import { AuthRequest, requireAuth } from '../../../middleware/auth.ts';
import {
  createLedgerAccount,
  createLedgerCompensation,
  createLedgerTransaction,
  createLedgerTransfer,
  LedgerHttpError,
  listUserTransactions,
} from './ledger.service.ts';

type LedgerAuthMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => unknown;

function handleLedgerError(
  res: Response,
  context: string,
  fallbackMessage: string,
  error: unknown
) {
  if (error instanceof LedgerHttpError) {
    return res.status(error.statusCode).json({ error: error.message });
  }
  console.error(`Erreur ${context}:`, error);
  return res.status(500).json({ error: fallbackMessage });
}

export function createLedgerRouter(
  authMiddleware: LedgerAuthMiddleware = requireAuth
) {
  const router = Router();

  router.use(authMiddleware);

  router.get('/transactions', async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? `${uid}@nkawari.local`;
      const dbUser = await getOrCreateUser(uid, email);

      const items = await listUserTransactions(db, dbUser.id);
      return res.json(items);
    } catch (error) {
      return handleLedgerError(
        res,
        'GET /api/ledger/transactions',
        'Impossible de récupérer le journal des écritures.',
        error
      );
    }
  });

  router.post('/accounts', async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? `${uid}@nkawari.local`;
      const dbUser = await getOrCreateUser(uid, email);

      const created = await createLedgerAccount(db, dbUser.id, req.body ?? {});
      return res.status(201).json(created);
    } catch (error) {
      return handleLedgerError(
        res,
        'POST /api/ledger/accounts',
        'Impossible de créer le compte.',
        error
      );
    }
  });

  router.post('/transactions', async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? `${uid}@nkawari.local`;
      const dbUser = await getOrCreateUser(uid, email);

      const created = await createLedgerTransaction(db, dbUser.id, req.body ?? {});
      return res.status(201).json(created);
    } catch (error) {
      return handleLedgerError(
        res,
        'POST /api/ledger/transactions',
        'Impossible d’enregistrer la transaction.',
        error
      );
    }
  });

  // Transfert constitué de 2 écritures liées (même devise obligatoire)
  router.post('/transfers', async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? `${uid}@nkawari.local`;
      const dbUser = await getOrCreateUser(uid, email);

      const result = await createLedgerTransfer(db, dbUser.id, req.body ?? {});
      return res.status(201).json(result);
    } catch (error) {
      return handleLedgerError(
        res,
        'POST /api/ledger/transfers',
        'Impossible de réaliser le transfert lié.',
        error
      );
    }
  });

  // Correction par écriture compensatoire (immuabilité des écritures validées)
  router.post('/compensations', async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? `${uid}@nkawari.local`;
      const dbUser = await getOrCreateUser(uid, email);

      const result = await createLedgerCompensation(db, dbUser.id, req.body ?? {});
      return res.status(201).json(result);
    } catch (error) {
      return handleLedgerError(
        res,
        'POST /api/ledger/compensations',
        'Impossible de créer l’écriture compensatoire.',
        error
      );
    }
  });

  return router;
}

export const ledgerRouter = createLedgerRouter();
