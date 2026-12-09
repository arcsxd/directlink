import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { store, useApp } from '../hooks/store.ts';
import { pickDocuments, pickMedia, readClipboard, sourcesFromFiles, takeShareInbox } from '../core/actions.ts';
import { categorize, extensionOf, formatBytes, formatDateTime } from '../core/format.ts';
import { conversationWith, loadHistory, subscribeHistory, type HistoryEntry } from '../core/history.ts';
import { loadPeers, subscribePeers } from '../core/devices.ts';
import { refFromHistory } from '../core/actions.ts';
import { platformLabel } from '../core/platform.ts';
import { MAX_ITEMS_PER_TRANSFER, type OutgoingItem } from '../core/transfer.ts';
import { isNativeApp, onNative } from '../native/bridge.ts';
import { FileActions, TextBubble, TransferCard } from '../components/TransferCard.tsx';
import { Button, Card, Header, Pill, Sheet, EmptyState } from '../components/UI.tsx';
import {
  IconAlert,
  IconCategory,
  IconFile,
  IconGlobe,
  IconPaste,
  IconPhoto,
  IconPower,
  IconRelay,
  IconSend,
  IconShield,
  IconShieldAlert,
  IconWifi,
  IconX,
} from '../components/Icons.tsx';
import { CONN_LABEL, peerPresence } from './HomePage.tsx';

function RouteBadge({ route }: { route: string }) {
  if (route === 'direct-lan')
    return (
      <Pill tone="ok">
        <IconWifi size={13} /> Rede local
      </Pill>
    );
  if (route === 'direct')
    return (
      <Pill tone="ok">
        <IconGlobe size={13} /> P2P direto
      </Pill>
    );
  if (route === 'relay')
    return (
      <Pill tone="warn">
        <IconRelay size={13} /> Via TURN
      </Pill>
    );
  return null;
}

function SecurityPanel() {
  const peer = useApp((s) => s.session.peer);
  const [open, setOpen] = useState(false);
  if (!peer) return null;
  const verified = peer.verification === 'verified';
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        data-testid="verification"
        data-state={peer.verification}
        className={`press mx-4 mt-2 flex w-[calc(100%-2rem)] items-center gap-3 rounded-2xl px-4 py-3 text-left ${verified ? 'bg-ok/10' : 'bg-warn/12'}`}
      >
        {verified ? <IconShield className="shrink-0 text-ok" /> : <IconShieldAlert className="shrink-0 text-warn" />}
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold">{verified ? 'Conexão verificada' : 'Confirme os emojis de segurança'}</p>
          <p className="text-[12px] text-ink-2">{verified ? 'Autenticada pela chave do QR Code · criptografia ponta a ponta' : 'Devem ser iguais nos dois aparelhos'}</p>
        </div>
        {peer.sas && <span className="text-[20px] tracking-wider">{peer.sas.emoji.join('')}</span>}
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Segurança da conexão">
        {peer.sas && (
          <div className="rounded-2xl bg-surface-2 p-4 text-center">
            <p className="text-[40px] tracking-[0.2em]" data-testid="sas-emoji">
              {peer.sas.emoji.join('')}
            </p>
            <p className="mt-1 font-mono text-[18px] tracking-[0.2em] text-ink-2" data-testid="sas-digits">
              {peer.sas.digits}
            </p>
          </div>
        )}
        <ul className="mt-4 space-y-2 text-[14px] text-ink-2">
          <li>• Os dados trafegam criptografados ponta a ponta (DTLS/SCTP do WebRTC). Nem o servidor de sinalização nem um servidor TURN conseguem lê-los.</li>
          <li>
            •{' '}
            {verified
              ? 'Esta conexão foi autenticada automaticamente com a chave secreta do QR Code/link, que nunca passa pelo servidor.'
              : 'Você conectou pelo código numérico. Compare os emojis acima com os do outro aparelho: se forem iguais, ninguém está interceptando a conexão.'}
          </li>
          <li>• Cada arquivo é verificado com SHA-256 ao final da transferência.</li>
        </ul>
        <Button className="mt-5 w-full" onClick={() => setOpen(false)}>
          Entendi
        </Button>
      </Sheet>
    </>
  );
}

