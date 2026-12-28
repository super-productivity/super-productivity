import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { LocalRestApiRouterService } from '../../../core/electron/local-rest-api-router.service';
import { DateService } from '../../../core/date/date.service';
import { AddTasksForTomorrowService } from '../../add-tasks-for-tomorrow/add-tasks-for-tomorrow.service';
import { TaskArchiveService } from '../../archive/task-archive.service';
import { NoteService } from '../../note/note.service';
import { INBOX_PROJECT } from '../../project/project.const';
import { ProjectService } from '../../project/project.service';
import { TODAY_TAG } from '../../tag/tag.const';
import { TagService } from '../../tag/tag.service';
import { TaskArchiveOrchestratorService } from '../task-archive-orchestrator.service';
import { Task, TaskWithSubTasks } from '../task.model';
import { TaskService } from '../task.service';
import {
  AssistantEntry as Entry,
  AssistantRequest,
  AssistantResult,
  isSameValue,
  neutralizeAutoloadMedia,
  neutralizeTitle,
  printOfEntry,
} from '@sp/sync-core';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { TaskRepeatCfgWriteService } from '../../task-repeat-cfg/task-repeat-cfg-write.service';
import { toAssistantTask } from './assistant-copy.service';
import { AssistantGuardService } from './assistant-guard.service';

type Done = AssistantResult['results'][number];
class Refused extends Error {}

/** Fields that replace each other: if the person changed one of them, all are left alone. */
const GROUPS = [
  ['dueDay', 'dueWithTime'],
  ['deadlineDay', 'deadlineWithTime'],
];

/**
 * Carries out what an assistant asked for, with the app's own local API and services.
 *
 * Two rules make it safe to do that late, or again after a crash:
 *  - What is new comes with its id, and what is already as wanted is left alone.
 *  - `was` is what the assistant saw. Where that has changed since, the person's version stays,
 *    and the assistant is told.
 * Nothing here may carry text out of the account: see AssistantGuardService.
 */
@Injectable({ providedIn: 'root' })
export class AssistantChangesService {
  private _router = inject(LocalRestApiRouterService);
  private _tasks = inject(TaskService);
  private _archive = inject(TaskArchiveService);
  private _archiver = inject(TaskArchiveOrchestratorService);
  private _projects = inject(ProjectService);
  private _tags = inject(TagService);
  private _notes = inject(NoteService);
  private _dates = inject(DateService);
  private _dayStart = inject(AddTasksForTomorrowService);
  private _repeat = inject(TaskRepeatCfgService);
  private _repeatWrite = inject(TaskRepeatCfgWriteService);
  private _guard = inject(AssistantGuardService);

  /**
   * `isAgain`: a device had this request before, and nobody knows how far it got.
   * `isElsewhere`: it was another one, which may still send what it did.
   */
  async run(
    { tool, args: given, at }: AssistantRequest,
    isAgain: boolean,
    isElsewhere: boolean,
  ): Promise<AssistantResult> {
    const args = withPlainTitles(given);
    const list = (key: string): Entry[] => args[key] as Entry[];
    switch (tool) {
      case 'create_tasks':
        return this._each(list('tasks'), (t) => this._createTask(t, at));
      case 'edit_tasks':
        return this._each(list('tasks'), (t) => this._editTask(t));
      case 'delete_tasks':
        return this._deleteTasks(list('tasks'));
      case 'archive_tasks':
        return this._archiveTasks(list('tasks'));
      case 'restore_tasks':
        return this._each(list('tasks'), async ({ id }) => {
          if (await this._task(id)) return {};
          const archived = (await this._archive.hasTask(id as string))
            ? await this._archive.getById(id as string)
            : undefined;
          if (!archived) throw new Refused('The task is not in the archive any more');
          this._assertFree(archived);
          this._assertProjectFree(archived.projectId);
          await this._ask('POST', `/tasks/${enc(id)}/restore`);
          return {};
        });
      case 'track_time':
        return this._each([args], (a) => this._trackTime(a, isAgain, isElsewhere));
      case 'change_project':
        return this._each([args], (a) => this._changeProject(a));
      case 'change_tag':
        return this._each([args], (a) => this._changeTag(a));
      case 'notes':
        return this._each([args], (a) => this._changeNote(a));
      case 'repeating_tasks':
        return this._each([args], (a) => this._changeRepeating(a, at));
      case 'start_day':
        await this._dayStart.addAllDueToday();
        return { results: [{}] };
      default:
        return { results: [{ error: 'This version of the app does not know the tool' }] };
    }
  }

