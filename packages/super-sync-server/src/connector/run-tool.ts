import { createHmac, randomBytes } from 'crypto';
import {
  AssistantCopy,
  AssistantEntry as Entry,
  AssistantRequest,
  AssistantResult,
  AssistantTask,
  lockForAssistant,
  newUnpackBudget,
  UnpackBudget,
  unlockForAssistant,
} from '@sp/sync-core';
import { AuthenticatedGrant } from '../capture/capture-grant.store';
import { McpToolResult } from '../capture/mcp-protocol';
import { Logger } from '../logger';
import { getWsConnectionService } from '../sync/services/websocket-connection.service';
import {
  addRequest,
  cancelRequests,
  CopyRow,
  isCopyBehind,
  loadParts,
  loadRequests,
  MAX_WAITING,
  MAX_WAITING_CHARS,
  REPEAT_MS,
  RequestRow,
  RevokedError,
  Tx,
  withCopy,
} from './copy.store';
import { BusyError, inTurn } from './open-queue';
import { readFrom } from './read';
import { isReadCall, toolsFor, whatIsWrong } from './tools';
import { mergeParts, ToolError, View } from './view';

const SAVED =
  'Saved. It will appear in Super Productivity the next time the app syncs. Your next answers ' +
  'have it already.';
const REPEATED =
  'This is the same call as a moment ago, so it counts as sent again and is NOT done a second time. ' +
  'To really do it twice, wait two minutes or change it.';
const REVOKED =
  'The person has removed this connection in Super Productivity, or its rights.';
const BUSY = 'Too many calls at once. Try again in a moment.';
const BEHIND =
  'Something newer was changed on a device, and this answer does not show it yet. Say so.';
const NO_COPY =
  'The app has not left its tasks here yet. Ask the person to open Super Productivity once.';
const RECONNECT =
  'This connection can not open the tasks any more. Ask the person to remove it in Super ' +
  'Productivity and to connect again.';
const MAX_CALL_CHARS = 200_000;

type Opened = {
  view: View;
  copy: AssistantCopy;
  waiting: { row: RequestRow; request: AssistantRequest }[];
};

/** The one place where the server opens anything. All of it is gone when the call is over. */
const open = async (
  tx: Tx,
  userId: number,
  key: string,
  row: CopyRow,
  requests: RequestRow[],
  withArchives: boolean,
  budget: UnpackBudget,
): Promise<Opened> => {
  const waiting = await Promise.all(
    requests
      .filter((r) => r.result === null)
      .map(async (r) => ({
        row: r,
        request: await unlockForAssistant<AssistantRequest>(
          key,
          `request ${r.id}`,
          r.locked,
          budget,
        ),
      })),
  );
  // What comes back from the archive has to be known before it can be shown.
  const isArchiveNeeded =
    withArchives || waiting.some(({ request }) => request.tool === 'restore_tasks');
  const parts = await loadParts(tx, userId, isArchiveNeeded);
  if (!row.base || !parts.has('live0')) throw new ToolError(NO_COPY);
  const copies: AssistantCopy[] = [];
  for (let i = 0; i <= row.parts; i++)
    copies.push(
      await unlockForAssistant<AssistantCopy>(
        key,
        `live ${row.base} ${i}`,
        parts.get(`live${i}`) as string,
        budget,
      ),
    );
  const archive: AssistantTask[] = [];
  for (const [name, locked] of parts)
    if (!name.startsWith('live'))
      for (const t of await unlockForAssistant<AssistantTask[]>(
        key,
        name,
        locked,
        budget,
      ))
        archive.push(t);
  const copy = mergeParts(copies);
  const view = new View(copy, archive);
  for (const { request, row: r } of waiting) view.expect(request, r.taken > 0);
  view.finish();
  return { view, copy, waiting };
};

const inWords = ({
  id,
  error,
  kept,
  hint,
}: AssistantResult['results'][number]): Entry => ({
  id,
  problem:
    error ??
    hint ??
    `Not changed: ${kept?.join(', ')}. The person has changed it since, and that stays.`,
});

