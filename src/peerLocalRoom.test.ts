// The rules of a peer room, driven over the network in memory that apps test with
// (PEER_ROOMS_SPEC §4 to §6).
import { createPeerRoomNetwork, type PeerRoomNetwork } from './testing';
import { PeerRoomError, type OpenPeerRoomOptions, type PeerRoom } from './peerTypes';

type Msg = { t: string; [k: string]: unknown };
const decode = (value: unknown): Msg | null =>
  typeof value === 'object' && value !== null && typeof (value as Msg).t === 'string' ? (value as Msg) : null;
const options: OpenPeerRoomOptions<Msg> = { version: 1, decode };

const listen = (room: PeerRoom<Msg>) => {
  const got: Array<[string, Msg]> = [];
  room.onMessage((from, message) => got.push([from, message]));
  return got;
};
const states = (room: PeerRoom<Msg>) => {
  const seen: string[] = [];
  room.onState((state, why) => seen.push(why ? `${state}:${why}` : state));
  return seen;
};
const see = (room: PeerRoom<Msg>, id: string) => room.peers.find((p) => p.id === id);
const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PeerRoomError);
  const { code, reason } = error as PeerRoomError;
  return reason ? `${code}/${reason}` : code;
};

let net: PeerRoomNetwork;
const three = async (open: Partial<OpenPeerRoomOptions<Msg>> = {}) => {
  const hub = await net.open({ ...options, ...open });
  const a = await net.join(options);
  const b = await net.join(options);
  return { hub, a, b };
};
beforeEach(() => {
  net = createPeerRoomNetwork();
});

describe('who is in the room', () => {
  it('lists everybody in joining order, the reader included', async () => {
    const { hub, a, b } = await three();
    await net.settle();
    for (const room of [hub, a, b]) {
      expect(room.hub).toBe(hub.me);
      expect(room.peers.map((p) => p.id)).toEqual([hub.me, a.me, b.me]);
      expect(room.peers.every((p) => p.state === 'connected' && p.connection === 1)).toBe(true);
    }
  });

  it('says so on onPeers before the first message of a newcomer', async () => {
    const hub = await net.open(options);
    const order: string[] = [];
    hub.onPeers((peers) => order.push(`peers ${peers.length}`));
    hub.onMessage((_from, m) => order.push(m.t));
    const guest = await net.join(options);
    guest.send({ t: 'hello' });
    await net.settle();
    expect(order).toEqual(['peers 2', 'hello']);
  });

  it('takes a guest that leaves off the list at once', async () => {
    const { hub, a, b } = await three();
    const seen = states(a);
    a.leave();
    await net.settle();
    expect(seen).toEqual(['closed:left']);
    expect(hub.peers.map((p) => p.id)).toEqual([hub.me, b.me]);
    expect(b.peers.map((p) => p.id)).toEqual([hub.me, b.me]);
  });
});

