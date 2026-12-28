/** Random days, the same for the same number. Names stand for what had that title first. */
export type Act = [string, Record<string, any>];
export interface Day {
  setup: Act[];
  /** Done on the phone without a connection, right before it is closed. */
  person: Act[];
  /** What the assistant does while all is closed, and how many days pass before each. */
  helper: { act: Act; days: number }[];
  /** Days until the first app opens. */
  daysAfter: number;
  isPhoneFirst: boolean;
}

const HOUR = 3_600_000;
const random = (seed: number): (() => number) => {
  let a = seed * 2654435761;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const dayOf = (seed: number): Day => {
  const next = random(seed);
  const int = (n: number): number => Math.floor(next() * n);
  const pick = <X>(list: X[]): X => list[int(list.length)];
  const is = (p: number): boolean => next() < p;
  let count = 0;
  const name = (what: string): string => `${what}${++count}`;

  interface T {
    parent?: string;
    subs: string[];
    project?: string;
    isRepeating?: boolean;
  }
  const live = new Map<string, T>();
  const archived = new Map<string, T>();
  const projects = ['Home', 'Work', 'Garden'];
  const tags = ['red', 'blue'];
  const notes = ['note'];
  const setup: Act[] = [
    ...projects.map((title): Act => ['change_project', { title }]),
    ...tags.map((title): Act => ['change_tag', { title }]),
    ['notes', { content: 'note', projectId: '#Home' }],
  ];
  const add = (title: string, t: Partial<T> = {}): void => {
    live.set(title, { subs: [], ...t });
    if (t.parent) live.get(t.parent)!.subs.push(title);
  };
  const first = Array.from({ length: 10 }, () => {
    const title = name('t');
    const project = pick([...projects, undefined]);
    add(title, { project });
    return {
      title,
      ...(project ? { projectId: `#${project}` } : {}),
      ...(is(0.4) ? { dueDay: pick(['@today', '@tomorrow', '@yesterday']) } : {}),
      ...(is(0.3) ? { tagIds: [`#${pick(tags)}`] } : {}),
      ...(is(0.3) ? { notes: `n ${title}` } : {}),
    };
  });
  setup.push(['create_tasks', { tasks: first }]);
  for (const parent of ['t1', 't2']) {
    const subs = [name('s'), name('s')];
    subs.forEach((s) => add(s, { parent, project: live.get(parent)!.project }));
    setup.push([
      'create_tasks',
      { tasks: subs.map((title) => ({ title, parentId: `#${parent}` })) },
    ]);
  }
  for (const title of ['t9', 't10']) {
    archived.set(title, live.get(title)!);
    live.delete(title);
  }
  setup.push(['archive_tasks', { ids: ['#t9', '#t10'] }]);
  const hasRepeating = is(0.6);
  if (hasRepeating) {
    setup.push(
      ['create_tasks', { tasks: [{ title: 'daily' }] }],
      [
        'repeating_tasks',
        { settings: { taskId: '#daily', quickSetting: 'DAILY', startDate: '@today' } },
      ],
      ['age_repeating', { id: '#repeat', day: '@yesterday', task: '#daily' }],
    );
  }

  const gone = new Set<string>();
  const act = (isHelper: boolean): Act => {
    const names = [...live.keys()];
    const tops = names.filter((n) => !live.get(n)!.parent);
    const title = pick(names);
    const edit = (n: string): Record<string, unknown> => {
      const t = live.get(n)!;
      return {
        id: `#${n}`,
        ...pick<() => object>([
          () => ({ isDone: is(0.8) }),
          () => ({ notes: `${isHelper ? 'h' : 'p'} ${name('n')}` }),
          () => ({ title: `${n} ${isHelper ? 'renamed' : 'new'} ${count}` }),
          () => ({ dueDay: pick(['@today', '@tomorrow', null]) }),
          () => ({ deadlineDay: pick(['@today', '@tomorrow']) }),
          () => ({ tagIds: is(0.3) ? [] : [`#${pick(tags)}`] }),
          () => (t.subs.length ? { isDone: true } : { timeEstimate: HOUR }),
          () => {
            if (t.parent || t.isRepeating) return { notes: 'moved' };
            t.project = pick(projects);
            for (const s of t.subs) live.get(s)!.project = t.project;
            return { projectId: `#${t.project}` };
          },
        ])(),
      };
    };
    const drop = (n: string, to?: Map<string, T>): void => {
      const t = live.get(n)!;
      for (const x of [n, ...t.subs]) {
        to?.set(x, live.get(x)!);
        live.delete(x);
      }
      if (t.parent) {
        const parent = live.get(t.parent);
        if (parent) parent.subs = parent.subs.filter((s) => s !== n);
      }
    };
    const some = <X>(list: X[], n: number): X[] => [
      ...new Set(Array.from({ length: n }, () => pick(list))),
    ];
    const what = next();
    if (what < 0.24) {
      const tasks = Array.from({ length: 1 + int(3) }, () => {
        const project = pick(projects);
        const t = name(isHelper ? 'h' : 'p');
        add(t, { project });
        return {
          title: t,
          projectId: `#${project}`,
          ...(is(0.4) ? { dueDay: pick(['@today', '@tomorrow']) } : {}),
          ...(is(0.3) ? { notes: `n ${t}`, tagIds: [`#${pick(tags)}`] } : {}),
        };
      });
      return ['create_tasks', { tasks }];
    }
    if (what < 0.3) {
      const parent = pick(tops);
      const t = name(isHelper ? 'hs' : 'ps');
      add(t, { parent, project: live.get(parent)!.project });
      return ['create_tasks', { tasks: [{ title: t, parentId: `#${parent}` }] }];
    }
    if (what < 0.58) return ['edit_tasks', { tasks: some(names, 1 + int(4)).map(edit) }];
    if (what < 0.66) {
      const t = pick(names.filter((n) => !live.get(n)!.subs.length));
      return [
        'track_time',
        { id: `#${t}`, duration: HOUR * (1 + int(3)), isSet: is(0.3) },
      ];
    }
    if (what < 0.74 && tops.length > 4) {
      const n = pick(tops);
      drop(n, archived);
      return ['archive_tasks', { ids: [`#${n}`] }];
    }
    if (what < 0.8 && archived.size) {
      const n = pick([...archived.keys()].filter((x) => !archived.get(x)!.parent));
      const t = archived.get(n)!;
      if (!gone.has(t.project ?? '')) {
        for (const x of [n, ...t.subs]) {
          live.set(x, archived.get(x)!);
          archived.delete(x);
        }
        return ['restore_tasks', { ids: [`#${n}`] }];
      }
    }
    if (what < 0.86 && names.length > 6) {
      drop(title);
      return ['delete_tasks', { ids: [`#${title}`] }];
    }
    if (what < 0.9)
      return is(0.5) || notes.length < 2
        ? ((): Act => {
            const content = name('note');
            notes.push(content);
            return ['notes', { content, projectId: `#${pick(projects)}` }];
          })()
        : ['notes', { id: `#${notes[1]}`, content: `changed ${name('c')}` }];
    if (what < 0.93) {
      const tag = name('tag');
      tags.push(tag);
      return ['change_tag', { title: tag }];
    }
    if (what < 0.96) {
      const project = name('project');
      projects.push(project);
      return ['change_project', { title: project }];
    }
    if (isHelper && what < 0.98 && hasRepeating)
      return ['edit_tasks', { tasks: [{ id: '#its task today', isDone: true }] }];
    return ['change_project', { id: '#Garden', title: `Garden ${count}` }];
  };

  const person = Array.from({ length: is(0.6) ? 1 + int(4) : 0 }, () => act(false));
  // What the person has just deleted offline is still there for the assistant.
  const helper = Array.from({ length: 6 + int(8) }, () => ({
    act: act(true),
    days: is(0.12) ? 1 : 0,
  }));
  return { setup, person, helper, daysAfter: pick([0, 1, 1, 3]), isPhoneFirst: is(0.5) };
};
