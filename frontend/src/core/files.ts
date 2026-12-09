/**
 * File sources (sender side) and sinks (receiver side).
 *
 * Nothing here ever loads a whole file in memory:
 *  - Sources read slices on demand (File.slice / native bridge reads).
 *  - Sinks stream to disk when the platform allows it:
 *      1. iOS app  -> NativeSink: Swift writes to Documents/Received
 *      2. Browser with OPFS createWritable -> OpfsSink (Origin Private File System)
 *      3. Fallback -> MemorySink: chunks consolidated in Blobs (browser may page
 *         them to disk; on iOS Safari this is RAM-bound — see docs/LIMITS.md).
 */
import { callNative, type NativeFileDescriptor } from '../native/bridge.ts';
import { bytesToBase64, base64ToBytes } from './format.ts';

export interface FileSource {
  name: string;
  size: number;
  mime: string;
  lastModified?: number;
  /** Object URL / data URL usable for previews (images, videos). */
  previewUrl?: string;
  read(offset: number, length: number): Promise<Uint8Array>;
  release(): void;
}

export class BrowserFileSource implements FileSource {
  readonly name: string;
  readonly size: number;
  readonly mime: string;
  readonly lastModified?: number;
  previewUrl?: string;

  constructor(private readonly file: File) {
    this.name = file.name || 'arquivo';
    this.size = file.size;
    this.mime = file.type || 'application/octet-stream';
    this.lastModified = file.lastModified;
    if (/^(image|video)\//.test(this.mime) && file.size < 200 * 1024 * 1024) this.previewUrl = URL.createObjectURL(file);
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    const buf = await this.file.slice(offset, Math.min(this.size, offset + length)).arrayBuffer();
    return new Uint8Array(buf);
  }

  release() {
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
    this.previewUrl = undefined;
  }
}

/** File picked by the native iOS pickers; bytes are read through the bridge. */
export class NativeFileSource implements FileSource {
  readonly name: string;
  readonly size: number;
  readonly mime: string;
  readonly previewUrl?: string;
  readonly id: string;

  constructor(d: NativeFileDescriptor) {
    this.id = d.id;
    this.name = d.name;
    this.size = d.size;
    this.mime = d.mime || 'application/octet-stream';
    this.previewUrl = d.thumbnail;
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    const b64 = await callNative('file.read', { id: this.id, offset, length: Math.min(length, this.size - offset) });
    return base64ToBytes(b64);
  }