function Composer() {
  const compose = useApp((s) => s.compose);
  const conn = useApp((s) => s.session.conn);
  const [text, setText] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  const canSend = (text.trim().length > 0 || compose.length > 0) && conn === 'connected';

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(140, el.scrollHeight)}px`;
  }, [text]);

  const add = async (fn: () => Promise<import('../core/files.ts').FileSource[]>) => {
    try {
      const files = await fn();
      if (files.length) store.addCompose(files);
    } catch (e) {
      store.toast((e as Error).message, 'error');
    }
  };

  const paste = async () => {
    try {
      const r = await readClipboard();
      if (r.files.length) store.addCompose(r.files);
      if (r.text) setText((t) => (t ? `${t}\n${r.text}` : r.text!));
      if (!r.files.length && !r.text) store.toast('Área de transferência vazia', 'info');
    } catch {
      store.toast('Acesso à área de transferência negado', 'error');
    }
  };

  const send = () => {
    if (!canSend) return;
    const files = store.takeCompose();
    const items: OutgoingItem[] = files.map((source) => ({ kind: 'file', source }));
    if (text.trim()) items.unshift({ kind: 'text', text });
    try {
      for (let i = 0; i < items.length; i += MAX_ITEMS_PER_TRANSFER) store.session.send(items.slice(i, i + MAX_ITEMS_PER_TRANSFER));
      setText('');
    } catch (e) {
      store.toast((e as Error).message, 'error');
    }
  };

  const total = compose.reduce((s, c) => s + c.source.size, 0);

  return (
    <div className="safe-bottom sticky bottom-0 z-10 border-t border-line bg-canvas/90 px-3 pt-2 backdrop-blur-xl">
      {compose.length > 0 && (
        <div className="mb-2">
          <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1" data-testid="attachments">
            {compose.map((c) => {
              const cat = categorize(c.source.name, c.source.mime);
              return (
                <div key={c.key} className="relative w-[118px] shrink-0 rounded-2xl bg-surface p-2 ring-1 ring-line">
                  {c.source.previewUrl && cat === 'image' ? (
                    <img src={c.source.previewUrl} alt="" className="h-16 w-full rounded-xl object-cover" />
                  ) : c.source.previewUrl && cat === 'video' && !c.source.previewUrl.startsWith('data:') ? (
                    <video src={c.source.previewUrl} className="h-16 w-full rounded-xl object-cover" muted playsInline preload="metadata" />
                  ) : c.source.previewUrl?.startsWith('data:image') ? (
                    <img src={c.source.previewUrl} alt="" className="h-16 w-full rounded-xl object-cover" />
                  ) : (
                    <div className="flex h-16 w-full items-center justify-center rounded-xl bg-surface-2 text-accent">
                      <IconCategory category={cat} size={26} />
                    </div>
                  )}
                  <p className="mt-1.5 truncate text-[12px] font-medium">{c.source.name}</p>
                  <p className="text-[11px] text-ink-2">
                    {extensionOf(c.source.name) || 'ARQ'} · {formatBytes(c.source.size)}
                  </p>
                  <button
                    className="press absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-ink text-canvas"
                    onClick={() => store.removeCompose(c.key)}
                    aria-label={`Remover ${c.source.name}`}
                  >
                    <IconX size={13} />
                  </button>
                </div>
              );
            })}
          </div>
          <p className="px-1 text-[12px] text-ink-2">
            {compose.length} arquivo{compose.length > 1 ? 's' : ''} · {formatBytes(total)}
          </p>
        </div>
      )}
      <div className="flex items-end gap-2">
        <div className="flex gap-1 pb-1">
          <button className="press flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-accent" onClick={() => void add(pickDocuments)} aria-label="Escolher arquivos" data-testid="pick-files">
            <IconFile size={20} />
          </button>
          <button className="press flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-accent" onClick={() => void add(pickMedia)} aria-label="Fotos e vídeos" data-testid="pick-media">
            <IconPhoto size={20} />
          </button>
          <button className="press flex h-10 w-10 items-center justify-center rounded-full bg-surface-2 text-accent" onClick={() => void paste()} aria-label="Colar" data-testid="paste">
            <IconPaste size={20} />
          </button>
        </div>
        <textarea
          ref={ta}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Mensagem, link, código…"
          data-testid="message-input"
          className="max-h-36 min-h-10 flex-1 resize-none rounded-[20px] bg-surface px-4 py-2.5 text-[16px] leading-snug outline-none ring-1 ring-line focus:ring-accent"
        />
        <button
          onClick={send}
          disabled={!canSend}
          data-testid="send"
          aria-label="Enviar"
          className="press accent-gradient mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-30"
        >
          <IconSend size={20} />
        </button>
      </div>
    </div>
  );
}

/** A past message or file of this conversation (from the local history). */
function PastItem({ e }: { e: HistoryEntry }) {
  const mine = e.direction === 'out';
  if (e.kind === 'text' && e.text) {
    return (
      <div data-testid="past-item" data-kind="text">
        <TextBubble text={e.text} mine={mine} />
        <p className={'mt-0.5 px-2 text-[11px] text-ink-3 ' + (mine ? 'text-right' : '')}>{formatDateTime(e.at)}</p>
      </div>
    );
  }
  const ref = refFromHistory(e);
  const ok = e.status === 'completed';
  return (
    <div className={'flex ' + (mine ? 'justify-end' : 'justify-start')} data-testid="past-item" data-kind="file">
      <Card className="w-[85%] p-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-accent">
            <IconCategory category={categorize(e.name, e.mime)} size={19} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[14px] font-medium">{e.name}</p>
            <p className="text-[12px] text-ink-2">
              {formatBytes(e.size)} · {ok ? (mine ? 'Enviado' : 'Recebido') : { failed: 'Falhou', canceled: 'Cancelado', rejected: 'Recusado', completed: '' }[e.status]} · {formatDateTime(e.at)}
            </p>
          </div>
        </div>
        {!mine && ok && ref && (
          <div className="mt-2.5">
            <FileActions fileRef={ref} compact />
          </div>
        )}
      </Card>
    </div>
  );
}

export function SessionPage() {
  const session = useApp((s) => s.session);
  const storage = store.session.storageKind;
  const bottom = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const list = [...session.transfers].reverse();
  const count = list.length;

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: count ? 'smooth' : 'auto', block: 'end' });
  }, [count]);

  useEffect(() => {
    if (!isNativeApp()) return;
    const pull = () =>
      void takeShareInbox()
        .then((f) => {
          if (f.length) {
            store.addCompose(f);
            store.toast(`${f.length} arquivo(s) recebido(s) do menu Compartilhar`, 'info');
          }
        })
        .catch(() => {});
    pull();
    return onNative('inbox.available', pull);
  }, []);

  const peer = session.peer;
  const conversation = useApp((s) => s.conversation);
  const peers = useSyncExternalStore(subscribePeers, loadPeers);
  useSyncExternalStore(subscribeHistory, loadHistory); // re-render when history changes
  const device = conversation ?? peer?.device ?? null;
  const known = device ? peers.find((p) => p.device === device) : undefined;
  // Live session belongs to this conversation (or to an unremembered device).
  const live = !!peer && (!device || peer.device === device);
  const online = live && (session.conn === 'connected' || session.conn === 'reconnecting');
  const lost = !online && (session.conn === 'closed' || session.conn === 'error' || session.conn === 'idle' || !live);
  const liveTids = new Set(session.transfers.map((t) => t.tid));
  const past = known ? conversationWith(known.device, known.name).filter((e) => !liveTids.has(e.tid)) : [];
  const presence = known ? peerPresence(known, session) : null;
  const waitingForKnown = !!known && !online;
  const bigIncoming = session.transfers.some((t) => t.status === 'request' && t.totalBytes > 1024 ** 3);

  return (
    <div
      className="mx-auto flex min-h-full max-w-md flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files.length) store.addCompose(sourcesFromFiles(e.dataTransfer.files));
      }}
    >
      <Header
        onBack={() => store.go('home')}
        title={
          <span className="flex items-center gap-2">
            <span className="truncate" data-testid="peer-name">
              {(online ? peer?.name : undefined) ?? known?.name ?? peer?.name ?? 'Sessão'}
            </span>
            <RouteBadge route={session.route} />
          </span>
        }
        right={
          online && (
            <button className="press flex h-10 w-10 items-center justify-center rounded-full text-bad" onClick={() => store.leaveSession()} aria-label="Desconectar" data-testid="disconnect">
              <IconPower size={20} />
            </button>
          )
        }
      />
      {online && peer ? (
        <p className="-mt-1 px-5 text-[12px] text-ink-2">
          {platformLabel[peer.platform]} · <span data-testid="session-conn">{CONN_LABEL[session.conn].text}</span>
        </p>
      ) : (
        presence && (
          <p className="-mt-1 px-5 text-[12px] text-ink-2" data-testid="presence">
            {presence.text}
          </p>
        )
      )}

      {session.conn === 'reconnecting' && (
        <div className="mx-4 mt-2 flex items-center gap-2 rounded-2xl bg-warn/15 px-4 py-3 text-[14px]">
          <span className="h-2 w-2 animate-pulse rounded-full bg-warn" />
          Reconectando… as transferências continuam de onde pararam.
        </div>
      )}
      {waitingForKnown && known && (
        <Card className="mx-4 mt-3 p-4" data-testid="waiting-card">
          <p className="flex items-center gap-2 font-semibold">
            <span className="h-2 w-2 animate-pulse rounded-full bg-ink-3" /> Aguardando {known.name}
          </p>
          <p className="mt-1 text-[13px] text-ink-2">
            Quando {known.name} abrir o DirectLink, a conexão volta sozinha — sem QR Code. As mensagens só são entregues com os dois apps abertos ao mesmo tempo: nada fica guardado em servidor.
          </p>
          {!session.meeting && (
            <Button className="mt-3 w-full" variant="primary" onClick={() => store.openConversation(known.device)} data-testid="reconnect">
              Conectar
            </Button>
          )}
        </Card>
      )}
      {lost && !known && (
        <Card className="mx-4 mt-3 p-4">
          <p className="flex items-center gap-2 font-semibold">
            <IconAlert size={18} className="text-bad" /> {session.error ?? 'Sessão encerrada.'}
          </p>
          <Button className="mt-3 w-full" variant="primary" onClick={() => store.startPairing('send')}>
            Nova conexão
          </Button>
        </Card>
      )}
      {online && <SecurityPanel />}
      {bigIncoming && storage === 'memory' && (
        <p className="mx-4 mt-2 rounded-2xl bg-surface-2 px-4 py-3 text-[12px] text-ink-2">
          Este navegador não permite gravar em disco durante o recebimento; arquivos muito grandes ficam na memória. Para vários GB, use o app iOS.
        </p>
      )}

      <div className="flex-1 space-y-3 px-4 py-4" data-testid="timeline">
        {past.length > 0 && (
          <div className="space-y-3" data-testid="past">
            {past.map((e) => (
              <PastItem key={e.id} e={e} />
            ))}
          </div>
        )}
        {online && list.length > 0 && past.length > 0 && <p className="py-1 text-center text-[11px] font-semibold uppercase tracking-wide text-ink-3">Agora</p>}
        {list.length === 0 && past.length > 0 ? null : list.length === 0 && online ? (
          <EmptyState
            icon={<IconSend />}
            title="Conectado e pronto"
            text="Escolha arquivos, fotos ou escreva uma mensagem. O outro aparelho precisa aceitar antes da transferência começar."
          />
        ) : (
          live && list.map((t) => <TransferCard key={t.tid} t={t} />)
        )}
        <div ref={bottom} />
      </div>

      {dragging && <div className="pointer-events-none fixed inset-3 z-40 rounded-[28px] border-[3px] border-dashed border-accent bg-accent/5" />}
      {online && <Composer />}
    </div>
  );
}
