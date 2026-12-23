// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installMlsEpochDevTools, mlsEpochsOf, mlsLeavesOf } from './epochDevTools';

const svcWith = (epochs: Record<string, number>) => ({
  getLocalGroups: vi.fn(() => Object.keys(epochs)),
  getEpoch: vi.fn((g: string) => epochs[g] ?? 0),
});

describe('epochDevTools - the client half of the epoch-fork comparison', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__canariMlsEpochs;
    delete (window as unknown as Record<string, unknown>).__canariMlsLeaves;
  });

  it('reports every locally held group at its own epoch', () => {
    expect(mlsEpochsOf(svcWith({ a: 3, b: 139 }))).toEqual({ a: 3, b: 139 });
  });

  it('reports nothing for a device holding no group, rather than inventing one', () => {
    expect(mlsEpochsOf(svcWith({}))).toEqual({});
  });

  it('reads LIVE on each call, so a later commit is visible without re-installing', () => {
    const epochs: Record<string, number> = { a: 1 };
    installMlsEpochDevTools(svcWith(epochs));
    const hook = (window as unknown as { __canariMlsEpochs: () => Record<string, number> })
      .__canariMlsEpochs;
    expect(hook()).toEqual({ a: 1 });
    epochs.a = 2;
    expect(hook()).toEqual({ a: 2 });
  });

  it('the latest service wins, so a re-login does not leave the hook on a dead client', () => {
    installMlsEpochDevTools(svcWith({ old: 1 }));
    installMlsEpochDevTools(svcWith({ fresh: 7 }));
    const hook = (window as unknown as { __canariMlsEpochs: () => Record<string, number> })
      .__canariMlsEpochs;
    expect(hook()).toEqual({ fresh: 7 });
  });

  it('dumps the leaves of a group sorted, from the live tree', async () => {
    const tree = ['b:2', 'a:1'];
    const svc = { getGroupMemberIdentities: vi.fn(async () => tree) };
    expect(await mlsLeavesOf(svc, 'group-0001')).toEqual(['a:1', 'b:2']);
    expect(svc.getGroupMemberIdentities).toHaveBeenCalledWith('group-0001');
  });

  it('an unreadable tree answers an empty list and says so, never "nobody holds a leaf" silently', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const svc = {
      getGroupMemberIdentities: vi.fn(async () => {
        throw new Error('no such group');
      }),
    };
    expect(await mlsLeavesOf(svc, 'group-0002')).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('installs window.__canariMlsLeaves only on a service that can read a tree', async () => {
    installMlsEpochDevTools(svcWith({ a: 1 }));
    expect((window as unknown as Record<string, unknown>).__canariMlsLeaves).toBeUndefined();
    installMlsEpochDevTools({
      ...svcWith({ a: 1 }),
      getGroupMemberIdentities: vi.fn(async () => ['u:d']),
    });
    const hook = (window as unknown as { __canariMlsLeaves: (g: string) => Promise<string[]> })
      .__canariMlsLeaves;
    expect(await hook('g')).toEqual(['u:d']);
  });
});
