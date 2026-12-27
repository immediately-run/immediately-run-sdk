// Peer rooms under `vite dev` (PEER_ROOMS_SPEC §10, R-PR-53): tabs of one browser find each other
// over a BroadcastChannel. The tab plays the part of the host page as well: it takes the invite
// out of the address bar, remembers the room across a reload, and shows the invite.
import {
  checkPeerOptions,
  firstRoster,
  createLocalRoom,
  localToken,
  release,
  ROOM_OVER_MS,
  type LocalBus,
  type LocalClock,
  type LocalFrame,
  type LocalRoom,
  type LocalRoster,
} from './peerLocalRoom';
import {
  PeerRoomError,
  type OpenPeerRoomOptions,
  type PeerId,
  type PeerRoomClosedReason,
  type PeerRoomOptions,
  type PeerRoomReason,
} from './peerTypes';

const INVITE_KEY = 'ir-peer';
const STORAGE_KEY = 'ir-peer-room';
const INVITE_STORAGE_KEY = 'ir-peer-invite';

/** The ends that nobody decided. The tab keeps its place, so that an app can offer to try again. */
const TRY_AGAIN: ReadonlySet<PeerRoomClosedReason> = new Set(['hub-lost', 'full', 'network', 'no-relay']);
/** How long a tab that comes back without a click may wait for its hub. */
const QUIET_MS = 2 * 60_000;
/** The refusals after which trying again cannot help. */
const NO_USE: ReadonlySet<PeerRoomReason> = new Set(['old-link', 'other-app', 'ended']);

interface Invite {
  topic: string;
  secret: string;
}

/** What a tab keeps about its room, for a reload. */
interface Remembered {
  topic: string;
  me: PeerId;
  roster: LocalRoster;
  at: number;
  /** The room was closed. Coming back then needs a click. */
  isClosed?: boolean;
}

export type DevInviteState = 'none' | 'invited' | 'returning';

let invite: Invite | null = null;
let started = false;
const inviteListeners = new Set<() => void>();

const announce = () => inviteListeners.forEach((listener) => listener());

const page = (): Window | null => (typeof window === 'undefined' || !window.location ? null : window);

