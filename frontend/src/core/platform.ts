import type { Platform } from '@directlink/shared';
import { isNativeApp } from '../native/bridge.ts';

export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function detectPlatform(): Platform {
  if (isNativeApp()) return 'ios-app';
  if (isIOS()) return 'ios-web';
  if (typeof navigator !== 'undefined' && /Android/.test(navigator.userAgent)) return 'android-web';
  if (typeof navigator !== 'undefined') return 'desktop-web';
  return 'unknown';
}

export function defaultDeviceName(): string {
  const p = detectPlatform();
  if (p === 'ios-app' || p === 'ios-web') return /iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone';
  if (p === 'android-web') return 'Android';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'PC Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Dispositivo';
}

export const platformLabel: Record<Platform, string> = {
  'ios-app': 'App iOS',
  'ios-web': 'Safari iOS',
  'android-web': 'Android',
  'desktop-web': 'Navegador',
  unknown: 'Desconhecido',
};

/** What the current runtime can do — used to pick storage and to show honest warnings. */
export interface Capabilities {
  native: boolean;
  opfsWritable: boolean;
  webShareFiles: boolean;
  camera: boolean;
  clipboardRead: boolean;
}

export async function detectCapabilities(): Promise<Capabilities> {
  let opfsWritable = false;
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (root) {
      const h = await root.getFileHandle('.dl-probe', { create: true });
      opfsWritable = typeof (h as FileSystemFileHandle & { createWritable?: unknown }).createWritable === 'function';
      await root.removeEntry('.dl-probe').catch(() => {});
    }
  } catch {
    opfsWritable = false;
  }
  let webShareFiles = false;
  try {
    webShareFiles = !!navigator.canShare?.({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] });
  } catch {
    webShareFiles = false;
  }
  return {
    native: isNativeApp(),
    opfsWritable,
    webShareFiles,
    camera: !!navigator.mediaDevices?.getUserMedia,
    clipboardRead: !!navigator.clipboard?.readText,
  };
}
