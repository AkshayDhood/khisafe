import { ScrollView, Text, View } from 'react-native';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import SmsPageHeader from '../../sms-import/screens/SmsPageHeader';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type { PendingTransaction } from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { labelForType } from '../../../shared/presentation';

export type PendingTransactionCardViewModel = {
  item: PendingTransaction;
  accountName: string;
  categoryName: string | null;
  paymentMethodLabel: string;
  duplicate: boolean;
  isProcessing: boolean;
};

export function PendingTransactionsView({
  styles,
  colors,
  hideAmounts,
  pendingItems,
  smsPendingItems,
  emailPendingItems,
  targetWasRemoved,
  smsStatus,
  emailStatus,
  cardViewModels,
  onAccept,
  onEdit,
  onDelete,
  onShowAll,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  hideAmounts: boolean;
  pendingItems: readonly PendingTransaction[];
  smsPendingItems: readonly PendingTransaction[];
  emailPendingItems: readonly PendingTransaction[];
  targetWasRemoved: boolean;
  smsStatus: string;
  emailStatus: string;
  cardViewModels: readonly PendingTransactionCardViewModel[];
  onAccept: (item: PendingTransaction) => void;
  onEdit: (item: PendingTransaction) => void;
  onDelete: (item: PendingTransaction) => void;
  onShowAll: () => void;
}) {
  const viewModelById = new Map(cardViewModels.map((viewModel) => [viewModel.item.id, viewModel]));
  const renderPendingItemCard = (item: PendingTransaction) => {
    const viewModel = viewModelById.get(item.id);
    if (!viewModel) return null;
    return (
      <Card key={item.id} styles={styles}>
        <View style={styles.rowBetween}>
          <MoneyAmount
            amountPaise={item.amountPaise}
            hideAmounts={hideAmounts}
            style={styles.sectionTitle}
          />
          <Text style={styles.smallMuted}>
            {formatDisplayDate(item.localDate)}
            {item.localTime ? ` · ${item.localTime}` : ''}
          </Text>
        </View>
        <Text style={styles.smallMuted}>
          {item.sources?.includes('sms') && item.sources?.includes('email')
            ? 'SMS + Email'
            : item.sources?.includes('sms') || item.source === 'sms'
              ? 'SMS'
              : 'Email'}
        </Text>
        <Text style={styles.bodyText}>{item.merchant ?? labelForType(item.type)}</Text>
        <Text style={styles.smallMuted}>
          Suggested: {labelForType(item.type)} · {viewModel.accountName} · Confidence{' '}
          {item.confidence}%{item.maskedAccount ? ` · Account ${item.maskedAccount}` : ''}
          {item.referenceId ? ` · Ref ${item.referenceId}` : ''}
          {viewModel.duplicate ? ' · Possible duplicate' : ''}
        </Text>
        <Text style={styles.smallMuted}>
          {viewModel.categoryName ? `${viewModel.categoryName} · ` : ''}
          {viewModel.paymentMethodLabel}
        </Text>
        {item.confidence < 75 ? (
          <Text style={styles.smallMuted}>
            Low confidence — verify the details before confirming.
          </Text>
        ) : null}
        <View style={styles.loanActions}>
          <Button
            label="Accept"
            onPress={() => onAccept(item)}
            disabled={viewModel.isProcessing}
            styles={styles}
            colors={colors}
          />
          <Button
            label="Edit"
            secondary
            onPress={() => onEdit(item)}
            disabled={viewModel.isProcessing}
            styles={styles}
            colors={colors}
          />
          <Button
            label="Delete"
            secondary
            onPress={() => onDelete(item)}
            disabled={viewModel.isProcessing}
            styles={styles}
            colors={colors}
          />
        </View>
      </Card>
    );
  };

  return (
    <View style={styles.flex}>
      <SmsPageHeader
        title="Pending Transactions"
        backLabel="Back to settings"
        styles={styles}
        colors={colors}
      />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.bodyText}>
          Review detected transactions before they enter your ledger. Message bodies and attachments
          are not stored.
        </Text>
        {targetWasRemoved ? (
          <Text style={styles.smallMuted}>
            This pending transaction has already been reviewed or removed.
          </Text>
        ) : null}
        {pendingItems.length === 0 ? (
          <>
            <Text style={styles.smallMuted}>SMS status: {smsStatus}</Text>
            <Text style={styles.smallMuted}>Email status: {emailStatus}</Text>
            <EmptyState
              title={targetWasRemoved ? 'Review item unavailable' : 'No transactions to review'}
              body={
                targetWasRemoved
                  ? 'It is no longer in the pending review queue.'
                  : 'New detected transactions will appear here for review.'
              }
            />
          </>
        ) : (
          <>
            <SectionHeading
              title={`SMS Transactions (${smsPendingItems.length})`}
              styles={styles}
            />
            <Text style={styles.smallMuted}>SMS status: {smsStatus}</Text>
            {smsPendingItems.length === 0 ? (
              <Text style={styles.smallMuted}>No pending SMS transactions.</Text>
            ) : (
              smsPendingItems.map(renderPendingItemCard)
            )}

            <SectionHeading
              title={`Email Transactions (${emailPendingItems.length})`}
              styles={styles}
            />
            <Text style={styles.smallMuted}>Email status: {emailStatus}</Text>
            {emailPendingItems.length === 0 ? (
              <Text style={styles.smallMuted}>No pending email transactions.</Text>
            ) : (
              emailPendingItems.map(renderPendingItemCard)
            )}
          </>
        )}
        {targetWasRemoved ? (
          <Button
            label="View all pending transactions"
            secondary
            onPress={onShowAll}
            styles={styles}
            colors={colors}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}
