# Limites práticos por plataforma

Tudo o que é "dependente de versão" é **detectado em tempo de execução** pelo app (`core/platform.ts › detectCapabilities`) — o DirectLink escolhe o melhor caminho disponível e mostra avisos quando cai para um modo limitado.

## Resumo

| Aspecto | App iOS (WKWebView + Swift) | Safari iOS / PWA | Chrome/Edge/Firefox desktop e Android |
|---|---|---|---|
| WebRTC DataChannel | Sim (WKWebView ≥ iOS 14.3; app exige iOS 16) | Sim | Sim |
| Envio de arquivos grandes | Leitura por faixas do arquivo copiado (`tmp/Outbox`); exige espaço livre para a cópia | `File.slice` — leitura direta do arquivo escolhido | `File.slice` |
| Recebimento grande | Gravação em disco (`Documents/Received`); checa espaço livre antes (+200 MB de margem) | OPFS se houver `createWritable`; senão **memória** | OPFS (Chromium) / memória |
| Limite prático de tamanho | Espaço livre no aparelho | Com OPFS: cota de armazenamento do site (o app consulta `navigator.storage.estimate()` antes do aceite e avisa se não couber; pede `persist()` ao aceitar); sem OPFS: RAM disponível (cuidado acima de ~1 GB) | Cota do site / RAM |
| Fotos e vídeos originais (HEIC/HEVC) | Sim (`PHPicker`, `.current`) | O seletor do Safari pode converter para JPEG/H.264 | n/a |
| Salvar recebidos | Compartilhar, Salvar em Fotos, Exportar para Arquivos, Quick Look, pasta no app Arquivos | Folha de compartilhamento (`navigator.share`) ou download | Download |
| Segundo plano | ~30 s extras (`beginBackgroundTask`) e depois suspensão | Suspensão em segundos ao sair/bloquear | Abas em segundo plano continuam (com limitação de timers) |
| Tela ativa durante transferência | `isIdleTimerDisabled` | Screen Wake Lock (quando suportado) | Wake Lock |
| Leitor de QR | Nativo (AVFoundation) | Câmera via `getUserMedia` (requer HTTPS) | Câmera (HTTPS) |
| Receber de outros apps | Share Extension → caixa de entrada | Não | Não |

## Aparelhos lembrados e conversas

- Depois do primeiro pareamento, os dois aparelhos guardam (só localmente) um segredo compartilhado. Ao abrir o app, ele procura o último aparelho automaticamente — **sem QR nem código**.
- **Não há entrega offline.** Não existe servidor que guarde mensagens: a conexão é direta entre os aparelhos, então **os dois apps precisam estar abertos ao mesmo tempo** para enviar/receber. Com o outro app fechado, a conversa mostra "Aguardando…" e conecta sozinha assim que ele abrir.
- A conversa (mensagens e arquivos recebidos/enviados) fica no histórico do próprio aparelho e aparece mesmo offline. Apagar o histórico ou os dados do site/app apaga também o aparelho lembrado (será preciso parear por QR de novo).
- "Esquecer" um aparelho em Ajustes remove o segredo localmente.

## Notificações

- Opcionais (Ajustes → Notificações). São **notificações locais** geradas pelo próprio app quando algo chega com ele em segundo plano — não há servidor de push.
- PWA no iPhone: só com o app adicionado à Tela de Início, iOS 16.4+. O iOS suspende o web app poucos segundos depois que você sai dele; daí em diante nada chega (nem notificação) até reabrir.
- App iOS nativo: com notificações ligadas e um aparelho conectado, o app pede ao iOS o tempo extra de segundo plano (~30 s) para continuar recebendo e notificando; depois disso também é suspenso.
- Avisar com o app totalmente fechado exigiria Web Push/APNs via servidor (chaves VAPID/APNs) e ainda assim a entrega só acontece com os dois apps abertos.

## iOS: segundo plano e suspensão

