'use client';
import { Page } from '@/components/shell';

export default function Broken({ reset }: { reset: () => void }) {
  return <Page sheet="patient"><div className="empty"><h1>This page stopped working</h1><p className="how">Nothing you saved is lost.</p><button className="btn" onClick={reset}>Load it again</button></div></Page>;
}
