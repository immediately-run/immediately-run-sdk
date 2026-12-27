/** @jest-environment jsdom */
// The public module: refused on a platform without peer rooms, and between tabs under `vite dev`.
// Each tab is a fresh copy of the module; a reload is a fresh copy with the same session storage.
import { BroadcastChannel as NodeBroadcastChannel } from 'node:worker_threads';
import * as react from 'react';
import { act, renderHook } from '@testing-library/react';
import { createMockHost } from './testing';
import type * as Peers from './peers';
import type { PeerRoom } from './peerTypes';

type Msg = { t: string };
const options = { version: 1, decode: (v: unknown) => v as Msg };

const channels: TestChannel[] = [];
class TestChannel extends NodeBroadcastChannel {
  private dead = false;
  constructor(name: string) {
    super(name);
    channels.push(this);
  }
  postMessage(message: unknown): void {
    if (!this.dead) super.postMessage(message);
  }
  /** The page is gone. Its timers run on in this test, and must not reach anybody. */
  kill(): void {
    this.dead = true;
    this.close();
  }
}
const killPages = () => channels.splice(0).forEach((channel) => channel.kill());

const freshPage = (): typeof Peers => {
  let made: typeof Peers | undefined;
  jest.isolateModules(() => {
    // The hook has to use the copy of React that renders it.
    jest.doMock('react', () => react);
    made = require('./peers') as typeof Peers;
  });
  return made!;
};
/** A page in another tab: it has the address, but not this tab's session storage. */
const otherTab = <T>(address: string, run: (peers: typeof Peers) => T): T => {
  const kept = { ...sessionStorage };
  sessionStorage.clear();
  history.replaceState(null, '', address);
  const result = run(freshPage());
  sessionStorage.clear();
  for (const [key, value] of Object.entries(kept)) sessionStorage.setItem(key, value as string);
  return result;
};
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (e: { code: string; reason?: string }) => (e.reason ? `${e.code}/${e.reason}` : e.code),
  );
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(check()).toBe(true);
};
const inviteOf = async (room: PeerRoom<Msg>, route?: string): Promise<string> => {
  const shown = room.showInvite(route ? { route } : undefined);
  const link = document.querySelector<HTMLInputElement>('[data-ir-dev-invite] input')!.value;
  document.querySelector<HTMLButtonElement>('[data-ir-dev-invite] button:last-child')!.click();
  await shown;
  expect(document.querySelector('[data-ir-dev-invite]')).toBeNull();
  return link;
};

