import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { isNativeApp } from './native/bridge.ts';
import './styles/index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
// The React tree now owns the screen (boot/fatal states included): drop the static guard.
(window as Window & { __dlBooted?: () => void }).__dlBooted?.();

// PWA: offline app shell. Not used inside the iOS app (assets are bundled there).
if ('serviceWorker' in navigator && import.meta.env.PROD && !isNativeApp() && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  });
}
