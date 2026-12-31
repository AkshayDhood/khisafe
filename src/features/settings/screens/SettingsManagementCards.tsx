import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
import { showAppAlert } from '../../../shared/components/AppDialog';
import {
  archiveAccount,
  archiveCategory,
  deleteAccount,
  deleteCategory,
  deleteRecurring,
  getAccountDeletionFallback,
  isProtectedDefaultCategory,
  setDefaultAccount,
  setDefaultCreditCard,
} from '../../../core/database/repositories';
import type { DbClient } from '../../../core/database/connection/adapter';
import { formatDisplayDate } from '../../../shared/utils/dates';
import Card from '../../../shared/components/Card/Card';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';
import type { Account, Category, RecurringTransaction } from '../../../shared/types/domain';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type { VaultCategory } from '../../../core/vault/types';
import { isDefaultVaultCategory } from '../../../core/vault/repositories/vaultCategoriesRepository';

type Styles = ReturnType<typeof makeStyles>;
type DbAction = (action: (db: DbClient) => Promise<void>) => Promise<boolean>;

type AccountsCardProps = {
  snapshot: KhisafeSnapshot;
  styles: Styles;
  colors: Palette;
  accountBalances: { account: Account; balance: number }[];
  dbAction: DbAction;
  addAccount: () => void;
  editAccount: (account: Account) => void;
  onOpenTransactions: () => void;
  openDatabase: () => Promise<DbClient>;
};

