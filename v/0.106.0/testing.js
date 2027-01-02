import "./chunk-VHAA22YE.js";
import {
  checkPeerOptions,
  firstRoster,
  LOCAL_ROOM_TICK_MS,
  ROOM_OVER_MS,
  createLocalRoom,
  localToken
} from "./peerLocalRoom.js";
const GLOBAL_KEY = "__immediatelyRun__";
function createMockHost() {
  const handlers = /* @__PURE__ */ new Set();
  const sent = [];
  const protocolCalls = [];
  const responders = /* @__PURE__ */ new Map();
  const key = (protocol, method) => `${protocol}::${method}`;
  const transport = {
    sendMessage(type, data = {}) {
      sent.push({ type, data });
    },
    protocolRequest(protocol, method, params) {
      protocolCalls.push({ protocol, method, params });
      const responder = responders.get(key(protocol, method));
      if (!responder) {
        return Promise.reject(new Error(`mockHost: no stub for protocolRequest('${protocol}', '${method}')`));
      }
      return Promise.resolve().then(() => responder(params));
    },
    onMessage(handler) {
      handlers.add(handler);
      return { dispose: () => handlers.delete(handler) };
    }
  };
  const g = globalThis;
  return {
    transport,
    install(extras = {}) {
      g[GLOBAL_KEY] = { ...extras, transport };
    },
    uninstall() {
      delete g[GLOBAL_KEY];
    },
    emit(msg) {
      for (const handler of [...handlers]) handler(msg);
    },
    stubProtocol(protocol, method, responder) {
      responders.set(key(protocol, method), responder);
    },
    sent,
    protocolCalls,
    handlerCount: () => handlers.size
  };
}
const realSetTimeout = setTimeout;
function createPeerRoomNetwork() {
  let now = 0;
  let lossShare = 0;
  let lossDebt = 0;
  let newest = null;
  let oldSecret = null;
  let heldAt = 0;
  let isOver = false;
  let isReleased = false;
  const pages = /* @__PURE__ */ new Set();
  const ticks = /* @__PURE__ */ new Set();
  const invitesShown = [];
  const wire = [];
  const isLost = (frame) => {
    if (frame.kind !== "post" && frame.kind !== "message") return false;
    if (frame.lane !== "fast") return false;
    lossDebt += lossShare;
    if (lossDebt < 1) return false;
    lossDebt -= 1;
    return true;
  };
  const holds = (page) => !page.cut && !page.held && (page.room?.leads ?? false);
  const renew = () => {
    if ([...pages].some(holds)) {
      heldAt = now;
      isReleased = false;
    } else if (now - heldAt >= ROOM_OVER_MS) isOver = true;
  };
  const settle = async () => {
    do {
      while (wire.length > 0) {
        const { from, text } = wire.shift();
        for (const page of [...pages]) {
          if (page === from || page.cut) continue;
          const frame = JSON.parse(text);
          if (page.held) page.held.push(frame);
          else page.listener?.(frame);
        }
      }
      await new Promise((resolve) => void realSetTimeout(resolve, 0));
    } while (wire.length > 0);
  };
  const advance = async (ms) => {
    const until = now + ms;
    await settle();
    while (now < until) {
      now = Math.min(until, now + LOCAL_ROOM_TICK_MS);
      if (!isOver) renew();
      for (const tick of [...ticks]) tick();
      await settle();
    }
  };
  const connectPage = (page) => ({
    post: (frame) => {
      if (page.cut || isLost(frame)) return;
      if (frame.kind === "released") {
        isReleased = true;
        isOver = frame.roster.onHubLost === "close" || !frame.roster.successor;
      }
      wire.push({ from: page, text: JSON.stringify(frame) });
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
      isOver: () => !page.cut && isOver
    }
  });
  const enter = async (options, secret, { roster, me = localToken(), opening = false } = {}) => {
    const page = { room: null, cut: false, held: null, listener: null, options, roster: null };
    const room = createLocalRoom(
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
          }
        },
        showInvite: (_secret, route) => {
          invitesShown.push(route);
          return Promise.resolve();
        },
        onChange: (changed) => {
          page.roster = JSON.parse(JSON.stringify(changed));
          if (changed.hub !== me || page.cut || newest && changed.epoch < newest.epoch) return;
          if (newest && newest.secret !== changed.secret) oldSecret = newest.secret;
          newest = { ...changed };
        }
      },
      opening
    );
    page.room = room;
    let waiting = true;
    const entered = room.entered.finally(() => {
      waiting = false;
    });
    entered.catch(() => void 0);
    options.signal?.addEventListener("abort", () => waiting && room.leave(), { once: true });
    await settle();
    if (waiting) await advance(LOCAL_ROOM_TICK_MS);
    await entered;
    return room;
  };
  const pageOf = (peer) => {
    const page = [...pages].find((p) => p.room?.me === peer.me);
    if (!page) throw new Error("This peer is not on this network, or its room is closed");
    return page;
  };
  return {
    invitesShown,
    settle,
    advance,
    async open(options) {
      if (newest) throw new Error("This network has a room already");
      checkPeerOptions(options);
      const me = localToken();
      const secret = localToken();
      return enter(options, secret, { roster: firstRoster(options, me, secret), me, opening: true });
    },
    async join(options, { oldInvite = false } = {}) {
      checkPeerOptions(options);
      const secret = oldInvite ? oldSecret : newest?.secret;
      if (!secret) throw new Error(oldInvite ? "No invite has been replaced yet" : "Open the room first");
      return enter(options, secret);
    },
    async disconnect(peer) {
      const page = pageOf(peer);
      page.cut = true;
      await advance(6e3);
      for (const other of pages) if (other === page || other.room?.hub === peer.me) other.room?.fail();
      await settle();
    },
    async reconnect(peer) {
      pageOf(peer).cut = false;
      await advance(1e3);
    },
    async hide(peer) {
      const page = pageOf(peer);
      page.room?.setHidden(true);
      await settle();
      page.held ?? (page.held = []);
    },
    async show(peer) {
      const page = pageOf(peer);
      const held = page.held ?? [];
      page.held = null;
      for (const frame of held) page.listener?.(frame);
      page.room?.setHidden(false);
      await advance(1e3);
    },
    async reload(peer) {
      const { room, roster, options } = pageOf(peer);
      if (!roster) throw new Error("This peer is not in the room yet");
      room?.goAway();
      room?.vanish();
      await settle();
      const mine = roster.hub === peer.me ? roster : void 0;
      return enter(options, roster.secret, { roster: mine, me: peer.me });
    },
    async crash(peer) {
      pageOf(peer).room?.vanish();
      await settle();
    },
    loseFast(share) {
      if (!(share >= 0 && share <= 1)) throw new Error("share must be from 0 to 1");
      lossShare = share;
      lossDebt = 0;
    }
  };
}
export {
  createMockHost,
  createPeerRoomNetwork
};
//# sourceMappingURL=testing.js.map