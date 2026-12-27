import "./chunk-VHAA22YE.js";
import { completeTask, onTaskInput } from "./tasks.js";
const JOB_TASK = "run-job";
const MAX_MESSAGE = 500;
const parseEvent = (params) => {
  const malformed = (field) => new Error(`malformed job event: ${field}`);
  const str = (field) => {
    const value = params[field];
    if (typeof value !== "string") throw malformed(field);
    return value;
  };
  const { receivedAt } = params;
  const kind = str("kind");
  if (!kind) throw malformed("kind");
  if (typeof receivedAt !== "number" || !Number.isFinite(receivedAt)) throw malformed("receivedAt");
  const base64 = str("payloadBase64");
  let payload;
  try {
    payload = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    throw malformed("payloadBase64");
  }
  const text = () => new TextDecoder().decode(payload);
  return {
    runId: str("runId"),
    triggerId: str("triggerId"),
    kind,
    eventId: str("eventId"),
    receivedAt,
    bytes: () => payload.slice(),
    text,
    json: () => JSON.parse(text())
  };
};
const failureMessage = (thrown) => {
  try {
    const { message } = Object(thrown);
    return (typeof message === "string" && message ? message : String(thrown)).slice(0, MAX_MESSAGE);
  } catch {
    return "the job failed";
  }
};
const execute = async (handler, params) => {
  await Promise.resolve();
  let outcome;
  try {
    const result = await handler(parseEvent(params));
    const summary = result?.summary;
    outcome = summary === void 0 || summary === null ? { ok: true } : { ok: true, summary: String(summary) };
  } catch (err) {
    outcome = { ok: false, message: failureMessage(err) };
  }
  completeTask(outcome);
};
let eventTaken = false;
const runJob = (handler) => {
  onTaskInput(({ task, params }) => {
    if (task !== JOB_TASK || eventTaken) return;
    eventTaken = true;
    execute(handler, params).catch((err) => {
      setTimeout(() => {
        throw err;
      });
    });
  });
};
export {
  JOB_TASK,
  runJob
};
//# sourceMappingURL=job.js.map