export const EXCLUDED_DEVICE_LOCAL_SETTING_KEYS = new Set<string>([
  'sms_detection_enabled',
  'sms_last_received_at',
  'sms_last_processing_status',
  'sms_last_failure_reason',
]);

export const EXCLUDED_DEVICE_LOCAL_SETTING_PREFIXES = ['sms_auto_added_fingerprint:'] as const;

export const PRESERVED_DEVICE_LOCAL_SETTING_KEYS = new Set<string>([
  'theme_mode',
  'hide_amounts',
  'notifications_enabled',
  'notification_time',
  'default_account_id',
  'default_credit_card_id',
  'sms_auto_add_transactions_enabled',
  'custom_sms_rules_enabled',
]);

export const REPLACE_PRESERVED_DEVICE_SETTING_KEYS = new Set<string>([
  'theme_mode',
  'hide_amounts',
  'notifications_enabled',
  'notification_time',
  'sms_detection_enabled',
  'sms_last_received_at',
  'sms_last_processing_status',
  'sms_last_failure_reason',
]);

export const REPLACE_PRESERVED_DEVICE_SETTING_PREFIXES = ['sms_auto_added_fingerprint:'] as const;

export function isReplacePreservedDeviceSetting(key: string): boolean {
  return (
    REPLACE_PRESERVED_DEVICE_SETTING_KEYS.has(key) ||
    REPLACE_PRESERVED_DEVICE_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

export function isExcludedSmsDeviceSetting(key: string): boolean {
  if (EXCLUDED_DEVICE_LOCAL_SETTING_KEYS.has(key)) return true;
  return EXCLUDED_DEVICE_LOCAL_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function isGoogleIntegrationRuntimeSetting(key: string): boolean {
  return (
    key === 'drive_backup_runtime_lock' ||
    key === 'gmail_sync_runtime_lock' ||
    key.startsWith('gmail_msg_retry_state:') ||
    key.startsWith('gmail_recovery_last_scan_at:')
  );
}

export function isFinancialBudgetSettingKey(key: string): boolean {
  return /^overall_monthly_budget_\d{4}-\d{2}$/.test(key);
}

export function isValidBackfillDeviceSettingValue(
  key: string,
  value: string,
  validActiveNonCardAccountIds: Set<string>,
  validActiveCreditCardIds: Set<string>,
): boolean {
  switch (key) {
    case 'theme_mode':
      return value === 'system' || value === 'light' || value === 'dark';
    case 'hide_amounts':
    case 'notifications_enabled':
    case 'custom_sms_rules_enabled':
    case 'sms_auto_add_transactions_enabled':
      return value === '0' || value === '1';
    case 'notification_time':
      return /^([01]\d|2[0-3]):([0-5]\d)$/.test(value);
    case 'default_account_id':
      return value === '' || validActiveNonCardAccountIds.has(value);
    case 'default_credit_card_id':
      return value === '' || validActiveCreditCardIds.has(value);
    default:
      return false;
  }
}
