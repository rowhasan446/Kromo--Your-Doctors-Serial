'use client';
import { Opening } from '@/components/logo';
import { useCallback, useEffect, useState } from 'react';
import { Failed, Page, Problem, Side, useMe, useToast } from '@/components/shell';
import { ApiError, post, useAction, useData } from '@/lib/api';
import { clock, plural, taka } from '@/lib/format';
import type { Sample } from '@/lib/types';

const stages = [['ordered', 'To collect'], ['collected', 'Collected'], ['testing', 'Testing'], ['review', 'To review'], ['released', 'Released today']] as const;
const caps = { EDTA: ['#8f6bb3', 'Blood count'], SST: ['#e59a1c', 'Lipids, thyroid'], Fluoride: ['#7f858f', 'Glucose'], Citrate: ['#6fb4e0', 'Clotting'], Heparin: ['#2f8f5b', 'Electrolytes'] } as const;
const STEP = 58;

export default function LabPage() {
  const { me } = useMe();
  return <Page sheet="lab" allow={['technician', 'pathologist']} place={me?.user && `Lab bench, ${me.user.branch}. ${me.user.name}, ${me.user.role}`}><Lab /></Page>;
}

function Lab() {
  const { me } = useMe();
  const { data, error, reload } = useData<Sample[]>('/lab/samples', ['lab', 'billing']);
  const [picked, setPicked] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (!data) return error ? <Failed error={error.message} retry={reload} /> : <Opening>Opening the lab bench</Opening>;
  const pathologist = me?.user?.role === 'pathologist';
  const by = stages.map(([key]) => data.filter((s) => s.status === key)).map((l, i) => (i === 4 ? l.sort((a, b) => +new Date(b.releasedAt!) - +new Date(a.releasedAt!)).slice(0, 5) : l));
  let x = 0;
  const columns = by.map((list, i) => { const at = x; x += Math.max(list.length, 2) * STEP + 28; return { list, at, name: stages[i]![1], n: data.filter((s) => s.status === stages[i]![0]).length }; });
  const late = data.filter((s) => s.late).length;
  const chosen = data.find((s) => s.id === picked) ?? (pathologist ? by[3]![0] : by[2]![0]) ?? data[0];
  return (
    <div className="labgrid">
      <div>
        <div className="deskhead"><h1>{late ? `${plural(late, 'sample is', 'samples are')} past ${late > 1 ? 'their' : 'its'} promised time` : 'Every sample is on time'}</h1>
          <p className="how">Each tube is one sample, moving left to right. Select a tube to {pathologist ? 'check it' : 'update it'}.</p></div>
        <div className="scroll"><div className="rack" style={{ minWidth: x }}>
          {columns.map((c) => <div className="stage" key={c.name} style={{ left: `${(c.at / x) * 100}%` }}>{c.name}<small>{plural(c.n, 'sample')}</small></div>)}
          {columns.flatMap((c) => c.list.map((s, i) => <button key={s.id} className={`tube${s.late ? ' late' : ''}`} aria-pressed={s.id === chosen?.id} aria-label={`${s.code}, ${s.test}, ${c.name}${s.late ? ', late' : ''}`} onClick={() => { setPicked(s.id); setOpen(true); }}
            style={{ left: `calc(${(c.at / x) * 100}% + ${12 + i * STEP}px)`, ['--cap' as string]: caps[s.tube][0], ['--f' as string]: s.status === 'ordered' ? '0%' : `${54 + (s.id * 7) % 24}%` }}><span className="cap" /><span className="glass"><i /></span><span className="lbl">{s.code}</span></button>))}
          <div className="bar b1" /><div className="bar b2" />
        </div></div>
        <p className="legend"><b>Cap colour shows the test:</b>{Object.values(caps).map(([c, n]) => <span key={n}><span className="c" style={{ background: c }} />{n}</span>)}</p>
      </div>
      <Side open={open} close={close}>{chosen ? <Slip key={`${chosen.id}:${chosen.status}`} s={chosen} reload={reload} keep={() => setPicked(chosen.id)} /> : <div><h2>The bench is empty</h2><p>New orders show up here by themselves.</p></div>}</Side>
    </div>
  );
}

interface Line { id: number; name: string; unit: string; low: number; high: number; value: number | null }

