#!/usr/bin/env python3
"""Counts the lines of code of sync in one commit, or in the working tree.

    python3 count-lines.py <commit | .> out.csv     (needs `npx cloc`, or CLOC=/path/to/cloc)

Only lines of code: no comments, no blank lines. One row per file with where it is
(app, packages, server, native) and what it is for. See `size.md`, "How it was counted".
The 63,100 of `size.md` is the sum of the purpose "sync", for `6104ba7bb7`. What field sync
adds is "field sync"; what its trial needs beside it (measuring, the diary) is "trial tools".
"""
import collections, csv, os, re, subprocess, sys, tempfile

ref, out = sys.argv[1:3]
root = subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip()
CLOC = os.environ.get('CLOC', 'npx --yes cloc@2.12').split()

DIRS = ['src/app/op-log', 'src/app/imex/sync', 'src/app/root-store/meta', 'src/app/field-sync',
        'packages/sync-core', 'packages/sync-providers', 'packages/shared-schema',
        'packages/super-sync-server', 'src/app/util', 'src/app/core/util',
        'src/app/core/persistence', 'electron', 'android/app/src', 'ios/App/App', 'e2e',
        'tools/field-sync']

# Everything that belongs to sync and is not a test. The first line that fits decides.
SERVICE = r'^android/.*/main/.*/service/'
PURPOSES = [
    # Tests first: they are counted apart, and only those about sync.
    ('tests, end to end', r'^e2e/.*(sync|webdav|dropbox|onedrive|encrypt|migrat|old-versions|op-log)'),
    ('', r'^e2e/'),
    ('tests', r'^(android|electron)/.*(Sync(?!.*Widget)|RepeatCfg|SafBridge|WebDav|local-file-sync|sync-path).*(Test\.kt|\.test\.cjs)$'),
    ('', r'^(android/app/src/(test|androidTest)|electron/.*\.(test|spec))|^src/app/(util|core)/(?!.*(sync|vector-clock|local-actions)).*\.spec\.'),
    ('tests', r'\.(spec|test)\.|/androidTest/|^android/app/src/test/|^packages/[^/]+/tests?/|/op-log/testing/|'
             r'/__tests__/|/test-helpers\.ts$|-test-utils\.ts$|/testing/|test-harness|^packages/.*/(e2e|benchmarks?)/'),
    ('trial tools', r'^tools/field-sync/|^src/app/field-sync/(bench/|field-sync-diary|field-sync\.providers\.bench)'),
    ('field sync', r'^src/app/field-sync/.*\.ts$|^packages/super-sync-server/src/field-sync/'),
    # The app's reducers. The LWW reducer and the check after a batch update are sync.
    ('sync', r'^src/app/root-store/meta/(.*lww-update|.*validate-and-fix|reducer-failure-guard)'),
    ('reducers', r'^src/app/root-store/meta/.*\.ts$'),
    ('capture and reminders', r'^packages/super-sync-server/src/capture/|^packages/sync-core/src/encryption/capture-'),
    ('capture and reminders', SERVICE + r'(FileSyncReminderCheck|RepeatCfgSync|SyncFileReminderReader|SyncReminder\w+)\.kt'),
    ('screens and settings', r'^src/app/imex/sync/(dialog-(get-and-enter|sync-(catch-up|cfg|devices|finished|setup))|sync-first-choice|super-sync-connect|open-sync-settings|show-setup)'),
    ('sync', r'^src/app/(op-log|imex/sync)/.*\.(ts|html|scss)$'),
    ('sync', r'^packages/(sync-core|sync-providers|shared-schema)/src/.*\.ts$'),
    ('sync', r'^packages/super-sync-server/(src/sync/.*\.ts$|prisma/schema\.prisma|prisma/.*\.sql$)'),
    ('accounts and running the server', r'^packages/super-sync-server/(src|prisma)/.*\.ts$'),
    ('sync', r'^src/app/util/(skip-during-sync|wait-(for|until-outside)-sync|local-actions)|^src/app/core/util/vector-clock'),
    ('sync', r'^electron/(local-file-sync|sync-path-resolver)\.ts$'),
    ('sync', r'^android/.*/(WebDavHttpPlugin|SafBridgePlugin)\.kt|' + SERVICE + r'(BackgroundSync\w+|SuperSyncBackgroundProvider)\.kt'),
    ('sync', r'^ios/.*WebDavHttpPlugin'),
]
area = lambda f: ('server' if f.startswith('packages/super-sync-server') else
                  'packages' if f.startswith('packages/') else
                  'app' if f.startswith('src/') else 'end-to-end' if f.startswith('e2e') else
                  'tools' if f.startswith('tools') else 'native')

with tempfile.TemporaryDirectory() as tmp:
    if ref == '.':
        files = subprocess.check_output(['git', '-C', root, 'ls-files', '-co', '--exclude-standard', *DIRS], text=True).split('\n')
        files = [f for f in files if f and os.path.exists(f'{root}/{f}')]
        tar = subprocess.run(['tar', '-C', root, '-c', '-T', '-'], input='\n'.join(files).encode(), stdout=subprocess.PIPE, check=True).stdout
    else:
        have = [d for d in DIRS if subprocess.run(['git', '-C', root, 'cat-file', '-e', f'{ref}:{d}'], stderr=subprocess.DEVNULL).returncode == 0]
        tar = subprocess.check_output(['git', '-C', root, 'archive', ref, *have])
    subprocess.run(['tar', '-x', '-C', tmp], input=tar, check=True)
    # --skip-uniqueness: two files with the same content are still two files.
    text = subprocess.check_output([*CLOC, '--by-file', '--csv', '--quiet', '--skip-uniqueness', '.'], cwd=tmp, text=True, stderr=subprocess.DEVNULL)

rows = []
for r in csv.DictReader(l for l in text.splitlines() if l.strip()):
    f = r['filename'].removeprefix('./') if r.get('filename') else ''
    if not f or r['language'] in ('SUM', 'Markdown', 'JSON', 'Text', 'SVG'): continue
    purpose = next((p for p, rx in PURPOSES if re.search(rx, f)), '')
    if purpose: rows.append((area(f), purpose, int(r['code']), f))
rows.sort(key=lambda r: (r[1], r[0], -r[2], r[3]))
with open(out, 'w', newline='') as o:
    w = csv.writer(o, lineterminator='\n'); w.writerow(['where', 'purpose', 'lines', 'file']); w.writerows(rows)

sums, n = collections.Counter(), collections.Counter()
for a, p, c, _ in rows:
    for k in ((p, a), (p, 'all')): sums[k] += c; n[k] += 1
areas = ['app', 'packages', 'server', 'native', 'end-to-end', 'tools', 'all']
print(f"{'':34}" + ''.join(f'{a:>11}' for a in areas) + '   files')
for p in dict.fromkeys(p for p, _ in sorted(sums)):
    print(f'{p:34}' + ''.join(f'{sums[(p, a)]:>11,}' for a in areas) + f"{n[(p, 'all')]:>8}")
