/**
 * Common, transport-agnostic description of a queued-message push.
 *
 * FCM is the single transport: the Android data payload and the iOS APNs payload
 * (relayed by FCM) both consume this so the two stay in sync. The server never
 * sees the MLS plaintext, so only
 * metadata it legitimately knows (sender/group display names, the inline
 * ciphertext, timing) ends up in the payload - and the two DISPLAY NAMES only on a frame that
 * draws something, because the payload is cleartext to FCM and to APNs. The client decrypts and rewrites
 * the user-visible text locally (Android background service / iOS NSE).
 */
export interface PushMessageInput {
  /** Target group id. */
  groupId: string;
  /** Id of the durable queued-message row (used to ACK / fetch the proto). */
  queuedMessageId: string;
  /** Sender user id. */
  senderId: string;
  /**
   * Resolved sender display name (empty when unknown).
   *
   * Travels only on a VISIBLE frame - see {@link buildPushDataFields}, which owns that rule and
   * the measurement behind it.
   */
  senderName: string;
  /**
   * ALWAYS EMPTY since sealed names slice C: the server knows no group's name, and a device titles a
   * group push from its own copy (`group_names.json`). The key stays in the payload, empty, because
   * the native readers of every build since `1.8.6` read it as their last resort before the members'
   * first names, and an empty value is the shape they already read as "no name".
   *
   * Travels only on a VISIBLE frame, with {@link PushMessageInput.senderName}.
   */
  groupName: string;
  /**
   * Whether the conversation is a multi-member GROUP, or `undefined` when the server could not
   * read the row to find out.
   *
   * **THIS EXISTS BECAUSE `groupName` COULD NOT ANSWER IT, AND WAS ASKED ANYWAY.** Until
   * 2026-09-21 every reader - the web placeholder builder, the Android service, the iOS NSE and
   * the ObjC++ push handler - decided "group or DM" by testing whether `groupName` was empty.
   * That reads three different states as one: a DM (no name by design), a group nobody named, and
   * a group row this server failed to read. Measured on production the same day: **467 of 1433
   * ordinary groups carry no name at all (33%), and 374 of those had advanced past MLS epoch 0**,
   * so they are established conversations rather than abandoned rows. A push from any of them was
   * drawn as a DM with its first sender as the peer.
   *
   * The discriminator was never missing - `messaging.service` already SELECTs `isGroup` and threw
   * it away in a ternary. It travels now, because a distinction carried in prose is one exactly
   * one call site will make.
   *
   * `undefined` is a third state and not a default: it says the server does not know, which is a
   * different sentence from "it is a DM", and a reader that cannot use it must fall back to what
   * it did before rather than invent an answer.
   */
  isGroup?: boolean;
  /**
   * Whether this conversation is a Graine KEY-DISTRIBUTION group, or `undefined` when the server
   * could not read the row to find out.
   *
   * **IT SAYS WHAT A SILENT FRAME IS, WHICH IS THE ONE THING `silent` CANNOT.** A device that was
   * shut when a session was minted never received its seed, so every message of that session shows
   * the generic fallback text for ever - the seed WAS pushed, and the Android service dropped it
   * unread because it drops every silent frame. Decrypting them all instead is not the answer: a
   * read receipt would cost an MLS load and the state lock for a frame with nothing to say.
   *
   * The discriminator was never missing. A distribution group's log carries seeds and NOTHING else
   * (`DELIVERY.keyMaterial`), the `dm_groups` row says so in `distributionWorkspaceId` /
   * `distributionChannelId`, and the push already reads that row for the name. So the fact travels
   * from where it is known rather than being learnt by decrypting and looking.
   *
   * `undefined` is a third state, exactly as for {@link PushMessageInput.isGroup}: the server does
   * not know, which is a different sentence from "no". A reader that cannot use it keeps doing what
   * it did before.
   */
  isKeyDistribution?: boolean;
  /** Inline base64 MLS ciphertext, or '' when too large (client fetches it). */
  proto: string;
  /** When true, no notification is shown (read receipts, own-device copies, control frames). */
  silent: boolean;
  /**
   * When true, the recipient set this conversation to `mentions`: the device must draw the message
   * ONLY if its decrypted content mentions the recipient. The server cannot decide it - it never
   * sees the plaintext - so the fact travels to where the decision can be made. A non-mention, and a
   * message the device cannot read, never ALERT (docs/wiki/services/chat-delivery-notification-preferences.md, "A
   * conversation's notification level"). Absent or false: the ordinary `all`.
   */
  mentionsOnly?: boolean;
  /**
   * When true, the frame is a reaction the sender named this recipient for (`queued_message.reactionNotice`):
   * the device draws a reaction line (or the plain sentence when it cannot decrypt), never an unread
   * message. Travels ONLY in the private wake fetch answer, never in the wake data Google and Apple see.
   */
  reactionNotice?: boolean;
  /** When true, the payload carries an MLS Welcome rather than an application message. */
  isWelcome: boolean;
  /** Server queue time (ISO 8601) so the client can show the right timestamp pre-decryption. */
  createdAt: string;
}

/** APNs payload budget: Apple rejects alert pushes whose body exceeds 4 KB. */
export const APNS_PAYLOAD_LIMIT = 4096;

/**
 * The palette-A trills an iPhone plays for a banner, as the APNs `sound` names them
 * (docs/wiki/frontend/sounds.md).
 *
 * The files are the Android ones (`res/raw/canari_gazouillis_*.wav`, rendered by
 * `tools/notification-sounds/render.mjs`), bundled by `project.pbxproj` into the app and the
 * extension. A name the installed build does not bundle - any build older than the one that added
 * them - plays the system default, so naming them ahead of a release costs nothing.
 *
 * A MENTION is not decided here for an MLS message: the server cannot read who it names, so the
 * extension sets the mention trill after decrypting. `iosNotificationSounds.test.ts` holds this table,
 * the bundle and the two native spellings together.
 */
