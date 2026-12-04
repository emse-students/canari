import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { postBackLabel } from './postBackLabel';

describe('postBackLabel - named after where the arrow goes', () => {
  it('says the feed only when the arrow goes to the feed', () => {
    expect(postBackLabel(null)).toBe(m.post_back_to_feed());
    expect(postBackLabel('posts')).toBe(m.post_back_to_feed());
  });

  it('names the conversation for a post opened from the messaging', () => {
    expect(postBackLabel('chat')).toBe(m.post_back_to_conversation());
    expect(postBackLabel('chat')).not.toBe(m.post_back_to_feed());
  });

  it('names a community and the notifications, and falls back to the plain Back elsewhere', () => {
    expect(postBackLabel('communities')).toBe(m.post_back_to_community());
    expect(postBackLabel('notifications')).toBe(m.post_back_to_notifications());
    expect(postBackLabel('associations')).toBe(m.common_back());
    // The home page (`/`) is the empty section: the arrow goes there, so not the feed's label.
    expect(postBackLabel('')).toBe(m.common_back());
  });
});
