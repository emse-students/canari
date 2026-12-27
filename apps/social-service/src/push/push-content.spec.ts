import { Logger } from '@nestjs/common';
import { ACTIVITY_TARGET, socialDeepLink } from './push-target';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  mentionContent,
  replyContent,
  commentContent,
  reactionContent,
  reactionTypeToEmoji,
  formOpeningSoonContent,
  formOpenContent,
  formPaidOverCapacityContent,
  formPaidOverCapacityWaitlistedContent,
  formWaitlistPromotedContent,
  formWaitlistPromotedPaymentDueContent,
  lydiaPaymentsActiveContent,
  lydiaPaymentsPausedContent,
  lydiaRefundIssuedContent,
  delegationNoticeContent,
  bookingAddedContent,
  bookingCancelledContent,
  bookingReminderContent,
  eventReminderContent,
  bookingChangedContent,
  bookingNewContent,
  quietActivityContent,
  galleryNewPhotosContent,
  bookingRemovedContent,
  bookingOpenContent,
  eventOpenContent,
  bookingWithdrawnContent,
  eventProposedContent,
  eventValidatedContent,
  eventRejectedContent,
  eventUpdatedContent,
  eventDeletedContent,
  eventPendingContent,
  eventPendingCoorganiserContent,
  eventCoorganiserAcceptedContent,
  associationPostContent,
  followedPostContent,
  associationRepostContent,
  memberRepostContent,
  friendReactionContent,
  friendCommentContent,
  campusTrendContent,
  repostProposedContent,
  repostPersonalRequestedContent,
  coorganiseProposedContent,
  liveStartedContent,
  liveMentionContent,
  followRequestContent,
  followAcceptedContent,
  birthdayContent,
  liveCutContent,
  liveSuspendedContent,
  liveWithdrawnContent,
  liveReinstatedContent,
  adminAlumniDuplicateContent,
  alumniMergeDoneContent,
  communityNicknameReportContent,
  adminProfileCorrectionContent,
  adminReportContent,
  previewOf,
  markdownToPreviewText,
  publicMediaIconId,
  pushContentData,
  type PushContent,
} from './push-content';
import { PushService } from './push.service';

/**
 * The services do not know the recipient's language, so what they must send is WHAT the
 * notification is - never the sentence. What is pinned here is that seam: every builder emits a
 * key, and the payload carries the key and its data rather than only prose.
 *
 * The other half of the seam - that each key is spelled in all six native tables and handled by
 * all three native composers - is `frontend/src/lib/mobile/nativeStrings.test.ts`. Neither test can
 * see what the other checks, and a key with no resource fails no build: the phone would quietly
 * keep the server's compatibility wording, which is exactly the "one language for everyone" this
 * replaced, only now looking deliberate.
 */
