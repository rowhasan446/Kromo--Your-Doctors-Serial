import type { MetadataRoute } from 'next';

/** Lets people add Kromo to their home screen, where it opens full screen like any other app. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Kromo', short_name: 'Kromo', description: 'Book a doctor, follow your serial and read your reports.',
    start_url: '/', display: 'standalone', orientation: 'portrait', background_color: '#f5efe3', theme_color: '#12372f',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
