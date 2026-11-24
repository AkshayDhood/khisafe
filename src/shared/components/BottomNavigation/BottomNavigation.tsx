import { memo } from 'react';
import { Pressable, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { makeStyles } from '../../theme/makeStyles';
import { useAppNavigation } from '../../../navigation/useAppNavigation';
import TabButton from '../TabButton/TabButton';

function BottomNavigation({
  navigation,
  styles,
  onAdd,
  disabled = false,
}: {
  navigation: ReturnType<typeof useAppNavigation>;
  styles: ReturnType<typeof makeStyles>;
  onAdd: () => void;
  disabled?: boolean;
}) {
  const { tab } = navigation;
  return (
    <View style={styles.bottomBar}>
      <TabButton
        label="Home"
        icon="home-variant-outline"
        selected={tab === 'home'}
        onPress={() => navigation.selectTab('home')}
        styles={styles}
        disabled={disabled}
      />
      <TabButton
        label="Reports"
        icon="chart-donut"
        selected={tab === 'reports'}
        onPress={() => navigation.selectTab('reports')}
        styles={styles}
        disabled={disabled}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Add transaction"
        accessibilityState={{ disabled }}
        disabled={disabled}
        style={styles.addButton}
        onPress={onAdd}
      >
        <MaterialCommunityIcons name="plus" size={27} color="#FFFFFF" />
      </Pressable>
      <TabButton
        label="Loans"
        icon="swap-horizontal"
        selected={tab === 'loans'}
        onPress={() => navigation.selectTab('loans')}
        styles={styles}
        disabled={disabled}
      />
      <TabButton
        label="Investments"
        icon="chart-line"
        selected={tab === 'investments'}
        onPress={() => navigation.selectTab('investments')}
        styles={styles}
        disabled={disabled}
      />
    </View>
  );
}

export default memo(BottomNavigation);
