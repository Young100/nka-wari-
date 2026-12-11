import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import {
  activities,
  businessSpaces,
  financialAccounts,
  personalSpaces,
  transactions,
} from '../../../db/schema.ts';
import { getOrCreateUser, getUserWorkspaceOverview } from '../../../db/users.ts';
import { AuthRequest, requireAuth } from '../../../middleware/auth.ts';

export const spacesRouter = Router();

spacesRouter.use(requireAuth);

spacesRouter.get('/overview', async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? `${uid}@nkawari.local`;
    const name = typeof req.user!.name === 'string' ? req.user!.name : undefined;

    const dbUser = await getOrCreateUser(uid, email, name);
    const overview = await getUserWorkspaceOverview(dbUser.id);

    const validatedTxs = await db
      .select({
        accountId: transactions.accountId,
        direction: transactions.direction,
        amount: transactions.amount,
      })
      .from(transactions)
      .where(and(eq(transactions.userId, dbUser.id), eq(transactions.status, 'VALIDATED')));

    const balanceByAccount = new Map<number, number>();
    for (const tx of validatedTxs) {
      const amt = Number(tx.amount);
      const prev = balanceByAccount.get(tx.accountId) ?? 0;
      balanceByAccount.set(tx.accountId, tx.direction === 'CREDIT' ? prev + amt : prev - amt);
    }

    const enrichedAccounts = overview.accounts.map((acc) => ({
      id: String(acc.id),
      spaceType: acc.spaceType,
      businessSpaceId: acc.businessSpaceId ? String(acc.businessSpaceId) : null,
      activityId: acc.activityId ? String(acc.activityId) : null,
      name: acc.name,
      accountKind: acc.accountKind,
      providerName: acc.providerName,
      currency: acc.currency,
      computedBalance: Number((balanceByAccount.get(acc.id) ?? 0).toFixed(2)),
    }));

    res.json({
      user: {
        id: String(dbUser.id),
        email: dbUser.email,
        fullName: dbUser.fullName,
        defaultCurrency: dbUser.defaultCurrency,
      },
      personalSpace: overview.personalSpace
        ? {
            id: String(overview.personalSpace.id),
            label: overview.personalSpace.label,
            primaryCurrency: overview.personalSpace.primaryCurrency,
          }
        : null,
      businessSpaces: overview.businessSpaces.map((b) => ({
        id: String(b.id),
        name: b.name,
        legalForm: b.legalForm,
        ifuNumber: b.ifuNumber,
        rccmNumber: b.rccmNumber,
        primaryCurrency: b.primaryCurrency,
        countryCode: b.countryCode,
        activities: b.activities.map((a) => ({
          id: String(a.id),
          businessSpaceId: String(a.businessSpaceId),
          code: a.code,
          name: a.name,
          sector: a.sector,
          isActive: a.isActive,
        })),
      })),
      accounts: enrichedAccounts,
    });
  } catch (error) {
    console.error('Erreur GET /api/spaces/overview:', error);
    res.status(500).json({ error: 'Impossible de charger vos espaces financiers.' });
  }
});

spacesRouter.post('/personal', async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? `${uid}@nkawari.local`;
    const dbUser = await getOrCreateUser(uid, email);

    const existing = await db
      .select()
      .from(personalSpaces)
      .where(eq(personalSpaces.userId, dbUser.id))
      .limit(1);

    if (existing.length > 0) {
      return res.status(409).json({
        error: 'Un utilisateur ne peut posséder qu’un seul espace personnel.',
      });
    }

    const label =
      typeof req.body?.label === 'string' && req.body.label.trim()
        ? req.body.label.trim()
        : 'Mon Espace Personnel';

    const [created] = await db
      .insert(personalSpaces)
      .values({
        userId: dbUser.id,
        label,
        primaryCurrency: 'XOF',
      })
      .returning();

    await db.insert(financialAccounts).values({
      userId: dbUser.id,
      spaceType: 'PERSONAL',
      personalSpaceId: created.id,
      name: 'Caisse Principale XOF',
      accountKind: 'CASH',
      providerName: 'Espèces',
      currency: 'XOF',
    });

    res.status(201).json({
      id: String(created.id),
      label: created.label,
      primaryCurrency: created.primaryCurrency,
    });
  } catch (error) {
    console.error('Erreur POST /api/spaces/personal:', error);
    res.status(500).json({ error: 'Impossible de créer l’espace personnel.' });
  }
});