describe('messages', () => {
  it('reach everybody else, or the one they are for, with the true sender', async () => {
    const { hub, a, b } = await three();
    const [atHub, atA, atB] = [listen(hub), listen(a), listen(b)];
    a.send({ t: 'all', from: b.me });
    a.send({ t: 'one' }, { to: b.me });
    hub.send({ t: 'hub' }, { lane: 'fast' });
    await net.settle();
    expect(atHub).toEqual([[a.me, { t: 'all', from: b.me }]]);
    expect(atA).toEqual([[hub.me, { t: 'hub' }]]);
    // The hub's message left before the ones it had to pass on.
    expect(atB.map(([from, m]) => [from, m.t])).toEqual([
      [hub.me, 'hub'],
      [a.me, 'all'],
      [a.me, 'one'],
    ]);
  });

  it('wait for the first listener, in order, and survive React subscribing twice', async () => {
    const hub = await net.open(options);
    hub.onPeers(() => hub.send({ t: 'lobby' }));
    const guest = await net.join(options);
    hub.send({ t: 'second' });
    await net.settle();
    const first = jest.fn();
    guest.onMessage(first)();
    const got = listen(guest);
    expect(got).toEqual([]);
    await net.settle();
    expect(got.map(([, m]) => m.t)).toEqual(['lobby', 'second']);
    expect(first).not.toHaveBeenCalled();
  });

  it('are dropped when decode refuses or throws, with one warning per peer', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { hub, a } = await three();
    const got = listen(hub);
    const loose = a as unknown as PeerRoom<unknown>;
    loose.send(17);
    loose.send(null);
    loose.send({ t: 'fine' });
    await net.settle();
    expect(got.map(([, m]) => m.t)).toEqual(['fine']);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('that are too large throw at once, counted in bytes', async () => {
    const { a } = await three();
    const code = (run: () => void) => {
      try {
        run();
      } catch (e) {
        return `${(e as PeerRoomError).code}/${(e as PeerRoomError).reason}`;
      }
      return 'sent';
    };
    const kib = (n: number, char = 'x') => ({ t: char.repeat((n * 1024) / Buffer.byteLength(char)) });
    expect(code(() => a.send(kib(255)))).toBe('sent');
    expect(code(() => a.send(kib(257)))).toBe('invalid-params/too-large');
    expect(code(() => a.send(kib(257, '€')))).toBe('invalid-params/too-large');
    expect(code(() => a.send(kib(100, '€')))).toBe('sent');
    expect(code(() => a.send(kib(17), { lane: 'fast' }))).toBe('invalid-params/too-large');
    expect(code(() => (a as unknown as PeerRoom<unknown>).send(undefined))).toBe('invalid-params/undefined');
  });

  it('on fast can be lost on command, and on reliable cannot', async () => {
    const hub = await net.open(options);
    const guest = await net.join(options);
    const got = listen(guest);
    net.loseFast(0.5);
    for (let i = 0; i < 10; i++) {
      hub.send({ t: 'fast' }, { lane: 'fast' });
      hub.send({ t: 'reliable' });
    }
    await net.settle();
    expect(got.filter(([, m]) => m.t === 'fast')).toHaveLength(5);
    expect(got.filter(([, m]) => m.t === 'reliable')).toHaveLength(10);
  });
});

describe('a connection that drops', () => {
  it('comes back with the same id and a higher number on both sides', async () => {
    const { hub, a, b } = await three();
    const seen = states(a);
    await net.disconnect(a);
    expect(seen).toEqual(['reconnecting']);
    expect(see(a, hub.me)?.state).toBe('reconnecting');
    expect(see(hub, a.me)).toEqual({ id: a.me, state: 'reconnecting', connection: 1 });
    expect(see(b, a.me)?.state).toBe('reconnecting');
    a.send({ t: 'lost' });
    const got = listen(hub);
    await net.reconnect(a);
    expect(seen).toEqual(['reconnecting', 'connected']);
    expect(see(a, hub.me)).toEqual({ id: hub.me, state: 'connected', connection: 2 });
    expect(see(hub, a.me)).toEqual({ id: a.me, state: 'connected', connection: 2 });
    expect(see(b, a.me)?.connection).toBe(2);
    a.send({ t: 'back' });
    await net.settle();
    expect(got.map(([, m]) => m.t)).toEqual(['back']);
  });

  it('keeps its place for 30 seconds, and lets a known peer in later without the invite', async () => {
    const { hub, a } = await three();
    await net.disconnect(a);
    await net.advance(23_000);
    expect(see(hub, a.me)).toBeDefined();
    await net.advance(8000);
    expect(see(hub, a.me)).toBeUndefined();
    await hub.setOpen(false);
    await net.reconnect(a);
    expect(see(hub, a.me)).toMatchObject({ state: 'connected', connection: 2 });
  });

  it("ends with 'full' when others have taken the places meanwhile", async () => {
    const hub = await net.open({ ...options, maxPeers: 2 });
    const a = await net.join(options);
    const seen = states(a);
    await net.disconnect(a);
    await net.advance(31_000);
    await net.join(options);
    await net.reconnect(a);
    expect(seen).toEqual(['reconnecting', 'closed:full']);
    expect(see(hub, a.me)).toBeUndefined();
  });

  it('does not end by silence alone', async () => {
    const { hub, a, b } = await three();
    await net.advance(300_000);
    expect([hub, a, b].map((r) => r.peers.map((p) => `${p.state} ${p.connection}`))).toEqual(
      Array(3).fill(Array(3).fill('connected 1')),
    );
  });
});

describe('getting in', () => {
  it('is refused with a reason', async () => {
    const hub = await net.open({ ...options, maxPeers: 2 });
    expect(await refusal(net.join({ ...options, version: 2 }))).toBe('conflict/app-version');
    await hub.setOpen(false);
    expect(await refusal(net.join(options))).toBe('conflict/closed');
    await hub.setOpen(true);
    await net.join(options);
    expect(await refusal(net.join(options))).toBe('conflict/full');
  });

  it('waits for a hub that is away, under the same click', async () => {
    const hub = await net.open(options);
    await net.hide(hub);
    await net.advance(20_000);
    const joining = net.join(options);
    let isIn = false;
    void joining.then(() => (isIn = true));
    await net.advance(60_000);
    expect(isIn).toBe(false);
    await net.show(hub);
    expect((await joining).hub).toBe(hub.me);
  });

  it('ends when the room is over: at once after a goodbye, else after ten minutes', async () => {
    const hub = await net.open(options);
    await net.crash(hub);
    const joining = refusal(net.join(options));
    await net.advance(605_000);
    expect(await joining).toBe('not-found/ended');

    net = createPeerRoomNetwork();
    (await net.open(options)).leave();
    expect(await refusal(net.join(options))).toBe('not-found/ended');
  });

  it('is not possible any more when the hub comes back too late', async () => {
    const hub = await net.open(options);
    await net.hide(hub);
    await net.advance(601_000);
    await net.show(hub);
    expect([hub.state, hub.closedReason]).toEqual(['closed', 'ended']);
    expect(await refusal(net.join(options))).toBe('not-found/ended');
  });

  it('can be given up', async () => {
    const hub = await net.open(options);
    await net.crash(hub);
    const giveUp = new AbortController();
    const joining = net.join({ ...options, signal: giveUp.signal });
    giveUp.abort();
    expect(await refusal(joining)).toBe('cancelled');
  });

  it('refuses options that the platform would refuse', async () => {
    expect(await refusal(net.open({ ...options, maxPeers: 17 }))).toBe('invalid-params');
    expect(await refusal(net.open({ ...options, onHubLost: 'successor', hubWaitMs: 9999 }))).toBe('invalid-params');
    expect(await refusal(net.open({ ...options, version: NaN }))).toBe('invalid-params');
  });
});

describe('removing', () => {
  it('puts a peer out for good, and replaces the invite for everyone', async () => {
    const { hub, a, b } = await three();
    const seen = states(a);
    await hub.remove(a.me);
    await net.settle();
    expect(seen).toEqual(['closed:removed']);
    expect(b.peers.map((p) => p.id)).toEqual([hub.me, b.me]);
    expect(await refusal(net.join(options, { oldInvite: true }))).toBe('not-found/old-link');
    await expect(net.join(options)).resolves.toBeDefined();
  });

  it('reaches a peer that was away', async () => {
    const { hub, a } = await three();
    const seen = states(a);
    await net.disconnect(a);
    await hub.remove(a.me);
    await net.reconnect(a);
    expect(seen).toEqual(['reconnecting', 'closed:removed']);
  });

  it('waits for the successor, and survives a crash of the hub right afterwards', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor' });
    const naming = hub.setSuccessor(b.me);
    let done = false;
    const removing = hub.remove(a.me).then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    await net.settle();
    await Promise.all([naming, removing]);
    await net.crash(hub);
    await net.advance(40_000);
    expect(b.hub).toBe(b.me);
    expect(await refusal(net.join(options, { oldInvite: true }))).toBe('not-found/old-link');
  });

  it('is for the hub only, and not for itself', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor' });
    expect(await refusal(a.remove(b.me))).toBe('conflict/not-hub');
    expect(await refusal(a.setOpen(false))).toBe('conflict/not-hub');
    expect(await refusal(a.setSuccessor(null))).toBe('conflict/not-hub');
    expect(await refusal(hub.remove(hub.me))).toBe('invalid-params');
    expect(await refusal(hub.setSuccessor('nobody'))).toBe('not-found/no-such-peer');
  });

  it('forgets everybody who is not there, so that nobody returns under an older id', async () => {
    const { hub, a, b } = await three();
    // The same person was here as `a` first, and is `b` now.
    await net.disconnect(a);
    await net.advance(31_000);
    expect(hub.peers.map((p) => p.id)).toEqual([hub.me, b.me]);
    await hub.remove(b.me);
    const old = states(a);
    await net.reconnect(a);
    await net.advance(60_000);
    expect(hub.peers.map((p) => p.id)).toEqual([hub.me]);
    expect(old.pop()).toBe('closed:old-link');
  });
});