describe('push content', () => {
  const ALL: [string, PushContent][] = [
    ['mention', mentionContent('Claire', 'hello')],
    ['reply', replyContent('Claire', 'hello')],
    ['comment', commentContent('Claire', 'hello')],
    ['reaction', reactionContent('Claire', '😂')],
    ['formOpeningSoon', formOpeningSoonContent()],
    ['formOpen', formOpenContent()],
    ['eventProposed', eventProposedContent('Claire', 'Soiree BDE')],
    ['eventValidated', eventValidatedContent('Claire', 'Soiree BDE')],
    ['eventRejected', eventRejectedContent('Claire', 'Soiree BDE')],
    ['eventUpdated', eventUpdatedContent('Claire', 'Soiree BDE')],
    ['eventDeleted', eventDeletedContent('Claire', 'Soiree BDE')],
    ['associationPost', associationPostContent('BDE', 'hello')],
    ['followedPost', followedPostContent('Claire', 'hello')],
    ['associationRepost', associationRepostContent('BDE', 'hello')],
    ['repostProposed', repostProposedContent('BDE', 'hello')],
    ['repostPersonalRequested', repostPersonalRequestedContent('BDE', 'hello')],
    ['coorganiseProposed', coorganiseProposedContent('BDE', 'Gala')],
    ['liveStarted', liveStartedContent('Claire', '')],
    ['liveMention', liveMentionContent('Claire', '')],
    ['followRequest', followRequestContent('Claire')],
    ['followAccepted', followAcceptedContent('Claire')],
    ['liveCut', liveCutContent()],
    ['liveSuspended', liveSuspendedContent()],
    ['liveWithdrawn', liveWithdrawnContent()],
    ['liveReinstated', liveReinstatedContent()],
  ];

  it.each(ALL)('%s carries a key, not only a sentence', (_name, content) => {
    expect(content.key).toMatch(/^[a-z_]+$/);
    const data = pushContentData(content);
    expect(data.contentKey).toBe(content.key);
    expect(typeof data.actorName).toBe('string');
    expect(typeof data.contentArg).toBe('string');
  });

  it('gives every kind its own key, so none can be rendered as another', () => {
    const keys = ALL.map(([, c]) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('puts the untranslatable pieces in data and nothing else', () => {
    // A name is a proper noun and the reaction is an emoji; neither is ever translated. The
    // author's own text is not translated either - it is what somebody typed.
    expect(pushContentData(reactionContent('Claire', '😂'))).toEqual({
      contentKey: 'social_reaction',
      actorName: 'Claire',
      contentArg: '😂',
    });
    expect(pushContentData(formOpenContent())).toEqual({
      contentKey: 'form_open',
      actorName: '',
      contentArg: '',
    });
  });

  it('a live mention names the writer, and the live title is the body, or the fixed sentence (owner, 2026-11-09)', () => {
    const titled = liveMentionContent('Claire', 'Gala');
    expect(pushContentData(titled)).toEqual({
      contentKey: 'social_live_mention',
      actorName: 'Claire',
      contentArg: 'Gala',
    });
    expect([titled.legacyTitle, titled.legacyBody]).toEqual([
      "Claire t'a mentionné dans un live",
      'Gala',
    ]);
    expect(liveMentionContent('Claire', '').legacyBody).toBe('Appuie pour rejoindre le live');
  });

  it("a live's title is the body of its push; without one, the fixed sentence (owner, 2026-11-07)", () => {
    const titled = liveStartedContent('BDE', "Soirée d'intégration");
    expect(pushContentData(titled)).toEqual({
      contentKey: 'social_live_started',
      actorName: 'BDE',
      contentArg: "Soirée d'intégration",
    });
    expect([titled.legacyTitle, titled.legacyBody]).toEqual([
      'BDE est en live',
      "Soirée d'intégration",
    ]);
    const plain = liveStartedContent('BDE', '');
    expect(pushContentData(plain).contentArg).toBe('');
    expect([plain.legacyTitle, plain.legacyBody]).toEqual([
      'BDE est en live',
      'Appuie pour regarder',
    ]);
  });

  it('still carries the old wording, for the clients that only read that', () => {
    // Removing these before the shim's date blanks the notification on every phone installed today.
    for (const [, content] of ALL) {
      expect(content.legacyTitle.length).toBeGreaterThan(0);
      expect(content.legacyBody.length).toBeGreaterThan(0);
    }
  });
});

describe('reactionTypeToEmoji', () => {
  it('turns every stored label into its emoji, so no push says "a réagi Marteau"', () => {
    expect(reactionTypeToEmoji('Marteau')).toBe('🔨');
    expect(reactionTypeToEmoji("J'aime")).toBe('❤️');
    expect(reactionTypeToEmoji('Énervé')).toBe('😠');
  });

  it('keeps an unknown type as its label rather than inventing a heart', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    expect(reactionTypeToEmoji('Nouveau')).toBe('Nouveau');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"Nouveau"'));
    warn.mockRestore();
  });

  it('keeps the list in step with the picker the app draws', () => {
    const source = readFileSync(
      resolve(__dirname, '../../../../frontend/src/lib/posts/reactions.ts'),
      'utf8'
    );
    const pairs = [...source.matchAll(/\{ type: ("[^"]+"|'[^']+'), emoji: '([^']+)' \}/g)].map(
      (m) => [m[1].slice(1, -1), m[2]]
    );
    expect(pairs.length).toBe(8);
    for (const [type, emoji] of pairs) expect(reactionTypeToEmoji(type)).toBe(emoji);
  });
});

describe('previewOf', () => {
  /**
   * The one piece of a push that is the USER's words rather than ours, so the only rule is that a
   * lock screen gets an opening and not a whole post. It was inline in the comment path and
   * became shared the day publications needed the same cut.
   */
  it('leaves a short text exactly as it was typed', () => {
    expect(previewOf('hello')).toBe('hello');
  });

  it('cuts a long text to the same length whatever it says', () => {
    // Ellipsed to the limit INCLUDING the ellipsis: a preview that grew by one character past the
    // bound when it was truncated would be longer than the text it replaced at the boundary.
    const cut = previewOf('x'.repeat(200));
    expect(cut).toHaveLength(60);
    expect(cut.endsWith('…')).toBe(true);
  });

  it('does not ellipse a text that exactly fits', () => {
    expect(previewOf('y'.repeat(60))).toBe('y'.repeat(60));
  });

  it('trims first, so surrounding blank lines do not spend the budget', () => {
    expect(previewOf('  hello\n\n')).toBe('hello');
  });

  it('counts a mention as a name, not as its 67-character token', () => {
    const token = `@[${'a'.repeat(64)}]`;
    // 6 + 12 + 30 = 48 visible characters: it fits whole, token included.
    expect(previewOf(`Merci ${token} ${'x'.repeat(29)}`)).toBe(`Merci ${token} ${'x'.repeat(29)}`);
  });

  it('never cuts through a mention - half of one is neither a name nor text', () => {
    const token = `@[${'a'.repeat(64)}]`;
    const cut = previewOf(`${'x'.repeat(50)} ${token} fin`);
    expect(cut).toBe(`${'x'.repeat(50)}…`);
  });

  it('gives an empty string for an empty post, rather than inventing a sentence', () => {
    // An images-only post has no text. The SENTENCE for that case belongs to the native table,
    // which is the one layer that knows the reader's language.
    expect(previewOf('')).toBe('');
    expect(previewOf('   ')).toBe('');
  });
});

/**
 * THE PICTURE IS NAMED BY AN ID, AND THAT IS WHAT MAKES IT SAFE TO PUT IN A PUSH.
 *
 * A push payload is composed here but arrives over a transport nobody owns, and a field naming a
 * LOCATION would let whoever writes one point a background service - the Android FCM service or the
 * iOS extension, both running before any app code - at any host, with the device's own network
 * identity. An id can only be concatenated into a route the device already knows. So what is pinned
 * here is not that the picture is right, it is that nothing but an id can ever leave.
 */
describe('publicMediaIconId', () => {
  it('takes the id column, which is what an association logo already is', () => {
    expect(publicMediaIconId('7f1e0a44-1111-2222-3333-444455556666')).toBe(
      '7f1e0a44-1111-2222-3333-444455556666'
    );
  });

  it('takes NO path, which is the whole reason this stopped reading logoUrl', () => {
    // These three ARE association logos as `logoUrl` stores them, and the middle one - a
    // re-uploaded logo, with the cache-buster the upload path appends - is what 40 of the 91
    // associations on production carry. Parsing it was how a member's FACE reached the push
    // instead of the logo, because the pattern that refused the query below refused this too.
    expect(publicMediaIconId('/api/media/public/7f1e0a44-1111')).toBeNull();
    expect(publicMediaIconId('/api/media/public/7f1e0a44-1111?v=1781257363644')).toBeNull();
    expect(publicMediaIconId('/api/media/abc')).toBeNull();
  });

  it('refuses a location, a traversal and a query - nothing but an id may leave', () => {
    // The security floor, unchanged and one level narrower: the device concatenates what comes
    // out of here into a route it already knows, so a separator of any kind is a refusal.
    expect(publicMediaIconId('https://example.invalid/abc')).toBeNull();
    expect(publicMediaIconId('//example.invalid/abc')).toBeNull();
    expect(publicMediaIconId('../../etc/passwd')).toBeNull();
    expect(publicMediaIconId('abc?redirect=https://example.invalid')).toBeNull();
    expect(publicMediaIconId('a'.repeat(65))).toBeNull();
  });

  it('gives nothing rather than a guess when there is no logo at all', () => {
    // An association with no logo draws initials. One production row, measured 2026-09-21.
    expect(publicMediaIconId(null)).toBeNull();
    expect(publicMediaIconId(undefined)).toBeNull();
    expect(publicMediaIconId('')).toBeNull();
    expect(publicMediaIconId('   ')).toBeNull();
  });
});

describe('the icon in the payload', () => {
  it('names a person through the authenticated avatar route', () => {
    const data = pushContentData(
      commentContent('Claire', 'nice post', { kind: 'user', userId: 'u-1' })
    );
    expect(data.iconUserId).toBe('u-1');
    expect(data.iconMediaId).toBeUndefined();
  });

  it('names an association logo through the public-media route', () => {
    const data = pushContentData(
      associationPostContent('BDA', 'Scene ouverte', { kind: 'publicMedia', mediaId: 'm-9' })
    );
    expect(data.iconMediaId).toBe('m-9');
    expect(data.iconUserId).toBeUndefined();
  });

  it('emits NEITHER key when the push has no picture', () => {
    // A form reminder has no actor. An empty string would be a present key with a falsy value, and
    // every native reader would then have to remember to test for it.
    const data = pushContentData(formOpenContent());
    expect('iconUserId' in data).toBe(false);
    expect('iconMediaId' in data).toBe(false);
  });
});

describe('PushService.notifyContent', () => {
  it('sends the key alongside the caller data and the legacy wording', async () => {
    process.env.INTERNAL_SECRET = 'test-secret';
    const service = new PushService();
    const sent: unknown[] = [];
    const fetchMock = jest.fn((_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return Promise.resolve({ ok: true, status: 200 } as Response);
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await service.notifyContent('user-1', commentContent('Claire', 'nice post'), {
      type: 'social',
      postId: 'p1',
    });

    expect(sent).toHaveLength(1);
    const payload = sent[0] as { title: string; body: string; data: Record<string, string> };
    expect(payload.data).toEqual({
      type: 'social',
      postId: 'p1',
      deepLink: 'fr.emse.canari://post/p1',
      contentKey: 'social_comment',
      actorName: 'Claire',
      contentArg: 'nice post',
    });
    // The compatibility half, unchanged for a client that reads only these.
    expect(payload.title).toBe('Claire a commenté');
    expect(payload.body).toBe('nice post');
  });
});

/**
 * THE SERVER'S SENTENCE AND THE PHONE'S SENTENCE ARE TWO COPIES OF ONE SENTENCE.
 *
 * `legacyTitle`/`legacyBody` are what a client too old to compose from a key is sent; the Android
 * resources are what every other client renders. They are the same sentence written twice, and
 * until 2026-09-09 nothing compared them - which let two divergences ship together in one feature.
 *
 * Both were read off the glass rather than caught here. The agenda's five pairs went into
 * `values/strings.xml` with their ACCENTS STRIPPED, and the loss changed the word: `valide` is an
 * adjective where `valide` with its acute is a participle, and the same for refuse and modifie. In
 * the same file the two FORM pairs were still English on the legacy side while the resource beside
 * them had been French for weeks, so exactly the oldest clients got the one language the app does
 * not speak. Neither is visible to a compiler, to `nativeStrings.test.ts` - which holds the two
 * RESOURCE files against each other and never sees this file - or to the tests above, which assert
 * that a key travels and never what it says.
 *
 * So this compares the pair. It is the rule this repository already states about any two copies of
 * one fact: derive it, or let a test compare them.
 */
describe('the legacy sentence and the Android resource say the same thing', () => {
  const STRINGS_FR = resolve(
    __dirname,
    '../../../../frontend/src-tauri/gen/android/app/src/main/res/values/strings.xml'
  );

  /** Android escapes an apostrophe and a quote with a backslash; this undoes exactly those.
   *  Two characters, not one: in a pattern a single backslash would escape the group instead. */
  const ANDROID_ESCAPE = new RegExp(String.fromCharCode(92, 92) + '([\'"])', 'g');

  /** Every `<string name="x">value</string>`, with those escapes undone. */
  function androidStrings(): Map<string, string> {
    const source = readFileSync(STRINGS_FR, 'utf8');
    const out = new Map<string, string>();
    for (const m of source.matchAll(/<string name="([^"]+)"\s*>([\s\S]*?)<\/string>/g)) {
      out.set(m[1], m[2].replace(ANDROID_ESCAPE, '$1'));
    }
    return out;
  }

  // Sentinels rather than plausible values: a name that could occur in a sentence would be
  // substituted inside the prose too, and the comparison would pass on a sentence nobody wrote.
  const ACTOR = '\u0001ACTOR\u0001';
  const ARG = '\u0001ARG\u0001';

  // EVERY placeholder collapses to one token, and the INDEX is deliberately not compared. The
  // four "the BDE did it" strings take the event title as their only argument, so it is the
  // FIRST there and the second in `proposed`, which names an actor before it - both correct, and
  // a test reading the first slot as "the actor" would fail all four for being right. What this
  // compares is the SENTENCE. That the arguments line up is a different contract, and it already
  // has a test: `nativeStrings.test.ts`, "keeps the same format arguments in both languages".
  const SLOT = '{}';
  const slot = (s: string) => s.split(ACTOR).join(SLOT).split(ARG).join(SLOT);
  const ANDROID_SLOT = new RegExp('%' + String.fromCharCode(92) + 'd[$]s', 'g');
  const androidSlot = (s: string) => s.replace(ANDROID_SLOT, SLOT);

  // The three social bodies are the author's OWN text when there is any, and that is data rather
  // than prose - so they are compared in the form the resource actually states, with no preview.
  const PAIRS: [string, PushContent][] = [
    ['social_mention', mentionContent(ACTOR, '')],
    ['social_reply', replyContent(ACTOR, '')],
    ['social_comment', commentContent(ACTOR, '')],
    ['social_reaction', reactionContent(ACTOR, ARG)],
    ['form_opening_soon', formOpeningSoonContent()],
    ['form_open', formOpenContent()],
    ['form_paid_over_capacity', formPaidOverCapacityContent(ARG)],
    ['form_paid_over_capacity_waitlisted', formPaidOverCapacityWaitlistedContent(ARG)],
    ['form_waitlist_promoted', formWaitlistPromotedContent()],
    ['form_waitlist_promoted_payment_due', formWaitlistPromotedPaymentDueContent()],
    ['lydia_payments_active', lydiaPaymentsActiveContent(ARG)],
    ['lydia_payments_paused', lydiaPaymentsPausedContent(ARG)],
    ['lydia_refund_issued', lydiaRefundIssuedContent(ARG)],
    ['delegation_revoked', delegationNoticeContent('revoked', ARG)],
    ['delegation_receiver_not_ready', delegationNoticeContent('receiver-not-ready', ARG)],
    ['delegation_resumed', delegationNoticeContent('resumed', ARG)],
    ['event_proposed', eventProposedContent(ACTOR, ARG)],
    ['event_validated', eventValidatedContent(ACTOR, ARG)],
    ['event_rejected', eventRejectedContent(ACTOR, ARG)],
    ['event_updated', eventUpdatedContent(ACTOR, ARG)],
    ['event_deleted', eventDeletedContent(ACTOR, ARG)],
    ['event_pending', eventPendingContent(ACTOR, ARG)],
    ['event_pending_coorganiser', eventPendingCoorganiserContent(ACTOR, ARG)],
    ['event_coorganiser_accepted', eventCoorganiserAcceptedContent(ACTOR, ARG)],
    ['social_association_post', associationPostContent(ACTOR, '')],
    ['social_followed_post', followedPostContent(ACTOR, '')],
    ['social_association_repost', associationRepostContent(ACTOR, '')],
    ['social_member_repost', memberRepostContent(ACTOR, '')],
    ['social_friend_reaction', friendReactionContent(ACTOR, '')],
    ['social_friend_comment', friendCommentContent(ACTOR, '')],
    // The title names the post's opening ("Suggestion : %1$s"); the body is a fixed sentence.
    ['social_campus_trend', campusTrendContent(ARG)],
    ['social_campus_trend_photo', campusTrendContent('', 'photo')],
    ['social_campus_trend_video', campusTrendContent('', 'video')],
    ['social_repost_proposed', repostProposedContent(ACTOR, '')],
    ['social_repost_personal_requested', repostPersonalRequestedContent(ACTOR, '')],
    ['social_coorganise_proposed', coorganiseProposedContent(ACTOR, '')],
    ['social_live_started', liveStartedContent(ACTOR, '')],
    ['social_live_mention', liveMentionContent(ACTOR, '')],
    ['social_follow_request', followRequestContent(ACTOR)],
    ['social_follow_accepted', followAcceptedContent(ACTOR)],
    ['social_birthday', birthdayContent(ACTOR)],
    ['social_live_cut', liveCutContent()],
    ['social_live_suspended', liveSuspendedContent()],
    ['social_live_withdrawn', liveWithdrawnContent()],
    ['social_live_reinstated', liveReinstatedContent()],
    ['social_admin_profile_correction', adminProfileCorrectionContent()],
    ['social_admin_report', adminReportContent()],
    ['social_admin_alumni_duplicate', adminAlumniDuplicateContent()],
    ['social_alumni_merge_done', alumniMergeDoneContent()],
    ['social_community_nickname_report', communityNicknameReportContent()],
    ['social_booking_cancelled', bookingCancelledContent(ACTOR, '')],
    ['social_booking_withdrawn', bookingWithdrawnContent(ACTOR, '')],
    ['social_booking_added', bookingAddedContent(ACTOR, '')],
    ['social_booking_reminder', bookingReminderContent('')],
    ['social_event_reminder', eventReminderContent('')],
    ['social_booking_changed', bookingChangedContent(ACTOR, '')],
    ['social_booking_removed', bookingRemovedContent(ACTOR, '')],
    ['social_booking_new', bookingNewContent(ACTOR, '')],
    ['social_quiet_activity', quietActivityContent()],
    ['social_gallery_new_photos', galleryNewPhotosContent()],
    ['social_booking_open', bookingOpenContent(ACTOR, '')],
    ['social_event_open', eventOpenContent(ACTOR, '')],
  ];

  /**
   * EVERY KEY IN THE UNION IS IN THE LIST ABOVE, and until 2026-09-10 nothing said so.
   *
   * The list was hand-maintained, so a key added to `PushContentKey` with a builder and no entry
   * here was compared against nothing - it would pass this whole block by being absent from it.
   * `nativeStrings.test.ts` reads the union from source for exactly this reason; this does the
   * same, and the two now fail on the same omission from opposite sides.
   */
  it('compares every key the union declares, with none left out of the list', () => {
    const source = readFileSync(resolve(__dirname, 'push-content.ts'), 'utf8');
    const union = source.match(/export type PushContentKey =([\s\S]*?);/);
    const declared = [...(union?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

    expect(declared.length).toBeGreaterThan(3);
    expect(declared.filter((key) => !PAIRS.some(([k]) => k === key))).toEqual([]);
  });

  /**
   * THE ONE PUSH STILL SENT IN FULL TO A WAKE-CAPABLE DEVICE: it is untraced, so chat-delivery stores no
   * envelope (an envelope row has a time). What leaves is therefore pinned VERBATIM here; a change of
   * these words, or a second untraced sender, must either stay this neutral or become a wake.
   */
  it('pins the untraced activity push to its exact neutral words, the only full push a wake device gets', () => {
    expect(quietActivityContent()).toEqual({
      key: 'social_quiet_activity',
      actorName: '',
      arg: '',
      legacyTitle: 'Nouvelle activité',
      legacyBody: "Ouvre l'app pour la voir.",
    });
  });

  it('says nothing of the matter: no VSS, report or referent word in the payload (owner, 2026-12-19)', () => {
    const content = quietActivityContent();
    const payload = JSON.stringify({
      ...pushContentData(content),
      title: content.legacyTitle,
      body: content.legacyBody,
      deepLink: socialDeepLink({ target: ACTIVITY_TARGET }),
      target: ACTIVITY_TARGET,
    });
    expect(payload).not.toMatch(/vss|report|referent|signal|dossier/i);
    expect(content.actorName).toBe('');
    expect(content.arg).toBe('');
  });

  it('has a resource for every key a builder emits', () => {
    const fr = androidStrings();
    const missing = PAIRS.flatMap(([key]) =>
      [`notif_${key}_title`, `notif_${key}_body`].filter((name) => !fr.has(name))
    );

    expect(missing).toEqual([]);
  });

  it.each(PAIRS)('%s reads the same on an old client and a current one', (key, content) => {
    const fr = androidStrings();

    // ONE assertion over both halves rather than two: `expect` takes no message under Jest, so
    // a label there is silently dropped, and the diff of a whole pair names the key by itself.
    expect({ title: slot(content.legacyTitle), body: slot(content.legacyBody) }).toEqual({
      title: androidSlot(fr.get(`notif_${key}_title`) ?? ''),
      body: androidSlot(fr.get(`notif_${key}_body`) ?? ''),
    });
  });

  // A campus trend naming a followed account who liked it (owner, 2026-11-10): one sentence per
  // count form, the device choosing by `contentCount` - the legacy body says the same, per form.
  it.each([
    [0, 'notif_social_campus_trend_liked_by'],
    [1, 'notif_social_campus_trend_liked_by_one'],
    [7, 'notif_social_campus_trend_liked_by_many'],
  ])('a trend liked by a followed account and %i others reads the same on both', (others, res) => {
    const fr = androidStrings();
    for (const media of [null, 'photo', 'video'] as const) {
      const content = campusTrendContent(media ? '' : ARG, media, { name: ACTOR, others });
      expect(content.actorName).toBe(ACTOR);
      expect(pushContentData(content).contentCount).toBe(String(others));
      expect(content.legacyBody).toBe(
        (fr.get(res) ?? '').replace('%1$s', ACTOR).replace('%2$d', String(others))
      );
    }
  });

  it('a trend that names nobody carries no count, and its fixed sentence', () => {
    const content = campusTrendContent(ARG);
    expect(content.actorName).toBe('');
    expect('contentCount' in pushContentData(content)).toBe(false);
  });
});

describe('markdownToPreviewText', () => {
  /**
   * A notification quoted a post's Markdown as written - `## Soirée **ce soir**` on a lock screen
   * and in the app's list (user, 2026-09-28). Each construct is removed by its SHAPE, never by
   * deleting the characters, which is what the cases at the end hold.
   */
  it.each([
    ['## Soirée **ce soir**', 'Soirée ce soir'],
    ['# Titre\n\nPremier paragraphe', 'Titre Premier paragraphe'],
    ['*italique* et _aussi_ et ~~barré~~', 'italique et aussi et barré'],
    ['__gras__ puis `code`', 'gras puis code'],
    ['> une citation', 'une citation'],
    ['- un\n- deux\n1. trois\n- [x] fait', 'un deux trois fait'],
    ['Voir [le site](https://canari.emse.fr/posts/1) ici', 'Voir le site ici'],
    ['![une affiche](https://x/y.png) Venez', 'une affiche Venez'],
    ['<https://canari.emse.fr>', 'https://canari.emse.fr'],
    ['---\nfin', 'fin'],
    ['```\nconst a = 1;\n```', 'const a = 1;'],
    ['| Jour | Heure |\n| --- | --- |\n| Lundi | 20h |', 'Jour - Heure Lundi - 20h'],
    ['\\*pas en italique\\*', '*pas en italique*'],
  ])('%j reads %j', (markdown, plain) => {
    expect(markdownToPreviewText(markdown)).toBe(plain);
  });

  it.each([
    ['Saint-Étienne, 20h-22h', 'Saint-Étienne, 20h-22h'],
    ['snake_case et 2*3*4', 'snake_case et 2*3*4'],
    ['A | B, rien de tabulaire', 'A | B, rien de tabulaire'],
    ['#hashtag sans espace', '#hashtag sans espace'],
  ])('leaves ordinary text alone: %j', (text, plain) => {
    expect(markdownToPreviewText(text)).toBe(plain);
  });

  it('keeps mention tokens, which the app resolves itself', () => {
    const token = `@[${'b'.repeat(64)}]`;
    expect(markdownToPreviewText(`**Bravo** ${token} !`)).toBe(`Bravo ${token} !`);
  });
});

describe('form reminders name who and what (owner, 2026-11-17)', () => {
  it('the opening push carries the association as the actor and the form title', () => {
    const content = formOpenContent({ formTitle: 'Gala', associationName: 'BDE' });
    expect(pushContentData(content)).toMatchObject({
      contentKey: 'form_open',
      actorName: 'BDE',
      contentArg: 'Gala',
    });
    expect(content.legacyTitle).toContain('BDE');
    expect(content.legacyBody).toContain('Gala');
  });

  it('carries the association logo as the picture when the subject has one', () => {
    const icon = { kind: 'publicMedia', mediaId: 'logo-1' } as const;
    expect(pushContentData(formOpenContent({ associationName: 'BDE', icon }))).toMatchObject({
      iconMediaId: 'logo-1',
    });
    expect(pushContentData(formOpeningSoonContent({ associationName: 'BDE', icon }))).toMatchObject(
      { iconMediaId: 'logo-1' }
    );
    expect(pushContentData(formOpenContent({ associationName: 'BDE' }))).not.toHaveProperty(
      'iconMediaId'
    );
  });

  it('the heads-up names them too, and reads as before for a form with neither', () => {
    const soon = formOpeningSoonContent({ formTitle: 'Gala', associationName: 'BDE' });
    expect(soon.legacyBody).toContain('Gala');
    expect(soon.actorName).toBe('BDE');
    expect(formOpeningSoonContent().legacyBody).toBe(
      'Un formulaire que tu suis ouvre dans 5 minutes !'
    );
    expect(formOpenContent().actorName).toBe('');
  });
});