beforeEach(() => {
  (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = TestChannel;
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  jest.spyOn(console, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  killPages();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// First, because every copy of the module listens to the one window of this file.
it('notices an invite that is opened in a tab that already runs the app', async () => {
  const peers = freshPage();
  const heard: string[] = [];
  const stop = peers.onPeerInviteChange((invite) => heard.push(invite));
  location.hash = '#ir-peer=topic.secret';
  await until(() => heard.length > 0);
  expect(heard).toEqual(['invited']);
  expect(location.hash).toBe('');
  stop();
});

it('refuses on a platform that has no peer rooms, and reports no invite', async () => {
  const host = createMockHost();
  host.install();
  try {
    history.replaceState(null, '', '/#ir-peer=topic.secret');
    const peers = freshPage();
    expect(peers.getPeerInvite()).toBe('none');
    expect(await codeOf(peers.openPeerRoom(options))).toBe('unsupported');
    expect(await codeOf(peers.joinPeerRoom(options))).toBe('unsupported');
    expect(host.protocolCalls).toEqual([]);
    expect(channels).toEqual([]);
  } finally {
    host.uninstall();
  }
});

it('connects two tabs through the invite, and takes the invite out of the address bar', async () => {
  const hubPage = freshPage();
  expect(hubPage.getPeerInvite()).toBe('none');
  const hub = await hubPage.openPeerRoom(options);
  const link = await inviteOf(hub, '/lobby');
  expect(link).toMatch(/^http:\/\/localhost\/lobby#ir-peer=\w+\.\w+$/);

  const guest = await otherTab(`${link}&tab=2`, (guestPage) => {
    expect(guestPage.getPeerInvite()).toBe('invited');
    expect(location.href).toBe('http://localhost/lobby#tab=2');
    return guestPage.joinPeerRoom(options);
  });
  const got: unknown[] = [];
  hub.onMessage((from, message) => got.push([from, message]));
  guest.send({ t: 'hello' });
  await until(() => got.length > 0);
  expect(got).toEqual([[guest.me, { t: 'hello' }]]);
});

it('allows one room at a time, and finds it again after a hot reload', async () => {
  const peers = freshPage();
  expect(peers.currentPeerRoom(options)).toBeNull();
  const opening = peers.openPeerRoom(options);
  expect(await codeOf(peers.openPeerRoom(options))).toBe('conflict/second-room');
  const room = await opening;
  expect(peers.currentPeerRoom(options)).toBe(room);
  expect(peers.currentPeerRoom({ ...options, version: 2 })).toBeNull();
  room.leave();
  expect(peers.currentPeerRoom(options)).toBeNull();
  await expect(peers.openPeerRoom(options)).resolves.toBeDefined();
});

it('refuses to join without an invite, and leaves the way free for opening', async () => {
  const peers = freshPage();
  expect(await codeOf(peers.joinPeerRoom(options))).toBe('not-found/no-invite');
  expect(await codeOf(peers.openPeerRoom({ ...options, maxPeers: 1 }))).toBe('invalid-params');
  await expect(peers.openPeerRoom(options)).resolves.toBeDefined();
});

it('gives up joining on a signal, and can follow the same invite again', async () => {
  history.replaceState(null, '', '/#ir-peer=nobody.here');
  const peers = freshPage();
  const giveUp = new AbortController();
  const joining = codeOf(peers.joinPeerRoom({ ...options, signal: giveUp.signal }));
  giveUp.abort();
  expect(await joining).toBe('cancelled');
  expect(await codeOf(peers.joinPeerRoom({ ...options, signal: giveUp.signal }))).toBe('cancelled');
  expect(peers.getPeerInvite()).toBe('invited');
});

it('keeps the place for another try when the hub is lost, but not when the guest leaves', async () => {
  const hubPage = freshPage();
  const hub = await hubPage.openPeerRoom(options);
  const link = await inviteOf(hub);
  const enter = () => otherTab(link, (guestPage) => ({ guestPage, joined: guestPage.joinPeerRoom(options) }));

  const leaver = enter();
  (await leaver.joined).leave();
  expect(leaver.guestPage.getPeerInvite()).toBe('none');

  // Only the clock of the room; the channel between the pages needs the rest.
  jest.useFakeTimers({
    now: Date.now(),
    doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'nextTick'],
  });
  const loser = enter();
  const room = await loser.joined;
  const heard: string[] = [];
  room.onState((state, why) => heard.push(why ?? state));
  // The hub's page dies, and time passes.
  channels[0].kill();
  jest.advanceTimersByTime(95_000);
  await until(() => heard.includes('hub-lost'));
  expect(loser.guestPage.getPeerInvite()).toBe('returning');
  // An invite to another room comes first, and leaves with that room only.
  location.hash = '#ir-peer=other.secret';
  await until(() => loser.guestPage.getPeerInvite() === 'invited');
  expect(freshPage().getPeerInvite()).toBe('invited');
});

it('forgets a link that is no longer valid', async () => {
  const hub = await freshPage().openPeerRoom(options);
  const link = await inviteOf(hub);
  const { joined } = otherTab(link, (page) => ({ joined: page.joinPeerRoom(options) }));
  await hub.remove((await joined).me);
  const late = otherTab(link, (page) => ({ page, code: codeOf(page.joinPeerRoom(options)) }));
  expect(await late.code).toBe('not-found/old-link');
  sessionStorage.clear();
  expect(late.page.getPeerInvite()).toBe('none');
});

it('ends the room when its hub comes back with another version of the app', async () => {
  const hub = await freshPage().openPeerRoom(options);
  const guest = await otherTab(await inviteOf(hub), (page) => page.joinPeerRoom(options));
  const heard: string[] = [];
  guest.onState((state, why) => heard.push(why ?? state));
  channels[0].kill();
  // The guest shares this session storage, and would write its own place into it.
  const kept = JSON.parse(sessionStorage.getItem('ir-peer-room')!) as object;
  sessionStorage.setItem('ir-peer-room', JSON.stringify({ ...kept, me: hub.me }));
  const reloaded = freshPage();
  expect(await codeOf(reloaded.joinPeerRoom({ ...options, version: 2 }))).toBe('conflict/app-version');
  await until(() => heard.includes('hub-left'));
  expect(guest.closedReason).toBe('hub-left');
});

it('comes back without a click, but waits for the hub for two minutes only', async () => {
  Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true });
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const hub = await freshPage().openPeerRoom(options);
    const link = await inviteOf(hub);
    sessionStorage.clear();
    history.replaceState(null, '', link);
    await freshPage().joinPeerRoom(options);
    killPages();
    const reloaded = freshPage();
    const joining = codeOf(reloaded.joinPeerRoom(options));
    const now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now + 121_000);
    expect(await joining).toBe('forbidden/needs-click');
    expect(reloaded.getPeerInvite()).toBe('returning');
  } finally {
    Reflect.deleteProperty(navigator, 'userActivation');
  }
});

it('brings a hub that reloads back as the same hub, until it leaves', async () => {
  const first = await freshPage().openPeerRoom(options);
  const id = first.me;
  killPages();
  const reloaded = freshPage();
  expect(reloaded.getPeerInvite()).toBe('returning');
  const room = await reloaded.joinPeerRoom(options);
  expect([room.me, room.hub]).toEqual([id, id]);
  const { result } = renderHook(() => reloaded.usePeerInvite());
  expect(result.current).toBe('returning');
  act(() => room.leave());
  expect(result.current).toBe('none');
  expect(freshPage().getPeerInvite()).toBe('none');
});
