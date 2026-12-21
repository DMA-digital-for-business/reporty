'use client';

import { useEffect, useRef, useState } from 'react';
import { isUuid } from '@reporty/shared';
import PreviewLoading from './loading';
import { PreviewUnavailable } from './unavailable';

export default function StartPreview() {
  const started = useRef(false);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // The short-lived code never reaches URL logs, referrers or the final address.
    const code = window.location.hash.slice(1);
    if (code) window.history.replaceState(window.history.state, '', '/preview');
    async function redeem() {
      if (!/^[0-9a-f]{64}$/.test(code)) return setUnavailable(true);
      const response = await fetch('/preview/redeem', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      const { id } = await response.json();
      if (response.ok && isUuid(id)) window.location.replace(`/preview/${id}`);
      else setUnavailable(true);
    }
    void redeem().catch(() => setUnavailable(true));
  }, []);
  return unavailable ? <PreviewUnavailable /> : <PreviewLoading />;
}
