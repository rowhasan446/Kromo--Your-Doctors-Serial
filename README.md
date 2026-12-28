# Kromo

Appointments, live queues, lab reports and billing for a diagnostic centre with several branches.

Patients book a time and follow their serial from anywhere. When a doctor leaves early, everyone affected is texted and moved in one step. Lab reports can't be released by the person who ran the test. Every change records who made it and why.

**Live demo: [kromo-mu.vercel.app](https://kromo-mu.vercel.app)**. API documentation: [kromo-api.onrender.com/api/docs](https://kromo-api.onrender.com/api/docs). The API is on a free plan that sleeps when nobody visits, so the first page can take up to a minute.

All people, results and payments in this project are fictional.

- [What it solves and why it works this way](docs/DECISIONS.md)
- [Database diagram](docs/ERD.md)
- API documentation: `/api/docs` on the running API, or `/api/openapi.json` for Postman

## Run it

You need Node 22 and MySQL 8. With Docker, `docker compose up -d` starts MySQL on port 3317, which is what the example settings expect.

```bash
npm install
cp apps/api/.env.example apps/api/.env
npm run dev
```

Open http://localhost:3100. The API runs on port 4000. On first start it creates the tables and fills them with demo data, which takes a few seconds.

To use your own MySQL, set `DATABASE_URL` in `apps/api/.env` and create an empty database with that name. To start the demo over, run `npm run db:reset`. This deletes everything in that database.

## Try it

The sign-in page has a button for each job. To sign in by hand, use these with the password `kromo-demo-2026`:

| Role | Sign in with | Sees |
|---|---|---|
| Patient | phone `01700555018`, code shown on screen | Booking, live serial, reports |
| Receptionist | `desk@kromo.test` | Front desk board, payments, walk-ins |
| Lab technician | `lab@kromo.test` | Lab bench |
| Pathologist | `pathology@kromo.test` | Lab bench, with release and correction |
| Doctor | `kabir@kromo.test` | Own queue, notes, reports of own patients |
| Manager | `manager@kromo.test` | All branches, approvals, change log |

Three things worth trying:

1. **Live queue.** Open *My serial* as the patient and the desk in a private window. Press *Call next* for Dr. Farhana Kabir and watch the patient's page.
2. **Doctor leaves early.** At the desk, press *Change* beside a doctor, pick a time, then move everyone affected at once.
3. **Same time, two people.** Open the booking page in two windows and pick the same time in both.

## Tests

```bash
npm test
```

The tests need MySQL. They create their own databases and remove them afterwards, and never touch the app's data. Set `TEST_DATABASE_URL` if yours isn't at `mysql://root@127.0.0.1:3317/`.

They cover what would hurt most if it broke: many people booking one slot, calling patients from two screens, moves that fail halfway, payments sent twice, refunds, report release rules, and who may read what.

## Structure

```
apps/api            Express API in TypeScript
  migrations        SQL schema
  src/modules       One file per area: booking, queue, billing, lab, room, manage
  src/lib           Shared: sign-in, audit log, live updates, texts, validation
  src/jobs.ts       Freeing holds, sending texts, planning sittings
  test              Tests against a real database
apps/web            Next.js app
  app               One folder per screen
  components        Pieces used by several screens
  lib               API client, live data, formatting
design              The first clickable mockup the screens were built from
```

## Deploy

The live demo runs on TiDB Cloud Starter (database, Singapore), Render (API, Singapore) and Vercel (web).

1. **Database.** Create a MySQL 8 or TiDB database at any host. Copy its URL, and its CA certificate if the host uses its own.
2. **API on Render.** New → Blueprint → this repository. Fill in `DATABASE_URL` and `DEMO_PASSWORD`, and add `DATABASE_CA` by hand if you have one. Keep the API and the database in the same region.
3. **Web on Vercel.** Import this repository, set the root directory to `apps/web`, and set `API_URL` to the Render address.

| Setting | Where | Meaning |
|---|---|---|
| `DATABASE_URL` | API | MySQL connection |
| `DATABASE_SSL`, `DATABASE_CA` | API | Encrypted, verified database connection |
| `DEMO_MODE` | API | Shows sign-in codes and keeps the clinic busy. Off for real use |
| `DEMO_PASSWORD` | API | Password of the demo staff accounts |
| `API_URL` | Web | Where the API runs. Needed when building |

## Licence

Copyright © 2026 Rownak Hasan. All rights reserved. You are welcome to read this code and run it to review the project. Using it in another product, or publishing it as your own, needs written permission. See [LICENSE](LICENSE).

The font is [Anek](https://github.com/EkType/Anek) by Ek Type, under the SIL Open Font License.
