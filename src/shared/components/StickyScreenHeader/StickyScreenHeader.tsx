import type { ReactNode } from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';

export default function StickyScreenHeader({
  children,
  style,
  showDivider = false,
}: {
  children: ReactNode;
  style?: ViewStyle;
  showDivider?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        headerStyles.container,
        {
          backgroundColor: colors.background,
          borderBottomColor: colors.border,
          borderBottomWidth: showDivider ? StyleSheet.hairlineWidth : 0,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const headerStyles = StyleSheet.create({
  container: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 10,
    zIndex: 10,
  },
});
