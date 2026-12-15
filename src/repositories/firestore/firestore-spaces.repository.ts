import { doc, runTransaction, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  mapRawAccountsToDomain,
  sumAccountBalancesByCurrency,
} from '../../mappers/accounts.mapper.ts';
import type {
  Activity,
  BusinessSpace,
  CurrencyCode,
  FinancialAccount,
  PersonalSpace,
  WorkspaceOverviewDomain,
} from '../../types/domain.ts';
import type {
  CreateActivityInput,
  CreateBusinessSpaceInput,
  CreatePersonalSpaceInput,
  SpacesRepository,
} from '../../types/repositories.ts';
import { AppError } from '../../utils/errors.ts';
import { createTechnicalId } from '../../utils/ids.ts';
import { isValidActivityCode, normalizeActivityCode } from '../../utils/references.ts';
import { handleFirestoreError, OperationType } from './firestore-errors.ts';
import {
  BLUEPRINT_LIMITS,
  clampOptionalText,
  clampText,
  ensureUserProfile,
  formatCounterReference,
  listUserSubcollection,
  readCounterInTransaction,
  requireFirestoreDb,
  sanitizeId,
  userPath,
  writeCounterSequenceInTransaction,
} from './firestore-helpers.ts';

interface FirestorePersonalSpaceDoc {
  id: string;
  userId: string;
  label: string;
  primaryCurrency: CurrencyCode;
}

interface FirestoreBusinessSpaceDoc {
  id: string;
  userId: string;
  name: string;
  legalForm: string;
  ifuNumber?: string | null;
  rccmNumber?: string | null;
  primaryCurrency: CurrencyCode;
  countryCode: string;
}

interface FirestoreActivityDoc {
  id: string;
  userId: string;
  businessSpaceId: string;
  code: string;
  name: string;
  sector: string;
  isActive: boolean;
}

export class FirestoreSpacesRepository implements SpacesRepository {
  readonly mode = 'AUTHENTICATED' as const;
  private readonly uid: string;
  private readonly email: string | null;
  private readonly displayName: string | null;

  constructor(params: { uid: string; email?: string | null; displayName?: string | null }) {
    this.uid = sanitizeId(params.uid, 'uid');
    this.email = params.email ?? null;
    this.displayName = params.displayName ?? null;
  }

  async getOverview(): Promise<WorkspaceOverviewDomain> {
    await ensureUserProfile({
      uid: this.uid,
      email: this.email,
      displayName: this.displayName,
    });

    const [personalDocs, businessDocs, activityDocs, rawAccountDocs] = await Promise.all([
      listUserSubcollection<FirestorePersonalSpaceDoc>(this.uid, 'personalSpaces'),
      listUserSubcollection<FirestoreBusinessSpaceDoc>(this.uid, 'businessSpaces'),
      listUserSubcollection<FirestoreActivityDoc>(this.uid, 'activities'),
      listUserSubcollection<Record<string, unknown>>(this.uid, 'accounts'),
    ]);

    const firstPersonal = personalDocs[0] ?? null;
    const personalSpace: PersonalSpace | null = firstPersonal
      ? {
          id: firstPersonal.id,
          label: firstPersonal.label,
          primaryCurrency: firstPersonal.primaryCurrency ?? 'XOF',
        }
      : null;

    const activitiesByBiz = new Map<string, Activity[]>();
    for (const act of activityDocs) {
      const item: Activity = {
        id: act.id,
        businessSpaceId: act.businessSpaceId,
        code: act.code,
        name: act.name,
        sector: act.sector,
        isActive: act.isActive !== false,
      };
      const list = activitiesByBiz.get(act.businessSpaceId) ?? [];
      list.push(item);
      activitiesByBiz.set(act.businessSpaceId, list);
    }

    const businessSpaces: BusinessSpace[] = businessDocs.map((biz) => ({
      id: biz.id,
      name: biz.name,
      legalForm: biz.legalForm,
      ifuNumber: biz.ifuNumber ?? null,
      rccmNumber: biz.rccmNumber ?? null,
      primaryCurrency: biz.primaryCurrency ?? 'XOF',
      countryCode: biz.countryCode || 'BF',
      activities: activitiesByBiz.get(biz.id) ?? [],
    }));

    const accounts = mapRawAccountsToDomain(
      rawAccountDocs.map((a) => ({
        id: String(a.id ?? ''),
        spaceType: typeof a.spaceType === 'string' ? a.spaceType : 'PERSONAL',
        businessSpaceId:
          typeof a.businessSpaceId === 'string' ? a.businessSpaceId : null,
        activityId: typeof a.activityId === 'string' ? a.activityId : null,
        name: typeof a.name === 'string' ? a.name : '',
        accountKind: typeof a.accountKind === 'string' ? a.accountKind : 'CASH',
        providerName: typeof a.providerName === 'string' ? a.providerName : null,
        currency: typeof a.currency === 'string' ? a.currency : 'XOF',
        computedBalance:
          typeof a.computedBalance === 'number' ? a.computedBalance : 0,
        status: a.status === 'ARCHIVÉ' ? 'ARCHIVÉ' : 'ACTIF',
      }))
    );

    const personalAccounts = accounts.filter((a) => a.spaceType === 'PERSONAL');
    const businessAccounts = accounts.filter((a) => a.spaceType === 'BUSINESS');

    return {
      personalSpace,
      businessSpaces,
      accounts,
      currencyTotalsBySpace: {
        personal: sumAccountBalancesByCurrency(personalAccounts),
        business: sumAccountBalancesByCurrency(businessAccounts),
      },
    };
  }

