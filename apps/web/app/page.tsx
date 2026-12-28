'use client';
import { useState } from 'react';
import { Failed, Page, useMe, useToast } from '@/components/shell';
import { Ticket } from '@/components/ticket';
import { post, say, useData } from '@/lib/api';
import { addDays, bare, clock, day as sayDay, isoDay, noon, partOfDay, plural, roughly, taka } from '@/lib/format';
import type { DoctorDay, Hold } from '@/lib/types';

type Time = { sittingId: number; serial: number; at: string };

export default function Book() {
  const { me } = useMe();
  const toast = useToast();
  const today = isoDay();
  const [day, setDay] = useState(today);
  const [branch, setBranch] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const branches = useData<{ id: number; name: string }[]>('/branches');
  const { data, error, reload } = useData<DoctorDay[]>(`/doctors?date=${day}`, ['sitting']);

  const list = data?.map((d) => ({ ...d, sittings: d.sittings.filter((s) => !branch || s.branchId === branch) }))
    .filter((d) => (!branch || d.sittings.length || d.next?.branch === branches.data?.find((b) => b.id === branch)?.name) && `${d.name} ${d.specialty}`.toLowerCase().includes(q.trim().toLowerCase()));

  const pick = async (t: Time) => {
    if (me?.user && me.user.role !== 'patient') return toast('Staff add patients from the front desk.');
    const key = `${t.sittingId}:${t.serial}`;
    if (hold && picked === key) return;
    setPicked(key);
    if (hold) await letGo(hold);
    setHold(null);
    try { setHold(await post<Hold>('/holds', { sittingId: t.sittingId, serial: t.serial })); }
    catch (e) { setPicked(null); toast(say(e)); void reload(); }
  };
  const close = () => { setHold(null); setPicked(null); void reload(); };

  return (
    <Page sheet="patient" place={branches.data?.map((b) => b.name).join(', ').replace(/, ([^,]*)$/, ' and $1')}>
      <div className="bookhead">
        <div><h1>{day === today ? 'Who is sitting today' : `Who is sitting on ${sayDay(noon(day)).split(' ')[0]!.replace(',', '')}`}</h1><p className="how">Pick a time to book it. We hold it for 5 minutes while you confirm.</p></div>
        <div className="days" role="group" aria-label="Day">{[0, 1, 2, 3, 4, 5].map((n) => {
          const d = addDays(today, n), [name, date] = sayDay(noon(d)).replace(',', '').split(' ');
          return <button key={d} aria-pressed={d === day} aria-label={sayDay(noon(d))} onClick={() => { if (hold) void letGo(hold); close(); setDay(d); }}>{name!.slice(0, 3)}<b>{date}</b></button>;
        })}</div>
      </div>
      <div className="filters">
        <div className="seg" role="group" aria-label="Branch">{[{ id: null, name: 'All branches' }, ...(branches.data ?? [])].map((b) => <button key={b.id ?? 0} aria-pressed={branch === b.id} onClick={() => setBranch(b.id)}>{b.name}</button>)}</div>
        <label className="find"><span>Find</span><input id="find-doctor" type="search" placeholder="Doctor or specialty" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></label>
      </div>
      {error && !data ? <Failed error={error.message} retry={reload} /> : !list ? <Waiting /> : list.length === 0 ? <p className="how">No doctor matches that. Try a specialty, such as Medicine.</p> :
        <div className="docs">{list.map((d) => <Doctor key={d.id} d={d} today={day === today} picked={picked} pick={pick} />)}</div>}
      {hold && <Ticket key={hold.id} hold={hold} close={close} release={() => { void letGo(hold); close(); }} />}
    </Page>
  );
}

const letGo = (h: Hold) => import('@/lib/api').then(({ call }) => call(`/holds/${h.id}`, 'DELETE', { token: h.token }, true)).catch(() => {});

function Doctor({ d, today, picked, pick }: { d: DoctorDay; today: boolean; picked: string | null; pick: (t: Time) => void }) {
  const [all, setAll] = useState<string[]>([]);
  const sitting = d.sittings.filter((s) => !s.cancelled);
  const open = sitting.flatMap((s) => s.open.map((o) => ({ ...o, sittingId: s.id })));
  const parts = [...new Set(open.map((o) => partOfDay(o.at)))].map((name) => [name, open.filter((o) => partOfDay(o.at) === name)] as const);
  const ahead = sitting.filter((s) => new Date(s.endsAt) > new Date());
  const place = ahead[0] ?? sitting[0] ?? d.next;
  const next = d.next && <>Next sitting is {sayDay(d.next.at)} at {clock(d.next.at)}, {d.next.branch}.</>;
  return (
    <div className="doc">
      <div><h2>{d.name}</h2><p>{d.specialty}{place && <><br />{place.branch}, room {place.room}</>}{ahead.length > 0 && <><br />Sits {ahead.map((s) => `${roughly(s.startsAt)} to ${roughly(s.endsAt)}`).join(', ')}</>}</p></div>
      {open.length ? <div className="times">{parts.map(([name, times]) => {
        const shown = all.includes(name) ? times : times.slice(0, 6);
        return <div className="part" key={name}><span>{name}</span><div>
          {shown.map((t) => { const key = `${t.sittingId}:${t.serial}`; return <button key={key} className={picked === key ? 'time on' : 'time'} aria-pressed={picked === key} aria-label={`Book ${d.name} at ${clock(t.at)}`} onClick={() => pick(t)}>{bare(t.at)}</button>; })}
          {times.length > shown.length && <button className="more" onClick={() => setAll([...all, name])}>{times.length - shown.length} more</button>}
        </div></div>;
      })}</div> : <p className="away"><b>{ahead.length ? 'Fully booked.' : today ? 'No more times today.' : 'Not sitting this day.'}</b> {next}</p>}
      <div className="fee">{taka(d.fee)}<small>{open.length > 0 && `${plural(open.length, 'time')} open`}</small></div>
    </div>
  );
}

function Waiting() {
  return <div className="docs" aria-label="Loading doctors" aria-busy="true">{[0, 1, 2, 3].map((i) => <div className="doc ghosted" key={i}><div><i style={{ width: 170, height: 20 }} /><i style={{ width: 110 }} /></div><div><i style={{ width: '70%', height: 44 }} /></div><div /></div>)}</div>;
}
