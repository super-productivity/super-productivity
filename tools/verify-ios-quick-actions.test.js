'use strict';

// Binds the three places an iOS Home Screen quick action has to agree:
//
//   Info.plist  ──url──▶  SceneDelegate.swift  ──appUrlOpen──▶  parse-app-uri-quick-action.ts
//
// Nothing else couples them. A shortcut item pointing at a host the parser does
// not know, or a plist that writes a userInfo key SceneDelegate does not read,
// builds and ships fine and simply does nothing when tapped — there is no
// runtime error to notice. The web side is covered by Karma specs, but those
// run in a browser and cannot read `ios/`, so the cross-boundary half lives here.
//
// Regex rather than a plist parser: the project forbids adding dependencies, and
// `plutil` is macOS-only while CI runs on Linux. The file is a small, hand-
// maintained XML plist, so the shapes matched below are the shapes it has.

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');
const readRoot = (...p) => readFileSync(join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');

const INFO_PLIST = readRoot('ios', 'App', 'App', 'Info.plist');
const SCENE_DELEGATE = readRoot('ios', 'App', 'App', 'SceneDelegate.swift');
const PBXPROJ = readRoot('ios', 'App', 'App.xcodeproj', 'project.pbxproj');
const WIDGET_LINKS = readRoot('ios', 'App', 'SupWidget', 'WidgetPresentation.swift');
const PARSER = readRoot(
  'src',
  'app',
  'core',
  'app-uri-actions',
  'parse-app-uri-quick-action.ts',
);

/** The `<array>` body that follows a given `<key>`. */
const plistArrayBody = (key) => {
  const match = INFO_PLIST.match(
    new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`),
  );
  assert.ok(match, `${key} not found as an <array> in Info.plist`);
  return match[1];
};

/** The `<string>` directly following a given `<key>` within `scope`. */
const stringFor = (scope, key) => {
  const match = scope.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`));
  return match ? match[1] : undefined;
};

/**
 * Splits an array body into its top-level `<dict>` entries. Depth-aware, because
 * every shortcut item nests a second `<dict>` for its user info — a plain split
 * on `<dict>` cuts each item in half.
 */
const topLevelDicts = (body) => {
  const items = [];
  let depth = 0;
  let start = 0;
  for (const match of body.matchAll(/<\/?dict>/g)) {
    if (match[0] === '<dict>') {
      if (depth === 0) {
        start = match.index + match[0].length;
      }
      depth++;
    } else {
      depth--;
      if (depth === 0) {
        items.push(body.slice(start, match.index));
      }
    }
  }
  assert.equal(depth, 0, 'unbalanced <dict> tags in Info.plist');
  return items;
};

const SHORTCUT_ITEMS = topLevelDicts(plistArrayBody('UIApplicationShortcutItems'));

const URL_SCHEMES = [
  ...plistArrayBody('CFBundleURLSchemes').matchAll(/<string>([^<]*)<\/string>/g),
].map((m) => m[1]);

const QUICK_ACTION_HOSTS = (() => {
  const match = PARSER.match(/QUICK_ACTION_HOSTS = \[([^\]]*)\]/);
  assert.ok(match, 'QUICK_ACTION_HOSTS not found as an array literal in the parser');
  return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
})();

// The key SceneDelegate reads out of UIApplicationShortcutItemUserInfo. Derived
// from the Swift source so a rename there fails here rather than at runtime.
const USER_INFO_KEY = (() => {
  const match = SCENE_DELEGATE.match(/shortcutItem\.userInfo\?\["([^"]+)"\]/);
  assert.ok(
    match,
    'SceneDelegate.swift no longer reads a key from shortcutItem.userInfo — the quick actions are dead',
  );
  return match[1];
})();

const itemUrl = (item) => {
  const match = item.match(
    new RegExp(`<key>${USER_INFO_KEY}</key>\\s*<string>([^<]*)</string>`),
  );
  return match ? match[1] : undefined;
};

test('Info.plist declares quick actions', () => {
  assert.ok(SHORTCUT_ITEMS.length > 0, 'no UIApplicationShortcutItems entries');
  // iOS shows at most four; a fifth would be silently invisible.
  assert.ok(
    SHORTCUT_ITEMS.length <= 4,
    `iOS displays at most 4 quick actions, found ${SHORTCUT_ITEMS.length}`,
  );
});