  release() {
    callNative('file.release', { id: this.id }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------

export type StoredRef =
  | { kind: 'blob'; blob: Blob }
  | { kind: 'opfs'; path: string[] }
  | { kind: 'native'; id: string };

export interface ReceivedFile {
  name: string;
  size: number;
  mime: string;
  store: StoredRef;
}

export interface FileSink {
  readonly kind: StoredRef['kind'];
  written: number;
  write(data: Uint8Array): Promise<void>;
  finish(): Promise<ReceivedFile>;
  abort(): Promise<void>;
}

export interface SinkTarget {
  tid: string;
  name: string;
  size: number;
  mime: string;
}

export class MemorySink implements FileSink {
  readonly kind = 'blob' as const;
  written = 0;
  private blobs: Blob[] = [];
  private pending: Uint8Array<ArrayBuffer>[] = [];
  private pendingBytes = 0;

  constructor(private readonly t: SinkTarget) {}

  async write(data: Uint8Array): Promise<void> {
    this.pending.push(data.slice());
    this.pendingBytes += data.byteLength;
    this.written += data.byteLength;
    if (this.pendingBytes >= 8 * 1024 * 1024) this.flush();
  }

  private flush() {
    if (!this.pending.length) return;
    this.blobs.push(new Blob(this.pending));
    this.pending = [];
    this.pendingBytes = 0;
  }

  async finish(): Promise<ReceivedFile> {
    this.flush();
    const blob = new Blob(this.blobs, { type: this.t.mime });
    this.blobs = [];
    return { name: this.t.name, size: blob.size, mime: this.t.mime, store: { kind: 'blob', blob } };
  }

  async abort() {
    this.blobs = [];
    this.pending = [];
  }
}

type WritableHandle = FileSystemFileHandle & {
  createWritable(opts?: { keepExistingData?: boolean }): Promise<FileSystemWritableFileStream>;
};

export function safeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim();
  return (cleaned || 'arquivo').slice(0, 180);
}

const OPFS_DIR = 'received';

export class OpfsSink implements FileSink {
  readonly kind = 'opfs' as const;
  written = 0;
  private constructor(
    private readonly t: SinkTarget,
    private readonly path: string[],
    private readonly stream: FileSystemWritableFileStream,
  ) {}

  static async create(t: SinkTarget): Promise<OpfsSink> {
    const root = await navigator.storage.getDirectory();
    const dir = await (await root.getDirectoryHandle(OPFS_DIR, { create: true })).getDirectoryHandle(t.tid, { create: true });
    const name = safeFileName(t.name);
    const handle = (await dir.getFileHandle(name, { create: true })) as WritableHandle;
    const stream = await handle.createWritable({ keepExistingData: false });
    return new OpfsSink(t, [OPFS_DIR, t.tid, name], stream);
  }

  async write(data: Uint8Array): Promise<void> {
    await this.stream.write(data as Uint8Array<ArrayBuffer>);
    this.written += data.byteLength;
  }

  async finish(): Promise<ReceivedFile> {
    await this.stream.close();
    return { name: this.t.name, size: this.written, mime: this.t.mime, store: { kind: 'opfs', path: this.path } };
  }

  async abort() {
    await this.stream.abort().catch(() => {});
    await deleteOpfs(this.path).catch(() => {});
  }
}

/** Streams into a file in the iOS app's Documents/Received directory. */
export class NativeSink implements FileSink {
  readonly kind = 'native' as const;
  written = 0;
  private buf: Uint8Array[] = [];
  private bufBytes = 0;
  private flushedOffset = 0;
  private static readonly FLUSH = 1024 * 1024;

  private constructor(
    private readonly t: SinkTarget,
    private readonly id: string,
  ) {}

  static async create(t: SinkTarget): Promise<NativeSink> {
    const { id } = await callNative('file.beginWrite', { name: t.name, size: t.size, mime: t.mime });
    return new NativeSink(t, id);
  }

  async write(data: Uint8Array): Promise<void> {
    this.buf.push(data.slice());
    this.bufBytes += data.byteLength;
    this.written += data.byteLength;
    if (this.bufBytes >= NativeSink.FLUSH) await this.flush();
  }

  private async flush() {
    if (!this.bufBytes) return;
    const merged = new Uint8Array(this.bufBytes);
    let o = 0;
    for (const b of this.buf) {
      merged.set(b, o);
      o += b.byteLength;
    }
    this.buf = [];
    this.bufBytes = 0;
    await callNative('file.write', { id: this.id, offset: this.flushedOffset, data: bytesToBase64(merged) });
    this.flushedOffset += merged.byteLength;
  }

  async finish(): Promise<ReceivedFile> {
    await this.flush();
    const d = await callNative('file.finish', { id: this.id });
    return { name: d.name || this.t.name, size: d.size, mime: this.t.mime, store: { kind: 'native', id: d.id } };
  }

  async abort() {
    this.buf = [];
    await callNative('file.abort', { id: this.id }).catch(() => {});
  }
}

export type SinkPreference = 'native' | 'opfs' | 'memory';

export async function createSink(t: SinkTarget, pref: SinkPreference): Promise<FileSink> {
  if (pref === 'native') return NativeSink.create(t);
  if (pref === 'opfs') {
    try {
      return await OpfsSink.create(t);
    } catch (e) {
      console.warn('[sink] OPFS unavailable, falling back to memory', e);
    }
  }
  return new MemorySink(t);
}

/**
 * Bytes the browser still lets this origin store (quota − usage), or null when
 * the browser does not report it. Only meaningful for OPFS/memory sinks: the
 * native app writes to the app's own container.
 */
export async function browserStorageRoom(): Promise<number | null> {
  try {
    const est = await navigator.storage?.estimate?.();
    if (!est || typeof est.quota !== 'number') return null;
    return Math.max(0, est.quota - (est.usage ?? 0));
  } catch {
    return null;
  }
}

/** Best effort: ask the browser not to evict received files under pressure. */
export async function requestPersistentStorage(): Promise<void> {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted?.())) await navigator.storage.persist();
  } catch {
    /* not supported — files stay in best-effort storage */
  }
}

// ---------------------------------------------------------------------------
// Access to stored files

export async function opfsFile(path: string[]): Promise<File | null> {
  try {
    let dir = await navigator.storage.getDirectory();
    for (const p of path.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
    return await (await dir.getFileHandle(path[path.length - 1]!)).getFile();
  } catch {
    return null;
  }
}

export async function deleteOpfs(path: string[]): Promise<void> {
  let dir = await navigator.storage.getDirectory();
  for (const p of path.slice(0, -2)) dir = await dir.getDirectoryHandle(p);
  // remove the per-transfer directory entry for this file, then the dir if empty
  const parent = await dir.getDirectoryHandle(path[path.length - 2]!);
  await parent.removeEntry(path[path.length - 1]!);
}

export async function clearOpfsReceived(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(OPFS_DIR, { recursive: true });
  } catch {
    /* nothing stored */
  }
}

/** Returns a File for stored blobs/OPFS entries (null for native files). */
export async function storedAsFile(rf: ReceivedFile): Promise<File | null> {
  if (rf.store.kind === 'blob') return new File([rf.store.blob], rf.name, { type: rf.mime });
  if (rf.store.kind === 'opfs') return opfsFile(rf.store.path);
  return null;
}
