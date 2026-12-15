import { doc, getDoc, runTransaction, serverTimestamp, updateDoc } from 'firebase/firestore';
import {
  mapRawAccountsToDomain,
  mapRawAccountToDomain,
  toAccountDetailView,
} from '../../mappers/accounts.mapper.ts';
import type { CurrencyCode, FinancialAccount } from '../../types/domain.ts';
import type {
  AccountsRepository,
  AccountsRepositoryCapabilities,
  CreateAccountInput,
  UpdateAccountInput,
} from '../../types/repositories.ts';
import type { AccountDetailViewModel } from '../../types/view-models.ts';
import { AppError } from '../../utils/errors.ts';
import { createTechnicalId } from '../../utils/ids.ts';
import { handleFirestoreError, OperationType } from './firestore-errors.ts';
import {
  BLUEPRINT_LIMITS,
  clampOptionalText,
  clampText,
  formatCounterReference,
  listUserSubcollection,
  readCounterInTransaction,
  requireFirestoreDb,
  roundMoney,
  sanitizeId,
  userPath,
  writeCounterSequenceInTransaction,
} from './firestore-helpers.ts';

export class FirestoreAccountsRepository implements AccountsRepository {
  readonly mode = 'AUTHENTICATED' as const;
  readonly capabilities: AccountsRepositoryCapabilities = {
    canCreate: true,
    canUpdate: true,
    canArchive: true,
  };

  private readonly uid: string;

  constructor(params: { uid: string }) {
    this.uid = sanitizeId(params.uid, 'uid');
  }

