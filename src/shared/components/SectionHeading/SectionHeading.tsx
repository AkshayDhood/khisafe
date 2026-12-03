import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
import { makeStyles } from '../../theme/makeStyles';

export default function SectionHeading({
  title,
  actionLabel,
  onAction,
  onAdd,
  addAccessibilityLabel,
  styles,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  onAdd?: () => void;
  addAccessibilityLabel?: string;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.sectionHeading}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {actionLabel && onAction ? (
          <Pressable onPress={onAction} accessibilityRole="button">
            <Text style={styles.sectionAction}>{actionLabel}</Text>
          </Pressable>
        ) : null}
        {onAdd ? (
          <Pressable
            onPress={onAdd}
            accessibilityRole="button"
            accessibilityLabel={addAccessibilityLabel ?? `Add ${title}`}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            style={styles.headerIcon}
          >
            <MaterialCommunityIcons name="plus" size={20} color={styles.sectionAction.color} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
