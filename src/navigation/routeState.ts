import type { AppTab } from '../shared/types/appTypes';

export type AppRouteState = {
  showTransactions: boolean;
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
  const showSmsReview = pathname === '/sms-review';
  const showRecurringReminders = pathname === '/recurring-reminders';
  const showRdPending = pathname === '/rd-pending';
  const showInvestmentActivity = pathname === '/investment-activity';
  const isWidgetAddRoute = pathname === '/add';
  const tab: AppTab =
    pathname === '/reports'
      ? 'reports'
      : pathname === '/loans'
        ? 'loans'
        : pathname === '/investments' || showRdPending || showInvestmentActivity
          ? 'investments'
          : pathname === '/settings' || showSmsReview || showRecurringReminders
            ? 'settings'
            : 'home';

  return {
    showTransactions,
    showSmsReview,
    showRecurringReminders,
    showRdPending,
    showInvestmentActivity,
    isWidgetAddRoute,
    tab,
  };
}
