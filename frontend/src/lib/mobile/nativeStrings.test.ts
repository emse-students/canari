import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { foldForSearch } from '$lib/utils/textFold';

/**
 * Native string-resource guardrail, both platforms.
 *
 * Neither half of this is checked by anything else: the two native projects are verified by
 * COMPILING, and a resource file compiles whatever it says.
 *
 * The per-platform blocks hold the resource files against EACH OTHER, so a sentence that never
 * entered a table used to be invisible to both: six of them were found in the Swift and ObjC
 * sources the day after this file was written. The last block closes that hole for both platforms
 * at once - see `describe('Native sources, both platforms')` for what it can and cannot see.
 *
 * Three things can drift on the Android side and NOTHING else reports them:
 *   - a `R.string.x` that no `strings.xml` declares. The Android build catches this one, but only
 *     when someone runs it, and an APK build is the slowest feedback loop in this repository.
 *   - a key declared in `values/` and forgotten in `values-en/`. This one NOTHING catches: Android
 *     silently falls back to the default resource, so an English phone shows French and the build
 *     is green. It is the exact failure this file was written after.
 *   - a French sentence left hardcoded in a `.kt`. Compiles, ships, and is untranslatable forever.
 *
 * The third is caught by its accents. That is a heuristic, not a proof - an unaccented French
 * literal slips through - but every user-visible string this app had in Kotlin on 2026-08-16 carried
 * one, and the check costs nothing. Anything it flags is either a string that belongs in
 * `strings.xml` or a comment that should not have been a literal.
 */
const here = dirname(fileURLToPath(import.meta.url));

const ANDROID_ROOT = resolve(here, '../../../src-tauri/gen/android/app/src/main');
const KOTLIN_DIR = join(ANDROID_ROOT, 'java/fr/emse/canari');
const STRINGS_FR = join(ANDROID_ROOT, 'res/values/strings.xml');
const STRINGS_EN = join(ANDROID_ROOT, 'res/values-en/strings.xml');
const MANIFEST = join(ANDROID_ROOT, 'AndroidManifest.xml');

/**
 * Keys that exist ONLY in the default resources, on purpose: they are the brand, which is the same
 * word in every language. Anything else missing from `values-en/` is a translation that was
 * forgotten, not a decision.
 */
const BRAND_ONLY = ['app_name', 'main_activity_title'];

/** Every `<string name="x">value</string>` of a resource file, as a Map. */
function parseStrings(path: string): Map<string, string> {
  const source = readFileSync(path, 'utf8');
  const entries = new Map<string, string>();
  for (const m of source.matchAll(
    /<string name="([^"]+)"(?:\s+[\w:]+="[^"]*")*\s*>([\s\S]*?)<\/string>/g
  )) {
    entries.set(m[1], m[2]);
  }
  return entries;
}

const kotlinFiles = readdirSync(KOTLIN_DIR)
  .filter((f) => f.endsWith('.kt'))
  .map((f) => ({ name: f, source: readFileSync(join(KOTLIN_DIR, f), 'utf8') }));

const fr = parseStrings(STRINGS_FR);
const en = parseStrings(STRINGS_EN);

