'use client';
import { Opening } from '@/components/logo';
import { useCallback, useState } from 'react';
import { ChangeSitting, MoveBar } from '@/components/change-sitting';
import { OrderTests, PersonForm, PickPatient } from '@/components/people';
import { Failed, Page, Problem, Side, useMe, useToast } from '@/components/shell';
import { post, useAction, useData } from '@/lib/api';
import { clock, day, plural, shift, shortDay, taka } from '@/lib/format';
import type { Bill, Board, BoardAppointment, BoardSitting, Person, Status } from '@/lib/types';

const says: Record<Status, string> = { done: 'Seen', with_doctor: 'With the doctor', waiting: 'Waiting', stepped_out: 'Stepped out', booked: 'Not arrived', no_show: "Didn't come" };
const key = [['seen', 'Seen'], ['with', 'With doctor'], ['here', 'Waiting'], ['out', 'Stepped out'], ['due', 'Not arrived'], ['risk', 'Needs a new time']] as const;
type Panel = { kind: 'patient'; id: number } | { kind: 'add' } | { kind: 'change'; sitting: number };
type BillRow = Bill & { what: string; pending: number; at: string; appointmentId: number | null };
type When = 'Earlier' | 'Now' | 'Later today';

export default function DeskPage() {
  const { me } = useMe();
  const [q, setQ] = useState('');
  const [panel, put] = useState<Panel | null>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const setPanel = (p: Panel | null) => { put(p); setOpen(!!p); };
  return (
    <Page sheet="desk" allow={['receptionist']} place={`Front desk, ${me?.user?.branch ?? ''}`} tools={<>
      <label className="find small"><span>Find</span><input id="find-patient" type="search" placeholder="Name, phone or serial" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      <button className="btn sm" onClick={() => setPanel({ kind: 'add' })}>Add walk-in</button></>}>
      <Desk q={q.trim().toLowerCase()} panel={panel} setPanel={setPanel} open={open} close={close} />
    </Page>
  );
}

function Desk({ q, panel, setPanel, open, close }: { q: string; panel: Panel | null; setPanel: (p: Panel | null) => void; open: boolean; close: () => void }) {
  const { data, error, reload } = useData<Board>('/desk/board', ['sitting', 'billing'], 30);
  const [when, setWhen] = useState<When>('Now');
  if (!data) return error ? <Failed error={error.message} retry={reload} /> : <Opening>Opening the desk</Opening>;
  const now = new Date(data.now);
  const groupOf = (s: BoardSitting): When => (shift(s.endsAt, 20) < now ? 'Earlier' : +new Date(s.startsAt) > +now + 45 * 60_000 ? 'Later today' : 'Now');
  const groups = (['Earlier', 'Now', 'Later today'] as const).filter((g) => data.sittings.some((s) => groupOf(s) === g));
  const shown = groups.includes(when) ? when : (groups.find((g) => g !== 'Earlier') ?? groups[0]);
  const lanes = data.sittings.filter((s) => groupOf(s) === shown);
  const everyone = data.sittings.flatMap((s) => s.appointments.map((a) => ({ a, s })));
  const picked = panel?.kind === 'patient' ? everyone.find((x) => x.a.id === panel.id) : undefined;
  const changing = panel?.kind === 'change' ? data.sittings.find((s) => s.id === panel.sitting) : undefined;
  const stuck = data.sittings.map((s) => ({ s, n: s.appointments.filter((a) => a.needsNewTime).length })).filter((x) => x.n);
  return (
    <div className="deskgrid">
      <div className="board">
        <div className="deskhead"><h1>{day(now).replace(',', '')}, {clock(now)}</h1>
          <p className="legend">{key.map(([c, name]) => <span key={c}><span className={`c ${c}`} />{name}</span>)}</p></div>
        <p className="how">Each box is one patient, shown by serial number. Select a box to check them in or take payment.</p>
        {stuck.map(({ s, n }) => <MoveBar key={s.id} s={s} count={n} />)}
        {groups.length > 1 && <div className="seg" role="group" aria-label="Which sittings">{groups.map((g) => <button key={g} aria-pressed={g === shown} onClick={() => setWhen(g)}>{g}</button>)}</div>}
        {lanes.length ? <Lanes lanes={lanes} now={now} q={q} picked={picked?.a.id} pick={(id) => setPanel({ kind: 'patient', id })} change={(sitting) => setPanel({ kind: 'change', sitting })} /> : <p className="how">No doctor is sitting here today.</p>}
      </div>
      <Side open={open} close={close}>
        {panel?.kind === 'add' ? <WalkIn sittings={data.sittings.filter((s) => !s.cancelled && new Date(s.leavesAt ?? s.endsAt) > now)} done={(id) => setPanel(id ? { kind: 'patient', id } : null)} reload={reload} />
          : changing ? <div key={`c${changing.id}`}><h2>Change {changing.doctor}'s sitting</h2><p>{clock(changing.startsAt)} to {clock(changing.endsAt)}, room {changing.room}</p><ChangeSitting s={changing} done={() => setPanel(null)} /></div>
          : picked ? <Slip key={picked.a.id} a={picked.a} s={picked.s} reload={reload} />
          : <div><h2>No one selected</h2><p>Pick a box on the board, or search by name, phone or serial.</p></div>}
      </Side>
    </div>
  );
}

