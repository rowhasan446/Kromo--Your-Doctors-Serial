'use client';
import { Opening } from '@/components/logo';
import { useEffect, useRef, useState } from 'react';
import { ChangeSitting } from '@/components/change-sitting';
import { OrderTests } from '@/components/people';
import { ReportSheet } from '@/components/report';
import { Failed, Page, Problem, useMe, useToast } from '@/components/shell';
import { call, post, useAction, useData } from '@/lib/api';
import { clock, fullDay, plural } from '@/lib/format';
import type { Report, Status } from '@/lib/types';

interface Current { id: number; serial: number; patientId: number; person: { id: number; code: string; name: string; birthYear: number | null; sex: string | null }; visit: Visit | null; history: { id: number; at: string; doctor: string; notes: string; prescription: string }[]; tests: { id: number; test: string; status: string; releasedAt: string | null }[] }
interface Visit { notes: string; prescription: string; followUpOn: string | null; version: number }
interface Room { sitting: { id: number; branch: string; room: string; startsAt: string; endsAt: string; leavesAt: string | null; cancelled: boolean; slotMinutes: number } | null; queue: { id: number; serial: number; at: string; status: Status; patient: string }[]; current: Current | null }

export default function RoomPage() { const { me } = useMe(); return <Page sheet="room" allow={['doctor']} place={me?.user?.name}><Rooms /></Page>; }

function Rooms() {
  const { data, error, reload } = useData<Room>('/room', ['sitting', 'lab']);
  const { busy, error: problem, run } = useAction();
  const toast = useToast();
  const [leaving, setLeaving] = useState(false);
  const save = useRef<(() => Promise<void>) | null>(null);
  if (!data) return error ? <Failed error={error.message} retry={reload} /> : <Opening>Opening your room</Opening>;
  const s = data.sitting;
  if (!s) return <div className="empty"><h1>You are not sitting today</h1><p className="how">Your next sitting shows up here on its day.</p></div>;
  const c = data.current;
  const waiting = data.queue.filter((q) => q.status === 'waiting'), out = data.queue.filter((q) => q.status === 'stepped_out'), due = data.queue.filter((q) => q.status === 'booked');
  const next = () => run(async () => {
    await save.current?.(); // never lose notes by moving on
    const { called } = await post<{ called: { serial: number } | null }>(`/sittings/${s.id}/next`, { current: c?.id ?? null });
    toast(called ? `Serial ${called.serial} is on the way in.` : 'Nobody is waiting.');
    await reload();
    scrollTo({ top: 0, behavior: 'smooth' });
  });
  return (
    <div className="roomgrid">
      <div>
        {c ? <Visiting key={c.id} c={c} save={save} /> : <div className="roomhead"><h1>{waiting.length ? `${plural(waiting.length, 'person is', 'people are')} waiting for you` : 'Nobody is waiting'}</h1><p className="how">{s.cancelled ? 'This sitting is cancelled.' : `You sit until ${clock(s.leavesAt ?? s.endsAt)} in room ${s.room}.`}</p></div>}
        <Problem text={problem} />
      </div>
      <aside className="slip">
        <div>
          {leaving ? <><h2>Change your sitting</h2><ChangeSitting s={s} done={() => { setLeaving(false); void reload(); }} /></> : <>
            <div className="nextbar"><div><h2>{waiting.length ? `Next is serial ${waiting[0]!.serial}` : 'Nobody is waiting'}</h2>
            <p>{waiting[0] ? waiting[0].patient : due.length ? `${plural(due.length, 'person has', 'people have')} not arrived yet.` : 'That was the last patient.'}</p></div>
            <button className="btn wide" disabled={busy || (!waiting.length && !c)} onClick={next}>{waiting.length ? (c ? 'Finish and call next' : 'Call next') : 'Finish this visit'}</button></div>
            <Group name="Waiting" list={waiting.slice(1)} /><Group name="Stepped out" list={out} /><Group name="Not arrived" list={due} />
            {!s.cancelled && !s.leavesAt && <div className="links"><button className="link" onClick={() => setLeaving(true)}>I have to leave early</button></div>}
            {s.leavesAt && <p className="hint">You leave at {clock(s.leavesAt)}. The desk gives anyone booked after that a new time.</p>}</>}
        </div>
      </aside>
    </div>
  );
}