describe('Android string resources', () => {
  it('parses both resource files', () => {
    // A typo in the XML would otherwise turn every assertion below into a vacuous pass.
    expect(kotlinFiles.length).toBeGreaterThan(5);
    expect(fr.size).toBeGreaterThan(20);
    expect(en.size).toBeGreaterThan(20);
  });

  it('declares every R.string a Kotlin source reads', () => {
    const missing: string[] = [];
    for (const { name, source } of kotlinFiles) {
      for (const m of source.matchAll(/R\.string\.(\w+)/g)) {
        if (!fr.has(m[1])) missing.push(`${name}: R.string.${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('translates every key into English, the brand aside', () => {
    const untranslated = [...fr.keys()].filter((k) => !en.has(k) && !BRAND_ONLY.includes(k));
    expect(untranslated).toEqual([]);
  });

  it('declares nothing in English that the default resources do not have', () => {
    // An orphan here means a rename landed in one file only: `values-en/` would answer for the old
    // key and `values/` for the new one, so the two languages would show DIFFERENT strings.
    const orphans = [...en.keys()].filter((k) => !fr.has(k));
    expect(orphans).toEqual([]);
  });

  it('keeps the same format arguments in both languages', () => {
    // `getString(key, arg)` passes its arguments positionally. A translation that drops `%1$s`
    // silently loses the salon name; one that adds a `%2$s` throws at runtime, in a background
    // notification, where nobody sees the stack.
    const mismatched: string[] = [];
    for (const [key, value] of fr) {
      const other = en.get(key);
      if (other === undefined) continue;
      const args = (s: string) => (s.match(/%\d+\$[sd]/g) ?? []).sort().join(',');
      if (args(value) !== args(other)) mismatched.push(key);
    }
    expect(mismatched).toEqual([]);
  });

  it('declares no string nothing reads', () => {
    const manifest = readFileSync(MANIFEST, 'utf8');
    const used = new Set<string>();
    for (const { source } of kotlinFiles) {
      for (const m of source.matchAll(/R\.string\.(\w+)/g)) used.add(m[1]);
    }
    for (const m of manifest.matchAll(/@string\/(\w+)/g)) used.add(m[1]);
    const dead = [...fr.keys()].filter((k) => !used.has(k));
    expect(dead).toEqual([]);
  });

  it('leaves no French sentence hardcoded in Kotlin', () => {
    const ACCENTED = /[àâäçéèêëîïôöùûüÿœæÀÂÄÇÉÈÊËÎÏÔÖÙÛÜŸŒÆ]/;
    const offenders: string[] = [];
    for (const { name, source } of kotlinFiles) {
      source.split('\n').forEach((line, i) => {
        const trimmed = line.trim();
        // Comments may carry French freely - they are read by us, not by the user.
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
        for (const m of line.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
          if (ACCENTED.test(m[0])) offenders.push(`${name}:${i + 1} ${m[0]}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe('Android notification strings', () => {
  it('resolves every user-visible string through the app locale, never the system one', () => {
    // `appLocaleContext` exists because the Français/English toggle in Canari's settings and the
    // phone's language are two different settings. A bare `context.getString(...)` in a
    // notification path answers the second one - right for most users, wrong and invisible for the
    // ones whose settings disagree. `app_name` is exempt: it is the brand in every language.
    const strays: string[] = [];
    for (const { name, source } of kotlinFiles) {
      if (name === 'AppLocale.kt') continue;
      source.split('\n').forEach((line, i) => {
        for (const m of line.matchAll(/getString\(R\.string\.(\w+)/g)) {
          if (m[1] === 'app_name') continue;
          // The receiver, not the call, is what decides the language. A bare `getString` is the
          // Service itself, which is the system locale - so an absent receiver is a stray too.
          const receiver = line.slice(0, m.index);
          const localised =
            receiver.endsWith('res.') || /appLocaleContext\([^)]*\)\.$/.test(receiver);
          if (!localised) strays.push(`${name}:${i + 1} ${m[0]}`);
        }
      });
    }
    expect(strays).toEqual([]);
  });

  it('keeps one copy of the pending-sync nudge, reachable without a Service', () => {
    const service = kotlinFiles.find((f) => f.name === 'CanariFirebaseMessagingService.kt')!.source;
    // It used to exist twice, verbatim: once static for the workers and once instance for the
    // service. Two chances to update the wording, one certainty of forgetting.
    expect(service.match(/fun showPendingSyncNotification\(/g)).toHaveLength(1);
    expect(service).toContain('internal fun showPendingSyncNotification(context: Context)');
  });

  it('names the five notification channels from resources', () => {
    const application = kotlinFiles.find((f) => f.name === 'CanariApplication.kt')!.source;
    for (const channel of ['messages', 'social', 'forms', 'calls', 'mentions']) {
      expect(application).toContain(`R.string.notif_channel_${channel}_name`);
      expect(application).toContain(`R.string.notif_channel_${channel}_desc`);
    }
  });
});

const APPLE_ROOT = resolve(here, '../../../src-tauri/gen/apple');
const BUNDLES = ['canari_iOS', 'canari_NSE'];

/** Every `"key" = "value";` of a `.strings` file. */
function parseLproj(bundle: string, lang: string, file: string): Map<string, string> {
  const path = join(APPLE_ROOT, bundle, `${lang}.lproj`, file);
  const entries = new Map<string, string>();
  for (const m of readFileSync(path, 'utf8').matchAll(/^"([^"]+)"\s*=\s*"(.*)";/gm)) {
    entries.set(m[1], m[2]);
  }
  return entries;
}

describe('iOS string resources', () => {
  // Same invariant, the other platform's spelling - and a harsher failure than Android's. Both
  // resolvers (`CanariLocalized`, `NotificationService.localized`) pass `value: key`, so a key
  // missing from one `.lproj` ships a notification body reading `notif.message.from`. There is no
  // default table to fall back to, because the table is chosen by the app's locale, not the OS's.

  it.each(BUNDLES)('%s translates every key both ways', (bundle) => {
    const frLproj = parseLproj(bundle, 'fr', 'Localizable.strings');
    const enLproj = parseLproj(bundle, 'en', 'Localizable.strings');
    expect(frLproj.size).toBeGreaterThan(3);
    expect([...frLproj.keys()].sort()).toEqual([...enLproj.keys()].sort());
  });

  it('keeps the same format arguments in both languages', () => {
    const mismatched: string[] = [];
    for (const bundle of BUNDLES) {
      const frLproj = parseLproj(bundle, 'fr', 'Localizable.strings');
      const enLproj = parseLproj(bundle, 'en', 'Localizable.strings');
      for (const [key, value] of frLproj) {
        // `%@` is positional here too, and the same silent loss applies.
        const args = (s: string) => (s.match(/%@/g) ?? []).length;
        if (args(value) !== args(enLproj.get(key) ?? '')) mismatched.push(`${bundle}/${key}`);
      }
    }
    expect(mismatched).toEqual([]);
  });

  it('describes every permission it asks for, in both languages', () => {
    // An empty usage description is an immediate App Store rejection, and an untranslated one is
    // an English sentence in a French system dialog.
    const frInfo = parseLproj('canari_iOS', 'fr', 'InfoPlist.strings');
    const enInfo = parseLproj('canari_iOS', 'en', 'InfoPlist.strings');
    expect([...frInfo.keys()].sort()).toEqual([...enInfo.keys()].sort());
    for (const [, value] of [...frInfo, ...enInfo]) expect(value.length).toBeGreaterThan(10);
  });
});

/**
 * The seam between the SERVER's closed set of notification kinds and the four native tables that
 * have to spell each one.
 *
 * Since 2026-08-19 `social-service` sends a `contentKey` instead of a French sentence, and each
 * platform writes the sentence from its own table. Nothing else connects the two sides: adding a
 * key server-side with no matching resource does not fail any build - the phone silently keeps the
 * server's compatibility wording, which is the exact "French for everyone" this replaced, only now
 * invisible because it looks deliberate.
 *
 * The key set is read from `push-content.ts` rather than restated, so a key added there and
 * forgotten everywhere else fails HERE rather than on somebody's phone.
 */
describe('Server-composed push keys reach every native table', () => {
  const PUSH_CONTENT = resolve(here, '../../../../apps/social-service/src/push/push-content.ts');
  const PUSH_CATEGORY = resolve(
    here,
    '../../../../apps/chat-delivery-service/src/services/push-category.ts'
  );

  /** The `PushContentKey` union, read out of the source. */
  const serverKeys = (() => {
    const source = readFileSync(PUSH_CONTENT, 'utf8');
    const union = source.match(/export type PushContentKey =([\s\S]*?);/);
    if (!union) throw new Error('PushContentKey union not found in push-content.ts');
    const social = [...union[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    // chat-delivery composes one of its own (`chat_join_ask`) through the same native tables: its
    // keys are the `chat_` ones of its category map, so a key added there cannot skip them either.
    const categories = readFileSync(PUSH_CATEGORY, 'utf8');
    const chat = [...categories.matchAll(/^\s*(chat_[a-z_]+):/gm)].map((m) => m[1]);
    return [...social, ...chat];
  })();

  /** Keys whose title names the actor take an extra `%s`; the rest are fixed sentences. */
  const androidNames = (key: string) => [`notif_${key}_title`, `notif_${key}_body`];
  const iosNames = (key: string) => {
    const dotted = key
      .replace(/^social_/, 'social.')
      .replace(/^chat_/, 'social.')
      .replace(/^form_/, 'form.')
      .replace(/^event_/, 'event.');
    return [`notif.${dotted}.title`, `notif.${dotted}.body`];
  };

  it('finds the server key set at all', () => {
    expect(serverKeys.length).toBeGreaterThan(3);
    expect(serverKeys).toContain('social_comment');
    expect(serverKeys).toContain('chat_join_ask');
  });

  it('says "someone" in every table when an ask names nobody - an id never reaches a lock screen', () => {
    expect(fr.has('notif_chat_join_ask_anon_title')).toBe(true);
    expect(en.has('notif_chat_join_ask_anon_title')).toBe(true);
    for (const bundle of BUNDLES) {
      for (const lang of ['fr', 'en']) {
        const table = parseLproj(bundle, lang, 'Localizable.strings');
        expect(table.has('notif.social.join_ask_anon.title'), `${bundle}/${lang}`).toBe(true);
      }
    }
  });

  it.each(serverKeys)('%s is spelled in both Android tables', (key) => {
    for (const name of androidNames(key)) {
      expect(fr.has(name), `${name} missing from values/strings.xml`).toBe(true);
      expect(en.has(name), `${name} missing from values-en/strings.xml`).toBe(true);
    }
  });

  it.each(serverKeys)('%s is spelled in all four iOS tables', (key) => {
    for (const bundle of BUNDLES) {
      const frLproj = parseLproj(bundle, 'fr', 'Localizable.strings');
      const enLproj = parseLproj(bundle, 'en', 'Localizable.strings');
      for (const name of iosNames(key)) {
        expect(frLproj.has(name), `${name} missing from ${bundle}/fr.lproj`).toBe(true);
        expect(enLproj.has(name), `${name} missing from ${bundle}/en.lproj`).toBe(true);
      }
    }
  });

  it('is handled by both native composers, not merely declared', () => {
    // A key with resources that no `when`/`switch` names renders the server's wording anyway.
    const kotlin = kotlinFiles.find((f) => f.name === 'CanariFirebaseMessagingService.kt');
    const swift = readFileSync(join(APPLE_ROOT, 'canari_NSE', 'NotificationService.swift'), 'utf8');
    const objc = readFileSync(join(APPLE_ROOT, 'Sources', 'canari', 'canari_push.mm'), 'utf8');
    for (const key of serverKeys) {
      expect(kotlin?.source.includes(`"${key}"`), `${key} unhandled in Kotlin`).toBe(true);
      expect(
        swift.includes(`"${key}"`) || swift.includes(key.replace(/^social_/, '')),
        `${key} unhandled in the NSE`
      ).toBe(true);
      expect(
        objc.includes(`@"${key}"`) || objc.includes(key.replace(/^social_/, '')),
        `${key} unhandled in canari_push.mm`
      ).toBe(true);
    }
  });
});

describe('A form opening push names the association and the form (reading of 2026-11-23)', () => {
  const STEMS = ['opening_soon', 'open'];

  it('has a named title and body in both Android tables and all four iOS tables', () => {
    for (const stem of STEMS) {
      for (const name of [`notif_form_${stem}_title_named`, `notif_form_${stem}_body_named`]) {
        expect(fr.has(name), name).toBe(true);
        expect(en.has(name), name).toBe(true);
      }
      for (const bundle of BUNDLES) {
        for (const lang of ['fr', 'en']) {
          const table = parseLproj(bundle, lang, 'Localizable.strings');
          for (const name of [`notif.form.${stem}.title_named`, `notif.form.${stem}.body_named`]) {
            expect(table.has(name), `${bundle}/${lang} ${name}`).toBe(true);
          }
        }
      }
    }
  });

  it('every native composer reads the actor and the title for these keys', () => {
    const kotlin = kotlinFiles.find((f) => f.name === 'CanariFirebaseMessagingService.kt')?.source;
    const swift = readFileSync(join(APPLE_ROOT, 'canari_NSE', 'NotificationService.swift'), 'utf8');
    const objc = readFileSync(join(APPLE_ROOT, 'Sources', 'canari', 'canari_push.mm'), 'utf8');
    for (const stem of STEMS) {
      expect(kotlin, `Kotlin ${stem}`).toContain(`R.string.notif_form_${stem}_title_named, actor`);
      expect(kotlin, `Kotlin ${stem}`).toContain(`R.string.notif_form_${stem}_body_named, arg`);
    }
    expect(swift).toContain('title_named", actor');
    expect(swift).toContain('body_named", arg');
    expect(objc).toContain('.title_named"]), actor]');
    expect(objc).toContain('.body_named"]), arg]');
  });
});

describe('An opening told to followers names the association and the title on every composer', () => {
  it.each(['booking_open', 'event_open'])('%s reads the actor and the fragment', (stem) => {
    const kotlin = kotlinFiles.find((f) => f.name === 'CanariFirebaseMessagingService.kt')?.source;
    const swift = readFileSync(join(APPLE_ROOT, 'canari_NSE', 'NotificationService.swift'), 'utf8');
    const objc = readFileSync(join(APPLE_ROOT, 'Sources', 'canari', 'canari_push.mm'), 'utf8');
    expect(kotlin).toContain(`R.string.notif_social_${stem}_title, actor`);
    expect(kotlin).toContain(`R.string.notif_social_${stem}_body`);
    expect(swift).toContain(`actorTitled("${stem}")`);
    expect(objc).toContain(`@"social_${stem}" : @"${stem}"`);
  });
});

describe('Native sources, both platforms', () => {
  /**
   * NO NATIVE SOURCE MAY CARRY A LITERAL A TABLE ALREADY TRANSLATES.
   *
   * The two blocks above hold resource files against each other, which cannot see a sentence that
   * never entered a table - the hole the six iOS literals of 2026-08-17 went through. This one
   * needs no wordlist and no accent heuristic: it asks whether the same words already exist as a
   * translated value, which is the definition of the defect. A literal it flags is either a string
   * that belongs in the table, or a duplicate of one that is already there and will drift from it.
   *
   * COMPARED FOLDED (lowercase, accents stripped, Swift `\u{...}` decoded) because that is exactly
   * how the previous defect was spelled: `Repondre` for `Répondre`, `Appel vid\u{00e9}o entrant`
   * for `Appel vidéo entrant`. An exact match would have found neither.
   *
   * ONLY THE FRENCH SIDE OF EACH TABLE IS THE CORPUS, and that is not a shortcut. Every identifier
   * these sources carry is English by rule - the push `"channel"` type and the `"reply"` action id
   * both fold onto an English translation, and neither is a user-visible string. French is the one
   * language in which a literal cannot be an identifier, which is what makes this check need no
   * exemption list.
   *
   * WHAT IT CANNOT SEE, stated so a green run is not read as more than it is: a French literal
   * whose wording exists in no table at all. Nothing catches that but the Kotlin accent heuristic
   * above, and on iOS nothing at all.
   */
  const APPLE_SOURCES = [
    { dir: join(APPLE_ROOT, 'Sources/canari'), exts: ['.mm', '.h'] },
    { dir: join(APPLE_ROOT, 'canari_NSE'), exts: ['.swift'] },
  ];

  /**
   * Lowercase, diacritics stripped, `\u{...}` and `\'` decoded, and stripped of whatever decorates
   * the sentence at either end.
   *
   * THE DECORATION STRIP IS LOAD-BEARING, not tidiness: the two call literals were spelled
   * `"\u{1f4f9} Appel vid\u{00e9}o entrant"`, an emoji the table does not carry followed by a
   * sentence it does. Equality on the raw value finds neither, which is the same failure as the
   * accent heuristic - a check that cannot fire on the defect it was written for. Applied to BOTH
   * sides, so a literal that drops a table value's final full stop still matches.
   */
  function fold(value: string): string {
    return foldForSearch(
      value
        .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/\\'/g, "'")
    )
      .replace(/^[^\p{L}\p{N}]+/u, '')
      .replace(/[^\p{L}\p{N}]+$/u, '');
  }

  /** Every French value of both platforms, folded, mapped back to where it is declared. */
  const translated = new Map<string, string>();
  for (const [key, value] of fr) {
    // The brand is the same word in every language, so a `"Canari"` in a source is not an
    // untranslated string - it is the app's name. Same exemption as `values-en/`.
    if (!BRAND_ONLY.includes(key) && value.trim().length > 0) {
      translated.set(fold(value), `android/${key}`);
    }
  }
  for (const bundle of BUNDLES) {
    for (const [key, value] of parseLproj(bundle, 'fr', 'Localizable.strings')) {
      if (value.trim().length > 0) translated.set(fold(value), `${bundle}/${key}`);
    }
  }

  const appleFiles = APPLE_SOURCES.flatMap(({ dir, exts }) =>
    readdirSync(dir)
      .filter((f) => exts.some((e) => f.endsWith(e)))
      .map((f) => ({ name: f, source: readFileSync(join(dir, f), 'utf8') }))
  );

  it('reads both platforms', () => {
    // A wrong path would turn the assertion below into a vacuous pass.
    expect(appleFiles.length).toBeGreaterThan(5);
    expect(translated.size).toBeGreaterThan(20);
  });

  it('leaves no literal a table already translates', () => {
    const offenders: string[] = [];
    for (const { name, source } of [...kotlinFiles, ...appleFiles]) {
      source.split('\n').forEach((line, i) => {
        const trimmed = line.trim();
        // A comment may quote a sentence freely - that is documentation, not a shipped string.
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
        for (const m of line.matchAll(/"(?:[^"\\\n]|\\.)*"/g)) {
          const declaredBy = translated.get(fold(m[0].slice(1, -1)));
          if (declaredBy) offenders.push(`${name}:${i + 1} ${m[0]} -> ${declaredBy}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});

describe('Mention tokens in a native banner', () => {
  /**
   * A decrypted body carries `@[<64 hex>]`, and a banner printing it raw is the backlog's "a
   * mention notification shows a 64-character hex id". Android rendered it since 2026-09-05; both
   * iOS composers printed it until 2026-10-04. Nothing here runs Swift or ObjC, so this holds the
   * three renderers and their words in place - the behaviour is owed a reading on an iPhone.
   */
  const swift = readFileSync(join(APPLE_ROOT, 'canari_NSE', 'NotificationService.swift'), 'utf8');
  const objc = readFileSync(join(APPLE_ROOT, 'Sources', 'canari', 'canari_push.mm'), 'utf8');
  const kotlin =
    kotlinFiles.find((f) => f.name === 'CanariFirebaseMessagingService.kt')?.source ?? '';

  it('renders the tokens on every composer that shows a decrypted body', () => {
    expect(kotlin).toMatch(/renderMentions\(it, myUserId/);
    expect(swift).toMatch(/content\.body = Self\.renderMentions\(body/);
    expect(swift).toMatch(/body\.map \{\s*Self\.renderMentions\(/);
    expect(objc).toMatch(/CanariRenderMentions\(body,/);
  });

  it("names the mentioned person from the phone's own copy of names, never from the push (WP-MENTION-NAME)", () => {
    // Each renderer reads `display_names.json` lazily, at most once per banner, and only when the
    // file names the account in the push context.
    expect(kotlin).toMatch(/lazy \{ loadMentionNames\(myUserId\?\.lowercase\(\)\) \}/);
    expect(kotlin).toMatch(/optString\("userId"\)\.equals\(me, ignoreCase = true\)/);
    expect(swift).toMatch(/names = loadMentionNames\(myUserId: myUserId\?\.lowercased\(\)\)/);
    expect(swift).toMatch(/\(root\["userId"\] as\? String\)\?\.lowercased\(\) == me/);
    expect(objc).toMatch(/_names = CanariReadDisplayNames\(_me, &unusable\);/);
    expect(objc).toMatch(
      /book\.onFirstRead = \^\(NSString \*_Nullable unusable\) \{\s*CanariLogMentionNamesUnusable\(unusable\);/
    );
    expect(objc).toMatch(/\[\[owner lowercaseString\] isEqualToString:me\]/);
  });

  it('names the AUTHOR of a salon mention of this reader, from the same copy (WP-MENTION-NAME)', () => {
    // On iOS a salon mention of the reader names its author in the subtitle. On Android, since
    // 2026-11-01, the salon line names its SPEAKER itself (`ChannelBannerAuthor`), so the "<name>
    // mentioned you" line went - the body says "@vous" under the name. One book per banner feeds the
    // speaker and the tokens. An MLS banner is untouched - its push already names the sender.
    expect(kotlin).not.toMatch(/mentionAuthorLine\(/);
    expect(kotlin).toMatch(/renderMentions\(body, myUserId, res, nameBook\)/);
    expect(swift).toMatch(/if mentionsMe \{\s*content\.subtitle = Self\.mentionAuthorLine\(/);
    expect(swift).toMatch(
      /localizedFormat\("notif\.social\.mention\.title", who, locale: locale\)/
    );
    expect(objc).toMatch(
      /if \(namesMentionAuthor && mentionsMe\) \{\s*subtitle = CanariMentionAuthorLine\(senderId, nameBook, senderName\);/
    );
    expect(objc).toMatch(/shownMentionsMe,\s*initialsName, YES, NO, names, nil\);/);
    expect(objc).toMatch(/decrypted, NO,\s*shownName, NO, YES, nil, kindIsGroup\);/);
  });

  it("reads a salon banner's names ONCE and says why they are missing ONCE (iOS, 2026-11-01)", () => {
    // The speaker, the author line and the tokens share one read: the ObjC handler hands the book its
    // speaker read to the builder, and the NSE decides the speaker before it renders the tokens. The
    // reason is said by whichever reader reads first - the speaker's UNNAMED line, or, when the
    // speaker did not read, the `display_names.json names nobody` line - never both.
    expect(objc).toMatch(
      /CanariSalonSpeaker\(\s*showsMessage, authorProven, shownSenderId, names,\s*CanariConversationNicknameLookup\([^;]*\),\s*channelId, &initialsName\);/
    );
    expect(objc).toMatch(/NSDictionary \*book = \[names names\];/);
    expect(objc).toMatch(
      /if \(!names\.hasRead\) \{\s*names\.onFirstRead = \^\(NSString \*_Nullable unusable\) \{\s*CanariLogSalonNamesUnusable\(unusable, channelId\);/
    );
    expect(objc).not.toMatch(/CanariReadDisplayNames\(myUserId/);
    expect(swift).toMatch(/var namesReasonSaid = namesRead\.hasRead/);
    expect(swift).toMatch(/Self\.logSalonNamesUnusable\(read\.unusable, channelId: channelId\)/);
    // The speaker is decided before the tokens are rendered, or `hasRead` would answer for them.
    expect(swift.indexOf('book: namesRead.read)')).toBeGreaterThan(-1);
    expect(swift.indexOf('book: namesRead.read)')).toBeLessThan(
      swift.indexOf('var namesReasonSaid = namesRead.hasRead')
    );
    // `no-names` - a file of this account naming nobody - is a fault on all three composers.
    expect(swift).toContain(
      '["unreadable", "no-names", "no-sender-id", "no-account"].contains(reason)'
    );
    expect(objc).toContain('@[ @"unreadable", @"no-names", @"no-sender-id", @"no-account" ]');
  });

  it('names the three words in all four iOS tables and both Android ones', () => {
    for (const bundle of BUNDLES) {
      for (const lang of ['fr', 'en']) {
        const table = parseLproj(bundle, lang, 'Localizable.strings');
        expect(table.has('notif.mention.you'), `${bundle}/${lang}`).toBe(true);
        expect(table.has('notif.mention.someone'), `${bundle}/${lang}`).toBe(true);
        expect(table.has('notif.mention.everyone'), `${bundle}/${lang}`).toBe(true);
        expect(table.has('notif.social.mention.title'), `${bundle}/${lang}`).toBe(true);
      }
    }
    for (const table of [fr, en]) {
      expect(table.has('notif_mention_you')).toBe(true);
      expect(table.has('notif_mention_someone')).toBe(true);
      expect(table.has('notif_mention_everyone')).toBe(true);
      expect(table.has('notif_social_mention_title')).toBe(true);
    }
  });
});

describe('Android strings.xml escaping', () => {
  // aapt2 reads a `<string>` body as a quoted-string grammar, not as plain XML text: a bare `'` or
  // `"` and a backslash-u without four hex digits fail `:app:mergeUniversalReleaseResources` ("Failed to
  // flatten XML"), which no JVM or Kotlin test and no debug compile reaches (v1.6.3-alpha.3, #2945).
  const files = [STRINGS_FR, STRINGS_EN];
  const bare = /(^|[^\\])['"]/;
  const badUnicode = /\\u(?![0-9a-fA-F]{4})/;

  for (const file of files) {
    it(`${file.replaceAll(String.fromCharCode(92), '/').split('/res/')[1]} is escaped the way aapt2 reads it`, () => {
      for (const [name, body] of parseStrings(file)) {
        expect(bare.test(body), `${name}: unescaped ' or " in ${JSON.stringify(body)}`).toBe(false);
        expect(
          badUnicode.test(body),
          `${name}: malformed unicode escape in ${JSON.stringify(body)}`
        ).toBe(false);
      }
    });
  }
});
