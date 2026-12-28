import "./chunk-VHAA22YE.js";
import {
  checkPeerOptions,
  firstRoster,
  createLocalRoom,
  localToken,
  release,
  ROOM_OVER_MS
} from "./peerLocalRoom.js";
import {
  PeerRoomError
} from "./peerTypes.js";
const INVITE_KEY = "ir-peer";
const STORAGE_KEY = "ir-peer-room";
const INVITE_STORAGE_KEY = "ir-peer-invite";
const TRY_AGAIN = /* @__PURE__ */ new Set(["hub-lost", "full", "network", "no-relay"]);
const QUIET_MS = 2 * 6e4;
const NO_USE = /* @__PURE__ */ new Set(["old-link", "other-app", "ended"]);
let invite = null;
let started = false;
const inviteListeners = /* @__PURE__ */ new Set();
const announce = () => inviteListeners.forEach((listener) => listener());
const page = () => typeof window === "undefined" || !window.location ? null : window;
function takeInvite(from) {
  const params = from.location.hash.replace(/^#/, "").split("&");
  const mine = params.find((p) => p.startsWith(`${INVITE_KEY}=`));
  if (mine === void 0) return;
  const rest = params.filter((p) => p !== mine).join("&");
  const { pathname, search } = from.location;
  from.history.replaceState(from.history.state, "", pathname + search + (rest ? `#${rest}` : ""));
  const [topic, secret] = mine.slice(INVITE_KEY.length + 1).split(".");
  if (topic && secret) keepInvite({ topic, secret });
}
function keepInvite(next) {
  invite = next;
  store(INVITE_STORAGE_KEY, next);
}
function start() {
  const here = page();
  if (started || !here) return;
  started = true;
  invite = stored(INVITE_STORAGE_KEY);
  takeInvite(here);
  here.addEventListener("hashchange", () => {
    const before = invite;
    takeInvite(here);
    if (invite !== before) announce();
  });
}
function stored(key) {
  try {
    const text = page()?.sessionStorage.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
function store(key, value) {
  try {
    if (value) page()?.sessionStorage.setItem(key, JSON.stringify(value));
    else page()?.sessionStorage.removeItem(key);
  } catch {
  }
}
function remembered() {
  const kept = stored(STORAGE_KEY);
  return kept && Date.now() - kept.at < ROOM_OVER_MS ? kept : null;
}
const remember = (kept) => store(STORAGE_KEY, kept);
function devInviteState() {
  start();
  const kept = remembered();
  if (invite && invite.topic !== kept?.topic) return "invited";
  return kept ? "returning" : "none";
}
function onDevInviteChange(listener) {
  start();
  inviteListeners.add(listener);
  return () => void inviteListeners.delete(listener);
}
const clock = {
  now: () => Date.now(),
  every: (ms, tick) => {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  }
};
function busFor(topic) {
  if (typeof BroadcastChannel === "undefined") {
    throw new PeerRoomError("unsupported", void 0, "This browser has no BroadcastChannel");
  }
  const channel = new BroadcastChannel(`${INVITE_KEY}:${topic}`);
  return {
    post: (frame) => channel.postMessage(frame),
    listen: (listener) => {
      channel.onmessage = (event) => listener(event.data);
    },
    close: () => channel.close()
  };
}
const hasClick = () => page()?.navigator.userActivation?.isActive;
function warnWithoutClick(what) {
  if (hasClick() === false) {
    console.warn(`${what} was called without a click or a key press just before. The platform will refuse that.`);
  }
}
function makeRoom(options, topic, who, opening = false) {
  const room = createLocalRoom(
    options,
    {
      ...who,
      bus: busFor(topic),
      clock,
      showInvite: (secret, route) => showDevInvite({ topic, secret }, route),
      onChange: (roster) => remember({ topic, me: who.me, roster, at: Date.now() }),
      onClosed: ({ entered, why, refusal, secret }) => {
        stopWatching();
        clearTimeout(waiting);
        const isDone = entered ? !TRY_AGAIN.has(why) : refusal !== void 0 && NO_USE.has(refusal);
        const kept = remembered();
        if (isDone) {
          if (kept?.topic === topic) remember(null);
          if (invite?.topic === topic) keepInvite(null);
        } else if (entered && kept?.topic === topic) {
          remember({ ...kept, roster: { ...kept.roster, secret }, isClosed: true });
        } else return;
        announce();
      }
    },
    opening
  );
  const waiting = setTimeout(() => {
    console.info("peer room: waiting for the person who invited you. Their tab is closed, or not in the room.");
  }, 3e3);
  void room.entered.then(
    () => clearTimeout(waiting),
    () => void 0
  );
  const { document } = page() ?? {};
  const watch = () => room.setHidden(document?.hidden ?? false);
  const goAway = () => room.goAway();
  const stopWatching = () => {
    document?.removeEventListener("visibilitychange", watch);
    page()?.removeEventListener("pagehide", goAway);
  };
  document?.addEventListener("visibilitychange", watch);
  watch();
  page()?.addEventListener("pagehide", goAway);
  return room;
}
function openDevRoom(options) {
  checkPeerOptions(options);
  warnWithoutClick("openPeerRoom");
  const me = localToken();
  const secret = localToken();
  return makeRoom(options, localToken(), { me, secret, roster: firstRoster(options, me, secret) }, true);
}
function joinDevRoom(options) {
  checkPeerOptions(options);
  start();
  const kept = remembered();
  if (kept && (!invite || invite.topic === kept.topic)) {
    const { me, roster, topic } = kept;
    if (kept.isClosed) warnWithoutClick("joinPeerRoom");
    if (roster.hub !== me) {
      const quietUntil = hasClick() === false ? Date.now() + QUIET_MS : void 0;
      return makeRoom(options, topic, { me, secret: roster.secret, quietUntil });
    }
    if (roster.version !== options.version) {
      const bus = busFor(topic);
      bus.post({ ...release(roster), by: localToken() });
      bus.close();
      remember(null);
      announce();
      throw new PeerRoomError("conflict", "app-version");
    }
    return makeRoom(options, topic, { me, secret: roster.secret, roster });
  }
  if (!invite) throw new PeerRoomError("not-found", "no-invite");
  warnWithoutClick("joinPeerRoom");
  return makeRoom(options, invite.topic, { me: localToken(), secret: invite.secret });
}
function showDevInvite({ topic, secret }, route = "/") {
  const here = page();
  if (!here)
    return Promise.reject(new PeerRoomError("unsupported", void 0, "There is no page to show an invite on"));
  const link = new URL(route, here.location.origin);
  link.hash = `${INVITE_KEY}=${topic}.${secret}`;
  console.info(`peer room (local development): invite ${link.href}`);
  const { document } = here;
  document.querySelector("[data-ir-dev-invite]")?.remove();
  const dialog = document.createElement("dialog");
  dialog.dataset.irDevInvite = "";
  dialog.style.cssText = "all:revert;color-scheme:light;box-sizing:border-box;width:min(30rem,calc(100vw - 32px));padding:20px;font:16px/1.4 system-ui,sans-serif";
  dialog.setAttribute("aria-label", "Invite, local development");
  const text = document.createElement("p");
  text.textContent = "Local development: open this link in another tab of this browser. On immediately.run, the platform shows the invite.";
  text.style.cssText = "all:revert;margin:0;font:inherit";
  const field = document.createElement("input");
  field.readOnly = true;
  field.value = link.href;
  field.style.cssText = "all:revert;display:block;width:100%;box-sizing:border-box;margin:12px 0;padding:8px;font:inherit";
  const button = (label, act) => {
    const made = document.createElement("button");
    made.type = "button";
    made.textContent = label;
    made.style.cssText = "all:revert;margin-right:8px;padding:8px 16px;font:inherit";
    made.addEventListener("click", act);
    return made;
  };
  return new Promise((resolve) => {
    const done = () => {
      dialog.remove();
      resolve();
    };
    const copy = button("Copy", () => {
      field.select();
      void here.navigator.clipboard?.writeText(link.href).catch(() => void 0);
    });
    dialog.append(text, field, copy, button("Close", done));
    dialog.addEventListener("close", done);
    document.body.append(dialog);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  });
}
export {
  devInviteState,
  joinDevRoom,
  onDevInviteChange,
  openDevRoom
};
//# sourceMappingURL=peerDev.js.map