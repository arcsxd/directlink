# Testes

## Automatizados (executados neste repositório)

```bash
npm run typecheck
npm test            # unitários: shared (6), signaling (8), frontend (13)
npm run test:e2e    # ponta a ponta (Playwright + Chromium); E2E_BIG_MB=1024 controla o arquivo grande
```

### O que os testes ponta a ponta realmente fazem

Nada é simulado na conexão: sobem o **servidor de sinalização real** (processo Node separado), servem o **build de produção** do frontend e abrem **dois processos Chromium independentes** (perfis separados = dois "aparelhos"). A conexão é WebRTC real (ICE/DTLS/SCTP) sobre a interface de loopback.

| Cenário | Verificação |
|---|---|
| Pareamento pelo código numérico pela UI | Ambos conectam; SAS (emojis) idêntico nos dois lados; estado "não verificado" |
| Pareamento pelo link de convite (conteúdo do QR) | Ambos "verificados" (HMAC); segredo removido da barra de endereço |
| Texto + JPEG + PNG + PDF (nome com acento e espaço) + ZIP + `.swift` + CSV + extensão personalizada + 24 MB binário + arquivo vazio | SHA-256 do original (Node) = SHA-256 calculado pelo app = SHA-256 do arquivo gravado (Web Crypto) |
| Primeira mensagem do canal perdida (corrida vista no CI, reproduzida descartando-a no anfitrião) | Handshake se recupera com o reenvio do `hello`; mensagem seguinte entregue |
| Abertura com API de armazenamento que nunca responde (modo Tela de Início simulado) | App aparece em < 3 s com OPFS desativado; nunca tela vazia |
| Aparelho lembrado: fechar e reabrir o app de um lado; depois fechar os dois e reabrir | Reconecta **sem código** (sala `meet`), estado verificado, conversa anterior visível e nova mensagem nos dois sentidos |
| Aceite automático + notificação em segundo plano | Texto e PDF recebidos sem toque (SHA-256 confere); com a página oculta, o app chama a API de notificação com o nome do remetente e o conteúdo; em primeiro plano, nenhuma notificação. (O banner do sistema em si não é observável no navegador headless.) |
| Só candidatos retransmitidos (simula redes que bloqueiam caminho direto), **sem** TURN | Os dois lados mostram em ~40 s a explicação "precisa de um retransmissor TURN" em vez de ficar carregando |
| Só candidatos retransmitidos, **com coturn real** local | Conecta pela rota `relay` ("Via TURN"), texto + PDF entregues, SHA-256 confere |
| Resposta no sentido inverso | Texto recebido e exibido |
| Recusa | Emissor vê "recusado" |
| Pausa pelo receptor | Emissor para de enviar (bytes enviados não mudam) e retoma |
| Cancelamento pelo emissor | Receptor vê "cancelado" e descarta |
| Queda da conexão no meio de 200 MB | Estado "reconectando" → nova PeerConnection → retomada do offset → SHA-256 confere |
| Arquivo de 1 GB | SHA-256 confere; heap JS < 512 MB nos dois lados |

Última execução local (Chromium headless 1243, loopback, contêiner Linux):
- Suíte completa (5/5) com `E2E_BIG_MB=1024`: 1 GB em 26,0 s (~39,5 MB/s), pico de heap 47 MB (receptor) / 70 MB (emissor), destino OPFS.
- Queda forçada em ~38,5 MB de 200 MB → reconectado (nova PeerConnection) e concluído com SHA-256 correto.
- Achado durante os testes: num perfil efêmero (tipo janela anônima) o Chromium esgotou a cota de armazenamento em ~990 MB de 1 GB. Os testes agora usam perfis reais em disco, e o app passou a consultar a cota antes do aceite (aviso “só permite gravar mais X”), pedir armazenamento persistente e mostrar “Sem espaço” se a cota acabar.

Esses números **não** valem para iPhones nem para redes reais.

### Capturas de tela

`node tests/e2e/screenshots.mjs` (após `npm run build:e2e -w frontend` e `npm run build -w signaling`) gera `docs/screenshots/{light,dark}-*.png` a partir de uma sessão real entre dois navegadores.

### Limites dos testes automatizados

