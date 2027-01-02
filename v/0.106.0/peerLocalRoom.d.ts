import { PeerRoom, PeerRoomOptions, PeerId, PeerRoomErrorCode, PeerRoomReason, PeerLane, PeerRoomClosedReason, OpenPeerRoomOptions } from './peerTypes.js';

/** How often a room looks at its clocks. */
declare const LOCAL_ROOM_TICK_MS = 500;
/** A room whose hub has been away for this long is over. */
declare const ROOM_OVER_MS: number;
interface Member {
    id: PeerId;
    /** Names the member's current connection. A new one is a new connection. */
    link: string;
    away: boolean;
}
/** The hub's list of who is in the room, and the rules that a new hub has to carry on. */
interface LocalRoster {
    epoch: number;
    /** Rises with every change within an epoch. */
    n: number;
    hub: PeerId;
    members: Member[];
    known: PeerId[];
    removed: PeerId[];
    secret: string;
    open: boolean;
    successor: PeerId | null;
    version: number;
    maxPeers: number;
    onHubLost: 'close' | 'successor';
    hubWaitMs: number;
    /** The hub's page is out of sight, so its silence means little. */
    hubHidden: boolean;
}
type FrameBody = {
    kind: 'knock';
    id: PeerId;
    secret: string;
    version: number;
    link: string;
} | {
    kind: 'admit';
    link: string;
    roster: LocalRoster;
} | {
    kind: 'refuse';
    code: PeerRoomErrorCode;
    reason: PeerRoomReason;
} | {
    kind: 'roster';
    roster: LocalRoster;
} | {
    kind: 'confirm';
    n: number;
} | {
    kind: 'hold';
    hub: PeerId;
    epoch: number;
} | {
    kind: 'released';
    roster: LocalRoster;
} | {
    kind: 'post';
    for?: PeerId;
    lane: PeerLane;
    body: string;
} | {
    kind: 'message';
    from: PeerId;
    lane: PeerLane;
    body: string;
} | {
    kind: 'ping';
} | {
    kind: 'pong';
} | {
    kind: 'bye';
} | {
    kind: 'end';
    why: PeerRoomClosedReason;
};
/** One frame on the bus. `by` and `to` name pages, not peers: a reloaded page is a new one. */
type LocalFrame = FrameBody & {
    by: string;
    to?: string;
};
/** Carries frames to every other room on the same topic, in order. */
interface LocalBus {
    post(frame: LocalFrame): void;
    listen(listener: (frame: LocalFrame) => void): void;
    close(): void;
    /**
     * What the platform's meeting point knows. Without one, a silent hub counts as gone. `reached`:
     * this page can reach it. `mayClaim`: the hub's place is free, and for this peer. `isReleased`: the
     * hub gave it up. `isOver`: it did so without a successor, or was away for too long.
     */
    service?: {
        reached(): boolean;
        mayClaim(): boolean;
        isReleased(): boolean;
        isOver(): boolean;
    };
}
/** The time a room runs on, so that a test can turn it. */
interface LocalClock {
    now(): number;
    every(ms: number, tick: () => void): () => void;
}
interface LocalRoomSetup {
    bus: LocalBus;
    clock: LocalClock;
    me: PeerId;
    secret: string;
    /** Present when this page was in the room before, or opens it. */
    roster?: LocalRoster;
    /** This page came back without a click, and may wait until then. After that, somebody has to ask. */
    quietUntil?: number;
    showInvite(secret: string, route: string | undefined): Promise<void>;
    /** The room's state has changed; a page that reloads needs the newest. */
    onChange?(roster: LocalRoster): void;
    onClosed?(end: LocalRoomEnd): void;
}
/** How this page's part in a room ended. */
interface LocalRoomEnd {
    /** False when this page never got in. */
    entered: boolean;
    why: PeerRoomClosedReason;
    /** Why this page was not let in. */
    refusal?: PeerRoomReason;
    /** The newest invite that this page knows. */
    secret: string;
}
declare const localToken: () => string;
/** The first roster of a new room. Throws on options that the platform would refuse. */
declare function firstRoster(options: OpenPeerRoomOptions<unknown>, me: PeerId, secret: string): LocalRoster;
/** What a hub says that gives its place up: the list without it, for the successor. */
declare const release: (roster: LocalRoster) => FrameBody;
/** Refuses options that no room can work with. */
declare function checkPeerOptions(options: PeerRoomOptions<unknown>): void;
/** A room, and what its owner needs besides what an app gets. */
interface LocalRoom<M> extends PeerRoom<M> {
    /** Settles when this page is in, or cannot get in. */
    readonly entered: Promise<void>;
    readonly closed: boolean;
    /** This page holds the hub's place, whatever the app has been told so far. */
    readonly leads: boolean;
    readonly version: number;
    /** After a hot reload, the app's new code checks the messages. */
    useOptions(options: PeerRoomOptions<M>): void;
    /** The page went out of sight, or is back. The guests of a hub that is hidden wait longer. */
    setHidden(hidden: boolean): void;
    /** The connection to the hub has failed, and not only fallen silent. */
    fail(): void;
    /** The page goes away. A hub that has named a successor says so, whether it is closed or reloaded. */
    goAway(): void;
    /** The page is gone, and says nothing. */
    vanish(): void;
}
/** Enter a room: as its hub when `opening`, otherwise as a guest or as whoever this page was. */
declare const createLocalRoom: <M>(options: PeerRoomOptions<M>, setup: LocalRoomSetup, opening?: boolean) => LocalRoom<M>;

export { LOCAL_ROOM_TICK_MS, type LocalBus, type LocalClock, type LocalFrame, type LocalRoom, type LocalRoomEnd, type LocalRoomSetup, type LocalRoster, ROOM_OVER_MS, checkPeerOptions, createLocalRoom, firstRoster, localToken, release };
