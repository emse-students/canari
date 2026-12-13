import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * THE iPHONE PLAYS THE PALETTE-A TRILLS ONLY IF FOUR PLACES SPELL THE SAME FILE NAMES AND THE
 * XCODE PROJECT BUNDLES THEM (docs/wiki/frontend/sounds.md).
 *
 * A banner's sound is a FILE NAME: the APNs `sound` the delivery service writes
 * (`IOS_NOTIFICATION_SOUND` in `push-payload.ts`), the local notifications `canari_push.mm` posts,
 * and the mention trill the extension sets after decrypting. iOS resolves the name against the
 * bundle and, when it is absent, plays the system default without a word - so a typo in any of the
 * four, or a file missing from a target's Resources phase, is a silent regression no compiler and no
 * gate here sees. The project file is hand-maintained (`gen/apple/README.md`), so this reads it.
 *
 * The files are NOT copied: the group points at the Android `res/raw` the renderer writes, so the
 * drift test of the Android channels (`notificationSoundsDrift.test.ts`) also covers the iPhone.
 */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const APPLE = resolve(REPO, 'frontend/src-tauri/gen/apple');
const RAW = resolve(REPO, 'frontend/src-tauri/gen/android/app/src/main/res/raw');

const read = (path: string) => readFileSync(path, 'utf8');
const pushPayload = read(resolve(REPO, 'apps/chat-delivery-service/src/services/push-payload.ts'));
const pushMm = read(resolve(APPLE, 'Sources/canari/canari_push.mm'));
const nse = read(resolve(APPLE, 'canari_NSE/NotificationService.swift'));
const pbx = read(resolve(APPLE, 'canari.xcodeproj/project.pbxproj'));

/** The server's table, read from its source: the one spelling the other three must match. */
function serverSounds(): Record<string, string> {
  const block = pushPayload.match(/export const IOS_NOTIFICATION_SOUND = \{([\s\S]*?)\} as const/);
  expect(block, 'IOS_NOTIFICATION_SOUND introuvable dans push-payload.ts').not.toBeNull();
  const entries = [...(block?.[1] ?? '').matchAll(/(\w+): '([^']+)'/g)];
  return Object.fromEntries(entries.map((e) => [e[1], e[2]]));
}

/** The `files = (...)` list of one PBXResourcesBuildPhase, by the phase's object id. */
function resourcePhase(id: string): string {
  const phase = pbx.match(
    new RegExp(`${id} /\\* Resources \\*/ = \\{[\\s\\S]*?files = \\(([\\s\\S]*?)\\);`)
  );
  expect(phase, `phase Resources ${id} introuvable dans project.pbxproj`).not.toBeNull();
  return phase?.[1] ?? '';
}

/** The app target's and the extension's Resources phases (`canari_iOS`, `CanariNotifications`). */
const APP_RESOURCES = 'BC32686DC31C14F7003DB687';
const NSE_RESOURCES = 'BD49C848300FABF7000960D5';

