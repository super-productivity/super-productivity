/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
/**
 * A benchmark for the field sync trial.
 *
 * Generates one ordinary day as a timed list of what each device does and when it
 * syncs. It knows nothing about a sync engine: every engine replays the same list.
 * No imports, so plain node can generate many days for the statistics.
 *
 * Times are ms since midnight of the simulated day. What a device can act on is only
 * what it has already seen: its own changes and what had landed at its last sync.
 */
export type Dev = 'A' | 'B' | 'C';

export type Act =
  | {
      k: 'add';
      id: string;
      title: string;
      projectId: string;
      due?: 0 | 1 | 3;
      tagIds?: string[];
      bottom?: boolean;
    }
  | { k: 'sub'; id: string; title: string; parentId: string }
  | {
      k: 'set';
      id: string;
      what: 'title' | 'notes' | 'estimate' | 'tags';
      value: string | number;
    }
  | { k: 'done'; id: string; isDone: boolean }
  /** `plans`: the device sees no date on it, so the app plans it for today. */
  | { k: 'start'; id: string; plans?: boolean }
  | { k: 'tick'; id: string; ms: number }
  | { k: 'flush' }
  /** Days from today: 0 is today, 1 tomorrow. */
  | { k: 'plan'; id: string; day: number }
  | { k: 'schedule'; id: string; at: number }
  | { k: 'move'; id: string; projectId: string }
  | { k: 'reorder'; id: string; after: string | null; list: string }
  | { k: 'habit'; id: string }
  | { k: 'noteAdd'; id: string; content: string; projectId: string }
  | { k: 'note'; id: string; content: string }
  /** `unseen`: subtasks added elsewhere. Staying open and going along are both fine. */
  | { k: 'archive'; ids: string[]; unseen?: string[] }
  /** Back from the archive, with its subtasks. */
  | { k: 'unarchive'; id: string; loose?: string[] }
  /** Dragged into another task. */
  | { k: 'nest'; id: string; parentId: string; loose?: string[] }
  /** One finished task by itself, such as a subtask whose task is archived already. */
  | { k: 'archiveOne'; id: string; loose?: string[] }
  | { k: 'delete'; id: string }
  /** The evening before: finish the next copy of a repeating task (#12913). */
  | { k: 'ahead'; id: string }
  /** Save a backup file, and import it again later that day. */
  | { k: 'backup' }
  | { k: 'restore' }
  | { k: 'morning' };

export type SyncWhy = 'change' | 'push' | 'open' | 'poll' | 'close' | 'online' | 'end';

export interface DayEvent {
  t: number;
  d: Dev;
  act?: Act;
  sync?: SyncWhy;
  /** The device had nothing to send and nothing was new: replaying it changes nothing. */
  idle?: 1;
  /** Cold start (the phone had closed the app). */
  restart?: 1;
  /** First time open on the new day. */
  day?: 1;
}

export interface Crossing {
  t: number;
  entity: string;
  /** The later action, then what it had not seen. */
  kinds: [string, string];
  devices: [Dev, Dev];
  /** How long before it the unseen change was made. */
  ageMs: number;
}

export interface DayScript {
  seed: number;
  profile: string;
  mode: Mode;
  events: DayEvent[];
  crossings: Crossing[];
  /** What the user did, without ticks, flushes and the automatic morning. */
  userActs: number;
  trackedMs: number;
  opens: Record<string, number>;
  /** Added without a network before somebody else restored a backup: nothing removes them. */
  kept?: string[];
}

/** `live`: SuperSync. `poll`: Dropbox, WebDAV, OneDrive or a folder, every minute. */
export type Mode = 'live' | 'poll';

export interface Profile {
  devices: Dev[];
  trackedMin: [number, number];
  desktopActs: [number, number];
  phoneOpens: [number, number];
  phoneActs: [number, number];
  /** Share of phone sessions without a network. */
  pPhoneOffline: number;
  /** Share of phone sessions in which the first tap comes before the sync is through. */
  pQuickTap: number;
  /** Chance of one long stretch in which the desktop is used without a network. */
  pDesktopOffline: number;
  /** Share of phone acts that pick the task the desktop is tracking right now. */
  pSameTask: number;
  /** Days in a row, default 1. On the sixth and seventh the desktop stays off. */
  days?: number;
  /** For how many of them the phone has no network. It is still used. */
  phoneGone?: [number, number];
  /** What every device does beside the usual. */
  extra?: [kind: string, weight: number][];
}

const H = 3_600_000;
const M = 60_000;
const DAY = 24 * H;

const BASE: Omit<Profile, 'trackedMin' | 'desktopActs' | 'phoneOpens' | 'phoneActs'> = {
  devices: ['A', 'B'],
  pPhoneOffline: 0.05,
  pQuickTap: 0.3,
  pDesktopOffline: 0.03,
  pSameTask: 0.05,
};

