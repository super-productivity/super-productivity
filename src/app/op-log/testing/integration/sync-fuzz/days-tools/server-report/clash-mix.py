"""Round 6 of real-clashes.md: scenes, and ordinary days mixed so that their signs are like the server's.

usage: python3 clash-mix.py clash-round6.csv
"""
import collections
import csv
import random
import sys

ACTS = {'done': 20, 'track': 15, 'note': 11, 'plan': 7}
PARTS = {'light': 0.74, 'work': 0.20, 'heavy': 0.06}
SIGNS = ['any', 'task', 'copy', 'only']
VERSIONS = ['today', 'simpler', 'field']
REAL = {'any': 32.2, 'task': 7.0, 'copy': 11.5, 'only': 14.7}

rows = list(csv.DictReader(open(sys.argv[1])))
groups = collections.defaultdict(list)
for r in rows:
    r = {k: v if k == 'name' else int(v) for k, v in r.items()}
    r['any'] = int(r['task'] or r['copy'] or r['missing'])
    r['only'] = int(r['missing'] and not r['task'] and not r['copy'])
    groups[r['name']].append(r)


def share(names, key, draw=None):
    """Weighted share of the rows with `key`, over several groups."""
    total = sum(names.values())
    out = 0
    for name, weight in names.items():
        list_ = groups[name]
        if draw:
            list_ = [draw.choice(list_) for _ in list_]
        out += weight / total * sum(r[key] for r in list_) / len(list_)
    return out


print('Scenes, % that lose something:'.ljust(34), ''.join(v.rjust(10) for v in VERSIONS), '  signs: copy, only missing')
for s in dict.fromkeys(n.split('-')[1] for n in groups if n.startswith('scene-')):
    names = {f'scene-{s}-{a}': w for a, w in ACTS.items()}
    print(('  ' + s).ljust(34), ''.join(f'{100 * share(names, v):10.1f}' for v in VERSIONS),
          f"  {100 * share(names, 'copy'):.0f} {100 * share(names, 'only'):.0f}")

DAYS = {k: {f'real-{k}-{p}': w for p, w in PARTS.items()} for k in ['plain', 'none', 'night', 'nonight', 'wake']}
DAYS['travel'] = {'travel': 1}
S = {k: {x: share(n, x) for x in SIGNS + VERSIONS} for k, n in DAYS.items()}


def mix(cause, with_travel):
    """Shares of the kinds of days, from the signs only. Half of the rest has no repeating tasks."""
    travel = extra = night = 0.0
    for _ in range(200):
        rest = 1 - travel - extra - night
        part = {'plain': rest / 2, 'none': rest / 2, cause: extra, 'nonight': night, 'travel': travel}
        have = {x: 100 * sum(part[k] * S[k][x] for k in part) for x in SIGNS}
        extra = max(0, extra + (REAL['copy'] - have['copy']) / 200)
        night = max(0, night + (REAL['only'] - have['only']) / 200)
        if with_travel:
            travel = max(0, travel + (REAL['task'] - have['task']) / 200)
    return part, have


print('\nMixes'.ljust(35), ''.join(x.rjust(7) for x in SIGNS), '   wrong of 1,000 (95% range):', ', '.join(VERSIONS))
print('  the server'.ljust(34), ''.join(f'{REAL[x]:7.1f}' for x in SIGNS))
for label, cause, with_travel in [('midnight only', 'night', False), ('waking up only', 'wake', False),
                                  ('midnight and travel days', 'night', True), ('waking up and travel days', 'wake', True)]:
    part, have = mix(cause, with_travel)
    cells = []
    for v in VERSIONS:
        draw = random.Random(5)
        many = []
        for _ in range(1000):
            total = 0
            for k, p in part.items():
                for name, w in DAYS[k].items():
                    n = len(groups[name])
                    bad = sum(r[v] for r in groups[name])
                    # Zero wrong days don't mean that there are none: draw the rate from what fits.
                    total += p * w * draw.betavariate(bad + 0.05, n - bad + 0.05 * 50)
            many.append(1000 * total)
        many.sort()
        cells.append(f'{1000 * sum(part[k] * S[k][v] for k in part):.1f} ({many[25]:.1f}-{many[975]:.1f})')
    print(('  ' + label).ljust(34), ''.join(f'{have[x]:7.1f}' for x in SIGNS), '  ', '  '.join(cells))
    print('     ', ', '.join(f'{k} {100 * p:.1f}%' for k, p in part.items() if p > 0))
