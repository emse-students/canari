// @vitest-environment happy-dom
/**
 * A NOTIFICATION FOR AN ASSOCIATION'S POST SHOWED THE PUBLISHING MEMBER'S PHOTO, NOT THE
 * ASSOCIATION'S LOGO.
 *
 * `actorId` on an `association_post` notification is deliberately the member who pressed publish
 * (`createNotifications` excludes the actor from its own recipients, and that exclusion needs the
 * member, not the association) - but the row used to render a plain `Avatar` keyed on that id
 * regardless of type, with nothing to tell it the notification actually concerns an association.
 * `associationId`/`associationLogoUrl` (added alongside this fix) give it that signal.
 *
 * `Avatar` and `AssociationAvatar` both render their own fallback branch SYNCHRONOUSLY, before
 * either component's network-resolving effect has a chance to answer - `aria-label` distinguishes
 * them ("Avatar de ..." vs "Logo de ...") without waiting on anything async.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import NotificationRow from './NotificationRow.svelte';
import type { PostNotification } from '$lib/posts/api';
import { m } from '$lib/paraglide/messages';
import { formatNoticeSlot } from '$lib/bookings/noticeText';

// `Avatar` resolves a display name on mount - stubbed so the test never reaches the network,
// same convention `MessageReactions.test.ts` uses for the same reason.
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => `User ${id}`,
  resolveUserDisplayName: async (id: string) => `User ${id}`,
}));

// `Avatar`/`AssociationAvatar` each resolve an image URL on mount too - the very first test in this
// repo to mount either directly, so there is no existing convention to lean on. Stubbed rather than
// left to hit the network: happy-dom actually attempts the fetch, which then aborts noisily when
// the test environment tears down mid-flight.
vi.mock('$lib/utils/userAvatarCache', () => ({
  resolveUserAvatarDisplay: async () => ({ kind: 'none' as const }),
  releaseUserAvatarDisplay: () => {},
}));
vi.mock('$lib/utils/associationLogoCache', () => ({
  resolveAssociationLogoDisplayUrl: async () => null,
  releaseAssociationLogoDisplayUrl: () => {},
  isAssociationLogoHeld: () => false,
}));
// A campus-trend row with a picture reads its post's preview: stubbed, answered "failed", so the
// glyph stays and the test only asserts WHETHER the post was read.
const sharedPostPreview = vi.hoisted(() => ({
  fetch: vi.fn(async () => ({ state: 'failed' as const })),
}));
vi.mock('$lib/posts/sharedPostPreview', () => ({
  cachedSharedPostPreview: () => null,
  fetchSharedPostPreview: sharedPostPreview.fetch,
}));

const mounted: (() => void)[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()!();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

function renderRow(notif: PostNotification) {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const app = mount(NotificationRow, {
    target,
    props: { notif, unread: false, onOpen: () => {} },
  });
  mounted.push(() => void unmount(app));
  flushSync();
  return target;
}

describe('NotificationRow avatar', () => {
  it('renders the association logo for an association post, not the publisher’s photo', () => {
    const notif: PostNotification = {
      id: 'n1',
      type: 'association_post',
      postId: 'p1',
      actorId: 'member-1',
      actorName: 'BDE',
      associationId: 'asso-1',
      associationLogoUrl: '/api/media/public/logo1',
      text: 'Soiree',
      read: false,
      createdAt: new Date().toISOString(),
    };

    const target = renderRow(notif);

    expect(target.querySelector('[aria-label^="Logo de"]')).not.toBeNull();
    expect(target.querySelector('[aria-label^="Avatar de"]')).toBeNull();
  });

  it("renders the association's logo for a mention in its post - it names no member (decision 11)", () => {
    const target = renderRow({
      id: 'n4',
      type: 'mention',
      postId: 'p4',
      actorId: '',
      actorName: 'BDE',
      associationId: 'asso-1',
      associationLogoUrl: '/api/media/public/logo1',
      text: 'salut',
      read: false,
      createdAt: new Date().toISOString(),
    });

    expect(target.querySelector('[aria-label^="Logo de"]')).not.toBeNull();
    expect(target.querySelector('[aria-label^="Avatar de"]')).toBeNull();
  });

  it('still renders a user avatar for a personal notification', () => {
    const notif: PostNotification = {
      id: 'n2',
      type: 'reaction',
      postId: 'p2',
      actorId: 'user-1',
      actorName: 'Claire',
      text: '\u{1F600}',
      read: false,
      createdAt: new Date().toISOString(),
    };

    const target = renderRow(notif);

    expect(target.querySelector('[aria-label^="Avatar de"]')).not.toBeNull();
    expect(target.querySelector('[aria-label^="Logo de"]')).toBeNull();
  });

  it('falls back to a user avatar for an association post missing the new association id (old row)', () => {
    // A row written before this migration has `associationId: null` - the exact case this test
    // guards, since NotificationRow gates on `notif.associationId`, not merely on `notif.type`.
    const notif: PostNotification = {
      id: 'n3',
      type: 'association_post',
      postId: 'p3',
      actorId: 'member-1',
      actorName: 'BDE',
      text: 'Soiree',
      read: false,
      createdAt: new Date().toISOString(),
    };

    const target = renderRow(notif);

    expect(target.querySelector('[aria-label^="Avatar de"]')).not.toBeNull();
    expect(target.querySelector('[aria-label^="Logo de"]')).toBeNull();
  });
});

describe('NotificationRow booking reminder sentence (2026-11-15)', () => {
  const base = (extra: Partial<PostNotification>): PostNotification => ({
    id: 'r2',
    type: 'booking_reminder',
    postId: 'b-1',
    actorId: 'system',
    actorName: 'Canari',
    text: 'Salle - Salle · 14:00',
    read: false,
    createdAt: '2026-11-15T13:00:00.000Z',
    ...extra,
  });

  it('says when the booking starts, as of the sending, not "soon"', () => {
    const row = renderRow(
      base({
        meta: {
          place: 'Salle',
          startsAt: '2026-11-16T13:00:00.000Z',
          timeZone: 'Europe/Paris',
          word: '',
        },
      })
    );
    expect(row.textContent).toContain(m.notif_booking_reminder_tomorrow_at({ time: '14:00' }));
    expect(row.textContent).not.toContain(m.notif_booking_reminder_text());
  });

  it('keeps the old sentence for a row written before the reminder carried meta', () => {
    const row = renderRow(base({ meta: null }));
    expect(row.textContent).toContain(m.notif_booking_reminder_text());
  });
});

describe('NotificationRow event reminder (owner, 2026-12-24)', () => {
  const reminder = (extra: Partial<PostNotification> = {}): PostNotification => ({
    id: 'er1',
    type: 'event_reminder',
    postId: '00000000-0000-4000-8000-000000000e02',
    actorId: 'system',
    actorName: 'BDE',
    text: 'Theatre · 20:00',
    read: false,
    createdAt: '2026-12-24T10:00:00.000Z',
    meta: {
      eventId: 'e',
      title: 'Theatre',
      startsAt: '2027-01-20T19:00:00.000Z',
      reminderMinutes: 1440,
    },
    ...extra,
  });

  it('words the reminder from the event title and its start, never as an unknown notice', () => {
    const row = renderRow(reminder());
    expect(row.textContent).toContain('Theatre');
    expect(row.textContent).not.toContain(m.notif_unknown_type_text());
    expect(row.textContent).not.toContain('a commenté');
  });

  it('falls back to the title alone when the start is unusable (logged, not silent)', () => {
    const row = renderRow(reminder({ meta: { title: 'Theatre', startsAt: 'garbage' } }));
    expect(row.textContent).toContain(m.notif_event_reminder_text_plain({ title: 'Theatre' }));
  });
});

describe('NotificationRow booking reminder avatar (owner, 2026-10-30)', () => {
  const reminder = (extra: Partial<PostNotification> = {}): PostNotification => ({
    id: 'r1',
    type: 'booking_reminder',
    postId: 'b-1',
    actorId: 'system',
    actorName: 'Canari',
    text: 'Salle Musique - Salle · 11:00',
    read: false,
    createdAt: new Date().toISOString(),
    ...extra,
  });

  it('draws the owning association logo, keeping the type badge', () => {
    const target = renderRow(
      reminder({
        actorName: 'Club Musique',
        associationId: 'asso-1',
        associationLogoUrl: '/api/media/public/logo1',
      })
    );
    expect(target.querySelector('[aria-label^="Logo de"]')).not.toBeNull();
    expect(target.querySelector('[aria-label^="Avatar de"]')).toBeNull();
    // The clock badge is still drawn over the avatar.
    expect(target.querySelector('span.rounded-full.bg-green-600')).not.toBeNull();
  });

  it('keeps the generic avatar for an old reminder without an association', () => {
    const target = renderRow(reminder());
    expect(target.querySelector('[aria-label^="Avatar de"]')).not.toBeNull();
    expect(target.querySelector('[aria-label^="Logo de"]')).toBeNull();
  });
});

/**
 * AND THE SENTENCE UNDER THAT AVATAR SAID THE ASSOCIATION HAD COMMENTED.
 *
 * Reported by the user on 2026-09-17, one screenshot: "BDA - Bureau des Arts a commente : [Scene
 * ouverte lundi 28/09]". The chain of `{:else if}` in the row ends in the COMMENT branch, so the
 * two publication types - which it never named - inherited the comment sentence. The push for the
 * same row already said "a publie", so the phone and the page disagreed about one notification.
 *
 * These assert the SENTENCE rather than the branch, because the defect was invisible to a check on
 * the type: the row rendered, the avatar was right after #781, and only the verb was wrong.
 */