export const IOS_NOTIFICATION_SOUND = {
  message: 'canari_gazouillis_message.wav',
  mention: 'canari_gazouillis_mention.wav',
  reaction: 'canari_gazouillis_reaction.wav',
  /** A comment or a reply on the reader's own post or comment (owner, 2026-12-09). */
  comment: 'canari_gazouillis_comment.wav',
  /** A form or a booking notice (owner, 2026-12-09). */
  confirm: 'canari_gazouillis_confirm.wav',
  /** New school mail: never a server push (the device posts it), spelled here for the one table. */
  mail: 'canari_gazouillis_mail.wav',
  /** A new post or repost from an association or a person the reader follows (owner, 2026-12-13). */
  post: 'canari_gazouillis_post.wav',
  /** A like, a reaction to a post, a follower, a trend (owner, 2026-12-13). */
  social: 'canari_gazouillis_social.wav',
  /** A new device on the account: spelled here for the one table, the extension sets it. */
  device: 'canari_gazouillis_device.wav',
  /** A pending-sync nudge: a device-local notice, spelled here for the one table. */
  sync: 'canari_gazouillis_sync.wav',
  /** A quick reply that was not sent: a device-local notice, spelled here for the one table. */
  reply: 'canari_gazouillis_reply.wav',
} as const;

/**
 * The social kinds that carry the "post" sound: a new post or repost (owner, 2026-12-13). Spelled
 * identically in Android's `composeServerNotification` channel choice and `canari_push.mm`;
 * `iosNotificationSounds.test.ts` holds the three lists together.
 */
export const POST_SOUND_CONTENT_KEYS: ReadonlySet<string> = new Set([
  'social_association_post',
  'social_followed_post',
  'social_association_repost',
  'social_member_repost',
]);

/**
 * The social kinds that carry the "social" pips: a reaction to a post, a follow request or its
 * acceptance, a campus trend (owner, 2026-12-13). The agenda, lives, birthdays and bookings stay silent.
 */
export const SOCIAL_SOUND_CONTENT_KEYS: ReadonlySet<string> = new Set([
  'social_reaction',
  'social_friend_reaction',
  'social_follow_request',
  'social_follow_accepted',
  'social_campus_trend',
  'social_campus_trend_photo',
  'social_campus_trend_video',
]);

/**
 * Canari's own incoming-call ring, as the APNs `sound` of the generic ring alert an iPhone with no
 * VoIP token receives (`CallsService.ringViaFcm`). The owner's C1 rings on every surface
 * (docs/wiki/frontend/sounds.md, 2026-11-01): CallKit already plays this file, and an alert naming
 * `default` was the one surface left on the system tone. The file is bundled in the app's
 * Resources from `gen/apple/CallSounds`; 25 s, under the 30 s Apple plays for a banner sound.
 * `iosNotificationSounds.test.ts` holds this name and the bundle together.
 */
export const IOS_CALL_RING_SOUND = 'canari_ring_callkit.wav';

/**
 * Generic notification text used before the client decrypts the real content, per language.
 *
 * The iOS NSE replaces this with the decrypted preview; if decryption fails the user still sees who
 * the message is from. **This is the one sentence in the product a server still composes**, and it
 * is not a translation that was forgotten - it is the only sentence the device cannot write, because
 * in the state it is shown the extension never ran. So the language is CARRIED here, from
 * `push_token.locale`, rather than guessed: see the column's own doc for why nothing else may read
 * it.
 *
 * An APNs `alert.loc-key` would look like the cleaner answer and is a REGRESSION today - iOS shows
 * the raw key when it does not resolve, and builds older than 2026-08-15 have no key table. The
 * dated entry is in `docs/wiki/legacy-compatibility.md`.
 */
const APNS_FALLBACK_BODY: Record<string, string> = {
  fr: 'Nouveau message',
  en: 'New message',
};

/** The language used when a device never told us one, matching the app's own base locale. */
const BASE_LOCALE = 'fr';

/**
 * The fallback body for a device's language, or the base locale's when it told us nothing or
 * something this server has no sentence for.
 *
 * @param locale - `push_token.locale`, which is null for every device registered before the column
 *                 existed and for any client that does not send it.
 */
export function apnsFallbackBody(locale?: string | null): string {
  const key = (locale ?? '').slice(0, 2).toLowerCase();
  return APNS_FALLBACK_BODY[key] ?? APNS_FALLBACK_BODY[BASE_LOCALE];
}

/**
 * The GENERIC text of the ring alert an iPhone without a VoIP token gets over FCM, per language.
 *
 * Calls have no native ring on iOS (CALLS_NATIVE_RING_COMPILED is off), so this alert is the whole
 * of what a closed iPhone is told. It names neither the caller nor the conversation: the sentence
 * crosses Apple's and Google's servers in clear, and decision 6 keeps who-calls-whom out of any
 * push a native layer cannot yet gate on the callee's own permission. Localized server-side from
 * `push_token.locale`, exactly as {@link apnsFallbackBody} is.
 */
const INCOMING_CALL_ALERT_BODY: Record<string, string> = {
  fr: 'Appel entrant',
  en: 'Incoming call',
};

/** The generic incoming-call alert body for a device's language (base locale when unknown). */
export function incomingCallAlertBody(locale?: string | null): string {
  const key = (locale ?? '').slice(0, 2).toLowerCase();
  return INCOMING_CALL_ALERT_BODY[key] ?? INCOMING_CALL_ALERT_BODY[BASE_LOCALE];
}

/**
 * The language whose fallback body is the LONGEST, in bytes of UTF-8.
 *
 * The inline-ciphertext budget is computed once and the payload it sizes is sent to every one of a
 * user's devices, which may not read the same language. Sizing on the longest keeps the budget a
 * single number that is right for all of them - and makes adding a language a change that can only
 * ever make the budget tighter, never a payload APNs refuses after a per-device substitution has
 * already made it bigger. Derived, never typed: a literal here is a copy of the table above, and it
 * would drift the first time the table grows.
 */
