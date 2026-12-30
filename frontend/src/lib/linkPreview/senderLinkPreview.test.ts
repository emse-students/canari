import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { isPreviewable, resolveSenderLinkPreview } from './senderLinkPreview';

const log = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('resolveSenderLinkPreview', () => {
  it('makes nothing for a text with no link, and asks nobody', async () => {
    expect(await resolveSenderLinkPreview('hello there', log)).toBeUndefined();
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('makes nothing for a GIF', async () => {
    expect(
      await resolveSenderLinkPreview('https://media.tenor.com/x/cat.gif', log)
    ).toBeUndefined();
    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(isPreviewable('https://media.tenor.com/x/cat.gif')).toBe(false);
  });

  it('asks the relay once for the first link and seals the answer', async () => {
    apiFetchMock.mockResolvedValue(json({ title: 'T', description: 'D', siteName: 'S' }));
    const preview = await resolveSenderLinkPreview(
      'see https://example.com/a and https://b.example',
      log
    );
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(String(apiFetchMock.mock.calls[0][0])).toContain(
      encodeURIComponent('https://example.com/a')
    );
    expect(preview).toEqual({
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

    const preview = await resolveSenderLinkPreview('https://example.com/a', log);

    expect(encryptAndUpload).toHaveBeenCalledWith(
      cover,
      'token',
      { width: 640, height: 335 },
      'ephemeral'
    );
    expect(preview?.image).toBe(ref);
  });

  it('goes without the cover when sealing it fails, and says so', async () => {
    apiFetchMock.mockResolvedValue(json({ title: 'T', image: 'https://example.com/cover.jpg' }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 502 }))
    );
    const preview = await resolveSenderLinkPreview('https://example.com/a', log);
    expect(preview).toEqual({ url: 'https://example.com/a', title: 'T' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('cover refused'));
  });

  it('answers the bare marker when the relay cannot read the page', async () => {
    apiFetchMock.mockResolvedValue(json({}, 400));
    expect(await resolveSenderLinkPreview('https://example.com/a', log)).toEqual({
      url: 'https://example.com/a',
    });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('none made'));
  });

  it('never throws: a network failure is the bare marker', async () => {
    apiFetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await resolveSenderLinkPreview('https://example.com/a', log)).toEqual({
      url: 'https://example.com/a',
    });
  });
});
