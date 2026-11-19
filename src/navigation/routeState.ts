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

export type AppRouteState = {
  showTransactions: boolean;
  showAllLoans: boolean;
  showSmsReview: boolean;
  showRecurringReminders: boolean;
  showRdPending: boolean;
  showInvestmentActivity: boolean;
  isWidgetAddRoute: boolean;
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
  const showAllLoans = pathname === '/loans-details';
  const showSmsReview = pathname === '/sms-review';
  const showRecurringReminders = pathname === '/recurring-reminders';
  const showRdPending = pathname === '/rd-pending';
  const showInvestmentActivity = pathname === '/investment-activity';
  const isWidgetAddRoute = pathname === '/add';
  const tab: AppTab =
    pathname === '/reports'
      ? 'reports'
      : pathname === '/loans' || showAllLoans
        ? 'loans'
        : pathname === '/investments' || showRdPending || showInvestmentActivity
          ? 'investments'
          : pathname === '/settings' || showSmsReview || showRecurringReminders
            ? 'settings'
            : 'home';

  return {
    showTransactions,
    showAllLoans,
    showSmsReview,
    showRecurringReminders,
    showRdPending,
    showInvestmentActivity,
    isWidgetAddRoute,
    tab,
  };
}
