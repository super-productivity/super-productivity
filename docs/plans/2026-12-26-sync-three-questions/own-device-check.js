// What did sync throw away on this device? Paste all of this into the console of the app.
// It only reads the app's own database, sends nothing, keeps nothing: own-device-check.md
// prettier-ignore
(async () => {
  const MIN = 60_000;
  const isObject = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const into = (map, key, x) => (map.has(key) ? map.get(key).push(x) : map.set(key, [x]));
  const pairs = (text) => Object.fromEntries(text.split(', ').map((x) => x.split(': ')));
  let lastBreak = performance.now();
  const breathe = async () => {
    if (performance.now() - lastBreak < 25) return;
    await new Promise((r) => setTimeout(r));
    lastBreak = performance.now();
  };

  // ---- 1. Read in small pieces, so that the app can write in between.
  const db = await new Promise((ok, no) => {
    const q = indexedDB.open('SUP_OPS'); // without a version: it is opened as it is
    q.onupgradeneeded = () => q.transaction.abort(); // there is none, and none gets made
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(new Error('No data of Super Productivity here.'));
  });
  db.onversionchange = () => db.close();
  const ask = (store, fn = (s) => s.get('current')) => new Promise((ok, no) => {
    const q = fn(db.transaction(store, 'readonly').objectStore(store));
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  });
  const rows = [];
  let state, archives, rebuilt;
  try {
    for (let last = 0, part; !part || part.length; ) {
      part = await ask('ops', (s) => s.getAll(IDBKeyRange.lowerBound(last, true), 400));
      if (part.length) last = part.at(-1).seq;
      rows.push(...part);
      await breathe();
    }
    state = (await ask('state_cache'))?.state ?? {};
    archives = [await ask('archive_young'), await ask('archive_old')].map((a) => a?.data?.task?.entities ?? {});
    rebuilt = await ask('meta', (s) => s.get('raw_rebuild_recovery'));
  } finally {
    db.close();
  }

  // ---- 2. What each change writes: cells like "TASK:id" + "title".
  const SKIP = new RegExp('^(id|created|(last)?[mM]odified|updated|doneOn|timeSpent|issue(Last|Was)Updated|' +
    'lastTaskCreation(Day)?|_hideSubTasksMode|isExpanded|lastCountIncrement|isOn|today|reminderId|theme|icon)$');
  const ORDER = /^(taskIds|subTaskIds|backlogTaskIds|noteIds|ids|order|sortOrder)$/;
  const LISTS = /^(folder|link|column|listed|backlog) /; // things that are there or not
  const SLICES = pairs('task: TASK, project: PROJECT, tag: TAG, note: NOTE, simpleCounter: SIMPLE_COUNTER, ' +
    'taskRepeatCfg: TASK_REPEAT_CFG, section: SECTION, metric: METRIC');
  const names = new Map();
  const learn = (x) => {
    const name = x?.title || x?.name || x?.content;
    if (x?.id && typeof name === 'string') names.set(x.id, name);
  };
  for (const all of [...archives, state.boards?.boardCfgs, ...Object.keys(SLICES).map((s) => state[s]?.entities)])
    Object.values(all ?? {}).forEach(learn);

  /** The cells of a thing or of a part of it. `only`: what isn't in `keep` is gone. */
  const cellsOf = (e, fields) => {
    const out = [];
    const list = (prefix, found, key = e) => {
      out.push({ e: key, only: prefix, keep: new Set(found.map(([id]) => prefix + id)) });
      for (const [id, v] of found) out.push({ e: key, f: prefix + id, v, isMany: found.length > 1 });
    };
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
        const [folders, places] = walk(items);
        const key = f === 'tagTree' ? 'MENU_TREE:tagTree' : e;
        list('folder ', folders, key);
        list('place ', places, key);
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
    const out = [...cellsOf('MENU_TREE:projectTree', all.menuTree)];
    const add = (e, x) => {
      learn(x);
      out.push({ e, f: 'exists', v: 'there' }, ...cellsOf(e, x));
    };
    for (const [slice, type] of Object.entries(SLICES))
      for (const x of Object.values(all[slice]?.entities ?? {})) add(`${type}:${x.id}`, x);
    for (const x of all.boards?.boardCfgs ?? []) add(`BOARD:${x.id}`, x);
    for (const [name, x] of Object.entries(all.globalConfig ?? {}))
      if (name !== 'sync') out.push(...cellsOf(`GLOBAL_CONFIG:${name}`, x));
    return out.map((w) => ({ ...w, isBase: true }));
  };

  const writesOf = (op) => {
    const p = op.p?.actionPayload ?? op.p ?? {};
    if (op.isAll) return cellsOfAll(p.appDataComplete ?? p);
    const ids = op.ds?.length ? op.ds : [op.d];
    const e = `${op.e}:${ids[0]}`;
    const is = (codes) => codes.split(' ').includes(op.a); // the app's codes, action-type-codes.ts
    const task = (id) => `TASK:${id}`;
    const cleared = Object.fromEntries((op.p?.clearedFields ?? []).map((f) => [f]));
    if (op.isRow) {
      const out = cellsOf(e, { ...cleared, ...p });
      return op.p?.lwwUpdateMode === 'patch' ? out : [...out, { e, isWhole: true }];
    }
    const own = Object.values(p).find((x) => isObject(x) && x.id === op.d);
    if (!own?.changes) learn(own);
    const one = (f, v, more) => ({ e, f, v, ...more });
    const touch = (key) => ({ e: key, f: 'touched', v: op.d });
    if (is('HX')) {
      const all = (p.tasks ?? []).flatMap((t) => [t, ...(t.subTasks ?? [])]);
      all.forEach(learn);
      return all.map((t) => ({ e: task(t.id), f: 'exists', v: 'put away' }));
    }
    if (op.e === 'MENU_TREE' && (op.o === 'DEL' || p.name))
      return [{ e: 'MENU_TREE:projectTree', f: `folder ${p.folderId ?? op.d}`, v: p.name }];
    if (op.o === 'DEL') {
      const under = p.allTaskIds ?? p.task?.subTasks ?? p.task?.subTaskIds ?? [];
      const keys = [...ids.map((id) => `${op.e}:${id}`), ...under.map((x) => task(x.id ?? x))];
      return keys.map((key) => ({ e: key, f: 'exists', v: 'deleted' }));
    }
    if (op.o === 'CRT' || is('HR HRD')) {
      const out = cellsOf(e, own).map((w) => ({ ...w, isBase: true }));
      const parent = p.parentId ?? own?.parentId;
      const project = `PROJECT:${own?.projectId}`;
      if (parent) out.push(touch(task(parent)));
      else if (op.e === 'TASK' && own?.projectId)
        out.push(touch(project), { e: project, f: `listed ${op.d}`, v: op.d });
      return [...out, one('exists', 'there')];
    }
    const day = p.date ?? p.day ?? p.newDay ?? p.today;
    const each = (f, v, more) => (p.taskIds ?? [op.d]).map((id) => ({ e: task(id), f, v, ...more }));
    if (typeof p.duration === 'number' && p.date)
      return [{ e, f: `${op.e === 'TASK' ? 'time' : 'count'} ${day}`, add: is('TR') ? -p.duration : p.duration }];
    if (is('TRD')) return each(`time ${day}`, 0, { isUnknown: true });
    if (typeof p.newVal === 'number') return [one(`count ${day}`, p.newVal)];
    if (p.sectionCfg) return p.sectionKey === 'sync' ? [] : cellsOf(e, p.sectionCfg);
    if (is('XA XU')) {
      const a = p.taskAttachment.changes ?? p.taskAttachment;
      return [one(`link ${p.taskAttachment.id}`, a.title || a.path || 'link')];
    }
    if (is('XD')) return [one(`link ${p.id}`)];
    if (is('HPT HDT')) return each('dueDay', day, { isAuto: true });
    if (is('LU LT LP HRT')) return each('dueDay', is('HRT') ? undefined : day);
    if (is('HSX')) return [one('dueWithTime')];
    if (is('HRX')) return [one('remindAt')];
    if (is('HDL HXD')) return ['deadlineDay', 'deadlineWithTime'].map((f) => one(f, p[f]));
    if (is('HS HSR')) return ['dueWithTime', 'remindAt'].map((f) => one(f, p[f]));
    if (is('PAB PRB PAR PBR'))
      return [{ e: `PROJECT:${p.projectId ?? p.workContextId}`, f: `backlog ${p.taskId}`, v: is('PAB PRB') ? p.taskId : undefined }];
    const parent = p.targetParentId ?? p.targetTaskId;
    if (is('HCS TMS')) return [one('parentId', parent), touch(task(parent))];
    if (is('HC')) return [one('parentId')];
    if (op.e === 'MENU_TREE' && p.tree) return cellsOf(e, p);
    if (op.o === 'MOV') return [one('taskIds', undefined, { isOrder: true })];
    const lists = Object.values(p).filter(Array.isArray).flat();
    const parts = [own, ...lists].filter((x) => isObject(x) && ids.includes(x.id));
    const updates = p.updates ?? p.taskChanges;
    if (updates) parts.push({ id: op.d, changes: updates });
    const out = parts.flatMap((x) =>
      cellsOf(`${op.e}:${x.id}`, { ...cleared, ...(x.changes ?? (op.e === 'TASK' ? {} : x)) }));
    if (p.targetProjectId) out.push(one('projectId', p.targetProjectId), touch(`PROJECT:${p.targetProjectId}`));
    return out.length || parts.length ? out : [one('other', undefined, { isUnknown: true })];
  };

  // ---- 3. Go through all changes once and note for each cell who wrote what.
  const saw = (a, b) => (a.v?.[b.c] ?? 0) >= (b.v?.[b.c] ?? Infinity);
  const isEmpty = (v) => !v || v.length === 0;
  const same = (a, b) => (isEmpty(a) && isEmpty(b)) || JSON.stringify(a) === JSON.stringify(b);
  const valueOf = (all) => {
    let v;
    for (const w of all) if (!w.isUnknown) v = w.add === undefined ? w.v : (v ?? 0) + w.add;
    return v;
  };
  const cells = new Map(); // "TASK:id" -> Map(field -> writes in order)
  const opsOf = new Map(); // "TASK:id" -> changes in order
  const byDevice = new Map();
  const days = new Map(); // day -> devices that changed something
  const dayOf = (t) => new Date(t).toLocaleDateString('sv');
  const wasRejected = new Set();
  let [replaced, notRead, first] = [0, 0, Infinity];
  for (const [i, row] of rows.entries()) {
    await breathe();
    const op = { ...row.op, isMine: row.source === 'local', isRejected: !!row.rejectedAt };
    op.isAll = /IMPORT|REPAIR/.test(op.o);
    if (!op.a) notRead++; // the long form of old versions
    if (op.isAll && op.o !== 'REPAIR') replaced++;
    if (!op.a) continue;
    if (!op.isAll) first = Math.min(first, op.t);
    // Made by sync while it settled a clash: a row of its own kind, or the change that it had
    // given up once more, with the old time.
    const twin = [op.a, op.e, op.d, op.t, op.c].join();
    op.isRow = / LWW Update$/.test(op.a);
    op.isPerson = !op.isAll && !op.isRow && !wasRejected.has(twin);
    if (op.isRejected) wasRejected.add(twin);
    const writes = writesOf(op);
    if (op.isPerson) into(byDevice, op.c, op);
    if (!op.isAll) for (const e of new Set(writes.map((w) => w.e))) into(opsOf, e, op);
    if (!op.isAll && writes.some((w) => w.f && !w.isAuto && !w.isOrder))
      days.set(dayOf(op.t), (days.get(dayOf(op.t)) ?? new Set()).add(op.c));
    const put = (w) => {
      if (!cells.has(w.e)) cells.set(w.e, new Map());
      into(cells.get(w.e), w.f, { ...w, op, i });
    };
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
  }

  // ---- 4. Judge one write of a person that crossed another one.
  const before = (w, all) => all.filter((x) => x.i < w.i && saw(w.op, x.op));
  /** Did the person mean this cell, or did it only come along with others? */
  const isMeant = (w, all) => (w.isMeant ??= findMeant(w, all));
  const findMeant = (w, all) => {
    if (w.isBase || !w.op.isPerson) return false;
    if (w.add !== undefined || w.isOrder || /^(exists|touched|other)$/.test(w.f)) return true;
    const old = before(w, all);
    if (old.length) return !same(valueOf(old), w.v);
    return !w.f.startsWith('place ') && !(w.isMany && w.f.startsWith('time '));
  };
  /** Had the other device seen `x` when its person made what `row` brings? */
  const hadSeen = (row, x) => {
    if (row.t < x.t - MIN) return false;
    const theirs = byDevice.get(row.c) ?? [];
    const last = theirs.findLast((o) => o.t <= row.t);
    if (row.c === x.c || (last && saw(last, x))) return true;
    return theirs.some((o) => o.t >= row.t && !saw(o, x)) ? false : undefined;
  };
  const [KEPT, LATER, UNKNOWN] = [{ is: 'both kept' }, { is: 'changed again later' }, { is: 'unknown' }];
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
      const stored = archives.map((a) => a[e.slice(5)]).find(Boolean);
      const kept = stored && cellsOf(e, stored).find((x) => x.f === f)?.v;
      return end.v === 'put away' && f !== 'touched' && same(kept, w.v ?? w.add) ? KEPT : { is: 'lost', end };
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
    const rivals = typed.filter((x) => x.op.c !== op.c && !saw(x.op, op) && !saw(op, x.op));
    if (same(now, w.v)) {
      if (isOnlyHere()) return { is: 'lost', isOnlyHere: true };
      return rivals.some((x) => same(x.v, w.v)) ? { is: 'same value' } : KEPT;
    }
    // The app adds up glasses of water that were counted on two devices.
    if (f.startsWith('count ') && rivals.length && now >= w.v + rivals.at(-1).v) return KEPT;
    const old = before(w, all);
    // Without an older one, nobody knows whether the person made this folder or only had it.
    if (LISTS.test(f) && !old.length && (now || last.isPerson)) return KEPT;
    const isBack = f === 'exists' || (old.length && same(valueOf(old), now));
    if (!isBack && last.isRow && !last.isMine && !rivals.some((x) => same(x.v, now))) {
      const seen = hadSeen(last, op);
      if (seen !== false) return seen ? LATER : UNKNOWN;
    }
    return { is: 'lost', now };
  };

  // ---- 5. Put what crossed into clashes: one for each thing and crossing.
  const KINDS = ['same value', 'order of a list', 'planned by the app', 'both kept', 'changed again later'];
  const found = [];
  const leftOut = {};
  const count = (all, kind) => (all[kind] = (all[kind] ?? 0) + 1);
  for (const [e, ops] of opsOf) {
    await breathe();
    if (ops.every((o) => o.c === ops[0].c && o.isPerson && !o.isRejected)) continue;
    const fields = [...(cells.get(e) ?? [])];
    const root = new Map();
    const find = (o) => {
      while (root.has(o)) o = root.get(o);
      return o;
    };
    const crossed = new Set(ops.filter((o) => o.isRejected || o.isRow));
    const join = (a, b) => {
      crossed.add(a).add(b);
      if (find(a) !== find(b)) root.set(find(a), find(b));
    };
    const latest = new Map();
    for (const o of ops.filter((x) => x.isPerson)) {
      for (const [c, theirs] of latest)
        for (let k = theirs.length - 1; c !== o.c && k >= 0 && !saw(o, theirs[k]); k--)
          if (!saw(theirs[k], o)) join(o, theirs[k]);
      into(latest, o.c, o);
    }
    for (const [n, o] of ops.entries()) if (!o.isPerson && n) join(o, ops[n - 1]);
    // What sync wrote also belongs to the last change of a person that it wrote over.
    for (const [, all] of fields)
      for (const [n, w] of all.entries()) {
        const last = w.op.isRow && all.slice(0, n).findLast((x) => isMeant(x, all));
        if (last && !w.isOrder && !same(last.v, w.v)) join(w.op, last.op);
      }
    const clashes = new Map();
    for (const o of crossed) into(clashes, find(o), o);
    for (const all of clashes.values()) {
      const members = new Set(all);
      const people = all.filter((o) => o.isPerson);
      const kinds = new Set();
      const lost = [];
      for (const [f, writes] of fields) {
        await breathe();
        const own = writes.filter((w) => members.has(w.op) && isMeant(w, writes));
        const verdicts = own.map((w) => ({ w, ...judge(w, writes) }));
        const bad = verdicts.filter((x) => /^(lost|unknown)$/.test(x.is));
        verdicts.forEach((x) => kinds.add(x.is));
        const others = writes.filter((w) => members.has(w.op) && w.op.isRow && !w.op.isMine);
        if (bad.length) lost.push({ f, bad, said: [...own, ...others] });
      }
      if (lost.length) found.push({ e, people, lost });
      else if (!people.length) count(leftOut, 'settled elsewhere, nothing of here');
      else if (e.startsWith('TASK:rpt_') && people.every((o) => o.o === 'CRT'))
        count(leftOut, 'same copy of a repeating task');
      else count(leftOut, KINDS.find((k) => kinds.has(k)) ?? 'both kept');
    }
  }

  // ---- 6. Say it in words.
  const LABELS = pairs('title: Name, content: Text, timeEstimate: Estimate, isDone: Done, dueDay: Planned for, ' +
    'dueWithTime: Appointment, remindAt: Reminder, projectId: Project, parentId: Is under, tagIds: Tags, ' +
    'exists: Deleted or new, touched: Put into it, listed: In the list, other: Something, notes: Notes, time: Time, ' +
    'count: Count, link: Link, folder: Folder, column: Column, backlog: Backlog, deadlineDay: Deadline, deadlineWithTime: Deadline');
  const labelOf = (f) => LABELS[f.split(' ')[0]] ?? f.replace(/([A-Z])/g, ' $1').toLowerCase();
  const clock = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const nameOf = (id) => `"${(names.get(id) ?? 'name unknown').slice(0, 80)}"`;
  const show = (f, v) => {
    if (/^time/.test(f)) return `${Math.round((v ?? 0) / MIN)} min`;
    if (f.startsWith('count ')) return `${v ?? 0}`;
    if (isEmpty(v)) return f === 'isDone' ? 'no' : 'none';
    if (v === true) return 'yes';
    if (typeof v === 'number' && v > 1e12) return clock(v);
    if (/^(projectId|parentId|touched|listed|backlog|place)/.test(f)) return nameOf(v);
    if (f === 'tagIds') return v.map(nameOf).join(', ');
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    return text.length > 200 ? `${text.slice(0, 200)}…` : text;
  };
  const TYPES = pairs('SIMPLE_COUNTER: habit, TASK_REPEAT_CFG: repeating task, MENU_TREE: menu, GLOBAL_CONFIG: settings');
  const shown = {};
  const table = found.map(({ e, people, lost }) => {
    const [mine, theirs, kept, gone] = [new Set(), new Set(), new Set(), new Set()];
    const tell = (o, text) => (o.isMine ? mine : theirs).add(`${clock(o.t)}  ${text}`);
    let isSure = false;
    for (const { f, bad, said } of lost) {
      const on = /^(time|count) /.test(f) && new Date(`${f.split(' ')[1]}T12:00`);
      const label = labelOf(f) + (on ? ` on ${on.toLocaleDateString([], { day: 'numeric', month: 'short' })}` : '');
      const text = (w) => (f === 'exists' ? w.v : `${label}: ${w.add ? '+' : ''}${show(f, w.add ?? w.v)}`);
      for (const w of said) tell(w.op, text(w));
      for (const { w, is, end, now, minus, isOnlyHere } of bad) {
        if (is === 'unknown') {
          gone.add(`${label}: can't tell here, look on the other device`);
          continue;
        }
        isSure = true;
        if (end) tell(end.op, end.v);
        if (isOnlyHere) kept.add(`Only on this device: ${text(w)}`);
        else kept.add(end || f === 'exists' ? `It is ${end?.v ?? now}` : `${label}: ${show(f, now)}`);
        if (isOnlyHere) gone.add(`Missing on the others: ${text(w)}`);
        else if (minus < 0) gone.add(`${label}: nothing, it has ${show(f, -minus)} too many`);
        else gone.add(minus ? `${label}: ${show(f, minus)}` : text(w));
      }
    }
    count(shown, isSure ? (LABELS[lost[0].f.split(' ')[0]] ?? 'Setting') : "can't tell");
    const [type, id] = [e.split(':')[0], e.slice(e.indexOf(':') + 1)];
    const name = type === 'MENU_TREE' ? 'folders' : type === 'GLOBAL_CONFIG' ? id : nameOf(id);
    const at = Math.max(...people.map((o) => o.t));
    return { at, isSure, cols: [clock(at), `${(TYPES[type] ?? type).toLowerCase()} ${name}`, mine, theirs, kept, gone] };
  });
  table.sort((a, b) => b.isSure - a.isSure || b.at - a.at);

  // ---- 7. The table on the screen, and one line for the chat without anybody's words.
  const sum = (all) => Object.values(all).reduce((a, b) => a + b, 0);
  const list = (all) => Object.entries(all).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || 'none';
  const line = [
    `own-device-check: ${rows.length && Math.ceil((Date.now() - new Date(first).setHours(0, 0, 0, 0)) / 864e5)} days covered`,
    `${[...days.values()].filter((d) => d.size > 1).length} days with changes from two devices`,
    `${found.length + sum(leftOut)} clashes`,
    `left out ${sum(leftOut)} (${list(leftOut)})`,
    `rows ${found.length} (${list(shown)})`,
    `all data replaced ${replaced} times`,
    `this device's data replaced by the server's: ${rebuilt ? dayOf(rebuilt.completedAt) : 'no'}`,
    `changes not read ${notRead}`,
  ].join('; ');
  document.getElementById('own-device-check')?.remove();
  const el = (parent, tag, text, style = '') => {
    const x = parent.appendChild(document.createElement(tag));
    x.textContent = text;
    x.style.cssText = style;
    return x;
  };
  const box = el(document.body, 'div', '', 'position:fixed;inset:12px;z-index:2147483647;overflow:auto;padding:16px;' +
    'background:#fff;color:#111;font:14px/1.4 sans-serif;box-shadow:0 0 0 99px #0008;user-select:text');
  box.id = 'own-device-check';
  el(box, 'button', 'Close', 'float:right;padding:8px 16px;background:#ddd;color:#111').onclick = () => box.remove();
  el(box, 'h2', 'What sync threw away on this device', 'margin:0 0 8px;font-size:20px');
  el(box, 'p', line);
  if (!found.length) el(box, 'p', 'No rows: this device knows of nothing that was thrown away.');
  const grid = el(box, 'table', '', 'border-collapse:collapse;width:100%');
  const add = (cols, tag, color) => {
    const tr = el(grid, 'tr', '');
    for (const [n, x] of cols.entries())
      el(tr, tag, typeof x === 'string' ? x : [...x].join('\n') || '–', 'border:1px solid #bbb;padding:6px;vertical-align:top;' +
        `text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;background:${n === 5 ? color : '#fff'}`);
  };
  add(['Last change', 'What', 'This device', 'The other one', 'Kept', 'Thrown away'], 'th', '#fff');
  for (const { cols, isSure } of table) add(cols, 'td', isSure ? '#fdd' : '#eee');
  console.log(line);
})();
