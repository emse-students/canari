// @vitest-environment happy-dom
import type { Conversation } from '$lib/types';

/**
 * The names a group push is titled by while the app is dead (sealed names, slice B): the set the
 * list shows, restated whole, written once per change, kept owed after a failure, tagged with the
 * account its rows belong to, and removed at sign-out.
 */
const invoke = vi.fn();
let mobile = true;
let me: string = 'a'.repeat(64);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('$lib/utils/appVersion', () => ({ isMobileTauriRuntime: () => mobile }));

const {
  heldGroupNames,
  unnamedGroupIds,
  heldGroupStandings,
  mirrorGroupNames,
  flushGroupNameMirror,
  forgetGroupNameMirror,
  openGroupNameMirror,
} = await import('./groupNameMirror');

const STORED = { outcome: 'stored', held: 1 };

const row = (over: Partial<Conversation>): Conversation =>
  ({ id: 'x', name: '', contactName: '', messages: [], ...over }) as Conversation;

beforeEach(async () => {
  invoke.mockReset();
  invoke.mockResolvedValue(STORED);
  mobile = true;
  me = 'a'.repeat(64);
  // Each test starts from no copy written.
  await forgetGroupNameMirror(me);
  openGroupNameMirror(me);
  openGroupNameMirror('b'.repeat(64));
  invoke.mockReset();
  invoke.mockResolvedValue(STORED);
});

describe('heldGroupNames', () => {
  it('keeps the name each GROUP row shows, and nothing a placeholder or another kind holds', () => {
    const names = heldGroupNames([
      ['g1', row({ conversationType: 'group', name: '  Les ROOTz ' })],
      ['g2', row({ conversationType: 'group', name: '' })],
      ['g3', row({ conversationType: 'group', name: 'g3' })],
      ['g4', row({ conversationType: 'group', name: 'ab'.repeat(32) })],
      ['d1', row({ conversationType: 'direct', name: 'Alice' })],
      ['c1', row({ conversationType: 'channel', name: 'general' })],
      ['s1', row({ conversationType: 'self', name: 'Mes notes' })],
      // No type is a group, as every other reader of the row takes it.
      ['g5', row({ name: 'Sans type' })],
    ]);
    expect(names).toEqual({ g1: 'Les ROOTz', g5: 'Sans type' });
  });
});

describe('unnamedGroupIds', () => {
  it('lists the GROUP rows that show no name of their own, sorted', () => {
    expect(
      unnamedGroupIds([
        ['g2', row({ conversationType: 'group', name: '' })],
        ['g1', row({ conversationType: 'group', name: 'g1' })],
        ['g3', row({ conversationType: 'group', name: 'Les ROOTz' })],
        ['d1', row({ conversationType: 'direct', name: '' })],
        ['g4', row({ name: '' })],
      ])
    ).toEqual(['g1', 'g2', 'g4']);
  });
});

describe('heldGroupStandings', () => {
  it('carries the date and rank of each held name, and nothing for an undated or unheld one', () => {
    const standings = heldGroupStandings([
      ['g1', row({ conversationType: 'group', name: 'A', nameAt: 100 })],
      ['g2', row({ conversationType: 'group', name: 'B', nameAt: 200, nameFromStatement: true })],
      [
        'g3',
        row({
          conversationType: 'group',
          name: 'C',
          nameAt: 300,
          nameFromStatement: true,
          nameRenameAt: 250,
        }),
      ],
      ['g4', row({ conversationType: 'group', name: 'D' })],
      ['g5', row({ conversationType: 'group', name: '', nameAt: 500 })],
      ['d1', row({ conversationType: 'direct', name: 'Alice', nameAt: 600 })],
    ]);
    expect(standings).toEqual({
      g1: { at: 100 },
      g2: { at: 200, statement: true },
      g3: { at: 300, statement: true, renameAt: 250 },
    });
  });

  it('sends whole milliseconds only: a fractional date is not a standing (Rust refuses it too)', () => {
    const standings = heldGroupStandings([
      ['g1', row({ conversationType: 'group', name: 'A', nameAt: 100.5 })],
      [
        'g2',
        row({
          conversationType: 'group',
          name: 'B',
          nameAt: 200,
          nameFromStatement: true,
          nameRenameAt: 150.5,
        }),
      ],
    ]);
    expect(standings).toEqual({ g2: { at: 200, statement: true } });
  });
});

