jest.mock('../catalog', () => ({ invoke: jest.fn() }));
import { invoke } from '../catalog';
import { describeEntries, listAllSpaces } from './spaces';

it('keeps old-host rows unmarked and preserves visit data from a new host', async () => {
  const recent = { spaceId: 'b', lastVisitedAt: 123, changedSinceVisit: true };
  jest.mocked(invoke).mockResolvedValueOnce([{ spaceId: 'a' }, recent]);
  expect(await listAllSpaces()).toEqual([{ spaceId: 'a', lastVisitedAt: null, changedSinceVisit: false }, recent]);
});

it('looks up entries in caller order with the space id', async () => {
  const paths = ['', 'wiki', 'notes', 'wiki'];
  const rows = paths.map((kind) => ({ kind, readOnly: true, openWith: [] }));
  jest.mocked(invoke).mockResolvedValueOnce(rows);
  expect(await describeEntries('a', paths)).toEqual(rows);
  expect(invoke).toHaveBeenCalledWith('spaces:describeEntries', { spaceId: 'a', paths });
});
