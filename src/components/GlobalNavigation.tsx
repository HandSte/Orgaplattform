'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase-browser';

const OFFLINE_SIMULATION_KEY = 'essentia.simulateOffline';
function isOfflineSimulationEnabled() {
  try { return window.localStorage.getItem(OFFLINE_SIMULATION_KEY) === 'true'; } catch { return false; }
}

const items = [
  ['Übersicht', '/', '⌂'],
  ['Meine Boards', '/boards', '▦'],
  ['Aufgaben', '/tasks', '☑'],
  ['Team', '/team', '♙'],
  ['Kalender', '/calendar', '□'],
  ['Dokumente', '/documents', '▤'],
  ['Einstellungen', '/settings', '⚙'],
] as const;

export default function GlobalNavigation() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [mobileVisible, setMobileVisible] = useState(false);
  const [offlineSimulation, setOfflineSimulation] = useState(false);

  useEffect(() => {
    try { setOfflineSimulation(isOfflineSimulationEnabled()); } catch {}
    const originalFetch = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      if (isOfflineSimulationEnabled()) {
        const rawUrl = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
        try {
          if (new URL(rawUrl, window.location.href).hostname.endsWith('.supabase.co')) {
            return Promise.reject(new TypeError('Essentia: Offline-Modus ist aktiviert.'));
          }
        } catch {}
      }
      return originalFetch(input, init);
    }) as typeof window.fetch;
    return () => { window.fetch = originalFetch; };
  }, []);

  function toggleOfflineSimulation() {
    const next = !offlineSimulation;
    try { window.localStorage.setItem(OFFLINE_SIMULATION_KEY, String(next)); } catch {}
    setOfflineSimulation(next);
    if (next) {
      try { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); } catch {}
      void supabase?.realtime.disconnect();
      window.dispatchEvent(new Event('offline'));
    } else {
      try { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true }); } catch {}
      void supabase?.realtime.connect();
      window.dispatchEvent(new Event('online'));
    }
  }

  useEffect(() => {
    const sync = () => {
      const path = window.location.pathname;
      const hasShell = !!document.querySelector('.shell');
      setMobileVisible(hasShell);
      document.querySelectorAll<HTMLElement>('.sidebar nav').forEach((nav) => {
        const signature = `${path}|${items.map(([label, href]) => `${label}:${href}`).join('|')}`;
        if (nav.dataset.globalNavigation === signature) return;
        nav.dataset.globalNavigation = signature;
        nav.replaceChildren();
        for (const [label, href, icon] of items) {
          const link = document.createElement('a');
          link.href = href;
          link.className = path === href ? 'active' : '';
          if (link.className) link.setAttribute('aria-current', 'page');
          const iconNode = document.createElement('span');
          iconNode.className = 'menu-icon';
          iconNode.setAttribute('aria-hidden', 'true');
          iconNode.textContent = icon;
          link.append(iconNode, document.createTextNode(label));
          nav.appendChild(link);
        }
      });
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    const onResize = () => {
      if (window.innerWidth > 700) setMobileOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [mobileOpen]);

  const path = typeof window !== 'undefined' ? window.location.pathname : '/';

  return (
    <>
      <div role="group" aria-label="Offline-Modus testen" style={{ position: 'fixed', right: 18, bottom: 18, zIndex: 2147483647, display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12, border: `2px solid ${offlineSimulation ? '#c2410c' : '#526b55'}`, background: offlineSimulation ? '#fff7ed' : '#ffffff', color: offlineSimulation ? '#9a3412' : '#263b2b', boxShadow: '0 6px 24px rgba(0,0,0,.22)', fontSize: 13, fontWeight: 650 }}>
        <span aria-hidden="true" style={{ width: 9, height: 9, flex: '0 0 9px', borderRadius: 99, background: offlineSimulation ? '#c2410c' : '#16a34a' }} />
        <span aria-live="polite">{offlineSimulation ? 'Offline-Modus aktiv' : 'Online verbunden'}</span>
        <button type="button" onClick={toggleOfflineSimulation} aria-pressed={offlineSimulation} style={{ border: 0, borderRadius: 8, padding: '9px 12px', background: offlineSimulation ? '#c2410c' : '#526b55', color: '#fff', fontWeight: 750, cursor: 'pointer', whiteSpace: 'nowrap' }}>
          {offlineSimulation ? 'Online aktivieren' : 'Offline-Modus testen'}
        </button>
      </div>
      {mobileVisible && <div className={mobileOpen ? 'mobile-navigation mobile-navigation-open' : 'mobile-navigation'}>
      <button
        type="button"
        className="mobile-menu-toggle"
        aria-label={mobileOpen ? 'Menü schließen' : 'Menü öffnen'}
        aria-expanded={mobileOpen}
        aria-controls="mobile-navigation-panel"
        onClick={() => setMobileOpen((open) => !open)}
      >
        <span aria-hidden="true" className="mobile-menu-icon"><i></i><i></i><i></i></span>
        <span className="mobile-menu-label">Menü</span>
      </button>

      {mobileOpen && <button type="button" className="mobile-navigation-backdrop" aria-label="Menü schließen" onClick={() => setMobileOpen(false)} />}

      <aside id="mobile-navigation-panel" className="mobile-navigation-panel" aria-hidden={!mobileOpen}>
        <div className="mobile-navigation-head">
          <div>
            <p className="eyebrow">Essentia</p>
            <strong>Navigation</strong>
          </div>
          <button type="button" className="mobile-navigation-close" aria-label="Menü schließen" onClick={() => setMobileOpen(false)}>×</button>
        </div>
        <nav>
          {items.map(([label, href, icon]) => (
            <a
              key={href}
              href={href}
              className={path === href ? 'active' : ''}
              aria-current={path === href ? 'page' : undefined}
              onClick={() => setMobileOpen(false)}
            >
              <span className="menu-icon" aria-hidden="true">{icon}</span>
              <span>{label}</span>
            </a>
          ))}
        </nav>
      </aside>
      </div>}
    </>
  );
}