const Group = ({ name, list }: { name: string; list: Room['queue'] }) => (list.length ? <><h3>{name}</h3><ul className="queue">{list.map((q) => <li key={q.id}><b>{q.serial}</b>{q.patient}<small>{clock(q.at)}</small></li>)}</ul></> : null);

function Visiting({ c, save }: { c: Current; save: React.RefObject<(() => Promise<void>) | null> }) {
  const [f, setF] = useState({ notes: c.visit?.notes ?? '', prescription: c.visit?.prescription ?? '', followUpOn: c.visit?.followUpOn ?? '' });
  const [state, setState] = useState<'saved' | 'typing' | 'saving' | 'failed'>('saved');
  const [problem, setProblem] = useState<string | null>(null);
  const [tests, setTests] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const latest = useRef(f), version = useRef(c.visit?.version ?? 0), dirty = useRef(false), chain = useRef(Promise.resolve());
  latest.current = f;
  // Saves run one after another, so an older draft can never land on top of a newer one.
  const store = () => (chain.current = chain.current.catch(() => {}).then(async () => {
    if (!dirty.current) return;
    dirty.current = false; setState('saving');
    try { version.current = (await call<{ version: number }>(`/visits/${c.id}`, 'PUT', { version: version.current, ...latest.current, followUpOn: latest.current.followUpOn || null })).version; setProblem(null); setState(dirty.current ? 'typing' : 'saved'); }
    catch (e) { dirty.current = true; setState('failed'); setProblem((e as Error).message); throw e; }
  }));
  useEffect(() => { save.current = store; return () => { save.current = null; }; });
  useEffect(() => { if (state !== 'typing') return; const t = setTimeout(() => void store().catch(() => {}), 900); return () => clearTimeout(t); }, [f, state]);
  useEffect(() => { const warn = (e: BeforeUnloadEvent) => { if (dirty.current) e.preventDefault(); }; addEventListener('beforeunload', warn); return () => removeEventListener('beforeunload', warn); }, []);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { dirty.current = true; setState('typing'); setF({ ...f, [k]: e.target.value }); };
  const age = c.person.birthYear && new Date().getFullYear() - c.person.birthYear;
  return <>
    <div className="roomhead visit"><div className="n">{c.serial}</div><div><h1>{c.person.name}</h1><p className="how">{[age && `About ${age} years old`, c.person.sex, c.person.code].filter(Boolean).join(', ')}</p></div></div>
    <div className="notes">
      <label className="field">Notes<textarea id="notes" rows={5} value={f.notes} onChange={set('notes')} maxLength={2000} /></label>
      <label className="field">Prescription, one medicine per line<textarea id="prescription" rows={5} value={f.prescription} onChange={set('prescription')} maxLength={2000} /></label>
      <label className="field short">Come back on<input id="follow-up" type="date" value={f.followUpOn} onChange={set('followUpOn')} /></label>
      <p className="how" role="status">{{ saved: version.current ? 'Saved' : 'Saves by itself as you type', typing: 'Typing…', saving: 'Saving…', failed: 'Not saved yet' }[state]}</p>
    </div>
    <Problem text={problem} />
    <div className="two">
      <section><h2>Tests</h2>{tests ? <OrderTests patientId={c.patientId} done={() => setTests(false)} /> : <><ul className="past">{c.tests.map((t) => <li key={t.id}><button disabled={t.status !== 'released'} aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? null : t.id)}>{t.test}<small>{t.status === 'released' ? `Read the report of ${fullDay(t.releasedAt!)}` : 'Not ready yet'}</small></button></li>)}</ul>{!c.tests.length && <p className="how">No tests so far.</p>}<button className="btn ghost" onClick={() => setTests(true)}>Order tests</button></>}</section>
      <section><h2>Earlier visits</h2>{c.history.length ? <ul className="log">{c.history.map((h) => <li key={h.id}><b>{fullDay(h.at)}, {h.doctor}</b><p>{h.notes}</p>{h.prescription && <p>{h.prescription}</p>}</li>)}</ul> : <p className="how">No notes from earlier visits, at any branch.</p>}</section>
    </div>
    {open && <Reading id={open} />}
  </>;
}
function Reading({ id }: { id: number }) { const { data, error } = useData<Report>(`/reports/${id}`); return data ? <ReportSheet r={data} /> : <Problem text={error?.message ?? null} />; }
