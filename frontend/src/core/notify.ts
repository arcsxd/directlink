// System notifications for things that arrive while the app is in the background.
// They are local notifications raised by the running page/app: once iOS suspends
// the app (seconds for a Home Screen web app, ~30 s for the native app) nothing
// arrives anymore, because the connection is direct between the devices.
import { callNative, isNativeApp } from '../native/bridge.ts';

export type NotifyPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export function notifySupported(): boolean {
  return isNativeApp() || (typeof Notification !== 'undefined' && typeof navigator !== 'undefined' && 'serviceWorker' in navigator);
}

/** Current permission; with `request`, asks the user (must run inside a tap). */
export async function notifyPermission(request = false): Promise<NotifyPermission> {
  if (isNativeApp()) return callNative('notify.permission', { request }).catch(() => 'unsupported' as const);
  if (!notifySupported()) return 'unsupported';
  if (request && Notification.permission === 'default') {
    try {
      return await Notification.requestPermission();
    } catch {
      return 'denied';
    }
  }
  return Notification.permission;
}

export function appInBackground(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export async function showNotification(title: string, body: string, tag: string): Promise<void> {
  if (isNativeApp()) {
    await callNative('notify.show', { title: title.slice(0, 120), body: body.slice(0, 400), tag }).catch(() => {});
    return;
  }
  if (!notifySupported() || Notification.permission !== 'granted') return;
  const opts: NotificationOptions = { body, tag, icon: `${import.meta.env.BASE_URL}icon-192.png` };
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) {
      await reg.showNotification(title, opts);
      return;
    }
  } catch {
    /* fall through */
  }
  try {
    new Notification(title, opts);
  } catch {
    /* iOS only allows notifications through the service worker */
  }
}
