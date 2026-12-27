import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHANNEL_CALLS,
  CHANNEL_MENTIONS,
  CHANNEL_MESSAGES,
  CHANNEL_REACTIONS,
  NOTIFICATION_ICON,
} from '$lib/composables/useNotifications.svelte';

/**
 * THE WEBVIEW HALF OF THE NOTIFICATION PATH, WHICH NO ANDROID TEST RUNS HERE.
 *
 * A notification posted from the WebView goes through `tauri-plugin-notification`, not through
 * `CanariFirebaseMessagingService`, and the plugin's defaults are not ours:
 *
 *   - `TauriNotificationManager.getDefaultSmallIcon` falls back to `android.R.drawable.ic_dialog_info`
 *     unless the plugin config names a drawable. On a Mi 9T (2026-09-07) the live record read
 *     `icon=Icon(typ=RESOURCE pkg=fr.emse.canari id=0x0108009b)`, and `0x0108009b` is that framework
 *     glyph - the user saw a generic "info" badge where the Canari logo belongs.
 *   - `DEFAULT_NOTIFICATION_CHANNEL_ID = "default"` creates a sixth channel beside the five
 *     `CanariApplication.ensureChannels` designs, at IMPORTANCE_DEFAULT with no sound and no
 *     vibration, governed by none of the per-channel controls the app offers.
 *
 * Both halves are configuration, so both are invisible to `bun run check` and to every gate in this
 * repository - and the Android unit tests do not run here at all. These assertions are what make
 * them fail in CI instead of on a phone.
 *
 * A WRONG CHANNEL ID IS NOT COSMETIC: `NotificationManagerCompat` drops a notification whose channel
 * does not exist, so the third test compares the ids the TypeScript sends against the Kotlin
 * constants `ensureChannels` actually creates, rather than trusting two copies to stay equal.
 */
const here = dirname(fileURLToPath(import.meta.url));
const TAURI = resolve(here, '../../../src-tauri');
const ANDROID_MAIN = resolve(TAURI, 'gen/android/app/src/main');

const tauriConf = JSON.parse(readFileSync(resolve(TAURI, 'tauri.conf.json'), 'utf8')) as {
  plugins?: Record<string, unknown>;
};
const fcmServiceKt = readFileSync(
  resolve(ANDROID_MAIN, 'java/fr/emse/canari/CanariFirebaseMessagingService.kt'),
  'utf8'
);
const applicationKt = readFileSync(
  resolve(ANDROID_MAIN, 'java/fr/emse/canari/CanariApplication.kt'),
  'utf8'
);
/** The incoming ring's pure facts: the calls channel id lives here (`IncomingRingTest.kt`). */
const incomingRingKt = readFileSync(
  resolve(ANDROID_MAIN, 'java/fr/emse/canari/call/IncomingRing.kt'),
  'utf8'
);

/** The five density buckets a raster notification icon has to cover to render on every phone. */
const DENSITIES = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];

