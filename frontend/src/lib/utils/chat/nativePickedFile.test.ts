import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NATIVE_MAX_RANGE_BYTES,
  classifyNativeError,
  inspectPickedFile,
  nativePickedSource,
  releasePickedFile,
} from './nativePickedFile';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

describe('classifyNativeError - classified at the throw, never by message', () => {
  it('reads the kind Rust serialized', () => {
    expect(classifyNativeError({ kind: 'range-too-large', max: 8 }).kind).toBe('range-too-large');
    expect(classifyNativeError({ kind: 'not-found' }).kind).toBe('not-found');
    expect(classifyNativeError({ kind: 'unreadable', reason: 'PermissionDenied' }).kind).toBe(
      'unreadable'
    );
    expect(classifyNativeError({ kind: 'outside-picker-dirs' }).kind).toBe('outside-picker-dirs');
  });

  it('anything else is the bridge failing, whatever its words say', () => {
    expect(classifyNativeError('unreadable: x').kind).toBe('bridge');
    expect(classifyNativeError({ kind: 'surprise' }).kind).toBe('bridge');
    expect(classifyNativeError(null).kind).toBe('bridge');
  });
});

describe('nativePickedSource', () => {
  beforeEach(() => invoke.mockReset());

  it('splits a large range into slices of at most the native maximum', async () => {
    const asked: number[] = [];
    invoke.mockImplementation(async (cmd: string, args: { len: number }) => {
      if (cmd !== 'read_picked_file_range') return undefined;
      asked.push(args.len);
      return new ArrayBuffer(args.len);
    });
    const size = 1_800_000_000;
    const source = nativePickedSource('/c/a.mov', 'a.mov', 'video/quicktime', size);
    // 20 MB asked in one go: three slices, none over the maximum.
    const bytes = await source.slice(100, 100 + 20 * 1024 * 1024).arrayBuffer();
    expect(bytes.byteLength).toBe(20 * 1024 * 1024);
    expect(asked).toEqual([NATIVE_MAX_RANGE_BYTES, NATIVE_MAX_RANGE_BYTES, 4 * 1024 * 1024]);
  });

  it('clamps to the size like Blob.slice and never asks past the end', async () => {
    invoke.mockImplementation(async (cmd: string, args: { len: number }) =>
      cmd === 'read_picked_file_range' ? new ArrayBuffer(args.len) : undefined
    );
    const source = nativePickedSource('/c/a', 'a', '', 10);
    expect((await source.slice(4, 1000).arrayBuffer()).byteLength).toBe(6);
    expect((await source.slice(50, 60).arrayBuffer()).byteLength).toBe(0);
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'read_picked_file_range')).toHaveLength(1);
  });

  it('a short slice is a typed unreadable, never silently padded', async () => {
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'read_picked_file_range' ? new ArrayBuffer(1) : undefined
    );
    const source = nativePickedSource('/c/a', 'a', '', 10);
    await expect(source.slice(0, 10).arrayBuffer()).rejects.toMatchObject({ kind: 'unreadable' });
  });

  it('a Rust refusal surfaces typed', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'read_picked_file_range') throw { kind: 'range-out-of-bounds', size: 10 };
      return undefined;
    });
    const source = nativePickedSource('/c/a', 'a', '', 10);
    await expect(source.slice(0, 10).arrayBuffer()).rejects.toMatchObject({
      kind: 'range-out-of-bounds',
    });
  });

  it('inspect types its refusal; release never throws', async () => {
    // Only the picked-file commands refuse: the logger reaches `invoke` too, and its rejection
    // would surface as an unhandled one nothing under test owns.
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'inspect_picked_file' || cmd === 'release_picked_file') {
        throw { kind: 'unreadable', reason: 'PermissionDenied' };
      }
      return undefined;
    });
    await expect(inspectPickedFile('/c/a')).rejects.toMatchObject({ kind: 'unreadable' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(releasePickedFile('/c/a')).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('releasing a copy that is already gone is the end wanted, not a warning', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'release_picked_file') throw { kind: 'not-found' };
      return undefined;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(releasePickedFile('/c/a')).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
