/// <reference types="jest" />

import {
  buildPushDataFields,
  buildApnsRequest,
  buildInternalApnsRequest,
  inlineProtoBudget,
  decideProtoCarriage,
  measureDataFields,
  measureApnsPayload,
  apnsFallbackBody,
  LONGEST_FALLBACK_LOCALE,
  FCM_DATA_LIMIT,
  IOS_NOTIFICATION_SOUND,
  POST_SOUND_CONTENT_KEYS,
  SOCIAL_SOUND_CONTENT_KEYS,
  PushMessageInput,
  buildWakeApnsRequest,
  buildWakeDataFields,
  buildWakeFrameAnswer,
  buildEnvelopeAnswer,
  buildInternalAndroidHalf,
  buildInternalApnsHalf,
  presentationOf,
  isInternalSilent,
  welcomeRequestPendingData,
  type EnvelopeContent,
  reactionCollapseId,
} from './push-payload';

/** The step-1 wake key every wake builder test names. */
const Q1KEY = { queuedMessageId: 'q-1' };

const baseInput: PushMessageInput = {
  groupId: 'group-1',
  queuedMessageId: 'queued-9',
  senderId: 'user-sender',
  senderName: 'Alice',
  groupName: 'Asso BDE',
  proto: 'AAEC',
  silent: false,
  isWelcome: false,
  createdAt: '2026-06-17T10:00:00.000Z',
};

describe('decideProtoCarriage: a typed outcome per packet kind', () => {
  it('inlines a message that fits', () => {
    const c = decideProtoCarriage({ ...baseInput }, 'AAEC');
    expect(c).toMatchObject({ kind: 'inlined', proto: 'AAEC', bytes: 4 });
  });

  it('carries a frame too long to fit even beside empty names by reference - a long text, expected', () => {
    // A signed frame is ~360 B (raw) longer than before (mls-core/tests/authored_frames.rs), so a
    // long text crossing the budget is the frame's own size, not the fixed fields growing.
    const c = decideProtoCarriage({ ...baseInput }, 'A'.repeat(100_000));
    expect(c).toMatchObject({ kind: 'long-frame', proto: '' });
  });

  it('accuses the fixed fields only when the frame would have fit beside empty names', () => {
    const longNames = {
      ...baseInput,
      senderName: 'S'.repeat(1500),
      groupName: 'G'.repeat(1500),
    };
    const bare = inlineProtoBudget({ ...baseInput, senderName: '', groupName: '' });
    const c = decideProtoCarriage(longNames, 'A'.repeat(bare));
    expect(c).toMatchObject({ kind: 'over-budget', proto: '' });
  });

  it('carries a first-contact welcome (4608 B) by reference, never inlined', () => {
    const c = decideProtoCarriage({ ...baseInput, isWelcome: true }, 'A'.repeat(4608));
    expect(c).toMatchObject({ kind: 'by-reference', proto: '', bytes: 4608 });
    expect(c.budget).toBeLessThan(4608);
  });

  it('carries even a small welcome by reference: the client always fetches the ratchet tree', () => {
    const c = decideProtoCarriage({ ...baseInput, isWelcome: true }, 'AAEC');
    expect(c.kind).toBe('by-reference');
  });

  it('keeps the data map under the FCM limit for a welcome', () => {
    const input = { ...baseInput, isWelcome: true };
    const c = decideProtoCarriage(input, 'A'.repeat(4608));
    expect(measureDataFields(buildPushDataFields({ ...input, proto: c.proto }))).toBeLessThan(
      FCM_DATA_LIMIT
    );
  });

  it('names a welcome as the reason it is carried by reference', () => {
    const c = decideProtoCarriage({ ...baseInput, isWelcome: true }, 'AAEC');
    expect(c).toMatchObject({ kind: 'by-reference', reason: 'welcome' });
  });

  // A Graine seed bundle is routinely kilobytes - a history answer is up to a 255 KiB page - so a
  // key-distribution frame over the inline budget is ordinary, not the fixed fields growing. It was
  // reported `over-budget` at warn for every multi-seed answer to an offline device.
  it('carries key material over the budget by reference, never as over-budget', () => {
    const input = { ...baseInput, silent: true, isKeyDistribution: true };
    const c = decideProtoCarriage(input, 'A'.repeat(100_000));
    expect(c).toMatchObject({ kind: 'by-reference', reason: 'key-material', proto: '' });
  });

  it('still inlines key material that fits, which the native mirror reads seeds from', () => {
    const input = { ...baseInput, silent: true, isKeyDistribution: true };
    expect(decideProtoCarriage(input, 'AAEC')).toMatchObject({ kind: 'inlined', proto: 'AAEC' });
  });

  it('keeps accusing an over-budget frame when the server could not say it was key material', () => {
    // A frame that would have fit beside empty names, so only the key-material excuse could
    // spare it the accusation - and an unclassified frame is not given that excuse.
    const input = {
      ...baseInput,
      isKeyDistribution: undefined,
      senderName: 'S'.repeat(1500),
      groupName: 'G'.repeat(1500),
    };
    const bare = inlineProtoBudget({ ...input, senderName: '', groupName: '' });
    expect(decideProtoCarriage(input, 'A'.repeat(bare)).kind).toBe('over-budget');
  });

  it('reports nothing to carry as empty', () => {
    expect(decideProtoCarriage({ ...baseInput }, '').kind).toBe('empty');
  });
});

