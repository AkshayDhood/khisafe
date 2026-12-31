import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ActivityIndicator, Text, View } from 'react-native';
import type { Palette, makeStyles } from '../../shared/theme/makeStyles';
import Button from '../../shared/components/Button/Button';

type ScreenInsets = {
  top: number;
  bottom: number;
  left: number;
  right: number;
};

type StatusViewProps = {
  inTabNavigator: boolean;
  insets: ScreenInsets;
  styles: ReturnType<typeof makeStyles>;
};

export function AppLockedScreen({
  inTabNavigator,
  insets,
  styles,
  colors,
  onUnlock,
}: StatusViewProps & {
  colors: Palette;
  onUnlock: () => void;
}) {
  return (
    <View
      style={[
        styles.centered,
        !inTabNavigator && {
          paddingTop: insets.top + 28,
          paddingBottom: insets.bottom + 28,
          paddingLeft: insets.left + 28,
          paddingRight: insets.right + 28,
        },
      ]}
    >
      <View
        style={{
          width: 84,
          height: 84,
          borderRadius: 28,
          backgroundColor: colors.accentSoft,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 4,
        }}
      >
        <MaterialCommunityIcons name="shield-lock-outline" size={44} color={colors.accent} />
      </View>
      <Text style={styles.title}>Khisafe is locked</Text>
      <Text style={styles.muted}>Authenticate to see your financial information.</Text>
      <Button label="Unlock" onPress={onUnlock} styles={styles} colors={colors} />
    </View>
  );
}

export function InvestmentLoadErrorScreen({
  inTabNavigator,
  insets,
  styles,
  colors,
  error,
  onRetry,
}: StatusViewProps & {
  colors: Palette;
  error: string;
  onRetry: () => void;
}) {
  return (
    <View
      style={[
        styles.centered,
        !inTabNavigator && {
          paddingTop: insets.top + 28,
          paddingBottom: insets.bottom + 28,
          paddingLeft: insets.left + 28,
          paddingRight: insets.right + 28,
        },
      ]}
    >
      <Text style={styles.title}>Could not load investments</Text>
      <Text style={styles.errorText}>{error}</Text>
      <Button label="Retry" onPress={onRetry} styles={styles} colors={colors} />
    </View>
  );
}

export function DatabaseLoadingScreen({
  inTabNavigator,
  insets,
  styles,
  colors,
}: StatusViewProps & { colors: Palette }) {
  return (
    <View
      style={[
        styles.centered,
        !inTabNavigator && {
          paddingTop: insets.top + 28,
          paddingBottom: insets.bottom + 28,
          paddingLeft: insets.left + 28,
          paddingRight: insets.right + 28,
        },
      ]}
      accessibilityLabel="Loading Khisafe"
      accessibilityState={{ busy: true }}
    >
      <ActivityIndicator size="large" color={colors.accent} />
      <Text style={styles.muted}>Preparing Khisafe...</Text>
    </View>
  );
}

export function SnapshotErrorScreen({
  inTabNavigator,
  insets,
  styles,
  colors,
  error,
  onRetry,
}: StatusViewProps & {
  colors: Palette;
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <View
      style={[
        styles.centered,
        !inTabNavigator && {
          paddingTop: insets.top + 28,
          paddingBottom: insets.bottom + 28,
          paddingLeft: insets.left + 28,
          paddingRight: insets.right + 28,
        },
      ]}
    >
      <Text style={styles.title}>Could not open your data</Text>
      <Text style={styles.errorText}>{error ?? 'Please try again.'}</Text>
      <Button label="Retry" onPress={onRetry} styles={styles} colors={colors} />
    </View>
  );
}
