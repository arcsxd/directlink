/**
 * End-to-end tests with REAL components:
 *  - the real signaling server (separate Node process),
 *  - the real production frontend build,
 *  - two independent Chromium processes acting as two devices,
 *  - real WebRTC DataChannels (ICE over loopback), real files.
 * Integrity is checked independently: Node hashes the original files, the
 * receiving page hashes what it stored with Web Crypto.
 *
 * These tests do NOT replace testing on two physical iPhones (see docs/TESTING.md).
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { statSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dumpDiagnostics, launchDevice, pairWithCode, receivedSha256, root, serveStatic, startSignaling, transferState, waitTransfer } from './helpers.mjs';
import { fixturesDir, makeBigFile, makeFixtures, sha256File } from './fixtures.mjs';

const BIG_MB = Number(process.env.E2E_BIG_MB ?? 1024);
let signaling, web, files;
const report = [];

before(async () => {
  signaling = await startSignaling();
  web = await serveStatic(join(root, 'frontend/dist-e2e'));
  files = await makeFixtures();
});
after(async () => {
  signaling?.stop();
  web?.close();
  rmSync(fixturesDir, { recursive: true, force: true });
  if (report.length) console.log('\n' + report.join('\n'));
});

const mimeOf = (p) => ({ pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', zip: 'application/zip' })[p.split('.').pop()] ?? 'application/octet-stream';

async function sendFiles(page, paths, text) {
  if (text) await page.getByTestId('message-input').fill(text);
  if (paths.length) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('pick-files').click();
    // Playwright/headless Chromium cancels the chooser for non-ASCII *paths*; pass those
    // files as in-memory payloads (the Unicode file *name* is still exercised end-to-end).
    // (Playwright cannot mix paths and buffers in one call.)
    const ascii = paths.every((p) => /^[\x20-\x7e]*$/.test(p));
    const payload = ascii ? paths : paths.map((p) => ({ name: basename(p), mimeType: mimeOf(p), buffer: readFileSync(p) }));
    await (await chooser).setFiles(payload);
    await page.getByTestId('attachments').waitFor();
  }
  await page.getByTestId('send').click();
}

describe('DirectLink end-to-end (two browsers, real WebRTC)', () => {
  it('pairs by numeric code, shows matching SAS, transfers text + many file types byte-exactly', async () => {
    const A = await launchDevice('iPhone A', signaling.url);
    const B = await launchDevice('iPhone B', signaling.url);
    try {
      await pairWithCode(A, B, web.url);
      assert.equal(await A.page.getByTestId('peer-name').textContent(), 'iPhone B');
      assert.equal(await B.page.getByTestId('peer-name').textContent(), 'iPhone A');
      // Numeric code => no shared secret => user-verifiable SAS, identical on both sides.
      assert.equal(await A.page.getByTestId('verification').getAttribute('data-state'), 'unverified');
      const sasA = await A.page.evaluate(() => window.__directlink.state.session.peer.sas);
      const sasB = await B.page.evaluate(() => window.__directlink.state.session.peer.sas);
      assert.deepEqual(sasA, sasB);
      assert.equal(sasA.emoji.length, 4);

      const paths = [files.jpg, files.png, files.pdf, files.zip, files.code, files.csv, files.custom, files.video, files.empty];
      const text = 'Olá! Link: https://example.com/página?x=1 🚀\n```js\nconst a = 1;\n```';
      await sendFiles(B.page, paths, text);

      await A.page.getByTestId('accept').click({ timeout: 15_000 });
      const tid = await waitTransfer(A.page, (t) => t.direction === 'in' && t.status === 'completed', 120_000);
      const st = await transferState(A.page, tid);
      assert.equal(st.items[0].kind, 'text');
      assert.equal(st.items[0].text, text);
      assert.equal(st.items.length, paths.length + 1);
      for (const path of paths) {
        const idx = st.items.findIndex((it) => it.name === basename(path));
        assert.ok(idx > 0, `received ${basename(path)}`);
        const item = st.items[idx];
        const expected = await sha256File(path);
        assert.equal(item.status, 'done');
        assert.equal(item.size, statSync(path).size);
        assert.equal(item.sha256, expected, `app hash ${item.name}`);
        assert.equal(await receivedSha256(A.page, tid, idx), expected, `web-crypto hash ${item.name}`);
      }
      const senderView = await waitTransfer(B.page, (t) => t.direction === 'out' && t.status === 'completed');
      assert.ok(senderView);
      const storeKind = st.items[1].store;
      report.push(`[e2e] mixed transfer OK: 1 text + ${paths.length} files (${storeKind} sink), SAS ${sasA.emoji.join('')} on both devices`);

      // Reply in the other direction (bidirectional session).
      await A.page.getByTestId('message-input').fill('Recebido, obrigado!');
      await A.page.getByTestId('send').click();
      await B.page.getByTestId('accept').click();
      await B.page.getByText('Recebido, obrigado!').waitFor();
    } finally {
      await A.close();
      await B.close();
    }
  });

  it('completes the handshake when the first message on a new channel is lost', async () => {
    // Reproduces a race seen in CI: the guest's first message (hello) never
    // reached the side that created the channel. Here the host deterministically
    // drops the first incoming message on its data channel.
    const A = await launchDevice('A', signaling.url);
    const B = await launchDevice('B', signaling.url);
    await A.context.addInitScript(() => {
      const orig = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (...args) {
        const ch = orig.apply(this, args);
        let dropped = false;
        const desc = Object.getOwnPropertyDescriptor(RTCDataChannel.prototype, 'onmessage');
        Object.defineProperty(ch, 'onmessage', {
          configurable: true,
          get: () => desc.get.call(ch),
          set: (fn) =>
            desc.set.call(ch, (ev) => {
              if (!dropped) {
                dropped = true;
                window.__droppedFirst = typeof ev.data === 'string' ? ev.data.slice(0, 40) : 'binary';
                return;
              }
              fn(ev);
            }),
        });
        return ch;
      };
    });
    try {
      await pairWithCode(A, B, web.url);
      const dropped = await A.page.evaluate(() => window.__droppedFirst);
      assert.match(dropped, /"type":"hello"/, 'the first message (hello) was dropped');
      const trace = await A.page.evaluate(() => window.__directlink.session.trace);
      assert.ok(trace.some((l) => l.includes('peer first hello')), 'host eventually received a hello');
      // The link is fully usable afterwards: a message goes through.
      await B.page.getByTestId('message-input').fill('depois da perda');
      await B.page.getByTestId('send').click();
      await A.page.getByTestId('accept').click();
      const tid = await waitTransfer(A.page, (t) => t.direction === 'in' && t.status === 'completed', 30_000);
      const st = await transferState(A.page, tid);
      assert.equal(st.items[0].text, 'depois da perda');
      report.push('[e2e] first message on a new channel dropped → hello retry recovered the handshake; message delivered');
    } finally {
      await A.close();
      await B.close();
    }
  });

  it('starts even when a storage API never answers (iOS home-screen app)', async () => {
    const A = await launchDevice('A', signaling.url);
    await A.context.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { get: () => true });
      if (navigator.storage) navigator.storage.getDirectory = () => new Promise(() => {});
    });
    try {
      const t0 = Date.now();
      await A.page.goto(web.url);
      await A.page.getByTestId('btn-receive').waitFor({ timeout: 8000 });
      const ms = Date.now() - t0;
      assert.equal(await A.page.evaluate(() => window.__directlink.state.caps.opfsWritable), false);
      report.push(`[e2e] stuck storage API at startup → app rendered in ${ms} ms with OPFS disabled (no blank screen)`);
    } finally {
      await A.close();
    }
  });

  it('remembers the paired device: reconnects after the app is closed, without a code, and keeps the conversation', async () => {
    const A = await launchDevice('A', signaling.url);
    const B = await launchDevice('B', signaling.url);
    const conn = (page) => page.evaluate(() => window.__directlink.state.session);
    const sendText = async (from, to, text) => {
      await from.getByTestId('message-input').fill(text);
      await from.getByTestId('send').click();
      await to.getByTestId('accept').click();
      await to.waitForFunction(
        (txt) => [...window.__directlink.session.transfers.transfers.values()].some((t) => t.direction === 'in' && t.status === 'completed' && t.items[0]?.text === txt),
        text,
        { timeout: 30_000 },
      );
    };
    const remembered = (page) => page.waitForFunction(() => JSON.parse(localStorage.getItem('directlink.peers.v1') || '[]').length === 1, null, { timeout: 15_000 });
    const reconnected = (page) => page.waitForFunction(() => window.__directlink.state.session.conn === 'connected', null, { timeout: 45_000 });
    try {
      await pairWithCode(A, B, web.url);
      await sendText(B.page, A.page, 'primeira mensagem');
      await remembered(A.page);
      await remembered(B.page);
      const [pa, pb] = await Promise.all([A.page, B.page].map((p) => p.evaluate(() => JSON.parse(localStorage.getItem('directlink.peers.v1'))[0])));
      assert.equal(pa.secret, pb.secret, 'both devices keep the same pairing secret');

      // 1) B's app is closed (page destroyed, storage kept) and opened again.
      const t0 = Date.now();
      await B.page.close();
      B.page = await B.context.newPage();
      await B.page.goto(web.url);
      await reconnected(B.page);
      await reconnected(A.page);
      const ms1 = Date.now() - t0;
      const sa = await conn(A.page);
      const sb = await conn(B.page);
      assert.equal(sa.peer.verification, 'verified', 'reconnection is authenticated by the remembered secret');
      assert.equal(sb.peer.verification, 'verified');
      assert.equal(sb.code, undefined, 'no pairing code involved');

      // The conversation is still there on the reopened device, and it works.
      await B.page.getByTestId('conversation').click();
      await B.page.getByTestId('past-item').first().waitFor({ timeout: 10_000 });
      assert.match(await B.page.getByTestId('past').innerText(), /primeira mensagem/);
      await A.page.getByLabel('Voltar').click(); // A was still inside the old conversation
      await A.page.getByTestId('conversation').click();
      await sendText(A.page, B.page, 'voltou sem QR');

      // 2) Both apps closed and reopened.
      const t1 = Date.now();
      await A.page.close();
      await B.page.close();
      A.page = await A.context.newPage();
      B.page = await B.context.newPage();
      await A.page.goto(web.url);
      await B.page.goto(web.url);
      await reconnected(A.page);
      await reconnected(B.page);
      const ms2 = Date.now() - t1;
      await A.page.getByTestId('conversation').click();
      const pastA = await A.page.getByTestId('past').innerText();
      assert.match(pastA, /primeira mensagem/);
      assert.match(pastA, /voltou sem QR/);
      report.push(`[e2e] remembered device: app closed & reopened → reconnected without code in ${(ms1 / 1000).toFixed(1)} s (verified); both reopened → ${(ms2 / 1000).toFixed(1)} s; conversation kept`);
    } catch (e) {
      await dumpDiagnostics('remembered-device test failed', A, B);
      throw e;
    } finally {
      await A.close();
      await B.close();
    }
  });

  it('auto-accepts messages and files without a tap and notifies while in the background', async () => {
    const A = await launchDevice('A', signaling.url, { autoAccept: true, notify: true });
    const B = await launchDevice('B', signaling.url);
    try {
      // Record what the app hands to the system notification API (the OS banner itself
      // cannot be observed from a headless browser).
      await A.context.addInitScript(() => {
        window.__notes = [];
        const N = function (title, o) {
          window.__notes.push({ title, body: o?.body ?? '' });
        };
        N.permission = 'granted';
        N.requestPermission = async () => 'granted';
        window.Notification = N;
      });
      await pairWithCode(A, B, web.url);
      await A.page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }));

      await sendFiles(B.page, [], 'Mensagem sem confirmação');
      await waitTransfer(A.page, (t) => t.direction === 'in' && t.status === 'completed' && t.items.some((i) => i.text === 'Mensagem sem confirmação'), 15_000);
      const pdfHash = await sha256File(files.pdf);
      await sendFiles(B.page, [files.pdf]);
      const tid = await waitTransfer(A.page, (t) => t.direction === 'in' && t.status === 'completed' && t.items.some((i) => i.meta.kind === 'file'), 30_000);
      assert.equal((await transferState(A.page, tid)).items[0].sha256, pdfHash);
      assert.equal(await A.page.getByTestId('accept').count(), 0, 'no accept prompt expected');

      const notes = await A.page.evaluate(() => window.__notes);
      const pdfName = basename(files.pdf);
      assert.ok(notes.some((n) => n.title === 'B' && n.body === 'Mensagem sem confirmação'), JSON.stringify(notes));
      assert.ok(notes.some((n) => n.title === 'B' && n.body === `Recebido: ${pdfName}`), JSON.stringify(notes));

      // In the foreground: no notifications.
      await A.page.evaluate(() => {
        delete document.visibilityState;
        window.__notes.length = 0;
      });
      await sendFiles(B.page, [], 'Com o app aberto');
      await waitTransfer(A.page, (t) => t.status === 'completed' && t.items.some((i) => i.text === 'Com o app aberto'), 15_000);
      assert.equal((await A.page.evaluate(() => window.__notes)).length, 0);
      report.push(`[e2e] auto-accept: text + file received without a tap; background notifications: ${notes.map((n) => JSON.stringify(n.body)).join(', ')}`);
    } catch (e) {
      await dumpDiagnostics('auto-accept', A, B);
      throw e;
    } finally {
      await A.close();
      await B.close();
    }
  });

  // Both browsers may only use relayed candidates: what happens between two
  // networks that block direct paths (e.g. carrier-grade NAT on 4G/5G).
  const relayOnly = (dev) =>
    dev.context.addInitScript(() => {
      const R = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends R {
        constructor(cfg, ...rest) {
          super({ ...(cfg ?? {}), iceTransportPolicy: 'relay' }, ...rest);
        }
      };
    });

  it('without a TURN relay, blocked networks end with a clear explanation instead of hanging', { timeout: 120_000 }, async () => {
    const A = await launchDevice('A', signaling.url);
    const B = await launchDevice('B', signaling.url);
    try {
      await relayOnly(A);
      await relayOnly(B);
      await A.page.goto(web.url);
      await B.page.goto(web.url);
      await A.page.getByTestId('btn-receive').click();
      const code = await A.page.getByTestId('pair-code').getAttribute('data-code', { timeout: 15_000 });
      await B.page.getByTestId('btn-send').click();
      await B.page.getByTestId('tab-join').click();
      await B.page.getByTestId('code-input').fill(code);
      const t0 = Date.now();
      await B.page.getByTestId('join').click();
      for (const d of [A, B]) {
        const err = d.page.getByTestId('pair-error');
        await err.waitFor({ timeout: 90_000 });
        assert.equal(await err.getAttribute('data-code'), 'unreachable');
        assert.match(await err.innerText(), /TURN/);
      }
      report.push(`[e2e] relay-only without TURN: both sides explain the failure after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    } catch (e) {
      await dumpDiagnostics('no-turn', A, B);
      throw e;
    } finally {
      await A.close();
      await B.close();
    }
  });

  const turnBin = ['/usr/bin/turnserver', '/usr/local/bin/turnserver'].find((p) => existsSync(p));
  it('connects and transfers through a real TURN relay (coturn) when direct paths are blocked', { timeout: 180_000, skip: turnBin ? false : 'coturn (turnserver) not installed' }, async () => {
    const secret = randomBytes(16).toString('hex');
    const port = 34000 + Math.floor(Math.random() * 1000);
    const turn = spawn(turnBin, [
      '-n', '--listening-ip=127.0.0.1', '--relay-ip=127.0.0.1', `--listening-port=${port}`,
      '--use-auth-secret', `--static-auth-secret=${secret}`, '--realm=directlink.test',
      '-v', '--allow-loopback-peers', '--no-tls', '--no-dtls', '--no-cli', '--log-file=stdout', '--simple-log',
      '--min-port=49152', '--max-port=49400',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let turnLog = '';
    turn.stdout.on('data', (d) => (turnLog += d));
    turn.stderr.on('data', (d) => (turnLog += d));
    await new Promise((r) => setTimeout(r, 1000));
    const sig = await startSignaling({ TURN_URLS: `turn:127.0.0.1:${port}?transport=udp,turn:127.0.0.1:${port}?transport=tcp`, TURN_SECRET: secret });
    const A = await launchDevice('A', sig.url, { autoAccept: true });
    const B = await launchDevice('B', sig.url);
    try {
      await relayOnly(A);
      await relayOnly(B);
      await pairWithCode(A, B, web.url);
      await A.page.waitForFunction(() => window.__directlink.state.session.route === 'relay', null, { timeout: 15_000 });
      const hash = await sha256File(files.pdf);
      await sendFiles(B.page, [files.pdf], 'Pelo TURN');
      const tid = await waitTransfer(A.page, (t) => t.direction === 'in' && t.status === 'completed', 60_000);
      const st = await transferState(A.page, tid);
      assert.ok(st.items.some((i) => i.sha256 === hash), JSON.stringify(st.items));
      assert.ok(/alloc/i.test(turnLog), 'coturn should have served allocations');
      report.push('[e2e] relay-only with coturn: connected via TURN (route "relay"), text + PDF delivered, SHA-256 OK');
    } catch (e) {
      console.log(turnLog.split('\n').slice(-30).join('\n'));
      await dumpDiagnostics('turn', A, B);
      throw e;
    } finally {
      await A.close();
      await B.close();
      sig.stop();
      turn.kill('SIGTERM');
    }
  });

  it('pairs by invite link (QR content) and authenticates automatically with the secret', async () => {
    const A = await launchDevice('Host', signaling.url);
    const B = await launchDevice('Guest', signaling.url);
    try {
      await A.page.goto(web.url);
      await A.page.getByTestId('btn-receive').click();
      await A.page.getByTestId('qr').locator('svg').waitFor();
      const invite = await A.page.evaluate(() => window.__directlink.state.session.inviteUrl);
      assert.match(invite, /#\/join\/\d{6}\.[A-Za-z0-9_-]{22}/);
      await B.page.goto(invite);
      await A.page.waitForFunction(() => window.__directlink.state.session.peer?.verification === 'verified', null, { timeout: 30_000 });
      await B.page.waitForFunction(() => window.__directlink.state.session.peer?.verification === 'verified', null, { timeout: 30_000 });
      // The secret must not stay in the address bar.
      assert.ok(!B.page.url().includes('#/join/'));
      report.push('[e2e] invite link pairing: both sides "verified" (HMAC over DTLS fingerprints)');
    } finally {
      await A.close();
      await B.close();
    }
  });

  it('receiver can reject; sender can cancel mid-transfer; either side can pause/resume', async () => {
    const A = await launchDevice('A', signaling.url);
    const B = await launchDevice('B', signaling.url);
    try {
      await pairWithCode(A, B, web.url);
      // Reject
      await sendFiles(B.page, [files.pdf]);
      await A.page.getByTestId('reject').click();
      await waitTransfer(B.page, (t) => t.status === 'rejected', 15_000);

      // Pause / resume on a throttled transfer (small chunks keep it slow enough to observe)
      const big = await makeBigFile(64);
      const bigHash = await sha256File(big);
      await B.page.evaluate(() => (window.__directlink.session.transfers.opts.chunkSize = 16 * 1024));
      await sendFiles(B.page, [big]);
      await A.page.getByTestId('accept').click();
      await A.page.waitForFunction(() => [...window.__directlink.session.transfers.transfers.values()].some((t) => t.status === 'active' && t.doneBytes > 2_000_000));
      await A.page.getByTestId('pause').click();
      await B.page.waitForFunction(() => [...window.__directlink.session.transfers.transfers.values()].some((t) => t.status === 'paused' && t.pausedBy === 'peer'));
      await new Promise((r) => setTimeout(r, 700));
      const s1 = await B.page.evaluate(() => [...window.__directlink.session.transfers.transfers.values()].find((t) => t.status === 'paused').sentBytes);
      await new Promise((r) => setTimeout(r, 700));
      const s2 = await B.page.evaluate(() => [...window.__directlink.session.transfers.transfers.values()].find((t) => t.status === 'paused').sentBytes);
      assert.equal(s1, s2, 'sender must stop while paused');
      await A.page.getByTestId('resume').click();
      const tid = await waitTransfer(A.page, (t) => t.direction === 'in' && t.status === 'completed' && t.totalBytes > 60_000_000, 120_000);
      assert.equal((await transferState(A.page, tid)).items[0].sha256, bigHash);

      // Cancel by sender
      await sendFiles(B.page, [big]);
      await A.page.getByTestId('accept').click();
      await A.page.waitForFunction(() => [...window.__directlink.session.transfers.transfers.values()].some((t) => t.status === 'active' && t.doneBytes > 1_000_000));
      await B.page.getByTestId('cancel').first().click();
      await waitTransfer(A.page, (t) => t.status === 'canceled', 15_000);
      report.push('[e2e] reject, pause/resume (sender halted while paused) and cancel OK');
    } finally {
      await A.close();
      await B.close();
    }
  });

  it('recovers from a dropped connection and resumes from the persisted offset', async () => {
    const A = await launchDevice('A', signaling.url);
    const B = await launchDevice('B', signaling.url);
    try {
      await pairWithCode(A, B, web.url);
      const f = await makeBigFile(200);
      const hash = await sha256File(f);
      await B.page.evaluate(() => (window.__directlink.session.transfers.opts.chunkSize = 32 * 1024));
      await sendFiles(B.page, [f]);
      await A.page.getByTestId('accept').click();
      await A.page.waitForFunction(() => [...window.__directlink.session.transfers.transfers.values()].some((t) => t.status === 'active' && t.doneBytes > 40_000_000), null, { timeout: 60_000 });
      // Kill the receiver's WebRTC connection abruptly (like losing the network).
      const before = await A.page.evaluate(() => {
        const s = window.__directlink.session;
        const l = s.link;
        l.channel.close();
        l.pc.close();
        return [...s.transfers.transfers.values()][0].doneBytes;
      });
      await A.page.waitForFunction(() => window.__directlink.state.session.conn === 'reconnecting', null, { timeout: 10_000 });
      await A.page.waitForFunction(() => window.__directlink.state.session.conn === 'connected', null, { timeout: 60_000 });
      const tid = await waitTransfer(A.page, (t) => t.direction === 'in' && t.status === 'completed', 180_000);
      const st = await transferState(A.page, tid);
      assert.equal(st.status, 'completed', `transfer ended as ${st.status}: ${st.error}`);
      assert.equal(st.items[0].sha256, hash);
      assert.equal(await receivedSha256(A.page, tid, 0), hash);
      report.push(`[e2e] connection dropped at ${(before / 1048576).toFixed(1)} MB of 200 MB → reconnected (new PeerConnection) and resumed; SHA-256 OK`);
    } finally {
      await A.close();
      await B.close();
    }
  });

  it(`transfers a large file (${BIG_MB} MB) with bounded memory`, { timeout: 15 * 60_000 }, async () => {
    const A = await launchDevice('A', signaling.url, { args: ['--enable-precise-memory-info'] });
    const B = await launchDevice('B', signaling.url, { args: ['--enable-precise-memory-info'] });
    try {
      await pairWithCode(A, B, web.url);
      const f = await makeBigFile(BIG_MB);
      const hash = await sha256File(f);
      await B.page.evaluate(() => (window.__directlink.session.transfers.opts.chunkSize = 256 * 1024));
      const t0 = Date.now();
      await sendFiles(B.page, [f]);
      await A.page.getByTestId('accept').click();
      let peakA = 0;
      let peakB = 0;
      let tick = 0;
      const snap = (page) =>
        page.evaluate(() => {
          const s = window.__directlink.session;
          const t = [...s.transfers.transfers.values()].at(-1);
          return { conn: s.snapshot.conn, status: t?.status, error: t?.error, done: t?.doneBytes, sent: t?.sentBytes, buffered: s.link?.bufferedAmount, ch: s.link?.channel?.readyState };
        });
      const sampler = setInterval(async () => {
        try {
          peakA = Math.max(peakA, await A.page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0));
          peakB = Math.max(peakB, await B.page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0));
          if (++tick % 10 === 0) console.log('[progress] receiver', JSON.stringify(await snap(A.page)), 'sender', JSON.stringify(await snap(B.page)));
        } catch {
          /* page closing */
        }
      }, 1000);
      const tid = await waitTransfer(A.page, (t) => t.direction === 'in' && ['completed', 'failed', 'canceled'].includes(t.status), 14 * 60_000);
      clearInterval(sampler);
      const secs = (Date.now() - t0) / 1000;
      const st = await transferState(A.page, tid);
      assert.equal(st.status, 'completed', `transfer ended as ${st.status}: ${st.error}`);
      assert.equal(st.items[0].sha256, hash);
      assert.equal(st.items[0].size, BIG_MB * 1024 * 1024);
      const mb = (n) => (n / 1048576).toFixed(0);
      report.push(
        `[e2e] ${BIG_MB} MB in ${secs.toFixed(1)} s (${(BIG_MB / secs).toFixed(1)} MB/s, loopback, ${st.items[0].store} sink); SHA-256 OK; peak JS heap receiver ${mb(peakA)} MB / sender ${mb(peakB)} MB`,
      );
      assert.ok(peakA < 512 * 1048576, 'receiver heap must stay bounded (streams to disk)');
      assert.ok(peakB < 512 * 1048576, 'sender heap must stay bounded (reads slices)');
    } finally {
      await A.close();
      await B.close();
    }
  });
});
