import { isLocalDateString } from '../../shared/utils/dates';
import { ValidationError } from '../../shared/utils/validation';

export function collectUniqueRecordIds(rows: unknown[], entityLabel: string): Set<string> {
  const ids = new Set<string>();
  for (const entry of rows) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ValidationError(`Backup contains an invalid ${entityLabel} record`);
    }
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== 'string' || !id.trim()) {
      throw new ValidationError(`Backup ${entityLabel} record is missing an ID`);
    }
    if (ids.has(id)) {
      throw new ValidationError(`Backup contains duplicate ${entityLabel} ID "${id}"`);
    }
    ids.add(id);
  }
  return ids;
}

export function isValidLocalDate(value: unknown): value is string {
  return typeof value === 'string' && isLocalDateString(value);
}

export function isValidOptionalLocalDate(value: unknown): boolean {
  return value === null || value === undefined || isValidLocalDate(value);
}