export function AccountsSettingsCard({
  snapshot,
  styles,
  colors,
  accountBalances,
  dbAction,
  addAccount,
  editAccount,
  onOpenTransactions,
  openDatabase,
}: AccountsCardProps) {
  const renderAccountRow = (account: Account) => {
    const balance = accountBalances.find((item) => item.account.id === account.id)?.balance ?? 0;
    const isDefaultAccount = snapshot.defaultAccountId === account.id;
    const isDefaultCreditCard = snapshot.defaultCreditCardId === account.id;
    const isCurrentDefault = isDefaultAccount || isDefaultCreditCard;
    const activeNonCardCount = snapshot.accounts.filter(
      (item) => !item.isArchived && item.type !== 'credit_card',
    ).length;
    const activeCardCount = snapshot.accounts.filter(
      (item) => !item.isArchived && item.type === 'credit_card',
    ).length;
    const isLastOfKind =
      account.type === 'credit_card' ? activeCardCount <= 1 : activeNonCardCount <= 1;
    const canDelete = account.type !== 'cash' && !isCurrentDefault && !isLastOfKind;
    const canArchive = account.isArchived || (!isCurrentDefault && !isLastOfKind);
    const subtitleParts = [account.type.replace('_', ' ')];
    if (account.institutionName && account.institutionName !== account.name) {
      subtitleParts.push(account.institutionName);
    }
    if (account.lastFourDigits) {
      subtitleParts.push(`•••• ${account.lastFourDigits}`);
    }
    if (isCurrentDefault) {
      subtitleParts.push('Default');
    }
    return (
      <View key={account.id} style={styles.manageRow}>
        <Pressable style={styles.transactionDescription} onPress={onOpenTransactions}>
          <Text style={styles.rowTitle}>
            {account.name}
            {account.isArchived ? ' · Archived' : ''}
          </Text>
          <Text style={styles.smallMuted}>{subtitleParts.join(' · ')}</Text>
        </Pressable>
        <MoneyAmount
          amountPaise={balance}
          hideAmounts={snapshot.hideAmounts}
          style={styles.amount}
        />
        <Pressable
          onPress={() => editAccount(account)}
          style={styles.iconButton}
          accessibilityLabel={`Edit ${account.name}`}
        >
          <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
        </Pressable>
        {canArchive ? (
          <Pressable
            onPress={() =>
              showAppAlert(
                `${account.isArchived ? 'Restore' : 'Archive'} account?`,
                'Existing transactions remain unchanged.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: account.isArchived ? 'Restore' : 'Archive',
                    onPress: () =>
                      void dbAction((db) => archiveAccount(db, account.id, !account.isArchived)),
                  },
                ],
              )
            }
            style={styles.iconButton}
            accessibilityLabel={`${account.isArchived ? 'Restore' : 'Archive'} ${account.name}`}
          >
            <MaterialCommunityIcons
              name={account.isArchived ? 'archive-arrow-up-outline' : 'archive-outline'}
              size={19}
              color={colors.muted}
            />
          </Pressable>
        ) : null}
        {canDelete ? (
          <Pressable
            onPress={() =>
              void (async () => {
                try {
                  const { account: fallback } = await getAccountDeletionFallback(
                    await openDatabase(),
                    account.id,
                  );
                  showAppAlert(
                    `Delete ${account.name}?`,
                    `This permanently deletes the ${account.type === 'bank' ? 'Bank Account' : 'Credit Card'} and moves its associated history to ${fallback.name}. Historical transactions are preserved.`,
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: () =>
                          void dbAction(async (db) => {
                            await deleteAccount(db, account.id);
                          }),
                      },
                    ],
                  );
                } catch (cause) {
                  showAppAlert(
                    'Could not prepare account deletion',
                    cause instanceof Error ? cause.message : 'Please try again.',
                  );
                }
              })()
            }
            style={styles.iconButton}
            accessibilityLabel={`Delete ${account.name}`}
          >
            <MaterialCommunityIcons name="delete-outline" size={19} color={colors.danger} />
          </Pressable>
        ) : null}
      </View>
    );
  };

  const cashAccounts = snapshot.accounts.filter((item) => item.type === 'cash');
  const bankAccounts = snapshot.accounts.filter((item) => item.type === 'bank');
  const creditCardAccounts = snapshot.accounts.filter((item) => item.type === 'credit_card');

  return (
    <Card styles={styles}>
      <SectionHeading title="Accounts" actionLabel="Add" onAction={addAccount} styles={styles} />
      {snapshot.accounts.length === 0 ? (
        <EmptyState title="No accounts" body="Add a cash or bank account to record transactions." />
      ) : (
        <>
          {cashAccounts.length > 0 ? (
            <>
              <Text style={styles.formLabel}>Cash</Text>
              {cashAccounts.map(renderAccountRow)}
            </>
          ) : null}
          {bankAccounts.length > 0 ? (
            <>
              <Text style={styles.formLabel}>Bank accounts</Text>
              {bankAccounts.map(renderAccountRow)}
            </>
          ) : null}
          {creditCardAccounts.length > 0 ? (
            <>
              <Text style={styles.formLabel}>Credit cards</Text>
              {creditCardAccounts.map(renderAccountRow)}
            </>
          ) : null}
        </>
      )}
      <Text style={styles.formLabel}>Default bank account</Text>
      {(() => {
        const activeBankAccounts = snapshot.accounts.filter(
          (item) => !item.isArchived && item.type === 'bank',
        );
        const currentDefault = activeBankAccounts.find(
          (item) => item.id === snapshot.defaultAccountId,
        );
        return (
          <>
            {activeBankAccounts.length === 0 ? (
              <Text style={styles.smallMuted}>
                Add at least one bank account to select a default bank account.
              </Text>
            ) : (
              <>
                <Text style={styles.smallMuted}>
                  {currentDefault
                    ? `Current default: ${currentDefault.name}`
                    : 'Select an active default bank account below.'}
                </Text>
                {activeBankAccounts.length <= 1 ? (
                  <Text style={styles.smallMuted}>
                    At least one bank account must exist to select a default. The default bank
                    account cannot be deleted.
                  </Text>
                ) : null}
                <ChoiceRow
                  choices={activeBankAccounts.map((item) => ({
                    label: item.name,
                    value: item.id,
                  }))}
                  selected={currentDefault?.id ?? ''}
                  onSelect={(value) => {
                    if (value) {
                      void dbAction((db) => setDefaultAccount(db, value));
                    }
                  }}
                  styles={styles}
                />
              </>
            )}
          </>
        );
      })()}
      <Text style={styles.formLabel}>Default credit card</Text>
      {(() => {
        const activeCreditCards = snapshot.accounts.filter(
          (item) => !item.isArchived && item.type === 'credit_card',
        );
        const currentDefaultCard = activeCreditCards.find(
          (item) => item.id === snapshot.defaultCreditCardId,
        );
        return (
          <>
            <Text style={styles.smallMuted}>
              {currentDefaultCard
                ? `Current default: ${currentDefaultCard.name}`
                : 'Select an active default credit card below.'}
            </Text>
            {activeCreditCards.length <= 1 ? (
              <Text style={styles.smallMuted}>
                At least one credit card must exist. The default credit card cannot be deleted.
              </Text>
            ) : null}
            <ChoiceRow
              choices={activeCreditCards.map((item) => ({ label: item.name, value: item.id }))}
              selected={currentDefaultCard?.id ?? ''}
              onSelect={(value) => {
                if (value) {
                  void dbAction((db) => setDefaultCreditCard(db, value));
                }
              }}
              styles={styles}
            />
          </>
        );
      })()}
    </Card>
  );
}

