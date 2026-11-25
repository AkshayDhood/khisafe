import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Alert, Pressable, Text, View } from 'react-native';
import {
  archiveAccount,
  archiveCategory,
  deleteCategory,
  isProtectedDefaultCategory,
  setDefaultExpenseAccount,
} from '../../../core/database/repositories';
import type { DbClient } from '../../../core/database/connection/adapter';
import Card from '../../../shared/components/Card/Card';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';
import type { Account, Category } from '../../../shared/types/domain';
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
}: AccountsCardProps) {
  return (
    <Card styles={styles}>
      <SectionHeading title="Accounts" actionLabel="Add" onAction={addAccount} styles={styles} />
      {snapshot.accounts.length === 0 ? (
        <EmptyState title="No accounts" body="Add a cash or bank account to record transactions." />
      ) : (
        snapshot.accounts.map((account) => {
          const balance =
            accountBalances.find((item) => item.account.id === account.id)?.balance ?? 0;
          return (
            <View key={account.id} style={styles.manageRow}>
              <Pressable style={styles.transactionDescription} onPress={onOpenTransactions}>
                <Text style={styles.rowTitle}>
                  {account.name}
                  {account.isArchived ? ' · Archived' : ''}
                </Text>
                <Text style={styles.smallMuted}>{account.type.replace('_', ' ')}</Text>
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
              <Pressable
                onPress={() =>
                  Alert.alert(
                    `${account.isArchived ? 'Restore' : 'Archive'} account?`,
                    'Existing transactions remain unchanged.',
                    [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: account.isArchived ? 'Restore' : 'Archive',
                        onPress: () =>
                          void dbAction((db) =>
                            archiveAccount(db, account.id, !account.isArchived),
                          ),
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
            </View>
          );
        })
      )}
      <Text style={styles.formLabel}>Default expense account</Text>
      <ChoiceRow
        choices={snapshot.accounts
          .filter((item) => !item.isArchived && item.type !== 'credit_card')
          .map((item) => ({ label: item.name, value: item.id }))}
        selected={snapshot.defaultExpenseAccountId ?? ''}
        onSelect={(value) => void dbAction((db) => setDefaultExpenseAccount(db, value))}
        styles={styles}
      />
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
              Alert.alert(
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
                Alert.alert(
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
                    Alert.alert(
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
