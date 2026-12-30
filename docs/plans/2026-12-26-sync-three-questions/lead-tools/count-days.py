# usage: python3 -I count-days.py <out.jsonl of bench-days.mjs>... : wrong days without and with pure order differences
import json,sys
for f in sys.argv[1:]:
    rows=[json.loads(l) for l in open(f)]
    for r in rows:
        if 'wrong' not in r: print('    did not finish:', r['profile'], r['seed'], str(r.get('error'))[:300])
    rows=[r for r in rows if 'wrong' in r]
    def kinds(w,skip=('order',)):
        s=set()
        for dev,l in w.items():
            for kind,text in l:
                if not kind.startswith(skip): s.add((kind,text))
        return s
    out=[]; split=[]
    for r in rows:
        k=kinds(r['wrong'])
        if k: out.append((r['profile'],r['seed'],sorted(k)))
        if r['split']: split.append((r['profile'],r['seed'],str(r['split'])[:200]))
    by={}
    for p,s,k in out: by.setdefault(tuple(sorted({x[0] for x in k})),[]).append(f'{p} {s}')
    print(f"{f}: {len(rows)} days, wrong without orders {len(out)}, devices differ {len(split)}")
    for k,v in by.items(): print('   ',k,len(v),v[:12])
    for s in split: print('    differ',s)
