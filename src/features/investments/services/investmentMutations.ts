import { getDatabase } from '../../../core/database/connection/expoClient';
import {
  acceptMutualFundPending,
  acceptRecurringDepositPending,
  addInvestmentModule,
  addMutualFundInvestment,
  addRecurringDepositInstalment,
  closeFixedDepositEarly,
  closeMutualFund,
  closeRecurringDeposit,
  createFixedDeposit,
  createMutualFund,
  createRecurringDeposit,
  deleteFixedDeposit,
  deleteMutualFund,
  deleteMutualFundPending,
  deleteMutualFundTransaction,
  deleteRecurringDeposit,
  deleteRecurringDepositTransaction,
  reinvestFixedDeposit,
  setMutualFundNotificationsEnabled,
  setMutualFundSipPaused,
  setRecurringDepositNotificationsEnabled,
  setRecurringDepositPaused,
  skipRecurringDepositPending,
  updateFixedDeposit,
  updateMutualFund,
  updateMutualFundPending,
  updateMutualFundValuation,
  updateRecurringDeposit,
  updateRecurringDepositPending,
} from '../../../core/database/repositories';
import type {
  FixedDepositForeclosureInput,
  FixedDepositInput,
  InvestmentModuleType,
  RecurringDepositInstalmentInput,
} from '../../../shared/types/domain';

async function withRefresh(refresh: () => Promise<void>, operation: () => Promise<unknown>) {
  await operation();
  await refresh();
}

export const investmentMutations = {
  addModule: (module: InvestmentModuleType, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => addInvestmentModule(await getDatabase(), module)),
  createRd: (input: Parameters<typeof createRecurringDeposit>[1], refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => createRecurringDeposit(await getDatabase(), input)),
  updateRd: (
    id: string,
    input: Parameters<typeof updateRecurringDeposit>[2],
    refresh: () => Promise<void>,
  ) => withRefresh(refresh, async () => updateRecurringDeposit(await getDatabase(), id, input)),
  deleteRd: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => deleteRecurringDeposit(await getDatabase(), id)),
  closeRd: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => closeRecurringDeposit(await getDatabase(), id)),
  pauseRd: (id: string, paused: boolean, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => setRecurringDepositPaused(await getDatabase(), id, paused)),
  addRdInstalment: (
    id: string,
    input: RecurringDepositInstalmentInput,
    refresh: () => Promise<void>,
  ) =>
    withRefresh(refresh, async () => addRecurringDepositInstalment(await getDatabase(), id, input)),
  toggleRdNotifications: (id: string, enabled: boolean, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () =>
      setRecurringDepositNotificationsEnabled(await getDatabase(), id, enabled),
    ),
  deleteRdTransaction: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => deleteRecurringDepositTransaction(await getDatabase(), id)),
  acceptRdPending: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => acceptRecurringDepositPending(await getDatabase(), id)),
  updateRdPending: (
    id: string,
    input: Parameters<typeof updateRecurringDepositPending>[2],
    refresh: () => Promise<void>,
  ) =>
    withRefresh(refresh, async () => updateRecurringDepositPending(await getDatabase(), id, input)),
  skipRdPending: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => skipRecurringDepositPending(await getDatabase(), id)),
  createMf: (input: Parameters<typeof createMutualFund>[1], refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => createMutualFund(await getDatabase(), input)),
  deleteMf: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => deleteMutualFund(await getDatabase(), id)),
  closeMf: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => closeMutualFund(await getDatabase(), id)),
  pauseMf: (id: string, paused: boolean, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => setMutualFundSipPaused(await getDatabase(), id, paused)),
  toggleMfNotifications: (id: string, enabled: boolean, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () =>
      setMutualFundNotificationsEnabled(await getDatabase(), id, enabled),
    ),
  addMfInvestment: (
    id: string,
    input: Parameters<typeof addMutualFundInvestment>[2],
    refresh: () => Promise<void>,
  ) => withRefresh(refresh, async () => addMutualFundInvestment(await getDatabase(), id, input)),
  updateMfValuation: (
    id: string,
    currentValuePaise: number,
    valuationDate: string,
    refresh: () => Promise<void>,
  ) =>
    withRefresh(refresh, async () =>
      updateMutualFundValuation(await getDatabase(), id, currentValuePaise, valuationDate),
    ),
  deleteMfTransaction: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => deleteMutualFundTransaction(await getDatabase(), id)),
  acceptMfPending: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => acceptMutualFundPending(await getDatabase(), id)),
  updateMfPending: (
    id: string,
    input: Parameters<typeof updateMutualFundPending>[2],
    refresh: () => Promise<void>,
  ) => withRefresh(refresh, async () => updateMutualFundPending(await getDatabase(), id, input)),
  deleteMfPending: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => deleteMutualFundPending(await getDatabase(), id)),
  skipMfPending: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => deleteMutualFundPending(await getDatabase(), id)),
  updateMf: (
    id: string,
    input: Parameters<typeof updateMutualFund>[2],
    refresh: () => Promise<void>,
  ) => withRefresh(refresh, async () => updateMutualFund(await getDatabase(), id, input)),
  createFd: (input: FixedDepositInput, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => createFixedDeposit(await getDatabase(), input)),
  updateFd: (
    id: string,
    input: Parameters<typeof updateFixedDeposit>[2],
    refresh: () => Promise<void>,
  ) => withRefresh(refresh, async () => updateFixedDeposit(await getDatabase(), id, input)),
  deleteFd: (id: string, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => deleteFixedDeposit(await getDatabase(), id)),
  closeFdEarly: (id: string, input: FixedDepositForeclosureInput, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => closeFixedDepositEarly(await getDatabase(), id, input)),
  reinvestFd: (id: string, input: FixedDepositInput, refresh: () => Promise<void>) =>
    withRefresh(refresh, async () => reinvestFixedDeposit(await getDatabase(), id, input)),
};
