import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  CheckCircle2,
  Download,
  Info,
  X,
} from 'lucide-react';
import type { FinancialAccount } from '../shared/types.ts';
import type { CreateTransferDto, TransferExecutionResult } from '../types/dto.ts';
import type { ValidationFieldErrors } from '../types/view-models.ts';
import { validateWithZod } from '../schemas/common.schema.ts';
import {
  isSameSpaceTransfer,
  transferStep1Schema,
  transferStep2Schema,
  validateTransferWithAccounts,
  type TransferFieldKey,
} from '../schemas/transactions.schema.ts';
import { formatMoney } from '../utils/format.ts';
import { downloadA5Pdf } from '../utils/pdf-document.ts';
import { getTransferUiSnapshot, saveTransferReceiptUi, subscribeTransferUi, clearTransferUi, type TransferReceiptUiData } from '../utils/transfer-intent-storage.ts';
import { useAsyncAction } from '../hooks/useAsyncAction.ts';
import { useModalDialogBehavior } from '../hooks/useModalDialogBehavior.ts';
import type {
  TransferIntentPersistenceContext,
  TransferIntentUiState,
} from '../hooks/useWorkspaceController.ts';
import {
  buildCanonicalTransferAttemptFingerprint,
  buildTransferIntentSpaceContext,
  classifyTransferFailure,
  createBrowserTransferIntentStorage,
  type PersistedTransferIntent,
} from '../utils/transfer-intent-storage.ts';

interface TransferWizardModalProps {
  open: boolean;
  ownerUid?: string;
  onClose: () => void;
  accounts: FinancialAccount[];
  onCreateTransfer: (payload: CreateTransferDto) => Promise<TransferExecutionResult>;
  transferIntentState?: TransferIntentUiState;
  onReconcileTransferIntent?: () => void;
  persistenceContext?: TransferIntentPersistenceContext;
}

interface TransferAttemptContext {
  transferGroupId: string;
  occurredAt: string;
  fingerprint: string;
}

const DEFAULT_TRANSFER_LABEL = 'Transfert interne de trésorerie';

function generateTransferGroupUuid(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    const uuid = cryptoApi.randomUUID();
    if (typeof uuid === 'string' && uuid.length > 0) {
      return uuid.toLowerCase();
    }
  }
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoApi.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error(
    'Impossible de générer une clé d’idempotence sécurisée (crypto.randomUUID indisponible).'
  );
}

function pickInitialAccountPair(accounts: FinancialAccount[]): {
  first: string;
  second: string;
} {
  const first = accounts[0]?.id ?? '';
  const second =
    accounts.find(
      (a) => a.id !== first && a.currency === accounts[0]?.currency
    )?.id ??
    accounts[1]?.id ??
    first;
  return { first, second };
}

