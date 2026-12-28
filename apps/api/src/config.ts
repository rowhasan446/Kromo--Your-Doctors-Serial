import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().default('mysql://root@127.0.0.1:3317/kromo'),
  DATABASE_SSL: flag.default(false),
  /** PEM certificate of the database host's own authority, if it uses one (Aiven does). */
  DATABASE_CA: z.string().optional(),
  /** Shows sign-in codes on screen and keeps a sitting running at any hour, so reviewers can try everything. */
  DEMO_MODE: flag.default(false),
  DEMO_PASSWORD: z.string().min(10).optional(),
});

const parsed = Env.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', z.prettifyError(parsed.error));
  process.exit(1);
}
export const config = parsed.data;
export const databaseSsl = config.DATABASE_SSL ? { ssl: { rejectUnauthorized: true, ...(config.DATABASE_CA ? { ca: config.DATABASE_CA } : {}) } } : {};

export const HOLD_MINUTES = 5;
export const SESSION_HOURS = 12;
export const CLINIC_OFFSET_MINUTES = 6 * 60; // Asia/Dhaka, which has no daylight saving
