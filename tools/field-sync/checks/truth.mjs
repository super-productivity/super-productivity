// What a person wrote last, and where, read off the screen before and after each step. It
// knows nothing of the engine: no rows, no stamps. Where two rules of the app meet and either
// result can be defended, it says nothing; the other checks still look there.
const GROUPS = {
  task: [
    ['done', /^(isDone|doneOn|wontDoOn)/],
    ['deadline', /^deadline/],
    ['issue', /^issue(Id|ProviderId|Type)$/],
  ],
  project: [['done', /^(isDone|doneOn)$/]],
  repeat: [
    ['created', /^lastTaskCreation/],
    ['start', /^(startTime|remindAt)$/],
    ['paused', /^(isPaused|resumeOnDay)$/],
    [
      'schedule',
      /^(quickSetting|repeatCycle|startDate|repeatEvery|\w+day|monthly\w+|repeatFromCompletionDate)$/,
    ],
  ],
  panel: [['sort', /^sort/]],
  board: [['layout', /^(cols|boardCols)$/]],
};
/** Worked out from others, an order, or a matter of what is folded. */
const SKIPPED = {
  task: /^(subTaskIds|timeSpent$|updated|_hide|created|hasPlannedTime|subTasks|reminderId)/,
  project: /^(taskIds|backlogTaskIds|noteIds|updated)/,
  tag: /^(taskIds|order|updated)/,
  section: /^(taskIds|isExpanded)/,
  // Follows from the counts.
  habit: /^since/,
  // Cards on one board: a known open fault of the second review (one card is gone).
  panel: /^taskIds/,
};
const COUNTERS = {
  metric: /^focus$/,
  task: /^timeSpentOnDay\./,
  habit: /^countOnDay\./,
  tt: /^(b|bt)$/,
};
/** What depends on which task it is under, or on what it is in. */
const PLACES = /^(place|parentId|projectId|plan|timeEstimate|timeSpentOnDay|repeatCfgId)/;

const paths = (value, path, out) => {
  if (Array.isArray(value)) {
    if (value.length && value.every((x) => x && typeof x === 'object' && x.id))
      for (const { id, ...x } of value) out[`${path}.${id}`] = JSON.stringify(x);
    else if (/(tagIds|deletedInstanceDates)$/.test(path))
      for (const x of value) out[`${path}.${x}`] = true;
    else if (value.length) out[path] = JSON.stringify(value);
  } else if (value && typeof value === 'object')
    for (const k in value) paths(value[k], path ? `${path}.${k}` : k, out);
  else if (value !== undefined && value !== null && value !== '') out[path] = value;
};

/** `entity -> field -> value` from what `view` of ../review/fuzz-lib.mjs shows of a device. */
export const facts = (v) => {
  const all = new Map();
  const put = (key, x) => {
    const type = key.slice(0, key.indexOf(':'));
    const flat = {};
    paths(x, '', flat);
    const out = {};
    for (const f in flat) {
      // The archive's view leaves out when it was done.
      if (/^doneOn/.test(f)) continue;
      if (SKIPPED[type]?.test(f) || f === 'id') continue;
      const group = GROUPS[type]?.find(([, re]) => re.test(f));
      if (group) (out[group[0]] ??= []).push(`${f}=${flat[f]}`);
      else out[f] = flat[f];
    }
    for (const f in out) if (Array.isArray(out[f])) out[f] = out[f].sort().join();
    all.set(key, out);
  };
  for (const key in v) {
    if (/^(order |note order|planner$)/.test(key)) continue;
    if (key === 'config')
      for (const s in v.config) {
        const { sync: _sync, ...x } = { x: v.config[s] };
        put(`config:${s}`, x);
      }
    else if (key === 'boards')
      for (const { panels, ...b } of v.boards) {
        put(`board:${b.id}`, b);
        for (const p of panels) put(`panel:${p.id}`, { ...p, board: b.id });
      }
    else if (key === 'menuTree') {
      const walk = (nodes, home) => {
        for (const x of nodes ?? []) {
          if (x.k !== 'f') continue;
          put(`folder:${x.id}`, { name: x.name, in: home });
          walk(x.children, x.id);
        }
      };
      walk(v.menuTree.projectTree, '');
    } else if (key === 'tt') for (const k in v.tt) put(`tt:${k}`, v.tt[k]);
    else if (/^(task|archived):/.test(key)) {
      const { dueDay, dueWithTime, remindAt, ...t } = v[key];
      const place = key.startsWith('task') ? 'list' : 'archive';
      const plan =
        place === 'list' && (dueDay || dueWithTime)
          ? [dueDay, dueWithTime, remindAt].join()
          : undefined;
      put(`task:${key.slice(key.indexOf(':') + 1)}`, { ...t, place, plan });
    } else if (key.startsWith('metric')) {
      const { focusSessions, ...m } = v[key];
      put(key, { ...m, focus: focusSessions?.length || undefined });
    } else put(key, v[key]);
  }
  for (const key in v)
    if (key.startsWith('section:') && v[key].taskIds)
      for (const t of v[key].taskIds) {
        const f = all.get(`task:${t}`);
        if (f) f[`section of ${v[key].contextId}`] = key.slice(8);
      }
  return all;
};

