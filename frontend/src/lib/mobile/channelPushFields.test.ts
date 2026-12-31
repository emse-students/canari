import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Channel push payload contract guardrail.
 *
 * One writer, three readers, and nothing between them:
 *   - writer:  `ChannelService.notifyChannelRecipients` (social-service)
 *   - readers: `handleChannelMessage` in the Kotlin FCM service, in the iOS NSE, and in the
 *              app-alive `canari_push.mm`
 *
 * Nothing else can catch drift here. The native halves are verified by COMPILING, which says
 * nothing about which keys they read, and the payload never passes through TypeScript at all. The
 * cost of having no guardrail was measured on 2026-08-15: `workspaceId`, `messageId` and
 * `createdAt` had drifted into being sent to every device and read by none, and `mentioned` - the
 * one field that costs a user something, since it is what puts an `@` in a salon on the mentions
 * notification channel - was computed per recipient and read by nobody either.
 *
 * So the contract is pinned in both directions: every key the server sends is read by all three
 * clients, and every key a client reads is still sent.
 */
const here = dirname(fileURLToPath(import.meta.url));

const CHANNEL_SERVICE_TS = resolve(
  here,
  '../../../../apps/social-service/src/channels/channel.service.ts'
);
const CANARI_FIREBASE_SERVICE_KT = resolve(
  here,
  '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
);
const NOTIF_SERVICE_SWIFT = resolve(
  here,
  '../../../src-tauri/gen/apple/canari_NSE/NotificationService.swift'
);
const CANARI_PUSH_MM = resolve(here, '../../../src-tauri/gen/apple/Sources/canari/canari_push.mm');
const PUSH_PAYLOAD_TS = resolve(
  here,
  '../../../../apps/chat-delivery-service/src/services/push-payload.ts'
);
const NOTIFICATIONS_RS = resolve(here, '../../../src-tauri/src/commands/notifications.rs');

/** Unique, sorted capture group 1 of every match of `regex` in `source`. */
function extractKeys(source: string, regex: RegExp): string[] {
  const keys = new Set<string>();
  for (const match of source.matchAll(regex)) keys.add(match[1]);
  return [...keys].sort();
}

/**
 * Slices out a single function body, so one handler's keys are never confused with the other
 * payloads the same file handles (MLS message, reaction, call, read receipt).
 */
function functionBody(source: string, startPattern: RegExp, endPattern: RegExp): string {
  const start = source.search(startPattern);
  if (start < 0) throw new Error(`function start not found: ${startPattern}`);
  const rest = source.slice(start);
  const end = rest.search(endPattern);
  if (end < 0) throw new Error(`function end not found: ${endPattern}`);
  return rest.slice(0, end);
}