describe('buildPushDataFields', () => {
  it('serialises every value as a string (FCM requirement)', () => {
    const data = buildPushDataFields(baseInput);
    expect(data).toEqual({
      type: 'message',
      groupId: 'group-1',
      queuedMessageId: 'queued-9',
      senderId: 'user-sender',
      senderName: 'Alice',
      groupName: 'Asso BDE',
      proto: 'AAEC',
      silent: 'false',
      isWelcome: 'false',
      createdAt: '2026-06-17T10:00:00.000Z',
    });
    for (const v of Object.values(data)) expect(typeof v).toBe('string');
  });

  it('maps booleans to "true"/"false"', () => {
    const data = buildPushDataFields({
      ...baseInput,
      silent: true,
      isWelcome: true,
    });
    expect(data.silent).toBe('true');
    expect(data.isWelcome).toBe('true');
  });
});

/**
 * THE KIND OF CONVERSATION IS ITS OWN ANSWER, AND `groupName` WAS NEVER ABLE TO GIVE IT.
 *
 * Every reader used to test `groupName` for emptiness, which reads a DM, a group nobody named and
 * a group row the server could not fetch as the same thing. Production said the middle state is a
 * third of all groups. These pin the three, including the one that is an ABSENT key rather than a
 * false one: saying nothing and saying "DM" are different sentences, and a reader must be able to
 * tell them apart.
 */
describe('buildPushDataFields - the conversation kind, which used to be guessed from a name', () => {
  it('says so for a group', () => {
    expect(buildPushDataFields({ ...baseInput, isGroup: true }).isGroup).toBe('true');
  });

  it('says so for a DM, rather than leaving it to be inferred from an empty name', () => {
    expect(buildPushDataFields({ ...baseInput, groupName: '', isGroup: false }).isGroup).toBe(
      'false'
    );
  });

  it('SAYS SO FOR A GROUP NOBODY NAMED - the state that used to read as a DM', () => {
    const data = buildPushDataFields({ ...baseInput, groupName: '', isGroup: true });
    expect(data.groupName).toBe('');
    expect(data.isGroup).toBe('true');
  });

  it('OMITS THE KEY when the server could not read the row - absent is not false', () => {
    const data = buildPushDataFields({ ...baseInput, isGroup: undefined });
    expect('isGroup' in data).toBe(false);
  });

  it('costs the ciphertext exactly what it takes, because the budget is measured not guessed', () => {
    const withKind = inlineProtoBudget({ ...baseInput, isGroup: true });
    const without = inlineProtoBudget({ ...baseInput, isGroup: undefined });
    // 'isGroup' (7) + 'true' (4) in the data map; the APNs side carries it too, so the budget is
    // whichever of the two is larger - the point is that it MOVED, and by a bounded amount.
    expect(without - withKind).toBeGreaterThan(0);
    expect(without - withKind).toBeLessThan(40);
  });
});

/**
 * THE FRAME KIND, which `silent` cannot carry.
 *
 * `silent: 'true'` covers a read receipt, a self-read dismissal and a Graine seed alike, so the
 * Android service either drops all three - and a device shut when a session was minted never gets
 * its seed, leaving every message of that session showing the generic text - or decrypts all
 * three, paying an MLS load and the state lock for frames with nothing to say. The server already
 * knows which is which: a distribution group's log carries seeds and nothing else.
 */
describe('buildPushDataFields - a silent frame that has something to say', () => {
  it('names a key-distribution group, so a silent frame from it is worth opening', () => {
    const data = buildPushDataFields({ ...baseInput, silent: true, isKeyDistribution: true });
    expect(data.silent).toBe('true');
    expect(data.isKeyDistribution).toBe('true');
  });

  it('names an ordinary conversation, so its silent frames stay unopened', () => {
    expect(
      buildPushDataFields({ ...baseInput, silent: true, isKeyDistribution: false })
        .isKeyDistribution
    ).toBe('false');
  });

  it('OMITS THE KEY when the server could not read the row - absent is not false', () => {
    expect('isKeyDistribution' in buildPushDataFields(baseInput)).toBe(false);
  });
});

