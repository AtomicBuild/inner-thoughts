// Bundles the CLI (and its workspace packages) into one file so `npm pack`
// produces a self-contained package. Only better-sqlite3 stays external.
// Also copies the license and writes the notices of the bundled third-party
// code (CLI bundle + web UI), which MIT and friends require us to ship.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';

rmSync('dist', { recursive: true, force: true });
rmSync('web', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
const result = await build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: 'dist/inner-thoughts.js',
  external: ['better-sqlite3'],
  banner: { js: 'import { createRequire as __bundleCreateRequire } from "node:module"; const require = __bundleCreateRequire(import.meta.url);' },
  metafile: true,
  logLevel: 'info',
});
cpSync('../web/dist', 'web', { recursive: true });
cpSync('../codex-mod/skills', 'skills', { recursive: true });
cpSync('../../LICENSE', 'LICENSE');

// The Claude Code mod ships inside the package, so an npm install can load it
// with `claude --plugin-dir "$(npm root -g)/inner-thoughts/claude-mod"`.
// Only what Claude Code loads: not its tests, tsconfig or generated types.
rmSync('claude-mod', { recursive: true, force: true });
for (const f of ['.claude-plugin/plugin.json', 'hooks/hooks.json', 'hooks/register.tsx', 'types/index.d.ts', 'README.md']) {
  cpSync(path.join('../claude-mod', f), path.join('claude-mod', f));
}
cpSync('../../LICENSE', 'claude-mod/LICENSE');

// Package folders of everything esbuild pulled from node_modules.
const dirs = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
  if (m) dirs.add(path.resolve(m[1]));
}
// The web UI is built by Vite; its runtime dependencies are React's.
const webRequire = createRequire(path.resolve('../web/package.json'));
const reactDomDir = path.dirname(webRequire.resolve('react-dom/package.json'));
dirs.add(path.dirname(webRequire.resolve('react/package.json')));
dirs.add(reactDomDir);
dirs.add(path.dirname(createRequire(path.join(reactDomDir, 'package.json')).resolve('scheduler/package.json')));

const notices = [...dirs]
  .map((dir) => {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const file = readdirSync(dir).find((f) => /^licen[cs]e(\.(md|txt))?$/i.test(f));
    const text = file ? readFileSync(path.join(dir, file), 'utf8').trim() : `License: ${pkg.license ?? 'see package'}`;
    return { name: pkg.name, version: pkg.version, license: pkg.license, text };
  })
  .sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(
  'THIRD_PARTY_NOTICES.md',
  `# Third-party notices\n\nThe \`inner-thoughts\` package bundles code from the projects below.\n\n` +
    notices.map((n) => `## ${n.name}@${n.version} (${n.license})\n\n\`\`\`\n${n.text}\n\`\`\`\n`).join('\n'),
);
if (!existsSync('README.md')) throw new Error('packages/cli/README.md is missing: npm would publish without a README');
console.log(`  THIRD_PARTY_NOTICES.md  ${notices.map((n) => n.name).join(', ')}`);
