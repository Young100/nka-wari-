import React from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Banknote,
  Landmark,
  Smartphone,
  Wallet,
} from 'lucide-react';
import type { FinancialAccount, TransactionEntry } from '../../shared/types.ts';

export const TransactionBadgeIcon: React.FC<{
  transaction: TransactionEntry;
}> = ({ transaction }) => {
  if (transaction.entryKind === 'TRANSFER') {
    return (
      <span className="w-9 h-9 rounded-xl bg-[#208AAE]/10 text-[#176C89] dark:text-[#48A9C9] flex items-center justify-center shrink-0">
        <ArrowLeftRight className="w-4 h-4" />
      </span>
    );
  }
  if (transaction.direction === 'CREDIT') {
    return (
      <span className="w-9 h-9 rounded-xl bg-[#21845B]/10 text-[#21845B] dark:text-[#55C99A] flex items-center justify-center shrink-0">
        <ArrowDownLeft className="w-4 h-4" />
      </span>
    );
  }
  return (
    <span className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] flex items-center justify-center shrink-0">
      <ArrowUpRight className="w-4 h-4" />
    </span>
  );
};

export const AccountKindIcon: React.FC<{
  accountKind: FinancialAccount['accountKind'];
}> = ({ accountKind }) => {
  if (
    accountKind === 'ORANGE_MONEY' ||
    accountKind === 'MOOV_MONEY' ||
    accountKind === 'TELECEL_MONEY' ||
    accountKind === 'WAVE' ||
    accountKind === 'MOBILE_MONEY_MANUAL'
  ) {
    return <Smartphone className="w-4 h-4" />;
  }
  if (accountKind === 'BANK') return <Landmark className="w-4 h-4" />;
  if (accountKind === 'CASH') return <Banknote className="w-4 h-4" />;
  return <Wallet className="w-4 h-4" />;
};
