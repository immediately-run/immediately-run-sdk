// `runJob` driven through the real task channel: a mock host installed at the §4
// discovery global, the real `tasks` module, and the messages a host sends.
export {}; // module scope — keep local names out of the shared-tsc global scope
import type { MockHost } from './testing';
import type { JobEvent } from './job';

type JobMod = typeof import('./job');

const load = ({ installed = true } = {}): { job: JobMod; host: MockHost } => {
  let job!: JobMod;
  let host!: MockHost;
  jest.isolateModules(() => {
    const { createMockHost } = require('./testing') as typeof import('./testing');
    host = createMockHost();
    if (installed) host.install();
    job = require('./job');
  });
  return { job, host };
};

afterEach(() => {
  delete (globalThis as { __immediatelyRun__?: unknown }).__immediatelyRun__;
});

const base64 = (payload: string | Uint8Array): string => Buffer.from(payload).toString('base64');

const PARAMS = {
  runId: 'run-1',
  triggerId: 'trg-1',
  kind: 'webhook',
  eventId: 'evt-1',
  receivedAt: 1_700_000_000_000,
  payloadBase64: '',
};

const sendEvent = (host: MockHost, over: Record<string, unknown> = {}): void =>
  host.emit({ type: 'task-input', task: 'run-job', params: { ...PARAMS, ...over } });

/** Let every pending microtask run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const results = (host: MockHost): unknown[] =>
  host.sent.filter((m) => m.type === 'task-complete').map((m) => m.data.result);

/** Run `handler` over one event and return what the host was told. */
const runOnce = async (
  handler: Parameters<JobMod['runJob']>[0],
  over: Record<string, unknown> = {},
): Promise<unknown[]> => {
  const { job, host } = load();
  job.runJob(handler);
  sendEvent(host, over);
  await settle();
  return results(host);
};

