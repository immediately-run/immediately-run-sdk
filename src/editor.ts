import { protocolRequest } from './sandboxUtils';
import { throwOnRefusal, type CodedRefusalError } from './protocolRefusal';
import { SCHEMES } from './protocolSchemes';
import { PROTOCOL_EDITOR } from './generated/protocol';
import { ProtocolTimeoutError } from './protocolDeadline';

/**
 * Open a working-tree file in the immediately.run host editor (UI_AS_APPS_SPEC §4 —
 * the file explorer's click-to-open). This is an INTENT: the app asks, the HOST
 * validates the path and drives the CodeMirror editor — the editor itself stays
 * host-owned (§2 recursion boundary), so an app can never own or script it beyond
 * "please show this file".
 *
 * Requires the elevated `editor:open` capability — a previewed app does not hold it
 * (it must not move the host's focus), so only a system app whose binding grants it
 * (the file explorer) can call this; anyone else is refused at the gate.
 */

/** An error from {@link openInEditor}, carrying a machine-readable `.code`.
 *
 *  **What you actually catch.** The SDK throws a plain `Error` with `.code` assigned — a
 *  `CodedRefusalError` from `protocolRefusal.ts` — never a distinct class. This interface
 *  documents the `.code` VALUES the host sends. Nothing enforces the union at runtime —
 *  `.code` is whatever string arrived — so treat an unlisted code as possible and
 *  `instanceof Error` as the only reliable test.
 */
export interface EditorOpenError extends Error {
  code:
    | 'forbidden' // the frame lacks `editor:open` (or `editor:reveal`, for a `reveal`)
    | 'not-found' // no such file in the live working tree (the host never creates)
    | 'invalid-params' // the path was empty / contained `..` / looked like a URI
    | 'no-target' // there is no host editor session to open files in
    | 'unknown';
}

type EditorResult =
  | { ok: true; data: unknown }
  // R3-853: a `too-large` refusal may carry the host's `limitBytes`.
  | { ok: false; code: string; message: string; limitBytes?: number };

/** Send one request and return what the host answered with. */
const editorQuery = async (method: string, arg: Record<string, unknown>, timeoutMs?: number): Promise<unknown> => {
  const res = (await (timeoutMs === undefined
    ? protocolRequest(SCHEMES[PROTOCOL_EDITOR], method, [arg])
    : protocolRequest(SCHEMES[PROTOCOL_EDITOR], method, [arg], { timeoutMs }))) as EditorResult;
  try {
    throwOnRefusal(res, `editor ${method} failed`);
  } catch (e) {
    // R3-853: a `too-large` refusal may carry the host's `limitBytes` — re-attach
    // it to the thrown error (throwOnRefusal builds a code+message error only).
    // Only ever set by `upload` today; forwarded generically and harmlessly. The
    // `res &&` narrowing guard is load-bearing (review round 1): a null/undefined
    // reply is a coded refusal, never a TypeError from this read (R3-817's property).
    const limit = res && res.ok === false ? res.limitBytes : undefined;
    if (typeof limit === 'number') (e as EditorWriteError).limitBytes = limit;
    throw e;
  }
  return res.data;
};

/** For the requests whose answer says no more than that it was done. */
const editorRequest = async (method: string, arg: Record<string, unknown>): Promise<void> => {
  await editorQuery(method, arg);
};

/** Where in a file to land when opening it (R3-388). 1-indexed `line`, matching every
 *  diagnostic producer that feeds it (`tsc`, `eslint`, `BuildError`) and both VS Code
 *  and IntelliJ. A `line` past end-of-file CLAMPS to the last line rather than
 *  erroring — a diagnostic outlives the edit that shortened the file, and landing
 *  close beats refusing to navigate. */
export interface EditorSelection {
  line: number;
  column?: number;
}

/** Options for {@link openInEditor} (R3-389). */
export interface EditorOpenOptions {
  /** Also bring the user to the editor, ACROSS activities (TOOLS_ACTIVITY_SPEC §5.2).
   *  An app that owns the main pane (the Tools activity's runner sits where the editor
   *  would) cannot rely on the file simply becoming visible — the editor is not on
   *  screen — so this asks the host to switch to the activity that owns it.
   *
   *  This is the elevated `editor:reveal` capability, not `editor:open`: a frame
   *  without it is refused `forbidden` for the whole call (the file is NOT opened —
   *  never silently opened-without-moving). The host decides whether the user actually
   *  moves: it needs a real user gesture (a click in your frame within the last few
   *  seconds counts; a call on a timer or on run completion does not) and is
   *  rate-limited. The promise resolves the same either way, so treat a resolved
   *  reveal as "asked", not "moved", and keep a visible fallback control. Where the
   *  host owns the editor activity is host state; nothing here can name it. */
  reveal?: boolean;
}

