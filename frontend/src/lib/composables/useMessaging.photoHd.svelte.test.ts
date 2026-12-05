/**
 * THE HD SWITCH OF THE STAGED PHOTOS (owner, 2026-11-29): the bytes staged must always match the
 * switch's LAST state, whatever order the re-encodes finish in, and nothing outlives the staging.
 * `compressImage` is replaced by hand-settled promises so the interleavings are exact.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SvelteMap } from 'svelte/reactivity';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));

type Call = { name: string; quality: number; resolve: (f: File) => void };
const calls = vi.hoisted(() => ({ pending: [] as Call[], defaultEncodes: true }));

vi.mock('$lib/media', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/media')>();
  class MediaService extends actual.MediaService {
    override async uploadLimits() {
      return null;
    }
  }
  return {
    ...actual,
    MediaService,
    readImageDimensions: async () => ({ width: 4, height: 4 }),
    compressImage: (file: File, _w: number, _h: number, quality: number) =>
      new Promise((resolve) => {
        calls.pending.push({
          name: file.name,
          quality,
          resolve: (out) => resolve({ file: out, width: 10, height: 10, reencoded: true }),
        });
      }),
  };
});
vi.mock('$lib/utils/mediaPlaceholder', () => ({ placeholderForImageFile: async () => null }));

await import('./useMessaging.svelte');
type MessagingContext = import('./useMessaging.svelte').MessagingContext;

const KEY = 'dm-a';
const jpeg = (name: string) =>
  new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])], name, { type: 'image/jpeg' });
const encoded = (tag: string) => new File([new Uint8Array(2)], tag, { type: 'image/webp' });

function makeContext() {
  return {
    conversations: new SvelteMap(),
    userId: 'me',
    selectedContact: KEY,
    getSendError: vi.fn(() => ''),
    setSendError: vi.fn(),
    log: vi.fn(),
  } as unknown as MessagingContext;
}

async function fresh() {
  vi.resetModules();
  const { useMessaging } = await import('./useMessaging.svelte');
  return useMessaging();
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Settles the oldest pending encode (quality tells which preset it was asked for). */
async function settleNext(tag: string) {
  await vi.waitFor(() => expect(calls.pending.length).toBeGreaterThan(0));
  const call = calls.pending.shift()!;
  call.resolve(encoded(`${tag}-q${call.quality}`));
  await tick();
  return call;
}

/** Stages one photo through the real pick path, its default encode settled at once. */
async function stage(messaging: Awaited<ReturnType<typeof fresh>>, ctx: MessagingContext) {
  const picked = messaging.handleFilesSelected([jpeg('a.jpg')], ctx);
  await settleNext('pick');
  await picked;
}

beforeEach(() => {
  calls.pending.length = 0;
});

describe('setPhotoHd', () => {
  it('re-encodes the staged photo from its source and shows the switch', async () => {
    const messaging = await fresh();
    const ctx = makeContext();
    await stage(messaging, ctx);
    expect(messaging.pendingMediaFilesFor(KEY)[0].file.name).toBe('pick-q0.85');

    const done = messaging.setPhotoHd(KEY, true, ctx);
    expect(messaging.photoHdFor(KEY)).toBe(true);
    await settleNext('hd');
    await done;
    expect(messaging.pendingMediaFilesFor(KEY)[0].file.name).toBe('hd-q0.92');
  });

  it('keeps the LAST requested state when two toggles resolve out of order', async () => {
    const messaging = await fresh();
    const ctx = makeContext();
    await stage(messaging, ctx);

    const on = messaging.setPhotoHd(KEY, true, ctx);
    // The first pass is in flight, encoding toward HD, when the member switches back.
    await vi.waitFor(() => expect(calls.pending).toHaveLength(1));
    const off = messaging.setPhotoHd(KEY, false, ctx);
    await tick();
    // The passes are serial: the second one does not start before the first has finished.
    expect(calls.pending).toHaveLength(1);
    await settleNext('hd');
    await on;
    // The HD result landed, then the queued pass read the switch (off) and went back to the default.
    await settleNext('default');
    await off;
    const [staged] = messaging.pendingMediaFilesFor(KEY);
    expect(staged.file.name).toBe('default-q0.85');
    expect(staged.hd).toBe(false);
    expect(messaging.photoHdFor(KEY)).toBe(false);
  });

  it('re-encodes toward HD again after an off then on, ending on HD bytes', async () => {
    const messaging = await fresh();
    const ctx = makeContext();
    await stage(messaging, ctx);

    const off = messaging.setPhotoHd(KEY, true, ctx);
    await settleNext('x');
    await off;
    const back = messaging.setPhotoHd(KEY, false, ctx);
    await settleNext('y');
    await back;
    const again = messaging.setPhotoHd(KEY, true, ctx);
    await settleNext('z');
    await again;
    expect(messaging.pendingMediaFilesFor(KEY)[0].file.name).toBe('z-q0.92');
  });

  it('does not bring a photo back when it was removed while its re-encode was in flight', async () => {
    const messaging = await fresh();
    const ctx = makeContext();
    await stage(messaging, ctx);

    const done = messaging.setPhotoHd(KEY, true, ctx);
    await vi.waitFor(() => expect(calls.pending).toHaveLength(1));
    messaging.removePendingMediaFile(KEY, 0);
    await settleNext('late');
    await done;
    expect(messaging.pendingMediaFilesFor(KEY)).toEqual([]);
    expect(messaging.photoHdFor(KEY)).toBe(false);
  });

  it('keeps no flag when nothing is staged', async () => {
    const messaging = await fresh();
    await messaging.setPhotoHd(KEY, true, makeContext());
    expect(messaging.photoHdFor(KEY)).toBe(false);
    expect(calls.pending).toHaveLength(0);
  });

  it('forgets the flag when the staging empties by a removal', async () => {
    const messaging = await fresh();
    const ctx = makeContext();
    await stage(messaging, ctx);
    const done = messaging.setPhotoHd(KEY, true, ctx);
    await settleNext('hd');
    await done;
    expect(messaging.photoHdFor(KEY)).toBe(true);

    messaging.removePendingMediaFile(KEY, 0);
    expect(messaging.photoHdFor(KEY)).toBe(false);
  });

  it('re-encodes a pick that finished after the switch moved', async () => {
    const messaging = await fresh();
    const ctx = makeContext();
    await stage(messaging, ctx);
    // A second photo is still preparing (default preset asked) when the switch goes to HD.
    const second = messaging.handleFilesSelected([jpeg('b.jpg')], ctx);
    await vi.waitFor(() => expect(calls.pending).toHaveLength(1));
    const toggled = messaging.setPhotoHd(KEY, true, ctx);
    await tick();
    // Pass one (for photo a) runs first; settle every encode until all settle.
    for (let i = 0; i < 4; i += 1) {
      if (calls.pending.length) await settleNext(`n${i}`);
      else await tick();
    }
    await Promise.all([second, toggled]);
    const staged = messaging.pendingMediaFilesFor(KEY);
    expect(staged).toHaveLength(2);
    expect(staged.every((e) => e.hd === true && e.file.name.endsWith('q0.92'))).toBe(true);
  });
});