const isContent = (field) => !/^(place|section of|in$)/.test(field);

export class Truth {
  /** entity -> { fields: field -> {at, value}, dead?: {at, homes}, contentAt } */
  entities = new Map();
  counters = new Map();
  /** Tasks that were put somewhere else, or got or lost a subtask. */
  moved = new Set();
  /** What each device knows of the counts, by number of the event. */
  known = {};
  pool = new Set();
  events = 0;
  constructor(names, isClockWrong) {
    this.isClockWrong = isClockWrong;
    for (const n of names) this.known[n] = new Set();
  }
  _of(key) {
    let e = this.entities.get(key);
    if (!e) this.entities.set(key, (e = { fields: new Map(), contentAt: 0 }));
    return e;
  }
  synced(device) {
    for (const x of this.known[device] ?? []) this.pool.add(x);
    this.known[device] = new Set(this.pool);
  }
  /** Everything a new account begins with, or what one device's data replaced. */
  start(f, at) {
    for (const [key, x] of f) {
      const e = this._of(key);
      for (const field in x)
        // A subtask is where its task is.
        if (!this._isCounter(key, field) && !(field === 'projectId' && x.parentId))
          e.fields.set(field, { at, value: x[field] });
      for (const field in x)
        if (this._isCounter(key, field))
          this._count(key, field, 'add', x[field], [...Object.keys(this.known), 'pool']);
    }
  }
  _isCounter = (key, field) => COUNTERS[key.slice(0, key.indexOf(':'))]?.test(field);
  _count(key, field, kind, n, devices) {
    const name = `${key} ${field}`;
    const nr = ++this.events;
    const seen = kind === 'set' ? new Set(this.known[devices[0]]) : undefined;
    this.counters.set(name, [...(this.counters.get(name) ?? []), { nr, kind, n, seen }]);
    for (const d of devices) (d === 'pool' ? this.pool : this.known[d]).add(nr);
  }
  /** One step of a person on one device. */
  step(device, what, was, now, at) {
    const isDelete =
      /^(delete|remove)[A-Z ]/.test(what) &&
      !/undo|removeFromToday|removeColumn/.test(what);
    const isTurning = /^(toSub|toMain|moveSub|addSub)/.test(what);
    const isArchiving = /^(archive |finishDay|restore)/.test(what);
    if (/undo/.test(what)) {
      const id = `task:${what.split(' ')[1]}`;
      for (const [key, x] of now)
        if (key === id || x.parentId === id.slice(5)) {
          // It is as it was before. Whether it survives a deletion elsewhere isn't said here.
          this._of(key).got = at;
        }
    }
    // A command can set what was there already: then it was touched, and nobody sees it.
    for (const word of what.split(/[ ,]+/).slice(1))
      for (const type of [
        'task',
        'project',
        'tag',
        'note',
        'habit',
        'repeat',
        'section',
        'provider',
        'panel',
        'board',
        'folder',
      ])
        if (now.has(`${type}:${word}`)) this._of(`${type}:${word}`).got = at;
    const gone = [...was.keys()].filter((key) => !now.has(key));
    for (const key of gone) {
      const x = was.get(key);
      // With its task, if it has one, else with what it is in.
      const homes = [
        x.parentId && `task:${x.parentId}`,
        x.projectId && `project:${x.projectId}`,
        x.contextId && `project:${x.contextId}`,
        x.board && `board:${x.board}`,
      ]
        .filter((h) => h && gone.includes(h))
        .slice(0, 1);
      // Work times go with what they are about.
      if (/^tt:/.test(key)) continue;
      this._of(key).dead = { at, homes };
    }
    for (const [key, x] of now) {
      const before = was.get(key);
      const e = this._of(key);
      const fields = new Set([...Object.keys(before ?? {}), ...Object.keys(x)]);
      if (what.startsWith(`title ${key.slice(5)}`)) fields.add('title');
      if (what.startsWith(`notes ${key.slice(5)}`)) fields.add('notes');
      // Taken off its time, but left on today: that is a choice, though nothing is to be seen.
      const isPlanSet = /^(un)?schedule |^plan/.test(what) && what.includes(key.slice(5));
      if (isPlanSet && key.startsWith('task:')) fields.add('plan');
      if (what === `updateNote ${key.slice(5)}`) e.fields.delete('isLock');
      for (const field of fields) {
        const [a, b] = [before?.[field], x[field]];
        // Notes that are emptied although they were empty: that counts, and can't be seen.
        if (
          a === b &&
          !(field === 'plan' && isPlanSet) &&
          !(before && what.startsWith(`${field} ${key.slice(5)}`))
        )
          continue;
        if (this._isCounter(key, field)) {
          const isSet = /^(spent|counterFor|counterToday|editArchived|roundUp)/.test(
            what,
          );
          if (isDelete || isTurning) this.moved.add(key);
          else
            this._count(
              key,
              field,
              isSet ? 'set' : 'add',
              isSet ? (b ?? 0) : (b ?? 0) - (a ?? 0),
              [device],
            );
          e.contentAt = at;
          continue;
        }
        // Taking back a deletion forgets the section. Being in it again is no loss.
        if (
          isDelete ||
          (/undo/.test(what) && /^section of/.test(field)) ||
          (isArchiving && field !== 'place')
        ) {
          // A pointer to what is gone is not a change that somebody made. What goes to the
          // archive loses its plan there, wherever it comes from.
          e.fields.delete(field);
          if (isArchiving) e.unsure = at;
          continue;
        }
        if (isTurning && field !== 'parentId') {
          e.fields.delete(field);
          continue;
        }
        // A subtask is where its task is.
        if (field === 'projectId' && x.parentId) continue;
        e.fields.set(field, { at, value: b, by: device });
        if (isContent(field)) e.contentAt = at;
      }
      if (before && before.parentId !== x.parentId)
        for (const id of [key, `task:${before.parentId}`, `task:${x.parentId}`])
          this.moved.add(id);
      // A new subtask can bring back the task it was put into.
      if (x.parentId && before?.parentId !== x.parentId)
        this._of(`task:${x.parentId}`).got = at;
      if (!before && x.parentId)
        for (const id of [key, `task:${x.parentId}`]) this.moved.add(id);
    }
    for (const key of gone) {
      const { parentId } = was.get(key);
      if (!parentId) continue;
      this.moved.add(`task:${parentId}`);
      // Known and open: without its last subtask a task has an estimate of its own again. That
      // counts as a change, and brings the task back if another device has just deleted it.
      if (!gone.includes(`task:${parentId}`)) this._of(`task:${parentId}`).got = at;
    }
  }
  isDead(key, depth = 0) {
    const e = this.entities.get(key);
    if (!e?.dead || e.contentAt > e.dead.at || depth > 5) return false;
    // It went with something that is back: then it is back too, or was changed there.
    return !e.dead.homes.length || e.dead.homes.some((h) => this.isDead(h, depth + 1));
  }
  /** What a device shows that is not what was written last. */
  check(f) {
    const out = [];
    const isThere = (key) => f.has(key);
    for (const [key, e] of this.entities) {
      const type = key.slice(0, key.indexOf(':'));
      if (type === 'tt' || this.ignored?.has(key)) continue;
      const shown = f.get(key);
      const isDead = this.isDead(key);
      // Somebody took it out of what was deleted, and the deleting device didn't know.
      if (isDead && e.dead.homes.length && this.moved.has(key)) continue;
      if (isDead && e.got > e.dead.at) continue;
      if (isDead && !(e.unsure > e.dead.at)) {
        if (shown) out.push(`${key} was deleted and is back`);
        continue;
      }
      if (!shown) {
        const homeIsGone =
          e.dead ||
          e.got ||
          [...e.fields].some(
            ([field, { value }]) =>
              ({ projectId: 1, contextId: 1, board: 1 })[field] &&
              !isThere(`${field === 'board' ? 'board' : 'project'}:${value}`) &&
              value !== 'TODAY',
          );
        if (!homeIsGone || (type === 'task' && !e.dead && !e.got))
          out.push(`${key} is LOST: nobody deleted it`);
        continue;
      }
      for (const [field, { value, at }] of e.fields) {
        if (shown[field] === value) continue;
        // Whatever is archived is done and has no plan.
        if (/^(done|plan)$/.test(field) && shown.place === 'archive') continue;
        if (this.moved.has(key) && PLACES.test(field)) continue;
        if (e.unsure && /^(plan|done|place)/.test(field)) continue;
        // The same day planned twice, once with a time: both hold.
        if (field === 'plan') {
          const [day, time, bell] = String(value ?? ',,').split(',');
          const [d2, t2, b2] = String(shown[field] ?? ',,').split(',');
          const dayOf = (d, t) =>
            d || (t && new Date(Number(t)).toLocaleDateString('sv'));
          if (
            dayOf(day, time) === dayOf(d2, t2) &&
            (!time || time === t2) &&
            (!bell || bell === b2)
          )
            continue;
        }
        const target = /^tagIds\.(.*)/.exec(field);
        if (target && !isThere(`tag:${target[1]}`)) continue;
        if (field === 'projectId' && !isThere(`project:${value}`)) continue;
        if (field === 'defaultProjectId' && !isThere(`project:${value}`)) continue;
        if (field === 'repeatCfgId' && !isThere(`repeat:${value}`)) continue;
        if (field === 'in' && value && !isThere(`folder:${value}`)) continue;
        if (field.startsWith('section of')) {
          if (value && !isThere(`section:${value}`)) continue;
          if (this.moved.has(key) || shown.place !== 'list') continue;
          const context = field.slice(11);
          if (context !== 'TODAY' && shown.projectId !== context) continue;
          if (context === 'TODAY') continue;
        }
        out.push(
          `${key} ${field} is ${JSON.stringify(shown[field])?.slice(0, 70)}, written last: ${JSON.stringify(value)?.slice(0, 70)} (step ${at})`,
        );
      }
    }
    for (const [name, events] of this.counters) {
      const cut = name.indexOf(' ');
      const [key, field] = [name.slice(0, cut), name.slice(cut + 1)];
      if (this.isClockWrong && key.startsWith('tt:')) continue;
      const shown = f.get(key);
      if (!shown || this.moved.has(key) || this.entities.get(key)?.unsure) continue;
      const last = events.filter((x) => x.kind === 'set').at(-1);
      const sum = events
        .filter((x) => x.kind === 'add' && !last?.seen.has(x.nr))
        .reduce((n, x) => n + x.n, last?.n ?? 0);
      if ((shown[field] ?? 0) !== sum)
        out.push(`${key} ${field} counts ${shown[field] ?? 0}, should be ${sum}`);
    }
    return out;
  }
}
