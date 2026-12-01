// @vitest-environment happy-dom
import type { Conversation } from '$lib/types';

/**
 * The names a group push is titled by while the app is dead (sealed names, slice B): the set the
 * list shows, restated whole, written once per change, kept owed after a failure, never written
 * under another account, and removed at sign-out.
 */
const invoke = vi.fn();
let mobile = true;
let me: string | null = 'a'.repeat(64);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('$lib/utils/appVersion', () => ({ isMobileTauriRuntime: () => mobile }));
vi.mock('$lib/stores/user', () => ({ currentUserId: () => me }));

const { heldGroupNames, mirrorGroupNames, flushGroupNameMirror, forgetGroupNameMirror } =
  await import('./groupNameMirror');

const row = (over: Partial<Conversation>): Conversation =>
  ({ id: 'x', name: '', contactName: '', messages: [], ...over }) as Conversation;

beforeEach(async () => {
  invoke.mockReset();
  invoke.mockResolvedValue(1);
  mobile = true;
  me = 'a'.repeat(64);
  // Each test starts from no copy written.
  await forgetGroupNameMirror(me);
  invoke.mockReset();
  invoke.mockResolvedValue(1);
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
    ]);
    expect(names).toEqual({ g1: 'Les ROOTz' });
  });
});

describe('mirrorGroupNames', () => {
  it('restates the whole set for the signed-in account, once per change', async () => {
    await mirrorGroupNames({ g1: 'A', g2: 'B' });
    expect(invoke).toHaveBeenCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A', g2: 'B' },
    });
    // The same set, in another order: nothing to write.
    await mirrorGroupNames({ g2: 'B', g1: 'A' });
    expect(invoke).toHaveBeenCalledTimes(1);
    // A rename and a group gone: the new whole set.
    await mirrorGroupNames({ g1: 'A2' });
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A2' },
    });
  });

  it('keeps a failed set owed, and the next flush writes it', async () => {
    invoke.mockRejectedValueOnce(new Error('disk full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mirrorGroupNames({ g1: 'A' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[GROUP_NAME_MIRROR] store failed'));
    await flushGroupNameMirror();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A' },
    });
    warn.mockRestore();
  });

  it('writes nothing off the mobile app, or signed out', async () => {
    mobile = false;
    await mirrorGroupNames({ g1: 'A' });
    mobile = true;
    me = null;
    await mirrorGroupNames({ g1: 'A' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('never writes one account set under the next', async () => {
    let release: (v: number) => void = () => {};
    const gate = new Promise<number>((r) => (release = r));
    invoke.mockImplementationOnce(() => gate);
    const first = mirrorGroupNames({ g1: 'A' });
    const second = mirrorGroupNames({ g2: 'B' });
    me = 'b'.repeat(64);
    release(1);
    await first;
    await second;
    // The first write was in flight under `a`; the set owed under `a` is dropped, not written as `b`.
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

describe('forgetGroupNameMirror', () => {
  it('removes the copy of the account leaving, and the next session writes again', async () => {
    await mirrorGroupNames({ g1: 'A' });
    await forgetGroupNameMirror(me!);
    expect(invoke).toHaveBeenLastCalledWith('forget_group_names', { userId: me });
    await mirrorGroupNames({ g1: 'A' });
    expect(invoke).toHaveBeenLastCalledWith('store_group_names', {
      userId: me,
      names: { g1: 'A' },
    });
  });
});
