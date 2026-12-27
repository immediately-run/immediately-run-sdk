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
const JOIN_MS = 3000;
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
  /** Whether the hub's place is free to take. Without it, a silent hub counts as gone. */
  mayClaim?(): boolean;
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

const invalid = (message: string) => new PeerRoomError('invalid-params', undefined, message);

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
  heardAt: number;
  awaySince: number;
}

interface Waiter {
  n: number;
  /** Set by `setSuccessor`: the promise is about this peer and nobody else. */
  successor?: PeerId;
  resolve(): void;
  reject(error: unknown): void;
}

/** A room, and what its owner needs besides what an app gets. */
export interface LocalRoom<M> extends PeerRoom<M> {
  /** Settles when this page is in, or cannot get in. */
  readonly entered: Promise<void>;
  readonly closed: boolean;
  readonly version: number;
  /** After a hot reload, the app's new code checks the messages. */
  useOptions(options: PeerRoomOptions<M>): void;
  /** The page went out of sight, or is back. The guests of a hub that is hidden wait longer. */
  setHidden(hidden: boolean): void;
  /** The page is gone, and says nothing. */
  vanish(): void;
}

/** Enter a room: as its hub when `opening`, otherwise as a guest or as whoever this page was. */
export const createLocalRoom = <M>(options: PeerRoomOptions<M>, setup: LocalRoomSetup, opening = false): LocalRoom<M> =>
  new LocalPeerRoom(options, setup, opening);

class LocalPeerRoom<M> implements LocalRoom<M> {
  readonly me: PeerId;
  peers: readonly Peer[] = [];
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
  private confirmed = 0;
  private waiters: Waiter[] = [];

  /** The connection last shown to the app for each peer, and how many there have been. */
  private readonly shown = new Map<PeerId, { link: string; count: number }>();
  private waiting: Array<{ from: PeerId; body: string }> = [];
  private waitingBytes = 0;
  private draining = false;
  private overfull = false;
  private readonly complained = new Set<PeerId>();
  private readonly messageListeners = new Set<(from: PeerId, message: M) => void>();
  private readonly peersListeners = new Set<(peers: readonly Peer[], hub: PeerId) => void>();
  private readonly stateListeners = new Set<(state: PeerRoomState, why?: PeerRoomClosedReason) => void>();

  constructor(options: PeerRoomOptions<M>, setup: LocalRoomSetup, opening = false) {
    this.options = options;
    this.setup = setup;
    this.me = setup.me;
    this.roster = setup.roster ?? null;
    this.startedAt = this.tickedAt = setup.clock.now();
    this.entered = new Promise((resolve, reject) => {
      this.enter = { resolve, reject };
    });
    setup.bus.listen((frame) => this.onFrame(frame));
    this.stopClock = setup.clock.every(LOCAL_ROOM_TICK_MS, () => this.tick());
    if (opening) this.hold();
    // A hub that reloads asks first: somebody may have taken over in the meantime.
    else if (this.isHub()) this.post({ kind: 'hold', hub: this.me, epoch: this.need().epoch });
    else this.knock();
  }

  get hub(): PeerId {
    return this.roster?.hub ?? this.me;
  }

