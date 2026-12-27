// The types of peer rooms (PEER_ROOMS_SPEC §4) and the error they refuse with. A leaf module, so
// the room itself, its transports and the public module can all import it without a cycle.
// Apps import these names from `@immediately-run/sdk/peers`.

/** Identifies one running copy of the app in a peer room. The same person in two tabs is two peers. */
export type PeerId = string;

/** How a message travels: `reliable` arrives, in order; `fast` may be lost or late. */
export type PeerLane = 'reliable' | 'fast';

/** What every peer says about the messages it understands. */
export interface PeerRoomOptions<M> {
  /** The app's message version. Peers with another version are refused. */
  version: number;
  /** Checks a message from another peer. Return `null` to drop it. */
  decode: (value: unknown) => M | null;
  /** Gives up while the room is still being opened or joined. It has no effect afterwards. */
  signal?: AbortSignal;
}

/** What the peer that opens a room decides for everybody. */
export interface OpenPeerRoomOptions<M> extends PeerRoomOptions<M> {
  /** How many peers fit, the hub included: from 2 to 16. Default 8. */
  maxPeers?: number;
  /** Whether the successor takes over when the hub is lost, or the room closes. Default `'close'`. */
  onHubLost?: 'close' | 'successor';
  /**
   * Only with `'successor'`: how long the others wait for a silent hub before the named successor
   * takes over, from 10,000 to 120,000 ms. Default 30,000. While nobody is named, they wait 90 seconds.
   */
  hubWaitMs?: number;
}

/** One peer in the room, as this peer sees it. */
export interface Peer {
  readonly id: PeerId;
  readonly state: 'connected' | 'reconnecting';
  /**
   * Goes up when messages between that peer and this one may have been lost: a connection on the way
   * is new. Each peer counts for itself. While it is the same, nothing on `reliable` was lost.
   */
  readonly connection: number;
}

/** Whether this peer is connected to the room. */
export type PeerRoomState = 'connected' | 'reconnecting' | 'closed';

/**
 * Why a room closed. `hub-lost`: the hub could not be reached. `network`: nothing could, so the fault
 * is probably on this side. `no-relay`: the address is hidden, and no relay was available. `ended`:
 * the hub was away for too long. `old-link`: somebody was removed while this peer was away, and it
 * needs the new invite.
 */
export type PeerRoomClosedReason =
  | 'left'
  | 'removed'
  | 'hub-left'
  | 'hub-lost'
  | 'full'
  | 'revoked'
  | 'replaced'
  | 'network'
  | 'no-relay'
  | 'ended'
  | 'old-link';

/** An open peer room. */
export interface PeerRoom<M> {
  /** This peer. */
  readonly me: PeerId;
  /** The peer that all others are connected to. At first, the one that opened the room. */
  readonly hub: PeerId;
  /** Everybody in the room, this peer included, in the order they joined. */
  readonly peers: readonly Peer[];
  /** A hub is `reconnecting` while nobody can reach it, so somebody may be taking its place. */
  readonly state: PeerRoomState;
  /** Set once `state` is `closed`. */
  readonly closedReason: PeerRoomClosedReason | null;
  /**
   * Who takes over when the hub is lost. The platform withdraws a successor that stays silent, and
   * nobody is the successor after a change of hub; the hub's app then names another one.
   */
  readonly successor: PeerId | null;
  /**
   * Send a message to one peer, or without `to` to every other peer. Messages are JSON values.
   * Throws a {@link PeerRoomError} when the message is too large, and for no other reason: to a
   * peer that is gone, the message is dropped. While this peer or the recipient is reconnecting it
   * may be lost. If `connection` is the same afterwards, nothing on `reliable` was.
   */
  send(message: M, options?: { to?: PeerId; lane?: PeerLane }): void;
  /** Listen for messages. The ones that came before the first listener are delivered to it. */
  onMessage(listener: (from: PeerId, message: M) => void): () => void;
  /**
   * Called when `peers`, `hub` or `successor` changes. Read them for the first value. `hub` changes
   * when this peer has reached the new hub or is the new hub. No listener runs inside a call.
   */
  onPeers(listener: (peers: readonly Peer[], hub: PeerId) => void): () => void;
  /** Called when this peer loses the room, is back, or is out for good. */
  onState(listener: (state: PeerRoomState, why?: PeerRoomClosedReason) => void): () => void;
  /** Have the invite shown: the link, and a way to pass it on. The app does not get the link. */
  showInvite(options?: { route?: string }): Promise<void>;
  /**
   * Hub only: put a peer out for good. The old invite stops working for everyone, and whoever is not
   * in the room at that moment needs the new one.
   */
  remove(peer: PeerId): Promise<void>;
  /** Hub only: let new people in, or not. Peers that were here before can always come back. */
  setOpen(open: boolean): Promise<void>;
  /**
   * Hub only: name the peer that takes over when the hub is lost. Send it the app's state first; it
   * arrives before the naming. Refused with `no-answer` when the peer does not confirm in 10 seconds,
   * and with `invalid-params` in a room that closes with its hub (`onHubLost`).
   *
   * The successor also takes over when the hub's page is closed or reloaded, and a hub that comes back is
   * a guest. Without one, a hub that reloads is the hub again, but the app's state is gone.
   */
  setSuccessor(peer: PeerId | null): Promise<void>;
  /** Leave the room. When the hub leaves, its successor takes over or the room closes. */
  leave(): void;
}

/** The refusal codes that peer rooms use. */
export type PeerRoomErrorCode =
  | 'forbidden'
  | 'cancelled'
  | 'not-found'
  | 'conflict'
  | 'gone'
  | 'invalid-params'
  | 'timeout'
  | 'unsupported';

/** Tells apart refusals that share a code but that an app shows differently. */
export type PeerRoomReason =
  | 'needs-click'
  | 'empty'
  | 'ended'
  | 'old-link'
  | 'other-app'
  | 'no-invite'
  | 'no-such-peer'
  | 'second-room'
  | 'full'
  | 'closed'
  | 'app-version'
  | 'platform-version'
  | 'not-hub'
  | 'too-many'
  | 'too-large'
  | 'no-connection'
  | 'no-relay'
  | 'offline'
  | 'no-answer'
  | 'local';

/** What peer rooms refuse with. */
export class PeerRoomError extends Error {
  readonly code: PeerRoomErrorCode;
  readonly reason?: PeerRoomReason;

  constructor(code: PeerRoomErrorCode, reason?: PeerRoomReason, message?: string) {
    super(message ?? (reason ? `${code}: ${reason}` : code));
    this.name = 'PeerRoomError';
    this.code = code;
    this.reason = reason;
  }
}