describe('iOS notification sounds (palette A)', () => {
  const sounds = serverSounds();

  it('the server names the eleven house sounds, and each is a rendered file', () => {
    expect(Object.keys(sounds).sort()).toEqual([
      'comment',
      'confirm',
      'device',
      'mail',
      'mention',
      'message',
      'post',
      'reaction',
      'reply',
      'social',
      'sync',
    ]);
    for (const file of Object.values(sounds)) {
      expect(existsSync(resolve(RAW, file)), `${file} absent de res/raw`).toBe(true);
    }
  });

  it('canari_push.mm and the extension spell the same names', () => {
    expect(pushMm).toContain(`kCanariSoundMessage = @"${sounds.message}"`);
    expect(pushMm).toContain(`kCanariSoundMention = @"${sounds.mention}"`);
    expect(pushMm).toContain(`kCanariSoundReaction = @"${sounds.reaction}"`);
    expect(pushMm).toContain(`kCanariSoundComment = @"${sounds.comment}"`);
    expect(pushMm).toContain(`kCanariSoundConfirm = @"${sounds.confirm}"`);
    // The owner's 2026-12-13 sounds: a post, the social pips, the two device-local notices.
    expect(pushMm).toContain(`kCanariSoundPost = @"${sounds.post}"`);
    expect(pushMm).toContain(`kCanariSoundSocial = @"${sounds.social}"`);
    expect(pushMm).toContain(`kCanariSoundSync = @"${sounds.sync}"`);
    expect(pushMm).toContain(`kCanariSoundReply = @"${sounds.reply}"`);
    expect(pushMm).toMatch(/kPendingSyncNotifId, nil, nil, NO, nil, 0, kCanariSoundSync\);/);
    expect(pushMm).toMatch(/kQuickReplyNotSentNotifId, nil, nil, NO, nil, 0, kCanariSoundReply\);/);
    expect(nse).toContain(`deviceSoundFile = "${sounds.device}"`);
    // The new-device notice names it, never the platform default.
    expect(nse).toMatch(
      /content\.sound = UNNotificationSound\(named: UNNotificationSoundName\(Self\.deviceSoundFile\)\)/
    );
    // The local twin of a comment or a form push chooses as the server does.
    expect(pushMm).toMatch(/form_reminder"\]\) \{\s*houseSound = kCanariSoundConfirm;/);
    expect(pushMm).toMatch(/commentId\.length > 0\) \{\s*houseSound = kCanariSoundComment;/);
    expect(nse).toContain(`mentionSoundFile = "${sounds.mention}"`);
    expect(nse).toContain(`messageSoundFile = "${sounds.message}"`);
  });

  it('the project bundles each file in BOTH the app and the extension', () => {
    const group = pbx.match(/\/\* NotificationSounds \*\/ = \{[\s\S]*?path = ([^;]+);/);
    expect(group?.[1], 'groupe NotificationSounds absent').toBe('../android/app/src/main/res/raw');
    const app = resourcePhase(APP_RESOURCES);
    const ext = resourcePhase(NSE_RESOURCES);
    for (const file of Object.values(sounds)) {
      const ref = pbx.match(
        new RegExp(`(\\w{24}) /\\* ${file} \\*/ = \\{isa = PBXFileReference;[^}]*path = ${file};`)
      )?.[1];
      expect(ref, `aucune PBXFileReference pour ${file}`).toBeDefined();
      const builds = [
        ...pbx.matchAll(
          new RegExp(
            `(\\w{24}) /\\* ${file} in Resources \\*/ = \\{isa = PBXBuildFile; fileRef = ${ref} `,
            'g'
          )
        ),
      ].map((m) => m[1]);
      expect(
        builds.some((id) => app.includes(id)),
        `${file} absent des Resources de l'app`
      ).toBe(true);
      expect(
        builds.some((id) => ext.includes(id)),
        `${file} absent des Resources de l'extension`
      ).toBe(true);
    }
  });
});

describe('the kinds silent on Android are silent on the iPhone (owner, 2026-12-09)', () => {
  const fcm = read(
    resolve(
      REPO,
      'frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariFirebaseMessagingService.kt'
    )
  );

  const kotlinKinds = read(
    resolve(
      REPO,
      'frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/sound/SocialSoundKinds.kt'
    )
  );

  /** The quoted keys of one `val NAME: Set<String> = setOf(...)` of SocialSoundKinds.kt. */
  const kotlinSet = (name: string) =>
    [
      ...(
        kotlinKinds.match(new RegExp(`val ${name}: Set<String> = setOf\\(([\\s\\S]*?)\\)`))?.[1] ??
        ''
      ).matchAll(/"([a-z_]+)"/g),
    ]
      .map((m) => m[1])
      .sort();

  /** The quoted keys of one TypeScript `new Set([...])` of push-payload.ts. */
  const tsSet = (name: string) =>
    [
      ...(
        pushPayload.match(
          new RegExp(`${name}: ReadonlySet<string> = new Set\\(\\[([\\s\\S]*?)\\]\\)`)
        )?.[1] ?? ''
      ).matchAll(/'([a-z_]+)'/g),
    ]
      .map((m) => m[1])
      .sort();

  /** The keys of one `CanariXSoundContentKeys` NSSet of canari_push.mm. */
  const mmSet = (name: string) =>
    [
      ...(
        pushMm.match(
          new RegExp(`${name}\\(void\\) \\{[\\s\\S]*?setWithObjects:([\\s\\S]*?), nil`)
        )?.[1] ?? ''
      ).matchAll(/@"([a-z_]+)"/g),
    ]
      .map((m) => m[1])
      .sort();

  it('Android files a form, a comment, a post and an engagement kind off its silent social channel', () => {
    // The social channel is chosen by SocialSoundKinds.kindOf: a form notice, then a comment, then the key lists.
    expect(kotlinKinds).toMatch(
      /msgType == "form_reminder" -> Kind\.FORM\s+!commentId\.isNullOrEmpty\(\) -> Kind\.COMMENT\s+contentKey in POST -> Kind\.POST\s+contentKey in ENGAGEMENT -> Kind\.ENGAGEMENT\s+else -> Kind\.SILENT/
    );
    expect(fcm).toContain('socialChannelFor(msgType, data["commentId"], data["contentKey"])');
    expect(fcm).toMatch(
      /Kind\.FORM -> CHANNEL_FORMS\s+SocialSoundKinds\.Kind\.COMMENT -> CHANNEL_COMMENTS\s+SocialSoundKinds\.Kind\.POST -> CHANNEL_POSTS\s+SocialSoundKinds\.Kind\.ENGAGEMENT -> CHANNEL_ENGAGEMENT\s+SocialSoundKinds\.Kind\.SILENT -> CHANNEL_SOCIAL/
    );
  });

  it('Kotlin, the server and the iPhone list the same post and social kinds (owner, 2026-12-13)', () => {
    const post = kotlinSet('POST');
    const social = kotlinSet('ENGAGEMENT');
    expect(post).toHaveLength(4);
    expect(social).toHaveLength(7);
    expect(tsSet('POST_SOUND_CONTENT_KEYS')).toEqual(post);
    expect(tsSet('SOCIAL_SOUND_CONTENT_KEYS')).toEqual(social);
    expect(mmSet('CanariPostSoundContentKeys')).toEqual(post);
    expect(mmSet('CanariSocialSoundContentKeys')).toEqual(social);
  });

  it('the server omits the APNs sound for every other social kind, never sending "default"', () => {
    expect(pushPayload).toMatch(
      /if \(data\.commentId\) return IOS_NOTIFICATION_SOUND\.comment;\s+if \(POST_SOUND_CONTENT_KEYS\.has\(data\.contentKey \?\? ''\)\) return IOS_NOTIFICATION_SOUND\.post;\s+if \(SOCIAL_SOUND_CONTENT_KEYS\.has\(data\.contentKey \?\? ''\)\) return IOS_NOTIFICATION_SOUND\.social;\s+return undefined;/
    );
    expect(pushPayload).not.toMatch(/internalApnsSound[\s\S]{0,1500}return 'default'/);
  });

  it('the local twin posts no sound for the silent kinds (the empty string), as the server does', () => {
    expect(pushMm).toMatch(/NSString \*houseSound = @"";/);
    // The branch conditions are pinned too: a form, a comment, a post and an engagement kind are given a sound.
    expect(pushMm).toMatch(
      /NSString \*houseSound = @"";\s+if \(\[msgType isEqualToString:@"form_reminder"\]\) \{\s+houseSound = kCanariSoundConfirm;\s+\} else if \(commentId\.length > 0\) \{\s+houseSound = kCanariSoundComment;\s+\} else if \(\[CanariPostSoundContentKeys\(\) containsObject:contentKey\]\) \{\s+houseSound = kCanariSoundPost;\s+\} else if \(\[CanariSocialSoundContentKeys\(\) containsObject:contentKey\]\) \{\s+houseSound = kCanariSoundSocial;\s+\}/
    );
    expect(pushMm).toMatch(/soundFile == nil\s+\? \[UNNotificationSound defaultSound\]/);
  });
});

