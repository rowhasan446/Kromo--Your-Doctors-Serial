import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import swagger from 'swagger-ui-express';
import { ZodError } from 'zod';
import { AppError } from './lib/errors.js';
import { limit } from './lib/limit.js';
import { api, openApi } from './lib/route.js';
import './modules/accounts.js';
import './modules/booking.js';
import './modules/patients.js';
import './modules/queue.js';
import './modules/billing.js';
import './modules/lab.js';
import './modules/room.js';
import './modules/manage.js';

const onError: ErrorRequestHandler = (e, req, res, next) => {
  if (res.headersSent) return next(e);
  if (e instanceof ZodError) {
    const first = e.issues[0];
    res.status(422).json({ error: { code: 'invalid', message: first?.message ?? 'Check what you entered.', details: e.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) } });
  } else if (e instanceof AppError) {
    res.status(e.status).json({ error: { code: e.code, message: e.message, ...(e.details === undefined ? {} : { details: e.details }) } });
  } else if (e?.type === 'entity.parse.failed' || e?.type === 'entity.too.large') {
    res.status(400).json({ error: { code: 'bad_request', message: "We couldn't read that request." } });
  } else {
    // The log gets the cause, the caller gets a reference to quote. Neither gets patient data.
    const ref = randomUUID().slice(0, 8);
    console.error(JSON.stringify({ level: 'error', ref, method: req.method, route: req.route?.path, message: String(e?.message ?? e), stack: e?.stack }));
    res.status(500).json({ error: { code: 'server', message: `Something went wrong on our side and nothing was saved. Try again, or quote ${ref} to the desk.` } });
  }
};

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: { directives: { 'script-src': ["'self'", "'unsafe-inline'"] } } }));
  app.use(express.json({ limit: '50kb' }), cookieParser());

  // A browser can't add this header across sites without permission we never give, so a forged form post is refused.
  app.use('/api', (req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-kromo') !== '1') throw new AppError(403, 'missing_header', 'Requests that change data must send the header x-kromo: 1.');
    next();
  });
  app.use('/api', (_req, res, next) => { res.set('cache-control', 'no-store'); next(); });
  app.use('/api/auth', limit(120, 60));
  app.use('/api/holds', limit(120, 60));
  app.get('/api/openapi.json', (_req, res) => void res.json(openApi()));
  app.use('/api/docs', swagger.serve, swagger.setup(openApi(), { customSiteTitle: 'Kromo API', swaggerOptions: { requestInterceptor: (r: { headers: Record<string, string> }) => { r.headers['x-kromo'] = '1'; return r; } } }));
  app.use('/api', api);
  app.use('/api', () => { throw new AppError(404, 'not_found', 'There is nothing at this address.'); });
  app.use(onError);
  return app;
}
