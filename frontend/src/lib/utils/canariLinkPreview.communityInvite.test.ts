/**
 * A community invitation card's thumbnail must be an ABSOLUTE media URL: a relative
 * `/api/media/public/<id>` resolves against `tauri://localhost` in the native apps and reaches no API
 * (broken image icon, owner, iPhone, 2026-12-09). A card with no image carries the placeholder.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setLocale } from '$lib/paraglide/runtime';

const invite = vi.hoisted(() => ({ getInvitePreview: vi.fn() }));
vi.mock('$lib/services/ChannelService', () => ({ channelService: invite }));
// The native shell: Tauri runtime, where the page origin is useless and the media origin is baked
// at build time (Vite inlines `VITE_MEDIA_URL`, so the test sees the dev fallback, still absolute).
vi.mock('$lib/utils/tauriRuntime', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  isTauriRuntime: () => true,
}));

const { fetchCanariLinkPreview } = await import('./canariLinkPreview');
const { mediaUrl } = await import('$lib/utils/apiUrl');

describe('community invitation preview image', () => {
  beforeEach(() => {
    setLocale('fr', { reload: false });
    invite.getInvitePreview.mockReset();
  });

  it('builds an absolute URL through the media origin, never a relative path', async () => {
    invite.getInvitePreview.mockResolvedValue({
      valid: true,
      workspaceName: 'Mineurchestre',
      imageMediaId: 'img 1',
    });
    const preview = await fetchCanariLinkPreview('https://canari.emse.fr/c/join/tok1');
    expect(preview?.imageUrl).toBe(`${mediaUrl()}/api/media/public/img%201`);
    expect(preview?.imageUrl).toMatch(/^https?:\/\//);
  });

  it('has no image and a placeholder naming the community when the invite has none', async () => {
    invite.getInvitePreview.mockResolvedValue({
      valid: true,
      workspaceName: 'Mineurchestre',
      imageMediaId: null,
    });
    const preview = await fetchCanariLinkPreview('https://canari.emse.fr/c/join/tok2');
    expect(preview?.imageUrl).toBeNull();
    expect(preview?.placeholder).toEqual({ seed: 'tok2', name: 'Mineurchestre' });
  });

  it('falls back to the generic community label when the invite names none', async () => {
    invite.getInvitePreview.mockResolvedValue({
      valid: true,
      workspaceName: ' ',
      imageMediaId: null,
    });
    const preview = await fetchCanariLinkPreview('https://canari.emse.fr/c/join/tok3');
    expect(preview?.title).toBe('Communauté');
    expect(preview?.placeholder?.name).toBe('Communauté');
  });

  it("names the card from the link's fragment when the server names none (sealed names E2b)", async () => {
    invite.getInvitePreview.mockResolvedValue({
      valid: true,
      workspaceName: null,
      imageMediaId: null,
    });
    const preview = await fetchCanariLinkPreview(
      'https://canari.emse.fr/c/join/tok4#g=Zm9v&name=Fragment+Name'
    );
    expect(preview?.title).toBe('Fragment Name');
    expect(preview?.placeholder?.name).toBe('Fragment Name');
  });

  it('the server name wins while it gives one, so a forged fragment name shows nothing', async () => {
    invite.getInvitePreview.mockResolvedValue({
      valid: true,
      workspaceName: 'Server plaintext',
      imageMediaId: null,
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const preview = await fetchCanariLinkPreview(
      'https://canari.emse.fr/c/join/tok5#g=Zm9v&name=Forged'
    );
    expect(preview?.title).toBe('Server plaintext');
    // The ordinary, server-named path says nothing.
    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
  });
});
