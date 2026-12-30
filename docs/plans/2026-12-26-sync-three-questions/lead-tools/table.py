# usage: python3 -I table.py <out.jsonl of replaced.mjs or replacer.mjs>... : one line per scene, at the end on A, B and a fresh C
import json,sys
for f in sys.argv[1:]:
    print('\n'+f.split('/')[-1])
    for l in open(f):
        r=json.loads(l)
        if r.get('error'): print(f"  {r['name']}: ERROR {r['error'][:200]}"); continue
        e=r['end']; same=len({json.dumps(g,sort_keys=True) for g in e.values()})==1
        c=e['C']; s=c.get('sample') or []
        nameless=sum(1 for t in s if t and 'title' not in t)
        first=r.get('first') or {}
        print(f"  {r['name']}: kept {c['kept']}+{c['archived']} archived, discarded back {c['discarded']}+{c['discardedArchived']}{' EMPTY' if nameless else ''}, unsent before/after {c['unsentBefore']}/{c['unsentAfter']}, unsent title {'kept' if c['title']['after']=='by B, unsent after' else 'LOST'}, typed: {first.get('typed')} -> new '{c['typedNew']}', title '{c['title']['typed'] if c['title']['typed'].startswith('typed') else '-'}', minutes {c['minutes']}, all three equal: {same}, typed {r.get('first',{}).get('typed')} all in all {c.get('typedCount')}, nameless {c.get('nameless')}, safety copy on B: {[x['has'] for x in r.get('copies',[]) if x['has']] or 'none'}, check {[len(v) for v in r['check'].values()]}")
