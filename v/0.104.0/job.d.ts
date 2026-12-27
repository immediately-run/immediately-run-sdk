/** The task name the host runs a job under. */
declare const JOB_TASK = "run-job";
/** The event a job was started for, as {@link runJob} hands it to the handler. */
interface JobEvent {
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
type JobResult = void | {
    summary?: string;
};
/** A job's work: called with the event, and done when it returns or its promise settles. */
type JobHandler = (event: JobEvent) => JobResult | Promise<JobResult>;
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
declare const runJob: (handler: JobHandler) => void;

export { JOB_TASK, type JobEvent, type JobHandler, type JobResult, runJob };
