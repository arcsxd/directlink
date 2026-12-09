import { useSyncExternalStore } from 'react';
import { store, useApp } from '../hooks/store.ts';
import { lastEntryWith, loadHistory, subscribeHistory } from '../core/history.ts';
import { loadPeers, subscribePeers, type KnownPeer } from '../core/devices.ts';
import { categorize, formatBytes, formatDateTime } from '../core/format.ts';
import { platformLabel } from '../core/platform.ts';
import { brand } from '../config/brand.ts';
import { Logo } from '../components/Logo.tsx';
import { Card, Dot, EmptyState, SectionTitle } from '../components/UI.tsx';
import { IconCategory, IconHistory, IconReceive, IconSend, IconSettings, IconText, IconShield, IconPower } from '../components/Icons.tsx';
import type { ConnState, SessionSnapshot } from '../core/session.ts';

export const CONN_LABEL: Record<ConnState, { text: string; tone: 'ok' | 'warn' | 'bad' | 'muted' }> = {
  idle: { text: 'Pronto para conectar', tone: 'muted' },
  'connecting-server': { text: 'Conectando ao servidor…', tone: 'warn' },
  'waiting-peer': { text: 'Aguardando outro dispositivo', tone: 'warn' },
  connecting: { text: 'Estabelecendo conexão P2P…', tone: 'warn' },
  connected: { text: 'Conectado', tone: 'ok' },
  reconnecting: { text: 'Reconectando…', tone: 'warn' },
  closed: { text: 'Desconectado', tone: 'muted' },
  error: { text: 'Erro de conexão', tone: 'bad' },
};

/** Live state of a remembered device, from the current session. */
export function peerPresence(p: KnownPeer, s: SessionSnapshot): { text: string; tone: 'ok' | 'warn' | 'muted' } {
  if (s.peer?.device === p.device && s.conn === 'connected') return { text: 'Conectado', tone: 'ok' };
  if (s.peer?.device === p.device && s.conn === 'reconnecting') return { text: 'Reconectando…', tone: 'warn' };
  if (s.meeting?.device === p.device) {
    if (s.conn === 'connecting') return { text: 'Conectando…', tone: 'warn' };
    if (s.conn === 'waiting-peer' || s.conn === 'connecting-server') return { text: 'Aguardando abrir o app', tone: 'muted' };
  }
  return { text: 'Offline', tone: 'muted' };
}

function Conversation({ p, session }: { p: KnownPeer; session: SessionSnapshot }) {
  const last = lastEntryWith(p.device, p.name);
  const presence = peerPresence(p, session);
  const initial = (p.name.trim()[0] ?? '?').toUpperCase();
  return (
    <li>
      <button className="press flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => store.openConversation(p.device)} data-testid="conversation" data-device={p.device}>
        <div className="relative">
          <div className="accent-gradient flex h-12 w-12 items-center justify-center rounded-full text-[19px] font-bold text-white">{initial}</div>
          <span className={'absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full ring-2 ring-surface ' + (presence.tone === 'ok' ? 'bg-ok' : presence.tone === 'warn' ? 'bg-warn' : 'bg-ink-3/60')} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="truncate text-[16px] font-semibold">{p.name}</p>
            {last && <span className="shrink-0 text-[12px] text-ink-3">{formatDateTime(last.at)}</span>}
          </div>
          <p className="truncate text-[14px] text-ink-2">
            {last
              ? `${last.direction === 'out' ? 'Você: ' : ''}${last.kind === 'text' ? last.text : '📎 ' + last.name}`
              : presence.text}
          </p>
          {last && <p className="text-[12px] text-ink-3">{presence.text}</p>}
        </div>
      </button>
    </li>
  );
}

