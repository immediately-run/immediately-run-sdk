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
  /** How long the others wait for a silent hub, from 10,000 to 120,000 ms. Default 30,000. */
  hubWaitMs?: number;
}

/** One peer in the room, as this peer sees it. */
export interface Peer {
  readonly id: PeerId;
  readonly state: 'connected' | 'reconnecting';
  /** Goes up with every new connection. Messages that were on their way at that moment may be lost. */
  readonly connection: number;
}

/** Whether this peer is connected to the room. */
export type PeerRoomState = 'connected' | 'reconnecting' | 'closed';

/** Why a room closed. */
export type PeerRoomClosedReason =
  | 'left'
  | 'removed'
  | 'hub-left'
  | 'hub-lost'
  | 'full'
  | 'revoked'
  | 'replaced'
  | 'network';

/** An open peer room. */
export interface PeerRoom<M> {
  /** This peer. */
  readonly me: PeerId;
  /** The peer that all others are connected to. At first, the one that opened the room. */
  readonly hub: PeerId;
  /** Everybody in the room, this peer included, in the order they joined. */
  readonly peers: readonly Peer[];
  /**
   * Send a message to one peer, or without `to` to every other peer. Messages are JSON values.
   * Throws a {@link PeerRoomError} when the message is too large. While this peer or the
   * recipient is not connected, the message is lost.
   */
  send(message: M, options?: { to?: PeerId; lane?: PeerLane }): void;
  /** Listen for messages. The ones that came before the first listener are delivered to it. */
  onMessage(listener: (from: PeerId, message: M) => void): () => void;
  /** Called when `peers` or `hub` changes. Read them for the first value. */
  onPeers(listener: (peers: readonly Peer[], hub: PeerId) => void): () => void;
  /** Called when this peer loses the room, is back, or is out for good. */
  onState(listener: (state: PeerRoomState, why?: PeerRoomClosedReason) => void): () => void;
  /** Have the invite shown: the link, and a way to pass it on. The app does not get the link. */
  showInvite(options?: { route?: string }): Promise<void>;
  /** Hub only: put a peer out for good. The old invite stops working for everyone. */
  remove(peer: PeerId): Promise<void>;
  /** Hub only: let new people in, or not. Peers that were here before can always come back. */
  setOpen(open: boolean): Promise<void>;
  /** Hub only: name the peer that takes over when the hub is lost. It should hold the app's state. */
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
  | 'invalid-params'
  | 'timeout'
  | 'unsupported';

/** Tells apart refusals that share a code but that an app shows differently. */
export type PeerRoomReason =
  | 'empty'
  | 'old-link'
  | 'other-app'
  | 'second-room'
  | 'full'
  | 'closed'
  | 'app-version'
  | 'platform-version'
  | 'too-large'
  | 'no-connection'
  | 'no-relay';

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
