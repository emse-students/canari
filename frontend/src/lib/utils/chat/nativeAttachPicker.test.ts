import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fileFromNativePick,
  mimeForPickedName,
  pickNatively,
  pickedFileName,
} from './nativeAttachPicker';
import { NATIVE_MAX_RANGE_BYTES } from './nativePickedFile';
import { nativePick } from './nativePickState.svelte';
import { preparedAtPick } from '$lib/video/preparedAtPick';

const dialogOpen = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: dialogOpen }));
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const uploadLimits = vi.hoisted(() => vi.fn());
vi.mock('$lib/media', async (original) => ({
  ...(await original<typeof import('$lib/media')>()),
  MediaService: class {
    uploadLimits = uploadLimits;
  },
}));
const prepareVideo = vi.hoisted(() => vi.fn());
vi.mock('$lib/video/prepareVideoForUpload', async (original) => ({
  ...(await original<typeof import('$lib/video/prepareVideoForUpload')>()),
  prepareVideoForUpload: prepareVideo,
}));
vi.mock('$lib/reels/reelFirstFrame', () => ({ preparedMediaPlaceholder: async () => undefined }));

const MB = 1024 * 1024;

/**
 * Rust's side of a pick, faked: `inspect_picked_file` says the size a test declares (a 1.8 GB video
 * is a NUMBER here, never allocated), `read_picked_file_range` answers a buffer of the asked length
 * and records every slice, so a test can assert the most the page ever asked for.
 */
function fakeNative(sizes: Record<string, number>, unreadable: string[] = []) {
  const slices: Array<{ offset: number; len: number }> = [];
  invoke.mockImplementation(
    async (cmd: string, args?: { path: string; offset?: number; len?: number }) => {
      const path = args?.path ?? '';
      if (cmd === 'inspect_picked_file') {
        if (unreadable.includes(path)) throw { kind: 'not-found' };
        return { size: sizes[path] ?? 2, durationMs: 216_000 };
      }
      if (cmd === 'read_picked_file_range') {
        slices.push({ offset: args!.offset!, len: args!.len! });
        const left = Math.max(0, (sizes[path] ?? 2) - args!.offset!);
        return new ArrayBuffer(Math.min(args!.len!, left));
      }
      return undefined;
    }
  );
  return slices;
}

beforeEach(() => {
  invoke.mockReset();
  dialogOpen.mockReset();
  prepareVideo.mockReset();
  uploadLimits.mockReset();
  uploadLimits.mockResolvedValue({ maxPlaintextBytes: 50 * MB });
});

describe('pickNatively - what is read', () => {
  it('a caller keeping ONE file gets a one-file picker, so nothing it would drop is ever read', async () => {
    dialogOpen.mockResolvedValue('file:///Library/Caches/clip.mov');
    fakeNative({});

    const files = await pickNatively('library', { single: true });

    expect(dialogOpen).toHaveBeenCalledWith({ multiple: false, pickerMode: 'media' });
    expect(files.map((f) => f.name)).toEqual(['clip.mov']);
    expect(files[0].size).toBe(2);
  });

  it('the composers still pick several', async () => {
    dialogOpen.mockResolvedValue(null);
    await pickNatively('library');
    expect(dialogOpen).toHaveBeenLastCalledWith({ multiple: true, pickerMode: 'media' });
  });

  it('a file at the ceiling is assembled in slices of at most the native maximum, then released', async () => {
    const path = 'file:///Library/Caches/canari-pick-a/a.mp4';
    dialogOpen.mockResolvedValue(path);
    const slices = fakeNative({ [path]: 50 * MB });
    const files = await pickNatively('library', { single: true });
    expect(files[0].size).toBe(50 * MB);
    expect(Math.max(...slices.map((s) => s.len))).toBeLessThanOrEqual(NATIVE_MAX_RANGE_BYTES);
    expect(slices.length).toBeGreaterThan(1);
    expect(invoke).toHaveBeenLastCalledWith('release_picked_file', { path });
    expect(prepareVideo).not.toHaveBeenCalled();
  });
});

/**
 * THE DEFECT OF 2026-12-14: a 1.8 GB video was returned to the WebView whole and the page died. Here
 * the declared size is 1.8 GB and the fake never allocates it: whatever the page asks for is a slice
 * of at most the native maximum, and the encoder is handed a RANGED source, never a `File`.
 */
