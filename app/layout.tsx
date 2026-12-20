import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Placement Proof — Decide eligibility. Cite only the records that prove it.',
  description:
    'Placement Proof turns campus placement policy packets into an eligibility decision and the smallest set of records that proves it.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="font-sans">{children}</body>
    </html>
  );
}
