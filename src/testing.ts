// Public testing utility — `@immediately-run/sdk/testing` (TESTING_AUTOMATION_SPEC
// §3/§7). A mock host transport so apps built on this SDK can unit-test their host
// interaction in CI, with no live bundler/host: drive the SDK's REAL transport path
// by installing this at the §4 discovery global, then `emit()` host→app pushes and
// assert your app reacts.
//
//   import { createMockHost } from '@immediately-run/sdk/testing';
//   const host = createMockHost();
//   host.install();                       // SDK now resolves this transport
//   host.stubProtocol('spaces', 'list', () => ({ ok: true, data: [] }));
//   // …render your app / call SDK functions…
//   host.emit({ type: 'mount-add', mount: { path: '/spaces/a', type: 'firestore', id: 'a' } });
//   expect(host.sent).toContainEqual({ type: 'request-mounts', data: {} });
//   host.uninstall();
//
// It implements the `sandboxUtils` host transport (sendMessage / protocolRequest /
// onMessage), so tests exercise the actual `transport()` resolution, the
// `addListener` type-filter, and `protocolRequest` round-trips — higher fidelity
// than mocking `./sandboxUtils` wholesale.

import {
  checkPeerOptions,
  firstRoster,
  LOCAL_ROOM_TICK_MS,
  ROOM_OVER_MS,
  createLocalRoom,
  localToken,
  type LocalBus,
  type LocalFrame,
  type LocalRoom,
  type LocalRoster,
} from './peerLocalRoom';
import type { OpenPeerRoomOptions, PeerId, PeerRoom, PeerRoomOptions } from './peerTypes';

/** A message pushed host → app, as it arrives on `onMessage`. */
export interface HostMessage {
  type: string;
  [k: string]: unknown;
}

/** An outbound `sendMessage` captured by the mock. */
export interface SentMessage {
  type: string;
  data: Record<string, unknown>;
}

/** An outbound `protocolRequest` captured by the mock. */
export interface ProtocolCall {
  protocol: string;
  method: string;
  params: unknown[];
}

/** Responder stub for a `protocolRequest(protocol, method, …)`. */
export type ProtocolResponder = (params: unknown[]) => unknown;

/** Extra §4 discovery-global fields to publish alongside `transport` on install. */
export interface MockHostGlobalExtras {
  runtimeVersion?: string;
  protocolVersion?: string;
  appMountPath?: string;
}

interface ImmediatelyRunGlobal extends MockHostGlobalExtras {
  transport?: unknown;
}

