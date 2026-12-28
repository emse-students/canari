import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The Android message notification: who is named above each line, and which avatar answers are
 * remembered.
 *
 * Both are Kotlin in `CanariFirebaseMessagingService.kt`, which no JVM test here compiles - so, as
 * `initialsFallback.test.ts` does, the decisions are pinned in the source. What they look like on a
 * phone is read on the Mi 9T and recorded in `docs/wiki/frontend/mobile.md`.
 */
const here = dirname(fileURLToPath(import.meta.url));
const ANDROID = resolve(here, '../../../src-tauri/gen/android/app/src/main');
const kotlin = readFileSync(
  join(ANDROID, 'java/fr/emse/canari/CanariFirebaseMessagingService.kt'),
  'utf8'
);
const stringsFr = readFileSync(join(ANDROID, 'res/values/strings.xml'), 'utf8');
const stringsEn = readFileSync(join(ANDROID, 'res/values-en/strings.xml'), 'utf8');

/** The body of one Kotlin function, from its signature to the next declaration at its depth. */
function body(signature: string): string {
  const start = kotlin.indexOf(signature);
  expect(start).toBeGreaterThan(-1);
  const next = kotlin.indexOf('\n        private fun ', start + signature.length);
  return kotlin.slice(start, next === -1 ? undefined : next);
}

describe('a message notification names every author (user, 2026-10-01)', () => {
  it('labels our own lines "Toi" / "You" (the tu voice, 2026-12-24), a name beside a name', () => {
    expect(stringsFr).toContain('<string name="notif_sender_self">Toi</string>');
    expect(stringsEn).toContain('<string name="notif_sender_self">You</string>');
  });

  it('takes the title and the group flag from ConversationShape, after the shortcut is known', () => {
    // On API 30+ SystemUI titles a shortcut-backed post with the shortcut's label, so a DM in the
    // group shape read its sender twice (owner, 2026-11-11). The decision itself is pinned by the
    // JVM test `ConversationShapeTest`; this pins that the builder applies it, and only once the
    // shortcut has been published.
    const shortcutAt = kotlin.indexOf('val conversationShortcutId = ');
    const shapeAt = kotlin.indexOf('val shape = ConversationShape.of(');
    expect(shortcutAt).toBeGreaterThan(-1);
    expect(shapeAt).toBeGreaterThan(shortcutAt);
    expect(kotlin).toContain('hasShortcut = conversationShortcutId != null');
    expect(kotlin).toContain('style.isGroupConversation = shape.groupConversation');
    expect(kotlin).not.toContain(
      'if (isGroup || namesEachSender) style.isGroupConversation = true'
    );
  });

  it("decides group or DM from the source's isGroup, the name only when it did not say", () => {
    // A third of production groups carry no name (push-payload.ts); the name rule read them as a DM
    // with their first speaker (review of #3344, M1). The push passes the payload's field, the
    // socket trigger the WebView's conversation type, a salon `true`; an unnamed group is titled
    // "Conversation de groupe", never with its first speaker.
    expect(kotlin).toContain(
      'val isGroup = ConversationShape.isGroup(groupName, senderName, declaredGroup)'
    );
    expect(kotlin.match(/declaredGroup = isGroup,/g)).toHaveLength(1);
    expect(kotlin).toContain('declaredGroup = kindIsGroup,');
    expect(kotlin).toContain('declaredGroup = true,');
    expect(kotlin).toContain('isGroup: Boolean?,');
    expect(kotlin).toContain('res.getString(R.string.notif_unnamed_group)');
    expect(stringsFr).toContain(
      '<string name="notif_unnamed_group">Conversation de groupe</string>'
    );
    expect(stringsEn).toContain('<string name="notif_unnamed_group">Group conversation</string>');
  });

  it('keeps the conversation shortcut on the re-post of a failed reply', () => {
    expect(kotlin).toContain('existing.shortcutId?.let { setShortcutId(it) }');
  });

  it('is asked for by the two MESSAGE triggers and the salon push, and by nothing else', () => {
    // The MLS push, the WebSocket frame (DMs, groups and salons), and since 2026-11-01 the salon
    // push, whose line names its speaker under the salon's title (`ChannelBannerAuthor`). A reaction
    // (a sentence about the actor) is the fourth since 2026-12-27: it is a line of the conversation's
    // banner, so it is drawn as the messages draw it (and, on a banner that stands, in ITS shape).
    expect(kotlin.match(/namesEachSender = true/g)).toHaveLength(4);
    expect(kotlin).toContain('namesEachSender: Boolean = false');
  });
});

