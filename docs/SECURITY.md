# Modelo de segurança

## O que é protegido

| Ameaça | Proteção |
|---|---|
| Espionagem na rede (Wi-Fi público, operadora) | WebRTC exige DTLS 1.2+; DataChannels trafegam em SCTP sobre DTLS. Sem modo sem criptografia. |
| Servidor TURN lendo dados | TURN apenas retransmite pacotes DTLS cifrados ponta a ponta. |
| Servidor de sinalização malicioso/comprometido (MITM) | **Pareamento por QR/link**: segredo de 128 bits no fragmento da URL (`#`, nunca enviado ao servidor). Cada par envia `HMAC-SHA256(segredo, "directlink-v1|papel|fingerprint própria|fingerprint do par")`. Um MITM teria de trocar as fingerprints e não consegue gerar o HMAC → a conexão é marcada "falhou" e encerrada. **Pareamento por código numérico**: não há segredo compartilhado; os dois aparelhos mostram 4 emojis + 6 dígitos derivados das duas fingerprints (SAS). Se coincidirem, não há intermediário. |
| Adivinhação do código | Código de uso único, expira em 10 min, 10 falhas por IP a cada 10 min (configurável), limite de conexões por IP. Mesmo acertando, o invasor aparece com seu nome e emojis diferentes, e **nenhum arquivo é transferido sem aceite**. |
| Sequestro de sessão na reconexão | Token de retomada aleatório (192 bits) comparado em tempo constante. |
| Conteúdo não solicitado | Só aparelhos pareados (QR/código, ou lembrados) podem enviar. Por padrão o recebimento é **automático** (Ajustes → Aceitar automaticamente); desativando, cada oferta exige aceite explícito. Ofertas que não cabem no armazenamento do navegador sempre pedem confirmação. |
| Dados corrompidos ou adulterados | SHA-256 por arquivo + tamanho; divergência descarta o arquivo. |
| Mensagens malformadas do par | Validação estrita de tipos/limites (`shared/src/validate.ts`); handles duplicados recusados; offsets fora de ordem encerram a transferência. |
| Página externa usando recursos nativos | `NativeBridge` só responde ao **frame principal** da origem configurada (`dlapp://localhost` ou a URL HTTPS remota); métodos em lista branca; parâmetros tipados com limites; IDs opacos em vez de caminhos; nomes de arquivo sanitizados; nenhuma navegação para outras origens dentro do WebView (links externos abrem no Safari); CSP no conteúdo embutido. |
| Exposição de arquivos | Não existe URL pública de arquivo. No app, recebidos ficam no sandbox (Documents/Received). No navegador, no OPFS da origem. |
| Coleta de dados | Sem contas, sem analytics, sem telemetria. O servidor guarda apenas, em memória, salas ativas e contadores de rate limit por IP. |
| Segredos no repositório | Nenhum. TURN usa credenciais temporárias derivadas de `TURN_SECRET` (variável de ambiente do servidor). `.env`, `Local.xcconfig` e chaves estão no `.gitignore`. |

## Aparelhos lembrados

- No primeiro pareamento, o aparelho com o menor identificador gera um segredo aleatório de 256 bits e o envia **pelo DataChannel já autenticado** (nunca pelo servidor). Cada lado o guarda no armazenamento local.
- Para se reencontrar, ambos enviam ao servidor de sinalização `SHA-256("directlink-meet-v1|" + segredo)` (mensagem `meet`). O servidor só vê esse hash — não consegue derivar o segredo — e junta os dois na mesma sala.
- O mesmo segredo é usado como chave da prova HMAC do `hello`, então as reconexões aparecem como **verificadas**: um servidor malicioso não consegue se passar pelo outro aparelho sem conhecer o segredo.
- O segredo herda a confiança do pareamento original: se o primeiro pareamento foi por código numérico sem conferir os emojis, a lembrança também não está verificada.
- Metadado novo: a chave `meet` é estável, então o servidor pode correlacionar que "o mesmo par" se conectou várias vezes (não quem é).

## Camada adicional de criptografia ponta a ponta — avaliação

Foi avaliada uma camada AES-GCM sobre o DataChannel. Conclusão: **não adiciona confidencialidade real** porque o DTLS já é ponta a ponta entre os dois aparelhos (o TURN não termina o DTLS). O risco residual era a autenticidade das chaves DTLS (servidor de sinalização), e isso foi resolvido pela autenticação HMAC/SAS acima, que é a peça de "gerenciamento seguro de chaves" necessária. Uma segunda cifra só custaria CPU/bateria em arquivos de GB.

## Limitações honestas

- **Código numérico depende da comparação visual dos emojis.** Se o usuário ignorar, um servidor de sinalização malicioso *poderia* intermediar. O QR Code/link não tem essa limitação. Evolução possível: PAKE (SPAKE2/CPace) para autenticar o código numérico criptograficamente.
- **Metadados** visíveis ao servidor de sinalização: IPs dos dois aparelhos, horário e candidatos ICE (que contêm endereços de rede). Nomes de arquivos, tamanhos e o nome do aparelho **não** passam pelo servidor (vão pelo DataChannel). O TURN vê IPs e volume de tráfego.
- **IPs entre pares**: WebRTC revela ao outro aparelho endereços de rede (no Safari os IPs locais são ofuscados com mDNS).
- **Histórico e arquivos recebidos** ficam sem criptografia adicional no armazenamento do aparelho (protegidos pela criptografia do iOS/sandbox). Limpar o histórico no navegador também apaga os arquivos do OPFS.
- **Um dispositivo comprometido** (malware, jailbreak) está fora do modelo.
- A dependência `@noble/hashes` é auditada e sem dependências; as demais dependências de runtime do frontend são React, `qrcode` e `jsqr`.

## Boas práticas de implantação

- Defina `ALLOWED_ORIGINS` (ex.: `https://usuario.github.io,dlapp://localhost`).
- Use `wss://` (TLS) para a sinalização e `turns:` além de `turn:` no TURN.
- Configure `denied-peer-ip` no coturn para impedir acesso à rede interna via relay.
- Ative `TRUST_PROXY=true` apenas atrás de um proxy confiável.
- Rotacione `TURN_SECRET` periodicamente.

## Reportar vulnerabilidades

Abra uma *security advisory* privada no GitHub do projeto (não use issues públicas).