/** The controllable mock host returned by {@link createMockHost}. */
export interface MockHost {
  /** The §4 host transport object (also published on the global by `install`). */
  transport: {
    sendMessage(type: string, data?: Record<string, unknown>): void;
    protocolRequest(protocol: string, method: string, params: unknown[]): Promise<unknown>;
    onMessage(handler: (msg: HostMessage) => void): { dispose(): void };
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

const GLOBAL_KEY = '__immediatelyRun__';

/** Build a controllable mock host. Nothing is global until you call `install()`. */
export function createMockHost(): MockHost {
  const handlers = new Set<(msg: HostMessage) => void>();
  const sent: SentMessage[] = [];
  const protocolCalls: ProtocolCall[] = [];
  const responders = new Map<string, ProtocolResponder>();
  const key = (protocol: string, method: string) => `${protocol}::${method}`;

  const transport: MockHost['transport'] = {
    sendMessage(type, data = {}) {
      sent.push({ type, data });
    },
    protocolRequest(protocol, method, params) {
      protocolCalls.push({ protocol, method, params });
      const responder = responders.get(key(protocol, method));
      if (!responder) {
        return Promise.reject(new Error(`mockHost: no stub for protocolRequest('${protocol}', '${method}')`));
      }
      // Resolve async so callers observe real microtask ordering.
      return Promise.resolve().then(() => responder(params));
    },
    onMessage(handler) {
      handlers.add(handler);
      return { dispose: () => handlers.delete(handler) };
    },
  };

  const g = globalThis as { [GLOBAL_KEY]?: ImmediatelyRunGlobal };

  return {
    transport,
    install(extras = {}) {
      g[GLOBAL_KEY] = { ...extras, transport };
    },
    uninstall() {
      delete g[GLOBAL_KEY];
    },
    emit(msg) {
      // Copy so a handler that unsubscribes mid-emit doesn't mutate the live set.
      for (const handler of [...handlers]) handler(msg);
    },
    stubProtocol(protocol, method, responder) {
      responders.set(key(protocol, method), responder);
    },
    sent,
    protocolCalls,
    handlerCount: () => handlers.size,
  };
}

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
export interface PeerRoomNetwork {
  /** Open the room. A network has one room; make another network for another room. */
  open<M>(options: OpenPeerRoomOptions<M>): Promise<PeerRoom<M>>;
  /**
   * Join with the newest invite, or with the one that was valid before the last `remove`. While the
   * hub is away, the promise waits as it does on the platform: until the hub is back, or until ten
   * minutes have passed (`advance`) and the room is over.
   */
  join<M>(options: PeerRoomOptions<M>, how?: { oldInvite?: boolean }): Promise<PeerRoom<M>>;
  /** Wait until every message that is on its way has arrived, and the answers to it. */
  settle(): Promise<void>;
  /** Let time pass for the rooms, and deliver what is sent meanwhile. */
  advance(ms: number): Promise<void>;
  /** Cut a peer off from everybody, and wait until both sides have noticed. */
  disconnect(peer: { readonly me: PeerId }): Promise<void>;
  /** End a cut, and wait until the peer is back. */
  reconnect(peer: { readonly me: PeerId }): Promise<void>;
  /**
   * Put a peer's page out of sight. It stands still, like the phone of somebody who answers a
   * message. The guests of a hidden hub wait for it without a new connection.
   */
  hide(peer: { readonly me: PeerId }): Promise<void>;
  /** The page is back, and gets what was sent to it meanwhile. */
  show(peer: { readonly me: PeerId }): Promise<void>;
  /**
   * Reload a peer's page. Its old room object does nothing any more, and the promise has the new one,
   * with the same id. A hub that has named a successor comes back as a guest, any other as the hub.
   */
  reload<M>(peer: PeerRoom<M>): Promise<PeerRoom<M>>;
  /** End a peer without a goodbye, like a phone that dies. Its room object does nothing any more. */
  crash(peer: { readonly me: PeerId }): Promise<void>;
  /** Lose this share of the `fast` messages, from 0 to 1, evenly spread. */
  loseFast(share: number): void;
  /** How often an app has called `showInvite`, and with which routes. */
  readonly invitesShown: ReadonlyArray<string | undefined>;
}

/** Taken early, so that a test's fake timers do not hold the network up. */
const realSetTimeout = setTimeout;

/** A page on the network in memory. */
interface TestPage {
  room: LocalRoom<unknown> | null;
  cut: boolean;
  /** While the page stands still: what has arrived for it. */
  held: LocalFrame[] | null;
  listener: ((frame: LocalFrame) => void) | null;
  options: PeerRoomOptions<unknown>;
  /** What the tab remembers across a reload. */
  roster: LocalRoster | null;
}

/** Build an empty network. Nothing is global, so tests can use as many as they like. */
export function createPeerRoomNetwork(): PeerRoomNetwork {
  let now = 0;
  let lossShare = 0;
  let lossDebt = 0;
  let newest: LocalRoster | null = null;
  let oldSecret: string | null = null;
  // The platform's meeting point: when a hub last held its place, and whether the room is over.
  let heldAt = 0;
  let isOver = false;
  let isReleased = false;
  const pages = new Set<TestPage>();
  const ticks = new Set<() => void>();
  const invitesShown: Array<string | undefined> = [];
  const wire: Array<{ from: TestPage; text: string }> = [];

  const isLost = (frame: LocalFrame): boolean => {
    if (frame.kind !== 'post' && frame.kind !== 'message') return false;
    if (frame.lane !== 'fast') return false;
    lossDebt += lossShare;
    if (lossDebt < 1) return false;
    lossDebt -= 1;
    return true;
  };

  /** A hub that stands still or is cut off does not hold its place. */
  const holds = (page: TestPage): boolean => !page.cut && !page.held && (page.room?.leads ?? false);

  const renew = (): void => {
    if ([...pages].some(holds)) {
      heldAt = now;
      isReleased = false;
    } else if (now - heldAt >= ROOM_OVER_MS) isOver = true;
  };

  const settle = async (): Promise<void> => {
    // Listeners and promises run in microtasks, and may send again. A macrotask lets them finish.
    do {
      while (wire.length > 0) {
        const { from, text } = wire.shift()!;
        for (const page of [...pages]) {
          if (page === from || page.cut) continue;
          const frame = JSON.parse(text) as LocalFrame;
          if (page.held) page.held.push(frame);
          else page.listener?.(frame);
        }
      }
      await new Promise<void>((resolve) => void realSetTimeout(resolve, 0));
    } while (wire.length > 0);
  };

  const advance = async (ms: number): Promise<void> => {
    const until = now + ms;
    await settle();
    while (now < until) {
      now = Math.min(until, now + LOCAL_ROOM_TICK_MS);
      if (!isOver) renew();
      for (const tick of [...ticks]) tick();
      await settle();
    }
  };

  const connectPage = (page: TestPage): LocalBus => ({
    post: (frame) => {
      if (page.cut || isLost(frame)) return;
      if (frame.kind === 'released') {
        isReleased = true;
        isOver = frame.roster.onHubLost === 'close' || !frame.roster.successor;
      }
      wire.push({ from: page, text: JSON.stringify(frame) });
      // Without this, `await hub.remove(id)` would wait for ever: it needs an answer.
      if (wire.length === 1) realSetTimeout(() => void settle(), 0);
    },
    listen: (listener) => {
      page.listener = listener;
      pages.add(page);
    },
    close: () => {
      page.listener = null;
      pages.delete(page);
    },
    service: {
      reached: () => !page.cut,
      mayClaim: () => !page.cut && !isOver && newest?.successor === page.room?.me && ![...pages].some(holds),
      isReleased: () => !page.cut && isReleased,
      isOver: () => !page.cut && isOver,
    },
  });

  const enter = async <M>(
    options: PeerRoomOptions<M>,
    secret: string,
    { roster, me = localToken(), opening = false }: { roster?: LocalRoster; me?: PeerId; opening?: boolean } = {},
  ) => {
    const page: TestPage = { room: null, cut: false, held: null, listener: null, options, roster: null };
    const room = createLocalRoom<M>(
      options,
      {
        me,
        secret,
        roster,
        bus: connectPage(page),
        clock: {
          now: () => now,
          every: (_ms, tick) => {
            const tickAwake = () => page.held ?? tick();
            ticks.add(tickAwake);
            return () => void ticks.delete(tickAwake);
          },
        },
        showInvite: (_secret, route) => {
          invitesShown.push(route);
          return Promise.resolve();
        },
        onChange: (changed) => {
          page.roster = JSON.parse(JSON.stringify(changed)) as LocalRoster;
          if (changed.hub !== me || page.cut || (newest && changed.epoch < newest.epoch)) return;
          if (newest && newest.secret !== changed.secret) oldSecret = newest.secret;
          newest = { ...changed };
        },
      },
      opening,
    );
    page.room = room as unknown as LocalRoom<unknown>;
    let waiting = true;
    const entered = room.entered.finally(() => {
      waiting = false;
    });
    entered.catch(() => undefined);
    options.signal?.addEventListener('abort', () => waiting && room.leave(), { once: true });
    await settle();
    // From here on only the test moves the time. It may want the hub to come back first.
    if (waiting) await advance(LOCAL_ROOM_TICK_MS);
    await entered;
    return room;
  };

  const pageOf = (peer: { readonly me: PeerId }): TestPage => {
    const page = [...pages].find((p) => p.room?.me === peer.me);
    if (!page) throw new Error('This peer is not on this network, or its room is closed');
    return page;
  };

  return {
    invitesShown,
    settle,
    advance,
    async open(options) {
      if (newest) throw new Error('This network has a room already');
      checkPeerOptions(options);
      const me = localToken();
      const secret = localToken();
      return enter(options, secret, { roster: firstRoster(options, me, secret), me, opening: true });
    },
    async join(options, { oldInvite = false } = {}) {
      checkPeerOptions(options);
      const secret = oldInvite ? oldSecret : newest?.secret;
      if (!secret) throw new Error(oldInvite ? 'No invite has been replaced yet' : 'Open the room first');
      return enter(options, secret);
    },
    async disconnect(peer) {
      const page = pageOf(peer);
      page.cut = true;
      // Silence is noticed after five seconds, except that of a hub that is out of sight. What is
      // sent into a cut is lost, so that connection must not go on as if nothing had happened.
      await advance(6000);
      for (const other of pages) if (other === page || other.room?.hub === peer.me) other.room?.fail();
      await settle();
    },
    async reconnect(peer) {
      pageOf(peer).cut = false;
      await advance(1000);
    },
    async hide(peer) {
      const page = pageOf(peer);
      page.room?.setHidden(true);
      await settle();
      page.held ??= [];
    },
    async show(peer) {
      const page = pageOf(peer);
      const held = page.held ?? [];
      page.held = null;
      for (const frame of held) page.listener?.(frame);
      page.room?.setHidden(false);
      await advance(1000);
    },
    async reload<M>(peer: PeerRoom<M>) {
      const { room, roster, options } = pageOf(peer);
      if (!roster) throw new Error('This peer is not in the room yet');
      room?.goAway();
      room?.vanish();
      await settle();
      const mine = roster.hub === peer.me ? roster : undefined;
      return enter(options as PeerRoomOptions<M>, roster.secret, { roster: mine, me: peer.me });
    },
    async crash(peer) {
      pageOf(peer).room?.vanish();
      await settle();
    },
    loseFast(share) {
      if (!(share >= 0 && share <= 1)) throw new Error('share must be from 0 to 1');
      lossShare = share;
      lossDebt = 0;
    },
  };
}
