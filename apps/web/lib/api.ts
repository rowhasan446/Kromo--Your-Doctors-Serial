'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) { super(message); }
}

export async function call<T = unknown>(path: string, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET', body?: object, keepalive = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, keepalive, headers: { 'x-kromo': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch {
    throw new ApiError(0, 'offline', "We can't reach Kromo. Check your connection and try again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new ApiError(res.status, data?.error?.code ?? 'server', data?.error?.message ?? 'Kromo is not answering right now. Please try again in a minute.', data?.error?.details);
  return data as T;
}
export const post = <T = unknown>(path: string, body?: object) => call<T>(path, 'POST', body);
export const say = (e: unknown) => (e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');

/* One live connection is shared by the whole page. It says what changed; each view then asks again for its own data. */
interface Event { topic: 'sitting' | 'lab' | 'billing' | 'report'; id?: number }
type Listener = (e: Event | 'reconnected') => void;
const listeners = new Set<Listener>();
const watchers = new Set<(live: boolean) => void>();
let source: EventSource | null = null, live = true, dropped = false;

function connect() {
  if (source) return;
  source = new EventSource('/api/events');
  source.onopen = () => { setLive(true); if (dropped) listeners.forEach((l) => l('reconnected')); dropped = false; };
  source.onmessage = (m) => { const e = JSON.parse(m.data) as Event; listeners.forEach((l) => l(e)); };
  source.onerror = () => {
    dropped = true;
    // The server renews connections now and then, so only mention it if we stay disconnected.
    setTimeout(() => { if (dropped) setLive(false); }, 5000);
    if (source?.readyState === EventSource.CLOSED) { source = null; setTimeout(() => listeners.size && connect(), 4000); }
  };
}
const setLive = (v: boolean) => { if (v !== live) { live = v; watchers.forEach((w) => w(v)); } };
/** After signing in or out, listen again as the new person. */
export const reconnect = () => { source?.close(); source = null; if (listeners.size) connect(); };

export function useLive() {
  const [v, set] = useState(true);
  useEffect(() => { set(live); watchers.add(set); return () => void watchers.delete(set); }, []);
  return v;
}

/** Loads `path`, and loads it again whenever a relevant change is announced, the connection returns or the tab is reopened. */
export function useData<T>(path: string | null, hears: Event['topic'][] = [], everySeconds = 60) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: ApiError }>({ path });
  const turn = useRef(0);
  const topics = hears.join();
  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++turn.current;
    try {
      const data = await call<T>(path);
      if (mine === turn.current) setState({ path, data }); // a slower, older answer never replaces a newer one
    } catch (e) {
      if (mine === turn.current) setState((s) => ({ ...(s.path === path ? s : { path }), error: e as ApiError }));
    }
  }, [path]);
  useEffect(() => {
    if (!path) return;
    void reload();
    if (!topics) return;
    let soon: ReturnType<typeof setTimeout> | undefined;
    const listen: Listener = (e) => { if (e === 'reconnected' || topics.split(',').includes(e.topic)) { clearTimeout(soon); soon = setTimeout(reload, 80); } };
    const back = () => { if (document.visibilityState === 'visible') void reload(); };
    listeners.add(listen);
    connect();
    document.addEventListener('visibilitychange', back);
    // Estimates change with the clock, and this also covers a network that blocks live connections.
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, everySeconds * 1000);
    return () => { listeners.delete(listen); document.removeEventListener('visibilitychange', back); clearInterval(timer); clearTimeout(soon); };
  }, [path, topics, reload, everySeconds]);
  const fresh = state.path === path;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, reload };
}

/** Runs an action once at a time and shows its failure where the person is looking. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = async (work: () => Promise<unknown>) => {
    if (running.current) return false;
    running.current = true; setBusy(true); setError(null);
    try { await work(); return true; } catch (e) { setError(say(e)); return false; } finally { running.current = false; setBusy(false); }
  };
  return { busy, error, run, clear: () => setError(null) };
}
