// What a person can see on a device, with the names of the script instead of ids, and how
// two of these differ. The order of lists and the start and end of work don't count.
const MIN = 60_000;
const round = (ms) => Math.round((ms ?? 0) / MIN);
const pad = (n) => String(n).padStart(2, '0');
const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * @param s the app's state with its archives
 * @param ids name -> id
 * @param firstDay the first day that is played, ms at midnight
 */
export const look = (s, ids, firstDay) => {
  const nameOf = new Map(Object.entries(ids).map(([name, id]) => [id, name]));
  nameOf.set('INBOX_PROJECT', 'Inbox').set('TODAY', 'Today');
  const start = new Date(firstDay).setHours(12, 0, 0, 0);
  /** Days are counted from the first one that is played. */
  const day = (str) =>
    str
      ? `day ${Math.round((new Date(`${str}T12:00:00`).getTime() - start) / 86_400_000)}`
      : '';
  const time = (ms) => {
    if (!ms) return '';
    const d = new Date(ms);
    return `${day(dayOf(d))} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const project = (id) => nameOf.get(id) ?? s.project.entities[id]?.title ?? `? ${id}`;
  const tag = (id) => nameOf.get(id) ?? s.tag.entities[id]?.title ?? '';
  const seen = {};
  const put = (kind, name, fields) => {
    let key = `${kind} ${name}`;
    for (let i = 2; seen[key]; i++) key = `${kind} ${name} (${i})`;
    seen[key] = fields;
  };

  const all = {};
  for (const [where, adapter] of [
    ['list', s.task],
    ['archive', s.archiveYoung.task],
    ['archive', s.archiveOld.task],
  ])
    for (const id of adapter.ids) {
      const t = adapter.entities[id];
      if (!t)
        seen[`broken ${nameOf.get(id) ?? id}`] = {
          what: `no task behind an id in the ${where}`,
        };
      else if (all[id])
        seen[`broken ${nameOf.get(id) ?? t.title}`] = {
          what: 'is in the list and in the archive',
        };
      else all[id] = { ...t, where };
    }
  const named = (id) => {
    if (nameOf.has(id)) return nameOf.get(id);
    // In a filled account many have the same title, and which one comes first doesn't count.
    if (id.startsWith('filled-')) return id;
    const t = all[id];
    const copy = /^rpt_(.+)_(\d{4}-\d\d-\d\d)$/.exec(id);
    if (copy) return `${nameOf.get(copy[1]) ?? '?'} of ${day(copy[2])}`;
    return `"${t?.title ?? id}"${t?.projectId ? ` in ${project(t.projectId)}` : ''}`;
  };
  const sectionOf = (id) =>
    s.section.ids
      .map((x) => s.section.entities[x])
      // As the lists show it: a section only shows tasks of its own project or of today.
      .filter(
        (x) =>
          x.taskIds.includes(id) &&
          (x.contextId === 'TODAY' || x.contextId === all[id].projectId),
      )
      .map((x) => nameOf.get(x.id) ?? x.title)
      .sort()
      .join();
  for (const id in all) {
    const t = all[id];
    const isArchived = t.where === 'archive';
    const parent = t.parentId ? all[t.parentId] : undefined;
    const p = s.project.entities[t.projectId];
    // Where somebody would find it. Without this a task can be there and never shown.
    const place = isArchived
      ? 'archive'
      : parent
        ? parent.where === 'archive' || !parent.subTaskIds.includes(id)
          ? 'NOWHERE'
          : 'under its parent'
        : t.parentId
          ? 'NOWHERE'
          : p?.taskIds.includes(id)
            ? 'list'
            : p?.backlogTaskIds.includes(id)
              ? 'backlog'
              : 'NOWHERE';
    put('task', named(id), {
      title: t.title,
      place,
      isDone: !!t.isDone,
      project: project(t.projectId),
      parent: t.parentId ? (all[t.parentId] ? named(t.parentId) : 'MISSING') : '',
      notes: t.notes ?? '',
      tags: (t.tagIds ?? []).map(tag).filter(Boolean).sort().join(),
      // The archive drops the plan.
      due: isArchived ? '' : t.dueWithTime ? time(t.dueWithTime) : day(t.dueDay),
      remind: isArchived || t.isDone ? '' : time(t.remindAt),
      deadline: day(t.deadlineDay),
      // A parent's estimate is worked out from its subtasks.
      estimate: t.subTaskIds.length ? '' : round(t.timeEstimate),
      time: Object.entries(t.timeSpentOnDay ?? {})
        .filter(([, ms]) => round(ms))
        .sort()
        .map(([d, ms]) => `${day(d)}: ${round(ms)}`)
        .join(', '),
      links: (t.attachments ?? [])
        .map((a) => a.title)
        .sort()
        .join(),
      repeats: t.repeatCfgId ? (nameOf.get(t.repeatCfgId) ?? '?') : '',
      section: isArchived ? '' : sectionOf(id),
      issue: t.issueId ?? '',
    });
  }
  for (const id of s.project.ids) {
    const x = s.project.entities[id];
    for (const taskId of [...x.taskIds, ...x.backlogTaskIds])
      if (all[taskId]?.where !== 'list')
        seen[`broken ${project(id)}`] = {
          what: `lists ${nameOf.get(taskId) ?? taskId}, which isn't there`,
        };
    put('project', project(id), {
      title: x.title,
      isArchived: !!x.isArchived,
      isDone: !!x.isDone,
      isHidden: !!x.isHiddenFromMenu,
      color: x.theme?.primary ?? '',
    });
  }
  for (const id of s.tag.ids)
    if (!['TODAY', 'KANBAN_IN_PROGRESS', 'EM_URGENT', 'EM_IMPORTANT'].includes(id))
      put('tag', tag(id), {
        title: s.tag.entities[id].title,
        color: s.tag.entities[id].color ?? '',
      });
  for (const id of s.note.ids) {
    const n = s.note.entities[id];
    const isListed =
      !n.projectId || s.project.entities[n.projectId]?.noteIds.includes(id);
    put('note', nameOf.get(id) ?? `"${n.content.slice(0, 40)}"`, {
      text: n.content,
      project: n.projectId ? project(n.projectId) : '',
      isPinned: !!n.isPinnedToToday,
      place: isListed ? 'shown' : 'NOWHERE',
    });
  }
  for (const id of s.section.ids) {
    const x = s.section.entities[id];
    put('section', nameOf.get(id) ?? x.title, {
      title: x.title,
      in: project(x.contextId),
    });
  }
  for (const id of s.simpleCounter.ids) {
    const h = s.simpleCounter.entities[id];
    if (!nameOf.has(id)) continue; // what every new app comes with
    put('habit', nameOf.get(id), {
      title: h.title,
      isEnabled: h.isEnabled,
      goal: h.streakMinValue ?? '',
      count: Object.entries(h.countOnDay ?? {})
        .filter(([, n]) => n || h.streakDirection === 'avoid')
        .sort()
        .map(([d, n]) => `${day(d)}: ${n}`)
        .join(', '),
    });
  }
  for (const id of s.taskRepeatCfg.ids) {
    const r = s.taskRepeatCfg.entities[id];
    put('series', nameOf.get(id) ?? `"${r.title}" in ${project(r.projectId)}`, {
      title: r.title,
      project: project(r.projectId),
      time: r.startTime ?? '',
      isPaused: !!r.isPaused,
      every: `${r.repeatEvery} ${r.repeatCycle}`,
      skipped: (r.deletedInstanceDates ?? []).map(day).sort().join(),
      tags: (r.tagIds ?? []).map(tag).filter(Boolean).sort().join(),
      notes: r.notes ?? '',
    });
  }
  for (const b of s.boards.boardCfgs)
    if (nameOf.has(b.id))
      put('board', nameOf.get(b.id), {
        title: b.title,
        columns: b.panels
          .map((x) => x.title)
          .sort()
          .join(),
        cards: b.panels
          .map(
            (x) =>
              `${x.title}: ${x.taskIds
                .filter((id) => all[id]?.where === 'list')
                .map(named)
                .sort()
                .join('+')}`,
          )
          .sort()
          .join('; '),
      });
  const walk = (nodes, folder) => {
    for (const n of nodes) {
      if (n.k === 'f') {
        put('folder', nameOf.get(n.id) ?? n.name, { title: n.name, in: folder });
        walk(n.children, nameOf.get(n.id) ?? n.name);
      } else if (n.k === 'p' && folder && s.project.entities[n.id])
        seen[`project ${project(n.id)}`].folder = folder;
    }
  };
  walk(s.menuTree.projectTree ?? [], '');
  for (const id of s.metric.ids) {
    const m = s.metric.entities[id];
    put('evaluation', day(id), {
      focus: (m.focusSessions ?? [])
        .map(round)
        .sort((a, b) => a - b)
        .join('+'),
      notes: m.notes ?? '',
      impact: m.impactOfWork ?? '',
      energy: m.energyCheckin ?? '',
    });
  }
  for (const id of s.issueProvider.ids) {
    const x = s.issueProvider.entities[id];
    put('calendar', nameOf.get(id) ?? id, {
      project: x.defaultProjectId ? project(x.defaultProjectId) : '',
      name: x.name ?? '',
      color: x.color ?? '',
      isEnabled: x.isEnabled,
    });
  }
  const g = s.globalConfig;
  seen['settings'] = Object.fromEntries(
    [
      'misc',
      'tasks',
      'timeTracking',
      'keyboard',
      'reminder',
      'schedule',
      'pomodoro',
      'idle',
      'takeABreak',
      'evaluation',
      'dailySummaryNote',
      'appFeatures',
    ]
      .filter((key) => g[key])
      .flatMap((key) =>
        Object.entries(g[key]).map(([k, v]) => [
          `${key}.${k}`,
          typeof v === 'object' ? JSON.stringify(v) : (v ?? ''),
        ]),
      ),
  );
  // Breaks per day. When work began and ended isn't compared.
  const pauses = {};
  for (const part of [
    s.archiveOld.timeTracking,
    s.archiveYoung.timeTracking,
    s.timeTracking,
  ])
    for (const type of ['project', 'tag'])
      for (const [ctx, days] of Object.entries(part?.[type] ?? {}))
        for (const [d, x] of Object.entries(days))
          if (x.b || x.bt)
            pauses[`${type === 'project' ? project(ctx) : tag(ctx) || ctx}, ${day(d)}`] =
              `${x.b ?? 0} for ${round(x.bt)}`;
  if (Object.keys(pauses).length) seen['breaks'] = pauses;
  return seen;
};

/** `[what, field, on this device, there]` */
export const differ = (a, b) => {
  const out = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [x, y] = [a[key], b[key]];
    if (!x || !y) {
      out.push([
        key,
        x ? 'is only here' : 'is missing here',
        x?.title ?? '',
        y?.title ?? '',
      ]);
      continue;
    }
    for (const f of new Set([...Object.keys(x), ...Object.keys(y)]))
      if ((x[f] ?? '') !== (y[f] ?? '')) out.push([key, f, x[f] ?? '', y[f] ?? '']);
  }
  return out;
};
