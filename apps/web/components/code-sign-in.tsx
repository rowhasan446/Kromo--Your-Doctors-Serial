'use client';
import { useState } from 'react';
import { post, reconnect, useAction } from '@/lib/api';
import { Problem, useMe } from './shell';

/** Patients sign in with their phone and a texted code, so there is no password to forget. */
export function CodeSignIn({ label = 'Text me a code', done, start = '' }: { label?: string; done?: () => void; start?: string }) {
  const { refresh } = useMe();
  const { busy, error, run, clear } = useAction();
  const [phone, setPhone] = useState(start);
  const [sent, setSent] = useState<{ demoCode?: string } | null>(null);
  const [code, setCode] = useState('');
  const ask = () => run(async () => { setSent(await post<{ demoCode?: string }>('/auth/code', { phone })); setCode(''); });
  const enter = () => run(async () => { await post('/auth/verify', { phone, code }); await refresh(); reconnect(); done?.(); });
  return sent ? (
    <form onSubmit={(e) => { e.preventDefault(); void enter(); }}>
      <label className="field">Six-digit code sent to {phone}<input id="code" autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '')); clear(); }} /></label>
      {sent.demoCode && <p className="hint">This is a demo, so no text is sent. Your code is <b>{sent.demoCode}</b>.</p>}
      <Problem text={error} />
      <div className="row"><button className="btn" disabled={busy || code.length < 6}>Continue</button><button type="button" className="btn ghost" onClick={() => { setSent(null); clear(); }}>Change number</button></div>
    </form>
  ) : (
    <form onSubmit={(e) => { e.preventDefault(); void ask(); }}>
      <label className="field">Your mobile number<input id="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="01XXX XXXXXX" required value={phone} onChange={(e) => { setPhone(e.target.value); clear(); }} /></label>
      <Problem text={error} />
      <div className="row"><button className="btn" disabled={busy}>{label}</button></div>
    </form>
  );
}