type CategoriesCardProps = {
  snapshot: KhisafeSnapshot;
  styles: Styles;
  colors: Palette;
  dbAction: DbAction;
  addCategory: () => void;
  editCategory: (category: Category) => void;
};

export function CategoriesSettingsCard({
  snapshot,
  styles,
  colors,
  dbAction,
  addCategory,
  editCategory,
}: CategoriesCardProps) {
  const categories = [
    ...snapshot.categories.filter((category) => category.kind === 'expense'),
    ...snapshot.categories.filter((category) => category.kind === 'income'),
  ];

  return (
    <Card styles={styles}>
      <SectionHeading title="Categories" actionLabel="Add" onAction={addCategory} styles={styles} />
      {categories.map((category) => (
        <View key={category.id} style={styles.manageRow}>
          <View style={styles.transactionDescription}>
            <Text style={styles.rowTitle}>
              {category.name}
              {category.isArchived ? ' · Archived' : ''}
            </Text>
            <Text style={styles.smallMuted}>{category.kind}</Text>
          </View>
          <Pressable
            onPress={() => editCategory(category)}
            style={styles.iconButton}
            accessibilityLabel={`Edit ${category.name}`}
          >
            <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
          </Pressable>
          <Pressable
            onPress={() =>
              showAppAlert(
                `${category.isArchived ? 'Restore' : 'Archive'} category?`,
                'Historical transactions will keep this category.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: category.isArchived ? 'Restore' : 'Archive',
                    onPress: () =>
                      void dbAction((db) => archiveCategory(db, category.id, !category.isArchived)),
                  },
                ],
              )
            }
            style={styles.iconButton}
            accessibilityLabel={`${category.isArchived ? 'Restore' : 'Archive'} ${category.name}`}
          >
            <MaterialCommunityIcons
              name={category.isArchived ? 'archive-arrow-up-outline' : 'archive-outline'}
              size={19}
              color={colors.muted}
            />
          </Pressable>
          {!isProtectedDefaultCategory(category) ? (
            <Pressable
              onPress={() =>
                showAppAlert(
                  'Delete category?',
                  'Transactions in this category will be reassigned to Other.',
                  [
                    { text: 'Cancel', style: 'cancel' },
                    {
                      text: 'Delete',
                      style: 'destructive',
                      onPress: () => void dbAction((db) => deleteCategory(db, category.id)),
                    },
                  ],
                )
              }
              style={styles.iconButton}
              accessibilityLabel={`Delete ${category.name}`}
            >
              <MaterialCommunityIcons name="delete-outline" size={19} color={colors.danger} />
            </Pressable>
          ) : null}
        </View>
      ))}
    </Card>
  );
}

type VaultCategoriesCardProps = {
  vaultCategories: VaultCategory[];
  styles: Styles;
  colors: Palette;
  addVaultCategory: () => void;
  editVaultCategory: (category: VaultCategory) => void;
  deleteVaultCategory: (category: VaultCategory) => void;
};

