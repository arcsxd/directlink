# DirectLink

**Transferência direta, criptografada e sem nuvem de arquivos e mensagens entre dispositivos — com foco em iPhone ⇄ iPhone.**

O DirectLink conecta dois aparelhos por **WebRTC** e envia qualquer tipo de arquivo (de qualquer extensão e tamanho que o aparelho suporte), textos, links e trechos de código **diretamente de um dispositivo para o outro**. Funciona na mesma rede Wi-Fi ou pela internet (redes diferentes, 4G/5G), sem conta, sem armazenamento em servidor e com verificação de integridade SHA-256 de cada arquivo.

Um único frontend (React + TypeScript) roda de duas formas:

| Modo | Como | Recursos extras |
|---|---|---|
| **Web / PWA** | Safari (ou qualquer navegador moderno), instalável na Tela de Início | — |
| **App iOS** | App nativo Swift com `WKWebView` + `NativeBridge` | Seletores nativos (Arquivos/Fotos originais em HEIC/HEVC), gravação em disco de arquivos de vários GB, Compartilhar/Salvar em Fotos/Exportar, Quick Look, leitor de QR nativo, Share Extension, tela sempre ativa e tempo extra em segundo plano |

> Status: MVP funcional. Pareamento, WebRTC, mensagens, arquivos, arquivos grandes, pausa/retomada, reconexão com retomada e histórico estão implementados e **testados automaticamente com dois navegadores reais** (ver [Testes](#testes)). O app iOS precisa ser compilado em um Mac com Xcode; **os testes em dois iPhones físicos ainda precisam ser feitos** — há um roteiro em [docs/TESTING.md](docs/TESTING.md).

---

## Sumário

- [Telas](#telas)
- [Funcionalidades](#funcionalidades)
- [Arquitetura](#arquitetura)
- [Tecnologias](#tecnologias)
- [Estrutura de pastas](#estrutura-de-pastas)
- [Instalação e execução local](#instalação-e-execução-local)
- [Configuração](#configuração)
- [Hospedagem](#hospedagem)
- [STUN e TURN](#stun-e-turn)
- [App iOS (Xcode)](#app-ios-xcode)
- [Testes](#testes)
- [Segurança](#segurança)
- [Limitações conhecidas](#limitações-conhecidas)
- [Como continuar o desenvolvimento](#como-continuar-o-desenvolvimento)
- [Licença](#licença)

## Telas

Capturas de uma sessão real entre dois navegadores (geradas por `tests/e2e/screenshots.mjs`):

| Início | Receber (QR) | Solicitação | Transferindo | Recebido |
|---|---|---|---|---|
| ![Início](docs/screenshots/light-1-inicio.png) | ![Receber](docs/screenshots/light-2-receber-qr.png) | ![Solicitação](docs/screenshots/light-5-solicitacao.png) | ![Transferindo](docs/screenshots/dark-6b-enviando.png) | ![Recebido](docs/screenshots/dark-7-recebido.png) |

Todas as telas, nos temas claro e escuro, estão em [`docs/screenshots`](docs/screenshots).

## Funcionalidades

**Pareamento** (sem cadastro)
- QR Code, código numérico de 6 dígitos e link de convite compartilhável.
- Códigos temporários (10 min, configurável), **de uso único**, com limite de tentativas por IP contra força bruta.
- O QR/link carrega uma chave secreta de 128 bits que **nunca passa pelo servidor** e autentica a conexão automaticamente; pelo código numérico, os dois aparelhos mostram **emojis de segurança** (SAS) para comparação.

**Transferência**
- Qualquer formato: JPG, PNG, HEIC, WebP, GIF, MP4, MOV/HEVC, áudio, PDF, DOC(X), XLS(X), PPT(X), ZIP, RAR, TXT, CSV, código, binários, extensões personalizadas. Não há lista de tipos permitidos: tudo é transferido como bytes.
- Vários arquivos + mensagem no mesmo envio; envio nos dois sentidos na mesma sessão.
- Mensagens: textos curtos e longos (acima de 32 mil caracteres viram `.txt` automaticamente), links clicáveis, código em fonte monoespaçada, copiar/compartilhar.
- Recebimento automático de aparelhos pareados (padrão) ou, se preferir, o destinatário **aceita ou recusa** cada envio antes de qualquer byte ser transmitido (Ajustes → Aceitar automaticamente).
- Notificação local quando algo chega com o app em segundo plano (opcional; veja os limites do iOS em [docs/LIMITS.md](docs/LIMITS.md)).
- Progresso em tempo real: porcentagem, velocidade, enviado/confirmado/recebido, tempo restante, estado e rota da conexão (rede local, P2P direto ou via TURN).
- Pausar/continuar e cancelar por qualquer um dos lados.

**Arquivos grandes**
- Blocos configuráveis (16–256 KB), leitura progressiva (`File.slice` / leitura nativa por faixa), sem carregar arquivos inteiros na memória.
- Controle de fluxo em dois níveis: `bufferedAmount` do DataChannel **e** janela de confirmação da aplicação (o receptor confirma bytes *gravados*).
- Gravação em disco durante o recebimento: app iOS (Documents/Received) ou OPFS no navegador quando disponível.
- SHA-256 incremental dos dois lados e verificação por arquivo.
- **Retomada após queda de conexão** a partir do último byte gravado.

**Histórico local** de enviados, recebidos e mensagens (data, tamanho, estado, SHA-256), salvo apenas no aparelho, com filtros e reabertura de arquivos ainda disponíveis.

**Interface**: mobile-first, modo claro/escuro, áreas seguras do iPhone, animações discretas, feedback háptico no app.

## Arquitetura

```
 iPhone A (Safari, PWA ou app)                         iPhone B
 ┌──────────────────────────┐                     ┌──────────────────────────┐
 │ React UI                 │                     │ React UI                 │
 │ Session ─ TransferManager│◄═══ WebRTC ════════►│ Session ─ TransferManager│
 │   │ PeerLink (DataChannel)│  DTLS/SCTP, P2P    │   │                      │
 │   │ NativeBridge (app) ───┼─► Swift            │   │                      │
 └───┼──────────────────────┘  (ou via TURN,      └───┼──────────────────────┘
     │  WebSocket               cifrado)              │  WebSocket
     └────────────► Servidor de sinalização ◄─────────┘
                    (Node.js; só troca SDP/ICE;
                     nunca vê arquivos ou mensagens)
```

- **Sinalização ≠ transferência.** O servidor WebSocket apenas cria salas, relaciona os dois aparelhos pelo código e repassa ofertas/respostas SDP e candidatos ICE. Ele não armazena nada em disco e nunca recebe conteúdo.
- **Dados** trafegam por um `RTCDataChannel` ordenado e confiável. Mensagens de controle são JSON; arquivos vão em quadros binários com cabeçalho de 16 bytes (handle + offset).
- **STUN** descobre o endereço público; **TURN** retransmite (ainda cifrado ponta a ponta) quando NAT/firewall impedem a conexão direta.
- **Reconexão**: queda detectada por estado ICE e keep-alive; o host tenta *ICE restart* e, se preciso, recria a `RTCPeerConnection` (mesmo certificado DTLS); o WebSocket reconecta com token de retomada; a transferência continua do offset persistido.

Detalhes do protocolo, máquina de estados e decisões em [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Tecnologias

| Componente | Tecnologia | Por quê |
|---|---|---|
| Frontend | React 19 + TypeScript + Vite + Tailwind CSS 4 | Um único código para Safari, PWA e WKWebView |
| P2P | WebRTC DataChannel | Único transporte P2P disponível no Safari/WKWebView, com DTLS obrigatório e NAT traversal |
| Sinalização | Node.js + `ws` | Leve, sem estado persistente, fácil de hospedar |
| Hash | SHA-256 incremental (`@noble/hashes`, auditada) | Web Crypto não tem hash incremental; necessário para arquivos de GB |
| Autenticação | HMAC-SHA256 sobre fingerprints DTLS + SAS | Protege contra servidor de sinalização malicioso |
| App iOS | Swift, SwiftUI, `WKWebView`, `WKScriptMessageHandlerWithReply`, `WKURLSchemeHandler` | Container nativo com ponte segura baseada em Promises |
| Recursos nativos | `UIDocumentPickerViewController`, `PHPickerViewController`, `UIActivityViewController`, `QLPreviewController`, `PHPhotoLibrary`, AVFoundation, Share Extension | |
| Projeto Xcode | XcodeGen (`ios/project.yml`) | Projeto reprodutível e revisável em PR |
| CI/CD | GitHub Actions + GitHub Pages | Testes, builds (incl. iOS em macOS) e deploy |

## Estrutura de pastas

```
directlink/
├── shared/                 # Protocolo (tipos, quadros binários, validação, pareamento) — usado por todos
├── signaling/              # Servidor de sinalização WebSocket (Node.js)
│   ├── src/                # server, salas, rate limit, credenciais TURN
│   ├── tests/              # testes com clientes WebSocket reais
│   ├── config/             # exemplos de .env e coturn
│   └── Dockerfile
├── frontend/               # App web (React) — o mesmo para Safari, PWA e app iOS
│   ├── src/core/           # Lógica: sessão, WebRTC, transferência, arquivos, auth, histórico
│   ├── src/native/         # NativeBridge (lado JavaScript)
│   ├── src/pages/          # Início, Pareamento, Sessão, Histórico, Ajustes
│   ├── src/components/     # Componentes de UI
│   ├── src/hooks/          # Store da aplicação
│   ├── src/styles/         # Tailwind + tema
│   ├── public/             # PWA (manifest, service worker, ícones)
│   └── tests/              # Testes do motor de transferência e autenticação
├── ios/
│   ├── project.yml         # Especificação XcodeGen → DirectLink.xcodeproj
│   ├── Config/             # xcconfig (bundle id, time, App Group, modo web)
│   ├── DirectLink/         # App: App/, WebView/, NativeBridge/, FileManager/, Scanner/, WebApp/ (build web)
│   ├── ShareExtension/     # "Compartilhar › DirectLink"
│   └── DirectLinkTests/    # XCTest (ponte e armazenamento)
├── tests/e2e/              # Testes ponta a ponta: 2 navegadores + sinalização real + WebRTC real
├── docs/                   # Arquitetura, segurança, limites, iOS, deploy, testes
├── scripts/                # dev, geração de ícones, cópia do build para o iOS
└── .github/workflows/      # CI, deploy do GitHub Pages, build iOS
```

## Instalação e execução local

Requisitos: **Node.js 20.11+** (recomendado 22) e npm. Para o app iOS: macOS + Xcode 15+ + [XcodeGen](https://github.com/yonaskolb/XcodeGen).

```bash
git clone https://github.com/<voce>/directlink.git
cd directlink
npm install
npm run dev          # sinalização em :8787 + frontend em :5173
```

Abra `http://localhost:5173` em duas abas/navegadores para testar no computador.

**Testar com iPhones na mesma rede:** o Safari só libera câmera e alguns recursos em HTTPS. Para o fluxo completo use o app iOS apontando para o servidor de desenvolvimento, ou exponha o frontend e a sinalização com HTTPS (por exemplo com um túnel) e gere o frontend com `VITE_SIGNALING_URL=wss://…` (ou abra um convite com `?s=wss://…`). Sem HTTPS, o pareamento por código e as transferências funcionam, mas o leitor de QR pela câmera do navegador não.

Comandos úteis:

```bash
npm run typecheck    # TypeScript em todos os pacotes
npm test             # testes unitários (shared, signaling, frontend)
npm run test:e2e     # ponta a ponta com 2 Chromium reais (requer Playwright + Chromium)
npm run build        # build da sinalização e do frontend
npm run build:pages  # build para GitHub Pages
npm run build:ios    # build do frontend embutido no app iOS (ios/DirectLink/WebApp)
```

## Configuração

Tudo por variáveis de ambiente — **nenhum segredo no repositório**.

**Frontend** (`frontend/.env.local`, ver `frontend/.env.example`):

| Variável | Descrição |
|---|---|
| `VITE_SIGNALING_URL` | URL `wss://` do servidor de sinalização. Em dev, padrão `ws://<host>:8787` |
| `VITE_PUBLIC_URL` | URL pública do app (usada nos links de convite gerados dentro do app iOS) |
| `VITE_BASE` | Caminho base no GitHub Pages (ex.: `/directlink/`) |
| `VITE_APP_NAME` | Nome exibido (branding) |
| `VITE_ICE_SERVERS` | JSON opcional de servidores ICE extras |

O servidor de sinalização e os servidores ICE vêm do build (variáveis acima); a tela de Ajustes não expõe opções técnicas. Nome, cores e logotipo ficam em `frontend/src/config/brand.ts`, `frontend/src/components/Logo.tsx` e `frontend/public/icon.svg` (rode `node scripts/gen-icons.mjs` para regerar os PNG do PWA e do ícone iOS).

**Sinalização** (ver `signaling/config/.env.example`): `PORT`, `ALLOWED_ORIGINS` (**obrigatório em produção**; inclua `dlapp://localhost` para o app iOS), `TRUST_PROXY`, `CODE_LENGTH`, `CODE_TTL_SECONDS`, `RESUME_GRACE_SECONDS`, `JOIN_FAIL_LIMIT`, `CREATE_LIMIT`, `MAX_CONNECTIONS_PER_IP`, `STUN_URLS`, `TURN_URLS`, `TURN_SECRET`, `TURN_TTL_SECONDS`.

## Hospedagem

- **Frontend → GitHub Pages**: o workflow `.github/workflows/pages.yml` publica a cada push na `main`. Em *Settings › Pages* escolha "GitHub Actions" e crie a variável de repositório `SIGNALING_URL` (ex.: `wss://directlink-signaling.onrender.com`).
- **Sinalização → servidor separado** (o GitHub Pages só serve arquivos estáticos e não pode ser sinalização nem TURN): Docker (`signaling/Dockerfile`), Render (`render.yaml`), Fly.io (`fly.toml.example`), Railway, VPS etc. Exige suporte a WebSocket e HTTPS (`wss://`).
- **TURN → VPS com IP público** (coturn). Ver abaixo.

Passo a passo em [docs/DEPLOY.md](docs/DEPLOY.md).

## STUN e TURN

- **STUN** padrão: `stun.l.google.com:19302` e `stun.cloudflare.com:3478` (altere com `STUN_URLS`).
- **TURN** é necessário em NATs simétricos e em muitas redes móveis/corporativas. Use o coturn com `use-auth-secret`: configure o mesmo segredo em `static-auth-secret` (coturn) e `TURN_SECRET` (sinalização). O servidor de sinalização gera **credenciais temporárias** (HMAC, padrão "TURN REST API") a cada sessão; o segredo nunca vai ao cliente.
- Exemplo pronto: `docker-compose.yml` (sinalização + coturn) e `signaling/config/turnserver.conf.example`.
- A tela da sessão mostra se a conexão está em **Rede local**, **P2P direto** ou **Via TURN**.

## App iOS (Xcode)

```bash
npm install
npm run build:ios                      # gera ios/DirectLink/WebApp
cp ios/Config/Local.xcconfig.example ios/Config/Local.xcconfig   # defina DEVELOPMENT_TEAM e BUNDLE_ID_PREFIX
brew install xcodegen
./ios/scripts/generate-project.sh      # gera ios/DirectLink.xcodeproj
open ios/DirectLink.xcodeproj
```

No Xcode: selecione o esquema **DirectLink**, um iPhone conectado e ▶︎ Run. Para a Share Extension, habilite o App Group `group.<prefixo>.directlink` nos dois targets (Signing & Capabilities). Para gerar o app para TestFlight/App Store: *Product › Archive*. Guia completo, modos *bundled*/*remote*, permissões e checklist da App Store em [docs/IOS.md](docs/IOS.md).

## Testes

| Nível | O que cobre | Como rodar |
|---|---|---|
| Unitários `shared` | Quadros binários, convites, validação de mensagens | `npm test -w shared` |
| Unitários `signaling` | Pareamento, uso único do código, força bruta, retomada, allowlist de origem, expiração, credenciais TURN — com sockets reais | `npm test -w signaling` |
| Unitários `frontend` | Motor de transferência: vários arquivos, arquivo vazio, texto longo, recusa, corrupção detectada por SHA-256, pausa, cancelamento, **retomada após queda**; autenticação (HMAC/SAS) | `npm test -w frontend` |
| **Ponta a ponta** | 2 processos Chromium independentes + servidor de sinalização real + **WebRTC real**: pareamento por código (SAS igual nos dois) e por link (verificado), texto + 9 tipos de arquivo comparados por SHA-256 (Node × Web Crypto), resposta no sentido inverso, recusa, pausa (envio para de fato), cancelamento, **queda da conexão no meio → reconexão → retomada**, **arquivo de 1 GB** com memória limitada | `npm run test:e2e` |
| XCTest (iOS) | Validação da ponte, gravação em streaming, nomes únicos, path traversal | CI `ios.yml` ou Xcode ⌘U |
| **Manual em iPhones** | Roteiro completo em [docs/TESTING.md](docs/TESTING.md) | — |

Resultado da última execução local dos testes ponta a ponta (Chromium headless, loopback): 1 GB em ~26 s com SHA-256 conferido e pico de heap JS de ~51 MB no receptor e ~70 MB no emissor. Esses números **não** representam iPhones nem redes reais.

## Segurança

Resumo (detalhes e limitações em [docs/SECURITY.md](docs/SECURITY.md)):

- Todo o conteúdo trafega cifrado ponta a ponta por **DTLS** (WebRTC); servidores TURN só veem dados cifrados.
- O **servidor de sinalização não é confiável por design**: a chave secreta do QR/link autentica as impressões digitais DTLS (HMAC-SHA256); no código numérico, os **emojis de segurança** permitem verificação humana. Falha de verificação encerra a conexão.
- Códigos temporários, de uso único, com limite de tentativas; tokens de retomada secretos; allowlist de origem; limites de mensagens e conexões.
- Só aparelhos pareados podem enviar; o aceite manual de cada envio é opcional (Ajustes). Todas as mensagens do par são validadas.
- SHA-256 por arquivo; arquivo corrompido é descartado.
- `NativeBridge`: só aceita chamadas do frame principal da origem do app, métodos em lista branca e parâmetros validados; o JavaScript nunca manipula caminhos de arquivo.
- Sem contas, sem analytics, sem armazenamento em nuvem; histórico apenas local.

## Limitações conhecidas

Resumo (detalhes por plataforma em [docs/LIMITS.md](docs/LIMITS.md)):

- **Segundo plano no iOS**: Safari e apps são suspensos ao sair para outro app ou bloquear a tela. O app pede ~30 s extras e mantém a tela ativa durante transferências; ao voltar, a conexão é refeita e a transferência continua do ponto onde parou (dentro da janela de retomada, padrão 2 min). Não existe transferência contínua em segundo plano via WebRTC no iOS.
- **Safari sem gravação em disco**: se o navegador não oferecer `createWritable` no OPFS, o recebimento fica em memória — para vários GB use o app iOS.
- **Seletor de fotos do Safari** pode converter HEIC/HEVC para formatos compatíveis; o app usa o `PHPicker` com o original.
- **Retomada** exige que as duas páginas/apps continuem abertos (o estado da transferência é mantido em memória durante a sessão).
- **Redes restritivas** (NAT simétrico, isolamento de clientes em Wi-Fi de visitantes) exigem TURN.
- O app iOS **não foi compilado neste ambiente** (sem macOS); o workflow `ios.yml` compila e roda os XCTests em um runner macOS.

## Como continuar o desenvolvimento

1. Leia [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (protocolo e fluxos) e [docs/SECURITY.md](docs/SECURITY.md).
2. A lógica central fica em `frontend/src/core/` e não depende de React: `session.ts` (orquestração), `peer.ts` (WebRTC), `transfer.ts` (protocolo de transferência), `files.ts` (fontes/destinos), `auth.ts`.
3. Mudanças no protocolo: atualize `shared/src/protocol.ts` e `shared/src/validate.ts` e incremente `PROTOCOL_VERSION`.
4. Novos recursos nativos: adicione o método em `BridgeRequest.allowedMethods`, implemente em `NativeBridge.handle` e tipifique em `frontend/src/native/bridge.ts`.
5. Rode `npm run typecheck && npm test && npm run test:e2e` antes de abrir PR.

Ideias de evolução: retomada após recarregar a página (persistir estado em IndexedDB/OPFS), múltiplos DataChannels para maior vazão, PAKE (SPAKE2/CPace) para autenticar também o código numérico, Universal Links, Android nativo.

## Licença

[MIT](LICENSE).
