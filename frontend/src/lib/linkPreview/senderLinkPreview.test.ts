import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetchMock = vi.fn();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (...a: unknown[]) => apiFetchMock(...a) }));
vi.mock('$lib/utils/apiUrl', () => ({ deliveryUrl: () => 'https://canari.example' }));
vi.mock('$lib/utils/previewTicket.svelte', () => ({ ensurePreviewTicket: async () => {} }));
vi.mock('$lib/utils/previewImageProxy', () => ({
  proxiedPreviewImageUrl: (u: string) =>
    `https://canari.example/relay?url=${encodeURIComponent(u)}`,
}));
vi.mock('$lib/stores/auth', () => ({ getToken: async () => 'token' }));

const encryptAndUpload = vi.fn();
const compressImage = vi.fn();
vi.mock('$lib/media', () => ({
  MediaService: class {
    encryptAndUpload = encryptAndUpload;
  },
  compressImage: (...a: unknown[]) => compressImage(...a),
}));

import {
  COMPOSE_DEBOUNCE_MS,
  isPreviewable,
  notifyComposeText,
  resetComposePreviews,
  sealedPreviewForSend,
} from './senderLinkPreview';

const log = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
};

/** Types `text`, lets it rest and lets the fetch finish. */
async function compose(text: string) {
  notifyComposeText(text, log);
  vi.advanceTimersByTime(COMPOSE_DEBOUNCE_MS);
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  resetComposePreviews();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  resetComposePreviews();
  vi.useRealTimers();
});

describe('resetComposePreviews (sign-out)', () => {
  it('aborts a pending fetch and forgets a ready preview', async () => {
    apiFetchMock.mockResolvedValueOnce(json({ title: 'T' }));
    await compose('https://example.com/a');
    apiFetchMock.mockReturnValue(new Promise(() => {}));
    notifyComposeText('https://example.com/b', log);
    vi.advanceTimersByTime(COMPOSE_DEBOUNCE_MS);
    const signal = apiFetchMock.mock.calls[1][1].signal as AbortSignal;

    resetComposePreviews();

    expect(signal.aborted).toBe(true);
    expect(sealedPreviewForSend('https://example.com/a', log)).toEqual({
      url: 'https://example.com/a',
    });
  });
});

describe('sealedPreviewForSend', () => {
  it('has nothing for a text with no link, and asks nobody', async () => {
    await compose('hello there');
    expect(sealedPreviewForSend('hello there', log)).toBeUndefined();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('has nothing for a GIF', async () => {
    await compose('https://media.tenor.com/x/cat.gif');
    expect(sealedPreviewForSend('https://media.tenor.com/x/cat.gif', log)).toBeUndefined();
    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(isPreviewable('https://media.tenor.com/x/cat.gif')).toBe(false);
  });

  it('is the bare marker when no fetch was ever started', () => {
    expect(sealedPreviewForSend('see https://example.com/a', log)).toEqual({
      url: 'https://example.com/a',
    });
  });

  it('seals the answer of the first link, asked once', async () => {
    apiFetchMock.mockResolvedValue(json({ title: 'T', description: 'D', siteName: 'S' }));
    await compose('see https://example.com/a and https://b.example');
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(sealedPreviewForSend('see https://example.com/a and https://b.example', log)).toEqual({
      url: 'https://example.com/a',
      title: 'T',
      description: 'D',
      siteName: 'S',
    });
  });

  it('seals the cover as an encrypted attachment and keeps its key in the preview', async () => {
    apiFetchMock.mockResolvedValue(json({ title: 'T', image: 'https://example.com/cover.jpg' }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Blob(['x'], { type: 'image/jpeg' }), { status: 200 }))
    );
    const cover = new File(['y'], 'preview', { type: 'image/webp' });
    compressImage.mockResolvedValue({ file: cover, width: 640, height: 335 });
    const ref = {
      type: 'image',
      mediaId: 'm1',
      key: 'aa',
      iv: 'bb',
      mimeType: 'image/webp',
      size: 1,
    };
    encryptAndUpload.mockResolvedValue(ref);

    await compose('https://example.com/a');

    expect(encryptAndUpload).toHaveBeenCalledWith(
      cover,
      'token',
      { width: 640, height: 335 },
      'ephemeral'
    );
    expect(sealedPreviewForSend('https://example.com/a', log)?.image).toBe(ref);
  });

  it('goes without the cover when sealing it fails, and says so', async () => {
    apiFetchMock.mockResolvedValue(json({ title: 'T', image: 'https://example.com/cover.jpg' }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 502 }))
    );
    await compose('https://example.com/a');
    expect(sealedPreviewForSend('https://example.com/a', log)).toEqual({
      url: 'https://example.com/a',
      title: 'T',
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('cover refused'));
  });

  it('is the bare marker when the relay cannot read the page, and when the network fails', async () => {
    apiFetchMock.mockResolvedValueOnce(json({}, 400));
    await compose('https://example.com/a');
    expect(sealedPreviewForSend('https://example.com/a', log)).toEqual({
      url: 'https://example.com/a',
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('none made'));

    apiFetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await compose('https://example.com/b');
    expect(sealedPreviewForSend('https://example.com/b', log)).toEqual({
      url: 'https://example.com/b',
    });
  });

  it('never uses a preview made for another link', async () => {
    apiFetchMock.mockResolvedValue(json({ title: 'A' }));
    await compose('https://example.com/a');
    expect(sealedPreviewForSend('https://example.com/other', log)).toEqual({
      url: 'https://example.com/other',
    });
  });
});
