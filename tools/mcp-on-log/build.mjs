// Bundles the app's own services and reducers for Node: node tools/mcp-on-log/build.mjs [out folder]
import { build } from 'esbuild';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(process.argv[2] ?? path.join(root, '.tmp/mcp-on-log'));
mkdirSync(path.join(out, 'typia'), { recursive: true });
process.chdir(root);

// typia writes its checks at build time and needs the types for it, which esbuild doesn't have.
const typiaFiles = execFileSync('git', [
  'grep',
  '-lE',
  "from 'typia'",
  '--',
  'src/app',
  ':!*.spec.ts',
])
  .toString()
  .trim()
  .split('\n')
  .map((f) => path.join(root, f));
const cacheOf = (file) =>
  path.join(
    out,
    'typia',
    createHash('sha1')
      .update(file + readFileSync(file))
      .digest('hex') + '.js',
  );
const missing = typiaFiles.filter((f) => !existsSync(cacheOf(f)));
if (missing.length) {
  const { config } = ts.readConfigFile('tsconfig.base.json', ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, root);
  const program = ts.createProgram(
    [
      ...typiaFiles,
      ...execFileSync('git', ['ls-files', 'src/**/*.d.ts', 'electron/*.d.ts'])
        .toString()
        .trim()
        .split('\n')
        .filter(Boolean),
    ],
    { ...options, noEmit: false, sourceMap: false, plugins: undefined },
  );
  const typia = createRequire(import.meta.url)('typia/lib/transform').default;
  for (const file of missing)
    program.emit(
      program.getSourceFile(file),
      (_, text) => writeFileSync(cacheOf(file), text),
      undefined,
      false,
      {
        before: [
          typia(program, {}, { addDiagnostic: (d) => (console.error(d.messageText), 0) }),
        ],
      },
    );
}

const result = await build({
  entryPoints: ['server'].map((name) => ({
    in: `tools/mcp-on-log/src/${name}.ts`,
    out: name,
  })),
  absWorkingDir: root,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outdir: out,
  outExtension: { '.js': '.cjs' },
  mainFields: ['module', 'main'],
  conditions: ['import'],
  tsconfig: 'tsconfig.base.json',
  define: {
    ngDevMode: process.env.NG_DEV ?? 'false',
    ngI18nClosureMode: 'false',
    ngJitMode: 'true',
  },
  loader: { '.html': 'text', '.scss': 'empty', '.css': 'empty', '.svg': 'text' },
  logLevel: 'error',
  metafile: true,
  plugins: [
    {
      name: 'app',
      setup(b) {
        const known = new Set(typiaFiles);
        b.onLoad({ filter: /src\/app\/.*\.ts$/ }, ({ path: file }) =>
          known.has(file)
            ? {
                contents: readFileSync(cacheOf(file), 'utf8'),
                loader: 'js',
                resolveDir: path.dirname(file),
              }
            : undefined,
        );
        b.onResolve({ filter: /environments\/environment$/ }, () => ({
          path: path.join(root, 'src/environments/environment.prod.ts'),
        }));
      },
    },
  ],
});
const inputs = Object.keys(result.metafile.inputs);
console.log(
  `${(statSync(path.join(out, 'server.cjs')).size / 1e6).toFixed(1)} MB, ${inputs.filter((f) => f.startsWith('src/app')).length} files of the app`,
);
