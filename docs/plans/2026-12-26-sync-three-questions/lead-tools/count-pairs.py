#!/usr/bin/env python3
"""Counts the pairs of changes again, from the raw results.

  count-pairs.py <new results> [<pairs.csv of 30 December>]

<new results> is a pairs.csv, or what pairs-tools/run.ts wrote with --out. The old file is
field-sync-every-change-raw/pairs.csv on claude/field-sync-every-change. A pair is wrong if
one of its two orders is wrong.
"""
import collections
import csv
import json
import sys

# The report counts these as notes, not as faults.
NOTES = {
    'order',
    'later change gone',
    'gone with what it was in',
    'time on another task',
    'work session',
}


def read(path):
    """{sync: {pair: wrong?}}"""
    found = {'today': collections.defaultdict(bool), 'field': collections.defaultdict(bool)}
    with open(path) as f:
        if path.endswith('.csv'):
            for r in csv.DictReader(f):
                pair = (r['first change'], r['second change'])
                found[r['sync']][pair] |= r['result'] == 'wrong'
            return found
        runs = json.load(f)
    for r in runs if isinstance(runs, list) else runs['results']:
        sync = 'field' if r['e'].startswith('new') else 'today'
        found[sync][tuple(r['pair'])] |= bool(
            [x for x in r['findings'] if x[0] not in NOTES]
            or r['split']
            or not r['isValid']
            or [x for x in r['problems'] if not x.startswith('jump')]
        )
    return found


def wrong(result):
    return {pair for pair, is_wrong in result.items() if is_wrong}


def names(pairs):
    return ' '.join(sorted('+'.join(p) for p in pairs)) or 'none'


new = read(sys.argv[1])
old = read(sys.argv[2]) if len(sys.argv) > 2 else None
for sync, result in new.items():
    if not result:
        continue
    print(f'{sync}: {len(wrong(result))} of {len(result)} pairs wrong')
    if old:
        before = {p for p in wrong(old[sync]) if p in result}
        print(f'  on 30 December {len(before)} of the same pairs')
        print(f'  right then, wrong now: {names(wrong(result) - before)}')
        print(f'  not played on 30 December: {len(set(result) - set(old[sync]))}')
today = new['today'] or (old or new)['today']
only = {p for p in wrong(new['field']) if p in today and not today[p]}
print(f'only field sync wrong: {len(only)}: {names(only)}')