/** Read the invite in the address bar, and take it out so that nobody passes it on by accident. */
function takeInvite(from: Window): void {
  const params = from.location.hash.replace(/^#/, '').split('&');
  const mine = params.find((p) => p.startsWith(`${INVITE_KEY}=`));
  if (mine === undefined) return;
  const rest = params.filter((p) => p !== mine).join('&');
  const { pathname, search } = from.location;
  from.history.replaceState(from.history.state, '', pathname + search + (rest ? `#${rest}` : ''));
  const [topic, secret] = mine.slice(INVITE_KEY.length + 1).split('.');
  if (topic && secret) keepInvite({ topic, secret });
}

/** The address bar no longer has it, so a reload would lose it. */
function keepInvite(next: Invite | null): void {
  invite = next;
  store(INVITE_STORAGE_KEY, next);
}

function start(): void {
  const here = page();
  if (started || !here) return;
  started = true;
  invite = stored<Invite>(INVITE_STORAGE_KEY);
  takeInvite(here);
  here.addEventListener('hashchange', () => {
    const before = invite;
    takeInvite(here);
    if (invite !== before) announce();
  });
}

function stored<T>(key: string): T | null {
  try {
    const text = page()?.sessionStorage.getItem(key);
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

function store(key: string, value: unknown): void {
  try {
    if (value) page()?.sessionStorage.setItem(key, JSON.stringify(value));
    else page()?.sessionStorage.removeItem(key);
  } catch {
    // Without storage, a reload starts over.
  }
}

function remembered(): Remembered | null {
  const kept = stored<Remembered>(STORAGE_KEY);
  return kept && Date.now() - kept.at < ROOM_OVER_MS ? kept : null;
}

const remember = (kept: Remembered | null): void => store(STORAGE_KEY, kept);

export function devInviteState(): DevInviteState {
  start();
  const kept = remembered();
  if (invite && invite.topic !== kept?.topic) return 'invited';
  return kept ? 'returning' : 'none';
}

export function onDevInviteChange(listener: () => void): () => void {
  start();
  inviteListeners.add(listener);
  return () => void inviteListeners.delete(listener);
}

const clock: LocalClock = {
  now: () => Date.now(),
  every: (ms, tick) => {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  },
};

function busFor(topic: string): LocalBus {
  if (typeof BroadcastChannel === 'undefined') {
    throw new PeerRoomError('unsupported', undefined, 'This browser has no BroadcastChannel');
  }
  const channel = new BroadcastChannel(`${INVITE_KEY}:${topic}`);
  return {
    post: (frame) => channel.postMessage(frame),
    listen: (listener) => {
      channel.onmessage = (event: MessageEvent<LocalFrame>) => listener(event.data);
    },
    close: () => channel.close(),
  };
}

/** Undefined in a browser that cannot tell. */
const hasClick = (): boolean | undefined => page()?.navigator.userActivation?.isActive;

/** The platform refuses a room that no click asked for, so say so where it still works. */
function warnWithoutClick(what: string): void {
  if (hasClick() === false) {
    console.warn(`${what} was called without a click or a key press just before. The platform will refuse that.`);
  }
}

function makeRoom<M>(
  options: PeerRoomOptions<M>,
  topic: string,
  who: { me: PeerId; secret: string; roster?: LocalRoster; quietUntil?: number },
  opening = false,
): LocalRoom<M> {
  const room = createLocalRoom<M>(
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
        // Who did not get in may try again, unless that cannot help.
        const isDone = entered ? !TRY_AGAIN.has(why) : refusal !== undefined && NO_USE.has(refusal);
        const kept = remembered();
        if (isDone) {
          if (kept?.topic === topic) remember(null);
          if (invite?.topic === topic) keepInvite(null);
        } else if (entered && kept?.topic === topic) {
          remember({ ...kept, roster: { ...kept.roster, secret }, isClosed: true });
        } else return;
        announce();
      },
    },
    opening,
  );
  const waiting = setTimeout(() => {
    console.info('peer room: waiting for the person who invited you. Their tab is closed, or not in the room.');
  }, 3000);
  void room.entered.then(
    () => clearTimeout(waiting),
    () => undefined,
  );
  const { document } = page() ?? {};
  const watch = () => room.setHidden(document?.hidden ?? false);
  const goAway = () => room.goAway();
  const stopWatching = () => {
    document?.removeEventListener('visibilitychange', watch);
    page()?.removeEventListener('pagehide', goAway);
  };
  document?.addEventListener('visibilitychange', watch);
  watch();
  page()?.addEventListener('pagehide', goAway);
  return room;
}

export function openDevRoom<M>(options: OpenPeerRoomOptions<M>): LocalRoom<M> {
  checkPeerOptions(options);
  warnWithoutClick('openPeerRoom');
  const me = localToken();
  const secret = localToken();
  return makeRoom(options, localToken(), { me, secret, roster: firstRoster(options, me, secret) }, true);
}

export function joinDevRoom<M>(options: PeerRoomOptions<M>): LocalRoom<M> {
  checkPeerOptions(options);
  start();
  const kept = remembered();
  if (kept && (!invite || invite.topic === kept.topic)) {
    const { me, roster, topic } = kept;
    if (kept.isClosed) warnWithoutClick('joinPeerRoom');
    if (roster.hub !== me) {
      const quietUntil = hasClick() === false ? Date.now() + QUIET_MS : undefined;
      return makeRoom(options, topic, { me, secret: roster.secret, quietUntil });
    }
    if (roster.version !== options.version) {
      // The guests run the old version, so this page cannot be their hub any more.
      const bus = busFor(topic);
      bus.post({ ...release(roster), by: localToken() });
      bus.close();
      remember(null);
      announce();
      throw new PeerRoomError('conflict', 'app-version');
    }
    return makeRoom(options, topic, { me, secret: roster.secret, roster });
  }
  if (!invite) throw new PeerRoomError('not-found', 'no-invite');
  warnWithoutClick('joinPeerRoom');
  return makeRoom(options, invite.topic, { me: localToken(), secret: invite.secret });
}

/** Stands in for the dialog that the platform shows. It says so, to be mistaken for nothing else. */
function showDevInvite({ topic, secret }: Invite, route = '/'): Promise<void> {
  const here = page();
  if (!here)
    return Promise.reject(new PeerRoomError('unsupported', undefined, 'There is no page to show an invite on'));
  const link = new URL(route, here.location.origin);
  link.hash = `${INVITE_KEY}=${topic}.${secret}`;
  console.info(`peer room (local development): invite ${link.href}`);

  const { document } = here;
  document.querySelector('[data-ir-dev-invite]')?.remove();
  const dialog = document.createElement('dialog');
  dialog.dataset.irDevInvite = '';
  // `all: revert` keeps the app's own styles out, which may fit a dark page and nothing else.
  dialog.style.cssText =
    'all:revert;color-scheme:light;box-sizing:border-box;width:min(30rem,calc(100vw - 32px));padding:20px;font:16px/1.4 system-ui,sans-serif';
  dialog.setAttribute('aria-label', 'Invite, local development');
  const text = document.createElement('p');
  text.textContent =
    'Local development: open this link in another tab of this browser. On immediately.run, the platform shows the invite.';
  text.style.cssText = 'all:revert;margin:0;font:inherit';
  const field = document.createElement('input');
  field.readOnly = true;
  field.value = link.href;
  field.style.cssText =
    'all:revert;display:block;width:100%;box-sizing:border-box;margin:12px 0;padding:8px;font:inherit';
  const button = (label: string, act: () => void) => {
    const made = document.createElement('button');
    made.type = 'button';
    made.textContent = label;
    made.style.cssText = 'all:revert;margin-right:8px;padding:8px 16px;font:inherit';
    made.addEventListener('click', act);
    return made;
  };
  return new Promise((resolve) => {
    const done = () => {
      dialog.remove();
      resolve();
    };
    const copy = button('Copy', () => {
      field.select();
      void here.navigator.clipboard?.writeText(link.href).catch(() => undefined);
    });
    dialog.append(text, field, copy, button('Close', done));
    dialog.addEventListener('close', done);
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  });
}