  get closed(): boolean {
    return this.phase === 'closed';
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
    this.drainSoon();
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
    if (this.closed) throw new PeerRoomError('cancelled');
    if (route !== undefined && !/^\/(?![/\\])[^?#\\]*$/.test(route)) {
      throw invalid('route must be a path within the app, without a query or a fragment');
    }
    await this.setup.showInvite(this.need().secret, route);
  };

  remove = async (peer: PeerId): Promise<void> => {
    const roster = this.asHub();
    if (roster.removed.includes(peer)) return;
    if (peer === this.me || !(roster.members.some((m) => m.id === peer) || roster.known.includes(peer))) {
      throw invalid('remove needs another peer of this room');
    }
    const guest = this.guests.get(peer);
    if (guest) this.post({ kind: 'end', why: 'removed', to: guest.page });
    this.forget(peer);
    roster.known = roster.known.filter((id) => id !== peer);
    roster.removed.push(peer);
    roster.secret = localToken();
    this.share();
    await this.survives();
  };

  setOpen = async (open: boolean): Promise<void> => {
    const roster = this.asHub();
    if (roster.open === open) return;
    roster.open = open;
    this.share();
  };

  setSuccessor = async (peer: PeerId | null): Promise<void> => {
    const roster = this.asHub();
    if (peer !== null && (peer === this.me || !roster.members.some((m) => m.id === peer))) {
      throw invalid('setSuccessor needs another peer of this room');
    }
    if (roster.successor !== peer) {
      roster.successor = peer;
      this.confirmed = 0;
      this.share();
    }
    if (peer !== null) await this.survives(peer);
  };

  leave = (): void => {
    if (this.closed) return;
    if (this.phase === 'joining') {
      this.post({ kind: 'bye' });
      this.close('left', new PeerRoomError('cancelled'));
      return;
    }
    if (!this.isHub()) this.toHub({ kind: 'bye' });
    else if (this.need().onHubLost === 'successor' && this.need().successor) {
      const roster = this.need();
      const members = roster.members.filter((m) => m.id !== this.me);
      this.post({ kind: 'released', roster: { ...roster, members, known: [...roster.known, this.me] } });
    } else this.toGuests({ kind: 'end', why: 'hub-left' });
    this.close('left');
  };

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (!this.isHub() || !this.isConnected() || this.need().hubHidden === hidden) return;
    this.need().hubHidden = hidden;
    this.share();
  }

  vanish(): void {
    this.stop();
    this.phase = 'closed';
  }

  // ---- time

  private tick(): void {
    const now = this.setup.clock.now();
    const gap = now - this.tickedAt;
    this.tickedAt = now;
    if (gap > ASLEEP_MS) this.startCountsAgain(now, gap);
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
    const { hubHidden, hubWaitMs } = this.need();
    return hubHidden ? hubWaitMs : SILENCE_MS;
  }

  private startCountsAgain(now: number, gap: number): void {
    this.hubHeardAt = now;
    this.startedAt += gap;
    this.lostAt += gap;
    for (const guest of this.guests.values()) guest.heardAt = guest.awaySince = now;
  }

  private tickJoining(now: number): void {
    // Nobody claimed a newer place, so this page is still the hub.
    if (this.isHub()) this.hold();
    else if (now - this.startedAt >= JOIN_MS) this.close('hub-lost', new PeerRoomError('not-found', 'empty'));
    else this.knock();
  }

  private tickReconnecting(now: number): void {
    const { hubWaitMs, onHubLost, successor } = this.need();
    const past = now - this.lostAt - hubWaitMs;
    if (past < 0) this.knock();
    else if (onHubLost === 'close' || !successor || past >= TAKEOVER_MS) this.close('hub-lost');
    else if (successor === this.me && (this.setup.bus.mayClaim?.() ?? true)) this.claim();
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
    if (now - this.pingedAt < PING_MS || this.phase !== 'connected') return;
    this.pingedAt = now;
    this.toGuests({ kind: 'ping' });
    this.post({ kind: 'hold', hub: this.me, epoch: roster.epoch });
    this.setup.onChange?.(roster);
  }

  // ---- frames

  private onFrame(frame: LocalFrame): void {
    if (this.closed || frame.by === this.page || (frame.to !== undefined && frame.to !== this.page)) return;
    if (frame.kind === 'hold') this.onHold(frame);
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
    this.roster = { ...this.need(), hub, epoch, n: 0 };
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
    else if (frame.kind === 'confirm' && id === this.need().successor) {
      this.confirmed = Math.max(this.confirmed, frame.n);
      this.settle();
    }
  }

