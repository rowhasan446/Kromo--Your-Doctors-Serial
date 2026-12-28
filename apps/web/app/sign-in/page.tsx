'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { CodeSignIn } from '@/components/code-sign-in';
import { homeOf, Page, Problem, useMe } from '@/components/shell';
import { post, reconnect, useAction, useData } from '@/lib/api';
import type { Role } from '@/lib/types';

interface Demo { accounts: { name: string; role: Role; email: string; branch: string | null }[]; password?: string; patientPhone?: string }
const sees: Record<Role, string> = { patient: 'Serial and reports', receptionist: 'Front desk', technician: 'Lab bench', pathologist: 'Report approval', doctor: "Doctor's room", manager: 'All branches' };

function SignIn() {
  const { me, refresh } = useMe();
  const router = useRouter();
  const asked = useSearchParams().get('next');
  const next = asked?.startsWith('/') && !asked.startsWith('//') ? asked : null;
  const demo = useData<Demo>('/auth/demo').data;
  const { busy, error, run } = useAction();
  const [staff, setStaff] = useState(!!next && ['/desk', '/lab', '/room', '/manage'].includes(next));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  useEffect(() => { if (me?.user) router.replace(me.user.role === 'patient' && next && ['/', '/serial', '/reports'].includes(next) ? next : homeOf[me.user.role]); }, [me, next, router]);
  const enter = (e: string, p: string) => run(async () => { await post('/auth/login', { email: e, password: p }); await refresh(); reconnect(); });
  return (
    <Page sheet="patient">
      <div className="signin">
        <div>
          <h1>Sign in</h1>
          <div className="seg" role="group" aria-label="Who is signing in"><button aria-pressed={!staff} onClick={() => setStaff(false)}>I'm a patient</button><button aria-pressed={staff} onClick={() => setStaff(true)}>I work here</button></div>
          {staff ? (
            <form onSubmit={(e) => { e.preventDefault(); void enter(email, password); }}>
              <label className="field">Work email<input id="email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
              <label className="field">Password<input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
              <Problem text={error} />
              <div className="row"><button className="btn" disabled={busy}>Sign in</button></div>
            </form>
          ) : <CodeSignIn key={demo?.patientPhone ?? ''} start={demo?.patientPhone ?? ''} />}
        </div>
        {demo && demo.accounts.length > 0 && <aside className="demo"><h2>Look around as staff</h2><p>This is a demo with made-up people. Pick a job to sign in.</p>
          <ul>{demo.accounts.map((a) => <li key={a.email}><button disabled={busy} data-role={a.role} onClick={() => enter(a.email, demo.password!)}><b>{sees[a.role]}</b><span>{a.name}, {a.role}{a.branch ? `, ${a.branch}` : ''}</span></button></li>)}</ul>
          {!staff && <Problem text={error} />}</aside>}
      </div>
    </Page>
  );
}
export default function SignInPage() { return <Suspense><SignIn /></Suspense>; }
