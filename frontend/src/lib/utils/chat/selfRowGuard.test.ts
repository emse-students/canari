// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { Conversation } from '$lib/types';
import { confirmSelfRow, confirmSelfRows } from './selfRowGuard';

const row = (id: string, conversationType: string) =>
  ({ id, name: '', contactName: '', conversationType, messages: [] }) as unknown as Conversation;
const mls = (leaves: string[] | Error, held = ['g-1']) => ({
  getGroupMemberIdentities: vi.fn(async () => {
    if (leaves instanceof Error) throw leaves;
    return leaves;
  }),
  getLocalGroups: () => held,
});

describe('a row typed Mes notes is kept only when its MLS tree says so', () => {
  it('keeps a row whose tree is the account alone', async () => {
    const map = new Map([['g-1', row('g-1', 'self')]]);
    expect(await confirmSelfRow(map, 'g-1', mls(['me:a']), 'me')).toBe(true);
    expect(map.get('g-1')?.conversationType).toBe('self');
  });

  it('draws a forged row (a foreign tree) as an ordinary group and refuses it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const map = new Map([['g-1', row('g-1', 'self')]]);
    expect(await confirmSelfRow(map, 'g-1', mls(['me:a', 'other:b']), 'me')).toBe(false);
    expect(map.get('g-1')?.conversationType).toBe('group');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('does not confirm a tree it cannot read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const map = new Map([['g-1', row('g-1', 'self')]]);
    const persist = vi.fn(async () => {});
    expect(await confirmSelfRow(map, 'g-1', mls(new Error('x')), 'me', { persist })).toBe(false);
    // UNREADABLE IS TRANSIENT: refused for now, never re-typed and never saved on that.
    expect(map.get('g-1')?.conversationType).toBe('self');
    expect(persist).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('leaves a group not held here yet as it is (nothing can be sent into it)', async () => {
    const map = new Map([['g-1', row('g-1', 'self')]]);
    expect(await confirmSelfRow(map, 'g-1', mls(['other:x'], []), 'me')).toBe(true);
    expect(map.get('g-1')?.conversationType).toBe('self');
  });

  it('refuses a write into a group not held yet (strict) without demoting it', async () => {
    const map = new Map([['g-1', row('g-1', 'self')]]);
    expect(await confirmSelfRow(map, 'g-1', mls(['other:x'], []), 'me', { strict: true })).toBe(
      false
    );
    expect(map.get('g-1')?.conversationType).toBe('self');
  });

  it('saves the demotion of a FOREIGN tree and warns it (the tree check and the demotion)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const map = new Map([['g-1', row('g-1', 'self')]]);
    const persist = vi.fn(async () => {});
    await confirmSelfRow(map, 'g-1', mls(['other:b']), 'me', { persist });
    expect(persist).toHaveBeenCalledExactlyOnceWith('g-1');
    expect(warn).toHaveBeenCalledTimes(2); // the tree check, then the demotion
    // The demoted row is no longer self: a second pass reads nothing and saves nothing.
    await confirmSelfRow(map, 'g-1', mls(['other:b']), 'me', { persist });
    expect(persist).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('never touches a row that is not typed self', async () => {
    const map = new Map([['g-1', row('g-1', 'group')]]);
    const m = mls(['me:a', 'other:b']);
    expect(await confirmSelfRow(map, 'g-1', m, 'me')).toBe(true);
    expect(m.getGroupMemberIdentities).not.toHaveBeenCalled();
  });

  it('sweeps every self row of the map (restore)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const map = new Map([
      ['g-1', row('g-1', 'self')],
      ['g-2', row('g-2', 'direct')],
    ]);
    await confirmSelfRows(map, mls(['other:b']), 'me');
    expect(map.get('g-1')?.conversationType).toBe('group');
    expect(map.get('g-2')?.conversationType).toBe('direct');
    warn.mockRestore();
  });
});