describe('NotificationRow sentence', () => {
  const postRow = (type: string): PostNotification => ({
    id: `n-${type}`,
    type,
    postId: 'p9',
    actorId: 'member-1',
    actorName: 'BDA',
    text: 'Scene ouverte lundi',
    read: false,
    createdAt: new Date().toISOString(),
  });

  it('says an association PUBLISHED, never that it commented', () => {
    const text = renderRow(postRow('association_post')).textContent ?? '';
    expect(text).toContain('a publié');
    expect(text).not.toContain('a commenté');
  });

  it('says a followed person PUBLISHED, never that they commented', () => {
    const text = renderRow(postRow('followed_post')).textContent ?? '';
    expect(text).toContain('a publié');
    expect(text).not.toContain('a commenté');
  });

  it('still says commented for an actual comment', () => {
    const text = renderRow(postRow('comment')).textContent ?? '';
    expect(text).toContain('a commenté');
  });

  // D38: both actors are ASSOCIATIONS, so both rows draw its logo and their own verb.
  it('says an association RELAYED or PROPOSES to relay, with its logo', () => {
    const relayed = renderRow({ ...postRow('association_repost'), associationId: 'asso-1' });
    expect(relayed.textContent).toContain('a relayé');
    expect(relayed.querySelector('[aria-label^="Logo de"]')).not.toBeNull();
    const proposed = renderRow({ ...postRow('repost_proposed'), associationId: 'asso-1' });
    expect(proposed.textContent).toContain('propose de relayer');
    expect(proposed.textContent).not.toContain('a commenté');
  });

  // D39: the organising association asks to co-organise an event, with its logo.
  it('says an association PROPOSES to co-organise, with its logo', () => {
    const row = renderRow({ ...postRow('coorganise_proposed'), associationId: 'asso-1' });
    expect(row.textContent).toContain('propose de co-organiser');
    expect(row.textContent).not.toContain('a commenté');
    expect(row.querySelector('[aria-label^="Logo de"]')).not.toBeNull();
  });

  // D38b: an association ASKS the author (its logo); the author ANSWERS the proposer (a person).
  it('says an association asks to relay YOUR post, and how the author answered', () => {
    const asked = renderRow({
      ...postRow('repost_personal_requested'),
      associationId: 'asso-1',
    });
    expect(asked.textContent).toContain('demande à relayer ta publication');
    expect(asked.querySelector('[aria-label^="Logo de"]')).not.toBeNull();
    const accepted = renderRow({ ...postRow('repost_personal_accepted'), associationId: 'asso-1' });
    expect(accepted.textContent).toContain('a accepté ta demande');
    expect(accepted.querySelector('[aria-label^="Logo de"]')).toBeNull();
    const refused = renderRow(postRow('repost_personal_refused'));
    expect(refused.textContent).toContain('a refusé ta demande');
    expect(refused.textContent).not.toContain('a commenté');
  });

  // WP-N: the bookings' four - their own sentence, the place quoted, never the comment sentence.
  it('says a booking was cancelled, left, made for you, or is about to start', () => {
    const booking = (type: string, text: string) => ({ ...postRow(type), postId: 'b-1', text });
    for (const [type, sentence] of [
      ['booking_cancelled', m.notif_booking_cancelled_text()],
      ['booking_withdrawn', m.notif_booking_withdrawn_text()],
      ['booking_added', m.notif_booking_added_text()],
      ['booking_new', m.notif_booking_new_text()],
      ['booking_changed', m.notif_booking_changed_text()],
      ['booking_removed', m.notif_booking_removed_text()],
    ] as const) {
      const row = renderRow(booking(type, 'Salle de musique'));
      expect(row.textContent).toContain(sentence);
      expect(row.textContent).toContain('Salle de musique');
      expect(row.textContent).not.toContain('a commenté');
      expect(row.textContent).not.toContain(m.notif_unknown_type_text());
    }
    const reminder = renderRow(booking('booking_reminder', '10:00'));
    expect(reminder.textContent).toContain(m.notif_booking_reminder_text());
    expect(reminder.textContent).toContain('10:00');
    // A link-only space names nothing (Q-R5): the sentence stands alone, no empty quote.
    const neutral = renderRow(booking('booking_added', ''));
    expect(neutral.textContent).toContain(m.notif_booking_added_text());
    expect(neutral.querySelector('.italic')).toBeNull();
  });

  // The space and the slot are named, and the organiser's word is quoted on its own line.
  it('names the space and the slot of a booking notice, with the word apart', () => {
    const startsAt = '2026-11-03T09:00:00.000Z';
    const meta = { place: 'Salle fermee', startsAt, timeZone: 'Europe/Paris', word: '' };
    const row = renderRow({
      ...postRow('booking_cancelled'),
      postId: 'b-1',
      // The server keeps `text` as it always was (the word, else the place); the new client reads `meta`.
      text: 'desole A8 test',
      meta: { ...meta, word: 'desole A8 test' },
    });
    const text = row.textContent ?? '';
    expect(text).toContain(m.notif_booking_cancelled_text());
    expect(text).toContain('Salle fermee');
    // The slot is the SPACE's clock: 09:00 UTC is 10:00 in Paris.
    expect(text).toContain(formatNoticeSlot(startsAt, 'Europe/Paris')!);
    expect(text).toContain('10:00');
    expect(row.querySelector('.block.italic')?.textContent).toBe(
      m.notif_booking_word_quoted({ word: 'desole A8 test' })
    );
    // The word never takes the space's place.
    expect(row.querySelectorAll('.italic')[0]?.textContent).toBe('Salle fermee');

    // A word with newlines is TEXT, kept on its own block, never read as layout or markup.
    const multi = renderRow({
      ...postRow('booking_cancelled'),
      postId: 'b-1',
      text: 'ligne 1\nligne 2 <b>x</b>',
      meta: { ...meta, word: 'ligne 1\nligne 2 <b>x</b>' },
    });
    const quote = multi.querySelector('.block.italic');
    expect(quote?.textContent).toContain('ligne 1\nligne 2 <b>x</b>');
    expect(quote?.querySelector('b')).toBeNull();

    // No word: no quote line. Link-only space (Q-R5): no space name, the slot alone.
    const bare = renderRow({
      ...postRow('booking_added'),
      postId: 'b-1',
      text: '',
      meta: { ...meta, place: '', word: '' },
    });
    expect(bare.querySelector('.italic')).toBeNull();
    expect(bare.textContent).toContain('10:00');
  });

  // A row written before `meta` existed draws exactly as it always did: its text quoted, no slot.
  it('draws a booking notice with no meta from its text alone (legacy row)', () => {
    const legacy = renderRow({
      ...postRow('booking_cancelled'),
      postId: 'b-1',
      text: 'Salle de musique',
    });
    expect(legacy.textContent).toContain(m.notif_booking_cancelled_text());
    expect(legacy.querySelectorAll('.italic')).toHaveLength(1);
    expect(legacy.querySelector('.italic')?.textContent).toBe('Salle de musique');
    expect(legacy.querySelector('.block')).toBeNull();
    expect(legacy.textContent).not.toMatch(/\d{2}:\d{2}/);
  });

  // OLD CLIENTS: a row the new server writes keeps `text` = the word, else the place, so a client
  // that ignores `meta` (every native app embeds an old frontend) still names something. Drawn here
  // with `meta` stripped, which is exactly what that rendering path sees.
  it('draws a NEW row on the old path: text alone still names the place or the word', () => {
    const startsAt = '2026-11-03T09:00:00.000Z';
    const meta = { place: 'Salle fermee', startsAt, timeZone: 'Europe/Paris', word: '' };
    for (const text of ['Salle fermee', 'desole A8 test']) {
      const row = { ...postRow('booking_cancelled'), postId: 'b-1', text, meta };
      const old = renderRow({ ...row, meta: undefined });
      expect(old.textContent).toContain(m.notif_booking_cancelled_text());
      expect(old.querySelector('.italic')?.textContent).toBe(text);
    }
  });

  // WP-F4: a PERSON asks to follow, or said yes; no text, never the comment sentence, no logo.
  // Engagement WP-4: the ASSOCIATION opened a booking space or published an event - its logo, its
  // own verb, the place or the title in italics, and never the comment sentence.
  it('says an association opened bookings or published an event, with its logo', () => {
    const opened = renderRow({ ...postRow('booking_open'), associationId: 'asso-1' });
    expect(opened.textContent).toContain(m.notif_booking_open_text());
    expect(opened.textContent).toContain('Scene ouverte lundi');
    expect(opened.querySelector('[aria-label^="Logo de"]')).not.toBeNull();
    const event = renderRow({ ...postRow('event_open'), associationId: 'asso-1' });
    expect(event.textContent).toContain(m.notif_event_open_text());
    expect(event.textContent).not.toContain('a commenté');
    // A link-only space: no place, the sentence alone.
    const hidden = renderRow({ ...postRow('booking_open'), associationId: 'asso-1', text: '' });
    expect(hidden.textContent).toContain(m.notif_booking_open_text());
  });

  // Owner, 2026-11-17: the reminder names who - the association's logo, never the system actor's profile.
  it("draws a form's opening reminder with the association's logo, and the system actor's avatar without one", () => {
    const named = renderRow({ ...postRow('form_reminder'), associationId: 'asso-1' });
    expect(named.querySelector('[aria-label^="Logo de"]')).not.toBeNull();
    expect(named.querySelector('[aria-label^="Avatar de"]')).toBeNull();
    const old = renderRow(postRow('form_reminder'));
    expect(old.querySelector('[aria-label^="Avatar de"]')).not.toBeNull();
  });

  it('says a person asks to follow you, and that a person accepted your request', () => {
    const follow = (type: string) => ({ ...postRow(type), postId: 'member-1', text: '' });
    const asked = renderRow(follow('follow_request'));
    expect(asked.textContent).toContain(m.notif_follow_request_text());
    expect(asked.textContent).not.toContain('a commenté');
    expect(asked.querySelector('[aria-label^="Logo de"]')).toBeNull();
    const accepted = renderRow(follow('follow_accepted'));
    expect(accepted.textContent).toContain(m.notif_follow_accepted_text());
    expect(accepted.textContent).not.toContain('a commenté');
  });

  // A followed person's birthday (docs/wiki/birthdays.md): the cake, the sentence, never a comment's.
  it("says it is a followed person's birthday, with no text and never the comment sentence", () => {
    const row = renderRow({ ...postRow('birthday'), postId: 'member-1', text: '' });
    expect(row.textContent).toContain(m.notif_birthday_text());
    expect(row.textContent).not.toContain('a commenté');
  });

  it("says a followed person reacted to or commented on a post, with the post's opening (WP-9)", () => {
    const reacted = renderRow(postRow('friend_reaction'));
    expect(reacted.textContent).toContain(m.notif_friend_reaction_text());
    expect(reacted.textContent).toContain('Scene ouverte lundi');
    expect(reacted.textContent).not.toContain(m.notif_comment_text());
    const commented = renderRow(postRow('friend_comment'));
    expect(commented.textContent).toContain(m.notif_friend_comment_text());
    expect(commented.textContent).toContain('Scene ouverte lundi');
    // Never the sentence of a comment on the reader's own post.
    expect(m.notif_friend_comment_text()).not.toBe(m.notif_comment_text());
  });

  /**
   * THE TREND ROW IS NOT A PERSON (owner, 2026-11-10): 1.6.9 drew "Quelqu'un", an initials disc and
   * nothing after the colon for a post with no text.
   */
  const trendRow = (text: string, meta?: PostNotification['meta']): PostNotification => ({
    ...postRow('campus_trend'),
    actorId: 'system',
    actorName: '',
    text,
    meta,
  });

  it('reads "Suggestion :" and the opening, naming nobody, with the trend glyph (WP-10)', () => {
    sharedPostPreview.fetch.mockClear();
    const row = renderRow(trendRow('Scene ouverte lundi'));
    expect(row.textContent).toContain(m.notif_campus_trend_text());
    expect(row.textContent).toContain('Scene ouverte lundi');
    expect(row.textContent).not.toContain(m.notif_actor_unknown());
    expect(row.textContent).not.toContain(m.notif_comment_text());
    expect(row.querySelector('[aria-label^="Avatar"]')).toBeNull();
    expect(
      row.querySelector('[data-notif-trend-avatar]')?.getAttribute('data-notif-trend-avatar')
    ).toBe('glyph');
    // No attachment: the post is never read for a picture.
    expect(sharedPostPreview.fetch).not.toHaveBeenCalled();
  });

  it('says what a post with no text shows, never a colon followed by nothing', () => {
    for (const [meta, label] of [
      [{ media: 'photo' }, m.notif_campus_trend_photo()],
      [{ media: 'video' }, m.notif_campus_trend_video()],
      [undefined, m.notif_campus_trend_untitled()],
    ] as const) {
      const row = renderRow(trendRow('', meta));
      expect(row.textContent).toContain(m.notif_campus_trend_text());
      expect(row.textContent).toContain(label);
    }
  });

  it('names the followed account who liked it, one sentence per count form (owner, 2026-11-10)', () => {
    for (const [others, sentence] of [
      [0, m.notif_campus_trend_liked_by({ name: 'Léa Martin' })],
      [1, m.notif_campus_trend_liked_by_one({ name: 'Léa Martin' })],
      [9, m.notif_campus_trend_liked_by_many({ name: 'Léa Martin', count: 9 })],
    ] as const) {
      const row = renderRow(
        trendRow('Scene ouverte lundi', { likedBy: { name: 'Léa Martin', others } })
      );
      expect(row.querySelector('[data-notif-trend-liked-by]')?.textContent).toContain(sentence);
      // Still a suggestion, never a person's act: no actor name drawn in the title.
      expect(row.textContent).toContain(m.notif_campus_trend_text());
      expect(row.querySelector('[aria-label^="Avatar"]')).toBeNull();
    }
  });

  it('names nobody when the row carries no likedBy', () => {
    const row = renderRow(trendRow('Scene ouverte lundi'));
    expect(row.querySelector('[data-notif-trend-liked-by]')).toBeNull();
  });

  it('reads the post for its picture once the row is near, when the row says it has one', () => {
    sharedPostPreview.fetch.mockClear();
    // Says "near" at once, as the viewport band would for a visible row.
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(readonly callback: IntersectionObserverCallback) {}
        observe() {
          this.callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          );
        }
        disconnect() {}
      }
    );
    try {
      renderRow(trendRow('', { media: 'photo' }));
      flushSync();
      expect(sharedPostPreview.fetch).toHaveBeenCalledWith('p9');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/**
 * A WAITING ANSWER BECAME A REGISTRATION, told to its author: the association is the actor and the
 * row stores the form's title; the sentence is this build's.
 */
describe('NotificationRow for a promotion from the waiting list', () => {
  const row: PostNotification = {
    id: 'n-promoted',
    type: 'form_waitlist_promoted',
    postId: 'f1',
    actorId: 'system',
    actorName: 'BDE',
    text: 'Soiree de gala',
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('names the association and the form, and says a place is now held', () => {
    const target = renderRow(row);
    expect(target.textContent).toContain('BDE');
    expect(target.textContent).toContain(m.notif_form_waitlist_promoted_text());
    expect(target.textContent).toContain('Soiree de gala');
    expect(target.querySelector('button')!.disabled).toBe(false);
  });

  it('says the place is held for its payment when the promotion owes one', () => {
    const target = renderRow({ ...row, id: 'n-due', type: 'form_waitlist_promoted_payment_due' });
    expect(target.textContent).toContain('BDE');
    expect(target.textContent).toContain(m.notif_form_waitlist_promoted_payment_due_text());
    expect(target.textContent).toContain('Soiree de gala');
  });
});

/**
 * A PAYMENT LANDED ON A FULL FORM, told to its managers. The row stores the form's TITLE and nothing
 * else (no payer, no amount); the sentence is built here, never a comment's, and the row opens.
 */
describe('NotificationRow for a payment over capacity', () => {
  const row: PostNotification = {
    id: 'n-over',
    type: 'form_paid_over_capacity',
    postId: 'f1',
    actorId: 'system',
    actorName: 'Canari',
    text: 'Gala de printemps',
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('says a refund is owed on that form, never that someone commented', () => {
    const target = renderRow(row);
    expect(target.textContent).toContain(m.notif_form_paid_over_capacity_text());
    expect(target.textContent).toContain('Gala de printemps');
    expect(target.textContent).not.toContain(m.notif_comment_text());
    expect(target.querySelector('button')!.disabled).toBe(false);
  });

  it('says the place is kept, and the refund owed only if never promoted, when the payer is in line', () => {
    const target = renderRow({ ...row, meta: { payerInLine: true } });
    expect(target.textContent).toContain(m.notif_form_paid_over_capacity_waitlisted_text());
    expect(target.textContent).not.toContain(m.notif_form_paid_over_capacity_text());
    expect(target.textContent).toContain('Gala de printemps');
  });
});

describe('NotificationRow for the question put to a form left open', () => {
  const row: PostNotification = {
    id: 'n-stale',
    type: 'form_stale_open',
    postId: 'f1',
    actorId: 'system',
    actorName: 'Canari',
    text: 'Gala de printemps',
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('asks whether the form should be closed, naming it, and is not the neutral row', () => {
    const target = renderRow(row);
    expect(target.textContent).toContain(m.notif_form_stale_open_text());
    expect(target.textContent).toContain('Gala de printemps');
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.querySelector('button')!.disabled).toBe(false);
  });
});

/** THE PAYMENT QUEUES (owner, 2026-12-01): who can refund, a delegation request, cash waiting. */
describe('NotificationRow for the payment queues', () => {
  const base: PostNotification = {
    id: 'n-queue',
    type: 'form_paid_over_capacity_refund',
    postId: 'a1',
    actorId: 'system',
    actorName: 'Canari',
    text: 'Gala de printemps',
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('tells who can refund to refund the payment, naming the form', () => {
    const target = renderRow({ ...base, meta: { submissionId: 's1', delegated: false } });
    expect(target.textContent).toContain(m.notif_form_paid_over_capacity_refund_text());
    expect(target.textContent).toContain('Gala de printemps');
    expect(target.textContent).not.toContain(m.notif_form_paid_over_capacity_text());
  });

  it('a payer on the waiting list: refund only if they are never registered', () => {
    const target = renderRow({ ...base, meta: { payerInLine: true } });
    expect(target.textContent).toContain(m.notif_form_paid_over_capacity_refund_waitlisted_text());
  });

  it('tells the managers a refund is owed and to see the treasurer', () => {
    const target = renderRow({ ...base, type: 'form_paid_over_capacity', postId: 'f1' });
    expect(target.textContent).toContain(m.notif_form_paid_over_capacity_text());
  });

  it('names the entity asking for a delegation, as a whole sentence', () => {
    const target = renderRow({ ...base, type: 'delegation_requested', text: 'Liste 2027' });
    expect(target.textContent).toContain(m.notif_delegation_requested_text({ name: 'Liste 2027' }));
    expect(target.textContent).not.toContain('Canari');
  });

  it('tells the managers a student asks for an association, naming it', () => {
    const row = renderRow({ ...base, type: 'association_request_pending', text: 'Club Robots' });
    expect(row.textContent).toContain(m.notif_association_request_pending_text());
    expect(row.textContent).toContain('Club Robots');
  });

  it('tells the requester the answer, with the reason of a refusal, in their own words', () => {
    const accepted = renderRow({
      ...base,
      type: 'association_request_decided',
      text: 'Club Robots',
      meta: { outcome: 'accepted' },
    });
    expect(accepted.textContent).toContain(m.notif_association_request_accepted_text());
    const refused = renderRow({
      ...base,
      type: 'association_request_decided',
      text: 'Club Robots',
      meta: { outcome: 'refused', reason: 'Already exists' },
    });
    expect(refused.textContent).toContain(m.notif_association_request_refused_text());
    expect(refused.textContent).toContain('Already exists');
  });

  it('says cash answers wait on the form, with no number that would be frozen in the row', () => {
    const row = renderRow({ ...base, type: 'form_cash_pending', meta: { toldAt: 'x' } });
    expect(row.textContent).toContain(m.notif_form_cash_pending_text());
    expect(row.textContent).toContain('Gala de printemps');
  });
});

/**
 * A MEMBER'S CASH ANSWER IS ABOUT TO EXPIRE (owner decision of 2026-11-21). The row stores the form's
 * title; the sentence is this build's, and the row opens the form.
 */
describe('NotificationRow for a cash hold about to expire', () => {
  const row: PostNotification = {
    id: 'n-cash',
    type: 'form_cash_expiring',
    postId: 'f1',
    actorId: 'system',
    actorName: 'BDE',
    text: 'Gala de printemps',
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('says the cash answer expires soon on that form, and opens', () => {
    const target = renderRow(row);
    expect(target.textContent).toContain(m.notif_form_cash_expiring_text());
    expect(target.textContent).toContain('Gala de printemps');
    expect(target.textContent).not.toContain(m.notif_comment_text());
    expect(target.querySelector('button')!.disabled).toBe(false);
  });
});

/**
 * AN ASSOCIATION'S LYDIA PAYMENTS BECAME ACTIVE OR WERE PAUSED. The row stores the association's name;
 * the whole sentence is built here and no actor name precedes it.
 */
describe('NotificationRow for the Lydia payments notices', () => {
  const row = (type: string): PostNotification => ({
    id: 'n-lydia',
    type,
    postId: 'asso-1',
    actorId: 'system',
    actorName: 'Canari',
    text: 'BDE',
    read: false,
    createdAt: new Date().toISOString(),
  });

  it('says the payments are active, naming the association, and the row opens', () => {
    const target = renderRow(row('lydia_payments_active'));
    expect(target.textContent).toContain(m.notif_lydia_payments_active_text({ name: 'BDE' }));
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.textContent).not.toContain(m.notif_comment_text());
    expect(target.querySelector('button')!.disabled).toBe(false);
  });

  it('tells a payer, in one sentence naming the association, that they were refunded', () => {
    const target = renderRow(row('lydia_refund_issued'));
    expect(target.textContent).toContain(m.notif_lydia_refund_issued_text({ name: 'BDE' }));
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.textContent).not.toContain('Canari');
  });

  it('says the payments are paused', () => {
    const target = renderRow(row('lydia_payments_paused'));
    expect(target.textContent).toContain(m.notif_lydia_payments_paused_text({ name: 'BDE' }));
  });

  it('words a bridge switch back as one: the historical account collects again, nothing paused', () => {
    const target = renderRow({
      ...row('lydia_payments_paused'),
      meta: { cause: 'request-refused', bridge: 'switched-back' },
    });
    expect(target.textContent).toContain(m.notif_lydia_bridge_switched_back_text({ name: 'BDE' }));
    expect(target.textContent).not.toContain(m.notif_lydia_payments_paused_text({ name: 'BDE' }));
  });

  it('tells a new cashier which association added them, as a known row that opens', () => {
    const target = renderRow(row('lydia_cashier_added'));
    expect(target.textContent).toContain(m.notif_lydia_cashier_added_text({ name: 'BDE' }));
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.querySelector('button')!.disabled).toBe(false);
  });

  it('tells the heir of a hand-over they are the Responsable now, as a known row that opens', () => {
    const target = renderRow(row('lydia_responsable_handed_over'));
    expect(target.textContent).toContain(
      m.notif_lydia_responsable_handed_over_text({ name: 'BDE' })
    );
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.querySelector('button')!.disabled).toBe(false);
  });
});

describe('NotificationRow for an item in a global admin queue (owner, 2026-11-18)', () => {
  const adminRow = (type: string): PostNotification => ({
    id: `n-${type}`,
    type,
    postId: 'item-1',
    actorId: 'system',
    actorName: 'Canari',
    text: '',
    read: false,
    createdAt: new Date().toISOString(),
  });

  it.each([
    ['admin_profile_correction', () => m.notif_admin_profile_correction_text()],
    ['admin_report', () => m.notif_admin_report_text()],
    ['admin_alumni_duplicate', () => m.notif_admin_alumni_duplicate_text()],
    ['admin_lydia_credential_refused', () => m.notif_admin_lydia_credential_refused_text()],
  ])('%s says what waits, in one sentence, names nobody, and opens', (type, text) => {
    const target = renderRow(adminRow(type));
    expect(target.textContent).toContain(text());
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.textContent).not.toContain(m.notif_comment_text());
    expect(target.querySelector('button')!.disabled).toBe(false);
  });

  it("a reported community nickname tells its community's moderator where to judge it (2026-12-01)", () => {
    const target = renderRow(adminRow('community_nickname_report'));
    expect(target.textContent).toContain(
      m.notif_community_nickname_report_text({ button: m.chat_nicknames_open_button() })
    );
    expect(target.textContent).toContain(m.chat_nicknames_open_button());
    expect(target.textContent).not.toContain(m.notif_admin_report_text());
  });
});

describe('NotificationRow with a type this build does not know', () => {
  const unknown: PostNotification = {
    id: 'n-unk',
    type: 'unit_test_future_type',
    postId: 'x1',
    actorId: 'u1',
    actorName: 'Marie',
    text: 'Une inscription',
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('renders a neutral, inert row - not the comment sentence - and logs the type once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onOpen = vi.fn();
    const target = document.createElement('div');
    document.body.appendChild(target);
    const app = mount(NotificationRow, {
      target,
      props: { notif: unknown, unread: false, onOpen },
    });
    mounted.push(() => void unmount(app));
    flushSync();
    const second = document.createElement('div');
    document.body.appendChild(second);
    const app2 = mount(NotificationRow, {
      target: second,
      props: { notif: unknown, unread: false, onOpen },
    });
    mounted.push(() => void unmount(app2));
    flushSync();

    expect(target.textContent).toContain(m.notif_unknown_type_text());
    expect(target.textContent).not.toContain(m.notif_comment_text());
    expect(target.textContent).not.toContain('Marie');
    const button = target.querySelector('button')!;
    expect(button.disabled).toBe(true);
    button.click();
    expect(onOpen).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('unit_test_future_type');
  });
});

/** Written out by hand on purpose: walking the production set would pass when a type left it. */
const EVERY_TYPE_THE_SERVER_EMITS = [
  'comment',
  'reply',
  'reaction',
  'mention',
  'form_reminder',
  'form_paid_over_capacity',
  'form_paid_over_capacity_refund',
  'form_cash_expiring',
  'form_balance_due',
  'form_cash_pending',
  'form_stale_open',
  'form_waitlist_promoted',
  'form_waitlist_promoted_payment_due',
  'association_post',
  'followed_post',
  'association_repost',
  'repost_proposed',
  'coorganise_proposed',
  'event_proposed',
  'event_validated',
  'event_rejected',
  'event_updated',
  'event_deleted',
  'event_pending',
  'event_pending_coorganiser',
  'event_pending_spaces',
  'event_coorganiser_accepted',
  'profile_correction_applied',
  'profile_correction_refused',
  'alumni_merge_done',
  'association_request_pending',
  'association_request_decided',
];

describe('NotificationRow with every known type', () => {
  it('is never the neutral row, and stays activatable', () => {
    for (const type of EVERY_TYPE_THE_SERVER_EMITS) {
      const target = renderRow({
        id: `n-${type}`,
        type,
        postId: 'x1',
        actorId: 'u1',
        actorName: 'Marie',
        text: 'Titre',
        read: false,
        createdAt: new Date().toISOString(),
      });
      expect(target.textContent, type).not.toContain(m.notif_unknown_type_text());
      expect(target.querySelector('button')!.disabled, type).toBe(false);
    }
  });
});

describe('NotificationRow for an event returned to the queue by an acceptance', () => {
  const base: PostNotification = {
    id: 'n-co',
    type: 'event_pending_coorganiser',
    postId: 'asso-1',
    actorId: 'u1',
    actorName: 'Marie',
    text: 'Gala',
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('tells the organiser it is THEIR event, and tells a validator it is an acceptance', () => {
    const party = renderRow({ ...base, meta: { reason: 'coorganiser_joined' } });
    expect(party.textContent).toContain(m.notif_event_pending_coorganiser_text());
    expect(party.textContent).not.toContain(m.notif_event_pending_coorganiser_validators_text());

    const validator = renderRow({
      ...base,
      meta: { reason: 'coorganiser_joined', audience: 'validators' },
    });
    expect(validator.textContent).toContain(m.notif_event_pending_coorganiser_validators_text());
    expect(validator.textContent).not.toContain(m.notif_event_pending_coorganiser_text());
  });
});

describe('NotificationRow for an acceptance on an event still waiting for validation', () => {
  it('says who joined, never that the event needs approval again', () => {
    const row = renderRow({
      id: 'n-acc',
      type: 'event_coorganiser_accepted',
      postId: 'asso-1',
      actorId: 'u1',
      actorName: 'Marie',
      text: 'Gala',
      read: false,
      createdAt: new Date().toISOString(),
      meta: { eventId: 'e1' },
    });
    expect(row.textContent).toContain(m.notif_event_coorganiser_accepted_text());
    expect(row.textContent).toContain('Gala');
    expect(row.textContent).not.toContain(m.notif_event_pending_coorganiser_text());
  });
});

describe('NotificationRow for a live a moderator cut', () => {
  const base: PostNotification = {
    id: 'n9',
    type: 'live_cut',
    postId: 'live-1',
    // The server writes no actor for it.
    actorId: '',
    actorName: '',
    text: 'harassment',
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('says it in the readers locale with the reason label, and draws no avatar of nobody', () => {
    const target = renderRow(base);
    expect(target.textContent).toContain(m.notif_live_cut_text());
    expect(target.textContent).toContain(m.moderation_reason_harassment());
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.querySelector('[data-notif-live-cut-avatar]')).not.toBeNull();
    expect(target.querySelector('[aria-label^="Avatar de"]')).toBeNull();
  });

  it('a suspension and a withdrawal read as their own sentences, with the reason', () => {
    for (const [type, text] of [
      ['live_suspended', m.notif_live_suspended_text()],
      ['live_withdrawn', m.notif_live_withdrawn_text()],
    ] as const) {
      const target = renderRow({ ...base, type });
      expect(target.textContent).toContain(text);
      expect(target.textContent).toContain(m.moderation_reason_harassment());
      expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    }
  });

  it('is not activatable: its live is deleted, there is nowhere to go', () => {
    const target = renderRow(base);
    expect(target.querySelector('button')!.disabled).toBe(true);
  });

  it('a reason that is an Object.prototype name is not a label either', () => {
    const target = renderRow({ ...base, text: 'constructor' });
    expect(target.textContent).toContain(m.notif_live_cut_text());
    expect(target.textContent).not.toContain('constructor');
  });

  it('a reason code this build does not know leaves the sentence alone', () => {
    const target = renderRow({ ...base, text: 'something_new' });
    expect(target.textContent).toContain(m.notif_live_cut_text());
    expect(target.textContent).not.toContain('something_new');
  });
});

describe('NotificationRow for a moderation notice (decision 14)', () => {
  const base: PostNotification = {
    id: 'mn1',
    type: 'moderation_notice',
    postId: 'p1',
    // The server writes no actor: which moderator acted is never the person's to read.
    actorId: '',
    actorName: '',
    text: 'harassment',
    meta: {
      action: 'deleted',
      subject: 'comment',
      placeKind: 'bde',
      placeName: 'BDE Saint-Etienne',
      reason: 'harassment',
      note: 'said more',
      openable: false,
    },
    read: false,
    createdAt: new Date().toISOString(),
  };

  it('draws the place and the reason, no avatar of a person, and is inert when nothing opens', () => {
    const target = renderRow(base);
    expect(target.textContent).toContain(
      m.notif_moderation_deleted_comment({ place: 'BDE Saint-Etienne' })
    );
    expect(target.textContent).toContain(m.moderation_reason_harassment());
    expect(target.textContent).toContain('said more');
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.querySelector('[aria-label^="Avatar de"]')).toBeNull();
    expect(target.querySelector('button')!.disabled).toBe(true);
  });

  it('a bio erased by a place draws its sentence and the reason the moderator gave, inert, with the erasure id unread', () => {
    const target = renderRow({
      ...base,
      postId: 'account-1',
      text: '',
      meta: {
        action: 'erased',
        subject: 'account',
        placeKind: 'bde',
        placeName: 'BDE Saint-Etienne',
        reason: null,
        note: 'insult',
        openable: false,
        erasureId: '30000000-0000-4000-8000-000000000001',
      },
    });
    expect(target.textContent).toContain(
      m.notif_moderation_erased_bio({ place: 'BDE Saint-Etienne' })
    );
    expect(target.textContent).toContain('insult');
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.textContent).not.toContain('30000000');
    expect(target.querySelector('button')!.disabled).toBe(true);
  });

  it('a hidden post is activatable: it opens read-only', () => {
    const target = renderRow({
      ...base,
      meta: { ...base.meta, action: 'hidden', subject: 'post', openable: true },
    });
    expect(target.textContent).toContain(
      m.notif_moderation_hidden_post({ place: 'BDE Saint-Etienne' })
    );
    expect(target.querySelector('button')!.disabled).toBe(false);
  });

  it('a meta this build cannot read is a neutral sentence, never a guessed one', () => {
    const target = renderRow({ ...base, meta: null });
    expect(target.textContent).toContain(m.notif_unknown_type_text());
  });
});