describe('pickNatively - a video over the ceiling never crosses whole', () => {
  const path = 'file:///Library/Caches/canari-pick-a/long.mov';
  const SIZE = 1_800_000_000;

  function encoded(reduced = false, width = 3840, height = 2160) {
    const file = new File([new Uint8Array(3)], 'long.mp4', { type: 'video/mp4' });
    prepareVideo.mockImplementation(async (source: { size: number; slice: Function }) => {
      // The encoder reads like a demuxer: the head, then a slice in the middle.
      await source.slice(0, 1000).arrayBuffer();
      await source.slice(900_000_000, 900_000_000 + 20 * MB).arrayBuffer();
      return {
        file,
        width,
        height,
        reduced,
        durationSeconds: 216,
        sourceBytes: source.size,
        outputBytes: 3,
        loudness: null,
      };
    });
    return file;
  }

  it('encodes from ranges, asks for no slice over the maximum, and hands back the small result', async () => {
    dialogOpen.mockResolvedValue(path);
    const slices = fakeNative({ [path]: SIZE });
    const file = encoded();

    const files = await pickNatively('library', { single: true });

    expect(files).toEqual([file]);
    const source = prepareVideo.mock.calls[0][0];
    expect(source).not.toBeInstanceOf(Blob);
    expect(source.size).toBe(SIZE);
    expect(slices.length).toBeGreaterThan(0);
    expect(Math.max(...slices.map((s) => s.len))).toBeLessThanOrEqual(NATIVE_MAX_RANGE_BYTES);
    expect(invoke).toHaveBeenLastCalledWith('release_picked_file', { path });
  });

  it('a reduced plan warns ONCE for the whole batch, with the lowest short side', async () => {
    const other = 'file:///Library/Caches/canari-pick-a/other.mov';
    dialogOpen.mockResolvedValue([path, other]);
    fakeNative({ [path]: SIZE, [other]: SIZE });
    const lower = (await import('$lib/paraglide/messages')).m.video_pick_lower_quality;
    encoded(true, 1280, 720);
    await pickNatively('library');
    const { toastStore, dismissToast } = await import('$lib/stores/toast.svelte');
    expect(toastStore.toasts.filter((t) => t.message === lower({ resolution: 720 }))).toHaveLength(
      1
    );
    for (const t of toastStore.toasts) dismissToast(t.id);
  });

  it('an unreduced plan stays silent', async () => {
    dialogOpen.mockResolvedValue(path);
    fakeNative({ [path]: SIZE });
    encoded(false);
    await pickNatively('library', { single: true });
    const { toastStore } = await import('$lib/stores/toast.svelte');
    const lower = (await import('$lib/paraglide/messages')).m.video_pick_lower_quality;
    expect(toastStore.toasts.some((t) => t.message === lower({ resolution: 2160 }))).toBe(false);
    expect(toastStore.toasts).toHaveLength(0);
  });

  it('remembers the encode so the composer that stages it never encodes it twice', async () => {
    dialogOpen.mockResolvedValue(path);
    fakeNative({ [path]: SIZE });
    const file = encoded();
    await pickNatively('library', { single: true });
    expect(preparedAtPick(file, 50 * MB)?.dims).toEqual({ width: 3840, height: 2160 });
    expect(preparedAtPick(file, 50 * MB)?.durationMs).toBe(216_000);
  });

  it('a caller precheck refuses a too-long video BEFORE any encode, says why, and still releases the copy', async () => {
    const { toastStore, dismissToast } = await import('$lib/stores/toast.svelte');
    dialogOpen.mockResolvedValue(path);
    const slices = fakeNative({ [path]: SIZE });
    encoded();
    const precheck = vi.fn((probe: { durationMs: number | null }) =>
      (probe.durationMs ?? 0) > 60_000 ? 'too long for a reel' : null
    );
    const before = toastStore.toasts.length;

    const files = await pickNatively('library', { single: true, precheck });

    expect(files).toEqual([]);
    expect(precheck).toHaveBeenCalledWith({
      size: SIZE,
      durationMs: 216_000,
      type: 'video/quicktime',
    });
    expect(prepareVideo).not.toHaveBeenCalled();
    expect(slices).toEqual([]);
    expect(toastStore.toasts.map((t) => t.message)).toContain('too long for a reel');
    expect(toastStore.toasts.length).toBe(before + 1);
    expect(invoke).toHaveBeenLastCalledWith('release_picked_file', { path });
    for (const t of toastStore.toasts) dismissToast(t.id);
  });

  it('a 190 MB video under a 200 MB ceiling is STREAMED, never assembled whole', async () => {
    uploadLimits.mockResolvedValue({ maxPlaintextBytes: 200 * MB });
    const mid = 'file:///Library/Caches/canari-pick-a/mid.mov';
    dialogOpen.mockResolvedValue(mid);
    fakeNative({ [mid]: 190 * MB });
    const file = encoded();
    expect(await pickNatively('library', { single: true })).toEqual([file]);
    expect(prepareVideo).toHaveBeenCalledTimes(1);
    expect(prepareVideo.mock.calls[0][0]).not.toBeInstanceOf(Blob);
  });

  it('a 190 MB document under a 200 MB ceiling is refused unread, as is one over the bound', async () => {
    const { toastStore, dismissToast } = await import('$lib/stores/toast.svelte');
    uploadLimits.mockResolvedValue({ maxPlaintextBytes: 200 * MB });
    const pdf = 'file:///Library/Caches/canari-pick-a/mid.pdf';
    dialogOpen.mockResolvedValue(pdf);
    const slices = fakeNative({ [pdf]: 190 * MB });
    expect(await pickNatively('files')).toEqual([]);
    expect(slices).toEqual([]);
    expect(prepareVideo).not.toHaveBeenCalled();
    for (const x of toastStore.toasts) dismissToast(x.id);
  });

  it('a lower server ceiling still wins over the bound', async () => {
    uploadLimits.mockResolvedValue({ maxPlaintextBytes: 10 * MB });
    const pdf = 'file:///Library/Caches/canari-pick-a/low.pdf';
    dialogOpen.mockResolvedValue(pdf);
    const slices = fakeNative({ [pdf]: 20 * MB });
    expect(await pickNatively('files')).toEqual([]);
    expect(slices).toEqual([]);
  });

  it('refuses a non-video over the ceiling without reading a byte of it', async () => {
    const { toastStore, dismissToast } = await import('$lib/stores/toast.svelte');
    const pdf = 'file:///Library/Caches/canari-pick-a/big.pdf';
    dialogOpen.mockResolvedValue(pdf);
    const slices = fakeNative({ [pdf]: SIZE });
    const files = await pickNatively('files');
    expect(files).toEqual([]);
    expect(slices).toEqual([]);
    expect(invoke).toHaveBeenLastCalledWith('release_picked_file', { path: pdf });
    for (const t of toastStore.toasts) dismissToast(t.id);
  });

  it('a cancel drops the WHOLE batch: the later picks are not encoded, and every copy is released', async () => {
    const { VideoPrepareError } = await import('$lib/video/prepareVideoForUpload');
    const second = 'file:///Library/Caches/canari-pick-b/second.mov';
    dialogOpen.mockResolvedValue([path, second]);
    fakeNative({ [path]: SIZE, [second]: SIZE });
    prepareVideo.mockRejectedValue(new VideoPrepareError('aborted', 'cancelled'));
    expect(await pickNatively('library')).toEqual([]);
    expect(prepareVideo).toHaveBeenCalledTimes(1);
    const released = invoke.mock.calls
      .filter(([cmd]) => cmd === 'release_picked_file')
      .map(([, args]) => (args as { path: string }).path);
    expect(released.sort()).toEqual([path, second].sort());
  });

  it('a cancelled encode says nothing and still releases the copy', async () => {
    const { VideoPrepareError } = await import('$lib/video/prepareVideoForUpload');
    const { toastStore } = await import('$lib/stores/toast.svelte');
    dialogOpen.mockResolvedValue(path);
    fakeNative({ [path]: SIZE });
    prepareVideo.mockRejectedValue(new VideoPrepareError('aborted', 'cancelled'));
    const before = toastStore.toasts.length;
    expect(await pickNatively('library', { single: true })).toEqual([]);
    expect(toastStore.toasts.length).toBe(before);
    expect(invoke).toHaveBeenLastCalledWith('release_picked_file', { path });
    expect(nativePick.phase).toBe('idle');
  });
});