export const LONGEST_FALLBACK_LOCALE = Object.keys(APNS_FALLBACK_BODY).reduce((longest, key) =>
  Buffer.byteLength(APNS_FALLBACK_BODY[key], 'utf8') >
  Buffer.byteLength(APNS_FALLBACK_BODY[longest], 'utf8')
    ? key
    : longest
);

/**
 * Builds the flat `Record<string, string>` data map shared by the FCM data
 * payload and the APNs custom keys. FCM requires every data value to be a
 * string, so booleans are serialised as 'true' / 'false'.
 */
export function buildPushDataFields(input: PushMessageInput): Record<string, string> {
  return {
    type: 'message',
    groupId: input.groupId,
    queuedMessageId: input.queuedMessageId,
    senderId: input.senderId,
    // OMITTED ON A SILENT FRAME, AND THAT IS A CONFIDENTIALITY DECISION, NOT A SIZE ONE.
    //
    // These two are the only UNBOUNDED USER TEXT in the payload - a real person's display name and
    // a conversation's title - and the payload is CLEARTEXT to FCM, and to APNs for an iOS token.
    // The MLS ciphertext protects what was said; these say who said it and where, to Google and to
    // Apple, on every frame.
    //
    // A silent frame draws nothing, so nothing reads them. Measured on both clients 2026-09-22:
    // the Android service returns out of `onMessageReceived` before any notification is built
    // (the self-read dismissal it does run uses `groupId`, `senderId` and `silent` only), and the
    // iOS NSE is not even woken - it runs on `mutable-content: 1` ALERT pushes, while every silent
    // frame is sent `content-available: 1` / `apns-push-type: background`. The only reader left
    // was a `Log.d` line. At least 28% of queued frames are commits alone (4 082 of 14 493 rows on
    // production, 2026-09-22), before counting read receipts, own-device copies and Graine seeds,
    // which are silent too.
    //
    // ONE CONSUMER WILL NEED THEM BACK, AND IT IS SWITCHED OFF. A `call_invite` arrives as a silent
    // frame and `showIncomingCallNotification` takes both names from here - unreachable while
    // `CALLS_ENABLED` is false. Reviving calls must take that name from the device's own store, or
    // deliver an invite as an alert; it is listed with the other switches that move that day.
    //
    // ABSENT, NOT EMPTY: FCM counts key names as well as values, so an absent key costs nothing and
    // an empty one costs the key. Every reader already coalesces a missing value - the same third
    // state `isGroup` and `isKeyDistribution` use, for the same reason.
    ...(input.silent ? {} : { senderName: input.senderName, groupName: input.groupName }),
    // OMITTED, NOT FALSE, WHEN THE SERVER DOES NOT KNOW. An absent key is the only way to say
    // "no information" over a transport whose values are all strings, and every reader already has
    // to cope with an absent key anyway - a device may be running a build older than this one.
    ...(input.isGroup === undefined ? {} : { isGroup: input.isGroup ? 'true' : 'false' }),
    // OMITTED, NOT FALSE, WHEN THE SERVER DOES NOT KNOW - same third state, same reason.
    ...(input.isKeyDistribution === undefined
      ? {}
      : { isKeyDistribution: input.isKeyDistribution ? 'true' : 'false' }),
    proto: input.proto,
    silent: input.silent ? 'true' : 'false',
    // ABSENT UNLESS SET, so the ordinary `all` frame costs no byte and a build that predates the
    // field reads the frame exactly as before. Only a frame that draws can carry it.
    ...(input.mentionsOnly && !input.silent ? { notifLevel: 'mentions' } : {}),
    ...(input.reactionNotice && !input.silent ? { reactionNotice: 'true' } : {}),
    isWelcome: input.isWelcome ? 'true' : 'false',
    createdAt: input.createdAt,
  };
}

/**
 * FCM's limit on one message, and the quantity it is measured over: everything the message
 * carries, KEYS INCLUDED - not the ciphertext alone, which is only its largest entry.
 */
export const FCM_DATA_LIMIT = 4096;

/**
 * Byte size of an FCM `data` map as FCM counts it: every key plus every value.
 *
 * @param fields - The flat string map about to be sent as `data`.
 */
export function measureDataFields(fields: Record<string, string>): number {
  let total = 0;
  for (const [key, value] of Object.entries(fields)) {
    total += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8');
  }
  return total;
}

/**
 * Byte size of an APNs payload: its JSON encoding, which is what is actually transmitted.
 *
 * @param payload - The `apns.payload` object handed to FCM.
 */
export function measureApnsPayload(payload: object): number {
  return Buffer.byteLength(JSON.stringify(payload), 'utf8');
}

/**
 * How many bytes the inline ciphertext may occupy, given everything else the payload carries.
 *
 * WHY THIS IS COMPUTED AND NOT A CONSTANT. The guard here used to be
 * `Buffer.byteLength(protoB64) <= 3_500`, applied to the ciphertext ALONE under a comment that
 * correctly stated the 4 KB budget belongs to the PAYLOAD. The payload is not the proto: nine
 * other entries ride with it, FCM counts key names too, `senderId` is 64 hex characters on this
 * deployment, two ids are UUIDs, and `senderName` / `groupName` are unbounded USER TEXT. A limit
 * is only evidence for the quantity it was measured over.
 *
 * **The budget is the tighter of the two representations**, because one payload is built and sent
 * to every one of a user's devices: the FCM data map (~289 B of fixed fields) and the APNs
 * payload, whose JSON framing plus the `aps` block costs about 216 B more. Sizing against the data
 * map alone would let a message through that APNs then refuses.
 *
 * @param input - The message description, whose `proto` is ignored here.
 * @returns Bytes available for `proto`; zero or negative when the fixed fields already fill it.
 */
