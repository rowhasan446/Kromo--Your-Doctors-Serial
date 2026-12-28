import { createApp } from './app.js';
import { config } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { ensureSeed } from './db/seed.js';
import { startJobs } from './jobs.js';
import { closeAll } from './lib/live.js';

await migrate();
if (config.DEMO_MODE) await ensureSeed();
const stopJobs = startJobs();
const server = createApp().listen(config.PORT, () => console.log(`Kromo API on http://localhost:${config.PORT}/api, docs at /api/docs`));

// Let requests in progress finish before closing, so a deploy never cuts a booking in half.
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => {
  stopJobs();
  closeAll();
  server.close(() => void pool.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
});