/** What came of earlier calls of this connection, as far as it doesn't know it yet. */
const tell = async (
  key: string,
  grantId: string,
  rows: RequestRow[],
  budget: UnpackBudget,
): Promise<{ about: Entry; heard: string[] }> => {
  const mine = rows.filter((r) => r.grant_id === grantId && r.result && !r.is_heard);
  const news: Entry[] = [];
  for (const row of mine) {
    const { results } = await unlockForAssistant<AssistantResult>(
      key,
      `result ${row.id}`,
      row.result as string,
      budget,
    );
    const problems = results.filter((r) => r.error || r.kept || r.hint).map(inWords);
    if (problems.length)
      news.push({
        change: row.id,
        asked: new Date(Number(row.created_at)).toISOString(),
        problems,
      });
  }
  return {
    about: news.length ? { earlierChanges: news } : {},
    heard: mine.map((r) => r.id),
  };
};

const listOf = (args: Entry): Entry[] => (args['tasks'] ?? [args]) as Entry[];

/** Later changes can build on an earlier one, and would fail without it. */
const checkCancel = (waiting: Opened['waiting'], cancel: string[]): void => {
  const touched = new Set<unknown>();
  for (const { row, request } of waiting) {
    const list = listOf(request.args);
    const ids = list.flatMap((t) => [
      t['id'],
      t['parentId'],
      t['projectId'],
      ...((t['tagIds'] ?? []) as string[]),
      (t['settings'] as Entry | undefined)?.['taskId'],
    ]);
    if (cancel.includes(row.id)) list.forEach((t) => touched.add(t['id']));
    else if (ids.some((x) => x !== undefined && touched.has(x)))
      throw new ToolError(`Change ${row.id} builds on this one. Cancel both`);
  }
};

/** Adding something, or adding time. */
const isCountedTwice = (tool: string, args: Entry): boolean =>
  tool === 'create_tasks' ||
  (tool === 'track_time' && !args['isSet']) ||
  (/^(change_project|change_tag|notes|repeating_tasks)$/.test(tool) && !args['id']);

const isRefused = async (
  key: string,
  row: RequestRow,
  budget: UnpackBudget,
): Promise<boolean> => {
  if (!row.result) return false;
  const { results } = await unlockForAssistant<AssistantResult>(
    key,
    `result ${row.id}`,
    row.result,
    budget,
  );
  return results.some((r) => r.error);
};

const change = async (
  tx: Tx,
  grant: AuthenticatedGrant,
  key: string,
  rows: RequestRow[],
  { view, waiting }: Opened,
  tool: string,
  args: Entry,
  now: number,
  budget: UnpackBudget,
): Promise<Entry> => {
  const callPrint = createHmac('sha256', Buffer.from(key, 'base64'))
    .update(JSON.stringify([tool, args]))
    .digest('base64');
  // Only where a second time would count: any other change can simply be asked for again.
  const twin =
    isCountedTwice(tool, args) &&
    rows.find(
      (r) =>
        r.grant_id === grant.grantId &&
        r.call_print === callPrint &&
        Number(r.created_at) > now - REPEAT_MS,
    );
  if (twin && !(await isRefused(key, twin, budget))) {
    const request = await unlockForAssistant<AssistantRequest>(
      key,
      `request ${twin.id}`,
      twin.locked,
    );
    return {
      status: 'saved',
      note: REPEATED,
      change: twin.id,
      ids: listOf(request.args).map((t) => t['id']),
    };
  }
  const request: AssistantRequest = { ...view.prepare(tool, args), at: now };
  const id = randomBytes(12).toString('base64url');
  const locked = await lockForAssistant(key, `request ${id}`, request);
  const size = waiting.reduce((n, w) => n + w.row.locked.length, locked.length);
  if (waiting.length >= MAX_WAITING || size > MAX_WAITING_CHARS)
    throw new ToolError(
      'Too much is waiting for the app. The person has to open Super Productivity first.',
    );
  await addRequest(tx, grant.userId, grant.grantId, { id, locked, callPrint }, now);
  return {
    status: 'saved',
    note: SAVED,
    change: id,
    ids: listOf(request.args)
      .map((t) => t['id'])
      .filter(Boolean),
  };
};

