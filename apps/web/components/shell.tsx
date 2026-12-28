'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { call, post, reconnect, useLive } from '@/lib/api';
import type { Me, Role } from '@/lib/types';
import { Logo, Opening } from './logo';
import { Splash } from './splash';

const MeContext = createContext<{ me: Me | null; refresh: () => Promise<Me> }>({ me: null, refresh: async () => ({ user: null }) });
export const useMe = () => useContext(MeContext);
const ToastContext = createContext<(text: string) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export const homeOf: Record<Role, string> = { patient: '/serial', receptionist: '/desk', technician: '/lab', pathologist: '/lab', doctor: '/room', manager: '/manage' };

export function Providers({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [toast, setToast] = useState({ text: '', on: false });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const refresh = useCallback(async () => { const m = await call<Me>('/auth/me').catch((): Me => ({ user: null })); setMe(m); return m; }, []);
  const show = useCallback((text: string) => { setToast({ text, on: true }); clearTimeout(timer.current); timer.current = setTimeout(() => setToast((t) => ({ ...t, on: false })), 4200); }, []);
  useEffect(() => void refresh(), [refresh]);
  return (
    <MeContext value={{ me, refresh }}><ToastContext value={show}>
      {children}
      <Splash ready={me !== null} />
      <div className={toast.on ? 'toast on' : 'toast'} role="status">{toast.text}</div>
    </ToastContext></MeContext>
  );
}

const links: Record<Role | 'visitor', [string, string][]> = {
  visitor: [['/', 'Book'], ['/serial', 'My serial'], ['/reports', 'My reports']],
  patient: [['/', 'Book'], ['/serial', 'My serial'], ['/reports', 'My reports']],
  receptionist: [], technician: [], pathologist: [], doctor: [], manager: [],
};

/** A page on its department's paper: off-white for patients, a soft tint for the desk, lab and doctor's room, deep green for management. */
export function Page({ sheet, place, allow, tools, children }: { sheet: 'patient' | 'desk' | 'lab' | 'room' | 'owner'; place?: ReactNode; allow?: Role[]; tools?: ReactNode; children: ReactNode }) {
  const { me, refresh } = useMe();
  const live = useLive();
  const router = useRouter();
  const path = usePathname();
  const user = me?.user;
  const allowed = !allow || (!!user && allow.includes(user.role));
  useEffect(() => { if (me && !allowed) router.replace(user ? homeOf[user.role] : `/sign-in?next=${encodeURIComponent(path)}`); }, [me, allowed, user, router, path]);
  const tabs = sheet === 'patient' && (!user || user.role === 'patient');
  const leave = async () => { await post('/auth/logout').catch(() => {}); await refresh(); reconnect(); router.push('/'); };
  return (
    <div className={tabs ? 'page tabbed' : 'page'} data-sheet={sheet}>
      <header className="top"><div>
          <Link href={user ? (user.role === 'patient' ? '/' : homeOf[user.role]) : '/'} className="mark"><Logo /></Link>
          <span>{place}</span>
          {tools && <div className="tools">{tools}</div>}
          <nav aria-label="Main">{links[user?.role ?? 'visitor'].map(([to, name]) => <Link key={to} href={to} className="link to" aria-current={path === to ? 'page' : undefined}>{name}</Link>)}
            {me && (user ? <button className="link quiet" onClick={leave}>Sign out</button> : path !== '/sign-in' && <Link href="/sign-in" className="link">Sign in</Link>)}</nav>
      </div></header>
      <div className="wrap">
        {!live && <p className="offline" role="alert">Not live right now. Trying to reconnect, so what you see may be a little old.</p>}
        <main className="sheet">{allowed ? children : <Opening>Opening your page</Opening>}</main>
      </div>
      {tabs && <nav className="tabs noprint" aria-label="Main">{links.visitor.map(([to, name]) => <Link key={to} href={to} aria-current={path === to ? 'page' : undefined}><TabIcon to={to} />{name}</Link>)}</nav>}
    </div>
  );
}

/** The phone's bottom menu. Each picture sits above its name, never alone. */
function TabIcon({ to }: { to: string }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true">{
    to === '/' ? <><path d="M4 9.5h16M8 3v4M16 3v4" /><rect x="4" y="5" width="16" height="15" rx="2.5" /><path d="M12 12.5v4M10 14.5h4" /></>
    : to === '/serial' ? <><path d="M5 3.5v17" strokeWidth="3" /><circle cx="11" cy="12" r="2.4" fill="currentColor" /><circle cx="19" cy="12" r="2.4" /></>
    : <><path d="M6 3.5h8l4 4v13H6z" /><path d="M9 12h6M9 16h4" /></>}</svg>;
}

/** Details of whatever was picked: beside the board on a wide screen, a sheet that slides up over it on a small one. Closing only hides it, so nothing typed is lost. */
export function Side({ open, close, children }: { open: boolean; close: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [open, close]);
  return <>
    {open && <div className="scrim" onClick={close} />}
    <aside className={open ? 'slip side open' : 'slip side'} aria-live="polite"><button type="button" className="shut" onClick={close}>Close</button>{children}</aside>
  </>;
}

export function Failed({ error, retry }: { error: string; retry: () => void }) {
  return <div className="failed" role="alert"><p>{error}</p><button className="btn ghost" onClick={retry}>Try again</button></div>;
}
export const Problem = ({ text }: { text: string | null }) => (text ? <p className="problem" role="alert">{text}</p> : null);