describe('the successor', () => {
  const open = { onHubLost: 'successor', hubWaitMs: 10_000 } as const;

  it('is told to the app once it holds, and ends with a change of hub', async () => {
    const { hub, a, b } = await three(open);
    const heard: Array<string | null> = [];
    b.onPeers(() => heard.push(b.successor));
    const naming = hub.setSuccessor(a.me);
    expect(hub.successor).toBeNull();
    await naming;
    await net.settle();
    expect([hub.successor, a.successor, b.successor, heard.pop()]).toEqual(Array(4).fill(a.me));
    await net.crash(hub);
    await net.advance(20_000);
    expect([a.hub, a.successor, b.successor]).toEqual([a.me, null, null]);
  });

  it('is refused when it does not answer, and the one before stands', async () => {
    const { hub, a, b } = await three(open);
    await hub.setSuccessor(a.me);
    await net.hide(b);
    // It has to confirm the newest list, and has not seen this one.
    await hub.setOpen(false);
    const naming = refusal(hub.setSuccessor(b.me));
    await net.advance(11_000);
    expect(await naming).toBe('timeout/no-answer');
    expect(hub.successor).toBe(a.me);
  });

  it('is withdrawn when a removal waits for it, and cannot bring the removed peer back', async () => {
    const { hub, a, b } = await three(open);
    await hub.setSuccessor(a.me);
    await net.hide(a);
    let isDone = false;
    const removing = hub.remove(b.me).then(() => (isDone = true));
    await net.advance(9000);
    expect(isDone).toBe(false);
    await net.advance(2000);
    await removing;
    expect(hub.successor).toBeNull();
    await net.crash(hub);
    await net.show(a);
    await net.advance(60_000);
    expect(a.closedReason).toBe('hub-lost');
  });

  it('follows the order of the calls', async () => {
    const { hub, a, b } = await three(open);
    await Promise.all([hub.setSuccessor(a.me), hub.setSuccessor(null), hub.setSuccessor(b.me)]);
    expect(hub.successor).toBe(b.me);
    // Named, and put out before it could matter.
    await Promise.all([hub.setSuccessor(a.me), hub.remove(a.me)]);
    expect(hub.successor).toBeNull();
    await hub.setSuccessor(b.me);
    await net.settle();
    await net.crash(hub);
    await net.advance(30_000);
    expect(b.hub).toBe(b.me);
    expect(a.closedReason).toBe('removed');
  });

  it('claims nothing after its own sleep, and is still in the room', async () => {
    const { hub, a, b } = await three(open);
    await hub.setSuccessor(a.me);
    const [atA, atB] = [states(a), states(b)];
    for (const sleeper of [a, b]) await net.hide(sleeper);
    await net.advance(20_000);
    for (const sleeper of [a, b]) await net.show(sleeper);
    await net.advance(20_000);
    for (const room of [hub, a, b]) {
      expect(room.hub).toBe(hub.me);
      expect(room.peers.map((p) => p.id)).toEqual([hub.me, a.me, b.me]);
      expect(room.peers.every((p) => p.state === 'connected')).toBe(true);
    }
    expect([...atA, ...atB].filter((s) => s.startsWith('closed'))).toEqual([]);
  });

  it('goes on at once when it wakes up after a goodbye, or hears of it late', async () => {
    for (const away of ['hide', 'disconnect'] as const) {
      net = createPeerRoomNetwork();
      const { hub, a, b } = await three({ ...open, hubWaitMs: 60_000 });
      await hub.setSuccessor(a.me);
      await net.settle();
      await net[away](a);
      hub.leave();
      await net.advance(20_000);
      expect(b.state).toBe('reconnecting');
      await net[away === 'hide' ? 'show' : 'reconnect'](a);
      await net.advance(2000);
      expect([a.hub, b.hub, b.state]).toEqual([a.me, a.me, 'connected']);
    }
  });

  it('makes the others less patient, for as long as it is named', async () => {
    for (const how of ['disconnect', 'hide'] as const) {
      net = createPeerRoomNetwork();
      const { hub, a, b } = await three({ ...open, hubWaitMs: 15_000 });
      const back = how === 'hide' ? 'show' : 'reconnect';
      // In the lobby, the host sends an invite.
      await net[how](hub);
      await net.advance(60_000);
      await net[back](hub);
      await net.advance(2000);
      expect([a.hub, b.hub, a.state, b.state]).toEqual([hub.me, hub.me, 'connected', 'connected']);

      await hub.setSuccessor(a.me);
      await hub.setSuccessor(null);
      await net.settle();
      await net[how](hub);
      await net.advance(60_000);
      expect(b.state).not.toBe('closed');
      await net[back](hub);
      await net.advance(2000);

      await hub.setSuccessor(a.me);
      await net.settle();
      await net[how](hub);
      await net.advance(25_000);
      expect([a.hub, b.hub, b.state]).toEqual([a.me, a.me, 'connected']);
    }
  });

  it('takes over when the page of the hub is reloaded, and the old hub is a guest', async () => {
    const { hub, a, b } = await three({ ...open, hubWaitMs: 60_000 });
    await hub.setSuccessor(a.me);
    await net.settle();
    const back = await net.reload(hub);
    await net.advance(1000);
    for (const room of [back, a, b]) {
      expect(room.hub).toBe(a.me);
      expect(room.peers.map((p) => `${p.id} ${p.state}`)).toEqual([hub.me, a.me, b.me].map((id) => `${id} connected`));
    }
    expect(back.me).toBe(hub.me);
  });

  it('gives the place back when it does not take over in ten seconds', async () => {
    const { hub, a, b } = await three({ ...open, hubWaitMs: 60_000 });
    await hub.setSuccessor(a.me);
    await net.settle();
    await net.hide(a);
    const returning = net.reload(hub);
    await net.advance(12_000);
    const back = await returning;
    expect([back.hub, b.hub]).toEqual([hub.me, hub.me]);
    // It wakes up and finds the old goodbye, which counts for nothing now.
    await net.show(a);
    await net.advance(3000);
    for (const room of [back, a, b]) expect([room.hub, room.state]).toEqual([hub.me, 'connected']);
  });

  it('is of no use in a room that closes with its hub', async () => {
    const { hub, a } = await three();
    expect(await refusal(hub.setSuccessor(a.me))).toBe('invalid-params');
    net = createPeerRoomNetwork();
    expect(await refusal(net.open({ ...options, hubWaitMs: 15_000 }))).toBe('invalid-params');
  });

  it('leaves calls that wait with a clear answer', async () => {
    const { hub, a, b } = await three(open);
    await net.hide(a);
    await hub.setOpen(false);
    const naming = refusal(hub.setSuccessor(a.me));
    hub.leave();
    expect(await naming).toBe('gone');
    expect(await refusal(hub.setSuccessor(b.me))).toBe('gone');
  });
});