describe('buildPushDataFields - what a silent frame does NOT say to Google', () => {
  /**
   * `senderName` and `groupName` are the only unbounded USER TEXT in the payload - a real person's
   * display name and a conversation's title - and the payload is cleartext to FCM, and to APNs for
   * an iOS token. A silent frame draws nothing, so nothing reads them: the Android service returns
   * before any notification is built, and the iOS NSE is not even woken (it runs on
   * `mutable-content: 1` alerts, and every silent frame is `content-available: 1`). They were sent
   * on every frame regardless, and at least 28% of queued frames are commits alone.
   */
  it('carries neither display name on a silent frame', () => {
    const data = buildPushDataFields({ ...baseInput, silent: true });
    expect('senderName' in data).toBe(false);
    expect('groupName' in data).toBe(false);
  });

  it('still carries the three fields the silent path actually decides on', () => {
    const data = buildPushDataFields({ ...baseInput, silent: true });
    expect(data).toMatchObject({ groupId: 'group-1', senderId: 'user-sender', silent: 'true' });
  });

  it('carries both names on a visible frame, which is what draws the banner', () => {
    const data = buildPushDataFields(baseInput);
    expect(data).toMatchObject({ senderName: 'Alice', groupName: 'Asso BDE' });
  });

  it('spends no byte on a name a silent frame will not send, so the ciphertext gets them', () => {
    const shortNames = { ...baseInput, silent: true, senderName: 'A', groupName: 'B' };
    const longNames = {
      ...baseInput,
      silent: true,
      senderName: 'A'.repeat(300),
      groupName: 'B'.repeat(300),
    };
    expect(inlineProtoBudget(longNames)).toBe(inlineProtoBudget(shortNames));
    expect(inlineProtoBudget({ ...longNames, silent: false })).toBeLessThan(
      inlineProtoBudget(longNames)
    );
  });

  it('keeps them out of the APNs payload too, which is the half Apple reads', () => {
    const input = { ...baseInput, silent: true };
    const payload = buildApnsRequest(input, buildPushDataFields(input)).payload;
    expect(JSON.stringify(payload)).not.toContain('Alice');
    expect(JSON.stringify(payload)).not.toContain('Asso BDE');
  });
});

describe('a conversation set to mentions - the device decides, the server only says so', () => {
  it('carries notifLevel=mentions on a visible frame', () => {
    expect(buildPushDataFields({ ...baseInput, mentionsOnly: true }).notifLevel).toBe('mentions');
  });

  it('carries no notifLevel at the ordinary level, so the frame costs no byte more', () => {
    expect(buildPushDataFields({ ...baseInput }).notifLevel).toBeUndefined();
    expect(buildPushDataFields({ ...baseInput, mentionsOnly: false }).notifLevel).toBeUndefined();
  });

  it('never carries it on a silent frame, which draws nothing anyway', () => {
    const data = buildPushDataFields({ ...baseInput, silent: true, mentionsOnly: true });
    expect(data.notifLevel).toBeUndefined();
  });

  it('leaves APNs quiet - passive, no sound - so only the extension can make it ring', () => {
    const input = { ...baseInput, mentionsOnly: true };
    const aps = buildApnsRequest(input, buildPushDataFields(input)).payload.aps;
    expect(aps['interruption-level']).toBe('passive');
    expect(aps.sound).toBeUndefined();
    expect(aps['mutable-content']).toBe(1);
  });

  it('rings an ordinary visible frame with the palette-A message trill', () => {
    const aps = buildApnsRequest(baseInput, buildPushDataFields(baseInput)).payload.aps;
    expect(aps.sound).toBe(IOS_NOTIFICATION_SOUND.message);
    expect(aps['interruption-level']).toBeUndefined();
  });

  it('sizes the ciphertext budget with the extra field counted', () => {
    expect(inlineProtoBudget({ ...baseInput, mentionsOnly: true })).toBeLessThan(
      inlineProtoBudget(baseInput)
    );
  });
});

describe('buildApnsRequest', () => {
  it('builds a mutable-content alert for visible messages', () => {
    const data = buildPushDataFields(baseInput);
    const req = buildApnsRequest(baseInput, data);

    expect(req.pushType).toBe('alert');
    expect(req.priority).toBe(10);
    const aps = req.payload.aps as Record<string, unknown>;
    expect(aps['mutable-content']).toBe(1);
    expect(aps['thread-id']).toBe('group-1');
    expect((aps.alert as { title: string }).title).toBe('Alice');
    // Custom keys are siblings of aps so the NSE can read them.
    expect(req.payload.queuedMessageId).toBe('queued-9');
    expect(req.payload.proto).toBe('AAEC');
  });

  it('falls back to the group name then "Canari" for the alert title', () => {
    const noSender = buildApnsRequest(
      { ...baseInput, senderName: '' },
      buildPushDataFields({ ...baseInput, senderName: '' })
    );
    expect(
      (
        (noSender.payload.aps as Record<string, unknown>).alert as {
          title: string;
        }
      ).title
    ).toBe('Asso BDE');

    const anonymous = buildApnsRequest(
      { ...baseInput, senderName: '', groupName: '' },
      buildPushDataFields({ ...baseInput, senderName: '', groupName: '' })
    );
    expect(
      (
        (anonymous.payload.aps as Record<string, unknown>).alert as {
          title: string;
        }
      ).title
    ).toBe('Canari');
  });

  it('builds a silent background push with no alert', () => {
    const input = { ...baseInput, silent: true };
    const req = buildApnsRequest(input, buildPushDataFields(input));

    expect(req.pushType).toBe('background');
    expect(req.priority).toBe(5);
    const aps = req.payload.aps as Record<string, unknown>;
    expect(aps['content-available']).toBe(1);
    expect(aps.alert).toBeUndefined();
  });
});

