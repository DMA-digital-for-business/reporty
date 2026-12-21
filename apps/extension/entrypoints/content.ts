import { initializeTheme } from '@/lib/theme';
import { shadowStyles } from '@/lib/shadow-styles';
import { ToastProvider } from '@/components/ui/toast';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { apiOrigin, type Site, type Environment } from '@/lib/session';
import { activateExtensionPanel, watchWidget } from '@/lib/review-panel';
import { ReviewOverlay } from '@/components/review-overlay';
import css from '@/entrypoints/popup/style.css?inline';
import { isPageActive, subscribePageActivity } from '@reporty/shared';

export default defineContentScript({
  matches: [], registration: 'runtime',
  main(ctx) {
    if (location.origin === apiOrigin && /^\/preview(?:\/|$)/.test(location.pathname)) return;
    if (document.getElementById('reporty-overlay')) return;
    const host = document.createElement('div'); host.id = 'reporty-overlay';
    host.dataset.active = 'false';
    host.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;font:14px/1.5 system-ui,sans-serif!important;direction:ltr!important;color-scheme:light!important';
    document.documentElement.append(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = shadowStyles(css);
    const mount = document.createElement('div'); shadow.append(style, mount);
    const root = createRoot(mount);
    let disposed = false;
    let refreshVersion = 0;
    let pending = false;
    type Review = { site: Site; environment: Environment };
    let current: Review | null = null;
    function renderReview(data: Review | null) {
      current = data;
      const active = activateExtensionPanel(host, data?.environment.id);
      root.render(active && data ? React.createElement(ToastProvider, { children: React.createElement(ReviewOverlay, {
        ...data, host,
        onOpenDashboard: async () => {
          const response = await browser.runtime.sendMessage({ type: 'REPORTY_PREVIEW', environmentId: data.environment.id });
          if (!response?.ok) throw new Error(response?.error ?? 'Dashboard non disponibile.');
        },
        onHiddenChange: async hidden => {
          const response = await browser.runtime.sendMessage({ type: 'REPORTY_VISIBILITY', environmentId: data.environment.id, hidden });
          if (!response?.ok) throw new Error(response?.error ?? 'Visibilità non aggiornata.');
          if (!disposed) renderReview({ ...data, site: response.data as Site });
        },
        onPositionChange: async position => {
          const response = await browser.runtime.sendMessage({ type: 'REPORTY_POSITION', environmentId: data.environment.id, position });
          if (!response?.ok) throw new Error(response?.error ?? 'Posizione non aggiornata.');
          if (!disposed) renderReview({ ...data, site: response.data as Site });
        },
      }) }) : null);
    }
    async function refresh() {
      await themeReady;
      if (disposed || !isPageActive()) return;
      const version = ++refreshVersion;
      try {
        const response = await browser.runtime.sendMessage({ type: 'REPORTY_PAGE' });
        if (disposed || version !== refreshVersion) return;
        const data = response?.ok ? response.data as Review | null : null;
        renderReview(data);
      } catch { if (!disposed && version === refreshVersion) renderReview(null); }
    }
    const themeReady = initializeTheme(host);
    const stopWidget = watchWidget(() => renderReview(current));
    async function update() {
      if (disposed || pending || !isPageActive()) return;
      pending = true;
      try { await refresh(); } finally { pending = false; }
    }
    void update();
    const timer = setInterval(() => void update(), 30000);
    const stopActivity = subscribePageActivity(() => { void update(); });
    const listener = (message: { type?: string }, _sender: unknown, sendResponse: (response: { ok: boolean }) => void) => {
      if (message.type !== 'REPORTY_REFRESH') return;
      void refresh().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
      return true;
    };
    browser.runtime.onMessage.addListener(listener);
    ctx.onInvalidated(() => {
      disposed = true;
      clearInterval(timer);
      stopActivity();
      stopWidget();
      browser.runtime.onMessage.removeListener(listener);
      root.unmount();
      void themeReady.then(cleanup => cleanup());
      host.remove();
      activateExtensionPanel(host);
    });
  },
});
