// The four requests for a copy next to the open file, against what the host answers.
//
// `test/fixtures/siblingFiles.json` was recorded in site-main from the real gate and dispatcher,
// and is a copy of the file of that name there (a5a3ccd7). Copy it again when it changes.
//
// Only the transport is replaced, so the deadline that turns a lost reply into an error is real.

jest.mock('./hostTransport', () => ({
  ...jest.requireActual('./hostTransport'),
  transport: jest.fn(),
  addListener: jest.fn(() => () => {}),
  sendMessage: jest.fn(),
}));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transport } from './hostTransport';
import { UNATTENDED_TIMEOUT_MS } from './protocolDeadline';
import {
  createSibling,
  openSibling,
  prepareSibling,
  setActiveFile,
  siblingOutcome,
  type EditorSiblingError,
  type PreparedSibling,
} from './editor';

interface Exchange {
  request: { type: string; method: string; params: [Record<string, unknown>] };
  reply: 'lost' | { ok: true; data: unknown } | { ok: false; code: string; message: string; limitBytes?: number };
}
const SCENARIOS = Object.entries(
  JSON.parse(readFileSync(join(__dirname, '../test/fixtures/siblingFiles.json'), 'utf8')) as Record<string, Exchange[]>,
);

const PREPARED: PreparedSibling = { operation: 'operation-1', source: 'source-1', limitBytes: 100 };
const CREATED = { operation: 'operation-1', path: '/locales/fr.json', entry: 'entry-1' };
const SECRET = 'the text of the user';
const BYTES = new TextEncoder().encode(SECRET);

const send = jest.fn<Promise<unknown>, [string, string, unknown[]]>();
const answer = (reply: unknown) => send.mockResolvedValueOnce(reply);
const never = () => send.mockReturnValueOnce(new Promise(() => {}));

const consoleSpies = (['log', 'info', 'debug', 'warn', 'error'] as const).map((level) => jest.spyOn(console, level));

beforeEach(() => {
  send.mockReset();
  (transport as jest.Mock).mockReturnValue({ protocolRequest: send });
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  consoleSpies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
});

/** What a request came to, once every deadline has passed. */
const settle = async (request: Promise<unknown>): Promise<unknown> => {
  const settled = request.then(
    (value) => ({ value }),
    (e: EditorSiblingError) => ({
      code: e.code,
      ...(e.limitBytes === undefined ? {} : { limitBytes: e.limitBytes }),
      isError: e instanceof Error,
      leaks: e.message.includes(SECRET),
    }),
  );
  await jest.advanceTimersByTimeAsync(UNATTENDED_TIMEOUT_MS);
  return settled;
};
const refused = (code: string, more = {}) => ({ code, isError: true, leaks: false, ...more });

const REQUESTS = {
  prepareSibling: () => prepareSibling('/locales/en.json'),
  createSibling: () => createSibling(PREPARED, 'fr.json', BYTES),
  siblingOutcome: () => siblingOutcome(PREPARED),
  openSibling: () => openSibling(PREPARED),
};
const EACH = Object.entries(REQUESTS);

describe('what the host was recorded to answer', () => {
  /** The same request, made with the SDK. */
  const ask = (method: string, p: Record<string, unknown>): Promise<unknown> => {
    const prepared = { ...PREPARED, operation: p.operation as string, source: p.source as string };
    switch (method) {
      case 'prepareSibling':
        return prepareSibling(p.path as string);
      case 'createSibling':
        return createSibling(prepared, p.name as string, p.bytes as Uint8Array);
      case 'siblingOutcome':
        return siblingOutcome(prepared);
      case 'openSibling':
        return openSibling(prepared);
      case 'setActive':
        return setActiveFile(p.path as string);
      default:
        throw new Error(`no SDK call for ${method}`);
    }
  };

  const expected = (method: string, reply: Exchange['reply']) => {
    if (reply === 'lost') return refused('unknown');
    if (reply.ok) return { value: method === 'openSibling' || method === 'setActive' ? undefined : reply.data };
    if (reply.code === 'unknown-method') return refused('unsupported');
    return refused(reply.code, reply.limitBytes === undefined ? {} : { limitBytes: reply.limitBytes });
  };

  it.each(SCENARIOS)('%s', async (_name, exchanges) => {
    for (const { request, reply } of exchanges) {
      const { method, params } = request;
      const { bytes } = params[0] as { bytes?: { utf8: string } };
      const sent = bytes ? { ...params[0], bytes: new TextEncoder().encode(bytes.utf8) } : params[0];
      if (reply === 'lost') never();
      else answer(reply);
      expect(await settle(ask(method, sent))).toEqual(expected(method, reply));
      expect(send).toHaveBeenLastCalledWith(request.type.replace('protocol-', ''), method, [sent]);
    }
    expect(send).toHaveBeenCalledTimes(exchanges.length);
  });
});