/**
 * Ask the host to open `path` (a repo-relative working-tree path, e.g. `src/App.tsx`
 * or `/src/App.tsx`) in the editor. Resolves once the editor switches to it; rejects
 * with an {@link EditorOpenError} (`.code`) if the path is invalid, missing, or this
 * app may not open files.
 *
 * Pass `selection` to land the caret on a specific line — what a problems list needs
 * to make a diagnostic clickable. It widens nothing: a selection says where to look
 * inside a file the caller could already open, and the capability is unchanged
 * (`editor:open`).
 *
 * Pass `{ reveal: true }` to ALSO bring the user to the editor across activities —
 * see {@link EditorOpenOptions.reveal}; that one does need the elevated
 * `editor:reveal`, and is refused outright without it.
 *
 * Older hosts ignore `selection` and open the file at its existing position, so a
 * caller may pass it unconditionally. `reveal` is only sent when true, so a host that
 * predates it sees a plain open.
 */
export const openInEditor = (path: string, selection?: EditorSelection, opts?: EditorOpenOptions): Promise<void> =>
  editorRequest('open', {
    path,
    ...(selection ? { selection } : {}),
    ...(opts?.reveal === true ? { reveal: true } : {}),
  });

/**
 * Where to land when entering the edit experience (EDITOR_FIRST_EDITING_SPEC §6).
 *
 * Three target classes, and **at most one** may be given — supplying more than one is
 * refused `invalid-params` (client-side, before anything is sent). Omit all three to
 * edit the current route's entry.
 *
 * - **Own-source** (`path`): a repo-relative path in the CURRENT repo. Self-scoped —
 *   the app you are already running; the host navigates within the current route,
 *   never to another repo.
 * - **Mount-file** (`file`): a file in a mount you ALREADY HOLD, opened in the main
 *   edit experience (§9, settled 2026-08-28). You can only name a mount you hold: an
 *   unheld one is `forbidden`, and indistinguishably so from one that does not exist,
 *   because an app must not be able to probe for mounts (no existence oracle).
 *   Editing a file *outside* your mounts stays picker-mediated (`pick-file`).
 * - **Bundle-file** (`bundleFile`, R3-876 / APP_CUSTOMIZATION_SPEC §5a): a
 *   bundle-relative path inside a directory delegated to you READ-ONLY (an opener's
 *   chroot). The host finds which of your held delegations contains it — you never
 *   name a mount — and opens the delegation's SOURCE file in the main-pane editor
 *   under the READER's authority: your chroot is never upgraded, and no delegation
 *   is minted for you. The request needs a real user gesture (transient activation,
 *   sampled on the host document) and is refused `no-activation` without one; a
 *   path outside every delegation you hold is `forbidden`, indistinguishable from a
 *   missing one.
 *
 * A URI, a `..` segment, or a NUL is refused `invalid-params` in any class.
 */
export interface EditTarget {
  /** A repo-relative working-tree path in the current repo to focus once in edit
   *  mode (e.g. `src/App.tsx`). Omit to edit the current route's entry. */
  path?: string;
  /** A file in one of YOUR OWN mounts, by the portable mount reference. `relPath` is
   *  mount-relative and leading-slash (e.g. `/notes/idea.mdx`). Mutually exclusive
   *  with {@link EditTarget.path} and {@link EditTarget.bundleFile}.
   *
   *  There is no `mode` here on purpose: writability is the HOST's live reading of
   *  the mount, not the caller's claim. A `ro` mount — which is also how an anonymous
   *  share-link viewer surfaces — is refused `read-only` at call time, before the
   *  editor is entered, so you never land in an editor that cannot save. */
  file?: { mountId: string; relPath: string };
  /** A bundle-relative, leading-slash path inside a read-only delegation you hold
   *  (R3-876 — see the class note above). Mutually exclusive with
   *  {@link EditTarget.path} and {@link EditTarget.file}. */
  bundleFile?: string;
}

