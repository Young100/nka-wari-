import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Briefcase,
  Building2,
  CheckCheck,
  CreditCard,
  FileCheck,
  FileSpreadsheet,
  FileText,
  Home,
  Image as ImageIcon,
  Landmark,
  Layers,
  LayoutDashboard,
  Loader2,
  LogIn,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  PiggyBank,
  Plus,
  Receipt,
  Repeat,
  Search,
  Settings,
  Sun,
  TrendingUp,
  User,
  Users,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import { DEMO_DISCLAIMER } from '../shared/demoData.ts';
import type {
  BusinessModuleKey,
  BusinessPayment,
  BusinessSpace,
  ClientProspect,
  FinancialAccount,
  InvoiceItem,
  PersonalModuleKey,
  QuoteItem,
  TransactionEntry,
} from '../shared/types.ts';
import { BrandMark } from '../components/BrandMark.tsx';
import { SpaceModals } from '../components/SpaceModals.tsx';
import {
  ConfirmDialog,
  FeedbackBanner,
} from '../components/ui/FinancialComponents.tsx';
import { useWorkspaceContext } from '../context/WorkspaceContext.tsx';
import {
  getActiveModalDialogCount,
  useModalDialogBehavior,
} from '../hooks/useModalDialogBehavior.ts';
import { AppError } from '../utils/errors.ts';
import {
  getBusinessModulePath,
  getPersonalModulePath,
  isBusinessModuleKey,
  isPersonalModuleKey,
  ROUTES,
} from '../routes/routes.config.ts';

export const PERSONAL_NAV: Array<{
  key: PersonalModuleKey;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { key: 'overview', label: 'Tableau de bord', icon: LayoutDashboard },
  { key: 'accounts', label: 'Comptes', icon: Wallet },
  { key: 'transactions', label: 'Transactions', icon: Repeat },
  { key: 'budgets', label: 'Budgets', icon: CreditCard },
  { key: 'savings', label: 'Épargne', icon: PiggyBank },
  { key: 'reports', label: 'Rapports', icon: BarChart3 },
];

export const BUSINESS_NAV: Array<{
  key: BusinessModuleKey;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { key: 'overview', label: 'Tableau de bord pro', icon: LayoutDashboard },
  { key: 'activities', label: 'Activités', icon: Layers },
  { key: 'accounts', label: 'Comptes', icon: Wallet },
  { key: 'transactions', label: 'Transactions', icon: Repeat },
  { key: 'clients', label: 'Clients et prospects', icon: Users },
  { key: 'quotes', label: 'Devis', icon: FileText },
  { key: 'invoices', label: 'Factures', icon: FileCheck },
  { key: 'payments', label: 'Paiements et encaissements', icon: Landmark },
  { key: 'expenses', label: 'Dépenses', icon: Receipt },
  { key: 'treasury', label: 'Rapports et trésorerie', icon: TrendingUp },
  { key: 'accounting', label: 'Comptabilité et fiscalité', icon: FileSpreadsheet },
  { key: 'team', label: 'Collaborateurs', icon: Building2 },
  { key: 'subscriptions', label: 'Abonnements', icon: Briefcase },
];

export interface QuickSearchResultItem {
  id: string;
  title: string;
  subtitle: string;
  path: string;
}

