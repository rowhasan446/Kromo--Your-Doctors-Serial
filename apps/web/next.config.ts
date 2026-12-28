import type { NextConfig } from 'next';

// The browser only ever talks to this site. /api is passed on to the API server, so the
// session cookie stays first-party and no cross-site access has to be opened.
const api = process.env.API_URL ?? 'http://localhost:4000';

const config: NextConfig = {
  poweredByHeader: false,
  devIndicators: false,
  agentRules: false,
  rewrites: async () => [{ source: '/api/:path*', destination: `${api}/api/:path*` }],
  headers: async () => [{ source: '/:path*', headers: [
    { key: 'X-Frame-Options', value: 'DENY' }, { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'Referrer-Policy', value: 'same-origin' },
  ] }],
};
export default config;