describe('the handler runs exactly once', () => {
  it('across repeated deliveries, during the run and after it', async () => {
    const { job, host } = load();
    let finish!: () => void;
    const handler = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    job.runJob(handler);
    sendEvent(host);
    sendEvent(host);
    await settle();
    sendEvent(host);
    expect(results(host)).toEqual([]); // still running
    finish();
    await settle();
    sendEvent(host);
    sendEvent(host, { runId: 'run-2' }); // even an event that differs
    await settle();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(results(host)).toEqual([{ ok: true }]);
  });

  it('when runJob is called again, before the event or after it: the first handler wins', async () => {
    const { job, host } = load();
    const first = jest.fn();
    const later = jest.fn();
    job.runJob(first);
    job.runJob(later);
    sendEvent(host);
    await settle();
    job.runJob(later);
    await settle();
    expect(first).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
    expect(results(host)).toEqual([{ ok: true }]);
  });

  it('for an event that arrived before runJob, once the calling module has finished', async () => {
    const { job, host } = load();
    sendEvent(host);
    const handler = jest.fn();
    job.runJob(handler);
    expect(handler).not.toHaveBeenCalled();
    await settle();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('when something else fails', () => {
  it('a throwing input listener registered first does not stop the job', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let tasks!: typeof import('./tasks');
      let job!: JobMod;
      let host!: MockHost;
      jest.isolateModules(() => {
        const { createMockHost } = require('./testing') as typeof import('./testing');
        host = createMockHost();
        host.install();
        tasks = require('./tasks');
        job = require('./job'); // the same `tasks` instance as above
      });
      tasks.onTaskInput(() => {
        throw new Error('bad listener');
      });
      const handler = jest.fn();
      job.runJob(handler);
      sendEvent(host);
      sendEvent(host);
      await settle();
      expect(handler).toHaveBeenCalledTimes(1);
      expect(results(host)).toEqual([{ ok: true }]);
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
    }
  });

  it('a result that cannot be sent is attempted once, and the failure surfaces', async () => {
    const { job, host } = load();
    const attempts: unknown[] = [];
    host.transport.sendMessage = (type, data) => {
      if (type !== 'task-complete') return;
      attempts.push(data?.result);
      throw new Error('port closed');
    };
    const timer = jest.spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as never);
    try {
      job.runJob(() => ({ summary: 'done' }));
      sendEvent(host);
      await settle();
      sendEvent(host);
      await settle();
      expect(attempts).toEqual([{ ok: true, summary: 'done' }]);
      // Rethrown from a timer, where it is an uncaught error of the frame.
      expect(timer).toHaveBeenCalledTimes(1);
      expect(timer.mock.calls[0][0]).toThrow('port closed');
    } finally {
      timer.mockRestore();
    }
  });
});

describe('what the host is told', () => {
  it.each<[string, Parameters<JobMod['runJob']>[0], unknown]>([
    ['a plain return', () => undefined, { ok: true }],
    ['a summary', () => ({ summary: 'done' }), { ok: true, summary: 'done' }],
    ['no summary in the result', () => ({}), { ok: true }],
    ['an async summary', async () => ({ summary: 'later' }), { ok: true, summary: 'later' }],
    [
      'a summary over the host bound, uncut',
      () => ({ summary: 's'.repeat(2000) }),
      { ok: true, summary: 's'.repeat(2000) },
    ],
    ['a summary that is not a string', () => ({ summary: 3 as unknown as string }), { ok: true, summary: '3' }],
    [
      'a throw',
      () => {
        throw new Error('boom');
      },
      { ok: false, message: 'boom' },
    ],
    ['a rejection', () => Promise.reject(new Error('later boom')), { ok: false, message: 'later boom' }],
    [
      'a long message, cut',
      () => {
        throw new Error('x'.repeat(900));
      },
      { ok: false, message: 'x'.repeat(500) },
    ],
    [
      'a thrown string',
      () => {
        throw 'just text';
      },
      { ok: false, message: 'just text' },
    ],
    [
      'an error with no message',
      () => {
        throw new TypeError();
      },
      { ok: false, message: 'TypeError' },
    ],
    [
      'an unprintable throw',
      () => {
        throw Object.create(null);
      },
      { ok: false, message: 'the job failed' },
    ],
    [
      'a thrown undefined',
      () => {
        throw undefined;
      },
      { ok: false, message: 'undefined' },
    ],
  ])('%s', async (_name, handler, expected) => {
    expect(await runOnce(handler)).toEqual([expected]);
  });
});

describe('the event', () => {
  it.each<[string, unknown]>([
    ['runId', undefined],
    ['triggerId', 7],
    ['kind', 7],
    ['kind', ''],
    ['eventId', null],
    ['receivedAt', '2026'],
    ['receivedAt', NaN],
    ['payloadBase64', undefined],
    ['payloadBase64', 'not*base64'],
  ])('a malformed %s (%p) fails the run without calling the handler', async (field, value) => {
    const handler = jest.fn();
    expect(await runOnce(handler, { [field]: value })).toEqual([
      { ok: false, message: `malformed job event: ${field}` },
    ]);
    expect(handler).not.toHaveBeenCalled();
  });

  it('a kind this SDK does not know still reaches the handler', async () => {
    const handler = jest.fn<void, [JobEvent]>();
    expect(await runOnce(handler, { kind: 'cron' })).toEqual([{ ok: true }]);
    expect(handler.mock.calls[0][0].kind).toBe('cron');
  });

  it('an input for another task is ignored, and the job still runs when its own arrives', async () => {
    const { job, host } = load();
    const handler = jest.fn();
    job.runJob(handler);
    host.emit({ type: 'task-input', task: 'edit-file', params: PARAMS });
    await settle();
    expect(handler).not.toHaveBeenCalled();
    expect(results(host)).toEqual([]);
    sendEvent(host);
    await settle();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  /** The event a handler is given for `payload`. */
  const eventFor = async (payload: string | Uint8Array): Promise<JobEvent> => {
    const handler = jest.fn<void, [JobEvent]>();
    await runOnce(handler, { payloadBase64: base64(payload) });
    return handler.mock.calls[0][0];
  };

  it('carries its fields and reads an empty payload', async () => {
    const event = await eventFor('');
    expect(event).toMatchObject({
      runId: 'run-1',
      triggerId: 'trg-1',
      kind: 'webhook',
      eventId: 'evt-1',
      receivedAt: 1_700_000_000_000,
    });
    expect(event.bytes()).toEqual(new Uint8Array());
    expect(event.text()).toBe('');
    expect(() => event.json()).toThrow(SyntaxError);
  });

  it('reads UTF-8 text and JSON', async () => {
    const event = await eventFor('{"name":"Zoë → 東京"}');
    expect(event.text()).toBe('{"name":"Zoë → 東京"}');
    expect(event.json()).toEqual({ name: 'Zoë → 東京' });
  });

  it('reads bytes that are not text, as a fresh copy each time', async () => {
    const event = await eventFor(new Uint8Array([0, 255, 128]));
    event.bytes()[0] = 9;
    expect(event.bytes()).toEqual(new Uint8Array([0, 255, 128]));
  });

  it('invalid JSON throws inside the handler, which may catch it', async () => {
    const bad = { payloadBase64: base64('{nope') };
    expect(await runOnce((event) => void event.json(), bad)).toEqual([
      { ok: false, message: expect.stringMatching(/JSON/) },
    ]);
    const tolerant = (event: JobEvent) => {
      try {
        event.json();
      } catch {
        return { summary: 'not JSON' };
      }
    };
    expect(await runOnce(tolerant, bad)).toEqual([{ ok: true, summary: 'not JSON' }]);
  });
});

describe('with no event', () => {
  it('off-host, importing the module and calling runJob do nothing', async () => {
    const { job } = load({ installed: false });
    const handler = jest.fn();
    expect(() => job.runJob(handler)).not.toThrow();
    await settle();
    expect(handler).not.toHaveBeenCalled();
  });

  it('on-host but never invoked as a job, nothing is reported', async () => {
    const { job, host } = load();
    const handler = jest.fn();
    job.runJob(handler);
    await settle();
    expect(handler).not.toHaveBeenCalled();
    expect(results(host)).toEqual([]);
  });
});
