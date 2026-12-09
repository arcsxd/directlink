import { useEffect, useState } from 'react';
import { browserStorageRoom, requestPersistentStorage } from '../core/files.ts';
import type { ItemState, Transfer } from '../core/transfer.ts';
import { categorize, extensionOf, formatBytes, formatEta, formatSpeed, isUrl } from '../core/format.ts';
import { canSaveToPhotos, copyText, previewFile, refFromReceived, saveFile, saveToPhotos, shareFile, shareText, type FileRef } from '../core/actions.ts';
import { store } from '../hooks/store.ts';
import { Button, Card, Pill, ProgressBar, cx } from './UI.tsx';
import { IconCategory, IconCheck, IconCopy, IconDownload, IconEye, IconImageSave, IconLink, IconPause, IconPlay, IconShare, IconX, IconAlert } from './Icons.tsx';

const STATUS: Record<Transfer['status'], { label: string; tone: 'ok' | 'warn' | 'bad' | 'muted' | 'accent' }> = {
  awaiting: { label: 'Aguardando aceite', tone: 'muted' },
  request: { label: 'Nova solicitação', tone: 'accent' },
  active: { label: 'Transferindo', tone: 'accent' },
  paused: { label: 'Pausado', tone: 'warn' },
  interrupted: { label: 'Reconectando…', tone: 'warn' },
  completed: { label: 'Concluído', tone: 'ok' },
  rejected: { label: 'Recusado', tone: 'muted' },
  canceled: { label: 'Cancelado', tone: 'muted' },
  failed: { label: 'Falhou', tone: 'bad' },
};

async function run(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    store.toast((e as Error).message || 'Operação não concluída', 'error');
  }
}

export function FileActions({ fileRef, compact }: { fileRef: FileRef; compact?: boolean }) {
  const s = compact ? 'sm' : 'sm';
  return (
    <div className="flex flex-wrap gap-2">
      <Button size={s} icon={<IconEye size={17} />} onClick={() => run(() => previewFile(fileRef))}>
        Abrir
      </Button>
      <Button size={s} icon={<IconShare size={17} />} onClick={() => run(() => shareFile(fileRef))}>
        Compartilhar
      </Button>
      {canSaveToPhotos(fileRef) && (
        <Button size={s} icon={<IconImageSave size={17} />} onClick={() => run(async () => (await saveToPhotos(fileRef), store.toast('Salvo em Fotos', 'success')))}>
          Salvar em Fotos
        </Button>
      )}
      <Button size={s} icon={<IconDownload size={17} />} onClick={() => run(() => saveFile(fileRef))}>
        {fileRef.native ? 'Exportar' : 'Baixar'}
      </Button>
    </div>
  );
}

