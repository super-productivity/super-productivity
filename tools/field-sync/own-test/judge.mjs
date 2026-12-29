// Reads the diaries of all devices and says whether each of them shows what was done last.
// It knows nothing about the sync engine. Each device noted for every fact of every entry
// what a person set last and when, so the newest note of all devices has to be what each of
// them shows, as far as it can know about it.

const MINUTE = 60_000;
/** Done nearly at once on two devices: which one was first is nothing a person knows. */
const AT_ONCE = 10_000;
/** A timer that goes on until the news arrives does not bring a deleted task back. */
const NEWS_TAKE = 65_000;
/** Seconds of tracked time that nobody misses. */
const SECONDS = 2_000;
const isCounter = (fact) => /^(time|count)@/.test(fact);
const EMPTY = '';

const NAMES = {
  there: 'deleted or added',
  title: 'the title',
  notes: 'the notes',
  plan: 'the plan',
  done: 'the check mark',
  home: 'the project or parent',
  backlog: 'the place in the backlog',
  place: 'archived or not',
  deadline: 'the deadline',
  timeEstimate: 'the estimate',
  content: 'the text',
  schedule: 'the rhythm',
};
const nameOfFact = (fact) => {
  const [kind, rest] = fact.split('@');
  if (kind === 'time') return `tracked time on ${rest}`;
  if (kind === 'count') return `the count on ${rest}`;
  if (kind === 'tagIds') return 'a tag';
  if (kind === 'section') return 'the section';
  if (kind === 'attachments') return 'an attachment';
  return NAMES[kind] ?? `"${kind}"`;
};
const KINDS = {
  habit: 'Habit',
  repeat: 'Repeating task',
  config: 'Setting',
  provider: 'Issue provider',
  pluginData: 'Data of the plugin',
};
const minutes = (ms) =>
  Math.abs(ms) < MINUTE
    ? `${Math.round(ms / 1000)} s`
    : `${Math.round(ms / 6000) / 10} min`;

/**
 * @param diaries what the test app saved, one or more per device: the newest of each counts
 * @returns { problems, notes, isComplete }: `problems` need a look, `notes` explain
 */