/** An error from {@link requestEdit}, carrying a machine-readable `.code`.
 *
 *  **What you actually catch.** The SDK throws a plain `Error` with `.code` assigned — a
 *  `CodedRefusalError` from `protocolRefusal.ts` — never a distinct class. This interface
 *  documents the `.code` VALUES the host sends. Nothing enforces the union at runtime —
 *  `.code` is whatever string arrived — so treat an unlisted code as possible and
 *  `instanceof Error` as the only reliable test.
 */
export interface RequestEditError extends Error {
  code:
    | 'read-only' // editing isn't possible here (a `ro` mount / anonymous viewer; for `bundleFile`: the READER cannot edit the source) — HIDE the affordance
    | 'forbidden' // the host refuses: a cross-repo target, a mount you do not hold, or a `bundleFile` outside every delegation you hold
    | 'invalid-params' // the target was malformed (URI / `..` / NUL / more than one target class at once)
    | 'not-found' // the mount-file/bundle-file target does not exist — and asking did NOT create it
    | 'no-target' // there is no host editor session to enter
    | 'no-activation' // R3-876: a `bundleFile` request without transient user activation on the host document (G-CUST-11) — re-issue from a real click
    | 'cancelled' // the user dismissed an interactive host UX along the way
    | 'unknown';
}

/**
 * Ask the host to enter the **edit experience** for the app you are running —
 * the present→edit transition (`/present/...` → `/edit/...`) an app cannot make
 * itself. This is an INTENT (§2 recursion boundary): the app asks, the HOST
 * performs the visible, user-observable navigation and draws all editor chrome;
 * the app never navigates or paints chrome.
 *
 * Use it to offer an "edit this" affordance from a run/present-mode app that opens
 * the app's own source in the platform editor — instead of shipping a bespoke
 * in-app editor (EDITOR_FIRST_EDITING_SPEC §1).
 *
 * Also opens a file from a mount you already hold, in the main edit experience:
 *
 *   await requestEdit({ file: { mountId: 'space:abc', relPath: '/notes/idea.mdx' } });
 *
 * Resolves once the host begins the transition; rejects with a
 * {@link RequestEditError} (`.code`). Treat `read-only`/`forbidden` as "editing is
 * not available — hide the affordance," never as an error to surface to the user.
 * `not-found` means the file is not there; nothing is created by asking to edit it.
 *
 * Naming more than one target class is refused client-side (`invalid-params`),
 * before anything reaches the wire: a precedence rule is a silent reinterpretation
 * of an ambiguous request, and the one thing worse than refusing an edit target is
 * editing a different file than the caller named.
 */
export const requestEdit = (target?: EditTarget): Promise<void> => {
  const classes = [target?.path, target?.file, target?.bundleFile].filter((t) => t !== undefined).length;
  if (classes > 1) {
    // Client-side twin of the host gate's three-way rule (R3-876): refuse before
    // the wire so the ambiguous request is never in flight.
    const err = new Error('requestEdit: give at most one of `path`, `file` or `bundleFile`') as CodedRefusalError;
    err.code = 'invalid-params';
    return Promise.reject(err);
  }
  return editorRequest('requestEdit', target ? { ...target } : {});
};

// ---------------------------------------------------------------------------
// Editor SESSION management (EDITOR_AS_APP_SPEC §5.1; editor-as-app plan Phase
// 03). Unlike `openInEditor` (the explorer's cross-app intent, `editor:open`),
// these drive the editor's OWN open-tab set + active file, so they are gated by
// the editor app's `editor:document` capability — a file explorer holding only
// `editor:open` cannot call them. The host re-validates the path against the live
// working tree; the editor itself stays host-owned (§2 recursion boundary).
// ---------------------------------------------------------------------------

/** An error from a session intent ({@link setActiveFile} / {@link closeFile}),
 *  carrying a machine-readable `.code`.
 *
 *  **What you actually catch.** The SDK throws a plain `Error` with `.code` assigned — a
 *  `CodedRefusalError` from `protocolRefusal.ts` — never a distinct class. This interface
 *  documents the `.code` VALUES the host sends. Nothing enforces the union at runtime —
 *  `.code` is whatever string arrived — so treat an unlisted code as possible and
 *  `instanceof Error` as the only reliable test.
 */
export interface EditorSessionError extends Error {
  code:
    | 'forbidden' // the frame lacks `editor:document`
    | 'not-found' // no such file in the live working tree
    | 'invalid-params' // the path was empty / contained `..` / looked like a URI
    | 'no-target' // there is no host editor session
    | 'unknown';
}

