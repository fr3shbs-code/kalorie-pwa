import React, { useEffect, useRef, useState } from 'react';

type EcoAppKey = 'kalorie' | 'forma' | 'sejf' | 'hub';

const ECO_APPS: Array<{
  key: EcoAppKey;
  name: string;
  letter: string;
  gradient: string;
  accent: string;
  urlStorageKey: string;
  defaultUrl: string;
}> = [
  { key: 'kalorie', name: 'Kalorie', letter: 'K', gradient: 'linear-gradient(135deg, #00A991, #0A2540)', accent: '#00A991', urlStorageKey: 'eco_url_kalorie', defaultUrl: 'https://kalorie-pwa-845904636347.europe-west3.run.app' },
  { key: 'forma', name: 'Forma', letter: 'F', gradient: 'linear-gradient(135deg, #0073E6, #0A2540)', accent: '#0073E6', urlStorageKey: 'eco_url_forma', defaultUrl: 'https://forma-pwa-845904636347.europe-west3.run.app' },
  { key: 'sejf', name: 'Sejf', letter: 'S', gradient: 'linear-gradient(135deg, #635BFF, #0A2540)', accent: '#635BFF', urlStorageKey: 'eco_url_sejf', defaultUrl: 'https://sejf-finansowy-845904636347.europe-west3.run.app' },
  { key: 'hub', name: 'Samopoczucie', letter: 'E', gradient: 'linear-gradient(135deg, #7A73FF, #161842)', accent: '#7A73FF', urlStorageKey: 'eco_url_hub', defaultUrl: 'https://ecosystem-hub-845904636347.europe-west3.run.app' },
];

const THEME_KEY = 'eco_theme';

function safeGetStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, val: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
  } catch {
    // ignore storage errors in private/restricted mode
  }
}

function syncThemeColorMeta(theme: 'light' | 'dark'): void {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    meta.content = theme === 'dark' ? '#071321' : '#F6F9FC';
  }
}

export function initEcosystemTheme(appKey: EcoAppKey): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.app = appKey;
  const saved = safeGetStorage(THEME_KEY);
  const theme: 'light' | 'dark' = saved === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  syncThemeColorMeta(theme);
}

export const EcoAppSwitcher: React.FC<{ currentApp: EcoAppKey }> = ({ currentApp }) => {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  );
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, [open]);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    syncThemeColorMeta(next);
    safeSetStorage(THEME_KEY, next);
  };

  return (
    <div ref={wrapRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Przełącz aplikację"
        aria-expanded={open}
        aria-haspopup="menu"
        title="Aplikacje ekosystemu"
        style={{
          width: 36,
          height: 36,
          borderRadius: 9999,
          border: '1px solid var(--eco-border)',
          background: 'var(--eco-surface-interactive)',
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
            top: 44,
            right: 0,
            zIndex: 90,
            width: 264,
            padding: 14,
            borderRadius: 20,
            background: 'var(--eco-surface)',
            border: '1px solid var(--eco-border-strong)',
            boxShadow: '0 18px 42px -12px rgba(10,37,64,0.34)',
          }}
        >
          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: '0.04em',
              textTransform: 'uppercase',
              color: 'var(--eco-text-muted)',
              marginBottom: 10,
            }}
          >
            Ekosystem
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {ECO_APPS.map((app) => {
              const isCurrent = app.key === currentApp;
              const url = safeGetStorage(app.urlStorageKey) || app.defaultUrl;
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
                    gap: 6,
                    padding: '10px 8px',
                    borderRadius: 14,
                    border: isCurrent ? `1px solid ${app.accent}` : '1px solid var(--eco-border)',
                    background: isCurrent ? 'var(--eco-accent-soft)' : 'var(--eco-surface-elevated)',
                    color: 'var(--eco-text)',
                    cursor: isCurrent || url ? 'pointer' : 'default',
                  }}
                >
                  <span
                    style={{
                      width: 32,
                      height: 32,
                      borderRadius: 10,
                      background: app.gradient,
                      color: '#FFFFFF',
                      fontWeight: 700,
                      fontSize: 13,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    {app.letter}
                  </span>
                  <span style={{ fontSize: 12, fontWeight: 600, lineHeight: 1 }}>{app.name}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            style={{
              marginTop: 10,
              width: '100%',
              minHeight: 38,
              padding: '8px 12px',
              borderRadius: 12,
              border: '1px solid var(--eco-border)',
              background: 'var(--eco-surface-interactive)',
              color: 'var(--eco-text)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Motyw: {theme === 'dark' ? 'Ciemny' : 'Jasny'} · zmień
          </button>
        </div>
      )}
    </div>
  );
};
