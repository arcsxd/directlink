import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

/** Minimal static server for the production frontend build. */
export function serveStatic(dir) {
  return new Promise((res) => {
    const srv = createServer((req, rsp) => {
      const url = new URL(req.url, 'http://x');
      let p = join(dir, decodeURIComponent(url.pathname));
      if (!p.startsWith(dir)) return rsp.writeHead(403).end();
      if (!existsSync(p) || statSync(p).isDirectory()) p = join(dir, 'index.html');
      rsp.writeHead(200, { 'content-type': MIME[extname(p)] ?? 'application/octet-stream' });
      createReadStream(p).pipe(rsp);
    });
    srv.listen(0, '127.0.0.1', () => res({ url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() }));
  });
}

/** Starts the real signaling server (built bundle) as a separate process. */
export function startSignaling(env = {}) {
  return new Promise((res, rej) => {
    const proc = spawn(process.execPath, [join(root, 'signaling/dist/server.js')], {
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1', STUN_URLS: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    proc.stdout.on('data', (d) => {
      out += d;
      const m = out.match(/listening on [\d.]+:(\d+)/);
      if (m) res({ url: `ws://127.0.0.1:${m[1]}`, port: Number(m[1]), stop: () => proc.kill('SIGTERM'), proc });
    });
    proc.stderr.on('data', (d) => process.stderr.write(d));
    proc.on('exit', (c) => rej(new Error(`signaling exited ${c}`)));
  });
}

/**
 * Each "device" is a separate Chromium *process* with its own profile, so they
 * share nothing except the network, like two phones.
 * mDNS candidate obfuscation is disabled so loopback host candidates work.
 */
export async function launchDevice(name, signalingUrl, opts = {}) {
  // A real on-disk profile (not an incognito context): storage quota then
  // follows the disk, as in a normal browser, instead of the small in-memory
  // quota of ephemeral contexts.
  const userDataDir = await mkdtemp(join(tmpdir(), `dl-e2e-${name}-`));
  const context = await chromium.launchPersistentContext(userDataDir, {
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--use-fake-ui-for-media-stream', ...(opts.args ?? [])],
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: opts.scale ?? 1,
    colorScheme: opts.colorScheme ?? 'light',
  });
  await context.addInitScript(
    ([n, s, auto, notify]) => {
      if (!localStorage.getItem('directlink.settings.v1')) localStorage.setItem('directlink.settings.v1', JSON.stringify({ deviceName: n, signalingUrl: s, autoAccept: auto, notify }));
    },
    // Most scenarios exercise the explicit accept/reject path; auto-accept has its own test.
    [name, signalingUrl, opts.autoAccept ?? false, opts.notify ?? false],
  );
  const page = context.pages()[0] ?? (await context.newPage());
  const logs = [];
  page.on('console', (m) => logs.push(`[${name}] ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`[${name}] pageerror: ${e.message}`));
  return {
    name,
    context,
    page,
    logs,
    close: async () => {
      await context.close();
      await rm(userDataDir, { recursive: true, force: true });
    },
  };
}

/** Prints app state and browser console of each device (for CI failures). */
export async function dumpDiagnostics(reason, ...devices) {
  console.log(`[diag] ${reason}`);
  for (const d of devices) {
    const st = await d.page
      .evaluate(() => {
        const s = window.__directlink?.session;
        return { url: location.href, trace: s?.trace, state: window.__directlink?.state?.session, sig: s?.signaling?.state, pc: s?.link?.pc?.connectionState, ice: s?.link?.pc?.iceConnectionState, ch: s?.link?.channel?.readyState };
      })
      .catch((err) => ({ error: String(err) }));
    console.log(`[diag] ${d.name}`, JSON.stringify(st));
    for (const l of d.logs.slice(-40)) console.log(`[diag] ${l}`);
  }
}

/** Pairs two devices through the real UI using the numeric code. Returns the code. */
export async function pairWithCode(host, guest, appUrl) {
  await host.page.goto(appUrl);
  await guest.page.goto(appUrl);
  await host.page.getByTestId('btn-receive').click();
  const codeEl = host.page.getByTestId('pair-code');
  await codeEl.waitFor({ timeout: 15_000 });
  const code = await codeEl.getAttribute('data-code');
  await guest.page.getByTestId('btn-send').click();
  await guest.page.getByTestId('tab-join').click();
  await guest.page.getByTestId('code-input').fill(code);
  await guest.page.getByTestId('join').click();
  try {
    await host.page.getByTestId('peer-name').waitFor({ timeout: 30_000 });
    await guest.page.getByTestId('peer-name').waitFor({ timeout: 30_000 });
    await host.page.waitForFunction(() => window.__directlink.state.session.conn === 'connected');
    await guest.page.waitForFunction(() => window.__directlink.state.session.conn === 'connected');
  } catch (e) {
    await dumpDiagnostics('pairing failed', host, guest);
    throw e;
  }
  for (const d of [host, guest]) {
    const sent = (await d.page.evaluate(() => window.__directlink.session.trace)).filter((l) => l.includes('hello sent')).length;
    if (sent > 1) console.log(`[diag] ${d.name}: hello re-sent (${sent} sends) — lost first message recovered by the handshake retry`);
  }
  return code;
}

/** Reads a transfer snapshot from the page (structured-clone friendly). */
export async function transferState(page, tid) {
  return page.evaluate((id) => {
    const t = window.__directlink.session.transfers.transfers.get(id);
    if (!t) return null;
    return {
      status: t.status,
      error: t.error,
      doneBytes: t.doneBytes,
      totalBytes: t.totalBytes,
      items: t.items.map((i) => ({ kind: i.meta.kind, name: i.meta.name, size: i.meta.size, status: i.status, sha256: i.sha256, text: i.text, store: i.result?.store.kind, bytes: i.bytes })),
    };
  }, tid);
}

export async function waitTransfer(page, pred, timeout = 120_000) {
  const handle = await page.waitForFunction(
    (p) => {
      const fn = new Function('t', `return (${p})(t)`);
      for (const t of window.__directlink.session.transfers.transfers.values()) if (fn(t)) return t.tid;
      return false;
    },
    pred.toString(),
    { timeout, polling: 250 },
  );
  return handle.jsonValue();
}

/** SHA-256 of a received file computed in the page with Web Crypto (independent of the app's hasher). */
export async function receivedSha256(page, tid, itemIndex) {
  return page.evaluate(
    async ([id, idx]) => {
      const t = window.__directlink.session.transfers.transfers.get(id);
      const r = t.items[idx].result;
      let blob;
      if (r.store.kind === 'blob') blob = r.store.blob;
      else {
        let dir = await navigator.storage.getDirectory();
        for (const p of r.store.path.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
        blob = await (await dir.getFileHandle(r.store.path.at(-1))).getFile();
      }
      const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
    },
    [tid, itemIndex],
  );
}
