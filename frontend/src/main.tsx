import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { isNativeApp } from './native/bridge.ts';
import './styles/index.css';

// No zoom. iOS ignores user-scalable=no in Safari tabs, so pinch gestures are
// cancelled here as well (honoured in Safari and in the home-screen app).
for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener(
  'touchmove',
  (e) => {
    if (e.touches.length > 1) e.preventDefault();
  },
  { passive: false },
);
// iOS only applies :active (button press feedback) when a touch listener exists.
document.addEventListener('touchstart', () => {}, { passive: true });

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