test('every quick action is fully specified', () => {
  const types = new Set();
  SHORTCUT_ITEMS.forEach((item, index) => {
    const type = stringFor(item, 'UIApplicationShortcutItemType');
    assert.ok(type, `item ${index} has no UIApplicationShortcutItemType`);
    assert.ok(!types.has(type), `duplicate UIApplicationShortcutItemType ${type}`);
    types.add(type);

    assert.ok(stringFor(item, 'UIApplicationShortcutItemTitle'), `${type} has no title`);
    // Without an icon the row renders blank rather than falling back.
    assert.match(
      item,
      /<key>UIApplicationShortcutItemIcon(SymbolName|Type|File)<\/key>/,
      `${type} declares no icon`,
    );
  });
});

test('every quick action URL uses a scheme the app registered', () => {
  // A URL on an unregistered scheme never reaches the app at all.
  SHORTCUT_ITEMS.forEach((item) => {
    const url = itemUrl(item);
    assert.ok(
      url,
      `a shortcut item has no "${USER_INFO_KEY}" in UIApplicationShortcutItemUserInfo — SceneDelegate reads that key`,
    );
    const scheme = url.split('://')[0];
    assert.ok(
      URL_SCHEMES.includes(scheme),
      `${url} uses scheme "${scheme}", which is not in CFBundleURLSchemes (${URL_SCHEMES.join(', ')})`,
    );
  });
});

test('every quick action URL targets a host the web side parses', () => {
  SHORTCUT_ITEMS.forEach((item) => {
    const url = itemUrl(item);
    const host = url.split('://')[1].split(/[/?#]/)[0];
    assert.ok(
      QUICK_ACTION_HOSTS.includes(host),
      `${url} targets host "${host}", which parse-app-uri-quick-action.ts does not handle — tapping it would do nothing`,
    );
    // Lowercase is what the parser normalizes to; anything else is a typo that
    // only happens to work.
    assert.equal(host, host.toLowerCase(), `${url} should use a lowercase host`);
  });
});

test('the widget add button opens the same URL as the New Task quick action', () => {
  const url = WIDGET_LINKS.match(/static let addTask = URL\(string: "([^"]+)"\)/)?.[1];
  const newTask = SHORTCUT_ITEMS.find((item) =>
    stringFor(item, 'UIApplicationShortcutItemType').endsWith('.add-task'),
  );
  assert.ok(newTask, 'Info.plist has no add-task quick action');
  assert.equal(url, itemUrl(newTask));
});

test('Info.plist routes the app scene to SceneDelegate', () => {
  // Built with the iOS 27 SDK, an app without a scene manifest is terminated at
  // launch on iOS 27 (Apple TN3187; App Review rejected 20.3.0 for it). The
  // manifest is also what makes iOS deliver quick actions to SceneDelegate.
  assert.match(
    INFO_PLIST,
    /<key>UIApplicationSceneManifest<\/key>[\s\S]*<key>UISceneDelegateClassName<\/key>\s*<string>\$\(PRODUCT_MODULE_NAME\)\.SceneDelegate<\/string>/,
    'Info.plist has no UIApplicationSceneManifest naming SceneDelegate — the app will not launch on iOS 27',
  );
  // The storyboard's root is CustomViewController, which registers the in-app
  // plugins. A scene without it would show a bare bridge, or no window at all.
  assert.match(
    INFO_PLIST,
    /<key>UISceneStoryboardFile<\/key>\s*<string>Main<\/string>/,
    'the app scene no longer loads Main.storyboard (CustomViewController)',
  );
  // A SceneDelegate.swift missing from the App target still builds, but the
  // manifest's class lookup fails at runtime and the app launches to a black
  // screen. The App target's Sources phase is the one compiling AppDelegate.
  const appSources = [...PBXPROJ.matchAll(/isa = PBXSourcesBuildPhase;[\s\S]*?\);/g)]
    .map((m) => m[0])
    .find((phase) => phase.includes('AppDelegate.swift in Sources'));
  assert.ok(appSources, 'no Sources build phase compiles AppDelegate.swift');
  assert.ok(
    appSources.includes('SceneDelegate.swift in Sources'),
    'SceneDelegate.swift is not in the App target Sources phase',
  );
});

test('SceneDelegate handles warm and cold quick actions', () => {
  // Without this the plist entries render but nothing happens on tap.
  assert.match(
    SCENE_DELEGATE,
    /performActionFor shortcutItem: UIApplicationShortcutItem/,
    'SceneDelegate.swift no longer implements windowScene(_:performActionFor:completionHandler:)',
  );
  // With scenes, a quick action that cold-launches the app is delivered only in
  // the connection options, never through performActionFor.
  assert.match(
    SCENE_DELEGATE,
    /connectionOptions\.shortcutItem/,
    'SceneDelegate.swift ignores connectionOptions.shortcutItem — a cold-launch quick action would be dropped',
  );
});