export function inlineProtoBudget(input: PushMessageInput): number {
  const empty: PushMessageInput = { ...input, proto: '' };
  const dataBytes = measureDataFields(buildPushDataFields(empty));
  // Sized on the LONGEST fallback body rather than any one device's: the budget is computed once
  // and the ciphertext it admits is sent to devices that may read different languages.
  const apnsBytes = measureApnsPayload(
    buildApnsRequest(empty, buildPushDataFields(empty), LONGEST_FALLBACK_LOCALE).payload
  );
  // Both representations already carry the `proto` key with an empty value, so each byte of
  // ciphertext costs exactly one byte in each - the subtraction is exact, not an estimate.
  return FCM_DATA_LIMIT - Math.max(dataBytes, apnsBytes);
}

/**
 * How a queued frame's ciphertext travels in the push: the typed outcome of {@link decideProtoCarriage}.
 *
 * - `inlined`: the ciphertext rides in the data map (a message that fits the budget).
 * - `by-reference`: the frame is fetched by `queuedMessageId`, and that is expected, for one of two
 *   `reason`s. A `welcome` is never inlined, by design and not by overflow: the receiving client
 *   always fetches the whole bundle (ciphertext AND ratchet tree) through `fetch-proto`, and the
 *   tree is what makes it 4 to 5 KB against a ~3.7 KB budget (measured: 4608 B against 3716 B).
 *   `key-material` is a Graine key-distribution frame over the budget: a seed bundle is routinely
 *   kilobytes (a history answer is paged at up to 255 KiB, channel-encryption section 4.4), so its
 *   size accuses nothing. Nothing is dropped either way - the push still wakes the device.
 * - `long-frame`: a MESSAGE too long to fit even beside EMPTY names - a long text. Expected since
 *   every frame carries its author's signature and a signed epoch claim (about 360 B more, measured
 *   in `mls-core/tests/authored_frames.rs`): carried by reference like a Welcome, debug line.
 * - `over-budget`: a MESSAGE that would have fit beside empty names and did not beside these. That
 *   means the fixed fields (`senderName`, `groupName`, unbounded user text) grew, so it is reported
 *   at warn level. A frame the server could not classify (`isKeyDistribution` undefined) stays here.
 * - `empty`: nothing to carry.
 */
export type ProtoCarriage =
  | { kind: 'inlined'; proto: string; bytes: number; budget: number }
  | {
      kind: 'by-reference';
      reason: 'welcome' | 'key-material';
      proto: '';
      bytes: number;
      budget: number;
    }
  | { kind: 'long-frame'; proto: ''; bytes: number; budget: number }
  | { kind: 'over-budget'; proto: ''; bytes: number; budget: number }
  | { kind: 'empty'; proto: ''; bytes: 0; budget: number };

/**
 * Decides how the ciphertext of a queued frame travels, deciding by packet KIND first.
 *
 * A Welcome is carried by reference whatever its size (the Android reader fetches its bundle
 * unconditionally, because the ratchet tree is never in the push), so for that population the
 * budget is not a question and no line is owed. Any other frame is inlined when it fits - key
 * material included, since the native mirror reads seeds from an inline frame. A key-distribution
 * frame that does not fit is carried by reference, its size being ordinary; any other frame too long
 * to fit even beside empty names is a `long-frame` (a long text); what is left is `over-budget`, the
 * one outcome that accuses the fixed fields.
 *
 * @param input - The message description, read for `isWelcome`, `isKeyDistribution` and the fixed
 *   fields (not `proto`).
 * @param protoB64 - The ciphertext as queued.
 * @returns The outcome, whose `proto` is exactly what must be placed in the payload.
 */
export function decideProtoCarriage(input: PushMessageInput, protoB64: string): ProtoCarriage {
  const budget = inlineProtoBudget(input);
  const bytes = Buffer.byteLength(protoB64, 'utf8');
  if (bytes === 0) return { kind: 'empty', proto: '', bytes: 0, budget };
  if (input.isWelcome) return { kind: 'by-reference', reason: 'welcome', proto: '', bytes, budget };
  if (bytes <= budget) return { kind: 'inlined', proto: protoB64, bytes, budget };
  if (input.isKeyDistribution === true)
    return { kind: 'by-reference', reason: 'key-material', proto: '', bytes, budget };
  // Would it have fit beside empty names? If not, the FRAME is long, not the names.
  const bareBudget = inlineProtoBudget({ ...input, senderName: '', groupName: '' });
  if (bytes > bareBudget) return { kind: 'long-frame', proto: '', bytes, budget };
  return { kind: 'over-budget', proto: '', bytes, budget };
}

/** A ready-to-send APNs request: JSON body plus the headers that drive delivery. */
export interface ApnsRequest {
  /**
   * The JSON payload: the required `aps` block plus custom top-level keys for the
   * NSE. Typing `aps` as required lets this drop straight into FCM's
   * `apns.payload` (firebase-admin `ApnsPayload`, which mandates `aps`).
   */
  payload: { aps: Record<string, unknown>; [key: string]: unknown };
  /** `alert` for user-visible messages, `background` for silent state-sync frames. */
  pushType: 'alert' | 'background';
  /** APNs priority: 10 for alerts, 5 for background pushes. */
  priority: number;
  /**
   * The `apns-collapse-id` header: a new alert with the same id REPLACES the delivered one. Set from
   * the data map's `collapseId` (one live notification per post, owner 2026-11-14) when it fits the
   * 64 bytes APNs accepts; absent otherwise.
   */
  collapseId?: string;
}

/** The most bytes APNs accepts in `apns-collapse-id`. */
export const APNS_COLLAPSE_ID_MAX_BYTES = 64;