function Lanes({ lanes, now, q, picked, pick, change }: { lanes: BoardSitting[]; now: Date; q: string; picked: number | undefined; pick: (id: number) => void; change: (id: number) => void }) {
  const from = Math.min(...lanes.map((s) => +new Date(s.startsAt))), to = Math.max(...lanes.map((s) => +new Date(s.endsAt)));
  const x = (t: number | string) => ((typeof t === 'number' ? t : +new Date(t)) - from) / (to - from) * 100;
  const hours: number[] = [];
  for (let t = Math.ceil(from / 3_600_000) * 3_600_000; t < to; t += 3_600_000) hours.push(t);
  const { busy, error, run } = useAction();
  const toast = useToast();
  const next = (s: BoardSitting) => run(async () => {
    const { called } = await post<{ called: { serial: number } | null }>(`/sittings/${s.id}/next`, { current: s.appointments.find((a) => a.status === 'with_doctor')?.id ?? null });
    toast(called ? `Serial ${called.serial}, please go to room ${s.room}.` : `Nobody is waiting for ${s.doctor}.`);
  });
  const hit = (a: BoardAppointment) => !q || a.patient.name.toLowerCase().includes(q) || a.patient.phone.includes(q.replace(/[\s-]/g, '')) || a.patient.code.toLowerCase().includes(q) || String(a.serial) === q;
  return <>
    <Problem text={error} />
    <div className="scroll" ref={(el) => { if (el && !el.dataset.set) { el.dataset.set = '1'; const names = parseInt(getComputedStyle(el.firstElementChild!).getPropertyValue('--l')); el.scrollLeft = (el.scrollWidth - names) * x(+now) / 100 - 120; } }}>
      <div className="lanes" style={{ ['--n' as string]: lanes.length, minWidth: `calc(var(--l) + ${((to - from) / 600_000) * 31}px)` }}>
        <div className="ticks">{hours.filter((t) => Math.abs(t - +now) > 25 * 60_000).map((t) => <span key={t} style={{ left: `${x(t)}%` }}>{clock(new Date(t))}</span>)}</div>
        <div className="names">{lanes.map((s, i) => <div key={s.id} style={{ ['--i' as string]: i }}><b>{s.doctor}</b><small>{s.specialty}, room {s.room}</small><span>{!s.cancelled && <button className="mini" disabled={busy || !s.appointments.some((a) => a.status === 'waiting' || a.status === 'with_doctor')} onClick={() => next(s)}>Call next</button>}{!s.cancelled && <button className="mini quiet" onClick={() => change(s.id)}>Change</button>}</span></div>)}</div>
        <div className="chips">{lanes.flatMap((s, i) => s.appointments.map((a) => (
          <button key={a.id} className={`chip ${a.status}${a.needsNewTime ? ' risk' : ''}`} aria-pressed={a.id === picked} aria-label={`Serial ${a.serial}, ${s.doctor}, ${a.patient.name}, ${a.needsNewTime ? 'needs a new time' : says[a.status]}`}
            onClick={() => pick(a.id)} style={{ left: `${x(a.at)}%`, ['--i' as string]: i, width: `calc(${(s.slotMinutes * 60_000) / (to - from) * 100}% - 3px)`, opacity: hit(a) ? 1 : 0.18, transitionDelay: `${(a.serial % 12) * 35}ms` }}>{a.serial}</button>)))}
          {+now > from && +now < to && <div className="nowline" style={{ left: `${x(+now)}%` }}><span>{clock(now)}</span></div>}
        </div>
      </div>
    </div>
  </>;
}