- Rodam em Chromium, não em WebKit/Safari nem em WKWebView.
- Rede de loopback: não exercitam NAT, STUN público, TURN, Wi-Fi ou rede móvel.
- O código Swift é compilado e testado (XCTest) pelo workflow `ios.yml` em macOS; o ambiente onde este projeto foi desenvolvido não tinha macOS/Xcode.

## Manuais em iPhones (obrigatórios antes de publicar)

Use **dois iPhones físicos**. Anote modelo, versão do iOS, rede, rota exibida (Rede local / P2P direto / Via TURN), velocidade e resultado.

### Conexão

- [ ] Mesma rede Wi-Fi — app ⇄ app (esperado: "Rede local")
- [ ] Mesma rede Wi-Fi — Safari ⇄ Safari e Safari ⇄ app
- [ ] Redes diferentes (Wi-Fi de casas diferentes)
- [ ] Um aparelho em 4G/5G, outro em Wi-Fi
- [ ] Os dois em 4G/5G (operadoras diferentes)
- [ ] NAT restritivo/rede corporativa ou Wi-Fi com isolamento de clientes — sem TURN deve falhar com mensagem clara; com TURN deve mostrar "Via TURN"
- [ ] Ativar Modo Avião por 10 s durante uma transferência e desativar → reconecta e retoma
- [ ] Trocar de Wi-Fi para 4G durante a transferência → reconecta e retoma

### Pareamento

- [ ] QR pelo leitor do app; QR pela câmera do iPhone (abre o Safari); código numérico; link compartilhado por Mensagens
- [ ] Código expirado (aguardar 10 min) → mensagem e botão "Gerar novo código"
- [ ] Código já usado → "Código não encontrado ou já utilizado"
- [ ] Emojis de segurança iguais nos dois aparelhos (código) / "Conexão verificada" (QR)

### Aparelhos lembrados

- [ ] Parear por QR, fechar o app em um iPhone e reabrir → conecta sozinho, sem QR, e a conversa anterior aparece
- [ ] Fechar os dois apps e reabrir → reconectam sozinhos
- [ ] Com o outro app fechado → conversa mostra "Aguardando…" e conecta quando ele abrir
- [ ] Ajustes → Esquecer → volta a exigir QR

### Recebimento automático e notificações

- [ ] Enviar mensagem e foto: chegam sem pedir confirmação
- [ ] Ajustes → desligar "Aceitar automaticamente" → volta a pedir Aceitar/Recusar
- [ ] Ativar Notificações (aceitar a permissão), sair do app e receber uma mensagem logo em seguida → aparece a notificação; tocar nela abre o app

### Transferência

- [ ] Mensagem curta, mensagem longa (> 32 mil caracteres), link, código
- [ ] Foto HEIC (app: deve chegar como HEIC; Safari: pode chegar como JPEG)
- [ ] Live Photo, vídeo HEVC 4K de vários GB
- [ ] PDF, DOCX, XLSX, PPTX, ZIP, RAR, arquivo sem extensão, extensão desconhecida
- [ ] 50+ arquivos em um envio
- [ ] Arquivo maior que o espaço livre do receptor → erro "Espaço insuficiente"
- [ ] Conferir SHA-256 exibido no histórico com `shasum -a 256` no Mac (após exportar)

### iOS

- [ ] Safari, PWA instalado na Tela de Início, app
- [ ] Seletor de Arquivos, seletor de Fotos (vários itens), colar imagem/texto
- [ ] Compartilhar, Salvar em Fotos, Exportar para Arquivos, Quick Look; arquivo aparece em Arquivos › DirectLink
- [ ] Share Extension: compartilhar de Fotos e de Arquivos → abrir DirectLink → itens no compositor
- [ ] Ir para outro app por 15 s durante transferência e voltar → retoma
- [ ] Bloquear a tela por 1 min e desbloquear → retoma ou mostra estado claro
- [ ] Modo escuro/claro, tamanhos de tela (SE, Pro Max), rotação no iPad
- [ ] Recebimento de 2 GB+ no Safari sem OPFS gravável (aviso de memória exibido)

Registre os resultados em uma issue "Validação vX.Y" com a tabela preenchida.
