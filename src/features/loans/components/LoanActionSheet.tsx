import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';

export type LoanSheetAction = {
  key: string;
  label: string;
  subtitle?: string;
  icon: keyof typeof MaterialCommunityIcons.glyphMap;
  destructive?: boolean;
  onPress: () => void;
};

export function LoanActionSheet({
  visible,
  title,
  subtitle,
  actions,
  colors,
  onClose,
}: {
  visible: boolean;
  title: string;
  subtitle?: string;
  actions: readonly LoanSheetAction[];
  colors: Palette;
  onClose: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={sheetStyles.backdrop} onPress={onClose}>
        <Pressable
          style={[
            sheetStyles.sheet,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
          onPress={(event) => event.stopPropagation()}
        >
          <View style={[sheetStyles.handle, { backgroundColor: colors.border }]} />
          <View style={sheetStyles.header}>
            <Text style={[sheetStyles.title, { color: colors.text }]} numberOfLines={1}>
              {title}
            </Text>
            {subtitle ? (
              <Text style={[sheetStyles.subtitle, { color: colors.muted }]} numberOfLines={2}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          <View style={sheetStyles.actionsList}>
            {actions.map((action, index) => (
              <Pressable
                key={action.key}
                accessibilityRole="button"
                accessibilityLabel={action.label}
                onPress={() => {
                  onClose();
                  action.onPress();
                }}
                style={({ pressed }) => [
                  sheetStyles.actionRow,
                  index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
                  pressed && { backgroundColor: colors.surfaceAlt },
                ]}
              >
                <View
                  style={[
                    sheetStyles.iconWrap,
                    {
                      backgroundColor: action.destructive ? colors.dangerSoft : colors.surfaceAlt,
                    },
                  ]}
                >
                  <MaterialCommunityIcons
                    name={action.icon}
                    size={20}
                    color={action.destructive ? colors.danger : colors.text}
                  />
                </View>
                <View style={sheetStyles.actionCopy}>
                  <Text
                    style={[
                      sheetStyles.actionLabel,
                      { color: action.destructive ? colors.danger : colors.text },
                    ]}
                  >
                    {action.label}
                  </Text>
                  {action.subtitle ? (
                    <Text style={[sheetStyles.actionSubtitle, { color: colors.muted }]}>
                      {action.subtitle}
                    </Text>
                  ) : null}
                </View>
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={18}
                  color={colors.muted}
                />
              </Pressable>
            ))}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            onPress={onClose}
            style={({ pressed }) => [
              sheetStyles.cancelButton,
              { backgroundColor: colors.surfaceAlt },
              pressed && { opacity: 0.78 },
            ]}
          >
            <Text style={[sheetStyles.cancelLabel, { color: colors.text }]}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const sheetStyles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(10, 18, 16, 0.48)',
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 24,
    gap: 14,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
  },
  header: {
    gap: 3,
    paddingHorizontal: 4,
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 13,
  },
  actionsList: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 13,
    paddingHorizontal: 6,
  },
  iconWrap: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionCopy: {
    flex: 1,
    gap: 1,
  },
  actionLabel: {
    fontSize: 15,
    fontWeight: '700',
  },
  actionSubtitle: {
    fontSize: 12,
  },
  cancelButton: {
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelLabel: {
    fontSize: 15,
    fontWeight: '700',
  },
});
