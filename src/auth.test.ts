// What an app is told about the signed-in user, driven by the messages the host sends.
import type { AuthState } from './auth';

const hostSends = async (state: unknown): Promise<AuthState> => {
  jest.resetModules();
  let push: (msg: Record<string, unknown>) => void = () => {};
  jest.doMock('./hostTransport', () => ({
    sendMessage: () => {},
    addListener: (_type: string, handler: typeof push) => {
      push = handler;
      return () => {};
    },
  }));
  const { getAuthState } = await import('./auth');
  getAuthState(); // starts listening
  push({ type: 'auth-state', state });
  return getAuthState();
};

it('a Google user: signed in, with a name and no GitHub login', async () => {
  const state = { status: 'signed-in', user: { login: '', provider: 'google', name: 'Ada' } };
  expect(await hostSends(state)).toEqual(state);
});

it('an Apple user: signed in, with neither a login nor a name', async () => {
  const state = { status: 'signed-in', user: { login: '', provider: 'apple' } };
  expect(await hostSends(state)).toEqual(state);
});

it('a host that predates `provider` and `name` still reports the GitHub login', async () => {
  const state = { status: 'signed-in', user: { login: 'octocat' } };
  expect(await hostSends(state)).toEqual(state);
});

it('drops a user with no `login` at all, which is why the host must send one', async () => {
  expect(await hostSends({ status: 'signed-in', user: { provider: 'google' } })).toEqual({
    status: 'unknown',
    user: null,
  });
});
