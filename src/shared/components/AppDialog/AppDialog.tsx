import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Palette } from '../../theme/makeStyles';

export type AppDialogVariant = 'info' | 'confirm' | 'warning' | 'destructive' | 'success' | 'error';

export type AppDialogActionVariant = 'primary' | 'secondary' | 'destructive' | 'cancel';

export type AppDialogAction = {
  label: string;
  variant?: AppDialogActionVariant;
  disabled?: boolean;
  onPress?: () => void | Promise<void>;
};

export type AppDialogProps = {
  visible: boolean;
  variant?: AppDialogVariant;
  title?: string;
  message?: string;
  children?: ReactNode;
  actions?: AppDialogAction[];
  dismissible?: boolean;
  colors: Palette;
  isDark: boolean;
  onRequestClose: () => void;
  onActionPress?: (action: AppDialogAction) => void;
};

const VARIANT_ICONS: Record<AppDialogVariant, keyof typeof MaterialCommunityIcons.glyphMap> = {
  info: 'information-outline',
  confirm: 'help-circle-outline',
  warning: 'alert-outline',
  destructive: 'alert-circle-outline',
  success: 'check-circle-outline',
  error: 'close-circle-outline',
};

function getVariantPalette(variant: AppDialogVariant, colors: Palette): { bg: string; fg: string } {
  switch (variant) {
    case 'warning':
      return { bg: colors.warningSoft, fg: colors.warning };
    case 'destructive':
    case 'error':
      return { bg: colors.dangerSoft, fg: colors.danger };
    case 'success':
      return { bg: colors.positiveSoft, fg: colors.positive };
    case 'confirm':
    case 'info':
    default:
      return { bg: colors.accentSoft, fg: colors.accent };
  }
}

export default function AppDialog({
  visible,
  variant = 'info',
  title,
  message,
  children,
  actions = [{ label: 'OK', variant: 'primary' }],
  dismissible = true,
  colors,
  isDark,
  onRequestClose,
  onActionPress,
}: AppDialogProps) {
  const insets = useSafeAreaInsets();
  const variantColors = getVariantPalette(variant, colors);
  const iconName = VARIANT_ICONS[variant];

  const hasLongLabel = actions.some((action) => action.label.length > 16);
  const stackActions = actions.length > 2 || hasLongLabel;

  const handleAction = (action: AppDialogAction) => {
    if (action.disabled) return;
    if (onActionPress) {
      onActionPress(action);
      return;
    }
    onRequestClose();
    action.onPress?.();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (dismissible) onRequestClose();
      }}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={localStyles.flex}
      >
        <View
          style={[
            localStyles.backdrop,
            {
              backgroundColor: isDark ? 'rgba(0, 0, 0, 0.72)' : 'rgba(19, 32, 30, 0.48)',
              paddingTop: Math.max(24, insets.top + 16),
              paddingBottom: Math.max(24, insets.bottom + 16),
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss dialog"
            accessible={dismissible}
            style={StyleSheet.absoluteFill}
            onPress={() => {
              if (dismissible) onRequestClose();
            }}
          />

          <View
            accessibilityViewIsModal
            style={[
              localStyles.card,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
                shadowOpacity: isDark ? 0.45 : 0.16,
              },
            ]}
          >
            <View style={localStyles.headerRow}>
              <View style={[localStyles.iconBadge, { backgroundColor: variantColors.bg }]}>
                <MaterialCommunityIcons name={iconName} size={22} color={variantColors.fg} />
              </View>
              {title ? (
                <Text
                  style={[localStyles.title, { color: colors.text }]}
                  accessibilityRole="header"
                >
                  {title}
                </Text>
              ) : null}
            </View>

            {message || children ? (
              <ScrollView
                style={localStyles.bodyScroll}
                contentContainerStyle={localStyles.bodyContent}
                showsVerticalScrollIndicator={false}
                bounces={false}
              >
                {message ? (
                  <Text style={[localStyles.message, { color: colors.muted }]}>{message}</Text>
                ) : null}
                {children}
              </ScrollView>
            ) : null}

            {actions.length > 0 ? (
              <View
                style={[
                  localStyles.actionsContainer,
                  stackActions ? localStyles.actionsStacked : localStyles.actionsRow,
                ]}
              >
                {actions.map((action, index) => {
                  const actionVariant = action.variant ?? 'primary';
                  const isPrimary = actionVariant === 'primary';
                  const isDestructive = actionVariant === 'destructive';
                  const isSecondary = actionVariant === 'secondary';
                  const isCancel = actionVariant === 'cancel';

                  const backgroundColor = isPrimary
                    ? colors.accentFill
                    : isDestructive
                      ? colors.danger
                      : isSecondary
                        ? colors.accentSoft
                        : colors.surfaceAlt;

                  const borderColor = isCancel || isSecondary ? colors.border : 'transparent';
                  const textColor =
                    isPrimary || isDestructive
                      ? '#FFFFFF'
                      : isSecondary
                        ? colors.accent
                        : colors.text;

                  return (
                    <Pressable
                      key={`${action.label}-${index}`}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: Boolean(action.disabled) }}
                      disabled={action.disabled}
                      onPress={() => handleAction(action)}
                      style={({ pressed }) => [
                        localStyles.button,
                        stackActions ? localStyles.buttonFull : localStyles.buttonFlex,
                        {
                          backgroundColor,
                          borderColor,
                          borderWidth: isCancel || isSecondary ? 1 : 0,
                          opacity: action.disabled ? 0.5 : pressed ? 0.84 : 1,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={2}
                        style={[localStyles.buttonText, { color: textColor }]}
                      >
                        {action.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const localStyles = StyleSheet.create({
  flex: { flex: 1 },
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 20,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '85%',
    borderRadius: 22,
    borderWidth: 1,
    padding: 20,
    gap: 14,
    elevation: 10,
    shadowColor: '#000000',
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconBadge: {
    width: 40,
    height: 40,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  title: {
    flex: 1,
    fontSize: 18,
    fontWeight: '800',
    lineHeight: 23,
    letterSpacing: -0.2,
  },
  bodyScroll: {
    flexShrink: 1,
  },
  bodyContent: {
    gap: 10,
  },
  message: {
    fontSize: 14,
    lineHeight: 21,
  },
  actionsContainer: {
    gap: 10,
    marginTop: 4,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    justifyContent: 'flex-end',
  },
  actionsStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  button: {
    minHeight: 46,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonFlex: {
    flex: 1,
  },
  buttonFull: {
    width: '100%',
  },
  buttonText: {
    fontSize: 14,
    fontWeight: '800',
    textAlign: 'center',
  },
});
