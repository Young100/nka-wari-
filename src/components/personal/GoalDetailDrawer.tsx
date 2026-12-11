import React, { useEffect, useRef, useState } from 'react';
import { PiggyBank, X } from 'lucide-react';
import type { SavingsGoal } from '../../shared/types.ts';
import type { ValidationFieldErrors } from '../../types/view-models.ts';
import { useAsyncAction } from '../../hooks/useAsyncAction.ts';
import { useModalDialogBehavior } from '../../hooks/useModalDialogBehavior.ts';
import { savingsContributionFormSchema } from '../../schemas/business.schema.ts';
import { validateWithZod } from '../../schemas/common.schema.ts';
import { formatMoney, formatShortDate, maskAmount } from '../../utils/format.ts';

export interface GoalDetailDrawerProps {
  goal: SavingsGoal | null;
  hideBalances: boolean;
  onClose: () => void;
  onAddContribution: (
    goalId: string,
    amount: number,
    note: string
  ) => Promise<void> | void;
}

export const GoalDetailDrawer: React.FC<GoalDetailDrawerProps> = ({
  goal,
  hideBalances,
  onClose,
  onAddContribution,
}) => {
  const [contribAmount, setContribAmount] = useState('');
  const [contribNote, setContribNote] = useState('Versement manuel');
  const [fieldErrors, setFieldErrors] = useState<ValidationFieldErrors>({});
  const contribAction = useAsyncAction({
    fallbackError: 'Impossible d’enregistrer cette contribution d’épargne.',
  });

  const prevGoalIdRef = useRef<string | null>(null);

  useEffect(() => {
    const currentGoalId = goal?.id ?? null;
    if (currentGoalId === prevGoalIdRef.current) return;
    prevGoalIdRef.current = currentGoalId;
    contribAction.clearError();
    setFieldErrors({});
    setContribAmount('');
    setContribNote('Versement manuel');
  }, [goal?.id, contribAction.clearError]);

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const handleSafeClose = () => {
    if (contribAction.loading) return;
    contribAction.clearError();
    setFieldErrors({});
    onClose();
  };

  const { containerRef, titleId } = useModalDialogBehavior({
    open: Boolean(goal),
    onClose: handleSafeClose,
    isBusy: contribAction.loading,
    trapFocus: false,
  });

  if (!goal) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#0D2149]/50 backdrop-blur-[1px]">
      <div
        ref={containerRef}
        role="dialog"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="w-full max-w-md bg-white dark:bg-[#172A3A] h-full shadow-2xl border-l border-[#E4E7EC] dark:border-[#29384A] flex flex-col focus:outline-none"
      >
        <div className="px-6 py-4 border-b border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <PiggyBank className="w-4 h-4 text-[#21845B]" />
            <h2
              id={titleId}
              className="font-display text-base font-bold text-[#172A3A] dark:text-[#F8FAFC]"
            >
              {goal.title}
            </h2>
          </div>
          <button
            type="button"
            disabled={contribAction.loading}
            onClick={handleSafeClose}
            className="p-1 text-[#667085] disabled:opacity-40"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          <div className="rounded-xl bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A] p-4 space-y-2">
            <p className="text-xs text-[#667085]">Progression actuelle</p>
            <p className="font-display text-2xl font-bold text-[#21845B] tabular-nums">
              {maskAmount(
                formatMoney(goal.currentAmount, goal.currency),
                hideBalances,
                goal.currency
              )}
            </p>
            <p className="text-[11px] text-[#667085]">
              Cible :{' '}
              {maskAmount(
                formatMoney(goal.targetAmount, goal.currency),
                hideBalances,
                goal.currency
              )}
            </p>
          </div>

          <form
            noValidate
            onSubmit={async (e) => {
              e.preventDefault();
              if (contribAction.loading) return;
              contribAction.clearError();
              setFieldErrors({});
              const validation = validateWithZod(savingsContributionFormSchema, {
                goalId: goal.id,
                amount: contribAmount,
                note: contribNote,
              });
              if (!validation.ok) {
                setFieldErrors(validation.fieldErrors);
                contribAction.setError(validation.message);
                return;
              }
              const result = await contribAction.run(async () => {
                await onAddContribution(
                  validation.data.goalId,
                  validation.data.amount,
                  validation.data.note || 'Versement manuel'
                );
              });
              if (result.ok) {
                setContribAmount('');
              }
            }}
            className="rounded-xl border border-[#E4E7EC] dark:border-[#29384A] p-4 space-y-3"
          >
            <p className="font-display text-xs font-bold">Ajouter une contribution</p>
            {contribAction.error && (
              <div
                role="alert"
                className="rounded-lg border border-[#B9314F]/30 bg-[#B9314F]/10 px-3 py-2 text-xs text-[#B9314F] dark:text-[#F07891]"
              >
                {contribAction.error}
              </div>
            )}
            <div>
              <input
                required
                type="number"
                min="1"
                step="0.01"
                value={contribAmount}
                onChange={(e) => {
                  setContribAmount(e.target.value);
                  clearFieldError('amount');
                }}
                aria-invalid={Boolean(fieldErrors.amount) || undefined}
                placeholder="Montant (FCFA)"
                className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-sm"
              />
              {fieldErrors.amount && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">
                  {fieldErrors.amount}
                </p>
              )}
            </div>
            <div>
              <input
                value={contribNote}
                onChange={(e) => {
                  setContribNote(e.target.value);
                  clearFieldError('note');
                }}
                aria-invalid={Boolean(fieldErrors.note) || undefined}
                placeholder="Note ou motif"
                className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#101C2B] px-3 py-2 text-xs"
              />
              {fieldErrors.note && (
                <p className="mt-1 text-[11px] text-[#B9314F] dark:text-[#F07891]">
                  {fieldErrors.note}
                </p>
              )}
            </div>
            <button
              type="submit"
              disabled={contribAction.loading}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#21845B] py-2 text-xs font-semibold text-white disabled:opacity-50"
            >
              {contribAction.loading && (
                <span className="w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin" />
              )}
              {contribAction.loading ? 'Enregistrement...' : 'Enregistrer la contribution'}
            </button>
          </form>

          <div>
            <h3 className="font-display text-xs font-bold mb-2">Historique des contributions</h3>
            <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A] rounded-xl border border-[#E4E7EC] dark:border-[#29384A]">
              {(goal.contributions ?? []).length === 0 ? (
                <p className="px-4 py-3 text-xs text-[#667085] dark:text-[#AAB6C5]">
                  Aucune contribution enregistrée pour le moment.
                </p>
              ) : (
                (goal.contributions ?? []).map((c) => (
                  <div key={c.id} className="px-4 py-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium">{c.note}</p>
                      <p className="text-[11px] text-[#667085]">{formatShortDate(c.date)}</p>
                    </div>
                    <span className="font-display font-bold text-[#21845B] tabular-nums">
                      + {maskAmount(formatMoney(c.amount, c.currency), hideBalances, c.currency)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
