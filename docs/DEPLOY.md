# Hospedagem

Três peças, hospedadas separadamente:

| Peça | Onde | Observação |
|---|---|---|
| Frontend (estático) | GitHub Pages (ou qualquer CDN) | Precisa de HTTPS para câmera, OPFS e PWA |
| Sinalização (WebSocket) | Render, Fly.io, Railway, VPS, Docker | Precisa de `wss://`; estado só em memória |
| TURN (opcional, recomendado) | VPS com IP público (coturn) | Portas UDP/TCP abertas |

O GitHub Pages **não** executa código de servidor: não pode ser sinalização nem TURN.

## 1. Frontend no GitHub Pages

1. Faça push do repositório para o GitHub.
2. *Settings › Pages › Build and deployment › Source*: **GitHub Actions**.
3. *Settings › Secrets and variables › Actions › Variables*: crie `SIGNALING_URL` = `wss://seu-servidor`.
4. Push na `main` (ou *Actions › Deploy frontend to GitHub Pages › Run workflow*).
5. O app fica em `https://<usuario>.github.io/<repositorio>/`.

O workflow define `VITE_BASE=/<repositorio>/` e `VITE_PUBLIC_URL` automaticamente e copia `index.html` para `404.html`.

## 2. Servidor de sinalização

### Docker (qualquer host)

```bash
docker build -f signaling/Dockerfile -t directlink-signaling .
docker run -d -p 8787:8787 \
  -e ALLOWED_ORIGINS="https://usuario.github.io,dlapp://localhost" \
  -e TRUST_PROXY=true \
  directlink-signaling
```

Coloque atrás de um proxy com TLS (Caddy, Nginx, Cloudflare) para obter `wss://`. Exemplo com Caddy:

```
signaling.seudominio.com {
  reverse_proxy 127.0.0.1:8787
}
```

### Render

`render.yaml` está na raiz (plano gratuito): *New › Blueprint* → selecione o repositório → preencha `ALLOWED_ORIGINS` (ex.: `https://<usuario>.github.io`). `TURN_URLS`/`TURN_SECRET` são opcionais e entram depois, na aba *Environment* do serviço. A URL será `wss://<servico>.onrender.com`. (No plano gratuito o serviço "dorme" sem uso; a primeira conexão pode demorar.)

### Fly.io

```bash
cp fly.toml.example fly.toml   # ajuste o nome do app
fly launch --no-deploy
fly secrets set ALLOWED_ORIGINS="https://usuario.github.io,dlapp://localhost" TURN_SECRET=... TURN_URLS=...
fly deploy
```

### Escala

Os dois aparelhos de uma sala precisam falar com o **mesmo processo**. Rode uma instância (suporta milhares de salas simultâneas, pois só repassa mensagens pequenas) ou use afinidade de sessão. Saúde: `GET /health`.

## 3. TURN (coturn)

```bash
sudo apt install coturn
sudo cp signaling/config/turnserver.conf.example /etc/turnserver.conf
# edite realm, static-auth-secret (openssl rand -hex 32), certificados, external-ip se estiver atrás de NAT
sudo systemctl enable --now coturn
```

Firewall: 3478/udp+tcp, 5349/tcp (TLS), 49160–49200/udp (relay).

No servidor de sinalização:

```
TURN_URLS=turn:turn.seudominio.com:3478?transport=udp,turn:turn.seudominio.com:3478?transport=tcp,turns:turn.seudominio.com:5349?transport=tcp
TURN_SECRET=<mesmo valor do static-auth-secret>
```

Alternativa local: `TURN_SECRET=$(openssl rand -hex 32) PUBLIC_IP=<ip> docker compose up -d`.

Verificação: conecte dois aparelhos em redes diferentes (ex.: Wi-Fi + 4G com NAT restritivo); a sessão deve mostrar **Via TURN** quando a rota direta não for possível. Você também pode testar o TURN com o *Trickle ICE* do projeto WebRTC samples usando credenciais geradas pelo servidor.

## 4. App iOS

Ver [IOS.md](IOS.md). Lembre de incluir `dlapp://localhost` em `ALLOWED_ORIGINS`.
