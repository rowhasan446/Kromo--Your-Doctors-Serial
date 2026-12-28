'use client';
import { useEffect, useState } from 'react';
import { Mark } from './logo';

// Long enough to see the queue move up once. Coming back in the same tab is quicker.
const FIRST_VISIT_MS = 3000, RETURN_MS = 1300;
const shownSince = () => performance.getEntriesByType('paint')[0]?.startTime ?? performance.now(); // nothing painted yet: count from here
const seen = () => { try { return sessionStorage.getItem('kromo-opened') === '1'; } catch { return true; } };
const remember = () => { try { sessionStorage.setItem('kromo-opened', '1'); } catch { /* private mode: nothing to remember */ } };

/** Covers the first load until we know who is here. It stays long enough for the logo to be seen, and longer only if loading really takes longer. */
export function Splash({ ready }: { ready: boolean }) {
  const [stage, setStage] = useState<'on' | 'leaving' | 'gone'>('on');
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 6000); return () => clearTimeout(t); }, []);
  useEffect(() => {
    if (!ready) return;
    let done: ReturnType<typeof setTimeout> | undefined;
    const leave = setTimeout(() => { remember(); setStage('leaving'); done = setTimeout(() => setStage('gone'), 500); }, Math.max(0, shownSince() + (seen() ? RETURN_MS : FIRST_VISIT_MS) - performance.now()));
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