export function HomePage() {
  const session = useApp((s) => s.session);
  const history = useSyncExternalStore(subscribeHistory, loadHistory);
  const peers = useSyncExternalStore(subscribePeers, loadPeers);
  const recent = history.slice(0, 5);
  const c =
    session.meeting && (session.conn === 'waiting-peer' || session.conn === 'connecting-server')
      ? { text: `Aguardando ${session.meeting.name}`, tone: 'muted' as const }
      : CONN_LABEL[session.conn];
  // A connected device that is not (yet) remembered still gets its card.
  const unknownPeer = session.peer && !peers.some((p) => p.device === session.peer?.device) && (session.conn === 'connected' || session.conn === 'reconnecting');

  return (
    <div className="safe-top safe-bottom mx-auto flex min-h-full max-w-md flex-col px-5">
      <div className="flex items-center justify-between pt-2">
        <Logo size={36} />
        <div className="flex gap-1">
          <button className="press flex h-10 w-10 items-center justify-center rounded-full text-ink-2 hover:bg-surface-2" onClick={() => store.go('history')} aria-label="Histórico">
            <IconHistory />
          </button>
          <button className="press flex h-10 w-10 items-center justify-center rounded-full text-ink-2 hover:bg-surface-2" onClick={() => store.go('settings')} aria-label="Ajustes">
            <IconSettings />
          </button>
        </div>
      </div>

      <p className="mt-6 font-display text-[30px] font-bold leading-[1.1] tracking-tight">
        Envie qualquer coisa,
        <br />
        <span className="bg-gradient-to-r from-accent to-accent-2 bg-clip-text text-transparent">direto para o outro aparelho.</span>
      </p>
      <p className="mt-2 text-[15px] text-ink-2">{brand.tagline}. Sem conta, sem nuvem, criptografado.</p>

      <div className="mt-6 inline-flex items-center gap-2 self-start rounded-full bg-surface px-3 py-1.5 text-[13px] font-medium text-ink-2 ring-1 ring-line" data-testid="conn-status">
        <Dot tone={c.tone} /> {c.text}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3">
        <button
          className="press accent-gradient flex aspect-[0.95] flex-col justify-between rounded-[26px] p-5 text-left text-white shadow-[0_18px_40px_-18px_rgb(47_107_255/0.7)]"
          onClick={() => store.startPairing('send')}
          data-testid="btn-send"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/20">
            <IconSend size={26} />
          </span>
          <span>
            <span className="block text-[22px] font-bold tracking-tight">ENVIAR</span>
            <span className="text-[13px] text-white/80">Arquivos, fotos e textos</span>
          </span>
        </button>
        <button
          className="press flex aspect-[0.95] flex-col justify-between rounded-[26px] bg-surface p-5 text-left ring-1 ring-line"
          onClick={() => store.startPairing('receive')}
          data-testid="btn-receive"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/10 text-accent">
            <IconReceive size={26} />
          </span>
          <span>
            <span className="block text-[22px] font-bold tracking-tight">RECEBER</span>
            <span className="text-[13px] text-ink-2">Mostrar QR Code e código</span>
          </span>
        </button>
      </div>

      {peers.length > 0 && (
        <>
          <SectionTitle>Conversas</SectionTitle>
          <Card className="overflow-hidden">
            <ul className="divide-y divide-line">
              {peers.map((p) => (
                <Conversation key={p.device} p={p} session={session} />
              ))}
            </ul>
          </Card>
        </>
      )}

      {unknownPeer && session.peer && (
        <>
          <SectionTitle>Dispositivo conectado</SectionTitle>
          <Card className="flex items-center gap-3 p-4">
            <button className="press flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => store.go('session')}>
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-ok/12 text-ok">
                <IconShield />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{session.peer.name}</p>
                <p className="text-[13px] text-ink-2">
                  {platformLabel[session.peer.platform]} · {CONN_LABEL[session.conn].text}
                </p>
              </div>
            </button>
            <button className="press flex h-10 w-10 items-center justify-center rounded-full bg-bad/10 text-bad" onClick={() => store.leaveSession()} aria-label="Desconectar">
              <IconPower size={19} />
            </button>
          </Card>
        </>
      )}

      <SectionTitle
        right={
          history.length > 0 && (
            <button className="text-[14px] font-semibold text-accent" onClick={() => store.go('history')}>
              Ver tudo
            </button>
          )
        }
      >
        Transferências recentes
      </SectionTitle>
      <Card className="mb-4 overflow-hidden">
        {recent.length === 0 ? (
          <EmptyState icon={<IconHistory />} title="Nada por aqui ainda" text="Suas transferências ficam salvas apenas neste dispositivo." />
        ) : (
          <ul className="divide-y divide-line">
            {recent.map((e) => (
              <li key={e.id} className="flex items-center gap-3 px-4 py-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-accent">
                  {e.kind === 'text' ? <IconText size={19} /> : <IconCategory category={categorize(e.name, e.mime)} size={19} />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-medium">{e.kind === 'text' ? e.text : e.name}</p>
                  <p className="text-[12px] text-ink-2">
                    {e.direction === 'out' ? 'Enviado' : 'Recebido'} · {e.kind === 'file' ? formatBytes(e.size) + ' · ' : ''}
                    {formatDateTime(e.at)}
                  </p>
                </div>
                <span className={e.status === 'completed' ? 'text-ok' : 'text-ink-3'}>
                  <Dot tone={e.status === 'completed' ? 'ok' : e.status === 'failed' ? 'bad' : 'muted'} />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