describe('losing the hub', () => {
  it('closes at once when it leaves and nobody follows', async () => {
    const { hub, a } = await three();
    const seen = states(a);
    hub.leave();
    await net.settle();
    expect(seen).toEqual(['closed:hub-left']);
  });

  it("waits 90 seconds for a silent hub, then closes with 'close'", async () => {
    const { hub, a } = await three();
    const seen = states(a);
    await net.crash(hub);
    await net.advance(87_000);
    expect(seen).toEqual(['reconnecting']);
    await net.advance(4000);
    expect(seen).toEqual(['reconnecting', 'closed:hub-lost']);
  });

  it('keeps the connections of a hub that is out of sight', async () => {
    const { hub, a, b } = await three();
    const seen = states(a);
    await net.hide(hub);
    await net.advance(20_000);
    a.send({ t: 'meanwhile' });
    const late = net.join(options);
    const got = listen(hub);
    await net.show(hub);
    await late;
    expect(got.map(([, m]) => m.t)).toEqual(['meanwhile']);
    expect(seen).toEqual([]);
    for (const room of [hub, a, b]) {
      expect(room.peers.slice(0, 3).map((p) => `${p.state} ${p.connection}`)).toEqual(Array(3).fill('connected 1'));
    }
    // Back in sight, it is missed as fast as any other.
    await net.crash(hub);
    await net.advance(7000);
    expect(seen).toEqual(['reconnecting']);
  });

  it('leaves a hub that reloads its place when nobody is named', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor' });
    const back = await net.reload(hub);
    await net.advance(2000);
    for (const room of [back, a, b]) expect([room.hub, room.state]).toEqual([hub.me, 'connected']);
    const guest = await net.reload(b);
    expect([guest.me, guest.hub, guest.peers.length]).toEqual([b.me, hub.me, 3]);
  });

  it('waits no longer than hubWaitMs in all for a hub that is out of sight', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor' });
    await hub.setSuccessor(a.me);
    await net.hide(hub);
    await net.advance(27_000);
    expect([a.hub, b.hub]).toEqual([hub.me, hub.me]);
    await net.advance(6000);
    expect([a.hub, b.hub]).toEqual([a.me, a.me]);
    await net.show(hub);
    await net.advance(6000);
    expect(hub.hub).toBe(a.me);
    // The new hub is not hidden.
    const seen = states(b);
    await net.crash(a);
    await net.advance(7000);
    expect(seen).toEqual(['reconnecting']);
  });

  it('takes everybody back when the hub was only asleep', async () => {
    const { hub, a, b } = await three();
    await net.disconnect(hub);
    await net.advance(20_000);
    await net.reconnect(hub);
    expect(hub.peers.map((p) => p.state)).toEqual(['connected', 'connected', 'connected']);
    expect([a.hub, b.hub]).toEqual([hub.me, hub.me]);
    expect(see(a, hub.me)?.connection).toBe(2);
  });

  it('hands over at once when it leaves, and the rest connect to the successor', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor' });
    const naming = hub.setSuccessor(a.me);
    await net.settle();
    await naming;
    const [atA, atB] = [states(a), states(b)];
    const got = listen(a);
    hub.leave();
    await net.settle();
    await net.advance(1000);
    expect([a.hub, b.hub]).toEqual([a.me, a.me]);
    expect(a.peers.map((p) => p.id)).toEqual([a.me, b.me]);
    expect(atA).toEqual(['reconnecting', 'connected']);
    expect(atB).toEqual(['reconnecting', 'connected']);
    expect(see(b, a.me)?.connection).toBe(2);
    expect(see(a, b.me)?.connection).toBe(2);
    b.send({ t: 'go on' });
    await net.settle();
    expect(got).toEqual([[b.me, { t: 'go on' }]]);
  });

  it('makes a hub that comes back too late a guest, with its old id', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor', hubWaitMs: 10_000 });
    const naming = hub.setSuccessor(a.me);
    await net.settle();
    await naming;
    await net.disconnect(hub);
    await net.advance(12_000);
    expect(a.hub).toBe(a.me);
    await net.reconnect(hub);
    await net.advance(3000);
    for (const room of [hub, a, b]) {
      expect(room.hub).toBe(a.me);
      expect(room.peers.map((p) => p.state)).toEqual(['connected', 'connected', 'connected']);
    }
    expect(await refusal(hub.setOpen(false))).toBe('conflict/not-hub');
  });

  it('gives the place to nobody while the hub is still there', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor', hubWaitMs: 10_000 });
    const naming = hub.setSuccessor(a.me);
    await net.settle();
    await naming;
    const seen = states(a);
    await net.disconnect(a);
    await net.advance(50_000);
    expect(seen).toEqual(['reconnecting', 'closed:network']);
    expect([hub.hub, b.hub]).toEqual([hub.me, hub.me]);
  });

  it('closes when the successor is gone too', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor', hubWaitMs: 10_000 });
    const naming = hub.setSuccessor(a.me);
    await net.settle();
    await naming;
    const seen = states(b);
    await net.crash(hub);
    await net.crash(a);
    await net.advance(50_000);
    expect(seen).toEqual(['reconnecting', 'closed:hub-lost']);
  });
});

