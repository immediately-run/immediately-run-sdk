import { protocolRequest } from './sandboxUtils';
import { throwOnRefusal } from './protocolRefusal';
import { PROTOCOL_DOCLINK } from './generated/protocol';
import { SCHEMES } from './protocolSchemes';

/** Bundle directory relative to a space or repository root. Copy requires an explicit repository ref. */
export type BundleLocation =
  | { kind: 'repo'; repo: string; ref?: string; path: string }
  | { kind: 'space'; spaceId: string; path: string };

/** A bundle, an optional relative entry, and an optional already encoded fragment without `#`. */
export interface Doclink {
  location: BundleLocation;
  entry?: string;
  locus?: string;
}

/** Known refusal codes on a plain Error. A newer host may supply another string. */
export interface CopyDoclinkError extends Error {
  code: 'invalid' | 'no-activation' | 'forbidden' | 'unsupported' | 'unknown';
}

/** Call from a user gesture. The host writes the link without disclosing the URL or granting access.
 * @throws {@link CopyDoclinkError} on refusal. Requires `route:read`. */
export async function copyDoclink(record: Doclink): Promise<void> {
  const res: { ok?: unknown; code?: unknown } | null | undefined = await protocolRequest(
    SCHEMES[PROTOCOL_DOCLINK],
    'copy',
    [record],
  );
  // The host schema can reject the record before the copy handler sees it.
  const reply = res?.code === 'invalid-params' ? { ...res, code: 'invalid' } : res;
  throwOnRefusal(reply, 'Could not copy the link.');
}
