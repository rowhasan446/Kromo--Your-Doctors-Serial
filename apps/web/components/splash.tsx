'use client';
import { useEffect, useState } from 'react';
import { Mark } from './logo';

const FIRST_VISIT_MS = 1500;
const seen = () => { try { return sessionStorage.getItem('kromo-opened') === '1'; } catch { return true; } };
const remember = () => { try { sessionStorage.setItem('kromo-opened', '1'); } catch { /* private mode: nothing to remember */ } };

/** Covers the first load until we know who is here. Only the first visit in a tab waits for the animation; after that it leaves at once. */
export function Splash({ ready }: { ready: boolean }) {
  const [stage, setStage] = useState<'on' | 'leaving' | 'gone'>('on');
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 6000); return () => clearTimeout(t); }, []);
  useEffect(() => {
    if (!ready) return;
    let done: ReturnType<typeof setTimeout> | undefined;
    const leave = setTimeout(() => { remember(); setStage('leaving'); done = setTimeout(() => setStage('gone'), 500); }, seen() ? 0 : Math.max(0, FIRST_VISIT_MS - performance.now()));
    return () => { clearTimeout(leave); clearTimeout(done); };
  }, [ready]);
  if (stage === 'gone') return null;
  return (
    <div className={stage === 'leaving' ? 'splash leaving noprint' : 'splash noprint'} role="status">
      <Mark moving />
      <b>Kromo</b>
      <p>{slow ? 'Still connecting. The first visit can take up to a minute.' : 'Getting your page ready'}</p>
    </div>
  );
}
