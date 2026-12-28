'use client';
import { useEffect, useRef, useState } from 'react';
import { useSettled } from '@/components/people';
import { Failed, Page, Problem, useToast } from '@/components/shell';
import { call, post, useAction, useData } from '@/lib/api';
import { addDays, clock, day as sayDay, isoDay, noon, plural, shortDay, taka } from '@/lib/format';

interface Branch { id: number; name: string; seen: number; missed: number; collected: number; refunded: number; billed: number; owed: number; released: number; onTime: number; wait: number | null; byHour: { hour: number; minutes: number }[] }
interface Summary { date: string; branches: Branch[]; doctors: { name: string; specialty: string; branch: string; cancelled: number; leftEarly: number; booked: number; slots: number }[] }

export default function ManagePage() { return <Page sheet="owner" allow={['manager']} place="All branches"><Manage /></Page>; }

function finding(b: Branch[]) {
  const w = b.filter((x) => x.wait !== null).sort((x, y) => y.wait! - x.wait!);
  if (w.length < 2) return w[0] ? `${w[0].name} patients wait ${Math.round(w[0].wait!)} minutes` : 'Nobody has been seen yet';
  const most = w[0]!, least = w.at(-1)!, times = most.wait! / Math.max(1, least.wait!);
  if (times >= 1.8) return `${most.name} patients wait ${times < 2.4 ? 'twice' : `${Math.round(times)} times`} as long as ${least.name}'s`;
  return times >= 1.2 ? `${most.name} patients wait the longest, ${Math.round(most.wait!)} minutes` : `Waits are even, about ${Math.round(most.wait!)} minutes`;
}

function Manage() {
  const today = isoDay();
  const [date, setDate] = useState(today);
  const { data, error, reload } = useData<Summary>(`/manage/summary?date=${date}`, ['sitting', 'lab', 'billing']);
  const last = useRef<Summary>(undefined);
  if (data) last.current = data;
  const d = data ?? last.current; // keep the old day on screen while the next one loads
  if (!d) return error ? <Failed error={error.message} retry={reload} /> : <p className="how">Adding up the day…</p>;
  const sum = (k: 'seen' | 'collected' | 'owed' | 'released' | 'onTime' | 'missed') => d.branches.reduce((n, b) => n + b[k], 0);
  // One line per doctor, however many times they sat that day.
  const doctors = [...new Set(d.doctors.map((s) => s.name))].map((name) => {
    const own = d.doctors.filter((s) => s.name === name), sat = own.filter((s) => !s.cancelled);
    return { name, cancelled: own.length - sat.length, leftEarly: sat.some((s) => s.leftEarly), sat: sat.length, booked: sat.reduce((n, s) => n + s.booked, 0), slots: sat.reduce((n, s) => n + s.slots, 0) };
  });
  const most = Math.max(1, ...d.branches.map((b) => b.collected + b.owed));
  return <>
    <div className="ownhead">
      <div className="datebar"><button aria-label="Day before" onClick={() => setDate(addDays(date, -1))}>←</button><label>{date === today ? 'Today, ' : ''}{sayDay(noon(date))}<input id="date" type="date" aria-label="Pick a day" max={today} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></label><button aria-label="Day after" disabled={date >= today} onClick={() => setDate(addDays(date, 1))}>→</button></div>
      <h1>{finding(d.branches)}</h1>
      <dl className="figs"><div><dt>Patients seen</dt><dd>{sum('seen')}</dd></div><div><dt>Collected</dt><dd>{taka(sum('collected'))}</dd></div><div><dt>Still owed</dt><dd>{taka(sum('owed'))}</dd></div><div><dt>Reports on time</dt><dd>{sum('released') ? `${Math.round((sum('onTime') / sum('released')) * 100)}%` : 'None yet'}</dd></div></dl>
    </div>
    <Decisions />
    <Waits branches={d.branches} />
    <div className="two">
      <section className="money"><h2>Money by branch</h2>{d.branches.map((b) => <div className="m" key={b.id}><p><b>{b.name}</b><span>{plural(b.seen, 'patient')}{b.missed ? `, ${b.missed} missed` : ''}</span></p>
        <div className="bar2" style={{ width: `${Math.max(1, ((b.collected + b.owed) / most) * 100)}%` }}><i style={{ flex: b.collected || 0.001 }} /><i style={{ flex: b.owed || 0.001 }} /></div><p><span>{taka(b.collected)} collected</span><span className="pinkish">{taka(b.owed)} owed</span></p></div>)}</section>
      <section className="money"><h2>How full each doctor was</h2>{doctors.length ? doctors.map((s) => <div className="m slim" key={s.name}><p><b>{s.name}</b><span>{s.sat ? `${s.booked} of ${plural(s.slots, 'time')}${s.leftEarly ? ', left early' : ''}${s.cancelled ? `, ${plural(s.cancelled, 'sitting')} cancelled` : ''}` : 'Cancelled'}</span></p><div className="bar2 thin"><i style={{ flex: s.booked || 0.001 }} /><u style={{ flex: Math.max(0, s.slots - s.booked) || 0.001 }} /></div></div>) : <p className="how">Nobody sat on this day.</p>}</section>
    </div>
    <Log />
  </>;
}

