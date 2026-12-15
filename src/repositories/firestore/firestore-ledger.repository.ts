import { doc, getDoc, runTransaction, serverTimestamp } from 'firebase/firestore';
import {
  mapRawTransactionsToDomain,
  toTransactionDetailView,
} from '../../mappers/ledger.mapper.ts';
import type { CurrencyCode, SpaceKind, TransactionEntry } from '../../types/domain.ts';
import type {
  CreateCompensationInput,
  CreateTransactionInput,
  CreateTransferInput,
  LedgerRepository,
  LedgerRepositoryCapabilities,
  RawApiTransferResultDto,
} from '../../types/repositories.ts';
import type { TransactionDetailViewModel } from '../../types/view-models.ts';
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

export class FirestoreLedgerRepository implements LedgerRepository {
  readonly mode = 'AUTHENTICATED' as const;
  readonly capabilities: LedgerRepositoryCapabilities = {
    canList: true,
    canGetDetail: true,
    canCreateTransaction: true,
    canCreateTransfer: true,
    canCreateCompensation: true,
  };

  private readonly uid: string;

  constructor(params: { uid: string }) {
    this.uid = sanitizeId(params.uid, 'uid');
  }

  async getTransactions(): Promise<TransactionEntry[]> {
    const rawDocs = await listUserSubcollection<Record<string, unknown>>(
      this.uid,
      'transactions'
    );
    const mapped = mapRawTransactionsToDomain(
      rawDocs.map((t) => ({
        id: String(t.id ?? ''),
        referenceCode: typeof t.referenceCode === 'string' ? t.referenceCode : null,
        accountId: String(t.accountId ?? ''),
        accountName: typeof t.accountName === 'string' ? t.accountName : 'Compte',
        spaceType: typeof t.spaceType === 'string' ? t.spaceType : 'PERSONAL',
        businessSpaceId:
          typeof t.businessSpaceId === 'string' ? t.businessSpaceId : null,
        activityId: typeof t.activityId === 'string' ? t.activityId : null,
        direction: typeof t.direction === 'string' ? t.direction : 'DEBIT',
        entryKind: typeof t.entryKind === 'string' ? t.entryKind : 'EXPENSE',
        amount: typeof t.amount === 'number' ? t.amount : 0,
        currency: typeof t.currency === 'string' ? t.currency : 'XOF',
        category: typeof t.category === 'string' ? t.category : 'Opération',
        label: typeof t.label === 'string' ? t.label : 'Écriture',
        channel: typeof t.channel === 'string' ? t.channel : 'MANUAL',
        status: typeof t.status === 'string' ? t.status : 'VALIDATED',
        origin: typeof t.origin === 'string' ? t.origin : null,
        reconciled: typeof t.reconciled === 'boolean' ? t.reconciled : false,
        attachmentName:
          typeof t.attachmentName === 'string' ? t.attachmentName : null,
        transferGroupId:
          typeof t.transferGroupId === 'string' ? t.transferGroupId : null,
        reversalOfId: typeof t.reversalOfId === 'string' ? t.reversalOfId : null,
        occurredAt: typeof t.occurredAt === 'string' ? t.occurredAt : '',
      }))
    );

    return mapped.sort((a, b) => {
      const timeCmp = Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
      if (Number.isFinite(timeCmp) && timeCmp !== 0) return timeCmp;
      return b.id.localeCompare(a.id);
    });
  }

