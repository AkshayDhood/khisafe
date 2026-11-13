import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';

export default function SmsPageHeader({
  title,
  styles,
  colors,
  backLabel = 'Back',
}: {
  title: string;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  backLabel?: string;
}) {
  const router = useRouter();
  return (
    <View style={styles.transactionHeader}>
      <Pressable
        style={styles.headerIcon}
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        accessibilityRole="button"
        accessibilityLabel={backLabel}
      >
        <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
      </Pressable>
      <Text
        style={[
          styles.pageTitle,
          { flexShrink: 1, minWidth: 0, marginLeft: 12, textAlign: 'right' },
        ]}
      >
        {title}
      </Text>
    </View>
  );
}
