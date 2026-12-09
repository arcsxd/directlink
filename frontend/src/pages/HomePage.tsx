import { useSyncExternalStore } from 'react';
import { store, useApp } from '../hooks/store.ts';
import { loadHistory, subscribeHistory } from '../core/history.ts';
import { categorize, formatBytes, formatDateTime } from '../core/format.ts';
import { platformLabel } from '../core/platform.ts';
import { brand } from '../config/brand.ts';
import { Logo } from '../components/Logo.tsx';
import { Card, Dot, EmptyState, SectionTitle } from '../components/UI.tsx';
import { IconCategory, IconHistory, IconReceive, IconSend, IconSettings, IconText, IconShield, IconPower } from '../components/Icons.tsx';
import type { ConnState } from '../core/session.ts';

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

export function HomePage() {
  const session = useApp((s) => s.session);
  const history = useSyncExternalStore(subscribeHistory, loadHistory);
  const recent = history.slice(0, 5);
  const c = CONN_LABEL[session.conn];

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

      {session.peer && (session.conn === 'connected' || session.conn === 'reconnecting') && (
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
