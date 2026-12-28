import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Providers } from '@/components/shell';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Kromo', template: '%s, Kromo' },
  description: 'Book a doctor, follow your serial from anywhere and read your test reports.',
};
export const viewport: Viewport = { themeColor: '#f5efe3' };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><Providers>{children}</Providers></body></html>;
}