describe('channel push payload contract (social-service writer vs the three native readers)', () => {
  const serviceSource = readFileSync(CHANNEL_SERVICE_TS, 'utf8');
  const kotlinSource = readFileSync(CANARI_FIREBASE_SERVICE_KT, 'utf8');
  const swiftSource = readFileSync(NOTIF_SERVICE_SWIFT, 'utf8');
  const objcSource = readFileSync(CANARI_PUSH_MM, 'utf8');
  const rustCommand = readFileSync(NOTIFICATIONS_RS, 'utf8');
  const channelHandler = readFileSync(
    resolve(here, '../mls-client/messagePipeline/channelEventHandler.ts'),
    'utf8'
  );
  const channelSeal = readFileSync(resolve(here, '../utils/graine/channelSeal.ts'), 'utf8');
  const messaging = readFileSync(resolve(here, '../composables/useMessaging.svelte.ts'), 'utf8');

  const fanOutBody = functionBody(
    serviceSource,
    /private async notifyChannelRecipients\(/,
    // Ends at the NEXT METHOD's docblock, found by that method's name. It used to end at the prose
    // "Records that", which a correction of that very docblock (it recorded nothing) broke.
    /\n {2}\/\*\*(?:(?!\*\/)[\s\S])*\*\/\n {2}async markChannelRead\(/
  );
  const kotlinHandler = functionBody(
    kotlinSource,
    /private fun handleChannelMessage\(/,
    /\n {4}\/\*\*\n {5}\* Writes the seeds a silent key-material frame/
  );
  const swiftHandler = functionBody(
    swiftSource,
    /private func handleChannelMessage\(/,
    /\n {2}\/\/\/ Whether the mirrored graine_seeds\.json holds/
  );
  const objcHandler = functionBody(
    objcSource,
    /static void CanariHandleChannelMessage\(/,
    /\nstatic void CanariHandleFcmData\(/
  );

  /**
   * `type` is the dispatcher's discriminator, read before any of the three handlers is entered,
   * so it is the one sent key that is deliberately not looked for inside a handler body.
   */
  const DISPATCH_KEY = 'type';

  /**
   * The keys whose reader is ONE platform BY ARCHITECTURE, each with the fact that makes it so.
   *
   * **THIS IS NOT A WAY OUT OF THE CONTRACT, AND THE ASSERTION BELOW STILL BINDS EVERY KEY.** A
   * field read by NOBODY is the defect this whole file was written for - `createdAt` was one of the
   * three measured on 2026-08-15 - and it still fails. What an entry here says is narrower: that
   * one platform cannot read this key because it has nothing to read it FOR, and it names the code
   * that decides that, which `the exemptions still name a true fact` re-reads on every run. Adding
   * an entry costs a cited mechanism; letting one go stale fails.
   */
  const PLATFORM_SPECIFIC: Record<string, { readers: ('kotlin' | 'swift' | 'objc')[] }> = {
    // The stamp the two Android triggers recognise one message by. The second trigger is
    // `notify_native_message` -> `notifyMessageFromWebSocket`, whose body is
    // `#[cfg(target_os = "android")]`: on iOS the socket posts no native notification at all, so
    // there are no two announcements of one salon message to reconcile. When that changes, this
    // entry's own assertion fails before the drift does.
    createdAt: { readers: ['kotlin'] },
    // The seed frame (channel-encryption section 19) is opened by the two paths that run with NO
    // live engine - the killed-app Kotlin service and the iOS extension. The app-alive
    // `canari_push.mm` path opens no MLS frame at all: it would be a second MLS reader of
    // `mls.bin` beside the engine that owns it, and that engine already holds the seed from the
    // key group over its own socket. `the exemptions still name a true fact` asserts that it
    // still decrypts no MLS frame; the day it does, it owes this frame too.
    seedFrame: { readers: ['kotlin', 'swift'] },
    seedGroupId: { readers: ['kotlin', 'swift'] },
  };

  const literal = functionBody(fanOutBody, /const data: Record<string, string> = \{/, /\n {4}\};/);
  // `[:,]` so a shorthand property (`workspaceName,`) counts as a sent key exactly like an explicit
  // one - the wire cannot tell the two apart, and neither may this test.
  // THE INLINE GROUP travels apart from the shared literal: chat-delivery inlines all of it or none
  // of it, per device (`withInlineGroup`), so its keys are read off the `inline` literal instead.
  const inlineLiteral = functionBody(
    fanOutBody,
    /const inline: Record<string, string> = \{/,
    /\n {4}\};/
  );
  const inlineKeys = extractKeys(inlineLiteral, /(\w+): input\.\w+/g);
  const sentKeys = [...extractKeys(literal, /^\s{6}(\w+)[:,]/gm), ...inlineKeys].sort();

  it('the fan-out sends exactly the keys a client reads, and no more', () => {
    // Spelled out rather than derived: a field added here without a reader is the defect this
    // whole test exists for, and it should fail on the line that adds it.
    expect(sentKeys).toEqual([
      'channelId',
      'channelName',
      'ciphertext',
      'createdAt',
      'messageIndex',
      'nonce',
      'seedFrame',
      'seedGroupId',
      'senderId',
      'senderSessionId',
      'signature',
      'type',
      'workspaceName',
    ]);
    expect(inlineKeys).toEqual(['ciphertext', 'seedFrame', 'seedGroupId', 'signature']);
    // `mentioned` is not in the shared literal: it is computed per recipient and spread in at the
    // send, which is the whole point - it is the only field whose value differs between recipients.
    expect(fanOutBody).toMatch(/mentioned:\s*mentioned\.has\(/);
  });

  it('every key the server sends is read by all three native handlers', () => {
    const readers = {
      kotlin: (key: string) => kotlinHandler.includes(`data["${key}"]`),
      swift: (key: string) => swiftHandler.includes(`userInfo["${key}"]`),
      objc: (key: string) => objcHandler.includes(`data[@"${key}"]`),
    };
    for (const key of [...sentKeys.filter((k) => k !== DISPATCH_KEY), 'mentioned']) {
      const expected = PLATFORM_SPECIFIC[key]?.readers ?? (['kotlin', 'swift', 'objc'] as const);
      // Asserted as an OBJECT so a failure names the key and the platform rather than printing two
      // booleans - the same shape `every key a native handler reads is still sent` uses below.
      for (const platform of expected) {
        expect({ key, platform, read: readers[platform](key) }).toEqual({
          key,
          platform,
          read: true,
        });
      }
    }
  });

  it('a key exempted on one platform is still read on at least one', () => {
    // The 2026-08-15 defect in one line: a field sent to every device and read by none. An entry in
    // PLATFORM_SPECIFIC narrows WHICH readers are owed, never whether any is.
    for (const [key, { readers }] of Object.entries(PLATFORM_SPECIFIC)) {
      expect({ key, readers: readers.length }).not.toEqual({ key, readers: 0 });
    }
  });

  it('the exemptions still name a true fact, so one cannot outlive its reason', () => {
    // `createdAt` is Android-only because the second trigger is Android-only. If the WebSocket
    // handover ever reaches another platform, that `cfg` goes - and this fails on the commit that
    // removes it, rather than on a duplicate banner somebody reports months later.
    if (PLATFORM_SPECIFIC.createdAt) {
      const rust = readFileSync(NOTIFICATIONS_RS, 'utf8');
      expect(rust).toContain('pub(crate) fn notify_native_message(');
      expect(rust).toContain('#[cfg(target_os = "android")]');
      expect(rust).toContain('"notifyMessageFromWebSocket"');
    }
    // The seed frame is owed only by paths that open MLS frames; the app-alive one opens none.
    if (PLATFORM_SPECIFIC.seedFrame) {
      expect(objcHandler).not.toMatch(/canari_native_decrypt_message/);
    }
  });

  it('every key a native handler reads is still sent', () => {
    const sent = new Set([...sentKeys, 'mentioned']);
    // The negative lookahead keeps a WRITE out of the read set: both iOS handlers stamp
    // `content.userInfo["deepLink"] = ...` on the notification they are building, which is the
    // opposite direction from reading the push.
    const read = [
      ...extractKeys(kotlinHandler, /data\["(\w+)"\]/g),
      ...extractKeys(swiftHandler, /userInfo\["(\w+)"\](?!\s*=)/g),
      ...extractKeys(objcHandler, /data\[@"(\w+)"\]/g),
    ];
    for (const key of read) {
      expect({ key, sent: sent.has(key) }).toEqual({ key, sent: true });
    }
  });

  it('the salon title names its community on all four surfaces that compose it', () => {
    // `<Communaute> - #<salon>`, decided 2026-08-16: a salon name alone is ambiguous, two
    // communities may both have a `#general`. FOUR processes can put this banner on a screen and
    // each spells the format itself - the server's copy is the APNs alert title, which is what an
    // iPhone shows when the extension cannot run, so it has to agree with the three that render it.
    expect(serviceSource).toContain('`${workspaceName} - #${channelName}`');
    expect(kotlinSource).toContain('"$workspaceName - #$channelName"');
    expect(swiftHandler).toContain('"\\(workspaceName) - #\\(channelName)"');
    expect(objcHandler).toContain('@"%@ - #%@"');
  });

  it('a mention routes to the higher tier on all three, from the server flag not a text scan', () => {
    // Android has a notification channel for it; iOS has the interruption level. Same fact, the
    // two shapes each platform offers.
    expect(kotlinHandler).toContain('CHANNEL_MENTIONS');
    expect(swiftHandler).toContain('.timeSensitive');
    // Matched among the ARGUMENTS, not against the closing paren: this used to read `mentionsMe\)`
    // and broke the day a later argument was added after it (the initials name), which is a change
    // this assertion has no opinion about. What it pins is that the flag is handed on at all.
    expect(objcHandler).toMatch(/CanariShowMessageNotification\([^;]*\bshownMentionsMe\b/s);
    // And the flag is the server's, never the `@[uuid]` scan the MLS path has to use: a channel
    // push whose ciphertext was too large to inline carries no text to scan.
    expect(kotlinHandler).not.toContain('@[$');
    expect(swiftHandler).not.toContain('@[\\(');
    expect(objcHandler).not.toContain('@[%@]');
  });

  it('a blind banner draws no author and no mention on all three - only an open proves them', () => {
    // The pure rule is tested on each platform (Android `ChannelBannerAttributionTest`, the NSE's
    // `ChannelBannerAttributionTests`); this pins that each handler goes through it. AN ALLOWLIST OF
    // EVERY USE of the server's words, not a presence check: each allowed use must be there, and once
    // they are cut out nothing else may read the claim - so a route, a sound or a face taken from it
    // anywhere else in the handler fails here.
    const onlyThrough = (source: string, claim: RegExp, allowed: string[]) => {
      let rest = source;
      for (const use of allowed) {
        expect(rest, `allowed use missing: ${use}`).toContain(use);
        rest = rest.split(use).join('');
      }
      expect(rest.match(claim), 'a use of the claim outside the allowlist').toBeNull();
    };

    onlyThrough(kotlinHandler, /\bserverSaysMentioned\b|data\["mentioned"\]/g, [
      'val serverSaysMentioned = data["mentioned"] == "true"',
      'ChannelBannerAttribution.of(showsMessage, senderId, serverSaysMentioned)',
      'if (!showsMessage && (senderId.isNotEmpty() || serverSaysMentioned)) {',
      'mentioned=$serverSaysMentioned)',
    ]);
    onlyThrough(kotlinHandler, /\bval mentionsMe\b|\bfetchAvatar\(|\bmentionAuthorLine\(/g, [
      'val mentionsMe = attribution.mentionsMe',
      // A face only for a NAMED speaker (`ChannelBannerAuthor.drawsFace`), which a blind banner
      // never is - and no "<name> mentioned you" prefix since 2026-11-01: the speaker is the line's.
      'attribution.authorId?.takeIf { ChannelBannerAuthor.drawsFace(author) }?.let { fetchAvatar(it) }',
    ]);
    expect(kotlinHandler).toContain(
      'channel    = if (mentionsMe) CHANNEL_MENTIONS else CHANNEL_MESSAGES'
    );
    // THE SPEAKER'S WIRING (2026-11-01, `ChannelBannerAuthor`): the line's Person and key come from
    // the rule, the conversation is ALWAYS the salon, the key reaches the Person, and a missing or
    // non-boolean `authorProven` reads as not proven - all JVM-tested, pinned here at the call sites.
    expect(kotlinHandler).toContain('senderName = line.personName,');
    expect(kotlinHandler).toContain('groupName  = line.conversationTitle,');
    expect(kotlinHandler).toContain('senderKey  = line.personKey,');
    expect(kotlinHandler).toContain(
      'authorProven = ChannelBannerAuthor.authorProvenOf(json.opt("authorProven"))'
    );
    // The Apple composers read ONLY the JSON literal `true`: a JSON `1` bridges to true through
    // NSNumber, so the CFBoolean type is the test, as `authorProvenOf` is on Android.
    expect(swiftSource).toContain('return isJSONTrue(dict["authorProven"])');
    expect(swiftSource).toContain('CFGetTypeID(number) == CFBooleanGetTypeID()');
    expect(objcSource).toContain('CFGetTypeID((__bridge CFTypeRef)proven) == CFBooleanGetTypeID()');
    expect(kotlinSource).toContain('.apply { senderKey?.let { setKey(it) } }');
    // The socket trigger takes the same rule, with the WebView's proof, and the same keys for a
    // salon - one answer per message, whichever trigger arrives first (review of #2881, HIGH-1).
    // And the same nickname lookup as the push (owner, 2026-11-14).
    expect(kotlinSource).toMatch(
      /ChannelBannerAuthor\.of\(\s*showsMessage = true,\s*authorProven = authorProven,\s*authorId = senderId,\s*nickname = nicknameLookup\(/
    );
    expect(kotlinSource).toContain('senderKey = salonLine?.personKey,');
    expect(kotlinSource).not.toContain('ofSocketFrame');
    // The proof comes from the WebView's own open, through the Rust command, unchanged.
    expect(rustCommand).toMatch(
      /covers: i32,\s*author_proven: bool,\s*is_group: Option<bool>,\s*reaction: bool,/
    );
    // The `Z` after the Boolean is the reaction flag (2026-11-17); the String after it is the
    // banner's announced messages (review of #4340, 2026-12-01), the last parameter on both sides.
    expect(rustCommand).toContain('ZJJIZLjava/lang/Boolean;ZLjava/lang/String;)Z');
    expect(channelHandler).toContain('authorProven = opening.authorProven;');
    expect(channelSeal).toContain("authorProven: prepared.kind === 'v2',");
    // THE NAME IS ON DISK BEFORE THE NATIVE BUILDER READS IT (review of #2888, LOW-1): the socket
    // trigger names a salon's speaker from `display_names.json`, and resolving the sender is what
    // notes the name - so the mirror is flushed between the two, never after the post.
    const resolved = messaging.indexOf(
      'void resolveNotificationSenderName(senderId, conversationKey, convo)'
    );
    const flushed = messaging.indexOf('await flushNameMirror();', resolved);
    const posted = messaging.indexOf('return ctx.sendSystemNotification(', resolved);
    // ...and the post carries the LIVE re-ask the poster runs last (reviews of #3985).
    const reask = messaging.indexOf(
      '() => !canSeeArrivalNow(conversationKey, ctx.selectedNow())',
      posted
    );
    expect(resolved).toBeGreaterThan(-1);
    expect(flushed).toBeGreaterThan(resolved);
    expect(posted).toBeGreaterThan(flushed);
    expect(reask).toBeGreaterThan(posted);
    // NEVER A BORROWED FACE: a line not added (the other trigger posted it first) lends no icon.
    expect(kotlinSource).toMatch(
      /\} else if \(alreadyPosted\) \{[\s\S]{0,600}style\.messages\s*\.lastOrNull \{[^}]*\}\s*\?\.person\?\.icon/
    );

    // The NSE handler ALONE: the shared slice runs on past it, into the rule's own definition.
    const swiftChannelOnly = functionBody(
      swiftSource,
      /private func handleChannelMessage\(/,
      /\n {2}\/\/\/ Opens the seed frame a salon push carries/
    );
    onlyThrough(swiftChannelOnly, /\bserverSaysMentioned\b|userInfo\["mentioned"\]/g, [
      'let serverSaysMentioned = Self.string(userInfo["mentioned"]) == "true"',
      'showsMessage: body != nil, senderId: senderId, serverSaysMentioned: serverSaysMentioned)',
      'if serverSaysMentioned, !mentionsMe {',
      'if body == nil, !senderId.isEmpty || serverSaysMentioned {',
      'mentioned=\\(serverSaysMentioned, privacy: .public)',
      // The claim is only RECORDED here, so the extension's expiry can apply the same rule when the
      // open does not finish in time (`mentionSoundUnproven`, cleared where the rule is applied).
      'mentionSoundUnproven = serverSaysMentioned',
    ]);
    onlyThrough(swiftChannelOnly, /\blet mentionsMe\b|\bfetchAvatar\(|\bmentionAuthorLine\(/g, [
      'let mentionsMe = attribution.mentionsMe',
      'let authorId = attribution.authorId, Self.salonDrawsFace(author),\n      let avatarUrl = fetchAvatar(',
      'if mentionsMe {\n      content.subtitle = Self.mentionAuthorLine(',
    ]);

    onlyThrough(objcHandler, /\bmentionsMe\b|data\[@"mentioned"\]/g, [
      'BOOL mentionsMe = [data[@"mentioned"] isKindOfClass:[NSString class]] &&\n                    [(NSString *)data[@"mentioned"]',
      'BOOL shownMentionsMe = showsMessage && mentionsMe;',
      'if (senderId.length > 0 || mentionsMe) {',
      ', mentionsMe, channelId);',
    ]);
    // The salon caller decided the mention, so the shared builder must not re-derive it by scanning
    // a body whose blind form carries the server's salon name (the last `NO`).
    expect(objcHandler).toMatch(
      /CanariShowMessageNotification\(speaker \?: displayName, speaker != nil \? displayName : @"", body,\s*conversationId, speakerId, nil, shownMentionsMe,\s*initialsName, YES, NO, names, nil\);/
    );
    expect(objcSource).toContain(
      'if (scansBodyForMention && !mentionsMe && ctx != nil && ctx.userId.length > 0 && body.length > 0) {'
    );
  });
});

/**
 * Which iOS PROCESS a push reaches is decided on the server, and neither side can see the other.
 *
 * `buildInternalApnsRequest` sends a silent frame as `content-available: 1` /
 * `apns-push-type: background`. A background push is delivered to the APP; the Notification Service
 * Extension runs on `mutable-content: 1` ALERT pushes and on nothing else. So a silent type listed
 * in the extension's switch is a branch that cannot execute, and one missing from the app's
 * dispatcher is a frame nobody acts on - which is what `channel_read` was: named in the extension,
 * where it never arrived, so a killed iPhone kept showing a salon banner for a message already read
 * on another device.
 */
describe('silent push frames are handled by the app, never by the extension', () => {
  const payloadSource = readFileSync(PUSH_PAYLOAD_TS, 'utf8');
  const swiftSource = readFileSync(NOTIF_SERVICE_SWIFT, 'utf8');
  const objcSource = readFileSync(CANARI_PUSH_MM, 'utf8');

  /** The `type` values `isInternalSilent` names: buildInternalApnsRequest makes them background pushes. */
  const silentTypes = extractKeys(
    functionBody(payloadSource, /export function isInternalSilent\(/, /\n\}/),
    /data\.type === '(\w+)'/g
  );

  /** Every `case` label of the extension's top-level type switch. */
  const nseCases = extractKeys(
    functionBody(swiftSource, /switch type \{/, /\n {4}default:/),
    /"(\w+)"/g
  );

  it('extracted both lists, so nothing below can pass by being empty', () => {
    expect(silentTypes).toEqual(['channel_read']);
    expect(nseCases).toContain('channel');
    expect(nseCases).toContain('social');
    expect(nseCases).toContain('form_reminder');
  });

  it('no silent type is claimed by the extension, which can never receive one', () => {
    for (const type of silentTypes) {
      expect({ type, claimedByNSE: nseCases.includes(type) }).toEqual({
        type,
        claimedByNSE: false,
      });
    }
  });

  it('every silent type is acted on by the app dispatcher, the only process that gets it', () => {
    // The BACKGROUND dispatcher: a silent frame reaches the app through the delegate method the
    // hook adds, and only `CanariHandleBackgroundFrame` reads it (iosSilentFrames.test.ts).
    const dispatcher = functionBody(
      objcSource,
      /static void CanariHandleBackgroundFrame\(/,
      /\nstatic void CanariSwizzledDidReceiveRemoteNotification\(/
    );
    for (const type of silentTypes) {
      expect({ type, handled: dispatcher.includes(`isEqualToString:@"${type}"`) }).toEqual({
        type,
        handled: true,
      });
    }
  });

  it('the cancel keys on the thread, the only key both posting paths agree on', () => {
    // The in-app path posts `canari-<stableId>`; the extension posts under an identifier the system
    // assigned. Removing by our own identifier therefore matched nothing on a killed iPhone - the
    // exact case a read elsewhere has to clean up. `threadIdentifier` is the conversation on both.
    const cancel = functionBody(
      objcSource,
      /static void CanariCancelConversationNotificationUpTo\(/,
      /\nstatic NSData \*_Nullable CanariHttpRequest\(/
    );
    expect(cancel).toContain('threadIdentifier');
    expect(cancel).toContain('getDeliveredNotificationsWithCompletionHandler');
  });
});