export const judge = (all) => {
  let families;
  const newest = new Map();
  for (const diary of all) {
    if (diary?.format !== 1) throw new Error('This is not a diary of the test app');
    const old = newest.get(diary.device.id);
    if (!old || old.savedAt < diary.savedAt) newest.set(diary.device.id, diary);
  }
  const diaries = [...newest.values()];
  const problems = [];
  const hints = [];
  const nameOf = (d) =>
    diaries.filter((x) => x.device.name === d.device.name).length > 1
      ? `${d.device.name} (${d.device.id})`
      : d.device.name;

  // Everything before the last time that all data was replaced does not count.
  const replaced = diaries
    .filter((d) => d.head.begins.why === 'replaced')
    .sort((a, b) => b.head.begins.at - a.head.begins.at)[0];
  const origin =
    replaced ?? [...diaries].sort((a, b) => a.head.startedAt - b.head.startedAt)[0];
  const from = replaced ? replaced.head.begins.at : 0;

  const devices = diaries.map((diary) => {
    const { head } = diary;
    const notes = new Map();
    for (const [key, entry] of Object.entries(diary.notes)) {
      const facts = {};
      for (const [fact, note] of Object.entries(entry.facts)) {
        const isOld = note.by && note.by[0] < from;
        const isOldCount = isCounter(fact) && entry.since < from;
        if (isOldCount || (isOld && !note.app)) continue;
        facts[fact] = isOld ? { app: note.app } : note;
      }
      if (Object.keys(facts).length)
        notes.set(key, {
          ...entry,
          facts,
          base: entry.since < from ? undefined : entry.base,
          isNew: entry.since >= from && !entry.base,
        });
    }
    return {
      diary,
      name: nameOf(diary),
      notes,
      receivedUpTo: head.receivedUpTo ?? 0,
      sentUpTo: head.sentUpTo ?? 0,
      isSolo: head.receivedUpTo === undefined,
    };
  });

  /** Whether this device can know what the other one noted at that time. */
  const knows = (device, by, at) =>
    device === by || (at <= by.sentUpTo - 1000 && at <= device.receivedUpTo - 5000);
  const when = (at) => new Date(at).toLocaleString();
  const say = (list, device, key, fact, text, at) =>
    list.push({ device: device.name, key, fact, text, at });

  const keys = new Set(devices.flatMap((d) => [...d.notes.keys()]));
  const nameOfEntry = (key) => {
    const type = key.slice(0, key.indexOf(':'));
    const shown = devices.map((d) => d.diary.entries[key]).find(Boolean);
    const name =
      shown?.title ??
      shown?.name ??
      devices.map((d) => d.notes.get(key)?.name).find(Boolean) ??
      key.slice(type.length + 1);
    return `${KINDS[type] ?? type[0].toUpperCase() + type.slice(1)} "${name}"`;
  };

  let compared = 0;
  for (const key of keys) {
    const authors = devices.filter((d) => d.notes.has(key));
    // What it was like before anybody touched it.
    const first = authors.reduce((a, b) =>
      b.notes.get(key).since < a.notes.get(key).since ? b : a,
    );
    const { base } = first.notes.get(key);
    const type = key.slice(0, key.indexOf(':'));
    for (const device of devices) {
      const shown = device.diary.entries[key];
      const written = (fact) =>
        authors.flatMap((by) => {
          const note = by.notes.get(key).facts[fact];
          return note?.by
            ? [{ by, note, at: note.by[0], text: note.by[1] ?? EMPTY }]
            : [];
        });
      const byApp = (fact) =>
        new Set(authors.flatMap((by) => by.notes.get(key).facts[fact]?.app ?? []));
      const isHidden = (list) => list.some(({ by, at }) => !knows(device, by, at));

      // ---- is it there at all?
      const marks = written('there').sort((a, b) => b.at - a.at);
      const gone = marks.find(({ text }) => text === EMPTY);
      const changes = authors
        .flatMap((by) =>
          Object.entries(by.notes.get(key).facts).flatMap(([fact, note]) =>
            [
              fact !== 'place' && note.by && !(fact === 'there' && !note.by[1])
                ? note.by[0]
                : 0,
              note.typed?.[0] ?? 0,
            ].map((at) => ({ by, at })),
          ),
        )
        .filter(({ at }) => at > 0);
      const isAllHere =
        !isHidden(marks) &&
        !isHidden(changes) &&
        authors.every((by) => knows(device, by, by.notes.get(key).since));
      if (!isAllHere) {
        // Not everything has arrived here. Nothing can be said about this one yet.
        continue;
      }
      compared++;
      const later = gone && changes.filter(({ at }) => at > gone.at);
      const isCounting = authors.some((by) =>
        Object.keys(by.notes.get(key).facts).some(isCounter),
      );
      if (!shown) {
        if (byApp('there').has(EMPTY)) continue;
        if (!gone)
          say(
            problems,
            device,
            key,
            'there',
            'is missing, and nobody deleted it',
            first.notes.get(key).since,
          );
        else if (later.some(({ at, by }) => at > gone.at + NEWS_TAKE && by !== gone.by))
          say(
            problems,
            device,
            key,
            'there',
            `is gone, although it was changed on ${later.at(-1).by.name} after ${gone.by.name} had deleted it`,
            gone.at,
          );
        continue;
      }
      if (gone && !later.length && !isCounting && !byApp('there').has('yes'))
        say(
          problems,
          device,
          key,
          'there',
          `is back, although it was deleted on ${gone.by.name}`,
          gone.at,
        );

      const isArchived = shown.place === 'archive';
      const facts = new Set([
        ...Object.keys(base ?? {}),
        ...authors.flatMap((by) => Object.keys(by.notes.get(key).facts)),
      ]);
      facts.delete('there');
      for (const fact of facts) {
        if (isCounter(fact)) {
          count(device, key, fact, shown, base, authors);
          continue;
        }
        const is = shown[fact] === undefined ? EMPTY : String(shown[fact]);
        const list = written(fact).sort((a, b) => b.at - a.at);
        const [last] = list;
        if (last && last.text === is) continue;
        if (byApp(fact).has(is)) continue;
        // An archived task reads as done and without a plan, whoever changed it meanwhile.
        if (isArchived && /^(done|plan|backlog|section@.*|deadline)$/.test(fact))
          continue;
        if (fact === 'place' && gone) continue;
        if (!last) {
          if (first.notes.get(key).isNew || !base) continue;
          if (String(base[fact] ?? EMPTY) === is) continue;
          if (isExplained(device, key, fact, shown, is, base)) continue;
          say(
            problems,
            device,
            key,
            fact,
            `${nameOfFact(fact)} is different now, and nobody changed it`,
            first.notes.get(key).since,
          );
          continue;
        }
        if (isExplained(device, key, fact, shown, is, base)) continue;
        const other = list.find(({ text }) => text === is);
        if (other && last.at - other.at < AT_ONCE) continue;
        const isUnsure = [last, other].some((x) => x?.note.isClockUnsure);
        if (other && isUnsure) {
          say(
            hints,
            device,
            key,
            fact,
            `${nameOfFact(fact)} is the one from ${other.by.name}. The clock of a device was not checked yet when it was changed, so it may count as the later one`,
            last.at,
          );
          continue;
        }
        say(
          problems,
          device,
          key,
          fact,
          `${nameOfFact(fact)} was changed on ${last.by.name}, but ` +
            (other
              ? `the older one from ${other.by.name} is shown`
              : 'something else is shown'),
          last.at,
        );
      }
    }
  }

  /** What follows from something else. */
  function isExplained(device, key, fact, shown, is, base) {
    const { entries } = device.diary;
    if (fact === 'home') {
      // A subtask is where its parent is, and what was in something deleted is in the inbox.
      const homes = devices.flatMap((d) => {
        const by = d.notes.get(key)?.facts.home?.by;
        return by ? [by[1] ?? EMPTY] : [];
      });
      const wanted = [...homes, String(base?.home ?? EMPTY)];
      const isOpen = (home) =>
        home.startsWith('in ')
          ? entries[`task:${home.slice(3)}`] &&
            !String(entries[`task:${home.slice(3)}`].home ?? '').startsWith('in ') &&
            (entries[`task:${home.slice(3)}`].place === 'archive') ===
              (shown.place === 'archive')
          : !home || entries[`project:${home}`];
      // Two tasks that were put into each other, or into a row of three, are all main tasks.
      const isInTurn = (home) =>
        home.startsWith('in ') &&
        devices.some((d) =>
          d.notes.get(`task:${home.slice(3)}`)?.facts.home?.by?.[1]?.startsWith('in '),
        );
      return wanted.some((home) => home && (!isOpen(home) || isInTurn(home)));
    }
    // A mark of the project or section it was in before.
    if (fact === 'backlog' || fact.startsWith('section@'))
      return devices.some((d) => d.notes.get(key)?.facts.home) || is === EMPTY;
    if (fact.startsWith('tagIds@')) return !entries[`tag:${fact.slice(7)}`];
    if (fact === 'issue') return is === EMPTY;
    return false;
  }

  function count(device, key, fact, shown, base, authors) {
    const is = Number(shown[fact] ?? 0);
    const list = authors.flatMap((by) => {
      const note = by.notes.get(key).facts[fact];
      return note ? [{ by, note }] : [];
    });
    if (!list.length) {
      if (
        base &&
        !hasFamily(key) &&
        Math.abs(Number(base[fact] ?? 0) - is) > SECONDS &&
        fact.startsWith('time')
      )
        say(
          problems,
          device,
          key,
          fact,
          `${nameOfFact(fact)} is different now, and nobody changed it`,
          0,
        );
      return;
    }
    // With subtasks, the time of a task is theirs, and moves with them.
    if (hasFamily(key)) return;
    const added = list.reduce((n, { note }) => n + (note.added ?? 0), 0);
    const typed = list
      .filter(({ note }) => note.typed)
      .sort((a, b) => b.note.typed[0] - a.note.typed[0])[0];
    const others = list.reduce(
      (n, x) => n + (x === typed ? 0 : Math.max(0, x.note.added ?? 0)),
      0,
    );
    const low = typed
      ? typed.note.typed[1] + (typed.note.addedSince ?? 0)
      : Number(base?.[fact] ?? 0) + added;
    const high = typed ? low + others : low;
    const slack = fact.startsWith('time') ? SECONDS : 0;
    if (is >= low - slack && is <= high + slack) return;
    const show = (n) => (fact.startsWith('time') ? minutes(n) : String(n));
    say(
      problems,
      device,
      key,
      fact,
      `${nameOfFact(fact)} is ${show(is)}, but ${show(low)} were counted${high > low ? ' at least' : ''}` +
        ` (${list.map(({ by }) => by.name).join(' and ')})`,
      Math.max(...authors.map((by) => by.notes.get(key).since)),
    );
  }
  /** A task that has or had subtasks, or is or was one. */
  function hasFamily(key) {
    families ??= devices.reduce((set, d) => {
      const see = (id, home) => {
        if (!String(home ?? '').startsWith('in ')) return;
        set.add(id);
        set.add(`task:${String(home).slice(3)}`);
      };
      for (const [id, facts] of Object.entries(d.diary.entries)) see(id, facts.home);
      for (const [id, { facts, base }] of d.notes) {
        see(id, base?.home);
        see(id, facts.home?.by?.[1]);
      }
      return set;
    }, new Set());
    return families.has(key);
  }

  // ---- what nobody touched has to be as it was
  const start = origin.start;
  let untouched = 0;
  for (const device of devices) {
    if (!knowsStart(device)) continue;
    const { entries } = device.diary;
    for (const [key, sealed] of Object.entries(start)) {
      if (keys.has(key)) continue;
      untouched++;
      const type = key.slice(0, key.indexOf(':'));
      if (!entries[key]) {
        say(problems, device, key, 'there', 'is missing, and nobody touched it', from);
      } else if (seal(entries[key]) !== sealed && !isMoved(entries[key], sealed))
        say(
          problems,
          device,
          key,
          'all',
          'is different than at the start, and nobody touched it',
          from,
        );
    }
    for (const key of Object.keys(entries))
      if (
        !(key in start) &&
        !keys.has(key) &&
        !/^(config|metric|tag|folder|board|panel):/.test(key)
      )
        say(problems, device, key, 'there', 'is here, and nobody added it', from);
  }
  function knowsStart(device) {
    return (
      device.diary === origin ||
      device.diary.head.begins.at >= origin.head.begins.at ||
      device.receivedUpTo > origin.head.begins.at
    );
  }
  /** Only what it pointed to is gone: its project, its task, a tag or what it repeats. */
  function isMoved(facts, sealed) {
    const { issue, home } = facts;
    const gone = devices.flatMap((d) =>
      [...d.notes]
        .filter(([, { facts: f }]) => f.there?.by && !f.there.by[1])
        .map(([k]) => k),
    );
    const ids = (type) =>
      gone.filter((k) => k.startsWith(`${type}:`)).map((k) => k.slice(type.length + 1));
    // It cannot be said which one it was, only that it is empty now.
    if (issue === undefined && ids('provider').length) return true;
    const homes = [home, ...ids('project'), ...ids('task').map((id) => `in ${id}`)];
    const extras = [
      {},
      ...ids('tag').map((id) => ({ [`tagIds@${id}`]: 'yes' })),
      ...ids('repeat').map((id) => ({ repeatCfgId: id })),
    ];
    return homes.some((h) =>
      extras.some((extra) => {
        const was = { ...facts, ...extra };
        if (h !== undefined) was.home = h;
        return seal(was) === sealed;
      }),
    );
  }

  for (const device of devices) {
    const { diary } = device;
    const { screen, lost, unsent, head } = diary;
    for (const id of lost)
      say(
        problems,
        device,
        `task:${id}`,
        'list',
        'is in no list, so nobody can see it',
        diary.savedAt,
      );
    // The app keeps a day in its plan for a while after a task has left it.
    for (const line of screen.filter(
      (s) => !/^(list (plan|tag:TODAY)|list .* order)/.test(s),
    ))
      say(
        problems,
        device,
        'app:screen',
        'screen',
        `the screen shows something else than what is synced: ${line.replace(/: .*/, '')}`,
        diary.savedAt,
      );
    for (const [at, what] of head.problems)
      hints.push({ device: device.name, text: what, at });
    if (device.isSolo)
      hints.push({ device: device.name, text: 'has never synced', at: diary.savedAt });
    else if (unsent)
      hints.push({
        device: device.name,
        text: `${unsent} entries were not sent yet`,
        at: diary.savedAt,
      });
  }

  return {
    devices: devices.map((d) => ({
      name: d.name,
      system: d.diary.device.system,
      version: d.diary.device.version,
      since: d.diary.head.startedAt,
      savedAt: d.diary.savedAt,
      receivedUpTo: d.receivedUpTo,
      starts: d.diary.head.starts.length,
      entries: Object.keys(d.diary.entries).length,
      touched: d.notes.size,
    })),
    from,
    compared,
    untouched,
    problems: problems.map((p) => ({ ...p, entry: p.key ? nameOfEntry(p.key) : '' })),
    hints: hints.map((p) => ({ ...p, entry: p.key ? nameOfEntry(p.key) : '' })),
    when,
  };
};

/** The same as `seal` in src/app/field-sync/own-test/notebook.ts. */
export const seal = (facts) => {
  let h = 5381;
  let g = 52711;
  const text = JSON.stringify(Object.entries(facts).sort(([a], [b]) => (a < b ? -1 : 1)));
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h, 33) ^ text.charCodeAt(i);
    g = Math.imul(g, 31) ^ text.charCodeAt(i);
  }
  return (h >>> 0).toString(36) + (g >>> 0).toString(36);
};
