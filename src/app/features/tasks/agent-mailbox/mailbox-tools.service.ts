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
import { TaskWithSubTasks } from '../task.model';
import { TaskService } from '../task.service';
import {
  isSame,
  MailboxRequest,
  MailboxResult,
  printOf,
  toMailboxTask,
} from './mailbox-model';

type Entry = Record<string, unknown>;
type Done = MailboxResult['results'][number];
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
 */
@Injectable({ providedIn: 'root' })
export class MailboxToolsService {
  private _router = inject(LocalRestApiRouterService);
  private _tasks = inject(TaskService);
  private _archive = inject(TaskArchiveService);
  private _archiver = inject(TaskArchiveOrchestratorService);
  private _projects = inject(ProjectService);
  private _tags = inject(TagService);
  private _notes = inject(NoteService);
  private _dates = inject(DateService);
  private _dayStart = inject(AddTasksForTomorrowService);

  /**
   * `isAgain`: a device had this request before, and nobody knows how far it got.
   * `isElsewhere`: it was another one, which may still send what it did.
   */
  async run(
    { tool, args }: MailboxRequest,
    isAgain: boolean,
    isElsewhere: boolean,
  ): Promise<MailboxResult> {
    const list = (key: string): Entry[] => args[key] as Entry[];
    switch (tool) {
      case 'create_tasks':
        return this._each(list('tasks'), (t) => this._createTask(t));
      case 'edit_tasks':
        return this._each(list('tasks'), (t) => this._editTask(t));
      case 'delete_tasks':
        return this._deleteTasks(list('tasks'));
      case 'archive_tasks':
        return this._archiveTasks(list('tasks'));
      case 'restore_tasks':
        return this._each(list('tasks'), async ({ id }) => {
          if (await this._task(id)) return {};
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
        return this._each([args], (a) => this._changeRepeating(a));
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
  ): Promise<MailboxResult> {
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
    newId?: string,
  ): Promise<Entry> {
    const { body: answer } = await this._router.ask(method, path, body, newId);
    if (!answer.ok) throw new Refused(`${answer.error.code}: ${answer.error.message}`);
    return answer.data as Entry;
  }

  private async _task(id: unknown): Promise<TaskWithSubTasks | undefined> {
    const task = await firstValueFrom(
      this._tasks.getByIdWithSubTaskData$(id as string),
    ).catch(() => undefined);
    return task?.id === id ? task : undefined;
  }

  private async _createTask({ id, ...body }: Entry): Promise<Done> {
    if ((await this._task(id)) || (await this._archive.hasTask(id as string))) return {};
    const hints: string[] = [];
    if (!body['parentId']) {
      const isKnown = this._projects.list().some((p) => p.id === body['projectId']);
      if (!isKnown) {
        if (body['projectId']) hints.push('Its project is gone, so it is in the inbox');
        body['projectId'] = INBOX_PROJECT.id;
      }
      const tags = new Set(this._tags.tags().map((t) => t.id));
      const wanted = (body['tagIds'] ?? []) as string[];
      body['tagIds'] = wanted.filter((t) => tags.has(t));
      if (wanted.some((t) => !tags.has(t))) hints.push('A tag is gone');
    }
    // Otherwise the app takes the day of the view that happens to be open.
    if (!('dueWithTime' in body) && !('dueDay' in body)) body['dueDay'] = null;
    if (body['parentId'] && !body['dueDay']) delete body['dueDay'];
    await this._ask(
      'POST',
      '/tasks',
      { isIgnoreShortSyntax: true, ...body },
      id as string,
    );
    return hints.length ? { hint: hints.join('. ') } : {};
  }

  private async _editTask({ id, was, ...wanted }: Entry): Promise<Done> {
    let task = await this._task(id);
    if (!task && String(id).startsWith('rpt_')) {
      // A repeating task the assistant saw coming; the app adds it when the day starts.
      await this._dayStart.addAllDueToday();
      task = await this._task(id);
    }
    if (!task)
      throw new Refused(
        (await this._archive.hasTask(id as string))
          ? 'The task is in the archive. Restore it first'
          : 'The task is gone',
      );
    const { changes, kept } = whatToChange(toMailboxTask(task), was as Entry, wanted);
    if (Object.keys(changes).length)
      await this._ask('PATCH', `/tasks/${enc(id)}`, {
        isIgnoreShortSyntax: true,
        ...changes,
      });
    return kept.length ? { kept } : {};
  }

  private async _deleteTasks(list: Entry[]): Promise<MailboxResult> {
    const found: TaskWithSubTasks[] = [];
    const answer = await this._each(list, async ({ id, was }) => {
      const task = await this._task(id);
      if (!task) return {};
      this._assertSame([task, ...task.subTasks], was as Entry);
      found.push(task);
      return {};
    });
    if (found.length === 1) this._tasks.remove(found[0]);
    else if (found.length) this._tasks.removeMultipleTasks(found.map((t) => t.id));
    return answer;
  }

  private async _archiveTasks(list: Entry[]): Promise<MailboxResult> {
    const found: TaskWithSubTasks[] = [];
    const answer = await this._each(list, async ({ id }) => {
      const task = await this._task(id);
      if (task?.parentId) throw new Refused('Archive the parent of a subtask instead');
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
    const task = await this._task(id);
    if (!task) throw new Refused('The task is gone or archived');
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
    if (!isDelete) {
      const { changes, kept } = whatToChange({ ...project }, was as Entry, { title });
      if (Object.keys(changes).length) this._projects.update(project.id, changes);
      return kept.length ? { kept } : {};
    }
    const all = await firstValueFrom(this._tasks.allTasks$);
    this._assertSame(
      all.filter((t) => t.projectId === id),
      was as Entry,
    );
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
    if (isDelete && tag.id !== TODAY_TAG.id) this._tags.deleteTag(tag.id);
    if (isDelete) return {};
    const { changes, kept } = whatToChange({ ...tag }, was as Entry, { title });
    if (Object.keys(changes).length) this._tags.updateTag(tag.id, changes);
    return kept.length ? { kept } : {};
  }

  private async _changeNote({
    id,
    was,
    isDelete,
    isNew,
    ...wanted
  }: Entry): Promise<Done> {
    const note = (await firstValueFrom(this._notes.notes$)).find((n) => n.id === id);
    if (isNew) {
      if (!note) await this._ask('POST', '/notes', wanted, id as string);
      return {};
    }
    if (!note) {
      if (isDelete) return {};
      throw new Refused('The note is gone');
    }
    if (isDelete) {
      if (!isSame(note.content, (was as Entry)['content'])) return { kept: ['content'] };
      await this._ask('DELETE', `/notes/${enc(id)}`);
      return {};
    }
    const { changes, kept } = whatToChange({ ...note }, was as Entry, wanted);
    if (Object.keys(changes).length)
      await this._ask('PATCH', `/notes/${enc(id)}`, changes);
    return kept.length ? { kept } : {};
  }

  private async _changeRepeating({ id, was, isDelete, settings }: Entry): Promise<Done> {
    if (!id) return { id: (await this._ask('POST', PATH, settings))['id'] as string };
    const now = ((await this._ask('GET', PATH)) as unknown as Entry[]).find(
      (c) => c['id'] === id,
    );
    if (!now && isDelete) return {};
    if (!now) throw new Refused('The repeating task is gone');
    if (isDelete) {
      if (!isSame(now['title'], (was as Entry)['title'])) return { kept: ['title'] };
      await this._ask('DELETE', `${PATH}/${enc(id)}`);
      return {};
    }
    const { changes, kept } = whatToChange(now, was as Entry, settings as Entry);
    if (Object.keys(changes).length)
      await this._ask('PATCH', `${PATH}/${enc(id)}`, changes);
    return kept.length ? { kept } : {};
  }

  /** Before deleting: nothing the person has added or changed since may go with it. */
  private _assertSame(tasks: object[], was: Entry): void {
    for (const task of tasks) {
      const now = toMailboxTask(task);
      const seen = was[now.id] as { print: string; unsure?: string[] } | undefined;
      if (seen?.print !== printOf(now, seen?.unsure))
        throw new Refused('Not deleted: it was changed in the app since. Look again');
    }
  }
}

const PATH = '/task-repeat-cfgs';
const enc = (id: unknown): string => encodeURIComponent(String(id));

const toError = (e: unknown): Done => ({
  error: e instanceof Refused ? e.message : 'The app could not do this',
});

const whatToChange = (
  now: Entry,
  was: Entry = {},
  wanted: Entry,
): { changes: Entry; kept: string[] } => {
  const changes: Entry = {};
  const kept: string[] = [];
  for (const [field, value] of Object.entries(wanted)) {
    if (value === undefined || isSame(now[field], value)) continue;
    const group = GROUPS.find((g) => g.includes(field)) ?? [field];
    if (group.some((f) => f in was && !isSame(now[f], was[f]))) kept.push(field);
    else changes[field] = value;
  }
  return { changes, kept };
};
