import { MaterialCommunityIcons } from '@expo/vector-icons';
import { memo, useEffect, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import { reminderDateTime } from '../services/reminders';

export type VaultItemForReminderClock = {
  type: string;
  completedAt?: string | null;
  reminderDate?: string;
  reminderTime?: string;
};

export function useReminderStatusClock(items: VaultItemForReminderClock[]): Date {
  const [statusNow, setStatusNow] = useState(() => new Date());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextTransition = () => {
      if (timer) clearTimeout(timer);
      const now = new Date();
      let nextTransitionAt = Number.POSITIVE_INFINITY;
      for (const item of items) {
        if (
          item.type !== 'REMINDER' ||
          item.completedAt ||
          !item.reminderDate ||
          !item.reminderTime
        ) {
          continue;
        }
        try {
          const dueAt = reminderDateTime(item.reminderDate, item.reminderTime).getTime();
          if (dueAt > now.getTime() && dueAt < nextTransitionAt) {
            nextTransitionAt = dueAt;
          }
        } catch {
          continue;
        }
      }
      if (Number.isFinite(nextTransitionAt)) {
        const delay = Math.min(Math.max(1, nextTransitionAt - now.getTime() + 1), 2_147_483_647);
        timer = setTimeout(() => {
          setStatusNow(new Date());
          scheduleNextTransition();
        }, delay);
      }
    };
    const appStateSubscription = AppState?.addEventListener?.('change', (state) => {
      if (state !== 'active') return;
      setStatusNow(new Date());
      scheduleNextTransition();
    });
    setStatusNow(new Date());
    scheduleNextTransition();
    return () => {
      if (timer) clearTimeout(timer);
      appStateSubscription?.remove();
    };
  }, [items]);

  return statusNow;
}

export const VaultHomeHeader = memo(function VaultHomeHeader({
  styles,
  colors,
  onToggleSearch,
  onOpenFinance,
  onOpenSettings,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onToggleSearch: () => void;
  onOpenFinance: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <View style={styles.header}>
      <View>
        <Text style={styles.eyebrow}>YOUR SECRETS, IN ONE PLACE</Text>
        <Text style={styles.pageTitle}>Vault</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable
          style={styles.headerIcon}
          onPress={onToggleSearch}
          accessibilityRole="button"
          accessibilityLabel="Search vault"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="magnify" size={23} color={colors.text} />
        </Pressable>
        <Pressable
          style={styles.headerIcon}
          onPress={onOpenFinance}
          accessibilityRole="button"
          accessibilityLabel="Finance"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="wallet-outline" size={22} color={colors.text} />
        </Pressable>
        <Pressable
          style={styles.headerIcon}
          onPress={onOpenSettings}
          accessibilityRole="button"
          accessibilityLabel="Vault settings"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="cog-outline" size={22} color={colors.text} />
        </Pressable>
      </View>
    </View>
  );
});
