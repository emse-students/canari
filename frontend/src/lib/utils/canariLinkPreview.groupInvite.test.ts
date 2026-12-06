import { setLocale } from '$lib/paraglide/runtime';
import { m } from '$lib/paraglide/messages';

/**
 * A GROUP INVITE CARD NAMES THE GROUP FROM THE LINK'S FRAGMENT ONLY (sealed names, slice C).
 *
 * The server knows no group's name: the preview answers none, and a card that still read one - the
 * legacy branch for links minted before the fragment (`1.7.3`) - would show whatever an older
 * server, or a forged answer, put there. A link with no name in its fragment names no group.
 */
vi.mock('$lib/mls/groupInvites', () => ({
  // An OLDER server's answer, still carrying the name: the card must not read it.
  getGroupInvitePreview: vi.fn().mockResolvedValue({
    valid: true,
    groupId: 'g-1',
    groupName: 'Server name',
  }),
}));

const { fetchCanariLinkPreview } = await import('./canariLinkPreview');

describe('a group invite card', () => {
  beforeEach(() => setLocale('fr', { reload: false }));

  it('names the group from the fragment', async () => {
    const preview = await fetchCanariLinkPreview(
      'https://canari-emse.fr/g/join/tok-a#name=Club+photo'
    );

    expect(preview?.title).toBe('Club photo');
  });

  it('names no group when the link carries none, whatever the server answers', async () => {
    const preview = await fetchCanariLinkPreview('https://canari-emse.fr/g/join/tok-b');

    expect(preview?.title).toBe(m.link_label_chat());
    expect(JSON.stringify(preview)).not.toContain('Server name');
  });
});
