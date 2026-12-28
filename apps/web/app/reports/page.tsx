'use client';
import { Opening } from '@/components/logo';
import Link from 'next/link';
import { useState } from 'react';
import { ReportSheet } from '@/components/report';
import { Failed, Page, Problem, useToast } from '@/components/shell';
import { post, useAction, useData } from '@/lib/api';
import { clock, day, fullDay } from '@/lib/format';
import type { Report, ReportRow } from '@/lib/types';

const stage: Record<string, string> = { ordered: 'Waiting for your sample', collected: 'Sample taken', testing: 'Being tested', review: 'Being checked' };

export default function ReportsPage() { return <Page sheet="patient" allow={['patient']}><Reports /></Page>; }

function Reports() {
  const { data, error, reload } = useData<ReportRow[]>('/me/reports', ['report']);
  const [picked, setPicked] = useState<number | null>(null);
  if (!data) return error ? <Failed error={error.message} retry={reload} /> : <Opening>Opening your reports</Opening>;
  const ready = data.filter((r) => r.status === 'released'), coming = data.filter((r) => r.status !== 'released');
  const id = picked ?? ready[0]?.id;
  const family = new Set(data.map((r) => r.patient)).size > 1;
  if (!data.length) return <div className="empty"><h1>No reports yet</h1><p className="how">When a test is ready we text you, and it shows up here for good.</p><Link className="btn" href="/">Book a doctor</Link></div>;
  return (
    <div className="reportgrid">
      <aside className="noprint">
        {coming.length > 0 && <><h2>On the way</h2><ul className="past coming">{coming.map((r) => <li key={r.id}><div>{r.test}<small>{stage[r.status]}{r.promisedAt && new Date(r.promisedAt) > new Date() ? `. Ready by ${clock(r.promisedAt)}` : r.promisedAt ? '. Taking longer than promised' : ''}{family && `. ${r.patient}`}</small></div></li>)}</ul></>}
        <h2>Reports</h2><ul className="past">{ready.map((r) => <li key={r.id}><button aria-current={r.id === id} onClick={() => setPicked(r.id)}>{r.test}<small>{fullDay(r.releasedAt!)}{family && `, ${r.patient}`}</small></button></li>)}</ul>
      </aside>
      {id ? <One key={id} id={id} /> : <div className="empty"><h1>Nothing is ready yet</h1><p className="how">We text you as soon as a report is released.</p></div>}
    </div>
  );
}

function One({ id }: { id: number }) {
  const { data, error, reload } = useData<Report>(`/reports/${id}`, ['report'], 600);
  const { busy, error: problem, run } = useAction();
  const toast = useToast();
  const [link, setLink] = useState<{ url: string; until: string } | null>(null);
  const share = () => run(async () => {
    const { token, expiresAt } = await post<{ token: string; expiresAt: string }>(`/reports/${id}/share`);
    const url = `${location.origin}/shared/${token}`;
    setLink({ url, until: expiresAt });
    await navigator.clipboard.writeText(url).then(() => toast('Link copied. Send it to your doctor.'), () => {});
  });
  if (!data) return error ? <Failed error={error.message} retry={reload} /> : <Opening>Opening your report</Opening>;
  return (
    <ReportSheet r={data}>
      <p className="sub">These numbers don't replace a doctor's advice. Ask yours what they mean for you.</p>
      <Problem text={problem} />
      <div className="row noprint"><button className="btn" onClick={() => print()}>Print or save as PDF</button><button className="btn ghost" disabled={busy} onClick={share}>Share with a doctor for 24 hours</button></div>
      {link && <label className="field noprint sharelink">Anyone with this link can read this one report until {day(link.until)}, {clock(link.until)}<input id="share-link" readOnly value={link.url} onFocus={(e) => e.target.select()} /></label>}
    </ReportSheet>
  );
}
