import { LocalRoom } from './peerLocalRoom.js';
import { PeerRoomOptions, OpenPeerRoomOptions } from './peerTypes.js';

type DevInviteState = 'none' | 'invited' | 'returning';
declare function devInviteState(): DevInviteState;
declare function onDevInviteChange(listener: () => void): () => void;
declare function openDevRoom<M>(options: OpenPeerRoomOptions<M>): LocalRoom<M>;
declare function joinDevRoom<M>(options: PeerRoomOptions<M>): LocalRoom<M>;

export { type DevInviteState, devInviteState, joinDevRoom, onDevInviteChange, openDevRoom };