describe('buildInternalApnsRequest', () => {
  it('keeps deepLink a top-level key of the payload, where the iOS tap handler reads it', () => {
    // The tap handler opens `userInfo["deepLink"]` and derives nothing from postId or formId, so a
    // link the server wrote must survive into the APNs payload next to `aps`, never nested.
    const deepLink = 'fr.emse.canari://post/post-7';
    const req = buildInternalApnsRequest('Asso', 'A new post', {
      type: 'association_post',
      postId: 'post-7',
      deepLink,
    });
    expect(req.payload.deepLink).toBe(deepLink);
    expect((req.payload.aps as Record<string, unknown>).deepLink).toBeUndefined();
  });

  it('builds a mutable-content alert for an encrypted channel message', () => {
    const data = {
      type: 'channel',
      channelId: 'chan-42',
      channelName: 'general',
      keyVersion: '3',
      ciphertext: 'Q0lQSA==',
      nonce: 'Tk9OQ0U=',
      senderId: 'user-sender',
    };
    const req = buildInternalApnsRequest('general', '', data);

    expect(req.pushType).toBe('alert');
    expect(req.priority).toBe(10);
    const aps = req.payload.aps as Record<string, unknown>;
    expect(aps['mutable-content']).toBe(1);
    // Per-conversation grouping keyed on the channel.
    expect(aps['thread-id']).toBe('channel_chan-42');
    expect((aps.alert as { title: string; body: string }).body).toBe('Nouveau message');
    // The NSE reads the ciphertext from the payload (FCM does not merge the data map in).
    expect(req.payload.ciphertext).toBe('Q0lQSA==');
    expect(req.payload.nonce).toBe('Tk9OQ0U=');
  });

  it('builds a silent background push for a channel_read receipt', () => {
    const req = buildInternalApnsRequest('general', '', {
      type: 'channel_read',
      channelId: 'chan-42',
    });

    expect(req.pushType).toBe('background');
    expect(req.priority).toBe(5);
    const aps = req.payload.aps as Record<string, unknown>;
    expect(aps['content-available']).toBe(1);
    expect(aps.alert).toBeUndefined();
    expect(aps['mutable-content']).toBeUndefined();
  });

  it('honours an explicit silent flag', () => {
    const req = buildInternalApnsRequest('Canari', 'x', { type: 'social', silent: 'true' });
    expect(req.pushType).toBe('background');
    expect((req.payload.aps as Record<string, unknown>)['content-available']).toBe(1);
  });

  it('uses a per-kind thread and preserves the given body for social / form pushes', () => {
    const social = buildInternalApnsRequest('BDE', 'Nouveau post', { type: 'social' });
    expect((social.payload.aps as Record<string, unknown>)['thread-id']).toBe('canari_social');
    expect(((social.payload.aps as Record<string, unknown>).alert as { body: string }).body).toBe(
      'Nouveau post'
    );

    const form = buildInternalApnsRequest('Sondage', '', { type: 'form_reminder' });
    expect((form.payload.aps as Record<string, unknown>)['thread-id']).toBe('canari_forms');
  });

  it("collapses a post's comments and reactions into ONE notification: thread and apns-collapse-id (owner, 2026-11-14)", () => {
    const activity = (postId: string, contentKey: string, extra: Record<string, string> = {}) =>
      buildInternalApnsRequest('x', 'y', {
        type: 'social',
        contentKey,
        postId,
        collapseId: `post_activity_${postId}`,
        ...extra,
      });
    const aps = (r: ReturnType<typeof activity>) => r.payload.aps as Record<string, unknown>;
    const reaction = activity('p1', 'social_reaction');
    const comment = activity('p1', 'social_comment', { commentId: 'c1' });
    // One identity for the post, whatever the kind; another post is another notification.
    expect(aps(reaction)['thread-id']).toBe('post_activity_p1');
    expect(aps(comment)['thread-id']).toBe('post_activity_p1');
    expect(reaction.collapseId).toBe('post_activity_p1');
    expect(comment.collapseId).toBe('post_activity_p1');
    expect(activity('p2', 'social_comment').collapseId).toBe('post_activity_p2');
    // An ALERT rings as every social push does.
    expect(aps(comment).sound).toBe(IOS_NOTIFICATION_SOUND.comment);
    expect(aps(comment)['interruption-level']).toBeUndefined();
    // A QUIET update replaces it with no sound, filed passively, and says so to a wake too.
    const quiet = activity('p1', 'social_comment', { quiet: 'true' });
    expect(aps(quiet).sound).toBeUndefined();
    expect(aps(quiet)['interruption-level']).toBe('passive');
    expect(quiet.pushType).toBe('alert');
    expect(quiet.collapseId).toBe('post_activity_p1');
    expect(presentationOf(quiet)).toEqual({
      title: 'x',
      body: 'y',
      threadId: 'post_activity_p1',
      interruptionLevel: 'passive',
    });
    // A push with no identity keeps the coarse thread and no collapse id.
    const plain = buildInternalApnsRequest('x', 'y', {
      type: 'social',
      contentKey: 'social_mention',
    });
    expect(aps(plain)['thread-id']).toBe('canari_social');
    expect(plain.collapseId).toBeUndefined();
    // An identity APNs would refuse (over 64 bytes) is not sent as a header.
    expect(activity('p'.repeat(60), 'social_comment').collapseId).toBeUndefined();
  });

  it('names the palette-A trill Android files the same push under, and no sound where Android is silent', () => {
    const sound = (data: Record<string, string>) =>
      (buildInternalApnsRequest('t', 'b', data).payload.aps as Record<string, unknown>).sound;
    // A salon message: mention when the server computed it names this recipient (canari_mentions_v3).
    expect(sound({ type: 'channel', channelId: 'c1', mentioned: 'true' })).toBe(
      IOS_NOTIFICATION_SOUND.mention
    );
    expect(sound({ type: 'channel', channelId: 'c1', mentioned: 'false' })).toBe(
      IOS_NOTIFICATION_SOUND.message
    );
    // A reaction to one of my messages (canari_reactions_v3).
    expect(sound({ type: 'social', reaction: 'true', groupId: 'g1' })).toBe(
      IOS_NOTIFICATION_SOUND.reaction
    );
    // A comment, a reply or a mention in a comment names its comment: the "comment" sound.
    expect(
      sound({ type: 'social', contentKey: 'social_comment', postId: 'p1', commentId: 'c1' })
    ).toBe(IOS_NOTIFICATION_SOUND.comment);
    // A form or a booking notice: the "confirm" sound.
    expect(sound({ type: 'form_reminder', formId: 'f1' })).toBe(IOS_NOTIFICATION_SOUND.confirm);
    // A new post or repost: the "post" song; a reaction to a post, a follower, a trend: the pips.
    for (const contentKey of POST_SOUND_CONTENT_KEYS) {
      expect(sound({ type: 'social', contentKey, postId: 'p1' })).toBe(IOS_NOTIFICATION_SOUND.post);
    }
    for (const contentKey of SOCIAL_SOUND_CONTENT_KEYS) {
      expect(sound({ type: 'social', contentKey, postId: 'p1' })).toBe(
        IOS_NOTIFICATION_SOUND.social
      );
    }
    // A comment key still wins over the post keys (a friend's comment carries its commentId).
    expect(
      sound({ type: 'social', contentKey: 'social_friend_comment', postId: 'p1', commentId: 'c1' })
    ).toBe(IOS_NOTIFICATION_SOUND.comment);
    // A QUIET post or reaction update has no sound either, whatever its house sound would be.
    for (const contentKey of ['social_association_post', 'social_reaction']) {
      const quietAps = buildInternalApnsRequest('t', 'b', {
        type: 'social',
        contentKey,
        postId: 'p1',
        quiet: 'true',
      }).payload.aps as Record<string, unknown>;
      expect(quietAps).not.toHaveProperty('sound');
      expect(quietAps['interruption-level']).toBe('passive');
    }
    // The agenda, a live, a birthday, a booking are SILENT on Android (canari_social) and so
    // here: the `sound` key is absent (never "default"), the banner still shows (owner, 2026-12-13).
    for (const contentKey of [
      'social_birthday',
      'social_event_open',
      'social_repost_proposed',
      'social_live_started',
      'social_booking_open',
      'agenda_event',
      'live_started',
      'minesweeper_win',
    ]) {
      const aps = buildInternalApnsRequest('t', 'b', { type: 'social', contentKey, postId: 'p1' })
        .payload.aps as Record<string, unknown>;
      expect(aps).not.toHaveProperty('sound');
      expect(aps.alert).toBeDefined();
    }
  });
});

