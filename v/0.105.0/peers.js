import "./chunk-VHAA22YE.js";
import { useSyncExternalStore } from "react";
import { transport } from "./hostTransport.js";
import { devInviteState, joinDevRoom, onDevInviteChange, openDevRoom } from "./peerDev.js";
import { PeerRoomError } from "./peerTypes.js";
import { PeerRoomError as PeerRoomError2 } from "./peerTypes.js";
let current = null;
function onPlatform() {
  try {
    transport();
    return true;
  } catch {
    return false;
  }
}
async function enter(make, signal) {
  if (onPlatform()) {
    throw new PeerRoomError("unsupported", void 0, "immediately.run does not have peer rooms yet");
  }
  if (current && !current.room?.closed) throw new PeerRoomError("conflict", "second-room");
  if (signal?.aborted) throw new PeerRoomError("cancelled");
  const mine = { room: null };
  current = mine;
  let giveUp;
  try {
    const room = make();
    mine.room = room;
    giveUp = room.leave;
    signal?.addEventListener("abort", giveUp, { once: true });
    await room.entered;
    return room;
  } catch (error) {
    if (current === mine) current = null;
    throw error;
  } finally {
    if (giveUp) signal?.removeEventListener("abort", giveUp);
  }
}
function openPeerRoom(options) {
  return enter(() => openDevRoom(options), options.signal);
}
function joinPeerRoom(options) {
  return enter(() => joinDevRoom(options), options.signal);
}
function currentPeerRoom(options) {
  const room = current?.room;
  if (!room || room.closed || room.peers.length === 0 || room.version !== options.version) return null;
  room.useOptions(options);
  return room;
}
const getPeerInvite = () => onPlatform() ? "none" : devInviteState();
const onPeerInviteChange = (listener) => onPlatform() ? () => void 0 : onDevInviteChange(() => listener(getPeerInvite()));
const usePeerInvite = () => useSyncExternalStore(onPeerInviteChange, getPeerInvite, () => "unknown");
export {
  PeerRoomError2 as PeerRoomError,
  currentPeerRoom,
  getPeerInvite,
  joinPeerRoom,
  onPeerInviteChange,
  openPeerRoom,
  usePeerInvite
};
//# sourceMappingURL=peers.js.map