export const AndroidImportance = {
  UNKNOWN: 0,
  UNSPECIFIED: 1,
  NONE: 2,
  MIN: 3,
  LOW: 4,
  DEFAULT: 5,
  HIGH: 6,
  MAX: 7,
};

export const AndroidNotificationVisibility = {
  UNKNOWN: 0,
  PUBLIC: 1,
  PRIVATE: 2,
  SECRET: 3,
};

export const SchedulableTriggerInputTypes = {
  CALENDAR: 'calendar',
  DAILY: 'daily',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  YEARLY: 'yearly',
  DATE: 'date',
  TIME_INTERVAL: 'timeInterval',
};

export async function getPermissionsAsync() {
  return { status: 'granted', granted: true };
}

export async function requestPermissionsAsync() {
  return { status: 'granted', granted: true };
}

export async function getAllScheduledNotificationsAsync() {
  return [];
}

export async function cancelScheduledNotificationAsync() {
  return undefined;
}

export async function scheduleNotificationAsync() {
  return 'mock-notification-id';
}

export async function setNotificationChannelAsync() {
  return null;
}

export function setNotificationHandler() {
  return undefined;
}

export async function dismissNotificationAsync() {
  return undefined;
}

export async function dismissAllNotificationsAsync() {
  return undefined;
}