describe('the fallback body, the one sentence this server still composes', () => {
  const bodyOf = (locale?: string | null) =>
    (
      (
        buildApnsRequest(baseInput, buildPushDataFields(baseInput), locale).payload.aps as Record<
          string,
          unknown
        >
      ).alert as { body: string }
    ).body;

  it('writes the language the device told us', () => {
    expect(bodyOf('fr')).toBe('Nouveau message');
    expect(bodyOf('en')).toBe('New message');
  });

  it('reads a device that told us nothing as the base locale', () => {
    // Every row registered before the column existed, and every client that has not learned to
    // send it. Null is "not told", which is not the same fact as "told us something unknown" -
    // both land on the base locale, and neither may throw.
    expect(bodyOf(undefined)).toBe('Nouveau message');
    expect(bodyOf(null)).toBe('Nouveau message');
    expect(bodyOf('')).toBe('Nouveau message');
  });

  it('accepts a regional tag and a case this server did not write', () => {
    // The column is bounded, not validated: refusing a registration over a language tag would cost
    // the device every notification to spare it one word.
    expect(apnsFallbackBody('fr-FR')).toBe('Nouveau message');
    expect(apnsFallbackBody('EN')).toBe('New message');
    expect(apnsFallbackBody('de')).toBe('Nouveau message');
  });

  it('names the longest language rather than assuming which one it is', () => {
    // The budget below is sized on this. A literal here would be a copy of the table and would
    // drift the first time a language is added.
    expect(apnsFallbackBody(LONGEST_FALLBACK_LOCALE)).toBe('Nouveau message');
  });
});

