// What did sync throw away on this device? Paste all of this into the console of the app.
// It only reads the app's own database, sends nothing, keeps nothing: own-device-check.md
// prettier-ignore
(async () => {
  const MIN = 60_000;
  const into = (map, key, x) => (map.has(key) ? map.get(key).push(x) : map.set(key, [x]));
  const pairs = (text) => Object.fromEntries(text.split(', ').map((x) => x.split(': ')));
  let lastBreak = performance.now();
  const breathe = async () => {
    if (performance.now() - lastBreak < 25) return;
    lastBreak = await new Promise((r) => setTimeout(() => r(performance.now())));
  };

  // ---- 1. Read in small pieces, so that the app can write in between.
  const answer = (q) => new Promise((ok, no) => {
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error); // "AbortError": there is no data of the app here
  });
  const opening = indexedDB.open('SUP_OPS'); // without a version: it is opened as it is
  opening.onupgradeneeded = () => opening.transaction.abort(); // there is none, and none gets made
  const db = Object.assign(await answer(opening), { onversionchange: () => db.close() });
  const ask = async (store, fn) => answer(fn(db.transaction(store, 'readonly').objectStore(store)));
  const get = (store, key = 'current') => ask(store, (s) => s.get(key)).catch(() => undefined); // not in every version
  let [rows, state, archives, rebuilt] = [[]];
  try {
    for (let last = 0, part; !part || part.length; ) {
      part = await ask('ops', (s) => s.getAll(IDBKeyRange.lowerBound(last, true), 400));
      if (part.length) last = part.at(-1).seq;
      rows.push(...part);
    }
    state = (await get('state_cache'))?.state ?? {};
    archives = [await get('archive_young'), await get('archive_old')].map((a) => a?.data?.task?.entities ?? {});
    rebuilt = await get('meta', 'raw_rebuild_recovery');
  } finally { db.close(); }

  // ---- 2. What each change writes: cells like "TASK:id" + "title".
  const SKIP = new RegExp('^(id|created|(last)?[mM]odified|updated|doneOn|timeSpent|issue(Last|Was)Updated|' +
    'lastTaskCreation(Day)?|_hideSubTasksMode|isExpanded|lastCountIncrement|isOn|today|reminderId|theme|icon)$');
  const ORDER = /^(taskIds|subTaskIds|backlogTaskIds|noteIds|ids|order|sortOrder)$/;
  const LISTS = /^(folder|link|column|listed|backlog) /;
  const SLICES = Object.fromEntries('task project tag note simpleCounter taskRepeatCfg section metric'
    .split(' ').map((x) => [x, x.replace(/([A-Z])/g, '_$1').toUpperCase()])); // simpleCounter: 'SIMPLE_COUNTER'
  const names = new Map();
  const learn = (x) => { if (x?.id && (x.title || x.name || x.content)) names.set(x.id, `${x.title || x.name || x.content}`); };
  for (const all of [...archives, state.boards?.boardCfgs, ...Object.keys(SLICES).map((s) => state[s]?.entities)])
    Object.values(all ?? {}).forEach(learn);

  /** The cells of a thing. `only`: what isn't in `keep` is gone. */
  const cellsOf = (e, fields) => {
    const out = [];
    const list = (prefix, found, key = e) => out.push(
      { e: key, only: prefix, keep: new Set(found.map(([id]) => prefix + id)) },
      ...found.map(([id, v]) => ({ e: key, f: prefix + id, v, isMany: found.length > 1 })));
    const walk = (nodes, folder, folders = [], places = []) => {
      for (const n of nodes) {
        if (folder) places.push([n.id, folder]);
        if (n.k !== 'f') continue;
        folders.push([n.id, n.name]);
        learn(n);
        walk(n.children ?? [], n.id, folders, places);
      }
      return [folders, places];
    };
    for (const [f, v] of Object.entries(fields ?? {})) {
      const items = Array.isArray(v) ? v : [];
      if (f === 'timeSpentOnDay') list('time ', Object.entries(v ?? {}));
      else if (f === 'countOnDay') list('count ', Object.entries(v ?? {}));
      else if (f === 'attachments') list('link ', items.map((a) => [a.id, a.title || a.path || 'link']));
      else if (f === 'panels') list('column ', items.map((p) => [p.id, p.title || 'column']));
      else if (/^(tree|projectTree|tagTree)$/.test(f)) {
        const both = walk(items);
        ['folder ', 'place '].forEach((kind, n) => list(kind, both[n], f === 'tagTree' ? 'MENU_TREE:tagTree' : e));
      } else if (ORDER.test(f)) {
        out.push({ e, f, isOrder: true });
        if (f === 'backlogTaskIds') list('backlog ', items.map((id) => [id, id]));
        if (f === 'taskIds' && fields.backlogTaskIds)
          list('listed ', [...items, ...fields.backlogTaskIds].map((id) => [id, id]));
      } else if (f === 'tagIds') out.push({ e, f, v: items.filter((t) => t !== 'TODAY').sort() });
      else if (!SKIP.test(f)) out.push({ e, f, v });
    }
    return out;
  };
  const cellsOfAll = (all) => {
    const out = [];
    const add = (e, x) => { try { out.push(...cellsOf(e, x)); } catch { notRead++; } };
    const addAll = (type, things) => Object.values(things ?? {}).filter((x) => x?.id).forEach((x) =>
      add(`${type}:${x.id}`, x, learn(x), out.push({ e: `${type}:${x.id}`, f: 'exists', v: 'there' })));
    for (const [slice, type] of Object.entries(SLICES)) addAll(type, all[slice]?.entities);
    addAll('BOARD', all.boards?.boardCfgs);
    add('MENU_TREE:projectTree', all.menuTree);
    for (const [name, x] of Object.entries(all.globalConfig ?? {})) if (name !== 'sync') add(`GLOBAL_CONFIG:${name}`, x);
    return out.map((w) => ({ ...w, isBase: true }));
  };
  /** Work start, end and breaks of a project or tag on a day. */
  const hours = (e, x) => ['workStart s', 'workEnd e', 'breaks b', 'breakTime bt'].map((k) => k.split(' '))
    .filter(([, k]) => x[k] !== undefined).map(([f, k]) => ({ e, f, v: x[k] }));
  const writesOf = (op) => {
    const p = op.p?.actionPayload ?? op.p ?? {};
    if (op.isAll) return cellsOfAll(p.appDataComplete ?? p);
    const ids = op.ds?.length ? op.ds : [op.d];
    if (op.e === 'ALL') return []; // upkeep of the archive
    if (!ids[0]) throw op;
    const e = `${op.e}:${ids[0]}`;
    const is = (codes) => codes.split(' ').includes(op.a); // the app's codes, action-type-codes.ts
    const task = (id) => `TASK:${id}`;
    if (op.e === 'TIME_TRACKING' && !op.isRow) return hours(e, p.data ?? p.updates ?? {});
    // Its rows bring the hours of all days. Only what they change on other days counts there.
    if (op.e === 'TIME_TRACKING') return [{ e, isWhole: true }, ...['project', 'tag'].flatMap((type) =>
      Object.entries(p[type] ?? {}).flatMap(([id, all]) => Object.entries(all).flatMap(([on, x]) =>
        hours(`TIME_TRACKING:${type.toUpperCase()}:${id}:${on}`, x))))]
      .filter((w) => w.e === e || !same(valueOf(cells.get(w.e)?.get(w.f) ?? [{ v: w.v }]), w.v));
    const cleared = Object.fromEntries((op.p?.clearedFields ?? []).map((f) => [f]));
    if (op.isRow) {
      const out = cellsOf(e, { ...cleared, ...p });
      return op.p?.lwwUpdateMode === 'patch' ? out : [...out, { e, isWhole: true }];
    }
    const own = Object.values(p).find((x) => x?.id === op.d);
    if (!own?.changes) learn(own);
    const one = (f, v, more) => ({ e, f, v, ...more });
    const touch = (key) => ({ e: key, f: 'touched', v: op.d });
    if (is('HX')) return p.tasks.flatMap((t) => [t, ...(t.subTasks ?? [])])
      .map((t) => ({ e: task(t.id), f: 'exists', v: 'archived', ...learn(t) }));
    if (op.e === 'MENU_TREE' && (op.o === 'DEL' || p.name))
      return [{ e: 'MENU_TREE:projectTree', f: `folder ${p.folderId ?? op.d}`, v: p.name }];
    if (op.o === 'DEL') {
      const under = p.allTaskIds ?? p.task?.subTasks ?? p.task?.subTaskIds ?? [];
      return [...ids.map((id) => `${op.e}:${id}`), ...under.map((x) => task(x.id ?? x))]
        .map((key) => ({ e: key, f: 'exists', v: 'deleted' }));
    }
    if (op.o === 'CRT' || is('HR HRD')) {
      const out = cellsOf(e, own).map((w) => ({ ...w, isBase: true }));
      const main = p.parentId ?? own?.parentId;
      const over = main ? task(main) : `PROJECT:${own?.projectId}`;
      if (op.e === 'TASK') out.push(touch(over), ...(main ? [] : [{ e: over, f: `listed ${op.d}`, v: op.d }]));
      return [...out, one('exists', 'there')];
    }
    const day = p.date ?? p.day ?? p.newDay ?? p.today;
    const each = (f, v, more) => (p.taskIds ?? [op.d]).map((id) => ({ e: task(id), f, v, ...more }));
    if (typeof p.duration === 'number' && p.date)
      return [{ e, f: `${op.e === 'TASK' ? 'time' : 'count'} ${day}`, add: is('TR') ? -p.duration : p.duration }];
    if (is('TRD')) return each(`time ${day}`, 0, { isUnknown: true }); // rounded
    if (typeof p.newVal === 'number') return [one(`count ${day}`, p.newVal)];
    if (p.sectionCfg) return p.sectionKey === 'sync' ? [] : cellsOf(e, p.sectionCfg);
    const link = p.taskAttachment?.changes ?? p.taskAttachment;
    if (is('XA XU XD')) return [one(`link ${p.taskAttachment?.id ?? p.id}`, link && (link.title || link.path || 'link'))];
    if (is('HPT HDT LU LT LP HRT')) return each('dueDay', is('HRT') ? undefined : day, { isAuto: is('HPT HDT') });
    if (is('HDL HXD')) return ['deadlineDay', 'deadlineWithTime'].filter((f) => p[f] || is('HXD')).map((f) => one(f, p[f]));
    if (is('HS HSR HSX HRX')) return ['dueWithTime', 'remindAt'].slice(is('HRX')).map((f) => one(f, p[f]));
    if (is('PAB PRB PAR PBR')) return [{ e: `PROJECT:${p.projectId ?? p.workContextId}`,
      f: `backlog ${p.taskId}`, v: is('PAB PRB') ? p.taskId : undefined }];
    const parent = p.targetParentId ?? p.targetTaskId;
    if (is('HCS TMS HC')) return [one('parentId', parent), ...(parent ? [touch(task(parent))] : [])];
    if (op.e === 'MENU_TREE' && p.tree) return cellsOf(e, p);
    if (op.o === 'MOV') return [one('taskIds', undefined, { isOrder: true })];
    const lists = Object.values(p).filter(Array.isArray).flat();
    const parts = [own, ...lists].filter((x) => x?.id && ids.includes(x.id));
    if (p.updates ?? p.taskChanges) parts.push({ id: op.d, changes: p.updates ?? p.taskChanges });
    const out = parts.flatMap((x) =>
      cellsOf(`${op.e}:${x.id}`, { ...cleared, ...(x.changes ?? (op.e === 'TASK' ? {} : x)) }));
    if (p.targetProjectId) out.push(one('projectId', p.targetProjectId), touch(`PROJECT:${p.targetProjectId}`));
    return out.length || parts.length ? out : [one('other', undefined, { isUnknown: true })];
  };

  // ---- 3. Go through all changes once and note for each cell who wrote what.
  const saw = (a, b) => (a.v?.[b.c] ?? 0) >= (b.v?.[b.c] ?? Infinity);
  const isEmpty = (v) => !v || v.length === 0;
  const same = (a, b) => (isEmpty(a) && isEmpty(b)) || JSON.stringify(a) === JSON.stringify(b);
  const valueOf = (all) => all.reduce((v, w) => (w.isUnknown ? v : w.add === undefined ? w.v : (v ?? 0) + w.add), undefined);
  // "TASK:id" -> Map(field -> writes), "TASK:id" -> changes, device -> changes, day -> devices, rejected
  const [cells, opsOf, byDevice, days, wasRejected] = [new Map(), new Map(), new Map(), new Map(), new Set()];
  const dayOf = (t) => new Date(t).toLocaleDateString('sv');
  let [replaced, notRead, notJudged, first] = [0, 0, 0, Infinity];
  for (const [i, row] of rows.entries()) try {
    if (i % 50 === 0) await breathe();
    const op = { ...row.op, isMine: row.source === 'local', isRejected: !!row.rejectedAt, isAll: /IMPORT|REPAIR/.test(row.op.o) };
    replaced += op.isAll && op.o !== 'REPAIR';
    if (!op.a || (!op.isAll && !(op.t > 1.5e12 && op.v?.[op.c] > 0 && op.p?.constructor === Object))) throw op; // old form or broken
    first = Math.min(first, op.isAll ? Infinity : op.t);
    // Not by a person but by sync, as it settled a clash: a row, or what it had given up once more.
    const twin = [op.a, op.e, op.d, op.t, op.c].join();
    op.isRow = / LWW Update$/.test(op.a);
    op.isPerson = !op.isAll && !op.isRow && !wasRejected.has(twin);
    if (op.isRejected) wasRejected.add(twin);
    const writes = writesOf(op);
    if (op.isPerson) into(byDevice, op.c, op);
    if (!op.isAll) for (const e of new Set(writes.map((w) => w.e))) into(opsOf, e, op);
    if (!op.isAll && writes.some((w) => w.f && !w.isAuto && !w.isOrder))
      days.set(dayOf(op.t), (days.get(dayOf(op.t)) ?? new Set()).add(op.c));
    const put = (w) => into(cells.get(w.e) ?? cells.set(w.e, new Map()).get(w.e), w.f, { ...w, op, i });
    const written = new Set(writes.map((w) => w.e + w.f));
    for (const w of writes) {
      if (w.f) put(w);
      // What isn't named any more is gone. A whole row also brings a deleted thing back.
      for (const [f, all] of (!w.f && cells.get(w.e)) || []) {
        const isGone = w.only
          ? f.startsWith(w.only) && !w.keep.has(f)
          : !/^(touched|other|exists)$| /.test(f) && !written.has(w.e + f);
        if (isGone && !isEmpty(valueOf(all))) put({ e: w.e, f });
        else if (w.isWhole && f === 'exists') put({ e: w.e, f, v: 'there' });
      }
    }
  } catch { notRead++; }

  // ---- 4. Judge one write of a person that crossed another one.
  const before = (w, all) => all.filter((x) => x.i < w.i && saw(w.op, x.op));
  /** Did the person mean this cell, or did it only come along with others? */
  const isMeant = (w, all) => (w.isMeant ??= findMeant(w, all, before(w, all)));
  const findMeant = (w, all, old) => {
    if (w.isBase || !w.op.isPerson) return false;
    if (w.add !== undefined || w.isOrder || /^(exists|touched|other)$/.test(w.f)) return true;
    return old.length ? !same(valueOf(old), w.v) : !w.f.startsWith('place ') && !(w.isMany && w.f.startsWith('time '));
  };
  /** Had the other device seen `x` when its person made what `row` brings? */
  const hadSeen = (row, x) => {
    if (row.t < x.t - MIN) return false;
    const theirs = byDevice.get(row.c) ?? [];
    if (row.c === x.c || saw(theirs.findLast((o) => o.t <= row.t) ?? {}, x)) return true;
    return theirs.some((o) => o.t >= row.t && !saw(o, x)) ? false : undefined;
  };
  const [KEPT, LATER, UNKNOWN] = ['both kept', 'changed again later', 'unknown'].map((is) => ({ is }));
  const judge = (w, all) => {
    const { op, e, f } = w;
    if (w.isOrder) return { is: 'order of a list' };
    if (w.isAuto) return { is: 'planned by the app' };
    if (all.some((x) => x.isUnknown)) return UNKNOWN;
    const ends = cells.get(e).get('exists') ?? [];
    // Sync may have sent a deletion once more. The person's own one says what they knew.
    const end = ends.findLast((x) => x.op.isPerson && x.v === ends.at(-1).v) ?? ends.at(-1);
    if (f !== 'exists' && end && end.v !== 'there') {
      if (saw(end.op, op) || saw(op, end.op)) return LATER;
      const kept = cellsOf(e, archives.map((a) => a[e.slice(5)]).find(Boolean)).find((x) => x.f === f)?.v;
      return end.v === 'archived' && f !== 'touched' && same(kept, w.v ?? w.add) ? KEPT : { is: 'lost', end };
    }
    if (f === 'touched') return KEPT;
    const last = all.at(-1).op;
    const now = valueOf(all) ?? (/^(time|count) /.test(f) ? 0 : undefined);
    const meant = all.filter((x) => isMeant(x, all));
    const typed = meant.filter((x) => x.add === undefined);
    if (typed.some((x) => x.op !== op && saw(x.op, op) && x.op.t > op.t - MIN)) return LATER;
    // Given up here, and nothing that went to the others or came from them says the same.
    const isOnlyHere = () => op.isMine && op.isRejected && !f.startsWith('listed ') &&
      !all.some((x) => (x.op.isMine ? x.i > w.i && !x.op.isRejected : !w.add) && (w.add || same(x.v, w.v)));
    // Time: what was typed last, and all that was tracked after it or without knowing it.
    const adds = meant.filter((x) => x.add !== undefined);
    const base = typed.toSorted((a, b) => a.op.t - b.op.t).at(-1);
    if (adds.length && (w.add !== undefined || w === base)) {
      const start = all.find((x) => x.isBase)?.v;
      if (!base && start === undefined && f.split(' ')[1] < dayOf(first)) return UNKNOWN;
      const counted = adds.filter((x) => !base || !saw(base.op, x.op));
      const sum = counted.reduce((n, x) => n + x.add, base?.v ?? start ?? 0);
      if (now !== sum) return last.isRow && hadSeen(last, op) ? LATER : { is: 'lost', now, minus: sum - now };
      return isOnlyHere() ? { is: 'lost', isOnlyHere: true } : KEPT;
    }
    // Two devices that both tracked: from the first start to the last end is right.
    if (now && ((f === 'workStart' && now <= w.v) || (f === 'workEnd' && now >= w.v))) return KEPT;
    const rivals = typed.filter((x) => x.op.c !== op.c && !saw(x.op, op) && !saw(op, x.op));
    if (same(now, w.v) && isOnlyHere()) return { is: 'lost', isOnlyHere: true };
    const old = before(w, all);
    const isSame = rivals.some((x) => same(x.v, w.v));
    // One more on each device, but it went up by one only.
    const isTap = f.startsWith('count ') && w.v - (valueOf(old) ?? 0) === 1 && same(rivals.at(-1)?.v, w.v);
    if (same(now, w.v) && isTap) return { is: 'lost', now, minus: 1 };
    if (same(now, w.v)) return isSame ? { is: 'same value' } : KEPT;
    // The app adds up glasses of water that were counted on two devices.
    if (f.startsWith('count ') && rivals.length && now >= w.v + rivals.at(-1).v) return KEPT;
    // Without an older one, nobody knows whether the person made this folder or only had it.
    if (LISTS.test(f) && !old.length && (now || last.isPerson)) return KEPT;
    const isBack = f === 'exists' || (op.e === 'TIME_TRACKING' && isEmpty(now)) || (old.length && same(valueOf(old), now));
    if (!isBack && last.isRow && !last.isMine && !rivals.some((x) => same(x.v, now))) {
      const seen = hadSeen(last, op);
      if (seen !== false) return seen ? LATER : UNKNOWN; // undefined: this device can't know
    }
    return { is: 'lost', now };
  };

  // ---- 5. Put what crossed into clashes: one for each thing and crossing.
  const KINDS = ['same value', 'order of a list', 'planned by the app', 'both kept', 'changed again later'];
  const [found, leftOut, shown, count] = [[], {}, {}, (all, kind) => (all[kind] = (all[kind] ?? 0) + 1)];
  for (const [e, ops] of opsOf) try {
    await breathe();
    if (ops.every((o) => o.c === ops[0].c && o.isPerson && !o.isRejected)) continue;
    const [fields, root, latest, clashes] = [[...(cells.get(e) ?? [])], new Map(), new Map(), new Map()];
    const find = (o) => { while (root.has(o)) o = root.get(o); return o; };
    const crossed = new Set(ops.filter((o) => o.isRejected || o.isRow));
    const join = (a, b) => find(crossed.add(a).add(b) && a) !== find(b) && root.set(find(a), find(b));
    for (const o of ops.filter((x) => x.isPerson)) {
      for (const [c, theirs] of latest)
        for (let k = theirs.length - 1; c !== o.c && k >= 0 && !saw(o, theirs[k]); k--)
          if (!saw(theirs[k], o)) join(o, theirs[k]);
      into(latest, o.c, o);
    }
    ops.forEach((o, n) => !o.isPerson && n && join(o, ops[n - 1]));
    // What sync wrote also belongs to the last change of a person that it wrote over.
    for (const [, all] of fields)
      for (const [n, w] of all.entries()) {
        const last = w.op.isRow && all.slice(0, n).findLast((x) => isMeant(x, all));
        if (last && !w.isOrder && !same(last.v, w.v)) join(w.op, last.op);
      }
    for (const o of crossed) into(clashes, find(o), o);
    for (const all of clashes.values()) {
      const [members, kinds, lost, rest, people] = [new Set(all), new Set(), [], [], all.filter((o) => o.isPerson)];
      for (const [f, writes] of fields) {
        await breathe();
        const own = writes.filter((w) => members.has(w.op) && isMeant(w, writes));
        const verdicts = own.map((w) => ({ w, ...judge(w, writes) }));
        verdicts.forEach((x) => kinds.add(x.is) && rest.push({ f, w: x.w }));
        const bad = verdicts.filter((x) => /^(lost|unknown)$/.test(x.is));
        const others = writes.filter((w) => members.has(w.op) && w.op.isRow && !w.op.isMine);
        if (bad.length) lost.push({ f, bad, said: [...own, ...others] });
      }
      const isCopy = e.startsWith('TASK:rpt_') && people.every((o) => o.o === 'CRT');
      if (lost.length) found.push({ e, people, lost, rest });
      else if (!people.length) count(leftOut, 'settled elsewhere, nothing of here');
      else count(leftOut, isCopy ? 'same copy of a repeating task' : (KINDS.find((k) => kinds.has(k)) ?? 'both kept'));
    }
  } catch { notJudged++; }

  // ---- 6. Say it in words.
  const LABELS = pairs('title: Name, content: Text, timeEstimate: Estimate, isDone: Done, dueDay: Planned for, ' +
    'dueWithTime: Appointment, remindAt: Reminder, projectId: Project, parentId: Is under, tagIds: Tags, ' +
    'exists: Deleted or new, touched: Put into it, listed: In the list, other: Something, notes: Notes, time: Time, ' +
    'count: Count, link: Link, folder: Folder, column: Column, backlog: Backlog, deadlineDay: Deadline, deadlineWithTime: Deadline, ' +
    'workStart: Work start, workEnd: Work end, breaks: Breaks, breakTime: Break time');
  const labelOf = (f) => {
    const on = /^(time|count) /.test(f) && new Date(`${f.split(' ')[1]}T12:00`);
    const day = on ? ` on ${on.toLocaleDateString([], { day: 'numeric', month: 'short' })}` : '';
    return (LABELS[f.split(' ')[0]] ?? f.replace(/([A-Z])/g, ' $1').toLowerCase()) + day;
  };
  const clock = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const nameOf = (id) => `"${(names.get(id) ?? 'name unknown').slice(0, 80)}"`;
  const show = (f, v) => {
    if (/^(time|breakTime)/.test(f)) return `${Math.round((v ?? 0) / MIN)} min`;
    if (isEmpty(v)) return { isDone: 'no', count: '0' }[f.split(' ')[0]] ?? 'none';
    if (v === true) return 'yes';
    if (v > 1e12) return clock(v);
    if (/^(projectId|parentId|touched|listed|backlog|place)/.test(f)) return nameOf(v);
    if (f === 'tagIds') return v.map(nameOf).join(', ');
    return (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 200);
  };
  const TYPES = pairs('SIMPLE_COUNTER: habit, TASK_REPEAT_CFG: repeating task, MENU_TREE: menu, GLOBAL_CONFIG: settings, TIME_TRACKING: hours for, METRIC: evaluation of');
  const rowOf = ({ e, people, lost, rest }) => {
    const [mine, theirs, kept, gone] = [new Set(), new Set(), new Set(), new Set()];
    let isSure = false;
    const tell = (o, text) => (o.isMine ? mine : theirs).add(`${clock(o.t)}  ${text}`);
    const textOf = (f, w) => (f === 'exists' ? w.v : `${labelOf(f)}: ${w.add ? '+' : ''}${show(f, w.add ?? w.v)}`);
    for (const { f, bad, said } of lost) {
      const [label, text] = [labelOf(f), (w) => textOf(f, w), said.map((w) => tell(w.op, textOf(f, w)))];
      for (const { w, is, end, now, minus, isOnlyHere } of bad) {
        if (is === 'unknown' && gone.add(`${label}: can't tell here, look on the other device`)) continue;
        isSure = true;
        if (end) tell(end.op, end.v);
        if (isOnlyHere) kept.add(`Only on this device: ${text(w)}`);
        else kept.add(end || f === 'exists' ? `It is ${end?.v ?? now}` : `${label}: ${show(f, now)}`);
        if (isOnlyHere) gone.add(`Missing on the others: ${text(w)}`);
        else if (minus < 0) gone.add(`${label}: nothing, it has ${show(f, -minus)} too many`);
        else gone.add(minus ? `${label}: ${show(f, minus)}` : text(w));
      }
    }
    // A side that didn't touch what was lost: say what it changed instead.
    const silent = [mine, theirs].map((x) => !x.size);
    for (const { f, w } of rest) if (silent[w.op.isMine ? 0 : 1] && !w.isOrder) tell(w.op, textOf(f, w));
    const [, type, id] = /^(\w+):(.*)$/s.exec(e);
    const name = { MENU_TREE: 'folders', GLOBAL_CONFIG: id, METRIC: id, TIME_TRACKING: nameOf(id.split(':')[1]) }[type] ?? nameOf(id);
    const at = Math.max(...people.map((o) => o.t));
    const kind = isSure ? (LABELS[lost[0].f.split(' ')[0]] ?? 'Other field') : "can't tell";
    return { at, isSure, kind, rank: isSure + (isSure && type !== 'TIME_TRACKING'), cols: [clock(at), `${(TYPES[type] ?? type).toLowerCase()} ${name}`, mine, theirs, kept, gone] };
  };
  const table = found.flatMap((x) => { try { return [rowOf(x)]; } catch { notJudged++; return []; } })
    .sort((a, b) => b.rank - a.rank || b.at - a.at);

  // ---- 7. The table on the screen, and one line for the chat without anybody's words.
  const sum = (all) => Object.values(all).reduce((a, b) => a + b, 0);
  const list = (all) => Object.entries(all).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
  const line = [
    `own-device-check: ${rows.length && Math.ceil((Date.now() - new Date(first).setHours(0, 0, 0, 0)) / 864e5)} days covered`,
    `${[...days.values()].filter((d) => d.size > 1).length} days with changes from two devices`,
    `${table.length + sum(leftOut)} clashes`,
    `left out ${sum(leftOut)} (${list(leftOut)})`,
    `rows ${table.length} (${table.forEach((x) => count(shown, x.kind)) ?? list(shown)})`,
    `uploads of all data ${replaced}`,
    `this device took the server's data instead of its own: ${rebuilt ? dayOf(rebuilt.completedAt) : 'no'}`,
    `changes not read ${notRead}`,
    `things not judged ${notJudged}`,
  ].join('; ');
  const el = (parent, tag, textContent, style = '') => {
    const x = parent.appendChild(Object.assign(document.createElement(tag), { textContent }));
    return Object.assign(x.style, { cssText: style }) && x;
  };
  const box = el(document.body, 'div', '', 'position:fixed;inset:12px;z-index:2147483647;overflow:auto;padding:16px;' +
    'background:#fff;color:#111;font:14px/1.4 sans-serif;box-shadow:0 0 0 99px #0008;user-select:text');
  el(Object.assign(box, { id: 'own-device-check' }), 'button', 'Close', 'float:right;padding:8px 16px;background:#ddd;color:#111').onclick = () => box.remove();
  for (const [tag, text] of [['h2', 'What sync threw away on this device'], ['p', line]]) el(box, tag, text);
  const grid = el(box, 'table', table.length ? '' : 'No rows: this device knows of nothing that was thrown away.', 'border-collapse:collapse;width:100%');
  const add = (cols, tag, color, tr = el(grid, 'tr', '')) => cols.forEach((x, n) =>
    el(tr, tag, typeof x === 'string' ? x : [...x].join('\n') || 'not known here', 'border:1px solid #bbb;padding:6px;vertical-align:top;' +
      `text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;background:${n === 5 ? color : '#fff'}`));
  if (table.length) add(['When', 'What', 'This device', 'The other one', 'Kept', 'Thrown away'], 'th', '#fff');
  for (const { cols, isSure } of table) add(cols, 'td', isSure ? '#fdd' : '#eee');
  console.log(line);
})();
