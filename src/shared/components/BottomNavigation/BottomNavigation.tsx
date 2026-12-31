import { memo } from 'react';
import { Pressable, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { makeStyles } from '../../theme/makeStyles';
import { useTheme } from '../../theme/ThemeProvider';
import { useAppNavigation } from '../../../navigation/useAppNavigation';
import type { AppTab } from '../../types/appTypes';
import TabButton from '../TabButton/TabButton';

function BottomNavigation({
  navigation,
  tab: tabProp,
  onSelectTab,
  styles,
  onAdd,
  disabled = false,
}: {
  navigation?: ReturnType<typeof useAppNavigation>;
  tab?: AppTab;
  onSelectTab?: (tab: AppTab) => void;
  styles: ReturnType<typeof makeStyles>;
  onAdd: () => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const tab = tabProp ?? navigation?.tab ?? 'home';
  const selectTab = onSelectTab ?? navigation?.selectTab ?? (() => undefined);

  return (
    <View style={styles.bottomBar}>
      <TabButton
        label="Home"
        icon="home-variant-outline"
        selected={tab === 'home'}
        onPress={() => selectTab('home')}
        styles={styles}
        disabled={disabled}
      />
      <TabButton
        label="Reports"
        icon="chart-donut"
        selected={tab === 'reports'}
        onPress={() => selectTab('reports')}
        styles={styles}
        disabled={disabled}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Add transaction"
        accessibilityState={{ disabled }}
        disabled={disabled}
        style={({ pressed }) => [
          styles.addButton,
          disabled && { opacity: 0.55 },
          pressed && !disabled && { opacity: 0.88, transform: [{ scale: 0.96 }] },
        ]}
        onPress={onAdd}
      >
        <MaterialCommunityIcons name="plus" size={27} color={colors.onAccent} />
      </Pressable>
      <TabButton
        label="Loans"
        icon="swap-horizontal"
        selected={tab === 'loans'}
        onPress={() => selectTab('loans')}
        styles={styles}
        disabled={disabled}
      />
      <TabButton
        label="Investments"
        icon="chart-line"
        selected={tab === 'investments'}
        onPress={() => selectTab('investments')}
        styles={styles}
        disabled={disabled}
      />
    </View>
  );
}

export default memo(BottomNavigation);
