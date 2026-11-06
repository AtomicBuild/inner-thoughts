// Bundles the CLI (and its workspace packages) into one file so `npm pack`
// produces a self-contained package. Only better-sqlite3 stays external.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
rmSync('web', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: 'dist/inner-thoughts.js',
  external: ['better-sqlite3'],
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  logLevel: 'info',
});
cpSync('../web/dist', 'web', { recursive: true });
