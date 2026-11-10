import type { AppTab } from '../shared/types/appTypes';

export type AppRouteState = {
  showTransactions: boolean;
  showSmsReview: boolean;
  showRecurringReminders: boolean;
  isWidgetAddRoute: boolean;
  tab: AppTab;
};

export function getAppRouteState(pathname: string): AppRouteState {
  const showTransactions = pathname === '/transactions';
  const showSmsReview = pathname === '/sms-review';
  const showRecurringReminders = pathname === '/recurring-reminders';
  const isWidgetAddRoute = pathname === '/add';
  const tab: AppTab =
    pathname === '/reports'
      ? 'reports'
      : pathname === '/loans'
        ? 'loans'
        : pathname === '/investments'
          ? 'investments'
          : pathname === '/settings' || showSmsReview || showRecurringReminders
            ? 'settings'
            : 'home';

  return { showTransactions, showSmsReview, showRecurringReminders, isWidgetAddRoute, tab };
}