  /** One entry that can't be done doesn't stop the others: what is done here can't be undone. */
  private async _each(
    list: Entry[],
    work: (entry: Entry) => Promise<Done>,
  ): Promise<AssistantResult> {
    const results: Done[] = [];
    for (const entry of list) {
      const id = entry['id'] as string;
      results.push({ id, ...(await work(entry).catch(toError)) });
    }
    return { results };
  }

  private async _ask(
    method: string,
    path: string,
    body?: unknown,
    newEntry?: { id: string; created?: number },
  ): Promise<Entry> {
    const { body: answer } = await this._router.ask(method, path, body, newEntry);
    if (!answer.ok) throw new Refused(`${answer.error.code}: ${answer.error.message}`);
    return answer.data as Entry;
  }

  private async _task(id: unknown): Promise<TaskWithSubTasks | undefined> {
    const task = await firstValueFrom(
      this._tasks.getByIdWithSubTaskData$(id as string),
    ).catch(() => undefined);
    return task?.id === id ? task : undefined;
  }

  /**
   * A repeating task that the assistant saw coming is only added when the app starts the day.
   * If that day has passed with no app open, the copy for it is made now.
   */
  private async _taskOrComing(id: unknown): Promise<TaskWithSubTasks | undefined> {
    const task = await this._task(id);
    const [, cfgId, day] = /^rpt_(.+)_(\d{4}-\d\d-\d\d)$/.exec(String(id)) ?? [];
    if (task || !cfgId || (await this._archive.hasTask(String(id)))) return task;
    await this._dayStart.addAllDueToday();
    if (!(await this._task(id)) && day < this._dates.todayStr())
      await this._repeat.addCopyOfPastOccurrence(cfgId, day);
    return this._task(id);
  }

  private _assertFree(...tasks: (Task | undefined)[]): void {
    for (const task of tasks) {
      const reason = task && this._guard.whyFixed(task);
      if (reason) throw new Refused(`Not done. ${reason}`);
    }
  }
  private _assertProjectFree(projectId: unknown): void {
    const reason = this._guard.whyProjectFixed(projectId as string);
    if (reason) throw new Refused(`Not done. ${reason}`);
  }
  /** Where a plan would go into a calendar. */
  private _assertPlanFree(changes: Entry): void {
    const reason =
      (changes['dueWithTime'] && this._guard.noTime) ||
      ((changes['dueDay'] || changes['deadlineDay']) && this._guard.noDay);
    if (reason) throw new Refused(`Not done. ${reason}`);
  }

  private async _createTask({ id, ...body }: Entry, created: number): Promise<Done> {
    if ((await this._task(id)) || (await this._archive.hasTask(id as string))) return {};
    const hints: string[] = [];
    this._assertPlanFree(body);
    if (typeof body['notes'] === 'string')
      body['notes'] = neutralizeAutoloadMedia(body['notes']);
    if (body['parentId']) {
      const parent = await this._taskOrComing(body['parentId']);
      if (!parent) throw new Refused('Its parent is gone');
      this._assertFree(parent);
    } else {
      const isKnown = this._projects.list().some((p) => p.id === body['projectId']);
      if (!isKnown) {
        if (body['projectId']) hints.push('Its project is gone, so it is in the inbox');
        body['projectId'] = INBOX_PROJECT.id;
      }
      const tags = new Set(this._tags.tags().map((t) => t.id));
      const wanted = (body['tagIds'] ?? []) as string[];
      body['tagIds'] = wanted.filter((t) => tags.has(t));
      this._assertProjectFree(body['projectId']);
      if (wanted.some((t) => !tags.has(t))) hints.push('A tag is gone');
    }
    // Otherwise the app takes the day of the view that happens to be open.
    if (!('dueWithTime' in body) && !('dueDay' in body)) body['dueDay'] = null;
    if (body['parentId'] && !body['dueDay']) delete body['dueDay'];
    await this._ask(
      'POST',
      '/tasks',
      { isIgnoreShortSyntax: true, ...body },
      { id: id as string, created },
    );
    return hints.length ? { hint: hints.join('. ') } : {};
  }

