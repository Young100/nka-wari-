import type { BusinessModuleKey, PersonalModuleKey } from '../shared/types.ts';

export const PERSONAL_MODULES: readonly PersonalModuleKey[] = [
  'overview',
  'accounts',
  'transactions',
  'budgets',
  'savings',
  'reports',
] as const;

export const BUSINESS_MODULES: readonly BusinessModuleKey[] = [
  'overview',
  'activities',
  'accounts',
  'transactions',
  'clients',
  'quotes',
  'invoices',
  'payments',
  'expenses',
  'treasury',
  'accounting',
  'team',
  'subscriptions',
] as const;

export const PERSONAL_MODULE_PATHS: Record<PersonalModuleKey, string> = {
  overview: '/personal/overview',
  accounts: '/personal/accounts',
  transactions: '/personal/transactions',
  budgets: '/personal/budgets',
  savings: '/personal/savings',
  reports: '/personal/reports',
};

export const ROUTES = {
  ROOT: '/',
  PERSONAL: {
    ROOT: '/personal',
    OVERVIEW: PERSONAL_MODULE_PATHS.overview,
    ACCOUNTS: PERSONAL_MODULE_PATHS.accounts,
    TRANSACTIONS: PERSONAL_MODULE_PATHS.transactions,
    BUDGETS: PERSONAL_MODULE_PATHS.budgets,
    SAVINGS: PERSONAL_MODULE_PATHS.savings,
    REPORTS: PERSONAL_MODULE_PATHS.reports,
    MODULE_PATTERN: '/personal/:module',
  },
  BUSINESS: {
    ROOT: '/business',
    WORKSPACE_PATTERN: '/business/:workspaceId',
    MODULE_PATTERN: '/business/:workspaceId/:module',
    MODULES: {
      OVERVIEW: 'overview',
      ACTIVITIES: 'activities',
      ACCOUNTS: 'accounts',
      TRANSACTIONS: 'transactions',
      CLIENTS: 'clients',
      QUOTES: 'quotes',
      INVOICES: 'invoices',
      PAYMENTS: 'payments',
      EXPENSES: 'expenses',
      TREASURY: 'treasury',
      ACCOUNTING: 'accounting',
      TEAM: 'team',
      SUBSCRIPTIONS: 'subscriptions',
    } satisfies Record<string, BusinessModuleKey>,
  },
  SETTINGS: '/settings',
  ASSISTANT: '/assistant',
  STUDIO: '/studio',
  ONBOARDING: '/onboarding',
  SETUP_SPACE: '/setup',
  AUTH: {
    INTRO: '/intro',
    WELCOME: '/welcome',
    LOGIN: '/login',
    REGISTER: '/register',
    FORGOT_PASSWORD: '/forgot-password',
    VERIFY_EMAIL: '/verify-email',
    RESET_PASSWORD: '/reset-password',
    DEMO: '/demo',
  },
  NOT_FOUND: '*',
} as const;

export function getPersonalModulePath(module: PersonalModuleKey): string {
  return PERSONAL_MODULE_PATHS[module];
}

export function getBusinessModulePath(
  workspaceId: string,
  module: BusinessModuleKey = 'overview',
  activityId?: string | 'ALL' | null
): string {
  const encodedId = encodeURIComponent(workspaceId);
  const basePath = `${ROUTES.BUSINESS.ROOT}/${encodedId}/${module}`;
  if (activityId && activityId !== 'ALL') {
    return `${basePath}?activity=${encodeURIComponent(activityId)}`;
  }
  return basePath;
}

export function isPersonalModuleKey(value: string | undefined): value is PersonalModuleKey {
  return Boolean(value && (PERSONAL_MODULES as readonly string[]).includes(value));
}

export function isBusinessModuleKey(value: string | undefined): value is BusinessModuleKey {
  return Boolean(value && (BUSINESS_MODULES as readonly string[]).includes(value));
}
