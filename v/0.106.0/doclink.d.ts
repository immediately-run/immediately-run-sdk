/** Bundle directory relative to a space or repository root. Copy requires an explicit repository ref. */
type BundleLocation = {
    kind: 'repo';
    repo: string;
    ref?: string;
    path: string;
} | {
    kind: 'space';
    spaceId: string;
    path: string;
};
/** A bundle, an optional relative entry, and an optional already encoded fragment without `#`. */
interface Doclink {
    location: BundleLocation;
    entry?: string;
    locus?: string;
}
/** Known refusal codes on a plain Error. A newer host may supply another string. */
interface CopyDoclinkError extends Error {
    code: 'invalid' | 'no-activation' | 'forbidden' | 'unsupported' | 'unknown';
}
/** Call from a user gesture. The host writes the link without disclosing the URL or granting access.
 * @throws {@link CopyDoclinkError} on refusal. Requires `route:read`. */
declare function copyDoclink(record: Doclink): Promise<void>;

export { type BundleLocation, type CopyDoclinkError, type Doclink, copyDoclink };
