'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { call, post, useAction } from '@/lib/api';
import { clock, day, taka } from '@/lib/format';
import type { Hold } from '@/lib/types';
import { CodeSignIn } from './code-sign-in';
import { Problem, useMe, useToast } from './shell';

/** A held time. It asks who is coming, then becomes a booking, or goes back to everyone when the clock runs out. */
export function Ticket({ hold, close, release }: { hold: Hold; close: () => void; release: () => void }) {
  const { me, refresh } = useMe();
  const toast = useToast();
  const router = useRouter();
  const { busy, error, run } = useAction();
  const [left, setLeft] = useState(300);
  const [who, setWho] = useState<number | 'new' | null>(null);
  const [name, setName] = useState('');
  const [year, setYear] = useState('');
  const settled = useRef(false);
  const box = useRef<HTMLElement>(null);

  useEffect(() => {
    // Counts from when the hold arrived, so a wrong clock on the phone doesn't matter.
    const end = performance.now() + 300_000;
    const t = setInterval(() => setLeft(Math.max(0, Math.round((end - performance.now()) / 1000))), 1000);
    const gone = () => { if (!settled.current) void call(`/holds/${hold.id}`, 'DELETE', { token: hold.token }, true).catch(() => {}); };
    addEventListener('pagehide', gone);
    box.current?.focus({ preventScroll: true });
    return () => { clearInterval(t); removeEventListener('pagehide', gone); };
  }, [hold]);
  useEffect(() => { if (left === 0 && !settled.current) { settled.current = true; toast('Your hold ran out, so the time is open to others again.'); close(); } }, [left, close, toast]);

  const people = me?.people ?? [];
  const chosen = who ?? people[0]?.id ?? 'new';
  const confirm = () => run(async () => {
    const done = await post<{ id: number }>(`/holds/${hold.id}/confirm`, { token: hold.token, ...(chosen === 'new' ? { newPatient: { name, birthYear: year ? Number(year) : null } } : { patientId: chosen }) });
    settled.current = true;
    toast(`Booked. ${hold.doctor} at ${clock(hold.at)}, serial ${hold.serial}.`);
    if (chosen === 'new') await refresh();
    router.push(`/serial?id=${done.id}`);
  });

  return <>
    <div className="scrim" />
    <aside className="ticket" ref={box} tabIndex={-1} aria-label={`Held: ${hold.doctor} at ${clock(hold.at)}`} onKeyDown={(e) => { if (e.key === 'Escape') release(); }}>
      <div className="h"><div>Your serial<div className="n">{hold.serial}</div></div><p>Held for you<br /><b>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</b></p></div>
      <div className="fuse"><i style={{ transform: `scaleX(${left / 300})` }} /></div>
      <h2>{hold.doctor}, {clock(hold.at)}</h2>
      <p>{day(hold.at)}. {hold.branch}, room {hold.room}. {taka(hold.fee)}, pay at the desk.</p>
      {!me?.user ? <CodeSignIn label="Text me a code" /> : (
        <form onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
          {people.length > 0 && <fieldset className="who"><legend>Who is it for?</legend>
            {people.map((p) => <label key={p.id}><input type="radio" name="who" checked={chosen === p.id} onChange={() => setWho(p.id)} />{p.name}</label>)}
            <label><input type="radio" name="who" checked={chosen === 'new'} onChange={() => setWho('new')} />Someone else</label></fieldset>}
          {chosen === 'new' && <><label className="field">Patient's full name<input id="patient-name" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
            <label className="field">Year of birth, if you know it<input id="patient-year" inputMode="numeric" pattern="(19|20)[0-9]{2}" value={year} onChange={(e) => setYear(e.target.value)} /></label></>}
          <Problem text={error} />
          <div className="row"><button className="btn" disabled={busy}>Confirm serial {hold.serial}</button><button type="button" className="btn ghost" onClick={release}>Let it go</button></div>
        </form>
      )}
    </aside>
  </>;
}
