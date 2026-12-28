import { PeerRoomOptions, PeerRoom, OpenPeerRoomOptions } from './peerTypes.js';
export { Peer, PeerId, PeerLane, PeerRoomClosedReason, PeerRoomError, PeerRoomErrorCode, PeerRoomReason, PeerRoomState } from './peerTypes.js';

/**
 * Whether this page came with an invite to a peer room. `unknown` until the platform has answered;
 * `returning` when this tab was in the room before: before a reload, or before it lost the room
 * (`hub-lost`, `full`, `network`, `no-relay`), so that an app can offer to try again.
 */
type PeerInvite = 'unknown' | 'none' | 'invited' | 'returning';
/**
 * Open a peer room, with this peer as its hub. Call it from a click or a key press. Refuses with a
 * {@link PeerRoomError}. On immediately.run that is `unsupported` until the platform has peer rooms.
 */
declare function openPeerRoom<M>(options: OpenPeerRoomOptions<M>): Promise<PeerRoom<M>>;
/**
 * Join the peer room that this page was invited to, or was in before ({@link getPeerInvite}).
 * Call it from a click or a key press; only a tab that has just reloaded may come back without one.
 * While the person who sent the invite is away, the promise waits for them; `signal` gives up.
 * Refuses with a {@link PeerRoomError}.
 */
declare function joinPeerRoom<M>(options: PeerRoomOptions<M>): Promise<PeerRoom<M>>;
/**
 * The room that is already open, for an app whose code was reloaded in place. The new `decode` is
 * used from then on. `null` without a room, or when it was opened with another `version`.
 */
declare function currentPeerRoom<M>(options: PeerRoomOptions<M>): PeerRoom<M> | null;
/** Whether this page came with an invite. A platform without peer rooms has none. */
declare const getPeerInvite: () => PeerInvite;
/** Called when the user opens an invite in a tab that already runs the app, or a room is over. */
declare const onPeerInviteChange: (listener: (invite: PeerInvite) => void) => (() => void);
/** React hook for {@link getPeerInvite}. */
declare const usePeerInvite: () => PeerInvite;

export { OpenPeerRoomOptions, type PeerInvite, PeerRoom, PeerRoomOptions, currentPeerRoom, getPeerInvite, joinPeerRoom, onPeerInviteChange, openPeerRoom, usePeerInvite };