  private onKnock(frame: Extract<LocalFrame, { kind: 'knock' }>): void {
    const roster = this.need();
    const member = roster.members.find((m) => m.id === frame.id);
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
      this.guests.set(frame.id, { page: frame.by, heardAt: now, awaySince: now });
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
    if (roster.removed.includes(id)) return ['not-found', 'old-link'];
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
    else if (frame.kind === 'refuse') {
      if (this.phase === 'joining') this.close('network', new PeerRoomError(frame.code, frame.reason));
      // Refused on the way back: the hub has put us out, or the place went to somebody else.
      else if (this.phase === 'reconnecting') {
        this.close(frame.reason === 'old-link' ? 'removed' : frame.reason === 'full' ? 'full' : 'hub-lost');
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
    else if (this.isConnected()) callAll(this.stateListeners, 'connected');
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
    } else if (frame.kind === 'released') {
      this.roster = frame.roster;
      // The hub said that it is gone, so there is nothing to wait for.
      this.lose(this.setup.clock.now() - frame.roster.hubWaitMs);
      if (frame.roster.successor === this.me && this.phase === 'reconnecting') this.claim();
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
    if (this.phase === 'reconnecting') callAll(this.stateListeners, 'reconnecting');
    if (this.phase === 'reconnecting') this.knock();
  }

  /** Remember the hub's newest list, and tell a hub that relies on it. */
  private keep(): void {
    const roster = this.need();
    this.setup.onChange?.(roster);
    if (roster.successor === this.me) this.toHub({ kind: 'confirm', n: roster.n });
  }

  // ---- being the hub

  private isHub(): boolean {
    return this.roster?.hub === this.me;
  }

  private asHub(): LocalRoster {
    if (this.closed) throw new PeerRoomError('cancelled');
    if (!this.isHub()) throw new PeerRoomError('forbidden', undefined, 'Only the hub can do this');
    return this.need();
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
      if (id !== this.me) this.guests.set(id, { page: '', heardAt: now, awaySince: now });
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
        this.guests.set(member.id, { page: '', heardAt: now, awaySince: now });
      }
    }
    this.phase = 'connected';
    roster.hubHidden = this.hidden;
    this.setup.onChange?.(roster);
    this.post({ kind: 'hold', hub: this.me, epoch: roster.epoch });
    this.publish();
    if (first) this.enter.resolve();
    else if (this.isConnected()) callAll(this.stateListeners, 'connected');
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
    if (!roster.known.includes(id)) roster.known.push(id);
    if (roster.successor === id) {
      roster.successor = null;
      this.confirmed = 0;
    }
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

  /** Resolves once the successor holds the newest list, so that the change outlives this page. */
  private survives(successor?: PeerId): Promise<void> {
    return new Promise((resolve, reject) => {
      this.waiters.push({ n: this.need().n, successor, resolve, reject });
      this.settle();
    });
  }

  private settle(): void {
    if (this.waiters.length === 0) return;
    const roster = this.need();
    const over = this.closed || !this.isHub();
    this.waiters = this.waiters.filter((waiter) => {
      if (over || (waiter.successor && waiter.successor !== roster.successor)) {
        waiter.reject(new PeerRoomError('cancelled'));
        return false;
      }
      if (roster.successor && this.confirmed < waiter.n) return true;
      waiter.resolve();
      return false;
    });
  }

  // ---- what the app hears

  private deliver(from: PeerId, body: string): void {
    if (this.waitingBytes + body.length > MAX_WAITING_BYTES) {
      if (!this.overfull) console.warn('peer room: messages are being dropped, because nobody listens (onMessage)');
      this.overfull = true;
      return;
    }
    this.waiting.push({ from, body });
    this.waitingBytes += body.length;
    if (!this.draining) this.drain();
  }

  /** Not at once: the app may still be setting up, and React may subscribe twice. */
  private drainSoon(): void {
    if (this.draining || this.waiting.length === 0) return;
    this.draining = true;
    queueMicrotask(() => {
      this.draining = false;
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
    const { hub, members } = this.need();
    const peers = members.map(({ id, link, away }): Peer => {
      if (id === this.me) return { id, state: 'connected', connection: 1 };
      // A guest's connection to the hub is its own; the hub knows about everyone else's.
      const isMyLink = id === hub && hub !== this.me;
      const isAway = isMyLink ? this.phase !== 'connected' : away;
      return {
        id,
        state: isAway ? 'reconnecting' : 'connected',
        connection: this.count(id, isMyLink ? this.link : link, isAway),
      };
    });
    const same = JSON.stringify([peers, hub]) === JSON.stringify([this.peers, this.shownHub]);
    this.peers = peers;
    this.shownHub = hub;
    if (!same) callAll(this.peersListeners, peers, hub);
  }
  private shownHub: PeerId | null = null;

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
    this.waiting = [];
    this.settle();
    this.setup.onClosed?.({
      entered: !joining,
      why,
      refusal: refusal?.reason,
      secret: this.roster?.secret ?? this.setup.secret,
    });
    if (joining) this.enter.reject(refusal ?? new PeerRoomError('not-found', 'empty'));
    else callAll(this.stateListeners, 'closed', why);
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