  async getAccounts(): Promise<FinancialAccount[]> {
    const rawDocs = await listUserSubcollection<Record<string, unknown>>(
      this.uid,
      'accounts'
    );
    return mapRawAccountsToDomain(
      rawDocs.map((a) => ({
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
  }

  async getAccountDetail(
    accountId: string
  ): Promise<AccountDetailViewModel | null> {
    const firestore = requireFirestoreDb();
    const safeId = sanitizeId(accountId, 'accountId');
    const path = userPath(this.uid, 'accounts', safeId);
    try {
      const snap = await getDoc(doc(firestore, 'users', this.uid, 'accounts', safeId));
      if (!snap.exists()) return null;
      const a = snap.data();
      const mapped = mapRawAccountToDomain({
        id: snap.id,
        spaceType: a.spaceType,
        businessSpaceId: a.businessSpaceId,
        activityId: a.activityId,
        name: a.name,
        accountKind: a.accountKind,
        providerName: a.providerName,
        currency: a.currency,
        computedBalance: a.computedBalance,
        status: a.status === 'ARCHIVÉ' ? 'ARCHIVÉ' : 'ACTIF',
      });
      return toAccountDetailView(mapped);
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.GET, path);
    }
  }

  async createAccount(input: CreateAccountInput): Promise<FinancialAccount> {
    const firestore = requireFirestoreDb();
    const accId = createTechnicalId('acc');
    const name = clampText(input.name, BLUEPRINT_LIMITS.LABEL_MAX);
    const providerName = clampOptionalText(
      input.providerName ?? null,
      BLUEPRINT_LIMITS.LABEL_MAX
    );
    const openingBalance = roundMoney(Math.max(0, Number(input.openingBalance ?? 0)));
    const personalSpaceId =
      input.spaceType === 'PERSONAL' && input.personalSpaceId
        ? sanitizeId(input.personalSpaceId, 'personalSpaceId')
        : null;
    const businessSpaceId =
      input.spaceType === 'BUSINESS' && input.businessSpaceId
        ? sanitizeId(input.businessSpaceId, 'businessSpaceId')
        : null;
    const activityId =
      input.spaceType === 'BUSINESS' && input.activityId
        ? sanitizeId(input.activityId, 'activityId')
        : null;

    if (input.spaceType === 'PERSONAL' && !personalSpaceId) {
      throw new AppError(
        'Veuillez d’abord activer votre espace personnel avant d’y créer un compte.',
        { code: 'VALIDATION' }
      );
    }
    if (input.spaceType === 'BUSINESS' && !businessSpaceId) {
      throw new AppError(
        'Veuillez sélectionner un espace professionnel valide.',
        { code: 'VALIDATION' }
      );
    }

    const path = userPath(this.uid, 'accounts', accId);
    const nowIso = new Date().toISOString();

    try {
      await runTransaction(firestore, async (tx) => {
        const scopeId =
          input.spaceType === 'PERSONAL' ? personalSpaceId! : businessSpaceId!;
        const parentCol =
          input.spaceType === 'PERSONAL' ? 'personalSpaces' : 'businessSpaces';
        const parentSnap = await tx.get(
          doc(firestore, 'users', this.uid, parentCol, scopeId)
        );
        if (!parentSnap.exists()) {
          throw new AppError('Espace parent introuvable.', { code: 'NOT_FOUND' });
        }

        if (activityId) {
          const actSnap = await tx.get(
            doc(firestore, 'users', this.uid, 'activities', activityId)
          );
          if (!actSnap.exists() || actSnap.data().businessSpaceId !== businessSpaceId) {
            throw new AppError('Activité introuvable dans cet espace professionnel.', {
              code: 'VALIDATION',
            });
          }
        }

        const counterState =
          openingBalance > 0
            ? await readCounterInTransaction(
                tx,
                firestore,
                this.uid,
                input.spaceType,
                scopeId,
                'NW',
                nowIso
              )
            : null;

        tx.set(doc(firestore, 'users', this.uid, 'accounts', accId), {
          id: accId,
          userId: this.uid,
          spaceType: input.spaceType,
          personalSpaceId,
          businessSpaceId,
          activityId,
          name,
          accountKind: input.accountKind,
          providerName,
          currency: input.currency as CurrencyCode,
          openingBalance,
          computedBalance: openingBalance,
          status: 'ACTIF',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (openingBalance > 0 && counterState) {
          const nextSeq = counterState.currentSequence + 1;
          const nwRefCode = formatCounterReference('NW', counterState.year, nextSeq);
          const txId = createTechnicalId('tx-open');
          writeCounterSequenceInTransaction(tx, this.uid, counterState, nextSeq);
          tx.set(doc(firestore, 'users', this.uid, 'transactions', txId), {
            id: txId,
            userId: this.uid,
            referenceCode: nwRefCode,
            accountId: accId,
            accountName: name,
            spaceType: input.spaceType,
            personalSpaceId,
            businessSpaceId,
            activityId,
            direction: 'CREDIT',
            entryKind: 'OPENING_BALANCE',
            amount: openingBalance,
            currency: input.currency as CurrencyCode,
            category: 'Solde initial',
            label: clampText(`Solde initial — ${name}`, BLUEPRINT_LIMITS.TX_LABEL_MAX),
            channel: 'MANUAL',
            status: 'VALIDATED',
            origin: 'Ouverture de compte',
            reconciled: true,
            attachmentName: null,
            transferGroupId: null,
            reversalOfId: null,
            occurredAt: nowIso,
            createdAt: serverTimestamp(),
          });
        }
      });

      return {
        id: accId,
        spaceType: input.spaceType,
        businessSpaceId,
        activityId,
        name,
        accountKind: input.accountKind,
        providerName,
        currency: input.currency,
        computedBalance: openingBalance,
        status: 'ACTIF',
      };
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async updateAccount(input: UpdateAccountInput): Promise<FinancialAccount> {
    const firestore = requireFirestoreDb();
    const safeId = sanitizeId(input.accountId, 'accountId');
    const path = userPath(this.uid, 'accounts', safeId);
    const ref = doc(firestore, 'users', this.uid, 'accounts', safeId);

    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        throw new AppError('Compte introuvable.', { code: 'NOT_FOUND' });
      }
      const existing = snap.data();
      const nextName =
        input.name && input.name.trim().length > 0
          ? clampText(input.name, BLUEPRINT_LIMITS.LABEL_MAX)
          : String(existing.name);
      const nextProvider =
        input.providerName !== undefined
          ? clampOptionalText(input.providerName, BLUEPRINT_LIMITS.LABEL_MAX)
          : (existing.providerName ?? null);

      await updateDoc(ref, {
        name: nextName,
        providerName: nextProvider,
        updatedAt: serverTimestamp(),
      });

      return mapRawAccountToDomain({
        id: snap.id,
        spaceType: existing.spaceType,
        businessSpaceId: existing.businessSpaceId,
        activityId: existing.activityId,
        name: nextName,
        accountKind: existing.accountKind,
        providerName: nextProvider,
        currency: existing.currency,
        computedBalance: existing.computedBalance,
        status: existing.status,
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }

  async toggleArchiveAccount(accountId: string): Promise<FinancialAccount> {
    const firestore = requireFirestoreDb();
    const safeId = sanitizeId(accountId, 'accountId');
    const path = userPath(this.uid, 'accounts', safeId);
    const ref = doc(firestore, 'users', this.uid, 'accounts', safeId);

    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        throw new AppError('Compte introuvable.', { code: 'NOT_FOUND' });
      }
      const existing = snap.data();
      const nextStatus = existing.status === 'ARCHIVÉ' ? 'ACTIF' : 'ARCHIVÉ';

      await updateDoc(ref, {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });

      return mapRawAccountToDomain({
        id: snap.id,
        spaceType: existing.spaceType,
        businessSpaceId: existing.businessSpaceId,
        activityId: existing.activityId,
        name: existing.name,
        accountKind: existing.accountKind,
        providerName: existing.providerName,
        currency: existing.currency,
        computedBalance: existing.computedBalance,
        status: nextStatus,
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }
}
