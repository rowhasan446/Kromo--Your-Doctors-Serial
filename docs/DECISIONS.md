# Kromo: what it solves and why it works this way

Kromo (from the Bangla ক্রম, "sequence") is a web app for a diagnostic centre with several branches. Patients book, follow their serial and read reports. The front desk, the lab, doctors and management work on the same live information.

## The business problem

The brief lists many symptoms. Most of them come from one cause: **nobody can see the current state without asking somebody else.**

- Patients travel, wait and queue at the desk because they can't see the queue.
- The desk phones patients one by one because a doctor's change isn't connected to the people it affects.
- Finished reports sit undelivered because releasing one tells nobody.
- Management can't tell who changed a record, because the change left no trace.

The second cause is that **the system allows things that should be impossible**: two patients in one slot, two people overwriting one record, one person both testing and approving.

## What I prioritised

| Priority | Problem | Why it comes here |
|---|---|---|
| 1 | Double booking, unknown waiting time, missed turns | Affects every patient, every day |
| 2 | Doctor changes that don't reach patients | Creates wasted journeys and the desk's worst hours |
| 3 | Reports: tracking, approval, delivery, history | Direct effect on care, and a privacy risk |
| 4 | Money: part payments, discounts, refunds | Errors here are losses and disputes |
| 5 | Accountability, one record per patient, branch overview | Makes the other four trustworthy |

Left out on purpose: insurance, pharmacy, payroll, stock, online payment and video visits. None of them fixes a cause above.

## How each problem is addressed

**Double booking.** Picking a time holds it for five minutes. The final guard isn't application code but a unique key in the database on sitting, serial and whether the appointment is live. If two people pick the same time in the same millisecond, one gets it and the other is told at once.

**Waiting.** Each patient sees their serial, who is inside, how many people are ahead and an estimated time. The estimate uses the doctor's real pace that day once three visits are done. A patient can say they are stepping out. They keep their place, others go ahead, and they are texted when two people are left.

**Doctor changes.** When a doctor leaves early or cancels, everyone affected is texted in the same step. The desk sees sittings that can take *all* of them and moves everyone at once. If one move fails, none happens.

**Reports.** A sample moves through collect, test, review and release. Only a pathologist can release, and never a test they ran. Releasing texts the patient. A correction creates a new revision and keeps the old one. Patients keep every report and can share one by a link that stops after 24 hours.

**Money.** Payments are only ever added, never edited. Every payment carries a key, so pressing twice or retrying after a lost connection charges once. The desk asks for discounts and refunds, and a manager decides.

**Accountability.** Who, what, before, after and why are saved in the same transaction as the change. Opening a patient's report as staff is recorded too.

**One patient, many branches.** Patients belong to the business, not a branch. The desk searches first, and the same phone and name can't be registered twice. A family can share one phone.

## Technical decisions

| Decision | Why | Cost |
|---|---|---|
| MySQL constraints for the rules that must never break | They still hold if the code has a bug, or if several servers run | Rules live in two places: SQL and code. TiDB, which hosts the demo, enforces the unique and foreign keys but ignores `CHECK` rules by default |
| Row locks for the queue and money, version numbers for forms | The queue is short and contested. Forms stay open for minutes, so locking them would block others | A person who saves second must look again |
| Plain SQL instead of an ORM | Locks, generated columns and isolation level are the heart of this app and need to be visible | More typing, and types are declared by hand |
| Server-sent events for live updates | Updates go one way. It is plain HTTP and browsers reconnect by themselves | Not suited to two-way features such as chat |
| Events say only *what* changed | The browser asks again through the normal API, so access rules live in one place | One extra request per change |
| Outbox table for texts | A text is never sent for a change that failed, and never lost if the provider is down | Up to 15 seconds of delay |
| Next.js passes `/api` on to a separate Node API | The session cookie stays first-party and no cross-site access is opened | One extra network hop |
| Sessions in the database, not JWT | Signing out or disabling an account works at once | One lookup per request |

## When things go wrong

| Situation | What happens |
|---|---|
| Two patients take the same time | One gets it, the other is asked to pick again |
| Doctor and desk press Next together | One patient is called, not two |
| Two people edit the same record | The second is told and shown the newer version |
| A payment request is sent twice | It is recorded once |
| The database chooses a deadlock victim | The whole action is tried again, up to four times |
| Text provider is down | The text waits and is retried with growing gaps, then marked failed |
| Connection drops | A notice says the page may be old. It reconnects and reloads by itself |
| The server restarts | Nothing is lost, because queue, holds and texts are all in the database |

## Privacy and security

- Every rule is checked on the server. Hiding a button is never the protection.
- Staff see their own branch. Doctors read reports only of their own patients. Patients see only people registered to their phone.
- Everyone else in a queue is only a number to patients. The reason a doctor gives is shown to staff only.
- Passwords use bcrypt. Session tokens, sign-in codes and share links are stored only as hashes.
- Accounts lock after repeated wrong passwords, and sign-in codes expire and allow few tries.
- Errors shown to users carry a reference number, never internals.

## Assumptions

- A doctor works one patient at a time in slots of equal length, 10 minutes by default.
- Serial numbers are tied to a time and don't change when others cancel.
- Payment happens at the desk. A report is released even when money is owed, because withholding results can harm a patient.
- The business runs in one time zone, Bangladesh, and one currency, in whole taka.
- Discounts and refunds always need a manager.

## Known limitations

- **One API server.** Live events and request limits are kept in memory. More servers would need Redis between them. The data itself is already safe with several.
- **The hosted demo has one safety net fewer.** It runs on TiDB, a MySQL-compatible database with a free plan. By default TiDB ignores `CHECK` constraints, such as the one that makes an invoice add up. The API validates the same amounts under a row lock, and MySQL 8 enforces both.
- **Texts are simulated.** They are written to the outbox and marked sent. A real provider needs one function replaced.
- **The demo shows sign-in codes on screen.** That is only for reviewers and is off unless `DEMO_MODE` is set.
- Staff accounts and doctors' weekly patterns are created by the seed. There is no screen for them yet.
- Patients and staff see English only. The font already covers Bangla.
- The API has automated tests. The screens were checked by hand on desktop and phone sizes.

## What I would do next

1. Bangla, since many patients would prefer it.
2. A screen in the waiting room showing serials only.
3. Staff and schedule management for managers.
4. Two-step sign-in for managers and pathologists.
5. Automated browser tests of the main journeys.
6. Exports for the finance team's accounting software.
