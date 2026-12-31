jest.mock('./sandboxUtils', () => ({ protocolRequest: jest.fn() }));
import { protocolRequest } from './sandboxUtils';
import { copyDoclink, type Doclink } from './doclink';

const record: Doclink = { location: { kind: 'space', spaceId: 'team', path: 'Notes' }, entry: 'hello.md' };
it('passes the record unchanged and exposes no reply data', async () => {
  jest.mocked(protocolRequest).mockResolvedValueOnce({ ok: true, data: 'ignored' });
  await expect(copyDoclink(record)).resolves.toBeUndefined();
  expect(protocolRequest).toHaveBeenCalledWith('doclink', 'copy', [record]);
});
it.each(['invalid', 'no-activation', 'forbidden', 'unsupported'])('preserves %s', async (code) => {
  jest.mocked(protocolRequest).mockResolvedValueOnce({ ok: false, code });
  await expect(copyDoclink(record)).rejects.toMatchObject({ code });
});
it('maps a schema rejection to the same invalid code as a bad path', async () => {
  jest.mocked(protocolRequest).mockResolvedValueOnce({ ok: false, code: 'invalid-params' });
  await expect(copyDoclink(record)).rejects.toMatchObject({ code: 'invalid' });
});