function Slip({ s, reload, keep }: { s: Sample; reload: () => Promise<void>; keep: () => void }) {
  const { me } = useMe();
  const role = me!.user!.role;
  const { busy, error, run } = useAction();
  const toast = useToast();
  const needsLines = ['testing', 'review', 'released'].includes(s.status);
  const lines = useData<Line[]>(needsLines ? `/lab/samples/${s.id}` : null);
  const [values, setValues] = useState<Record<number, string>>({});
  const [mode, setMode] = useState<'return' | 'correct' | null>(null);
  const [reason, setReason] = useState('');
  useEffect(() => { if (lines.data) setValues((v) => (Object.keys(v).length ? v : Object.fromEntries(lines.data!.map((l) => [l.id, l.value === null ? '' : String(l.value)])))); }, [lines.data]);
  const go = (step: string, said: string, extra: object = {}) => run(async () => {
    keep();
    try { await post(`/lab/samples/${s.id}/${step}`, { version: s.version, ...extra }); toast(said); setMode(null); setReason(''); }
    catch (e) { if (e instanceof ApiError && e.status === 409) void reload(); throw e; }
    await reload();
  });
  const given = () => ({ values: Object.entries(values).map(([id, v]) => ({ analyteId: Number(id), value: Number(v) })) });
  const typing = (s.status === 'testing' && role === 'technician') || mode === 'correct';
  const own = s.testedById === me!.user!.id;
  return <div>
    <div className="n code">{s.code}</div><h2>{s.test}</h2><p>{s.patient}, {s.patientCode}</p>
    <dl className="kv"><div><dt>Tube</dt><dd>{s.tube}</dd></div><div><dt>Stage</dt><dd>{stages.find(([k]) => k === s.status)![1]}</dd></div><div><dt>Tested by</dt><dd>{s.testedBy ?? 'No one yet'}</dd></div>
      <div><dt>{s.status === 'released' ? 'Released' : 'Promised'}</dt><dd className={s.late ? 'owes' : ''}>{s.releasedAt && s.status === 'released' ? clock(s.releasedAt) : s.promisedAt ? clock(s.promisedAt) : 'Once collected'}</dd></div>{s.due > 0 && <div><dt>Still owed</dt><dd>{taka(s.due)}</dd></div>}</dl>
    {s.note && s.status === 'testing' && <p className="hint">Sent back: {s.note}</p>}
    {needsLines && lines.data && (typing ? <form id="values" onSubmit={(e) => { e.preventDefault(); void (mode === 'correct' ? go('correct', 'Corrected. The first version is kept and the patient was told.', { ...given(), reason }) : go('submit', `${s.code} is waiting for review.`, given())); }}>
        {lines.data.map((l) => { const v = values[l.id] ?? ''; const n = Number(v); return <label className="field value" key={l.id}>{l.name}<span><input id={`v-${l.id}`} inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" required value={v} onChange={(e) => setValues({ ...values, [l.id]: e.target.value })} />{l.unit}</span><small className={v && (n < l.low || n > l.high) ? 'owes' : ''}>{v && n > l.high ? `High. Healthy is ${l.low} to ${l.high}` : v && n < l.low ? `Low. Healthy is ${l.low} to ${l.high}` : `Healthy is ${l.low} to ${l.high}`}</small></label>; })}
        {mode === 'correct' && <label className="field">What was wrong?<input id="fix-reason" required minLength={4} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
        <Problem text={error} />
        <div className="row"><button className="btn" disabled={busy}>{mode === 'correct' ? 'Save the correction' : 'Send for review'}</button>{mode === 'correct' && <button type="button" className="btn ghost" onClick={() => setMode(null)}>Back</button>}</div></form>
      : <dl className="kv">{lines.data.filter((l) => l.value !== null).map((l) => { const bad = l.value! > l.high ? 'high' : l.value! < l.low ? 'low' : ''; return <div key={l.id}><dt>{l.name}</dt><dd className={bad && 'owes'}>{l.value} {l.unit}{bad && `, ${bad}`}</dd></div>; })}</dl>)}
    {!typing && <Problem text={error} />}
    {role === 'technician' && s.status === 'ordered' && <button className="btn" disabled={busy} onClick={() => go('collect', `${s.code} is collected.`)}>Sample is taken</button>}
    {role === 'technician' && s.status === 'collected' && <button className="btn" disabled={busy} onClick={() => go('start', `You are testing ${s.code}.`)}>Start test</button>}
    {s.status === 'review' && (role === 'technician' ? <p className="block">A technician can't release a report. It is waiting for the pathologist.</p> : own ? <p className="block">You ran this test, so someone else has to release it.</p>
      : mode === 'return' ? <form onSubmit={(e) => { e.preventDefault(); void go('return', `${s.code} went back to be tested again.`, { reason }); }}><label className="field">Why test it again?<input id="return-reason" autoFocus required minLength={4} value={reason} onChange={(e) => setReason(e.target.value)} /></label><div className="row"><button className="btn" disabled={busy}>Send back</button><button type="button" className="btn ghost" onClick={() => setMode(null)}>Back</button></div></form>
      : <div className="row"><button className="btn" disabled={busy} onClick={() => go('release', `Released. ${s.patient} has a text.`)}>Release report</button><button className="btn ghost" onClick={() => setMode('return')}>Test it again</button></div>)}
    {s.status === 'released' && (role === 'pathologist' && !mode ? <button className="btn ghost" onClick={() => setMode('correct')}>Correct this report</button> : !mode && <p>The patient has been texted.</p>)}
    {role === 'pathologist' && ['ordered', 'collected', 'testing'].includes(s.status) && <p>This is with the technicians.</p>}
  </div>;
}
