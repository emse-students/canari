import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '$lib/types';

/**
 * The picture of EVERY group is stated to the notification path, independent of the share
 * suggestions' top-5 cap (2026-12-15): a group outside the five most recent keeps its picture.
 */
const invoke = vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
}));
let platform = 'android' as 'android' | 'ios' | null;
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => platform === 'android',
  isIosTauriRuntime: () => platform === 'ios',
  isMobileTauriRuntime: () => platform !== null,
}));

const {
  heldGroupPictures,
  publishGroupPictures,
  forgetStatedGroupPictures,
  resetGroupPicturesStateForTests,
} = await import('./groupPicturesNative');

const STATE = 'plugin:gallery|publish_group_pictures';

function row(id: string, extra: Partial<Conversation> = {}): Conversation {
  return { id, name: id, messages: [], conversationType: 'group', ...extra } as Conversation;
}

beforeEach(() => {
  platform = 'android';
  invoke.mockReset();
  invoke.mockResolvedValue(1);
  resetGroupPicturesStateForTests();
});

describe('heldGroupPictures', () => {
  it('holds the picture of every group, however many there are', () => {
    const rows: [string, Conversation][] = [];
    for (let i = 0; i < 12; i++) rows.push([`g${i}`, row(`g${i}`, { imageMediaId: `m${i}` })]);
    const held = heldGroupPictures(rows);
    expect(Object.keys(held)).toHaveLength(12);
    expect(held.g11).toBe('m11');
  });

  it('skips a group with no picture, a direct chat, a salon and an unsafe id', () => {
    const held = heldGroupPictures([
      ['g1', row('g1')],
      ['g2', row('g2', { imageMediaId: '' })],
      ['d1', row('d1', { conversationType: 'direct', imageMediaId: 'm9' })],
      ['g3', row('g3', { imageMediaId: '../x' })],
      ['g4', row('g4', { imageMediaId: 'ok-id_1' })],
    ]);
    expect(held).toEqual({ g4: 'ok-id_1' });
  });

  it('reads a row with no type as a group', () => {
    const r = row('g1', { imageMediaId: 'm1' });
    delete (r as { conversationType?: unknown }).conversationType;
    expect(heldGroupPictures([['g1', r]])).toEqual({ g1: 'm1' });
  });
});

describe('publishGroupPictures', () => {
  it('states the set once, and not again while it is unchanged', async () => {
    await publishGroupPictures({ g1: 'm1' });
    await publishGroupPictures({ g1: 'm1' });
    expect(invoke.mock.calls.filter(([c]) => c === STATE)).toHaveLength(1);
    expect(invoke).toHaveBeenCalledWith(STATE, { pictures: { g1: 'm1' } });
  });

  it('restates a changed set (a picture removed leaves the native copy)', async () => {
    await publishGroupPictures({ g1: 'm1', g2: 'm2' });
    await publishGroupPictures({ g1: 'm1' });
    expect(invoke.mock.calls.filter(([c]) => c === STATE)).toHaveLength(2);
    expect(invoke).toHaveBeenLastCalledWith(STATE, { pictures: { g1: 'm1' } });
  });

  it('states the same set again after the sign-out erase', async () => {
    await publishGroupPictures({ g1: 'm1' });
    forgetStatedGroupPictures();
    await publishGroupPictures({ g1: 'm1' });
    expect(invoke.mock.calls.filter(([c]) => c === STATE)).toHaveLength(2);
  });

  it('never states anything on iOS, where no group image is drawn', async () => {
    platform = 'ios';
    await publishGroupPictures({ g1: 'm1' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('drops a statement queued before the erase', async () => {
    let release!: () => void;
    invoke.mockImplementationOnce(() => new Promise((r) => (release = () => r(1))));
    const first = publishGroupPictures({ g1: 'm1' });
    const second = publishGroupPictures({ g1: 'm1', g2: 'm2' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    forgetStatedGroupPictures();
    release();
    await Promise.all([first, second]);
    expect(invoke.mock.calls.filter(([c]) => c === STATE)).toHaveLength(1);
    // The in-flight call finished after the erase, so it must not mark its set as stated.
    await publishGroupPictures({ g1: 'm1' });
    expect(invoke.mock.calls.filter(([c]) => c === STATE)).toHaveLength(2);
  });

  it('says a failed statement and states again at the next call', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockRejectedValueOnce(new Error('boom'));
    await publishGroupPictures({ g1: 'm1' });
    expect(err).toHaveBeenCalled();
    await publishGroupPictures({ g1: 'm1' });
    expect(invoke.mock.calls.filter(([c]) => c === STATE)).toHaveLength(2);
    err.mockRestore();
  });
});