- O iOS **suspende** apps e páginas que vão para segundo plano. WebRTC não é um modo de segundo plano permitido (não há `UIBackgroundModes` legítimo para transferência P2P genérica — usar áudio/VoIP como truque viola as regras da App Store).
- O app solicita tempo extra (`beginBackgroundTask`, tipicamente ~30 s) quando há transferência ativa e mantém a tela acesa enquanto está em primeiro plano.
- Ao voltar, o DirectLink reconecta e **retoma do último byte gravado**, desde que:
  - as duas pontas ainda estejam com a sessão aberta (o estado da transferência vive em memória);
  - a volta ocorra dentro de `RESUME_GRACE_SECONDS` (padrão 120 s) no servidor e de 3 min no cliente.
- Se o iOS encerrar o processo (pressão de memória ou o usuário fechar o app), a transferência em andamento é perdida; reenvie.

## Memória

- Nenhum lado carrega arquivos inteiros: o emissor lê blocos; o receptor grava blocos. A janela de confirmação (32 MB) limita o que fica "em voo".
- Medição no teste automatizado (Chromium, 1 GB): pico de heap JS de ~51 MB no receptor e ~70 MB no emissor.
- No app iOS, cada bloco passa pela ponte em Base64 (lotes de 1 MB na gravação, blocos de até 256 KB na leitura): ~33% de overhead de CPU na ponte, sem acumular memória.
- Se o iOS encerrar o processo de conteúdo web por memória, o app recarrega a interface (`webViewWebContentProcessDidTerminate`).

## Rede e vazão

- Vazão real depende do Wi-Fi/rede móvel, do caminho (direto x TURN) e da CPU (SHA-256 e Base64 em JavaScript). Em loopback (Chromium) medimos ~39 MB/s; em iPhones espere menos — meça com o roteiro de [TESTING.md](TESTING.md).
- **TURN** adiciona latência e é limitado pela banda do servidor.
- Redes com **isolamento de clientes** (Wi-Fi de hotel/visitantes) bloqueiam a conexão direta na LAN: a conexão sai por STUN (se o roteador permitir *hairpin*) ou por TURN.
- **NAT simétrico/CGNAT** (comum em 4G/5G) frequentemente exige TURN.
- iOS pode pedir permissão de **Rede Local** para conexões diretas na LAN (texto em `NSLocalNetworkUsageDescription`).

## Tamanho de mensagens

- Bloco padrão 64 KB (compatível com todos os navegadores atuais); configurável até 256 KB e limitado automaticamente a `sctp.maxMessageSize`.
- Textos acima de 32.000 caracteres são enviados como `mensagem.txt`.
- Até 200 itens por envio (envios maiores são divididos automaticamente).

## WKWebView

- `crypto.subtle` e OPFS dependem de contexto seguro, cujo tratamento para esquemas customizados varia; por isso o núcleo **não depende** deles (hash com `@noble/hashes`, armazenamento pela ponte nativa).
- O conteúdo embutido é servido por `WKURLSchemeHandler` em `dlapp://localhost`; o servidor de sinalização precisa aceitar essa origem (`ALLOWED_ORIGINS`). Se a origem enviada pelo WebView for diferente na sua versão do iOS, o servidor registra no log a origem recusada.
- Service Worker não é usado dentro do app.

## Navegadores

- O PWA no iOS (Tela de Início) tem as mesmas limitações do Safari, com armazenamento separado do Safari. Se uma API de armazenamento não responder na abertura, o app desiste dela em 2,5 s (recebimento passa a usar memória) em vez de ficar com a tela vazia; falhas de inicialização aparecem como mensagem com botão *Recarregar*.
- No modo privado, `localStorage`/OPFS podem estar indisponíveis ou ter cota bem menor: histórico e ajustes não persistem; o recebimento usa memória ou falha ao esgotar a cota (com a mensagem “Sem espaço”). Isso foi reproduzido nos testes: um perfil efêmero do Chromium esgotou a cota em ~990 MB de 1 GB.
