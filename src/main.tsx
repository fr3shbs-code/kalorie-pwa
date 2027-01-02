import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/ecosystem-tokens.css';
import './styles/app.css';
import { initEcosystemTheme } from './ui/EcoAppSwitcher';
import { ErrorBoundary } from './ui/ErrorBoundary';

initEcosystemTheme('kalorie');

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    const notifyUpdate = (reg: ServiceWorkerRegistration) => {
      if (!reg.waiting) return;
      window.dispatchEvent(new CustomEvent('kalorie-sw-update', { detail: { registration: reg } }));
    };

    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      if ((window as { __kalorieUserSwReload?: boolean }).__kalorieUserSwReload) {
        reloaded = true;
        window.location.reload();
      }
    });

    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' })
      .then((reg) => {
        notifyUpdate(reg);
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              notifyUpdate(reg);
            }
          });
        });
        void reg.update().catch(() => {});
        const triggerUpdate = () => {
          if (navigator.onLine) void reg.update().catch(() => {});
        };
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') triggerUpdate();
        });
        window.addEventListener('online', triggerUpdate);
      })
      .catch(() => {});
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