export function TextBubble({ text, mine }: { text: string; mine: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 600;
  const shown = long && !expanded ? `${text.slice(0, 600)}…` : text;
  const url = isUrl(text) ? (text.startsWith('http') ? text.trim() : `https://${text.trim()}`) : null;
  const code = /[{};<>]|^\s{2,}\S/m.test(text) && text.includes('\n');
  return (
    <div className={cx('flex', mine ? 'justify-end' : 'justify-start')}>
      <div className={cx('max-w-[85%] rounded-[20px] px-4 py-2.5', mine ? 'accent-gradient text-white' : 'bg-surface-2 text-ink')}>
        <p className={cx('whitespace-pre-wrap break-words text-[15px] leading-snug', code && 'font-mono text-[13px]')} data-testid="message-text">
          {shown}
        </p>
        {long && (
          <button className="mt-1 text-[13px] font-semibold underline opacity-80" onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Mostrar menos' : 'Mostrar tudo'}
          </button>
        )}
        {!mine && (
          <div className="mt-2 flex gap-3 text-[13px] font-semibold text-accent">
            <button className="press inline-flex items-center gap-1" onClick={() => run(async () => (await copyText(text), store.toast('Copiado', 'success')))}>
              <IconCopy size={15} /> Copiar
            </button>
            {url && (
              <a className="press inline-flex items-center gap-1" href={url} target="_blank" rel="noopener noreferrer">
                <IconLink size={15} /> Abrir link
              </a>
            )}
            <button className="press inline-flex items-center gap-1" onClick={() => run(() => shareText(text))}>
              <IconShare size={15} /> Compartilhar
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Thumb({ item }: { item: ItemState }) {
  const meta = item.meta;
  if (meta.kind !== 'file') return null;
  const cat = categorize(meta.name, meta.mime);
  if (item.previewUrl && cat === 'image')
    return <img src={item.previewUrl} alt="" className="h-11 w-11 shrink-0 rounded-xl object-cover" />;
  return (
    <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-accent">
      <IconCategory category={cat} size={21} />
      {extensionOf(meta.name) && <span className="absolute -bottom-1 rounded bg-surface px-1 text-[8px] font-bold text-ink-2 shadow-sm">{extensionOf(meta.name)}</span>}
    </div>
  );
}

function ItemRow({ item, t }: { item: ItemState; t: Transfer }) {
  const meta = item.meta;
  if (meta.kind !== 'file') return null;
  const frac = meta.size ? (t.direction === 'out' ? item.acked : item.bytes) / meta.size : item.status === 'done' ? 1 : 0;
  return (
    <div className="py-2.5">
      <div className="flex items-center gap-3">
        <Thumb item={item} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium" data-testid="item-name">
            {meta.name}
          </p>
          <p className="text-[13px] text-ink-2">
            {formatBytes(meta.size)}
            {item.status === 'verifying' && ' · verificando…'}
            {item.status === 'done' && (
              <span className="text-ok">
                {' '}
                · <IconCheck size={13} className="inline -mt-0.5" /> SHA-256 ok
              </span>
            )}
            {item.status === 'failed' && <span className="text-bad"> · {item.error ?? 'falhou'}</span>}
          </p>
        </div>
      </div>
      {(t.status === 'active' || t.status === 'paused' || t.status === 'interrupted') && item.status !== 'done' && meta.size > 0 && (
        <div className="mt-2 pl-14">
          <ProgressBar value={frac} tone={t.status === 'active' ? 'accent' : 'muted'} />
        </div>
      )}
      {t.direction === 'in' && item.status === 'done' && item.result && (
        <div className="mt-2.5 pl-14">
          <FileActions fileRef={refFromReceived(item.result)} />
        </div>
      )}
    </div>
  );
}

function useStorageRoom(enabled: boolean): number | null {
  const [room, setRoom] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void browserStorageRoom().then((r) => alive && setRoom(r));
    return () => {
      alive = false;
    };
  }, [enabled]);
  return enabled ? room : null;
}

export function TransferCard({ t }: { t: Transfer }) {
  const s = store.session;
  const st = STATUS[t.status];
  const files = t.items.filter((i) => i.meta.kind === 'file');
  const texts = t.items.filter((i) => i.meta.kind === 'text');
  const running = t.status === 'active' || t.status === 'paused' || t.status === 'interrupted';
  const frac = t.totalBytes ? t.doneBytes / t.totalBytes : 0;
  const room = useStorageRoom(t.status === 'request' && s.storageKind !== 'native' && files.length > 0);
  const noRoom = room !== null && room < t.totalBytes;

  // Pure message (no files) that has been delivered: render as chat bubbles.
  if (!files.length && (t.status === 'completed' || (t.direction === 'out' && t.status !== 'awaiting' && t.status !== 'rejected' && t.status !== 'failed'))) {
    return (
      <div className="space-y-1.5" data-testid="transfer" data-status={t.status} data-direction={t.direction}>
        {texts.map((i) => (
          <TextBubble key={i.meta.id} text={i.text ?? (i.meta.kind === 'text' ? i.meta.preview : '')} mine={t.direction === 'out'} />
        ))}
        {t.direction === 'out' && (
          <p className="pr-2 text-right text-[11px] text-ink-3">{t.status === 'completed' ? 'Entregue' : st.label}</p>
        )}
      </div>
    );
  }

  return (
    <Card className="rise p-4" data-testid="transfer" data-status={t.status} data-direction={t.direction}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="text-[13px] font-semibold text-ink-2">
          {t.direction === 'out' ? 'Enviando para o outro dispositivo' : 'Recebendo'} · {t.items.length} {t.items.length === 1 ? 'item' : 'itens'}
        </p>
        <Pill tone={st.tone}>{t.status === 'paused' && t.pausedBy === 'peer' ? 'Pausado pelo outro lado' : st.label}</Pill>
      </div>

      {t.status === 'request' && (
        <p className="mb-1 text-[15px]" data-testid="request-summary">
          Aceitar{' '}
          {[
            files.length ? `${files.length} arquivo${files.length > 1 ? 's' : ''} (${formatBytes(t.totalBytes)})` : '',
            texts.length ? `${texts.length} mensage${texts.length > 1 ? 'ns' : 'm'}` : '',
          ]
            .filter(Boolean)
            .join(' e ')}
          ?
        </p>
      )}
      {t.status === 'request' && noRoom && (
        <p className="mb-1 flex items-start gap-1.5 text-[13px] text-bad" data-testid="storage-warning">
          <span className="mt-0.5 shrink-0"><IconAlert size={15} /></span>
          Este navegador só permite gravar mais {formatBytes(room!)} para o app. A transferência vai falhar ao atingir esse limite — libere espaço ou use o app para iPhone.
        </p>
      )}

      {texts.map((i) =>
        t.status === 'request' && i.meta.kind === 'text' ? (
          <p key={i.meta.id} className="my-2 line-clamp-3 rounded-2xl bg-surface-2 px-3.5 py-2.5 text-[14px] text-ink-2">
            “{i.meta.preview}
            {i.meta.length > i.meta.preview.length ? '…' : ''}”
          </p>
        ) : (
          <div key={i.meta.id} className="my-2">
            <TextBubble text={i.text ?? (i.meta.kind === 'text' ? i.meta.preview : '')} mine={t.direction === 'out'} />
          </div>
        ),
      )}

      <div className="divide-y divide-line">
        {files.map((i) => (
          <ItemRow key={i.meta.id} item={i} t={t} />
        ))}
      </div>

      {running && t.totalBytes > 0 && (
        <div className="mt-3 rounded-2xl bg-surface-2 p-3" data-testid="progress">
          <div className="mb-2 flex items-baseline justify-between">
            <span className="font-display text-[26px] font-bold tabular-nums tracking-tight" data-testid="percent">
              {Math.floor(frac * 100)}%
            </span>
            <span className="text-[13px] tabular-nums text-ink-2">{t.status === 'active' ? formatSpeed(t.speed) : st.label}</span>
          </div>
          <ProgressBar value={frac} live={t.status === 'active'} tone={t.status === 'active' ? 'accent' : 'muted'} />
          <div className="mt-2 grid grid-cols-3 gap-2 text-[12px] text-ink-2">
            <div>
              <p className="text-ink-3">{t.direction === 'out' ? 'Enviado' : 'Recebido'}</p>
              <p className="font-semibold tabular-nums text-ink">{formatBytes(t.direction === 'out' ? t.sentBytes : t.doneBytes)}</p>
            </div>
            <div>
              <p className="text-ink-3">{t.direction === 'out' ? 'Confirmado' : 'Total'}</p>
              <p className="font-semibold tabular-nums text-ink">{formatBytes(t.direction === 'out' ? t.doneBytes : t.totalBytes)}</p>
            </div>
            <div className="text-right">
              <p className="text-ink-3">Restante</p>
              <p className="font-semibold tabular-nums text-ink">{t.status === 'active' ? formatEta(t.eta) : '—'}</p>
            </div>
          </div>
        </div>
      )}

      {t.error && t.status !== 'completed' && (
        <p className="mt-3 flex items-start gap-2 text-[13px] text-bad">
          <IconAlert size={16} className="mt-0.5 shrink-0" /> {t.error}
        </p>
      )}

      {t.status === 'request' && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button variant="danger" icon={<IconX size={18} />} onClick={() => s.reject(t.tid)} data-testid="reject">
            Recusar
          </Button>
          <Button variant="primary" icon={<IconCheck size={18} />} onClick={() => { if (s.storageKind === 'opfs') void requestPersistentStorage(); s.accept(t.tid); }} data-testid="accept">
            Aceitar
          </Button>
        </div>
      )}

      {(running || t.status === 'awaiting') && (
        <div className="mt-3 flex gap-2">
          {t.status === 'active' && (
            <Button size="sm" icon={<IconPause size={16} />} onClick={() => s.pause(t.tid)} data-testid="pause">
              Pausar
            </Button>
          )}
          {t.status === 'paused' && (
            <Button size="sm" icon={<IconPlay size={16} />} onClick={() => s.resume(t.tid)} data-testid="resume">
              Continuar
            </Button>
          )}
          <Button size="sm" variant="danger" icon={<IconX size={16} />} onClick={() => s.cancel(t.tid)} data-testid="cancel">
            Cancelar
          </Button>
        </div>
      )}
    </Card>
  );
}