function Slip({ a, s, reload }: { a: BoardAppointment; s: BoardSitting; reload: () => void }) {
  const [more, setMore] = useState<'edit' | 'tests' | 'cancel' | null>(null);
  const [person, setPerson] = useState<Person | null>(null);
  const { busy, error, run } = useAction();
  const toast = useToast();
  const bills = useData<BillRow[]>(`/patients/${a.patient.id}/invoices`, ['billing']);
  const act = (what: string, said: string) => run(async () => { await post(`/appointments/${a.id}/${what}`); toast(said); setMore(null); reload(); });
  const edit = () => run(async () => { const { call } = await import('@/lib/api'); setPerson((await call<Person[]>(`/patients?q=${a.patient.code}`))[0] ?? null); setMore('edit'); });
  if (more === 'edit' && person) return <div><h2>Correct {person.name}'s details</h2><p>These are shared by every branch.</p><PersonForm key={person.version} start={person} edit={person} cancel={() => setMore(null)} done={(p) => { if (p.version > person.version && p.name) { toast('Saved for every branch.'); } setPerson(p); setMore(null); reload(); }} /></div>;
  const mine = bills.data?.find((b) => b.appointmentId === a.id);
  // Money still owed from before. Later bookings are paid on their own day.
  const older = bills.data?.filter((b) => b !== mine && (b.due > 0 || b.pending) && new Date(b.at) <= new Date()) ?? [];
  const name = a.patient.name;
  return <div>
    <div className="n">{a.serial}</div>
    <h2>{name}</h2><p>{a.patient.code}, {a.patient.phone}</p><p>{s.doctor}, {clock(a.at)}</p>
    <p className="state">{a.needsNewTime ? 'Needs a new time' : says[a.status]}</p>
    <Problem text={error} />
    {more === 'tests' ? <OrderTests patientId={a.patient.id} done={() => setMore(null)} /> : <>
      <div className="row tight">
        {(a.status === 'booked' || a.status === 'no_show') && !a.needsNewTime && <button className="btn" disabled={busy} onClick={() => act('check-in', `${name} is checked in.`)}>Check in</button>}
        {a.status === 'stepped_out' && <button className="btn" disabled={busy} onClick={() => act('step-in', `${name} is back in the queue.`)}>Mark as back</button>}
        {a.status === 'waiting' && <button className="btn ghost" disabled={busy} onClick={() => act('step-out', `${name} keeps serial ${a.serial}.`)}>Stepped out</button>}
        {['booked', 'waiting', 'stepped_out'].includes(a.status) && (more === 'cancel' ? <button className="btn red" disabled={busy} onClick={() => act('cancel', `Serial ${a.serial} is open again.`)}>Yes, cancel it</button> : <button className="btn ghost" onClick={() => setMore('cancel')}>Cancel</button>)}
      </div>
      <div className="bills">{[...(mine ? [mine] : []), ...older].map((b) => <BillBox key={b.id} b={b} when={b === mine ? null : shortDay(b.at)} reload={() => { void bills.reload(); reload(); }} />)}</div>
      <div className="links"><button className="link" onClick={() => setMore('tests')}>Order tests</button><button className="link" disabled={busy} onClick={edit}>Correct details</button>{a.status === 'booked' && <button className="link" disabled={busy} onClick={() => act('no-show', `${name} is marked as not come.`)}>Didn't come</button>}</div>
    </>}
  </div>;
}

function BillBox({ b, when, reload }: { b: BillRow; when: string | null; reload: () => void }) {
  const [amount, setAmount] = useState(String(b.due));
  const [method, setMethod] = useState<'cash' | 'mobile' | 'card'>('cash');
  // The same key goes with every retry of this payment, so a lost reply can't charge twice.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [ask, setAsk] = useState<'discount' | 'refund' | null>(null);
  const [reason, setReason] = useState('');
  const { busy, error, run, clear } = useAction();
  const toast = useToast();
  const [seen, setSeen] = useState(b.due);
  if (seen !== b.due) { setSeen(b.due); setAmount(String(b.due)); }
  const n = Number(amount);
  const change = (v: string) => { setAmount(v.replace(/\D/g, '')); setKey(crypto.randomUUID()); clear(); };
  const pay = () => run(async () => { const r = await post<{ due: number }>(`/invoices/${b.id}/payments`, { amount: n, method, requestKey: key }); setKey(crypto.randomUUID()); toast(r.due ? `${taka(n)} taken, ${taka(r.due)} still owed.` : `${taka(n)} taken. Fully paid.`); reload(); });
  const send = () => run(async () => { await post(`/invoices/${b.id}/requests`, { kind: ask, amount: n, reason }); toast('Sent to the manager.'); setAsk(null); setReason(''); setAmount(String(b.due)); reload(); });
  const refundable = b.paid - b.refunded;
  return <section>
    <h3>{when ? `Also unpaid, from ${when}: ${b.what}` : b.what}</h3>
    <dl className="kv"><div><dt>Bill</dt><dd>{taka(b.total)}</dd></div>{b.discount - b.refunded > 0 && <div><dt>Discount</dt><dd>{taka(b.discount - b.refunded)}</dd></div>}<div><dt>Paid</dt><dd>{taka(b.paid)}</dd></div>{b.refunded > 0 && <div><dt>Refunded</dt><dd>{taka(b.refunded)}</dd></div>}<div><dt>Owes</dt><dd className={b.due ? 'owes' : ''}>{taka(b.due)}</dd></div></dl>
    {b.pending ? <p className="hint">A request on this bill is waiting for the manager.</p> : null}
    {ask ? <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div className="pair"><label className="field">{ask === 'refund' ? 'Refund' : 'Discount'}, ৳<input id={`ask-${b.id}`} inputMode="numeric" required value={amount} onChange={(e) => change(e.target.value)} /></label></div>
      <label className="field">Reason<input id={`why-${b.id}`} required minLength={4} value={reason} onChange={(e) => setReason(e.target.value)} /></label><Problem text={error} />
      <div className="row"><button className="btn" disabled={busy || !n}>Ask the manager</button><button type="button" className="btn ghost" onClick={() => { setAsk(null); setAmount(String(b.due)); clear(); }}>Back</button></div></form>
    : <>{b.due > 0 && <form onSubmit={(e) => { e.preventDefault(); void pay(); }}>
        <div className="pair"><label className="field">Amount, ৳<input id={`pay-${b.id}`} inputMode="numeric" value={amount} onChange={(e) => change(e.target.value)} /></label>
          <label className="field">Paid by<select id={`by-${b.id}`} value={method} onChange={(e) => { setMethod(e.target.value as typeof method); setKey(crypto.randomUUID()); }}><option value="cash">Cash</option><option value="mobile">Mobile</option><option value="card">Card</option></select></label></div>
        <Problem text={error} /><button className="btn" disabled={busy || !n}>Take {taka(n || 0)}</button></form>}
      {!b.pending && <div className="links">{b.due > 0 && <button className="link" onClick={() => { setAsk('discount'); setAmount(''); }}>Ask for a discount</button>}{refundable > 0 && <button className="link" onClick={() => { setAsk('refund'); setAmount(String(refundable)); }}>Ask for a refund</button>}</div>}</>}
  </section>;
}

function WalkIn({ sittings, done, reload }: { sittings: BoardSitting[]; done: (id?: number) => void; reload: () => Promise<void> }) {
  const [person, setPerson] = useState<Person | null>(null);
  const [tests, setTests] = useState(false);
  const { busy, error, run } = useAction();
  const toast = useToast();
  const add = (s: BoardSitting) => run(async () => { const r = await post<{ id: number; serial: number; at: string }>(`/sittings/${s.id}/walk-in`, { patientId: person!.id }); toast(`${person!.name} has serial ${r.serial} with ${s.doctor}, about ${clock(r.at)}.`); await reload(); done(r.id); });
  if (!person) return <div><h2>Add a walk-in</h2><p>Search first. Patients are shared by every branch.</p><PickPatient pick={setPerson} /><button className="link" onClick={() => done()}>Close</button></div>;
  if (tests) return <div><h2>{person.name}</h2><OrderTests patientId={person.id} done={() => done()} /></div>;
  return <div><h2>{person.name}</h2><p>{person.code}, {person.phone}</p><Problem text={error} />
    <h3>Which doctor?</h3><ul className="found">{sittings.map((s) => <li key={s.id}><button disabled={busy} onClick={() => add(s)}><b>{s.doctor}</b><small>{s.specialty}, {clock(s.startsAt)} to {clock(s.leavesAt ?? s.endsAt)}. {plural(s.appointments.filter((a) => a.status === 'waiting').length, 'person', 'people')} waiting</small></button></li>)}</ul>
    <div className="links"><button className="link" onClick={() => setTests(true)}>Only tests, no doctor</button><button className="link" onClick={() => setPerson(null)}>Someone else</button></div></div>;
}
