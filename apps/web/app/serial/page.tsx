'use client';
import { Opening } from '@/components/logo';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Failed, Page, Problem, useToast } from '@/components/shell';
import { post, useAction, useData } from '@/lib/api';
import { clock, day, isoDay, plural, taka } from '@/lib/format';
import type { MyAppointment, Place } from '@/lib/types';

const order = { with_doctor: 0, waiting: 1, stepped_out: 1, booked: 2, done: 3, no_show: 3 };

function Serials() {
  const asked = Number(useSearchParams().get('id'));
  const { data, error, reload } = useData<MyAppointment[]>('/me/appointments', ['sitting']);
  const [picked, setPicked] = useState<number | null>(null);
  if (!data) return error ? <Failed error={error.message} retry={reload} /> : <Opening>Finding your serial</Opening>;
  const active = data.filter((a) => order[a.status] < 3).sort((a, b) => order[a.status] - order[b.status] || +new Date(a.slotAt) - +new Date(b.slotAt));
  const current = data.find((a) => a.id === (picked ?? asked)) ?? active[0];
  if (!current) return <div className="empty"><h1>You have no serial yet</h1><p className="how">Book a doctor and your place in the queue shows up here, live.</p><Link className="btn" href="/">See who is sitting today</Link></div>;
  const others = [...active, ...data.filter((a) => order[a.status] === 3)].filter((a) => a.id !== current.id).slice(0, 6);
  return <>
    <Mine key={current.id} id={current.id} changed={reload} />
    {others.length > 0 && <section className="others"><h2>Your other appointments</h2><ul>{others.map((a) => <li key={a.id}><button onClick={() => { setPicked(a.id); scrollTo({ top: 0, behavior: 'smooth' }); }}><b>{a.serial}</b><span>{a.doctor}, for {a.patient}<small>{day(a.slotAt)}, {clock(a.slotAt)}, {a.branch}</small></span><em>{a.status === 'done' ? 'Seen' : a.status === 'no_show' ? 'Missed' : a.needsNewTime ? 'Needs a new time' : a.status === 'booked' ? 'Booked' : 'Today'}</em></button></li>)}</ul></section>}
  </>;
}