export function VaultCategoriesSettingsCard({
  vaultCategories,
  styles,
  colors,
  addVaultCategory,
  editVaultCategory,
  deleteVaultCategory,
}: VaultCategoriesCardProps) {
  const sortedCategories = [...vaultCategories].sort((a, b) => {
    if (isDefaultVaultCategory(a.name)) return -1;
    if (isDefaultVaultCategory(b.name)) return 1;
    return a.name.localeCompare(b.name);
  });

  return (
    <Card styles={styles}>
      <SectionHeading
        title="Categories"
        actionLabel="Add"
        onAction={addVaultCategory}
        styles={styles}
      />
      {sortedCategories.length === 0 ? (
        <EmptyState
          title="No categories"
          body="Add a category to organize your secure notes and passwords."
        />
      ) : (
        sortedCategories.map((category) => {
          const isDefault = isDefaultVaultCategory(category.name);
          return (
            <View key={category.id} style={styles.manageRow}>
              <View style={styles.transactionDescription}>
                <Text style={styles.rowTitle}>{category.name}</Text>
                {isDefault ? <Text style={styles.smallMuted}>Default category</Text> : null}
              </View>
              {!isDefault ? (
                <Pressable
                  onPress={() => editVaultCategory(category)}
                  style={styles.iconButton}
                  accessibilityLabel={`Edit ${category.name}`}
                >
                  <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
                </Pressable>
              ) : null}
              {!isDefault ? (
                <Pressable
                  onPress={() =>
                    showAppAlert(
                      `Delete "${category.name}"?`,
                      `All Vault items currently assigned to "${category.name}" will be moved to Uncategorized.`,
                      [
                        { text: 'Cancel', style: 'cancel' },
                        {
                          text: 'Delete',
                          style: 'destructive',
                          onPress: () => deleteVaultCategory(category),
                        },
                      ],
                    )
                  }
                  style={styles.iconButton}
                  accessibilityLabel={`Delete ${category.name}`}
                >
                  <MaterialCommunityIcons name="delete-outline" size={19} color={colors.danger} />
                </Pressable>
              ) : null}
            </View>
          );
        })
      )}
    </Card>
  );
}

type RecurringRemindersListProps = {
  items: RecurringTransaction[];
  categories: Category[];
  hideAmounts: boolean;
  currentDate: string;
  styles: Styles;
  colors: Palette;
  dbAction: DbAction;
  onConfirmRecurring?: (item: RecurringTransaction) => void;
};

export function RecurringRemindersList({
  items,
  categories,
  hideAmounts,
  currentDate,
  styles,
  colors,
  dbAction,
  onConfirmRecurring,
}: RecurringRemindersListProps) {
  if (items.length === 0) {
    return (
      <EmptyState
        title="No recurring reminders"
        body="Add a reminder for a recurring income or expense."
      />
    );
  }

  const categoryMap = new Map(categories.map((category) => [category.id, category]));

  return (
    <>
      {items.map((item, index) => (
        <View
          key={item.id}
          style={{
            ...styles.reminderRow,
            borderTopWidth: index === 0 ? 0 : styles.reminderRow.borderTopWidth,
          }}
        >
          <Pressable
            style={styles.transactionDescription}
            onPress={() => {
              if (item.isActive && item.nextDueDate <= currentDate && onConfirmRecurring) {
                onConfirmRecurring(item);
              }
            }}
          >
            <Text style={styles.rowTitle}>
              {item.notes || categoryMap.get(item.categoryId)?.name || 'Recurring'}
            </Text>
            <Text style={styles.smallMuted}>
              {item.frequency} · next {formatDisplayDate(item.nextDueDate)}
              {!item.isActive
                ? ' · Inactive'
                : item.nextDueDate <= currentDate
                  ? ' · Tap to create'
                  : ''}
            </Text>
          </Pressable>
          <MoneyAmount
            amountPaise={item.amountPaise}
            hideAmounts={hideAmounts}
            style={styles.amount}
          />
          <Pressable
            onPress={() =>
              showAppAlert(
                'Remove reminder?',
                'This will not delete any transactions already created.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Remove',
                    style: 'destructive',
                    onPress: () =>
                      void dbAction(async (db) => {
                        await deleteRecurring(db, item.id);
                      }),
                  },
                ],
              )
            }
            style={styles.iconButton}
            accessibilityLabel="Remove reminder"
          >
            <MaterialCommunityIcons name="close" size={20} color={colors.muted} />
          </Pressable>
        </View>
      ))}
    </>
  );
}
