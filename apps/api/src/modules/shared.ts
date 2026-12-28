import { z } from 'zod';
import { conflict, notFound } from '../lib/errors.js';
import { row, type Db } from '../db/pool.js';

export const phone = z.string().transform((v) => v.replace(/[\s-]/g, '').replace(/^(\+?88)(?=01)/, ''))
  .pipe(z.string().regex(/^01\d{9}$/, 'Enter an 11-digit mobile number starting with 01.'));
export const personName = z.string().trim().min(2, 'Enter the full name.').max(100).transform((v) => v.replace(/\s+/g, ' '));
export const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)), 'Not a real date.');
export const reason = z.string().trim().min(4, 'Say why in a few words.').max(200);
export const version = z.number().int().positive();

export const birthYear = z.number().int().min(1900).max(new Date().getUTCFullYear()).nullish();
export const sex = z.enum(['female', 'male', 'other']).nullish();

export interface Appointment {
  id: number; sitting_id: number; patient_id: number | null; serial: number; slot_at: Date;
  status: 'held' | 'booked' | 'waiting' | 'stepped_out' | 'with_doctor' | 'done' | 'no_show' | 'cancelled';
  hold_hash: string | null; hold_expires_at: Date | null; called_at: Date | null; version: number;
}
export interface Sitting {
  id: number; doctor_id: number; branch_id: number; room: string; clinic_date: string; starts_at: Date; ends_at: Date;
  leaves_at: Date | null; status: 'scheduled' | 'cancelled'; change_reason: string | null; started_at: Date | null;
  doctor: string; doctor_user_id: number; specialty: string; fee: number; slot_minutes: number; branch: string;
}

const SITTING = `SELECT s.*, u.name AS doctor, d.user_id AS doctor_user_id, d.specialty, d.fee, d.slot_minutes, b.name AS branch
  FROM sittings s JOIN doctors d ON d.id = s.doctor_id JOIN users u ON u.id = d.user_id JOIN branches b ON b.id = s.branch_id`;
export const SITTING_SQL = SITTING;

export async function getSitting(db: Db, id: number) {
  const s = await row<Sitting>(db, `${SITTING} WHERE s.id = ?`, [id]);
  if (!s) throw notFound('sitting');
  return s;
}

/**
 * Every change to a sitting's queue takes this lock first, so two people changing the same
 * queue take turns. Other doctors' queues are not held up.
 */
export async function lockSitting(db: Db, id: number) {
  if (!(await row(db, 'SELECT id FROM sittings WHERE id = ? FOR UPDATE', [id]))) throw notFound('sitting');
  return getSitting(db, id);
}

/** Finds the appointment's sitting, locks it, then reads the appointment again under the lock. */
export async function lockAppointment(db: Db, id: number) {
  for (;;) {
    const first = await row<{ sitting_id: number }>(db, 'SELECT sitting_id FROM appointments WHERE id = ?', [id]);
    if (!first) throw notFound('appointment');
    const sitting = await lockSitting(db, first.sitting_id);
    const a = await row<Appointment>(db, 'SELECT * FROM appointments WHERE id = ? FOR UPDATE', [id]);
    if (!a) throw notFound('appointment');
    if (a.sitting_id === sitting.id) return { a, sitting };
    // It was moved to another doctor between the two reads: lock the right one instead.
  }
}

export const lastSlotBefore = (s: Sitting) => s.leaves_at ?? s.ends_at;
export const changedMeanwhile = (current?: unknown) =>
  conflict('changed_meanwhile', 'Someone else changed this while you had it open. Check the latest version, then try again.', current);