describe('NotificationRow for the right to broadcast suspended or withdrawn (WP-L8b)', () => {
  it.each([
    ['live_suspended', () => m.notif_live_suspended_text()],
    ['live_withdrawn', () => m.notif_live_withdrawn_text()],
  ])(
    '%s is told in the reader locale with its reason, inert, with no avatar of nobody',
    (type, text) => {
      const target = renderRow({
        id: 'n10',
        type,
        // The member's own id for a withdrawal, the live's for a suspension: neither is a page.
        postId: 'x1',
        actorId: '',
        actorName: '',
        text: 'spam',
        read: false,
        createdAt: new Date().toISOString(),
      });
      expect(target.textContent).toContain(text());
      expect(target.textContent).toContain(m.moderation_reason_spam());
      expect(target.textContent).not.toContain(m.notif_unknown_type_text());
      expect(target.textContent).not.toContain(m.notif_live_cut_text());
      expect(target.querySelector('[data-notif-live-cut-avatar]')).not.toBeNull();
      expect(target.querySelector('button')!.disabled).toBe(true);
    }
  );
});

describe('NotificationRow for the right to broadcast given back (1.7.0)', () => {
  it('live_reinstated is told in the reader locale, with no reason, inert, with no avatar of nobody', () => {
    const target = renderRow({
      id: 'n11',
      type: 'live_reinstated',
      postId: 'x1',
      actorId: '',
      actorName: '',
      text: '',
      read: false,
      createdAt: new Date().toISOString(),
    });
    expect(target.textContent).toContain(m.notif_live_reinstated_text());
    expect(target.textContent).not.toContain(m.notif_unknown_type_text());
    expect(target.querySelector('[data-notif-live-cut-avatar]')).not.toBeNull();
    expect(target.querySelector('button')!.disabled).toBe(true);
  });
});