  async getPersonalSpace(): Promise<PersonalSpace | null> {
    const overview = await this.getOverview();
    return overview.personalSpace;
  }

  async getBusinessSpaces(): Promise<BusinessSpace[]> {
    const overview = await this.getOverview();
    return overview.businessSpaces;
  }

  async getActivities(businessSpaceId?: string): Promise<Activity[]> {
    const spaces = await this.getBusinessSpaces();
    const filtered = businessSpaceId
      ? spaces.filter((b) => b.id === businessSpaceId)
      : spaces;
    return filtered.flatMap((b) => b.activities);
  }

  async createPersonalSpace(input?: CreatePersonalSpaceInput): Promise<PersonalSpace> {
    const firestore = requireFirestoreDb();
    await ensureUserProfile({
      uid: this.uid,
      email: this.email,
      displayName: this.displayName,
    });

    const existing = await listUserSubcollection<FirestorePersonalSpaceDoc>(
      this.uid,
      'personalSpaces'
    );
    if (existing.length > 0) {
      return {
        id: existing[0].id,
        label: existing[0].label,
        primaryCurrency: existing[0].primaryCurrency ?? 'XOF',
      };
    }

    const spaceId = createTechnicalId('pers');
    const label = clampText(
      input?.label?.trim() || 'Mon Espace Personnel',
      BLUEPRINT_LIMITS.LABEL_MAX
    );
    const path = userPath(this.uid, 'personalSpaces', spaceId);

    try {
      await setDoc(doc(firestore, 'users', this.uid, 'personalSpaces', spaceId), {
        id: spaceId,
        userId: this.uid,
        label,
        primaryCurrency: 'XOF' as CurrencyCode,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return {
        id: spaceId,
        label,
        primaryCurrency: 'XOF',
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async createBusinessSpace(input: CreateBusinessSpaceInput): Promise<BusinessSpace> {
    const firestore = requireFirestoreDb();
    await ensureUserProfile({
      uid: this.uid,
      email: this.email,
      displayName: this.displayName,
    });

    const bizId = createTechnicalId('biz');
    const actId = createTechnicalId('act');
    const accId = createTechnicalId('acc');
    const bizName = clampText(input.name, BLUEPRINT_LIMITS.LABEL_MAX);
    const legalForm = clampText(
      input.legalForm || 'Entreprise Individuelle',
      BLUEPRINT_LIMITS.LEGAL_FORM_MAX
    );
    const ifuNumber = clampOptionalText(input.ifuNumber, BLUEPRINT_LIMITS.TAX_ID_MAX);
    const rccmNumber = clampOptionalText(input.rccmNumber, BLUEPRINT_LIMITS.TAX_ID_MAX);
    const actName = clampText(
      input.activityName || 'Activité principale',
      BLUEPRINT_LIMITS.LABEL_MAX
    );
    const sector = clampText(
      input.sector || 'Services & Commerce',
      BLUEPRINT_LIMITS.SECTOR_MAX
    );
    const path = userPath(this.uid, 'businessSpaces', bizId);

    try {
      await runTransaction(firestore, async (tx) => {
        const counterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          'BUSINESS',
          bizId,
          'ACT'
        );
        const nextSeq = counterState.currentSequence + 1;
        const actCode = formatCounterReference('ACT', 0, nextSeq);

        tx.set(doc(firestore, 'users', this.uid, 'businessSpaces', bizId), {
          id: bizId,
          userId: this.uid,
          name: bizName,
          legalForm,
          ifuNumber,
          rccmNumber,
          primaryCurrency: 'XOF' as CurrencyCode,
          countryCode: 'BF',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        writeCounterSequenceInTransaction(tx, this.uid, counterState, nextSeq);

        tx.set(doc(firestore, 'users', this.uid, 'activities', actId), {
          id: actId,
          userId: this.uid,
          businessSpaceId: bizId,
          code: actCode,
          name: actName,
          sector,
          isActive: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        tx.set(doc(firestore, 'users', this.uid, 'accounts', accId), {
          id: accId,
          userId: this.uid,
          spaceType: 'BUSINESS',
          personalSpaceId: null,
          businessSpaceId: bizId,
          activityId: actId,
          name: clampText(`Caisse ${actName}`, BLUEPRINT_LIMITS.LABEL_MAX),
          accountKind: 'CASH',
          providerName: 'Caisse interne',
          currency: 'XOF' as CurrencyCode,
          openingBalance: 0,
          computedBalance: 0,
          status: 'ACTIF',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      return {
        id: bizId,
        name: bizName,
        legalForm,
        ifuNumber,
        rccmNumber,
        primaryCurrency: 'XOF',
        countryCode: 'BF',
        activities: [
          {
            id: actId,
            businessSpaceId: bizId,
            code: 'ACT-01',
            name: actName,
            sector,
            isActive: true,
          },
        ],
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async createActivity(input: CreateActivityInput): Promise<Activity> {
    const firestore = requireFirestoreDb();
    const businessSpaceId = sanitizeId(input.businessSpaceId, 'businessSpaceId');
    const existingActivities = await listUserSubcollection<FirestoreActivityDoc>(
      this.uid,
      'activities'
    );
    const bizActivities = existingActivities.filter(
      (a) => a.businessSpaceId === businessSpaceId
    );

    const rawCode = typeof input.code === 'string' ? input.code.trim() : '';
    let explicitCode: string | null = null;
    if (rawCode.length > 0) {
      const normalized = normalizeActivityCode(rawCode);
      if (
        !isValidActivityCode(normalized) ||
        !BLUEPRINT_LIMITS.ACTIVITY_CODE_PATTERN.test(normalized)
      ) {
        throw new AppError(
          'Code activité invalide : utilisez 2 à 16 caractères alphanumériques majuscules et tirets (ex. ACT-01, ACT-SOL).',
          { code: 'VALIDATION' }
        );
      }
      if (bizActivities.some((a) => normalizeActivityCode(a.code) === normalized)) {
        throw new AppError(
          `Le code activité « ${normalized} » existe déjà dans cet espace professionnel.`,
          { code: 'CONFLICT' }
        );
      }
      explicitCode = normalized;
    }

    const actId = createTechnicalId('act');
    const name = clampText(input.name, BLUEPRINT_LIMITS.LABEL_MAX);
    const sector = clampText(
      input.sector || 'Activité commerciale',
      BLUEPRINT_LIMITS.SECTOR_MAX
    );
    const path = userPath(this.uid, 'activities', actId);

    try {
      const resolvedCode = await runTransaction(firestore, async (tx) => {
        const bizRef = doc(firestore, 'users', this.uid, 'businessSpaces', businessSpaceId);
        const bizSnap = await tx.get(bizRef);
        if (!bizSnap.exists()) {
          throw new AppError('Espace professionnel introuvable ou inaccessible.', {
            code: 'NOT_FOUND',
          });
        }

        const counterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          'BUSINESS',
          businessSpaceId,
          'ACT'
        );

        let finalCode = explicitCode;
        if (!finalCode) {
          let candidateSeq = counterState.currentSequence + 1;
          const used = new Set(bizActivities.map((a) => normalizeActivityCode(a.code)));
          let candidate = formatCounterReference('ACT', 0, candidateSeq);
          while (used.has(candidate)) {
            candidateSeq += 1;
            candidate = formatCounterReference('ACT', 0, candidateSeq);
          }
          finalCode = candidate;
          writeCounterSequenceInTransaction(tx, this.uid, counterState, candidateSeq);
        }

        tx.set(doc(firestore, 'users', this.uid, 'activities', actId), {
          id: actId,
          userId: this.uid,
          businessSpaceId,
          code: finalCode,
          name,
          sector,
          isActive: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        return finalCode;
      });

      return {
        id: actId,
        businessSpaceId,
        code: resolvedCode,
        name,
        sector,
        isActive: true,
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }
}
