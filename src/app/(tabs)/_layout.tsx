import { Tabs, usePathname, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { Animated, View } from 'react-native';
import {
  GestureHandlerRootView,
  PanGestureHandler,
  State,
  type PanGestureHandlerStateChangeEvent,
} from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { TAB_ROUTES } from '../../navigation/routeState';
import {
  getMainTabSwipeInterpolateConfig,
  resolveMainTabSwipeRelease,
  type MainTab,
} from '../../navigation/useMainTabSwipe';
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
  const styles = useMemo(() => makeStyles(colors), [colors]);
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
  const styles = useMemo(() => makeStyles(colors), [colors]);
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

  const [rawDragX] = useState(() => new Animated.Value(0));
  const [settleX] = useState(() => new Animated.Value(0));
  const currentTabRef = useRef(currentTab);
  const swipeEnabledRef = useRef(swipeEnabled);
  const onSelectTabRef = useRef(handleSwipeSelectTab);
  useEffect(() => {
    currentTabRef.current = currentTab;
    swipeEnabledRef.current = swipeEnabled;
    onSelectTabRef.current = handleSwipeSelectTab;
  }, [currentTab, swipeEnabled, handleSwipeSelectTab]);

  useEffect(() => {
    if (!swipeEnabled) {
      rawDragX.setValue(0);
      settleX.setValue(0);
    }
  }, [swipeEnabled, rawDragX, settleX]);

  const interpolateConfig = useMemo(
    () => getMainTabSwipeInterpolateConfig(currentTab),
    [currentTab],
  );
  const translateX = useMemo(
    () =>
      Animated.add(
        rawDragX.interpolate({
          inputRange: interpolateConfig.inputRange,
          outputRange: interpolateConfig.outputRange,
          extrapolate: 'clamp',
        }),
        settleX,
      ),
    [rawDragX, settleX, interpolateConfig],
  );

  const onGestureEvent = useMemo(
    () =>
      Animated.event([{ nativeEvent: { translationX: rawDragX } }], {
        useNativeDriver: true,
      }),
    [rawDragX],
  );

  const onHandlerStateChange = useCallback(
    (event: PanGestureHandlerStateChangeEvent) => {
      const { state, translationX, velocityX } = event.nativeEvent;
      if (state === State.END) {
        const activeTab = currentTabRef.current;
        const isEnabled = swipeEnabledRef.current;
        const { nextTab, entryOffset } = resolveMainTabSwipeRelease(
          translationX,
          velocityX / 1000,
          activeTab,
          isEnabled,
        );
        if (nextTab) {
          rawDragX.setValue(0);
          settleX.setValue(entryOffset);
          Animated.spring(settleX, {
            toValue: 0,
            useNativeDriver: true,
            tension: 110,
            friction: 16,
          }).start();
          requestAnimationFrame(() => {
            onSelectTabRef.current(nextTab);
          });
          return;
        }
        Animated.spring(rawDragX, {
          toValue: 0,
          useNativeDriver: true,
          tension: 120,
          friction: 16,
        }).start();
      } else if (state === State.CANCELLED || state === State.FAILED) {
        Animated.spring(rawDragX, {
          toValue: 0,
          useNativeDriver: true,
          tension: 120,
          friction: 16,
        }).start();
      }
    },
    [rawDragX, settleX],
  );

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
    <GestureHandlerRootView style={{ flex: 1 }}>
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
        <PanGestureHandler
          enabled={swipeEnabled}
          activeOffsetX={[-18, 18]}
          failOffsetY={[-12, 12]}
          onGestureEvent={onGestureEvent}
          onHandlerStateChange={onHandlerStateChange}
        >
          <Animated.View style={[{ flex: 1 }, { transform: [{ translateX }] }]}>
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
        </PanGestureHandler>
      </View>
    </GestureHandlerRootView>
  );
}
