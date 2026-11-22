import type React from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { TransactionType } from './types/domain';

export function labelForType(type: TransactionType): string {
  const labels: Record<TransactionType, string> = {
    income: 'Income',
    expense: 'Expense',
    transfer: 'Transfer',
    loan_given: 'Loan given',
    loan_received: 'Loan received',
    loan_repayment: 'Loan repayment',
    credit_card_payment: 'Card payment',
    refund: 'Refund',
  };
  return labels[type];
}

export function smsFailureMessage(code: string): string {
  const messages: Record<string, string> = {
    permission_denied: 'SMS permission is missing.',
    database_missing: 'Transaction data could not be accessed.',
    database_open_failed: 'Transaction data could not be opened.',
    settings_read_failed: 'SMS detection settings could not be read.',
    detection_disabled: 'SMS detection is currently disabled.',
    unsupported_or_non_transaction: 'Transaction not recognised',
    loan_sms_not_imported:
      'Loan-related SMS is not added automatically. Review loan details manually.',
    parser_failed: 'Could not identify transaction type.',
    database_insert_failed: 'Waiting for your review could not be saved.',
    database_conflict: 'Waiting for your review already exists.',
    permission_error: 'SMS permission needs to be restored.',
    database_error: 'Transaction data could not be updated.',
    processing_error: 'Transaction could not be processed.',
    pending_row_not_found: 'Waiting for your review could not be confirmed.',
  };
  return messages[code] ?? 'SMS processing needs attention.';
}

export function smsStatusMessage(status: string | null): string {
  const messages: Record<string, string> = {
    received: 'SMS received',
    'permission:success': 'Permission ready',
    'message_parts:success': 'SMS received',
    'database_file:success': 'Transaction data ready',
    'database_open:success': 'Transaction data ready',
    'settings_read:success': 'SMS detection ready',
    'settings_enabled:success': 'SMS detection enabled',
    'parser_started:success': 'Reading transaction',
    'parsed:success': 'Transaction detected',
    'classified:success': 'Transaction detected',
    'database_configure:success': 'Saving transaction for review',
    'transaction_begin:success': 'Saving transaction for review',
    'permission_recheck:success': 'SMS detection ready',
    'settings_recheck:success': 'SMS detection ready',
    'pending_insert:success': 'Waiting for your review',
    'pending_entry_saved:success': 'Waiting for your review',
    'pending_verification:success': 'Waiting for your review',
    'transaction_added:success': 'Transaction added successfully',
    'duplicate:success': 'Already recorded',
  };
  if (!status) return 'Waiting for an SMS event';
  if (messages[status]) return messages[status];
  if (status.endsWith(':failure')) return 'Transaction could not be processed';
  return 'Waiting for your review';
}

export function methodLabel(method: string): string {
  return method.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export type IconGlyph = React.ComponentProps<typeof MaterialCommunityIcons>['name'];

export function iconForCategory(icon: string | undefined): IconGlyph {
  const names: Record<string, IconGlyph> = {
    cart: 'cart-outline',
    food: 'silverware-fork-knife',
    gas: 'gas-station',
    transport: 'bus',
    home: 'home-outline',
    bills: 'lightning-bolt-outline',
    shopping: 'shopping-outline',
    healthcare: 'medical-bag',
    entertainment: 'movie-open-outline',
    education: 'school-outline',
    phone: 'cellphone',
    laptop: 'laptop',
    travel: 'airplane',
    clothing: 'tshirt-crew-outline',
    repairs: 'hammer-wrench',
    insurance: 'shield-check-outline',
    subscriptions: 'calendar-refresh',
    'personal-care': 'face-woman-outline',
    fitness: 'dumbbell',
    gifts: 'gift-outline',
    fees: 'cash-minus',
    salary: 'cash',
    wallet: 'wallet-outline',
    bank: 'bank-outline',
    'credit-card': 'credit-card-outline',
    savings: 'piggy-bank-outline',
    receipt: 'receipt',
    calendar: 'calendar-month-outline',
    other: 'dots-horizontal-circle-outline',
  };
  return names[icon ?? ''] ?? 'dots-horizontal-circle-outline';
}