/**
 * The `collapseId` of a reaction's push - the decimal the author's iPhone files it under, ONE per
 * reactor and message, and the very identifier the author's page gives its own notification of it (the notification
 * plugin's request id, `"\(notification.id)"`), so the system REPLACES one by the other instead of
 * showing two (review of #3792). The frontend's `reactionCollapseId` (`reactionNotification.ts` over
 * `stableNotifId.ts`) is the other copy; the two languages cannot share code, so both test suites
 * assert the same vector.
 *
 * Java's string hash of `reaction:<messageId>:<actor>`, folded positive - the plugin's id space.
 *
 * NO INSTANT (2026-11-18): a reactor who changed one emoji for another left two entries in
 * Notification Center, where Android replaces the line. A reactor's newer reaction to one message
 * replaces their older one; the push and the page's post of the same reaction still share the id.
 *
 * THE REACTED-TO MESSAGE'S ID, NEVER THE CONVERSATION'S (review of #3792, round 3). This rides the
 * content-free wake as an APNs header Apple reads. A hash of `<groupId>:<actor>:<at>` was a hash of
 * values Apple can learn elsewhere - a call ring carries the group and the caller in clear - so a few
 * thousand candidate instants would confirm "A reacted in G" on a push meant to say nothing. The
 * message id travels in no wake and no ring, so the hash cannot be checked against a guess.
 */
