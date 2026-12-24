// The job half of the task channel (ASYNC_EXECUTION_SPEC §18.4). A job is a plain
// module with no UI that the host runs when a trigger fires. It gets its event as an
// ordinary `task-input` for the task `run-job` and answers with an ordinary
// `task-complete`, so this module is a thin layer over `tasks` and adds nothing to the wire.
//
// OFF-HOST (plain `vite dev`, node/jsdom tests), importing this module and calling
// `runJob` are both safe: no event ever arrives, so the handler is never called.
import { completeTask, onTaskInput } from './tasks';

/** The task name the host runs a job under. */
export const JOB_TASK = 'run-job';

/** The event a job was started for, as {@link runJob} hands it to the handler. */
export interface JobEvent {
  /** This run. A run executes at most once; firing the trigger again is a new run with a new id. */
  runId: string;
  /** The trigger that fired. */
  triggerId: string;
  /** What fired it. Kinds may be added, so handle one you do not know. */
  kind: 'webhook' | 'schedule' | 'manual' | (string & {});
  /** The event being handled. */
  eventId: string;
  /** When the event was received, in ms since the epoch. */
  receivedAt: number;
  /** The payload's exact bytes, empty when the event has none. Each call returns a fresh copy. */
  bytes(): Uint8Array;
  /** The payload decoded as UTF-8. */
  text(): string;
  /** The payload parsed as JSON. Throws a `SyntaxError` when it is not valid JSON, an empty
   *  payload included; uncaught, that fails the run. */
  json(): unknown;
}

/** What a {@link JobHandler} may return: nothing, or a short `summary` for the run's record.
 *  The host bounds the summary at 1024 characters and fails a run that exceeds it. */
export type JobResult = void | { summary?: string };

/** A job's work: called with the event, and done when it returns or its promise settles. */
export type JobHandler = (event: JobEvent) => JobResult | Promise<JobResult>;

/** The longest failure message sent to the host, in characters. */
const MAX_MESSAGE = 500;

/** Build the event from the task's params. Throws, naming the field, when they are malformed. */
const parseEvent = (params: Record<string, unknown>): JobEvent => {
  const malformed = (field: string): Error => new Error(`malformed job event: ${field}`);
  const str = (field: string): string => {
    const value = params[field];
    if (typeof value !== 'string') throw malformed(field);
    return value;
  };
  const { receivedAt } = params;
  const kind = str('kind');
  if (!kind) throw malformed('kind');
  if (typeof receivedAt !== 'number' || !Number.isFinite(receivedAt)) throw malformed('receivedAt');
  const base64 = str('payloadBase64');
  let payload: Uint8Array;
  try {
    payload = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    throw malformed('payloadBase64');
  }
  const text = (): string => new TextDecoder().decode(payload);
  return {
    runId: str('runId'),
    triggerId: str('triggerId'),
    kind,
    eventId: str('eventId'),
    receivedAt,
    bytes: () => payload.slice(),
    text,
    json: () => JSON.parse(text()) as unknown,
  };
};

/** The message for whatever a handler threw. Never throws itself: a job that fails with an
 *  unprintable value must still be reported as failed. */
const failureMessage = (thrown: unknown): string => {
  try {
    const { message } = Object(thrown) as { message?: unknown };
    return (typeof message === 'string' && message ? message : String(thrown)).slice(0, MAX_MESSAGE);
  } catch {
    return 'the job failed';
  }
};

const execute = async (handler: JobHandler, params: Record<string, unknown>): Promise<void> => {
  // The event may already be here when `runJob` is called. Let the job's module finish
  // evaluating first, so the handler can use what is declared below the call.
  await Promise.resolve();
  let outcome: { ok: true; summary?: string } | { ok: false; message: string };
  try {
    const result = (await handler(parseEvent(params))) as { summary?: unknown } | null | undefined;
    const summary = result?.summary;
    outcome = summary === undefined || summary === null ? { ok: true } : { ok: true, summary: String(summary) };
  } catch (err) {
    outcome = { ok: false, message: failureMessage(err) };
  }
  // Outside the `try`: a send that fails is not the handler failing, and is not answered twice.
  completeTask(outcome);
};

// Set when a run takes the event, and never cleared: a frame runs one job, once.
let eventTaken = false;

/**
 * Run this module as a job: wait for the host's event, call `handler` with it once, and
 * report how it went.
 *
 * A job is a plain module, declared as a named entry point in `package.json`, that calls
 * `runJob` at its top level. It has no UI, and it reaches the network through `hostFetch`
 * because a bare `fetch` is blocked in its frame:
 *
 * ```ts
 * // src/job.ts, declared as "immediately.run": { "entryPoints": { "digest": "src/job.ts" } }
 * import { hostFetch, runJob } from '@immediately-run/sdk';
 *
 * runJob(async (event) => {
 *   const res = await hostFetch('https://api.example.com/items');
 *   if (res.status !== 200) throw new Error(`items answered ${res.status}`);
 *   return { summary: `status ${res.status} for ${event.eventId}` };
 * });
 * ```
 *
 * - Returning (or resolving) succeeds the run, with the optional `summary` on its record.
 * - Throwing (or rejecting) fails it, with the error's message cut to 500 characters.
 * - The host ends the run when it gets the result, so `await` all the work: anything still
 *   pending when the handler returns is lost.
 * - The handler runs once per page load, however often the host repeats the event. If
 *   `runJob` is called more than once, only the first handler runs.
 * - An event the SDK cannot read fails the run without calling the handler.
 *
 * With no event to handle (the module was opened in the editor, or is running off-host
 * under plain `vite dev`) the handler is never called and nothing throws.
 */
export const runJob = (handler: JobHandler): void => {
  onTaskInput(({ task, params }) => {
    if (task !== JOB_TASK || eventTaken) return;
    eventTaken = true;
    execute(handler, params).catch((err: unknown) => {
      // The result could not be sent. Rethrow outside the promise, as an uncaught error of the
      // frame, so that the failure is seen and the run need not wait out its time limit.
      setTimeout(() => {
        throw err;
      });
    });
  });
};
