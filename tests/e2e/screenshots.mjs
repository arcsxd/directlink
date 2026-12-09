// Captures real UI screenshots (two live devices, real WebRTC) into docs/screenshots/.
// Usage: npm run build -w signaling && npm run build:e2e -w frontend && node tests/e2e/screenshots.mjs
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { launchDevice, pairWithCode, root, serveStatic, startSignaling } from './helpers.mjs';
import { fixturesDir, makeFixtures } from './fixtures.mjs';

const out = join(root, 'docs/screenshots');
mkdirSync(out, { recursive: true });
const signaling = await startSignaling();
const web = await serveStatic(join(root, 'frontend/dist-e2e'));
const files = await makeFixtures();

async function run(scheme) {
  const A = await launchDevice('iPhone de Ana', signaling.url, { scale: 2, colorScheme: scheme });
  const B = await launchDevice('iPhone de Bruno', signaling.url, { scale: 2, colorScheme: scheme });
  // Wait for toasts to go away and for any screen transition to finish (the
  // rendered screen trails the store by one view transition).
  const settled = (dev) =>
    dev.page
      .waitForFunction(
        () => !document.querySelector('[role=status]') && document.querySelector('main')?.dataset.screen === window.__directlink.state.screen && !document.documentElement.dataset.nav,
        null,
        { timeout: 8000 },
      )
      .catch(() => {});
  const shot = (dev, name) => settled(dev).then(() => dev.page.screenshot({ path: join(out, `${scheme}-${name}.png`), animations: 'disabled' }));
  try {
    await A.page.goto(web.url);
    await shot(A, '1-inicio');
    await A.page.getByTestId('btn-receive').click();
    await A.page.getByTestId('qr').locator('svg').waitFor();
    await shot(A, '2-receber-qr');
    await A.page.getByTestId('tab-join').click();
    await A.page.getByTestId('code-input').fill('482913');
    await shot(A, '3-inserir-codigo');
    await A.page.getByTestId('tab-show').click();
    await A.close();

    const H = await launchDevice('iPhone de Ana', signaling.url, { scale: 2, colorScheme: scheme });
    await pairWithCode(H, B, web.url);
    const big = join(fixturesDir, `video-${scheme}.mov`);
    writeFileSync(big, randomBytes(400 * 1024 * 1024));
    await B.page.getByTestId('message-input').fill('Oi! Segue o vídeo da viagem e as fotos 📸 https://example.com/album');
    const chooser = B.page.waitForEvent('filechooser');
    await B.page.getByTestId('pick-files').click();
    await (await chooser).setFiles([files.jpg, files.png, files.zip, big]);
    await B.page.getByTestId('attachments').waitFor();
    await shot(B, '4-compor-envio');
    await B.page.evaluate(() => (window.__directlink.session.transfers.opts.chunkSize = 16 * 1024));
    await B.page.getByTestId('send').click();
    await H.page.getByTestId('accept').waitFor();
    await shot(H, '5-solicitacao');
    await H.page.getByTestId('accept').click();
    await H.page.waitForFunction(() => [...window.__directlink.session.transfers.transfers.values()].some((t) => t.status === 'active' && t.doneBytes > 60e6));
    await H.page.waitForTimeout(1200);
    await shot(H, '6-transferindo');
    await shot(B, '6b-enviando');
    await H.page.waitForFunction(() => [...window.__directlink.session.transfers.transfers.values()].every((t) => t.status === 'completed'), null, { timeout: 180_000 });
    await H.page.waitForTimeout(600);
    await shot(H, '7-recebido');
    await H.page.getByTestId('verification').click();
    await H.page.waitForTimeout(300);
    await shot(H, '8-seguranca');
    await H.page.keyboard.press('Escape');
    await H.page.evaluate(() => window.__directlink.go('history'));
    await shot(H, '9-historico');
    await H.page.evaluate(() => window.__directlink.go('settings'));
    await shot(H, '10-ajustes');
    await H.close();
  } finally {
    await B.close();
  }
}

try {
  await run('light');
  await run('dark');
  console.log('screenshots written to docs/screenshots');
} finally {
  signaling.stop();
  web.close();
  rmSync(fixturesDir, { recursive: true, force: true });
}
