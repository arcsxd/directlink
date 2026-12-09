import { useState } from 'react';
import { DEFAULTS } from '@directlink/shared';
import { store, useApp } from '../hooks/store.ts';
import { defaultSignalingUrl, clampChunk, type Theme } from '../core/settings.ts';
import { detectPlatform, platformLabel } from '../core/platform.ts';
import { brand } from '../config/brand.ts';
import { Button, Card, Header, SectionTitle, cx } from '../components/UI.tsx';
import { formatBytes } from '../core/format.ts';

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

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className={cx('relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors', on ? 'bg-ok' : 'bg-surface-2 ring-1 ring-line')}
    >
      <span className={cx('absolute left-0 top-[2px] h-[27px] w-[27px] rounded-full bg-white shadow transition-transform', on ? 'translate-x-[22px]' : 'translate-x-[2px]')} />
    </button>
  );
}

export function SettingsPage() {
  const settings = useApp((s) => s.settings);
  const caps = useApp((s) => s.caps);
  const [sig, setSig] = useState(settings.signalingUrl);
  const [ice, setIce] = useState(settings.extraIce);
  const update = (patch: Partial<typeof settings>) => store.updateSettings({ ...settings, ...patch });
  const storage = caps.native ? 'Arquivos do app (disco)' : caps.opfsWritable ? 'Armazenamento do site — OPFS (disco)' : 'Memória (limitado)';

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
              className="w-40 rounded-xl bg-surface-2 px-3 py-2 text-right text-[15px] outline-none focus:ring-2 focus:ring-accent"
            />
          </Row>
          <Row label="Aparência">
            <div className="flex rounded-xl bg-surface-2 p-0.5">
              {(['system', 'light', 'dark'] as Theme[]).map((t) => (
                <button
                  key={t}
                  onClick={() => update({ theme: t })}
                  className={cx('rounded-[10px] px-3 py-1.5 text-[13px] font-semibold', settings.theme === t ? 'bg-surface shadow-sm' : 'text-ink-2')}
                >
                  {{ system: 'Auto', light: 'Claro', dark: 'Escuro' }[t]}
                </button>
              ))}
            </div>
          </Row>
          <Row label="Manter tela ativa" hint="Evita que o iPhone bloqueie a tela durante transferências (o iOS pode suspender a conexão em segundo plano).">
            <Toggle on={settings.keepAwake} onChange={(v) => update({ keepAwake: v })} />
          </Row>
        </Card>

        <SectionTitle>Transferência</SectionTitle>
        <Card className="divide-y divide-line">
          <Row label="Tamanho do bloco" hint={`Entre ${formatBytes(DEFAULTS.minChunkSize)} e ${formatBytes(DEFAULTS.maxChunkSize)}. Padrão ${formatBytes(DEFAULTS.chunkSize)} (mais compatível).`}>
            <select
              value={settings.chunkSize}
              onChange={(e) => update({ chunkSize: clampChunk(Number(e.target.value)) })}
              className="rounded-xl bg-surface-2 px-3 py-2 text-[15px] outline-none"
            >
              {[16, 32, 64, 128, 256].map((k) => (
                <option key={k} value={k * 1024}>
                  {k} KB
                </option>
              ))}
            </select>
          </Row>
          <Row label="Recebimento grava em">
            <span className="text-right text-[13px] text-ink-2">{storage}</span>
          </Row>
        </Card>

        <SectionTitle>Rede</SectionTitle>
        <Card className="space-y-3 p-4">
          <div>
            <label className="text-[14px] font-medium">Servidor de sinalização (WebSocket)</label>
            <input
              value={sig}
              onChange={(e) => setSig(e.target.value)}
              placeholder={defaultSignalingUrl()}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="mt-1.5 w-full rounded-xl bg-surface-2 px-3 py-2.5 font-mono text-[13px] outline-none focus:ring-2 focus:ring-accent"
            />
            <p className="mt-1 text-[12px] text-ink-2">Vazio = padrão ({defaultSignalingUrl()}). O servidor só intermedeia a conexão; nunca recebe arquivos.</p>
          </div>
          <div>
            <label className="text-[14px] font-medium">Servidores ICE extras (JSON, opcional)</label>
            <textarea
              value={ice}
              onChange={(e) => setIce(e.target.value)}
              rows={3}
              placeholder='[{"urls":"turn:turn.exemplo.com:3478","username":"u","credential":"c"}]'
              spellCheck={false}
              className="mt-1.5 w-full rounded-xl bg-surface-2 px-3 py-2.5 font-mono text-[12px] outline-none focus:ring-2 focus:ring-accent"
            />
            <p className="mt-1 text-[12px] text-ink-2">Normalmente o servidor de sinalização já fornece STUN/TURN com credenciais temporárias.</p>
          </div>
          <Button
            variant="primary"
            className="w-full"
            disabled={sig === settings.signalingUrl && ice === settings.extraIce}
            onClick={() => {
              if (sig && !/^wss?:\/\//.test(sig.trim())) return store.toast('Use uma URL ws:// ou wss://', 'error');
              if (ice.trim()) {
                try {
                  if (!Array.isArray(JSON.parse(ice))) throw new Error();
                } catch {
                  return store.toast('JSON de ICE inválido', 'error');
                }
              }
              update({ signalingUrl: sig.trim(), extraIce: ice.trim() });
              store.toast('Ajustes de rede salvos (valem para a próxima conexão)', 'success');
            }}
          >
            Salvar rede
          </Button>
        </Card>

        <SectionTitle>Sobre</SectionTitle>
        <Card className="divide-y divide-line">
          <Row label="Versão">
            <span className="text-[14px] text-ink-2">
              {brand.name} {__APP_VERSION__}
            </span>
          </Row>
          <Row label="Modo">
            <span className="text-[14px] text-ink-2">{platformLabel[detectPlatform()]}</span>
          </Row>
          <Row label="Privacidade" hint="Sem conta, sem rastreamento, sem nuvem. Histórico e arquivos ficam só neste aparelho. Código aberto (licença MIT).">
            <span />
          </Row>
        </Card>
      </div>
    </div>
  );
}
