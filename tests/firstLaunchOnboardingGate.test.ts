import { describe, expect, it, jest } from '@jest/globals';
import type { ReactElement } from 'react';
import KhisafeMainContent from '../src/presentation/KhisafeMainContent';
import TabsLayout from '../src/app/(tabs)/_layout';
import HomeScreen, { HomeLoading } from '../src/features/home/screens/HomeScreen';
import BankOnboardingScreen from '../src/features/onboarding/screens/BankOnboardingScreen';
import BottomNavigation from '../src/shared/components/BottomNavigation/BottomNavigation';
import { createHookHarness } from './setup/hookTestRunner';
import type { KhisafeSnapshot } from '../src/shared/types/appTypes';
import type { useKhisafeSnapshot } from '../src/features/home/hooks/useKhisafeSnapshot';
import type { useBiometricLock } from '../src/core/security/hooks/useBiometricLock';
import type { useAppNavigation } from '../src/navigation/useAppNavigation';
import { LIGHT } from '../src/shared/theme/makeStyles';
import VaultHomeScreen from '../src/features/vault/screens/VaultHomeScreen';
import VaultItemDetailScreen from '../src/features/vault/screens/VaultItemDetailScreen';
import SettingsScreen from '../src/features/settings/screens/SettingsScreen';
import FormSheet from '../src/app/components/FormSheet/FormSheet';
import * as vault from '../src/core/vault';
import * as expoClient from '../src/core/database/connection/expoClient';
import { notifyDataChanged } from '../src/core/database/initialization/notify';
import type { FinanceDataStore } from '../src/providers/FinanceDataContext';
import type { DbClient } from '../src/core/database/connection/adapter';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import type { VaultItem } from '../src/core/vault';
import {
  AppLockedScreen,
  DatabaseLoadingScreen,
  SnapshotErrorScreen,
} from '../src/presentation/components/AppStatusViews';

