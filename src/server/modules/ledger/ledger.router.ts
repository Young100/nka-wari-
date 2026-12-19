import { NextFunction, Response, Router } from 'express';
import { db } from '../../../db/index.ts';
import {
  logPostgresError,
  mapPostgresError,
  toClientErrorPayload,
} from '../../../db/pg-errors.ts';
import { resolveDbUserFromRequest } from '../../../db/users.ts';
import { AuthRequest, requireAuth } from '../../../middleware/auth.ts';
import {
  createLedgerAccount,
  createLedgerCompensation,
  createLedgerTransaction,
  createLedgerTransfer,
  type LedgerDatabase,
  listUserTransactions,
} from './ledger.service.ts';

type LedgerAuthMiddleware = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => unknown;

export interface LedgerRouterDependencies {
  authMiddleware?: LedgerAuthMiddleware;
  database?: LedgerDatabase;
  resolveUser?: typeof resolveDbUserFromRequest;
}

function handleLedgerError(
  res: Response,
  context: string,
  fallbackMessage: string,
  error: unknown
) {
  const mapped = mapPostgresError(error, { fallbackMessage });
  logPostgresError(context, mapped, error);
  return res.status(mapped.statusCode).json(toClientErrorPayload(mapped));
}

export function createLedgerRouter(
  authOrDeps: LedgerAuthMiddleware | LedgerRouterDependencies = {}
) {
  const deps: LedgerRouterDependencies =
    typeof authOrDeps === 'function' ? { authMiddleware: authOrDeps } : authOrDeps;
  const authMiddleware = deps.authMiddleware ?? requireAuth;
  const database = deps.database ?? db;
  const resolveUser = deps.resolveUser ?? resolveDbUserFromRequest;

  const router = Router();

  router.use(authMiddleware);

  router.get('/transactions', async (req: AuthRequest, res) => {
    try {
      const dbUser = await resolveUser(req);
      const items = await listUserTransactions(database, dbUser.id);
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
      const dbUser = await resolveUser(req);
      const created = await createLedgerAccount(database, dbUser.id, req.body ?? {});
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
      const dbUser = await resolveUser(req);
      const created = await createLedgerTransaction(database, dbUser.id, req.body ?? {});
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
      const dbUser = await resolveUser(req);
      const body =
        req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? req.body
          : {};
      const result = await createLedgerTransfer(database, dbUser.id, body);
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
      const dbUser = await resolveUser(req);
      const result = await createLedgerCompensation(database, dbUser.id, req.body ?? {});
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
