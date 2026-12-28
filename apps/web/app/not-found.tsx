import Link from 'next/link';
import { Page } from '@/components/shell';

export default function NotFound() {
  return <Page sheet="patient"><div className="empty"><h1>There is nothing at this address</h1><Link className="btn" href="/">See who is sitting today</Link></div></Page>;
}
