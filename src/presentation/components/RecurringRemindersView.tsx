import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Card from '../../shared/components/Card/Card';
import type { Palette, makeStyles } from '../../shared/theme/makeStyles';
import type { Category, RecurringTransaction } from '../../shared/types/domain';
import type { DbClient } from '../../core/database/connection/adapter';
import { RecurringRemindersList } from '../../features/settings/screens/SettingsManagementCards';

type DbAction = (action: (db: DbClient) => Promise<void>) => Promise<boolean>;

export function RecurringRemindersView({
  items,
  categories,
  hideAmounts,
  currentDate,
  styles,
  colors,
  dbAction,
  onBack,
  onAdd,
  onConfirmRecurring,
}: {
  items: RecurringTransaction[];
  categories: Category[];
  hideAmounts: boolean;
  currentDate: string;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  dbAction: DbAction;
  onBack: () => void;
  onAdd: () => void;
  onConfirmRecurring: (item: RecurringTransaction) => void;
}) {
  return (
    <View style={styles.flex}>
      <View style={styles.transactionHeader}>
        <Pressable style={styles.headerIcon} onPress={onBack} accessibilityLabel="Back">
          <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.pageTitle}>Recurring Reminders</Text>
        <Pressable
          style={styles.headerIcon}
          onPress={onAdd}
          accessibilityLabel="Add recurring reminder"
        >
          <MaterialCommunityIcons name="plus" size={24} color={colors.accent} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {items.length === 0 ? (
          <RecurringRemindersList
            items={items}
            categories={categories}
            hideAmounts={hideAmounts}
            currentDate={currentDate}
            styles={styles}
            colors={colors}
            dbAction={dbAction}
            onConfirmRecurring={onConfirmRecurring}
          />
        ) : (
          <Card styles={styles}>
            <RecurringRemindersList
              items={items}
              categories={categories}
              hideAmounts={hideAmounts}
              currentDate={currentDate}
              styles={styles}
              colors={colors}
              dbAction={dbAction}
              onConfirmRecurring={onConfirmRecurring}
            />
          </Card>
        )}
      </ScrollView>
    </View>
  );
}
