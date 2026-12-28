import { CLINIC_OFFSET_MINUTES } from '../config.js';

export const MINUTE = 60_000;
export const DAY = 1440 * MINUTE;
export const addMinutes = (d: Date, m: number) => new Date(d.getTime() + m * MINUTE);

/** The calendar day at the clinic, as YYYY-MM-DD, for a moment in time. */
export const clinicDate = (at: Date = new Date()) => addMinutes(at, CLINIC_OFFSET_MINUTES).toISOString().slice(0, 10);

/** The moment when the clinic's clock shows `minute` minutes past midnight on `date`. */
export const clinicMoment = (date: string, minute: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + (minute - CLINIC_OFFSET_MINUTES) * MINUTE);

export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** MySQL DATETIME drops milliseconds, so do it here to keep comparisons exact. */
export const now = () => new Date(Math.floor(Date.now() / 1000) * 1000);

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', hour: 'numeric', minute: '2-digit', hour12: true });
const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', weekday: 'long', day: 'numeric', month: 'long' });
export const sayTime = (d: Date) => clock.format(d);
export const sayDay = (d: Date) => day.format(d);
