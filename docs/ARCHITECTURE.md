# Arquitetura do DirectLink

## Visão geral

```
┌─────────────────────────── frontend (React/TS) ───────────────────────────┐
│ pages/ + components/   ← UI (mesma para Safari, PWA e WKWebView)          │
│ hooks/store.ts         ← estado da aplicação (useSyncExternalStore)       │
│ core/session.ts        ← orquestra sinalização, WebRTC, auth, reconexão   │
│ core/signaling.ts      ← cliente WebSocket com reconexão + token          │
│ core/peer.ts           ← RTCPeerConnection + DataChannel + rota (stats)   │
│ core/auth.ts           ← HMAC das fingerprints DTLS + SAS (emojis)        │
│ core/transfer.ts       ← protocolo de transferência (independe do meio)   │
│ core/files.ts          ← fontes (File/nativo) e destinos (nativo/OPFS/RAM)│
│ core/history.ts        ← histórico local                                  │
│ native/bridge.ts       ← NativeBridge (JS) → WKScriptMessageHandlerWithReply│
└───────────────────────────────────────────────────────────────────────────┘
shared/      ← tipos do protocolo, quadros binários, validação (cliente e servidor)
signaling/   ← servidor WebSocket (salas, códigos, rate limit, credenciais TURN)
ios/         ← container Swift (WKWebView, NativeBridge, FileStore, pickers, Share Extension)
```

`core/` não depende de React: pode ser reutilizado (ex.: outra UI) e testado isoladamente. O motor de transferência (`TransferManager`) recebe um `Channel` abstrato — nos testes unitários é um canal em memória; no app é o DataChannel.

## Fluxo de pareamento

```
Host (mostra QR)              Servidor               Convidado (digita/escaneia)
  │ {t:create}  ─────────────► │
  │ ◄──────── {t:created, code, roomId, peerId, token, ice}
  │ mostra QR = <app>#/join/<code>.<segredo>   (segredo NUNCA vai ao servidor)
  │                            │ ◄──────────── {t:join, code}
  │                            │ código removido do índice (uso único)
  │ ◄──── {t:peer-joined}      │ ────────────► {t:joined, ice}
  │ cria RTCPeerConnection + DataChannel, offer
  │ {t:signal, description} ─► │ ────────────► setRemoteDescription, answer
  │ ◄───────────────────────── │ ◄──────────── {t:signal, description}
  │ ◄═══ candidatos ICE trocados pelo servidor ═══►
  │ ════════════ DataChannel aberto (DTLS) ════════════
  │ hello {name, platform, proof?}  ◄═══════════════►  hello
  │ verifica proof (HMAC) ou mostra SAS
```

O host é sempre quem faz a *offer*. Cada negociação carrega `gen` (geração da PeerConnection) para distinguir uma reconstrução de um ICE restart.

## Protocolo de sinalização (WebSocket, JSON)

Cliente → servidor: `create`, `join{code}`, `resume{roomId,peerId,token}`, `signal{data}`, `leave`, `ping`.
Servidor → cliente: `created`, `joined`, `resumed{peerPresent}`, `peer-joined`, `peer-left{temporary}`, `peer-resumed`, `signal{data}`, `error{code}`, `pong`.

Regras do servidor:
- No máximo 2 pares por sala; código de uso único com TTL (`CODE_TTL_SECONDS`).
- Par desconectado mantém a vaga por `RESUME_GRACE_SECONDS` e volta com o token secreto.
- Falhas de `join`/`resume` contam para o limite por IP (`JOIN_FAIL_LIMIT` em 10 min).
- Limites de conexões por IP, mensagens por socket (300/10 s) e tamanho de mensagem (128 KB).
- Nada é gravado em disco; o estado vive apenas na memória do processo.

## Protocolo entre pares (DataChannel)

Canal único `directlink`, ordenado e confiável. Mensagens de controle em JSON (validadas por `shared/src/validate.ts`), dados de arquivo em quadros binários:

```
offset  tipo  campo
0       u8    magic 0xD1
1       u8    versão (1)
2       u16   reservado
4       u32   handle do arquivo (definido na offer)
8       f64   offset do bloco no arquivo
16      ...   bytes
```

| Mensagem | Sentido | Função |
|---|---|---|
| `hello` | ambos | nome, plataforma, `proof` HMAC, tamanho máx. de bloco |
| `offer` | emissor → receptor | lista de itens (arquivos com handle/tamanho/MIME; textos com prévia) |
| `accept` / `reject` | receptor → emissor | decisão do usuário |
| `text` | emissor → receptor | texto completo (após aceite) |
| `file-start` | emissor → receptor | início/retomada de um arquivo em `offset` |
| *(binário)* | emissor → receptor | blocos |
| `ack` | receptor → emissor | bytes **gravados** (a cada 1 MB) — janela de fluxo |
| `file-end` | emissor → receptor | SHA-256 calculado pelo emissor |
| `verified` | receptor → emissor | resultado da verificação |
| `done` | receptor → emissor | transferência concluída |
| `pause` / `resume` / `cancel` | ambos | controles |
| `resume-request` | receptor → emissor | após reconexão: offsets persistidos por item |
| `ping` / `pong` / `bye` | ambos | keep-alive e encerramento |

