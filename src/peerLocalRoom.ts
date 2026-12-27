// A peer room without the platform (PEER_ROOMS_SPEC §10, R-PR-53): the room's rules over any bus
// that carries frames between copies of the app. `vite dev` runs it over a BroadcastChannel, tests
// over memory. It keeps the behaviour an app can see: the hub, places, reconnecting, handover and
// removal. It has none of the platform's keys, sealing or consent, because everybody on such a bus
// is the same developer. Nothing here may carry a real room.
//
// This module is not for apps, although `./*` makes it importable: use `peers` or `testing`.
import {
  PeerRoomError,
  type OpenPeerRoomOptions,
  type Peer,
  type PeerId,
  type PeerLane,
  type PeerRoom,
  type PeerRoomClosedReason,
  type PeerRoomErrorCode,
  type PeerRoomOptions,
  type PeerRoomReason,
  type PeerRoomState,
} from './peerTypes';

/** How often a room looks at its clocks. */
export const LOCAL_ROOM_TICK_MS = 500;
const PING_MS = 2000;
const SILENCE_MS = 5000;
const PLACE_KEPT_MS = 30_000;
const TAKEOVER_MS = 30_000;
/** How long the successor may take to confirm. */
const ANSWER_MS = 10_000;
/** A room whose hub has been away for this long is over. */
export const ROOM_OVER_MS = 10 * 60_000;
/** Guests wait this long for a silent hub while nobody is named to take over. */
const NOBODY_NAMED_MS = 90_000;
/** How many former peers a room remembers, and how many removed ones. */
const MAX_LISTED = 64;
/** A longer gap between ticks means that this page was asleep, not that the others were silent. */
const ASLEEP_MS = 3000;
const MAX_BYTES: Record<PeerLane, number> = { reliable: 256 * 1024, fast: 16 * 1024 };
/** What may wait for the first listener. */
const MAX_WAITING_BYTES = 4 * 1024 * 1024;

interface Member {
  id: PeerId;
  /** Names the member's current connection. A new one is a new connection. */
  link: string;
  away: boolean;
}

