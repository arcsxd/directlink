import { loadConfig } from './config.ts';
import { createSignalingServer } from './server.ts';

const cfg = loadConfig();
if (!cfg.allowedOrigins.length) {
  console.warn('[directlink] ALLOWED_ORIGINS is empty: any web origin may connect (OK for development only).');
}
if (cfg.turnUrls.length && !cfg.turnSecret && !(cfg.turnUsername && cfg.turnCredential)) {
  console.warn('[directlink] TURN_URLS set without TURN_SECRET or TURN_USERNAME/TURN_CREDENTIAL — TURN disabled.');
}
const server = createSignalingServer(cfg);
await server.listen();

const shutdown = async () => {
  await server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
