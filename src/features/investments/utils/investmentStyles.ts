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
    flex: { flex: 1 },
    headerActions: { flexDirection: 'row', gap: 7 },
    actionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
    summaryCard: {
      backgroundColor: colors.accentFill,
      borderRadius: 24,
      padding: 20,
      elevation: 2,
      shadowColor: '#000000',
      shadowOpacity: 0.12,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
    },
    summaryLabel: { color: colors.heroSubtleText, fontSize: 13, fontWeight: '600' },
    summaryTotal: {
      color: colors.onAccent,
      fontSize: 31,
      fontWeight: '800',
      marginTop: 6,
      letterSpacing: -0.5,
    },
    summaryValues: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      gap: 16,
      marginTop: 17,
    },
    summaryColumn: { flex: 1, minWidth: 0 },
    summaryRight: { alignItems: 'flex-end' },
    summarySubLabel: {
      color: colors.heroSubtleText,
      fontSize: 11,
      marginBottom: 4,
      fontWeight: '600',
    },
    summarySubValue: { color: colors.onAccent, fontSize: 15, fontWeight: '700' },
    emptyState: { alignItems: 'center', paddingTop: 10, paddingBottom: 2, gap: 8 },
    emptyIcon: {
      height: 54,
      width: 54,
      borderRadius: 18,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 2,
    },
    emptyTitle: { color: colors.text, fontSize: 14, fontWeight: '800', textAlign: 'center' },
    emptyBody: { color: colors.muted, fontSize: 12, textAlign: 'center', lineHeight: 18 },
    depositCard: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
      paddingVertical: 13,
      gap: 10,
    },
    depositHeader: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    depositName: { flex: 1, minWidth: 0 },
    statusTag: { borderRadius: 10, paddingVertical: 4, paddingHorizontal: 8 },
    statusText: { fontSize: 10, fontWeight: '800' },
    depositValueRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
    depositValueGroup: { flex: 1, minWidth: 0 },
    depositValueGroupRight: { flex: 1, minWidth: 0, alignItems: 'flex-end' },
    depositMetricLabel: { color: colors.muted, fontSize: 10, marginBottom: 3 },
    depositValue: { color: colors.text, fontSize: 15, fontWeight: '800' },
    interestValue: { color: colors.accent, fontSize: 14, fontWeight: '800', textAlign: 'right' },
    depositFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    detailBankRow: { flexDirection: 'row', alignItems: 'center', gap: 11 },
    relatedDeposit: {
      padding: 12,
      marginTop: 12,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surfaceAlt,
      gap: 4,
    },
    relatedTitle: { color: colors.text, fontSize: 13, fontWeight: '700' },
    bankIcon: {
      width: 46,
      height: 46,
      borderRadius: 15,
      backgroundColor: colors.accentSoft,
      alignItems: 'center',
      justifyContent: 'center',
    },
    detailValueLabel: { color: colors.muted, fontSize: 12, marginTop: 22 },
    detailValue: { color: colors.text, fontSize: 29, fontWeight: '800', marginTop: 2 },
    detailsGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 12 },
    detailValueItem: {
      width: '50%',
      minHeight: 60,
      paddingVertical: 9,
      paddingRight: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    detailFullWidth: { width: '100%' },
    pauseButtonContent: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    detailLabel: { color: colors.muted, fontSize: 10 },
    detailValueText: { color: colors.text, fontSize: 13, fontWeight: '700', marginTop: 4 },
    estimateNote: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 8 },
    formContent: { paddingHorizontal: 18, paddingBottom: 28, gap: 8 },
    formLabel: {
      color: colors.text,
      fontSize: 12,
      fontWeight: '700',
      marginTop: 7,
      marginBottom: 6,
    },
    formInput: {
      height: 46,
      paddingHorizontal: 13,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      color: colors.text,
      fontSize: 14,
    },
    tenureRow: { flexDirection: 'row', gap: 8 },
    tenureField: { flex: 1, minWidth: 0 },
    formError: { color: colors.danger, fontSize: 12, lineHeight: 18, marginTop: 4 },
  });
}
