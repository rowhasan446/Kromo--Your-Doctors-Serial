'use client';
import { Opening } from '@/components/logo';
import { use } from 'react';
import { ReportSheet } from '@/components/report';
import { Page } from '@/components/shell';
import { useData } from '@/lib/api';
import type { Report } from '@/lib/types';

export default function Shared({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const { data, error } = useData<Report>(`/shared/${encodeURIComponent(token)}`);
  return <Page sheet="patient" place="Shared report">{data ? <ReportSheet r={data}><div className="row noprint"><button className="btn" onClick={() => print()}>Print or save as PDF</button></div></ReportSheet>
    : error ? <div className="empty"><h1>This link has run out</h1><p className="how">Shared links work for 24 hours. Ask the patient to send a new one.</p></div> : <Opening>Opening the report</Opening>}</Page>;
}