const colours: Record<number, string> = { 1: '#ffffff', 2: '#ffb3bc', 3: '#8d96e6' };

function Waits({ branches }: { branches: Branch[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => { const o = new ResizeObserver(([e]) => setW(e!.contentRect.width)); o.observe(box.current!); return () => o.disconnect(); }, []);
  const hours = branches.flatMap((b) => b.byHour.map((h) => h.hour));
  if (!hours.length) return <figure ref={box as never}><figcaption>Waiting times show up once patients have been seen.</figcaption></figure>;
  const first = Math.min(...hours), last = Math.max(...hours, first + 1);
  const H = 320, L = 30, R = w < 600 ? 88 : 116, top = Math.max(20, ...branches.flatMap((b) => b.byHour.map((h) => h.minutes))) * 1.12;
  const x = (h: number) => L + ((h - first) / (last - first)) * (w - L - R), y = (m: number) => H - 34 - (m / top) * (H - 60);
  const step = top > 60 ? 30 : top > 30 ? 20 : 10;
  const name = (h: number) => (h === 12 ? 'Noon' : h === 0 ? 'Midnight' : h > 12 ? `${h - 12} pm` : `${h} am`);
  const every = Math.ceil((last - first) / (w < 600 ? 4 : 8));
  // Branch names sit beside the end of their line, nudged apart when lines end close together.
  const ends = branches.filter((b) => b.byHour.length).map((b) => ({ b, y: y(b.byHour.at(-1)!.minutes) })).sort((p, q) => p.y - q.y);
  ends.forEach((e, i) => { if (i && e.y - ends[i - 1]!.y < 20) e.y = ends[i - 1]!.y + 20; });
  const near = (px: number) => Math.min(last, Math.max(first, Math.round(first + ((px - L) / (w - L - R)) * (last - first))));
  return (
    <figure><figcaption>{at === null ? 'Typical wait after arriving, in minutes, by hour of arrival' : `${name(at)}: ${branches.map((b) => { const m = b.byHour.find((h) => h.hour === at); return `${b.name} ${m ? `${m.minutes} min` : 'nobody'}`; }).join(', ')}`}</figcaption>
      <div ref={box}>{w > 0 && <svg id="wait" height={H} role="img" aria-label={ends.map(({ b }) => `${b.name}: ${b.byHour.map((h) => `${name(h.hour)} ${h.minutes} minutes`).join(', ')}`).join('. ')} onPointerMove={(e) => setAt(near(e.clientX - e.currentTarget.getBoundingClientRect().left))} onPointerLeave={() => setAt(null)}>
        {Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step).map((m) => <g key={m}><line x1={L} x2={w - R} y1={y(m)} y2={y(m)} /><text x={0} y={y(m) + 5}>{m}</text></g>)}
        {Array.from({ length: last - first + 1 }, (_, i) => first + i).filter((h) => (h - first) % every === 0).map((h) => <text key={h} x={x(h)} y={H - 8} textAnchor="middle">{name(h)}</text>)}
        {at !== null && <line className="cursor" x1={x(at)} x2={x(at)} y1={14} y2={H - 34} />}
        {branches.map((b) => b.byHour.length > 0 && <g key={b.id} stroke={colours[b.id] ?? '#fff'}><path pathLength={1} strokeWidth={b.wait === Math.max(...branches.map((z) => z.wait ?? 0)) ? 5 : 3} d={`M${b.byHour.map((h) => `${x(h.hour)} ${y(h.minutes)}`).join('L')}`} />{b.byHour.filter((h) => h.hour === at || b.byHour.length === 1).map((h) => <circle key={h.hour} cx={x(h.hour)} cy={y(h.minutes)} r={5} fill={colours[b.id]} />)}</g>)}
        {ends.map((e) => <text key={e.b.id} className="nm" x={w - R + 12} y={e.y + 5} style={{ fill: colours[e.b.id] }}>{e.b.name}</text>)}
      </svg>}</div>
    </figure>
  );
}