describe('an unreadable direct message does not repeat its sender (owner, 2026-11-11)', () => {
  const APPLE = resolve(here, '../../../src-tauri/gen/apple');
  const read = (path: string) => readFileSync(join(APPLE, path), 'utf8');

  it('Android picks the line through FallbackLine, given the group name', () => {
    // The decision itself is pinned by the JVM test `FallbackLineTest`.
    expect(kotlin).toContain(
      // `shownName`: the sender's nickname in that conversation, else the profile (2026-11-14).
      'buildFallbackText(appLocaleContext(this), shownName, groupName, kindIsGroup)'
    );
    expect(kotlin).toContain(
      'FallbackLine.Kind.NEW_MESSAGE -> res.getString(R.string.notif_new_message)'
    );
    expect(stringsFr).toContain('<string name="notif_new_message">Nouveau message</string>');
    expect(stringsEn).toContain('<string name="notif_new_message">New message</string>');
  });

  it('iOS reads the same rule in the extension and in the app', () => {
    const nse = read('canari_NSE/NotificationService.swift');
    const app = read('Sources/canari/canari_push.mm');
    // The extension's two fallbacks: no push context (the push's name), and the decrypt's (the
    // sender's nickname in that conversation when the phone holds one, owner 2026-11-14).
    expect(nse).toContain(
      'senderName: senderName, groupName: groupName, declared: isGroup, locale: nil'
    );
    expect(nse).toContain(
      'senderName: shownName, groupName: groupName, declared: kindIsGroup, locale: ctx.locale'
    );
    // The decrypted banner's title is the name the device holds, the push's, or the members' label.
    expect(nse.match(/groupName: titleName, declaredGroup: kindIsGroup,/g)).toHaveLength(1);
    // Both iOS paths title EVERY group push through the ONE Rust rule, declared in both headers
    // (`mobile/unnamed_group_label.rs`; sealed names slice B: an empty push name no longer means
    // unnamed).
    expect(nse).toMatch(/canari_native_unnamed_group_title\(\s*dir\.path, ctx\.userId, groupId/);
    expect(nse).not.toContain('groupName.isEmpty && isGroup == true');
    expect(app).toContain(
      'canari_native_unnamed_group_title(dir.UTF8String, ctx.userId.UTF8String'
    );
    expect(app).not.toContain('groupName.length == 0 && isGroup != nil');
    expect(app).toContain('CanariShowMessageNotification(shownName, titleName, body,');
    for (const header of ['canari_NSE/canari_mls_ffi.h', 'Sources/canari/canari_rust_bridge.h']) {
      expect(read(header), header).toContain('char *canari_native_unnamed_group_title(');
    }
    expect(nse).toContain('declared ?? (!groupName.isEmpty && groupName != senderName)');
    expect(nse).toContain('return localized("notif.message.new", locale: locale)');
    expect(app).toContain('CanariBuildFallbackText(shownName, groupName, kindIsGroup)');
    expect(app).toContain('shownName, NO, YES, nil, kindIsGroup);');
    expect(app).toContain('if (declared != nil) return declared.boolValue;');
    expect(app).toContain('return CanariLocalized(@"notif.message.new");');
    for (const bundle of ['canari_NSE', 'canari_iOS']) {
      expect(read(`${bundle}/fr.lproj/Localizable.strings`)).toContain(
        '"notif.message.new" = "Nouveau message";'
      );
      expect(read(`${bundle}/en.lproj/Localizable.strings`)).toContain(
        '"notif.message.new" = "New message";'
      );
      expect(read(`${bundle}/fr.lproj/Localizable.strings`)).toContain(
        '"notif.group.unnamed" = "Conversation de groupe";'
      );
      expect(read(`${bundle}/en.lproj/Localizable.strings`)).toContain(
        '"notif.group.unnamed" = "Group conversation";'
      );
    }
  });
});

describe('the avatar cache remembers "no picture", and only that', () => {
  const icon = body('private fun Context.cachedRemoteIcon(');

  it('writes the marker on a 404 and on nothing else', () => {
    expect(icon).toContain('} else if (code == 404) {');
    expect(icon.match(/absent\.writeBytes\(/g)).toHaveLength(1);
    const writeAt = icon.indexOf('absent.writeBytes(');
    expect(writeAt).toBeGreaterThan(icon.indexOf('} else if (code == 404) {'));
    expect(writeAt).toBeLessThan(icon.indexOf('} else {', icon.indexOf('code == 404')));
  });

  it('never remembers a 502, a 503 or a transport failure', () => {
    const otherwise = icon.slice(icon.indexOf('} else {', icon.indexOf('code == 404')));
    expect(otherwise).not.toContain('writeBytes');
    expect(otherwise).toContain('not remembered');
  });

  it('asks the image first and the marker second, on one clock, before any request', () => {
    // The two freshness tests live in ONE function (cachedIconState), image before marker, and
    // cachedRemoteIcon asks it before any request (the launcher shortcuts ask it alone).
    const state = body('private fun Context.cachedIconState(');
    const image = state.indexOf('cacheFile.lastModified()) < AVATAR_CACHE_MAX_AGE_MS');
    const marker = state.indexOf('absent.lastModified()) < AVATAR_CACHE_MAX_AGE_MS');
    expect(image).toBeGreaterThan(-1);
    expect(marker).toBeGreaterThan(image);
    const asked = icon.indexOf('cachedIconState(cacheFile)');
    const request = icon.indexOf('request() ?: return null');
    expect(asked).toBeGreaterThan(-1);
    expect(request).toBeGreaterThan(asked);
  });

  it('drops the marker when a picture arrives, and the picture when the answer is "none"', () => {
    expect(icon).toContain('absent.exists() && !absent.delete()');
    expect(icon).toContain('cacheFile.exists() && !cacheFile.delete()');
  });

  it('keeps the marker under the avatar_ prefix the device wipe erases', () => {
    // storage.rs empties `files/` by the prefix `avatar_`; a marker named otherwise would survive
    // a revocation and say, of a real person, that they have no photo.
    expect(kotlin).toContain('"${cacheFile.nameWithoutExtension}.absent"');
    // The cache file's name is the shared helper's (`AvatarIcon`, `AvatarIconRules`), read by the push.
    expect(kotlin).toContain('AvatarIcon.cacheFile(filesDir, userId)');
  });
});

describe('a conversation notification shows one identity (user, 2026-10-05)', () => {
  it('hands a group-shaped post to the platform as a conversation, through a shortcut', () => {
    // Never for a salon (2026-11-01): the shortcut cap is shared with the DMs and the share sheet.
    expect(kotlin).toContain(
      'else if (!groupId.startsWith("channel_") && (isGroup || namesEachSender))'
    );
    // Through the recorder, so the sign-out can erase it (sharing lot S5).
    expect(kotlin).toContain('ConversationShortcuts.push(context, info)');
    expect(kotlin).toContain('.setLongLived(true)');
    expect(kotlin).toContain('setShortcutId(conversationShortcutId)');
  });

  it('keeps the plain large icon only where the shortcut-less shape is kept', () => {
    expect(kotlin).toMatch(/\} else \{\s*setLargeIcon\(largeIcon\)\s*\}/);
  });

  it('never lends a face from a line it did not add (review of #2881, HIGH-1)', () => {
    // The second trigger of one message adds no line; its own icon then describes nothing shown,
    // so the large icon is the face of the line the shade shows last.
    expect(kotlin).toMatch(
      /\} else if \(alreadyPosted\) \{[\s\S]{0,500}val shownFace = style\.messages\s*\.lastOrNull \{ it\.person != null && it\.person\?\.name != selfPerson\.name \}\s*\?\.person\?\.icon\?\.toIcon\(/
    );
    // The reader's own inline reply is attributed to the style's user (`selfPerson`, or no Person):
    // its face is never the conversation's (review of #2888, LOW-2).
    expect(kotlin).toContain('previous.user');
  });

  it('retires the salon shortcuts once, and never on an unreadable record (review of #2888, LOW-3)', () => {
    // An unreadable record is not "nothing recorded": the removal answers null, and the done flag
    // is written only for a non-null answer, so the next start tries again.
    const shortcuts = readFileSync(
      resolve(
        here,
        '../../../src-tauri/plugins/tauri-plugin-gallery/android/src/main/java/ConversationShortcuts.kt'
      ),
      'utf8'
    );
    const record = readFileSync(
      resolve(
        here,
        '../../../src-tauri/plugins/tauri-plugin-gallery/android/src/main/java/ShortcutRecord.kt'
      ),
      'utf8'
    );
    const application = readFileSync(
      resolve(
        here,
        '../../../src-tauri/gen/android/app/src/main/java/fr/emse/canari/CanariApplication.kt'
      ),
      'utf8'
    );
    expect(shortcuts).toContain('val ids = record.readOrNull(context) ?: return null');
    // Said by class: the record is JSON, and its parse error would quote it (nativeLogContent.test.ts).
    expect(record).toMatch(/is unreadable: \$\{e\.javaClass\.simpleName\}"\)\s*null\s*\}/);
    expect(application).toMatch(
      /if \(removed != null\) \{\s*migrations\.edit\(\)\.putBoolean\(SALON_SHORTCUTS_RETIRED, true\)\.apply\(\)/
    );
  });
});

describe('an unnamed group with no label says why, at the level it deserves', () => {
  const APPLE = resolve(here, '../../../src-tauri/gen/apple');
  const nse = readFileSync(join(APPLE, 'canari_NSE/NotificationService.swift'), 'utf8');
  const app = readFileSync(join(APPLE, 'Sources/canari/canari_push.mm'), 'utf8');
  const ORDINARY = '"alone", "name-unknown", "no-name-file", "other-account", "no-tree"';

  it('Android: the ordinary reasons at info, any other reason at error', () => {
    expect(kotlin).toContain(`${ORDINARY} ->`);
    expect(kotlin).toMatch(/"no-tree" ->\s*Log\.i\(TAG, "\[GROUP_LABEL\]/);
    expect(kotlin).toMatch(
      /else ->\s*Log\.e\(TAG, "\[GROUP_LABEL\] [^"]*ERROR no label \(\$reason\)/
    );
  });

  it('iOS, the extension and the app process: the same split', () => {
    expect(nse).toContain(`case ${ORDINARY}:`);
    expect(nse).toMatch(
      /default:\s*NseLog\.log\.error\("\[CanariNSE\] \[GROUP_LABEL\][^"]*ERROR no label/
    );
    expect(app).toMatch(
      /\[@\[ @"alone", @"name-unknown", @"no-name-file", @"other-account", @"no-tree" \]\s*containsObject:reason\]/
    );
    expect(app).toMatch(
      /\} else \{\s*NSLog\(@"\[CanariPush\] \[GROUP_LABEL\] group=%@ ERROR no label/
    );
  });
});

describe('sealed names slice B: every group push asks the device for its name first', () => {
  const APPLE = resolve(here, '../../../src-tauri/gen/apple');
  const nse = readFileSync(join(APPLE, 'canari_NSE/NotificationService.swift'), 'utf8');
  const app = readFileSync(join(APPLE, 'Sources/canari/canari_push.mm'), 'utf8');

  // Whitespace-flattened, so a pin is a plain substring: no regex to mis-escape (the first version of the
  // precedence pins put an unescaped pipe pair in a pattern, which matched ANY source).
  const flat = (source: string) => source.replace(/\s+/g, ' ');

  it('the title is asked for EVERY group push, never only when the push names none', () => {
    expect(flat(kotlin)).toContain(
      'val titleName = if (kindIsGroup == true || learnsName) { (if (learnsName) null else heldName) ?: groupTitle(groupId, decrypted, groupName, cacheKey, pushServerAt, isGroup)'
    );
    expect(flat(nse)).toContain(
      '(kindIsGroup == true || learnsName) ? ((learnsName ? nil : heldName) ?? Self.groupTitle('
    );
    expect(flat(app)).toContain(
      'if ((kindIsGroup != nil && kindIsGroup.boolValue) || learnsName) { titleName = (learnsName ? nil : heldName) ?: CanariGroupTitle(groupId, decrypted, groupName, cacheKey, CanariServerInstantMs(data[@"createdAt"]), isGroup)'
    );
  });

  it('a name statement is learned only when the push did not declare a DM, and the kind reaches Rust', () => {
    // A DM peer holds the same MLS keys and can send a rename frame: a push the server declared a DM
    // (isGroup false) never lets the statement take the title call, whatever the plaintext says.
    expect(flat(kotlin)).toContain(
      'val learnsName = NameLesson.owed(decrypted?.nameStatementJson, isGroup) != null'
    );
    expect(flat(nse)).toContain(
      'let learnsName = isGroup != false && !(decrypted?.nameStatementJson ?? "").isEmpty'
    );
    expect(flat(app)).toContain('BOOL declaredDm = isGroup != nil && !isGroup.boolValue;');
    expect(flat(app)).toContain(
      'BOOL learnsName = !declaredDm && decrypted.nameStatementJson.length > 0;'
    );
    // ...and the declared kind rides the call as 1 group, 0 DM, -1 undeclared, for Rust's own refusal.
    expect(flat(kotlin)).toContain('when (declaredGroup) { true -> 1; false -> 0; null -> -1 }');
    expect(flat(nse)).toContain('declaredGroup == nil ? -1 : (declaredGroup == true ? 1 : 0))');
    expect(flat(app)).toContain('declaredGroup == nil ? -1 : (declaredGroup.boolValue ? 1 : 0)');
    for (const header of ['canari_NSE/canari_mls_ffi.h', 'Sources/canari/canari_rust_bridge.h']) {
      expect(flat(readFileSync(join(APPLE, header), 'utf8')), header).toContain(
        'int64_t server_at_ms, int32_t declared_kind);'
      );
    }
  });

  it('every reader hands the install cache key, read ONCE per push for the cache and the title', () => {
    expect(flat(kotlin)).toContain(
      'ctx.locale, cacheKey, decrypted?.nameStatementJson ?: "", serverAtMs, when (declaredGroup)'
    );
    expect(kotlin).toMatch(/val cacheKey = NativeCacheKey\.retrieve\(this\)/);
    expect(kotlin).toContain('pushServerAt, cacheKey)');
    expect(kotlin).toContain(
      'groupTitle(groupId, decrypted, groupName, cacheKey, pushServerAt, isGroup)'
    );
    expect(nse).toContain('decrypted?.nameStatementJson ?? "", serverAtMs,');
    expect(nse).toContain('let cacheKey = Self.retrieveNativeCacheKey()');
    expect(nse).toContain('isGroup: isGroup, result: msg, cacheKey: cacheKey)');
    expect(nse).toContain('canari_native_seal_cache_line(cacheKey, plainLine)');
    expect(flat(app)).toContain(
      '(ctx.locale ?: @"").UTF8String, cacheKey.UTF8String, (decrypted.nameStatementJson ?: @"").UTF8String, serverAtMs, declaredGroup == nil'
    );
    expect(app).toContain('NSString *cacheKey = CanariRetrieveNativeCacheKey();');
    expect(app).toContain('isGroup, decrypted, cacheKey);');
    expect(app).toContain('CanariGroupTitle(groupId, decrypted, groupName, cacheKey,');
    for (const header of ['canari_NSE/canari_mls_ffi.h', 'Sources/canari/canari_rust_bridge.h']) {
      expect(readFileSync(join(APPLE, header), 'utf8'), header).toContain(
        'const char *name_statement_json, int64_t server_at_ms,'
      );
    }
  });

  it('the [LEGACY] line is said once per process per group, in all three', () => {
    expect(kotlin).toContain('if (legacyTitledGroups.add(groupId)) Log.i(TAG,');
    expect(nse).toContain('Self.legacyTitledGroups.insert(groupId).inserted');
    expect(app).toMatch(
      /if \(firstTime\)\s*NSLog\(@"\[CanariPush\] \[GROUP_LABEL\] group=%@ \[LEGACY\]/
    );
  });

  it('every reader hands the plaintext name statement and the server time, and logs the lesson', () => {
    // The names copy learns a rename while the app is closed: the statement the decrypt already
    // read rides the per-push title call, and the reader says what Rust did with it.
    for (const source of [kotlin, nse, app]) {
      expect(source).toContain('nameStatement');
      expect(source).toContain('[GROUP_NAME_LEARN]');
      expect(source).toContain('nameLesson');
    }
  });

  it('a SILENT name frame (groupNamed) teaches the copy on Android, live and replayed', () => {
    // The silent frame decrypts to `plaintext-not-renderable` carrying its statement; the parser used
    // to drop the answer before reading it, so a group created while the app was closed had no copy.
    const flatKotlin = flat(kotlin);
    expect(flatKotlin).toContain('json.optJSONObject("nameStatement")?.toString(), )');
    expect(flatKotlin).toContain(
      '(outcome as? PushDecrypt.NothingToRender)?.let { learnSilentGroupName(groupId, it.nameStatementJson, pushServerAt, isGroup) }'
    );
    expect(flatKotlin).toContain(
      'learnSilentGroupName(fields.groupId, outcome.nameStatementJson, fields.pushServerAt, fields.isGroup)'
    );
    // One decision (`NameLesson.owed`, unit-tested on the JVM) and one lesson line for both paths.
    expect(flatKotlin).toContain('private fun logNameLesson(groupId: String, answer: JSONObject)');
    expect(flatKotlin).toContain('logNameLesson(groupId, answer)');
  });

  it('the device copy wins, then a name the push still carries, then the members', () => {
    for (const [source, sealed, legacy, members] of [
      [kotlin, 'source == "sealed"', 'serverName.isNotEmpty()', 'titled by its members'],
      [
        nse,
        'answer["source"] as? String == "sealed"',
        '!serverName.isEmpty',
        'titled by its members',
      ],
      [
        app,
        '[answer[@"source"] isEqual:@"sealed"]',
        'serverName.length > 0',
        'titled by its members',
      ],
    ]) {
      const at = (needle: string) => {
        const i = source.indexOf(needle);
        expect(i, needle).toBeGreaterThan(-1);
        return i;
      };
      expect(at(sealed)).toBeLessThan(at(legacy));
      expect(at(legacy)).toBeLessThan(at(members));
    }
  });
});

/**
 * SEALED NAMES SLICE C: the server knows no group's name, so the join-request push (`chat_join_ask`)
 * carries none - the device names the conversation from its own copy (`group_names.json`), through the
 * one Rust rule asked with no members, in all three native composers. A name the push still carries
 * (a server before slice C) comes next, then the fixed phrase.
 */
describe('sealed names slice C: the join-request push is named by the device', () => {
  const APPLE = resolve(here, '../../../src-tauri/gen/apple');
  const nse = readFileSync(join(APPLE, 'canari_NSE/NotificationService.swift'), 'utf8');
  const app = readFileSync(join(APPLE, 'Sources/canari/canari_push.mm'), 'utf8');

  it("the body is the device's name first, then a carried name, then the fixed phrase", () => {
    expect(kotlin).toMatch(
      /heldGroupName\(data\["groupId"\]\.orEmpty\(\)\)\s*\?: arg\.ifEmpty \{ res\.getString\(R\.string\.notif_chat_join_ask_body\) \}/
    );
    expect(nse).toMatch(
      /heldGroupName\(Self\.string\(userInfo\["groupId"\]\) \?\? ""\)\s*\?\? \(arg\.isEmpty \? Self\.localized\("notif\.social\.join_ask\.body"/
    );
    expect(app).toContain(
      'NSString *held = CanariHeldGroupName(groupId, @"[JOIN_ASK]", CanariRetrieveNativeCacheKey());'
    );
    expect(app).toContain(
      '*body = held ?: (arg.length > 0 ? arg : CanariLocalized(@"notif.social.join_ask.body"));'
    );
  });

  it('asks the one Rust rule with no members, and takes only its sealed answer', () => {
    const held = body('private fun heldGroupName(');
    expect(held).toMatch(/ctx\.userId, groupId, "", ctx\.locale,\s*cacheKey,/);
    expect(held).toContain('answer.optString("source") == "sealed"');
    expect(nse).toContain(
      'dir.path, ctx.userId, groupId, "", ctx.locale, cacheKey ?? Self.retrieveNativeCacheKey(), "", 0, -1)'
    );
    expect(app).toMatch(
      /groupId\.UTF8String, "",\s*\(ctx\.locale \?: @""\)\.UTF8String,\s*cacheKey\.UTF8String,\s*"",\s*0,\s*-1\);/
    );
    for (const source of [nse, app]) {
      expect(source).toContain('[JOIN_ASK]');
      expect(source).toContain('no name held');
    }
    expect(held).toContain('"[JOIN_ASK]"');
  });

  it('a push that declares no kind is a group when the device holds its name (2026-12-08)', () => {
    // The server sends no isGroup when it could not read the group row, and an empty name: the name
    // rule read that as a DM and the banner took the SENDER's name. The held (sealed) name is the
    // evidence; with neither, the DM title is logged at error level.
    expect(kotlin).toContain('ConversationShape.resolveDeclared(isGroup, heldName != null)');
    expect(kotlin).toContain('heldGroupName(groupId, "[GROUP_KIND]", cacheKey)');
    expect(kotlin).toMatch(/Log\.w\(TAG, "\[GROUP_KIND\][^\n]*no kind/);
    expect(nse).toContain('let kindIsGroup: Bool? = isGroup ?? (heldName != nil ? true : nil)');
    expect(nse).toMatch(/heldGroupName\(groupId, tag: "\[GROUP_KIND\]", cacheKey: cacheKey\)/);
    expect(nse).toMatch(/log\.warning\("\[CanariNSE\] \[GROUP_KIND\][^\n]*no kind/);
    expect(app).toContain('NSNumber *kindIsGroup = isGroup ?: (heldName != nil ? @YES : nil);');
    expect(app).toContain('CanariHeldGroupName(groupId, @"[GROUP_KIND]", cacheKey)');
    expect(app).toMatch(/\[GROUP_KIND\] group=%@ WARN the push declared no kind/);
  });
});
