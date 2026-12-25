'use strict';

// The App Store lists the languages that have an .lproj folder in the app bundle
// (https://developer.apple.com/forums/thread/813504). The app translates itself in
// the web layer, so nothing else creates these folders, and its page used to name
// only English. Xcode builds one folder per language in InfoPlist.xcstrings, so that
// file has to follow the app's own list.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');
const readRoot = (...p) => readFileSync(join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');

// Where Apple's name for a language differs from the app's code. Romanian covers
// ro-md (Moldova).
const APPLE_LANGUAGE = {
  pt: 'pt-PT',
  'pt-br': 'pt-BR',
  zh: 'zh-Hans',
  'zh-tw': 'zh-Hant',
  'ro-md': 'ro',
};

const matchOrFail = (text, regex, what) => {
  const match = text.match(regex);
  assert.ok(match, `${what} not found`);
  return match[1];
};

test('iOS lists every language the app is translated into', () => {
  const languageCodes = matchOrFail(
    readRoot('src', 'app', 'core', 'locale.constants.ts'),
    /export enum LanguageCode \{([\s\S]*?)\n\}/,
    'LanguageCode enum',
  );
  const appLanguages = [...languageCodes.matchAll(/= '([^']+)'/g)].map((m) => m[1]);
  const expected = [...new Set(appLanguages.map((l) => APPLE_LANGUAGE[l] ?? l))].sort();

  const catalog = JSON.parse(readRoot('ios', 'App', 'App', 'InfoPlist.xcstrings'));
  assert.deepEqual(
    Object.keys(catalog.strings.CFBundleDisplayName.localizations).sort(),
    expected,
    'ios/App/App/InfoPlist.xcstrings does not list the languages of LanguageCode',
  );

  const knownRegions = matchOrFail(
    readRoot('ios', 'App', 'App.xcodeproj', 'project.pbxproj'),
    /knownRegions = \(([^)]*)\);/,
    'knownRegions',
  );
  assert.deepEqual(
    [...knownRegions.matchAll(/[\w-]+/g)]
      .map((m) => m[0])
      .filter((region) => region !== 'Base')
      .sort(),
    expected,
    'knownRegions in project.pbxproj does not list the languages of LanguageCode',
  );
});