describe('the room object', () => {
  it('is quiet once it is closed', async () => {
    const { hub, a } = await three();
    const got = listen(a);
    a.leave();
    a.leave();
    a.send({ t: 'late' });
    hub.send({ t: 'late' });
    await net.settle();
    expect(got).toEqual([]);
    expect(await refusal(a.showInvite())).toBe('gone');
  });

  it('never calls a listener inside a call, and has the new values when it does', async () => {
    const { hub, a } = await three();
    const log: string[] = [];
    hub.onPeers((peers) => log.push(`${peers.length} ${hub.peers.length}`));
    hub.onState((state, why) => log.push(`${state} ${hub.state} ${why} ${hub.closedReason}`));
    const removing = hub.remove(a.me);
    expect(log).toEqual([]);
    await removing;
    expect(log).toEqual(['2 2']);
    hub.leave();
    expect([hub.state, hub.closedReason, log.length]).toEqual(['closed', 'left', 1]);
    await net.settle();
    expect(log.slice(1)).toEqual(['closed closed left left']);
  });

  it('counts connections for itself: a guest that comes back may have missed something from everybody', async () => {
    const { hub, a, b } = await three();
    await net.disconnect(a);
    await net.reconnect(a);
    const numbers = (room: PeerRoom<Msg>) => [hub, a, b].map((r) => see(room, r.me)?.connection);
    expect([hub, a, b].map(numbers)).toEqual([
      [1, 2, 1],
      [2, 1, 2],
      [1, 2, 1],
    ]);
  });

  it('tells a hub that nobody can reach', async () => {
    const hub = await net.open(options);
    const a = await net.join(options);
    const seen = states(hub);
    await net.disconnect(hub);
    expect(seen).toEqual(['reconnecting']);
    await net.reconnect(hub);
    await net.advance(2000);
    expect(seen).toEqual(['reconnecting', 'connected']);
    expect(a.state).toBe('connected');
  });

  it('tells of a new hub once, when it has been reached, with higher numbers', async () => {
    const { hub, a, b } = await three({ onHubLost: 'successor', hubWaitMs: 10_000 });
    await hub.setSuccessor(a.me);
    await net.settle();
    const told: Array<[string, string]> = [];
    b.onPeers((_peers, id) => told.push([id, b.state]));
    const before = b.peers.map((p) => p.connection);
    await net.crash(hub);
    await net.advance(30_000);
    const hubs = told.map(([id]) => id);
    expect(hubs.lastIndexOf(hub.me)).toBeLessThan(hubs.indexOf(a.me));
    expect(b.hub).toBe(a.me);
    expect(see(b, a.me)!.connection).toBeGreaterThan(before[1]);
  });

  it('can be left from inside its own listeners', async () => {
    const { hub, a, b } = await three();
    b.onPeers(() => b.leave());
    a.onMessage(() => a.leave());
    hub.send({ t: 'x' });
    await net.settle();
    await net.settle();
    expect(hub.peers.map((p) => p.id)).toEqual([hub.me]);
  });

  it('shows the invite with a route inside the app only', async () => {
    const { a } = await three();
    await a.showInvite({ route: '/board/7' });
    expect(net.invitesShown).toEqual(['/board/7']);
    for (const route of ['//evil.example', 'board', '/a?b=1', '/a#ir-peer=x', '/\\evil.example']) {
      expect(await refusal(a.showInvite({ route }))).toBe('invalid-params');
    }
  });
});