describe('notifications posted from the WebView (anti-régression)', () => {
  it("tauri.conf.json ne declare AUCUNE config notification, sinon l'app abandonne au demarrage", () => {
    // NOT A STYLE RULE - A CRASH. tauri-plugin-notification 2.3.3 declares `init` with no config
    // generic, so Tauri infers `()` and any object here aborts plugin initialisation:
    // PluginInitialization("notification", "... invalid type: map, expected unit"). Measured on a
    // Mi 9T: the app built, installed, and then died with SIGABRT on every single launch.
    expect(tauriConf.plugins, 'plugins absent: tauri.conf.json a change de forme').toBeDefined();
    expect(
      'notification' in (tauriConf.plugins ?? {}),
      "plugins.notification present: cette cle fait planter l'app au demarrage - l'icone passe par NOTIFICATION_ICON"
    ).toBe(false);
  });

  it('le helper obligatoire porte bien cet icone, pas seulement la constante', () => {
    // The constant existing proves nothing: what matters is that every notification carries it.
    const composable = readFileSync(
      resolve(here, '../composables/useNotifications.svelte.ts'),
      'utf8'
    );
    expect(NOTIFICATION_ICON, 'aucun nom de drawable exporte').toBeTruthy();
    const helper = composable.match(/function androidNotificationOptions\([\s\S]*?\n {2}\}/)?.[0];
    expect(
      helper,
      'androidNotificationOptions introuvable: le helper a change de nom'
    ).toBeDefined();
    expect(helper).toContain('icon: NOTIFICATION_ICON');
  });

  it('le drawable que le code nomme existe à toutes les densités', () => {
    // Reading the name back from the exported constant rather than repeating it is what makes this
    // catch a name pointing at a drawable nobody shipped - `getIdentifier` resolves that to 0 and
    // the plugin falls back to the framework glyph exactly as if no name had been given.
    const missing = DENSITIES.filter(
      (d) => !existsSync(resolve(ANDROID_MAIN, `res/drawable-${d}/${NOTIFICATION_ICON}.png`))
    );
    expect(missing, `${NOTIFICATION_ICON}.png manquant en ${missing.join(', ')}`).toEqual([]);
  });

  it('les canaux envoyés par le TypeScript sont ceux que le Kotlin crée', () => {
    const ktMessages = fcmServiceKt.match(/CHANNEL_MESSAGES\s*=\s*"([^"]+)"/)?.[1];
    // The calls id lives in the pure `call/IncomingRing.kt`, which the FCM constant names.
    expect(fcmServiceKt).toMatch(
      /CHANNEL_CALLS\s*=\s*fr\.emse\.canari\.call\.IncomingRing\.CHANNEL_ID/
    );
    const ktCalls = incomingRingKt.match(/CHANNEL_ID = "([^"]+)"/)?.[1];
    expect(ktMessages, 'CHANNEL_MESSAGES introuvable dans le Kotlin').toBeDefined();
    expect(ktCalls, 'CHANNEL_CALLS introuvable dans le Kotlin').toBeDefined();
    expect(CHANNEL_MESSAGES).toBe(ktMessages);
    expect(CHANNEL_CALLS).toBe(ktCalls);
  });

  it('ensureChannels crée bien ces deux canaux, et tourne dans Application.onCreate', () => {
    for (const name of ['CHANNEL_MESSAGES', 'CHANNEL_CALLS']) {
      expect(
        applicationKt.includes(`CanariFirebaseMessagingService.${name}`),
        `ensureChannels ne crée pas ${name}: une notif nommant ce canal serait jetée`
      ).toBe(true);
    }
    // onCreate is what guarantees the channels exist before the WebView can post anything.
    const onCreate = applicationKt.match(/override fun onCreate\(\)[\s\S]*?\n {4}\}/)?.[0] ?? '';
    expect(onCreate, 'onCreate introuvable dans CanariApplication').not.toBe('');
    expect(onCreate).toContain('createNotificationChannels()');
  });

  it('chaque canal déclaré dans le Kotlin est créé par ensureChannels', () => {
    // THE TEST ABOVE COVERS THE TWO CHANNELS THE WEBVIEW POSTS TO, AND THE SERVICE DECLARES MORE.
    // `NotificationManagerCompat` drops a notification whose channel does not exist, silently and
    // with no log, so a constant that `ensureChannels` forgets is a notification class that never
    // arrives - and nothing about it is visible short of a phone. Derived from the Kotlin rather
    // than listed here: a list would be a third copy, and it would be the copy that goes stale.
    const declared = [...fcmServiceKt.matchAll(/const val (CHANNEL_[A-Z_]+)\s*=\s*"([^"]+)"/g)].map(
      ([, constant, id]) => ({ constant, id })
    );
    // An empty scan is not coverage. Five channels existed when this was written; the floor says
    // the regex still matches the source rather than silently asserting nothing.
    expect(
      declared.length,
      'aucune const CHANNEL_* trouvée: le Kotlin a changé de forme et ce test ne voit plus rien'
    ).toBeGreaterThanOrEqual(5);

    const notCreated = declared.filter(
      ({ constant }) => !applicationKt.includes(`CanariFirebaseMessagingService.${constant}`)
    );
    expect(
      notCreated.map((c) => c.constant),
      'ensureChannels ne crée pas ces canaux: toute notif les nommant serait jetée sans un mot'
    ).toEqual([]);
  });

  it('chaque canal créé porte un nom et une description, dans les deux langues', () => {
    // Both are read by the user: Android lists the name as a heading and the description as the
    // line under it, in the app's notification settings. A missing string does not crash - it
    // renders the resource name, or an empty heading, on the screen where somebody goes to turn
    // this channel off.
    const ids = [...applicationKt.matchAll(/R\.string\.(notif_channel_[a-z_]+)_name/g)].map(
      ([, base]) => base
    );
    expect(
      ids.length,
      'aucun R.string.notif_channel_*_name dans ensureChannels'
    ).toBeGreaterThanOrEqual(5);

    const strings = {
      fr: readFileSync(resolve(ANDROID_MAIN, 'res/values/strings.xml'), 'utf8'),
      en: readFileSync(resolve(ANDROID_MAIN, 'res/values-en/strings.xml'), 'utf8'),
    };
    const missing: string[] = [];
    for (const base of ids) {
      for (const suffix of ['name', 'desc']) {
        for (const [lang, xml] of Object.entries(strings)) {
          if (!xml.includes(`name="${base}_${suffix}"`)) missing.push(`${lang}:${base}_${suffix}`);
        }
      }
    }
    expect(missing, 'chaînes de canal manquantes').toEqual([]);
  });

  it('aucun appel à sendNotification ne contourne le helper', () => {
    const composable = readFileSync(
      resolve(here, '../composables/useNotifications.svelte.ts'),
      'utf8'
    );
    const calls = composable.match(/sendNotification\(\{[\s\S]*?\n {10}\}\)/g) ?? [];
    expect(
      calls.length,
      'aucun appel à sendNotification trouvé: le motif a changé'
    ).toBeGreaterThan(1);
    for (const call of calls) {
      expect(call, `un sendNotification ne nomme pas de canal:\n${call}`).toContain(
        'androidNotificationOptions('
      );
    }
  });

  it('le canal vide "Default" du plugin est supprimé a chaque reprise, jamais au demarrage', () => {
    // The plugin creates it when it LOADS (after the Application exists) with the English literal
    // "Default", so a French app listed six French channels and one called "Default" (2026-09-23).
    // Nothing posts to it (the test above), so deleting it loses no user setting.
    expect(applicationKt).toMatch(/PLUGIN_DEFAULT_CHANNEL_ID = "default"/);
    expect(applicationKt).toMatch(/deleteNotificationChannel\(PLUGIN_DEFAULT_CHANNEL_ID\)/);
    const mainActivityKt = readFileSync(
      resolve(ANDROID_MAIN, 'java/fr/emse/canari/MainActivity.kt'),
      'utf8'
    );
    const onResume = mainActivityKt.slice(mainActivityKt.indexOf('override fun onResume()'));
    expect(onResume.slice(0, onResume.indexOf('override fun onPause()'))).toContain(
      'CanariApplication.removePluginDefaultChannel(this)'
    );
    // Not in onCreate: that runs before the plugin creates the channel it would undo.
    const onCreate = applicationKt.slice(applicationKt.indexOf('override fun onCreate()'));
    expect(onCreate.slice(0, 1500)).not.toContain('removePluginDefaultChannel');
  });
});

