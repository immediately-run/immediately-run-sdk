import "./chunk-VHAA22YE.js";
import { protocolRequest } from "./sandboxUtils.js";
import { throwOnRefusal } from "./protocolRefusal.js";
import { SCHEMES } from "./protocolSchemes.js";
import { PROTOCOL_EDITOR } from "./generated/protocol.js";
const editorQuery = async (method, arg) => {
  const res = await protocolRequest(SCHEMES[PROTOCOL_EDITOR], method, [arg]);
  try {
    throwOnRefusal(res, `editor ${method} failed`);
  } catch (e) {
    const limit = res && res.ok === false ? res.limitBytes : void 0;
    if (typeof limit === "number") e.limitBytes = limit;
    throw e;
  }
  return res.data;
};
const editorRequest = async (method, arg) => {
  await editorQuery(method, arg);
};
const openInEditor = (path, selection, opts) => editorRequest("open", {
  path,
  ...selection ? { selection } : {},
  ...opts?.reveal === true ? { reveal: true } : {}
});
const requestEdit = (target) => {
  const classes = [target?.path, target?.file, target?.bundleFile].filter((t) => t !== void 0).length;
  if (classes > 1) {
    const err = new Error("requestEdit: give at most one of `path`, `file` or `bundleFile`");
    err.code = "invalid-params";
    return Promise.reject(err);
  }
  return editorRequest("requestEdit", target ? { ...target } : {});
};
const setActiveFile = (path) => editorRequest("setActive", { path });
const closeFile = (path) => editorRequest("close", { path });
const createFile = (path) => editorRequest("createFile", { path });
const createFolder = (path) => editorRequest("createFolder", { path });
const deleteEntry = (path) => editorRequest("deleteEntry", { path });
const renameEntry = (from, to) => editorRequest("rename", { from, to });
const uploadFile = (path, bytes) => editorRequest("upload", { path, bytes });
const NOT_ASKED = ["forbidden", "invalid-params", "no-target", "unsupported"];
const siblingError = (method, code, detail) => Object.assign(new Error(`editor ${method}: ${code} (${detail})`), { code });
const siblingRequest = async (method, arg, proves, read) => {
  let data;
  try {
    data = await editorQuery(method, arg);
  } catch (e) {
    const code = e?.code;
    if (code === "unknown-method" && method === "prepareSibling") throw siblingError(method, "unsupported", code);
    if (proves.some((known) => known === code)) throw e;
    throw siblingError(method, "unknown", code ?? "no answer");
  }
  const answer = data && typeof data === "object" ? read(data) : null;
  if (answer === null) throw siblingError(method, "unknown", "malformed answer");
  return answer;
};
const isId = (value) => typeof value === "string" && value !== "";
const readPrepared = ({ operation, source, limitBytes }) => isId(operation) && isId(source) && Number.isSafeInteger(limitBytes) ? { operation, source, limitBytes } : null;
const readCreated = (asked) => ({ operation, path, entry }) => operation === asked && isId(path) && isId(entry) ? { operation: asked, path, entry } : null;
const prepareSibling = (path) => siblingRequest("prepareSibling", { path }, [...NOT_ASKED, "read-only", "stale", "not-found"], readPrepared);
const createSibling = (prepared, name, bytes) => siblingRequest(
  "createSibling",
  { operation: prepared.operation, source: prepared.source, name, bytes },
  [...NOT_ASKED, "exists", "invalid-name", "too-large", "read-only", "stale", "conflict", "failed"],
  readCreated(prepared.operation)
);
const siblingOutcome = ({ operation }) => siblingRequest(
  "siblingOutcome",
  { operation },
  ["exists", "invalid-name", "read-only", "stale", "failed"],
  readCreated(operation)
);
const openSibling = async ({
  operation,
  source
}) => {
  await siblingRequest(
    "openSibling",
    { operation, source },
    [...NOT_ASKED, "stale", "not-found"],
    ({ ok }) => ok === true ? true : null
  );
};
export {
  closeFile,
  createFile,
  createFolder,
  createSibling,
  deleteEntry,
  openInEditor,
  openSibling,
  prepareSibling,
  renameEntry,
  requestEdit,
  setActiveFile,
  siblingOutcome,
  uploadFile
};
//# sourceMappingURL=editor.js.map