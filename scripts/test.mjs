// Always compile this checkout. Never import ignored, possibly stale test/*.mjs bundles.
import { build } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const src = path => resolve(root, path);
await build({
  configFile: false,
  root,
  plugins: [vue()],
  resolve: { alias: { '@': src('src') } },
  define: {
    __BBI_VERSION__: JSON.stringify('offline-test'),
    __VUE_OPTIONS_API__: 'true',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    outDir: src('tests/.dist'),
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    cssCodeSplit: false,
    lib: {
      entry: { api: src('src/test-entry.ts'), generation: src('src/test-gen.ts'), ui: src('tests/ui-entry.ts') },
      formats: ['es'],
      fileName: (_format, name) => `${name}.mjs`,
      cssFileName: 'ui',
    },
  },
});

if (!process.argv.includes('--build-only')) {
  const tests = readdirSync(src('tests')).filter(name => name.endsWith('.test.mjs')).sort();
  const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests.map(name => src(`tests/${name}`))], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, BBI_OFFLINE_TEST: '1' },
  });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
}
