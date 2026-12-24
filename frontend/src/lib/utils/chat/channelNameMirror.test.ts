// @vitest-environment happy-dom

/**
 * The names a salon push is titled by while the app is dead (sealed community state, E2c): the set
 * the rail shows, restated whole, written once per change, kept owed after a failure, tagged with
 * the account its rows belong to, and removed at sign-out.
 */
const invoke = vi.fn();
let mobile = true;
let me: string = 'a'.repeat(64);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('$lib/utils/appVersion', () => ({ isMobileTauriRuntime: () => mobile }));

const {
  heldSalonNames,
  salonCopyKey,
  mirrorChannelNames,
  flushChannelNameMirror,
  forgetChannelNameMirror,
  openChannelNameMirror,
} = await import('./channelNameMirror');

const STORED = { outcome: 'stored', held: 1 };
const UUID = '0a0b0c0d-0000-4000-8000-000000000001';

beforeEach(async () => {
  invoke.mockReset();
  invoke.mockResolvedValue(STORED);
  mobile = true;
  me = 'a'.repeat(64);
  await forgetChannelNameMirror(me);
  openChannelNameMirror(me);
  openChannelNameMirror('b'.repeat(64));
  invoke.mockReset();
  invoke.mockResolvedValue(STORED);
});

describe('heldSalonNames', () => {
  it('pairs each salon with its community, keyed by the id a push carries', () => {
    expect(
      heldSalonNames([
        {
          name: ' BDE ',
          channels: [
            { id: `channel_${UUID}`, name: ' general ' },
            { id: 's2', name: 'annonces' },
          ],
        },
      ])
    ).toEqual({
      [UUID]: { w: 'BDE', n: 'general' },
      s2: { w: 'BDE', n: 'annonces' },
    });
  });

  it('leaves out a salon with no usable name and blanks a placeholder community name', () => {
    expect(
      heldSalonNames([
        {
          name: UUID,
          channels: [
            { id: 's1', name: '' },
            { id: 's2', name: UUID },
            { id: 's3', name: 'ok' },
          ],
        },
      ])
    ).toEqual({ s3: { w: '', n: 'ok' } });
  });

  it('strips the channel prefix and nothing else', () => {
    expect(salonCopyKey(' channel_abc ')).toBe('abc');
    expect(salonCopyKey('abc')).toBe('abc');
  });
});