/** The hub's list of who is in the room, and the rules that a new hub has to carry on. */
export interface LocalRoster {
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

type FrameBody =
  | { kind: 'knock'; id: PeerId; secret: string; version: number; link: string }
  | { kind: 'admit'; link: string; roster: LocalRoster }
  | { kind: 'refuse'; code: PeerRoomErrorCode; reason: PeerRoomReason }
  | { kind: 'roster'; roster: LocalRoster }
  | { kind: 'confirm'; n: number }
  | { kind: 'hold'; hub: PeerId; epoch: number }
  | { kind: 'released'; roster: LocalRoster }
  | { kind: 'post'; for?: PeerId; lane: PeerLane; body: string }
  | { kind: 'message'; from: PeerId; lane: PeerLane; body: string }
  | { kind: 'ping' }
  | { kind: 'pong' }
  | { kind: 'bye' }
  | { kind: 'end'; why: PeerRoomClosedReason };

/** One frame on the bus. `by` and `to` name pages, not peers: a reloaded page is a new one. */
export type LocalFrame = FrameBody & { by: string; to?: string };

/** Carries frames to every other room on the same topic, in order. */
export interface LocalBus {
  post(frame: LocalFrame): void;
  listen(listener: (frame: LocalFrame) => void): void;
  close(): void;
  /**
   * What the platform's meeting point knows. Without one, a silent hub counts as gone. `reached`:
   * this page can reach it. `mayClaim`: the hub's place is free, and for this peer. `isReleased`: the
   * hub gave it up. `isOver`: it did so without a successor, or was away for too long.
   */
  service?: { reached(): boolean; mayClaim(): boolean; isReleased(): boolean; isOver(): boolean };
}

/** The time a room runs on, so that a test can turn it. */
export interface LocalClock {
  now(): number;
  every(ms: number, tick: () => void): () => void;
}

export interface LocalRoomSetup {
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
export interface LocalRoomEnd {
  /** False when this page never got in. */
  entered: boolean;
  why: PeerRoomClosedReason;
  /** Why this page was not let in. */
  refusal?: PeerRoomReason;
  /** The newest invite that this page knows. */
  secret: string;
}

export const localToken = (): string =>
  Array.from({ length: 4 }, () =>
    Math.floor(Math.random() * 0x1_0000_0000)
      .toString(36)
      .padStart(7, '0'),
  ).join('');

/** The first roster of a new room. Throws on options that the platform would refuse. */
export function firstRoster(options: OpenPeerRoomOptions<unknown>, me: PeerId, secret: string): LocalRoster {
  const { version, maxPeers = 8, onHubLost = 'close', hubWaitMs = 30_000 } = options;
  if (onHubLost === 'close' && options.hubWaitMs !== undefined) {
    throw invalid("hubWaitMs needs a room with onHubLost 'successor'");
  }
  const within = (value: number, low: number, high: number) => Number.isFinite(value) && value >= low && value <= high;
  if (!Number.isInteger(maxPeers) || !within(maxPeers, 2, 16)) throw invalid('maxPeers must be from 2 to 16');
  if (!within(hubWaitMs, 10_000, 120_000)) throw invalid('hubWaitMs must be from 10,000 to 120,000');
  if (onHubLost !== 'close' && onHubLost !== 'successor') throw invalid("onHubLost must be 'close' or 'successor'");
  return {
    epoch: 1,
    n: 1,
    hub: me,
    members: [{ id: me, link: localToken(), away: false }],
    known: [],
    removed: [],
    secret,
    open: true,
    successor: null,
    version,
    maxPeers,
    onHubLost,
    hubWaitMs,
    hubHidden: false,
  };
}

/** What a hub says that gives its place up: the list without it, for the successor. */
export const release = (roster: LocalRoster): FrameBody => ({
  kind: 'released',
  roster: {
    ...roster,
    members: roster.members.filter((m) => m.id !== roster.hub),
    known: [...roster.known, roster.hub],
  },
});

/** The hub's page goes away, or starts anew without the app's state. The successor takes over, and the place is kept. */
const handOver = (roster: LocalRoster): FrameBody => ({
  kind: 'released',
  roster: { ...roster, members: roster.members.map((m) => (m.id === roster.hub ? { ...m, away: true } : m)) },
});

const invalid = (message: string) => new PeerRoomError('invalid-params', undefined, message);

/** While nobody is named, only the hub's return can save the room, so that takes more patience. */
const hubWait = ({ successor, hubWaitMs }: LocalRoster): number => (successor ? hubWaitMs : NOBODY_NAMED_MS);

/** Refuses options that no room can work with. */
export function checkPeerOptions(options: PeerRoomOptions<unknown>): void {
  if (!Number.isInteger(options.version)) throw invalid('version must be a whole number');
  if (typeof options.decode !== 'function') throw invalid('decode must be a function');
}

/** UTF-8 length, without counting when the answer cannot matter. */
function isLargerThan(body: string, limit: number): boolean {
  if (body.length * 3 <= limit) return false;
  let bytes = 0;
  for (const char of body) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes > limit;
}

/** Calls every listener. One that throws is reported, and does not stop the others or the room. */
function callAll<A extends unknown[]>(listeners: Set<(...args: A) => void>, ...args: A): void {
  for (const listener of [...listeners]) {
    try {
      listener(...args);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

interface Guest {
  page: string;
  /** The newest list that the guest says it has. */
  confirmed: number;
  heardAt: number;
  awaySince: number;
}

/** A call of the hub that is done when it would survive a crash. They run one after the other. */
interface Change {
  /** Whom `setSuccessor` names. Absent for `remove`, which has put the peer out already. */
  successor?: PeerId | null;
  /** The list that has to be confirmed, and since when the hub waits for that. */
  n?: number;
  since: number;
  resolve(): void;
  reject(error: unknown): void;
}

/** A room, and what its owner needs besides what an app gets. */
export interface LocalRoom<M> extends PeerRoom<M> {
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
export const createLocalRoom = <M>(options: PeerRoomOptions<M>, setup: LocalRoomSetup, opening = false): LocalRoom<M> =>
  new LocalPeerRoom(options, setup, opening);

class LocalPeerRoom<M> implements LocalRoom<M> {
  readonly me: PeerId;
  // What the app sees. These change together with the call that tells it.
  peers: readonly Peer[] = [];
  hub: PeerId;
  successor: PeerId | null = null;
  state: PeerRoomState = 'connected';
  closedReason: PeerRoomClosedReason | null = null;
  readonly entered: Promise<void>;

  private options: PeerRoomOptions<M>;
  private readonly setup: LocalRoomSetup;
  private readonly page = localToken();
  private readonly stopClock: () => void;
  private enter: { resolve(): void; reject(error: unknown): void } = { resolve: () => {}, reject: () => {} };

  private phase: 'joining' | PeerRoomState = 'joining';
  private roster: LocalRoster | null;
  private link = localToken();
  private startedAt: number;
  private tickedAt: number;
  private pingedAt = 0;
  private hidden = false;
  private lostAt = 0;

  /** As a guest: the hub's page, and when it was last heard. */
  private hubPage: string | null = null;
  private hubHeardAt = 0;
  /** As the hub: the pages of the others. */
  private readonly guests = new Map<PeerId, Guest>();
  private changes: Change[] = [];
  private settling = false;

  /** The connection last shown to the app for each peer, and how many there have been. */
  private readonly shown = new Map<PeerId, { link: string; count: number }>();
  private waiting: Array<{ from: PeerId; body: string }> = [];
  private waitingBytes = 0;
  /** News and messages for the app, in the order in which they happened. */
  private news: Array<() => void> = [];
  private telling = false;
  /** What the newest item in `news` says. */
  private toldPeers = '';
  private toldHub: PeerId | null = null;
  private toldState: PeerRoomState = 'connected';
  private overfull = false;
  private readonly complained = new Set<PeerId>();
  private readonly messageListeners = new Set<(from: PeerId, message: M) => void>();
  private readonly peersListeners = new Set<(peers: readonly Peer[], hub: PeerId) => void>();
  private readonly stateListeners = new Set<(state: PeerRoomState, why?: PeerRoomClosedReason) => void>();

  constructor(options: PeerRoomOptions<M>, setup: LocalRoomSetup, opening = false) {
    this.options = options;
    this.setup = setup;
    this.me = this.hub = setup.me;
    this.roster = setup.roster ?? null;
    this.startedAt = this.tickedAt = setup.clock.now();
    this.entered = new Promise((resolve, reject) => {
      this.enter = { resolve, reject };
    });
    setup.bus.listen((frame) => this.onFrame(frame));
    this.stopClock = setup.clock.every(LOCAL_ROOM_TICK_MS, () => this.tick());
    if (opening) this.hold();
    // A hub that reloads asks first: somebody may have taken over in the meantime.
    else if (this.isHub()) {
      const roster = this.need();
      this.post({ kind: 'hold', hub: this.me, epoch: roster.epoch });
      // The app's state was in the page that is gone. The successor has a copy.
      if (roster.successor) this.post(handOver(roster));
    } else this.knock();
  }

  get closed(): boolean {
    return this.phase === 'closed';
  }

  get leads(): boolean {
    return this.isHub() && this.phase === 'connected';
  }

  get version(): number {
    return this.options.version;
  }

  useOptions(options: PeerRoomOptions<M>): void {
    this.options = options;
  }

  // ---- for the app

  send = (message: M, { to, lane = 'reliable' }: { to?: PeerId; lane?: PeerLane } = {}): void => {
    const body = JSON.stringify(message) as string | undefined;
    if (body === undefined) throw invalid('A message must be a JSON value');
    if (isLargerThan(body, MAX_BYTES[lane])) {
      throw new PeerRoomError(
        'invalid-params',
        'too-large',
        `A ${lane} message holds ${MAX_BYTES[lane]} bytes at most`,
      );
    }
    if (this.phase !== 'connected') return;
    if (this.isHub()) this.pass(this.me, to, lane, body);
    else this.toHub({ kind: 'post', for: to, lane, body });
  };

  onMessage = (listener: (from: PeerId, message: M) => void): (() => void) => {
    this.messageListeners.add(listener);
    // Not at once: the app may still be setting up, and React may subscribe twice.
    this.tell(() => this.drain());
    return () => void this.messageListeners.delete(listener);
  };

  onPeers = (listener: (peers: readonly Peer[], hub: PeerId) => void): (() => void) => {
    this.peersListeners.add(listener);
    return () => void this.peersListeners.delete(listener);
  };

  onState = (listener: (state: PeerRoomState, why?: PeerRoomClosedReason) => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => void this.stateListeners.delete(listener);
  };

  showInvite = async ({ route }: { route?: string } = {}): Promise<void> => {
    if (this.closed) throw new PeerRoomError('gone');
    if (route !== undefined && !/^\/(?![/\\])[^?#\\]*$/.test(route)) {
      throw invalid('route must be a path within the app, without a query or a fragment');
    }
    await this.setup.showInvite(this.need().secret, route);
  };

  remove = async (peer: PeerId): Promise<void> => {
    const roster = this.asHub();
    this.checkOther(peer);
    if (roster.removed.length >= MAX_LISTED) throw new PeerRoomError('conflict', 'too-many');
    const guest = this.guests.get(peer);
    if (guest) this.post({ kind: 'end', why: 'removed', to: guest.page });
    this.forget(peer);
    // The same person may have been here under another id, which nobody can see now.
    roster.known = [];
    roster.removed.push(peer);
    roster.secret = localToken();
    this.share();
    await this.change({ n: roster.n });
  };

  setOpen = async (open: boolean): Promise<void> => {
    const roster = this.asHub();
    if (roster.open === open) return;
    roster.open = open;
    this.share();
  };

  setSuccessor = async (peer: PeerId | null): Promise<void> => {
    if (this.asHub().onHubLost === 'close') throw invalid("setSuccessor needs a room with onHubLost 'successor'");
    if (peer !== null) this.checkOther(peer);
    await this.change({ successor: peer });
  };

  leave = (): void => {
    if (this.closed) return;
    if (this.phase === 'joining') {
      this.post({ kind: 'bye' });
      this.close('left', new PeerRoomError('cancelled'));
      return;
    }
    if (!this.isHub()) this.toHub({ kind: 'bye' });
    else this.post(release(this.need()));
    // What was still on its way to the app does not count any more.
    this.news = [];
    this.close('left');
  };

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (!this.isHub() || !this.isConnected() || this.need().hubHidden === hidden) return;
    this.need().hubHidden = hidden;
    this.share();
  }

  fail(): void {
    if (!this.isHub() && this.isConnected()) this.lose(this.hubHeardAt);
  }

  goAway(): void {
    if (this.leads && this.need().successor) this.post(handOver(this.need()));
  }

  vanish(): void {
    this.stop();
    this.phase = 'closed';
  }

  // ---- time

  private tick(): void {
    const now = this.setup.clock.now();
    this.wake(now);
    this.tickedAt = now;
    if (this.phase === 'joining') this.tickJoining(now);
    else if (this.phase === 'reconnecting') this.tickReconnecting(now);
    else if (this.isHub()) this.tickHub(now);
    // The wait for the hub counts once, from the start of its silence.
    else if (now - this.hubHeardAt > this.patience()) this.lose(this.hubHeardAt);
    else if (now - this.pingedAt >= PING_MS) {
      this.pingedAt = now;
      this.toHub({ kind: 'ping' });
      this.setup.onChange?.(this.need());
    }
  }

  private patience(): number {
    return this.need().hubHidden ? hubWait(this.need()) : SILENCE_MS;
  }

  /** Nobody counts the time in which it slept. Before anything else, or old news sets a wrong time. */
  private wake(now: number): void {
    const gap = now - this.tickedAt;
    if (gap <= ASLEEP_MS) return;
    this.tickedAt = now;
    this.hubHeardAt = now;
    this.startedAt += gap;
    this.lostAt += gap;
    for (const guest of this.guests.values()) guest.heardAt = guest.awaySince = now;
  }

  private tickJoining(now: number): void {
    // Nobody claimed a newer place, so this page is still the hub. A successor gets some time for it.
    if (this.isHub()) {
      if (!this.need().successor || now - this.startedAt >= ANSWER_MS) this.hold();
    }
    // The time that this page slept counts here: it is about what the user still remembers.
    else if (now >= (this.setup.quietUntil ?? Infinity)) {
      this.close('left', new PeerRoomError('forbidden', 'needs-click'));
    }
    // A hub that is away may be back soon: its user may just be sending the invite.
    else if (this.setup.bus.service?.isOver() || now - this.startedAt >= ROOM_OVER_MS) {
      this.close('ended', new PeerRoomError('not-found', 'ended'));
    } else this.knock();
  }

  private tickReconnecting(now: number): void {
    const { onHubLost, successor } = this.need();
    const { service } = this.setup.bus;
    const past = now - this.lostAt - hubWait(this.need());
    if (service?.isOver()) this.close('ended');
    else if (successor === this.me && service?.isReleased() && service.mayClaim()) this.claim();
    else if (past < 0) this.knock();
    else if (onHubLost === 'close' || !successor || past >= TAKEOVER_MS) {
      this.close(service?.reached() ?? true ? 'hub-lost' : 'network');
    } else if (successor === this.me && (service?.mayClaim() ?? true)) this.claim();
    else this.knock();
  }

  private tickHub(now: number): void {
    const roster = this.need();
    let changed = false;
    for (const member of [...roster.members]) {
      const guest = this.guests.get(member.id);
      if (!guest) continue;
      if (!member.away && now - guest.heardAt > SILENCE_MS) {
        member.away = changed = true;
        guest.awaySince = now;
      } else if (member.away && now - guest.awaySince >= PLACE_KEPT_MS) {
        this.forget(member.id);
        changed = true;
      }
    }
    if (changed) this.share();
    this.settle();
    this.showState();
    if (this.setup.bus.service?.isOver() && !this.hasGuests()) {
      this.close('ended');
      return;
    }
    if (now - this.pingedAt < PING_MS || this.phase !== 'connected') return;
    this.pingedAt = now;
    this.toGuests({ kind: 'ping' });
    this.post({ kind: 'hold', hub: this.me, epoch: roster.epoch });
    this.setup.onChange?.(roster);
  }

  // ---- frames

  private onFrame(frame: LocalFrame): void {
    if (this.closed || frame.by === this.page || (frame.to !== undefined && frame.to !== this.page)) return;
    this.wake(this.setup.clock.now());
    if (frame.kind === 'hold') this.onHold(frame);
    else if (frame.kind === 'released') this.onReleased(frame.roster);
    else if (this.isHub()) {
      if (this.phase === 'connected') this.onGuestFrame(frame);
    } else this.onHubFrame(frame);
  }

  private onHold({ by, hub, epoch }: { by: string; hub: PeerId; epoch: number }): void {
    const { roster } = this;
    if (!roster || roster.removed.includes(hub)) return;
    if (epoch < roster.epoch) {
      // An old hub is back and does not know yet.
      if (this.isHub()) this.post({ kind: 'hold', hub: this.me, epoch: roster.epoch });
    } else if (epoch > roster.epoch) this.follow(hub, epoch);
    else if (this.isHub()) {
      // The same tab twice, or a reload that overtook this page.
      if (hub === this.me && this.phase === 'connected') this.close('replaced');
    } else if (this.phase === 'reconnecting') this.knock();
    // The hub has reloaded: its new page does not know this one.
    else if (this.phase === 'connected' && by !== this.hubPage) this.lose(this.setup.clock.now());
  }

  /** Somebody else is the hub now. */
  private follow(hub: PeerId, epoch: number): void {
    const wasHub = this.isHub();
    const old = this.need();
    // Who was the hub has nobody left. The new hub will say who is there.
    const members = wasHub ? old.members.map((m) => ({ ...m, away: m.id !== this.me })) : old.members;
    this.roster = { ...old, hub, epoch, n: 0, successor: null, members };
    this.guests.clear();
    this.settle();
    if (this.phase === 'joining') {
      this.startedAt = this.setup.clock.now();
      this.knock();
    } else if (this.phase === 'connected' || wasHub) this.lose(this.setup.clock.now());
    else this.knock();
  }

  private onGuestFrame(frame: LocalFrame): void {
    if (frame.kind === 'knock') {
      this.onKnock(frame);
      return;
    }
    const entry = [...this.guests].find(([, guest]) => guest.page === frame.by);
    if (!entry) return;
    const [id, guest] = entry;
    if (frame.kind === 'bye') {
      this.forget(id);
      this.share();
      return;
    }
    if (this.need().members.find((m) => m.id === id)?.away) return;
    guest.heardAt = this.setup.clock.now();
    if (frame.kind === 'ping') this.post({ kind: 'pong', to: guest.page });
    else if (frame.kind === 'post') this.pass(id, frame.for, frame.lane, frame.body);
    else if (frame.kind === 'confirm') {
      guest.confirmed = Math.max(guest.confirmed, frame.n);
      this.settle();
    }
  }

  private onKnock(frame: Extract<LocalFrame, { kind: 'knock' }>): void {
    const roster = this.need();
    const member = roster.members.find((m) => m.id === frame.id);
    if (roster.removed.includes(frame.id)) {
      this.post({ kind: 'end', why: 'removed', to: frame.by });
      return;
    }
    const refusal = this.refusalFor(frame, member !== undefined);
    if (refusal) {
      this.post({ kind: 'refuse', to: frame.by, code: refusal[0], reason: refusal[1] });
      return;
    }
    const now = this.setup.clock.now();
    if (member?.link !== frame.link) {
      const old = this.guests.get(frame.id);
      // The same tab twice: the later one gets the place.
      if (old && old.page !== frame.by) this.post({ kind: 'end', why: 'replaced', to: old.page });
      this.guests.set(frame.id, { page: frame.by, confirmed: 0, heardAt: now, awaySince: now });
      if (member) Object.assign(member, { link: frame.link, away: false });
      else roster.members.push({ id: frame.id, link: frame.link, away: false });
      roster.known = roster.known.filter((id) => id !== frame.id);
      // The guest is admitted before anything the app sends on hearing of it.
      this.share(() => this.admit(frame));
    } else if (!member.away) this.admit(frame);
  }

  private refusalFor(
    { id, secret, version }: Extract<LocalFrame, { kind: 'knock' }>,
    isMember: boolean,
  ): [PeerRoomErrorCode, PeerRoomReason] | null {
    const roster = this.need();
    const isKnown = isMember || roster.known.includes(id);
    if (!isKnown && secret !== roster.secret) return ['not-found', 'old-link'];
    if (version !== roster.version) return ['conflict', 'app-version'];
    if (!isKnown && !roster.open) return ['conflict', 'closed'];
    if (!isMember && roster.members.length >= roster.maxPeers) return ['conflict', 'full'];
    return null;
  }

  private admit({ by, link }: { by: string; link: string }): void {
    this.post({ kind: 'admit', to: by, link, roster: this.need() });
  }

  private onHubFrame(frame: LocalFrame): void {
    if (frame.kind === 'admit') this.onAdmit(frame);
    else if (frame.kind === 'end' && frame.why === 'removed') {
      this.close('removed', new PeerRoomError('not-found', 'old-link'));
    } else if (frame.kind === 'refuse') {
      if (this.phase === 'joining') this.close('network', new PeerRoomError(frame.code, frame.reason));
      // Refused on the way back: the hub has put us out, or the place went to somebody else.
      else if (this.phase === 'reconnecting') {
        this.close(frame.reason === 'full' || frame.reason === 'old-link' ? frame.reason : 'hub-lost');
      }
    } else if (this.phase === 'connected' && frame.by === this.hubPage) this.onHubNews(frame);
  }

  private onAdmit({ by, link, roster }: Extract<LocalFrame, { kind: 'admit' }>): void {
    if (link !== this.link || this.phase === 'connected' || roster.epoch < (this.roster?.epoch ?? 0)) return;
    const back = this.phase === 'reconnecting';
    this.roster = roster;
    this.hubPage = by;
    this.hubHeardAt = this.setup.clock.now();
    this.phase = 'connected';
    this.keep();
    this.publish();
    if (!back) this.enter.resolve();
    this.showState();
  }

  private onHubNews(frame: LocalFrame): void {
    this.hubHeardAt = this.setup.clock.now();
    if (frame.kind === 'ping') this.toHub({ kind: 'pong' });
    else if (frame.kind === 'message') this.deliver(frame.from, frame.body);
    else if (frame.kind === 'end') this.close(frame.why);
    else if (frame.kind === 'roster') {
      this.roster = frame.roster;
      this.keep();
      this.publish();
    }
  }

  /** The hub gave its place up, so there is nothing to wait for. */
  private onReleased(roster: LocalRoster): void {
    if (this.roster && (this.isHub() || roster.epoch !== this.roster.epoch)) return;
    if (roster.onHubLost !== 'successor' || !roster.successor) {
      this.close('hub-left', new PeerRoomError('not-found', 'ended'));
    } else if (this.phase !== 'joining') {
      this.roster = roster;
      this.lose(this.setup.clock.now() - hubWait(roster));
      // The goodbye may be old: the hub can have come back since.
      if (roster.successor === this.me && (this.setup.bus.service?.mayClaim() ?? true)) this.claim();
    }
  }

  // ---- being a guest

  private knock(): void {
    this.post({
      kind: 'knock',
      id: this.me,
      secret: this.roster?.secret ?? this.setup.secret,
      version: this.options.version,
      link: this.link,
    });
  }

  private toHub(frame: FrameBody): void {
    if (this.hubPage) this.post({ ...frame, to: this.hubPage });
  }

  /** The connection to the hub is gone; `since` is when the wait for it began. */
  private lose(since: number): void {
    this.phase = 'reconnecting';
    this.hubPage = null;
    this.lostAt = since;
    this.link = localToken();
    this.publish();
    this.showState();
    this.knock();
  }

  /** Remember the hub's newest list, and say so: this peer may be the successor, or become it. */
  private keep(): void {
    const roster = this.need();
    this.setup.onChange?.(roster);
    this.toHub({ kind: 'confirm', n: roster.n });
  }

  // ---- being the hub

  private isHub(): boolean {
    return this.roster?.hub === this.me;
  }

  private asHub(): LocalRoster {
    if (this.closed) throw new PeerRoomError('gone');
    if (!this.isHub()) throw new PeerRoomError('conflict', 'not-hub');
    return this.need();
  }

  private checkOther(peer: PeerId): void {
    if (peer === this.me) throw invalid('This needs another peer than the hub');
    if (!this.need().members.some((m) => m.id === peer)) throw new PeerRoomError('not-found', 'no-such-peer');
  }

  private hasGuests(): boolean {
    return this.need().members.some((m) => m.id !== this.me && !m.away);
  }

  /** Take the place of a hub that is gone. */
  private claim(): void {
    const old = this.need();
    const now = this.setup.clock.now();
    this.roster = {
      ...old,
      epoch: old.epoch + 1,
      n: 1,
      hub: this.me,
      successor: null,
      members: old.members.map((m) => ({ ...m, away: m.id !== this.me })),
    };
    this.guests.clear();
    for (const { id } of old.members) {
      if (id !== this.me) this.guests.set(id, { page: '', confirmed: 0, heardAt: now, awaySince: now });
    }
    this.hold();
  }

  /** Be the hub from now on, and say so. */
  private hold(): void {
    const first = this.phase === 'joining';
    const roster = this.need();
    const now = this.setup.clock.now();
    for (const member of roster.members) {
      if (member.id === this.me) member.away = false;
      // After a reload: nobody is connected to this page yet.
      else if (!this.guests.has(member.id)) {
        member.away = true;
        this.guests.set(member.id, { page: '', confirmed: 0, heardAt: now, awaySince: now });
      }
    }
    this.phase = 'connected';
    roster.hubHidden = this.hidden;
    this.setup.onChange?.(roster);
    this.post({ kind: 'hold', hub: this.me, epoch: roster.epoch });
    this.publish();
    if (first) this.enter.resolve();
    this.showState();
  }

  private isConnected(): boolean {
    return this.phase === 'connected';
  }

  /** The list has changed: everybody gets the new one. */
  private share(before?: () => void): void {
    const roster = this.need();
    roster.n++;
    this.setup.onChange?.(roster);
    before?.();
    this.toGuests({ kind: 'roster', roster });
    this.settle();
    this.publish();
  }

  private forget(id: PeerId): void {
    const roster = this.need();
    roster.members = roster.members.filter((m) => m.id !== id);
    if (!roster.known.includes(id)) roster.known = [...roster.known, id].slice(-MAX_LISTED);
    if (roster.successor === id) roster.successor = null;
    this.guests.delete(id);
  }

  private toGuests(frame: FrameBody): void {
    for (const { id, away } of this.need().members) {
      const guest = this.guests.get(id);
      if (guest && !away) this.post({ ...frame, to: guest.page });
    }
  }

  private pass(from: PeerId, to: PeerId | undefined, lane: PeerLane, body: string): void {
    for (const { id, away } of [...this.need().members]) {
      if (id === from || away || (to !== undefined && to !== id)) continue;
      if (id === this.me) this.deliver(from, body);
      else this.post({ kind: 'message', from, lane, body, to: this.guests.get(id)?.page });
    }
  }

  /** Resolves when the change would outlive this page. Until then, later changes wait. */
  private change(what: { successor?: PeerId | null; n?: number }): Promise<void> {
    return new Promise((resolve, reject) => {
      this.changes.push({ ...what, since: this.setup.clock.now(), resolve, reject });
      this.settle();
    });
  }

  private settle(): void {
    // Finishing one change shares a new list, which leads back here.
    if (this.settling) return;
    this.settling = true;
    while (this.changes.length > 0 && this.finish(this.changes[0])) {
      this.changes.shift();
      if (this.changes.length > 0) this.changes[0].since = this.setup.clock.now();
    }
    this.settling = false;
  }

  /** Whether the oldest change is done, or can no longer be. */
  private finish(change: Change): boolean {
    if (this.closed) change.reject(new PeerRoomError('gone'));
    else if (!this.isHub()) change.reject(new PeerRoomError('conflict', 'not-hub'));
    else if (change.successor === undefined) return this.finishRemoval(change);
    else return this.finishNaming(change, change.successor);
    return true;
  }

  private finishNaming(change: Change, peer: PeerId | null): boolean {
    const roster = this.need();
    change.n ??= roster.n;
    if (peer !== null && !this.hasConfirmed(peer, change.n)) {
      if (this.guests.has(peer) && !this.isLate(change)) return false;
      change.reject(new PeerRoomError('timeout', 'no-answer'));
      return true;
    }
    if (roster.successor !== peer) {
      roster.successor = peer;
      this.share();
    }
    change.resolve();
    return true;
  }

  private finishRemoval(change: Change): boolean {
    const roster = this.need();
    if (roster.successor && !this.hasConfirmed(roster.successor, change.n ?? 0)) {
      if (!this.isLate(change)) return false;
      // It may only be silent, and still have the old list. So it must not take over any more.
      roster.successor = null;
      this.share();
    }
    change.resolve();
    return true;
  }

  private hasConfirmed = (id: PeerId, n: number): boolean => (this.guests.get(id)?.confirmed ?? 0) >= n;

  private isLate = (change: Change): boolean => this.setup.clock.now() - change.since >= ANSWER_MS;

  // ---- what the app hears

  /** Later, and in order: no listener runs inside a call of the app, or before earlier news. */
  private tell(item: () => void): void {
    this.news.push(item);
    if (this.telling) return;
    this.telling = true;
    queueMicrotask(() => {
      while (this.news.length > 0) this.news.shift()!();
      this.telling = false;
    });
  }

  private showState(): void {
    if (this.phase === 'joining' || this.phase === 'closed') return;
    const isAlone = this.isHub() && !this.hasGuests() && this.setup.bus.service?.reached() === false;
    const state = isAlone ? 'reconnecting' : this.phase;
    if (state === this.toldState) return;
    this.toldState = state;
    this.tell(() => {
      this.state = state;
      callAll(this.stateListeners, state);
    });
  }

  private deliver(from: PeerId, body: string): void {
    if (this.waitingBytes + body.length > MAX_WAITING_BYTES) {
      if (!this.overfull) console.warn('peer room: messages are being dropped, because nobody listens (onMessage)');
      this.overfull = true;
      return;
    }
    this.waitingBytes += body.length;
    this.tell(() => {
      this.waiting.push({ from, body });
      this.drain();
    });
  }

  private drain(): void {
    while (this.messageListeners.size > 0 && this.waiting.length > 0) {
      const { from, body } = this.waiting.shift()!;
      this.waitingBytes -= body.length;
      const message = this.decode(from, body);
      if (message !== null) callAll(this.messageListeners, from, message);
    }
  }

  private decode(from: PeerId, body: string): M | null {
    let message: M | null = null;
    try {
      message = this.options.decode(JSON.parse(body));
    } catch {
      // A decode that throws has not accepted the message.
    }
    if (message === null && !this.complained.has(from)) {
      this.complained.add(from);
      console.warn(`peer room: dropped a message from ${from} that decode did not accept (said once per peer)`);
    }
    return message;
  }

  private publish(): void {
    const { hub: newest, members, successor } = this.need();
    // The app hears of a new hub when this peer has reached it, not before.
    const hub = this.phase === 'reconnecting' ? this.toldHub ?? newest : newest;
    const peers = members.map(({ id, link, away }): Peer => {
      if (id === this.me) return { id, state: 'connected', connection: 1 };
      // A guest's connection to the hub is its own; the hub knows about everyone else's.
      const isMyLink = id === hub && hub !== this.me;
      const isAway = this.phase !== 'connected' || (!isMyLink && away);
      return {
        id,
        state: isAway ? 'reconnecting' : 'connected',
        // What a guest gets from another one comes through its own connection, too.
        connection: this.count(id, isMyLink ? this.link : this.isHub() ? link : this.link + link, isAway),
      };
    });
    const says = JSON.stringify([peers, hub, successor]);
    if (says === this.toldPeers) return;
    const isFirst = this.toldHub === null;
    this.toldPeers = says;
    this.toldHub = hub;
    const show = () => Object.assign(this, { peers, hub, successor });
    // Before the app has the room there is nobody to tell.
    if (isFirst) show();
    else {
      this.tell(() => {
        show();
        callAll(this.peersListeners, peers, hub);
      });
    }
  }

  /** Numbers the connections that this app has seen: a new one never repeats or goes back. */
  private count(id: PeerId, link: string, isAway: boolean): number {
    const seen = this.shown.get(id);
    if (seen && (isAway || seen.link === link)) return seen.count;
    const count = (seen?.count ?? 0) + 1;
    this.shown.set(id, { link, count });
    return count;
  }

  // ---- the end

  private close(why: PeerRoomClosedReason, refusal?: PeerRoomError): void {
    if (this.closed) return;
    const joining = this.phase === 'joining';
    this.stop();
    this.phase = 'closed';
    this.settle();
    this.setup.onClosed?.({
      entered: !joining,
      why,
      refusal: refusal?.reason,
      secret: this.roster?.secret ?? this.setup.secret,
    });
    if (joining) this.enter.reject(refusal ?? new PeerRoomError('not-found', 'empty'));
    else {
      const show = () => Object.assign(this, { state: 'closed', closedReason: why });
      // Who leaves knows it. Otherwise it comes after what is still on its way to the app.
      if (why === 'left') show();
      this.tell(() => {
        show();
        this.news = [];
        callAll(this.stateListeners, 'closed', why);
      });
    }
  }

  private stop(): void {
    this.stopClock();
    this.setup.bus.close();
  }

  private post(frame: FrameBody & { to?: string }): void {
    if (!this.closed) this.setup.bus.post({ ...frame, by: this.page });
  }

  private need(): LocalRoster {
    if (!this.roster) throw new PeerRoomError('cancelled');
    return this.roster;
  }
}