  async getTransactionDetail(
    transactionId: string
  ): Promise<TransactionDetailViewModel | null> {
    const firestore = requireFirestoreDb();
    const safeId = sanitizeId(transactionId, 'transactionId');
    const path = userPath(this.uid, 'transactions', safeId);
    try {
      const snap = await getDoc(
        doc(firestore, 'users', this.uid, 'transactions', safeId)
      );
      if (!snap.exists()) return null;
      const t = snap.data();
      const mapped = mapRawTransactionsToDomain([
        {
          id: snap.id,
          referenceCode: t.referenceCode,
          accountId: t.accountId,
          accountName: t.accountName,
          spaceType: t.spaceType,
          businessSpaceId: t.businessSpaceId,
          activityId: t.activityId,
          direction: t.direction,
          entryKind: t.entryKind,
          amount: t.amount,
          currency: t.currency,
          category: t.category,
          label: t.label,
          channel: t.channel,
          status: t.status,
          origin: t.origin,
          reconciled: t.reconciled,
          attachmentName: t.attachmentName,
          transferGroupId: t.transferGroupId,
          reversalOfId: t.reversalOfId,
          occurredAt: t.occurredAt,
        },
      ])[0];
      return mapped ? toTransactionDetailView(mapped) : null;
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.GET, path);
    }
  }

  async createTransaction(input: CreateTransactionInput): Promise<TransactionEntry> {
    const firestore = requireFirestoreDb();
    const accountId = sanitizeId(input.accountId, 'accountId');
    const amount = roundMoney(Number(input.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new AppError('Le montant doit être strictement positif.', {
        code: 'VALIDATION',
      });
    }

    const occurredAt = input.occurredAt
      ? new Date(
          input.occurredAt.includes('T')
            ? input.occurredAt
            : `${input.occurredAt}T12:00:00Z`
        ).toISOString()
      : new Date().toISOString();

    const txId = createTechnicalId('tx');
    const path = userPath(this.uid, 'transactions', txId);

    try {
      return await runTransaction(firestore, async (tx) => {
        const accRef = doc(firestore, 'users', this.uid, 'accounts', accountId);
        const accSnap = await tx.get(accRef);
        if (!accSnap.exists()) {
          throw new AppError('Compte financier introuvable.', { code: 'NOT_FOUND' });
        }

        const acc = accSnap.data();
        if (acc.status === 'ARCHIVÉ') {
          throw new AppError(
            'Ce compte est archivé : aucune nouvelle écriture n’est autorisée.',
            { code: 'VALIDATION' }
          );
        }

        const spaceType = acc.spaceType as SpaceKind;
        const personalSpaceId =
          spaceType === 'PERSONAL' ? String(acc.personalSpaceId ?? '') : null;
        const businessSpaceId =
          spaceType === 'BUSINESS' ? String(acc.businessSpaceId ?? '') : null;
        const activityId =
          spaceType === 'BUSINESS' && acc.activityId ? String(acc.activityId) : null;
        const scopeId = spaceType === 'PERSONAL' ? personalSpaceId! : businessSpaceId!;

        const counterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          spaceType,
          scopeId,
          'NW',
          occurredAt
        );
        const nextSeq = counterState.currentSequence + 1;
        const referenceCode = formatCounterReference('NW', counterState.year, nextSeq);

        const prevBalance = Number(acc.computedBalance ?? 0);
        const nextBalance = roundMoney(
          input.direction === 'CREDIT' ? prevBalance + amount : prevBalance - amount
        );

        const entryKind = input.direction === 'CREDIT' ? 'INCOME' : 'EXPENSE';
        const category = clampText(input.category, BLUEPRINT_LIMITS.CATEGORY_MAX);
        const label = clampText(input.label, BLUEPRINT_LIMITS.TX_LABEL_MAX);
        const attachmentName = clampOptionalText(
          input.attachmentName ?? null,
          BLUEPRINT_LIMITS.ATTACHMENT_MAX
        );
        const accountName = clampText(String(acc.name), BLUEPRINT_LIMITS.LABEL_MAX);
        const currency = acc.currency as CurrencyCode;

        writeCounterSequenceInTransaction(tx, this.uid, counterState, nextSeq);

        tx.set(doc(firestore, 'users', this.uid, 'transactions', txId), {
          id: txId,
          userId: this.uid,
          referenceCode,
          accountId,
          accountName,
          spaceType,
          personalSpaceId,
          businessSpaceId,
          activityId,
          direction: input.direction,
          entryKind,
          amount,
          currency,
          category,
          label,
          channel: input.channel,
          status: 'VALIDATED',
          origin: 'Saisie manuelle',
          reconciled: false,
          attachmentName,
          transferGroupId: null,
          reversalOfId: null,
          occurredAt,
          createdAt: serverTimestamp(),
        });

        tx.update(accRef, {
          computedBalance: nextBalance,
          updatedAt: serverTimestamp(),
        });

        return {
          id: txId,
          referenceCode,
          accountId,
          accountName,
          spaceType,
          businessSpaceId,
          activityId,
          direction: input.direction,
          entryKind,
          amount,
          currency,
          category,
          label,
          channel: input.channel,
          status: 'VALIDATED',
          origin: 'Saisie manuelle',
          reconciled: false,
          attachmentName: attachmentName ?? undefined,
          transferGroupId: null,
          reversalOfId: null,
          occurredAt,
        };
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async createTransfer(
    input: CreateTransferInput
  ): Promise<RawApiTransferResultDto> {
    const firestore = requireFirestoreDb();
    const sourceAccountId = sanitizeId(input.sourceAccountId, 'sourceAccountId');
    const targetAccountId = sanitizeId(input.targetAccountId, 'targetAccountId');
    if (sourceAccountId === targetAccountId) {
      throw new AppError(
        'Le compte à débiter et le compte à créditer doivent être différents.',
        { code: 'VALIDATION' }
      );
    }

    const amount = roundMoney(Number(input.amount));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new AppError('Le montant du transfert doit être strictement positif.', {
        code: 'VALIDATION',
      });
    }

    const transferGroupId = createTechnicalId('trf');
    const debitTxId = createTechnicalId('tx-d');
    const creditTxId = createTechnicalId('tx-c');
    const nowIso = new Date().toISOString();
    const label = clampText(input.label, BLUEPRINT_LIMITS.TX_LABEL_MAX);
    const path = userPath(this.uid, 'transfers', transferGroupId);

    try {
      return await runTransaction(firestore, async (tx) => {
        const srcRef = doc(firestore, 'users', this.uid, 'accounts', sourceAccountId);
        const tgtRef = doc(firestore, 'users', this.uid, 'accounts', targetAccountId);
        const [srcSnap, tgtSnap] = await Promise.all([tx.get(srcRef), tx.get(tgtRef)]);

        if (!srcSnap.exists() || !tgtSnap.exists()) {
          throw new AppError('Compte source ou destination introuvable.', {
            code: 'NOT_FOUND',
          });
        }

        const src = srcSnap.data();
        const tgt = tgtSnap.data();
        if (src.status === 'ARCHIVÉ' || tgt.status === 'ARCHIVÉ') {
          throw new AppError(
            'Impossible d’effectuer un transfert impliquant un compte archivé.',
            { code: 'VALIDATION' }
          );
        }
        if (src.currency !== tgt.currency) {
          throw new AppError(
            `Les transferts doivent être mono-devise (${String(src.currency)} vs ${String(tgt.currency)}).`,
            { code: 'VALIDATION' }
          );
        }

        const srcBalance = Number(src.computedBalance ?? 0);
        if (srcBalance < amount) {
          throw new AppError(
            `Solde insuffisant sur « ${String(src.name)} » pour effectuer ce transfert.`,
            { code: 'VALIDATION' }
          );
        }

        const srcSpaceType = src.spaceType as SpaceKind;
        const tgtSpaceType = tgt.spaceType as SpaceKind;
        const srcScopeId =
          srcSpaceType === 'PERSONAL'
            ? String(src.personalSpaceId ?? '')
            : String(src.businessSpaceId ?? '');
        const tgtScopeId =
          tgtSpaceType === 'PERSONAL'
            ? String(tgt.personalSpaceId ?? '')
            : String(tgt.businessSpaceId ?? '');

        const sameScope = srcSpaceType === tgtSpaceType && srcScopeId === tgtScopeId;

        const trfCounterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          srcSpaceType,
          srcScopeId,
          'TRF',
          nowIso
        );
        const srcNwCounterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          srcSpaceType,
          srcScopeId,
          'NW',
          nowIso
        );
        const tgtNwCounterState = sameScope
          ? null
          : await readCounterInTransaction(
              tx,
              firestore,
              this.uid,
              tgtSpaceType,
              tgtScopeId,
              'NW',
              nowIso
            );

        const nextTrfSeq = trfCounterState.currentSequence + 1;
        const transferReference = formatCounterReference(
          'TRF',
          trfCounterState.year,
          nextTrfSeq
        );

        const debitNwSeq = srcNwCounterState.currentSequence + 1;
        const debitReferenceCode = formatCounterReference(
          'NW',
          srcNwCounterState.year,
          debitNwSeq
        );

        const creditNwSeq = sameScope
          ? debitNwSeq + 1
          : tgtNwCounterState!.currentSequence + 1;
        const creditReferenceCode = formatCounterReference(
          'NW',
          sameScope ? srcNwCounterState.year : tgtNwCounterState!.year,
          creditNwSeq
        );

        // Writes strictly after all reads
        writeCounterSequenceInTransaction(tx, this.uid, trfCounterState, nextTrfSeq);
        if (sameScope) {
          writeCounterSequenceInTransaction(tx, this.uid, srcNwCounterState, creditNwSeq);
        } else {
          writeCounterSequenceInTransaction(tx, this.uid, srcNwCounterState, debitNwSeq);
          writeCounterSequenceInTransaction(tx, this.uid, tgtNwCounterState!, creditNwSeq);
        }

        const currency = src.currency as CurrencyCode;
        const originText = clampText(`Transfert lié (${transferReference})`, 160);

        tx.set(doc(firestore, 'users', this.uid, 'transactions', debitTxId), {
          id: debitTxId,
          userId: this.uid,
          referenceCode: debitReferenceCode,
          accountId: sourceAccountId,
          accountName: clampText(String(src.name), BLUEPRINT_LIMITS.LABEL_MAX),
          spaceType: srcSpaceType,
          personalSpaceId: srcSpaceType === 'PERSONAL' ? srcScopeId : null,
          businessSpaceId: srcSpaceType === 'BUSINESS' ? srcScopeId : null,
          activityId: srcSpaceType === 'BUSINESS' ? (src.activityId ?? null) : null,
          direction: 'DEBIT',
          entryKind: 'TRANSFER',
          amount,
          currency,
          category: 'Transfert interne',
          label: clampText(
            `${label} (Sortie vers ${String(tgt.name)})`,
            BLUEPRINT_LIMITS.TX_LABEL_MAX
          ),
          channel: 'MANUAL',
          status: 'VALIDATED',
          origin: originText,
          reconciled: true,
          attachmentName: null,
          transferGroupId,
          reversalOfId: null,
          occurredAt: nowIso,
          createdAt: serverTimestamp(),
        });

        tx.set(doc(firestore, 'users', this.uid, 'transactions', creditTxId), {
          id: creditTxId,
          userId: this.uid,
          referenceCode: creditReferenceCode,
          accountId: targetAccountId,
          accountName: clampText(String(tgt.name), BLUEPRINT_LIMITS.LABEL_MAX),
          spaceType: tgtSpaceType,
          personalSpaceId: tgtSpaceType === 'PERSONAL' ? tgtScopeId : null,
          businessSpaceId: tgtSpaceType === 'BUSINESS' ? tgtScopeId : null,
          activityId: tgtSpaceType === 'BUSINESS' ? (tgt.activityId ?? null) : null,
          direction: 'CREDIT',
          entryKind: 'TRANSFER',
          amount,
          currency,
          category: 'Transfert interne',
          label: clampText(
            `${label} (Entrée depuis ${String(src.name)})`,
            BLUEPRINT_LIMITS.TX_LABEL_MAX
          ),
          channel: 'MANUAL',
          status: 'VALIDATED',
          origin: originText,
          reconciled: true,
          attachmentName: null,
          transferGroupId,
          reversalOfId: null,
          occurredAt: nowIso,
          createdAt: serverTimestamp(),
        });

        tx.set(doc(firestore, 'users', this.uid, 'transfers', transferGroupId), {
          id: transferGroupId,
          userId: this.uid,
          transferGroupId,
          transferReference,
          sourceAccountId,
          targetAccountId,
          amount,
          currency,
          label,
          debitTransactionId: debitTxId,
          creditTransactionId: creditTxId,
          debitReferenceCode,
          creditReferenceCode,
          occurredAt: nowIso,
          createdAt: serverTimestamp(),
        });

        tx.update(srcRef, {
          computedBalance: roundMoney(srcBalance - amount),
          updatedAt: serverTimestamp(),
        });
        tx.update(tgtRef, {
          computedBalance: roundMoney(Number(tgt.computedBalance ?? 0) + amount),
          updatedAt: serverTimestamp(),
        });

        return {
          transferGroupId,
          entriesCount: 2,
          transferReference,
          debitReferenceCode,
          creditReferenceCode,
        };
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async createCompensation(
    input: CreateCompensationInput
  ): Promise<{ id: string; reversalOfId: string }> {
    const firestore = requireFirestoreDb();
    const originalTransactionId = sanitizeId(
      input.originalTransactionId,
      'originalTransactionId'
    );
    const compId = createTechnicalId('tx-comp');
    const nowIso = new Date().toISOString();
    const path = userPath(this.uid, 'transactions', compId);

    try {
      return await runTransaction(firestore, async (tx) => {
        const origRef = doc(
          firestore,
          'users',
          this.uid,
          'transactions',
          originalTransactionId
        );
        const origSnap = await tx.get(origRef);
        if (!origSnap.exists()) {
          throw new AppError('Écriture d’origine introuvable.', { code: 'NOT_FOUND' });
        }

        const orig = origSnap.data();
        if (orig.entryKind === 'COMPENSATION' || orig.reversalOfId) {
          throw new AppError(
            'Une écriture compensatoire ne peut pas être compensée à nouveau.',
            { code: 'VALIDATION' }
          );
        }

        const accountId = sanitizeId(String(orig.accountId), 'accountId');
        const accRef = doc(firestore, 'users', this.uid, 'accounts', accountId);
        const accSnap = await tx.get(accRef);
        if (!accSnap.exists()) {
          throw new AppError('Compte associé introuvable.', { code: 'NOT_FOUND' });
        }
        const acc = accSnap.data();
        if (acc.status === 'ARCHIVÉ') {
          throw new AppError(
            'Impossible de compenser une écriture sur un compte archivé.',
            { code: 'VALIDATION' }
          );
        }

        const spaceType = orig.spaceType as SpaceKind;
        const scopeId =
          spaceType === 'PERSONAL'
            ? String(orig.personalSpaceId ?? acc.personalSpaceId ?? '')
            : String(orig.businessSpaceId ?? acc.businessSpaceId ?? '');

        const counterState = await readCounterInTransaction(
          tx,
          firestore,
          this.uid,
          spaceType,
          scopeId,
          'NW',
          nowIso
        );
        const nextSeq = counterState.currentSequence + 1;
        const referenceCode = formatCounterReference('NW', counterState.year, nextSeq);

        const nextDirection = orig.direction === 'CREDIT' ? 'DEBIT' : 'CREDIT';
        const amount = roundMoney(Number(orig.amount));
        const prevBalance = Number(acc.computedBalance ?? 0);
        const nextBalance = roundMoney(
          nextDirection === 'CREDIT' ? prevBalance + amount : prevBalance - amount
        );

        writeCounterSequenceInTransaction(tx, this.uid, counterState, nextSeq);

        tx.set(doc(firestore, 'users', this.uid, 'transactions', compId), {
          id: compId,
          userId: this.uid,
          referenceCode,
          accountId,
          accountName: clampText(String(orig.accountName ?? acc.name), BLUEPRINT_LIMITS.LABEL_MAX),
          spaceType,
          personalSpaceId: spaceType === 'PERSONAL' ? scopeId : null,
          businessSpaceId: spaceType === 'BUSINESS' ? scopeId : null,
          activityId: spaceType === 'BUSINESS' ? (orig.activityId ?? null) : null,
          direction: nextDirection,
          entryKind: 'COMPENSATION',
          amount,
          currency: orig.currency,
          category: 'Ajustement / Correction',
          label: clampText(
            `Écriture compensatoire — ${String(orig.label)}`,
            BLUEPRINT_LIMITS.TX_LABEL_MAX
          ),
          channel: 'MANUAL',
          status: 'VALIDATED',
          origin: clampText(
            `Compensation de ${String(orig.referenceCode ?? origSnap.id)}`,
            160
          ),
          reconciled: true,
          attachmentName: null,
          transferGroupId: null,
          reversalOfId: origSnap.id,
          occurredAt: nowIso,
          createdAt: serverTimestamp(),
        });

        tx.update(accRef, {
          computedBalance: nextBalance,
          updatedAt: serverTimestamp(),
        });

        return { id: compId, reversalOfId: origSnap.id };
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }
}
