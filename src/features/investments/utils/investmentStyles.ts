import { StyleSheet } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';

const investmentStylesCache = new WeakMap<Palette, ReturnType<typeof createInvestmentStyles>>();

export function makeInvestmentStyles(colors: Palette) {
  const cached = investmentStylesCache.get(colors);
  if (cached) return cached;
  const created = createInvestmentStyles(colors);
  investmentStylesCache.set(colors, created);
  return created;
}

function createInvestmentStyles(colors: Palette) {
  return StyleSheet.create({
    flex: { flex: 1, minWidth: 0 },
    headerActions: { flexDirection: 'row', gap: 8 },
    actionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 6 },

    // Hero portfolio / module summary card
    summaryCard: {
      backgroundColor: colors.accentFill,
      borderRadius: 24,
      padding: 20,
      elevation: 3,
      shadowColor: '#000000',
      shadowOpacity: 0.14,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 6 },
    },
    summaryTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    summaryLabel: {
      color: colors.heroSubtleText,
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 0.4,
      textTransform: 'uppercase',
    },
    heroBadge: {
      backgroundColor: colors.heroBadgeFill,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 4,
    },
    heroBadgeText: {
      color: colors.onAccent,
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    summaryTotal: {
      color: colors.onAccent,
      fontSize: 32,
      fontWeight: '800',
      marginTop: 8,
      letterSpacing: -0.7,
      fontVariant: ['tabular-nums'],
    },
    summaryDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: colors.heroDivider,
      marginTop: 16,
      marginBottom: 14,
    },
    summaryValues: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 14,
    },
    summaryColumn: { flex: 1, minWidth: 0 },
    summaryRight: { alignItems: 'flex-end' },
    summarySubLabel: {
      color: colors.heroSubtleText,
      fontSize: 11,
      marginBottom: 4,
      fontWeight: '600',
    },
    summarySubValue: {
      color: colors.onAccent,
      fontSize: 15,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    summaryMetaRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 14,
      marginTop: 12,
      paddingTop: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.heroDivider,
    },

    // Portfolio allocation bar
    allocationBar: {
      height: 10,
      borderRadius: 999,
      overflow: 'hidden',
      flexDirection: 'row',
      backgroundColor: colors.surfaceAlt,
      gap: 2,
      marginTop: 6,
      marginBottom: 14,
    },
    allocationSegment: {
      height: '100%',
      borderRadius: 999,
    },
    allocationLegend: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 12,
    },
    allocationLegendItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    allocationDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    allocationLegendText: {
      color: colors.muted,
      fontSize: 12,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },

    // Empty states
    emptyState: {
      alignItems: 'center',
      paddingVertical: 18,
      paddingHorizontal: 10,
      gap: 10,
    },
    emptyIcon: {
      height: 58,
      width: 58,
      borderRadius: 20,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 2,
    },
    emptyTitle: { color: colors.text, fontSize: 15, fontWeight: '800', textAlign: 'center' },
    emptyBody: {
      color: colors.muted,
      fontSize: 13,
      textAlign: 'center',
      lineHeight: 19,
      maxWidth: 280,
    },

    // Module & investment list cards
    depositCard: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingVertical: 14,
      gap: 10,
    },
    depositCardFirst: {
      borderTopWidth: 0,
      paddingTop: 6,
    },
    depositHeader: { flexDirection: 'row', alignItems: 'center', gap: 11 },
    depositName: { flex: 1, minWidth: 0, gap: 2 },
    moduleValueBlock: { alignItems: 'flex-end', gap: 2 },
    moduleShareText: {
      color: colors.muted,
      fontSize: 11,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    itemIcon: {
      width: 40,
      height: 40,
      borderRadius: 13,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    bankIcon: {
      width: 46,
      height: 46,
      borderRadius: 15,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },

    // Status pills
    statusTag: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      borderRadius: 999,
      paddingVertical: 4,
      paddingHorizontal: 9,
    },
    statusDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    statusText: { fontSize: 11, fontWeight: '700' },

    // Metrics inside list rows
    depositValueRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-end',
      gap: 12,
      backgroundColor: colors.surfaceAlt,
      borderRadius: 14,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    depositValueGroup: { flex: 1, minWidth: 0 },
    depositValueGroupRight: { flex: 1, minWidth: 0, alignItems: 'flex-end' },
    depositMetricLabel: {
      color: colors.muted,
      fontSize: 11,
      fontWeight: '600',
      marginBottom: 3,
    },
    depositValue: {
      color: colors.text,
      fontSize: 16,
      fontWeight: '800',
      fontVariant: ['tabular-nums'],
    },
    interestValue: {
      color: colors.positive,
      fontSize: 14,
      fontWeight: '700',
      textAlign: 'right',
      fontVariant: ['tabular-nums'],
    },
    depositFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },

    // Detail screens
    detailHeroHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    detailBankRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    detailValueBlock: {
      marginTop: 18,
      paddingTop: 16,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },
    detailValueLabel: {
      color: colors.muted,
      fontSize: 12,
      fontWeight: '600',
      letterSpacing: 0.2,
    },
    detailValue: {
      color: colors.text,
      fontSize: 30,
      fontWeight: '800',
      marginTop: 4,
      letterSpacing: -0.5,
      fontVariant: ['tabular-nums'],
    },
    detailsGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      marginTop: 16,
      borderRadius: 16,
      backgroundColor: colors.surfaceAlt,
      paddingHorizontal: 14,
      paddingVertical: 6,
    },
    detailValueItem: {
      width: '50%',
      minHeight: 58,
      paddingVertical: 10,
      paddingRight: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    detailValueItemTop: {
      borderTopWidth: 0,
    },
    detailFullWidth: { width: '100%', paddingRight: 0 },
    detailLabel: { color: colors.muted, fontSize: 11, fontWeight: '600' },
    detailValueText: {
      color: colors.text,
      fontSize: 13,
      fontWeight: '700',
      marginTop: 4,
      fontVariant: ['tabular-nums'],
    },
    relatedDeposit: {
      padding: 13,
      marginTop: 14,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceElevated,
      gap: 4,
    },
    relatedTitle: { color: colors.text, fontSize: 13, fontWeight: '700' },
    pauseButtonContent: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    estimateNoteBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 8,
      marginTop: 14,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: 12,
      backgroundColor: colors.surfaceAlt,
    },
    estimateNote: {
      color: colors.muted,
      fontSize: 11,
      lineHeight: 16,
    },

    // Pending badge / row
    dueBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      alignSelf: 'flex-start',
      backgroundColor: colors.warningSoft,
      borderRadius: 999,
      paddingHorizontal: 8,
      paddingVertical: 3,
      marginTop: 3,
    },
    dueBadgeText: {
      color: colors.warning,
      fontSize: 11,
      fontWeight: '700',
    },

    // Forms
    formContent: { paddingHorizontal: 18, paddingBottom: 28, gap: 8 },
    formLabel: {
      color: colors.text,
      fontSize: 12,
      fontWeight: '700',
      marginTop: 8,
      marginBottom: 6,
    },
    formInput: {
      height: 48,
      paddingHorizontal: 14,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      color: colors.text,
      fontSize: 15,
      fontVariant: ['tabular-nums'],
    },
    tenureRow: { flexDirection: 'row', gap: 10 },
    tenureField: { flex: 1, minWidth: 0 },
    formError: { color: colors.danger, fontSize: 12, lineHeight: 18, marginTop: 4 },
    addOptionSubtitle: { color: colors.muted, fontSize: 12, marginTop: 1 },
    modalHeader: { alignItems: 'center', marginBottom: 8, gap: 4 },
    modalSubtitle: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  });
}