describe('mirrorGroupNames', () => {
  it('sends the standings, and rewrites when only a date changed', async () => {
    await mirrorGroupNames(me, { g1: 'A' }, { g1: { at: 100 } }, []);
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A' },
      standings: { g1: { at: 100 } },
      unnamed: [],
    });
    // Same name, newer date (a rename restating the same text): the copy must learn the date.
    await mirrorGroupNames(me, { g1: 'A' }, { g1: { at: 200 } }, []);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('sends the known-unnamed groups, and rewrites when only that set changed', async () => {
    await mirrorGroupNames(me, { g1: 'A' }, {}, ['g2']);
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A' },
      standings: {},
      unnamed: ['g2'],
    });
    // A group joined while the names stayed the same: the copy must learn it is KNOWN, or a relayed
    // name could still land on it.
    await mirrorGroupNames(me, { g1: 'A' }, {}, ['g2', 'g3']);
    expect(invoke).toHaveBeenCalledTimes(2);
    await mirrorGroupNames(me, { g1: 'A' }, {}, ['g3', 'g2']);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('restates the whole set for the signed-in account, once per change', async () => {
    await mirrorGroupNames(me, { g1: 'A', g2: 'B' }, {}, []);
    expect(invoke).toHaveBeenCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A', g2: 'B' },
      standings: {},
      unnamed: [],
    });
    // The same set, in another order: nothing to write.
    await mirrorGroupNames(me, { g2: 'B', g1: 'A' }, {}, []);
    expect(invoke).toHaveBeenCalledTimes(1);
    // A rename and a group gone: the new whole set.
    await mirrorGroupNames(me, { g1: 'A2' }, {}, []);
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A2' },
      standings: {},
      unnamed: [],
    });
  });

  it('keeps a failed set owed, and the next flush writes it', async () => {
    invoke.mockRejectedValueOnce(new Error('disk full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mirrorGroupNames(me, { g1: 'A' }, {}, []);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[GROUP_NAME_MIRROR] store failed'));
    await flushGroupNameMirror();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A' },
      standings: {},
      unnamed: [],
    });
    warn.mockRestore();
  });

  it('writes nothing off the mobile app, or for no account', async () => {
    mobile = false;
    await mirrorGroupNames(me, { g1: 'A' }, {}, []);
    mobile = true;
    await mirrorGroupNames(' ', { g1: 'A' }, {}, []);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('tags each write with the account its set belongs to, whatever runs the write', async () => {
    let release: (v: typeof STORED) => void = () => {};
    const gate = new Promise<typeof STORED>((r) => (release = r));
    invoke.mockImplementationOnce(() => gate);
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const first = mirrorGroupNames(a, { g1: 'A' }, {}, []);
    // The switch: the next account's set is noted while the first write is in flight.
    const second = mirrorGroupNames(b, { g2: 'B' }, {}, []);
    release(STORED);
    await first;
    await second;
    expect(invoke.mock.calls).toEqual([
      ['store_group_names', { userId: a, names: { g1: 'A' }, standings: {}, unnamed: [] }],
      ['store_group_names', { userId: b, names: { g2: 'B' }, standings: {}, unnamed: [] }],
    ]);
  });
});

describe('a missing cache key', () => {
  it('keeps the set owed, says so once, and writes it when the key is back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invoke.mockResolvedValue({ outcome: 'noKey' });
    await mirrorGroupNames(me, { g1: 'A' }, {}, []);
    await mirrorGroupNames(me, { g1: 'A2' }, {}, []);
    expect(warn).toHaveBeenCalledTimes(1);
    invoke.mockResolvedValue(STORED);
    await flushGroupNameMirror();
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A2' },
      standings: {},
      unnamed: [],
    });
    // Written: the same set again writes nothing.
    const calls = invoke.mock.calls.length;
    await mirrorGroupNames(me, { g1: 'A2' }, {}, []);
    expect(invoke.mock.calls.length).toBe(calls);
    warn.mockRestore();
  });
});

describe('forgetGroupNameMirror', () => {
  it('removes the copy of the account leaving, and the next session writes again', async () => {
    await mirrorGroupNames(me, { g1: 'A' }, {}, []);
    await forgetGroupNameMirror(me);
    expect(invoke).toHaveBeenLastCalledWith('forget_group_names', { userId: me });
    // The sign-out runs while the session still reads as signed in: a row change then writes nothing.
    await mirrorGroupNames(me, { g1: 'A', g2: 'B' }, {}, []);
    expect(invoke).toHaveBeenLastCalledWith('forget_group_names', { userId: me });
    openGroupNameMirror(me);
    await mirrorGroupNames(me, { g1: 'A' }, {}, []);
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A' },
      standings: {},
      unnamed: [],
    });
  });
});

describe('a sign-out racing a write (the group mirror shares the skeleton)', () => {
  it('a write that fails after the sign-out is never owed again, so a flush writes nothing back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let fail: (e: Error) => void = () => {};
    invoke.mockImplementationOnce(() => new Promise((_, rej) => (fail = rej)));
    const write = mirrorGroupNames(me, { g1: 'A' }, {}, []);
    const forgotten = forgetGroupNameMirror(me);
    fail(new Error('disk full'));
    await write;
    await forgotten;
    await flushGroupNameMirror();
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['store_group_names', 'forget_group_names']);
    warn.mockRestore();
  });
});
