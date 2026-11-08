import { Pressable, Text, View } from 'react-native';
import { makeStyles } from '../../../styles/makeStyles';

export default function SectionHeading({
  title,
  actionLabel,
  onAction,
  styles,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle}>{title}</Text>
      {actionLabel && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="button">
          <Text style={styles.sectionAction}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
