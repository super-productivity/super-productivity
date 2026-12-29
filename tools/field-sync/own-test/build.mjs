// Builds the app for the self-test. What it makes is in .tmp/own-test/, and nothing of the
// normal app is touched.
//   node tools/field-sync/own-test/build.mjs web|desktop [--quick: the plugins are built already]
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brandWeb, icoOf, NAME, swapColours, swapFolder } from './brand.mjs';
import { readFileSync } from 'node:fs';

const ROOT = resolve(import.meta.dirname, '../../..');
const OUT = join(ROOT, '.tmp/own-test');
const [target, ...flags] = process.argv.slice(2);
if (!['web', 'desktop'].includes(target)) {
  console.error('Say what to build: web or desktop');
  process.exit(1);
}
const run = (command, ...args) =>
  execFileSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

if (!flags.includes('--quick')) run('npm', 'run', 'prebuild');
const web = join(OUT, target === 'web' ? 'web' : 'desktop-web');
run(
  'npx',
  'ng',
  'build',
  '--configuration',
  `${target === 'web' ? 'productionWeb' : 'production'},ownTest`,
  '--output-path',
  web,
);
const browser = join(web, 'browser');
brandWeb(browser);
run('npx', 'ngsw-config', browser, 'ngsw-config.json');

if (target === 'web') console.log(`\nThe web app is in ${browser}`);
else {
  run('npm', 'run', 'electron:build');
  const icons = join(OUT, 'icons');
  rmSync(icons, { recursive: true, force: true });
  mkdirSync(icons, { recursive: true });
  cpSync(join(ROOT, 'electron/assets/icons'), join(icons, 'app'), { recursive: true });
  swapFolder(join(icons, 'app'));
  const icon = join(icons, 'icon.png');
  writeFileSync(icon, swapColours(readFileSync(join(ROOT, 'build/icons/1024x1024.png'))));
  const small = swapColours(readFileSync(join(ROOT, 'build/icons/256x256.png')));
  writeFileSync(join(icons, 'icon.ico'), icoOf(small, 256));
  const { files } = (await import('js-yaml')).default.load(
    readFileSync(join(ROOT, 'electron-builder.yaml'), 'utf8'),
  );
  const config = {
    appId: 'com.super-productivity.fieldtest',
    productName: NAME,
    directories: { output: join(OUT, 'desktop') },
    // What the normal app has, but with this build and these icons.
    files: [
      ...files.filter((f) => !/angular-dist|provisionprofile/.test(f)),
      '!electron/assets/icons/**/*',
      { from: web, to: '.tmp/angular-dist' },
      { from: join(icons, 'app'), to: 'electron/assets/icons' },
    ],
    extraMetadata: { name: 'sp-field-test', productName: NAME },
    publish: null,
    icon,
    linux: { target: 'dir', executableName: 'sp-field-test', icon, category: 'Office' },
    win: { target: 'dir', icon: join(icons, 'icon.ico') },
    // Not signed by anybody, only for the computer it is built on.
    mac: { target: 'dir', identity: '-', hardenedRuntime: false, notarize: false },
  };
  const file = join(OUT, 'electron-builder.json');
  writeFileSync(file, JSON.stringify(config, null, 2));
  rmSync(join(OUT, 'desktop'), { recursive: true, force: true });
  run('npx', 'electron-builder', '--dir', '--config', file);
  console.log(`\nThe desktop app is in ${join(OUT, 'desktop')}`);
}