spacesRouter.post('/business', async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? `${uid}@nkawari.local`;
    const dbUser = await getOrCreateUser(uid, email);

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const legalForm =
      typeof req.body?.legalForm === 'string' && req.body.legalForm.trim()
        ? req.body.legalForm.trim()
        : 'Entreprise Individuelle';
    const activityName =
      typeof req.body?.activityName === 'string' && req.body.activityName.trim()
        ? req.body.activityName.trim()
        : 'Activité principale';
    const sector =
      typeof req.body?.sector === 'string' && req.body.sector.trim()
        ? req.body.sector.trim()
        : 'Services & Commerce';

    if (!name) {
      return res.status(400).json({ error: 'Le nom de l’espace professionnel est requis.' });
    }

    const [space] = await db
      .insert(businessSpaces)
      .values({
        userId: dbUser.id,
        name,
        legalForm,
        ifuNumber: typeof req.body?.ifuNumber === 'string' ? req.body.ifuNumber.trim() || null : null,
        rccmNumber: typeof req.body?.rccmNumber === 'string' ? req.body.rccmNumber.trim() || null : null,
        primaryCurrency: 'XOF',
        countryCode: 'BF',
      })
      .returning();

    const codePrefix = activityName
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(0, 3)
      .toUpperCase() || 'ACT';

    const [firstActivity] = await db
      .insert(activities)
      .values({
        businessSpaceId: space.id,
        code: `ACT-${codePrefix}`,
        name: activityName,
        sector,
        isActive: true,
      })
      .returning();

    await db.insert(financialAccounts).values({
      userId: dbUser.id,
      spaceType: 'BUSINESS',
      businessSpaceId: space.id,
      activityId: firstActivity.id,
      name: `Caisse ${firstActivity.name}`,
      accountKind: 'CASH',
      providerName: 'Caisse interne',
      currency: 'XOF',
    });

    res.status(201).json({
      id: String(space.id),
      name: space.name,
      legalForm: space.legalForm,
      ifuNumber: space.ifuNumber,
      rccmNumber: space.rccmNumber,
      primaryCurrency: space.primaryCurrency,
      countryCode: space.countryCode,
      activities: [
        {
          id: String(firstActivity.id),
          businessSpaceId: String(firstActivity.businessSpaceId),
          code: firstActivity.code,
          name: firstActivity.name,
          sector: firstActivity.sector,
          isActive: firstActivity.isActive,
        },
      ],
    });
  } catch (error) {
    console.error('Erreur POST /api/spaces/business:', error);
    res.status(500).json({ error: 'Impossible de créer l’espace professionnel.' });
  }
});

spacesRouter.post('/business/:businessId/activities', async (req: AuthRequest, res) => {
  try {
    const uid = req.user!.uid;
    const email = req.user!.email ?? `${uid}@nkawari.local`;
    const dbUser = await getOrCreateUser(uid, email);

    const businessId = Number(req.params.businessId);
    if (!Number.isInteger(businessId)) {
      return res.status(400).json({ error: 'Identifiant d’espace professionnel invalide.' });
    }

    const [ownedSpace] = await db
      .select()
      .from(businessSpaces)
      .where(and(eq(businessSpaces.id, businessId), eq(businessSpaces.userId, dbUser.id)))
      .limit(1);

    if (!ownedSpace) {
      return res.status(404).json({ error: 'Espace professionnel introuvable.' });
    }

    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const sector =
      typeof req.body?.sector === 'string' && req.body.sector.trim()
        ? req.body.sector.trim()
        : 'Activité commerciale';
    const code =
      typeof req.body?.code === 'string' && req.body.code.trim()
        ? req.body.code.trim().toUpperCase()
        : `ACT-${Date.now().toString().slice(-4)}`;

    if (!name) {
      return res.status(400).json({ error: 'Le nom de l’activité est requis.' });
    }

    const [created] = await db
      .insert(activities)
      .values({
        businessSpaceId: ownedSpace.id,
        code,
        name,
        sector,
        isActive: true,
      })
      .returning();

    res.status(201).json({
      id: String(created.id),
      businessSpaceId: String(created.businessSpaceId),
      code: created.code,
      name: created.name,
      sector: created.sector,
      isActive: created.isActive,
    });
  } catch (error) {
    console.error('Erreur POST /api/spaces/business/:id/activities:', error);
    res.status(500).json({ error: 'Impossible de créer l’activité.' });
  }
});
