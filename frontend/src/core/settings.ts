import { DEFAULTS, type IceServerConfig } from '@directlink/shared';
import { defaultDeviceName } from './platform.ts';

export type Theme = 'system' | 'light' | 'dark';

export interface Settings {
  deviceName: string;
  /** Empty = use the build default. */
  signalingUrl: string;
  chunkSize: number;
  theme: Theme;
  keepAwake: boolean;
  /** Extra ICE servers (JSON) — appended to the ones provided by the signaling server. */
  extraIce: string;
  /** Accept incoming messages and files without asking (the pairing is the consent). */
  autoAccept: boolean;
  /** Show a system notification when something arrives while the app is in the background. */
  notify: boolean;
}

const KEY = 'directlink.settings.v1';

export function defaultSignalingUrl(): string {
  const fromEnv = import.meta.env.VITE_SIGNALING_URL;
  if (fromEnv) return fromEnv;
  if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.hostname}:8787`;
  }
  return 'ws://localhost:8787';
}

export function loadSettings(): Settings {
  const base: Settings = {
    deviceName: defaultDeviceName(),
    signalingUrl: '',
    chunkSize: DEFAULTS.chunkSize,
    theme: 'system',
    keepAwake: true,
    extraIce: '',
    autoAccept: true,
    notify: false,
  };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...base, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    /* ignore */
  }
  return base;
}

export function saveSettings(s: Settings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage may be unavailable (private mode) */
  }
}

export function effectiveSignalingUrl(s: Settings): string {
  return s.signalingUrl.trim() || defaultSignalingUrl();
}

export function parseExtraIce(s: Settings): IceServerConfig[] {
  const raw = s.extraIce.trim() || import.meta.env.VITE_ICE_SERVERS || '';
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as IceServerConfig[]).filter((x) => x && (typeof x.urls === 'string' || Array.isArray(x.urls))) : [];
  } catch {
    return [];
  }
}

export function clampChunk(n: number): number {
  return Math.min(DEFAULTS.maxChunkSize, Math.max(DEFAULTS.minChunkSize, Math.round(n / 1024) * 1024 || DEFAULTS.chunkSize));
}
