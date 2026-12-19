import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Context War: Campus Placement Qualification Agent',
  description:
    'A campus placement agent that decides qualification and cites the smallest set of records that proves it.',
  metadataBase: new URL('http://localhost:3000'),
  openGraph: {
    images: [
      {
        url: 'https://bolt.new/static/og_default.png',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    images: ['https://bolt.new/static/og_default.png'],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}
