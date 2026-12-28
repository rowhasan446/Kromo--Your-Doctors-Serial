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
  const leave = async () => { await post('/auth/logout').catch(() => {}); await refresh(); reconnect(); router.push('/'); };
  return (
    <div className="page" data-sheet={sheet}>
      <div className="wrap">
        <header className="top">
          <Link href={user ? (user.role === 'patient' ? '/' : homeOf[user.role]) : '/'} className="mark"><Logo /></Link>
          <span>{place}</span>
          {tools}
          <nav aria-label="Main">{links[user?.role ?? 'visitor'].map(([to, name]) => <Link key={to} href={to} className="link" aria-current={path === to ? 'page' : undefined}>{name}</Link>)}
            {me && (user ? <button className="link quiet" onClick={leave}>Sign out</button> : path !== '/sign-in' && <Link href="/sign-in" className="link">Sign in</Link>)}</nav>
        </header>
        {!live && <p className="offline" role="alert">Not live right now. Trying to reconnect, so what you see may be a little old.</p>}
        <main className="sheet">{allowed ? children : <Opening>Opening your page</Opening>}</main>
      </div>
    </div>
  );
}

/** On narrow screens the slip sits below the board, so bring it into view when something is picked. */
export const showSlip = () => { if (innerWidth < 1080) setTimeout(() => document.querySelector('.slip')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60); };

export function Failed({ error, retry }: { error: string; retry: () => void }) {
  return <div className="failed" role="alert"><p>{error}</p><button className="btn ghost" onClick={retry}>Try again</button></div>;
}
export const Problem = ({ text }: { text: string | null }) => (text ? <p className="problem" role="alert">{text}</p> : null);