describe('mirrorChannelNames', () => {
  it('restates the whole set for the account, once per change', async () => {
    const a = { s1: { w: 'W', n: 'a' } };
    await mirrorChannelNames(me, a);
    expect(invoke).toHaveBeenCalledWith('store_channel_names', { userId: me, salons: a });
    await mirrorChannelNames(me, { s1: { n: 'a', w: 'W' } });
    expect(invoke).toHaveBeenCalledTimes(1);
    // A community rename changes the title of its salons: a new whole set.
    await mirrorChannelNames(me, { s1: { w: 'W2', n: 'a' } });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('keeps a failed set owed, and the next flush writes it', async () => {
    invoke.mockRejectedValueOnce(new Error('disk full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mirrorChannelNames(me, { s1: { w: 'W', n: 'a' } });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[CHANNEL_NAME_MIRROR] store failed')
    );
    await flushChannelNameMirror();
    expect(invoke).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('writes nothing off the mobile app, or for no account', async () => {
    mobile = false;
    await mirrorChannelNames(me, { s1: { w: 'W', n: 'a' } });
    mobile = true;
    await mirrorChannelNames(' ', { s1: { w: 'W', n: 'a' } });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('tags each write with the account its set belongs to, whatever runs the write', async () => {
    let release: (v: typeof STORED) => void = () => {};
    const gate = new Promise<typeof STORED>((r) => (release = r));
    invoke.mockImplementationOnce(() => gate);
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const first = mirrorChannelNames(a, { s1: { w: 'A', n: 'a' } });
    const second = mirrorChannelNames(b, { s2: { w: 'B', n: 'b' } });
    release(STORED);
    await first;
    await second;
    expect(invoke.mock.calls).toEqual([
      ['store_channel_names', { userId: a, salons: { s1: { w: 'A', n: 'a' } } }],
      ['store_channel_names', { userId: b, salons: { s2: { w: 'B', n: 'b' } } }],
    ]);
  });
});

describe('a missing cache key', () => {
  it('keeps the set owed, says so once, and writes it when the key is back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invoke.mockResolvedValue({ outcome: 'noKey' });
    await mirrorChannelNames(me, { s1: { w: 'W', n: 'a' } });
    await mirrorChannelNames(me, { s1: { w: 'W', n: 'b' } });
    expect(warn).toHaveBeenCalledTimes(1);
    invoke.mockResolvedValue(STORED);
    await flushChannelNameMirror();
    expect(invoke).toHaveBeenLastCalledWith('store_channel_names', {
      userId: me,
      salons: { s1: { w: 'W', n: 'b' } },
    });
    const calls = invoke.mock.calls.length;
    await mirrorChannelNames(me, { s1: { w: 'W', n: 'b' } });
    expect(invoke.mock.calls.length).toBe(calls);
    warn.mockRestore();
  });
});

describe('forgetChannelNameMirror', () => {
  it('removes the copy of the account leaving, and the next session writes again', async () => {
    await mirrorChannelNames(me, { s1: { w: 'W', n: 'a' } });
    await forgetChannelNameMirror(me);
    expect(invoke).toHaveBeenLastCalledWith('forget_channel_names', { userId: me });
    // The sign-out runs while the session still reads as signed in: a row change then writes nothing.
    await mirrorChannelNames(me, { s1: { w: 'W', n: 'a' }, s2: { w: 'W', n: 'b' } });
    expect(invoke).toHaveBeenLastCalledWith('forget_channel_names', { userId: me });
    openChannelNameMirror(me);
    await mirrorChannelNames(me, { s1: { w: 'W', n: 'a' } });
    expect(invoke).toHaveBeenLastCalledWith('store_channel_names', {
      userId: me,
      salons: { s1: { w: 'W', n: 'a' } },
    });
  });
});

describe('a sign-out racing a write (the shared skeleton, nativeMirror.ts)', () => {
  const salons = { s1: { w: 'W', n: 'a' } };
  const gated = () => {
    let release: (v: unknown) => void = () => {};
    let fail: (e: Error) => void = () => {};
    const gate = new Promise((res, rej) => {
      release = res;
      fail = rej;
    });
    invoke.mockImplementationOnce(() => gate);
    return { release, fail };
  };
  const commands = () => invoke.mock.calls.map((c) => c[0]);

  it('a write in flight lands BEFORE the removal, never after it', async () => {
    const g = gated();
    const write = mirrorChannelNames(me, salons);
    const forgotten = forgetChannelNameMirror(me);
    await Promise.resolve();
    // The removal waits for the write: only the store was called so far.
    expect(commands()).toEqual(['store_channel_names']);
    g.release(STORED);
    await write;
    await forgotten;
    expect(commands()).toEqual(['store_channel_names', 'forget_channel_names']);
  });

  it('a write that FAILS after the sign-out is never owed again, so a flush writes nothing back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const g = gated();
    const write = mirrorChannelNames(me, salons);
    const forgotten = forgetChannelNameMirror(me);
    g.fail(new Error('disk full'));
    await write;
    await forgotten;
    await flushChannelNameMirror();
    expect(commands()).toEqual(['store_channel_names', 'forget_channel_names']);
    warn.mockRestore();
  });

  it('a write that finds NO KEY after the sign-out is never owed again either', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const g = gated();
    const write = mirrorChannelNames(me, salons);
    const forgotten = forgetChannelNameMirror(me);
    g.release({ outcome: 'noKey' });
    await write;
    await forgotten;
    await flushChannelNameMirror();
    expect(commands()).toEqual(['store_channel_names', 'forget_channel_names']);
    warn.mockRestore();
  });

  it('a sign-in right after the sign-out writes AFTER the removal and is rewritten', async () => {
    await mirrorChannelNames(me, salons);
    invoke.mockClear();
    const g = gated();
    const write = mirrorChannelNames(me, { s9: { w: 'W', n: 'z' } });
    const forgotten = forgetChannelNameMirror(me);
    openChannelNameMirror(me);
    const next = mirrorChannelNames(me, salons);
    g.release(STORED);
    await Promise.all([write, forgotten, next]);
    expect(commands()).toEqual([
      'store_channel_names',
      'forget_channel_names',
      'store_channel_names',
    ]);
    expect(invoke).toHaveBeenLastCalledWith('store_channel_names', { userId: me, salons });
  });

  it('the SAME account signing out and back in before its write landed has its identical set rewritten', async () => {
    const g = gated();
    const write = mirrorChannelNames(me, salons);
    const forgotten = forgetChannelNameMirror(me);
    openChannelNameMirror(me);
    g.release(STORED);
    await Promise.all([write, forgotten]);
    // The landed write is not remembered, and the removal ran after it: the new session's identical
    // restatement must NOT be skipped as unchanged.
    await mirrorChannelNames(me, salons);
    expect(commands()).toEqual([
      'store_channel_names',
      'forget_channel_names',
      'store_channel_names',
    ]);
  });
});