describe('the budget is one number for devices that read different languages', () => {
  it('admits no ciphertext that a shorter-language payload would then exceed', () => {
    // THE INVARIANT THE PER-DEVICE BODY COULD HAVE BROKEN. One budget is computed, one ciphertext
    // is chosen from it, and the payload is then built per device: every language must therefore
    // produce a payload no larger than the one the budget measured.
    const budget = inlineProtoBudget(baseInput);
    const filled = { ...baseInput, proto: 'A'.repeat(budget) };
    const data = buildPushDataFields(filled);
    for (const locale of ['fr', 'en', undefined, 'de']) {
      expect(
        measureApnsPayload(buildApnsRequest(filled, data, locale).payload)
      ).toBeLessThanOrEqual(FCM_DATA_LIMIT);
    }
  });

  it('does not depend on which device is asking', () => {
    // `inlineProtoBudget` takes no locale on purpose: it is computed once per message, before any
    // token is looked at.
    expect(inlineProtoBudget(baseInput)).toBe(inlineProtoBudget({ ...baseInput }));
  });
});

describe('the inline-proto budget', () => {
  /** The shapes production actually carries, which the old 3 500 constant did not account for. */
  const realistic: PushMessageInput = {
    ...baseInput,
    groupId: '00000000-0000-4000-8000-000000000001',
    queuedMessageId: 'c1f0a2b3-4d5e-6f70-8192-a3b4c5d6e7f8',
    senderId: 'd82cd226e4a94b1f8c3d5e6f70819a2b3c4d5e6f708192a3b4c5d6e7f8091a2b',
    senderName: 'Jolan Boudin',
    groupName: 'GRP5-mt5rospko89-R',
    createdAt: '2026-08-29T13:11:07.482Z',
  };

  it('counts the keys, not only the values', () => {
    // 'silent' + 'false' is eleven bytes, and FCM charges for both halves.
    expect(measureDataFields({ silent: 'false' })).toBe(11);
  });

  it('is tighter than the data map alone, because the APNs framing costs more', () => {
    const empty = { ...realistic, proto: '' };
    const dataBytes = measureDataFields(buildPushDataFields(empty));
    const apnsBytes = measureApnsPayload(
      buildApnsRequest(empty, buildPushDataFields(empty)).payload
    );
    expect(apnsBytes).toBeGreaterThan(dataBytes);
    expect(inlineProtoBudget(realistic)).toBe(FCM_DATA_LIMIT - apnsBytes);
  });

  it('shrinks by exactly what a longer group name costs', () => {
    const short = inlineProtoBudget({ ...realistic, groupName: 'BDE' });
    const long = inlineProtoBudget({ ...realistic, groupName: 'BDE'.padEnd(203, 'x') });
    expect(short - long).toBe(200);
  });

  it('lands BOTH representations on the limit once the proto fills the budget', () => {
    const filled = { ...realistic, proto: 'A'.repeat(inlineProtoBudget(realistic)) };
    const fields = buildPushDataFields(filled);
    expect(measureDataFields(fields)).toBeLessThanOrEqual(FCM_DATA_LIMIT);
    expect(measureApnsPayload(buildApnsRequest(filled, fields).payload)).toBe(FCM_DATA_LIMIT);
  });

  it('refuses to inline anything when unbounded user text has already eaten the budget', () => {
    // senderName and groupName are display names: nothing upstream caps them.
    expect(
      inlineProtoBudget({
        ...realistic,
        senderName: 'e'.repeat(2_000),
        groupName: 'g'.repeat(2_000),
      })
    ).toBeLessThan(0);
  });

  it('THE REFUSAL: the two representations TOGETHER blow the limit that each alone respects', () => {
    // What the old code sent in a single message - `data` plus an `apns` payload spreading the
    // same fields - for a proto the old 3 500 constant passed. Ten refusals in one run, twice.
    const filled = { ...realistic, proto: 'A'.repeat(3_500) };
    const fields = buildPushDataFields(filled);
    const dataBytes = measureDataFields(fields);
    const apnsBytes = measureApnsPayload(buildApnsRequest(filled, fields).payload);
    expect(dataBytes).toBeLessThan(FCM_DATA_LIMIT);
    expect(dataBytes + apnsBytes).toBeGreaterThan(FCM_DATA_LIMIT);
  });
});

describe('buildWakeApnsRequest', () => {
  it('keeps a mentions frame passive and soundless, and names nothing', () => {
    const request = buildWakeApnsRequest(Q1KEY, false, true, 'en');
    expect(request.payload).toEqual({
      aps: {
        'mutable-content': 1,
        alert: { title: 'Canari', body: 'New message' },
        'interruption-level': 'passive',
      },
      type: 'wake',
      queuedMessageId: 'q-1',
      silent: 'false',
      notifLevel: 'mentions',
    });
    expect(request.pushType).toBe('alert');
  });

  it('plays the message trill on an ordinary frame', () => {
    const aps = buildWakeApnsRequest(Q1KEY, false, false, 'fr').payload.aps;
    expect(aps.sound).toBe(IOS_NOTIFICATION_SOUND.message);
    expect(aps['interruption-level']).toBeUndefined();
  });
});