describe('fileFromNativePick', () => {
  it('trusts a manifest name and type over the path when it is given them', async () => {
    fakeNative({});
    const flow = nativePick.begin();
    const file = await fileFromNativePick('/c/0_a.bin', null, {
      flow,
      known: { name: 'a.png', type: 'image/png' },
    });
    flow.end();
    expect(file.name).toBe('a.png');
    expect(file.type).toBe('image/png');
  });
});

describe('nativeAttachPicker - naming what a native picker copied', () => {
  it('takes the last segment of a file URL, decoded', () => {
    expect(pickedFileName('file:///private/var/mobile/Library/Caches/IMG%200001.HEIC')).toBe(
      'IMG 0001.HEIC'
    );
  });

  it('types a file from its extension, case-insensitively, and leaves an unknown one empty', () => {
    expect(mimeForPickedName('IMG_0001.HEIC')).toBe('image/heic');
    expect(mimeForPickedName('clip.MOV')).toBe('video/quicktime');
    expect(mimeForPickedName('notes.pdf')).toBe('application/pdf');
    expect(mimeForPickedName('archive.rar')).toBe('');
    expect(mimeForPickedName('README')).toBe('');
  });
});

/**
 * SOURCE PIN, because no gate sees it: a command missing from `generate_handler!` compiles, and the
 * iOS library would then reject on the phone with "command inspect_picked_file not found" - only on
 * hardware, only after a pick.
 */