/** Switch the editor's active file to `path`, opening it (adding a tab) if it is
 *  not already open — native `setActiveFile` parity. Rejects with an
 *  {@link EditorSessionError} (`.code`) if the path is missing/invalid or this app
 *  lacks `editor:document`. */
export const setActiveFile = (path: string): Promise<void> => editorRequest('setActive', { path });

/** Close `path`'s tab in the editor (remove it from the open set) — native
 *  `closeFile` parity. Rejects with an {@link EditorSessionError} (`.code`). */
export const closeFile = (path: string): Promise<void> => editorRequest('close', { path });

// ---------------------------------------------------------------------------
// Working-tree mutation (UI_AS_APPS_SPEC §4 / EDITOR_AS_APP_SPEC §5.2). The file
// explorer NAMES a working-tree path and the HOST performs the COW write (and
// refreshes the preview) — the app holds no write port; it asks. Gated by the
// first-party `editor:write` capability, so only a first-party chrome app (the
// file explorer) can call these; anyone else is refused at the gate.
// ---------------------------------------------------------------------------

/** An error from a working-tree mutation, carrying a machine-readable `.code`.
 *
 *  **What you actually catch.** The SDK throws a plain `Error` with `.code` assigned — a
 *  `CodedRefusalError` from `protocolRefusal.ts` — never a distinct class. This interface
 *  documents the `.code` VALUES the host sends. Nothing enforces the union at runtime —
 *  `.code` is whatever string arrived — so treat an unlisted code as possible and
 *  `instanceof Error` as the only reliable test.
 */
export interface EditorWriteError extends Error {
  /** R3-853: on a `too-large` refusal, the host's actual limit in bytes — the
   *  host names the limit (LARGE_FILE_SUPPORT §3). The SDK forwards it verbatim
   *  whenever a refusal carries it; the host sends it only on `too-large`. Absent
   *  on an older host. */
  limitBytes?: number;
  code:
    | 'forbidden' // the frame lacks `editor:write` (first-party-only)
    | 'not-found' // the target file/folder does not exist (delete/rename)
    | 'exists' // the target already exists (create/rename would clobber)
    | 'protected' // the host refuses to delete this file (e.g. package.json)
    | 'too-large' // an upload exceeds the host's size limit
    | 'invalid-params' // a path was empty / contained `..` / looked like a URI
    | 'no-target' // there is no host editor session
    | 'unknown';
}

/** Create an empty working-tree file at `path` and open it. Rejects `exists` if a
 *  file is already there — see {@link EditorWriteError} for the full code list, which
 *  every helper below shares. */
export const createFile = (path: string): Promise<void> => editorRequest('createFile', { path });

/** Create a working-tree folder at `path` (materialised with a `.gitkeep`). */
export const createFolder = (path: string): Promise<void> => editorRequest('createFolder', { path });

/** Delete a working-tree file, or a folder and everything under it. Rejects
 *  `protected` for files the host won't remove, `not-found` if absent. */
export const deleteEntry = (path: string): Promise<void> => editorRequest('deleteEntry', { path });

/** Rename/move a working-tree file from `from` to `to`. Rejects `exists` if `to`
 *  is taken, `not-found` if `from` is absent. */
export const renameEntry = (from: string, to: string): Promise<void> => editorRequest('rename', { from, to });

/** Upload binary/text `bytes` to a working-tree file at `path`. Rejects
 *  `too-large` past the host's size limit — the rejection carries the limit as
 *  `err.limitBytes` (R3-853: the host names the limit; absent on an older host).
 *  The bytes are transferred (zero-copy). */
export const uploadFile = (path: string, bytes: Uint8Array): Promise<void> => editorRequest('upload', { path, bytes });

// ---------------------------------------------------------------------------
// A copy next to the open file (EDITOR_TEXT_EDITING_SPEC §§5–6). For the editor app: it
// needs `editor:document`, and the frame's own writable port on the working tree.
//
//   const loaded = await readSiblingSource('/locales/en.json'); // adopt these bytes in the editor
//   const prepared = await prepareSibling('/locales/en.json', loaded.document);
//   const created = await createSibling(prepared, 'fr.json', bytes);
//
// A LOST REPLY IS NOT A FAILURE: the host may have made the file. So each of these rejects
// with `unknown` unless the host's answer proves something, and that covers no answer in time,
// an answer that makes no sense, and a code that isn't listed for the request. After an
// `unknown` from `createSibling`, ask `siblingOutcome`. Nothing here repeats a request, and
// nothing falls back to `uploadFile`, `createFile` or `setActiveFile`, which overwrite, or
// switch files without looking.
// ---------------------------------------------------------------------------

