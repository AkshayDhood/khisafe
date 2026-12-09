import { Tabs, usePathname, useRouter } from 'expo-router';
import { useCallback, type ComponentProps } from 'react';
import { Animated, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TAB_ROUTES } from '../../navigation/routeState';
import { useMainTabSwipe, type MainTab } from '../../navigation/useMainTabSwipe';
import { shouldBlockForLoading } from '../../features/sms-import/utils/smsReviewNavigation';
import { shouldShowBankOnboarding } from '../../features/onboarding/services/bankOnboardingService';
import { shouldShowCreditCardOnboarding } from '../../features/onboarding/services/creditCardOnboardingService';
import {
  useSharedBiometricLock,
  useSharedKhisafeSnapshot,
  useTabBarCoordination,
} from '../../providers/AppProviders';
import BottomNavigation from '../../shared/components/BottomNavigation/BottomNavigation';
import { makeStyles } from '../../shared/theme/makeStyles';
import { useTheme } from '../../shared/theme/ThemeProvider';
import type { AppTab } from '../../shared/types/appTypes';

function routeNameToTab(routeName: string): MainTab {
  switch (routeName) {
    case 'reports':
      return 'reports';
    case 'loans':
      return 'loans';
    case 'investments':
      return 'investments';
    default:
      return 'home';
  }
}

function isTabUiVisible({
  locked,
  busy,
  snapshot,
  tab,
  nestedInvestment,
}: {
  locked: boolean;
  busy: boolean;
  snapshot: ReturnType<typeof useSharedKhisafeSnapshot>['snapshot'];
  tab: MainTab;
  nestedInvestment: boolean;
}): boolean {
  return !(
    locked ||
    snapshot === null ||
    (tab === 'investments' && nestedInvestment) ||
    shouldShowBankOnboarding({ locked, busy, snapshot }) ||
    shouldShowCreditCardOnboarding({ locked, busy, snapshot })
  );
}

function PersistentTabBar({
  activeRouteName,
  onSelectTab,
}: {
  activeRouteName: string;
  onSelectTab: (tab: AppTab) => void;
}) {
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  const { locked } = useSharedBiometricLock();
  const { busy, snapshot } = useSharedKhisafeSnapshot();
  const { nestedInvestment, openAddTransaction } = useTabBarCoordination();

  const tab = routeNameToTab(activeRouteName);
  if (!isTabUiVisible({ locked, busy, snapshot, tab, nestedInvestment })) {
    return null;
  }

  return (
    <BottomNavigation
      tab={tab}
      onSelectTab={onSelectTab}
      styles={styles}
      onAdd={openAddTransaction}
      disabled={shouldBlockForLoading(busy, snapshot !== null)}
    />
  );
}

type TabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];

export default function TabsLayout() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = makeStyles(colors);
  const router = useRouter();
  const pathname = usePathname();
  const { locked } = useSharedBiometricLock();
  const { busy, snapshot } = useSharedKhisafeSnapshot();
  const { nestedInvestment } = useTabBarCoordination();

  const currentTab = routeNameToTab(pathname === '/' ? 'index' : pathname.slice(1));
  const swipeEnabled = isTabUiVisible({
    locked,
    busy,
    snapshot,
    tab: currentTab,
    nestedInvestment,
  });
  const handleSwipeSelectTab = useCallback(
    (nextTab: MainTab) => {
      router.navigate(TAB_ROUTES[nextTab]);
    },
    [router],
  );
  const { panHandlers, swipeStyle } = useMainTabSwipe({
    currentTab,
    enabled: swipeEnabled,
    onSelectTab: handleSwipeSelectTab,
  });

  const renderTabBar = useCallback((props: TabBarProps) => {
    const activeRouteName = props.state.routes[props.state.index]?.name ?? 'index';
    return (
      <PersistentTabBar
        activeRouteName={activeRouteName}
        onSelectTab={(nextTab) => {
          const targetName = nextTab === 'home' ? 'index' : nextTab;
          const targetRoute = props.state.routes.find((route) => route.name === targetName);
          if (targetRoute) {
            props.navigateToTab(targetRoute.key);
          }
        }}
      />
    );
  }, []);

  return (
    <View
      style={[
        styles.appRoot,
        {
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <Animated.View style={[{ flex: 1 }, swipeStyle]} {...panHandlers}>
        <Tabs
          detachInactiveScreens={false}
          tabBar={renderTabBar}
          screenOptions={{
            headerShown: false,
            animation: 'none',
            lazy: false,
            sceneStyle: { backgroundColor: colors.background },
          }}
        >
          <Tabs.Screen name="index" />
          <Tabs.Screen name="reports" />
          <Tabs.Screen name="loans" />
          <Tabs.Screen name="investments" />
        </Tabs>
      </Animated.View>
    </View>
  );
}
