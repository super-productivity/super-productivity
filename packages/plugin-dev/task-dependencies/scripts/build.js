#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const path = require('path');
const { build } = require('esbuild');

const ROOT_DIR = path.join(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const bundle = (entry, outfile) =>
  build({
    entryPoints: [path.join(SRC_DIR, entry)],
    bundle: true,
    outfile: path.join(DIST_DIR, outfile),
    platform: 'browser',
    target: 'es2020',
    format: 'iife',
    logLevel: 'warning',
    minify: true,
  });

async function buildPlugin() {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
  fs.mkdirSync(DIST_DIR);

  // plugin.js runs in the host page; app.js runs inside the iframe.
  await bundle('background.ts', 'plugin.js');
  await bundle('ui/main.ts', 'app.js');

  // The iframe loads from a blob URL, so a relative <script src> would not
  // resolve: inline the bundle. Function replacement avoids `$&` back-references;
  // escaping `</script>` keeps the HTML parser from closing the tag early.
  const appJs = fs
    .readFileSync(path.join(DIST_DIR, 'app.js'), 'utf8')
    .replace(/<\/script>/gi, '<\\/script>');
  const html = fs
    .readFileSync(path.join(SRC_DIR, 'ui', 'index.html'), 'utf8')
    .replace('<script src="app.js"></script>', () => `<script>${appJs}</script>`);
  fs.writeFileSync(path.join(DIST_DIR, 'index.html'), html);
  fs.rmSync(path.join(DIST_DIR, 'app.js'));

  fs.copyFileSync(
    path.join(SRC_DIR, 'manifest.json'),
    path.join(DIST_DIR, 'manifest.json'),
  );
  fs.copyFileSync(path.join(SRC_DIR, 'icon.svg'), path.join(DIST_DIR, 'icon.svg'));
  fs.cpSync(path.join(ROOT_DIR, 'i18n'), path.join(DIST_DIR, 'i18n'), {
    recursive: true,
  });
  console.log('task-dependencies: build complete (dist/)');
}

buildPlugin().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
