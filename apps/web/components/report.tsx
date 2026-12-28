'use client';
import { clock, fullDay, shortDay } from '@/lib/format';
import type { Report, Value } from '@/lib/types';

const off = (v: { value: number; low: number; high: number }) => (v.value > v.high ? 1 : v.value < v.low ? -1 : 0);

/** One plain sentence about the most out-of-range value. It describes the number and doesn't diagnose. */
export function headline(values: Value[]) {
  const odd = values.filter(off).map((v) => ({ v, by: off(v) > 0 ? (v.value - v.high) / v.high : (v.low - v.value) / v.low })).sort((a, b) => b.by - a.by)[0]?.v;
  if (!odd) return values.length === 1 ? `${values[0]!.name} is in the healthy range` : 'Everything is in the healthy range';
  const side = off(odd), word = side > 0 ? 'high' : 'low';
  if (odd.previous === null) return `${odd.name} is ${word}`;
  if (off({ ...odd, value: odd.previous }) !== side) return `${odd.name} is ${word}, and wasn't before`;
  const moved = (odd.value - odd.previous) * side;
  return `${odd.name} is still ${word}${moved < 0 ? ', but improving' : moved > 0 ? ', and further out than before' : ''}`;
}

export function ReportSheet({ r, children }: { r: Report; children?: React.ReactNode }) {
  return (
    <article className="report">
      <h1>{headline(r.values)}</h1>
      <p className="sub">{r.test} for {r.patient} ({r.patientCode}), sample {r.code} taken {fullDay(r.collectedAt)} at {r.branch}. Released by {r.releasedBy}, {shortDay(r.releasedAt)}, {clock(r.releasedAt)}.</p>
      {r.correction && <p className="fixed">This report was corrected. {r.correction}.</p>}
      <div className="results">{r.values.map((v) => {
        const side = off(v), x = (n: number) => `${Math.min(100, (n / v.scaleMax) * 100)}%`;
        return <div className={side ? 'res hi' : 'res'} key={v.name}>
          <b>{v.name}<small>{side > 0 ? `High, should be under ${v.high}` : side < 0 ? `Low, should be over ${v.low}` : 'In the healthy range'}</small></b>
          <span className="v">{v.value} <small>{v.unit}</small></span>
          <div className="scale" role="img" aria-label={`Healthy range ${v.low} to ${v.high}, now ${v.value}${v.previous === null ? '' : `, before ${v.previous}`}`}>
            <span className="band" style={{ left: x(v.low), width: `${((v.high - v.low) / v.scaleMax) * 100}%` }} />
            {v.previous !== null && <i className="o" style={{ left: x(v.previous) }} />}<i className="m" style={{ left: x(v.value) }} />
            <small style={{ left: x(v.low) }}>{v.low}</small><small style={{ left: x(v.high) }}>{v.high}</small>
          </div>
        </div>;
      })}</div>
      <p className="key"><span className="k band" />Healthy range <span className="k now" />Result now {r.previousAt && <><span className="k was" />Result on {fullDay(r.previousAt)}</>}</p>
      {children}
    </article>
  );
}