export const TransferWizardModal: React.FC<TransferWizardModalProps> = ({
  open,
  ownerUid = 'anonymous',
  onClose,
  accounts,
  onCreateTransfer,
  transferIntentState,
  onReconcileTransferIntent,
  persistenceContext,
}) => {
  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.status !== 'ARCHIVÉ'),
    [accounts]
  );

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [sourceId, setSourceId] = useState<string>('');
  const [targetId, setTargetId] = useState<string>('');
  const [amountStr, setAmountStr] = useState<string>('');
  const [exchangeRateStr, setExchangeRateStr] = useState<string>('');
  const [feesStr, setFeesStr] = useState<string>('0');
  const [label, setLabel] = useState<string>('Transfert interne de trésorerie');
  const [fieldErrors, setFieldErrors] = useState<
    ValidationFieldErrors<TransferFieldKey>
  >({});

  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: "L'opération n'a pas abouti. Vérifiez les informations et réessayez.",
  });

  const [receiptData, setReceiptData] = useState<TransferReceiptUiData | null>(() => getTransferUiSnapshot(ownerUid).receipt);
  const attemptRef = useRef<TransferAttemptContext | null>(null);
  const prevOpenRef = useRef(false);
  const activeAccountsRef = useRef(activeAccounts);
  activeAccountsRef.current = activeAccounts;
  const userEditedDraftRef = useRef(false);

  const isControlledPersistence = transferIntentState !== undefined;
  const standaloneStorage = useMemo(
    () => persistenceContext?.storage ?? createBrowserTransferIntentStorage(),
    [persistenceContext?.storage]
  );
  const standaloneScope = useMemo(
    () => ({
      mode: persistenceContext?.mode ?? ('DEMO' as const),
      ownerUid: persistenceContext?.ownerUid ?? 'standalone',
      spaceKind: persistenceContext?.spaceKind ?? ('PERSONAL' as const),
      activeBusinessId: persistenceContext?.activeBusinessId ?? null,
      personalSpaceId: persistenceContext?.personalSpaceId ?? null,
      nowMs: persistenceContext?.nowMs,
    }),
    [
      persistenceContext?.activeBusinessId,
      persistenceContext?.mode,
      persistenceContext?.nowMs,
      persistenceContext?.ownerUid,
      persistenceContext?.personalSpaceId,
      persistenceContext?.spaceKind,
    ]
  );

  const loadStandaloneState = useMemo(
    () => (currentAccounts: FinancialAccount[]): TransferIntentUiState => {
      const loaded = standaloneStorage.loadActive({
        mode: standaloneScope.mode,
        ownerUid: standaloneScope.ownerUid,
        spaceKind: standaloneScope.spaceKind,
        activeBusinessId: standaloneScope.activeBusinessId,
        accounts: currentAccounts,
        nowMs: standaloneScope.nowMs,
      });
      if (loaded.status === 'UNAVAILABLE') {
        return {
          status: 'UNAVAILABLE',
          intent: null,
          message: loaded.message,
          storageAvailable: false,
        };
      }
      if (loaded.status === 'CORRUPTED') {
        return {
          status: 'CORRUPTED',
          intent: null,
          message: loaded.message,
          storageAvailable: true,
        };
      }
      if (loaded.status === 'EXPIRED') {
        return {
          status: 'EXPIRED',
          intent: loaded.intent,
          message: loaded.message,
          storageAvailable: true,
        };
      }
      if (loaded.status === 'CONFLICT') {
        return {
          status: 'CONFLICT',
          intent: loaded.intent,
          message: loaded.message,
          storageAvailable: true,
        };
      }
      if (loaded.status === 'RESTORED') {
        return {
          status: 'RESTORED',
          intent: loaded.intent,
          message: loaded.message,
          storageAvailable: true,
        };
      }
      return {
        status: 'NONE',
        intent: null,
        message: null,
        storageAvailable: true,
      };
    },
    [standaloneScope, standaloneStorage]
  );

  const [standaloneIntentState, setStandaloneIntentState] =
    useState<TransferIntentUiState>(() => ({
      status: 'NONE',
      intent: null,
      message: null,
      storageAvailable: true,
    }));

  const effectiveIntentState = isControlledPersistence
    ? transferIntentState!
    : standaloneIntentState;

  const applyRestoredIntentToWizard = useMemo(
    () => (intent: PersistedTransferIntent) => {
      attemptRef.current = {
        transferGroupId: intent.transferGroupId,
        occurredAt: intent.occurredAt,
        fingerprint: intent.fingerprint,
      };
      userEditedDraftRef.current = false;
      setSourceId(intent.payload.sourceAccountId);
      setTargetId(intent.payload.targetAccountId);
      setAmountStr(String(intent.payload.amount));
      setLabel(intent.payload.label);
      setExchangeRateStr(
        intent.payload.exchangeRate && intent.payload.exchangeRate !== 1
          ? String(intent.payload.exchangeRate)
          : ''
      );
      setFeesStr(
        intent.payload.fees !== undefined ? String(intent.payload.fees) : '0'
      );
      setReceiptData(null);
      setFieldErrors({});
      clearError();
      setStep(3);
    },
    [clearError]
  );

  useEffect(() => subscribeTransferUi(() => {
    const savedReceipt = getTransferUiSnapshot(ownerUid).receipt;
    if (savedReceipt) {
      setReceiptData(savedReceipt);
      setStep(4);
    }
  }), [ownerUid]);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (!wasOpen && open) {
      userEditedDraftRef.current = false;
      clearError();
      setFieldErrors({});
      const savedReceipt = getTransferUiSnapshot(ownerUid).receipt;
      if (savedReceipt) {
        setReceiptData(savedReceipt);
        setStep(4);
        return;
      }
      setReceiptData(null);

      const currentIntentState = isControlledPersistence
        ? transferIntentState!
        : loadStandaloneState(activeAccountsRef.current);

      if (!isControlledPersistence) {
        setStandaloneIntentState(currentIntentState);
      }

      if (
        (currentIntentState.status === 'RESTORED' ||
          currentIntentState.status === 'CONFLICT') &&
        currentIntentState.intent
      ) {
        applyRestoredIntentToWizard(currentIntentState.intent);
        return;
      }

      attemptRef.current = null;
      setStep(1);
      const { first, second } = pickInitialAccountPair(activeAccountsRef.current);
      setSourceId(first);
      setTargetId(second);
      setAmountStr('');
      setExchangeRateStr('');
      setFeesStr('0');
      setLabel(DEFAULT_TRANSFER_LABEL);
      return;
    }

    if (wasOpen && !open) {
      clearTransferUi(ownerUid);
      // Fermeture de la modale : on réinitialise l'état visuel local sans jamais supprimer une intention non résolue dans sessionStorage.
      userEditedDraftRef.current = false;
      attemptRef.current = null;
      setStep(1);
      clearError();
      setFieldErrors({});
      setReceiptData(null);
      setSourceId('');
      setTargetId('');
      setAmountStr('');
      setExchangeRateStr('');
      setFeesStr('0');
      setLabel(DEFAULT_TRANSFER_LABEL);
    }
  }, [
    open,
    clearError,
    isControlledPersistence,
    transferIntentState,
    loadStandaloneState,
    applyRestoredIntentToWizard,
  ]);

  // Si les comptes ou l'état de restauration arrivent juste après l'ouverture de la modale, restaurer l'intention si l'utilisateur n'a pas saisi d'autre opération.
  useEffect(() => {
    if (!open || step === 4 || receiptData !== null || userEditedDraftRef.current) {
      return;
    }
    if (
      (effectiveIntentState.status === 'RESTORED' ||
        effectiveIntentState.status === 'CONFLICT') &&
      effectiveIntentState.intent &&
      attemptRef.current?.transferGroupId !==
        effectiveIntentState.intent.transferGroupId
    ) {
      applyRestoredIntentToWizard(effectiveIntentState.intent);
    }
  }, [
    open,
    step,
    receiptData,
    effectiveIntentState,
    applyRestoredIntentToWizard,
  ]);

  useEffect(() => {
    if (!open || step === 4 || receiptData !== null) return;
    if (activeAccounts.length === 0) return;

    const hasValidSource = activeAccounts.some((a) => a.id === sourceId);
    const hasValidTarget = activeAccounts.some((a) => a.id === targetId);
    if (hasValidSource && hasValidTarget) return;

    const defaults = pickInitialAccountPair(activeAccounts);
    const nextSource = hasValidSource ? sourceId : defaults.first;
    if (!hasValidSource) {
      setSourceId(defaults.first);
    }
    if (!hasValidTarget) {
      const sourceCurrency = activeAccounts.find(
        (a) => a.id === nextSource
      )?.currency;
      const fallbackTarget =
        activeAccounts.find(
          (a) => a.id !== nextSource && a.currency === sourceCurrency
        )?.id ??
        activeAccounts.find((a) => a.id !== nextSource)?.id ??
        defaults.second;
      setTargetId(fallbackTarget);
    }
  }, [open, activeAccounts, sourceId, targetId, step, receiptData]);

  const handleSafeClose = () => {
    if (submitting) return;
    clearTransferUi(ownerUid);
    clearError();
    setFieldErrors({});
    onClose();
  };

  const handleManualReconcile = () => {
    if (submitting) return;
    if (isControlledPersistence) {
      onReconcileTransferIntent?.();
    } else {
      if (effectiveIntentState.status === 'CORRUPTED') {
        standaloneStorage.clearCorruptedKey(
          standaloneScope.mode,
          standaloneScope.ownerUid
        );
      } else if (effectiveIntentState.intent) {
        standaloneStorage.removeIntent({
          mode: standaloneScope.mode,
          ownerUid: standaloneScope.ownerUid,
          transferGroupId: effectiveIntentState.intent.transferGroupId,
        });
      }
      setStandaloneIntentState(loadStandaloneState(activeAccounts));
    }
    userEditedDraftRef.current = false;
    attemptRef.current = null;
    clearError();
    setFieldErrors({});
    const { first, second } = pickInitialAccountPair(activeAccounts);
    setSourceId(first);
    setTargetId(second);
    setAmountStr('');
    setExchangeRateStr('');
    setFeesStr('0');
    setLabel(DEFAULT_TRANSFER_LABEL);
    setStep(1);
  };

  const markDraftExplicitlyEdited = () => {
    userEditedDraftRef.current = true;
    const prevAttemptId = attemptRef.current?.transferGroupId;
    attemptRef.current = null;
    // Si l'utilisateur édite explicitement les paramètres métier à l'étape 1/2 pour préparer une autre opération,
    // on ne réutilise jamais l'ancienne clé d'idempotence.
    if (
      prevAttemptId &&
      effectiveIntentState.status === 'RESTORED' &&
      effectiveIntentState.intent?.transferGroupId === prevAttemptId
    ) {
      if (isControlledPersistence) {
        onReconcileTransferIntent?.();
      } else {
        standaloneStorage.removeIntent({
          mode: standaloneScope.mode,
          ownerUid: standaloneScope.ownerUid,
          transferGroupId: prevAttemptId,
        });
        setStandaloneIntentState(loadStandaloneState(activeAccounts));
      }
    }
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open,
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
  });

  if (!open) return null;

  const sourceAcc = activeAccounts.find((a) => a.id === sourceId) ?? null;
  const targetAcc = activeAccounts.find((a) => a.id === targetId) ?? null;
  const sameSpace =
    sourceAcc && targetAcc ? isSameSpaceTransfer(sourceAcc, targetAcc) : true;
  const isInterSpaceMultiCurrency = Boolean(
    sourceAcc && targetAcc && !sameSpace && sourceAcc.currency !== targetAcc.currency
  );
  const parsedAmount = Number(amountStr) || 0;
  const parsedRate = isInterSpaceMultiCurrency
    ? Number(exchangeRateStr.replace(',', '.')) || 0
    : 1;
  const parsedFees = isInterSpaceMultiCurrency
    ? Number(feesStr.replace(',', '.')) || 0
    : 0;
  const estimatedTargetAmount = Number((parsedAmount * parsedRate).toFixed(2));

  const clearFieldError = (field: TransferFieldKey) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  // A persisted CONFLICT may be retried only with its exact restored
  // payload. Controller/storage fingerprint checks keep changed requests blocked.
  const isHardBlockedByPersistence =
    (effectiveIntentState.status === 'CONFLICT' && !effectiveIntentState.intent) ||
    effectiveIntentState.status === 'EXPIRED' ||
    effectiveIntentState.status === 'CORRUPTED' ||
    effectiveIntentState.status === 'UNAVAILABLE' ||
    !effectiveIntentState.storageAvailable;

  const handleSwap = () => {
    if (isHardBlockedByPersistence) return;
    markDraftExplicitlyEdited();
    setError(null);
    setFieldErrors({});
    setSourceId(targetId);
    setTargetId(sourceId);
  };

  const handleNextFromStep1 = () => {
    setError(null);
    setFieldErrors({});
    const step1Result = validateWithZod<typeof transferStep1Schema, TransferFieldKey>(
      transferStep1Schema,
      {
        sourceAccountId: sourceId,
        targetAccountId: targetId,
      }
    );
    if (!step1Result.ok) {
      setFieldErrors(step1Result.fieldErrors);
      setError(step1Result.message);
      return;
    }

    if (!sourceAcc || !targetAcc) {
      setError('Veuillez sélectionner deux comptes actifs.');
      return;
    }

    // Transfert interne (même espace) : même devise obligatoire.
    // Transfert interespaces (espaces différents) : devises différentes autorisées avec taux de change à l'étape 2.
    if (isSameSpaceTransfer(sourceAcc, targetAcc) && sourceAcc.currency !== targetAcc.currency) {
      const msg = `Les transferts internes au sein d’un même espace exigent des comptes dans la même devise (${sourceAcc.currency} et ${targetAcc.currency}).`;
      setFieldErrors({ targetAccountId: msg });
      setError(msg);
      return;
    }
    setStep(2);
  };

  const handleNextFromStep2 = () => {
    setError(null);
    setFieldErrors({});
    const step2Result = validateWithZod<typeof transferStep2Schema, TransferFieldKey>(
      transferStep2Schema,
      {
        amount: amountStr,
        label,
        exchangeRate: isInterSpaceMultiCurrency ? exchangeRateStr : undefined,
        fees: isInterSpaceMultiCurrency ? feesStr : '0',
      }
    );
    if (!step2Result.ok) {
      setFieldErrors(step2Result.fieldErrors);
      setError(step2Result.message);
      return;
    }

    const fullValidation = validateTransferWithAccounts(
      {
        sourceAccountId: sourceId,
        targetAccountId: targetId,
        amount: step2Result.data.amount,
        label: step2Result.data.label,
        exchangeRate: isInterSpaceMultiCurrency
          ? step2Result.data.exchangeRate
          : undefined,
        fees: isInterSpaceMultiCurrency ? step2Result.data.fees : 0,
      },
      activeAccounts,
      { checkClientBalance: true }
    );
    if (!fullValidation.ok) {
      setFieldErrors(fullValidation.fieldErrors);
      setError(fullValidation.message);
      return;
    }
    setStep(3);
  };

  const handleConfirmTransfer = async () => {
    if (!sourceAcc || !targetAcc || submitting) return;
    if (isHardBlockedByPersistence) {
      setError(
        effectiveIntentState.message ||
          'Cette opération est bloquée en attente de réconciliation.'
      );
      return;
    }
    setFieldErrors({});

    const preValidation = validateTransferWithAccounts(
      {
        sourceAccountId: sourceAcc.id,
        targetAccountId: targetAcc.id,
        amount: amountStr,
        label,
        exchangeRate: isInterSpaceMultiCurrency ? exchangeRateStr : undefined,
        fees: isInterSpaceMultiCurrency ? feesStr : 0,
      },
      activeAccounts,
      { checkClientBalance: false }
    );
    if (!preValidation.ok) {
      setFieldErrors(preValidation.fieldErrors);
      setError(preValidation.message);
      return;
    }

    const existingAttempt = attemptRef.current;
    const tentativeOccurredAt =
      existingAttempt?.occurredAt ?? new Date().toISOString();
    const tentativeGroupId =
      existingAttempt?.transferGroupId ?? generateTransferGroupUuid();

    const candidateDto: CreateTransferDto = {
      ...preValidation.data,
      transferGroupId: tentativeGroupId,
      occurredAt: tentativeOccurredAt,
    };
    const fingerprint = buildCanonicalTransferAttemptFingerprint(
      candidateDto,
      candidateDto
    );
    const isRetrySameOperation =
      existingAttempt !== null && existingAttempt.fingerprint === fingerprint;

    // Sur première tentative d'une nouvelle intention, on conserve la pré-validation client de solde.
    // Sur rejeu d'une même tentative (ex. réponse perdue), on laisse le serveur trancher idempotemment.
    if (!isRetrySameOperation) {
      const firstAttemptValidation = validateTransferWithAccounts(
        {
          sourceAccountId: sourceAcc.id,
          targetAccountId: targetAcc.id,
          amount: amountStr,
          label,
          exchangeRate: isInterSpaceMultiCurrency ? exchangeRateStr : undefined,
          fees: isInterSpaceMultiCurrency ? feesStr : 0,
        },
        activeAccounts,
        { checkClientBalance: true }
      );
      if (!firstAttemptValidation.ok) {
        setFieldErrors(firstAttemptValidation.fieldErrors);
        setError(firstAttemptValidation.message);
        return;
      }
    }

    const activeAttempt: TransferAttemptContext = isRetrySameOperation
      ? existingAttempt
      : {
          transferGroupId:
            existingAttempt !== null ? generateTransferGroupUuid() : tentativeGroupId,
          occurredAt:
            existingAttempt !== null ? new Date().toISOString() : tentativeOccurredAt,
          fingerprint: '',
        };

    const transferPayload: CreateTransferDto = {
      ...preValidation.data,
      transferGroupId: activeAttempt.transferGroupId,
      occurredAt: activeAttempt.occurredAt,
    };
    const finalFingerprint = buildCanonicalTransferAttemptFingerprint(
      transferPayload,
      transferPayload
    );
    activeAttempt.fingerprint = finalFingerprint;
    attemptRef.current = activeAttempt;
    userEditedDraftRef.current = false;

    if (!isControlledPersistence) {
      const saveRes = standaloneStorage.saveInitiated({
        mode: standaloneScope.mode,
        ownerUid: standaloneScope.ownerUid,
        spaceContext: buildTransferIntentSpaceContext({
          mode: standaloneScope.mode,
          spaceKind: standaloneScope.spaceKind,
          activeBusinessId: standaloneScope.activeBusinessId,
          personalSpaceId: standaloneScope.personalSpaceId,
          accounts: activeAccounts,
          sourceAccountId: transferPayload.sourceAccountId,
          targetAccountId: transferPayload.targetAccountId,
        }),
        payload: transferPayload,
        fingerprint: finalFingerprint,
        nowMs: standaloneScope.nowMs,
      });
      if (!saveRes.ok) {
        setStandaloneIntentState(loadStandaloneState(activeAccounts));
        setError(saveRes.message);
        return;
      }
    }

    let caughtError: unknown = null;
    const result = await run(async () => {
      try {
        return await onCreateTransfer(transferPayload);
      } catch (err) {
        caughtError = err;
        throw err;
      }
    });

    if (result.ok) {
      const transferResult = result.data;
      const realReference =
        typeof transferResult?.transferGroupId === 'string'
          ? transferResult.transferGroupId.trim()
          : '';
      if (!realReference) {
        if (!isControlledPersistence) {
          standaloneStorage.markUncertain({
            mode: standaloneScope.mode,
            ownerUid: standaloneScope.ownerUid,
            transferGroupId: activeAttempt.transferGroupId,
            errorMessage:
              'Le transfert a été enregistré mais aucune référence de groupe valide n’a été retournée.',
            nowMs: standaloneScope.nowMs,
          });
          setStandaloneIntentState(loadStandaloneState(activeAccounts));
        }
        setError(
          'Le transfert a été enregistré mais aucune référence de groupe valide n’a été retournée.'
        );
        return;
      }

      // Clôture propre de la tentative confirmée : suppression sessionStorage et libération de la référence locale.
      if (!isControlledPersistence) {
        standaloneStorage.removeIntent({
          mode: standaloneScope.mode,
          ownerUid: standaloneScope.ownerUid,
          transferGroupId: activeAttempt.transferGroupId,
        });
        setStandaloneIntentState(loadStandaloneState(activeAccounts));
      }
      attemptRef.current = null;

      const srcAmount = transferPayload.sourceAmount ?? transferPayload.amount;
      const tgtAmount = transferPayload.targetAmount ?? transferPayload.amount;
      const feesVal = transferPayload.fees ?? 0;

      const hasSyncedSource =
        typeof transferResult.sourceBalanceAfter === 'number' &&
        Number.isFinite(transferResult.sourceBalanceAfter);
      const hasSyncedTarget =
        typeof transferResult.targetBalanceAfter === 'number' &&
        Number.isFinite(transferResult.targetBalanceAfter);
      const balancesSynced =
        transferResult.balancesSynced !== false &&
        hasSyncedSource &&
        hasSyncedTarget;

      const confirmedReceipt: TransferReceiptUiData = {
        reference: realReference,
        transferReference:
          typeof transferResult.transferReference === 'string' &&
          transferResult.transferReference.trim()
            ? transferResult.transferReference.trim()
            : null,
        debitReferenceCode:
          typeof transferResult.debitReferenceCode === 'string' &&
          transferResult.debitReferenceCode.trim()
            ? transferResult.debitReferenceCode.trim()
            : null,
        creditReferenceCode:
          typeof transferResult.creditReferenceCode === 'string' &&
          transferResult.creditReferenceCode.trim()
            ? transferResult.creditReferenceCode.trim()
            : null,
        date: new Intl.DateTimeFormat('fr-FR', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(activeAttempt.occurredAt)),
        sourceName: sourceAcc.name,
        targetName: targetAcc.name,
        sourceAmount: srcAmount,
        targetAmount: tgtAmount,
        sourceCurrency: transferPayload.sourceCurrency ?? sourceAcc.currency,
        targetCurrency: transferPayload.targetCurrency ?? targetAcc.currency,
        exchangeRate: transferPayload.exchangeRate ?? 1,
        fees: feesVal,
        isInterSpace: transferPayload.transferScope === 'INTER_SPACE',
        sourceAfter: balancesSynced ? transferResult.sourceBalanceAfter! : null,
        targetAfter: balancesSynced ? transferResult.targetBalanceAfter! : null,
        balancesSynced,
        label: transferPayload.label,
      };
      saveTransferReceiptUi(confirmedReceipt, ownerUid);
      setReceiptData(confirmedReceipt);
      setStep(4);
    } else if (!isControlledPersistence) {
      const failure = classifyTransferFailure(caughtError);
      if (failure.disposition === 'CONFLICT') {
        standaloneStorage.markConflict({
          mode: standaloneScope.mode,
          ownerUid: standaloneScope.ownerUid,
          transferGroupId: activeAttempt.transferGroupId,
          errorMessage: failure.message,
          nowMs: standaloneScope.nowMs,
        });
      } else if (failure.disposition === 'DEFINITIVE_REJECTION') {
        standaloneStorage.removeIntent({
          mode: standaloneScope.mode,
          ownerUid: standaloneScope.ownerUid,
          transferGroupId: activeAttempt.transferGroupId,
        });
        attemptRef.current = null;
      } else {
        standaloneStorage.markUncertain({
          mode: standaloneScope.mode,
          ownerUid: standaloneScope.ownerUid,
          transferGroupId: activeAttempt.transferGroupId,
          errorMessage: failure.message,
          nowMs: standaloneScope.nowMs,
        });
      }
      setStandaloneIntentState(loadStandaloneState(activeAccounts));
    }
  };

  const handleDownloadReceipt = () => {
    if (!receiptData) return;
    const reference = receiptData.transferReference ?? receiptData.reference;
    downloadA5Pdf(
      {
        kind: 'REÇU',
        title: receiptData.isInterSpace ? 'Reçu de transfert interespaces' : 'Reçu de transfert interne',
        reference,
        date: receiptData.date,
        status: 'Validée',
        issuerName: 'Nka Wari',
        issuerDetails: ['Votre argent. Votre maîtrise.'],
        recipientName: 'Titulaire des comptes',
        rows: [
          { label: 'Identifiant de l’opération', value: receiptData.reference },
          { label: 'Référence transfert', value: reference },
          { label: 'Écriture débit', value: receiptData.debitReferenceCode ?? 'Identifiant indisponible' },
          { label: 'Écriture crédit', value: receiptData.creditReferenceCode ?? 'Identifiant indisponible' },
          { label: 'Compte débité', value: receiptData.sourceName },
          { label: 'Compte crédité', value: receiptData.targetName },
          { label: 'Montant débité', value: formatMoney(receiptData.sourceAmount, receiptData.sourceCurrency) },
          ...(receiptData.sourceCurrency !== receiptData.targetCurrency
            ? [
                { label: 'Taux de change', value: `1 ${receiptData.sourceCurrency} = ${receiptData.exchangeRate} ${receiptData.targetCurrency}` },
                { label: 'Montant crédité', value: formatMoney(receiptData.targetAmount, receiptData.targetCurrency) },
              ]
            : []),
          { label: 'Frais', value: formatMoney(receiptData.fees, receiptData.sourceCurrency) },
          { label: 'Motif', value: receiptData.label },
          { label: 'Solde source après opération', value: receiptData.sourceAfter !== null ? formatMoney(receiptData.sourceAfter, receiptData.sourceCurrency) : 'Non disponible' },
          { label: 'Solde destination après opération', value: receiptData.targetAfter !== null ? formatMoney(receiptData.targetAfter, receiptData.targetCurrency) : 'Non disponible' },
        ],
        totalLabel: 'Montant transféré',
        totalValue: formatMoney(receiptData.sourceAmount, receiptData.sourceCurrency),
        totalColor: 'expense',
        footer: 'Document de suivi généré par Nka Wari. Conservez-le avec vos justificatifs.',
      },
      `recu-transfert-${reference}`
    );
  };

  const stepLabels = [
    'Sélection des comptes',
    'Montant du transfert',
    'Vérifier le transfert',
    'Confirmation & reçu',
  ];

  const fieldErrClass = 'mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/60 backdrop-blur-[2px] p-4 focus:outline-none"
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl overflow-hidden">
        {/* Header + Progress bar 1/4 -> 4/4 */}
        <div className="px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {step > 1 && step < 4 && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    clearError();
                    setFieldErrors({});
                    setStep((step - 1) as 1 | 2 | 3);
                  }}
                  className="p-1 rounded-lg text-[#667085] hover:text-[#172A3A] dark:text-[#AAB6C5] dark:hover:text-white disabled:opacity-40"
                  aria-label="Étape précédente"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}
              <div>
                <p className="text-[11px] font-medium text-[#176C89] dark:text-[#48A9C9]">
                  Étape {step}/4 · {stepLabels[step - 1]}
                </p>
                <h2
                  id={titleId}
                  className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
                >
                  Transfert entre comptes
                </h2>
              </div>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSafeClose}
              className="p-1.5 rounded-lg text-[#667085] hover:text-[#172A3A] dark:text-[#AAB6C5] dark:hover:text-white disabled:opacity-40"
              aria-label="Fermer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-4 gap-1.5 mt-3">
            {[1, 2, 3, 4].map((n) => (
              <div
                key={n}
                className={`h-1.5 rounded-full transition-colors ${
                  n <= step
                    ? 'bg-[#176C89] dark:bg-[#208AAE]'
                    : 'bg-[#E4E7EC] dark:bg-[#29384A]'
                }`}
              />
            ))}
          </div>
        </div>

        <div className="p-6 space-y-4">
          {effectiveIntentState.status === 'RESTORED' &&
            effectiveIntentState.intent &&
            step !== 4 && (
              <div
                data-testid="transfer-intent-recovery-banner"
                className="rounded-lg border border-[#B7791F]/35 bg-[#B7791F]/10 px-3.5 py-2.5 text-xs text-[#975A16] dark:text-[#E8B75D] space-y-1.5"
              >
                <p className="font-semibold">
                  Reprise sécurisée d’une tentative précédente
                </p>
                <p>
                  Une tentative précédente n’a pas encore reçu de confirmation serveur. La clé d’idempotence{' '}
                  <span className="font-mono-code font-semibold">
                    {effectiveIntentState.intent.transferGroupId}
                  </span>{' '}
                  est restaurée pour éviter tout doublon.
                </p>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleManualReconcile}
                  className="underline font-semibold hover:opacity-80 disabled:opacity-40"
                >
                  Abandonner la reprise (après vérification)
                </button>
              </div>
            )}

          {isHardBlockedByPersistence && step !== 4 && (
            <div
              role="alert"
              data-testid="transfer-intent-blocking-banner"
              className="rounded-lg border border-[#B9314F]/35 bg-[#B9314F]/10 px-3.5 py-3 text-xs text-[#B9314F] dark:text-[#F07891] space-y-2"
            >
              <p className="font-semibold">
                {effectiveIntentState.status === 'CONFLICT'
                  ? 'Conflit d’idempotence bloquant détecté'
                  : effectiveIntentState.status === 'EXPIRED'
                  ? 'Tentative de transfert expirée (> 7 jours)'
                  : effectiveIntentState.status === 'CORRUPTED'
                  ? 'Anomalie de persistance détectée dans sessionStorage'
                  : 'Persistance temporaire indisponible (sessionStorage bloqué)'}
              </p>
              <p>{effectiveIntentState.message}</p>
              {effectiveIntentState.intent && (
                <p className="font-mono-code text-[11px]">
                  Clé : {effectiveIntentState.intent.transferGroupId} · Date :{' '}
                  {effectiveIntentState.intent.occurredAt}
                </p>
              )}
              {(effectiveIntentState.status === 'CONFLICT' ||
                effectiveIntentState.status === 'EXPIRED' ||
                effectiveIntentState.status === 'CORRUPTED') && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleManualReconcile}
                  className="rounded-md border border-current/35 bg-white/80 dark:bg-[#172A3A] px-2.5 py-1 text-[11px] font-semibold hover:opacity-90"
                >
                  J’ai vérifié mon historique — réinitialiser la reprise
                </button>
              )}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]"
            >
              {error}
            </div>
          )}

          {step === 4 && receiptData ? (
            <div className="space-y-4">
              <div className="text-center py-2">
                <CheckCircle2 className="w-11 h-11 text-[#21845B] dark:text-[#55C99A] mx-auto" />
                <h3 className="font-display text-lg font-bold text-[#172A3A] dark:text-[#F8FAFC] mt-2">
                  Transfert enregistré
                </h3>
                <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
                  Référence : <span className="font-mono-code font-semibold">{receiptData.reference}</span> · {receiptData.date}
                </p>
              </div>

              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] p-4 space-y-2 text-xs">
                <div className="flex justify-between gap-3">
                  <span className="text-[#667085] dark:text-[#AAB6C5]">Référence transfert</span>
                  <span className="font-mono-code font-semibold text-right">
                    {receiptData.transferReference ?? 'Non attribuée (attente serveur)'}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#667085] dark:text-[#AAB6C5]">Écriture débit</span>
                  <span className="font-mono-code font-medium text-right">
                    {receiptData.debitReferenceCode ?? 'Non attribuée (attente serveur)'}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#667085] dark:text-[#AAB6C5]">Écriture crédit</span>
                  <span className="font-mono-code font-medium text-right">
                    {receiptData.creditReferenceCode ?? 'Non attribuée (attente serveur)'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085] dark:text-[#AAB6C5]">Départ</span>
                  <span className="font-semibold">{receiptData.sourceName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085] dark:text-[#AAB6C5]">Destination</span>
                  <span className="font-semibold">{receiptData.targetName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085] dark:text-[#AAB6C5]">Statut</span>
                  <span className="font-semibold text-[#21845B] dark:text-[#55C99A]">Validée</span>
                </div>
                <div className="border-t border-[#E4E7EC] dark:border-[#29384A] pt-2 flex justify-between gap-3">
                  <span className="text-[#667085] dark:text-[#AAB6C5]">Solde source après opération</span>
                  <span className="font-display font-bold tabular-nums text-right">
                    {receiptData.sourceAfter !== null
                      ? formatMoney(receiptData.sourceAfter, receiptData.sourceCurrency)
                      : 'En cours de synchronisation (non disponible)'}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-[#667085] dark:text-[#AAB6C5]">Solde destination après opération</span>
                  <span
                    className={`font-display font-bold tabular-nums text-right ${
                      receiptData.targetAfter !== null
                        ? 'text-[#21845B] dark:text-[#55C99A]'
                        : 'text-[#667085] dark:text-[#AAB6C5]'
                    }`}
                  >
                    {receiptData.targetAfter !== null
                      ? formatMoney(receiptData.targetAfter, receiptData.targetCurrency)
                      : 'En cours de synchronisation (non disponible)'}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleDownloadReceipt}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Télécharger le reçu
                </button>
                <button
                  type="button"
                  onClick={handleSafeClose}
                  className="px-5 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white"
                >
                  Terminer
                </button>
              </div>
            </div>
          ) : activeAccounts.length < 2 ? (
            <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
              Vous devez disposer d’au moins deux comptes actifs pour effectuer un transfert.
            </p>
          ) : (
            <>
              {step === 1 && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
                      Compte à débiter (Source)
                    </label>
                    <select
                      value={sourceId}
                      onChange={(e) => {
                        markDraftExplicitlyEdited();
                        setSourceId(e.target.value);
                        clearFieldError('sourceAccountId');
                      }}
                      className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-2.5 text-sm text-[#172A3A] dark:text-[#F8FAFC]"
                    >
                      {activeAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} — {formatMoney(a.computedBalance, a.currency)} ({a.spaceType === 'PERSONAL' ? 'Personnel' : 'Pro'})
                        </option>
                      ))}
                    </select>
                    {fieldErrors.sourceAccountId && (
                      <p className={fieldErrClass}>{fieldErrors.sourceAccountId}</p>
                    )}
                  </div>

                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={handleSwap}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-1.5 text-xs font-medium text-[#176C89] dark:text-[#48A9C9] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]"
                    >
                      <ArrowUpDown className="w-3.5 h-3.5" />
                      Inverser source et destination
                    </button>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
                      Compte à créditer (Destination)
                    </label>
                    <select
                      value={targetId}
                      onChange={(e) => {
                        markDraftExplicitlyEdited();
                        setTargetId(e.target.value);
                        clearFieldError('targetAccountId');
                      }}
                      className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-3 py-2.5 text-sm text-[#172A3A] dark:text-[#F8FAFC]"
                    >
                      {activeAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} — {formatMoney(a.computedBalance, a.currency)} ({a.spaceType === 'PERSONAL' ? 'Personnel' : 'Pro'})
                        </option>
                      ))}
                    </select>
                    {fieldErrors.targetAccountId && (
                      <p className={fieldErrClass}>{fieldErrors.targetAccountId}</p>
                    )}
                  </div>

                  <div className="flex justify-end gap-2 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
                    <button
                      type="button"
                      onClick={handleSafeClose}
                      className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold"
                    >
                      Annuler
                    </button>
                    <button
                      type="button"
                      disabled={isHardBlockedByPersistence}
                      onClick={handleNextFromStep1}
                      className="px-5 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
                    >
                      Continuer
                    </button>
                  </div>
                </div>
              )}

              {step === 2 && sourceAcc && targetAcc && (
                <div className="space-y-4">
                  <div className="rounded-xl bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A] p-4 text-center">
                    <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                      Disponible sur {sourceAcc.name} :{' '}
                      <strong className="text-[#172A3A] dark:text-[#F8FAFC] tabular-nums">
                        {formatMoney(sourceAcc.computedBalance, sourceAcc.currency)}
                      </strong>
                    </p>
                    <div className="mt-3 flex items-center justify-center gap-2">
                      <input
                        type="number"
                        min="1"
                        step="0.01"
                        autoFocus
                        value={amountStr}
                        onChange={(e) => {
                          markDraftExplicitlyEdited();
                          setAmountStr(e.target.value);
                          clearFieldError('amount');
                        }}
                        placeholder="0"
                        className="w-48 text-center font-display text-3xl font-bold bg-transparent border-b-2 border-[#208AAE] pb-1 text-[#172A3A] dark:text-[#F8FAFC] focus:outline-none tabular-nums"
                      />
                      <span className="font-display text-lg font-bold text-[#667085] dark:text-[#AAB6C5]">
                        {sourceAcc.currency === 'XOF' ? 'FCFA' : sourceAcc.currency}
                      </span>
                    </div>
                    {fieldErrors.amount && <p className={fieldErrClass}>{fieldErrors.amount}</p>}
                  </div>

                  {isInterSpaceMultiCurrency && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
                          Taux (1 {sourceAcc.currency} en {targetAcc.currency})
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={exchangeRateStr}
                          onChange={(e) => {
                            markDraftExplicitlyEdited();
                            setExchangeRateStr(e.target.value);
                            clearFieldError('exchangeRate');
                          }}
                          placeholder="Ex. 655.957 ou 0.001524"
                          className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm text-[#172A3A] dark:text-[#F8FAFC]"
                        />
                        {fieldErrors.exchangeRate && (
                          <p className={fieldErrClass}>{fieldErrors.exchangeRate}</p>
                        )}
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
                          Frais ({sourceAcc.currency})
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={feesStr}
                          onChange={(e) => {
                            markDraftExplicitlyEdited();
                            setFeesStr(e.target.value);
                            clearFieldError('fees');
                          }}
                          className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm text-[#172A3A] dark:text-[#F8FAFC]"
                        />
                        {fieldErrors.fees && <p className={fieldErrClass}>{fieldErrors.fees}</p>}
                      </div>
                      {parsedAmount > 0 && parsedRate > 0 && (
                        <p className="col-span-2 text-[11px] text-[#176C89] dark:text-[#48A9C9]">
                          Montant crédité estimé :{' '}
                          <strong className="tabular-nums">
                            {formatMoney(estimatedTargetAmount, targetAcc.currency)}
                          </strong>
                        </p>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5">
                      Motif du transfert
                    </label>
                    <input
                      value={label}
                      onChange={(e) => {
                        markDraftExplicitlyEdited();
                        setLabel(e.target.value);
                        clearFieldError('label');
                      }}
                      placeholder="Ex. Alimentation caisse ou Mobile Money"
                      className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm text-[#172A3A] dark:text-[#F8FAFC]"
                    />
                    {fieldErrors.label && <p className={fieldErrClass}>{fieldErrors.label}</p>}
                  </div>

                  <div className="flex justify-end gap-2 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
                    <button
                      type="button"
                      onClick={() => {
                        clearError();
                        setFieldErrors({});
                        setStep(1);
                      }}
                      className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold"
                    >
                      Retour
                    </button>
                    <button
                      type="button"
                      disabled={isHardBlockedByPersistence}
                      onClick={handleNextFromStep2}
                      className="px-5 py-2 rounded-lg bg-[#172A3A] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
                    >
                      Vérifier le transfert
                    </button>
                  </div>
                </div>
              )}

              {step === 3 && sourceAcc && targetAcc && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] p-4 space-y-2.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-[#667085] dark:text-[#AAB6C5]">De (source)</span>
                      <span className="font-semibold text-[#172A3A] dark:text-[#F8FAFC]">{sourceAcc.name}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#667085] dark:text-[#AAB6C5]">Vers (destination)</span>
                      <span className="font-semibold text-[#172A3A] dark:text-[#F8FAFC]">{targetAcc.name}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#667085] dark:text-[#AAB6C5]">Motif</span>
                      <span className="font-medium text-[#172A3A] dark:text-[#F8FAFC]">{label}</span>
                    </div>
                    <div className="border-t border-[#E4E7EC] dark:border-[#29384A] pt-2.5 flex justify-between">
                      <span className="text-[#667085] dark:text-[#AAB6C5]">
                        {isInterSpaceMultiCurrency ? 'Montant source' : 'Montant transféré'}
                      </span>
                      <span className="font-display font-bold tabular-nums text-[#172A3A] dark:text-[#F8FAFC]">
                        {formatMoney(parsedAmount, sourceAcc.currency)}
                      </span>
                    </div>
                    {isInterSpaceMultiCurrency && (
                      <>
                        <div className="flex justify-between">
                          <span className="text-[#667085] dark:text-[#AAB6C5]">Taux de change</span>
                          <span className="font-semibold tabular-nums text-[#172A3A] dark:text-[#F8FAFC]">
                            1 {sourceAcc.currency} = {parsedRate} {targetAcc.currency}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#667085] dark:text-[#AAB6C5]">Montant crédité</span>
                          <span className="font-display font-bold tabular-nums text-[#21845B] dark:text-[#55C99A]">
                            {formatMoney(estimatedTargetAmount, targetAcc.currency)}
                          </span>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between">
                      <span className="text-[#667085] dark:text-[#AAB6C5]">Frais Nka Wari</span>
                      <span className="font-semibold text-[#21845B] dark:text-[#55C99A] tabular-nums">
                        {formatMoney(parsedFees, sourceAcc.currency)}
                      </span>
                    </div>
                    <div className="flex justify-between pt-2 border-t border-[#E4E7EC] dark:border-[#29384A]">
                      <span className="font-semibold text-[#172A3A] dark:text-[#F8FAFC]">Montant débité</span>
                      <span className="font-display text-sm font-bold text-[#172A3A] dark:text-[#F8FAFC] tabular-nums">
                        {formatMoney(parsedAmount + parsedFees, sourceAcc.currency)}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-lg border border-[#208AAE]/30 bg-[#208AAE]/10 p-3 flex items-start gap-2.5 text-[11px] text-[#172A3A] dark:text-[#F8FAFC]">
                    <Info className="w-4 h-4 text-[#176C89] dark:text-[#48A9C9] shrink-0 mt-0.5" />
                    <p>
                      <strong>À savoir :</strong> Ce transfert est une écriture interne de Nka Wari (deux mouvements liés : débit et crédit). Il ne déclenche pas de mouvement bancaire ou Mobile Money externe automatique.
                    </p>
                  </div>

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      disabled={submitting || isHardBlockedByPersistence}
                      onClick={() => {
                        clearError();
                        setFieldErrors({});
                        setStep(2);
                      }}
                      className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold disabled:opacity-50"
                    >
                      Modifier
                    </button>
                    <button
                      type="button"
                      disabled={submitting || isHardBlockedByPersistence}
                      onClick={handleConfirmTransfer}
                      className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] text-xs font-semibold text-white disabled:opacity-50"
                    >
                      {submitting && (
                        <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
                      )}
                      {submitting ? 'Enregistrement...' : 'Confirmer le transfert'}
                    </button>
                  </div>
                </div>
              )}

            </>
          )}
        </div>
      </div>
    </div>
  );
};
