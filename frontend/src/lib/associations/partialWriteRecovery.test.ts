// @vitest-environment happy-dom
const api = vi.hoisted(() => ({
  getPosterProject: vi.fn(),
  listAssociationPartnershipsForManage: vi.fn(),
}));
vi.mock('$lib/associations/api', () => api);

import { readCardTotalCodes, readPosterEntries } from '$lib/associations/partialWriteRecovery';

/** A chunked write that fails halfway has stored its earlier chunks: the screen re-reads. */
describe('re-reading after a write that failed halfway', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    api.getPosterProject.mockReset();
    api.listAssociationPartnershipsForManage.mockReset();
  });

  it('gives the stock the earlier chunks already wrote', async () => {
    api.listAssociationPartnershipsForManage.mockResolvedValue([
      { id: 'c0', totalCodes: 1 },
      { id: 'c1', totalCodes: 1500 },
    ]);
    expect(await readCardTotalCodes('a1', 'c1')).toBe(1500);
  });

  it('gives the entries the earlier chunks already wrote', async () => {
    api.getPosterProject.mockResolvedValue({ entries: [{ associationId: 'a1', enabled: true }] });
    expect(await readPosterEntries('p1')).toEqual([{ associationId: 'a1', enabled: true }]);
  });

  it('answers null, and says so, when the re-read fails too', async () => {
    api.getPosterProject.mockRejectedValue(new Error('down'));
    api.listAssociationPartnershipsForManage.mockRejectedValue(new Error('down'));
    expect(await readPosterEntries('p1')).toBeNull();
    expect(await readCardTotalCodes('a1', 'c1')).toBeNull();
    expect(console.warn).toHaveBeenCalledTimes(2);
  });
});
