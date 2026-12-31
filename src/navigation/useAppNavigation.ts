import { useIsFocused, useLocalSearchParams, useRoute, useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';
import {
  categoryTransactionRouteParams,
  homeTransactionRouteParams,
  type TransactionKindFilter,
} from '../features/transactions/utils/transactionFilters';
import type { AppTab } from '../shared/types/appTypes';
import type { InvestmentActivity } from '../shared/types/domain';
import { getAppRouteState, shouldOpenWidgetAdd, TAB_ROUTES } from './routeState';

export function useAppNavigation() {
  const route = useRoute();
  const pathname = route.name === 'index' ? '/' : `/${route.name}`;
  const router = useRouter();
  const isFocused = useIsFocused();
  const params = useLocalSearchParams<{
    id?: string | string[];
    path?: string | string[];
    filter?: string | string[];
    date?: string | string[];
    categoryId?: string | string[];
    start?: string | string[];
    end?: string | string[];
    open?: string | string[];
    module?: string | string[];
  }>();

  return {
    pathname,
    isFocused,
    params,
    ...getAppRouteState(pathname),
    goBack: () => {
      const isSettings = pathname === '/settings';
      const isVaultSettings =
        isSettings &&
        (params.module === 'vault' ||
          (Array.isArray(params.module) && params.module.includes('vault')));
      if (isVaultSettings) {
        return router.canGoBack() ? router.back() : router.replace('/vault');
      }
      if (isSettings) {
        return router.canGoBack() ? router.back() : router.replace('/');
      }
      if (pathname === '/vault') {
        return router.replace('/');
      }
      if (pathname.startsWith('/vault/')) {
        return router.canGoBack() ? router.back() : router.replace('/vault');
      }
      return router.canGoBack() ? router.back() : router.replace('/');
    },
    selectTab: (tab: AppTab) => router.navigate(TAB_ROUTES[tab]),
    openTransactions: () => router.push('/transactions'),
    openAccountDetails: (accountId: string) =>
      router.push({ pathname: '/account-details', params: { id: accountId } }),
    openVault: () => router.push('/vault'),
    openFinance: () => (router.canGoBack() ? router.back() : router.replace('/')),
    openSettings: (module?: 'finance' | 'vault') =>
      router.push(module ? { pathname: '/settings', params: { module } } : '/settings'),
    openPendingTransactions: () => router.push('/pending-transactions'),
    showAllPendingTransactions: () => router.replace('/pending-transactions'),
    openRecurringReminders: () => router.push('/recurring-reminders'),
    openAccounts: () => router.push('/accounts'),
    openCategories: () => router.push('/categories'),
    openCustomSmsRules: () => router.push('/custom-sms-rules'),
    openTransactionPreset: (preset: 'today-spending' | 'credit-card-dues', date: string) =>
      router.push({ pathname: '/transactions', params: homeTransactionRouteParams(preset, date) }),
    openCategoryTransactions: (input: {
      categoryId: string;
      kind?: TransactionKindFilter;
      start: string;
      end: string;
      today: string;
    }) =>
      router.push({
        pathname: '/transactions',
        params: categoryTransactionRouteParams(input),
      }),
    openLoansDetailsPreset: (path: 'lent' | 'borrowed' | 'settled') =>
      router.push({ pathname: '/loans-details', params: { path } }),
    openLoanDetail: (loanId: string) =>
      router.push({ pathname: '/loans-details', params: { id: loanId } }),
    openInvestmentActivity: () => router.push('/investment-activity'),
    openInvestment: (activity: InvestmentActivity) =>
      router.navigate({
        pathname: '/investments',
        params: { open: `${activity.module}:${activity.investmentId}` },
      }),
    openRdPending: (rdId?: string) =>
      router.push(rdId ? { pathname: '/rd-pending', params: { id: rdId } } : '/rd-pending'),
    closeWidgetAdd: () => {
      if (router.canDismiss()) router.dismissAll();
      router.replace('/');
    },
  };
}

export function useWidgetAddNavigation(
  widgetAddScreen: boolean,
  isWidgetAddRoute: boolean,
  isFocused: boolean,
  loaded: boolean,
  locked: boolean,
  onOpen: () => void,
) {
  const handled = useRef(false);
  const openRef = useRef(onOpen);

  useEffect(() => {
    openRef.current = onOpen;
  }, [onOpen]);

  useEffect(() => {
    if (!isWidgetAddRoute) {
      handled.current = false;
    } else if (shouldOpenWidgetAdd(widgetAddScreen, isFocused, loaded, locked, handled.current)) {
      handled.current = true;
      openRef.current();
    }
  }, [widgetAddScreen, isWidgetAddRoute, isFocused, loaded, locked]);
}