  private async _editTask({ id, was, ...wanted }: Entry): Promise<Done> {
    const task = await this._taskOrComing(id);
    if (!task)
      throw new Refused(
        (await this._archive.hasTask(id as string))
          ? 'The task is in the archive. Restore it first'
          : 'The task is gone',
      );
    if (wanted['tagIds']) {
      const tags = new Set(this._tags.tags().map((t) => t.id));
      wanted['tagIds'] = (wanted['tagIds'] as string[]).filter((t) => tags.has(t));
    }
    if (typeof wanted['notes'] === 'string')
      wanted['notes'] = neutralizeAutoloadMedia(wanted['notes']);
    const { changes, kept } = whatToChange(toAssistantTask(task), was as Entry, wanted);
    if (Object.keys(changes).length) {
      this._assertFree(task, ...task.subTasks);
      this._assertPlanFree(changes);
      if ('title' in changes && this._guard.noTitle)
        throw new Refused(`Not done. ${this._guard.noTitle}`);
      if ('title' in changes || 'projectId' in changes)
        this._assertProjectFree(task.projectId);
      if ('projectId' in changes) {
        if (!this._projects.list().some((p) => p.id === changes['projectId']))
          throw new Refused('The project is gone');
        this._assertProjectFree(changes['projectId']);
      }
      await this._ask('PATCH', `/tasks/${enc(id)}`, {
        isIgnoreShortSyntax: true,
        ...changes,
      });
    }
    return keptIn(kept);
  }

  private async _deleteTasks(list: Entry[]): Promise<AssistantResult> {
    const found: TaskWithSubTasks[] = [];
    const answer = await this._each(list, async ({ id, was }) => {
      const task = await this._taskOrComing(id);
      if (!task) return {};
      this._assertFree(task, ...task.subTasks);
      this._assertSame([task, ...task.subTasks], was as Entry);
      found.push(task);
      return {};
    });
    if (found.length === 1) this._tasks.remove(found[0]);
    else if (found.length) this._tasks.removeMultipleTasks(found.map((t) => t.id));
    return answer;
  }

  private async _archiveTasks(list: Entry[]): Promise<AssistantResult> {
    const found: TaskWithSubTasks[] = [];
    const answer = await this._each(list, async ({ id, was }) => {
      const task = await this._taskOrComing(id);
      const seen = was as { isDone: boolean; subTaskIds: string[] };
      if (task && seen.isDone && !task.isDone)
        throw new Refused('Not archived: it was opened again since');
      if (task?.subTasks.some((t) => !t.isDone && !seen.subTaskIds.includes(t.id)))
        throw new Refused('Not archived: it has got a new open subtask since');
      if (task?.parentId) throw new Refused('Archive the parent of a subtask instead');
      if (task) this._assertFree(task, ...task.subTasks);
      if (task) found.push(task);
      else if (!(await this._archive.hasTask(id as string)))
        throw new Refused('The task is gone');
      return {};
    });
    if (found.length) await this._archiver.moveToArchive(found);
    return answer;
  }