const waitingChanges = async (
  tx: Tx,
  userId: number,
  { waiting }: Opened,
  cancel?: string[],
): Promise<Entry> => {
  if (cancel) checkCancel(waiting, cancel);
  const cancelled = cancel ? await cancelRequests(tx, userId, cancel) : [];
  return {
    ...(cancel
      ? { cancelled, tooLate: cancel.filter((id) => !cancelled.includes(id)) }
      : {}),
    waiting: waiting
      .filter(({ row }) => !cancelled.includes(row.id))
      .map(({ row, request }) => ({
        change: row.id,
        asked: new Date(Number(row.created_at)).toISOString(),
        tool: request.tool,
        titlesOrIds: listOf(request.args).map((t) => t['title'] ?? t['id']),
        isBegun: row.taken > 0,
      })),
  };
};

const reply = (answer: Entry): McpToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(answer) }],
  structuredContent: answer,
});
const refuse = (text: string): McpToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});

/**
 * One call of an assistant that may read. `heard` are the outcomes that this answer tells; the
 * route marks them once the answer has gone out.
 */
export const runAssistantTool = async (
  grant: AuthenticatedGrant,
  tool: string,
  args: Entry,
  now: number = Date.now(),
): Promise<{ result: McpToolResult; heard: string[] }> => {
  const definition = toolsFor(grant.access).find((d) => d.name === tool);
  if (!definition) return { result: refuse('Unknown tool'), heard: [] };
  const wrong =
    JSON.stringify(args).length > MAX_CALL_CHARS
      ? 'too much at once'
      : whatIsWrong(args, definition.inputSchema);
  if (wrong) return { result: refuse(`INVALID_ARGUMENTS: ${wrong}`), heard: [] };
  const { key } = grant;
  if (!key) return { result: refuse(RECONNECT), heard: [] };

  let isNew = false;
  try {
    const work = async (tx: Tx, row: CopyRow) => {
      const budget = newUnpackBudget();
      const rows = await loadRequests(tx, grant.userId);
      const isRead = isReadCall(tool, args);
      const opened = await open(
        tx,
        grant.userId,
        key,
        row,
        rows,
        tool === 'get_tasks' ||
          tool === 'restore_tasks' ||
          /archived|all/.test(String(args['source'] ?? '')),
        budget,
      );
      const answer = isRead
        ? readFrom(tool, args, opened.view)
        : tool === 'waiting_changes'
          ? await waitingChanges(
              tx,
              grant.userId,
              opened,
              args['cancel'] as string[] | undefined,
            )
          : await change(tx, grant, key, rows, opened, tool, args, now, budget);
      isNew = answer['status'] === 'saved';
      const { about, heard } = await tell(key, grant.grantId, rows, budget);
      const isBehind = await isCopyBehind(tx, grant.userId, row, now);
      const { today } = opened.view;
      return {
        heard,
        answer: {
          ...answer,
          today,
          weekday: new Date(`${today}T12:00:00Z`).toLocaleDateString('en', {
            weekday: 'long',
            timeZone: 'UTC',
          }),
          asOf: new Date(opened.copy.at).toISOString(),
          ...(isBehind ? { hasNewerChanges: BEHIND } : {}),
          ...about,
        },
      };
    };
    const done = await inTurn(grant.userId, () =>
      withCopy(grant.userId, work, { id: grant.grantId, access: grant.access, now }),
    );
    if (!done) return { result: refuse(NO_COPY), heard: [] };
    if (isNew) getWsConnectionService().notifyAssistantRequest(grant.userId);
    return { result: reply(done.answer), heard: done.heard };
  } catch (error) {
    if (error instanceof RevokedError) return { result: refuse(REVOKED), heard: [] };
    if (error instanceof BusyError) return { result: refuse(BUSY), heard: [] };
    if (error instanceof ToolError) return { result: refuse(error.message), heard: [] };
    if ((error as Error)?.name === 'OperationError')
      return { result: refuse(RECONNECT), heard: [] };
    // The kind only: a message could hold a piece of the tasks.
    Logger.error(
      `[user:${grant.userId}] Assistant call failed: ${(error as Error)?.name}`,
    );
    return { result: refuse('The request failed. Look before trying again.'), heard: [] };
  }
};