describe('buildWakeDataFields', () => {
  it('says mentions for a visible frame of a mentions-only conversation, and nothing else', () => {
    expect(buildWakeDataFields(Q1KEY, false, true)).toEqual({
      type: 'wake',
      queuedMessageId: 'q-1',
      silent: 'false',
      notifLevel: 'mentions',
    });
    expect(buildWakeDataFields(Q1KEY, false, false)).toEqual({
      type: 'wake',
      queuedMessageId: 'q-1',
      silent: 'false',
    });
  });

  it('drops the level from a silent frame, as the full map does', () => {
    expect(buildWakeDataFields(Q1KEY, true, true)).toEqual({
      type: 'wake',
      queuedMessageId: 'q-1',
      silent: 'true',
    });
  });
});

describe('the envelope wake key', () => {
  it('names the envelope and nothing else, with the same sound as every wake', () => {
    expect(buildWakeDataFields({ envelopeId: 'e-1' }, false, false)).toEqual({
      type: 'wake',
      envelopeId: 'e-1',
      silent: 'false',
    });
    const request = buildWakeApnsRequest({ envelopeId: 'e-1' }, false, false, 'fr');
    expect(request.payload.aps['thread-id']).toBeUndefined();
    expect(request.payload.aps.sound).toBe(IOS_NOTIFICATION_SOUND.message);
  });
});

/**
 * WP-W3's gate: what an envelope answers is the same key/value set the full push would have handed
 * the same platform, and its presentation is what that push's `aps` said
 * (docs/wiki/protocols/content-free-push.md section 10).
 */
describe('buildEnvelopeAnswer - the same push as the full one', () => {
  const cases: Array<[string, EnvelopeContent]> = [
    [
      'a salon message with its inline group',
      {
        title: 'BDE - #general',
        body: '',
        data: {
          type: 'channel',
          channelId: 'c-1',
          channelName: 'general',
          workspaceName: 'BDE',
          senderId: 'u-2',
          mentioned: 'true',
          nonce: 'n',
        },
        inline: { ciphertext: 'CIPHER', signature: 'SIG', seedFrame: 'SEED', seedGroupId: 'g-k' },
      },
    ],
    [
      'a social comment',
      {
        title: 'Alice',
        body: 'Alice a commenté : bonjour',
        data: {
          type: 'social',
          contentKey: 'social_comment',
          actorName: 'Alice',
          contentArg: 'bonjour',
          postId: 'p-1',
        },
        inline: {},
      },
    ],
    [
      'a chat reaction',
      {
        title: 'Alice',
        body: 'Alice a réagi',
        data: { type: 'social', reaction: 'true', groupId: 'g-1', emoji: 'x', senderId: 'u-2' },
        inline: {},
      },
    ],
    [
      'a salon read',
      {
        title: 'general',
        body: '',
        data: { type: 'channel_read', channelId: 'c-1', workspaceId: 'w-1', senderId: 'u-1' },
        inline: {},
      },
    ],
    [
      'a join ask',
      {
        title: 'Bob',
        body: 'Bob veut rejoindre Groupe',
        data: {
          type: 'social',
          contentKey: 'chat_join_ask',
          actorName: 'Bob',
          contentArg: 'Groupe',
          groupId: 'g-1',
          senderId: 'u-3',
        },
        inline: {},
      },
    ],
  ];

  it.each(cases)('%s: Android fields equal the full data map', (_name, content) => {
    const full = buildInternalAndroidHalf(
      content.title,
      content.body,
      content.data,
      content.inline
    );
    const answer = buildEnvelopeAnswer(content, 'android', 'fr');
    if (answer.status !== 'push') throw new Error('not a push answer');
    expect(JSON.stringify(answer.fields)).toBe(JSON.stringify(full.payload));
  });

  it.each(cases)('%s: iOS fields and presentation equal the full APNs push', (_name, content) => {
    const full = buildInternalApnsHalf(
      content.title,
      content.body,
      content.data,
      content.inline,
      'en'
    ).payload;
    const { aps, ...custom } = full.payload;
    const answer = buildEnvelopeAnswer(content, 'ios', 'en');
    if (answer.status !== 'push') throw new Error('not a push answer');
    expect(JSON.stringify(answer.fields)).toBe(JSON.stringify(custom));
    const alert = aps.alert as { title: string; body: string } | undefined;
    // A silent push presents nothing; any other presents exactly what its `aps` said.
    const expected = isInternalSilent(content.data)
      ? null
      : { title: alert?.title, body: alert?.body, threadId: aps['thread-id'], sound: aps.sound };
    expect(answer.presentation).toEqual(expected);
  });

  it('always carries the inline group, which the full push drops past 4 KB', () => {
    const big: EnvelopeContent = {
      title: 'BDE - #general',
      body: '',
      data: { type: 'channel', channelId: 'c-1' },
      inline: { ciphertext: 'A'.repeat(10_000), seedFrame: 'S' },
    };
    expect(buildInternalAndroidHalf(big.title, big.body, big.data, big.inline).inlined).toBe(false);
    const answer = buildEnvelopeAnswer(big, 'android', null);
    if (answer.status !== 'push') throw new Error('not a push answer');
    expect(answer.fields.ciphertext).toHaveLength(10_000);
    expect(answer.fields.seedFrame).toBe('S');
  });
});