interface Approval { id: number; kind: 'discount' | 'refund'; amount: number; reason: string; createdAt: string; askedBy: string; patient: string; branch: string; total: number; paid: number }
function Decisions() {
  const { data, reload } = useData<Approval[]>('/approvals', ['billing']);
  const { busy, error, run } = useAction();
  const toast = useToast();
  if (!data?.length) return null;
  const decide = (a: Approval, approve: boolean) => run(async () => { try { await post(`/approvals/${a.id}/decide`, { approve }); toast(approve ? `Approved ${taka(a.amount)}.` : 'Refused. The desk can see it.'); } finally { await reload(); } });
  return <section className="decide"><h2>{plural(data.length, 'request')} waiting for you</h2><Problem text={error} /><ul>{data.map((a) => <li key={a.id}><div><b>{a.kind === 'refund' ? 'Refund' : 'Discount'} of {taka(a.amount)}</b> for {a.patient}, {a.branch}<p>{a.reason}. Asked by {a.askedBy}. The bill is {taka(a.total)}, {taka(a.paid)} paid.</p></div><div className="row"><button className="btn" disabled={busy} onClick={() => decide(a, true)}>Approve</button><button className="btn ghost" disabled={busy} onClick={() => decide(a, false)}>Refuse</button></div></li>)}</ul></section>;
}

interface Entry { id: number; at: string; actor: string; role: string; action: string; entity: string; entityId: number | null; before: string | null; after: string | null; reason: string | null; branch: string | null }
const names: Record<string, string> = { birthYear: 'year of birth', at: 'time', until: 'sits until' };
const things: Record<string, string> = { sample: 'report', visit: 'appointment', sitting: 'sitting' };
const plain = (v: unknown) => (v === null || v === undefined || v === '' ? 'nothing' : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? `${shortDay(v)}, ${clock(v)}` : String(v).replace('_', ' '));

function Log() {
  const [q, setQ] = useState('');
  const [only, setOnly] = useState(true);
  const settled = useSettled(q.trim());
  const path = `/manage/log?changes=${only}${settled ? `&q=${encodeURIComponent(settled)}` : ''}`;
  const { data, error } = useData<Entry[]>(path, ['sitting', 'billing', 'lab']);
  const [older, setOlder] = useState<{ path: string; rows: Entry[]; end: boolean }>({ path: '', rows: [], end: false });
  const { busy, run } = useAction();
  const more = older.path === path ? older : { rows: [], end: false };
  const list = [...(data ?? []), ...more.rows.filter((r) => !data?.some((x) => x.id === r.id))];
  const load = () => run(async () => { const rows = await call<Entry[]>(`${path}&before=${list.at(-1)!.id}`); setOlder({ path, rows: [...more.rows, ...rows], end: rows.length < 40 }); });
  return <section className="changes"><div className="loghead"><h2>Who changed what</h2><div className="seg" role="group" aria-label="Which entries"><button aria-pressed={only} onClick={() => setOnly(true)}>Changes with a reason</button><button aria-pressed={!only} onClick={() => setOnly(false)}>Everything</button></div>
      <label className="find small"><span>Find</span><input id="find-log" type="search" placeholder="Person or action" value={q} onChange={(e) => setQ(e.target.value)} /></label></div>
    <Problem text={error?.message ?? null} />
    <ul className="log">{list.map((l) => {
      const before = l.before ? JSON.parse(l.before) as Record<string, unknown> : {}, after = l.after ? JSON.parse(l.after) as Record<string, unknown> : {};
      return <li key={l.id}><div><b>{l.actor}</b> {l.action}{l.entityId ? ` (${things[l.entity] ?? l.entity} ${l.entityId})` : ''}{Object.keys(after).filter((k) => before[k] !== after[k]).map((k) => <span className="diff" key={k}>{names[k] ?? k}: {k in before && <><s>{plain(before[k])}</s> to </>}{plain(after[k])}</span>)}</div><p>{l.reason && `${l.reason}. `}{l.branch && `${l.branch}, `}{shortDay(l.at)}, {clock(l.at)}</p></li>;
    })}</ul>
    {data && !list.length && <p className="how">Nothing matches.</p>}
    {data && data.length === 40 && !more.end && <button className="btn ghost" disabled={busy} onClick={load}>Show older entries</button>}
  </section>;
}