const channelSoundKt = readFileSync(
  resolve(ANDROID_MAIN, 'java/fr/emse/canari/sound/ChannelSound.kt'),
  'utf8'
);

describe('a channel sound is never built from a numeric resource id (2026-12-09)', () => {
  // `R.raw.x` is renumbered by any build that adds a resource type, and a channel keeps its sound
  // URI for good: the stale id played the system default on every phone (Mi 9T, 1.9.2-alpha.1).
  const javaDir = resolve(ANDROID_MAIN, 'java/fr/emse/canari');
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? sources(resolve(dir, e.name))
        : e.name.endsWith('.kt')
          ? [resolve(dir, e.name)]
          : []
    );

  it('no Kotlin source reads R.raw.* (the URI helper names the file instead)', () => {
    const offenders = sources(javaDir).filter((f) => /R\.raw\./.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('no Kotlin source builds an android.resource URI by hand outside ChannelSound', () => {
    const offenders = sources(javaDir)
      .filter((f) => !f.endsWith('ChannelSound.kt'))
      .filter((f) => readFileSync(f, 'utf8').includes('"android.resource://'));
    expect(offenders).toEqual([]);
  });

  it('res/raw/keep.xml keeps every raw name ChannelSound.kt declares (the release shrinker cannot see a by-name use)', () => {
    const keep = readFileSync(resolve(ANDROID_MAIN, 'res/raw/keep.xml'), 'utf8');
    const pattern = /tools:keep="@raw\/([^"]+)"/.exec(keep)?.[1] ?? '';
    const matches = (name: string): boolean =>
      pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
    const names = [
      ...readFileSync(resolve(javaDir, 'sound/ChannelSound.kt'), 'utf8').matchAll(
        /const val RAW_\w+ = "([^"]+)"/g
      ),
    ].map((m) => m[1]);
    expect(names.length).toBe(10);
    for (const name of names) {
      expect(matches(name), `${name} must match tools:keep="@raw/${pattern}"`).toBe(true);
      expect(existsSync(resolve(ANDROID_MAIN, `res/raw/${name}.wav`))).toBe(true);
    }
  });

  it('a channel that carries the user vibration choice never re-sets the pattern after apply', () => {
    const app = readFileSync(resolve(javaDir, 'CanariApplication.kt'), 'utf8');
    const after = app.split('ChannelSoundAndroid.apply(').slice(1);
    for (const chunk of after) {
      const body = chunk.slice(0, chunk.indexOf('\n                    )'));
      expect(body.split('\n').slice(1).join('\n')).not.toContain('vibrationPattern =');
    }
  });

  it('the by-name form is raw/<name>, and the mail channel gets the mail gazouillis', () => {
    expect(channelSoundKt).toContain('"android.resource://$packageName/raw/$rawName"');
    const bridgeKt = readFileSync(
      resolve(ANDROID_MAIN, 'java/fr/emse/canari/MailWatchBridge.kt'),
      'utf8'
    );
    expect(bridgeKt).toContain('ChannelSound.RAW_MAIL');
    const mailKt = readFileSync(
      resolve(ANDROID_MAIN, 'java/fr/emse/canari/mail/MailWatch.kt'),
      'utf8'
    );
    expect(mailKt).toContain('const val MAIL_CHANNEL_ID = "canari_mail_v3"');
  });
});

