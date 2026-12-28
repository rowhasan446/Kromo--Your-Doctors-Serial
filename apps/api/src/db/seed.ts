import bcrypt from 'bcryptjs';
import mysql from 'mysql2/promise';
import { fileURLToPath } from 'node:url';
import { config, databaseSsl } from '../config.js';
import { planSittings } from '../jobs.js';
import { addDays, addMinutes, clinicDate, now } from '../lib/time.js';
import { addResults, dice, fill, stockLab, TARGET } from './demo.js';
import { migrate } from './migrate.js';
import { pool, row, rows, run, transaction, type Db } from './pool.js';

/** All people, numbers and results below are invented. */

const branches = [
  ['DHN', 'Dhanmondi', '27 Lake Road, Dhanmondi, Dhaka', '09600 555 100'],
  ['UTT', 'Uttara', 'Sector 7, Uttara, Dhaka', '09600 555 200'],
  ['MIR', 'Mirpur', 'Section 10, Mirpur, Dhaka', '09600 555 300'],
];
const staff: [string, string, string, number | null][] = [
  ['receptionist', 'Nasrin Jahan', 'desk', 1], ['receptionist', 'Sohel Rana', 'desk.uttara', 2], ['receptionist', 'Parveen Sultana', 'desk.mirpur', 3],
  ['technician', 'Tanvir Alam', 'lab', 1], ['technician', 'Mou Saha', 'lab2', 1], ['technician', 'Rakib Hasan', 'lab.uttara', 2], ['technician', 'Jui Barua', 'lab.mirpur', 3],
  ['pathologist', 'Dr. Selina Haque', 'pathology', 1], ['pathologist', 'Dr. Omar Faruk', 'pathology.uttara', 2], ['pathologist', 'Dr. Rehana Aziz', 'pathology.mirpur', 3],
  ['manager', 'Ishrat Karim', 'manager', null],
];
// name, login, specialty, fee, branch, room, [start hour, end hour] twice a day
const doctors: [string, string, string, number, number, string, [number, number][]][] = [
  ['Dr. Farhana Kabir', 'kabir', 'Cardiology', 1200, 1, '4', [[9, 13], [17, 20]]],
  ['Dr. Imran Sattar', 'sattar', 'Medicine', 900, 1, '5', [[9, 13], [17, 21]]],
  ['Dr. Tania Rahman', 'rahman', 'Medicine', 800, 1, '6', [[9, 13], [17, 21]]],
  ['Dr. Shirin Akter', 'akter', 'Skin', 800, 1, '8', [[10, 13], [17, 20]]],
  ['Dr. Nabila Chowdhury', 'chowdhury', 'Gynaecology', 1000, 2, '2', [[11, 14], [17, 20]]],
  ['Dr. Shaila Noor', 'noor', 'Child health', 700, 2, '7', [[10, 14], [16, 19]]],
  ['Dr. Arif Mahmud', 'mahmud', 'Orthopaedics', 1000, 3, '3', [[10, 13], [16, 20]]],
];
const tests: [string, string, number, number, [string, string, number, number, number][]][] = [
  ['Lipid profile', 'SST', 1100, 180, [['Total cholesterol', 'mg/dL', 120, 200, 300], ['LDL', 'mg/dL', 40, 130, 220], ['HDL', 'mg/dL', 40, 80, 100], ['Triglycerides', 'mg/dL', 40, 150, 300]]],
  ['Blood count', 'EDTA', 500, 120, [['Haemoglobin', 'g/dL', 12, 16, 20], ['White cells', '×10⁹/L', 4, 11, 20], ['Platelets', '×10⁹/L', 150, 400, 600]]],
  ['Fasting glucose', 'Fluoride', 250, 90, [['Glucose, fasting', 'mg/dL', 70, 100, 200]]],
  ['Thyroid (TSH)', 'SST', 900, 240, [['TSH', 'mIU/L', 0.4, 4, 10]]],
  ['Clotting (PT/INR)', 'Citrate', 700, 120, [['Prothrombin time', 'seconds', 11, 13.5, 30], ['INR', 'ratio', 0.8, 1.2, 4]]],
  ['Electrolytes', 'Heparin', 1000, 120, [['Sodium', 'mmol/L', 135, 145, 180], ['Potassium', 'mmol/L', 3.5, 5.1, 8], ['Chloride', 'mmol/L', 98, 107, 140]]],
];
const first = 'Salma,Jamal,Ruma,Kamrul,Shirin,Habib,Nazma,Selim,Farida,Mahbub,Lipi,Anwar,Mita,Monir,Tahmina,Rezaul,Bithi,Shafiq,Moushumi,Alamgir'.split(',');
const last = { female: 'Begum,Akhter,Islam,Khatun,Das,Sultana,Rahman'.split(','), male: 'Uddin,Molla,Islam,Das,Rahman,Karim,Sarker'.split(',') };

