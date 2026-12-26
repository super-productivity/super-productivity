// node tools/mcp-mailbox/build.mjs [<folder of a web build>]
// server.cjs: the version in which our server opens the copy. box.cjs: it only keeps locked bytes.
// sp.mjs: the assistant's program. The app fills in __SP_BOX__ and hands it to the person.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
process.chdir(path.resolve(import.meta.dirname, '../..'));
const out = '.tmp/mcp-mailbox';
const shared = { bundle: true, platform: 'node', target: 'node18', logLevel: 'error' };
for (const name of ['server', 'box'])
  await build({
    ...shared,
    entryPoints: [`tools/mcp-mailbox/src/${name}.ts`],
    outfile: `${out}/${name}.cjs`,
    format: 'cjs',
  });
const { metafile } = await build({
  ...shared,
  entryPoints: ['tools/mcp-mailbox/src/program.ts'],
  outfile: `${out}/sp.mjs`,
  format: 'esm',
  minifySyntax: true,
  minifyWhitespace: true,
  banner: { js: 'const BOX = __SP_BOX__;' },
  metafile: true,
});
console.log(metafile.outputs);
const web = process.argv[2];
if (web) {
  mkdirSync(`${web}/assets/assistant`, { recursive: true });
  copyFileSync(`${out}/sp.mjs`, `${web}/assets/assistant/sp.mjs`);
  copyFileSync('tools/mcp-mailbox/SKILL.md', `${web}/assets/assistant/SKILL.md`);
}