export function buildScopedQuickSearchResults(params: {
  query: string;
  isBusinessRoute: boolean;
  isPersonalRoute: boolean;
  resolvedRouteBusiness: BusinessSpace | null;
  activeRouteActivityId: string | 'ALL';
  businessSpaces: BusinessSpace[];
  accounts: FinancialAccount[];
  transactions: TransactionEntry[];
  clients: ClientProspect[];
  quotes: QuoteItem[];
  invoices: InvoiceItem[];
  payments: BusinessPayment[];
}): QuickSearchResultItem[] {
  const q = params.query.trim().toLowerCase();
  if (!q) return [];

  if (params.isBusinessRoute && !params.resolvedRouteBusiness) {
    return [];
  }

  const accessibleBusinessIds = new Set(params.businessSpaces.map((b) => b.id));
  const targetBizId = params.isBusinessRoute
    ? params.resolvedRouteBusiness?.id ?? null
    : null;
  const activityFilter =
    params.isBusinessRoute && params.activeRouteActivityId !== 'ALL'
      ? params.activeRouteActivityId
      : null;

  const isAccountVisible = (acc: FinancialAccount): boolean => {
    if (params.isPersonalRoute) return acc.spaceType === 'PERSONAL';
    if (params.isBusinessRoute) {
      return (
        acc.spaceType === 'BUSINESS' &&
        acc.businessSpaceId === targetBizId &&
        (!activityFilter || acc.activityId === activityFilter)
      );
    }
    return (
      acc.spaceType === 'PERSONAL' ||
      (Boolean(acc.businessSpaceId) &&
        accessibleBusinessIds.has(acc.businessSpaceId!))
    );
  };

  const isTransactionVisible = (tx: TransactionEntry): boolean => {
    if (params.isPersonalRoute) return tx.spaceType === 'PERSONAL';
    if (params.isBusinessRoute) {
      return (
        tx.spaceType === 'BUSINESS' &&
        tx.businessSpaceId === targetBizId &&
        (!activityFilter || tx.activityId === activityFilter)
      );
    }
    return (
      tx.spaceType === 'PERSONAL' ||
      (Boolean(tx.businessSpaceId) &&
        accessibleBusinessIds.has(tx.businessSpaceId!))
    );
  };

  const isBusinessEntityVisible = (
    businessSpaceId: string,
    activityId?: string | null
  ): boolean => {
    if (params.isPersonalRoute) return false;
    if (params.isBusinessRoute) {
      return (
        businessSpaceId === targetBizId &&
        (!activityFilter || !activityId || activityId === activityFilter)
      );
    }
    return accessibleBusinessIds.has(businessSpaceId);
  };

  const results: QuickSearchResultItem[] = [];

  for (const acc of params.accounts) {
    if (!isAccountVisible(acc)) continue;
    if (
      acc.name.toLowerCase().includes(q) ||
      (acc.providerName ?? '').toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-acc-${acc.id}`,
        title: acc.name,
        subtitle: `Compte · ${
          acc.spaceType === 'PERSONAL' ? 'Personnel' : 'Professionnel'
        }`,
        path:
          acc.spaceType === 'PERSONAL'
            ? ROUTES.PERSONAL.ACCOUNTS
            : acc.businessSpaceId
            ? getBusinessModulePath(
                acc.businessSpaceId,
                'accounts',
                activityFilter ?? 'ALL'
              )
            : ROUTES.BUSINESS.ROOT,
      });
    }
  }

  const scopedBusinesses = params.isPersonalRoute
    ? []
    : params.isBusinessRoute && params.resolvedRouteBusiness
    ? [params.resolvedRouteBusiness]
    : params.businessSpaces;

  for (const biz of scopedBusinesses) {
    for (const act of biz.activities) {
      if (activityFilter && act.id !== activityFilter) continue;
      if (
        act.code.toLowerCase().includes(q) ||
        act.name.toLowerCase().includes(q) ||
        act.sector.toLowerCase().includes(q)
      ) {
        results.push({
          id: `sr-act-${act.id}`,
          title: `${act.code} — ${act.name}`,
          subtitle: `Activité · ${biz.name}`,
          path: getBusinessModulePath(biz.id, 'activities', act.id),
        });
      }
    }
  }

  for (const tx of params.transactions) {
    if (!isTransactionVisible(tx)) continue;
    if (
      tx.label.toLowerCase().includes(q) ||
      tx.category.toLowerCase().includes(q) ||
      (tx.referenceCode ?? '').toLowerCase().includes(q) ||
      (tx.transferGroupId ?? '').toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-tx-${tx.id}`,
        title: tx.referenceCode ? `${tx.referenceCode} — ${tx.label}` : tx.label,
        subtitle: `Transaction · ${tx.category}`,
        path:
          tx.spaceType === 'PERSONAL'
            ? ROUTES.PERSONAL.TRANSACTIONS
            : tx.businessSpaceId
            ? getBusinessModulePath(
                tx.businessSpaceId,
                'transactions',
                activityFilter ?? 'ALL'
              )
            : ROUTES.BUSINESS.ROOT,
      });
    }
  }

  for (const cl of params.clients) {
    if (!isBusinessEntityVisible(cl.businessSpaceId, cl.activityId)) continue;
    if (
      cl.name.toLowerCase().includes(q) ||
      cl.city.toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-cl-${cl.id}`,
        title: cl.name,
        subtitle: `${cl.type === 'CLIENT' ? 'Client' : 'Prospect'} · ${cl.city}`,
        path: getBusinessModulePath(
          cl.businessSpaceId,
          'clients',
          activityFilter ?? 'ALL'
        ),
      });
    }
  }

  for (const qt of params.quotes) {
    if (!isBusinessEntityVisible(qt.businessSpaceId, qt.activityId)) continue;
    if (
      (qt.reference ?? '').toLowerCase().includes(q) ||
      qt.clientName.toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-qt-${qt.id}`,
        title: qt.reference
          ? `${qt.reference} — ${qt.clientName}`
          : qt.clientName,
        subtitle: `Devis · ${qt.status}`,
        path: getBusinessModulePath(
          qt.businessSpaceId,
          'quotes',
          activityFilter ?? 'ALL'
        ),
      });
    }
  }

  for (const inv of params.invoices) {
    if (!isBusinessEntityVisible(inv.businessSpaceId, inv.activityId)) continue;
    if (
      (inv.reference ?? '').toLowerCase().includes(q) ||
      inv.clientName.toLowerCase().includes(q) ||
      (inv.linkedInvoiceRef ?? '').toLowerCase().includes(q) ||
      (inv.quoteRef ?? '').toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-inv-${inv.id}`,
        title: inv.reference
          ? `${inv.reference} — ${inv.clientName}`
          : inv.clientName,
        subtitle: `${inv.invoiceType} · ${inv.status}`,
        path: getBusinessModulePath(
          inv.businessSpaceId,
          'invoices',
          activityFilter ?? 'ALL'
        ),
      });
    }
  }

  for (const pay of params.payments) {
    if (!isBusinessEntityVisible(pay.businessSpaceId, pay.activityId)) continue;
    if (
      (pay.referenceCode ?? '').toLowerCase().includes(q) ||
      pay.invoiceRef.toLowerCase().includes(q) ||
      pay.method.toLowerCase().includes(q)
    ) {
      results.push({
        id: `sr-pay-${pay.id}`,
        title: pay.referenceCode
          ? `${pay.referenceCode} — ${pay.invoiceRef}`
          : `Paiement — ${pay.invoiceRef}`,
        subtitle: `Paiement · ${pay.status}`,
        path: getBusinessModulePath(
          pay.businessSpaceId,
          'payments',
          activityFilter ?? 'ALL'
        ),
      });
    }
  }

  return results.slice(0, 10);
}

export const AppShellLayout: React.FC = () => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);

  const notifRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLDivElement | null>(null);
  const prevPathnameRef = useRef(pathname);
  const deferredClearCompensationRef = useRef(false);
  const deferredCloseLogoutRef = useRef(false);

  const {
    user,
    authLoading,
    authError,
    authActionPending,
    loggingOut,
    logoutError,
    clearLogoutError,
    handleSignInWithGoogle,
    handleLogoutConfirm,
    isDemoMode,
    globalSyncing,
    initialBootstrapLoading,
    moduleStates,
    syncError,
    feedback,
    setFeedback,
    loadCloudData,
    businessSpaces,
    activeBusiness,
    accounts,
    transactions,
    clients,
    quotes,
    invoices,
    payments,
    notifications,
    unreadNotifCount,
    markAllNotificationsRead,
    markNotificationRead,
    compensating,
    compensationError,
    clearCompensationError,
    pendingCompensationTx,
    setPendingCompensationTx,
    handleCreateBusiness,
    handleCreateActivity,
    handleCreateAccount,
    handleCreateTransaction,
    handleCreateTransfer,
    transferIntentState,
    reconcileTransferIntent,
    executeCompensation,
    darkMode,
    setDarkMode,
    modal,
    setModal,
  } = useWorkspaceContext();

  const mobileMenuDialog = useModalDialogBehavior({
    open: mobileMenuOpen,
    onClose: () => setMobileMenuOpen(false),
    trapFocus: false,
  });

  const isBusinessRoute = pathname.startsWith(ROUTES.BUSINESS.ROOT);
  const isPersonalRoute = pathname.startsWith(ROUTES.PERSONAL.ROOT);
  const isAssistantRoute = pathname === ROUTES.ASSISTANT;
  const isStudioRoute = pathname === ROUTES.STUDIO;
  const isSettingsRoute = pathname === ROUTES.SETTINGS;
  const isOnboardingRoute = pathname === ROUTES.ONBOARDING;
  const isLoginRoute = pathname === ROUTES.AUTH.LOGIN;

  const businessSegments = isBusinessRoute
    ? pathname.slice(ROUTES.BUSINESS.ROOT.length).split('/').filter(Boolean)
    : [];
  const urlWorkspaceId = businessSegments[0]
    ? decodeURIComponent(businessSegments[0])
    : null;
  const urlBusinessModule: BusinessModuleKey = isBusinessModuleKey(
    businessSegments[1]
  )
    ? businessSegments[1]
    : 'overview';

  const personalSegment = isPersonalRoute
    ? pathname.slice(ROUTES.PERSONAL.ROOT.length).split('/').filter(Boolean)[0]
    : undefined;
  const urlPersonalModule: PersonalModuleKey = isPersonalModuleKey(personalSegment)
    ? personalSegment
    : 'overview';

  const resolvedRouteBusiness = useMemo(() => {
    if (!isBusinessRoute || !urlWorkspaceId) return null;
    return businessSpaces.find((b) => b.id === urlWorkspaceId) ?? null;
  }, [isBusinessRoute, urlWorkspaceId, businessSpaces]);

  const isInvalidBusinessRoute = Boolean(
    isBusinessRoute && urlWorkspaceId && !resolvedRouteBusiness
  );

  const currentSearchParams = useMemo(() => new URLSearchParams(search), [search]);
  const urlActivityParam = currentSearchParams.get('activity');
  const activeRouteActivityId = useMemo<string | 'ALL'>(() => {
    if (!resolvedRouteBusiness) return 'ALL';
    if (
      urlActivityParam &&
      resolvedRouteBusiness.activities.some((a) => a.id === urlActivityParam)
    ) {
      return urlActivityParam;
    }
    return 'ALL';
  }, [resolvedRouteBusiness, urlActivityParam]);

  const modalAccounts = useMemo(() => {
    if (!isBusinessRoute) {
      return accounts.filter((a) => a.spaceType === 'PERSONAL');
    }
    if (!resolvedRouteBusiness) return [];
    return accounts.filter(
      (a) =>
        a.businessSpaceId === resolvedRouteBusiness.id &&
        (activeRouteActivityId === 'ALL' || a.activityId === activeRouteActivityId)
    );
  }, [isBusinessRoute, accounts, resolvedRouteBusiness, activeRouteActivityId]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotificationsOpen(false);
      }
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Ferme les interfaces globales lors d'un changement de pathname sans masquer une opération critique en cours
  useEffect(() => {
    const pathnameChanged = prevPathnameRef.current !== pathname;
    if (pathnameChanged) {
      prevPathnameRef.current = pathname;
      setMobileMenuOpen(false);
      setNotificationsOpen(false);
      setSearchFocused(false);
      setModal(null);

      if (compensating) {
        deferredClearCompensationRef.current = true;
      } else {
        deferredClearCompensationRef.current = false;
        setPendingCompensationTx(null);
      }

      if (loggingOut) {
        deferredCloseLogoutRef.current = true;
      } else {
        deferredCloseLogoutRef.current = false;
        setLogoutConfirmOpen(false);
      }
      return;
    }

    if (deferredClearCompensationRef.current && !compensating) {
      deferredClearCompensationRef.current = false;
      setPendingCompensationTx(null);
    }
    if (deferredCloseLogoutRef.current && !loggingOut) {
      deferredCloseLogoutRef.current = false;
      setLogoutConfirmOpen(false);
    }
  }, [pathname, compensating, loggingOut, setModal, setPendingCompensationTx]);

  const quickSearchResults = useMemo(() => {
    return buildScopedQuickSearchResults({
      query: globalSearch,
      isBusinessRoute,
      isPersonalRoute,
      resolvedRouteBusiness,
      activeRouteActivityId,
      businessSpaces,
      accounts,
      transactions,
      clients,
      quotes,
      invoices,
      payments,
    }).map((item) => ({
      ...item,
      onSelect: () => navigate(item.path),
    }));
  }, [
    globalSearch,
    isBusinessRoute,
    isPersonalRoute,
    resolvedRouteBusiness,
    activeRouteActivityId,
    businessSpaces,
    accounts,
    transactions,
    clients,
    quotes,
    invoices,
    payments,
    navigate,
  ]);

  const currentBreadcrumb = useMemo(() => {
    if (isAssistantRoute) return 'Nka Wari / Assistant financier';
    if (isStudioRoute) return 'Nka Wari / Studio visuel';
    if (isSettingsRoute) return 'Nka Wari / Paramètres';
    if (isOnboardingRoute) return 'Nka Wari / Parcours d’accueil';
    if (isLoginRoute) return 'Nka Wari / Connexion';
    if (isBusinessRoute) {
      if (isInvalidBusinessRoute) {
        return 'Nka Wari / Espace introuvable';
      }
      const label =
        BUSINESS_NAV.find((n) => n.key === urlBusinessModule)?.label ??
        'Tableau de bord pro';
      return `Nka Wari / ${resolvedRouteBusiness?.name ?? 'Espace Pro'} / ${label}`;
    }
    if (isPersonalRoute) {
      const label =
        PERSONAL_NAV.find((n) => n.key === urlPersonalModule)?.label ??
        'Tableau de bord';
      return `Nka Wari / Espace Personnel / ${label}`;
    }
    return 'Nka Wari';
  }, [
    isAssistantRoute,
    isStudioRoute,
    isSettingsRoute,
    isOnboardingRoute,
    isLoginRoute,
    isBusinessRoute,
    isInvalidBusinessRoute,
    urlBusinessModule,
    resolvedRouteBusiness,
    isPersonalRoute,
    urlPersonalModule,
  ]);

  const businessSwitcherSpace =
    resolvedRouteBusiness ?? activeBusiness ?? businessSpaces[0] ?? null;
  const businessSwitcherTarget = businessSwitcherSpace
    ? getBusinessModulePath(businessSwitcherSpace.id, 'overview')
    : ROUTES.BUSINESS.ROOT;

  const buildSidebar = (collapsed: boolean) => (
    <div className="flex flex-col h-full bg-white dark:bg-[#172A3A] border-r border-[#E4E7EC] dark:border-[#29384A]">
      <div
        className={`py-4 border-b border-[#E4E7EC] dark:border-[#29384A] flex items-center ${
          collapsed ? 'justify-center px-2' : 'justify-between px-5'
        }`}
      >
        <div>
          <BrandMark compact={collapsed} />
          {!collapsed && (
            <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-1.5">
              Votre argent. Votre maîtrise.
            </p>
          )}
        </div>
        {!collapsed && (
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1.5 text-[#667085] dark:text-[#AAB6C5]"
            aria-label="Fermer le menu"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Sélecteur d'espace unique */}
      <div
        className={`${
          collapsed ? 'p-2' : 'p-4'
        } border-b border-[#E4E7EC] dark:border-[#29384A] space-y-3`}
      >
        {collapsed ? (
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() => navigate(ROUTES.PERSONAL.OVERVIEW)}
              title="Espace Personnel"
              className={`w-full flex items-center justify-center py-2 rounded-lg transition-colors ${
                isPersonalRoute
                  ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                  : 'text-[#667085] dark:text-[#AAB6C5] hover:bg-slate-100 dark:hover:bg-[#1C2B3D]'
              }`}
            >
              <User className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => navigate(businessSwitcherTarget)}
              title="Espace Professionnel"
              className={`w-full flex items-center justify-center py-2 rounded-lg transition-colors ${
                isBusinessRoute
                  ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                  : 'text-[#667085] dark:text-[#AAB6C5] hover:bg-slate-100 dark:hover:bg-[#1C2B3D]'
              }`}
            >
              <Briefcase className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F8FAFC] dark:bg-[#101C2B] border border-[#E4E7EC] dark:border-[#29384A]">
              <button
                type="button"
                onClick={() => {
                  navigate(ROUTES.PERSONAL.OVERVIEW);
                  setMobileMenuOpen(false);
                }}
                className={`flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  isPersonalRoute
                    ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                    : 'text-[#667085] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-[#F8FAFC]'
                }`}
              >
                <User className="w-3.5 h-3.5" />
                Personnel
              </button>
              <button
                type="button"
                onClick={() => {
                  navigate(businessSwitcherTarget);
                  setMobileMenuOpen(false);
                }}
                className={`flex items-center justify-center gap-1.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  isBusinessRoute
                    ? 'bg-[#172A3A] text-white dark:bg-[#208AAE]'
                    : 'text-[#667085] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-[#F8FAFC]'
                }`}
              >
                <Briefcase className="w-3.5 h-3.5" />
                Professionnel
              </button>
            </div>

            {isBusinessRoute && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
                    Espace professionnel ({businessSpaces.length})
                  </span>
                  <button
                    type="button"
                    onClick={() => setModal('new_business')}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#176C89] dark:text-[#48A9C9] hover:underline"
                  >
                    <Plus className="w-3 h-3" />
                    Nouveau
                  </button>
                </div>
                {moduleStates.spaces.status === 'loading' ? (
                  <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5]">
                    Chargement des espaces...
                  </p>
                ) : (
                  businessSpaces.length > 0 && (
                    <select
                      value={
                        isInvalidBusinessRoute
                          ? ''
                          : resolvedRouteBusiness?.id ?? ''
                      }
                      onChange={(e) => {
                        const nextId = e.target.value;
                        if (!nextId) return;
                        navigate(
                          getBusinessModulePath(
                            nextId,
                            isInvalidBusinessRoute ? 'overview' : urlBusinessModule
                          )
                        );
                      }}
                      aria-label="Choisir l'espace professionnel"
                      className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] px-2.5 py-1.5 text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC]"
                    >
                      {isInvalidBusinessRoute && (
                        <option value="" disabled>
                          Espace introuvable
                        </option>
                      )}
                      {businessSpaces.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  )
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Navigation des modules */}
      <nav
        className={`flex-1 overflow-y-auto ${
          collapsed ? 'p-2' : 'p-3'
        } space-y-0.5`}
      >
        {!collapsed && (
          <p className="px-3 py-1.5 text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
            {isBusinessRoute ? 'Modules professionnels' : 'Modules personnels'}
          </p>
        )}

        {!isBusinessRoute
          ? PERSONAL_NAV.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.key}
                  to={getPersonalModulePath(item.key)}
                  title={item.label}
                  onClick={() => setMobileMenuOpen(false)}
                  className={({ isActive }) =>
                    `w-full flex items-center ${
                      collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3.5 py-2.5'
                    } rounded-xl text-[13px] font-medium transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-[#F9EBE0] dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] font-semibold'
                        : 'text-[#667085] dark:text-[#AAB6C5] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/50 hover:text-[#172A3A] dark:hover:text-[#F8FAFC]'
                    }`
                  }
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </NavLink>
              );
            })
          : BUSINESS_NAV.map((item) => {
              const Icon = item.icon;
              const targetPath = resolvedRouteBusiness
                ? getBusinessModulePath(
                    resolvedRouteBusiness.id,
                    item.key,
                    activeRouteActivityId
                  )
                : ROUTES.BUSINESS.ROOT;
              const isItemActive = Boolean(
                resolvedRouteBusiness && urlBusinessModule === item.key
              );
              return (
                <NavLink
                  key={item.key}
                  to={targetPath}
                  title={item.label}
                  onClick={() => setMobileMenuOpen(false)}
                  className={`w-full flex items-center ${
                    collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3.5 py-2.5'
                  } rounded-xl text-[13px] font-medium transition-colors whitespace-nowrap ${
                    isItemActive
                      ? 'bg-[#F9EBE0] dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] font-semibold'
                      : 'text-[#667085] dark:text-[#AAB6C5] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/50 hover:text-[#172A3A] dark:hover:text-[#F8FAFC]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </NavLink>
              );
            })}

        <div className="pt-4 mt-4 border-t border-[#E4E7EC] dark:border-[#29384A]">
          {!collapsed && (
            <p className="px-3 py-1.5 text-[11px] font-medium text-[#667085] dark:text-[#AAB6C5]">
              Outils & paramètres
            </p>
          )}
          <NavLink
            to={ROUTES.ASSISTANT}
            state={{
              fromSpace: isBusinessRoute
                ? 'BUSINESS'
                : isPersonalRoute
                  ? 'PERSONAL'
                  : undefined,
            }}
            title="Assistant financier"
            onClick={() => setMobileMenuOpen(false)}
            className={({ isActive }) =>
              `w-full flex items-center ${
                collapsed ? 'justify-center px-2 py-2.5' : 'gap-2.5 px-3 py-2'
              } rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-[#F9EBE0] dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] font-semibold'
                  : 'text-[#667085] dark:text-[#AAB6C5] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/50'
              }`
            }
          >
            <MessageSquare className="w-4 h-4 shrink-0" />
            {!collapsed && <span>Assistant financier</span>}
          </NavLink>
          <NavLink
            to={ROUTES.STUDIO}
            title="Studio visuel (1K–4K)"
            onClick={() => setMobileMenuOpen(false)}
            className={({ isActive }) =>
              `w-full flex items-center ${
                collapsed ? 'justify-center px-2 py-2.5' : 'gap-2.5 px-3 py-2'
              } rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-[#F9EBE0] dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] font-semibold'
                  : 'text-[#667085] dark:text-[#AAB6C5] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/50'
              }`
            }
          >
            <ImageIcon className="w-4 h-4 shrink-0" />
            {!collapsed && <span>Studio visuel (1K–4K)</span>}
          </NavLink>
          <NavLink
            to={ROUTES.SETTINGS}
            title="Paramètres & accueil"
            onClick={() => setMobileMenuOpen(false)}
            className={({ isActive }) =>
              `w-full flex items-center ${
                collapsed ? 'justify-center px-2 py-2.5' : 'gap-2.5 px-3 py-2'
              } rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-[#F9EBE0] dark:bg-[#1C2B3D] text-[#172A3A] dark:text-[#F8FAFC] font-semibold'
                  : 'text-[#667085] dark:text-[#AAB6C5] hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/50'
              }`
            }
          >
            <Settings className="w-4 h-4 shrink-0" />
            {!collapsed && <span>Paramètres & accueil</span>}
          </NavLink>
        </div>
      </nav>
    </div>
  );

  // Public auth screens must replace the entire protected shell when no session exists.
  // This prevents navigation, menus and workspace chrome from remaining visible after logout.
  if (!authLoading && !user && !isDemoMode) {
    return <Navigate to={ROUTES.AUTH.WELCOME} replace />;
  }

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] dark:bg-[#101C2B] text-[#172A3A] dark:text-[#F8FAFC]">
      {/* Sidebar Desktop (rétractable) */}
      <aside
        className={`hidden lg:block shrink-0 sticky top-0 h-screen transition-all duration-200 ${
          sidebarCollapsed ? 'w-[74px]' : 'w-[272px]'
        }`}
      >
        {buildSidebar(sidebarCollapsed)}
      </aside>

      {/* Drawer Mobile */}
      {mobileMenuOpen && (
        <div
          ref={mobileMenuDialog.containerRef}
          tabIndex={-1}
          role="dialog"
          aria-label="Menu de navigation"
          className="fixed inset-0 z-50 lg:hidden flex focus:outline-none"
        >
          <div
            className="fixed inset-0 bg-[#0D2149]/55"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-[280px] max-w-[85vw] h-full z-10">
            {buildSidebar(false)}
          </div>
        </div>
      )}

      {/* Colonne principale */}
      <div className="flex-1 flex flex-col min-w-0 pb-16 lg:pb-0">
        {/* Top Bar (PDF Page 6 & 7) */}
        <header className="sticky top-0 z-30 bg-white/95 dark:bg-[#172A3A]/95 backdrop-blur-xs border-b border-[#E4E7EC] dark:border-[#29384A] px-4 sm:px-8 h-14 sm:h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-[#172A3A] dark:text-[#F8FAFC]"
              aria-label="Ouvrir le menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSidebarCollapsed((p) => !p)}
              className="hidden lg:inline-flex p-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-[#667085] dark:text-[#AAB6C5] hover:text-[#172A3A] dark:hover:text-[#F8FAFC]"
              title={
                sidebarCollapsed
                  ? 'Déplier la barre latérale'
                  : 'Replier la barre latérale'
              }
              aria-label="Basculer la barre latérale"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
            <p className="text-xs font-medium text-[#667085] dark:text-[#AAB6C5] truncate">
              {currentBreadcrumb}
            </p>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            {/* Barre de recherche globale rapide */}
            <div
              ref={searchRef}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && searchFocused && getActiveModalDialogCount() === 0) {
                  e.stopPropagation();
                  setSearchFocused(false);
                }
              }}
              className="relative hidden md:block w-56 lg:w-64"
            >
              <Search className="w-3.5 h-3.5 text-[#667085] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={globalSearch}
                onFocus={() => setSearchFocused(true)}
                onChange={(e) => {
                  setGlobalSearch(e.target.value);
                  setSearchFocused(true);
                }}
                placeholder="Rechercher compte, client, facture…"
                className="w-full rounded-lg border border-[#E4E7EC] dark:border-[#29384A] bg-[#F8FAFC] dark:bg-[#101C2B] pl-8 pr-3 py-1.5 text-xs text-[#172A3A] dark:text-[#F8FAFC]"
              />
              {searchFocused && globalSearch.trim().length > 0 && (
                <div className="absolute right-0 left-0 mt-1.5 rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl z-50 overflow-hidden">
                  {quickSearchResults.length === 0 ? (
                    <p className="px-3 py-3 text-xs text-[#667085] dark:text-[#AAB6C5]">
                      Aucun résultat pour « {globalSearch} ».
                    </p>
                  ) : (
                    <div className="divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                      {quickSearchResults.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            item.onSelect();
                            setSearchFocused(false);
                            setGlobalSearch('');
                          }}
                          className="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-[#1C2B3D]"
                        >
                          <p className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC] truncate">
                            {item.title}
                          </p>
                          <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] truncate">
                            {item.subtitle}
                          </p>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Notifications (PDF Page 6 & 40) */}
            <div
              ref={notifRef}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && notificationsOpen && getActiveModalDialogCount() === 0) {
                  e.stopPropagation();
                  setNotificationsOpen(false);
                }
              }}
              className="relative"
            >
              <button
                type="button"
                onClick={() => setNotificationsOpen((p) => !p)}
                className="relative p-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D] transition-colors"
                aria-label="Notifications"
                title="Centre de notifications"
              >
                <Bell className="w-4 h-4" />
                {unreadNotifCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#B9314F] text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadNotifCount}
                  </span>
                )}
              </button>

              {notificationsOpen && (
                <div className="absolute right-0 mt-2 w-80 max-w-[90vw] rounded-xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A] shadow-xl z-50 overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#E4E7EC] dark:border-[#29384A] flex items-center justify-between">
                    <span className="font-display text-xs font-bold text-[#172A3A] dark:text-[#F8FAFC]">
                      Notifications ({unreadNotifCount} non lue
                      {unreadNotifCount > 1 ? 's' : ''})
                    </span>
                    {notifications.length > 0 && (
                      <button
                        type="button"
                        onClick={markAllNotificationsRead}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[#176C89] dark:text-[#48A9C9] hover:underline"
                      >
                        <CheckCheck className="w-3.5 h-3.5" />
                        Tout marquer comme lu
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-[#E4E7EC] dark:divide-[#29384A]">
                    {notifications.length === 0 ? (
                      <p className="px-4 py-6 text-center text-xs text-[#667085] dark:text-[#AAB6C5]">
                        Aucune notification pour le moment.
                      </p>
                    ) : (
                      notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => markNotificationRead(n.id)}
                          className={`w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-[#1C2B3D]/60 transition-colors ${
                            n.read
                              ? 'opacity-70'
                              : 'bg-[#F9EBE0]/35 dark:bg-[#1C2B3D]/40'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[#172A3A] dark:text-[#F8FAFC]">
                              {n.title}
                            </span>
                            <span className="text-[10px] text-[#667085] dark:text-[#AAB6C5] shrink-0">
                              {n.timeLabel}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#667085] dark:text-[#AAB6C5] mt-1 leading-relaxed">
                            {n.message}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setDarkMode((prev) => !prev)}
              className="p-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D] transition-colors"
              title={
                darkMode ? 'Passer au thème clair' : 'Passer au thème sombre'
              }
              aria-label="Changer le thème"
            >
              {darkMode ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>

              {!authLoading &&
                (user ? (
                  <button
                    type="button"
                    disabled={loggingOut}
                    onClick={() => {
                      clearLogoutError();
                      setLogoutConfirmOpen(true);
                    }}
                    className="inline-flex items-center gap-2 rounded-lg border border-[#E4E7EC] dark:border-[#29384A] px-3 py-2 text-xs font-medium text-[#172A3A] dark:text-[#F8FAFC] hover:bg-slate-50 dark:hover:bg-[#1C2B3D] whitespace-nowrap disabled:opacity-60"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline max-w-[140px] truncate">
                      {user.email}
                    </span>
                  </button>
                ) : (
                <button
                  type="button"
                  disabled={authActionPending}
                  onClick={() => void handleSignInWithGoogle()}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#176C89] dark:bg-[#208AAE] hover:opacity-95 px-3.5 py-2 text-xs font-semibold text-white transition-opacity whitespace-nowrap disabled:opacity-60"
                >
                  {authActionPending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LogIn className="w-3.5 h-3.5" />
                  )}
                  {authActionPending ? 'Connexion...' : 'Connexion Google'}
                </button>
              ))}
          </div>
        </header>

        {/* Erreur auth / synchro éventuelle uniquement */}
        {(authError || syncError) && (
          <div className="px-4 sm:px-8 pt-4 max-w-[1280px] w-full mx-auto">
            <div
              role="alert"
              className="rounded-xl border border-[#B9314F]/30 bg-[#B9314F]/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs font-medium text-[#B9314F] dark:text-[#F07891]"
            >
              <span>{authError || syncError}</span>
              {Boolean(user) && syncError && (
                <button
                  type="button"
                  disabled={globalSyncing}
                  onClick={() => void loadCloudData()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#B9314F]/30 bg-white/80 dark:bg-[#172A3A] px-2.5 py-1 text-[11px] font-semibold text-[#B9314F] dark:text-[#F07891] hover:opacity-90 disabled:opacity-60"
                >
                  {globalSyncing && <Loader2 className="w-3 h-3 animate-spin" />}
                  {globalSyncing ? 'Nouvelle tentative...' : 'Réessayer'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Alerte hors connexion */}
        {!isOnline && (
          <div className="px-4 sm:px-8 pt-4 max-w-[1280px] w-full mx-auto">
            <div className="rounded-xl border border-[#B7791F]/30 bg-[#B7791F]/10 px-4 py-2.5 flex items-center gap-2 text-xs font-medium text-[#B7791F] dark:text-[#E8B75D]">
              <WifiOff className="w-4 h-4 shrink-0" />
              <span>
                Connexion réseau interrompue. Vérifiez votre accès internet avant de valider des écritures serveur.
              </span>
            </div>
          </div>
        )}

        {/* Alerte de reprise / blocage d'intention de transfert persistée */}
        {transferIntentState.status !== 'NONE' &&
          transferIntentState.status !== 'UNAVAILABLE' && (
            <div className="px-4 sm:px-8 pt-4 max-w-[1280px] w-full mx-auto">
              <div
                role="alert"
                className={`rounded-xl border px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs font-medium ${
                  transferIntentState.status === 'RESTORED'
                    ? 'border-[#B7791F]/35 bg-[#B7791F]/10 text-[#975A16] dark:text-[#E8B75D]'
                    : 'border-[#B9314F]/35 bg-[#B9314F]/10 text-[#B9314F] dark:text-[#F07891]'
                }`}
              >
                <span>
                  {transferIntentState.status === 'RESTORED'
                    ? 'Une tentative de transfert non confirmée a été restaurée. Reprenez-la avec sa clé d’idempotence d’origine pour éviter tout doublon.'
                    : transferIntentState.message}
                </span>
                <button
                  type="button"
                  onClick={() => setModal('new_transfer')}
                  className="rounded-lg border border-current/30 bg-white/80 dark:bg-[#172A3A] px-3 py-1 text-[11px] font-semibold hover:opacity-90 whitespace-nowrap"
                >
                  {transferIntentState.status === 'RESTORED'
                    ? 'Reprendre le transfert'
                    : 'Vérifier / Résoudre'}
                </button>
              </div>
            </div>
          )}

        {/* Notifications de retour */}
        {feedback && (
          <div className="px-4 sm:px-8 pt-4 max-w-[1280px] w-full mx-auto">
            <FeedbackBanner
              kind={feedback.kind}
              message={feedback.message}
              actionLabel={feedback.actionLabel}
              onAction={feedback.onAction}
              onDismiss={() => setFeedback(null)}
            />
          </div>
        )}

        {/* Viewport principal */}
        <main
          tabIndex={-1}
          data-nw-main-focus="true"
          className="flex-1 px-4 sm:px-8 py-6 sm:py-8 max-w-[1280px] w-full mx-auto focus:outline-none"
        >
          {initialBootstrapLoading ? (
            <div
              className="space-y-6 animate-pulse"
              aria-busy="true"
              aria-label="Chargement"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-2">
                  <div className="h-3 w-36 rounded bg-[#E4E7EC] dark:bg-[#29384A]" />
                  <div className="h-7 w-60 rounded-lg bg-[#E4E7EC] dark:bg-[#29384A]" />
                </div>
                <div className="h-9 w-48 rounded-lg bg-[#E4E7EC] dark:bg-[#29384A]" />
              </div>

              <div className="rounded-2xl bg-[#0D2149]/90 dark:bg-[#172A3A] border border-[#29384A]/40 p-6 space-y-5">
                <div className="h-3.5 w-52 rounded bg-white/15" />
                <div className="h-9 w-64 rounded-lg bg-white/20" />
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2 border-t border-white/10">
                  {[0, 1, 2, 3].map((idx) => (
                    <div key={idx} className="space-y-2">
                      <div className="h-3 w-24 rounded bg-white/15" />
                      <div className="h-5 w-28 rounded bg-white/20" />
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                {[0, 1, 2, 3].map((idx) => (
                  <div
                    key={idx}
                    className="h-20 rounded-2xl border border-[#E4E7EC] dark:border-[#29384A] bg-white dark:bg-[#172A3A]"
                  />
                ))}
              </div>

              <p className="text-xs text-[#667085] dark:text-[#AAB6C5]">
                {authLoading
                  ? 'Vérification de votre session...'
                  : 'Chargement de votre espace Nka Wari...'}
              </p>
            </div>
          ) : !user && !isDemoMode && !isLoginRoute ? (
            <Navigate to={ROUTES.AUTH.LOGIN} replace />
          ) : (
            <Outlet />
          )}
        </main>

        <footer className="border-t border-[#E4E7EC] dark:border-[#29384A] px-4 sm:px-8 py-4 text-[11px] text-[#667085] dark:text-[#AAB6C5] flex flex-wrap items-center justify-between gap-2">
          <span>
            Nka Wari — Votre argent. Votre maîtrise. · Marché burkinabè (XOF / FCFA)
          </span>
          <span>
            {isDemoMode
              ? DEMO_DISCLAIMER
              : 'Saisie manuelle Mobile Money & Banques · Aucune intégration opérateur connectée'}
          </span>
        </footer>
      </div>

      {/* Navigation inférieure mobile conforme au cahier de référence */}
      <nav
        aria-label="Navigation mobile"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 h-14 bg-white dark:bg-[#172A3A] border-t border-[#E4E7EC] dark:border-[#29384A] grid grid-cols-5"
      >
        {!isBusinessRoute ? (
          <>
            <NavLink
              to={ROUTES.PERSONAL.OVERVIEW}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                  isActive
                    ? 'text-[#176C89] dark:text-[#48A9C9]'
                    : 'text-[#667085] dark:text-[#AAB6C5]'
                }`
              }
            >
              <Home className="w-4 h-4" />
              <span>Accueil</span>
            </NavLink>
            <NavLink
              to={ROUTES.PERSONAL.TRANSACTIONS}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                  isActive
                    ? 'text-[#176C89] dark:text-[#48A9C9]'
                    : 'text-[#667085] dark:text-[#AAB6C5]'
                }`
              }
            >
              <Repeat className="w-4 h-4" />
              <span>Transactions</span>
            </NavLink>
            <NavLink
              to={ROUTES.PERSONAL.ACCOUNTS}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                  isActive
                    ? 'text-[#176C89] dark:text-[#48A9C9]'
                    : 'text-[#667085] dark:text-[#AAB6C5]'
                }`
              }
            >
              <Wallet className="w-4 h-4" />
              <span>Comptes</span>
            </NavLink>
            <NavLink
              to={ROUTES.PERSONAL.REPORTS}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                  isActive
                    ? 'text-[#176C89] dark:text-[#48A9C9]'
                    : 'text-[#667085] dark:text-[#AAB6C5]'
                }`
              }
            >
              <BarChart3 className="w-4 h-4" />
              <span>Rapports</span>
            </NavLink>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-[#667085] dark:text-[#AAB6C5]"
            >
              <Menu className="w-4 h-4" />
              <span>Menu</span>
            </button>
          </>
        ) : (
          <>
            <NavLink
              to={
                resolvedRouteBusiness
                  ? getBusinessModulePath(
                      resolvedRouteBusiness.id,
                      'overview',
                      activeRouteActivityId
                    )
                  : ROUTES.BUSINESS.ROOT
              }
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                resolvedRouteBusiness && urlBusinessModule === 'overview'
                  ? 'text-[#176C89] dark:text-[#48A9C9]'
                  : 'text-[#667085] dark:text-[#AAB6C5]'
              }`}
            >
              <Home className="w-4 h-4" />
              <span>Accueil</span>
            </NavLink>
            <NavLink
              to={
                resolvedRouteBusiness
                  ? getBusinessModulePath(
                      resolvedRouteBusiness.id,
                      'activities',
                      activeRouteActivityId
                    )
                  : ROUTES.BUSINESS.ROOT
              }
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                resolvedRouteBusiness && urlBusinessModule === 'activities'
                  ? 'text-[#176C89] dark:text-[#48A9C9]'
                  : 'text-[#667085] dark:text-[#AAB6C5]'
              }`}
            >
              <Layers className="w-4 h-4" />
              <span>Activités</span>
            </NavLink>
            <NavLink
              to={
                resolvedRouteBusiness
                  ? getBusinessModulePath(
                      resolvedRouteBusiness.id,
                      'transactions',
                      activeRouteActivityId
                    )
                  : ROUTES.BUSINESS.ROOT
              }
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                resolvedRouteBusiness && urlBusinessModule === 'transactions'
                  ? 'text-[#176C89] dark:text-[#48A9C9]'
                  : 'text-[#667085] dark:text-[#AAB6C5]'
              }`}
            >
              <Repeat className="w-4 h-4" />
              <span>Transactions</span>
            </NavLink>
            <NavLink
              to={
                resolvedRouteBusiness
                  ? getBusinessModulePath(
                      resolvedRouteBusiness.id,
                      'invoices',
                      activeRouteActivityId
                    )
                  : ROUTES.BUSINESS.ROOT
              }
              className={`flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                resolvedRouteBusiness && urlBusinessModule === 'invoices'
                  ? 'text-[#176C89] dark:text-[#48A9C9]'
                  : 'text-[#667085] dark:text-[#AAB6C5]'
              }`}
            >
              <FileCheck className="w-4 h-4" />
              <span>Gestion</span>
            </NavLink>
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium text-[#667085] dark:text-[#AAB6C5]"
            >
              <Menu className="w-4 h-4" />
              <span>Menu</span>
            </button>
          </>
        )}
      </nav>

      {/* Modales de saisie */}
      <SpaceModals
        modal={modal}
        ownerUid={user?.uid ?? 'demo'}
        onClose={() => setModal(null)}
        spaceType={isBusinessRoute ? 'BUSINESS' : 'PERSONAL'}
        activeBusinessId={
          isBusinessRoute ? resolvedRouteBusiness?.id ?? null : null
        }
        activeActivityId={
          isBusinessRoute && activeRouteActivityId !== 'ALL'
            ? activeRouteActivityId
            : null
        }
        activities={
          isBusinessRoute ? resolvedRouteBusiness?.activities ?? [] : []
        }
        accounts={modalAccounts}
        onCreateBusiness={async (payload) => {
          const created = await handleCreateBusiness(payload);
          const createdId = typeof created?.id === 'string' ? created.id.trim() : '';
          if (!createdId || createdId === 'undefined' || createdId === 'null') {
            const message =
              'Impossible d’ouvrir le nouvel espace professionnel : identifiant manquant ou invalide.';
            setFeedback({ kind: 'error', message });
            throw new AppError(message, { code: 'SERVER', retryable: true });
          }
          navigate(getBusinessModulePath(createdId, 'overview'));
        }}
        onCreateActivity={async (payload) => {
          if (!isBusinessRoute || !urlWorkspaceId || !resolvedRouteBusiness) {
            throw new AppError(
              'Espace professionnel introuvable ou inaccessible.',
              { code: 'VALIDATION' }
            );
          }
          const created = await handleCreateActivity({
            workspaceId: resolvedRouteBusiness.id,
            ...payload,
          });
          const createdActId =
            typeof created?.id === 'string' ? created.id.trim() : '';
          if (
            !createdActId ||
            createdActId === 'undefined' ||
            createdActId === 'null'
          ) {
            throw new AppError(
              'Impossible de sélectionner la nouvelle activité : identifiant invalide.',
              { code: 'SERVER', retryable: true }
            );
          }
          if (created.businessSpaceId !== resolvedRouteBusiness.id) {
            throw new AppError(
              'L’activité créée n’appartient pas à l’espace professionnel courant.',
              { code: 'SERVER', retryable: true }
            );
          }
          const nextParams = new URLSearchParams(search);
          nextParams.set('activity', createdActId);
          navigate({
            pathname,
            search: `?${nextParams.toString()}`,
          });
        }}
        onCreateAccount={async (payload) => {
          await handleCreateAccount({
            ...payload,
            spaceType: isBusinessRoute ? 'BUSINESS' : 'PERSONAL',
            workspaceId: isBusinessRoute ? urlWorkspaceId : null,
          });
        }}
        onCreateTransaction={handleCreateTransaction}
        onCreateTransfer={handleCreateTransfer}
        transferIntentState={transferIntentState}
        onReconcileTransferIntent={reconcileTransferIntent}
      />

      {/* Confirmation avant écriture compensatoire */}
      <ConfirmDialog
        open={Boolean(pendingCompensationTx)}
        title="Confirmer l’écriture compensatoire"
        description={
          pendingCompensationTx
            ? `L’écriture d’origine « ${pendingCompensationTx.label} » reste immuable dans le journal. Voulez-vous créer une écriture compensatoire de sens opposé pour l’annuler comptablement ?`
            : ''
        }
        confirmLabel="Créer l’écriture compensatoire"
        destructive
        loading={compensating}
        error={compensationError}
        onConfirm={executeCompensation}
        onCancel={() => {
          if (!compensating) {
            clearCompensationError();
            setPendingCompensationTx(null);
          }
        }}
      />

      {/* Confirmation déconnexion (PDF Page 6) */}
      <ConfirmDialog
        open={logoutConfirmOpen}
        title="Voulez-vous vraiment vous déconnecter ?"
        description="Votre session en cours sera fermée sur cet appareil. Vos données enregistrées restent protégées dans votre espace Nka Wari."
        confirmLabel="Se déconnecter"
        destructive
        loading={loggingOut}
        error={logoutError}
        onConfirm={async () => {
          const ok = await handleLogoutConfirm();
          if (ok) {
            clearLogoutError();
            setLogoutConfirmOpen(false);
          }
        }}
        onCancel={() => {
          if (!loggingOut) {
            clearLogoutError();
            setLogoutConfirmOpen(false);
          }
        }}
      />
    </div>
  );
};
