import { nowIso } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import type {
  InvestmentActivity,
  InvestmentActivityAction,
  InvestmentModuleType,
} from '../../../shared/types/domain';
import type { DbClient } from '../connection/adapter';
import { mapInvestmentActivity, type InvestmentActivityRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';

export async function listInvestmentModules(db: DbClient): Promise<InvestmentModuleType[]> {
  const rows = await db.all<{ module: InvestmentModuleType }>(
    'SELECT module FROM investment_modules ORDER BY created_at, rowid',
  );
  return rows.map((row) => row.module);
}

export async function ensureInvestmentModule(
  db: DbClient,
  module: InvestmentModuleType,
): Promise<void> {
  await db.run('INSERT OR IGNORE INTO investment_modules (module, created_at) VALUES (?, ?)', [
    module,
    nowIso(),
  ]);
}

export async function addInvestmentModule(
  db: DbClient,
  module: InvestmentModuleType,
): Promise<void> {
  await ensureInvestmentModule(db, module);
  await notifyDataChanged('investments');
}

export async function logInvestmentActivity(
  db: DbClient,
  activity: {
    module: InvestmentModuleType;
    investmentId: string;
    refId?: string | null;
    action: InvestmentActivityAction;
    title: string;
    amountPaise?: number | null;
    activityDate: string;
  },
): Promise<void> {
  await db.run(
    `INSERT INTO investment_activities (
      id, module, investment_id, ref_id, action, title, amount_paise, activity_date, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      createId(),
      activity.module,
      activity.investmentId,
      activity.refId ?? null,
      activity.action,
      activity.title,
      activity.amountPaise ?? null,
      activity.activityDate,
      nowIso(),
    ],
  );
}

export async function listInvestmentActivities(db: DbClient): Promise<InvestmentActivity[]> {
  const rows = await db.all<InvestmentActivityRow>(
    'SELECT * FROM investment_activities ORDER BY activity_date DESC, created_at DESC, id DESC',
  );
  return rows.map(mapInvestmentActivity);
}

let lastPendingGeneratedDateByDb = new WeakMap<DbClient, string>();

export function isInvestmentPendingSyncNeeded(db: DbClient, today: string): boolean {
  return lastPendingGeneratedDateByDb.get(db) !== today;
}

export function markInvestmentPendingSynced(db: DbClient, today: string): void {
  lastPendingGeneratedDateByDb.set(db, today);
}

export function invalidateInvestmentPendingSync(db?: DbClient): void {
  if (db) {
    lastPendingGeneratedDateByDb.delete(db);
  } else {
    lastPendingGeneratedDateByDb = new WeakMap<DbClient, string>();
  }
}