### Handshake (`hello`) e canal pronto

Em raros casos (cerca de 1 em cada 30 pareamentos nos testes automatizados com Chromium), a primeira mensagem enviada logo após o canal abrir não chega ao lado que criou o canal. Por isso:

1. Cada lado reenvia `hello` a cada 1 s (até 20 vezes) até receber o `hello` do par **naquele canal**.
2. Receber um `hello` repetido significa que o par ainda não recebeu o nosso, então ele é respondido com outro `hello`.
3. O motor de transferências só recebe o canal depois da troca dos dois `hello`. Mensagens de transferência que chegarem antes disso (por exemplo, o `resume-request` de um par que concluiu o handshake primeiro) ficam numa fila e são entregues na ordem, logo após o vínculo.

O `Session` mantém em memória um registro curto de eventos de conexão (sem conteúdo), usado pelos testes E2E para diagnosticar falhas.

### Controle de fluxo

1. **Buffer local**: o emissor só envia enquanto `bufferedAmount < 4 MB` e acorda com `bufferedamountlow` (limiar 1 MB), com verificação periódica de segurança.
2. **Janela de confirmação**: o emissor não fica mais de 32 MB à frente do último `ack`. O `ack` só é enviado depois que o bloco foi **gravado** — se o disco do receptor for lento, o emissor espera, e a memória não cresce.
3. O tamanho do bloco é `min(padrão de 64 KB, maxChunk do par, sctp.maxMessageSize − 16)` (não é mais ajustável pela interface).

### Integridade

Os dois lados calculam SHA-256 incremental (`@noble/hashes`). O receptor compara com o valor do `file-end` e também confere o tamanho; se divergir, o arquivo é descartado e marcado como falho.

### Retomada após queda

- O receptor sabe exatamente quantos bytes gravou de cada arquivo (e mantém o estado do hash).
- Quando o DataChannel volta, o receptor envia `resume-request{offsets}`; o emissor recalcula o hash do prefixo localmente (lendo do disco) e continua do offset.
- Mensagens perdidas (`verified`, `done`, `accept`) são reconciliadas: `file-start` de um item já concluído faz o receptor reenviar o veredito; ofertas não respondidas são reenviadas.

## Reconexão

| Evento | Ação |
|---|---|
| ICE `disconnected` por > 4 s, `failed`, canal fechado ou 20 s sem tráfego | estado `reconnecting`, transferências `interrupted` |
| Host | 1ª tentativa: ICE restart; depois recria a PeerConnection (`gen+1`, mesmo certificado DTLS) a cada 8 s |
| Convidado | pede `restart-request` ao host via sinalização |
| WebSocket caiu | reconexão exponencial (até 15 s) + `resume` com token |
| App volta ao primeiro plano | verifica tudo imediatamente |
| 3 min sem sucesso | sessão encerrada |

## Armazenamento

| Onde | Envio (fonte) | Recebimento (destino) |
|---|---|---|
| App iOS | arquivo copiado para `tmp/Outbox`, lido por faixas via ponte | `tmp/Incoming` → `Documents/Received` (visível no app Arquivos) |
| Navegador com OPFS `createWritable` | `File.slice()` | OPFS `received/<tid>/<nome>` |
| Navegador sem OPFS gravável | `File.slice()` | memória (Blobs de 8 MB) |

## Decisões de arquitetura

- **WebRTC em vez de WebSocket relay/HTTP upload**: é a única forma de P2P em Safari/WKWebView e garante criptografia ponta a ponta mesmo via TURN.
- **Um DataChannel ordenado** simplifica a retomada (offsets contíguos). Vários canais podem aumentar a vazão no futuro.
- **Host sempre faz a offer**: elimina *glare* sem a complexidade do "perfect negotiation".
- **Frontend embutido no app (modo bundled)** via `WKURLSchemeHandler` (`dlapp://localhost`): funciona offline, inicia rápido e é o recomendado para a App Store; o modo `remote` carrega a URL publicada.
- **`WKScriptMessageHandlerWithReply`** dá Promises nativas ao JS sem IDs de callback ou `evaluateJavaScript` com strings concatenadas.
- **XcodeGen**: o `.xcodeproj` é gerado a partir de `project.yml`, evitando conflitos e permitindo revisão.
- **Sem banco de dados no servidor**: nada a vazar, escala horizontal limitada apenas por *sticky sessions* (as duas pontas precisam do mesmo processo; para várias instâncias use um balanceador com afinidade por código/sala ou um backend compartilhado como Redis — não implementado).
