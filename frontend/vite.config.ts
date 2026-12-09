import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * Build modes:
 *  - development / production : base "/"  (local dev, generic static hosting)
 *  - pages                    : base VITE_BASE (default "/directlink/") for GitHub Pages
 *  - ios                      : relative base, emitted into dist-ios then copied to ios/DirectLink/WebApp
 *  - e2e                      : production build used by the automated two-browser tests
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const base = mode === 'pages' ? env.VITE_BASE || '/directlink/' : mode === 'ios' ? './' : '/';
  const outDir = mode === 'ios' ? 'dist-ios' : mode === 'e2e' ? 'dist-e2e' : 'dist';
  return {
    base,
    plugins: [react(), tailwindcss()],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __BUILD_TARGET__: JSON.stringify(mode === 'ios' ? 'ios' : 'web'),
    },
    build: { outDir, emptyOutDir: true, target: 'es2020', sourcemap: mode !== 'ios' },
    server: { host: true, port: 5173 },
    test: { environment: 'node', include: ['tests/**/*.test.ts'] },
  };
});
