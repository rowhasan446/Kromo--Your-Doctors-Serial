import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { currentUser, type Role, type User } from './auth.js';
import { AppError, forbidden } from './errors.js';

type Schema = z.ZodObject;
type Out<S> = S extends z.ZodType ? z.output<S> : Record<string, never>;
interface Definition<A, P, Q, B> {
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: string;
  tag: string;
  summary: string;
  /** Who may call it. There is no default, so a new route can't be left open by accident. */
  access: A;
  params?: P;
  query?: Q;
  body?: B;
  handler: (c: { user: A extends 'anyone' ? User | null : User; params: Out<P>; query: Out<Q>; body: Out<B>; req: Request; res: Response }) => Promise<unknown>;
}

export const api = Router();
const documented: Definition<unknown, Schema, Schema, Schema>[] = [];

export const id = z.coerce.number().int().positive();
export const idParam = z.object({ id });

/** One definition gives the route its access check, its validation and its documentation. */
export function route<A extends 'anyone' | readonly Role[], P extends Schema | undefined = undefined, Q extends Schema | undefined = undefined, B extends Schema | undefined = undefined>(d: Definition<A, P, Q, B>) {
  documented.push(d as never);
  api[d.method](d.path, async (req, res) => {
    const user = await currentUser(req);
    if (d.access !== 'anyone') {
      if (!user) throw new AppError(401, 'signed_out', 'Please sign in to continue.');
      if (!(d.access as readonly Role[]).includes(user.role)) throw forbidden();
    }
    const result = await d.handler({
      user: user as never, req, res,
      params: (d.params ? d.params.parse(req.params) : {}) as never,
      query: (d.query ? d.query.parse(req.query) : {}) as never,
      body: (d.body ? d.body.parse(req.body ?? {}) : {}) as never,
    });
    if (!res.headersSent) res.json(result ?? { ok: true });
  });
}

const schemaOf = (s: Schema) => {
  const { $schema: _, ...json } = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  return json as { properties?: Record<string, unknown>; required?: string[] };
};

export function openApi() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const d of documented) {
    const inputs = [['path', d.params], ['query', d.query]] as const;
    const path = d.path.replace(/:(\w+)/g, '{$1}');
    (paths[path] ??= {})[d.method] = {
      tags: [d.tag], summary: d.summary,
      description: d.access === 'anyone' ? 'Open to anyone.' : `Allowed for: ${(d.access as string[]).join(', ')}.`,
      parameters: inputs.flatMap(([where, s]) => {
        if (!s) return [];
        const j = schemaOf(s);
        return Object.entries(j.properties ?? {}).map(([name, schema]) => ({ name, in: where, required: where === 'path' || !!j.required?.includes(name), schema }));
      }),
      ...(d.body ? { requestBody: { required: true, content: { 'application/json': { schema: schemaOf(d.body) } } } } : {}),
      ...(d.access === 'anyone' ? {} : { security: [{ session: [] }] }),
      responses: {
        200: { description: 'Done' },
        ...(d.access === 'anyone' ? {} : { 401: { description: 'Not signed in' }, 403: { description: 'Not allowed for this account' } }),
        ...(d.method === 'get' ? {} : { 409: { description: 'Someone else changed this first' } }),
        422: { description: 'The request was not valid' },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Kromo API', version: '1.0.0', description: 'Every error has the shape { error: { code, message, details? } }. Requests that change data must send the header x-kromo: 1.' },
    servers: [{ url: '/api' }],
    components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'kromo_session' } } },
    paths,
  };
}