describe('the welcome-request-pending envelope (WP-W3b)', () => {
  const data = welcomeRequestPendingData('g-1', 'req-user', 'req-device');
  const content: EnvelopeContent = { title: '', body: '', data, inline: {} };

  it('is the four fields the full push has always carried', () => {
    expect(data).toEqual({
      type: 'welcome_request_pending',
      groupId: 'g-1',
      requesterUserId: 'req-user',
      requesterDeviceId: 'req-device',
    });
  });

  it('is silent, so its wake is a background push and its envelope is evicted before a banner', () => {
    expect(isInternalSilent(data)).toBe(true);
    expect(buildInternalApnsRequest('', '', data, 'fr').pushType).toBe('background');
  });

  it('answers iOS exactly the four fields, presenting nothing', () => {
    const answer = buildEnvelopeAnswer(content, 'ios', 'fr');
    if (answer.status !== 'push') throw new Error('not a push answer');
    expect(answer.fields).toEqual(data);
    expect(answer.presentation).toBeNull();
  });

  it('answers Android the four fields plus the empty title and body every Android answer carries', () => {
    const answer = buildEnvelopeAnswer(content, 'android', 'fr');
    if (answer.status !== 'push') throw new Error('not a push answer');
    expect(answer.fields).toEqual({ ...data, title: '', body: '' });
  });
});

describe('the MLS frame answer carries its presentation', () => {
  it('is what buildApnsRequest would have put in aps', () => {
    const answer = buildWakeFrameAnswer({ ...baseInput, groupName: '' }, 'PROTO', 'en');
    if (answer.status !== 'frame') throw new Error('not a frame answer');
    expect(answer.fields.proto).toBe('PROTO');
    expect(answer.presentation).toEqual({
      title: 'Alice',
      body: 'New message',
      threadId: 'group-1',
      sound: IOS_NOTIFICATION_SOUND.message,
    });
  });

  it('is passive and soundless for a mentions-only conversation', () => {
    const answer = buildWakeFrameAnswer({ ...baseInput, mentionsOnly: true }, 'PROTO', 'fr');
    if (answer.status !== 'frame') throw new Error('not a frame answer');
    expect(answer.presentation).toMatchObject({ interruptionLevel: 'passive' });
    expect(answer.presentation).not.toHaveProperty('sound');
  });

  it('is null for a silent frame', () => {
    const answer = buildWakeFrameAnswer({ ...baseInput, silent: true }, 'PROTO', 'fr');
    if (answer.status !== 'frame') throw new Error('not a frame answer');
    expect(answer.presentation).toBeNull();
  });

  it('reads a background request as presenting nothing', () => {
    expect(
      presentationOf(buildInternalApnsRequest('t', 'b', { type: 'channel_read' }, 'fr'))
    ).toBeNull();
  });
});

/**
 * ONE REACTION, ONE iOS NOTIFICATION (review of #3792): the push's `apns-collapse-id` must be the
 * very identifier the author's page gives its own notification of that reaction. The frontend's
 * `reactionCollapseId` (`reactionNotification.test.ts`) asserts THIS vector too - two copies in two
 * packages, held together by one number.
 */
describe('reactionCollapseId - the shared vector with the page', () => {
  it("is the page's identifier for the same reaction", () => {
    expect(reactionCollapseId('msg-1', 'Peer-User')).toBe('97988016');
    expect(reactionCollapseId('srv-row-9', 'peer')).toBe('71866787');
  });

  it("is ONE per reactor and message: a reactor's second reaction replaces the first on the iPhone", () => {
    expect(reactionCollapseId('msg-1', 'peer')).toBe(reactionCollapseId('msg-1', 'Peer'));
    expect(reactionCollapseId('msg-1', 'peer')).not.toBe(reactionCollapseId('msg-1', 'other'));
  });

  it('hashes the reacted-to MESSAGE, never the conversation: a guess over what a ring names cannot confirm it', () => {
    // A call ring carries the group and the caller in clear; the old key hashed exactly those plus
    // an instant, so Apple could test candidates. The message id is in no wake and no ring.
    const ofGroup = reactionCollapseId('grp-1', 'peer');
    expect(reactionCollapseId('msg-1', 'peer')).not.toBe(ofGroup);
  });

  it('is a decimal the notification plugin can own, and fits an apns-collapse-id', () => {
    const id = reactionCollapseId('a'.repeat(200), 'b');
    expect(id).toMatch(/^[0-9]{1,10}$/);
  });

  it('is what the full push carries', () => {
    const data = {
      type: 'social',
      reaction: 'true',
      groupId: 'grp-1',
      collapseId: reactionCollapseId('msg-1', 'peer-user'),
    };
    expect(buildInternalApnsRequest('t', 'b', data).collapseId).toBe('97988016');
  });
});
