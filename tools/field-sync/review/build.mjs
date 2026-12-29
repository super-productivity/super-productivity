import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const T = path.resolve(HERE, '../../..');
const require = createRequire(T + '/package.json');
const esbuild = require('esbuild');
const tsconfig = JSON.parse(
  fs.readFileSync(T + '/tsconfig.base.json', 'utf8').replace(/^\s*\/\/.*$/gm, ''),
);
const paths = tsconfig.compilerOptions.paths;
const field = {
  name: 'field-sync',
  setup(b) {
    b.onResolve({ filter: /is-field-sync\.const$/ }, () => ({
      path: T + '/src/app/field-sync/is-field-sync.const.trial.ts',
    }));
    b.onResolve({ filter: /^(@sp\/|@super-productivity\/|src\/)/ }, (a) => {
      if (paths[a.path]) return { path: path.join(T, paths[a.path][0]) };
      if (a.path.startsWith('src/')) {
        const p = path.join(T, a.path);
        for (const x of ['', '.ts', '/index.ts'])
          if (fs.existsSync(p + x) && fs.statSync(p + x).isFile()) return { path: p + x };
      }
      return undefined;
    });
    // Every upload in many parts, to look for faults between them.
    if (process.env.BATCH)
      b.onLoad({ filter: /field-sync\/field-sync-transport\.ts$/ }, (a) => {
        const text = fs.readFileSync(a.path, 'utf8');
        const [from, to] = ['MAX_ROWS = 1000;', 'MAX_ROWS = 3;'];
        if (!text.includes(from)) throw new Error('not found: ' + from);
        return { contents: text.replace(from, to), loader: 'ts' };
      });
    // typia needs its transformer: only used for validation, which is not run here
    b.onResolve({ filter: /^typia$/ }, () => ({ path: 'typia', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents:
        'const h = () => (() => { throw new Error("typia"); }); export const createValidate = () => (x) => ({ success: true, data: x }); export default new Proxy({}, { get: (_, k) => k === "createValidate" ? createValidate : h }); ',
      loader: 'js',
    }));
  },
};
const entry = process.argv[2] ?? 'device.ts';
const out = process.argv[3] ?? 'device.mjs';
const r = await esbuild.build({
  entryPoints: [path.join(HERE, entry)],
  outfile: path.join(HERE, out),
  bundle: true,
  format: 'esm',
  platform: 'node',
  mainFields: ['module', 'main'],
  conditions: ['module', 'import', 'node'],
  target: 'es2022',
  sourcemap: 'inline',
  nodePaths: [T + '/node_modules'],
  absWorkingDir: T,
  loader: {
    '.html': 'text',
    '.scss': 'text',
    '.css': 'text',
    '.json': 'json',
    '.svg': 'text',
  },
  tsconfigRaw: {
    compilerOptions: {
      experimentalDecorators: true,
      useDefineForClassFields: false,
      target: 'ES2022',
    },
  },
  banner: {
    js:
      "import { createRequire as __cr } from 'node:module'; const require = __cr('" +
      T +
      "/package.json');" +
      (process.env.BANNER ?? ''),
  },
  plugins: [field],
  logLevel: 'error',
  metafile: true,
});
const size = fs.statSync(path.join(HERE, out)).size;
console.log(
  'built',
  out,
  Math.round(size / 1024),
  'KB',
  Object.keys(r.metafile.inputs).length,
  'files',
);