  /** The only change that would count twice if two devices did it. */
  private async _trackTime(
    args: Entry,
    isAgain: boolean,
    isElsewhere: boolean,
  ): Promise<Done> {
    const { id, isSet, was, duration } = args;
    const date = args['date'] as string;
    const task = await this._taskOrComing(id);
    if (!task) throw new Refused('The task is gone or archived');
    this._assertFree(task);
    // It would be planned for today.
    if (!isSet && !task.dueDay && !task.dueWithTime)
      this._assertPlanFree({ dueDay: date });
    const now = task.timeSpentOnDay?.[date] ?? 0;
    const before = (was as number) ?? 0;
    if (isSet) {
      if (now === duration) return {};
      if (now !== before) return { kept: ['time'] };
    } else if (isAgain && (now !== before || isElsewhere)) {
      if (now === before + (duration as number)) return {};
      throw new Refused(
        'Another app began this and was closed. It may still come from there. ' +
          'Ask the person before trying again',
      );
    }
    await this._ask(isSet ? 'PUT' : 'POST', `/tasks/${enc(id)}/time`, { date, duration });
    return {};
  }

  private async _changeProject({
    id,
    was,
    isDelete,
    isNew,
    title,
  }: Entry): Promise<Done> {
    const project = this._projects.list().find((p) => p.id === id);
    if (isNew) {
      if (!project)
        this._projects.add({ id: id as string, title: title as string }, true);
      return {};
    }
    if (!project) {
      if (isDelete) return {};
      throw new Refused('The project is gone');
    }
    this._assertProjectFree(project.id);
    if (!isDelete) {
      const { changes, kept } = whatToChange({ ...project }, was as Entry, { title });
      if (Object.keys(changes).length) this._projects.update(project.id, changes);
      return keptIn(kept);
    }
    const seen = was as Record<string, unknown>;
    const tasks = await firstValueFrom(this._tasks.allTasks$);
    this._assertFree(...tasks.filter((t) => t.projectId === id));
    const mine = <X extends { projectId?: string | null }>(list: X[]): X[] =>
      list.filter((x) => x.projectId === id);
    this._assertSame(mine(tasks), seen['tasks'] as Entry);
    const notes = mine(await firstValueFrom(this._notes.notes$)).map((n) => n.content);
    const repeating = mine(
      (await this._ask('GET', PATH)) as unknown as { projectId: string; title: string }[],
    ).map((c) => c.title);
    assertKnown([project.title], [seen['title'] as string]);
    assertKnown(notes, seen['notes'] as string[]);
    assertKnown(repeating, seen['repeating'] as string[]);
    await this._projects.remove(project);
    return {};
  }

  private async _changeTag({ id, was, isDelete, isNew, title }: Entry): Promise<Done> {
    const tag = this._tags.tags().find((t) => t.id === id);
    if (isNew) {
      if (!tag) this._tags.addTag({ id: id as string, title: title as string });
      return {};
    }
    if (!tag) {
      if (isDelete) return {};
      throw new Refused('The tag is gone');
    }
    if (this._guard.linkedTagIds().has(tag.id))
      throw new Refused(`Not done. ${this._guard.tagReason}`);
    if (isDelete && tag.id !== TODAY_TAG.id) {
      const seen = was as { title: string; usedBy: string[] };
      const all = await firstValueFrom(this._tasks.allTasks$);
      const used = all.filter((t) => t.tagIds.includes(tag.id)).map((t) => t.id);
      assertKnown([tag.title, ...used], [seen.title, ...seen.usedBy]);
      this._tags.deleteTag(tag.id);
    }
    if (isDelete) return {};
    const { changes, kept } = whatToChange({ ...tag }, was as Entry, { title });
    if (Object.keys(changes).length) this._tags.updateTag(tag.id, changes);
    return keptIn(kept);
  }

