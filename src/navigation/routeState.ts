import type { AppTab } from '../shared/types/appTypes';

export type AppRouteState = {
  showTransactions: boolean;
  showSmsReview: boolean;
  isWidgetAddRoute: boolean;
  tab: AppTab;
};

export function getAppRouteState(pathname: string): AppRouteState {
  const showTransactions = pathname === '/transactions';
  const showSmsReview = pathname === '/sms-review';
  const isWidgetAddRoute = pathname === '/add';
  const tab: AppTab =
    pathname === '/reports'
      ? 'reports'
      : pathname === '/loans'
        ? 'loans'
        : pathname === '/investments'
          ? 'investments'
          : pathname === '/settings' || showSmsReview
            ? 'settings'
            : 'home';

  return { showTransactions, showSmsReview, isWidgetAddRoute, tab };
}
