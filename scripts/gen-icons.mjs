// Renders frontend/public/icon.svg to the PNG sizes needed by the PWA and the iOS app.
// Usage: node scripts/gen-icons.mjs   (requires Playwright + Chromium)
import { chromium } from 'playwright';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const svg = readFileSync(resolve(root, 'frontend/public/icon.svg'), 'utf8');
// Full-bleed square for iOS (iOS applies its own mask) and PWA.
const square = svg.replace('rx="14"', 'rx="0"');
const targets = [
  ['frontend/public/icon-192.png', 192, square],
  ['frontend/public/icon-512.png', 512, square],
  ['frontend/public/apple-touch-icon.png', 180, square],
  ['ios/DirectLink/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png', 1024, square],
];
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const [out, size, content] of targets) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0">${content.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  mkdirSync(dirname(resolve(root, out)), { recursive: true });
  await page.screenshot({ path: resolve(root, out), omitBackground: false, clip: { x: 0, y: 0, width: size, height: size } });
  console.log('wrote', out);
}
await browser.close();