  private async _changeNote({
    id,
    was,
    isDelete,
    isNew,
    ...wanted
  }: Entry): Promise<Done> {
    if (typeof wanted['content'] === 'string')
      wanted['content'] = neutralizeAutoloadMedia(wanted['content']);
    const note = (await firstValueFrom(this._notes.notes$)).find((n) => n.id === id);
    if (isNew) {
      if (!note) await this._ask('POST', '/notes', wanted, { id: id as string });
      return {};
    }
    if (!note) {
      if (isDelete) return {};
      throw new Refused('The note is gone');
    }
    if (isDelete) {
      if (!isSameValue(note.content, (was as Entry)['content']))
        return { kept: ['content'] };
      await this._ask('DELETE', `/notes/${enc(id)}`);
      return {};
    }
    const { changes, kept } = whatToChange({ ...note }, was as Entry, wanted);
    if (Object.keys(changes).length)
      await this._ask('PATCH', `/notes/${enc(id)}`, changes);
    return keptIn(kept);
  }

  private async _changeRepeating(
    { id, was, isDelete, isNew, settings }: Entry,
    at: number,
  ): Promise<Done> {
    // A schedule plans its tasks.
    if (!isDelete) this._assertPlanFree({ dueDay: true });
    if (isNew) {
      if (await this._repeatWrite.getCfg(id as string)) return {};
      const task = await this._task((settings as Entry)['taskId']);
      if (!task) throw new Refused('The task is gone');
      this._assertFree(task);
      this._assertProjectFree(task.projectId);
      const result = await this._repeatWrite.create(settings, {
        id: id as string,
        minStartDate: this._dates.todayStr(at),
      });
      if (!result.ok) throw new Refused(result.error.message);
      return {};
    }
    const now = ((await this._ask('GET', PATH)) as unknown as Entry[]).find(
      (c) => c['id'] === id,
    );
    if (!now && isDelete) return {};
    if (!now) throw new Refused('The repeating task is gone');
    if (isDelete) {
      if (!isSameValue(now['title'], (was as Entry)['title'])) return { kept: ['title'] };
      await this._ask('DELETE', `${PATH}/${enc(id)}`);
      return {};
    }
    const { changes, kept } = whatToChange(now, was as Entry, settings as Entry);
    if (Object.keys(changes).length)
      await this._ask('PATCH', `${PATH}/${enc(id)}`, changes);
    return keptIn(kept);
  }

  /** Before deleting: nothing the person has added or changed since may go with it. */
  private _assertSame(tasks: Task[], was: Entry): void {
    for (const task of tasks) {
      const now = toAssistantTask(task, this._guard.whyFixed(task as Task));
      const seen = was[now.id] as
        | { print?: string; unsure?: string[]; isComing?: boolean }
        | undefined;
      if (seen?.isComing) continue;
      if (seen?.print !== printOfEntry(now, seen?.unsure)) throw new Refused(CHANGED);
    }
  }
}

/** Checked here again: only the app knows what it shows as HTML. */
const withPlainTitles = (args: Entry): Entry => {
  const plain = (e: Entry): Entry =>
    typeof e['title'] === 'string' ? { ...e, title: neutralizeTitle(e['title']) } : e;
  return Array.isArray(args['tasks'])
    ? { ...args, tasks: (args['tasks'] as Entry[]).map(plain) }
    : plain(args);
};

const PATH = '/task-repeat-cfgs';
const CHANGED = 'Not deleted: it was changed since. Look again';
const assertKnown = (now: (string | null)[], seen: (string | null)[]): void => {
  if (now.some((x) => !seen.includes(x))) throw new Refused(CHANGED);
};
const enc = (id: unknown): string => encodeURIComponent(String(id));

const toError = (e: unknown): Done => ({
  error: e instanceof Refused ? e.message : 'The app could not do this',
});

const keptIn = (kept: string[]): Done => (kept.length ? { kept } : {});

const whatToChange = (
  now: Entry,
  was: Entry = {},
  wanted: Entry,
): { changes: Entry; kept: string[] } => {
  const changes: Entry = {};
  const kept: string[] = [];
  for (const [field, value] of Object.entries(wanted)) {
    if (value === undefined || isSameValue(now[field], value)) continue;
    const group = GROUPS.find((g) => g.includes(field)) ?? [field];
    if (group.some((f) => f in was && !isSameValue(now[f], was[f]))) kept.push(field);
    else changes[field] = value;
  }
  return { changes, kept };
};
