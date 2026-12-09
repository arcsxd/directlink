const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(n: number, digits = 1): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  let i = 0;
  let v = n;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(v >= 100 ? 0 : digits)} ${UNITS[i]}`.replace('.', ',');
}

export function formatSpeed(bps: number): string {
  return bps > 0 ? `${formatBytes(bps)}/s` : '—';
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 1) return '< 1 s';
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${r} s`;
  return `${r} s`;
}

export function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function extensionOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 && i < name.length - 1 ? name.slice(i + 1).toUpperCase().slice(0, 6) : '';
}

export type FileCategory = 'image' | 'video' | 'audio' | 'pdf' | 'archive' | 'doc' | 'sheet' | 'slides' | 'code' | 'text' | 'other';

export function categorize(name: string, mime: string): FileCategory {
  const ext = extensionOf(name).toLowerCase();
  if (mime.startsWith('image/') || ['heic', 'heif', 'webp', 'jpg', 'jpeg', 'png', 'gif'].includes(ext)) return 'image';
  if (mime.startsWith('video/') || ['mov', 'mp4', 'm4v', 'hevc'].includes(ext)) return 'video';
  if (mime.startsWith('audio/') || ['mp3', 'm4a', 'wav', 'aac', 'flac'].includes(ext)) return 'audio';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'].includes(ext)) return 'archive';
  if (['doc', 'docx', 'pages', 'rtf', 'odt'].includes(ext)) return 'doc';
  if (['xls', 'xlsx', 'numbers', 'csv', 'ods'].includes(ext)) return 'sheet';
  if (['ppt', 'pptx', 'key', 'odp'].includes(ext)) return 'slides';
  if (['js', 'ts', 'tsx', 'jsx', 'swift', 'py', 'java', 'kt', 'c', 'cpp', 'h', 'rs', 'go', 'rb', 'php', 'json', 'html', 'css', 'sh', 'yml', 'yaml', 'xml', 'sql'].includes(ext))
    return 'code';
  if (mime.startsWith('text/') || ['txt', 'md'].includes(ext)) return 'text';
  return 'other';
}

export function randomId(bytes = 9): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return toBase64Url(b);
}

export function toBase64Url(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function bytesToHex(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i]!.toString(16).padStart(2, '0');
  return s;
}

/** Fast base64 helpers (uses native Uint8Array.fromBase64/toBase64 when available). */
type B64Ctor = { fromBase64?: (s: string) => Uint8Array };
type B64Inst = { toBase64?: () => string };

export function base64ToBytes(s: string): Uint8Array {
  const native = (Uint8Array as unknown as B64Ctor).fromBase64;
  if (native) return native(s);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToBase64(b: Uint8Array): string {
  const native = (b as unknown as B64Inst).toBase64;
  if (native) return native.call(b);
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < b.length; i += step) s += String.fromCharCode(...b.subarray(i, i + step));
  return btoa(s);
}

export function isUrl(text: string): boolean {
  return /^(https?:\/\/|www\.)\S+$/i.test(text.trim());
}
