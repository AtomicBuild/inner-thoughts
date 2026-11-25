// Bundles the extension into one CommonJS file (the extension host loads
// CommonJS). `vscode` is provided by the host. The two workspace packages it
// uses are aliased to the exact source files, so the bundle does not depend on
// node_modules resolution (a stray Yarn PnP manifest in a parent directory,
// such as ~/.pnp.cjs, otherwise hijacks it) and does not pull in zod.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

await build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: 'dist/extension.cjs',
  external: ['vscode'],
  alias: {
    '@inner-thoughts/core': here('../core/src/lessons.ts'),
    '@inner-thoughts/redaction': here('../redaction/src/index.ts'),
  },
  logLevel: 'info',
});