export const PROFILES: Record<string, Profile> = {
  /** A few tasks planned and finished, no time tracking: about 15 actions. */
  light: {
    ...BASE,
    trackedMin: [0, 0],
    desktopActs: [5, 11],
    phoneOpens: [3, 7],
    phoneActs: [0, 2],
  },
  /** Light, but a repeating task was finished the evening before, and the phone is often offline. */
  ahead: {
    ...BASE,
    pPhoneOffline: 0.6,
    trackedMin: [0, 0],
    desktopActs: [5, 11],
    phoneOpens: [3, 7],
    phoneActs: [0, 2],
  },
  /** Light, but the offline phone deleted or added a subtask and the desktop archives the parent. */
  subtask: {
    ...BASE,
    pPhoneOffline: 0.6,
    trackedMin: [0, 0],
    desktopActs: [5, 11],
    phoneOpens: [3, 7],
    phoneActs: [0, 2],
  },
  /** Light, but a task was planned on the offline phone the evening before and is started on the desktop. */
  evening: {
    ...BASE,
    pPhoneOffline: 0.6,
    trackedMin: [0, 0],
    desktopActs: [5, 11],
    phoneOpens: [3, 7],
    phoneActs: [0, 2],
  },
  /**
   * Light, but a lot goes to the archive and comes back, tasks become subtasks, and the
   * phone is often offline. Every fourth day starts with one of the crossings that a review
   * of the trial found.
   */
  tidy: {
    ...BASE,
    pPhoneOffline: 0.6,
    trackedMin: [0, 0],
    desktopActs: [12, 20],
    phoneOpens: [5, 9],
    phoneActs: [1, 4],
    extra: [
      ['archiveOne', 25],
      ['unarchive', 18],
      ['nest', 18],
      ['sub', 12],
      ['slip', 4],
    ],
  },
  /** Tracks two hours or so, plans and ticks off. */
  work: {
    ...BASE,
    trackedMin: [90, 150],
    desktopActs: [18, 32],
    phoneOpens: [5, 10],
    phoneActs: [0, 3],
  },
  /** Tracks most of the day. */
  heavy: {
    ...BASE,
    trackedMin: [270, 330],
    desktopActs: [35, 55],
    phoneOpens: [8, 15],
    phoneActs: [0, 3],
  },
  /** The work day of somebody with bad reception and a third device. */
  travel: {
    ...BASE,
    devices: ['A', 'B', 'C'],
    trackedMin: [90, 150],
    desktopActs: [18, 32],
    phoneOpens: [8, 14],
    phoneActs: [1, 4],
    pPhoneOffline: 0.35,
    pQuickTap: 0.5,
    pDesktopOffline: 0.6,
    pSameTask: 0.1,
  },
  /** Light, but the morning's backup is imported again, after lunch or before going home. */
  restore: {
    ...BASE,
    pPhoneOffline: 0.3,
    trackedMin: [0, 0],
    desktopActs: [5, 11],
    phoneOpens: [3, 7],
    phoneActs: [0, 2],
  },
  /** Seven days in one go. For two to four of them the phone has no network. */
  week: {
    ...BASE,
    trackedMin: [30, 90],
    desktopActs: [10, 20],
    phoneOpens: [3, 6],
    phoneActs: [0, 3],
    days: 7,
    phoneGone: [2, 4],
  },
  /** Seven days in one go, the phone without a network only as often as on other days. */
  usual: {
    ...BASE,
    trackedMin: [30, 90],
    desktopActs: [10, 20],
    phoneOpens: [3, 6],
    phoneActs: [0, 3],
    days: 7,
    phoneGone: [0, 0],
  },
  /** As long as the self-test. For some of the days the phone has no network. */
  month: {
    ...BASE,
    trackedMin: [30, 90],
    desktopActs: [8, 16],
    phoneOpens: [2, 5],
    phoneActs: [0, 3],
    days: 30,
    phoneGone: [3, 6],
  },
};

// ------------------------------------------------------------- the start state

export interface StartTask {
  id: string;
  title: string;
  projectId: string;
  parentId?: string;
  /** Days from the simulated day: 0 is due today, -1 was due yesterday. */
  due?: number;
  tagIds: string[];
  notes?: string;
  estimate?: number;
}

export const PROJECTS = ['INBOX_PROJECT', 'pWork', 'pHome', 'pSide'];
export const TAGS = ['gCalls', 'gErrand', 'gWait', 'gIdea', 'gRead'];
export const HABITS = ['hWater', 'hWalk', 'hStretch'];
/** One to avoid: it starts on the first day that has a number, even a 0. */
export const AVOIDED = 'hAvoided';
export const NOTES = ['nWork', 'nHome', 'nList', 'nIdeas'];
export const REPEATS = ['rMail', 'rStandup', 'rReview'];

const WORDS =
  'send the draft offer to call back about invoice check numbers for meeting with book flight fix login page write summary update budget ask team prepare slides order parts clean desk review plan pay rent water plants read chapter buy milk return parcel sort photos'.split(
    ' ',
  );