describe('the picked-file commands are reachable from the page', () => {
  it('are registered with the invoke handler', async () => {
    const { readFileSync } = await import('node:fs');
    const lib = readFileSync('src-tauri/src/lib.rs', 'utf8');
    const handler = lib.slice(lib.indexOf('generate_handler!['));
    const registered = handler.slice(0, handler.indexOf(']'));
    for (const command of [
      'inspect_picked_file',
      'read_picked_file_range',
      'release_picked_file',
    ]) {
      expect(registered).toMatch(new RegExp(`\\b${command},`));
      expect(lib).toMatch(new RegExp(`use crate::commands::picked_files::[^;]*\\b${command}\\b`));
    }
    expect(lib).not.toMatch(/take_picked_file/);
  });

  it('the page and Rust agree on the largest slice', async () => {
    const { readFileSync } = await import('node:fs');
    const rust = readFileSync('src-tauri/src/commands/picked_files.rs', 'utf8');
    const match = rust.match(/MAX_RANGE_BYTES: u64 = (\d+) \* 1024 \* 1024/);
    expect(Number(match?.[1]) * 1024 * 1024).toBe(NATIVE_MAX_RANGE_BYTES);
  });
});

describe('pickNatively - a pick that cannot be read is said', () => {
  it('keeps the readable files and warns once with the count of the others', async () => {
    const { toastStore, dismissToast } = await import('$lib/stores/toast.svelte');
    const { m } = await import('$lib/paraglide/messages');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = 'file:///Library/Caches/canari-pick-a/a.heic';
    const b = 'file:///Library/Caches/canari-pick-b/b.heic';
    const c = 'file:///Library/Caches/canari-pick-c/c.heic';
    dialogOpen.mockResolvedValue([a, b, c]);
    fakeNative({}, [b, c]);

    const files = await pickNatively('library');

    expect(files.map((f) => f.name)).toEqual(['a.heic']);
    const warnings = toastStore.toasts.filter((t) => t.type === 'error');
    expect(warnings.map((t) => t.message)).toEqual([
      m.composer_native_pick_unread({ count: 2, total: 3 }),
    ]);
    // Every copy is released, the unreadable ones included.
    for (const path of [a, b, c]) {
      expect(invoke).toHaveBeenCalledWith('release_picked_file', { path });
    }
    for (const t of toastStore.toasts) dismissToast(t.id);
    quiet.mockRestore();
  });

  it('says nothing when every file was read', async () => {
    const { toastStore } = await import('$lib/stores/toast.svelte');
    dialogOpen.mockResolvedValue(['file:///Library/Caches/canari-pick-a/a.heic']);
    fakeNative({});
    const before = toastStore.toasts.length;
    await pickNatively('library');
    expect(toastStore.toasts.length).toBe(before);
  });
});
