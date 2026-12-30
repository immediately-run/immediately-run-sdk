jest.mock('../sandboxUtils', () => ({ protocolRequest: jest.fn() }));
import { protocolRequest } from '../sandboxUtils';
import { describeEntries, listAllSpaces, type DescribeEntriesError } from './spaces';

// Captured at the dispatcher reply sink on site-main f893352e using createRunAction
// and createSpaceHandler with a one-row store. This host predates visit tracking.
const inventory = { ok: true, data: [{ spaceId: 'a', name: 'Notes', role: 'reader', kind: 'shared' }] };
const refusal = {
  ok: false,
  code: 'invalid-params' satisfies DescribeEntriesError,
  message: "'protocol-spaces.describeEntries': Expected a space and at most 200 valid entry paths.",
};

it('normalizes a pre-visit host reply for both inventory call forms', async () => {
  jest.mocked(protocolRequest).mockResolvedValueOnce(inventory).mockResolvedValueOnce(inventory);
  const rows: { lastVisitedAt: number | null; changedSinceVisit: boolean }[] = await listAllSpaces();
  expect(protocolRequest).toHaveBeenCalledWith('spaces', 'listAll', [{}]);
  expect(rows).toEqual([{ ...inventory.data[0], lastVisitedAt: null, changedSinceVisit: false }]);
  await expect(listAllSpaces.try()).resolves.toEqual({ ok: true, value: rows });
});

it('preserves visit data and suppresses changed marks without a comparison time', async () => {
  const recent = { spaceId: 'b', lastVisitedAt: 123, changedSinceVisit: true };
  jest
    .mocked(protocolRequest)
    .mockResolvedValueOnce({
      ok: true,
      data: [{ spaceId: 'a', lastVisitedAt: null, changedSinceVisit: true }, recent],
    });
  expect(await listAllSpaces()).toEqual([{ spaceId: 'a', lastVisitedAt: null, changedSinceVisit: false }, recent]);
});

it('looks up entries in caller order with the space id', async () => {
  const paths = ['', 'wiki', 'notes', 'wiki'];
  const rows = paths.map((kind) => ({ kind, readOnly: true, openWith: [] }));
  jest.mocked(protocolRequest).mockResolvedValueOnce({ ok: true, data: rows });
  expect(await describeEntries('a', paths)).toEqual(rows);
  expect(protocolRequest).toHaveBeenCalledWith('spaces', 'describeEntries', [{ spaceId: 'a', paths }]);
});

it('preserves the host gate refusal for more than 200 paths', async () => {
  const { code } = refusal;
  const paths = Array(201).fill('folder');
  jest.mocked(protocolRequest).mockResolvedValueOnce(refusal).mockResolvedValueOnce(refusal);
  await expect(describeEntries('a', paths)).rejects.toMatchObject({ code });
  await expect(describeEntries.try('a', paths)).resolves.toEqual({ ok: false, code });
});
