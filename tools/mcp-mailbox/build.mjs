// node tools/mcp-mailbox/build.mjs: one small file, without anything of the app but mailbox-model.ts
import { build } from 'esbuild';
import path from 'node:path';
process.chdir(path.resolve(import.meta.dirname, '../..'));
const { metafile } = await build({
  entryPoints: ['tools/mcp-mailbox/src/server.ts'],
  outfile: '.tmp/mcp-mailbox/server.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  logLevel: 'error',
  metafile: true,
});
console.log(Object.keys(metafile.inputs).join('\n'));
