// Host-mediated "open this external link in a new tab" (R3-619, R3-1437).
//
// An app frame cannot open an ordinary top-level tab itself for a destination that has to
// act as itself: a `window.open` or `<a target="_blank">` from inside the sandboxed frame
// inherits the sandbox (`allow-popups` without `allow-popups-to-escape-sandbox`), so the
// opened tab runs at the same opaque origin and anything that signs in or posts fails.
//
// Unlike `openRepository`, the app here names a URL, not coordinates — the destination is
// arbitrary, not a platform route. So the host validates the URL (https only, no
// credentials, a length cap, never its own origin) and opens it `noopener,noreferrer`. An
// ordinary link opens at once, the way a web page's own link would; the host asks the user
// first only on its stated rules — the calling frame runs at M3, or the destination may be
// hard to recognise (an internationalised or numeric host, a non-default port, an unusually
// long URL). The app never receives a `Window` handle; it asks, and the host decides whether
// and how to open.
//
// The same two host-side conditions as `openRepository` hold, and neither is something this
// call can assert for itself: the open needs the HOST document's live transient user
// activation (a real click, which the host samples rather than believes), and a
// confirmation, when there is one, must not consume that activation before the open. Both
// surface here as ordinary coded refusals.
import { protocolRequest } from './sandboxUtils';
import { throwOnRefusal } from './protocolRefusal';
import { PROTOCOL_OPENLINK } from './generated/protocol';
import { SCHEMES } from './protocolSchemes';

/** Why the host refused to open the link.
 *
 *  - `invalid` — the URL is not a clean `https:` external destination (scheme, credentials,
 *    length, or the host's own origin).
 *  - `no-activation` — no live user gesture on the host document. Call this from a click
 *    handler; a timer or a boot path will always get this.
 *  - `declined` — the host asked the user first (it does for an M3 frame or a destination
 *    that may be hard to recognise) and the user did not confirm.
 *  - `forbidden` — the app does not hold the baseline `link:open` capability.
 *  - `unsupported` — this host has no outward-link surface wired (an older host).
 *  - `unknown` — the host refused without naming a code.
 *
 *  **What you actually catch.** The SDK throws a plain `Error` with `.code` assigned — a
 *  `CodedRefusalError` from `protocolRefusal.ts` — never a distinct class. These are the
 *  `.code` VALUES the host sends. Nothing enforces the union at runtime — `.code` is
 *  whatever string arrived — so treat an unlisted code as possible and `instanceof Error`
 *  as the only reliable test.
 *
 *  (This note is on the code alias rather than on the interface because the alias is where
 *  the codes are documented. Every doclink in this file names the INTERFACE, so a reader
 *  following one lands a hop away from this — a wart, not a plan. Stated without a
 *  direction on purpose: two earlier revisions of this sentence asserted a positional
 *  claim, and both were wrong.) */
export type OpenExternalErrorCode = 'invalid' | 'no-activation' | 'declined' | 'forbidden' | 'unsupported' | 'unknown';

export interface OpenExternalError extends Error {
  code: OpenExternalErrorCode;
}

/** The host's reply: the envelope resolves inside the promise, so a refusal is a resolved
 *  `{ ok: false }` rather than a rejection at the transport layer. */
type OpenExternalReply = { ok: true; url?: string } | { ok: false; code?: string; message?: string };

/**
 * Ask the host to open an external link in a new browser tab.
 *
 * Resolves once the host has performed the open; it does not wait for — and cannot observe —
 * the opened tab loading. An ordinary `https:` link opens at once; the host asks the user
 * first when the calling frame runs at M3 or the destination may be hard to recognise. Rejects with a typed {@link OpenExternalError} carrying `code` when
 * the host refuses.
 *
 * Call it directly from a user gesture. The host samples its own transient activation when
 * the request arrives, so anything that defers the call past the gesture (an `await` before
 * it, a `setTimeout`, a retry) will be refused `no-activation`. None of the refusals are
 * worth retrying: each names a condition a retry cannot change.
 */
export async function openExternal(url: string): Promise<void> {
  const res = (await protocolRequest(SCHEMES[PROTOCOL_OPENLINK], 'open', [{ url }])) as OpenExternalReply;
  throwOnRefusal(res, 'external link open refused');
}
