import { store, useApp } from '../hooks/store.ts';
import { useState, useSyncExternalStore } from 'react';
import type { Theme } from '../core/settings.ts';
import { loadPeers, subscribePeers, type KnownPeer } from '../core/devices.ts';
import { formatDateTime } from '../core/format.ts';
import { brand } from '../config/brand.ts';
import { notifyPermission, notifySupported } from '../core/notify.ts';
import { isNativeApp } from '../native/bridge.ts';
import { Button, Card, Header, SectionTitle, Segmented, Sheet, cx } from '../components/UI.tsx';

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[15px] font-medium">{label}</span>
        {children}
      </div>
      {hint && <p className="mt-1 text-[12px] text-ink-2">{hint}</p>}
    </div>
  );
}

function Toggle({ on, onChange, testId }: { on: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      data-testid={testId}
      onClick={() => onChange(!on)}
      className={cx('relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors duration-300', on ? 'bg-ok' : 'bg-surface-2 ring-1 ring-line')}
    >
      <span className={cx('toggle-knob absolute left-0 top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow', on ? 'translate-x-[22px]' : 'translate-x-[2px]')} />
    </button>
  );
}

export function SettingsPage() {
  const settings = useApp((s) => s.settings);
  const update = (patch: Partial<typeof settings>) => store.updateSettings({ ...settings, ...patch });
  const peers = useSyncExternalStore(subscribePeers, loadPeers);
  const [forget, setForget] = useState<KnownPeer | null>(null);
  const [notifyHint, setNotifyHint] = useState<string | null>(null);
  const standalone = isNativeApp() || window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

  const toggleNotify = async (v: boolean) => {
    if (!v) {
      setNotifyHint(null);
      return update({ notify: false });
    }
    if (!notifySupported()) {
      setNotifyHint(standalone ? 'Este aparelho não oferece notificações para o app.' : 'No iPhone, as notificações só funcionam com o DirectLink adicionado à Tela de Início (iOS 16.4 ou mais recente).');
      return;
    }
    const p = await notifyPermission(true);
    if (p === 'granted') {
      setNotifyHint(null);
      update({ notify: true });
    } else {
      setNotifyHint('Permissão negada. Ative em Ajustes do iPhone → Notificações → DirectLink.');
    }
  };

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col">
      <Header title="Ajustes" onBack={() => store.go('home')} />
      <div className="safe-bottom px-4">
        <SectionTitle>Este dispositivo</SectionTitle>
        <Card className="divide-y divide-line">
          <Row label="Nome visível" hint="Mostrado ao outro aparelho durante a conexão.">
            <input
              value={settings.deviceName}
              maxLength={40}
              onChange={(e) => update({ deviceName: e.target.value })}
              className="w-40 rounded-xl bg-surface-2 px-3 py-2 text-right text-[16px] outline-none focus:ring-2 focus:ring-accent"
            />
          </Row>
          <Row label="Aparência">
            <div className="w-[190px]">
              <Segmented
                size="sm"
                value={settings.theme}
                onChange={(t: Theme) => update({ theme: t })}
                options={[
                  { value: 'system', label: 'Auto' },
                  { value: 'light', label: 'Claro' },
                  { value: 'dark', label: 'Escuro' },
                ]}
              />
            </div>
          </Row>
          <Row label="Manter tela ativa" hint="Evita que o iPhone bloqueie a tela durante transferências (o iOS pode suspender a conexão em segundo plano).">
            <Toggle on={settings.keepAwake} onChange={(v) => update({ keepAwake: v })} />
          </Row>
        </Card>

        <SectionTitle>Recebimento</SectionTitle>
        <Card className="divide-y divide-line">
          <Row label="Aceitar automaticamente" hint="Mensagens e arquivos dos aparelhos conectados chegam sem pedir confirmação. Desative para aprovar cada envio.">
            <Toggle on={settings.autoAccept} onChange={(v) => update({ autoAccept: v })} testId="toggle-auto-accept" />
          </Row>
          <Row
            label="Notificações"
            hint={
              notifyHint ??
              'Avisa quando algo chega com o app em segundo plano. O iPhone suspende o app pouco depois de você sair dele; a partir daí nada chega até reabrir (a conexão é direta entre os aparelhos).'
            }
          >
            <Toggle on={settings.notify} onChange={(v) => void toggleNotify(v)} testId="toggle-notify" />
          </Row>
        </Card>

        {peers.length > 0 && (
          <>
            <SectionTitle>Aparelhos lembrados</SectionTitle>
            <Card className="divide-y divide-line">
              {peers.map((p) => (
                <div key={p.device} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-medium">{p.name}</p>
                    <p className="text-[12px] text-ink-2">Última conexão {formatDateTime(p.lastSeen)}</p>
                  </div>
                  <button className="press rounded-xl bg-bad/10 px-3 py-1.5 text-[13px] font-semibold text-bad" onClick={() => setForget(p)} data-testid="forget-device">
                    Esquecer
                  </button>
                </div>
              ))}
            </Card>
            <p className="mt-2 px-1 text-[12px] text-ink-2">Aparelhos lembrados se reconectam sozinhos quando os dois apps estão abertos, sem QR Code. A chave fica só nos dois aparelhos.</p>
          </>
        )}

        <SectionTitle>Sobre</SectionTitle>
        <Card className="divide-y divide-line">
          <Row label="Versão">
            <span className="text-[14px] text-ink-2">
              {brand.name} {__APP_VERSION__}
            </span>
          </Row>
          <Row label="Privacidade" hint="Sem conta, sem rastreamento, sem nuvem. Histórico e arquivos ficam só neste aparelho. Código aberto (licença MIT).">
            <span />
          </Row>
        </Card>
      </div>
      <Sheet open={!!forget} onClose={() => setForget(null)} title={forget ? `Esquecer ${forget.name}?` : undefined}>
        <p className="text-[15px] text-ink-2">A reconexão automática deixa de funcionar e será preciso parear de novo com QR Code ou código. O histórico de mensagens continua neste aparelho.</p>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <Button onClick={() => setForget(null)}>Cancelar</Button>
          <Button
            variant="danger"
            onClick={() => {
              if (forget) store.forgetDevice(forget.device);
              setForget(null);
            }}
            data-testid="confirm-forget"
          >
            Esquecer
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