describe('the CallKit ringtone (Canari ring, 2026-11-01)', () => {
  const FILE = 'canari_ring_callkit.wav';

  it('CallKit is given the bundled name, and checks it is there', () => {
    expect(pushMm).toContain(`kCanariRingtoneSound = @"${FILE}"`);
    expect(pushMm).toContain('config.ringtoneSound = kCanariRingtoneSound;');
    expect(pushMm).toContain('pathForResource:@"canari_ring_callkit" ofType:@"wav"');
  });

  it('the generic ring alert of an iPhone with no VoIP token names the same file', () => {
    expect(pushPayload).toContain(`export const IOS_CALL_RING_SOUND = '${FILE}';`);
    const calls = read(resolve(REPO, 'apps/chat-delivery-service/src/services/calls.service.ts'));
    expect(calls).toContain('sound: IOS_CALL_RING_SOUND,');
    expect(calls).not.toContain("sound: 'default'");
  });

  it('the file is rendered, a 16-bit WAV of at most 30 s', () => {
    const path = resolve(APPLE, 'CallSounds', FILE);
    expect(existsSync(path), 'run bun tools/notification-sounds/render.mjs').toBe(true);
    const buf = readFileSync(path);
    expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
    expect(buf.readUInt16LE(34)).toBe(16);
    const seconds = buf.readUInt32LE(40) / 2 / buf.readUInt32LE(24);
    // Apple: a bundled sound longer than 30 s is not played (the system tone rings instead).
    expect(seconds).toBeLessThanOrEqual(30);
    expect(seconds).toBeGreaterThan(5);
  });

  it('the project bundles it in the app Resources, from gen/apple/CallSounds', () => {
    const group = pbx.match(/\/\* CallSounds \*\/ = \{[\s\S]*?path = ([^;]+);/);
    expect(group?.[1], 'groupe CallSounds absent').toBe('CallSounds');
    const ref = pbx.match(
      new RegExp(`(\\w{24}) /\\* ${FILE} \\*/ = \\{isa = PBXFileReference;[^}]*path = ${FILE};`)
    )?.[1];
    expect(ref, `aucune PBXFileReference pour ${FILE}`).toBeDefined();
    const build = pbx.match(
      new RegExp(
        `(\\w{24}) /\\* ${FILE} in Resources \\*/ = \\{isa = PBXBuildFile; fileRef = ${ref} `
      )
    )?.[1];
    expect(build, `aucun PBXBuildFile pour ${FILE}`).toBeDefined();
    expect(resourcePhase(APP_RESOURCES)).toContain(build!);
  });
});