function Mine({ id, changed }: { id: number; changed: () => void }) {
  const { data: p, error, reload } = useData<Place>(`/appointments/${id}/queue`, ['sitting'], 30);
  const { busy, error: problem, run } = useAction();
  const toast = useToast();
  const [sure, setSure] = useState(false);
  const near = !!p && (p.started || isoDay(p.slotAt) === isoDay()) && !p.needsNewTime && ['booked', 'waiting', 'stepped_out', 'with_doctor'].includes(p.status);
  const title = !p || !near ? 'My serial' : p.status === 'with_doctor' ? `Please go in, room ${p.room}` : p.ahead ? `${p.ahead} before you` : 'You are next';
  // Shown in the browser tab, so the queue can be followed from another app or window.
  useEffect(() => { if (title) document.title = `${title}, Kromo`; return () => { document.title = 'Kromo'; }; }, [title]);
  if (!p) return error ? <Failed error={error.message} retry={reload} /> : <div className="mine" aria-busy="true" />;

  const today = isoDay(p.slotAt) === isoDay() || p.started;
  const late = Math.floor(+new Date(p.expectedAt) / 60_000) - Math.floor(+new Date(p.slotAt) / 60_000);
  const active = ['waiting', 'stepped_out'].includes(p.status);
  const queued = today && !p.needsNewTime && (active || p.status === 'with_doctor' || p.status === 'booked');
  const act = (what: string, said: string) => run(async () => { await post(`/appointments/${id}/${what}`); toast(said); changed(); await reload(); });

  const headline = p.needsNewTime ? 'We are finding you a new time' : p.status === 'done' ? 'Your visit is finished' : p.status === 'no_show' ? 'You missed this one' : p.status === 'with_doctor' ? `Please go in, room ${p.room}`
    : !today ? `${day(p.slotAt)}, ${clock(p.slotAt)}` : p.ahead ? `${plural(p.ahead, 'person', 'people')} before you` : 'You are next';
  const detail = p.needsNewTime ? `${p.doctor} can't sit at ${clock(p.slotAt)}. The desk is moving you to another time and will text you. You keep your place in the system.`
    : p.status === 'done' ? 'Any tests the doctor ordered will show up in your reports.' : p.status === 'no_show' ? 'Still at the centre? The desk can put you back in the queue. Otherwise, book another time.'
    : p.status === 'stepped_out' ? (p.ahead > 2 ? 'The desk knows you are out. We text you when two people are left, and your serial stays yours.' : 'You are nearly next, so please come back now. Your serial stays yours.')
    : p.status === 'booked' ? `Tell the front desk when you arrive, so ${p.doctor} knows you are here.`
    : p.status === 'with_doctor' ? null : late >= 5 ? `${p.doctor} is running about ${late} minutes late, so your time moved from ${clock(p.slotAt)} to ${clock(p.expectedAt)}.` : `${p.doctor} is on time.`;

  return <>
    <p className="place">{p.doctor}, {p.specialty}. {p.branch}, room {p.room}. For {p.patient}.</p>
    <div className="mine">
      <div className="big"><p>Your serial</p><div className="num">{p.serial}</div></div>
      <div className="facts" aria-live="polite">
        <h1>{headline}</h1>
        {queued && p.status !== 'with_doctor' && <dl>
          <div><dt>With the doctor now</dt><dd>{p.serving ? <Roll n={p.serving} /> : <small>{p.started ? 'Nobody' : 'Not started'}</small>}</dd></div>
          <div><dt>Your turn, about</dt><dd>{clock(p.expectedAt).replace(/\s?([ap]m)/, '')} <small>{clock(p.expectedAt).slice(-2)}</small></dd></div>
        </dl>}
        {detail && <p>{detail}</p>}
        {p.due > 0 && !['done', 'no_show'].includes(p.status) && <p>{taka(p.due)} to pay at the desk.</p>}
        <Problem text={problem} />
        <div className="row">
          {p.status === 'waiting' && p.ahead > 2 && <button className="btn" disabled={busy} onClick={() => act('step-out', 'Done. We will text you when it is nearly your turn.')}>I'm stepping out</button>}
          {p.status === 'stepped_out' && <button className="btn" disabled={busy} onClick={() => act('step-in', 'Welcome back. Your place is the same.')}>I'm back</button>}
          {['booked', 'waiting', 'stepped_out'].includes(p.status) && (sure
            ? <><button className="btn red" disabled={busy} onClick={() => act('cancel', 'Cancelled. Your time is open to others now.')}>Yes, cancel serial {p.serial}</button><button className="btn ghost" onClick={() => setSure(false)}>Keep it</button></>
            : <button className="btn ghost" onClick={() => setSure(true)}>Cancel appointment</button>)}
          {['done', 'no_show'].includes(p.status) && <Link className="btn" href="/">Book again</Link>}
        </div>
      </div>
    </div>
    {queued && <Line p={p} />}
  </>;
}

/** The queue as a line leading to the doctor's door. Everyone else is only a number. */
function Line({ p }: { p: Place }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => { const o = new ResizeObserver(([e]) => setW(e!.contentRect.width)); o.observe(box.current!); return () => o.disconnect(); }, []);
  const queue = p.line.filter((n) => n !== p.serving);
  const gap = Math.min(118, Math.max(58, (w - 90) / 6.4));
  const fits = Math.max(1, Math.floor((w - 84) / gap));
  // If the queue is longer than the screen, the patient still sees themself at its end.
  const at = queue.indexOf(p.serial);
  const shown = at >= fits ? [...queue.slice(0, fits - 1), p.serial] : queue.slice(0, fits);
  const hidden = at >= fits ? at - fits + 1 : 0;
  return (
    <div className="line" ref={box} role="img" aria-label={`Room ${p.room}: ${p.serving ? `serial ${p.serving} is inside` : 'nobody is inside'}. Waiting: ${queue.join(', ')}.`}>
      <div className="door"><span>Room {p.room}</span></div>
      {w > 0 && [...(p.serving ? [p.serving] : []), ...shown].map((n) => {
        const inside = n === p.serving, me = n === p.serial;
        return <div key={n} className={`bead${inside ? ' with' : ''}${me ? ' me' : ''}${me && p.status === 'stepped_out' ? ' away' : ''}`} style={{ transform: `translateX(${inside ? 10 : 84 + shown.indexOf(n) * gap}px)` }}>{n}{me && <em>{p.status === 'stepped_out' ? 'You, stepped out' : 'You'}</em>}</div>;
      })}
      {hidden > 0 && <p className="skipped">{plural(hidden, 'more person', 'more people')} between</p>}
    </div>
  );
}

function Roll({ n }: { n: number }) {
  return <span className="roll" aria-label={String(n)}>{[...String(n)].map((d, i, all) => <span key={all.length - i} aria-hidden="true" style={{ transform: `translateY(-${d}em)` }}>{[...'0123456789'].map((x) => <b key={x}>{x}</b>)}</span>)}</span>;
}

export default function SerialPage() { return <Page sheet="patient" allow={['patient']}><Suspense><Serials /></Suspense></Page>; }
