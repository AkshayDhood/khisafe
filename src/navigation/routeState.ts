import type { AppTab } from '../shared/types/appTypes';

export const TAB_ROUTES = {
  home: '/',
  reports: '/reports',
  loans: '/loans',
  investments: '/investments',
  settings: '/settings',
} as const;

export function isRootTabRoute(pathname: string): boolean {
  return Object.values(TAB_ROUTES).some((route) => route === pathname);
}

type AppRouteState = {
  showTransactions: boolean;
  showAccountDetails: boolean;
  showLoansDetails: boolean;
  showPendingTransactions: boolean;
  showRecurringReminders: boolean;
  showRdPending: boolean;
  showInvestmentActivity: boolean;
  showAccounts: boolean;
  showCategories: boolean;
  isWidgetAddRoute: boolean;
  showVault: boolean;
  tab: AppTab;
};

export function shouldOpenWidgetAdd(
  widgetScreen: boolean,
  focused: boolean,
  loaded: boolean,
  locked: boolean,
  handled: boolean,
): boolean {
  return widgetScreen && focused && loaded && !locked && !handled;
}

export function getAppRouteState(pathname: string): AppRouteState {
  const showTransactions = pathname === '/transactions';
  const showAccountDetails = pathname === '/account-details';
  const showLoansDetails = pathname === '/loans-details';
  const showPendingTransactions =
    pathname === '/pending-transactions' || pathname === '/sms-review';
  const showRecurringReminders = pathname === '/recurring-reminders';
  const showRdPending = pathname === '/rd-pending';
  const showInvestmentActivity = pathname === '/investment-activity';
  const showAccounts = pathname === '/accounts';
  const showCategories = pathname === '/categories';
  const isWidgetAddRoute = pathname === '/add';
  const showVault = pathname === '/vault';
  const tab: AppTab =
    pathname === '/reports'
      ? 'reports'
      : pathname === '/loans' || showLoansDetails
        ? 'loans'
        : pathname === '/investments' || showRdPending || showInvestmentActivity
          ? 'investments'
          : pathname === '/settings' ||
              showPendingTransactions ||
              showRecurringReminders ||
              showAccounts ||
              showCategories
            ? 'settings'
            : 'home';

  return {
    showTransactions,
    showAccountDetails,
    showLoansDetails,
    showPendingTransactions,
    showRecurringReminders,
    showRdPending,
    showInvestmentActivity,
    showAccounts,
    showCategories,
    isWidgetAddRoute,
    showVault,
    tab,
  };
}