export type Random = () => number;
export const createRandom = (seed: number): Random => {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const words = (random: Random, n: number): string =>
  Array.from({ length: n }, () => WORDS[Math.floor(random() * WORDS.length)]).join(' ');

/** The same 45 or so open tasks for every day, so only the day differs. */
export const START_TASKS: StartTask[] = (() => {
  const random = createRandom(4711);
  const tasks: StartTask[] = [];
  const projects = [...PROJECTS, 'pWork', 'pWork', 'pHome'];
  for (let i = 0; i < 36; i++) {
    const id = `s${i}`;
    // 6 planned for today last evening, 2 left over from yesterday, 5 later this week.
    const due = i < 6 ? 0 : i < 8 ? -1 : i < 10 ? 1 : i < 13 ? 3 : undefined;
    tasks.push({
      id,
      title: words(random, 4),
      projectId: projects[Math.floor(random() * projects.length)],
      due,
      tagIds: random() < 0.35 ? [TAGS[Math.floor(random() * TAGS.length)]] : [],
      ...(random() < 0.3 ? { notes: words(random, 25) } : {}),
      ...(random() < 0.4 ? { estimate: 30 * M } : {}),
    });
  }
  for (const parentId of ['s0', 's4', 's20']) {
    const { projectId } = tasks.find((t) => t.id === parentId)!;
    for (let i = 0; i < 3; i++) {
      tasks.push({
        id: `${parentId}_${i}`,
        title: words(random, 3),
        projectId,
        parentId,
        tagIds: [],
      });
    }
  }
  return tasks;
})();

// --------------------------------------------------------------- the generator

interface Ev {
  d: Dev;
  t: number;
  landed: number;
  kind: string;
}
interface W {
  id: string;
  projectId: string;
  parentId?: string;
  subs: string[];
  created: Ev;
  /** Both devices may finish or remove the same task, each without knowing. */
  dones?: Ev[];
  gone?: Ev[];
  /** Every date it got: days from the first day, or a time on that day. */
  dues: { ev: Ev; to: number | 'time' }[];
  touched: number;
}
interface DevState {
  open: boolean;
  online: boolean;
  lastPull: number;
  isDirty: boolean;
  wasOpenToday: boolean;
  uploadToken: number;
  pushToken: number;
  sessionToken: number;
  tracking?: { id: string; tickedAt: number; token: number };
}

export const makeDay = (seed: number, profileName: string, mode: Mode): DayScript => {
  const profile = PROFILES[profileName];
  const random = createRandom(seed);
  const between = ([lo, hi]: [number, number]): number => lo + random() * (hi - lo);
  const int = (range: [number, number]): number =>
    Math.floor(between([range[0], range[1] + 1]));
  const pick = <T>(items: readonly T[]): T | undefined =>
    items[Math.floor(random() * items.length)];

  const events: DayEvent[] = [];
  const crossings: Crossing[] = [];
  const opens: Record<string, number> = {};
  let userActs = 0;
  let trackedMs = 0;
  let ids = 0;

  // ---- time
  const queue: { t: number; n: number; run: () => void }[] = [];
  let order = 0;
  let now = 0;
  const at = (t: number, run: () => void): void => {
    queue.push({ t: Math.max(t, now), n: order++, run });
  };
  const today = (): number => Math.max(0, Math.floor(now / DAY));

  // ---- the world, and who has seen what
  const START: Ev = { d: 'A', t: -1, landed: -1, kind: 'start' };
  const tasks = new Map<string, W>();
  for (const s of START_TASKS) {
    tasks.set(s.id, {
      id: s.id,
      projectId: s.projectId,
      parentId: s.parentId,
      subs: [],
      created: START,
      dues: s.due === undefined ? [] : [{ ev: START, to: s.due }],
      touched: -1,
    });
    if (s.parentId) tasks.get(s.parentId)!.subs.push(s.id);
  }
  const log = new Map<string, Ev[]>();
  const devs = new Map<Dev, DevState>();
  for (const d of profile.devices) {
    devs.set(d, {
      open: false,
      online: true,
      lastPull: 0,
      isDirty: false,
      wasOpenToday: false,
      uploadToken: 0,
      pushToken: 0,
      sessionToken: 0,
    });
  }
  const sees = (d: Dev, ev: Ev | undefined): boolean =>
    !!ev && (ev.d === d || ev.landed <= devs.get(d)!.lastPull);
  let lastLanding = -1;
  const dueFor = (d: Dev, w: W): number | 'time' | undefined => {
    let due: number | 'time' | undefined;
    for (const x of w.dues) if (sees(d, x.ev)) due = x.to;
    return due;
  };

  const touch = (d: Dev, entity: string, kind: string): Ev => {
    const ev: Ev = { d, t: now, landed: Infinity, kind };
    const evs = log.get(entity) ?? [];
    const unseen = evs.filter((e) => !sees(d, e));
    const latest = unseen[unseen.length - 1];
    if (latest) {
      crossings.push({
        t: now,
        entity: entity.replace(/:.*/, ''),
        kinds: [kind, latest.kind],
        devices: [d, latest.d],
        ageMs: now - latest.t,
      });
    }
    evs.push(ev);
    log.set(entity, evs);
    return ev;
  };

  // ---- syncing
  const doSync = (d: Dev, why: SyncWhy): void => {
    const dev = devs.get(d)!;
    if (!dev.online) return;
    tick(d);
    const isPush = why === 'push';
    const isIdle = (isPush || !dev.isDirty) && lastLanding <= dev.lastPull;
    events.push({ t: now, d, sync: why, ...(isIdle ? { idle: 1 as const } : {}) });
    const hadNews = dev.isDirty && !isPush;
    if (hadNews) {
      for (const evs of log.values()) {
        for (const ev of evs) if (ev.d === d && ev.landed === Infinity) ev.landed = now;
      }
      dev.isDirty = false;
      dev.uploadToken++;
      lastLanding = now;
    }
    dev.lastPull = now;
    if (hadNews && mode === 'live') {
      for (const [other, state] of devs) {
        if (other === d || !state.open || !state.online) continue;
        const token = ++state.pushToken;
        at(now + 500 + 150, () => {
          if (state.pushToken === token && state.open && state.online)
            doSync(other, 'push');
        });
      }
    }
  };
  const changed = (d: Dev): void => {
    const dev = devs.get(d)!;
    dev.isDirty = true;
    if (mode !== 'live') return;
    // Two seconds after the last change, plus the way to the server.
    const token = ++dev.uploadToken;
    at(now + 2000 + 150, () => {
      if (dev.uploadToken === token && dev.online && dev.open) doSync(d, 'change');
    });
  };

  // ---- acting
  /** Tracked time shows up on the device every second; here right before anything happens. */
  const tick = (d: Dev): void => {
    const tracking = devs.get(d)!.tracking;
    if (!tracking || now - tracking.tickedAt < 1000) return;
    const ms = Math.floor((now - tracking.tickedAt) / 1000) * 1000;
    tracking.tickedAt += ms;
    trackedMs += ms;
    events.push({ t: now, d, act: { k: 'tick', id: tracking.id, ms } });
  };
  const emit = (d: Dev, act: Act): void => {
    tick(d);
    events.push({ t: now, d, act });
  };
  const flush = (d: Dev, id: string): void => {
    emit(d, { k: 'flush' });
    const w = tasks.get(id)!;
    touch(d, `task:${id}`, 'track');
    touch(d, `session:${w.projectId}`, 'track');
    changed(d);
  };
  const FLUSH_MS = 5 * M;
  const startTracking = (d: Dev, id: string): void => {
    const dev = devs.get(d)!;
    const w = tasks.get(id)!;
    const parent = w.parentId ? tasks.get(w.parentId) : undefined;
    const plans =
      dueFor(d, w) === undefined && !(parent && dueFor(d, parent) === today());
    emit(d, { k: 'start', id, plans });
    if (plans) {
      w.dues.push({ ev: touch(d, `task:${id}`, 'plan'), to: today() });
      changed(d);
    }
    w.touched = now;
    const token = (dev.tracking?.token ?? 0) + 1 + Math.floor(random() * 1e6);
    dev.tracking = { id, tickedAt: now, token };
    const loop = (): void => {
      if (dev.tracking?.token !== token) return;
      tick(d);
      flush(d, id);
      at(now + FLUSH_MS, loop);
    };
    at(now + FLUSH_MS, loop);
  };
  const stopTracking = (d: Dev): void => {
    const dev = devs.get(d)!;
    if (!dev.tracking) return;
    tick(d);
    const { id } = dev.tracking;
    dev.tracking = undefined;
    flush(d, id);
  };

  /** Finished, or not in the list any more, unless it came back from the archive since. */
  const isSo = (d: Dev, evs: Ev[] | undefined): boolean => {
    const last = evs?.filter((e) => sees(d, e)).pop();
    return !!last && last.kind !== 'unarchive';
  };
  const isArchivedFor = (d: Dev, w: W): boolean =>
    w.gone?.filter((e) => sees(d, e)).pop()?.kind === 'archive';
  /** What another device did to these without this one knowing. */
  const looseOf = (d: Dev, ...ws: W[]): string[] =>
    ws
      .flatMap((w) => [w, ...w.subs.map((s) => tasks.get(s)!)])
      .filter((w) => log.get(`task:${w.id}`)?.some((e) => !sees(d, e)))
      .map((w) => w.id);
  /** What the crossings of a `tidy` day are about: the day itself knows nothing of them. */
  const isStaged = (w: W): boolean =>
    profileName === 'tidy' && /^s2[0-3](_|$)/.test(w.id);
  const openTasks = (d: Dev): W[] =>
    [...tasks.values()].filter(
      (w) => sees(d, w.created) && !isStaged(w) && !isSo(d, w.dones) && !isSo(d, w.gone),
    );
  const isLeaf = (w: W): boolean => w.subs.length === 0;
  const target = (d: Dev, isOk: (w: W) => boolean = () => true): W | undefined => {
    const all = openTasks(d).filter(isOk);
    const planned = all.filter((w) => dueFor(d, w) === today());
    const recent = all.filter((w) => w.touched >= 0 && now - w.touched < 45 * M);
    const roll = random();
    return (
      (roll < 0.6 ? pick(planned) : roll < 0.85 ? pick(recent) : undefined) ?? pick(all)
    );
  };

  const userAct = (d: Dev, mix: [string, number][]): void => {
    const total = mix.reduce((sum, [, w]) => sum + w, 0);
    for (let attempt = 0; attempt < 4; attempt++) {
      let roll = random() * total;
      const kind = mix.find(([, w]) => (roll -= w) < 0)![0];
      if (runKind(d, kind)) {
        userActs++;
        return;
      }
    }
  };
  const trackedElsewhere = (d: Dev): W | undefined => {
    for (const [other, state] of devs) {
      if (other !== d && state.tracking) return tasks.get(state.tracking.id);
    }
    return undefined;
  };

  const runKind = (d: Dev, kind: string): boolean => {
    const same =
      d !== 'A' && random() < profile.pSameTask ? trackedElsewhere(d) : undefined;
    const choose = (isOk?: (w: W) => boolean): W | undefined =>
      same && (!isOk || isOk(same)) && openTasks(d).includes(same)
        ? same
        : target(d, isOk);
    const write = (w: W, what: string, act: Act): boolean => {
      emit(d, act);
      w.touched = now;
      touch(d, `task:${w.id}`, what);
      changed(d);
      return true;
    };
    switch (kind) {
      case 'add': {
        const id = `${d.toLowerCase()}${++ids}`;
        const due = random() < 0.5 ? 0 : random() < 0.3 ? 1 : undefined;
        const projectId = random() < 0.5 ? 'INBOX_PROJECT' : pick(PROJECTS)!;
        const tagIds = random() < 0.15 ? [pick(TAGS)!] : [];
        emit(d, {
          k: 'add',
          id,
          title: words(random, 4),
          projectId,
          ...(due === undefined ? {} : { due }),
          tagIds,
          bottom: random() < 0.3,
        });
        const w: W = { id, projectId, subs: [], created: START, dues: [], touched: now };
        w.created = touch(d, `task:${id}`, 'add');
        if (due !== undefined) w.dues.push({ ev: w.created, to: today() + due });
        tasks.set(id, w);
        changed(d);
        return true;
      }
      case 'sub': {
        // Not under a task with tracked time of its own: that moves the time.
        const w = choose((x) => !x.parentId && x.subs.length > 0) ?? undefined;
        if (!w) return false;
        const id = `${d.toLowerCase()}${++ids}`;
        emit(d, { k: 'sub', id, title: words(random, 3), parentId: w.id });
        const child: W = {
          id,
          projectId: w.projectId,
          parentId: w.id,
          subs: [],
          created: START,
          dues: [],
          touched: now,
        };
        child.created = touch(d, `task:${id}`, 'add');
        touch(d, `task:${w.id}`, 'sub');
        tasks.set(id, child);
        w.subs.push(id);
        changed(d);
        return true;
      }
      case 'done': {
        const w = choose((x) => x.subs.every((s) => !!tasks.get(s)!.dones));
        if (!w) return false;
        const dev = devs.get(d)!;
        const isTracked = dev.tracking?.id === w.id;
        write(w, 'done', { k: 'done', id: w.id, isDone: true });
        (w.dones ??= []).push(log.get(`task:${w.id}`)!.slice(-1)[0]);
        if (isTracked) {
          dev.tracking = undefined;
          flush(d, w.id);
        }
        return true;
      }
      case 'rename': {
        const w = choose();
        return (
          !!w &&
          write(w, 'title', {
            k: 'set',
            id: w.id,
            what: 'title',
            value: words(random, 5),
          })
        );
      }
      case 'notes': {
        const w = choose();
        const n = random() < 0.1 ? 300 : 10 + Math.floor(random() * 50);
        return (
          !!w &&
          write(w, 'notes', {
            k: 'set',
            id: w.id,
            what: 'notes',
            value: words(random, n),
          })
        );
      }
      case 'estimate': {
        const w = choose(isLeaf);
        const value = 15 * M * (1 + Math.floor(random() * 8));
        return (
          !!w && write(w, 'estimate', { k: 'set', id: w.id, what: 'estimate', value })
        );
      }
      case 'tags': {
        const w = choose((x) => !x.parentId);
        return (
          !!w &&
          write(w, 'tags', { k: 'set', id: w.id, what: 'tags', value: pick(TAGS)! })
        );
      }
      case 'planToday': {
        const w = choose((x) => !x.parentId && dueFor(d, x) !== today());
        if (!w) return false;
        write(w, 'plan', { k: 'plan', id: w.id, day: 0 });
        w.dues.push({ ev: log.get(`task:${w.id}`)!.slice(-1)[0], to: today() });
        return true;
      }
      case 'planLater': {
        const w = choose((x) => !x.parentId);
        if (!w) return false;
        const day = random() < 0.7 ? 1 : 3;
        write(w, 'plan', { k: 'plan', id: w.id, day });
        w.dues.push({ ev: log.get(`task:${w.id}`)!.slice(-1)[0], to: today() + day });
        return true;
      }
      case 'schedule': {
        const w = choose((x) => !x.parentId);
        if (!w) return false;
        const midnight = today() * DAY;
        const hour = Math.min(
          22,
          Math.floor((now - midnight) / H) + 1 + Math.floor(random() * 3),
        );
        write(w, 'plan', { k: 'schedule', id: w.id, at: midnight + hour * H });
        w.dues.push({ ev: log.get(`task:${w.id}`)!.slice(-1)[0], to: 'time' });
        return true;
      }
      case 'move': {
        const w = choose((x) => !x.parentId);
        const projectId = pick(PROJECTS.filter((p) => p !== w?.projectId))!;
        if (!w) return false;
        w.projectId = projectId;
        for (const s of w.subs) tasks.get(s)!.projectId = projectId;
        return write(w, 'move', { k: 'move', id: w.id, projectId });
      }
      case 'reorder': {
        const isToday = random() < 0.7;
        const list = isToday ? 'TODAY' : pick(PROJECTS)!;
        const members = openTasks(d).filter(
          (x) =>
            !x.parentId && (isToday ? dueFor(d, x) === today() : x.projectId === list),
        );
        const w = pick(members);
        const after = pick(members.filter((x) => x !== w));
        if (!w || !after) return false;
        emit(d, {
          k: 'reorder',
          id: w.id,
          after: random() < 0.3 ? null : after.id,
          list,
        });
        touch(d, `order:${list}`, 'reorder');
        changed(d);
        return true;
      }
      case 'habit': {
        const id = pick(HABITS)!;
        emit(d, { k: 'habit', id });
        touch(d, `habit:${id}`, 'count');
        changed(d);
        return true;
      }
      case 'note': {
        const id = pick(NOTES)!;
        emit(d, {
          k: 'note',
          id,
          content: words(random, 30 + Math.floor(random() * 60)),
        });
        touch(d, `note:${id}`, 'note');
        changed(d);
        return true;
      }
      case 'noteAdd': {
        const id = `${d.toLowerCase()}n${++ids}`;
        emit(d, {
          k: 'noteAdd',
          id,
          content: words(random, 20),
          projectId: pick(PROJECTS)!,
        });
        touch(d, `note:${id}`, 'add');
        changed(d);
        return true;
      }
      case 'archiveOne': {
        // A subtask whose task is not in the list shows as a task of its own.
        const isMain = (x: W): boolean =>
          !x.parentId || isSo(d, tasks.get(x.parentId)!.gone);
        const w = pick(
          [...tasks.values()].filter(
            (x) =>
              sees(d, x.created) &&
              !isStaged(x) &&
              !isSo(d, x.gone) &&
              isMain(x) &&
              !x.id.startsWith('rpt_') &&
              !trackedBySomebody(x.id) &&
              x.subs.every((s) => isSo(d, tasks.get(s)!.dones)),
          ),
        );
        if (!w) return false;
        const loose = looseOf(d, w);
        if (!isSo(d, w.dones)) {
          write(w, 'done', { k: 'done', id: w.id, isDone: true });
          (w.dones ??= []).push(log.get(`task:${w.id}`)!.slice(-1)[0]);
        }
        emit(d, { k: 'archiveOne', id: w.id, loose });
        for (const x of [w, ...w.subs.map((s) => tasks.get(s)!)])
          if (sees(d, x.created))
            (x.gone ??= []).push(touch(d, `task:${x.id}`, 'archive'));
        changed(d);
        return true;
      }
      case 'unarchive': {
        const w = pick(
          [...tasks.values()].filter(
            (x) =>
              isArchivedFor(d, x) &&
              (!x.parentId || !isArchivedFor(d, tasks.get(x.parentId)!)),
          ),
        );
        if (!w) return false;
        emit(d, { k: 'unarchive', id: w.id, loose: looseOf(d, w) });
        for (const x of [w, ...w.subs.map((s) => tasks.get(s)!)])
          if (sees(d, x.created))
            (x.gone ??= []).push(touch(d, `task:${x.id}`, 'unarchive'));
        (w.dones ??= []).push(w.gone!.slice(-1)[0]);
        changed(d);
        return true;
      }
      case 'nest': {
        const isFree = (x: W): boolean =>
          !x.parentId && !x.id.startsWith('rpt_') && !trackedBySomebody(x.id);
        const w = choose((x) => isFree(x) && !x.subs.length);
        const into = choose((x) => isFree(x) && x !== w);
        if (!w || !into) return false;
        nest(d, w, into);
        return true;
      }
      case 'slip': {
        emit(d, { k: 'habit', id: AVOIDED });
        touch(d, `habit:${AVOIDED}`, 'count');
        changed(d);
        return true;
      }
      case 'delete': {
        const w = choose(
          (x) => !x.parentId && !x.subs.length && !trackedBySomebody(x.id),
        );
        if (!w) return false;
        write(w, 'delete', { k: 'delete', id: w.id });
        (w.gone ??= []).push(log.get(`task:${w.id}`)!.slice(-1)[0]);
        return true;
      }
    }
    return false;
  };
  const nest = (d: Dev, w: W, into: W): void => {
    emit(d, {
      k: 'nest',
      id: w.id,
      parentId: into.id,
      loose: looseOf(d, w, into),
    });
    touch(d, `task:${w.id}`, 'nest');
    touch(d, `task:${into.id}`, 'nest');
    w.parentId = into.id;
    into.subs.push(w.id);
    changed(d);
  };
  const trackedBySomebody = (id: string): boolean =>
    [...devs.values()].some((x) => x.tracking?.id === id);

  const DESKTOP: [string, number][] = [
    ['add', 22],
    ['done', 20],
    ['planToday', 7],
    ['planLater', 7],
    ['rename', 6],
    ['notes', 11],
    ['sub', 6],
    ['estimate', 6],
    ['tags', 3],
    ['move', 4],
    ['reorder', 5],
    ['schedule', 3],
    ['note', 2],
    ['noteAdd', 1],
    ['delete', 2],
    ['habit', 2],
  ];
  const PHONE: [string, number][] = [
    ['add', 30],
    ['done', 27],
    ['habit', 18],
    ['planToday', 5],
    ['planLater', 4],
    ['notes', 6],
    ['rename', 4],
    ['schedule', 3],
    ['reorder', 2],
    ['note', 1],
    ['delete', 1],
  ];

  // ---- opening and closing a device
  const openDevice = (d: Dev, isCold: boolean): void => {
    const dev = devs.get(d)!;
    dev.open = true;
    opens[d] = (opens[d] ?? 0) + 1;
    const isFirst = !dev.wasOpenToday;
    dev.wasOpenToday = true;
    if (isCold || isFirst) {
      events.push({
        t: now,
        d,
        ...(isCold ? { restart: 1 as const } : {}),
        ...(isFirst ? { day: 1 as const } : {}),
      });
    }
    const session = ++dev.sessionToken;
    const isHere = (): boolean => dev.open && dev.sessionToken === session;
    const syncedAt = now + 700 + random() * 1800;
    if (dev.online) {
      at(syncedAt, () => {
        if (isHere()) doSync(d, 'open');
      });
      if (mode === 'poll') {
        const loop = (): void => {
          if (!isHere()) return;
          doSync(d, 'poll');
          at(now + M, loop);
        };
        at(syncedAt + M, loop);
      }
    }
    if (isFirst) {
      // The day change adds today's repeating tasks once the first sync is through.
      at(dev.online ? syncedAt + 1000 : now + 4000, () => {
        emit(d, { k: 'morning' });
        for (const r of REPEATS) {
          const id = `rpt_${r}${today() ? `@${today()}` : ''}`;
          const known = tasks.get(id);
          if (known && sees(d, known.created)) continue;
          const ev = touch(d, `task:${id}`, 'repeat');
          touch(d, `repeat:${r}`, 'repeat');
          if (!known) {
            tasks.set(id, {
              id,
              projectId: 'pWork',
              subs: [],
              created: ev,
              dues: [{ ev, to: today() }],
              touched: now,
            });
          }
          changed(d);
        }
      });
    }
  };
  const closeDevice = (d: Dev): void => {
    const dev = devs.get(d)!;
    if (d !== 'A') stopTracking(d);
    if (dev.isDirty && dev.online) doSync(d, 'close');
    dev.open = false;
    dev.sessionToken++;
  };

  // ---- the plan of the day
  const nDays = profile.days ?? 1;
  const goneFor = profile.phoneGone ? int(profile.phoneGone) : 0;
  const goneFrom = goneFor ? int([1, nDays - 1 - goneFor]) : 0;
  const isPhoneGone = (day: number): boolean =>
    day >= goneFrom && day < goneFrom + goneFor;
  const planDay = (day: number): void => {
    const midnight = day * DAY;
    const deskStart = midnight + 8 * H + between([0, 90 * M]);
    const lunch = midnight + 12 * H + between([0, 45 * M]);
    const lunchEnd = lunch + between([30 * M, 60 * M]);
    const deskEnd = midnight + 17 * H + between([-45 * M, 90 * M]);

    // Phone sessions, none overlapping; the person is not at the desktop meanwhile.
    const sessions: { d: Dev; from: number; to: number; isOnline: boolean }[] = [];
    for (const d of profile.devices) {
      if (d === 'A') continue;
      const n = d === 'B' ? int(profile.phoneOpens) : int([1, 4]);
      for (let i = 0; i < n; i++) {
        const from = midnight + between([7 * H, 22.5 * H]);
        const to = from + between([20_000, 4 * M]);
        if (sessions.some((s) => from < s.to + 10_000 && to > s.from - 10_000)) continue;
        const isOnline = random() >= profile.pPhoneOffline && !isPhoneGone(day);
        sessions.push({ d, from, to, isOnline });
      }
    }
    const isAway = (t: number): boolean =>
      sessions.some((s) => t > s.from - 5000 && t < s.to + 5000);
    const atDesk = (t: number): boolean =>
      t > deskStart + 8000 &&
      t < deskEnd &&
      !(t > lunch - 1000 && t < lunchEnd + 8000) &&
      !isAway(t);

    if (day)
      at(midnight, () => {
        for (const dev of devs.values()) dev.wasOpenToday = false;
      });
    const hasDesk = day % 7 < 5;
    if (hasDesk) {
      at(deskStart, () => openDevice('A', random() < 0.5));
      at(lunch, () => {
        stopTracking('A');
        closeDevice('A');
      });
      at(lunchEnd, () => openDevice('A', false));

      if (random() < profile.pDesktopOffline) {
        const from = between([deskStart + 30 * M, deskEnd - 90 * M]);
        const to = from + between([45 * M, 100 * M]);
        const dev = devs.get('A')!;
        at(from, () => {
          dev.online = false;
        });
        at(to, () => {
          dev.online = true;
          if (dev.open) doSync('A', 'online');
        });
      }

      // Desktop actions: half of them in three bursts (planning, midday, wrapping up).
      const nDesk = int(profile.desktopActs);
      const bursts = [deskStart + 10 * M, lunchEnd + 5 * M, deskEnd - 15 * M];
      for (let i = 0; i < nDesk; i++) {
        let t = 0;
        for (let attempt = 0; attempt < 20; attempt++) {
          t =
            random() < 0.5
              ? pick(bursts)! + between([0, 4 * M])
              : between([deskStart + 10_000, deskEnd - 16 * M]);
          if (atDesk(t)) break;
          t = 0;
        }
        if (t) at(t, () => userAct('A', [...DESKTOP, ...(profile.extra ?? [])]));
      }

      // Tracking sessions on the desktop.
      let toTrack = between(profile.trackedMin) * M;
      for (
        let t = deskStart + between([12 * M, 30 * M]);
        toTrack > 0 && t < deskEnd - 20 * M;
      ) {
        const length = Math.min(toTrack, between([12 * M, 55 * M]));
        if (t + length > lunch && t < lunchEnd) {
          t = lunchEnd + between([1 * M, 15 * M]);
          continue;
        }
        const from = t;
        const to = Math.min(from + length, deskEnd - 1 * M);
        at(from, () => {
          const w = target('A', (x) => isLeaf(x));
          if (w) startTracking('A', w.id);
        });
        at(to, () => {
          const tracked = devs.get('A')!.tracking;
          if (!tracked) return;
          const w = tasks.get(tracked.id)!;
          // Half of the time the task is finished with it.
          if (random() < 0.5 && !isAway(now)) {
            emit('A', { k: 'done', id: w.id, isDone: true });
            (w.dones ??= []).push(touch('A', `task:${w.id}`, 'done'));
            w.touched = now;
            userActs++;
            devs.get('A')!.tracking = undefined;
            flush('A', w.id);
          } else stopTracking('A');
        });
        toTrack -= to - from;
        t = to + between([10_000, 25 * M]);
      }
    }
    for (const s of sessions) {
      at(s.from, () => {
        devs.get(s.d)!.online = s.isOnline;
        openDevice(s.d, random() < 0.4);
      });
      const n = int(profile.phoneActs);
      const isQuick = random() < profile.pQuickTap;
      for (let i = 0; i < n; i++) {
        const t =
          i === 0 && isQuick
            ? s.from + between([600, 2600])
            : between([s.from + 3000, Math.max(s.from + 3500, s.to - 1000)]);
        at(t, () =>
          userAct(s.d, [...(s.d === 'B' ? PHONE : DESKTOP), ...(profile.extra ?? [])]),
        );
      }
      // One phone session in fifteen tracks something, if nothing else does.
      if (profile.trackedMin[1] > 0 && random() < 1 / 15) {
        at(s.from + 5000, () => {
          if (trackedElsewhere(s.d)) return;
          const w = target(s.d, isLeaf);
          if (w) startTracking(s.d, w.id);
        });
      }
      at(s.to, () => closeDevice(s.d));
    }

    if (!hasDesk) return;
    // Wrapping up: archive what is done, plan a little for tomorrow.
    at(deskEnd - 60_000, () => {
      stopTracking('A');
      const isDoneHere = (w: W): boolean => isSo('A', w.dones) && !isSo('A', w.gone);
      const done = [...tasks.values()].filter(
        (w) =>
          !w.parentId && isDoneHere(w) && w.subs.every((s) => isDoneHere(tasks.get(s)!)),
      );
      if (done.length && random() < 0.8) {
        emit('A', { k: 'archive', ids: done.map((w) => w.id) });
        for (const w of done) {
          for (const x of [w, ...w.subs.map((s) => tasks.get(s)!)]) {
            (x.gone ??= []).push(touch('A', `task:${x.id}`, 'archive'));
          }
        }
        userActs++;
        changed('A');
      }
    });
    for (let i = 0; i < 3; i++) {
      at(deskEnd - 40_000 + i * 8000, () => {
        if (random() < 0.6 && runKind('A', 'planLater')) userActs++;
      });
    }
    at(deskEnd, () => closeDevice('A'));
  };
  for (let day = 0; day < nDays; day++) planDay(day);

  // At night everything comes online once more, so what is left is not just late.
  const night = (nDays - 1) * DAY + 23 * H;
  at(night, () => {
    for (const round of [0, 1, 2]) {
      profile.devices.forEach((d, i) => {
        at(night + 60_000 * (1 + round * 5 + i), () => {
          const dev = devs.get(d)!;
          if (!dev.wasOpenToday) events.push({ t: now, d, day: 1 });
          dev.wasOpenToday = true;
          dev.online = true;
          doSync(d, 'end');
        });
      });
    }
  });

  while (queue.length) {
    let next = 0;
    for (let i = 1; i < queue.length; i++) {
      if (
        queue[i].t < queue[next].t ||
        (queue[i].t === queue[next].t && queue[i].n < queue[next].n)
      )
        next = i;
    }
    const [entry] = queue.splice(next, 1);
    now = entry.t;
    entry.run();
  }
  if (profileName === 'ahead') {
    // Only this device has synced since; the others see it on the day itself.
    events.unshift(
      { t: -H, d: 'A', act: { k: 'ahead', id: 'rpt_rMail' } },
      { t: -H + 2000, d: 'A', sync: 'change' },
    );
  }
  /** The phone did something offline the evening before; the desktop acts before it knows. */
  const eveningThenMorning = (evening: Act, ...morning: Act[]): void => {
    const t = events.find((e) => e.d === 'A' && e.sync)!.t + 30_000;
    const next = events.findIndex((e) => e.t > t);
    const acts = morning.map((act, i): DayEvent => ({ t: t + i * 1000, d: 'A', act }));
    events.splice(next, 0, ...acts, { t: t + 5000, d: 'A', sync: 'change' });
    events.unshift({ t: -H, d: 'B', act: evening });
  };
  if (profileName === 'tidy') {
    const [x, y] = ['s22', 's23'];
    const loose = [x, y];
    if (seed % 4 === 0)
      eveningThenMorning(
        { k: 'nest', id: x, parentId: y },
        { k: 'nest', id: y, parentId: x, loose },
      );
    if (seed % 4 === 1) {
      const id = 'n_sub';
      eveningThenMorning(
        { k: 'sub', id, title: 'new subtask', parentId: x },
        { k: 'archiveOne', id: x, loose: [x, id] },
      );
      events.push(
        { t: night - 60_000, d: 'B', sync: 'end' },
        { t: night - 50_000, d: 'B', act: { k: 'archiveOne', id, loose: [x, id] } },
      );
    }
    if (seed % 4 === 2) {
      eveningThenMorning(
        { k: 'set', id: 's20_1', what: 'title', value: 'renamed offline' },
        { k: 'archiveOne', id: 's20', loose: [] },
      );
      events.push(
        { t: night - 60_000, d: 'B', sync: 'end' },
        { t: night - 50_000, d: 'B', act: { k: 'unarchive', id: 's20', loose: [] } },
      );
    }
    events.sort((a, b) => a.t - b.t);
    for (const e of events) if (e.t > night - H) delete e.idle;
  }
  if (profileName === 'evening') {
    const id = `s${22 + (seed % 12)}`;
    eveningThenMorning({ k: 'plan', id, day: 3 }, { k: 'start', id });
  }
  const kept: string[] = [];
  if (profileName === 'restore') {
    const insert = (after: number, ...added: DayEvent[]): void => {
      const next = events.findIndex((e) => e.t > after);
      events.splice(next, 0, ...added);
    };
    // A backup holds what its device knows, so both have to know the same at this moment.
    const start = events.find((e) => e.d === 'A' && e.sync)!.t + 5000;
    insert(
      start,
      { t: start - 3000, d: 'B', sync: 'change' },
      { t: start - 2000, d: 'A', sync: 'change' },
      { t: start, d: 'A', act: { k: 'backup' } },
    );
    const opened = events.filter((e) => e.d === 'A' && e.sync === 'open').pop()!.t;
    const closed = events.filter((e) => e.d === 'A' && e.t < 23 * H).pop()!.t;
    const back = seed % 2 ? closed + 1000 : opened + 5000;
    insert(
      back,
      { t: back, d: 'A', act: { k: 'restore' } },
      { t: back + 3000, d: 'A', sync: 'change' },
    );
    events.sort((x, y) => x.t - y.t);
    // Nobody planned for this when working out which syncs have nothing to do.
    for (const e of events) if (e.t > back) delete e.idle;
    const isBefore = (e: DayEvent): boolean => e.d === 'B' && e.t < back;
    const seen = events.filter((e) => isBefore(e) && e.sync).pop()?.t ?? 0;
    for (const e of events)
      if (isBefore(e) && e.t > seen && (e.act?.k === 'add' || e.act?.k === 'sub'))
        kept.push(e.act.id);
  }
  if (profileName === 'subtask') {
    eveningThenMorning(
      seed % 2
        ? { k: 'sub', id: 'n_sub', title: 'new subtask', parentId: 's20' }
        : { k: 'delete', id: 's20_1' },
      { k: 'done', id: 's20', isDone: true },
      { k: 'archive', ids: ['s20'], unseen: seed % 2 ? ['n_sub'] : [] },
    );
  }
  return {
    seed,
    profile: profileName,
    mode,
    events,
    crossings,
    userActs,
    trackedMs,
    opens,
    ...(kept.length ? { kept } : {}),
  };
};