/** One operation that the host is ready for. It can create one file, once. */
export interface PreparedSibling {
  /** The host's id for the operation. */
  operation: string;
  /** The host's name for the open file, in this session. */
  source: string;
  /** The most bytes that the new file may have. */
  limitBytes: number;
}

/** Adopt the bytes and document identity together, in the same editor buffer generation. */
export interface LoadedSiblingSource {
  bytes: Uint8Array;
  document: string;
  /** Opaque host revision of these saved bytes; not an editor buffer revision. */
  revision: string;
}

/** The file that an operation created. */
export interface CreatedSibling {
  operation: string;
  /** Its path in the working tree, with a leading slash. */
  path: string;
  /** Tells this file from a later one at the same path. */
  entry: string;
}

/** An error from {@link prepareSibling}, {@link createSibling}, {@link siblingOutcome} or
 *  {@link openSibling}, carrying a machine-readable `.code`. It is a plain `Error` with `.code`
 *  assigned, never a distinct class. Unlike the other errors of this module, it never carries
 *  a code that isn't listed here: that becomes `unknown`.
 */
export interface EditorSiblingError extends Error {
  /** On `too-large`: the host's limit. */
  limitBytes?: number;
  code:
    | 'exists' // something has the name already; it was not touched
    | 'invalid-name' // not one file name, or one that the host or git refuses
    | 'too-large' // more than `limitBytes`
    | 'forbidden' // the frame lacks `editor:document` or its port on the working tree
    | 'read-only' // the working tree cannot be written to
    | 'unsupported' // this host, or this working tree, cannot create a file safely: hide the command
    | 'stale' // the source isn't the open file any more, or the session has changed
    | 'conflict' // the operation was used before, for another name or other bytes. Says nothing of that file
    | 'not-found' // prepare: no such source. open: the copy is gone, or another file has its path
    | 'failed' // the storage refused, on a full disk for one: nothing was created
    | 'invalid-params' // the request was malformed
    | 'timeout' // the activation deadline passed before the host switched files
    | 'no-target' // there is no host editor session
    | 'unknown'; // nothing is proven, in either direction
}

type SiblingCode = EditorSiblingError['code'];

/** What the host says before it looks at an operation. */
const NOT_ASKED: readonly SiblingCode[] = ['forbidden', 'invalid-params', 'no-target', 'unsupported'];

const siblingError = (method: string, code: SiblingCode): EditorSiblingError =>
  Object.assign(new Error(`editor ${method}: ${code}`), { code });

/**
 * Ask, and let through only what the answer proves.
 *
 * @param proves the refusals that mean something for this request; any other is `unknown`
 * @param read the answer as the caller needs it, or null if it isn't one
 */
const siblingRequest = async <T>(
  method: string,
  arg: Record<string, unknown>,
  proves: readonly SiblingCode[],
  read: (data: Record<string, unknown>) => T | null,
  timeoutMs?: number,
): Promise<T> => {
  let data: unknown;
  try {
    data = await editorQuery(method, arg, timeoutMs);
  } catch (e) {
    const code = (e as Partial<CodedRefusalError> | null)?.code;
    if (code === 'unknown-method' && method !== 'createSibling' && method !== 'siblingOutcome') {
      throw siblingError(method, 'unsupported');
    }
    // Transport expiry cannot tell us whether the host acted before the deadline.
    const known = !(e instanceof ProtocolTimeoutError) && proves.find((candidate) => candidate === code);
    const error = siblingError(method, known || 'unknown');
    const limit = (e as Partial<EditorSiblingError> | null)?.limitBytes;
    if (known === 'too-large' && typeof limit === 'number') error.limitBytes = limit;
    throw error;
  }
  const answer = data && typeof data === 'object' ? read(data as Record<string, unknown>) : null;
  if (answer === null) throw siblingError(method, 'unknown');
  return answer;
};

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '';

const SOURCE_REFUSALS: readonly SiblingCode[] = [...NOT_ASKED, 'read-only', 'stale', 'not-found'];

/** Read the active document together with its proof of origin. Success also negotiates
 * Duplicate support for this writable tree. To refresh after an acknowledged save, pass the
 * original `document` and compare the returned bytes with the saved snapshot before opening. */