describe('NotificationRow unread dot slot', () => {
  it('lays the dot slot out for a read row too, so the text column never changes width', () => {
    const target = renderRow({
      id: 'n-slot',
      type: 'comment',
      actorId: 'u1',
      actorName: 'Alice',
      text: 'hi',
      postId: 'p1',
      createdAt: new Date().toISOString(),
      read: true,
    } as unknown as PostNotification);
    const slot = target.querySelector('[data-unread-dot-slot]');
    expect(slot).not.toBeNull();
    expect(slot?.classList.contains('invisible')).toBe(true);
  });
});

describe('NotificationRow for the answer on ONE moved session of a series', () => {
  const base: PostNotification = {
    id: 'n-move',
    type: 'event_validated',
    postId: 'asso-1',
    actorId: 'u1',
    actorName: 'Marie',
    text: 'Theatre - 26/10',
    read: false,
    createdAt: new Date().toISOString(),
    meta: {
      eventId: 'ev-1',
      occurrenceStart: '2026-10-26T17:00:00.000Z',
      eventTitle: 'Theatre',
    },
  };

  it('names the session and keeps the event title, not the event as validated', () => {
    const row = renderRow(base);
    expect(row.textContent).toContain('Theatre');
    expect(row.textContent).not.toContain('Theatre - 26/10');
    expect(row.textContent).not.toContain(m.notif_event_validated_text());
    expect(row.textContent).toContain(
      m.notif_event_move_validated_text({
        date: new Intl.DateTimeFormat('fr', { day: 'numeric', month: 'long' }).format(
          new Date('2026-10-26T17:00:00.000Z')
        ),
      })
    );
  });

  it('says a refused move is refused, and an ordinary validation stays as it was', () => {
    const refused = renderRow({ ...base, type: 'event_rejected' });
    expect(refused.textContent).not.toContain(m.notif_event_rejected_text());
    const plain = renderRow({ ...base, meta: { eventId: 'ev-1' }, text: 'Theatre' });
    expect(plain.textContent).toContain(m.notif_event_validated_text());
  });
});

describe('NotificationRow for an event returned to the queue by a change of its spaces', () => {
  it('says the audience changed, not the co-organiser sentence', () => {
    const row = renderRow({
      id: 'n-sp',
      type: 'event_pending_spaces',
      postId: 'asso-1',
      actorId: 'u1',
      actorName: 'Marie',
      text: 'Gala',
      read: false,
      createdAt: new Date().toISOString(),
      meta: { reason: 'audience_changed' },
    });
    expect(row.textContent).toContain(m.notif_event_pending_spaces_text());
    expect(row.textContent).not.toContain(m.notif_event_pending_coorganiser_text());
  });
});

describe("NotificationRow for a change of an event's spaces: no actor leads", () => {
  it('does not name the actor, who may be a platform admin', () => {
    const row = renderRow({
      id: 'n-sp2',
      type: 'event_pending_spaces',
      postId: 'asso-1',
      actorId: 'u1',
      actorName: 'ZoeAdminName',
      text: 'Gala',
      read: false,
      createdAt: new Date().toISOString(),
      meta: { reason: 'governor_changed' },
    });
    expect(row.textContent).not.toContain('ZoeAdminName');
    expect(row.textContent).toContain(m.notif_event_pending_spaces_text());
  });
});
