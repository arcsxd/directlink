import { useState, useSyncExternalStore } from 'react';
import { store } from '../hooks/store.ts';
import { clearHistory, loadHistory, removeHistoryEntry, subscribeHistory, type HistoryEntry } from '../core/history.ts';
import { categorize, formatBytes, formatDateTime } from '../core/format.ts';
import { refFromHistory } from '../core/actions.ts';
import { clearOpfsReceived } from '../core/files.ts';
import { FileActions, TextBubble } from '../components/TransferCard.tsx';
import { Button, Card, EmptyState, Header, Pill, Sheet, cx } from '../components/UI.tsx';
import { IconCategory, IconHistory, IconReceive, IconSend, IconText, IconTrash } from '../components/Icons.tsx';

type Filter = 'all' | 'out' | 'in' | 'text';

const STATUS: Record<HistoryEntry['status'], { label: string; tone: 'ok' | 'bad' | 'muted' }> = {
  completed: { label: 'Concluído', tone: 'ok' },
  failed: { label: 'Falhou', tone: 'bad' },
  canceled: { label: 'Cancelado', tone: 'muted' },
  rejected: { label: 'Recusado', tone: 'muted' },
};

function Entry({ e }: { e: HistoryEntry }) {
  const [open, setOpen] = useState(false);
  const ref = refFromHistory(e);
  return (
    <li>
      <button className="press flex w-full items-center gap-3 px-4 py-3 text-left" onClick={() => setOpen(!open)}>
        <div className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-accent">
          {e.kind === 'text' ? <IconText size={20} /> : <IconCategory category={categorize(e.name, e.mime)} size={20} />}
          <span className={cx('absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full text-white ring-2 ring-surface', e.direction === 'out' ? 'bg-accent' : 'bg-ok')}>
            {e.direction === 'out' ? <IconSend size={11} /> : <IconReceive size={11} />}
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium">{e.kind === 'text' ? e.text : e.name}</p>
          <p className="truncate text-[12px] text-ink-2">
            {e.direction === 'out' ? 'Para' : 'De'} {e.peerName} · {formatDateTime(e.at)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Pill tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Pill>
          {e.kind === 'file' && <span className="text-[12px] tabular-nums text-ink-2">{formatBytes(e.size)}</span>}
        </div>
      </button>
      {open && (
        <div className="space-y-3 px-4 pb-4">
          {e.kind === 'text' && e.text && <TextBubble text={e.text} mine={false} />}
          {e.kind === 'file' && e.direction === 'in' && e.status === 'completed' && (ref ? <FileActions fileRef={ref} /> : <p className="text-[13px] text-ink-2">Arquivo mantido só na memória da sessão — não está mais disponível.</p>)}
          {e.sha256 && <p className="break-all font-mono text-[11px] text-ink-3">SHA-256 {e.sha256}</p>}
          <button className="flex items-center gap-1 text-[13px] font-semibold text-bad" onClick={() => removeHistoryEntry(e.id)}>
            <IconTrash size={15} /> Remover do histórico
          </button>
        </div>
      )}
    </li>
  );
}

export function HistoryPage() {
  const history = useSyncExternalStore(subscribeHistory, loadHistory);
  const [filter, setFilter] = useState<Filter>('all');
  const [confirm, setConfirm] = useState(false);
  const list = history.filter((e) => (filter === 'all' ? true : filter === 'text' ? e.kind === 'text' : e.direction === filter));
  const filters: [Filter, string][] = [
    ['all', 'Todos'],
    ['out', 'Enviados'],
    ['in', 'Recebidos'],
    ['text', 'Mensagens'],
  ];
  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col">
      <Header
        title="Histórico"
        onBack={() => store.go('home')}
        right={
          history.length > 0 && (
            <button className="press flex h-10 w-10 items-center justify-center rounded-full text-bad" onClick={() => setConfirm(true)} aria-label="Limpar histórico">
              <IconTrash size={20} />
            </button>
          )
        }
      />
      <div className="safe-bottom px-4">
        <div className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-3">
          {filters.map(([f, label]) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={cx('press h-9 shrink-0 rounded-full px-4 text-[14px] font-semibold', filter === f ? 'bg-ink text-canvas' : 'bg-surface text-ink-2 ring-1 ring-line')}
            >
              {label}
            </button>
          ))}
        </div>
        <Card className="overflow-hidden">
          {list.length === 0 ? (
            <EmptyState icon={<IconHistory />} title="Sem registros" text="O histórico fica salvo apenas neste dispositivo." />
          ) : (
            <ul className="divide-y divide-line">
              {list.map((e) => (
                <Entry key={e.id} e={e} />
              ))}
            </ul>
          )}
        </Card>
        <p className="mt-3 px-2 text-center text-[12px] text-ink-3">O histórico e os arquivos recebidos ficam apenas neste dispositivo.</p>
      </div>
      <Sheet open={confirm} onClose={() => setConfirm(false)} title="Limpar histórico?">
        <p className="text-[15px] text-ink-2">Remove todos os registros. No navegador, os arquivos recebidos guardados no armazenamento do site também são apagados.</p>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <Button onClick={() => setConfirm(false)}>Cancelar</Button>
          <Button
            variant="danger"
            onClick={() => {
              clearHistory();
              void clearOpfsReceived();
              setConfirm(false);
            }}
          >
            Limpar
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
