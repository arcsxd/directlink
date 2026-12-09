// Copies frontend/dist-ios into ios/DirectLink/WebApp (bundled web content of the iOS app),
// replacing previous build output but keeping the folder's README.md.
import { cpSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'frontend/dist-ios');
const dst = join(root, 'ios/DirectLink/WebApp');
if (!existsSync(join(src, 'index.html'))) {
  console.error('frontend/dist-ios/index.html not found — run the ios build first');
  process.exit(1);
}
for (const f of readdirSync(dst)) if (f !== 'README.md') rmSync(join(dst, f), { recursive: true, force: true });
cpSync(src, dst, { recursive: true });
// The service worker is useless inside the app (assets are local).
rmSync(join(dst, 'sw.js'), { force: true });
console.log('Web app copied to ios/DirectLink/WebApp');
