'use client';
import { useState } from 'react';
import { post, useAction, useData } from '@/lib/api';
import { clock, day, isoDay, plural, shift } from '@/lib/format';
import { Problem, useToast } from './shell';

interface Sitting { id: number; doctor?: string; startsAt: string; endsAt: string; slotMinutes: number }

/** Leaving early or cancelling. Everyone affected is texted at once. */
export function ChangeSitting({ s, done }: { s: Sitting; done: () => void }) {
  const from = Math.max(+new Date(s.startsAt) + s.slotMinutes * 60_000, Date.now());
  const times: string[] = [];
  for (let t = shift(s.startsAt, s.slotMinutes); +t < +new Date(s.endsAt); t = shift(t, s.slotMinutes)) if (+t >= from) times.push(t.toISOString());
  const [at, setAt] = useState(times[Math.min(3, times.length - 1)] ?? '');
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const toast = useToast();
  const save = () => run(async () => {
    const { affected } = await post<{ affected: number }>(`/sittings/${s.id}/change`, { leavesAt: at || null, reason });
    toast(affected ? `Saved. ${plural(affected, 'patient')} got a text and need a new time.` : 'Saved. Nobody was booked after that.');
    done();
  });
  return <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <label className="field">When does {s.doctor ?? 'the sitting'} stop?<select id="leave-at" value={at} onChange={(e) => setAt(e.target.value)}>{times.map((t) => <option key={t} value={t}>Leaves at {clock(t)}</option>)}<option value="">Can't sit at all</option></select></label>
    <label className="field">Reason, seen by staff only<input id="leave-reason" required minLength={4} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <Problem text={error} />
    <div className="row"><button className="btn" disabled={busy}>Save and text patients</button><button type="button" className="btn ghost" onClick={done}>Back</button></div>
  </form>;
}

interface Option { sittingId: number; doctor: string; room: string; startsAt: string; sameTime: number; first: string }

/** Shown while patients of a changed sitting still need a new time. */
export function MoveBar({ s, count }: { s: { id: number; doctor: string; leavesAt: string | null; cancelled: boolean }; count: number }) {
  const { data } = useData<{ affected: number; options: Option[] }>(`/sittings/${s.id}/options`, ['sitting']);
  const [picked, setPicked] = useState<number | null>(null);
  const { busy, error, run } = useAction();
  const toast = useToast();
  const best = data?.options.find((o) => o.sittingId === picked) ?? data?.options[0];
  const all = count === 1 ? 'this patient' : `all ${count}`;
  const move = () => run(async () => { const r = await post<{ moved: number; doctor: string }>(`/sittings/${s.id}/move`, { toSittingId: best!.sittingId }); toast(`${plural(r.moved, 'patient')} moved to ${r.doctor} and texted.`); });
  return <div className="alert">
    <div><p><b>{s.doctor} {s.cancelled ? "can't sit" : `leaves at ${clock(s.leavesAt!)}`}.</b> {plural(count, 'patient')} {count === 1 ? 'needs' : 'need'} a new time.{data && !best && ' No other sitting has room for everyone. Cancel or move them one by one.'}</p>
      {best && data!.options.length > 1 ? <label className="field inline">Move to<select id={`move-${s.id}`} value={best.sittingId} onChange={(e) => setPicked(Number(e.target.value))}>{data!.options.map((o) => <option key={o.sittingId} value={o.sittingId}>{label(o, count)}</option>)}</select></label> : best && <p>{label(best, count)}</p>}
      <Problem text={error} /></div>
    {best && <button className="btn" disabled={busy} onClick={move}>Move {all} and text them</button>}
  </div>;
}
const label = (o: Option, n: number) => `${o.doctor}, ${o.sameTime === n ? 'at the same times' : `${isoDay(o.first) === isoDay() ? 'today' : day(o.first)} from ${clock(o.first)}${o.sameTime ? ` (${o.sameTime} keep their time)` : ''}`}`;