let mockFinanceStore: FinanceDataStore | null = null;

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { extra: { appEnv: 'development' } } },
}));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC: 2 },
  getEnrolledLevelAsync: jest.fn(async () => 0),
  authenticateAsync: jest.fn(async () => ({ success: true })),
}));
jest.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3, HIGH: 4 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  scheduleNotificationAsync: jest.fn(async () => ''),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-file-system', () => ({ File: jest.fn(), Paths: { cache: '', document: '' } }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));
jest.mock('expo-router', () => ({
  Tabs: Object.assign(({ tabBar }: { tabBar: (p: unknown) => unknown }) => tabBar, {
    Screen: () => null,
  }),
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    navigate: jest.fn(),
    back: jest.fn(),
  }),
  usePathname: () => '/',
  useLocalSearchParams: () => ({}),
  useIsFocused: () => true,
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock('react-native', () => ({
  ...jest.requireActual<typeof import('react-native')>('react-native'),
  ActivityIndicator: 'ActivityIndicator',
  Alert: { alert: jest.fn() },
  AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
  PermissionsAndroid: {
    PERMISSIONS: { RECEIVE_SMS: 'android.permission.RECEIVE_SMS' },
    check: jest.fn(async () => false),
  },
}));
jest.mock('../src/shared/theme/ThemeProvider', () => ({
  useTheme: () => ({
    themeMode: 'light',
    isDark: false,
    colors: LIGHT,
    updateTheme: jest.fn(),
  }),
}));
jest.mock('../src/providers/FinanceDataContext', () => ({
  useFinanceDataStore: () => mockFinanceStore,
}));
jest.mock('../src/core/vault', () => ({
  ...jest.requireActual<typeof import('../src/core/vault')>('../src/core/vault'),
}));
jest.mock('../src/features/home/screens/HomeScreen', () => ({
  __esModule: true,
  default: () => null,
  HomeLoading: () => null,
}));
jest.mock('../src/features/onboarding/screens/BankOnboardingScreen', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../src/shared/components/BottomNavigation/BottomNavigation', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../src/features/home/hooks/useHomeData', () => ({
  useHomeData: () => ({
    data: {
      currentDate: '2026-11-27',
      accountBalances: [],
      creditCardDues: 0,
      totals: { incomePaise: 0, expensePaise: 0, netPaise: 0 },
      dailyTotals: { incomePaise: 0, expensePaise: 0, netPaise: 0 },
      monthlyBudgetPaise: 0,
      recentTransactions: [],
      upcomingRecurring: [],
      openLoans: [],
      repayments: [],
    },
    loading: false,
    error: null,
    refresh: jest.fn(async () => undefined),
    clear: jest.fn(),
    clearData: jest.fn(),
  }),
}));
jest.mock('../src/features/transactions/hooks/usePaginatedTransactions', () => ({
  usePaginatedTransactions: () => ({
    transactions: [],
    loading: false,
    loadingMore: false,
    hasMore: false,
    totalCount: 0,
    error: null,
    refresh: jest.fn(async () => undefined),
    loadMore: jest.fn(async () => undefined),
    clear: jest.fn(),
    clearData: jest.fn(),
  }),
}));
jest.mock('../src/features/reports/hooks/useReportsData', () => ({
  useReportsData: () => ({
    data: null,
    loading: false,
    error: null,
    refresh: jest.fn(async () => undefined),
    clear: jest.fn(),
    clearData: jest.fn(),
  }),
}));
jest.mock('../src/features/loans/hooks/useLoansData', () => ({
  useLoansData: () => ({
    data: null,
    loading: false,
    error: null,
    refresh: jest.fn(async () => undefined),
    clear: jest.fn(),
    clearData: jest.fn(),
  }),
}));
jest.mock('../src/features/investments/hooks/useInvestmentsData', () => ({
  useInvestmentsData: () => ({
    data: null,
    loading: false,
    error: null,
    refresh: jest.fn(async () => undefined),
    clear: jest.fn(),
    clearData: jest.fn(),
  }),
}));

const mockUseSharedBiometricLock = jest.fn();
const mockUseSharedKhisafeSnapshot = jest.fn();
jest.mock('../src/providers/AppProviders', () => ({
  useSharedBiometricLock: () => mockUseSharedBiometricLock(),
  useSharedKhisafeSnapshot: () => mockUseSharedKhisafeSnapshot(),
  useTabBarCoordination: () => ({
    nestedInvestment: false,
    openAddTransaction: jest.fn(),
  }),
}));

function findElements(
  node: unknown,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>>[] {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap((child) => findElements(child, predicate));
  const el = node as ReactElement<Record<string, unknown>>;
  const matches = predicate(el) ? [el] : [];
  const children = el.props?.children;
  return children ? [...matches, ...findElements(children, predicate)] : matches;
}

function makeSnapshot(bankAccountOnboardingCompleted: boolean): KhisafeSnapshot {
  return {
    accounts: [],
    categories: [],
    transactions: [],
    loans: [],
    repayments: [],
    budgets: [],
    overallMonthlyBudgetPaise: 0,
    recurring: [],
    themeMode: 'light',
    hideAmounts: false,
    defaultAccountId: null,
    lastUsedAccountsByPaymentMethod: {},
    bankAccountOnboardingCompleted,
    creditCardOnboardingCompleted: true,
    smsDetectionEnabled: false,
    smsAutoAddTransactionsEnabled: false,
    smsLastReceivedAt: null,
    smsLastProcessingStatus: null,
    smsLastFailureReason: null,
    notificationsEnabled: false,
    notificationTime: '09:00',
    pendingTransactions: [],
    investments: null,
  };
}

function makeNavigation(): ReturnType<typeof useAppNavigation> {
  return {
    pathname: '/',
    params: {},
    isFocused: true,
    tab: 'home',
    showTransactions: false,
    showAccountDetails: false,
    showLoansDetails: false,
    showPendingTransactions: false,
    showCustomSmsRules: false,
    showCustomSmsRuleEdit: false,
    showRecurringReminders: false,
    showRdPending: false,
    showInvestmentActivity: false,
    showVault: false,
    showSettings: false,
    isWidgetAddRoute: false,
    openTab: jest.fn(),
    openTransactions: jest.fn(),
    openAccountDetails: jest.fn(),
    openLoansDetails: jest.fn(),
    openPendingTransactions: jest.fn(),
    openCustomSmsRules: jest.fn(),
    openCustomSmsRuleEdit: jest.fn(),
    openRecurringReminders: jest.fn(),
    openRdPending: jest.fn(),
    openInvestmentActivity: jest.fn(),
    openVault: jest.fn(),
    openSettings: jest.fn(),
    closeWidgetAdd: jest.fn(),
    goBack: jest.fn(),
  } as unknown as ReturnType<typeof useAppNavigation>;
}

function renderMainContent(opts: {
  locked: boolean;
  busy: boolean;
  snapshot: KhisafeSnapshot | null;
  error?: string | null;
}) {
  const snapshotState: ReturnType<typeof useKhisafeSnapshot> = {
    snapshot: opts.snapshot,
    busy: opts.busy,
    showSlowLoading: false,
    error: opts.error ?? null,
    setError: jest.fn(),
    smsPermissionGranted: false,
    setSmsPermissionGranted: jest.fn(),
    snapshotComplete: opts.snapshot !== null,
    refresh: jest.fn(async () => undefined),
    updateLastUsedAccountInSnapshot: jest.fn(),
    clearSensitiveData: jest.fn(),
    setLocked: jest.fn(),
  };
  const biometric: ReturnType<typeof useBiometricLock> = {
    locked: opts.locked,
    unlock: jest.fn(async () => true),
  };
  const harness = createHookHarness(
    () =>
      KhisafeMainContent({
        inTabNavigator: true,
        navigation: makeNavigation(),
        snapshotState,
        biometric,
      }),
    undefined,
  );
  const tree = harness.current;
  harness.unmount();
  return tree;
}

describe('First-Launch Home Screen Flash & Onboarding Gating', () => {
  it('1. fresh installation renders neutral loading state (never HomeLoading or HomeScreen) before onboarding status resolves', () => {
    const tree = renderMainContent({ locked: false, busy: true, snapshot: null });

    expect(findElements(tree, (el) => el.type === HomeLoading)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === HomeScreen)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === BottomNavigation)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === BankOnboardingScreen)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === DatabaseLoadingScreen)).toHaveLength(1);
  });

  describe('Vault refresh lifecycle', () => {
    it('loads non-password Vault fields, omits password from shared state, and discards stale refreshes across lock', async () => {
      const { FinanceDataStore: Store } = jest.requireActual<
        typeof import('../src/providers/FinanceDataContext')
      >('../src/providers/FinanceDataContext');
      const store = new Store();
      mockFinanceStore = store;
      const empty = { categories: [], items: [] };
      store.setVaultResult(empty);
      jest.spyOn(expoClient, 'getDatabase').mockResolvedValue({} as DbClient);
      const mockedVault = jest.requireMock<typeof import('../src/core/vault')>('../src/core/vault');
      jest.spyOn(mockedVault, 'seedVaultCategoriesIfEmpty').mockResolvedValue([]);
      const category = { id: 'category', name: 'Private', createdAt: '', updatedAt: '' };
      const item: VaultItem = {
        id: 'item',
        type: 'PASSWORD',
        title: 'Private',
        categoryId: 'category',
        isArchived: false,
        isDeleted: false,
        deletedAt: null,
        createdAt: '',
        updatedAt: '',
      };
      jest.spyOn(mockedVault, 'listVaultCategories').mockResolvedValue([category]);
      jest.spyOn(mockedVault, 'listVaultItems').mockResolvedValue([item]);
      type Result = Awaited<ReturnType<typeof vault.getVaultItemWithFields>>;
      let resolveOld!: (value: Result) => void;
      let oldStarted!: () => void;
      const oldLoading = new Promise<void>((resolve) => {
        oldStarted = resolve;
      });
      jest
        .spyOn(mockedVault, 'getVaultItemWithFields')
        .mockImplementationOnce(() => {
          oldStarted();
          return new Promise<Result>((done) => {
            resolveOld = done;
          });
        })
        .mockResolvedValue({ item, fields: { username: 'octocat' } });
      const snapshotState: ReturnType<typeof useKhisafeSnapshot> = {
        snapshot: makeSnapshot(true),
        busy: false,
        showSlowLoading: false,
        error: null,
        setError: jest.fn(),
        smsPermissionGranted: false,
        setSmsPermissionGranted: jest.fn(),
        snapshotComplete: true,
        refresh: jest.fn(async () => undefined),
        updateLastUsedAccountInSnapshot: jest.fn(),
        clearSensitiveData: jest.fn(),
        setLocked: jest.fn(),
      };
      const navigation = { ...makeNavigation(), showVault: true };
      const harness = createHookHarness(
        (locked: boolean) =>
          KhisafeMainContent({
            inTabNavigator: true,
            navigation,
            snapshotState,
            biometric: {
              locked,
              unlock: jest.fn(async () => true),
            },
          }),
        false as boolean,
      );
      const vaultProps = () =>
        findElements(harness.current, (element) => element.type === VaultHomeScreen)[0]?.props;
      try {
        const oldRefresh = notifyDataChanged('vault');
        await oldLoading;
        store.setLocked(true);
        harness.rerender(true);
        resolveOld({ item, fields: { username: 'stale-user' } });
        await oldRefresh;
        expect(store.vaultData).toBeNull();

        store.setLocked(false);
        store.setVaultResult(empty);
        harness.rerender(false);
        await notifyDataChanged('vault');
        harness.rerender(false);
        expect(vaultProps()?.items).toEqual([
          expect.objectContaining({ id: 'item', username: 'octocat' }),
        ]);
        const firstItem = (vaultProps()?.items as Record<string, unknown>[] | undefined)?.[0];
        expect(firstItem?.password).toBeUndefined();
      } finally {
        harness.unmount();
        mockFinanceStore = null;
        jest.restoreAllMocks();
      }
    });
  });

  it('2. incomplete onboarding renders BankOnboardingScreen directly without HomeScreen or HomeLoading', () => {
    const tree = renderMainContent({
      locked: false,
      busy: false,
      snapshot: makeSnapshot(false),
    });

    expect(findElements(tree, (el) => el.type === BankOnboardingScreen)).toHaveLength(1);
    expect(findElements(tree, (el) => el.type === HomeScreen)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === HomeLoading)).toHaveLength(0);
  });

  it('3. completed or skipped onboarding renders HomeScreen directly without BankOnboardingScreen', () => {
    const tree = renderMainContent({
      locked: false,
      busy: false,
      snapshot: makeSnapshot(true),
    });

    expect(findElements(tree, (el) => el.type === HomeScreen)).toHaveLength(1);
    expect(findElements(tree, (el) => el.type === BankOnboardingScreen)).toHaveLength(0);
  });

  it('4. locked state takes precedence over loading and onboarding without exposing Home or onboarding', () => {
    const tree = renderMainContent({
      locked: true,
      busy: true,
      snapshot: makeSnapshot(false),
    });

    expect(findElements(tree, (el) => el.type === HomeScreen)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === HomeLoading)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === BankOnboardingScreen)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === AppLockedScreen)).toHaveLength(1);
  });

  it('5. initialization failure shows error/retry state rather than HomeScreen or HomeLoading', () => {
    const tree = renderMainContent({
      locked: false,
      busy: false,
      snapshot: null,
      error: 'Database failed to open',
    });

    expect(findElements(tree, (el) => el.type === HomeScreen)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === HomeLoading)).toHaveLength(0);
    expect(findElements(tree, (el) => el.type === SnapshotErrorScreen)).toHaveLength(1);
  });

  it('6. PersistentTabBar in TabsLayout returns null until snapshot resolves and onboarding is complete', () => {
    const renderTabBarFor = (state: {
      locked: boolean;
      busy: boolean;
      snapshot: KhisafeSnapshot | null;
    }) => {
      mockUseSharedBiometricLock.mockReturnValue({ locked: state.locked });
      mockUseSharedKhisafeSnapshot.mockReturnValue({
        busy: state.busy,
        snapshot: state.snapshot,
      });

      const layoutHarness = createHookHarness(() => TabsLayout(), undefined);
      const tabsEl = findElements(
        layoutHarness.current,
        (el) => typeof el.props.tabBar === 'function',
      )[0]!;
      const tabBarFn = tabsEl.props.tabBar as (p: unknown) => ReactElement;
      const barElement = tabBarFn({
        state: { index: 0, routes: [{ key: 'index-0', name: 'index' }] },
        navigateToTab: jest.fn(),
      }) as ReactElement;
      const barHarness = createHookHarness(
        () => (barElement.type as (p: unknown) => ReactElement | null)(barElement.props),
        undefined,
      );
      const bar = barHarness.current;
      barHarness.unmount();
      layoutHarness.unmount();
      return bar;
    };

    // Initial startup (snapshot null) -> no tab bar
    expect(renderTabBarFor({ locked: false, busy: true, snapshot: null })).toBeNull();
    // Incomplete onboarding -> no tab bar
    expect(
      renderTabBarFor({ locked: false, busy: false, snapshot: makeSnapshot(false) }),
    ).toBeNull();
    // Locked -> no tab bar
    expect(renderTabBarFor({ locked: true, busy: false, snapshot: makeSnapshot(true) })).toBeNull();
    // Unlocked + onboarding completed -> renders BottomNavigation
    const readyBar = renderTabBarFor({
      locked: false,
      busy: false,
      snapshot: makeSnapshot(true),
    });
    expect(readyBar?.type).toBe(BottomNavigation);
  });
});
