# App iOS — compilação, configuração e publicação

## Requisitos

- macOS com **Xcode 15 ou superior** (testado no CI com o Xcode padrão do runner `macos-15`)
- [XcodeGen](https://github.com/yonaskolb/XcodeGen): `brew install xcodegen`
- Node.js 20.11+ (para gerar o frontend embutido)
- Conta Apple Developer (gratuita serve para rodar no seu iPhone; paga para TestFlight/App Store e App Groups)
- iPhone com iOS 16 ou superior

## Passo a passo

```bash
npm install
VITE_SIGNALING_URL=wss://seu-servidor npm run build:ios   # gera ios/DirectLink/WebApp
cp ios/Config/Local.xcconfig.example ios/Config/Local.xcconfig
# edite: DEVELOPMENT_TEAM = <seu Team ID>, BUNDLE_ID_PREFIX = com.seudominio
./ios/scripts/generate-project.sh
open ios/DirectLink.xcodeproj
```

No Xcode: esquema **DirectLink** → destino seu iPhone → ▶︎. Na primeira execução em aparelho, confie no desenvolvedor em *Ajustes › Geral › VPN e Gerenciamento de Dispositivo*.

Testes unitários Swift: ⌘U (ou o workflow `ios.yml`).

> Por que XcodeGen? O `.xcodeproj` é gerado a partir de `ios/project.yml` (versionado). Isso evita conflitos de merge no `project.pbxproj` e mantém a configuração legível. Depois de gerado, o projeto é um projeto Xcode comum.

## Modos de conteúdo web

| `DL_WEB_MODE` | Carrega | Uso |
|---|---|---|
| `bundled` (padrão) | `ios/DirectLink/WebApp` via `dlapp://localhost` | Produção / App Store; funciona offline; atualização junto com o app |
| `remote` | `DL_REMOTE_URL` | Desenvolvimento com o servidor Vite (`http://IP-do-Mac:5173/`) ou apontar para o GitHub Pages |

Em modo `remote`, a ponte nativa só responde à origem exata de `DL_REMOTE_URL`. Para `http://` em desenvolvimento, pode ser necessário adicionar uma exceção ATS no `Info.plist` (apenas em builds de debug).

## Servidor de sinalização para o app

Defina `VITE_SIGNALING_URL` ao rodar `npm run build:ios` (um convite com `?s=<wss://…>` também aponta para outro servidor) e inclua `dlapp://localhost` em `ALLOWED_ORIGINS` do servidor. Defina também `VITE_PUBLIC_URL` com a URL do GitHub Pages para que os QR Codes/links gerados no app possam ser abertos por quem usa o Safari.

## Recursos nativos (NativeBridge)

| Método JS (`callNative`) | Implementação iOS |
|---|---|
| `picker.documents` | `UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)` |
| `picker.media` | `PHPickerViewController` (sem permissão de leitura da Fototeca; `preferredAssetRepresentationMode = .current` mantém HEIC/HEVC) + miniaturas |
| `file.read` / `file.release` | Leitura por faixa (`FileHandle.seek`) do arquivo copiado |
| `file.beginWrite` / `write` / `finish` / `abort` | Gravação em streaming em `tmp/Incoming` → `Documents/Received` (nomes únicos, verificação de espaço livre) |
| `file.share` / `share.text` | `UIActivityViewController` (AirDrop, Mensagens, Salvar em Arquivos, outros apps…) |
| `file.preview` | `QLPreviewController` (Quick Look) |
| `file.saveToPhotos` | `PHPhotoLibrary` (`.addOnly`) |
| `file.export` | `UIDocumentPickerViewController(forExporting:)` |
| `scanner.scanQR` | AVFoundation (`AVCaptureMetadataOutput`, `.qr`) |
| `clipboard.read` / `write` | `UIPasteboard` (texto, URL ou imagem) |
| `inbox.take` | Arquivos deixados pela Share Extension no App Group |
| `app.keepAwake`, `app.backgroundTask` | `isIdleTimerDisabled`, `beginBackgroundTask` |
| `app.info`, `haptics.impact`, `app.openExternal` | `UIDevice`, geradores de feedback, `UIApplication.open` |

Eventos nativos → JS: `app.state` (ativo/segundo plano), `inbox.available`, `link.open` (links `directlink://join/...`).

Arquivos recebidos aparecem em **Arquivos › No Meu iPhone › DirectLink › Received** (`UIFileSharingEnabled` + `LSSupportsOpeningDocumentsInPlace`).

## Share Extension

1. Em *Signing & Capabilities*, adicione **App Groups** aos targets `DirectLink` e `DirectLinkShare` com o mesmo ID (`group.<BUNDLE_ID_PREFIX>.directlink`, definido em `DL_APP_GROUP`).
2. Em qualquer app: Compartilhar › DirectLink. Os itens são copiados para o App Group.
3. Abra o DirectLink: os itens aparecem no compositor da sessão, prontos para enviar.

Uma extensão de compartilhamento não pode abrir o app principal com APIs públicas; por isso a confirmação pede que o usuário abra o DirectLink.

## Permissões (Info.plist, geradas pelo `project.yml`)

- `NSCameraUsageDescription` — leitor de QR
- `NSPhotoLibraryAddUsageDescription` — salvar em Fotos
- `NSLocalNetworkUsageDescription` — conexão direta na rede local
- Esquema de URL `directlink://` para convites

## Publicação (TestFlight / App Store)

1. Defina `BUNDLE_ID_PREFIX`, `DEVELOPMENT_TEAM`, `MARKETING_VERSION` e `CURRENT_PROJECT_VERSION` no `Local.xcconfig`.
2. Gere o frontend com a URL de produção da sinalização: `VITE_SIGNALING_URL=wss://... npm run build:ios`.
3. *Product › Archive* → *Distribute App* → App Store Connect.
4. Checklist de revisão:
   - Descreva no *Review Notes* que a sinalização é usada apenas para conectar dois aparelhos e forneça dois aparelhos/QR de teste se solicitado.
   - Política de privacidade: o app não coleta dados (pode marcar "Data Not Collected" se o seu servidor não registrar IPs; revise conforme sua hospedagem).
   - `ITSAppUsesNonExemptEncryption = NO` está declarado porque o app usa apenas criptografia padrão do sistema/WebKit (DTLS) e HMAC para autenticação; confirme essa classificação para o seu caso de exportação.
   - O app inclui conteúdo funcional nativo (pickers, Quick Look, Share Extension, armazenamento), atendendo à diretriz 4.2 (não é apenas um site empacotado).
5. Ícone: `ios/DirectLink/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png` (gerado por `node scripts/gen-icons.mjs` a partir de `frontend/public/icon.svg`).

## Depuração

- Builds de Debug habilitam o Web Inspector (`isInspectable`): no Mac, Safari › Desenvolvedor › seu iPhone › DirectLink.
- Erros da ponte chegam ao JS como `NativeError` com mensagem em português.
