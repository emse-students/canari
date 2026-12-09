import { releaseGroupAvatar } from './release-group-avatar';

const OLD = 'old-avatar-id';

describe('releaseGroupAvatar', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('deletes the replaced avatar when no other group stores it', async () => {
    const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fetchMock as never;
    expect(await releaseGroupAvatar(OLD, 'new', () => Promise.resolve(0))).toBe('released');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ mediaIds: [OLD] });
  });

  it('does not delete an avatar another group still stores', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as never;
    expect(await releaseGroupAvatar(OLD, null, () => Promise.resolve(1))).toBe('kept');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips an unchanged, absent or malformed id', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as never;
    const none = () => Promise.resolve(0);
    expect(await releaseGroupAvatar(OLD, OLD, none)).toBe('skipped');
    expect(await releaseGroupAvatar(null, 'new', none)).toBe('skipped');
    expect(await releaseGroupAvatar('../x', 'new', none)).toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports a failed delete instead of throwing (the daily reclaim is the net)', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 }) as never;
    expect(await releaseGroupAvatar(OLD, 'new', () => Promise.resolve(0))).toBe('failed');
  });
});
