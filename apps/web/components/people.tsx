'use client';
import { useEffect, useState } from 'react';
import { ApiError, call, post, useAction, useData } from '@/lib/api';
import { taka } from '@/lib/format';
import type { Person, TestType } from '@/lib/types';
import { Problem, useToast } from './shell';

export function useSettled<T>(value: T, ms = 250) {
  const [v, set] = useState(value);
  useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Finds a patient registered at any branch, or registers a new one. */
export function PickPatient({ pick }: { pick: (p: Person) => void }) {
  const [q, setQ] = useState('');
  const settled = useSettled(q.trim());
  const found = useData<Person[]>(settled.length > 1 ? `/patients?q=${encodeURIComponent(settled)}` : null);
  const [adding, setAdding] = useState(false);
  if (adding) return <PersonForm start={{ name: /\d/.test(q) ? '' : q, phone: /^\d/.test(q) ? q : '' }} done={pick} cancel={() => setAdding(false)} />;
  return <>
    <label className="field">Name, phone or patient number<input id="pick-patient" autoFocus autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} /></label>
    <ul className="found">{found.data?.map((p) => <li key={p.id}><button onClick={() => pick(p)}><b>{p.name}</b><small>{p.code}, {p.phone}{p.birthYear ? `, born ${p.birthYear}` : ''}</small></button></li>)}</ul>
    <Problem text={found.error?.message ?? null} />
    {settled.length > 1 && found.data && <><p>{found.data.length ? 'Not in the list?' : 'Nobody by that name or number, at any branch.'}</p><button className="btn ghost wide" onClick={() => setAdding(true)}>Register a new patient</button></>}
  </>;
}

/** Registers a patient or corrects their details. A correction needs a reason and never overwrites a newer one. */
export function PersonForm({ start, edit, done, cancel }: { start: { name: string; phone: string }; edit?: Person; done: (p: Person) => void; cancel: () => void }) {
  const [f, setF] = useState({ name: edit?.name ?? start.name, phone: edit?.phone ?? start.phone, birthYear: String(edit?.birthYear ?? ''), sex: edit?.sex ?? '', reason: '' });
  const [known, setKnown] = useState<Person | null>(null);
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = () => run(async () => {
    setKnown(null);
    const body = { name: f.name, phone: f.phone, birthYear: f.birthYear ? Number(f.birthYear) : null, sex: f.sex || null };
    try { done(edit ? await call<Person>(`/patients/${edit.id}`, 'PATCH', { ...body, version: edit.version, reason: f.reason }) : await post<Person>('/patients', body)); }
    catch (e) { if (e instanceof ApiError && e.details && 'id' in (e.details as object)) setKnown(e.details as Person); throw e; }
  });
  return <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <label className="field">Full name<input id="p-name" required minLength={2} value={f.name} onChange={set('name')} /></label>
    <label className="field">Mobile number<input id="p-phone" type="tel" required value={f.phone} onChange={set('phone')} /></label>
    <div className="pair"><label className="field">Year of birth<input id="p-year" inputMode="numeric" pattern="(19|20)[0-9]{2}" value={f.birthYear} onChange={set('birthYear')} /></label>
      <label className="field">Sex<select id="p-sex" value={f.sex} onChange={set('sex')}><option value="">Not given</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option></select></label></div>
    {edit && <label className="field">Why are you changing it?<input id="p-reason" required minLength={4} value={f.reason} onChange={set('reason')} /></label>}
    <Problem text={error} />
    {known && <button type="button" className="btn" onClick={() => done(known)}>{edit ? 'Load the latest version' : `Use ${known.name}, ${known.code}`}</button>}
    <div className="row"><button className="btn" disabled={busy}>{edit ? 'Save changes' : 'Register'}</button><button type="button" className="btn ghost" onClick={cancel}>Back</button></div>
  </form>;
}

export function OrderTests({ patientId, done }: { patientId: number; done: () => void }) {
  const tests = useData<TestType[]>('/tests').data;
  const [on, setOn] = useState<number[]>([]);
  const { busy, error, run } = useAction();
  const toast = useToast();
  const total = tests?.filter((t) => on.includes(t.id)).reduce((n, t) => n + t.price, 0) ?? 0;
  const send = () => run(async () => { await post('/lab-orders', { patientId, testIds: on }); toast(`Ordered. The lab has it, and ${taka(total)} is on the bill.`); done(); });
  return <form className="tests" onSubmit={(e) => { e.preventDefault(); void send(); }}>
    <fieldset><legend>Tests to order</legend>{tests?.map((t) => <label key={t.id}><input type="checkbox" checked={on.includes(t.id)} onChange={() => setOn(on.includes(t.id) ? on.filter((x) => x !== t.id) : [...on, t.id])} /><span>{t.name}</span><em>{taka(t.price)}</em></label>)}</fieldset>
    <Problem text={error} />
    <div className="row"><button className="btn" disabled={busy || !on.length}>Order{total ? `, ${taka(total)}` : ''}</button><button type="button" className="btn ghost" onClick={done}>Close</button></div>
  </form>;
}
