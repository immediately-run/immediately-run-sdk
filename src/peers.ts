// Peer rooms (PEER_ROOMS_SPEC §4): fast, short-lived messages between people who run the same app
// at the same moment.
//
// THE PLATFORM HALF DOES NOT EXIST YET. The spec is a proposal, and the consent screens, the
// connection frame and the rendezvous are not built. So on immediately.run `openPeerRoom` and
// `joinPeerRoom` refuse with `unsupported`, and an app has to handle that. What works today is
// `vite dev`, where tabs of one browser connect to each other, and the rooms in memory of
// `@immediately-run/sdk/testing`. An app written against them needs no change later.
//
// Only this subpath exports it, not the package root, for as long as the spec is a proposal.
import { useSyncExternalStore } from 'react';
import { transport } from './hostTransport';
import { devInviteState, joinDevRoom, onDevInviteChange, openDevRoom } from './peerDev';
import type { LocalRoom } from './peerLocalRoom';
import { PeerRoomError, type OpenPeerRoomOptions, type PeerRoom, type PeerRoomOptions } from './peerTypes';

export { PeerRoomError } from './peerTypes';
export type {
  OpenPeerRoomOptions,
  Peer,
  PeerId,
  PeerLane,
  PeerRoom,
  PeerRoomClosedReason,
  PeerRoomErrorCode,
  PeerRoomOptions,
  PeerRoomReason,
  PeerRoomState,
} from './peerTypes';

/**
 * Whether this page came with an invite to a peer room. `unknown` until the platform has answered;
 * `returning` when this tab was in the room before: before a reload, or before it lost the room
 * (`hub-lost`, `full`, `network`, `no-relay`), so that an app can offer to try again.
 */
export type PeerInvite = 'unknown' | 'none' | 'invited' | 'returning';

/** The one room of this frame, from the moment that the app asks for it. */
let current: { room: LocalRoom<unknown> | null } | null = null;

function onPlatform(): boolean {
  try {
    transport();
    return true;
  } catch {
    return false;
  }
}

async function enter<M>(make: () => LocalRoom<M>, signal: AbortSignal | undefined): Promise<PeerRoom<M>> {
  if (onPlatform()) {
    throw new PeerRoomError('unsupported', undefined, 'immediately.run does not have peer rooms yet');
  }
  if (current && !current.room?.closed) throw new PeerRoomError('conflict', 'second-room');
  if (signal?.aborted) throw new PeerRoomError('cancelled');
  const mine: { room: LocalRoom<unknown> | null } = { room: null };
  current = mine;
  let giveUp: (() => void) | undefined;
  try {
    const room = make();
    mine.room = room as unknown as LocalRoom<unknown>;
    giveUp = room.leave;
    signal?.addEventListener('abort', giveUp, { once: true });
    await room.entered;
    return room;
  } catch (error) {
    if (current === mine) current = null;
    throw error;
  } finally {
    if (giveUp) signal?.removeEventListener('abort', giveUp);
  }
}

/**
 * Open a peer room, with this peer as its hub. Call it from a click or a key press. Refuses with a
 * {@link PeerRoomError}. On immediately.run that is `unsupported` until the platform has peer rooms.
 */
export function openPeerRoom<M>(options: OpenPeerRoomOptions<M>): Promise<PeerRoom<M>> {
  return enter(() => openDevRoom(options), options.signal);
}

/**
 * Join the peer room that this page was invited to, or was in before ({@link getPeerInvite}).
 * Call it from a click or a key press; only a tab that has just reloaded may come back without one.
 * While the person who sent the invite is away, the promise waits for them; `signal` gives up.
 * Refuses with a {@link PeerRoomError}.
 */
export function joinPeerRoom<M>(options: PeerRoomOptions<M>): Promise<PeerRoom<M>> {
  return enter(() => joinDevRoom(options), options.signal);
}

/**
 * The room that is already open, for an app whose code was reloaded in place. The new `decode` is
 * used from then on. `null` without a room, or when it was opened with another `version`.
 */
export function currentPeerRoom<M>(options: PeerRoomOptions<M>): PeerRoom<M> | null {
  const room = current?.room as unknown as LocalRoom<M> | null | undefined;
  if (!room || room.closed || room.peers.length === 0 || room.version !== options.version) return null;
  room.useOptions(options);
  return room;
}

/** Whether this page came with an invite. A platform without peer rooms has none. */
export const getPeerInvite = (): PeerInvite => (onPlatform() ? 'none' : devInviteState());

/** Called when the user opens an invite in a tab that already runs the app, or a room is over. */
export const onPeerInviteChange = (listener: (invite: PeerInvite) => void): (() => void) =>
  onPlatform() ? () => undefined : onDevInviteChange(() => listener(getPeerInvite()));

/** React hook for {@link getPeerInvite}. */
export const usePeerInvite = (): PeerInvite =>
  useSyncExternalStore(onPeerInviteChange, getPeerInvite, () => 'unknown' as const);
