import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type { MutualFund, MutualFundPendingEntry } from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import RdInstalmentForm from './RdInstalmentForm';

export default function MfPendingCard({
  pending,
  funds,
  hideAmounts,
  limit,
  showTitle = true,
  colors,
  styles,
  featureStyles,
  onSeeAll,
  onAccept,
  onEdit,
  onDelete,
  onSkip,
}: {
  pending: MutualFundPendingEntry[];
  funds: MutualFund[];
  hideAmounts: boolean;
  limit?: number;
  showTitle?: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onSeeAll?: () => void;
  onAccept: (id: string) => Promise<void>;
  onEdit: (id: string, input: { amountPaise: number; scheduledDate: string }) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
  onSkip?: (id: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState<MutualFundPendingEntry | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const handleDelete = onDelete ?? onSkip;

  const sorted = [...pending].sort(
    (a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || a.id.localeCompare(b.id),
  );
  const visible = limit ? sorted.slice(0, limit) : sorted;
  if (sorted.length === 0) return null;

  const run = (id: string, action: () => Promise<void>) => {
    if (busyId) return;
    setBusyId(id);
    void action()
      .catch((cause: unknown) =>
        Alert.alert(
          'Could not update SIP installment',
          cause instanceof Error ? cause.message : 'Please try again.',
        ),
      )
      .finally(() => setBusyId(null));
  };

  const confirmDelete = (item: MutualFundPendingEntry) =>
    Alert.alert(
      'Delete installment?',
      'Delete pending installment? This installment will be discarded and not recorded.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () =>
            run(item.id, () => (handleDelete ? handleDelete(item.id) : Promise.resolve())),
        },
      ],
    );

  const content = visible.map((item, index) => {
    const fund = funds.find((candidate) => candidate.id === item.mfId);
    return (
      <View
        key={item.id}
        style={{
          ...featureStyles.depositCard,
          borderTopWidth: index === 0 && !showTitle ? 0 : featureStyles.depositCard.borderTopWidth,
        }}
      >
        <View style={styles.rowBetween}>
          <View style={featureStyles.depositName}>
            <Text numberOfLines={1} style={styles.rowTitle}>
              {fund?.name ?? 'Mutual Fund SIP'}
            </Text>
            <View style={featureStyles.dueBadge}>
              <Text style={featureStyles.dueBadgeText}>
                Due {formatDisplayDate(item.scheduledDate)}
              </Text>
            </View>
          </View>
          <Text style={[styles.rowTitle, { fontVariant: ['tabular-nums'] }]}>
            {formatPaise(item.amountPaise, hideAmounts)}
          </Text>
        </View>
        <View style={styles.loanActions}>
          <Button
            label="Accept"
            small
            disabled={busyId === item.id}
            onPress={() => run(item.id, () => onAccept(item.id))}
            styles={styles}
            colors={colors}
          />
          <Button
            label="Edit"
            small
            secondary
            disabled={busyId === item.id}
            onPress={() => setEditing(item)}
            styles={styles}
            colors={colors}
          />
          <Button
            label="Delete"
            small
            secondary
            disabled={busyId === item.id}
            onPress={() => confirmDelete(item)}
            styles={styles}
            colors={colors}
          />
        </View>
      </View>
    );
  });

  return (
    <>
      <Card styles={styles}>
        {showTitle ? (
          <SectionHeading
            title="Pending SIP installments"
            actionLabel={limit && sorted.length > limit && onSeeAll ? 'See All' : undefined}
            onAction={onSeeAll}
            styles={styles}
          />
        ) : null}
        {content}
      </Card>
      {editing ? (
        <RdInstalmentForm
          title="Edit SIP installment"
          submitLabel="Save installment"
          initialDate={editing.scheduledDate}
          initialAmountPaise={editing.amountPaise}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onClose={() => setEditing(null)}
          onSubmit={(input) =>
            onEdit(editing.id, {
              amountPaise: input.amountPaise,
              scheduledDate: input.localDate,
            })
          }
        />
      ) : null}
    </>
  );
}
