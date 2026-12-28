const ZONE = 'Asia/Dhaka';
type When = string | Date;
const make = (o: Intl.DateTimeFormatOptions) => { const f = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, ...o }); return (d: When) => f.format(new Date(d)); };

export const clock = make({ hour: 'numeric', minute: '2-digit', hour12: true });
/** For opening hours: "8 pm", "12:30 pm", "midnight". */
export const roughly = (d: When) => { const t = clock(d).replace(':00', ''); return /^(0|12) am$/.test(t) ? 'midnight' : t; };
/** The time without am or pm, for places that already say which part of the day it is. */
export const bare = (d: When) => clock(d).replace(/\s?[ap]m/i, '');
export const day = make({ weekday: 'long', day: 'numeric', month: 'long' });
export const shortDay = make({ day: 'numeric', month: 'long' });
export const fullDay = make({ day: 'numeric', month: 'long', year: 'numeric' });
export const hourOf = (d: When) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hour: '2-digit', hourCycle: 'h23' }).format(new Date(d)));
export const isoDay = (d: When = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(d));
export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const noon = (iso: string) => new Date(`${iso}T06:00:00Z`);
export const taka = (n: number) => `৳${n.toLocaleString('en-IN')}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const shift = (d: When, minutes: number) => new Date(new Date(d).getTime() + minutes * 60_000);
export const partOfDay = (d: When) => { const h = hourOf(d); return h < 5 ? 'Late night' : h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening'; };
