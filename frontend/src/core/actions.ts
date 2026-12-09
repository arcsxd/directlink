/**
 * User-facing actions on files and texts, picking the native implementation in
 * the iOS app and web APIs in the browser.
 */
import { callNative, isNativeApp, type NativeFileDescriptor } from '../native/bridge.ts';
import { BrowserFileSource, NativeFileSource, opfsFile, storedAsFile, type FileSource, type ReceivedFile } from './files.ts';
import type { HistoryEntry } from './history.ts';

export async function pickDocuments(): Promise<FileSource[]> {
  if (isNativeApp()) return (await callNative('picker.documents', { multiple: true })).map((d) => new NativeFileSource(d));
  return pickWeb('');
}

export async function pickMedia(): Promise<FileSource[]> {
  if (isNativeApp()) return (await callNative('picker.media', { limit: 0 })).map((d) => new NativeFileSource(d));
  return pickWeb('image/*,video/*');
}

function pickWeb(accept: string): Promise<FileSource[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (accept) input.accept = accept;
    input.style.display = 'none';
    document.body.appendChild(input);
    let done = false;
    const finish = (files: File[]) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(files.map((f) => new BrowserFileSource(f)));
    };
    input.addEventListener('change', () => finish(Array.from(input.files ?? [])));
    input.addEventListener('cancel', () => finish([]));
    input.click();
  });
}

export function sourcesFromFiles(files: FileList | File[]): FileSource[] {
  return Array.from(files).map((f) => new BrowserFileSource(f));
}

export interface PasteResult {
  text?: string;
  files: FileSource[];
}

/** Reads the clipboard: text and (when supported) images/files. */
export async function readClipboard(): Promise<PasteResult> {
  if (isNativeApp()) {
    const r = await callNative('clipboard.read', {});
    return { text: r?.text, files: r?.file ? [new NativeFileSource(r.file)] : [] };
  }
  const out: PasteResult = { files: [] };
  if (navigator.clipboard?.read) {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find((t) => !t.startsWith('text/'));
        if (type) {
          const blob = await item.getType(type);
          const ext = type.split('/')[1]?.split(';')[0] ?? 'bin';
          out.files.push(new BrowserFileSource(new File([blob], `colado-${Date.now()}.${ext}`, { type })));
        } else if (item.types.includes('text/plain')) {
          out.text = await (await item.getType('text/plain')).text();
        }
      }
      return out;
    } catch {
      /* fall back to readText */
    }
  }
  if (navigator.clipboard?.readText) out.text = await navigator.clipboard.readText();
  return out;
}

export async function copyText(text: string): Promise<void> {
  if (isNativeApp()) return void (await callNative('clipboard.write', { text }));
  await navigator.clipboard.writeText(text);
}

export async function shareText(text: string): Promise<void> {
  if (isNativeApp()) return void (await callNative('share.text', { text }));
  if (navigator.share) {
    try {
      await navigator.share({ text });
    } catch {
      /* user canceled */
    }
    return;
  }
  await copyText(text);
}

function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export type FileRef = { name: string; mime: string; native?: string; file?: () => Promise<File | null> };

export function refFromReceived(rf: ReceivedFile): FileRef {
  if (rf.store.kind === 'native') return { name: rf.name, mime: rf.mime, native: rf.store.id };
  return { name: rf.name, mime: rf.mime, file: () => storedAsFile(rf) };
}

export function refFromHistory(e: HistoryEntry): FileRef | null {
  if (!e.store) return null;
  if (e.store.kind === 'native') return { name: e.name, mime: e.mime, native: e.store.id };
  const path = e.store.path;
  return { name: e.name, mime: e.mime, file: () => opfsFile(path) };
}

async function resolve(ref: FileRef): Promise<File> {
  const f = await ref.file?.();
  if (!f) throw new Error('Arquivo não está mais disponível neste dispositivo.');
  return f.name === ref.name ? f : new File([f], ref.name, { type: ref.mime || f.type });
}

/** Opens the iOS share sheet ("Salvar em Arquivos", "Salvar imagem", AirDrop, apps...). */
export async function shareFile(ref: FileRef): Promise<void> {
  if (ref.native) return void (await callNative('file.share', { id: ref.native }));
  const file = await resolve(ref);
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
    }
  }
  downloadFile(file);
}

export async function saveFile(ref: FileRef): Promise<void> {
  if (ref.native) return void (await callNative('file.export', { id: ref.native }));
  downloadFile(await resolve(ref));
}

export async function previewFile(ref: FileRef): Promise<void> {
  if (ref.native) return void (await callNative('file.preview', { id: ref.native }));
  const file = await resolve(ref);
  const url = URL.createObjectURL(file);
  const w = window.open(url, '_blank', 'noopener');
  if (!w) downloadFile(file);
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
}

export async function saveToPhotos(ref: FileRef): Promise<void> {
  if (!ref.native) throw new Error('Disponível apenas no app iOS.');
  await callNative('file.saveToPhotos', { id: ref.native });
}

export async function nativeExists(id: string): Promise<boolean> {
  try {
    return await callNative('file.exists', { id });
  } catch {
    return false;
  }
}

export function canSaveToPhotos(ref: FileRef): boolean {
  return !!ref.native && /^(image|video)\//.test(ref.mime);
}

export async function takeShareInbox(): Promise<FileSource[]> {
  if (!isNativeApp()) return [];
  const list: NativeFileDescriptor[] = await callNative('inbox.take', {});
  return list.map((d) => new NativeFileSource(d));
}

export async function scanQrNative(): Promise<string | null> {
  const r = await callNative('scanner.scanQR', {});
  return r?.text ?? null;
}
