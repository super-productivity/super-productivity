// Bundles the engine for the checks without a browser.
//   node tools/field-sync/checks/build.mjs [checkout to test, default: this one]
// Writes device.mjs, and device-parts.mjs, which sends three rows at a time.
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const T = resolve(process.argv[2] ?? join(HERE, '../../..'));
const esbuild = createRequire(join(T, 'package.json'))('esbuild');
const { paths } = JSON.parse(
  readFileSync(join(T, 'tsconfig.base.json'), 'utf8').replace(/^\s*\/\/.*$/gm, ''),
).compilerOptions;
const parts = {
  name: 'three-rows',
  setup: (b) =>
    b.onLoad({ filter: /field-sync\/field-sync-transport\.ts$/ }, (a) => {
      const text = readFileSync(a.path, 'utf8');
      if (!text.includes('MAX_ROWS = 1000;')) throw new Error('MAX_ROWS has moved');
      return {
        contents: text.replace('MAX_ROWS = 1000;', 'MAX_ROWS = 3;'),
        loader: 'ts',
      };
    }),
};
const resolver = {
  name: 'app',
  setup(b) {
    b.onResolve({ filter: /^review-device$/ }, () => ({
      path: join(T, 'tools/field-sync/review/device.ts'),
    }));
    b.onResolve({ filter: /is-field-sync\.const$/ }, () => ({
      path: join(T, 'src/app/field-sync/is-field-sync.const.trial.ts'),
    }));
    b.onResolve({ filter: /^(@sp\/|@super-productivity\/|src\/)/ }, (a) => {
      if (paths[a.path]) return { path: join(T, paths[a.path][0]) };
      const p = join(T, a.path);
      for (const x of ['', '.ts', '/index.ts'])
        if (existsSync(p + x) && statSync(p + x).isFile()) return { path: p + x };
      return undefined;
    });
    // It needs its own compiler step, and only checks imported files.
    b.onResolve({ filter: /^typia$/ }, () => ({ path: 'typia', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents:
        'const h = () => () => { throw new Error("typia"); }; export const createValidate = () => (x) => ({ success: true, data: x }); export default new Proxy({}, { get: (_, k) => k === "createValidate" ? createValidate : h });',
      loader: 'js',
    }));
  },
};
for (const [out, more] of [
  ['device.mjs', []],
  ['device-parts.mjs', [parts]],
])
  await esbuild.build({
    entryPoints: [join(HERE, 'device.ts')],
    outfile: join(HERE, '.built', out),
    bundle: true,
    format: 'esm',
    platform: 'node',
    mainFields: ['module', 'main'],
    conditions: ['module', 'import', 'node'],
    target: 'es2022',
    nodePaths: [join(T, 'node_modules')],
    absWorkingDir: T,
    loader: { '.html': 'text', '.scss': 'text', '.css': 'text', '.svg': 'text' },
    tsconfigRaw: {
      compilerOptions: {
        experimentalDecorators: true,
        useDefineForClassFields: false,
        target: 'ES2022',
      },
    },
    banner: {
      js: `import { createRequire as __cr } from 'node:module'; const require = __cr(${JSON.stringify(join(T, 'package.json'))});`,
    },
    plugins: [...more, resolver],
    logLevel: 'error',
  });
console.log(`built from ${T}`);
