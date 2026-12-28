import { OpenPeerRoomOptions, PeerRoom, PeerRoomOptions, PeerId } from './peerTypes.js';

/** A message pushed host → app, as it arrives on `onMessage`. */
interface HostMessage {
    type: string;
    [k: string]: unknown;
}
/** An outbound `sendMessage` captured by the mock. */
interface SentMessage {
    type: string;
    data: Record<string, unknown>;
}
/** An outbound `protocolRequest` captured by the mock. */
interface ProtocolCall {
    protocol: string;
    method: string;
    params: unknown[];
}
/** Responder stub for a `protocolRequest(protocol, method, …)`. */
type ProtocolResponder = (params: unknown[]) => unknown;
/** Extra §4 discovery-global fields to publish alongside `transport` on install. */
interface MockHostGlobalExtras {
    runtimeVersion?: string;
    protocolVersion?: string;
    appMountPath?: string;
}
/** The controllable mock host returned by {@link createMockHost}. */
interface MockHost {
    /** The §4 host transport object (also published on the global by `install`). */
    transport: {
        sendMessage(type: string, data?: Record<string, unknown>): void;
        protocolRequest(protocol: string, method: string, params: unknown[]): Promise<unknown>;
        onMessage(handler: (msg: HostMessage) => void): {
            dispose(): void;
        };
    };
    /** Publish the transport at `globalThis.__immediatelyRun__` (npm-fetched path). */
    install(extras?: MockHostGlobalExtras): void;
    /** Remove the discovery global (call in `afterEach`). */
    uninstall(): void;
    /** Simulate a host → app push; delivered to every live `onMessage` handler. */
    emit(msg: HostMessage): void;
    /** Register a response for a `protocolRequest`; unstubbed calls reject. */
    stubProtocol(protocol: string, method: string, responder: ProtocolResponder): void;
    /** Every `sendMessage` the SDK made, in order. */
    readonly sent: SentMessage[];
    /** Every `protocolRequest` the SDK made, in order. */
    readonly protocolCalls: ProtocolCall[];
    /** Count of live `onMessage` listeners (leak checks). */
    handlerCount(): number;
}
/** Build a controllable mock host. Nothing is global until you call `install()`. */
declare function createMockHost(): MockHost;
/**
 * Peers in one peer room in memory (`@immediately-run/sdk/peers`), for tests. Time stands still
 * until a test moves it, so nothing depends on how fast the test runs:
 *
 *   const net = createPeerRoomNetwork();
 *   const hub = await net.open({ version: 1, decode });
 *   const guest = await net.join({ version: 1, decode });
 *   guest.send({ t: 'hello' });
 *   await net.settle();                 // the hub's listeners have run
 *   await net.disconnect(guest);        // both sides see `reconnecting`
 *   await net.reconnect(guest);         // and `connection` go up
 */
interface PeerRoomNetwork {
    /** Open the room. A network has one room; make another network for another room. */
    open<M>(options: OpenPeerRoomOptions<M>): Promise<PeerRoom<M>>;
    /**
     * Join with the newest invite, or with the one that was valid before the last `remove`. While the
     * hub is away, the promise waits as it does on the platform: until the hub is back, or until ten
     * minutes have passed (`advance`) and the room is over.
     */
    join<M>(options: PeerRoomOptions<M>, how?: {
        oldInvite?: boolean;
    }): Promise<PeerRoom<M>>;
    /** Wait until every message that is on its way has arrived, and the answers to it. */
    settle(): Promise<void>;
    /** Let time pass for the rooms, and deliver what is sent meanwhile. */
    advance(ms: number): Promise<void>;
    /** Cut a peer off from everybody, and wait until both sides have noticed. */
    disconnect(peer: {
        readonly me: PeerId;
    }): Promise<void>;
    /** End a cut, and wait until the peer is back. */
    reconnect(peer: {
        readonly me: PeerId;
    }): Promise<void>;
    /**
     * Put a peer's page out of sight. It stands still, like the phone of somebody who answers a
     * message. The guests of a hidden hub wait for it without a new connection.
     */
    hide(peer: {
        readonly me: PeerId;
    }): Promise<void>;
    /** The page is back, and gets what was sent to it meanwhile. */
    show(peer: {
        readonly me: PeerId;
    }): Promise<void>;
    /**
     * Reload a peer's page. Its old room object does nothing any more, and the promise has the new one,
     * with the same id. A hub that has named a successor comes back as a guest, any other as the hub.
     */
    reload<M>(peer: PeerRoom<M>): Promise<PeerRoom<M>>;
    /** End a peer without a goodbye, like a phone that dies. Its room object does nothing any more. */
    crash(peer: {
        readonly me: PeerId;
    }): Promise<void>;
    /** Lose this share of the `fast` messages, from 0 to 1, evenly spread. */
    loseFast(share: number): void;
    /** How often an app has called `showInvite`, and with which routes. */
    readonly invitesShown: ReadonlyArray<string | undefined>;
}
/** Build an empty network. Nothing is global, so tests can use as many as they like. */
declare function createPeerRoomNetwork(): PeerRoomNetwork;

export { type HostMessage, type MockHost, type MockHostGlobalExtras, type PeerRoomNetwork, type ProtocolCall, type ProtocolResponder, type SentMessage, createMockHost, createPeerRoomNetwork };