describe('the palette-A notification channels (2026-10-09)', () => {
  const ktId = (constant: string) =>
    fcmServiceKt.match(new RegExp(constant + ' *= *"([^"]+)"'))?.[1];

  it('the three sounding channels moved to _v3 ids, in Kotlin, the manifest and TypeScript', () => {
    // A channel's sound is immutable once created: only a NEW id carries a new sound.
    expect(ktId('CHANNEL_MESSAGES')).toBe('canari_messages_v3');
    expect(ktId('CHANNEL_MENTIONS')).toBe('canari_mentions_v3');
    // THE REACTION CHANNEL IS RETIRED (owner, 2026-12-27): no Kotlin constant, a line of the banner.
    expect(fcmServiceKt).not.toContain('CHANNEL_REACTIONS');
    expect(CHANNEL_MESSAGES).toBe('canari_messages_v3');
    expect(CHANNEL_MENTIONS).toBe('canari_mentions_v3');
    expect(CHANNEL_REACTIONS).toBe('canari_reactions_v3');
  });

  it('the old ids are deleted at startup, and never equal a current id', () => {
    // EVERY `listOf` the list is built from: its own literal, and each `+ X.Y` it appends (the
    // calls channel's ids live in `IncomingRing.kt`), so an id added by either is read here.
    // The declaration runs from `=` to the blank line that ends it.
    const decl = applicationKt.match(/SUPERSEDED_CHANNELS =([\s\S]*?)\n\s*\n/)?.[1] ?? '';
    const appended = [...decl.matchAll(/\+\s*IncomingRing\.(\w+)/g)].map((m) => m[1]);
    expect(appended).toEqual(['SUPERSEDED_CHANNEL_IDS']);
    const lists = [
      ...[...decl.matchAll(/listOf\(([^)]*)\)/g)].map((m) => m[1]),
      ...appended.map(
        (name) =>
          incomingRingKt.match(new RegExp(`${name}: List<String> = listOf\\(([^)]*)\\)`))?.[1] ?? ''
      ),
    ];
    const old = lists.flatMap((list) => [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
    expect(old.sort()).toEqual([
      'canari_calls',
      'canari_calls_v2',
      'canari_forms',
      'canari_mentions',
      'canari_mentions_v2',
      'canari_messages',
      'canari_messages_v2',
      'canari_reactions',
      'canari_reactions_v2',
      'canari_reactions_v3',
    ]);
    for (const c of ['CHANNEL_MESSAGES', 'CHANNEL_MENTIONS']) {
      expect(old).not.toContain(ktId(c));
    }
    expect(old).not.toContain(CHANNEL_CALLS);
    expect(applicationKt).toContain('deleteSupersededChannels(manager)');
  });

  it.each(['message', 'mention', 'mail', 'comment', 'confirm', 'post', 'social', 'device', 'sync'])(
    'the %s channel plays its bundled res/raw file BY NAME, and the file exists',
    (name) => {
      expect(applicationKt).toContain(`ChannelSound.RAW_${name.toUpperCase()}`);
      expect(channelSoundKt).toContain(`"canari_gazouillis_${name}"`);
      expect(existsSync(resolve(ANDROID_MAIN, `res/raw/canari_gazouillis_${name}.wav`))).toBe(true);
    }
  );

  it('comments and form reminders have their own sounding channels (owner, 2026-12-09)', () => {
    // The social channel stays silent; a comment push (`commentId`) and a form reminder pick
    // their own channel, because a channel's sound is immutable and cannot be added later.
    expect(ktId('CHANNEL_COMMENTS')).toBe('canari_comments');
    expect(ktId('CHANNEL_FORMS')).toBe('canari_forms_v2');
    expect(ktId('CHANNEL_SOCIAL')).toBe('canari_social');
    expect(fcmServiceKt).toContain('SocialSoundKinds.Kind.COMMENT -> CHANNEL_COMMENTS');
    expect(fcmServiceKt).toContain('SocialSoundKinds.Kind.FORM -> CHANNEL_FORMS');
    // The replaced forms channel was created silent: its null sound is never carried as "None".
    expect(applicationKt).toContain('oldForms?.takeIf { it.sound != null }');
    expect(applicationKt).toContain(
      'CanariFirebaseMessagingService.CHANNEL_COMMENTS to ChannelSound.RAW_COMMENT'
    );
    expect(applicationKt).toContain(
      'CanariFirebaseMessagingService.CHANNEL_FORMS to ChannelSound.RAW_CONFIRM'
    );
    expect(applicationKt).toContain('MAIL_CHANNEL_ID to ChannelSound.RAW_MAIL');
  });

  it('posts, reactions-to-posts, new devices and pending sends have their own sounding channels (owner, 2026-12-13)', () => {
    // The silent social channel is NOT superseded: the agenda, lives, birthdays and bookings stay on it.
    expect(ktId('CHANNEL_POSTS')).toBe('canari_posts');
    expect(ktId('CHANNEL_ENGAGEMENT')).toBe('canari_engagement');
    expect(ktId('CHANNEL_DEVICE')).toBe('canari_device');
    expect(ktId('CHANNEL_SYNC')).toBe('canari_sync');
    for (const pair of [
      'CHANNEL_POSTS to ChannelSound.RAW_POST',
      'CHANNEL_ENGAGEMENT to ChannelSound.RAW_SOCIAL',
      'CHANNEL_DEVICE to ChannelSound.RAW_DEVICE',
      'CHANNEL_SYNC to ChannelSound.RAW_SYNC',
    ]) {
      expect(applicationKt).toContain(`CanariFirebaseMessagingService.${pair}`);
    }
    // They replace nothing sounding: the silent social channel is never carried as the user's "None",
    // only its importance is.
    expect(applicationKt).toContain('oldSocial?.takeIf { it.sound != null }');
    // Importance is inherited per channel through the pure SocialSoundKinds.importanceFor, never one
    // social-wide carry: device and sync rode the messages channel (SocialSoundKindsTest pins the values).
    expect(applicationKt).toContain('SocialSoundKinds.importanceFor(id)');
    expect(applicationKt).not.toContain('IMPORTANCE_DEFAULT, oldSocial)');
    // The device and pending-send notices are posted on their own channel, not the messages one.
    expect(fcmServiceKt).toMatch(
      /NotificationCompat\.Builder\(context, CHANNEL_SYNC\)[\s\S]{0,200}R\.string\.app_name/
    );
    expect(fcmServiceKt).toMatch(
      /NotificationCompat\.Builder\(context, CHANNEL_DEVICE\)[\s\S]{0,200}R\.string\.notif_new_device_title/
    );
    // The delivery diagnostic reads the importance of the channel posts now arrive on.
    const delivery = readFileSync(
      resolve(ANDROID_MAIN, 'java/fr/emse/canari/NotificationDeliveryState.kt'),
      'utf8'
    );
    expect(delivery).toContain('CHANNEL_POSTS = "canari_posts"');
  });

  it('the calls channel moved to canari_calls_v3 with Canari ring, the old id deleted', () => {
    // The same id in the pure Kotlin (held by IncomingRingTest), the FCM service and TypeScript.
    expect(incomingRingKt).toContain('const val CHANNEL_ID = "canari_calls_v3"');
    expect(incomingRingKt).toContain(
      'SUPERSEDED_CHANNEL_IDS: List<String> = listOf("canari_calls_v2", "canari_calls")'
    );
    expect(CHANNEL_CALLS).toBe('canari_calls_v3');
    expect(applicationKt).toContain('+ IncomingRing.SUPERSEDED_CHANNEL_IDS');
    // The channel plays the rendered ring, never the system default any more.
    expect(applicationKt).toContain(
      'ChannelSoundAndroid.apply(this, context, oldCalls?.channel, ChannelSound.RAW_RING, ringAttrs)'
    );
    expect(applicationKt).toContain('AudioAttributes.USAGE_NOTIFICATION_RINGTONE');
    expect(applicationKt).not.toContain('RingtoneManager');
    expect(existsSync(resolve(ANDROID_MAIN, 'res/raw/canari_ring.wav'))).toBe(true);
  });

  it('the group summary stays silent: alert only on children, only once', () => {
    expect(fcmServiceKt).toContain('GROUP_ALERT_CHILDREN');
    expect(fcmServiceKt).toMatch(/\.setOnlyAlertOnce\(true\)/);
  });
});

describe('the mail watch notification is minimum importance (2026-12-24)', () => {
  const read = (rel: string) => readFileSync(resolve(ANDROID_MAIN, rel), 'utf8');

  it('its channel is the _min id, created at IMPORTANCE_MIN, and the LOW one is deleted', () => {
    expect(read('java/fr/emse/canari/mail/MailWatch.kt')).toContain(
      'const val MAIL_WATCH_CHANNEL_ID = "canari_mail_watch_min"'
    );
    const serviceKt = read('java/fr/emse/canari/MailWatchService.kt');
    expect(serviceKt).toContain('NotificationManager.IMPORTANCE_MIN');
    expect(serviceKt).toContain('NotificationCompat.PRIORITY_MIN');
    expect(serviceKt).not.toContain('IMPORTANCE_LOW');
    expect(serviceKt).toContain('deleteNotificationChannel(old)');
  });

  it('the old channel is deleted before startForeground, guarded against a SecurityException', () => {
    const serviceKt = read('java/fr/emse/canari/MailWatchService.kt');
    const del = serviceKt.indexOf('manager.deleteNotificationChannel(old)');
    const enter = serviceKt.indexOf('ServiceCompat.startForeground(');
    expect(del).toBeGreaterThan(-1);
    expect(enter).toBeGreaterThan(-1);
    // ensureWatchChannel runs at the top of enterForegroundOnly, before startForeground.
    expect(serviceKt.indexOf('ensureWatchChannel(this)')).toBeLessThan(enter);
    expect(serviceKt).toMatch(
      /try \{\s*manager\.deleteNotificationChannel\(old\)[\s\S]*?catch \(e: SecurityException\)/
    );
  });

  it('the settings op creates the channel first, so the page never opens a missing one', () => {
    const bridgeKt = read('java/fr/emse/canari/MailWatchBridge.kt');
    expect(bridgeKt.indexOf('MailWatchService.ensureWatchChannel(context)')).toBeLessThan(
      bridgeKt.indexOf('ACTION_CHANNEL_NOTIFICATION_SETTINGS')
    );
  });

  it('the bridge opens exactly that channel in the system settings', () => {
    const bridgeKt = read('java/fr/emse/canari/MailWatchBridge.kt');
    expect(bridgeKt).toContain('EXTRA_CHANNEL_ID, MAIL_WATCH_CHANNEL_ID');
  });
});
