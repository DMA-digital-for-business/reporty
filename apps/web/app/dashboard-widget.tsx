'use client';

import { useSelectedLayoutSegment } from 'next/navigation';
import Script from 'next/script';

export function DashboardWidget() {
  const segment = useSelectedLayoutSegment();
  if (segment === 'preview') return null;
  return <Script
    src="https://reporty-extension.vercel.app/widget/reporty.js"
    data-reporty="54dadc65-faee-44d8-a633-301668ffe30b"
    strategy="afterInteractive"
    defer
  />;
}