export function reactionCollapseId(messageId: string, actorId: string): string {
  const key = `reaction:${messageId}:${actorId.toLowerCase()}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (Math.imul(31, hash) + key.charCodeAt(i)) | 0;
  }
  return String(Math.abs(hash) || 1);
}

/**
 * Builds the APNs request for a queued message.
 *
 * Visible messages use `mutable-content: 1` so the Notification Service
 * Extension runs and can decrypt + rewrite the alert; a generic title/body is
 * provided as a fallback. Silent frames use `content-available: 1` (background
 * wake, no banner), mirroring the Android data-only push.
 *
 * @param input       Transport-agnostic message description.
 * @param dataFields  Output of {@link buildPushDataFields}, embedded as custom
 *                    top-level keys alongside `aps` for the client to read.
 * @param locale      The receiving device's language (`push_token.locale`), which decides the
 *                    fallback body and nothing else. Null for a device that never told us.
 */
export function buildApnsRequest(
  input: PushMessageInput,
  dataFields: Record<string, string>,
  locale?: string | null
): ApnsRequest {
  if (input.silent) {
    return {
      payload: {
        aps: { 'content-available': 1 },
        ...dataFields,
      },
      pushType: 'background',
      priority: 5,
    };
  }

  const title = input.senderName || input.groupName || 'Canari';

  // A `mentions` FRAME LEAVES HERE QUIET, AND ONLY THE EXTENSION MAY MAKE IT LOUD. Without Apple's
  // filtering entitlement an extension cannot withhold an alert push, and if it does not run (memory
  // pressure, timeout, no state) the alert below is what iOS shows. So the server's version is the
  // undecidable case's answer - `passive`, no sound: filed in the notification centre, never lighting
  // the screen - and the extension raises it to `active` with a sound when it reads a mention.
  const quiet = !!input.mentionsOnly;

  return {
    payload: {
      aps: {
        'mutable-content': 1,
        alert: { title, body: apnsFallbackBody(locale) },
        ...(quiet
          ? { 'interruption-level': 'passive' }
          : { sound: IOS_NOTIFICATION_SOUND.message }),
        // Groups a conversation's notifications together in the iOS notification centre.
        'thread-id': input.groupId,
      },
      ...dataFields,
    },
    pushType: 'alert',
    priority: 10,
  };
}

/**
 * What a wake names: the device's OWN queued MLS row, or its own push envelope - an opaque random id
 * either way, naming nobody and no conversation. The key's NAME says which of the two (an MLS frame
 * or anything else) and nothing more; content-free-push section 2 accepts that one bit.
 */
export type WakeKey = { queuedMessageId: string } | { envelopeId: string };

/**
 * The data map of a CONTENT-FREE WAKE-UP push (the normal push since 2026-12-24, owner
 * 2026-11-02; docs/wiki/protocols/content-free-push.md).
 *
 * Everything the full push would have said - for an MLS frame the conversation, the sender, both
 * names, the kinds, the level, the ciphertext ({@link buildPushDataFields}); for an envelope the
 * salon, the actor, the text ({@link buildEnvelopeAnswer}) - stays on our server; the device fetches
 * it by its key (`GET /api/mls/push/wake`) and runs it through the path a full push takes. What
 * remains is what the transports cannot do without:
 *
 * - `type: 'wake'`, the discriminator every native dispatcher branches on;
 * - the {@link WakeKey}, an opaque random id of the device's OWN row - it names nobody;
 * - `silent`, the one bit the platform needs: on iOS a silent frame must be a background push and a
 *   visible one an alert, so Apple sees it anyway, and on Android it decides whether a failed fetch
 *   owes a notification;
 * - `notifLevel: 'mentions'`, for a visible frame of a conversation the recipient keeps at
 *   `mentions` only - the same key and the same rule as the full map. A failed fetch cannot know
 *   whether the frame mentions them, so it must not ring for it: Android posts its failure silently,
 *   exactly as Apple already reads the same bit as `passive` ({@link buildWakeApnsRequest}). It
 *   names no conversation and no person. Never set for an envelope: no internal push is quiet.
 *
 * @param key - The row the device will fetch.
 * @param silent - Whether the push draws nothing (as decided at send).
 * @param mentionsOnly - The recipient's level for this conversation is `mentions`.
 */
export function buildWakeDataFields(
  key: WakeKey,
  silent: boolean,
  mentionsOnly: boolean
): Record<string, string> {
  return {
    type: 'wake',
    ...key,
    silent: silent ? 'true' : 'false',
    ...(mentionsOnly && !silent ? { notifLevel: 'mentions' } : {}),
  };
}

/**
 * The APNs request of a WAKE-UP push: the same fields as {@link buildWakeDataFields}, and an `aps`
 * block that names nothing.
 *
 * A visible push is an alert titled `Canari` with the localized generic body, so the extension runs
 * (`mutable-content: 1`) and rewrites it from what it fetches; no `thread-id`, because the thread
 * names the conversation - the extension files it once it knows (the answer's `presentation`). The
 * sound is the message trill for EVERY wake, an envelope's included: a sound chosen per kind would
 * tell Apple the kind. A `mentions` frame stays `passive`, KNOWINGLY: it says "a quiet frame", not
 * who or where, and without it a non-mention would ring whenever the extension does not run. A
 * silent push is a background push, exactly as today.
 *
 * @param key - The row the device will fetch.
 * @param silent - Whether the push draws nothing.
 * @param mentionsOnly - The recipient's level for this conversation is `mentions`.
 * @param locale - The device's language, for the generic body only.
 */
export function buildWakeApnsRequest(
  key: WakeKey,
  silent: boolean,
  mentionsOnly: boolean,
  locale?: string | null
): ApnsRequest {
  const fields = buildWakeDataFields(key, silent, mentionsOnly);
  if (silent) {
    return {
      payload: { aps: { 'content-available': 1 }, ...fields },
      pushType: 'background',
      priority: 5,
    };
  }
  return {
    payload: {
      aps: {
        'mutable-content': 1,
        alert: { title: 'Canari', body: apnsFallbackBody(locale) },
        ...(mentionsOnly
          ? { 'interruption-level': 'passive' }
          : { sound: IOS_NOTIFICATION_SOUND.message }),
      },
      ...fields,
    },
    pushType: 'alert',
    priority: 10,
  };
}

/**
 * How iOS would have PRESENTED the full push - what its `aps` block decided outside the data map:
 * the alert's title and body, the `thread-id` that stacks it, and the sound or the interruption
 * level. A wake's alert carries none of it (each would name the conversation or the kind), so the
 * answer carries it, computed by the very function that builds the full push, and the extension
 * applies it to the content it delivers (WP-W5). Without it every social and reaction banner would be
 * filed under no thread with the wake's sound. Android draws from the map and ignores it.
 */
export interface WakePresentation {
  /** `aps.alert.title` of the full push. */
  title: string;
  /** `aps.alert.body` of the full push. */
  body: string;
  /** `aps.thread-id` of the full push. */
  threadId: string;
  /** `aps.sound` of the full push; absent on a quiet one. */
  sound?: string;
  /** `aps.interruption-level` of the full push; absent unless it was quiet. */
  interruptionLevel?: string;
}

/**
 * Reads the {@link WakePresentation} out of a full push's APNs request; null for a background push,
 * which presents nothing.
 *
 * @param request - What {@link buildApnsRequest} or {@link buildInternalApnsRequest} built.
 */
export function presentationOf(request: ApnsRequest): WakePresentation | null {
  if (request.pushType !== 'alert') return null;
  const aps = request.payload.aps;
  const alert = (aps.alert ?? {}) as { title?: unknown; body?: unknown };
  const sound = aps.sound;
  const level = aps['interruption-level'];
  return {
    title: String(alert.title ?? ''),
    body: String(alert.body ?? ''),
    threadId: String(aps['thread-id'] ?? ''),
    ...(typeof sound === 'string' ? { sound } : {}),
    ...(typeof level === 'string' ? { interruptionLevel: level } : {}),
  };
}

/**
 * What `GET /api/mls/push/wake` answers, typed so a native reader branches on `status` and never on
 * prose.
 *
 * - `frame` (a `queuedMessageId` wake): `fields` is EXACTLY the data map a full push would have
 *   carried ({@link buildPushDataFields}, computed at fetch time by the same description the send
 *   path uses), with the ciphertext inline whatever its size - our own TLS has no 4 KB budget. A
 *   Welcome still carries none: its bundle (with the ratchet tree) is fetched through `fetch-proto`.
 * - `push` (an `envelopeId` wake): `fields` is EXACTLY what the full `sendPushToUser` push would have
 *   handed this device's platform ({@link buildEnvelopeAnswer}), its inline group always included.
 * - both carry `presentation` ({@link WakePresentation}), null for a silent push. A reader that
 *   predates the key ignores it.
 * - `gone`: the row is not there - the app drained or acknowledged the frame, or opened (registered)
 *   since the envelope was written. An answer, not a failure: there is nothing new to draw.
 */
export type WakeAnswer =
  | { status: 'frame'; fields: Record<string, string>; presentation: WakePresentation | null }
  | { status: 'push'; fields: Record<string, string>; presentation: WakePresentation | null }
  | { status: 'gone' };

/**
 * Builds the `frame` answer for a fetched queued row.
 *
 * @param input - The frame's description, `proto` ignored.
 * @param protoB64 - The row's ciphertext as queued.
 * @param locale - The fetching device's language (`push_token.locale`), for the presentation's body.
 */
export function buildWakeFrameAnswer(
  input: PushMessageInput,
  protoB64: string,
  locale?: string | null
): WakeAnswer {
  const full: PushMessageInput = { ...input, proto: input.isWelcome ? '' : protoB64 };
  const fields = buildPushDataFields(full);
  return {
    status: 'frame',
    fields,
    presentation: presentationOf(buildApnsRequest(full, fields, locale)),
  };
}

/**
 * What a push sent through `sendPushToUser` carried, as an envelope keeps it: the caller's title,
 * body and data map (the server-only floor already removed) and its inline group. Stored as given;
 * every platform-specific shape is derived from it at fetch time by the builders of the full push.
 */
export interface EnvelopeContent {
  title: string;
  body: string;
  data: Record<string, string>;
  inline: Record<string, string>;
}

/** The `type` of the push that wakes a member's phone to admit a device (`welcome_request_pending`). */
export const WELCOME_REQUEST_PENDING_TYPE = 'welcome_request_pending';

/**
 * Whether an internal push draws nothing: a salon read frame, a `welcome_request_pending` wake (it
 * only lets a member's phone admit a device in the background - WP-W3b), or one its caller marked
 * silent. The ONE rule, read by the full APNs request, the envelope's eviction order and the wake's
 * `silent` bit alike.
 */
export function isInternalSilent(data: Record<string, string>): boolean {
  return (
    data.type === 'channel_read' ||
    data.type === WELCOME_REQUEST_PENDING_TYPE ||
    data.silent === 'true'
  );
}

/**
 * The data map of a `welcome_request_pending` push - the ONE map, sent as is by the full push and
 * stored as is in the envelope a version-2 device fetches (content-free push WP-W3b), so the fetched
 * fields are the full push's by construction. The receiver reads exactly these three ids.
 *
 * @param groupId - The conversation the requester's device is to be admitted to.
 * @param requesterUserId - The requester's account.
 * @param requesterDeviceId - The device awaiting its Welcome.
 */
export function welcomeRequestPendingData(
  groupId: string,
  requesterUserId: string,
  requesterDeviceId: string
): Record<string, string> {
  return { type: WELCOME_REQUEST_PENDING_TYPE, groupId, requesterUserId, requesterDeviceId };
}

/**
 * The `push` answer for a served envelope: EXACTLY what the full push would have handed this
 * device's platform, with the inline group always in - our own TLS has no 4 KB budget, which removes
 * the "not inlined" cause of a blind salon banner (content-free-push section 5.1).
 *
 * - Android: the data map {@link buildInternalAndroidHalf} builds, title and body included.
 * - iOS: the custom keys {@link buildInternalApnsRequest} spreads beside `aps` - the data map alone,
 *   since title and body live in `aps.alert`, which travels as `presentation`.
 *
 * @param content - The envelope's stored content.
 * @param platform - The fetching device's platform (`push_token.platform`).
 * @param locale - Its language, for the iOS fallback body when the caller gave none.
 */
export function buildEnvelopeAnswer(
  content: EnvelopeContent,
  platform: 'android' | 'ios',
  locale?: string | null
): WakeAnswer {
  const merged = { ...content.data, ...content.inline };
  const request = buildInternalApnsRequest(content.title, content.body, merged, locale);
  const fields =
    platform === 'ios'
      ? internalApnsFields(request)
      : internalAndroidFields(content.title, content.body, merged);
  return { status: 'push', fields, presentation: presentationOf(request) };
}

/** The custom keys of an internal APNs request: everything but `aps`, as strings. */
function internalApnsFields(request: ApnsRequest): Record<string, string> {
  return Object.fromEntries(
    Object.entries(request.payload)
      .filter(([key]) => key !== 'aps')
      .map(([key, value]) => [key, String(value)])
  );
}

/** The Android data map of an internal push: its fields plus the title and body Kotlin draws first. */
function internalAndroidFields(
  title: string,
  body: string,
  fields: Record<string, string>
): Record<string, string> {
  return { ...fields, title, body };
}

/**
 * Builds the APNs request for a non-MLS internal push (community channel messages,
 * social posts, form reminders and their silent read-receipt frames), sent through
 * {@link https | sendPushToUser}.
 *
 * Without an `apns` block FCM delivers these as a data-only message, which iOS does
 * NOT surface in the background and which never triggers the Notification Service
 * Extension. Visible pushes therefore get `mutable-content: 1` (so the NSE runs and
 * can decrypt an encrypted channel message) plus a fallback alert; silent control
 * frames (`type: 'channel_read'`, or an explicit `silent: 'true'`) get
 * `content-available: 1` so they wake the client without showing a banner.
 *
 * The custom `data` fields are spread into the payload because FCM does not merge the
 * top-level data map into the APNs payload - the NSE reads channelId / ciphertext /
 * nonce / keyVersion from here (same self-contained approach as {@link buildApnsRequest}).
 *
 * @param title  Fallback alert title (channel or asso name).
 * @param body   Fallback alert body; a generic string is used when empty.
 * @param data   Flat string data map sent to the client (already includes type, ids, ...).
 * @param locale The receiving device's language, used only when `body` is empty.
 */
export function buildInternalApnsRequest(
  title: string,
  body: string,
  data: Record<string, string>,
  locale?: string | null
): ApnsRequest {
  if (isInternalSilent(data)) {
    return {
      payload: { aps: { 'content-available': 1 }, ...data },
      pushType: 'background',
      priority: 5,
    };
  }

  // Per-conversation grouping: channel messages stack under their channel thread; a reaction
  // stacks under the CONVERSATION it belongs to, like the message it is attached to; anything
  // else falls back to a coarse per-kind thread.
  //
  // The extension rewrites this thread itself when it runs, so this line is what applies when it
  // does NOT - iOS may skip it under memory pressure, and a reaction filed under `canari_social`
  // there is the stray notification this whole change removes.
  //
  // ONE LIVE NOTIFICATION PER POST (owner, 2026-11-14): a comment or a reaction on the reader's
  // post carries `collapseId`, the identity every platform replaces by - here the thread AND the
  // `apns-collapse-id`, so the new alert replaces the delivered one instead of stacking. `quiet`
  // is the update while the post still has an unread bell row: no sound and `passive`, filed in
  // Notification Center without lighting the screen. The NSE does not rewrite either.
  const collapseId = data.collapseId || undefined;
  const quiet = data.quiet === 'true';
  const threadId = data.channelId
    ? `channel_${data.channelId}`
    : data.reaction === 'true' && data.groupId
      ? data.groupId
      : collapseId
        ? collapseId
        : data.type === 'form_reminder'
          ? 'canari_forms'
          : 'canari_social';

  return {
    payload: {
      aps: {
        'mutable-content': 1,
        alert: { title: title || 'Canari', body: body || apnsFallbackBody(locale) },
        ...(quiet ? { 'interruption-level': 'passive' } : internalApnsSoundField(data)),
        'thread-id': threadId,
      },
      ...data,
    },
    pushType: 'alert',
    priority: 10,
    ...(collapseId && Buffer.byteLength(collapseId) <= APNS_COLLAPSE_ID_MAX_BYTES
      ? { collapseId }
      : {}),
  };
}

/**
 * The banner sound of an internal alert, chosen as the Android service chooses its channel.
 *
 * - a salon message: the "mention" trill when the server computed that it names this recipient
 *   (`mentioned`, from the sender's cleartext `mentionedUserIds`), the "message" trill otherwise -
 *   Android's `canari_mentions_v3` / `canari_messages_v3`;
 * - a reaction to one of the recipient's messages (`reaction`): the "reaction" trill -
 *   `canari_reactions_v3`;
 * - a comment, a reply or a mention in a comment (`commentId`, which no other social push carries):
 *   the "comment" sound; a form or a booking notice (`form_reminder`): the "confirm" sound
 *   (owner, 2026-12-09: every notification has a house sound), as Android's `canari_comments` and
 *   `canari_forms` channels;
 * - a new post or repost: the "post" song; a reaction to a post, a follow request, an accepted follow
 *   or a campus trend: the "social" pips (owner, 2026-12-13, docs/wiki/decisions/2026-12-13/house-sounds-chosen.md,
 *   which supersedes item 6 of the 2026-12-09 decisions for these kinds). Android files them on
 *   `canari_posts` and `canari_engagement`;
 * - everything else (the agenda, a live, a birthday, a booking, a repost proposal): NO sound at all -
 *   the `sound` key is omitted, never `"default"` (principle 3, docs/principes.md). Android keeps
 *   these on its silent `canari_social` channel, so both platforms are silent for the same kinds;
 *   `iosNotificationSounds.test.ts` holds the two lists together. They still show as banners.
 */
function internalApnsSound(data: Record<string, string>): string | undefined {
  if (data.channelId) {
    return data.mentioned === 'true'
      ? IOS_NOTIFICATION_SOUND.mention
      : IOS_NOTIFICATION_SOUND.message;
  }
  if (data.reaction === 'true') return IOS_NOTIFICATION_SOUND.reaction;
  if (data.type === 'form_reminder') return IOS_NOTIFICATION_SOUND.confirm;
  if (data.commentId) return IOS_NOTIFICATION_SOUND.comment;
  if (POST_SOUND_CONTENT_KEYS.has(data.contentKey ?? '')) return IOS_NOTIFICATION_SOUND.post;
  if (SOCIAL_SOUND_CONTENT_KEYS.has(data.contentKey ?? '')) return IOS_NOTIFICATION_SOUND.social;
  return undefined;
}

/** The `aps` fragment of {@link internalApnsSound}: `{ sound }` for a kind with a house sound, `{}` for a silent one. */
function internalApnsSoundField(data: Record<string, string>): { sound?: string } {
  const sound = internalApnsSound(data);
  return sound === undefined ? {} : { sound };
}

/** One platform's half of an internal push, and whether the inline group made it in. */
export interface InternalPushHalf<T> {
  /** What is handed to FCM for this platform: the Android `data` map, or the APNs request. */
  payload: T;
  /** True when every field of the inline group rides in `payload`; false when none does. */
  inlined: boolean;
  /** Bytes of `payload` as its transport counts them, for the `[PUSH_SIZE]` evidence. */
  bytes: number;
}

/**
 * Adds a caller's INLINE GROUP to one platform's payload when ALL of it fits, and none of it
 * otherwise.
 *
 * **ALL OR NOTHING, BECAUSE THE FIELDS ARE ONLY USEFUL TOGETHER.** A salon push inlines the
 * message ciphertext AND the seed frame that opens it (channel-encryption section 19): a frame
 * without its message opens nothing, and dropping one field of a group to make the rest fit would
 * make "which half arrived" a question every device has to answer. Absent, the device fetches the
 * message and draws the fallback, which is what an oversized ciphertext has always done.
 *
 * **SIZED PER PLATFORM, ON WHAT THAT PLATFORM IS SENT.** The fixed `ciphertext <= 3000` this
 * replaces was a guess about the rest of the payload; the payload is right here, so it is measured
 * - FCM counting keys and values of the data map, APNs the JSON of its request.
 *
 * @param build  - Builds the platform's payload from a flat data map.
 * @param measure - Its size as the transport counts it.
 * @param limit  - That transport's budget.
 * @param data   - The fields every push carries.
 * @param inline - The group inlined together or not at all; empty means there is none.
 */
export function withInlineGroup<T>(
  build: (fields: Record<string, string>) => T,
  measure: (payload: T) => number,
  limit: number,
  data: Record<string, string>,
  inline: Record<string, string>
): InternalPushHalf<T> {
  if (Object.keys(inline).length > 0) {
    const full = build({ ...data, ...inline });
    const fullBytes = measure(full);
    if (fullBytes <= limit) return { payload: full, inlined: true, bytes: fullBytes };
  }
  const bare = build(data);
  return { payload: bare, inlined: false, bytes: measure(bare) };
}

/**
 * The Android half of an internal push: the data map the service reads, with the title and body
 * the Kotlin side draws before it decrypts anything.
 */
export function buildInternalAndroidHalf(
  title: string,
  body: string,
  data: Record<string, string>,
  inline: Record<string, string>
): InternalPushHalf<Record<string, string>> {
  return withInlineGroup(
    (fields) => internalAndroidFields(title, body, fields),
    measureDataFields,
    FCM_DATA_LIMIT,
    data,
    inline
  );
}

/** The iOS half of an internal push: the APNs request for one device's language. */
export function buildInternalApnsHalf(
  title: string,
  body: string,
  data: Record<string, string>,
  inline: Record<string, string>,
  locale?: string | null
): InternalPushHalf<ApnsRequest> {
  return withInlineGroup(
    (fields) => buildInternalApnsRequest(title, body, fields, locale),
    (request) => measureApnsPayload(request.payload),
    APNS_PAYLOAD_LIMIT,
    data,
    inline
  );
}