async function seed(db: Db) {
  const t = now(), today = clinicDate(t), rand = dice(42);
  const password = await bcrypt.hash(config.DEMO_PASSWORD!, 10);
  await db.query('INSERT INTO branches (code, name, address, phone) VALUES ?', [branches]);
  await db.query('INSERT INTO users (role, name, email, password_hash, branch_id) VALUES ?', [[
    ...staff.map(([role, name, login, b]) => [role, name, `${login}@kromo.test`, password, b]),
    ...doctors.map(([name, login, , , b]) => ['doctor', name, `${login}@kromo.test`, password, b]),
  ]]);
  const userId = async (login: string) => (await row<{ id: number }>(db, 'SELECT id FROM users WHERE email = ?', [`${login}@kromo.test`]))!.id;
  for (const [i, [, login, specialty, fee, branch, room, hours]] of doctors.entries()) {
    const d = await run(db, 'INSERT INTO doctors (id, user_id, specialty, fee) VALUES (?, ?, ?, ?)', [i + 1, await userId(login), specialty, fee]);
    // Everyone is off on one day; Friday is the usual one.
    const off = [5, 5, 3, 5, 0, 5, 2][i];
    await db.query('INSERT INTO schedules (doctor_id, branch_id, room, weekday, start_minute, end_minute) VALUES ?',
      [[0, 1, 2, 3, 4, 5, 6].filter((w) => w !== off).flatMap((w) => hours.map(([a, b]) => [d.insertId || i + 1, branch, room, w, a * 60, b * 60]))]);
  }
  for (const [name, tube, price, promise, parts] of tests) {
    const r = await run(db, 'INSERT INTO tests (name, tube, price, promise_minutes) VALUES (?, ?, ?, ?)', [name, tube, price, promise]);
    await db.query('INSERT INTO analytes (test_id, name, unit, low, high, scale_max, position) VALUES ?', [parts.map(([n, u, low, high, max], k) => [r.insertId, n, u, low, high, max, k])]);
  }
  const people = [['Rafiq Hossain', '01700555018', 1978, 'male'], ['Amena Hossain', '01700555018', 1983, 'female'],
    ...last.male.flatMap((_, j) => first.map((f, i) => {
      const sex = i % 2 ? 'male' : 'female';
      return [`${f} ${last[sex][(j + i) % 7]}`, `01700555${String(100 + j * 20 + i)}`, 1950 + Math.floor(rand() * 60), sex];
    }))];
  await db.query('INSERT INTO patients (name, name_key, phone, birth_year, sex, registered_branch_id) VALUES ?', [people.map(([n, p, y, s]) => [n, String(n).toLowerCase(), p, y, s, 1 + Math.floor(rand() * 3)])]);
  await run(db, "UPDATE patients SET code = CONCAT('KR-', 20000 + id)");

  const lab = await userId('lab'), lab2 = await userId('lab2'), path = await userId('pathology'), desk = await userId('desk');
  const test = async (name: string) => (await row<{ id: number; price: number }>(db, 'SELECT id, price FROM tests WHERE name = ?', [name]))!;
  const released = async (patient: number, name: string, at: Date, given: number[] | undefined, branch = 1, late = 0) => {
    const k = await test(name);
    const bill = await run(db, 'INSERT INTO invoices (patient_id, branch_id, total, paid, created_at) VALUES (?, ?, ?, ?, ?)', [patient, branch, k.price, k.price, at]);
    await run(db, 'INSERT INTO invoice_items (invoice_id, description, amount) VALUES (?, ?, ?)', [bill.insertId, name, k.price]);
    await run(db, "INSERT INTO payments (invoice_id, kind, amount, method, request_key, taken_by, created_at) VALUES (?, 'payment', ?, 'cash', ?, ?, ?)", [bill.insertId, k.price, `seed-lab-${bill.insertId}`, desk, at]);
    const s = await run(db, "INSERT INTO samples (patient_id, branch_id, test_id, invoice_id, ordered_by, status, collected_at, promised_at, tested_by, released_by, released_at, created_at) VALUES (?, ?, ?, ?, ?, 'released', ?, ?, ?, ?, ?, ?)",
      [patient, branch, k.id, bill.insertId, desk, addMinutes(at, -150), addMinutes(at, late ? -late : 25), lab2, path, at, addMinutes(at, -155)]);
    await addResults(db, s.insertId, k.id, lab2, rand, given, at);
    return s.insertId;
  };
  const ago = (days: number, minutes = 0) => addMinutes(t, -days * 1440 - minutes);
  await released(1, 'Thyroid (TSH)', ago(239), [2.1]);
  await released(1, 'Fasting glucose', ago(107), [112]);
  await released(1, 'Lipid profile', ago(107), [238, 168, 44, 171]);
  const count = await released(1, 'Blood count', ago(1, 40), [13.8, 7.2, 262]);
  await released(1, 'Lipid profile', ago(0, 95), [212, 141, 47, 138]);
  for (let i = 0; i < 40; i++) await released(3 + Math.floor(rand() * 130), tests[i % tests.length]![0], ago(i % 7, 30 + Math.floor(rand() * 200)), undefined, 1 + (i % 3), rand() < 0.12 ? 35 : 0);

  const log = (at: Date, who: number, name: string, role: string, branch: number, action: string, entity: string, id: number, before: object, after: object, why: string) =>
    run(db, 'INSERT INTO audit_log (at, actor_id, actor_name, actor_role, branch_id, action, entity, entity_id, before_json, after_json, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [at, who, name, role, branch, action, entity, id, JSON.stringify(before), JSON.stringify(after), why]);
  await log(ago(1, 320), await userId('desk.uttara'), 'Sohel Rana', 'receptionist', 2, 'changed details', 'patient', 33, { phone: '01700555014' }, { phone: '01700555131' }, 'Patient corrected it at the desk');
  await log(ago(1, 38), path, 'Dr. Selina Haque', 'pathologist', 1, 'corrected report', 'sample', count, { Haemoglobin: 18.3 }, { Haemoglobin: 13.8 }, 'Typing error, checked against the machine printout');
}

/** Past and coming days, so charts and booking pages aren't empty. Done outside the main seed because it needs the dated sittings. */
async function seedDays() {
  const today = clinicDate();
  await planSittings(21, addDays(today, -7));
  const list = await rows<Parameters<typeof fill>[1] & { day: string }>(pool, `${TARGET.replace('SELECT', 'SELECT s.clinic_date AS day,')} WHERE s.clinic_date <= ? ORDER BY s.starts_at`, [addDays(today, 3)]);
  const rand = dice(7);
  for (const s of list) {
    const mode = s.ends_at < now() ? 'past' : s.starts_at > addMinutes(now(), 10) ? 'future' : 'live';
    await transaction((db) => fill(db, s, mode, rand));
  }
  await stockLab();
  const asked = await rows<{ id: number; total: number; paid: number }>(pool, "SELECT id, total, paid FROM invoices WHERE branch_id = 1 AND paid > 0 AND paid = total AND appointment_id IS NOT NULL ORDER BY id DESC LIMIT 1");
  const owing = await rows<{ id: number; total: number }>(pool, "SELECT id, total FROM invoices WHERE branch_id = 1 AND paid = 0 AND appointment_id IS NOT NULL ORDER BY id DESC LIMIT 1");
  const desk = (await row<{ id: number }>(pool, "SELECT id FROM users WHERE email = 'desk@kromo.test'"))!.id;
  if (asked[0]) await run(pool, "INSERT INTO approvals (invoice_id, kind, amount, reason, requested_by) VALUES (?, 'refund', ?, 'Doctor left before seeing the patient', ?)", [asked[0].id, asked[0].total, desk]);
  if (owing[0]) await run(pool, "INSERT INTO approvals (invoice_id, kind, amount, reason, requested_by) VALUES (?, 'discount', 200, 'Third visit this month', ?)", [owing[0].id, desk]);
}

export async function ensureSeed() {
  if (!config.DEMO_PASSWORD) throw new Error('Set DEMO_PASSWORD before seeding demo accounts.');
  if (await row(pool, 'SELECT id FROM branches LIMIT 1')) return false;
  await transaction(seed);
  await seedDays();
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--reset')) {
    if (config.NODE_ENV === 'production') throw new Error('Refusing to reset a production database.');
    const url = new URL(config.DATABASE_URL);
    const name = url.pathname.slice(1);
    url.pathname = '/';
    const c = await mysql.createConnection({ uri: url.href, ...databaseSsl });
    await c.query(`DROP DATABASE IF EXISTS \`${name}\``);
    await c.end();
  }
  await migrate();
  console.log((await ensureSeed()) ? 'Demo data is in.' : 'The database already has data. Run npm run db:reset to start over.');
  await pool.end();
}
