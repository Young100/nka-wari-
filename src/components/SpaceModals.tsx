import React, { useEffect, useRef, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import type {
  AccountKind,
  Activity,
  CurrencyCode,
  FinancialAccount,
  SpaceKind,
  TransactionChannel,
  TransactionDirection,
} from '../shared/types.ts';
import type { CreateTransferDto, TransferExecutionResult } from '../types/dto.ts';
import type { ValidationFieldErrors } from '../types/view-models.ts';
import { createAccountFormSchema } from '../schemas/accounts.schema.ts';
import { validateWithZod } from '../schemas/common.schema.ts';
import {
  CUSTOM_BUSINESS_SECTOR,
  DEFAULT_BUSINESS_SECTOR,
  createActivityFormSchema,
  createBusinessSpaceSchema,
} from '../schemas/spaces.schema.ts';
import { BusinessSectorField } from './BusinessSectorField.tsx';
import { createTransactionFormSchema } from '../schemas/transactions.schema.ts';
import { formatMoney } from '../utils/format.ts';
import { useAsyncAction } from '../hooks/useAsyncAction.ts';
import { useModalDialogBehavior } from '../hooks/useModalDialogBehavior.ts';
import type { TransferIntentUiState } from '../hooks/useWorkspaceController.ts';
import { TransferWizardModal } from './TransferWizardModal.tsx';
import { clearTransferUi, getTransferUiSnapshot, pinTransferUi, subscribeTransferUi } from '../utils/transfer-intent-storage.ts';

const toLocalDateTimeInput = (date = new Date()): string => {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return localDate.toISOString().slice(0, 16);
};

export type ModalKind =
  | null
  | 'new_business'
  | 'new_activity'
  | 'new_account'
  | 'new_transaction'
  | 'new_income'
  | 'new_expense'
  | 'new_transfer';

interface SpaceModalsProps {
  modal: ModalKind;
  onClose: () => void;
  ownerUid?: string;
  spaceType: SpaceKind;
  activeBusinessId: string | null;
  activeActivityId: string | null;
  activities: Activity[];
  accounts: FinancialAccount[];
  onCreateBusiness: (payload: {
    name: string;
    legalForm: string;
    ifuNumber: string;
    rccmNumber: string;
    activityName: string;
    sector: string;
  }) => Promise<void>;
  onCreateActivity: (payload: { code: string; name: string; sector: string }) => Promise<void>;
  onCreateAccount: (payload: {
    name: string;
    accountKind: AccountKind;
    providerName: string;
    currency: CurrencyCode;
    openingBalance: number;
    activityId?: string | null;
  }) => Promise<void>;
  onCreateTransaction: (payload: {
    idempotencyKey: string;
    accountId: string;
    direction: TransactionDirection;
    amount: number;
    category: string;
    label: string;
    channel: TransactionChannel;
    occurredAt?: string;
    attachmentName?: string;
  }) => Promise<void>;
  onCreateTransfer: (payload: CreateTransferDto) => Promise<TransferExecutionResult>;
  transferIntentState?: TransferIntentUiState;
  onReconcileTransferIntent?: () => void;
}

const EXPENSE_CATEGORIES = [
  'Alimentation',
  'Énergie & Eau',
  'Transport',
  'Santé & solidarité',
  'Logement & loyer',
  'Achats matières',
  'Fournitures & services',
  'Opération courante',
];

const INCOME_CATEGORIES = [
  'Revenus professionnels',
  'Ventes comptoir',
  'Encaissements clients',
  'Honoraires conseil',
  'Prestations transport',
  'Autre entrée',
];

export const SpaceModals: React.FC<SpaceModalsProps> = ({
  modal,
  onClose,
  ownerUid = 'anonymous',
  spaceType,
  activities,
  activeActivityId,
  accounts,
  onCreateBusiness,
  onCreateActivity,
  onCreateAccount,
  onCreateTransaction,
  onCreateTransfer,
  transferIntentState,
  onReconcileTransferIntent,
}) => {
  const {
    loading: submitting,
    error,
    setError,
    clearError,
    run,
  } = useAsyncAction({
    fallbackError: "L'opération n'a pas abouti. Vérifiez les informations et réessayez.",
  });

  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});

  // Keep the transfer wizard mounted if a route refresh clears the global modal state mid-request.
  const [transferModalPinned, setTransferModalPinned] = useState(() => getTransferUiSnapshot(ownerUid).pinned);

  useEffect(() => subscribeTransferUi(() => {
    setTransferModalPinned(getTransferUiSnapshot(ownerUid).pinned);
  }), [ownerUid]);

  const handleCreateTransfer = async (payload: CreateTransferDto) => {
    pinTransferUi(ownerUid);
    setTransferModalPinned(true);
    try {
      return await onCreateTransfer(payload);
    } catch (error) {
      clearTransferUi(ownerUid);
      setTransferModalPinned(false);
      throw error;
    }
  };

  const handleTransferModalClose = () => {
    clearTransferUi(ownerUid);
    setTransferModalPinned(false);
    onClose();
  };

  const [bizName, setBizName] = useState('');
  const [legalForm, setLegalForm] = useState('SARL');
  const [ifuNumber, setIfuNumber] = useState('');
  const [rccmNumber, setRccmNumber] = useState('');
  const [firstActivityName, setFirstActivityName] = useState('');
  const [firstActivitySector, setFirstActivitySector] = useState(DEFAULT_BUSINESS_SECTOR);
  const [firstActivityCustomSector, setFirstActivityCustomSector] = useState('');

  const [actCode, setActCode] = useState('');
  const [actName, setActName] = useState('');
  const [actSector, setActSector] = useState('');

  const [accName, setAccName] = useState('');
  const [accKind, setAccKind] = useState<AccountKind>('ORANGE_MONEY');
  const [accProvider, setAccProvider] = useState('Orange Money BF (Saisie manuelle)');
  const [accCurrency, setAccCurrency] = useState<CurrencyCode>('XOF');
  const [accOpeningBalance, setAccOpeningBalance] = useState('');
  const [accActivityId, setAccActivityId] = useState<string>(activeActivityId ?? '');

  const [txAccountId, setTxAccountId] = useState<string>(accounts[0]?.id ?? '');
  const [txDirection, setTxDirection] = useState<TransactionDirection>('DEBIT');
  const [txAmount, setTxAmount] = useState('');
  const [txCategory, setTxCategory] = useState('Alimentation');
  const [txLabel, setTxLabel] = useState('');
  const [txChannel, setTxChannel] = useState<TransactionChannel>('MOBILE_MONEY_MANUAL');
  const [txDate, setTxDate] = useState(toLocalDateTimeInput);
  const [txAttachment, setTxAttachment] = useState('');

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const transactionIdempotencyKeyRef = useRef(crypto.randomUUID());
  const prevModalRef = useRef<ModalKind>(null);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  const activitiesRef = useRef(activities);
  activitiesRef.current = activities;
  const activeActivityIdRef = useRef(activeActivityId);
  activeActivityIdRef.current = activeActivityId;

  useEffect(() => {
    const prevModal = prevModalRef.current;
    prevModalRef.current = modal;
    if (prevModal === modal) return;

    clearError();
    setFieldErrors({});

    if (!modal) {
      setTxAmount('');
      setTxLabel('');
      setTxAttachment('');
      setAccName('');
      setAccOpeningBalance('');
      setBizName('');
      setIfuNumber('');
      setRccmNumber('');
      setFirstActivityName('');
      setFirstActivityCustomSector('');
      setActName('');
      setActCode('');
      setActSector('');
      return;
    }

    const currentAccounts = accountsRef.current;
    const currentActivities = activitiesRef.current;
    const currentActiveActivityId = activeActivityIdRef.current;
    const resolvedActivityId =
      currentActiveActivityId &&
      currentActivities.some((a) => a.id === currentActiveActivityId)
        ? currentActiveActivityId
        : currentActivities[0]?.id ?? '';

    setLegalForm('SARL');
    setBizName('');
    setIfuNumber('');
    setRccmNumber('');
    setFirstActivityName('');
    setFirstActivitySector(DEFAULT_BUSINESS_SECTOR);
    setFirstActivityCustomSector('');
    setActName('');
    setActCode('');
    setActSector('');

    setAccName('');
    setAccKind('ORANGE_MONEY');
    setAccProvider('Orange Money BF (Saisie manuelle)');
    setAccCurrency('XOF');
    setAccOpeningBalance('');
    setAccActivityId(resolvedActivityId);

    transactionIdempotencyKeyRef.current = crypto.randomUUID();
    setTxAccountId(currentAccounts[0]?.id ?? '');
    setTxAmount('');
    setTxLabel('');
    setTxChannel('MOBILE_MONEY_MANUAL');
    setTxDate(toLocalDateTimeInput());
    setTxAttachment('');

    if (modal === 'new_income') {
      setTxDirection('CREDIT');
      setTxCategory(INCOME_CATEGORIES[0]);
    } else if (modal === 'new_expense' || modal === 'new_transaction') {
      setTxDirection('DEBIT');
      setTxCategory(EXPENSE_CATEGORIES[0]);
    }
  }, [modal, clearError]);

  useEffect(() => {
    if (!modal || modal === 'new_transfer') return;

    if (modal === 'new_account' && activities.length > 0) {
      const hasValidActivity = activities.some((a) => a.id === accActivityId);
      if (!hasValidActivity) {
        const preferred =
          activeActivityId && activities.some((a) => a.id === activeActivityId)
            ? activeActivityId
            : activities[0].id;
        setAccActivityId(preferred);
      }
    }

    if (
      (modal === 'new_transaction' ||
        modal === 'new_income' ||
        modal === 'new_expense') &&
      accounts.length > 0
    ) {
      const hasValidAccount = accounts.some((a) => a.id === txAccountId);
      if (!hasValidAccount) {
        setTxAccountId(accounts[0].id);
      }
    }
  }, [modal, accounts, activities, activeActivityId, accActivityId, txAccountId]);

  const handleSafeClose = () => {
    if (submitting) return;
    setError(null);
    setFieldErrors({});
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open: Boolean(modal && modal !== 'new_transfer'),
    onClose: handleSafeClose,
    isBusy: submitting,
    trapFocus: true,
  });

  if (!modal && !transferModalPinned) return null;

  if (modal === 'new_transfer' || transferModalPinned) {
    return (
      <TransferWizardModal
        open={true}
        ownerUid={ownerUid}
        onClose={handleTransferModalClose}
        accounts={accounts}
        onCreateTransfer={handleCreateTransfer}
        transferIntentState={transferIntentState}
        onReconcileTransferIntent={onReconcileTransferIntent}
      />
    );
  }

  if (!modal) return null;

  const isTxModal = modal === 'new_transaction' || modal === 'new_income' || modal === 'new_expense';
  const selectedTxAccount = accounts.find((a) => a.id === txAccountId) ?? accounts[0];
  const parsedTxAmount = Number(txAmount) || 0;
  const activeCategoryList = txDirection === 'CREDIT' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFieldErrors({});
    clearError();

    if (modal === 'new_business') {
      const validation = validateWithZod(createBusinessSpaceSchema, {
        name: bizName,
        legalForm,
        ifuNumber,
        rccmNumber,
        activityName: firstActivityName,
        sector:
          firstActivitySector === CUSTOM_BUSINESS_SECTOR
            ? firstActivityCustomSector
            : firstActivitySector,
      });
      if (!validation.ok) {
        setFieldErrors(validation.fieldErrors);
        setError(validation.message);
        return;
      }

      const result = await run(async () => {
        await onCreateBusiness({
          name: validation.data.name,
          legalForm: validation.data.legalForm,
          ifuNumber: validation.data.ifuNumber ?? '',
          rccmNumber: validation.data.rccmNumber ?? '',
          activityName: validation.data.activityName,
          sector: validation.data.sector,
        });
      });
      if (result.ok) onClose();
      return;
    }

    if (modal === 'new_activity') {
      const validation = validateWithZod(createActivityFormSchema, {
        code: actCode,
        name: actName,
        sector: actSector,
      });
      if (!validation.ok) {
        setFieldErrors(validation.fieldErrors);
        setError(validation.message);
        return;
      }

      const result = await run(async () => {
        await onCreateActivity({
          code: validation.data.code ?? '',
          name: validation.data.name,
          sector: validation.data.sector,
        });
      });
      if (result.ok) onClose();
      return;
    }

    if (modal === 'new_account') {
      const validation = validateWithZod(createAccountFormSchema, {
        name: accName,
        accountKind: accKind,
        providerName: accProvider,
        currency: accCurrency,
        openingBalance: accOpeningBalance,
        activityId:
          spaceType === 'BUSINESS' ? accActivityId || activities[0]?.id || null : null,
      });
      if (!validation.ok) {
        setFieldErrors(validation.fieldErrors);
        setError(validation.message);
        return;
      }

      const result = await run(async () => {
        await onCreateAccount({
          name: validation.data.name,
          accountKind: validation.data.accountKind,
          providerName: validation.data.providerName ?? 'Saisie manuelle',
          currency: validation.data.currency,
          openingBalance: validation.data.openingBalance,
          activityId: validation.data.activityId ?? null,
        });
      });
      if (result.ok) onClose();
      return;
    }

    if (isTxModal) {
      const chosenAccountId = txAccountId || accounts[0]?.id || '';
      const validation = validateWithZod(createTransactionFormSchema, {
        accountId: chosenAccountId,
        direction: txDirection,
        amount: txAmount,
        category: txCategory,
        label: txLabel,
        channel: txChannel,
        occurredAt: txDate,
        attachmentName: txAttachment,
      });
      if (!validation.ok) {
        setFieldErrors(validation.fieldErrors);
        setError(validation.message);
        return;
      }

      const result = await run(async () => {
        await onCreateTransaction({
          idempotencyKey: transactionIdempotencyKeyRef.current,
          accountId: validation.data.accountId,
          direction: validation.data.direction,
          amount: validation.data.amount,
          category: validation.data.category,
          label: validation.data.label,
          channel: validation.data.channel,
          occurredAt: validation.data.occurredAt,
          attachmentName: validation.data.attachmentName,
        });
      });
      if (result.ok) onClose();
    }
  };

  const titleMap: Record<Exclude<ModalKind, null | 'new_transfer'>, string> = {
    new_business: 'Créer un espace professionnel',
    new_activity: 'Ajouter une activité isolée',
    new_account: 'Ajouter un compte',
    new_transaction: 'Nouvelle transaction',
    new_income: 'Ajouter un revenu',
    new_expense: 'Ajouter une dépense',
  };

  const inputClass =
    'w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm text-[#172A3A] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-[#208AAE]/40';
  const labelClass = 'block text-xs font-medium text-[#667085] dark:text-[#AAB6C5] mb-1.5';
  const fieldErrClass = 'mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]';

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0D2149]/55 backdrop-blur-[2px] p-4 focus:outline-none"
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A]">
          <h2
            id={titleId}
            className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
          >
            {titleMap[modal]}
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSafeClose}
            className="p-1.5 rounded-lg text-[#667085] hover:text-[#172A3A] dark:text-[#AAB6C5] dark:hover:text-white transition-colors disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form noValidate onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3.5 py-2.5 text-xs text-[#B9314F] dark:text-[#F07891]"
            >
              {error}
            </div>
          )}

          {modal === 'new_business' && (
            <>
              <div>
                <label className={labelClass}>Raison sociale / Nom de l’entreprise</label>
                <input
                  required
                  value={bizName}
                  onChange={(e) => {
                    setBizName(e.target.value);
                    clearFieldError('name');
                  }}
                  placeholder="Ex. Faso Énergie Services SARL"
                  className={inputClass}
                />
                {fieldErrors.name && <p className={fieldErrClass}>{fieldErrors.name}</p>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Forme juridique</label>
                  <select
                    value={legalForm}
                    onChange={(e) => {
                      setLegalForm(e.target.value);
                      clearFieldError('legalForm');
                    }}
                    className={inputClass}
                  >
                    <option value="Entreprise Individuelle">Entreprise Individuelle</option>
                    <option value="SARL">SARL</option>
                    <option value="SA">SA</option>
                    <option value="Association / ONG">Association / ONG</option>
                  </select>
                  {fieldErrors.legalForm && (
                    <p className={fieldErrClass}>{fieldErrors.legalForm}</p>
                  )}
                </div>
                <div>
                  <label className={labelClass}>Numéro IFU (optionnel)</label>
                  <input
                    value={ifuNumber}
                    onChange={(e) => {
                      setIfuNumber(e.target.value);
                      clearFieldError('ifuNumber');
                    }}
                    placeholder="Ex. 00192837A"
                    className={inputClass}
                  />
                  {fieldErrors.ifuNumber && (
                    <p className={fieldErrClass}>{fieldErrors.ifuNumber}</p>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>RCCM (optionnel)</label>
                  <input
                    value={rccmNumber}
                    onChange={(e) => {
                      setRccmNumber(e.target.value);
                      clearFieldError('rccmNumber');
                    }}
                    placeholder="Ex. BFOUA2026B..."
                    className={inputClass}
                  />
                  {fieldErrors.rccmNumber && (
                    <p className={fieldErrClass}>{fieldErrors.rccmNumber}</p>
                  )}
                </div>
                <BusinessSectorField
                  id="business-modal-sector"
                  label="Secteur initial"
                  value={firstActivitySector}
                  customValue={firstActivityCustomSector}
                  onValueChange={setFirstActivitySector}
                  onCustomValueChange={setFirstActivityCustomSector}
                  onClearError={() => clearFieldError('sector')}
                  error={fieldErrors.sector}
                  disabled={submitting}
                  selectClassName={inputClass}
                  labelClassName={labelClass}
                  errorClassName={fieldErrClass}
                />
              </div>
              <div>
                <label className={labelClass}>Première activité isolée</label>
                <input
                  required
                  value={firstActivityName}
                  onChange={(e) => {
                    setFirstActivityName(e.target.value);
                    clearFieldError('activityName');
                  }}
                  placeholder="Ex. Vente équipements solaires"
                  className={inputClass}
                />
                {fieldErrors.activityName && (
                  <p className={fieldErrClass}>{fieldErrors.activityName}</p>
                )}
              </div>
            </>
          )}

          {modal === 'new_activity' && (
            <>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className={labelClass}>Code (optionnel)</label>
                  <input
                    value={actCode}
                    onChange={(e) => {
                      setActCode(e.target.value);
                      clearFieldError('code');
                    }}
                    placeholder="Auto (ACT-01) ou code libre"
                    className={inputClass}
                  />
                  {fieldErrors.code && <p className={fieldErrClass}>{fieldErrors.code}</p>}
                </div>
                <div className="col-span-2">
                  <label className={labelClass}>Nom de l’activité</label>
                  <input
                    required
                    value={actName}
                    onChange={(e) => {
                      setActName(e.target.value);
                      clearFieldError('name');
                    }}
                    placeholder="Ex. Maintenance & Installation"
                    className={inputClass}
                  />
                  {fieldErrors.name && <p className={fieldErrClass}>{fieldErrors.name}</p>}
                </div>
              </div>
              <div>
                <label className={labelClass}>Secteur d’activité</label>
                <input
                  required
                  value={actSector}
                  onChange={(e) => {
                    setActSector(e.target.value);
                    clearFieldError('sector');
                  }}
                  placeholder="Ex. Prestations techniques"
                  className={inputClass}
                />
                {fieldErrors.sector && <p className={fieldErrClass}>{fieldErrors.sector}</p>}
              </div>
            </>
          )}

          {modal === 'new_account' && (
            <>
              <div>
                <label className={labelClass}>Nom du compte</label>
                <input
                  required
                  value={accName}
                  onChange={(e) => {
                    setAccName(e.target.value);
                    clearFieldError('name');
                  }}
                  placeholder="Ex. Orange Money Burkina · Saisie manuelle"
                  className={inputClass}
                />
                {fieldErrors.name && <p className={fieldErrClass}>{fieldErrors.name}</p>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Type de compte</label>
                  <select
                    value={accKind}
                    onChange={(e) => {
                      const next = e.target.value as AccountKind;
                      setAccKind(next);
                      clearFieldError('accountKind');
                      const providerDefaults: Record<AccountKind, string> = {
                        CASH: 'Espèces',
                        BANK: 'Banque locale',
                        ORANGE_MONEY: 'Orange Money BF (Saisie manuelle)',
                        MOOV_MONEY: 'Moov Money BF (Saisie manuelle)',
                        TELECEL_MONEY: 'Telecel Money BF (Saisie manuelle)',
                        WAVE: 'Wave (Saisie manuelle)',
                        MOBILE_MONEY_MANUAL: 'Mobile Money (Saisie manuelle)',
                        SAVINGS: 'Compte épargne',
                      };
                      setAccProvider(providerDefaults[next]);
                    }}
                    className={inputClass}
                  >
                    <option value="CASH">Espèces</option>
                    <option value="BANK">Banque</option>
                    <option value="ORANGE_MONEY">Orange Money (manuel)</option>
                    <option value="MOOV_MONEY">Moov Money (manuel)</option>
                    <option value="TELECEL_MONEY">Telecel Money (manuel)</option>
                    <option value="WAVE">Wave (manuel)</option>
                    <option value="SAVINGS">Épargne dédiée</option>
                  </select>
                  {fieldErrors.accountKind && (
                    <p className={fieldErrClass}>{fieldErrors.accountKind}</p>
                  )}
                </div>
                <div>
                  <label className={labelClass}>Devise</label>
                  <select
                    value={accCurrency}
                    onChange={(e) => {
                      setAccCurrency(e.target.value as CurrencyCode);
                      clearFieldError('currency');
                    }}
                    className={inputClass}
                  >
                    <option value="XOF">XOF (FCFA)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="USD">USD ($)</option>
                  </select>
                  {fieldErrors.currency && <p className={fieldErrClass}>{fieldErrors.currency}</p>}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Solde initial (facultatif)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={accOpeningBalance}
                    onChange={(e) => {
                      setAccOpeningBalance(e.target.value);
                      clearFieldError('openingBalance');
                    }}
                    placeholder="0"
                    className={inputClass}
                  />
                  {fieldErrors.openingBalance && (
                    <p className={fieldErrClass}>{fieldErrors.openingBalance}</p>
                  )}
                </div>
                <div>
                  <label className={labelClass}>Établissement / Description</label>
                  <input
                    value={accProvider}
                    onChange={(e) => {
                      setAccProvider(e.target.value);
                      clearFieldError('providerName');
                    }}
                    className={inputClass}
                  />
                  {fieldErrors.providerName && (
                    <p className={fieldErrClass}>{fieldErrors.providerName}</p>
                  )}
                </div>
              </div>
              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                Un solde initial crée automatiquement une écriture « Solde initial » visible dans l’historique, jamais comptabilisée comme un revenu de la période.
              </p>
              {spaceType === 'BUSINESS' && activities.length > 0 && (
                <div>
                  <label className={labelClass}>Activité rattachée</label>
                  <select
                    value={accActivityId}
                    onChange={(e) => {
                      setAccActivityId(e.target.value);
                      clearFieldError('activityId');
                    }}
                    className={inputClass}
                  >
                    {activities.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} — {a.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )}

          {isTxModal && (
            <>
              {/* Toggle Dépense | Revenu (PDF Page 12) */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A]">
                <button
                  type="button"
                  onClick={() => {
                    setTxDirection('DEBIT');
                    setTxCategory(EXPENSE_CATEGORIES[0]);
                  }}
                  className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
                    txDirection === 'DEBIT'
                      ? 'bg-[#B9314F] text-white'
                      : 'text-[#667085] dark:text-[#AAB6C5]'
                  }`}
                >
                  Dépense / Sortie
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTxDirection('CREDIT');
                    setTxCategory(INCOME_CATEGORIES[0]);
                  }}
                  className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
                    txDirection === 'CREDIT'
                      ? 'bg-[#21845B] text-white'
                      : 'text-[#667085] dark:text-[#AAB6C5]'
                  }`}
                >
                  Revenu / Entrée
                </button>
              </div>

              {/* Live Aperçu de l'opération */}
              <div className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-4 py-3 flex items-center justify-between">
                <div>
                  <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                    Aperçu de l’opération
                  </p>
                  <p className="text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC] truncate max-w-[240px]">
                    {txLabel.trim() || txCategory} · {selectedTxAccount?.name ?? 'Compte'}
                  </p>
                </div>
                <p
                  className={`font-display text-base font-bold tabular-nums ${
                    txDirection === 'CREDIT'
                      ? 'text-[#21845B] dark:text-[#55C99A]'
                      : 'text-[#B9314F] dark:text-[#F07891]'
                  }`}
                >
                  {txDirection === 'CREDIT' ? '+' : '-'}{' '}
                  {formatMoney(parsedTxAmount, selectedTxAccount?.currency ?? 'XOF')}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Montant exact</label>
                  <input
                    required
                    type="number"
                    min="1"
                    step="0.01"
                    value={txAmount}
                    onChange={(e) => {
                      setTxAmount(e.target.value);
                      clearFieldError('amount');
                    }}
                    placeholder="25000"
                    className={inputClass}
                  />
                  {fieldErrors.amount && <p className={fieldErrClass}>{fieldErrors.amount}</p>}
                </div>
                <div>
                  <label className={labelClass}>Date et heure de l’opération</label>
                  <input
                    type="datetime-local"
                    value={txDate}
                    onChange={(e) => {
                      setTxDate(e.target.value);
                      clearFieldError('occurredAt');
                    }}
                    className={inputClass}
                  />
                  {fieldErrors.occurredAt && (
                    <p className={fieldErrClass}>{fieldErrors.occurredAt}</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>Compte concerné</label>
                  <select
                    value={txAccountId}
                    onChange={(e) => {
                      setTxAccountId(e.target.value);
                      clearFieldError('accountId');
                    }}
                    className={inputClass}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.currency})
                      </option>
                    ))}
                  </select>
                  {fieldErrors.accountId && (
                    <p className={fieldErrClass}>{fieldErrors.accountId}</p>
                  )}
                </div>
                <div>
                  <label className={labelClass}>Canal</label>
                  <select
                    value={txChannel}
                    onChange={(e) => {
                      setTxChannel(e.target.value as TransactionChannel);
                      clearFieldError('channel');
                    }}
                    className={inputClass}
                  >
                    <option value="MOBILE_MONEY_MANUAL">Mobile Money (manuel)</option>
                    <option value="BANK_TRANSFER">Virement bancaire</option>
                    <option value="CASH">Espèces / Caisse</option>
                    <option value="CARD">Carte</option>
                    <option value="MANUAL">Autre saisie manuelle</option>
                  </select>
                </div>
              </div>

              <div>
                <label className={labelClass}>Catégorie</label>
                <select
                  value={txCategory}
                  onChange={(e) => {
                    setTxCategory(e.target.value);
                    clearFieldError('category');
                  }}
                  className={inputClass}
                >
                  {activeCategoryList.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                {fieldErrors.category && <p className={fieldErrClass}>{fieldErrors.category}</p>}
              </div>

              <div>
                <label className={labelClass}>Description / Libellé</label>
                <input
                  required
                  value={txLabel}
                  onChange={(e) => {
                    setTxLabel(e.target.value);
                    clearFieldError('label');
                  }}
                  placeholder="Ex. Facture SONABEL ou règlement client"
                  className={inputClass}
                />
                {fieldErrors.label && <p className={fieldErrClass}>{fieldErrors.label}</p>}
              </div>

              <div>
                <label className={labelClass}>
                  <span className="inline-flex items-center gap-1.5">
                    <Paperclip className="w-3.5 h-3.5" />
                    Pièce justificative (référence facultative)
                  </span>
                </label>
                <input
                  value={txAttachment}
                  onChange={(e) => {
                    setTxAttachment(e.target.value);
                    clearFieldError('attachmentName');
                  }}
                  placeholder="Ex. recu_sonabel_dec2026.pdf"
                  className={inputClass}
                />
                {fieldErrors.attachmentName && (
                  <p className={fieldErrClass}>{fieldErrors.attachmentName}</p>
                )}
              </div>

              <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                Une transaction validée ne peut pas être modifiée directement. Toute correction passe par une écriture compensatoire traçable.
              </p>
            </>
          )}

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#E4E7EC] dark:border-[#29384A]">
            <button
              type="button"
              disabled={submitting}
              onClick={handleSafeClose}
              className="px-4 py-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D] transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] hover:opacity-95 text-xs font-semibold text-white transition-opacity disabled:opacity-50 whitespace-nowrap"
            >
              {submitting && (
                <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
              )}
              {submitting ? 'Enregistrement...' : 'Valider et enregistrer'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
