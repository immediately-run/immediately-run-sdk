import "./chunk-VHAA22YE.js";
import {
  PeerRoomError
} from "./peerTypes.js";
const LOCAL_ROOM_TICK_MS = 500;
const PING_MS = 2e3;
const SILENCE_MS = 5e3;
const PLACE_KEPT_MS = 3e4;
const TAKEOVER_MS = 3e4;
const ANSWER_MS = 1e4;
const ROOM_OVER_MS = 10 * 6e4;
const NOBODY_NAMED_MS = 9e4;
const MAX_LISTED = 64;
const ASLEEP_MS = 3e3;
const MAX_BYTES = { reliable: 256 * 1024, fast: 16 * 1024 };
const MAX_WAITING_BYTES = 4 * 1024 * 1024;
const localToken = () => Array.from(
  { length: 4 },
  () => Math.floor(Math.random() * 4294967296).toString(36).padStart(7, "0")
).join("");
function firstRoster(options, me, secret) {
  const { version, maxPeers = 8, onHubLost = "close", hubWaitMs = 3e4 } = options;
  if (onHubLost === "close" && options.hubWaitMs !== void 0) {
    throw invalid("hubWaitMs needs a room with onHubLost 'successor'");
  }
  const within = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
  if (!Number.isInteger(maxPeers) || !within(maxPeers, 2, 16)) throw invalid("maxPeers must be from 2 to 16");
  if (!within(hubWaitMs, 1e4, 12e4)) throw invalid("hubWaitMs must be from 10,000 to 120,000");
  if (onHubLost !== "close" && onHubLost !== "successor") throw invalid("onHubLost must be 'close' or 'successor'");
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
    hubHidden: false
  };
}
const release = (roster) => ({
  kind: "released",
  roster: {
    ...roster,
    members: roster.members.filter((m) => m.id !== roster.hub),
    known: [...roster.known, roster.hub]
  }
});
const handOver = (roster) => ({
  kind: "released",
  roster: { ...roster, members: roster.members.map((m) => m.id === roster.hub ? { ...m, away: true } : m) }
});
const invalid = (message) => new PeerRoomError("invalid-params", void 0, message);
const hubWait = ({ successor, hubWaitMs }) => successor ? hubWaitMs : NOBODY_NAMED_MS;
function checkPeerOptions(options) {
  if (!Number.isInteger(options.version)) throw invalid("version must be a whole number");
  if (typeof options.decode !== "function") throw invalid("decode must be a function");
}
function isLargerThan(body, limit) {
  if (body.length * 3 <= limit) return false;
  let bytes = 0;
  for (const char of body) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return bytes > limit;
}
function callAll(listeners, ...args) {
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
const createLocalRoom = (options, setup, opening = false) => new LocalPeerRoom(options, setup, opening);
class LocalPeerRoom {
  constructor(options, setup, opening = false) {
    // What the app sees. These change together with the call that tells it.
    this.peers = [];
    this.successor = null;
    this.state = "connected";
    this.closedReason = null;
    this.page = localToken();
    this.enter = { resolve: () => {
    }, reject: () => {
    } };
    this.phase = "joining";
    this.link = localToken();
    this.pingedAt = 0;
    this.hidden = false;
    this.lostAt = 0;
    /** As a guest: the hub's page, and when it was last heard. */
    this.hubPage = null;
    this.hubHeardAt = 0;
    /** As the hub: the pages of the others. */
    this.guests = /* @__PURE__ */ new Map();
    this.changes = [];
    this.settling = false;
    /** The connection last shown to the app for each peer, and how many there have been. */
    this.shown = /* @__PURE__ */ new Map();
    this.waiting = [];
    this.waitingBytes = 0;
    /** News and messages for the app, in the order in which they happened. */
    this.news = [];
    this.telling = false;
    /** What the newest item in `news` says. */
    this.toldPeers = "";
    this.toldHub = null;
    this.toldState = "connected";
    this.overfull = false;
    this.complained = /* @__PURE__ */ new Set();
    this.messageListeners = /* @__PURE__ */ new Set();
    this.peersListeners = /* @__PURE__ */ new Set();
    this.stateListeners = /* @__PURE__ */ new Set();
    // ---- for the app
    this.send = (message, { to, lane = "reliable" } = {}) => {
      const body = JSON.stringify(message);
      if (body === void 0) throw invalid("A message must be a JSON value");
      if (isLargerThan(body, MAX_BYTES[lane])) {
        throw new PeerRoomError(
          "invalid-params",
          "too-large",
          `A ${lane} message holds ${MAX_BYTES[lane]} bytes at most`
        );
      }
      if (this.phase !== "connected") return;
      if (this.isHub()) this.pass(this.me, to, lane, body);
      else this.toHub({ kind: "post", for: to, lane, body });
    };
    this.onMessage = (listener) => {
      this.messageListeners.add(listener);
      this.tell(() => this.drain());
      return () => void this.messageListeners.delete(listener);
    };
    this.onPeers = (listener) => {
      this.peersListeners.add(listener);
      return () => void this.peersListeners.delete(listener);
    };
    this.onState = (listener) => {
      this.stateListeners.add(listener);
      return () => void this.stateListeners.delete(listener);
    };
    this.showInvite = async ({ route } = {}) => {
      if (this.closed) throw new PeerRoomError("gone");
      if (route !== void 0 && !/^\/(?![/\\])[^?#\\]*$/.test(route)) {
        throw invalid("route must be a path within the app, without a query or a fragment");
      }
      await this.setup.showInvite(this.need().secret, route);
    };
    this.remove = async (peer) => {
      const roster = this.asHub();
      this.checkOther(peer);
      if (roster.removed.length >= MAX_LISTED) throw new PeerRoomError("conflict", "too-many");
      const guest = this.guests.get(peer);
      if (guest) this.post({ kind: "end", why: "removed", to: guest.page });
      this.forget(peer);
      roster.known = [];
      roster.removed.push(peer);
      roster.secret = localToken();
      this.share();
      await this.change({ n: roster.n });
    };
    this.setOpen = async (open) => {
      const roster = this.asHub();
      if (roster.open === open) return;
      roster.open = open;
      this.share();
    };
    this.setSuccessor = async (peer) => {
      if (this.asHub().onHubLost === "close") throw invalid("setSuccessor needs a room with onHubLost 'successor'");
      if (peer !== null) this.checkOther(peer);
      await this.change({ successor: peer });
    };
    this.leave = () => {
      if (this.closed) return;
      if (this.phase === "joining") {
        this.post({ kind: "bye" });
        this.close("left", new PeerRoomError("cancelled"));
        return;
      }
      if (!this.isHub()) this.toHub({ kind: "bye" });
      else this.post(release(this.need()));
      this.news = [];
      this.close("left");
    };
    this.hasConfirmed = (id, n) => (this.guests.get(id)?.confirmed ?? 0) >= n;
    this.isLate = (change) => this.setup.clock.now() - change.since >= ANSWER_MS;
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
    else if (this.isHub()) {
      const roster = this.need();
      this.post({ kind: "hold", hub: this.me, epoch: roster.epoch });
      if (roster.successor) this.post(handOver(roster));
    } else this.knock();
  }
  get closed() {
    return this.phase === "closed";
  }
  get leads() {
    return this.isHub() && this.phase === "connected";
  }
  get version() {
    return this.options.version;
  }
  useOptions(options) {
    this.options = options;
  }
  setHidden(hidden) {
    this.hidden = hidden;
    if (!this.isHub() || !this.isConnected() || this.need().hubHidden === hidden) return;
    this.need().hubHidden = hidden;
    this.share();
  }
  fail() {
    if (!this.isHub() && this.isConnected()) this.lose(this.hubHeardAt);
  }
  goAway() {
    if (this.leads && this.need().successor) this.post(handOver(this.need()));
  }
  vanish() {
    this.stop();
    this.phase = "closed";
  }
  // ---- time
  tick() {
    const now = this.setup.clock.now();
    this.wake(now);
    this.tickedAt = now;
    if (this.phase === "joining") this.tickJoining(now);
    else if (this.phase === "reconnecting") this.tickReconnecting(now);
    else if (this.isHub()) this.tickHub(now);
    else if (now - this.hubHeardAt > this.patience()) this.lose(this.hubHeardAt);
    else if (now - this.pingedAt >= PING_MS) {
      this.pingedAt = now;
      this.toHub({ kind: "ping" });
      this.setup.onChange?.(this.need());
    }
  }
  patience() {
    return this.need().hubHidden ? hubWait(this.need()) : SILENCE_MS;
  }
  /** Nobody counts the time in which it slept. Before anything else, or old news sets a wrong time. */
  wake(now) {
    const gap = now - this.tickedAt;
    if (gap <= ASLEEP_MS) return;
    this.tickedAt = now;
    this.hubHeardAt = now;
    this.startedAt += gap;
    this.lostAt += gap;
    for (const guest of this.guests.values()) guest.heardAt = guest.awaySince = now;
  }
  tickJoining(now) {
    if (this.isHub()) {
      if (!this.need().successor || now - this.startedAt >= ANSWER_MS) this.hold();
    } else if (now >= (this.setup.quietUntil ?? Infinity)) {
      this.close("left", new PeerRoomError("forbidden", "needs-click"));
    } else if (this.setup.bus.service?.isOver() || now - this.startedAt >= ROOM_OVER_MS) {
      this.close("ended", new PeerRoomError("not-found", "ended"));
    } else this.knock();
  }
  tickReconnecting(now) {
    const { onHubLost, successor } = this.need();
    const { service } = this.setup.bus;
    const past = now - this.lostAt - hubWait(this.need());
    if (service?.isOver()) this.close("ended");
    else if (successor === this.me && service?.isReleased() && service.mayClaim()) this.claim();
    else if (past < 0) this.knock();
    else if (onHubLost === "close" || !successor || past >= TAKEOVER_MS) {
      this.close(service?.reached() ?? true ? "hub-lost" : "network");
    } else if (successor === this.me && (service?.mayClaim() ?? true)) this.claim();
    else this.knock();
  }
  tickHub(now) {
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
      this.close("ended");
      return;
    }
    if (now - this.pingedAt < PING_MS || this.phase !== "connected") return;
    this.pingedAt = now;
    this.toGuests({ kind: "ping" });
    this.post({ kind: "hold", hub: this.me, epoch: roster.epoch });
    this.setup.onChange?.(roster);
  }
  // ---- frames
  onFrame(frame) {
    if (this.closed || frame.by === this.page || frame.to !== void 0 && frame.to !== this.page) return;
    this.wake(this.setup.clock.now());
    if (frame.kind === "hold") this.onHold(frame);
    else if (frame.kind === "released") this.onReleased(frame.roster);
    else if (this.isHub()) {
      if (this.phase === "connected") this.onGuestFrame(frame);
    } else this.onHubFrame(frame);
  }
  onHold({ by, hub, epoch }) {
    const { roster } = this;
    if (!roster || roster.removed.includes(hub)) return;
    if (epoch < roster.epoch) {
      if (this.isHub()) this.post({ kind: "hold", hub: this.me, epoch: roster.epoch });
    } else if (epoch > roster.epoch) this.follow(hub, epoch);
    else if (this.isHub()) {
      if (hub === this.me && this.phase === "connected") this.close("replaced");
    } else if (this.phase === "reconnecting") this.knock();
    else if (this.phase === "connected" && by !== this.hubPage) this.lose(this.setup.clock.now());
  }
  /** Somebody else is the hub now. */
  follow(hub, epoch) {
    const wasHub = this.isHub();
    const old = this.need();
    const members = wasHub ? old.members.map((m) => ({ ...m, away: m.id !== this.me })) : old.members;
    this.roster = { ...old, hub, epoch, n: 0, successor: null, members };
    this.guests.clear();
    this.settle();
    if (this.phase === "joining") {
      this.startedAt = this.setup.clock.now();
      this.knock();
    } else if (this.phase === "connected" || wasHub) this.lose(this.setup.clock.now());
    else this.knock();
  }
  onGuestFrame(frame) {
    if (frame.kind === "knock") {
      this.onKnock(frame);
      return;
    }
    const entry = [...this.guests].find(([, guest2]) => guest2.page === frame.by);
    if (!entry) return;
    const [id, guest] = entry;
    if (frame.kind === "bye") {
      this.forget(id);
      this.share();
      return;
    }
    if (this.need().members.find((m) => m.id === id)?.away) return;
    guest.heardAt = this.setup.clock.now();
    if (frame.kind === "ping") this.post({ kind: "pong", to: guest.page });
    else if (frame.kind === "post") this.pass(id, frame.for, frame.lane, frame.body);
    else if (frame.kind === "confirm") {
      guest.confirmed = Math.max(guest.confirmed, frame.n);
      this.settle();
    }
  }
  onKnock(frame) {
    const roster = this.need();
    const member = roster.members.find((m) => m.id === frame.id);
    if (roster.removed.includes(frame.id)) {
      this.post({ kind: "end", why: "removed", to: frame.by });
      return;
    }
    const refusal = this.refusalFor(frame, member !== void 0);
    if (refusal) {
      this.post({ kind: "refuse", to: frame.by, code: refusal[0], reason: refusal[1] });
      return;
    }
    const now = this.setup.clock.now();
    if (member?.link !== frame.link) {
      const old = this.guests.get(frame.id);
      if (old && old.page !== frame.by) this.post({ kind: "end", why: "replaced", to: old.page });
      this.guests.set(frame.id, { page: frame.by, confirmed: 0, heardAt: now, awaySince: now });
      if (member) Object.assign(member, { link: frame.link, away: false });
      else roster.members.push({ id: frame.id, link: frame.link, away: false });
      roster.known = roster.known.filter((id) => id !== frame.id);
      this.share(() => this.admit(frame));
    } else if (!member.away) this.admit(frame);
  }
  refusalFor({ id, secret, version }, isMember) {
    const roster = this.need();
    const isKnown = isMember || roster.known.includes(id);
    if (!isKnown && secret !== roster.secret) return ["not-found", "old-link"];
    if (version !== roster.version) return ["conflict", "app-version"];
    if (!isKnown && !roster.open) return ["conflict", "closed"];
    if (!isMember && roster.members.length >= roster.maxPeers) return ["conflict", "full"];
    return null;
  }
  admit({ by, link }) {
    this.post({ kind: "admit", to: by, link, roster: this.need() });
  }
  onHubFrame(frame) {
    if (frame.kind === "admit") this.onAdmit(frame);
    else if (frame.kind === "end" && frame.why === "removed") {
      this.close("removed", new PeerRoomError("not-found", "old-link"));
    } else if (frame.kind === "refuse") {
      if (this.phase === "joining") this.close("network", new PeerRoomError(frame.code, frame.reason));
      else if (this.phase === "reconnecting") {
        this.close(frame.reason === "full" || frame.reason === "old-link" ? frame.reason : "hub-lost");
      }
    } else if (this.phase === "connected" && frame.by === this.hubPage) this.onHubNews(frame);
  }
  onAdmit({ by, link, roster }) {
    if (link !== this.link || this.phase === "connected" || roster.epoch < (this.roster?.epoch ?? 0)) return;
    const back = this.phase === "reconnecting";
    this.roster = roster;
    this.hubPage = by;
    this.hubHeardAt = this.setup.clock.now();
    this.phase = "connected";
    this.keep();
    this.publish();
    if (!back) this.enter.resolve();
    this.showState();
  }
  onHubNews(frame) {
    this.hubHeardAt = this.setup.clock.now();
    if (frame.kind === "ping") this.toHub({ kind: "pong" });
    else if (frame.kind === "message") this.deliver(frame.from, frame.body);
    else if (frame.kind === "end") this.close(frame.why);
    else if (frame.kind === "roster") {
      this.roster = frame.roster;
      this.keep();
      this.publish();
    }
  }
  /** The hub gave its place up, so there is nothing to wait for. */
  onReleased(roster) {
    if (this.roster && (this.isHub() || roster.epoch !== this.roster.epoch)) return;
    if (roster.onHubLost !== "successor" || !roster.successor) {
      this.close("hub-left", new PeerRoomError("not-found", "ended"));
    } else if (this.phase !== "joining") {
      this.roster = roster;
      this.lose(this.setup.clock.now() - hubWait(roster));
      if (roster.successor === this.me && (this.setup.bus.service?.mayClaim() ?? true)) this.claim();
    }
  }
  // ---- being a guest
  knock() {
    this.post({
      kind: "knock",
      id: this.me,
      secret: this.roster?.secret ?? this.setup.secret,
      version: this.options.version,
      link: this.link
    });
  }
  toHub(frame) {
    if (this.hubPage) this.post({ ...frame, to: this.hubPage });
  }
  /** The connection to the hub is gone; `since` is when the wait for it began. */
  lose(since) {
    this.phase = "reconnecting";
    this.hubPage = null;
    this.lostAt = since;
    this.link = localToken();
    this.publish();
    this.showState();
    this.knock();
  }
  /** Remember the hub's newest list, and say so: this peer may be the successor, or become it. */
  keep() {
    const roster = this.need();
    this.setup.onChange?.(roster);
    this.toHub({ kind: "confirm", n: roster.n });
  }
  // ---- being the hub
  isHub() {
    return this.roster?.hub === this.me;
  }
  asHub() {
    if (this.closed) throw new PeerRoomError("gone");
    if (!this.isHub()) throw new PeerRoomError("conflict", "not-hub");
    return this.need();
  }
  checkOther(peer) {
    if (peer === this.me) throw invalid("This needs another peer than the hub");
    if (!this.need().members.some((m) => m.id === peer)) throw new PeerRoomError("not-found", "no-such-peer");
  }
  hasGuests() {
    return this.need().members.some((m) => m.id !== this.me && !m.away);
  }
  /** Take the place of a hub that is gone. */
  claim() {
    const old = this.need();
    const now = this.setup.clock.now();
    this.roster = {
      ...old,
      epoch: old.epoch + 1,
      n: 1,
      hub: this.me,
      successor: null,
      members: old.members.map((m) => ({ ...m, away: m.id !== this.me }))
    };
    this.guests.clear();
    for (const { id } of old.members) {
      if (id !== this.me) this.guests.set(id, { page: "", confirmed: 0, heardAt: now, awaySince: now });
    }
    this.hold();
  }
  /** Be the hub from now on, and say so. */
  hold() {
    const first = this.phase === "joining";
    const roster = this.need();
    const now = this.setup.clock.now();
    for (const member of roster.members) {
      if (member.id === this.me) member.away = false;
      else if (!this.guests.has(member.id)) {
        member.away = true;
        this.guests.set(member.id, { page: "", confirmed: 0, heardAt: now, awaySince: now });
      }
    }
    this.phase = "connected";
    roster.hubHidden = this.hidden;
    this.setup.onChange?.(roster);
    this.post({ kind: "hold", hub: this.me, epoch: roster.epoch });
    this.publish();
    if (first) this.enter.resolve();
    this.showState();
  }
  isConnected() {
    return this.phase === "connected";
  }
  /** The list has changed: everybody gets the new one. */
  share(before) {
    const roster = this.need();
    roster.n++;
    this.setup.onChange?.(roster);
    before?.();
    this.toGuests({ kind: "roster", roster });
    this.settle();
    this.publish();
  }
  forget(id) {
    const roster = this.need();
    roster.members = roster.members.filter((m) => m.id !== id);
    if (!roster.known.includes(id)) roster.known = [...roster.known, id].slice(-MAX_LISTED);
    if (roster.successor === id) roster.successor = null;
    this.guests.delete(id);
  }
  toGuests(frame) {
    for (const { id, away } of this.need().members) {
      const guest = this.guests.get(id);
      if (guest && !away) this.post({ ...frame, to: guest.page });
    }
  }
  pass(from, to, lane, body) {
    for (const { id, away } of [...this.need().members]) {
      if (id === from || away || to !== void 0 && to !== id) continue;
      if (id === this.me) this.deliver(from, body);
      else this.post({ kind: "message", from, lane, body, to: this.guests.get(id)?.page });
    }
  }
  /** Resolves when the change would outlive this page. Until then, later changes wait. */
  change(what) {
    return new Promise((resolve, reject) => {
      this.changes.push({ ...what, since: this.setup.clock.now(), resolve, reject });
      this.settle();
    });
  }
  settle() {
    if (this.settling) return;
    this.settling = true;
    while (this.changes.length > 0 && this.finish(this.changes[0])) {
      this.changes.shift();
      if (this.changes.length > 0) this.changes[0].since = this.setup.clock.now();
    }
    this.settling = false;
  }
  /** Whether the oldest change is done, or can no longer be. */
  finish(change) {
    if (this.closed) change.reject(new PeerRoomError("gone"));
    else if (!this.isHub()) change.reject(new PeerRoomError("conflict", "not-hub"));
    else if (change.successor === void 0) return this.finishRemoval(change);
    else return this.finishNaming(change, change.successor);
    return true;
  }
  finishNaming(change, peer) {
    const roster = this.need();
    change.n ?? (change.n = roster.n);
    if (peer !== null && !this.hasConfirmed(peer, change.n)) {
      if (this.guests.has(peer) && !this.isLate(change)) return false;
      change.reject(new PeerRoomError("timeout", "no-answer"));
      return true;
    }
    if (roster.successor !== peer) {
      roster.successor = peer;
      this.share();
    }
    change.resolve();
    return true;
  }
  finishRemoval(change) {
    const roster = this.need();
    if (roster.successor && !this.hasConfirmed(roster.successor, change.n ?? 0)) {
      if (!this.isLate(change)) return false;
      roster.successor = null;
      this.share();
    }
    change.resolve();
    return true;
  }
  // ---- what the app hears
  /** Later, and in order: no listener runs inside a call of the app, or before earlier news. */
  tell(item) {
    this.news.push(item);
    if (this.telling) return;
    this.telling = true;
    queueMicrotask(() => {
      while (this.news.length > 0) this.news.shift()();
      this.telling = false;
    });
  }
  showState() {
    if (this.phase === "joining" || this.phase === "closed") return;
    const isAlone = this.isHub() && !this.hasGuests() && this.setup.bus.service?.reached() === false;
    const state = isAlone ? "reconnecting" : this.phase;
    if (state === this.toldState) return;
    this.toldState = state;
    this.tell(() => {
      this.state = state;
      callAll(this.stateListeners, state);
    });
  }
  deliver(from, body) {
    if (this.waitingBytes + body.length > MAX_WAITING_BYTES) {
      if (!this.overfull) console.warn("peer room: messages are being dropped, because nobody listens (onMessage)");
      this.overfull = true;
      return;
    }
    this.waitingBytes += body.length;
    this.tell(() => {
      this.waiting.push({ from, body });
      this.drain();
    });
  }
  drain() {
    while (this.messageListeners.size > 0 && this.waiting.length > 0) {
      const { from, body } = this.waiting.shift();
      this.waitingBytes -= body.length;
      const message = this.decode(from, body);
      if (message !== null) callAll(this.messageListeners, from, message);
    }
  }
  decode(from, body) {
    let message = null;
    try {
      message = this.options.decode(JSON.parse(body));
    } catch {
    }
    if (message === null && !this.complained.has(from)) {
      this.complained.add(from);
      console.warn(`peer room: dropped a message from ${from} that decode did not accept (said once per peer)`);
    }
    return message;
  }
  publish() {
    const { hub: newest, members, successor } = this.need();
    const hub = this.phase === "reconnecting" ? this.toldHub ?? newest : newest;
    const peers = members.map(({ id, link, away }) => {
      if (id === this.me) return { id, state: "connected", connection: 1 };
      const isMyLink = id === hub && hub !== this.me;
      const isAway = this.phase !== "connected" || !isMyLink && away;
      return {
        id,
        state: isAway ? "reconnecting" : "connected",
        // What a guest gets from another one comes through its own connection, too.
        connection: this.count(id, isMyLink ? this.link : this.isHub() ? link : this.link + link, isAway)
      };
    });
    const says = JSON.stringify([peers, hub, successor]);
    if (says === this.toldPeers) return;
    const isFirst = this.toldHub === null;
    this.toldPeers = says;
    this.toldHub = hub;
    const show = () => Object.assign(this, { peers, hub, successor });
    if (isFirst) show();
    else {
      this.tell(() => {
        show();
        callAll(this.peersListeners, peers, hub);
      });
    }
  }
  /** Numbers the connections that this app has seen: a new one never repeats or goes back. */
  count(id, link, isAway) {
    const seen = this.shown.get(id);
    if (seen && (isAway || seen.link === link)) return seen.count;
    const count = (seen?.count ?? 0) + 1;
    this.shown.set(id, { link, count });
    return count;
  }
  // ---- the end
  close(why, refusal) {
    if (this.closed) return;
    const joining = this.phase === "joining";
    this.stop();
    this.phase = "closed";
    this.settle();
    this.setup.onClosed?.({
      entered: !joining,
      why,
      refusal: refusal?.reason,
      secret: this.roster?.secret ?? this.setup.secret
    });
    if (joining) this.enter.reject(refusal ?? new PeerRoomError("not-found", "empty"));
    else {
      const show = () => Object.assign(this, { state: "closed", closedReason: why });
      if (why === "left") show();
      this.tell(() => {
        show();
        this.news = [];
        callAll(this.stateListeners, "closed", why);
      });
    }
  }
  stop() {
    this.stopClock();
    this.setup.bus.close();
  }
  post(frame) {
    if (!this.closed) this.setup.bus.post({ ...frame, by: this.page });
  }
  need() {
    if (!this.roster) throw new PeerRoomError("cancelled");
    return this.roster;
  }
}
export {
  LOCAL_ROOM_TICK_MS,
  ROOM_OVER_MS,
  checkPeerOptions,
  createLocalRoom,
  firstRoster,
  localToken,
  release
};
//# sourceMappingURL=peerLocalRoom.js.map