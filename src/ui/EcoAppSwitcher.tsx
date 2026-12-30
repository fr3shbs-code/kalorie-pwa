import React, { useEffect, useRef, useState } from 'react';

type EcoAppKey = 'kalorie' | 'forma' | 'sejf' | 'hub';

const ECO_APPS: Array<{
  key: EcoAppKey;
  name: string;
  sub: string;
  letter: string;
  accent: string;
  urlStorageKey: string;
  defaultUrl: string;
}> = [
  { key: 'kalorie', name: 'Kalorie', sub: 'Dieta i energia', letter: 'K', accent: '#34d399', urlStorageKey: 'eco_url_kalorie', defaultUrl: 'https://kalorie-pwa-845904636347.europe-west3.run.app' },
  { key: 'forma', name: 'Forma', sub: 'Trening i sen', letter: 'F', accent: '#38bdf8', urlStorageKey: 'eco_url_forma', defaultUrl: 'https://forma-pwa-845904636347.europe-west3.run.app' },
  { key: 'sejf', name: 'Sejf', sub: 'Budżet i promocje', letter: 'S', accent: '#f59e0b', urlStorageKey: 'eco_url_sejf', defaultUrl: 'https://sejf-finansowy-845904636347.europe-west3.run.app' },
  { key: 'hub', name: 'Samopoczucie', sub: 'Nastrój i tło', letter: 'E', accent: '#818cf8', urlStorageKey: 'eco_url_hub', defaultUrl: 'https://ecosystem-hub-845904636347.europe-west3.run.app' },
];

const THEME_KEY = 'eco_theme';

export function initEcosystemTheme(appKey: EcoAppKey): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.app = appKey;
  const saved = localStorage.getItem(THEME_KEY);
  document.documentElement.dataset.theme = saved === 'light' ? 'light' : 'dark';
}

export const EcoAppSwitcher: React.FC<{ currentApp: EcoAppKey }> = ({ currentApp }) => {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
  );
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [open]);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    localStorage.setItem(THEME_KEY, next);
  };

  return (
    <div ref={wrapRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Przełącz aplikację ekosystemu"
        title="Aplikacje PersonalEcosystem"
        style={{
          width: 34,
          height: 34,
          borderRadius: 9999,
          border: '1px solid var(--eco-border)',
          background: 'var(--eco-surface-elevated)',
          color: 'var(--eco-text)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
        }}
      >
        <span className="eco-waffle-grid" aria-hidden="true">
          {Array.from({ length: 9 }).map((_, i) => (
            <span key={i} />
          ))}
        </span>
      </button>

      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute',
            top: 42,
            right: 0,
            zIndex: 90,
            width: 236,
            padding: 12,
            borderRadius: 20,
            background: 'var(--eco-surface)',
            border: '1px solid var(--eco-border-strong)',
            boxShadow: '0 18px 42px rgba(0,0,0,0.45)',
          }}
        >
          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--eco-text-secondary)', marginBottom: 8 }}>
            PersonalEcosystem
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {ECO_APPS.map((app) => {
              const isCurrent = app.key === currentApp;
              const url = (typeof localStorage !== 'undefined' && localStorage.getItem(app.urlStorageKey)) || app.defaultUrl;
              return (
                <button
                  key={app.key}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    if (!isCurrent && url) window.location.href = url;
                  }}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 4,
                    padding: '10px 6px',
                    borderRadius: 14,
                    border: isCurrent ? `1px solid ${app.accent}` : '1px solid var(--eco-border)',
                    background: isCurrent ? 'var(--eco-accent-soft)' : 'var(--eco-surface-elevated)',
                    color: 'var(--eco-text)',
                    cursor: isCurrent || url ? 'pointer' : 'default',
                  }}
                >
                  <span
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 10,
                      background: app.accent,
                      color: '#0a0c10',
                      fontWeight: 800,
                      fontSize: 13,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {app.letter}
                  </span>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>{app.name}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            style={{
              marginTop: 8,
              width: '100%',
              padding: '7px 10px',
              borderRadius: 12,
              border: '1px solid var(--eco-border)',
              background: 'var(--eco-surface-elevated)',
              color: 'var(--eco-text)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Motyw: {theme === 'dark' ? 'Dark OLED' : 'Jasny'} (zmień)
          </button>
        </div>
      )}
    </div>
  );
};