export const readSiblingSource = (path: string, document?: string): Promise<LoadedSiblingSource> =>
  siblingRequest(
    'readSiblingSource',
    { path, ...(document === undefined ? {} : { document }) },
    SOURCE_REFUSALS,
    (data) => {
      const { document: loaded, revision, bytes } = data;
      return isId(loaded) &&
        (document === undefined || document === loaded) &&
        isId(revision) &&
        bytes instanceof Uint8Array
        ? { document: loaded, revision, bytes }
        : null;
    },
  );

/** An answer about another operation proves nothing about this one. */
const readCreated =
  (asked: string) =>
  ({ operation, path, entry }: Record<string, unknown>): CreatedSibling | null =>
    operation === asked && isId(path) && isId(entry) ? { operation: asked, path, entry } : null;

/**
 * Ask whether a file can be created next to `path`, the file that is open in the editor, and
 * get an operation for it. Creates nothing.
 *
 * This is also how to find out if the command is available. `unsupported` is the answer of a
 * host that predates it and of a working tree that cannot promise not to overwrite. Rejects
 * with an {@link EditorSiblingError}.
 */
export const prepareSibling = async (path: string, document?: string): Promise<PreparedSibling> => {
  if (!isId(document)) throw siblingError('prepareSibling', 'unsupported');
  return siblingRequest('prepareSibling', { path, document }, SOURCE_REFUSALS, ({ operation, source, limitBytes }) =>
    isId(operation) && source === document && Number.isSafeInteger(limitBytes) && (limitBytes as number) > 0
      ? { operation, source, limitBytes: limitBytes as number }
      : null,
  );
};

/**
 * Create a file called `name`, with `bytes` in it, in the folder of the source. It is one step:
 * the file is there with all its contents or not at all, and an existing one is never touched.
 * The editor stays on the source.
 *
 * Rejects with an {@link EditorSiblingError}. After `unknown` the file may exist: ask
 * {@link siblingOutcome}. After any other code this request created nothing. Don't send the same
 * operation again to find out what became of it, because the answer is then about the second
 * request.
 */
export const createSibling = (prepared: PreparedSibling, name: string, bytes: Uint8Array): Promise<CreatedSibling> =>
  siblingRequest(
    'createSibling',
    { operation: prepared.operation, source: prepared.source, name, bytes },
    [...NOT_ASKED, 'exists', 'invalid-name', 'too-large', 'read-only', 'stale', 'conflict', 'failed'],
    readCreated(prepared.operation),
  );

/**
 * What became of an operation whose reply was lost. Never creates anything.
 *
 * Resolves with the file if the operation created it. Rejects with `exists`, `invalid-name`,
 * `read-only`, `stale` or `failed` if it was refused for that, so that there is no file, and
 * with `unknown` otherwise. That includes a host that will not answer the question, with
 * `forbidden` for one: it says nothing about the operation.
 */
export const siblingOutcome = ({ operation }: Pick<PreparedSibling, 'operation'>): Promise<CreatedSibling> =>
  siblingRequest(
    'siblingOutcome',
    { operation },
    ['exists', 'invalid-name', 'read-only', 'stale', 'failed'],
    readCreated(operation),
  );

/**
 * Switch the editor to the file that the operation created. The host does it only if the same
 * source and saved revision still match and that very copy is still at its path. Keep input
 * frozen from capturing the saved revision through the activation result. `expiresAt` is the
 * caller's absolute Unix-millisecond deadline, at most 10 seconds ahead. A legacy call without
 * preconditions is refused instead of switching on an older host.
 *
 * Rejects with an {@link EditorSiblingError}. After `unknown` it may have switched before the
 * deadline. Don't use {@link setActiveFile} instead.
 */
export const openSibling = async ({
  operation,
  source,
  revision,
  expiresAt,
}: Pick<PreparedSibling, 'operation' | 'source'> & { revision?: string; expiresAt?: number }): Promise<void> => {
  if (!isId(revision) || expiresAt === undefined) throw siblingError('openSibling', 'unsupported');
  const remaining = expiresAt - Date.now();
  if (!Number.isSafeInteger(expiresAt) || remaining > 10_000) throw siblingError('openSibling', 'invalid-params');
  if (remaining <= 0) throw siblingError('openSibling', 'timeout');
  await siblingRequest(
    'openSiblingChecked',
    { operation, source, revision, expiresAt },
    [...NOT_ASKED, 'stale', 'not-found', 'timeout'],
    ({ ok }) => (ok === true ? true : null),
    remaining,
  );
};