describe('an answer that proves nothing', () => {
  const unproven: [string, () => void][] = [
    ['no answer in time', never],
    ['a transport that fails', () => send.mockRejectedValueOnce(new Error(`port closed: ${SECRET}`))],
    ['no reply', () => answer(undefined)],
    ['a reply that is not one', () => answer(SECRET)],
    ['a refusal without a code', () => answer({ ok: false, message: SECRET })],
    ['a code that is not listed', () => answer({ ok: false, code: 'budget', message: SECRET })],
    ['a success without data', () => answer({ ok: true })],
    ['a success with other data', () => answer({ ok: true, data: { ok: false, text: SECRET } })],
    ['a success with an array', () => answer({ ok: true, data: [SECRET] })],
  ];
  const cases = EACH.flatMap(([method, request]) =>
    unproven.map(([what, reply]) => ({ method, request, what, reply })),
  );

  it.each(cases)('$method: $what', async ({ request, reply }) => {
    reply();
    expect(await settle(request())).toEqual(refused('unknown'));
    expect(send).toHaveBeenCalledTimes(1); // and it is not asked again, or asked for something else
  });

  it.each([
    ['another operation', { ...CREATED, operation: 'operation-2' }],
    ['no path', { ...CREATED, path: '' }],
    ['no entry', { operation: CREATED.operation, path: CREATED.path }],
    ['an entry that is not a string', { ...CREATED, entry: 7 }],
  ])('a created file with %s', async (_what, data) => {
    for (const request of [REQUESTS.createSibling, REQUESTS.siblingOutcome]) {
      answer({ ok: true, data });
      expect(await settle(request())).toEqual(refused('unknown'));
    }
  });

  it.each([
    ['no operation', { ...PREPARED, operation: '' }],
    ['no source', { ...PREPARED, source: undefined }],
    ['a limit that is not a number', { ...PREPARED, limitBytes: '100' }],
    ['a limit of NaN', { ...PREPARED, limitBytes: NaN }],
  ])('a prepared operation with %s', async (_what, data) => {
    answer({ ok: true, data });
    expect(await settle(REQUESTS.prepareSibling())).toEqual(refused('unknown'));
  });
});

describe('a refusal means only what its request can prove', () => {
  // The operation may have created its file before the right was withdrawn. `conflict` and
  // `too-large` are never the outcome of an operation.
  it.each(['forbidden', 'unsupported', 'no-target', 'invalid-params', 'unknown-method', 'conflict', 'too-large'])(
    'siblingOutcome: %s is not the outcome',
    async (code) => {
      answer({ ok: false, code, message: '' });
      expect(await settle(REQUESTS.siblingOutcome())).toEqual(refused('unknown'));
    },
  );

  it.each(EACH.filter(([method]) => method !== 'siblingOutcome'))(
    '%s: forbidden is an answer',
    async (_name, request) => {
      answer({ ok: false, code: 'forbidden', message: '' });
      expect(await settle(request())).toEqual(refused('forbidden'));
    },
  );

  it.each(['createSibling', 'openSibling'] as const)(
    '%s: only preparing finds out that a host is too old',
    async (method) => {
      answer({ ok: false, code: 'unknown-method', message: '' });
      expect(await settle(REQUESTS[method]())).toEqual(refused('unknown'));
    },
  );
});

it('hands over what the host prepared and created, and nothing else that it sent', async () => {
  answer({ ok: true, data: { ...PREPARED, more: 1 } });
  expect(await settle(REQUESTS.prepareSibling())).toEqual({ value: PREPARED });
  answer({ ok: true, data: { ...CREATED, more: 1 } });
  expect(await settle(REQUESTS.createSibling())).toEqual({ value: CREATED });
});
