import { useCallback, useEffect, useState } from 'react';
import { formatCode, normalizeCode } from '@directlink/shared';
import { store, useApp } from '../hooks/store.ts';
import { copyText, readClipboard, scanQrNative, shareText } from '../core/actions.ts';
import { isNativeApp } from '../native/bridge.ts';
import { QRCodeView, QRScanner } from '../components/QR.tsx';
import { Button, Card, Header, Segmented } from '../components/UI.tsx';
import { IconAlert, IconCamera, IconCopy, IconKeypad, IconLink, IconQr, IconShare, IconShield } from '../components/Icons.tsx';
import { CONN_LABEL } from './HomePage.tsx';

function useCountdown(until?: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  if (!until) return null;
  const s = Math.max(0, Math.round((until - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function Connecting({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center py-8">
      <div className="pulse-ring relative flex h-20 w-20 items-center justify-center rounded-full accent-gradient text-white">
        <IconShield size={34} />
      </div>
      <p className="mt-6 font-semibold">{text}</p>
      <p className="mt-1 text-center text-[14px] text-ink-2">Negociando um caminho direto e criptografado entre os dispositivos.</p>
    </div>
  );
}

function ShowCode() {
  const s = useApp((st) => st.session);
  const left = useCountdown(s.codeExpiresAt);
  if (s.conn === 'error' || s.conn === 'closed') {
    return (
      <Card className="mt-4 p-6 text-center">
        <IconAlert className="mx-auto text-bad" size={30} />
        <p className="mt-3 font-semibold" data-testid="pair-error" data-code={s.errorCode}>
          {s.error ?? 'Conexão encerrada.'}
        </p>
        <p className="mt-1 text-[14px] text-ink-2">
          {s.errorCode === 'unreachable'
            ? 'Enquanto isso, funciona com os dois aparelhos na mesma rede Wi-Fi.'
            : 'Verifique a internet e tente de novo. Se o servidor estava dormindo, a próxima tentativa costuma ser rápida.'}
        </p>
        <Button className="mt-4" variant="primary" onClick={() => void store.session.host()} data-testid="regenerate">
          Gerar novo código
        </Button>
      </Card>
    );
  }
  if (s.conn === 'connecting' || s.conn === 'connected') return <Connecting text={CONN_LABEL[s.conn].text} />;
  if (!s.code || !s.inviteUrl) return <Connecting text={CONN_LABEL[s.conn].text} />;
  return (
    <div className="rise">
      <Card className="mx-auto mt-5 w-full max-w-[300px] bg-white p-5 dark:bg-white">
        <QRCodeView text={s.inviteUrl} />
      </Card>
      <p className="mt-5 text-center text-[13px] font-semibold uppercase tracking-wide text-ink-3">ou digite o código</p>
      <p className="mt-1 text-center font-mono text-[44px] font-bold tracking-[0.12em] tabular-nums" data-testid="pair-code" data-code={s.code}>
        {formatCode(s.code)}
      </p>
      <p className="text-center text-[13px] text-ink-2">
        Expira em <span className="tabular-nums">{left}</span> · uso único
      </p>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button icon={<IconCopy size={18} />} onClick={() => copyText(s.inviteUrl!).then(() => store.toast('Link copiado', 'success'), () => store.toast('Não foi possível copiar', 'error'))}>
          Copiar link
        </Button>
        <Button icon={<IconShare size={18} />} onClick={() => void shareText(s.inviteUrl!)}>
          Convidar
        </Button>
      </div>
      <div className="mt-5 flex items-center justify-center gap-2 text-[13px] text-ink-2">
        <span className="h-2 w-2 animate-pulse rounded-full bg-warn" />
        Aguardando o outro dispositivo…
      </div>
      <p className="mt-4 px-2 text-center text-[12px] leading-relaxed text-ink-3">
        O QR Code e o link contêm uma chave secreta que nunca passa pelo servidor e autentica a conexão automaticamente. Com o código numérico, confirme os emojis de segurança nos dois aparelhos.
      </p>
    </div>
  );
}

function JoinCode() {
  const s = useApp((st) => st.session);
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const busy = s.role === 'guest' && (s.conn === 'connecting-server' || s.conn === 'connecting');

  const submit = () => {
    const c = normalizeCode(code);
    if (c.length < 6) return store.toast('Digite os 6 dígitos do código', 'error');
    void store.session.join(c);
  };

  const onScan = useCallback((text: string) => {
    setScanning(false);
    if (!store.openInvite(text)) store.toast('QR Code não reconhecido', 'error');
  }, []);

  const scan = async () => {
    if (isNativeApp()) {
      try {
        const text = await scanQrNative();
        if (text) onScan(text);
      } catch (e) {
        store.toast((e as Error).message, 'error');
      }
    } else setScanning(true);
  };

  const pasteLink = async () => {
    try {
      const r = await readClipboard();
      if (!r.text || !store.openInvite(r.text)) store.toast('Nenhum convite válido na área de transferência', 'error');
    } catch {
      store.toast('Acesso à área de transferência negado', 'error');
    }
  };

  if (busy) return <Connecting text={CONN_LABEL[s.conn].text} />;

  return (
    <div className="rise mt-5">
      <Card className="p-5">
        <label htmlFor="code" className="text-[14px] font-semibold text-ink-2">
          Código exibido no outro dispositivo
        </label>
        <input
          id="code"
          data-testid="code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          value={code.length > 3 ? `${code.slice(0, 3)} ${code.slice(3)}` : code}
          onChange={(e) => setCode(normalizeCode(e.target.value).slice(0, 6))}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          placeholder="000 000"
          className="mt-2 w-full rounded-2xl bg-surface-2 px-4 py-3 text-center font-mono text-[34px] font-bold tracking-[0.15em] tabular-nums outline-none placeholder:text-ink-3/50 focus:ring-2 focus:ring-accent"
        />
        {s.role === 'guest' && s.conn === 'error' && (
          <p className="mt-3 text-center text-[14px] text-bad" data-testid="pair-error" data-code={s.errorCode}>
            {s.error}
          </p>
        )}
        <Button className="mt-4 w-full" size="lg" variant="primary" onClick={submit} disabled={code.length < 6} data-testid="join">
          Conectar
        </Button>
      </Card>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button icon={<IconCamera size={18} />} onClick={() => void scan()}>
          Escanear QR
        </Button>
        <Button icon={<IconLink size={18} />} onClick={() => void pasteLink()}>
          Colar convite
        </Button>
      </div>
      {scanning && <QRScanner onResult={onScan} onClose={() => setScanning(false)} />}
    </div>
  );
}

function ServerWaking() {
  const slow = useApp((st) => !!st.session.serverSlow);
  if (!slow) return null;
  return (
    <div className="mb-4 flex items-start gap-2 rounded-2xl bg-warn/15 px-4 py-3 text-[13px]" data-testid="server-waking">
      <span className="mt-1.5 h-2 w-2 shrink-0 animate-pulse rounded-full bg-warn" />
      <span>Acordando o servidor de conexão… quando fica um tempo sem uso, ele leva até 1 minuto para responder.</span>
    </div>
  );
}

export function PairPage() {
  const mode = useApp((s) => s.pairMode);
  const intent = useApp((s) => s.intent);
  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col">
      <Header
        title={intent === 'send' ? 'Enviar' : 'Receber'}
        onBack={() => {
          const c = store.state.session.conn;
          if (c !== 'connected' && c !== 'reconnecting') store.session.leave();
          store.go('home');
        }}
      />
      <div className="safe-bottom px-5">
        <p className="mb-4 text-[15px] text-ink-2">
          {mode === 'show'
            ? 'No outro aparelho, abra o DirectLink e escaneie este QR Code (ou digite o código).'
            : 'Digite o código ou escaneie o QR Code mostrado no outro aparelho.'}
        </p>
        <ServerWaking />
        <Segmented
          value={mode}
          onChange={(m) => store.setPairMode(m)}
          options={[
            { value: 'show', label: 'Mostrar código', icon: <IconQr size={17} />, testId: 'tab-show' },
            { value: 'join', label: 'Inserir código', icon: <IconKeypad size={17} />, testId: 'tab-join' },
          ]}
        />
        {mode === 'show' ? <ShowCode /> : <JoinCode />}
      </div>
    </div>
  );
}
