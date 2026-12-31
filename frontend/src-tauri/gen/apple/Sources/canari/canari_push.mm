#import "canari_push.h"
#import "canari_ios.h"
#import "canari_rust_bridge.h"
#import "KeyboardMediaBridge.h"

#import <CallKit/CallKit.h>
#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#import <PushKit/PushKit.h>
#import <Security/Security.h>
#import <UIKit/UIKit.h>
#import <UserNotifications/UserNotifications.h>
#import <WebKit/WebKit.h>
#include <fcntl.h>
#include <unistd.h>

#if __has_include(<FirebaseMessaging/FirebaseMessaging.h>)
#import <FirebaseMessaging/FirebaseMessaging.h>
#endif

#if __has_include(<BackgroundTasks/BackgroundTasks.h>)
#import <BackgroundTasks/BackgroundTasks.h>
#endif

static NSString *const kPushSecretKeychainService = @"canari_push_secret";
static NSString *const kPushSecretKeychainAccount = @"push_secret";
static NSString *const kCanariBundleId = @"fr.emse.canari";
static NSString *const kPendingPushSecretFileName = @"pending_push_secret.txt";
static NSString *const kPushContextFileName = @"push_context.json";
static NSString *const kMlsBinFileName = @"mls.bin";
static NSString *const kFcmCacheFileName = @"fcm_message_cache.ndjson";
/// Cross-process hand-off: what the notification shade acknowledged while the app was not running.
/// Read and cleared by the `read_and_clear_read_watermarks` Tauri command. Android twin: the same
/// name in CanariFirebaseMessagingService.appendReadWatermark.
static NSString *const kReadWatermarkFileName = @"read_watermarks.ndjson";
static const NSUInteger kMaxFcmCacheEntries = 50;
/// The event the page takes the cache on once an entry is on disk (`NATIVE_FCM_CACHE_EVENT`,
/// `fcmCacheSignal.ts`). Android twin: `FCM_CACHE_EVENT` in CanariFirebaseMessagingService.kt.
static NSString *const kFcmCacheEvent = @"canari:fcm-cache";
static void CanariTellPage(NSString *event, NSString *what, NSString *later);
static const int kWelcomeRaceRetries = 3;
static const useconds_t kWelcomeRaceRetryDelayUs = 1800000;
/// The initials disc drawn when no avatar can be fetched - see CanariInitialsImagePath. Twins of
/// Android's generateInitialsBitmap (96 px there; an attachment is shown larger than a large icon)
/// and of NotificationService.swift's own copy, which the appex cannot share.
static const CGFloat kCanariInitialsSize = 192;
static const CGFloat kCanariInitialsLetterRatio = 0.4;
static NSString *const kOutboxPendingFileName = @"outbox_pending.ndjson";

/// A log-safe summary of a deep link: scheme + host, the first path segment on an http(s) link
/// only (on a custom scheme the host IS the route and the first segment is already an id), and
/// whether a query or fragment was present. Never an id, a token or a parameter value. Twin of
/// `describeDeepLink` in frontend/src/lib/utils/logSanitize.ts.
static NSString *CanariDescribeDeepLink(NSString *deepLink) {
  NSURLComponents *c = [NSURLComponents componentsWithString:deepLink];
  if (c == nil || c.scheme.length == 0) {
    return @"[unparseable deep link]";
  }
  BOOL web = [c.scheme isEqualToString:@"https"] || [c.scheme isEqualToString:@"http"];
  NSMutableString *out = [NSMutableString stringWithFormat:@"%@://%@", c.scheme, c.host ?: @""];
  NSMutableArray<NSString *> *segments = [NSMutableArray array];
  for (NSString *seg in [c.path componentsSeparatedByString:@"/"]) {
    if (seg.length > 0) [segments addObject:seg];
  }
  if (segments.count > 0) {
    if (web) {
      [out appendFormat:@"/%@%@", segments[0], segments.count > 1 ? @"/..." : @""];
    } else {
      [out appendFormat:@"/[%lu seg]", (unsigned long)segments.count];
    }
  }
  if (c.query.length > 0) [out appendString:@" +query"];
  if (c.fragment.length > 0) [out appendString:@" +fragment"];
  return out;
}

/// The id a chat link may carry: `^[A-Za-z0-9_-]{1,128}$` - every group id (a UUID) and every
/// channel id fits it. Twin of `NotificationService.isLinkId`.
static BOOL CanariIsLinkId(NSString *_Nullable value) {
  static NSRegularExpression *re;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    re = [NSRegularExpression regularExpressionWithPattern:@"^[A-Za-z0-9_-]{1,128}$" options:0 error:nil];
  });
  return value != nil &&
         [re numberOfMatchesInString:value options:0 range:NSMakeRange(0, value.length)] == 1;
}

/// THE ONE PLACE A CHAT LINK IS BUILT FROM AN ID (`fr.emse.canari://chat/<prefix><id>`), and only
/// when the id is an id: a value carrying `/`, `?`, `#` or `..` would otherwise open another route
/// than the conversation. Nil, logged with its length only, on a mismatch. Twin of the extension's
/// `NotificationService.chatLink`.
static NSString *_Nullable CanariChatLink(NSString *_Nullable value, NSString *prefix) {
  if (!CanariIsLinkId(value)) {
    NSLog(@"[CanariPush] chat link refused: the id is not an id (length=%lu)",
          (unsigned long)value.length);
    return nil;
  }
  return [NSString stringWithFormat:@"fr.emse.canari://chat/%@%@", prefix, value];
}

/// The link a tap on a notification opens: the payload's own `deepLink` when it is one of this
/// app's (`fr.emse.canari:` - a payload naming another scheme would have the app open whatever it
/// names), else the conversation its CLEARTEXT fields name.
///
/// THE TAP TARGET MUST NOT SIT BEHIND THE DECRYPT. A message or salon push carries no `deepLink`
/// from the server; the Notification Service Extension writes `chat/<groupId>` (or
/// `chat/channel_<id>`) when it runs. When it does not - killed for memory, out of time, or not
/// loadable on the phone's iOS - the banner is the server's generic one AND the tap opened the app
/// on nothing, though `groupId` / `channelId` were in the payload all along (P1 of 2026-11-01). The
/// same strings as the extension's, so both paths land identically. Nil when nothing names a target.
static NSString *_Nullable CanariTapDeepLink(NSDictionary *userInfo) {
  id link = userInfo[@"deepLink"];
  if ([link isKindOfClass:[NSString class]] && [(NSString *)link length] > 0) {
    NSURLComponents *c = [NSURLComponents componentsWithString:link];
    if ([c.scheme isEqualToString:@"fr.emse.canari"]) {
      return link;
    }
    NSLog(@"[CanariPush] notification tap: the payload's deepLink is not this app's (%@) - ignored",
          CanariDescribeDeepLink(link));
  }
  NSString *type = [userInfo[@"type"] isKindOfClass:[NSString class]] ? userInfo[@"type"] : @"message";
  if ([type isEqualToString:@"channel"]) {
    NSString *channelId =
        [userInfo[@"channelId"] isKindOfClass:[NSString class]] ? userInfo[@"channelId"] : @"";
    if (channelId.length > 0) {
      NSLog(@"[CanariPush] notification tap: no deepLink - the salon named in clear is opened");
      return CanariChatLink(channelId, @"channel_");
    }
  } else if ([type isEqualToString:@"message"]) {
    NSString *groupId =
        [userInfo[@"groupId"] isKindOfClass:[NSString class]] ? userInfo[@"groupId"] : @"";
    if (groupId.length > 0) {
      NSLog(@"[CanariPush] notification tap: no deepLink - the conversation named in clear is opened");
      return CanariChatLink(groupId, @"");
    }
  }
  return nil;
}


static NSString *const kOutboxSentFileName = @"outbox_sent.ndjson";
// How many queued messages one drain ATTEMPTS. The cap is on the ENCRYPT, deliberately: encrypting
// consumes a ratchet generation whether or not the frame is ever POSTed, so encrypting a backlog
// the drain has no time to deliver would run this sender's generation far ahead of what the peer
// receives - eventually past OpenMLS's maximum forward distance, which no retry can repair.
// Whatever is left over is not touched at all and is drained next time, so a backlog of any size
// converges across successive drains. The native side applies it, so that a group held behind an
// unsettled staged commit takes none of the slots. Android twin: DRAIN_MAX_BATCH.
static const NSUInteger kCanariDrainMaxBatch = 100;
// Wall-clock budget for the POST half of an outbox drain. The OS reclaims a background task
// whatever it is doing, and the drain also pays for the batch encrypt before it gets here.
// Exceeding it is not an error - the remainder stays queued - but unlike the batch cap it does
// leave already encrypted frames unsent, so it is the safety net for a slow network rather than the
// normal exit. Android twin: DRAIN_POST_BUDGET_MS.
static const NSTimeInterval kCanariDrainPostBudgetMs = 35000.0;
// How many deliveries may accumulate before the mirror is rewritten. The mirror is the only record
// of what is still owed, so between two rewrites a hard kill re-sends everything already delivered
// - this bounds that window instead of letting it be the whole backlog.
static const NSUInteger kCanariDrainCheckpointEvery = 25;
// BGProcessingTask identifier; MUST match BGTaskSchedulerPermittedIdentifiers in Info.plist.
// iOS analogue of Android's expedited MlsBackgroundWorker (WorkManager): given a background
// window by the OS, it drains mls_pending.db via canari_native_cleanup_pending_db.
static NSString *const kCanariBgCleanupTaskId = @"fr.emse.canari.cleanup";
// WP-XP-8: deferred outbox retry. When the opportunistic drain (FCM / Welcome / boot) leaves
// messages unsent, this BGProcessingTask retries with the OS's own scheduling cadence (iOS
// analogue of Android's OutboxRetryWorker). Requires network connectivity.
static NSString *const kCanariBgOutboxRetryTaskId = @"fr.emse.canari.outboxRetry";
static const int kPendingSyncNotifId = 9998;
// The "your reply was not sent" notice of a quick reply (`CanariShowQuickReplyNotSent`), on its own
// thread, which is presented even in front (`CanariOwnLocalPresentation`): nothing else says it.
static const int kQuickReplyNotSentNotifId = 9997;
static NSString *const kCanariThreadQuickReply = @"canari_quick_reply";
// The account a message notification was decrypted for, stamped into its `userInfo` by both posters
// (`CanariShowLocalNotification`, the extension's `applyMessageContent`): a quick reply typed on it
// is sent as THAT account (review of #2843, M3).
static NSString *const kCanariRecipientKey = @"recipientId";
static const NSTimeInterval kAvatarCacheMaxAgeSec = 24 * 60 * 60;

// Notification quick actions (WP-XP-1): inline reply / mark as read from the notification.
static NSString *const kCanariMessageCategoryId = @"canari_message_category";
static NSString *const kCanariReplyActionId = @"CANARI_REPLY_ACTION";
static NSString *const kCanariMarkReadActionId = @"CANARI_MARK_READ_ACTION";
static NSString *const kFcmCacheGroupIdKey = @"groupId";
static NSString *const kFcmCacheMessageIdKey = @"messageId";

/// Serializes decrypt attempts against `mls.bin` WITHIN THIS PROCESS (app) only - unlike
/// Android's `MlsStateLock`, which is shared between two components that run in the same
/// process, this has no peer to coordinate with: the Notification Service Extension runs in a
/// SEPARATE process and cannot see this NSLock (docs/wiki/frontend/android-ios-parity.md#2.3).
/// That is safe, not merely assumed, because both halves of the claim are true and enforced
/// elsewhere: the NSE's decrypt path is read-only (NotificationService.swift's file-level
/// comment: "the extension never writes mls.bin"), and the app's own write - the App Group
/// mirror `CanariMirrorPushStateToAppGroup` produces below - uses `NSDataWritingAtomic`
/// (temp file + rename), so a concurrent NSE read can never observe a torn file. If either half
/// ever stops holding, this lock stops being sufficient and the fix belongs at THAT half, not
/// here.
static NSLock *g_mlsStateLock = nil;
static NSLock *g_cacheLock = nil;

@interface CanariPushContext : NSObject
@property(nonatomic, copy) NSString *deviceKeyB64;
@property(nonatomic, copy) NSString *userId;
@property(nonatomic, copy) NSString *deviceId;
@property(nonatomic, copy) NSString *baseUrl;
/// The language CHOSEN IN THE APP ("fr" / "en"), mirrored from the WebView, which is not running
/// when a push arrives. NOT `preferredLocalizations`, which answers for the OS and would make an
/// app set to English on a French phone write French notifications. Empty until first mirrored.
@property(nonatomic, copy) NSString *locale;
@end

@implementation CanariPushContext
@end

@interface CanariDecryptedMessage : NSObject
@property(nonatomic, copy) NSString *text;
@property(nonatomic, copy) NSString *messageId;
@property(nonatomic, assign) long long sentAt;
@property(nonatomic, copy) NSString *type;
// "image" | "video" | "audio" | "file" | "reel", as Rust read it. "reel" is a CanaReel sent in a
// conversation (WP-RC-7): Rust words its line and withholds its key, so
// CanariFetchAndDecryptMedia returns nil for it - no thumbnail, ever.
@property(nonatomic, copy, nullable) NSString *mediaKind;
// Media reference + CEK (WP-XP-3), populated only for a media message. Used to download and
// AES-256-GCM-decrypt the blob for a notification thumbnail. nil for non-media messages.
@property(nonatomic, copy, nullable) NSString *mediaId;
@property(nonatomic, copy, nullable) NSString *mediaKey;
@property(nonatomic, copy, nullable) NSString *mediaIv;
@property(nonatomic, copy, nullable) NSString *mimeType;
// Call signaling (WP-XP-5), populated only for `type == "call_invite" | "call_control"`.
@property(nonatomic, copy, nullable) NSString *callId;
@property(nonatomic, assign) BOOL callEnded;
@property(nonatomic, assign) BOOL hasVideo;
// The people in the group's current tree after the push catch-up, as Rust read them after its commit
// catch-up (`treeMembers`, re-serialised as a JSON array of user ids): what an UNNAMED group's
// banner is titled by (CanariGroupTitle). nil when the answer carried none, with Rust's
// reason in `treeMembersError` when it could not read the tree.
@property(nonatomic, copy, nullable) NSString *treeMembersJson;
@property(nonatomic, copy, nullable) NSString *treeMembersError;
// The name statement the plaintext carried (`groupRenamed` or `groupNamed`), re-serialised as a JSON
// object as Rust read it (`nameStatement`): the push teaches the names copy (CanariGroupTitle). nil
// when the frame carried none.
@property(nonatomic, copy, nullable) NSString *nameStatementJson;
@end

@implementation CanariDecryptedMessage
@end

/// Copies the media reference/CEK fields (WP-XP-3) from a decrypt-result JSON dict onto `msg`.
/// Shared by both decrypt parsers (direct + commit catch-up).
static void CanariPopulateMediaFields(CanariDecryptedMessage *msg, NSDictionary *dict) {
  id kind = dict[@"mediaKind"];
  msg.mediaKind = [kind isKindOfClass:[NSString class]] ? kind : nil;
  id mediaId = dict[@"mediaId"];
  msg.mediaId = [mediaId isKindOfClass:[NSString class]] ? mediaId : nil;
  id mediaKey = dict[@"mediaKey"];
  msg.mediaKey = [mediaKey isKindOfClass:[NSString class]] ? mediaKey : nil;
  id mediaIv = dict[@"mediaIv"];
  msg.mediaIv = [mediaIv isKindOfClass:[NSString class]] ? mediaIv : nil;
  id mimeType = dict[@"mimeType"];
  msg.mimeType = [mimeType isKindOfClass:[NSString class]] ? mimeType : nil;
}

/// Parses a decrypt-result JSON string (extract_full_message_info shape) into a
/// CanariDecryptedMessage. Shared by the direct and commit-catch-up decrypt paths (was
/// duplicated in both). Call signaling (WP-XP-5) legitimately has an empty text
/// ("call_control"); every other type without a preview is unrenderable -> nil.
static CanariDecryptedMessage *_Nullable CanariParseDecryptedJson(NSString *jsonStr) {
  if (jsonStr.length == 0) {
    return nil;
  }
  NSData *jsonData = [jsonStr dataUsingEncoding:NSUTF8StringEncoding];
  id json = [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil];
  if (![json isKindOfClass:[NSDictionary class]]) {
    return nil;
  }
  NSDictionary *dict = (NSDictionary *)json;
  if (![dict[@"ok"] boolValue]) {
    return nil;
  }
  NSString *type = [dict[@"type"] isKindOfClass:[NSString class]] ? dict[@"type"] : @"text";
  BOOL isCall = [type isEqualToString:@"call_invite"] || [type isEqualToString:@"call_control"];
  NSString *text = [dict[@"text"] isKindOfClass:[NSString class]] ? dict[@"text"] : @"";
  if (text.length == 0 && !isCall) {
    return nil;
  }
  CanariDecryptedMessage *msg = [[CanariDecryptedMessage alloc] init];
  if (text.length > 200) {
    text = [text substringToIndex:200];
  }
  msg.text = text;
  msg.messageId = [dict[@"messageId"] isKindOfClass:[NSString class]] ? dict[@"messageId"] : @"";
  msg.sentAt = [dict[@"sentAt"] respondsToSelector:@selector(longLongValue)]
                   ? [dict[@"sentAt"] longLongValue]
                   : (long long)([[NSDate date] timeIntervalSince1970] * 1000);
  msg.type = type;
  msg.callId = [dict[@"callId"] isKindOfClass:[NSString class]] ? dict[@"callId"] : nil;
  msg.callEnded = [dict[@"callEnded"] boolValue];
  msg.hasVideo = [dict[@"hasVideo"] boolValue];
  id members = dict[@"treeMembers"];
  if ([members isKindOfClass:[NSArray class]]) {
    NSData *membersData = [NSJSONSerialization dataWithJSONObject:members options:0 error:nil];
    msg.treeMembersJson =
        membersData == nil ? nil
                           : [[NSString alloc] initWithData:membersData encoding:NSUTF8StringEncoding];
  }
  id membersError = dict[@"treeMembersError"];
  msg.treeMembersError = [membersError isKindOfClass:[NSString class]] ? membersError : nil;
  id nameStatement = dict[@"nameStatement"];
  if ([nameStatement isKindOfClass:[NSDictionary class]]) {
    NSData *statementData = [NSJSONSerialization dataWithJSONObject:nameStatement options:0 error:nil];
    msg.nameStatementJson =
        statementData == nil ? nil
                             : [[NSString alloc] initWithData:statementData encoding:NSUTF8StringEncoding];
  }
  CanariPopulateMediaFields(msg, dict);
  return msg;
}

@interface CanariOutboxEntry : NSObject
@property(nonatomic, copy) NSString *entryId;
@property(nonatomic, copy) NSString *groupId;
@property(nonatomic, copy) NSString *proto;
@property(nonatomic, assign) long long sentAt;
@property(nonatomic, assign) BOOL silent;
/**
 * Append to the group's shared log. Independent of `silent`, and true for every outbox entry: a
 * mutation sent from the background must be as durable as one sent from the foreground, or which
 * path delivered it would decide whether an absent device can ever learn about it.
 */
@property(nonatomic, assign) BOOL durable;
/**
 * The line as it was read, nil for an entry queued here. A rewrite starts from it, so every field
 * this file does not name survives: `owner` (the page's write replaces only the lines it stamped
 * `"page"` and keeps every other, `outbox_mirror.rs`) and `unsendable` above all - dropped, a page
 * line would read as native and outlive the page's own settlement of it.
 */
@property(nonatomic, copy) NSDictionary *fields;
@end

@implementation CanariOutboxEntry
@end

NSString *CanariTauriDataDir(void) {
  NSArray<NSString *> *paths = NSSearchPathForDirectoriesInDomains(
      NSApplicationSupportDirectory, NSUserDomainMask, YES);
  NSString *base = paths.firstObject;
  if (base == nil) {
    return nil;
  }
  NSString *dir = [base stringByAppendingPathComponent:kCanariBundleId];
  [[NSFileManager defaultManager] createDirectoryAtPath:dir
                          withIntermediateDirectories:YES
                                           attributes:nil
                                                error:nil];
  return dir;
}

NSString *CanariTauriCacheDir(void) {
  NSArray<NSString *> *paths =
      NSSearchPathForDirectoriesInDomains(NSCachesDirectory, NSUserDomainMask, YES);
  NSString *base = paths.firstObject;
  if (base == nil) {
    return nil;
  }
  return [base stringByAppendingPathComponent:kCanariBundleId];
}

// The two sign-out marks - names shared with `push_registration.rs` and `PushRegistrationEnd.kt`;
// change all three together. Why two, and who removes each: the head of `push_registration.rs`.
static NSString *const kPushSignedOutFileName = @"push_signed_out";
static NSString *const kPushTokenDeletionOwedFileName = @"push_token_deletion_owed";

static BOOL CanariPushMarkExists(NSString *name) {
  NSString *dir = CanariTauriDataDir();
  return dir != nil &&
         [[NSFileManager defaultManager] fileExistsAtPath:[dir stringByAppendingPathComponent:name]];
}

/// True while no account owns this device's pushes: a push that still arrives is not shown.
static BOOL CanariPushSignedOut(void) { return CanariPushMarkExists(kPushSignedOutFileName); }

/// True while the FCM token of the account that signed out has not been deleted.
static BOOL CanariPushTokenDeletionOwed(void) {
  return CanariPushMarkExists(kPushTokenDeletionOwedFileName);
}

/// Erases the Keychain copy of the push secret: a sign-out ends the registration it authenticated.
static void CanariPushSecretErase(void) {
  NSDictionary *query = @{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : kPushSecretKeychainService,
    (__bridge id)kSecAttrAccount : kPushSecretKeychainAccount,
  };
  OSStatus status = SecItemDelete((__bridge CFDictionaryRef)query);
  if (status != errSecSuccess && status != errSecItemNotFound) {
    NSLog(@"[CanariPush] ERROR: the push secret was NOT erased from the Keychain (status %d)",
          (int)status);
  }
}

/// The `error` the server types a refused PushSecret with (`PUSH_SECRET_REJECTED` in
/// `push-secret.guard.ts`): the whole of the 403's meaning, read as a type and never from its prose.
static NSString *const kPushSecretRejectedError = @"push_secret_rejected";

/// True when `status`/`body` is the server's typed refusal of THIS device's push secret. A 403 with
/// another `error` (a sender being re-added, a policy refusal) is not one: it says nothing of the secret.
static BOOL CanariIsPushSecretRefusal(NSInteger status, NSData *_Nullable body) {
  if (status != 403 || body.length == 0) {
    return NO;
  }
  id json = [NSJSONSerialization JSONObjectWithData:body options:0 error:nil];
  return [json isKindOfClass:[NSDictionary class]] &&
         [((NSDictionary *)json)[@"error"] isEqual:kPushSecretRejectedError];
}

/// A typed refusal of the push secret, said and acted on: the stored secret is erased, as a sign-out
/// erases it, so every later request of the run finds none and stops (the callers already treat an
/// absent secret as "nothing to send") instead of presenting a dead secret again. The next
/// registration writes a new one; a pending file the page wrote meanwhile is read first, so a secret
/// replaced under the call is not lost.
static void CanariPushSecretRefused(NSString *where) {
  NSLog(@"[CanariPush] ERROR %@: the server refused this device's push secret (push_secret_rejected) - "
        @"the run stops and the stored secret is erased until the next registration",
        where);
  CanariPushSecretErase();
}

static bool CanariPushSecretStore(NSString *secret) {
  if (secret.length == 0) {
    return false;
  }
  NSData *secretData = [secret dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *query = @{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : kPushSecretKeychainService,
    (__bridge id)kSecAttrAccount : kPushSecretKeychainAccount,
  };
  SecItemDelete((__bridge CFDictionaryRef)query);
  NSMutableDictionary *add = [query mutableCopy];
  add[(__bridge id)kSecValueData] = secretData;
  add[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
  return SecItemAdd((__bridge CFDictionaryRef)add, nil) == errSecSuccess;
}

// pending_push_secret.txt WINS over the Keychain whenever it exists, because it is newer by
// construction: POST /mls/push/register mints a fresh secret on EVERY call and invalidates the
// previous one server-side, the WebView writes that secret to the file (store_push_secret), and
// the only thing that ever moves the file into the Keychain is this function - reached at process
// start, i.e. strictly BEFORE the registration that wrote the file.
//
// Reading the Keychain first therefore returned the PREVIOUS process's secret for the whole life
// of a process, and the server answered 403 to every background send made from a merely
// backgrounded app. Measured on Android, where the code and the server behaviour are the same
// (WP-NOTIF-1); this is the same defect in the mirrored implementation and is UNPROVEN on iOS
// hardware - see check S in docs/wiki/device-verification.md.
static NSString *CanariRetrievePushSecretLocked(void);

// ONE READER AT A TIME. The adoption below reads the file, stores it, zeroes it and removes it: two
// threads inside it at once (the CallKit answer's POST runs on a global queue since 2026-12-05,
// beside the push paths) could see the zeroed bytes as a secret and store them. Serialised, the
// second reader finds the file gone and reads the Keychain the first one just wrote.
NSString *CanariRetrievePushSecret(void) {
  static NSObject *lock = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    lock = [NSObject new];
  });
  @synchronized(lock) {
    return CanariRetrievePushSecretLocked();
  }
}

static NSString *CanariRetrievePushSecretLocked(void) {
  NSString *dir = CanariTauriDataDir();
  NSString *path =
      dir == nil ? nil : [dir stringByAppendingPathComponent:kPendingPushSecretFileName];
  if (path != nil && [[NSFileManager defaultManager] fileExistsAtPath:path]) {
    NSData *raw = [NSData dataWithContentsOfFile:path];
    NSString *secret =
        raw == nil ? nil
                   : [[[NSString alloc] initWithData:raw encoding:NSUTF8StringEncoding]
                         stringByTrimmingCharactersInSet:[NSCharacterSet
                                                             whitespaceAndNewlineCharacterSet]];
    if (secret.length > 0) {
      CanariPushSecretStore(secret);
      NSMutableData *zeros = [NSMutableData dataWithLength:raw.length];
      [zeros writeToFile:path atomically:YES];
      [[NSFileManager defaultManager] removeItemAtPath:path error:nil];
      NSLog(@"[CanariPush] newer secret adopted from pending_push_secret.txt");
      return secret;
    }
    // An empty/unreadable file is a half-written handoff, not an answer: leave it for the next
    // reader and fall through to the Keychain rather than deleting a secret nobody has read yet.
    NSLog(@"[CanariPush] pending_push_secret.txt present but empty - reading the Keychain");
  }

  NSDictionary *query = @{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : kPushSecretKeychainService,
    (__bridge id)kSecAttrAccount : kPushSecretKeychainAccount,
    (__bridge id)kSecReturnData : @YES,
    (__bridge id)kSecMatchLimit : (__bridge id)kSecMatchLimitOne,
  };
  CFTypeRef item = nil;
  if (SecItemCopyMatching((__bridge CFDictionaryRef)query, &item) == errSecSuccess && item != nil) {
    NSData *data = (__bridge_transfer NSData *)item;
    NSString *stored = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (stored.length > 0) {
      return stored;
    }
  }
  NSLog(@"[CanariPush] no secret: neither a pending file nor the Keychain holds one - background "
        @"sends impossible");
  return nil;
}

// WP-SEC-1: retrieves the MLS device key from the background-accessible Keychain item
// (AfterFirstUnlockThisDeviceOnly, no .userPresence, shared via group.fr.emse.canari).
// Returns the base64-encoded key, or nil if absent. Mirrored by the Swift twin in
// NotificationService.swift.
static NSString *_Nullable CanariRetrieveDeviceKey(NSString *userId, NSString *deviceId) {
  if (userId.length == 0 || deviceId.length == 0) {
    return nil;
  }
  NSString *alias = [NSString stringWithFormat:@"mls_device_key_%@_%@", userId, deviceId];
  NSString *account = [NSString stringWithFormat:@"mls_bg_key_%@", alias];
  NSDictionary *query = @{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : @"fr.emse.canari",
    (__bridge id)kSecAttrAccount : account,
    (__bridge id)kSecReturnData : @YES,
    (__bridge id)kSecMatchLimit : (__bridge id)kSecMatchLimitOne,
  };
  CFTypeRef item = nil;
  if (SecItemCopyMatching((__bridge CFDictionaryRef)query, &item) == errSecSuccess && item != nil) {
    NSData *data = (__bridge_transfer NSData *)item;
    if (data.length > 0) {
      // RAW key bytes, not text - storeKeyBytes base64-decodes before writing. See the
      // Swift twin in NotificationService.retrieveDeviceKey.
      return [data base64EncodedStringWithOptions:0];
    }
  }
  return nil;
}

// The install's native cache key (Rust `native_cache`), base64, from the shared Keychain item
// `CanariEnsureNativeCacheKey` creates at bootstrap. @"" when absent or unreadable - which Rust
// treats as "write nothing, read nothing sealed", never as a reason to write in the clear.
// Swift twin: NotificationService.retrieveNativeCacheKey.
static NSString *CanariRetrieveNativeCacheKey(void) {
  NSDictionary *query = @{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : @"fr.emse.canari",
    (__bridge id)kSecAttrAccount : @"mls_bg_key_canari_native_cache_key",
    (__bridge id)kSecAttrAccessGroup : @"group.fr.emse.canari",
    (__bridge id)kSecReturnData : @YES,
    (__bridge id)kSecMatchLimit : (__bridge id)kSecMatchLimitOne,
  };
  CFTypeRef item = nil;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &item);
  if (status == errSecSuccess && item != nil) {
    NSData *data = (__bridge_transfer NSData *)item;
    if (data.length == 32) {
      // RAW key bytes, re-encoded - never read as UTF-8.
      return [data base64EncodedStringWithOptions:0];
    }
  }
  NSLog(@"[CanariPush] native cache key: ERROR unreadable (status=%d)", (int)status);
  return @"";
}

static CanariPushContext *_Nullable CanariLoadPushContext(void) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return nil;
  }
  NSString *path = [dir stringByAppendingPathComponent:kPushContextFileName];
  NSData *data = [NSData dataWithContentsOfFile:path];
  if (data == nil) {
    return nil;
  }
  id json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![json isKindOfClass:[NSDictionary class]]) {
    return nil;
  }
  NSDictionary *dict = (NSDictionary *)json;
  NSString *userId = [dict[@"userId"] isKindOfClass:[NSString class]] ? dict[@"userId"] : @"";
  NSString *deviceId = [dict[@"deviceId"] isKindOfClass:[NSString class]] ? dict[@"deviceId"] : @"";
  NSString *baseUrl = [dict[@"baseUrl"] isKindOfClass:[NSString class]] ? dict[@"baseUrl"] : @"";
  if (userId.length == 0 || deviceId.length == 0 || baseUrl.length == 0) {
    return nil;
  }
  // WP-SEC-1: the device key is no longer in the JSON; source it from the Keychain.
  // Ordering constraint: the account name needs userId + deviceId from the JSON, so
  // parse the JSON first, then hit the Keychain. An empty key means the Keychain is
  // unavailable - the push falls back to the generic text, but that is the acceptable
  // one-push cost (see B5 migration).
  NSString *deviceKeyB64 = CanariRetrieveDeviceKey(userId, deviceId) ?: @"";
  CanariPushContext *ctx = [[CanariPushContext alloc] init];
  ctx.deviceKeyB64 = deviceKeyB64;
  ctx.locale = [dict[@"locale"] isKindOfClass:[NSString class]] ? dict[@"locale"] : @"";
  ctx.userId = userId;
  ctx.deviceId = deviceId;
  ctx.baseUrl = baseUrl;
  return ctx;
}

/// Why `CanariLoadPushContext` answered nil, for the line that reports it: `absent`,
/// `unreadable (...)`, or `invalid: <fields> missing` - flagged when it is the shape a sign-out leaves
/// (no `baseUrl`). One line used to say "absent" for all of them. Read only on that failure path;
/// never names a value. Mirror of Android's `PushContextVerdict` and the NSE's `pushContextRefusal`.
static NSString *CanariPushContextRefusal(void) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return @"unreadable (no data directory)";
  }
  NSString *path = [dir stringByAppendingPathComponent:kPushContextFileName];
  if (![[NSFileManager defaultManager] fileExistsAtPath:path]) {
    return @"absent";
  }
  NSData *data = [NSData dataWithContentsOfFile:path];
  id json = data == nil ? nil : [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![json isKindOfClass:[NSDictionary class]]) {
    return @"unreadable (not a JSON object)";
  }
  NSMutableArray<NSString *> *missing = [NSMutableArray array];
  for (NSString *key in @[ @"userId", @"deviceId", @"baseUrl" ]) {
    id value = ((NSDictionary *)json)[key];
    if (![value isKindOfClass:[NSString class]] || [(NSString *)value length] == 0) {
      [missing addObject:key];
    }
  }
  if (missing.count == 0) {
    return @"usable";
  }
  BOOL signedOut = [missing isEqualToArray:@[ @"baseUrl" ]];
  return [NSString stringWithFormat:@"invalid: %@ missing%@", [missing componentsJoinedByString:@","],
                                    signedOut ? @" (the shape a sign-out leaves - no sign-in rewrote it)"
                                              : @""];
}

static NSData *_Nullable CanariLoadMlsState(void) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return nil;
  }
  return [NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:kMlsBinFileName]];
}

static NSString *const kGraineSeedsFileName = @"graine_seeds.json";
static NSString *const kAppGroupPushSecretFileName = @"push_secret.txt";

// The App Group directory every file shared with the extensions lives in - its STORE, never the
// container root, which refuses the backup flag - or nil without the entitlement. Rust's
// `canari_app_group_store_dir` answers it (`app_group::app_group_dir`), so the move of an older
// build's root entries into the store has one implementation (`backup_exclusion.rs`). The Graine
// seed mirror lives HERE and nowhere else since 2026-11-17: the foreground writes it (Rust's
// `seed_mirror_home`) and the notification extension writes it, one file under one lock, so neither
// erases the other's seeds (channel-encryption section 27). The app-alive push path reads it from
// here too.
NSString *_Nullable CanariAppGroupPath(void) {
  char *dir = canari_app_group_store_dir();
  if (dir == NULL) {
    return nil;
  }
  NSString *path = [NSString stringWithUTF8String:dir];
  canari_free_string(dir);
  return path;
}

void CanariMirrorPushStateToAppGroup(void) {
  NSString *groupPath = CanariAppGroupPath();
  NSURL *container = groupPath == nil ? nil : [NSURL fileURLWithPath:groupPath isDirectory:YES];
  if (container == nil) {
    NSLog(@"[CanariPush] mirror: App Group unavailable (missing entitlement?)");
    return;
  }
  NSString *src = CanariTauriDataDir();
  if (src == nil) {
    return;
  }
  // The Notification Service Extension reads these inputs to decrypt a push in its own process. The
  // Graine seed mirror is not among them since 2026-11-17: it lives in the App Group already, and the
  // byte copy made here erased every seed the extension had stored (channel-encryption section 27).
  // Write atomically (temp + rename) so the cross-process reader never sees a torn file, and keep
  // the same at-rest protection class as the source.
  //
  // mls.bin IS RUST'S TO COPY, UNDER THE STATE FILES' LOCK (re-review of #2919, one state per
  // account): an account switch moves the slot and refreshes this copy inside that lock, so a copy
  // made here without it could read the previous account's state before the switch and write it
  // after - and the extension would decrypt the new account's pushes with it. Rust copies the slot
  // as it stands, or removes the copy when the slot holds no state.
  int mirrored = canari_ios_mirror_mls_bin_to_app_group(src.UTF8String);
  if (mirrored != CANARI_MLS_MIRROR_OK) {
    NSLog(@"[CanariPush] mirror %@ failed: code %d", kMlsBinFileName, mirrored);
  }
  // push_context.json IS RUST'S TO COPY TOO, UNDER ITS OWN LOCK: every edit of the file copies it
  // here at the edit (`write_push_context_file`, push.rs), so a process killed in the foreground
  // after an account switch no longer leaves the extension the previous account's context. This
  // call only catches up a copy an earlier build left stale; a copy made here without the lock
  // could read the file before an edit and write it after the edit's own copy.
  int contextMirrored = canari_ios_mirror_push_context_to_app_group(src.UTF8String);
  if (contextMirrored != CANARI_MLS_MIRROR_OK) {
    NSLog(@"[CanariPush] mirror %@ failed: code %d", kPushContextFileName, contextMirrored);
  }
  NSDataWritingOptions opts =
      NSDataWritingAtomic | NSDataWritingFileProtectionCompleteUntilFirstUserAuthentication;
  // The push secret lives in the Keychain (app-only). Copy it into the container so the NSE
  // can authenticate the backend fetch paths (omitted proto, commit catch-up, avatar); the
  // common inline-ciphertext decrypt needs no secret. This is NOT the copy's main writer:
  // `store_push_secret` (push.rs) writes it the moment /register rotates the secret, which is
  // after didBecomeActive's mirror - this rewrite only carries the same newest value again.
  // A signed-out device has no secret by design (the sign-out erased it), so it is not looked for:
  // that lookup's "no secret" line is a fault report, and here it would report the sign-out.
  NSString *secret = CanariPushSignedOut() ? nil : CanariRetrievePushSecret();
  if (secret.length > 0) {
    [[secret dataUsingEncoding:NSUTF8StringEncoding]
        writeToURL:[container URLByAppendingPathComponent:kAppGroupPushSecretFileName]
           options:opts
             error:nil];
  }
  NSLog(@"[CanariPush] mirror to App Group done");
}

/**
 * The `.lproj` bundle for the language chosen INSIDE Canari, not the one the OS is set to.
 *
 * THOSE ARE TWO DIFFERENT SETTINGS, and only one of them is the user's answer about this app: an
 * app set to English on a French phone was writing French. `NSLocalizedString` answers for the OS
 * and is therefore the wrong call everywhere in this file - hence this indirection rather than the
 * idiomatic macro. The language is mirrored into `push_context.json` by the web layer whenever it
 * changes (`set_push_context_locale`), which is the only moment anything native can learn it.
 *
 * Falls back to the main bundle, which is French-first, when nothing has been mirrored yet (a
 * device that has not opened the app since this shipped) or when the tag names no table we ship.
 * `fr-FR` is tried as `fr` before giving up.
 */
static NSBundle *CanariLocaleBundle(void) {
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *lang = (ctx.locale.length > 0) ? ctx.locale : nil;
  if (lang == nil) {
    return [NSBundle mainBundle];
  }
  NSString *path = [[NSBundle mainBundle] pathForResource:lang ofType:@"lproj"];
  if (path == nil) {
    NSString *base = [[lang componentsSeparatedByString:@"-"] firstObject];
    path = [[NSBundle mainBundle] pathForResource:base ofType:@"lproj"];
  }
  NSBundle *bundle = (path != nil) ? [NSBundle bundleWithPath:path] : nil;
  return (bundle != nil) ? bundle : [NSBundle mainBundle];
}

/**
 * A notification string from `Localizable.strings`, in the app's own language.
 *
 * The extension has its OWN copy of this table and its own twin of this function: an app extension
 * is a separate bundle, so it cannot read the app's. See the `<lang>.lproj` folders of `canari_NSE`.
 *
 * COMPOSED ON THE DEVICE AND NOT BY THE SERVER, for a reason no amount of server-side translation
 * would fix: the server does not know the recipient's language, so every sentence it writes is
 * French for everyone. The device is the only layer that knows.
 */
static NSString *CanariLocalized(NSString *key) {
  return [CanariLocaleBundle() localizedStringForKey:key value:key table:nil];
}

/**
 * Whether a message notification is titled with a GROUP rather than with its sender. NO is a direct
 * message, titled with the sender. `declared` is the payload's `isGroup` and wins: a third of groups
 * carry no name (`push-payload.ts`); nil (not said) falls back to the name rule. Twins:
 * `NotificationService.titledByGroup`, `ConversationShape.isGroup` (Android).
 */
static BOOL CanariTitledByGroup(NSString *groupName, NSString *senderName,
                                NSNumber *_Nullable declared) {
  if (declared != nil) return declared.boolValue;
  return groupName.length > 0 && ![groupName isEqualToString:senderName];
}

/**
 * The line standing in for a message this process could not open. A direct message is titled with
 * its sender, so it reads "Nouveau message" without repeating the name; a group's title is the
 * group, so its line says who wrote (owner, 2026-11-11). Twins: `NotificationService.fallbackText`,
 * `FallbackLine` (Android).
 */
static NSString *CanariBuildFallbackText(NSString *senderName, NSString *groupName,
                                         NSNumber *_Nullable declaredGroup) {
  if (senderName.length == 0) {
    return CanariLocalized(@"notif.message.encrypted");
  }
  if (CanariTitledByGroup(groupName, senderName, declaredGroup)) {
    return [NSString stringWithFormat:CanariLocalized(@"notif.message.from"), senderName];
  }
  return CanariLocalized(@"notif.message.new");
}

/**
 * The name this phone holds for the group `groupId` (`group_names.json` in the app's data directory,
 * sealed, written by the app), or nil when it holds none - for a server push that names a
 * conversation the server cannot name (sealed names, slice C: the join-request push). The same Rust
 * rule as `CanariGroupTitle`, asked with no members: only its `"source": "sealed"` answer is a name.
 * Every reason there is none is said here. Twins: the extension's `heldGroupName`, Android's
 * `CanariFirebaseMessagingService.heldGroupName`.
 */
static NSString *_Nullable CanariHeldGroupName(NSString *groupId, NSString *tag,
                                                      NSString *cacheKey) {
  if (groupId.length == 0) {
    NSLog(@"[CanariPush] %@ the push names no group", tag);
    return nil;
  }
  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx == nil) {
    NSLog(@"[CanariPush] %@ group=%@ WARN no push context", tag, groupId);
    return nil;
  }
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    NSLog(@"[CanariPush] %@ group=%@ ERROR no data directory", tag, groupId);
    return nil;
  }
  char *raw = canari_native_unnamed_group_title(dir.UTF8String, ctx.userId.UTF8String,
                                                groupId.UTF8String, "",
                                                (ctx.locale ?: @"").UTF8String,
                                                cacheKey.UTF8String, "", 0, -1);
  if (raw == NULL) {
    NSLog(@"[CanariPush] %@ group=%@ ERROR the name call returned nothing", tag, groupId);
    return nil;
  }
  NSString *json = [NSString stringWithUTF8String:raw];
  canari_free_string(raw);
  NSData *jsonData = [json dataUsingEncoding:NSUTF8StringEncoding];
  id parsed = jsonData == nil ? nil : [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil];
  NSDictionary *answer = [parsed isKindOfClass:[NSDictionary class]] ? parsed : @{};
  id label = answer[@"label"];
  if ([label isKindOfClass:[NSString class]] && [(NSString *)label length] > 0 &&
      [answer[@"source"] isEqual:@"sealed"]) {
    NSLog(@"[CanariPush] %@ group=%@ named by the name the device holds", tag, groupId);
    return label;
  }
  NSString *nameReason =
      [answer[@"nameReason"] isKindOfClass:[NSString class]] ? answer[@"nameReason"] : @"";
  // The kind probe says its own, louder line when nothing is held ([GROUP_KIND]).
  if ([tag isEqualToString:@"[JOIN_ASK]"])
    NSLog(@"[CanariPush] %@ group=%@ no name held (%@)", tag, groupId,
          nameReason); // log-safe: nameReason is a fixed Rust token saying why the device copy is absent, never a name
  return nil;
}

/**
 * Writes a server-sent notification's sentence in the language chosen inside Canari.
 *
 * The services are the only layer that cannot know the reader's language - no header carries it and
 * no column stores it - so they send WHAT the notification is (`contentKey`) plus the two pieces
 * that are not translatable, and this writes it. Leaves `title` / `body` untouched when the key is
 * absent (a server predating the change) or unknown to this build, and says so in the log: once the
 * shim is gone, either means a payload that lost a field.
 *
 * The NSE has the same function in Swift; it runs when the app is not alive, this one when it is.
 */
static void CanariComposeServerNotification(NSDictionary *data, NSString **title, NSString **body) {
  NSString *key = [data[@"contentKey"] isKindOfClass:[NSString class]] ? data[@"contentKey"] : @"";
  if (key.length == 0) {
    NSLog(@"[CanariPush] server push with no contentKey - showing the app name alone");
    return;
  }
  NSString *actor = [data[@"actorName"] isKindOfClass:[NSString class]] ? data[@"actorName"] : @"";
  NSString *arg = [data[@"contentArg"] isKindOfClass:[NSString class]] ? data[@"contentArg"] : @"";

  NSDictionary<NSString *, NSString *> *actorTitled = @{
    @"social_mention" : @"mention",
    @"social_reply" : @"reply",
    @"social_comment" : @"comment",
    // The two publication notices: same shape, the actor naming the title and the post's own
    // opening as the body. `actorName` is the ASSOCIATION for the first, the author for the second.
    @"social_association_post" : @"association_post",
    @"social_followed_post" : @"followed_post",
    // Republication (D38): the republishing, then the proposing, association names the title.
    @"social_association_repost" : @"association_repost",
    @"social_member_repost" : @"member_repost",
    @"social_friend_reaction" : @"friend_reaction",
    @"social_friend_comment" : @"friend_comment",
    @"social_repost_proposed" : @"repost_proposed",
    // D38b: an association asks the AUTHOR to republish their personal post.
    @"social_repost_personal_requested" : @"repost_personal_requested",
    // Co-organisation (D39): the organising association names the title, the event is the body.
    @"social_coorganise_proposed" : @"coorganise_proposed",
    // A live started (WP-L7): the broadcaster - a person or an association - names the title, and
    // the body is always the fixed sentence (the server sends no fragment).
    @"social_live_started" : @"live_started",
    @"social_live_mention" : @"live_mention",
    // A follow request and its acceptance (WP-F2): the person names the title, fixed body.
    @"social_follow_request" : @"follow_request",
    @"social_follow_accepted" : @"follow_accepted",
    // A followed person's birthday: the person names the title, the body is the fixed sentence.
    @"social_birthday" : @"birthday",
    // The bookings' notices (WP-N): who acted names the title, the place (or the organiser's word)
    // is the body, a fixed sentence on a link-only space (Q-R5).
    @"social_booking_cancelled" : @"booking_cancelled",
    @"social_booking_withdrawn" : @"booking_withdrawn",
    @"social_booking_added" : @"booking_added",
    // An edit (owner, 2026-11-02): the booking was moved, or the reader taken off it.
    @"social_booking_changed" : @"booking_changed",
    @"social_booking_removed" : @"booking_removed",
    @"social_booking_new" : @"booking_new",
    // The openings told to an association's followers (engagement WP-4): the association names
    // the title, the space's name or the event's title is the body.
    @"social_booking_open" : @"booking_open",
    @"social_event_open" : @"event_open",
  };
  // A new person asks to join a conversation the reader is in (chat-delivery's own key): the person
  // names the title, the conversation's name is the body (a fixed phrase when it has none). With no
  // name to show (the lookup failed server-side) the title says "someone": an id never reaches a
  // lock screen. THE DEVICE NAMES THE CONVERSATION (sealed names, slice C): the server knows no
  // group's name, so the body is the name this phone holds for `groupId`; a name the push still
  // carries (a server before slice C) comes next.
  if ([key isEqualToString:@"chat_join_ask"]) {
    NSString *groupId = [data[@"groupId"] isKindOfClass:[NSString class]] ? data[@"groupId"] : @"";
    NSString *held = CanariHeldGroupName(groupId, @"[JOIN_ASK]", CanariRetrieveNativeCacheKey());
    *title = actor.length == 0
                 ? CanariLocalized(@"notif.social.join_ask_anon.title")
                 : [NSString stringWithFormat:CanariLocalized(@"notif.social.join_ask.title"), actor];
    *body = held ?: (arg.length > 0 ? arg : CanariLocalized(@"notif.social.join_ask.body"));
    return;
  }
  id rawOthers = data[@"contentCount"];
  NSInteger others =
      [rawOthers isKindOfClass:[NSString class]] ? MAX(0, [rawOthers integerValue]) : 0;
  // A comment on MY post (owner, 2026-11-14): `contentCount` is how many OTHER people commented
  // while the post's notification stayed unread - "Alice et 4 autres ont commenté".
  if ([key isEqualToString:@"social_comment"] && others > 0) {
    *title = others == 1
                 ? [NSString stringWithFormat:CanariLocalized(@"notif.social.comment.title_others_one"),
                                              actor]
                 : [NSString stringWithFormat:CanariLocalized(@"notif.social.comment.title_others_many"),
                                              actor, [NSString stringWithFormat:@"%ld", (long)others]];
    *body = arg.length > 0 ? arg : CanariLocalized(@"notif.social.comment.body");
    return;
  }
  NSString *stem = actorTitled[key];
  if (stem) {
    *title = [NSString
        stringWithFormat:CanariLocalized([NSString stringWithFormat:@"notif.social.%@.title", stem]),
                         actor];
    *body = arg.length > 0
                ? arg
                : CanariLocalized([NSString stringWithFormat:@"notif.social.%@.body", stem]);
    return;
  }
  // The strike ladder's three notices to a broadcaster (WP-L8b): fixed sentences, no actor and no
  // fragment.
  NSDictionary<NSString *, NSString *> *fixedSocial = @{
    @"social_live_cut" : @"live_cut",
    @"social_live_suspended" : @"live_suspended",
    @"social_live_withdrawn" : @"live_withdrawn",
    @"social_live_reinstated" : @"live_reinstated",
    // A new item in a global admin's queue (owner, 2026-11-18): the content-free rule.
    @"social_admin_profile_correction" : @"admin_profile_correction",
    @"social_admin_report" : @"admin_report",
    @"social_admin_alumni_duplicate" : @"admin_alumni_duplicate",
    // An admin's merge of the reader's old account completed (2026-12-26): fixed sentences.
    @"social_alumni_merge_done" : @"alumni_merge_done",
    @"social_community_nickname_report" : @"community_nickname_report",
    // The neutral "new activity" (owner, 2026-12-19): fixed title and body, no actor, no fragment -
    // nothing on a lock screen says what the activity is.
    @"social_quiet_activity" : @"quiet_activity",
    // MiGallery has new photos of the reader (N1, opt-in): fixed title and body, no count, no fragment.
    @"social_gallery_new_photos" : @"gallery_new_photos",
  };
  NSString *fixedStem = fixedSocial[key];
  if (fixedStem) {
    *title = CanariLocalized([NSString stringWithFormat:@"notif.social.%@.title", fixedStem]);
    *body = CanariLocalized([NSString stringWithFormat:@"notif.social.%@.body", fixedStem]);
    return;
  }
  // A campus trend, told as a SUGGESTION (engagement WP-10, owner 2026-11-10): the title is
  // "Suggestion : " and the post's opening - "une publication" when the server sends none - and the
  // body names a followed account who liked it ("Aimée par Léa et 9 autres", one sentence per count
  // form from `contentCount`), or a fixed sentence when there is none. A post with no text but a
  // picture or a video has its own key.
  if ([key isEqualToString:@"social_campus_trend"] ||
      [key isEqualToString:@"social_campus_trend_photo"] ||
      [key isEqualToString:@"social_campus_trend_video"]) {
    NSString *stem = [key substringFromIndex:@"social_".length];
    if ([key isEqualToString:@"social_campus_trend"]) {
      *title = arg.length > 0
                   ? [NSString stringWithFormat:CanariLocalized(@"notif.social.campus_trend.title"), arg]
                   : CanariLocalized(@"notif.social.campus_trend.untitled");
    } else {
      *title = CanariLocalized([NSString stringWithFormat:@"notif.social.%@.title", stem]);
    }
    if (actor.length == 0) {
      *body = CanariLocalized([NSString stringWithFormat:@"notif.social.%@.body", stem]);
      return;
    }
    if (others == 0) {
      *body = [NSString stringWithFormat:CanariLocalized(@"notif.social.campus_trend.liked_by"), actor];
    } else if (others == 1) {
      *body = [NSString stringWithFormat:CanariLocalized(@"notif.social.campus_trend.liked_by_one"), actor];
    } else {
      *body = [NSString stringWithFormat:CanariLocalized(@"notif.social.campus_trend.liked_by_many"), actor,
                                         [NSString stringWithFormat:@"%ld", (long)others]];
    }
    return;
  }
  // The bookings' reminder (WP-N): nobody acted, a fixed title; the body is the place and the time.
  if ([key isEqualToString:@"social_booking_reminder"]) {
    *title = CanariLocalized(@"notif.social.booking_reminder.title");
    *body = arg.length > 0 ? arg : CanariLocalized(@"notif.social.booking_reminder.body");
    return;
  }
  // The reminder before an event the reader joined (owner, 2026-12-24): nobody acted, a fixed title;
  // the body is the event's title and its start.
  if ([key isEqualToString:@"social_event_reminder"]) {
    *title = CanariLocalized(@"notif.social.event_reminder.title");
    *body = arg.length > 0 ? arg : CanariLocalized(@"notif.social.event_reminder.body");
    return;
  }
  if ([key isEqualToString:@"social_reaction"]) {
    // On MY post (owner, 2026-11-14): "12 réactions" once others reacted while it stayed unread.
    if (others > 0) {
      *title = [NSString stringWithFormat:CanariLocalized(@"notif.social.reaction.title_count"),
                                          [NSString stringWithFormat:@"%ld", (long)(others + 1)]];
      *body = others == 1
                  ? [NSString stringWithFormat:CanariLocalized(@"notif.social.reaction.body_others_one"),
                                               actor]
                  : [NSString
                        stringWithFormat:CanariLocalized(@"notif.social.reaction.body_others_many"),
                                         actor, [NSString stringWithFormat:@"%ld", (long)others]];
      return;
    }
    *title = CanariLocalized(@"notif.social.reaction.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.social.reaction.body"), actor, arg];
    return;
  }
  // A watched form (owner, 2026-11-17): the association that runs it names the title and the
  // form's own title the body, the same facts as the bell row; the fixed sentence stands for a form
  // that has neither.
  // A waiting answer became a registration (owner, 2026-11-23) reads like the form reminders, and
  // so does one whose place is held for its payment (`form_waitlist_promoted_payment_due`).
  if ([key isEqualToString:@"form_opening_soon"] || [key isEqualToString:@"form_open"] ||
      [key isEqualToString:@"form_waitlist_promoted"] ||
      [key isEqualToString:@"form_waitlist_promoted_payment_due"]) {
    NSString *stem = [key isEqualToString:@"form_open"]                ? @"notif.form.open"
                     : [key isEqualToString:@"form_waitlist_promoted"] ? @"notif.form.waitlist_promoted"
                     : [key isEqualToString:@"form_waitlist_promoted_payment_due"]
                         ? @"notif.form.waitlist_promoted_payment_due"
                         : @"notif.form.opening_soon";
    *title = actor.length > 0
                 ? [NSString stringWithFormat:CanariLocalized([stem stringByAppendingString:@".title_named"]), actor]
                 : CanariLocalized([stem stringByAppendingString:@".title"]);
    *body = arg.length > 0
                ? [NSString stringWithFormat:CanariLocalized([stem stringByAppendingString:@".body_named"]), arg]
                : CanariLocalized([stem stringByAppendingString:@".body"]);
    return;
  }
  // A payment landed on a full form, to the form's managers: `arg` is the form's title only.
  if ([key isEqualToString:@"form_paid_over_capacity"]) {
    *title = CanariLocalized(@"notif.form.paid_over_capacity.title");
    *body =
        [NSString stringWithFormat:CanariLocalized(@"notif.form.paid_over_capacity.body"), arg];
    return;
  }
  // The same, paid by a person on the form's waiting list: their place is kept, and the refund is
  // owed only if they are never registered. `arg` is the form's title only.
  if ([key isEqualToString:@"form_paid_over_capacity_waitlisted"]) {
    *title = CanariLocalized(@"notif.form.paid_over_capacity_waitlisted.title");
    *body = [NSString
        stringWithFormat:CanariLocalized(@"notif.form.paid_over_capacity_waitlisted.body"), arg];
    return;
  }
  // An association's Lydia payments became active / were paused, to its payout managers: `arg` is
  // the association's name only.
  if ([key isEqualToString:@"lydia_payments_active"]) {
    *title = CanariLocalized(@"notif.lydia_payments_active.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.lydia_payments_active.body"), arg];
    return;
  }
  if ([key isEqualToString:@"lydia_payments_paused"]) {
    *title = CanariLocalized(@"notif.lydia_payments_paused.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.lydia_payments_paused.body"), arg];
    return;
  }
  // A payer refunded by an association: `arg` is the association's name only.
  if ([key isEqualToString:@"lydia_refund_issued"]) {
    *title = CanariLocalized(@"notif.lydia_refund_issued.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.lydia_refund_issued.body"), arg];
    return;
  }
  // A delegate (a list) paused or resumed by its receiver: `arg` is the delegate's name only.
  if ([key isEqualToString:@"delegation_revoked"]) {
    *title = CanariLocalized(@"notif.delegation_revoked.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.delegation_revoked.body"), arg];
    return;
  }
  if ([key isEqualToString:@"delegation_receiver_not_ready"]) {
    *title = CanariLocalized(@"notif.delegation_receiver_not_ready.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.delegation_receiver_not_ready.body"), arg];
    return;
  }
  if ([key isEqualToString:@"delegation_resumed"]) {
    *title = CanariLocalized(@"notif.delegation_resumed.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.delegation_resumed.body"), arg];
    return;
  }
  // The agenda's five. `arg` is the event's title; only `event_proposed` also names the actor.
  if ([key isEqualToString:@"event_proposed"]) {
    *title = CanariLocalized(@"notif.event.proposed.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.proposed.body"), actor, arg];
    return;
  }
  if ([key isEqualToString:@"event_validated"]) {
    *title = CanariLocalized(@"notif.event.validated.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.validated.body"), arg];
    return;
  }
  if ([key isEqualToString:@"event_rejected"]) {
    *title = CanariLocalized(@"notif.event.rejected.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.rejected.body"), arg];
    return;
  }
  if ([key isEqualToString:@"event_updated"]) {
    *title = CanariLocalized(@"notif.event.updated.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.updated.body"), arg];
    return;
  }
  if ([key isEqualToString:@"event_deleted"]) {
    *title = CanariLocalized(@"notif.event.deleted.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.deleted.body"), arg];
    return;
  }
  if ([key isEqualToString:@"event_pending"]) {
    *title = CanariLocalized(@"notif.event.pending.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.pending.body"), arg];
    return;
  }
  if ([key isEqualToString:@"event_pending_coorganiser"]) {
    *title = CanariLocalized(@"notif.event.pending_coorganiser.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.pending_coorganiser.body"), arg];
    return;
  }
  if ([key isEqualToString:@"event_pending_spaces"]) {
    *title = CanariLocalized(@"notif.event.pending_spaces.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.pending_spaces.body"), arg];
    return;
  }
  if ([key isEqualToString:@"event_coorganiser_accepted"]) {
    *title = CanariLocalized(@"notif.event.coorganiser_accepted.title");
    *body = [NSString stringWithFormat:CanariLocalized(@"notif.event.coorganiser_accepted.body"), arg];
    return;
  }
  NSLog(@"[CanariPush] unknown contentKey=%@ - the title stays the app name and the body stays empty", key);
}

/** The sentence shown for a reaction. See `CanariLocalized` for where the language comes from. */
static NSString *CanariReactionBody(NSString *emoji) {
  NSString *safeEmoji = (emoji.length > 0) ? emoji : @"";
  return [NSString stringWithFormat:CanariLocalized(@"notif.reaction.body"), safeEmoji];
}

/** The fixed notification ids: the table `CanariStableNotifId` never allocates from. */
static const int kFixedNotifIds[] = {kPendingSyncNotifId, kQuickReplyNotSentNotifId};

static BOOL CanariIsFixedNotifId(int candidate) {
  for (size_t i = 0; i < sizeof(kFixedNotifIds) / sizeof(kFixedNotifIds[0]); i++) {
    if (kFixedNotifIds[i] == candidate) {
      return YES;
    }
  }
  return NO;
}

static int CanariStableNotifId(NSString *groupId) {
  if (groupId.length == 0) {
    return 0;
  }
  NSUserDefaults *prefs = [[NSUserDefaults alloc] initWithSuiteName:@"canari_notif_ids"];
  NSNumber *existing = [prefs objectForKey:groupId];
  if (existing != nil) {
    return existing.intValue;
  }
  int next = (int)[prefs integerForKey:@"__counter__"];
  if (next < 1000) {
    next = 1000;
  }
  // Every fixed id is a request id of its own notice (`canari-<id>`): a conversation must never be
  // handed one, or its banner would be retired or replaced by that notice. One table, one loop.
  while (CanariIsFixedNotifId(next)) {
    next++;
  }
  [prefs setObject:@(next) forKey:groupId];
  [prefs setInteger:next + 1 forKey:@"__counter__"];
  [prefs synchronize];
  return next;
}

static NSString *_Nullable CanariFetchProtoFromBackend(NSString *queuedMessageId, CanariPushContext *ctx) {
  NSString *secret = CanariRetrievePushSecret();
  if (secret == nil) {
    NSLog(@"[CanariPush] fetchProto: pushSecret absent");
    return nil;
  }
  for (int attempt = 0; attempt < 2; attempt++) {
    @try {
      NSString *encodedMsg =
          [queuedMessageId stringByAddingPercentEncodingWithAllowedCharacters:
                               [NSCharacterSet URLQueryAllowedCharacterSet]];
      NSString *encodedUser =
          [ctx.userId stringByAddingPercentEncodingWithAllowedCharacters:
                           [NSCharacterSet URLQueryAllowedCharacterSet]];
      NSString *encodedDev =
          [ctx.deviceId stringByAddingPercentEncodingWithAllowedCharacters:
                           [NSCharacterSet URLQueryAllowedCharacterSet]];
      NSString *urlStr = [NSString
          stringWithFormat:@"%@/api/mls/push/fetch-proto?messageId=%@&userId=%@&deviceId=%@",
                           ctx.baseUrl, encodedMsg, encodedUser, encodedDev];
      NSURL *url = [NSURL URLWithString:urlStr];
      NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
      req.HTTPMethod = @"GET";
      [req setValue:[NSString stringWithFormat:@"PushSecret %@", secret]
          forHTTPHeaderField:@"Authorization"];
      req.timeoutInterval = 5.0;

      dispatch_semaphore_t sem = dispatch_semaphore_create(0);
      __block NSString *protoResult = nil;
      __block BOOL refused = NO;
      [[[NSURLSession sharedSession] dataTaskWithRequest:req
                                       completionHandler:^(NSData *data, NSURLResponse *response,
                                                           NSError *error) {
                                         if (error == nil && data != nil) {
                                           NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
                                           if (CanariIsPushSecretRefusal(http.statusCode, data)) {
                                             refused = YES;
                                           } else if (http.statusCode == 200) {
                                             id json = [NSJSONSerialization JSONObjectWithData:data
                                                                                       options:0
                                                                                         error:nil];
                                             if ([json isKindOfClass:[NSDictionary class]]) {
                                               id proto = ((NSDictionary *)json)[@"proto"];
                                               if ([proto isKindOfClass:[NSString class]] &&
                                                   [(NSString *)proto length] > 0) {
                                                 protoResult = proto;
                                               }
                                             }
                                           }
                                         }
                                         dispatch_semaphore_signal(sem);
                                       }] resume];
      // Bridges NSURLSession's async completion into the synchronous return this FFI caller
      // needs. The 6 s ceiling is a safety margin ABOVE the request's own 5 s timeoutInterval,
      // which is what actually bounds a slow network - this only fires if the completion
      // handler itself never runs (a stuck data task), and that case is distinguished from an
      // ordinary "server answered with no proto" by the log line below
      // (docs/wiki/frontend/android-ios-parity.md#2.2: a swallowed branch must log).
      if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 6 * NSEC_PER_SEC)) != 0) {
        NSLog(@"[CanariPush] fetchProto: 6s safety timeout fired, dataTask completion handler never returned");
      }
      if (protoResult != nil) {
        return protoResult;
      }
      if (refused) {
        // A typed refusal is an ANSWER about the secret: the second attempt would present it again.
        CanariPushSecretRefused(@"fetchProto");
        return nil;
      }
    } @catch (NSException *ex) {
      NSLog(@"[CanariPush] fetchProto exception: %@", ex.reason);
    }
    if (attempt == 0) {
      usleep(1000000);
    }
  }
  return nil;
}

// Fetches the ordered replayable commits for `groupId` with baseEpoch >= `sinceEpoch` via the
// PushSecret endpoint, returned as a JSON array string of base64 commit protos (`["b64",...]`, the
// shape canari_native_decrypt_message_with_commits expects), or nil on failure.
static NSString *_Nullable CanariFetchCommitsFromBackend(NSString *groupId, long long sinceEpoch,
                                                         CanariPushContext *ctx) {
  NSString *secret = CanariRetrievePushSecret();
  if (secret == nil) {
    NSLog(@"[CanariPush] fetchCommits: pushSecret absent");
    return nil;
  }
  @try {
    NSURL *url =
        [NSURL URLWithString:[NSString stringWithFormat:@"%@/api/mls/push/commits", ctx.baseUrl]];
    if (url == nil) {
      return nil;
    }
    NSDictionary *payload = @{
      @"userId" : ctx.userId,
      @"deviceId" : ctx.deviceId,
      @"groupId" : groupId,
      @"sinceEpoch" : @(sinceEpoch),
    };
    NSData *reqBody = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    if (reqBody == nil) {
      return nil;
    }
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
    req.HTTPMethod = @"POST";
    req.HTTPBody = reqBody;
    [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    [req setValue:[NSString stringWithFormat:@"PushSecret %@", secret]
        forHTTPHeaderField:@"Authorization"];
    req.timeoutInterval = 5.0;

    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block NSString *commitsJson = nil;
    __block BOOL refused = NO;
    [[[NSURLSession sharedSession]
        dataTaskWithRequest:req
          completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            if (error == nil && data != nil) {
              NSHTTPURLResponse *http = (NSHTTPURLResponse *)response;
              // NestJS @Post returns 201 by default; accept both.
              if (CanariIsPushSecretRefusal(http.statusCode, data)) {
                refused = YES;
              } else if (http.statusCode == 200 || http.statusCode == 201) {
                id json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if ([json isKindOfClass:[NSDictionary class]]) {
                  id commits = ((NSDictionary *)json)[@"commits"];
                  NSMutableArray<NSString *> *protos = [NSMutableArray array];
                  if ([commits isKindOfClass:[NSArray class]]) {
                    for (id entry in (NSArray *)commits) {
                      if ([entry isKindOfClass:[NSDictionary class]]) {
                        id proto = ((NSDictionary *)entry)[@"proto"];
                        if ([proto isKindOfClass:[NSString class]] && [(NSString *)proto length] > 0) {
                          [protos addObject:(NSString *)proto];
                        }
                      }
                    }
                  }
                  NSData *out = [NSJSONSerialization dataWithJSONObject:protos options:0 error:nil];
                  if (out != nil) {
                    commitsJson = [[NSString alloc] initWithData:out encoding:NSUTF8StringEncoding];
                  }
                }
              }
            }
            dispatch_semaphore_signal(sem);
          }] resume];
    // See CanariFetchProtoFromBackend above: 6s is a safety margin above the request's own 5s
    // timeoutInterval, and only fires if the completion handler itself never ran.
    if (dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 6 * NSEC_PER_SEC)) != 0) {
      NSLog(@"[CanariPush] fetchCommits: 6s safety timeout fired, dataTask completion handler never returned");
    }
    if (refused) {
      CanariPushSecretRefused(@"fetchCommits");
    }
    return commitsJson;
  } @catch (NSException *ex) {
    NSLog(@"[CanariPush] fetchCommits exception: %@", ex.reason);
    return nil;
  }
}

static CanariDecryptedMessage *_Nullable CanariDecryptProto(CanariPushContext *ctx, NSString *groupId,
                                                           NSString *senderId, NSString *protoB64,
                                                           NSData *stateBytes) {
  if (ctx.deviceKeyB64.length == 0) {
    return nil;
  }
  NSData *cipher =
      [[NSData alloc] initWithBase64EncodedString:protoB64
                                          options:NSDataBase64DecodingIgnoreUnknownCharacters];
  if (cipher == nil || cipher.length == 0) {
    return nil;
  }

  char *jsonPtr = canari_native_decrypt_message(
      (const unsigned char *)stateBytes.bytes, stateBytes.length, ctx.deviceKeyB64.UTF8String,
      ctx.userId.UTF8String, ctx.deviceId.UTF8String, groupId.UTF8String,
      senderId.UTF8String, (const unsigned char *)cipher.bytes, cipher.length,
      (ctx.locale ?: @"").UTF8String);
  if (jsonPtr == nil) {
    return nil;
  }
  NSString *jsonStr = [NSString stringWithUTF8String:jsonPtr];
  canari_free_string(jsonPtr);
  return CanariParseDecryptedJson(jsonStr);
}

static CanariDecryptedMessage *_Nullable CanariTryDecrypt(NSString *queuedMessageId, NSString *groupId,
                                                         NSString *senderId,
                                                         NSString *_Nullable inlineProto) {
  if (queuedMessageId.length == 0) {
    return nil;
  }
  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx == nil) {
    NSLog(@"[CanariPush] tryDecrypt: push_context.json %@", CanariPushContextRefusal());
    return nil;
  }

  NSString *protoB64 = inlineProto;
  if (protoB64.length == 0) {
    protoB64 = CanariFetchProtoFromBackend(queuedMessageId, ctx);
  }
  if (protoB64.length == 0) {
    return nil;
  }

  if (![g_mlsStateLock tryLock]) {
    NSLog(@"[CanariPush] tryDecrypt: MlsStateLock busy");
    return nil;
  }
  CanariDecryptedMessage *result = nil;
  @try {
    NSData *stateBytes = CanariLoadMlsState();
    if (stateBytes == nil) {
      NSLog(@"[CanariPush] tryDecrypt: mls.bin absent");
    } else {
      result = CanariDecryptProto(ctx, groupId, senderId, protoB64, stateBytes);
    }
  } @finally {
    [g_mlsStateLock unlock];
  }
  return result;
}

// Parses the JSON from canari_native_decrypt_message_with_commits (mirror of CanariDecryptProto).
static CanariDecryptedMessage *_Nullable CanariDecryptProtoWithCommits(
    CanariPushContext *ctx, NSString *groupId, NSString *senderId, NSString *commitsJson,
    NSString *protoB64, NSData *stateBytes) {
  if (ctx.deviceKeyB64.length == 0) {
    return nil;
  }
  NSData *cipher =
      [[NSData alloc] initWithBase64EncodedString:protoB64
                                          options:NSDataBase64DecodingIgnoreUnknownCharacters];
  if (cipher == nil || cipher.length == 0) {
    return nil;
  }
  char *jsonPtr = canari_native_decrypt_message_with_commits(
      (const unsigned char *)stateBytes.bytes, stateBytes.length, ctx.deviceKeyB64.UTF8String,
      ctx.userId.UTF8String, ctx.deviceId.UTF8String, groupId.UTF8String, senderId.UTF8String,
      commitsJson.UTF8String,
      (const unsigned char *)cipher.bytes, cipher.length, (ctx.locale ?: @"").UTF8String);
  if (jsonPtr == nil) {
    return nil;
  }
  NSString *jsonStr = [NSString stringWithUTF8String:jsonPtr];
  canari_free_string(jsonPtr);
  return CanariParseDecryptedJson(jsonStr);
}

// Read-only in-memory commit catch-up for a push whose epoch is AHEAD of the persisted mls.bin (a
// device added to the group advanced the epoch that this never-opened device never applied). Reads
// the current epoch, fetches the missing ordered commits (PushSecret), and applies them in memory to
// decrypt this message - a real notification instead of a generic fallback. NEVER persists mls.bin.
static CanariDecryptedMessage *_Nullable CanariTryDecryptWithCommitCatchup(
    NSString *queuedMessageId, NSString *groupId, NSString *senderId,
    NSString *_Nullable inlineProto) {
  if (queuedMessageId.length == 0 || groupId.length == 0) {
    return nil;
  }
  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx == nil) {
    return nil;
  }
  if (ctx.deviceKeyB64.length == 0) {
    return nil;
  }

  NSString *protoB64 = inlineProto;
  if (protoB64.length == 0) {
    protoB64 = CanariFetchProtoFromBackend(queuedMessageId, ctx);
  }
  if (protoB64.length == 0) {
    return nil;
  }

  // 1) Read the current epoch (brief lock: mls.bin + Argon2).
  long long epoch = -1;
  if (![g_mlsStateLock tryLock]) {
    NSLog(@"[CanariPush] catchup: MlsStateLock busy (epoch)");
    return nil;
  }
  @try {
    NSData *stateBytes = CanariLoadMlsState();
    if (stateBytes != nil) {
      epoch = canari_native_group_epoch((const unsigned char *)stateBytes.bytes, stateBytes.length,
                                        ctx.deviceKeyB64.UTF8String, ctx.userId.UTF8String,
                                        ctx.deviceId.UTF8String, groupId.UTF8String);
    }
  } @finally {
    [g_mlsStateLock unlock];
  }
  if (epoch < 0) {
    NSLog(@"[CanariPush] catchup: unknown epoch group=%@", groupId);
    return nil;
  }

  // 2) Fetch the ordered commits since our epoch (outside the lock: HTTP).
  NSString *commitsJson = CanariFetchCommitsFromBackend(groupId, epoch, ctx);
  if (commitsJson.length == 0 || [commitsJson isEqualToString:@"[]"]) {
    NSLog(@"[CanariPush] catchup: no commit to catch up on (epoch=%lld)", epoch);
    return nil;
  }

  // 3) Apply the commits in memory and decrypt (brief lock).
  if (![g_mlsStateLock tryLock]) {
    NSLog(@"[CanariPush] catchup: MlsStateLock busy (decrypt)");
    return nil;
  }
  CanariDecryptedMessage *result = nil;
  @try {
    NSData *stateBytes = CanariLoadMlsState();
    if (stateBytes != nil) {
      result = CanariDecryptProtoWithCommits(ctx, groupId, senderId, commitsJson, protoB64, stateBytes);
    }
  } @finally {
    [g_mlsStateLock unlock];
  }
  return result;
}

/**
 * Appends one entry to the app's `fcm_message_cache.ndjson`, bounded to kMaxFcmCacheEntries.
 * Two callers write it: a push decrypted while the app was dead, and a notification quick reply
 * this device SENT while the app was dead (CanariWriteSentMessageToCache).
 *
 * Each line is SEALED under the install's native cache key before it touches the disk. With no key
 * the entry is NOT written - never in the clear: the message is still on the server.
 */
// `cacheKey`: the install's cache key when the caller already read it for this push, nil to read it
// here.
static void CanariAppendFcmCacheEntry(NSDictionary *entry, NSString *messageId,
                                      NSString *_Nullable cacheKey) {
  NSData *entryData = [NSJSONSerialization dataWithJSONObject:entry options:0 error:nil];
  if (entryData == nil) {
    NSLog(@"[CanariPush] writeFcmCache: JSON encoding failed");
    return;
  }
  NSString *plainLine =
      [[NSString alloc] initWithData:entryData encoding:NSUTF8StringEncoding];
  char *sealedPtr = canari_native_seal_cache_line(
      (cacheKey ?: CanariRetrieveNativeCacheKey()).UTF8String, plainLine.UTF8String);
  if (sealedPtr == nil) {
    NSLog(@"[CanariPush] writeFcmCache: ERROR no cache key - entry NOT written messageId=%@",
          [messageId substringToIndex:MIN((NSUInteger)8, messageId.length)]);
    return;
  }
  NSString *entryLine = [NSString stringWithUTF8String:sealedPtr];
  canari_free_string(sealedPtr);
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return;
  }
  NSString *path = [dir stringByAppendingPathComponent:kFcmCacheFileName];

  BOOL written = NO;
  [g_cacheLock lock];
  @try {
    NSString *existing = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
    NSMutableArray<NSString *> *lines = [NSMutableArray array];
    if (existing.length > 0) {
      for (NSString *line in [existing componentsSeparatedByString:@"\n"]) {
        if (line.length > 0) {
          [lines addObject:line];
        }
      }
    }
    while (lines.count >= kMaxFcmCacheEntries) {
      [lines removeObjectAtIndex:0];
    }
    [lines addObject:entryLine];
    NSString *body = [[lines componentsJoinedByString:@"\n"] stringByAppendingString:@"\n"];
    NSError *writeError = nil;
    written = [body writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:&writeError];
    if (written) {
      NSLog(@"[CanariPush] writeFcmCache messageId=%@", [messageId substringToIndex:MIN((NSUInteger)8, messageId.length)]);
    } else {
      NSLog(@"[CanariPush] ERROR writeFcmCache: the write failed (%@) - entry NOT written messageId=%@",
            CanariErrorReason(writeError),
            [messageId substringToIndex:MIN((NSUInteger)8, messageId.length)]);
    }
  } @finally {
    [g_cacheLock unlock];
  }
  // THE PAGE IS TOLD ONCE THE ENTRY IS ON DISK, and takes it then - no clock polls the file. A page
  // not alive takes it at its login or next return. Android twin: `appendFcmCacheEntry`.
  if (written) {
    CanariTellPage(kFcmCacheEvent, @"push cache entry", @"at its next return or login");
  }
}

static void CanariWriteFcmCache(NSString *groupId, NSString *senderId, NSString *senderName,
                                NSString *groupName, NSNumber *isGroup,
                                CanariDecryptedMessage *msg, NSString *cacheKey) {
  if (msg.messageId.length == 0) {
    return;
  }
  NSMutableDictionary *entry = [@{
    @"groupId" : groupId ?: @"",
    @"messageId" : msg.messageId,
    @"senderId" : senderId ?: @"",
    @"senderName" : senderName ?: @"",
    // THE CONVERSATION'S NAME AND ITS KIND, which the other two writers have carried since
    // 2026-09-15 and 2026-09-21 and this one did not carry at all: the web consumer builds a
    // placeholder row from this entry, and with neither it labelled the row after whoever messaged
    // first and typed it a DM. `groupName` is the LABEL; `isGroup` is the discriminator, omitted
    // below when the push did not say - an absent key means "no information", not `false`.
    @"groupName" : groupName ?: @"",
    @"content" : msg.text ?: @"",
    @"timestamp" : @(msg.sentAt),
    @"type" : msg.type ?: @"text",
  } mutableCopy];
  if (isGroup != nil) {
    entry[@"isGroup"] = isGroup;
  }
  if (msg.mediaKind.length > 0) {
    entry[@"mediaKind"] = msg.mediaKind;
  }
  CanariAppendFcmCacheEntry(entry, msg.messageId, cacheKey);
}

/**
 * Records a message this device SENT from a notification quick reply, so the app injects it into
 * the conversation at next open. The reply is built and delivered entirely natively: it never
 * becomes a TypeScript outbox entry, and `reconcileOutboxSent` only deletes entries - so without
 * this, a reply the peers received leaves no trace at all on the device that sent it. `senderId`
 * is OUR user id, which is what makes the injection path treat the row as our own message
 * (`mapStoredMessagesToChatMessages` derives isOwn from it) rather than a phantom unread.
 * Android twin: writeSentMessageToCache in CanariFirebaseMessagingService.kt.
 */
static void CanariWriteSentMessageToCache(NSString *groupId, NSString *selfUserId,
                                          NSString *messageId, NSString *text, long long sentAt,
                                          long long receivedAt) {
  if (messageId.length == 0 || selfUserId.length == 0) {
    NSLog(@"[CanariPush] writeSentMessageToCache: missing messageId/userId -> entry ignored");
    return;
  }
  NSMutableDictionary *entry = [@{
    @"groupId" : groupId ?: @"",
    @"messageId" : messageId,
    @"senderId" : selfUserId,
    @"senderName" : @"",
    @"content" : text ?: @"",
    @"timestamp" : @(sentAt),
    @"type" : @"text",
  } mutableCopy];
  // The `receivedAt` the reply's POST answered: the row's `serverTimestamp`, so it is placed where
  // the server accepted it, as a foreground send is (`fcmCache.ts`). 0 when unknown - said here, and
  // the row keeps its `sentAt` until the app dates it.
  if (receivedAt > 0) {
    entry[@"serverTimestamp"] = @(receivedAt);
  } else {
    NSLog(@"[CanariPush] writeSentMessageToCache: no receive time for msg=%@ - the row is placed by "
          @"its sentAt until the app dates it",
          [messageId substringToIndex:MIN((NSUInteger)8, messageId.length)]);
  }
  CanariAppendFcmCacheEntry(entry, messageId, nil);
}

/**
 * Moves the entries the Notification Service Extension wrote into the App Group container over
 * to the app's own `fcm_message_cache.ndjson`, which is the only file `take_fcm_cache`
 * looks at. An app extension has its own data container, so this hop is what makes a push
 * decrypted while the app was killed visible to the app at all.
 */
void CanariDrainAppGroupFcmCache(void) {
  NSString *groupPath = CanariAppGroupPath();
  NSURL *container = groupPath == nil ? nil : [NSURL fileURLWithPath:groupPath isDirectory:YES];
  NSString *dst = CanariTauriDataDir();
  if (container == nil || dst == nil) {
    return;
  }
  NSURL *srcUrl = [container URLByAppendingPathComponent:kFcmCacheFileName];
  NSString *incoming = [NSString stringWithContentsOfURL:srcUrl
                                                encoding:NSUTF8StringEncoding
                                                   error:nil];
  if (incoming.length == 0) {
    return;
  }
  // Delete first: an NSE invocation racing this drain would otherwise have its entry read and
  // then deleted anyway. Losing one costs latency only - the message is still in the pending
  // queue, since a push decrypt acknowledges nothing.
  [[NSFileManager defaultManager] removeItemAtURL:srcUrl error:nil];

  NSString *path = [dst stringByAppendingPathComponent:kFcmCacheFileName];
  [g_cacheLock lock];
  @try {
    NSMutableArray<NSString *> *lines = [NSMutableArray array];
    NSString *existing = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
    for (NSString *line in [existing componentsSeparatedByString:@"\n"]) {
      if (line.length > 0) {
        [lines addObject:line];
      }
    }
    for (NSString *line in [incoming componentsSeparatedByString:@"\n"]) {
      if (line.length > 0) {
        [lines addObject:line];
      }
    }
    while (lines.count > kMaxFcmCacheEntries) {
      [lines removeObjectAtIndex:0];
    }
    NSString *body = [[lines componentsJoinedByString:@"\n"] stringByAppendingString:@"\n"];
    [body writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
    NSLog(@"[CanariPush] drainAppGroupFcmCache: %lu entry/entries carried over", (unsigned long)lines.count);
  } @finally {
    [g_cacheLock unlock];
  }
}


/**
 * Number of distinct unread conversations among `delivered`, ignoring `excludedIds`.
 *
 * A conversation is keyed by its per-conversation thread when the NSE delivered it (killed app), or
 * by the stable request id when the in-app path delivered it (flat "canari_messages" thread) - both
 * are unique per conversation.
 *
 * `excludedIds` exists so a caller that has JUST asked for some notifications to be removed can
 * compute the badge from what will remain. `removeDeliveredNotificationsWithIdentifiers:` has no
 * completion handler, so re-reading the centre right after it is a race with no winner declared -
 * and the answer is already in the array the caller holds.
 */
static NSUInteger CanariCountUnreadConversations(NSArray<UNNotification *> *delivered,
                                                 NSSet<NSString *> *_Nullable excludedIds) {
  NSMutableSet<NSString *> *convKeys = [NSMutableSet set];
  for (UNNotification *n in delivered) {
    if (excludedIds != nil && [excludedIds containsObject:n.request.identifier]) {
      continue;
    }
    NSString *thread = n.request.content.threadIdentifier ?: @"";
    NSString *deepLink = n.request.content.userInfo[@"deepLink"] ?: @"";
    BOOL isChat = [thread isEqualToString:@"canari_messages"] ||
                  [deepLink hasPrefix:@"fr.emse.canari://chat"];
    if (!isChat) {
      continue;
    }
    [convKeys addObject:[thread isEqualToString:@"canari_messages"] ? n.request.identifier : thread];
  }
  return convKeys.count;
}

/** Writes the app-icon badge (WP-XP-2). Main thread, both OS spellings. */
static void CanariSetBadgeCount(NSUInteger count) {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (@available(iOS 16.0, *)) {
      [[UNUserNotificationCenter currentNotificationCenter] setBadgeCount:count
                                                    withCompletionHandler:nil];
    } else {
      [UIApplication sharedApplication].applicationIconBadgeNumber = (NSInteger)count;
    }
    NSLog(@"[CanariPush] setBadgeCount: badge=%lu", (unsigned long)count);
  });
}

/**
 * Recomputes the app-icon badge (WP-XP-2) from the currently delivered chat notifications so it
 * always mirrors the number of distinct unread conversations. This is the app-process counterpart
 * of the NSE's `content.badge` write (NotificationService.swift): when the app is alive it owns the
 * badge; when killed the NSE does.
 */
static void CanariUpdateAppBadge(void) {
  [[UNUserNotificationCenter currentNotificationCenter]
      getDeliveredNotificationsWithCompletionHandler:^(
          NSArray<UNNotification *> *_Nonnull delivered) {
        CanariSetBadgeCount(CanariCountUnreadConversations(delivered, nil));
      }];
}

// The palette-A trills (docs/wiki/frontend/sounds.md), bundled in the app from the Android raw
// files the renderer writes. The same names are spelled by `push-payload.ts` (the APNs
// `sound`) and the extension; `iosNotificationSounds.test.ts` holds them together.
static NSString *const kCanariSoundMessage = @"canari_gazouillis_message.wav";
static NSString *const kCanariSoundMention = @"canari_gazouillis_mention.wav";
static NSString *const kCanariSoundReaction = @"canari_gazouillis_reaction.wav";
// A comment or a reply on the reader's own post or comment, and a form or a booking notice (owner,
// 2026-12-09: every notification has a house sound; a post, a like, the agenda stay silent).
static NSString *const kCanariSoundComment = @"canari_gazouillis_comment.wav";
static NSString *const kCanariSoundConfirm = @"canari_gazouillis_confirm.wav";
// A new post or repost, and a reaction to a post, a follower or a trend (owner, 2026-12-13); the
// device-local notices "pending send" and "quick reply not sent" (sync, reply); the extension spells
// the "device" one for itself.
static NSString *const kCanariSoundPost = @"canari_gazouillis_post.wav";
static NSString *const kCanariSoundSocial = @"canari_gazouillis_social.wav";
static NSString *const kCanariSoundSync = @"canari_gazouillis_sync.wav";
static NSString *const kCanariSoundReply = @"canari_gazouillis_reply.wav";
// Canari's incoming-call ring for CallKit (`CXProviderConfiguration.ringtoneSound`), rendered from
// `soundPalette.RING_PHRASE` into `gen/apple/CallSounds/`, bundled in the app only.
static NSString *const kCanariRingtoneSound = @"canari_ring_callkit.wav";

/// `sentAt` is the SENDER's instant for the message this notification is about, in ms, and it is
/// stamped into `userInfo` so the quick actions can acknowledge the conversation without looking
/// anything up - see `CanariSendReadWatermark`. 0 means unknown, which those actions read as "say
/// nothing" rather than substituting a clock.
///
/// `soundFile` names one of the bundled palette-A files; nil is the system default (the pending-sync
/// notice keeps it); the EMPTY string is no sound at all, which is what a post, a like, a follower,
/// the agenda and the other kinds Android files on its silent `canari_social` get (owner, 2026-12-09).
///
/// `requestIdentifier`, when set, is the request's identifier as the server named it - a post's
/// `collapseId` (owner, 2026-11-14), the same id APNs files the remote push under - so this local
/// twin and a later remote push REPLACE each other. `quiet` posts it with no sound, passively: the
/// update of a post whose notification is still unread.
static void CanariPostLocalNotification(NSString *title, NSString *body, NSString *deepLink,
                                        NSString *threadId, int notifId,
                                        NSString *_Nullable attachmentPath,
                                        NSString *_Nullable groupId, BOOL timeSensitive,
                                        NSString *_Nullable subtitle, long long sentAt,
                                        NSString *_Nullable soundFile,
                                        NSString *_Nullable requestIdentifier, BOOL quiet) {
  // WP-XP-7: per-conversation notifications use the groupId as thread, not the flat
  // "canari_messages" thread. Suppress the foreground guard ONLY for the old flat thread;
  // per-conversation notifications should still post (they might be from a conversation
  // that isn't the one currently open - iOS handles stacking gracefully).
  if (canari_ios_is_in_foreground() && [threadId isEqualToString:@"canari_messages"]) {
    return;
  }

  UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
  content.title = title.length > 0 ? title : @"Canari";
  content.body = body ?: @"";
  content.sound = quiet                   ? nil
                  : soundFile == nil      ? [UNNotificationSound defaultSound]
                  : soundFile.length > 0  ? [UNNotificationSound soundNamed:soundFile]
                                          : nil;
  if (quiet) {
    if (@available(iOS 15.0, *)) {
      content.interruptionLevel = UNNotificationInterruptionLevelPassive;
    }
  }
  content.threadIdentifier = threadId;
  // Inside a group conversation, surface who spoke as a subtitle (WP-XP-7). NSE twin is
  // in NotificationService.swift applyMessageContent.
  if (subtitle.length > 0) {
    content.subtitle = subtitle;
  }
  // No group-summary text here: UNMutableNotificationContent.summaryArgument was deprecated in
  // iOS 15.0 and is ignored by the system, and the deployment target is 16.0 - so there is no
  // reachable version where setting it would do anything. iOS stacks by threadIdentifier and
  // writes the summary line itself. The Android twin (GROUP_KEY_MESSAGES, refreshBadgeSummary)
  // has no iOS counterpart; giving iOS a real summary line is a separate, unbuilt feature.
  // @-mention of me (WP-XP-5): break through Focus. Requires the app's Time Sensitive
  // Notifications entitlement; silently downgraded to .active without it.
  if (timeSensitive) {
    if (@available(iOS 15.0, *)) {
      content.interruptionLevel = UNNotificationInterruptionLevelTimeSensitive;
    }
  }

  NSMutableDictionary *userInfo = [NSMutableDictionary dictionary];
  if (deepLink.length > 0) {
    userInfo[@"deepLink"] = deepLink;
  }
  // Quick actions (WP-XP-1): MLS-only (DM/group), never on a channel_ conversation - channels are
  // server-authoritative and do not go through the MLS outbox (see outbox.ts isChannelConversationId).
  if (groupId.length > 0 && ![groupId hasPrefix:@"channel_"]) {
    userInfo[@"groupId"] = groupId;
    if (sentAt > 0) {
      userInfo[@"sentAt"] = @(sentAt);
    }
    // The account this process decrypted the message for, which a quick reply is sent as.
    NSString *recipient = CanariLoadPushContext().userId;
    if (recipient.length > 0) {
      userInfo[kCanariRecipientKey] = recipient;
    } else {
      NSLog(@"[CanariPush] ERROR a message notification with no push context names no recipient - "
            @"a quick reply on it is refused, visibly");
    }
    content.categoryIdentifier = kCanariMessageCategoryId;
  }
  if (userInfo.count > 0) {
    content.userInfo = userInfo;
  }

  if (attachmentPath.length > 0 &&
      [[NSFileManager defaultManager] fileExistsAtPath:attachmentPath]) {
    NSError *attachErr = nil;
    UNNotificationAttachment *attachment =
        [UNNotificationAttachment attachmentWithIdentifier:@"avatar"
                                                       URL:[NSURL fileURLWithPath:attachmentPath]
                                                   options:nil
                                                     error:&attachErr];
    if (attachment != nil) {
      content.attachments = @[ attachment ];
    } else if (attachErr != nil) {
      NSLog(@"[CanariPush] attachment error: %@", CanariErrorReason(attachErr));
    }
  }

  NSString *requestId =
      requestIdentifier.length > 0 ? requestIdentifier
      : notifId > 0                ? [NSString stringWithFormat:@"canari-%d", notifId]
                                   : [[NSUUID UUID] UUIDString];
  UNNotificationRequest *request =
      [UNNotificationRequest requestWithIdentifier:requestId content:content trigger:nil];
  [[UNUserNotificationCenter currentNotificationCenter]
      addNotificationRequest:request
       withCompletionHandler:^(NSError *_Nullable error) {
         if (error != nil) {
           NSLog(@"[CanariPush] showNotification error: %@", CanariErrorReason(error));
         } else {
#if CANARI_BENCH
           // HOW IT WAS FILED, for the cross-client rig on a BENCH build only (O13): the in-app
           // twin of the extension's `logFiling`, so a row reads both transports the same way.
           NSString *level = @"unavailable";
           if (@available(iOS 15.0, *)) {
             switch (content.interruptionLevel) {
               case UNNotificationInterruptionLevelPassive: level = @"passive"; break;
               case UNNotificationInterruptionLevelActive: level = @"active"; break;
               case UNNotificationInterruptionLevelTimeSensitive: level = @"timeSensitive"; break;
               case UNNotificationInterruptionLevelCritical: level = @"critical"; break;
               default:
                 level = [NSString stringWithFormat:@"unknown(%lu)", (unsigned long)content.interruptionLevel];
             }
           }
           NSLog(@"[CanariPush] filed interruptionLevel=%@ thread=%@ via=app", level,
                 [threadId substringToIndex:MIN((NSUInteger)8, threadId.length)]);
#endif
           // Refresh the launcher badge (WP-XP-2) after ANY chat notification is posted.
           // The badge counts distinct delivered conversations, not just the old flat thread.
           CanariUpdateAppBadge();
         }
       }];
}

/// Every local notification but a post's collapsed one: no server-named identifier, never quiet.
static void CanariShowLocalNotification(NSString *title, NSString *body, NSString *deepLink,
                                      NSString *threadId, int notifId,
                                      NSString *_Nullable attachmentPath,
                                      NSString *_Nullable groupId, BOOL timeSensitive,
                                      NSString *_Nullable subtitle, long long sentAt,
                                      NSString *_Nullable soundFile) {
  CanariPostLocalNotification(title, body, deepLink, threadId, notifId, attachmentPath, groupId,
                              timeSensitive, subtitle, sentAt, soundFile, nil, NO);
}

/**
 * The locale the quick-action titles were last registered with, so a refresh that would change
 * nothing does nothing. Empty string = registered against the default (nothing mirrored yet);
 * nil = never registered. Only ever read and written on the main queue (`CanariPushSetup` and the
 * `UIApplicationWillResignActive` observer both run there).
 */
static NSString *g_registeredCategoryLocale = nil;

/**
 * Registers the `UNNotificationCategory` backing the message notification quick actions
 * (WP-XP-1): inline reply (text input) and mark as read. Only notifications built with
 * `groupId` set (see `CanariShowLocalNotification`) opt into this category - never a `channel_`
 * conversation (channels are server-authoritative, no MLS outbox to route a reply/receipt through).
 *
 * THE TITLES FOLLOW A LANGUAGE CHANGE, and this is the one place on iOS where that is possible:
 * `setNotificationCategories` REPLACES the whole set, where an Android channel name is written once
 * at creation and never again. What makes the refresh a proof rather than a poll: a quick-action
 * title is only ever READ on a notification the user can see, and seeing one requires the app not
 * to be frontmost - so `UIApplicationWillResignActive`, which calls this, cannot be skipped between
 * the settings toggle that changes the language and the first banner that shows the titles. The
 * locale guard makes every other call free.
 */
void CanariRefreshNotificationCategories(void) {
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *locale = (ctx.locale.length > 0) ? ctx.locale : @"";
  if (g_registeredCategoryLocale != nil && [g_registeredCategoryLocale isEqualToString:locale]) {
    return;
  }
  UNTextInputNotificationAction *replyAction = [UNTextInputNotificationAction
      actionWithIdentifier:kCanariReplyActionId
                     title:CanariLocalized(@"notif.action.reply")
                   options:UNNotificationActionOptionNone
      textInputButtonTitle:CanariLocalized(@"notif.action.send")
      textInputPlaceholder:@""];
  UNNotificationAction *markReadAction =
      [UNNotificationAction actionWithIdentifier:kCanariMarkReadActionId
                                            title:CanariLocalized(@"notif.action.mark_read")
                                          options:UNNotificationActionOptionNone];
  UNNotificationCategory *category =
      [UNNotificationCategory categoryWithIdentifier:kCanariMessageCategoryId
                                              actions:@[ replyAction, markReadAction ]
                                    intentIdentifiers:@[]
                                              options:UNNotificationCategoryOptionNone];
  [[UNUserNotificationCenter currentNotificationCenter]
      setNotificationCategories:[NSSet setWithObject:category]];
  g_registeredCategoryLocale = locale;
  NSLog(@"[CanariPush] notification categories registered locale=%@",
        locale.length > 0 ? locale : @"(default)");
}

/**
 * Removes this device's notification for one conversation - the visible half of the cross-device
 * read-state sync (a `channel_read` frame, an MLS silent read receipt, or the "mark as read" quick
 * action). Also used for a conversation opened locally.
 *
 * IT CANCELS BY THREAD, NOT BY IDENTIFIER, because the two paths that post a conversation's
 * notification do not agree on an identifier and only one of them is ours. A notification posted
 * in-app (`CanariShowLocalNotification`) carries `canari-<stableId>`; one posted by APNs and
 * rewritten by the Notification Service Extension - THE ONLY PATH THAT RUNS WHEN THE APP IS KILLED,
 * i.e. exactly the case a read on another device has to clean up - carries an identifier the system
 * assigned, which `canari-<stableId>` never matches. So this used to remove nothing at all on a
 * killed iPhone: the salon banner stayed up for a message already read on the laptop, and the badge
 * was recomputed from a set that still contained it.
 *
 * The `threadIdentifier` IS the conversation on both paths (`groupId`, or `channel_<id>` for a
 * community channel), so it is what the removal is keyed on. The stable id is still dropped from
 * the PENDING queue, where it is the only thing that can be scheduled under it.
 *
 * `done` runs once the removal has been issued (or at once for an empty id). A caller that holds a
 * background wake - the silent-frame hook - must not hand its completion back before then, or iOS
 * may suspend the process with the removal still queued.
 */
static void CanariCancelConversationNotificationUpTo(NSString *groupId, long long readAt,
                                                          void (^_Nullable done)(void)) {
  if (groupId.length == 0) {
    if (done != nil) {
      done();
    }
    return;
  }
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  NSString *requestId = [NSString stringWithFormat:@"canari-%d", CanariStableNotifId(groupId)];
  [center removePendingNotificationRequestsWithIdentifiers:@[ requestId ]];
  [center getDeliveredNotificationsWithCompletionHandler:^(
              NSArray<UNNotification *> *_Nonnull notifications) {
    NSMutableArray<NSString *> *ids = [NSMutableArray array];
    // A salon banner carries its `createdAt` (ms) in `userInfo`: the APNs payload spreads the push
    // data at its root, and the extension keeps it. If NO banner of the thread has one, a stamp
    // cannot be compared at all and keeping every banner would be worse than the old whole-thread
    // removal: fall back to that, and SAY it - it is the visible end of a banner built without one.
    long long effectiveReadAt = readAt;
    if (readAt > 0) {
      BOOL anyStamp = NO;
      for (UNNotification *n in notifications) {
        if (![n.request.content.threadIdentifier isEqualToString:groupId]) {
          continue;
        }
        id stamp = n.request.content.userInfo[@"createdAt"];
        if ([stamp respondsToSelector:@selector(longLongValue)] && [stamp longLongValue] > 0) {
          anyStamp = YES;
          break;
        }
      }
      if (!anyStamp) {
        effectiveReadAt = 0;
        NSLog(@"[CanariPush] cancelConversationNotification group=%@ readAt=%lld but no delivered banner carries a createdAt - removing the whole thread",
              groupId, readAt);
      }
    }
    for (UNNotification *n in notifications) {
      if ([n.request.content.threadIdentifier isEqualToString:groupId] ||
          [n.request.identifier isEqualToString:requestId]) {
        // A READ UP TO `readAt` removes only what it covers (a salon's `channel_read` carries the
        // server `createdAt`, ms, of the newest message read). A banner stamped LATER, or one
        // carrying no stamp to compare, is kept: a lost banner for an unread message is a lost
        // message, a banner for a read one is noise. `readAt` 0 removes the whole thread.
        if (effectiveReadAt > 0) {
          id stamp = n.request.content.userInfo[@"createdAt"];
          long long at = [stamp respondsToSelector:@selector(longLongValue)] ? [stamp longLongValue] : 0;
          if (at <= 0 || at > effectiveReadAt) {
            NSLog(@"[CanariPush] cancelConversationNotification group=%@ kept one banner (stamp=%lld readAt=%lld)",
                  groupId, at, readAt);
            continue;
          }
        }
        [ids addObject:n.request.identifier];
      }
    }
    if (ids.count > 0) {
      [center removeDeliveredNotificationsWithIdentifiers:ids];
    }
    NSLog(@"[CanariPush] cancelConversationNotification group=%@ removed=%lu", groupId,
          (unsigned long)ids.count);
    // The badge counts what REMAINS, computed from the array in hand rather than by re-reading a
    // centre whose removal has no completion handler to wait on.
    CanariSetBadgeCount(CanariCountUnreadConversations(notifications, [NSSet setWithArray:ids]));
    if (done != nil) {
      done();
    }
  }];
}

/** Removes the whole thread: the read-state callers that carry no mark. See the UpTo variant. */
static void CanariCancelConversationNotification(NSString *groupId, void (^_Nullable done)(void)) {
  CanariCancelConversationNotificationUpTo(groupId, 0, done);
}

static NSData *_Nullable CanariHttpRequest(NSString *method, NSURL *url, NSString *_Nullable secret,
                                           NSData *_Nullable body, int *outStatus) {
  NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
  req.HTTPMethod = method;
  req.timeoutInterval = 10.0;
  if (secret.length > 0) {
    [req setValue:[NSString stringWithFormat:@"PushSecret %@", secret]
        forHTTPHeaderField:@"Authorization"];
  }
  if (body != nil) {
    req.HTTPBody = body;
    [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
  }

  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  __block NSData *responseData = nil;
  __block NSInteger statusCode = 0;
  [[[NSURLSession sharedSession] dataTaskWithRequest:req
                                   completionHandler:^(NSData *data, NSURLResponse *response,
                                                       NSError *error) {
                                     if (error == nil) {
                                       responseData = data;
                                       statusCode = ((NSHTTPURLResponse *)response).statusCode;
                                     }
                                     dispatch_semaphore_signal(sem);
                                   }] resume];
  dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 12 * NSEC_PER_SEC));
  if (outStatus != nil) {
    *outStatus = (int)statusCode;
  }
  if (secret.length > 0 && CanariIsPushSecretRefusal(statusCode, responseData)) {
    CanariPushSecretRefused([NSString stringWithFormat:@"%@ %@", method, url.path]);
  }
  return responseData;
}

static void CanariMarkMembershipActive(CanariPushContext *ctx, NSString *secret, NSString *groupId) {
  NSURL *url =
      [NSURL URLWithString:[NSString stringWithFormat:@"%@/api/mls/push/membership-active", ctx.baseUrl]];
  NSDictionary *payload =
      @{@"userId" : ctx.userId, @"deviceId" : ctx.deviceId, @"groupId" : groupId};
  NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
  int status = 0;
  CanariHttpRequest(@"POST", url, secret, body, &status);
  NSLog(@"[CanariPush] markMembershipActive: HTTP %d group=%@", status, groupId);
}

/**
 * Tells the server this user ANSWERED the ring of `callId` at the CallKit tap (`POST
 * /api/mls/push/call-answered`, PushSecret: the app may be killed, and is behind the phone's lock and
 * the app's). The server then holds the call for this user while they unlock and the app opens, past
 * the ring window, for a bound (`CALL_ANSWER_JOIN_SEC`) - the late-answer fix of 2026-12-05 (calls.md,
 * "Answering without the app lock"). Android twin: postCallAnswered in CanariFirebaseMessagingService.kt.
 *
 * SENT ONCE, NEVER QUEUED: the page still joins on the pending accept as before, and a lost POST costs
 * only the hold past the window. Blocking (a POST): call it off the main queue.
 */
static void CanariPostCallAnswered(NSString *groupId, NSString *callId) {
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *secret = CanariRetrievePushSecret();
  if (ctx == nil || secret == nil) {
    NSLog(@"[CanariCallKit] WARN answer call=%@: push context or secret absent - the answer reaches "
          @"the server only when the app joins",
          callId);
    return;
  }
  NSURL *url = [NSURL
      URLWithString:[NSString stringWithFormat:@"%@/api/mls/push/call-answered", ctx.baseUrl]];
  NSDictionary *payload = @{
    @"userId" : ctx.userId,
    @"deviceId" : ctx.deviceId,
    @"groupId" : groupId,
    @"callId" : callId
  };
  NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
  int status = 0;
  CanariHttpRequest(@"POST", url, secret, body, &status);
  if (status == 200 || status == 201) {
    NSLog(@"[CanariCallKit] answer call=%@: HTTP %d - the server holds the answer", callId, status);
  } else {
    NSLog(@"[CanariCallKit] WARN answer call=%@: HTTP %d - the server holds no answer", callId,
          status);
  }
}

static void CanariFetchWelcomeBundle(NSString *queuedMessageId, CanariPushContext *ctx,
                                     NSString *secret, NSString **_Nullable outWelcome,
                                     NSString **_Nullable outRatchetTree) {
  *outWelcome = nil;
  *outRatchetTree = @"";
  NSString *encodedMsg =
      [queuedMessageId stringByAddingPercentEncodingWithAllowedCharacters:
                           [NSCharacterSet URLQueryAllowedCharacterSet]];
  NSString *encodedUser =
      [ctx.userId stringByAddingPercentEncodingWithAllowedCharacters:
                       [NSCharacterSet URLQueryAllowedCharacterSet]];
  NSString *encodedDev =
      [ctx.deviceId stringByAddingPercentEncodingWithAllowedCharacters:
                        [NSCharacterSet URLQueryAllowedCharacterSet]];
  NSString *urlStr = [NSString
      stringWithFormat:@"%@/api/mls/push/fetch-proto?messageId=%@&userId=%@&deviceId=%@",
                       ctx.baseUrl, encodedMsg, encodedUser, encodedDev];
  int status = 0;
  NSData *resp = CanariHttpRequest(@"GET", [NSURL URLWithString:urlStr], secret, nil, &status);
  if (status != 200 || resp == nil) {
    NSLog(@"[CanariPush] fetchWelcomeBundle: HTTP %d", status);
    return;
  }
  id json = [NSJSONSerialization JSONObjectWithData:resp options:0 error:nil];
  if (![json isKindOfClass:[NSDictionary class]]) {
    return;
  }
  NSDictionary *dict = (NSDictionary *)json;
  if ([dict[@"proto"] isKindOfClass:[NSString class]]) {
    *outWelcome = dict[@"proto"];
  }
  if ([dict[@"ratchetTree"] isKindOfClass:[NSString class]]) {
    *outRatchetTree = dict[@"ratchetTree"];
  }
}

static void CanariRunBackgroundCleanup(void) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return;
  }
  int ok = canari_native_cleanup_pending_db(dir.UTF8String);
  NSLog(@"[CanariPush] background cleanup pending db: %d", ok);
}

#if __has_include(<BackgroundTasks/BackgroundTasks.h>)

/// Submits the next background-processing request. iOS coalesces and defers these on its own
/// schedule (no guaranteed cadence), and never wakes a force-quit app. Re-submitted on every
/// background entry and after each task run so a window always stays queued.
API_AVAILABLE(ios(13.0))
static void CanariSubmitBackgroundCleanupRequest(void) {
  BGProcessingTaskRequest *request =
      [[BGProcessingTaskRequest alloc] initWithIdentifier:kCanariBgCleanupTaskId];
  request.requiresNetworkConnectivity = NO;
  request.requiresExternalPower = NO;
  NSError *error = nil;
  if (![[BGTaskScheduler sharedScheduler] submitTaskRequest:request error:&error]) {
    NSLog(@"[CanariPush] BGTask submit failed: %@", CanariErrorReason(error));
  } else {
    NSLog(@"[CanariPush] BGTask cleanup scheduled");
  }
}

/// Registers the BGProcessingTask launch handler. MUST run before the app finishes launching -
/// it is called from canari_ios_bootstrap (i.e. before ffi::start_app()/UIApplicationMain), so
/// it is well within the deadline; the UIApplicationDidFinishLaunchingNotification observer, by
/// contrast, fires AFTER didFinishLaunching returns and would be too late (BGTaskScheduler throws).
API_AVAILABLE(ios(13.0))
static void CanariRegisterBackgroundCleanupHandler(void) {
  [[BGTaskScheduler sharedScheduler]
      registerForTaskWithIdentifier:kCanariBgCleanupTaskId
                         usingQueue:nil
                      launchHandler:^(__kindof BGTask *task) {
                        // The OS only keeps one pending request per identifier - queue the next
                        // window immediately so cleanup keeps recurring.
                        CanariSubmitBackgroundCleanupRequest();
                        task.expirationHandler = ^{
                          NSLog(@"[CanariPush] BGTask expired before the cleanup finished");
                        };
                        dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
                          CanariRunBackgroundCleanup();
                          [task setTaskCompletedWithSuccess:YES];
                        });
                      }];
  NSLog(@"[CanariPush] BGTask handler registered (%@)", kCanariBgCleanupTaskId);
}

// Forward declarations for functions used in the outbox-retry handler but defined later.
static int CanariDrainOutboxBackground(CanariPushContext *ctx,
                                       NSMutableDictionary<NSString *, NSNumber *> *receivedAtOut,
                                       NSString *_Nullable ownReplyId,
    BOOL *_Nullable ownRefusedOut);
static void CanariMaybeNotifyPendingSync(int remaining);

/// WP-XP-8: submits a BGProcessingTaskRequest for outbox retry. Unlike the cleanup task,
/// this one needs network connectivity (the outbox drain POSTs ciphertexts to the backend).
/// iOS coalesces and defers requests on its own schedule; resubmitted on every failure so a
/// window always stays queued until the drain succeeds.
API_AVAILABLE(ios(13.0))
static void CanariSubmitOutboxRetryRequest(void) {
  BGProcessingTaskRequest *request =
      [[BGProcessingTaskRequest alloc] initWithIdentifier:kCanariBgOutboxRetryTaskId];
  request.requiresNetworkConnectivity = YES;
  request.requiresExternalPower = NO;
  NSError *error = nil;
  if (![[BGTaskScheduler sharedScheduler] submitTaskRequest:request error:&error]) {
    NSLog(@"[CanariPush] BGTask outboxRetry submit failed: %@", CanariErrorReason(error));
  } else {
    NSLog(@"[CanariPush] BGTask outboxRetry scheduled");
  }
}

/// WP-XP-8: BGProcessingTask launch handler for the outbox retry. Drains the outbox mirror
/// in the background; if messages remain the next retry window is queued immediately.
API_AVAILABLE(ios(13.0))
static void CanariRegisterOutboxRetryHandler(void) {
  [[BGTaskScheduler sharedScheduler]
      registerForTaskWithIdentifier:kCanariBgOutboxRetryTaskId
                         usingQueue:nil
                      launchHandler:^(__kindof BGTask *task) {
                        CanariSubmitOutboxRetryRequest();
                        task.expirationHandler = ^{
                          NSLog(@"[CanariPush] BGTask outboxRetry expired before the drain finished");
                        };
                        dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
                          CanariPushContext *ctx = CanariLoadPushContext();
                          if (ctx != nil) {
                            int remaining = CanariDrainOutboxBackground(ctx, nil, nil, NULL);
                            if (remaining > 0) {
                              CanariMaybeNotifyPendingSync(remaining);
                            }
                            NSLog(@"[CanariPush] BGTask outboxRetry: %d remaining", remaining);
                          }
                          [task setTaskCompletedWithSuccess:YES];
                        });
                      }];
  NSLog(@"[CanariPush] BGTask outboxRetry handler registered (%@)", kCanariBgOutboxRetryTaskId);
}

#endif

void CanariRegisterBackgroundTasks(void) {
#if __has_include(<BackgroundTasks/BackgroundTasks.h>)
  if (@available(iOS 13.0, *)) {
    CanariRegisterBackgroundCleanupHandler();
    CanariRegisterOutboxRetryHandler();
  }
#endif
}

void CanariScheduleBackgroundCleanupTask(void) {
#if __has_include(<BackgroundTasks/BackgroundTasks.h>)
  if (@available(iOS 13.0, *)) {
    CanariSubmitBackgroundCleanupRequest();
  }
#endif
}

/// WP-XP-8: schedules the outbox retry BGProcessingTask. Called from
/// [CanariMaybeNotifyPendingSync] when the opportunistic drain leaves messages unsent.
void CanariScheduleOutboxRetryTask(void) {
#if __has_include(<BackgroundTasks/BackgroundTasks.h>)
  if (@available(iOS 13.0, *)) {
    CanariSubmitOutboxRetryRequest();
  }
#endif
}

/**
 * The C function Rust calls holding the lock. NO OBJC EXCEPTION MAY UNWIND THROUGH THE RUST FRAME
 * that called it (undefined behaviour, and the mutex guard would never drop), so the work runs in
 * `@try` and an exception is logged here and goes no further.
 */
static void CanariOutboxMirrorLockTrampoline(void *ctx) {
  void (^work)(void) = (__bridge void (^)(void))ctx;
  @try {
    work();
  } @catch (NSException *exception) {
    // Its name only: a reason may quote the data the work held.
    NSLog(@"[CanariPush] ERROR an ObjC exception inside the outbox mirror lock was stopped before "
          @"the Rust frame: %@",
          exception.name); // log-safe: an NSException name, never its reason
  }
}

/**
 * Runs `work` holding the outbox mirror lock - the ONE lock the page's Rust commands take too
 * (`canari_with_outbox_mirror_lock`, `commands/outbox_mirror.rs`). Every read-modify-write of
 * `outbox_pending.ndjson` runs inside it: a whole drain, which folds the journal first. Without it
 * the page's write and a native one interleaved, and the later erased the earlier's line. NOT
 * REENTRANT. An APPEND never takes it ([CanariAppendOutboxJournal]): a drain holds it through its
 * POSTs, and a reply waiting behind them sat only in memory while iOS could suspend the app.
 */
static void CanariWithOutboxMirrorLock(void (^work)(void)) {
  canari_with_outbox_mirror_lock((__bridge void *)work, CanariOutboxMirrorLockTrampoline);
}

static NSArray<CanariOutboxEntry *> *CanariReadOutboxMirror(void) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return @[];
  }
  NSString *path = [dir stringByAppendingPathComponent:kOutboxPendingFileName];
  NSString *content = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
  if (content.length == 0) {
    return @[];
  }
  NSMutableArray<CanariOutboxEntry *> *entries = [NSMutableArray array];
  for (NSString *line in [content componentsSeparatedByString:@"\n"]) {
    if (line.length == 0) {
      continue;
    }
    id json = [NSJSONSerialization JSONObjectWithData:[line dataUsingEncoding:NSUTF8StringEncoding]
                                              options:0
                                                error:nil];
    if (![json isKindOfClass:[NSDictionary class]]) {
      continue;
    }
    NSDictionary *o = (NSDictionary *)json;
    NSString *entryId = [o[@"id"] isKindOfClass:[NSString class]] ? o[@"id"] : @"";
    NSString *groupId = [o[@"groupId"] isKindOfClass:[NSString class]] ? o[@"groupId"] : @"";
    NSString *proto = [o[@"proto"] isKindOfClass:[NSString class]] ? o[@"proto"] : @"";
    if (entryId.length == 0 || groupId.length == 0 || proto.length == 0) {
      continue;
    }
    CanariOutboxEntry *entry = [[CanariOutboxEntry alloc] init];
    entry.entryId = entryId;
    entry.groupId = groupId;
    entry.proto = proto;
    entry.sentAt = [o[@"sentAt"] respondsToSelector:@selector(longLongValue)]
                       ? [o[@"sentAt"] longLongValue]
                       : 0;
    entry.silent = [o[@"silent"] boolValue];
    // Defaults to YES: every entry the outbox mirrors carries conversation state, so a mirror file
    // written before this field existed must not be read as frames nobody may ever recover.
    entry.durable = o[@"durable"] == nil ? YES : [o[@"durable"] boolValue];
    entry.fields = o;
    [entries addObject:entry];
  }
  return entries;
}

/// One outbox line, as the mirror and the journal hold it - the ONE serialiser of an entry, from
/// the dictionary it was read from, so a field this code does not know survives. nil if unencodable.
static NSString *CanariOutboxEntryLine(CanariOutboxEntry *e) {
  NSMutableDictionary *obj = e.fields != nil ? [e.fields mutableCopy] : [NSMutableDictionary dictionary];
  [obj addEntriesFromDictionary:@{
    @"id" : e.entryId,
    @"groupId" : e.groupId,
    @"proto" : e.proto,
    @"sentAt" : @(e.sentAt),
    @"silent" : @(e.silent),
    @"durable" : @(e.durable),
  }];
  NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil];
  return data == nil ? nil : [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}

/**
 * Queues `entry` - the one way native code queues a frame. Into `outbox_journal.ndjson` under the
 * Rust journal lock ALONE (`canari_outbox_journal_append`), never the mirror lock a drain holds
 * through its POSTs: the line is on disk, synced, before this returns. The next holder of the
 * mirror lock folds it in. NO, logged, when nothing was queued.
 */
static BOOL CanariAppendOutboxJournal(CanariOutboxEntry *entry) {
  NSString *dir = CanariTauriDataDir();
  NSString *line = CanariOutboxEntryLine(entry);
  NSString *shortId = [entry.entryId substringToIndex:MIN((NSUInteger)8, entry.entryId.length)];
  if (dir == nil || line == nil) {
    NSLog(@"[CanariPush] ERROR outbox journal: id=%@ NOT queued - %@", shortId,
          dir == nil ? @"no data dir" : @"the line could not be encoded");
    return NO;
  }
  if (canari_outbox_journal_append(dir.UTF8String, line.UTF8String) != 1) {
    NSLog(@"[CanariPush] ERROR outbox journal: id=%@ NOT queued - the append failed", shortId);
    return NO;
  }
  return YES;
}

/// Rewrites the mirror with `remaining` (deletes it when empty) through Rust's ONE durable write
/// (`canari_outbox_write_mirror`: a temp file, synced, renamed over, the directory synced), so a
/// power loss never leaves a half mirror. A failure leaves the mirror as it was, logged: a delivered
/// entry still in it is sent again, and the receiver drops it by its messageId.
static void CanariRewriteOutboxMirror(NSArray<CanariOutboxEntry *> *remaining) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    NSLog(@"[CanariPush] ERROR rewriteOutboxMirror: no data dir - the mirror is left as it was");
    return;
  }
  NSMutableArray<NSString *> *lines = [NSMutableArray array];
  for (CanariOutboxEntry *e in remaining) {
    NSString *line = CanariOutboxEntryLine(e);
    if (line != nil) {
      [lines addObject:line];
    }
  }
  NSString *body =
      lines.count == 0 ? @"" : [[lines componentsJoinedByString:@"\n"] stringByAppendingString:@"\n"];
  if (canari_outbox_write_mirror(dir.UTF8String, body.UTF8String) != 1) {
    NSLog(@"[CanariPush] ERROR rewriteOutboxMirror: NOT written - the mirror is left as it was");
  }
}

static void CanariAppendOutboxSent(NSArray<NSString *> *ids) {
  if (ids.count == 0) {
    return;
  }
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return;
  }
  NSString *path = [dir stringByAppendingPathComponent:kOutboxSentFileName];
  NSString *existing = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
  if (existing == nil) {
    existing = @"";
  }
  NSString *append = [[ids componentsJoinedByString:@"\n"] stringByAppendingString:@"\n"];
  NSString *combined = [existing stringByAppendingString:append];
  [combined writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
}

/**
 * The server's receive time `outbox_sent.ndjson` records for `entryId` (0 when the drain that sent
 * it was answered none), or -1 when no drain recorded it as sent. Read UNDER THE MIRROR LOCK, the one
 * every drain holds while it appends there (`CanariAppendOutboxSent`), so a drain in flight has
 * either finished its record or not begun it.
 *
 * WHY: a quick reply is appended to the journal OUTSIDE that lock, so a drain triggered by a push or
 * the outbox retry can take the lock first and send the reply. The reply's own drain then finds it
 * gone, and deciding "delivered" on its own drain alone dropped the reply's row from this device's
 * history, kept its banner and sent no read mark (review of #4304). The durable record of every
 * drain is what says it left, whichever drain sent it.
 */
static long long CanariOutboxSentReceivedAt(NSString *entryId) {
  __block long long found = -1;
  NSString *dir = CanariTauriDataDir();
  if (dir == nil || entryId.length == 0) {
    return -1;
  }
  NSString *path = [dir stringByAppendingPathComponent:kOutboxSentFileName];
  CanariWithOutboxMirrorLock(^{
    NSString *content = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
    for (NSString *line in [content componentsSeparatedByString:@"\n"]) {
      NSArray<NSString *> *fields = [line componentsSeparatedByString:@"\t"];
      if (fields.count == 0 || ![fields[0] isEqualToString:entryId]) {
        continue;
      }
      found = fields.count > 1 ? MAX(0LL, [fields[1] longLongValue]) : 0;
    }
  });
  return found;
}

/**
 * Encrypts every pending message in ONE FFI call under g_mlsStateLock (the Rust side loads mls.bin
 * once, advances the ratchet per entry, and rewrites mls.bin once - before returning any ciphertext,
 * so a frame is never handed out while its ratchet advance is not durable).
 *
 * Returns entry id -> ciphertext (base64) for the entries that encrypted; an entry missing from the
 * dictionary failed on its own (typically the group is not joined on this device yet) and stays
 * queued. Returns nil if the whole batch failed: state absent, lock unavailable, or the save failed
 * - in which case NOTHING may be posted.
 *
 * Per-message it was one full CBOR decode and one full re-serialise of the entire MLS keystore
 * EACH, i.e. O(N x |mls.bin|) inside the OS background deadline (WP-ANR-1). Android twin:
 * encryptQueuedMessages in CanariFirebaseMessagingService.kt.
 */
static NSDictionary<NSString *, NSString *> *_Nullable CanariEncryptQueuedMessages(
    CanariPushContext *ctx, NSArray<CanariOutboxEntry *> *entries) {
  if (ctx.deviceKeyB64.length == 0 || entries.count == 0) {
    return nil;
  }
  if (![g_mlsStateLock tryLock]) {
    NSLog(@"[CanariPush] encryptQueuedMessages: MlsStateLock busy");
    return nil;
  }
  NSMutableDictionary<NSString *, NSString *> *out = nil;
  @try {
    NSString *dir = CanariTauriDataDir();
    NSData *stateBytes = CanariLoadMlsState();
    if (dir == nil || stateBytes == nil) {
      NSLog(@"[CanariPush] encryptQueuedMessages: MLS state absent");
      return nil;
    }
    NSMutableArray *payload = [NSMutableArray arrayWithCapacity:entries.count];
    for (CanariOutboxEntry *entry in entries) {
      [payload addObject:@{
        @"id" : entry.entryId ?: @"",
        @"groupId" : entry.groupId ?: @"",
        @"proto" : entry.proto ?: @"",
      }];
    }
    NSData *payloadData = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    NSString *payloadStr = [[NSString alloc] initWithData:payloadData encoding:NSUTF8StringEncoding];
    char *jsonPtr = canari_native_send_messages_background(
        dir.UTF8String, (const unsigned char *)stateBytes.bytes, stateBytes.length,
        ctx.deviceKeyB64.UTF8String, ctx.userId.UTF8String, ctx.deviceId.UTF8String,
        payloadStr.UTF8String, kCanariDrainMaxBatch);
    if (jsonPtr == nil) {
      return nil;
    }
    NSString *jsonStr = [NSString stringWithUTF8String:jsonPtr];
    canari_free_string(jsonPtr);
    NSData *jsonData = [jsonStr dataUsingEncoding:NSUTF8StringEncoding];
    id json = [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil];
    if (![json isKindOfClass:[NSDictionary class]] || ![json[@"ok"] boolValue]) {
      // The reason, not only the verdict: a refused write (the foreground guard, a moved
      // mls.bin) and an unreadable state end here alike, and only the Rust error tells them apart.
      id reason = [json isKindOfClass:[NSDictionary class]] ? json[@"error"] : nil;
      NSLog(@"[CanariPush] encryptQueuedMessages: ok=false (%@)",
            [reason isKindOfClass:[NSString class]] ? reason : @"no reason given");
      return nil;
    }
    id results = json[@"results"];
    if (![results isKindOfClass:[NSArray class]]) {
      return nil;
    }
    out = [NSMutableDictionary dictionaryWithCapacity:((NSArray *)results).count];
    for (id item in (NSArray *)results) {
      if (![item isKindOfClass:[NSDictionary class]]) {
        continue;
      }
      NSDictionary *r = item;
      NSString *entryId = [r[@"id"] isKindOfClass:[NSString class]] ? r[@"id"] : @"";
      if (entryId.length == 0) {
        continue;
      }
      if (![r[@"ok"] boolValue]) {
        NSLog(@"[CanariPush] encryptQueuedMessages: kept queued id=%@ (%@)", entryId, r[@"error"]);
        continue;
      }
      NSString *ct = [r[@"ciphertext"] isKindOfClass:[NSString class]] ? r[@"ciphertext"] : @"";
      if (ct.length > 0) {
        out[entryId] = ct;
      }
    }
  } @finally {
    [g_mlsStateLock unlock];
  }
  return out;
}

/**
 * WHAT `POST /api/mls/push/send` ANSWERED, AND WHETHER THE FRAME CAN EVER GO - classified where the
 * status is KNOWN, as a type, never from a log line or a message. The SAME table as Android's
 * `QueuedSendAnswer.classify` and `OutboxRetry.isFinalRefusal` (CanariFirebaseMessagingService.kt),
 * so the two phones cannot disagree about one answer:
 *
 * | answer                                                    | verdict                       |
 * | 200, 201                                                  | Accepted                      |
 * | no answer (status 0: DNS, connect, timeout, reset)        | NotYet (a transport fault)    |
 * | 408, 425, 429                                             | NotYet ("later")              |
 * | 5xx, any other non-4xx status                             | NotYet (a server fault)       |
 * | 401                                                       | CredentialRefused             |
 * | 403 typed push_secret_rejected                            | CredentialRefused             |
 * | 403 typed sender_not_active with status pending           | NotYet (a re-add is in flight)|
 * | any other 4xx (a plain 403 included)                      | Refused: this frame, for good |
 *
 * Refused is marked `unsendable` in the mirror (the page adopts it failed, with its Retry) and the
 * quick reply is told it was NOT SENT; CredentialRefused stops the drain and keeps every entry
 * sendable (this DEVICE's secret was refused, not the frame); NotYet retries.
 */
typedef NS_ENUM(int, CanariQueuedSendVerdict) {
  CanariQueuedSendAccepted = 0,
  CanariQueuedSendNotYet = 1,
  CanariQueuedSendRefused = 2,
  CanariQueuedSendCredentialRefused = 3,
};

/// The 4xx statuses that say "later", not "never" (RETRYABLE_4XX in OutboxRetry.kt).
static BOOL CanariIsFinalRefusalStatus(int status) {
  return status >= 400 && status <= 499 && status != 408 && status != 425 && status != 429;
}

/// The verdict of a status, with the typed error and status fields of a 403's JSON body (nil when
/// absent or unread). Pure: no I/O, so the table above is the whole decision.
static CanariQueuedSendVerdict CanariClassifyQueuedSendStatus(int status, NSString *_Nullable refusalError,
                                                              NSString *_Nullable refusalStatus) {
  if (status == 200 || status == 201) {
    return CanariQueuedSendAccepted;
  }
  if (!CanariIsFinalRefusalStatus(status)) {
    return CanariQueuedSendNotYet;
  }
  if (status == 401) {
    return CanariQueuedSendCredentialRefused;
  }
  if (status == 403) {
    if ([refusalError isEqualToString:@"push_secret_rejected"]) {
      return CanariQueuedSendCredentialRefused;
    }
    if ([refusalError isEqualToString:@"sender_not_active"] &&
        [refusalStatus isEqualToString:@"pending"]) {
      return CanariQueuedSendNotYet;
    }
  }
  return CanariQueuedSendRefused;
}

/**
 * POSTs one queued frame. Returns -1 when it was NOT delivered, otherwise the server's receive time
 * (`receivedAt`, ms) the answer carried - 0 when it carried none, which is logged. The drain writes
 * it beside the id in `outbox_sent.ndjson` (`id<TAB>receivedAt`, the Android shape), so the app
 * dates its own copy by the server's clock as it does a foreground send (outboxMirror.ts).
 * `verdictOut`, when given, receives the CanariQueuedSendVerdict of the answer.
 */
static long long CanariSendQueuedMessagePush(CanariPushContext *ctx, NSString *secret,
                                             NSString *groupId, NSString *ciphertextB64,
                                             NSString *messageId, BOOL silent, BOOL durable,
                                             CanariQueuedSendVerdict *verdictOut) {
  NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/api/mls/push/send", ctx.baseUrl]];
  NSDictionary *payload = @{
    @"userId" : ctx.userId,
    @"deviceId" : ctx.deviceId,
    @"groupId" : groupId,
    @"proto" : ciphertextB64,
    @"messageId" : messageId,
    @"silent" : @(silent),
    @"durable" : @(durable),
  };
  NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
  int status = 0;
  NSData *answer = CanariHttpRequest(@"POST", url, secret, body, &status);
  id parsed = answer != nil ? [NSJSONSerialization JSONObjectWithData:answer options:0 error:nil]
                            : nil;
  NSDictionary *fields = [parsed isKindOfClass:[NSDictionary class]] ? (NSDictionary *)parsed : nil;
  // Only a 403's TYPED fields are read (error, status), never its prose.
  NSString *refusalError = status == 403 && [fields[@"error"] isKindOfClass:[NSString class]]
                               ? fields[@"error"]
                               : nil;
  NSString *refusalStatus = status == 403 && [fields[@"status"] isKindOfClass:[NSString class]]
                                ? fields[@"status"]
                                : nil;
  CanariQueuedSendVerdict verdict =
      CanariClassifyQueuedSendStatus(status, refusalError, refusalStatus);
  if (verdictOut != NULL) {
    *verdictOut = verdict;
  }
  NSLog(@"[CanariPush] sendQueuedMessagePush: HTTP %d group=%@ msg=%@ verdict=%d", status, groupId,
        messageId, (int)verdict);
  if (verdict != CanariQueuedSendAccepted) {
    return -1;
  }
  long long receivedAt = 0;
  id value = fields[@"receivedAt"];
  if ([value isKindOfClass:[NSNumber class]]) {
    receivedAt = [(NSNumber *)value longLongValue];
  }
  if (receivedAt <= 0) {
    NSLog(@"[CanariPush] sendQueuedMessagePush: sent, the answer carried no receive time msg=%@",
          messageId);
    receivedAt = 0;
  }
  return receivedAt;
}

/// Whether the mirror line was marked by a drain as never going (unsendable, Android's parked).
static BOOL CanariEntryIsUnsendable(CanariOutboxEntry *entry) {
  return [entry.fields[@"unsendable"] boolValue];
}

static void CanariShowQuickReplyNotSent(void);

static void CanariShowPendingSyncNotification(void);

static int CanariDrainOutboxBackgroundLocked(
    CanariPushContext *ctx, NSMutableDictionary<NSString *, NSNumber *> *receivedAtOut,
    NSString *_Nullable ownReplyId,
    BOOL *_Nullable ownRefusedOut);

/**
 * Drains the outbox mirror HOLDING ITS LOCK for the whole read, encrypt, POST and rewrite - as
 * Kotlin's drain holds `OUTBOX_LOCK`: a line appended, or written by the page, while the drain
 * POSTs would otherwise be erased by its final rewrite, and two drains overlapping would both send
 * the same entry. Its encrypt takes `g_mlsStateLock` under it with `tryLock`, which never waits.
 */
static int CanariDrainOutboxBackground(CanariPushContext *ctx,
                                       NSMutableDictionary<NSString *, NSNumber *> *receivedAtOut,
                                       NSString *_Nullable ownReplyId,
    BOOL *_Nullable ownRefusedOut) {
  __block int remaining = 0;
  CanariWithOutboxMirrorLock(^{
    remaining = CanariDrainOutboxBackgroundLocked(ctx, receivedAtOut, ownReplyId, ownRefusedOut);
  });
  return remaining;
}

static int CanariDrainOutboxBackgroundLocked(
    CanariPushContext *ctx, NSMutableDictionary<NSString *, NSNumber *> *receivedAtOut,
    NSString *_Nullable ownReplyId,
    BOOL *_Nullable ownRefusedOut) {
  // What was appended meanwhile, into the mirror first (`canari_outbox_fold`): read after this, the
  // journal holds only what is appended DURING this drain, which the next holder folds.
  // A FOLD THAT FAILS STOPS THE DRAIN: nothing is sent or dropped on it, or a line dropped here could
  // come back as native from a source the fold could not delete (`fold_into_mirror`).
  NSString *foldDir = CanariTauriDataDir();
  if (foldDir == nil || canari_outbox_fold(foldDir.UTF8String) != 1) {
    NSLog(@"[CanariPush] ERROR drainOutbox: the outbox journal was not folded - nothing sent, the "
          @"next holder of the mirror lock folds again");
    // What is really queued, the journal included: 0 when nothing is (no phantom pending), 1 when it
    // cannot even be read - unknown is not empty.
    int queued = foldDir == nil ? -1 : canari_outbox_queued_count(foldDir.UTF8String);
    return queued < 0 ? 1 : queued;
  }
  NSArray<CanariOutboxEntry *> *mirror = CanariReadOutboxMirror();
  // AN ENTRY A DRAIN MARKED unsendable IS PARKED, never sent again (Android's parked): the server
  // refused the frame for good, the page adopts it failed with its Retry. It is kept in every
  // rewrite and is not owed a retry, so it does not count in what a drain leaves.
  NSMutableArray<CanariOutboxEntry *> *parked = [NSMutableArray array];
  NSMutableArray<CanariOutboxEntry *> *entries = [NSMutableArray array];
  for (CanariOutboxEntry *candidate in mirror) {
    if (CanariEntryIsUnsendable(candidate)) {
      [parked addObject:candidate];
    } else {
      [entries addObject:candidate];
    }
  }
  if (entries.count == 0) {
    if (parked.count > 0) {
      NSLog(@"[CanariPush] drainOutboxBackground: %lu message(s) marked unsendable, none to send - "
            @"left for the app",
            (unsigned long)parked.count);
    }
    return 0;
  }
  // THE FACT THE WRITE WOULD BE REFUSED ON, ASKED FIRST (never learn by failing): while the
  // foreground guard holds, the page sends its own queue and the background `mls.bin` write is
  // refused, so an encrypt here only burned a load and logged `ok=false (foreground active ...)` as
  // if something had failed (review of #4304). Expected, and said as such.
  if (canari_ios_foreground_guard_holds()) {
    NSLog(@"[CanariPush] drainOutboxBackground: the foreground guard holds - the page sends its own "
          @"queue, %lu entr(ies) left to it",
          (unsigned long)entries.count);
    return (int)entries.count;
  }
  NSString *secret = CanariRetrievePushSecret();
  if (secret == nil) {
    NSLog(@"[CanariPush] drainOutboxBackground: pushSecret absent (%lu remaining)",
          (unsigned long)entries.count);
    return (int)entries.count;
  }
  // The native side attempts at most kCanariDrainMaxBatch entries, and only those can burn a
  // generation. It sees the whole queue so that a held group takes none of those slots.
  NSLog(@"[CanariPush] drainOutboxBackground: %lu message(s) queued, at most %lu attempted",
        (unsigned long)entries.count, (unsigned long)kCanariDrainMaxBatch);
  NSDictionary<NSString *, NSString *> *ciphertexts = CanariEncryptQueuedMessages(ctx, entries);
  if (ciphertexts == nil) {
    NSLog(@"[CanariPush] drainOutboxBackground: batch encrypt failed (%lu remaining)",
          (unsigned long)entries.count);
    return (int)entries.count;
  }
  NSTimeInterval deadline =
      [NSDate timeIntervalSinceReferenceDate] + (kCanariDrainPostBudgetMs / 1000.0);
  NSMutableArray<NSString *> *sentIds = [NSMutableArray array];
  NSMutableArray<CanariOutboxEntry *> *remaining = [NSMutableArray array];
  BOOL credentialRefused = NO;
  NSUInteger refusedOthers = 0;
  NSUInteger checkpointed = 0;
  NSUInteger index = 0;
  for (CanariOutboxEntry *entry in entries) {
    index++;
    if ([NSDate timeIntervalSinceReferenceDate] >= deadline) {
      // Out of budget: everything not yet attempted goes back untouched. The next drain continues
      // from here - partial progress is kept, never discarded.
      [remaining addObject:entry];
      continue;
    }
    if (credentialRefused) {
      // This DEVICE's secret was refused: every other entry would meet the same answer. Kept
      // sendable and untouched, for the app to register again.
      [remaining addObject:entry];
      continue;
    }
    NSString *ciphertext = ciphertexts[entry.entryId];
    if (ciphertext == nil) {
      [remaining addObject:entry];
      continue;
    }
    CanariQueuedSendVerdict verdict = CanariQueuedSendNotYet;
    long long receivedAt =
        CanariSendQueuedMessagePush(ctx, secret, entry.groupId, ciphertext, entry.entryId,
                                    entry.silent, entry.durable, &verdict);
    if (receivedAt >= 0) {
      // EVERY entry this drain delivered, with the server's receive time (0 when it answered none):
      // a caller that queued one decides on ITS id, never on the whole queue (the quick reply).
      receivedAtOut[entry.entryId] = @(receivedAt);
    }
    if (receivedAt >= 0) {
      // One `outbox_sent.ndjson` line: the id, and the server's receive time when it answered one.
      [sentIds addObject:receivedAt > 0
                             ? [NSString stringWithFormat:@"%@\t%lld", entry.entryId, receivedAt]
                             : entry.entryId];
    } else if (verdict == CanariQueuedSendRefused) {
      // REFUSED FOR GOOD: marked, with its cause typed here where the answer was read, so no later
      // drain sends it again and the page adopts it failed (unsendableCause is a NativeRefusal).
      NSMutableDictionary *marked = entry.fields != nil ? [entry.fields mutableCopy]
                                                         : [NSMutableDictionary dictionary];
      marked[@"unsendable"] = @YES;
      marked[@"unsendableCause"] = @"refused";
      entry.fields = marked;
      [parked addObject:entry];
      if ([entry.entryId isEqualToString:ownReplyId]) {
        if (ownRefusedOut != NULL) {
          *ownRefusedOut = YES;
        }
      } else {
        refusedOthers++;
      }
      NSLog(@"[CanariPush] WARN drainOutboxBackground: id=%@ refused for good by the server - marked "
            @"unsendable, never sent again from here",
            [entry.entryId substringToIndex:MIN((NSUInteger)8, entry.entryId.length)]);
    } else if (verdict == CanariQueuedSendCredentialRefused) {
      credentialRefused = YES;
      [remaining addObject:entry];
      NSLog(@"[CanariPush] ERROR drainOutboxBackground: the push secret was refused - %lu other "
            @"message(s) not attempted, all kept sendable until the app registers again",
            (unsigned long)(entries.count - index));
    } else {
      NSLog(@"[CanariPush] drainOutboxBackground: id=%@ not accepted (not yet) - stays queued",
            [entry.entryId substringToIndex:MIN((NSUInteger)8, entry.entryId.length)]);
      [remaining addObject:entry];
    }
    // Checkpoint: a hard kill (the OS reclaiming the background task) would otherwise leave every
    // delivered message still in the mirror, and the next drain would send them all again. This
    // bounds that duplicate window to kCanariDrainCheckpointEvery.
    if (sentIds.count - checkpointed >= kCanariDrainCheckpointEvery) {
      CanariAppendOutboxSent(
          [sentIds subarrayWithRange:NSMakeRange(checkpointed, sentIds.count - checkpointed)]);
      checkpointed = sentIds.count;
      NSMutableArray<CanariOutboxEntry *> *notYetAttempted = [parked mutableCopy];
      [notYetAttempted addObjectsFromArray:remaining];
      [notYetAttempted
          addObjectsFromArray:[entries subarrayWithRange:NSMakeRange(index, entries.count - index)]];
      CanariRewriteOutboxMirror(notYetAttempted);
    }
  }
  if (sentIds.count > checkpointed) {
    CanariAppendOutboxSent(
        [sentIds subarrayWithRange:NSMakeRange(checkpointed, sentIds.count - checkpointed)]);
  }
  NSMutableArray<CanariOutboxEntry *> *stillQueued = [remaining mutableCopy];
  CanariRewriteOutboxMirror([parked arrayByAddingObjectsFromArray:stillQueued]);
  if (refusedOthers > 0) {
    // ANY ENTRY REFUSED FOR GOOD IS TOLD, in any drain (Android's OutboxRetry.tells -> the nudge):
    // the pending-sync notice, in the background only - the page shows the failed row in front. The
    // quick reply's OWN entry is excluded (ownReplyId): it says its own outcome, the not-sent notice.
    NSLog(@"[CanariPush] WARN drainOutboxBackground: %lu entr(ies) refused for good - the member is "
          @"told (pending-sync notice, background only)",
          (unsigned long)refusedOthers); // log-safe: a count of entries
    if (!canari_ios_is_in_foreground()) {
      CanariShowPendingSyncNotification();
    }
  }
  NSLog(@"[CanariPush] drainOutboxBackground: %lu sent, %lu remaining",
        (unsigned long)sentIds.count, (unsigned long)stillQueued.count);
  return (int)stillQueued.count;
}

/**
 * Records "this conversation is read up to `at`" in `read_watermarks.ndjson`, the cross-process
 * file the app merges at boot (`consumeNativeReadWatermarks`). Android twin: appendReadWatermark in
 * CanariFirebaseMessagingService.kt.
 *
 * THE FRAME IS NOT ENOUGH. The `read_watermark` control event queued alongside this reaches PEERS
 * and our own other devices; nothing carries it to THIS device's database, whose conversation row
 * draws the badge. Without it the user acknowledged a conversation from the shade, opened the app
 * and found it unread - which looks exactly like the action having done nothing.
 *
 * ONE LINE PER CONVERSATION, keeping the larger `at`: the merge on the far side is `max` anyway, so
 * collapsing here bounds the file by the number of conversations rather than by a cap that could
 * drop the very entry it was written for.
 */
static void CanariAppendReadWatermark(NSString *groupId, long long at) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil || groupId.length == 0 || at <= 0) {
    NSLog(@"[CanariPush] appendReadWatermark: group=%@ at=%lld -> nothing to record", groupId, at);
    return;
  }
  NSString *path = [dir stringByAppendingPathComponent:kReadWatermarkFileName];
  [g_cacheLock lock];
  @try {
    NSMutableDictionary<NSString *, NSNumber *> *byGroup = [NSMutableDictionary dictionary];
    NSString *content = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
    for (NSString *line in [content componentsSeparatedByString:@"\n"]) {
      if (line.length == 0) {
        continue;
      }
      id json = [NSJSONSerialization JSONObjectWithData:[line dataUsingEncoding:NSUTF8StringEncoding]
                                                options:0
                                                  error:nil];
      if (![json isKindOfClass:[NSDictionary class]]) {
        continue;
      }
      NSDictionary *o = (NSDictionary *)json;
      NSString *g = [o[@"groupId"] isKindOfClass:[NSString class]] ? o[@"groupId"] : @"";
      long long a = [o[@"at"] respondsToSelector:@selector(longLongValue)] ? [o[@"at"] longLongValue] : 0;
      if (g.length > 0 && a > 0 && a > byGroup[g].longLongValue) {
        byGroup[g] = @(a);
      }
    }
    if (at > byGroup[groupId].longLongValue) {
      byGroup[groupId] = @(at);
    }
    NSMutableArray<NSString *> *lines = [NSMutableArray array];
    for (NSString *g in byGroup) {
      NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"groupId" : g, @"at" : byGroup[g]}
                                                    options:0
                                                      error:nil];
      if (data != nil) {
        [lines addObject:[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]];
      }
    }
    NSString *body = [[lines componentsJoinedByString:@"\n"] stringByAppendingString:@"\n"];
    [body writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
    NSLog(@"[CanariPush] appendReadWatermark: group=%@ at=%lld recorded for the next boot", groupId, at);
  } @finally {
    [g_cacheLock unlock];
  }
}

/**
 * Announces "I have read this conversation up to `at`", from the notification shade. Android twin:
 * sendReadWatermark in CanariNotificationActionReceiver.kt, which carries the full reasoning.
 *
 * ONE ANSWER FOR BOTH ACTIONS: marking read and replying are the same acknowledgement (product
 * decision, 2026-08-31). `at` comes from the notification's own `userInfo`, never from a cache -
 * the id-based `read_receipt` this replaces read `fcm_message_cache.ndjson`, which the app CLEARS
 * at every boot, so "mark as read" sent NOTHING once the app had been opened since the notification
 * arrived. And never from the clock: watermarks merge by `max`, so a fast clock would mark future
 * messages read permanently and unfixably.
 */
static void CanariSendReadWatermark(NSString *groupId, long long at) {
  if (groupId.length == 0) {
    return;
  }
  if (at <= 0) {
    NSLog(@"[CanariPush] sendReadWatermark: no sentAt in userInfo group=%@ - nothing announced", groupId);
    return;
  }
  CanariAppendReadWatermark(groupId, at);

  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx == nil) {
    NSLog(@"[CanariPush] sendReadWatermark: push_context.json missing -> frame not queued");
    return;
  }
  char *protoPtr = canari_native_build_read_watermark_proto(at);
  if (protoPtr == nil) {
    NSLog(@"[CanariPush] sendReadWatermark: canari_native_build_read_watermark_proto failed");
    return;
  }
  NSString *protoB64 = [NSString stringWithUTF8String:protoPtr];
  canari_free_string(protoPtr);
  if (protoB64.length == 0) {
    return;
  }

  CanariOutboxEntry *entry = [[CanariOutboxEntry alloc] init];
  entry.entryId = [[NSUUID UUID] UUIDString];
  entry.groupId = groupId;
  entry.proto = protoB64;
  entry.sentAt = (long long)([[NSDate date] timeIntervalSince1970] * 1000);
  // Silent, but durable: a read watermark sent from the notification shade is the same mutation as
  // one sent from the app, and must reach a device that was offline.
  entry.silent = YES;
  entry.durable = YES;
  if (!CanariAppendOutboxJournal(entry)) {
    NSLog(@"[CanariPush] ERROR sendReadWatermark: frame NOT queued - the mark stays local group=%@", groupId);
    return;
  }
  CanariDrainOutboxBackground(ctx, nil, nil, NULL);
  NSLog(@"[CanariPush] sendReadWatermark: queued+drained at=%lld group=%@", at, groupId);
}

/// `CallEndReason.CALL_END_REASON_DECLINED` in libs/proto/canari.proto: the callee refused the ring.
static const unsigned int kCanariCallEndReasonDeclined = 2;

/**
 * Tells the caller this phone DECLINED its call, from the CallKit Decline - the hangup the in-app
 * Decline sends (`CallMsg { hangup, end_reason = DECLINED }`), so the caller's ring ends at once and
 * its record reads "declined". Before, the CallKit Decline sent nothing and the caller rang out its
 * whole minute (1.5.2-alpha.1). Android twin: handleCallDecline in CanariNotificationActionReceiver.kt.
 *
 * SENT ONCE, NEVER QUEUED: it is a transport frame (silent, not durable, as the in-app send), and a
 * hangup replayed from the outbox mirror after its call ended would mean nothing. A failure is
 * logged and the caller rings out its window. Blocking (an FFI encrypt and a POST): call it off the
 * main queue.
 */
static void CanariSendCallDecline(NSString *groupId, NSString *callId) {
  if (groupId.length == 0 || callId.length == 0) {
    NSLog(@"[CanariCallKit] ERROR decline with no group or call - the caller is not told");
    return;
  }
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *secret = CanariRetrievePushSecret();
  if (ctx == nil || secret == nil) {
    NSLog(@"[CanariCallKit] ERROR decline call=%@: push context or secret absent - the caller is "
          @"not told",
          callId);
    return;
  }
  NSString *messageId = [[NSUUID UUID] UUIDString];
  long long sentAt = (long long)([[NSDate date] timeIntervalSince1970] * 1000);
  char *protoPtr = canari_native_build_call_hangup_proto(
      messageId.UTF8String, sentAt, callId.UTF8String, ctx.deviceId.UTF8String,
      kCanariCallEndReasonDeclined);
  if (protoPtr == nil) {
    NSLog(@"[CanariCallKit] ERROR decline call=%@: the hangup could not be built", callId);
    return;
  }
  NSString *protoB64 = [NSString stringWithUTF8String:protoPtr];
  canari_free_string(protoPtr);
  if (protoB64.length == 0) {
    NSLog(@"[CanariCallKit] ERROR decline call=%@: the hangup could not be built", callId);
    return;
  }
  CanariOutboxEntry *entry = [[CanariOutboxEntry alloc] init];
  entry.entryId = messageId;
  entry.groupId = groupId;
  entry.proto = protoB64;
  entry.sentAt = sentAt;
  entry.silent = YES;
  entry.durable = NO;
  NSString *ciphertext = CanariEncryptQueuedMessages(ctx, @[ entry ])[messageId];
  if (ciphertext == nil) {
    NSLog(@"[CanariCallKit] decline call=%@: encrypt failed - the caller rings out its window",
          callId);
    return;
  }
  BOOL sent = CanariSendQueuedMessagePush(ctx, secret, groupId, ciphertext, messageId, YES, NO, NULL) >= 0;
  NSLog(@"[CanariCallKit] decline call=%@ sent=%d", callId, sent);
}

static void CanariMaybeNotifyPendingSync(int remaining);

/**
 * Notification quick action (WP-XP-1): builds a plaintext text `AppMessage` proto for the typed
 * reply (via the Rust FFI, no TS runtime involved), appends it to the outbox journal (folded into
 * `outbox_pending.ndjson` by the next holder of the mirror lock), and drains it at once.
 *
 * DELIVERED IS SAID OF THIS REPLY'S ID, never of the queue: sent by this drain (`receivedAts`) or by
 * another one that took the mirror lock first (`outbox_sent.ndjson`, `CanariOutboxSentReceivedAt`).
 * Only then are its row written (`CanariWriteSentMessageToCache`), its notification cleared and the
 * read mark sent. Undelivered, the reply stays a NATIVE line of the mirror: the page's write keeps it
 * and adopts it into its queue when it returns to the front, where it shows with its state; the
 * member is told it waits and the outbox retry is scheduled (`CanariMaybeNotifyPendingSync`), and the
 * notification stays up. Android twin: handleReply in CanariNotificationActionReceiver.kt.
 *
 * `ctx` is the push context of the account the notification was addressed to - the caller checked
 * it (`CanariHandleQuickReplyAction`). NO when the reply could not even be queued, which the caller
 * tells the user.
 */
static BOOL CanariSendQuickReplyNatively(CanariPushContext *ctx, NSString *groupId, NSString *text,
                                         long long notifiedAt) {
  NSString *messageId = [[NSUUID UUID] UUIDString];
  long long sentAt = (long long)([[NSDate date] timeIntervalSince1970] * 1000);
  char *protoPtr = canari_native_build_text_message_proto(messageId.UTF8String, sentAt, text.UTF8String);
  if (protoPtr == nil) {
    NSLog(@"[CanariPush] handleQuickReplyAction: nativeBuildTextMessageProto failed");
    return NO;
  }
  NSString *protoB64 = [NSString stringWithUTF8String:protoPtr];
  canari_free_string(protoPtr);
  if (protoB64.length == 0) {
    return NO;
  }

  CanariOutboxEntry *entry = [[CanariOutboxEntry alloc] init];
  entry.entryId = messageId;
  entry.groupId = groupId;
  entry.proto = protoB64;
  entry.sentAt = sentAt;
  entry.silent = NO;
  entry.durable = YES;
  // ON DISK BEFORE ANY WAIT: the journal append never waits behind a drain's POSTs.
  if (!CanariAppendOutboxJournal(entry)) {
    return NO;
  }
  NSLog(@"[CanariPush] handleQuickReplyAction: queued id=%@ group=%@",
        [messageId substringToIndex:MIN((NSUInteger)8, messageId.length)], groupId);

  NSMutableDictionary<NSString *, NSNumber *> *receivedAts = [NSMutableDictionary dictionary];
  BOOL ownRefused = NO;
  int remaining = CanariDrainOutboxBackground(ctx, receivedAts, messageId, &ownRefused);
  // DELIVERED IS SAID OF THIS REPLY, NEVER OF THE QUEUE. With the guard released the mirror also
  // holds the page's handed-off lines, so "nothing remaining" said nothing about this reply: a reply
  // delivered beside an entry left queued wrote no row, kept its banner and invited a second send
  // (review of #4304, M1). Android decides on the reply's own id too (`handleReply`).
  // AND SAID OF IT WHICHEVER DRAIN SENT IT: the journal append above is outside the mirror lock, so
  // another drain (a push's, the outbox retry) may have taken the lock first and sent this reply -
  // its durable record in `outbox_sent.ndjson` says so (`CanariOutboxSentReceivedAt`).
  long long receivedAt = receivedAts[messageId] != nil ? receivedAts[messageId].longLongValue
                                                       : CanariOutboxSentReceivedAt(messageId);
  BOOL delivered = receivedAt >= 0;
  if (delivered) {
    if (receivedAts[messageId] == nil) {
      NSLog(@"[CanariPush] handleQuickReplyAction: reply id=%@ was sent by another drain - its row, "
            @"banner and read mark are this one's to write",
            [messageId substringToIndex:MIN((NSUInteger)8, messageId.length)]);
    }
    // Delivered: record it locally BEFORE clearing the notification, so the one visible trace of
    // the reply is never dropped before the durable one exists - with the server's receive time,
    // so the row is placed where the server put it (0 when the server answered none).
    CanariWriteSentMessageToCache(groupId, ctx.userId, messageId, text, sentAt, receivedAt);
    CanariCancelConversationNotification(groupId, nil);
    // ANSWERING A CONVERSATION IS READING IT (product decision, 2026-08-31). Only on the delivered
    // branch: a reply still sitting in the outbox has not been seen by anyone, and announcing a
    // read state for it would state something no peer can yet corroborate.
    CanariSendReadWatermark(groupId, notifiedAt);
    if (remaining > 0) {
      // This reply left; other entries did not (the page's handed-off lines, an earlier native
      // one). Their retry is scheduled, with no notice about THIS reply.
      NSLog(@"[CanariPush] handleQuickReplyAction: reply delivered, %d other entr(ies) still queued",
            remaining);
      CanariScheduleOutboxRetryTask();
    }
  } else {
    // Not delivered: NO cache entry, or the app would show as sent a message that never left.
    // The entry stays a NATIVE line of the mirror - the page's write keeps it (`merge_outbox_mirror`)
    // and adopts it when it returns to the front. The member is told it waits, and the outbox retry
    // is scheduled (`CanariMaybeNotifyPendingSync`), as for a reply the page left pending. The
    // notification stays up.
    NSLog(@"[CanariPush] handleQuickReplyAction: reply id=%@ NOT delivered by this drain "
          @"(remaining=%d) - notification left as-is, the entry stays in the outbox mirror",
          [messageId substringToIndex:MIN((NSUInteger)8, messageId.length)], remaining);
    // The drain that parked it reports it (`ownRefusedOut`): the mirror has ONE reader, the drain.
    if (ownRefused) {
      // REFUSED FOR GOOD (a final 4xx: removed from the group, a rejected frame): waiting would be
      // a lie - no drain will send it, and the retry would never end. The entry is marked
      // unsendable, so the page adopts it FAILED with its Retry when the app opens (the one owner
      // of the failed row); the user is told NOW, once, by the "not sent" notice - and gets no
      // pending-sync notice. Android twin: UnsendableCause.REFUSED, with its nudge.
      NSLog(@"[CanariPush] WARN handleQuickReplyAction: reply id=%@ REFUSED for good - the not-sent "
            @"notice replaces the pending-sync one, no retry scheduled",
            [messageId substringToIndex:MIN((NSUInteger)8, messageId.length)]);
      CanariShowQuickReplyNotSent();
      return YES;
    }
    // remaining counts this reply while it is queued (a send by another drain is the branch
    // above, read from the durable record).
    CanariMaybeNotifyPendingSync(remaining);
  }
  return YES;
}

static void CanariShowPendingSyncNotification(void);
static void CanariShowQuickReplyNotSent(void);

/// The quick replies handed to the page: one line each, SEALED under the install's cache key
/// (`canari_native_seal_quick_reply_line`), whose plaintext is
/// `{"replyId","accountId","groupId","text","notifiedAt","repliedAt"}` - never what the user typed
/// in the clear, and `accountId` the account the NOTIFICATION was addressed to (review of #2843, A2
/// and M3). Taken by `read_and_clear_pending_quick_replies`; a deleted account's lines are removed by
/// `delete_user_quick_replies`, and only those.
static NSString *const kPendingQuickRepliesFileName = @"pending_quick_replies.ndjson";

// --- A quick reply handed to the page holds the process until the page SETTLES it ----------------
//
// A reply reaches the page only while the foreground guard holds - the page running in front, or
// its leave still in flight (`canari_ios_foreground_guard_holds`, 2026-11-30). The notification
// response used to be completed at once, the process re-suspended, and the reply sat unsent and
// unannounced until the next opening (review of #2843, A1). So the response and a background task
// are HELD until the page says how its outbox SETTLED the reply - sent, failed, or still pending -
// never merely that it queued it (H1): `acknowledge_quick_reply` -> `CanariPageSettledQuickReply`.
// The background task's expiration handler is iOS's own end of that time, not a clock of ours: it
// is read as "still pending" and accuses the page that did not answer. With the guard released the
// page is no longer the sender (it parked its sends at the hand-over), so it gets no reply then,
// except one the native side has no push context to send.

/// What became of a quick reply. The codes are `QuickReplyOutcome` in `commands/push.rs`.
typedef NS_ENUM(int32_t, CanariQuickReplyOutcome) {
  CanariQuickReplySent = 0,
  CanariQuickReplyFailed = 1,
  CanariQuickReplyPending = 2,
  CanariQuickReplyReturned = 3,
  CanariQuickReplyLost = 4,
};

static NSString *CanariQuickReplyOutcomeName(int32_t outcome) {
  switch (outcome) {
    case CanariQuickReplySent: return @"sent";
    case CanariQuickReplyFailed: return @"FAILED (a failed row in the page)";
    case CanariQuickReplyPending: return @"still pending";
    case CanariQuickReplyReturned: return @"not queued (put back)";
    case CanariQuickReplyLost: return @"LOST";
    default: return [NSString stringWithFormat:@"unknown outcome %d", outcome];
  }
}

@interface CanariQuickReplyHold : NSObject
@property(nonatomic, assign) UIBackgroundTaskIdentifier task;
@property(nonatomic, copy) void (^completion)(void);
@end
@implementation CanariQuickReplyHold
@end

/// The holds by `replyId`. A hold is released exactly once: whoever removes it from here first.
static NSMutableDictionary<NSString *, CanariQuickReplyHold *> *g_quickReplyHolds = nil;

/// Takes the task id out of `hold` and ends it - ON THE MAIN THREAD ONLY. Every end goes through
/// here, so the id is taken exactly once and always on the thread the expiration handler runs on:
/// the handler, calling this synchronously, either takes the id itself and ends it before it
/// returns, or finds it already ended by an earlier block on the same thread. No end of this task is
/// ever left queued behind a handler that returned (round-4 review of #2843, L1).
///
/// THE NOTIFICATION RESPONSE IS COMPLETED HERE TOO, FIRST, and taken the same way: the completion
/// is read and cleared on main only, so it runs exactly once and always BEFORE the task ends. A
/// settlement off main used to call it there and queue only the end - an expiry running before that
/// queued block ended the task with the response still uncompleted, and iOS could suspend the app
/// with it outstanding (review of #3583).
static void CanariEndQuickReplyTaskOnMain(CanariQuickReplyHold *hold) {
  void (^completion)(void) = hold.completion;
  hold.completion = nil;
  if (completion != nil) {
    completion();
  }
  UIBackgroundTaskIdentifier task = hold.task;
  hold.task = UIBackgroundTaskInvalid;
  if (task != UIBackgroundTaskInvalid) {
    [[UIApplication sharedApplication] endBackgroundTask:task];
  }
}

/// Ends the background task of `hold` once: at once on the main thread, else by a block on the main
/// queue that takes the id THERE - never an id taken off main and ended later, which the expiration
/// handler would have seen as already gone and returned without ending.
static void CanariEndQuickReplyTask(CanariQuickReplyHold *hold) {
  if ([NSThread isMainThread]) {
    CanariEndQuickReplyTaskOnMain(hold);
  } else {
    dispatch_async(dispatch_get_main_queue(), ^{
      CanariEndQuickReplyTaskOnMain(hold);
    });
  }
}

/// Tells the user what the settled `outcome` leaves them to know, ONCE, on one surface:
/// - sent: nothing.
/// - lost: the "not sent" notice, ALWAYS - in front too, since nothing else says it (the page toasts
///   only a line it could not name, `quickReplyDrain`).
/// - failed, pending, put back: in front the page shows it (the failed row, the pending bubble, the
///   "waiting" toast); in the background, the "not sent" notice for a failure and the pending-sync
///   notice otherwise, with the outbox retry task scheduled for a pending one - what the native path
///   does with a reply it could not deliver.
static void CanariTellQuickReplyOutcome(int32_t outcome) {
  switch (outcome) {
    case CanariQuickReplySent:
      return;
    case CanariQuickReplyLost:
      CanariShowQuickReplyNotSent();
      return;
    case CanariQuickReplyFailed:
      if (!canari_ios_is_in_foreground()) {
        CanariShowQuickReplyNotSent();
      }
      return;
    case CanariQuickReplyPending:
      CanariMaybeNotifyPendingSync(1);
      return;
    case CanariQuickReplyReturned:
      if (!canari_ios_is_in_foreground()) {
        CanariShowPendingSyncNotification();
      }
      return;
    default:
      NSLog(@"[CanariPush] ERROR quick reply outcome %d is unknown - the user is told it is not sent",
            outcome);
      CanariShowQuickReplyNotSent();
      return;
  }
}

/// Releases the hold of `replyId` with its settled `outcome`: tells the user what is not sent,
/// completes the notification response and ends the background task. A LOST reply is told even when
/// no hold is here (an earlier process handed it over), since nobody else would tell it.
static void CanariReleaseQuickReplyHold(NSString *replyId, int32_t outcome, NSString *why) {
  CanariQuickReplyHold *hold = nil;
  @synchronized(g_quickReplyHolds) {
    hold = g_quickReplyHolds[replyId];
    [g_quickReplyHolds removeObjectForKey:replyId];
  }
  NSString *what = CanariQuickReplyOutcomeName(outcome);
  if (hold == nil) {
    // Expected after a relaunch: the page took a reply an earlier process handed over.
    NSLog(@"[CanariPush] quick reply %@ %@: %@ - no hold for it in this process", replyId, why, what);
    if (outcome == CanariQuickReplyLost) {
      CanariTellQuickReplyOutcome(outcome);
    }
    return;
  }
  NSLog(@"[CanariPush] quick reply %@ %@: %@ - the notification response is completed", replyId, why,
        what);
  CanariTellQuickReplyOutcome(outcome);
  // Completes the response, then ends the task - both on main, in that order.
  CanariEndQuickReplyTask(hold);
}

/// The listener `acknowledge_quick_reply` calls (registered in `CanariPushSetup`), with the outcome
/// the page's outbox settled the reply to.
static void CanariPageSettledQuickReply(const char *replyId, int32_t outcome) {
  if (replyId == NULL) {
    NSLog(@"[CanariPush] ERROR a quick reply settlement named no reply");
    return;
  }
  CanariReleaseQuickReplyHold([NSString stringWithUTF8String:replyId], outcome, @"settled by the page");
}

// ════════════════════════════════════════════════════════════════════════════
// THE PAGE'S LEAVE FLUSH - a background task held while the page delivers what it owes (2026-11-02)
// ════════════════════════════════════════════════════════════════════════════
//
// A read made inside the 2 s window before leaving the app is handed to the outbox when the app
// leaves the screen, and nothing held the process for its send: iOS suspended the app first and the
// read reached the other devices at the next open. The PAGE asks for the hold before that work and
// ends it after (`commands::background_flush`, `$lib/utils/backgroundFlush.ts`) - an event, never a
// timer. iOS's expiration handler is iOS's own deadline: the read then stays owed (durable, mirrored)
// and leaves with the next drain, and this says so as an ERROR.
//
// NEXT STEP, GATED ON THE iPHONE READING (docs/wiki/device-verification.md, "LF"): if WebKit
// suspends the WebContent process although the app holds this task, the page cannot finish its work
// inside it, and the hold must instead drain the mirrored CONTROL entries natively
// (`CanariDrainOutboxBackground`, read marks only - a duplicate mark is harmless, the merge is `max`).

/// hold id -> UIBackgroundTaskIdentifier; touched on the MAIN thread only (the expiration handler
/// runs there, and so does every begin and end below).
static NSMutableDictionary<NSNumber *, NSNumber *> *g_leaveFlushHolds = nil;
static uint64_t g_leaveFlushLastId = 0;

/// Ends hold `holdId` (main thread). A second end - the page after an expiry, or the reverse - finds
/// nothing and says so at debug level: both orders are legitimate.
static void CanariEndLeaveFlushOnMain(uint64_t holdId, NSString *outcome) {
  NSNumber *task = g_leaveFlushHolds[@(holdId)];
  if (task == nil) {
    NSLog(@"[CanariPush] leave flush %llu: already ended (%@)", holdId, outcome);
    return;
  }
  [g_leaveFlushHolds removeObjectForKey:@(holdId)];
  [[UIApplication sharedApplication] endBackgroundTask:task.unsignedIntegerValue];
  NSLog(@"[CanariPush] leave flush %llu ended: %@", holdId, outcome);
}

/// Begins a hold for the page's leave flush and answers its id, 0 when iOS refused one.
static uint64_t CanariBeginLeaveFlush(const char *reason) {
  NSString *why = reason != NULL ? [NSString stringWithUTF8String:reason] : @"(no reason)";
  __block uint64_t holdId = 0;
  void (^begin)(void) = ^{
    if (g_leaveFlushHolds == nil) g_leaveFlushHolds = [NSMutableDictionary dictionary];
    uint64_t candidate = ++g_leaveFlushLastId;
    UIBackgroundTaskIdentifier task = [[UIApplication sharedApplication]
        beginBackgroundTaskWithName:@"canari-leave-flush"
                  expirationHandler:^{
                    NSLog(@"[CanariPush] ERROR leave flush %llu (%@): iOS ended the background time "
                          @"before the page delivered what it owed - the read stays owed and leaves "
                          @"with the next drain",
                          candidate, why);
                    CanariEndLeaveFlushOnMain(candidate, @"expired");
                  }];
    if (task == UIBackgroundTaskInvalid) {
      NSLog(@"[CanariPush] leave flush (%@): iOS refused a background task - the page works unheld", why);
      return;
    }
    // Main thread: the expiration handler above cannot run before this assignment.
    g_leaveFlushHolds[@(candidate)] = @(task);
    holdId = candidate;
    NSLog(@"[CanariPush] leave flush %llu begun (%@)", holdId, why);
  };
  if ([NSThread isMainThread]) {
    begin();
  } else {
    dispatch_sync(dispatch_get_main_queue(), begin);
  }
  return holdId;
}

/// The page's work for hold `holdId` ended with `outcome`.
static void CanariEndLeaveFlush(uint64_t holdId, const char *outcome) {
  NSString *said = outcome != NULL ? [NSString stringWithUTF8String:outcome] : @"(no outcome)";
  if ([NSThread isMainThread]) {
    CanariEndLeaveFlushOnMain(holdId, said);
  } else {
    dispatch_async(dispatch_get_main_queue(), ^{
      CanariEndLeaveFlushOnMain(holdId, said);
    });
  }
}

/// Starts holding `completion` and the process for `replyId`, BEFORE the line is written: a take
/// racing the write (a drain the page runs for its own reasons) then finds the hold already there.
///
/// ON THE MAIN THREAD, in one block: the background task is begun, its id stored in the hold, and
/// the hold published, before the main thread can run anything else - so the expiration handler
/// (which iOS runs on the main thread) always finds its own task id, and ends it before it returns
/// (review of #2843, L1).
static void CanariHoldQuickReply(NSString *replyId, void (^completion)(void)) {
  CanariQuickReplyHold *hold = [[CanariQuickReplyHold alloc] init];
  hold.completion = completion;
  hold.task = UIBackgroundTaskInvalid;
  void (^begin)(void) = ^{
    UIBackgroundTaskIdentifier task = [[UIApplication sharedApplication]
        beginBackgroundTaskWithName:@"canari-quick-reply"
                  expirationHandler:^{
                    NSLog(@"[CanariPush] ERROR quick reply %@: iOS ended the background time before "
                          @"the page settled it - read as still pending",
                          replyId);
                    CanariReleaseQuickReplyHold(replyId, CanariQuickReplyPending, @"expired");
                    // On main, synchronously: if a settlement off main released the hold first, its
                    // end is still queued, and the id is taken and ended HERE, before returning.
                    CanariEndQuickReplyTaskOnMain(hold);
                  }];
    // Main thread: the handler above cannot run before this assignment.
    hold.task = task;
    @synchronized(g_quickReplyHolds) {
      g_quickReplyHolds[replyId] = hold;
    }
  };
  if ([NSThread isMainThread]) {
    begin();
  } else {
    dispatch_sync(dispatch_get_main_queue(), begin);
  }
}

/// The sealed line of one reply addressed to `accountId`, or nil (said) - no cache key.
static NSString *CanariSealQuickReplyFields(NSDictionary *fields);

static NSString *CanariSealQuickReply(NSString *replyId, NSString *accountId, NSString *groupId,
                                      NSString *text, long long notifiedAt) {
  long long repliedAt = (long long)([[NSDate date] timeIntervalSince1970] * 1000.0);
  return CanariSealQuickReplyFields(@{
    @"replyId" : replyId,
    @"accountId" : accountId,
    @"groupId" : groupId,
    @"text" : text,
    @"notifiedAt" : @(notifiedAt),
    @"repliedAt" : @(repliedAt)
  });
}

/// The sealed line of a READ MARK addressed to `accountId`: the same file and the same seal as a
/// reply, told apart by `"kind":"read"` (a line with no `kind` is a reply, so the file stays readable
/// by the build before). `at` is the watermark: the notification's own `sentAt`, never a clock.
static NSString *CanariSealReadMark(NSString *markId, NSString *accountId, NSString *groupId,
                                    long long at) {
  return CanariSealQuickReplyFields(@{
    @"replyId" : markId,
    @"kind" : @"read",
    @"accountId" : accountId,
    @"groupId" : groupId,
    @"at" : @(at),
    @"notifiedAt" : @(at)
  });
}

/// Serialises and seals one line of `pending_quick_replies.ndjson`, or nil (said).
static NSString *CanariSealQuickReplyFields(NSDictionary *fields) {
  NSError *err = nil;
  NSData *json = [NSJSONSerialization dataWithJSONObject:fields options:0 error:&err];
  if (json == nil) {
    NSLog(@"[CanariPush] ERROR the quick reply could not be serialised (%@)", CanariErrorReason(err));
    return nil;
  }
  NSString *plain = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
  char *sealedPtr = canari_native_seal_quick_reply_line(CanariRetrieveNativeCacheKey().UTF8String,
                                                        plain.UTF8String);
  if (sealedPtr == NULL) {
    NSLog(@"[CanariPush] ERROR no cache key - the quick reply is NOT written in the clear");
    return nil;
  }
  NSString *sealed = [NSString stringWithUTF8String:sealedPtr];
  canari_free_string(sealedPtr);
  return sealed;
}

/// Appends one sealed line. O_APPEND: one write of one line, which the page's own put-back cannot
/// interleave with.
static BOOL CanariAppendQuickReplyLine(NSString *sealed) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    NSLog(@"[CanariPush] ERROR: no data directory - the quick reply cannot be handed to the page");
    return NO;
  }
  NSMutableData *line = [[sealed dataUsingEncoding:NSUTF8StringEncoding] mutableCopy];
  [line appendBytes:"\n" length:1];
  NSString *path = [dir stringByAppendingPathComponent:kPendingQuickRepliesFileName];
  int fd = open(path.fileSystemRepresentation, O_WRONLY | O_CREAT | O_APPEND, 0600);
  if (fd < 0) {
    NSLog(@"[CanariPush] ERROR the quick reply file could not be opened (errno %d)", errno);
    return NO;
  }
  ssize_t written = write(fd, line.bytes, line.length);
  close(fd);
  if (written != (ssize_t)line.length) {
    NSLog(@"[CanariPush] ERROR the quick reply was not written whole (errno %d)", errno);
    return NO;
  }
  return YES;
}

/**
 * Hands a quick reply to the PAGE, which sends it through its own composer path
 * (`$lib/mobile/quickReplyDrain`), and holds `completion` until the page settles it. Called in two
 * cases only (`CanariHandleQuickReplyAction`): the foreground guard holds (the page is running, or
 * its leave is in flight), or the guard is released and there is NO push context at all while the
 * page holds a manager - the native drain cannot send then, and the page sends at its return.
 * APPENDED, never rewritten: two replies before a take are two lines, and a line the page could not
 * send is appended back by the page. Then the page is told (`canari:quick-reply`), on the main queue.
 * The line names `recipientId`, the notification's own account - so no `push_context.json` is needed
 * here (review of #2843, L2); a take by another account drops it, said as lost.
 *
 * WHY THE PAGE AND NOT THE NATIVE SIDE: while the guard holds, the native `mls.bin` write is
 * refused (the page holds state newer than the file). No second path when this fails: the native
 * encrypt would be refused for the same guard, so a failure is LOST and the user is told it is not
 * sent - in front too.
 */
static void CanariHandQuickReplyToPage(NSString *recipientId, NSString *groupId, NSString *text,
                                       long long notifiedAt, void (^completion)(void)) {
  NSString *replyId = [[NSUUID UUID] UUIDString];
  NSString *sealed = CanariSealQuickReply(replyId, recipientId, groupId, text, notifiedAt);
  CanariHoldQuickReply(replyId, completion);
  if (sealed == nil || !CanariAppendQuickReplyLine(sealed)) {
    NSLog(@"[CanariPush] ERROR the quick reply is LOST - it could not be handed to the page");
    CanariReleaseQuickReplyHold(replyId, CanariQuickReplyLost, @"not handed to the page");
    return;
  }
  NSLog(@"[CanariPush] handleQuickReplyAction: the page holds the MLS state - reply %@ handed to it "
        @"(group=%@), the response held until it is settled",
        replyId, groupId);
  CanariTellPage(@"canari:quick-reply", @"quick reply", @"at its next mount");
}

/**
 * Hands a "mark as read" to the PAGE, which sends the watermark through its own outbox
 * (`$lib/mobile/quickReplyDrain`): while the foreground guard holds, the native encrypt is refused
 * and the entry it queued in `outbox_pending.ndjson` was erased by the page's next mirror - the peers
 * never learned the read (the twin of the reply's hand-off, `CanariHandQuickReplyToPage`).
 *
 * NO HOLD AND NO ACKNOWLEDGEMENT: a read mark is the "max" of a monotone instant, so a lost one is
 * only a later one and the user is shown no notice; the line is durable (sealed, appended) and the
 * page takes it when it runs. A line that could not be written is SAID (ERROR) and the local mark
 * stays (`CanariAppendReadWatermark`, written by the caller). Returns NO when nothing was handed over.
 */
static BOOL CanariHandMarkReadToPage(NSString *recipientId, NSString *groupId, long long at) {
  NSString *markId = [[NSUUID UUID] UUIDString];
  NSString *sealed = CanariSealReadMark(markId, recipientId, groupId, at);
  if (sealed == nil || !CanariAppendQuickReplyLine(sealed)) {
    NSLog(@"[CanariPush] ERROR the read mark of group=%@ could not be handed to the page - it stays "
          @"local only, the peers will not hear of it",
          groupId);
    return NO;
  }
  NSLog(@"[CanariPush] handleMarkReadAction: the page holds the MLS state - read mark %@ handed to "
        @"it (group=%@ at=%lld)",
        markId, groupId, at);
  CanariTellPage(@"canari:quick-reply", @"read mark", @"at its next mount");
  return YES;
}

/// A notification reply: handed to the page when it holds the MLS state, sent natively otherwise.
/// `completion` (the notification response's) is called exactly once, by whichever path owns it.
///
/// `recipientId` is the account the notification was addressed to (`kCanariRecipientKey`). A reply
/// is sent as that account or not at all: none named (a notification posted before the stamp, or
/// with no context), or another account's push context on the native path (the user switched since),
/// and the reply is refused and the user TOLD it is not sent (review of #2843, M3 and L2).
static void CanariHandleQuickReplyAction(NSString *recipientId, NSString *groupId, NSString *text,
                                         long long notifiedAt, void (^completion)(void)) {
  if (groupId.length == 0 || text.length == 0) {
    NSLog(@"[CanariPush] handleQuickReplyAction: groupId/text missing");
    completion();
    return;
  }
  if (recipientId.length == 0) {
    NSLog(@"[CanariPush] ERROR the replied notification names no recipient - the reply is NOT sent, "
          @"and the user is told");
    CanariShowQuickReplyNotSent();
    completion();
    return;
  }
  // DECIDED ON THE FACT THE REFUSAL READS, before any encrypt, as on Android (`QuickReplyRoute`):
  // while the foreground guard holds, a native encrypt would only be refused (never learn by failing
  // what a fact could tell) and the page is running - it sends the reply. Released, the page has
  // handed the state over at its leave (checkpoint, then `pause_mls_foreground`) and parks its own
  // sends until the return: the native drain is the sender. Routed on "a manager is loaded" until
  // 2026-11-30, a reply typed over an app in the background was handed to a suspended page and
  // waited for the next opening (iPhone 12, `1.6.12-alpha.2`).
  BOOL guardHolds = canari_ios_foreground_guard_holds();
  NSLog(@"[CanariPush] handleQuickReplyAction: route %@ (foreground guard %@)",
        guardHolds ? @"PAGE" : @"NATIVE", guardHolds ? @"held" : @"released");
  if (guardHolds) {
    CanariHandQuickReplyToPage(recipientId, groupId, text, notifiedAt, completion);
    return;
  }
  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx == nil && canari_ios_page_holds_mls()) {
    // NO push context at all - a session whose device key never reached it (L2) - so the native
    // drain cannot send; the page holds a manager and needs none: it sends the reply once it runs
    // again (its take drops a line of another account than its own, said as lost), and the hold's
    // end says the reply is still pending meanwhile. Only when the context is ABSENT: a context of
    // ANOTHER account means another account is signed in, and the reply is refused below, said
    // (review of #4304, S1). Decided on two facts before anything is attempted.
    NSLog(@"[CanariPush] handleQuickReplyAction: no push context here - handed to the page, which "
          @"sends it once it runs again");
    CanariHandQuickReplyToPage(recipientId, groupId, text, notifiedAt, completion);
    return;
  }
  if (ctx == nil || ![ctx.userId isEqualToString:recipientId]) {
    NSLog(@"[CanariPush] ERROR the reply's account has no push context here (%@) - NOT sent, and the "
          @"user is told",
          ctx == nil ? [@"push_context.json " stringByAppendingString:CanariPushContextRefusal()]
                     : @"another account's context");
    CanariShowQuickReplyNotSent();
    completion();
    return;
  }
  if (!CanariSendQuickReplyNatively(ctx, groupId, text, notifiedAt)) {
    CanariShowQuickReplyNotSent();
  }
  completion();
}

/**
 * Notification quick action (WP-XP-1): clears this device's local notification immediately (the
 * visible half of "mark as read"), then announces the watermark the notification carries.
 *
 * The notification is cleared FIRST and unconditionally: it is the half the user asked for and can
 * see, and it must not depend on the push context being loadable.
 *
 * `done` (the notification response's completion) is called once, on the main queue, only after
 * BOTH halves: the watermark's drain AND the removal, whose delivered-list read is asynchronous. A
 * response completed before it let iOS suspend the relaunched app with the removal still queued -
 * the read went out and the banner stayed (review of #3583).
 */
static void CanariHandleMarkReadAction(NSString *recipientId, NSString *groupId, long long sentAt,
                                       void (^done)(void)) {
  if (groupId.length == 0) {
    NSLog(@"[CanariPush] ERROR mark read: the notification names no conversation - nothing done");
    done();
    return;
  }
  dispatch_group_t removal = dispatch_group_create();
  dispatch_group_enter(removal);
  CanariCancelConversationNotification(groupId, ^{
    dispatch_group_leave(removal);
  });
  // ROUTED ON THE FACT THE REFUSAL READS, like the reply (`CanariHandleQuickReplyAction`): while the
  // foreground guard holds a native encrypt would only be refused, and the page - running - sends the
  // mark; released, the native drain is the sender. With no push context at all while the page holds
  // a manager, the page is the only one that can send. A notification that names no recipient cannot
  // be handed over (the take is per account) and takes the native path, said.
  BOOL guardHolds = canari_ios_foreground_guard_holds();
  BOOL noContextPageHolds = CanariLoadPushContext() == nil && canari_ios_page_holds_mls();
  NSLog(@"[CanariPush] handleMarkReadAction: route %@ (foreground guard %@)",
        (guardHolds || noContextPageHolds) ? @"PAGE" : @"NATIVE", guardHolds ? @"held" : @"released");
  if ((guardHolds || noContextPageHolds) && sentAt > 0 && recipientId.length > 0) {
    // The local mark first, as the native path writes it: the banner's own read state.
    CanariAppendReadWatermark(groupId, sentAt);
    if (CanariHandMarkReadToPage(recipientId, groupId, sentAt)) {
      dispatch_group_notify(removal, dispatch_get_main_queue(), done);
      return;
    }
  } else if (guardHolds || noContextPageHolds) {
    NSLog(@"[CanariPush] ERROR mark read: the page holds the state but the notification names no "
          @"recipient or no sentAt - the native path is tried, and is refused while the guard holds");
  }
  CanariSendReadWatermark(groupId, sentAt);
  dispatch_group_notify(removal, dispatch_get_main_queue(), done);
}

/// The `sentAt` a notification carries, or 0. APNs delivers `userInfo` values as `NSNumber` when
/// the app posted the notification itself and as `NSString` when they came off the wire, so both
/// answer here rather than at the two call sites.
static long long CanariNotifiedSentAt(NSDictionary *userInfo) {
  id raw = userInfo[@"sentAt"];
  return [raw respondsToSelector:@selector(longLongValue)] ? [raw longLongValue] : 0;
}

// The social kinds with a house sound, spelled as `POST_SOUND_CONTENT_KEYS` and
// `SOCIAL_SOUND_CONTENT_KEYS` in `push-payload.ts` and `SocialSoundKinds` in Kotlin;
// `iosNotificationSounds.test.ts` holds the three lists together.
static NSSet<NSString *> *CanariPostSoundContentKeys(void) {
  static NSSet<NSString *> *keys;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    keys = [NSSet setWithObjects:@"social_association_post", @"social_followed_post",
                                 @"social_association_repost", @"social_member_repost", nil];
  });
  return keys;
}

static NSSet<NSString *> *CanariSocialSoundContentKeys(void) {
  static NSSet<NSString *> *keys;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    keys = [NSSet setWithObjects:@"social_reaction", @"social_friend_reaction",
                                 @"social_follow_request", @"social_follow_accepted",
                                 @"social_campus_trend", @"social_campus_trend_photo",
                                 @"social_campus_trend_video", nil];
  });
  return keys;
}

static void CanariShowPendingSyncNotification(void) {
  NSString *body = CanariLocalized(@"notif.outbox.pending");
  CanariShowLocalNotification(@"Canari", body, @"fr.emse.canari://chat", @"canari_messages",
                              kPendingSyncNotifId, nil, nil, NO, nil, 0, kCanariSoundSync);
  NSLog(@"[CanariPush] showPendingSyncNotification");
}

/// Tells the user a quick reply was NOT sent and will not be by itself - on its own thread
/// (`kCanariThreadQuickReply`), which is presented in front too, and opening the chats, where they
/// can write it again.
static void CanariShowQuickReplyNotSent(void) {
  NSString *body = CanariLocalized(@"notif.quickreply.notsent");
  CanariShowLocalNotification(@"Canari", body, @"fr.emse.canari://chat", kCanariThreadQuickReply,
                              kQuickReplyNotSentNotifId, nil, nil, NO, nil, 0, kCanariSoundReply);
  NSLog(@"[CanariPush] showQuickReplyNotSent");
}

static void CanariMaybeNotifyPendingSync(int remaining) {
  if (remaining <= 0) {
    return;
  }
  if (!canari_ios_is_in_foreground()) {
    CanariShowPendingSyncNotification();
  }
  // WP-XP-8: schedule automatic background retry via BGTaskScheduler
  CanariScheduleOutboxRetryTask();
}

static NSString *CanariAvatarCachePath(NSString *userId) {
  NSCharacterSet *allowed =
      [NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"];
  NSMutableString *safe = [NSMutableString string];
  for (NSUInteger i = 0; i < userId.length && safe.length < 40; i++) {
    unichar c = [userId characterAtIndex:i];
    NSString *s = [NSString stringWithCharacters:&c length:1];
    if ([allowed characterIsMember:c]) {
      [safe appendString:s];
    } else {
      [safe appendString:@"_"];
    }
  }
  NSString *dir = CanariTauriDataDir();
  return [dir stringByAppendingPathComponent:[NSString stringWithFormat:@"avatar_%@.jpg", safe]];
}

static NSString *_Nullable CanariFetchAvatar(CanariPushContext *ctx, NSString *userId) {
  if (userId.length == 0) {
    return nil;
  }
  NSString *cachePath = CanariAvatarCachePath(userId);
  NSDictionary *attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:cachePath error:nil];
  if (attrs != nil) {
    NSDate *modified = attrs[NSFileModificationDate];
    if (modified != nil &&
        [[NSDate date] timeIntervalSinceDate:modified] < kAvatarCacheMaxAgeSec) {
      NSLog(@"[CanariPush] fetchAvatar: cache hit %@", userId);
      return cachePath;
    }
  }
  NSString *secret = CanariRetrievePushSecret();
  if (secret == nil) {
    return nil;
  }
  NSString *encodedUser =
      [userId stringByAddingPercentEncodingWithAllowedCharacters:
                    [NSCharacterSet URLQueryAllowedCharacterSet]];
  NSString *encodedReq =
      [ctx.userId stringByAddingPercentEncodingWithAllowedCharacters:
                       [NSCharacterSet URLQueryAllowedCharacterSet]];
  NSString *encodedDev =
      [ctx.deviceId stringByAddingPercentEncodingWithAllowedCharacters:
                        [NSCharacterSet URLQueryAllowedCharacterSet]];
  NSString *urlStr = [NSString
      stringWithFormat:@"%@/api/mls/push/avatar/%@?requesterId=%@&deviceId=%@", ctx.baseUrl,
                       encodedUser, encodedReq, encodedDev];
  int status = 0;
  NSData *resp = CanariHttpRequest(@"GET", [NSURL URLWithString:urlStr], secret, nil, &status);
  if (status != 200 || resp == nil) {
    NSLog(@"[CanariPush] fetchAvatar: HTTP %d", status);
    return nil;
  }
  [resp writeToFile:cachePath atomically:YES];
  NSLog(@"[CanariPush] fetchAvatar: cached %@", userId);
  return cachePath;
}

/**
 * The disc drawn instead of a face when no avatar could be fetched, written to a temp PNG.
 *
 * Android has done this since the beginning (`generateInitialsBitmap`) and both iOS paths showed
 * NOTHING - so a notification whose avatar request failed, or whose sender simply has no photo,
 * arrived on an iPhone with a blank icon and on Android with a letter. This is the one piece of the
 * reaction rework that was judged not worth writing blind at the time; it is additive and guarded,
 * so a failure here costs exactly the icon and never the notification.
 *
 * `kCanariInitialsSize` is 192 where Android's bitmap is 96: an Android large icon is a small
 * square, an iOS attachment is rendered at banner size. The colour and the 0.4 letter ratio are
 * Android's, so the two platforms look like one product. The NSE has its own copy of this in Swift
 * (`initialsImageUrl`) - the appex is a separate bundle and shares no code with the app.
 *
 * The letter is a COMPOSED CHARACTER, not a UTF-16 unit: a name beginning with an emoji or with a
 * letter carrying a combining accent would otherwise be cut in half and drawn as a replacement box.
 * Android takes the first code unit and has that flaw; it is not worth reproducing.
 *
 * Written to `NSTemporaryDirectory` on purpose - the OS CONSUMES the file an attachment names, so
 * this must never be handed a path anything else needs afterwards.
 */
static NSString *_Nullable CanariInitialsImagePath(NSString *_Nullable name) {
  NSString *letter = @"?";
  if (name.length > 0) {
    NSRange first = [name rangeOfComposedCharacterSequenceAtIndex:0];
    letter = [[name substringWithRange:first] uppercaseString];
  }
  UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
  format.scale = 1;
  format.opaque = NO;
  CGFloat size = kCanariInitialsSize;
  UIGraphicsImageRenderer *renderer =
      [[UIGraphicsImageRenderer alloc] initWithSize:CGSizeMake(size, size) format:format];
  UIImage *image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *_Nonnull ctx) {
    (void)ctx;
    [[UIColor colorWithRed:0x63 / 255.0 green:0x66 / 255.0 blue:0xf1 / 255.0 alpha:1.0] setFill];
    [[UIBezierPath bezierPathWithOvalInRect:CGRectMake(0, 0, size, size)] fill];
    NSDictionary *attrs = @{
      NSFontAttributeName : [UIFont systemFontOfSize:size * kCanariInitialsLetterRatio
                                              weight:UIFontWeightSemibold],
      NSForegroundColorAttributeName : [UIColor whiteColor],
    };
    CGSize textSize = [letter sizeWithAttributes:attrs];
    [letter drawAtPoint:CGPointMake((size - textSize.width) / 2.0, (size - textSize.height) / 2.0)
         withAttributes:attrs];
  }];
  NSData *png = UIImagePNGRepresentation(image);
  if (png == nil) {
    NSLog(@"[CanariPush] initialsImage: PNG encoding failed - notification goes out without an icon");
    return nil;
  }
  NSString *path = [NSTemporaryDirectory()
      stringByAppendingPathComponent:[NSString stringWithFormat:@"initials-%@.png",
                                                                [[NSUUID UUID] UUIDString]]];
  NSError *writeErr = nil;
  if (![png writeToFile:path options:NSDataWritingAtomic error:&writeErr]) {
    NSLog(@"[CanariPush] initialsImage: write failed: %@", CanariErrorReason(writeErr));
    return nil;
  }
  return path;
}

static void CanariProcessReceivedWelcomeBackground(NSString *groupId, NSString *_Nullable queuedMessageId,
                                                   NSString *_Nullable inlineProto) {
  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx == nil) {
    NSLog(@"[CanariPush] processReceivedWelcomeBackground: push_context %@", CanariPushContextRefusal());
    return;
  }
  if (ctx.deviceKeyB64.length == 0) {
    NSLog(@"[CanariPush] processReceivedWelcomeBackground: deviceKeyB64 empty");
    return;
  }

  NSString *welcomeB64 = inlineProto;
  NSString *ratchetTreeB64 = @"";
  if (queuedMessageId.length > 0) {
    NSString *secret = CanariRetrievePushSecret();
    if (secret != nil) {
      NSString *fetchedWelcome = nil;
      NSString *fetchedTree = nil;
      CanariFetchWelcomeBundle(queuedMessageId, ctx, secret, &fetchedWelcome, &fetchedTree);
      if (welcomeB64.length == 0) {
        welcomeB64 = fetchedWelcome;
      }
      if (fetchedTree.length > 0) {
        ratchetTreeB64 = fetchedTree;
      }
    }
  }
  if (welcomeB64.length == 0) {
    NSLog(@"[CanariPush] processReceivedWelcomeBackground: welcome absent");
    return;
  }

  if (![g_mlsStateLock tryLock]) {
    NSLog(@"[CanariPush] processReceivedWelcomeBackground: MlsStateLock busy");
    return;
  }
  BOOL joined = NO;
  @try {
    NSString *dir = CanariTauriDataDir();
    NSData *stateBytes = CanariLoadMlsState();
    if (dir == nil || stateBytes == nil) {
      NSLog(@"[CanariPush] processReceivedWelcomeBackground: mls.bin absent");
      return;
    }
    joined = canari_native_process_welcome_background(
                 dir.UTF8String, (const unsigned char *)stateBytes.bytes, stateBytes.length,
                 ctx.deviceKeyB64.UTF8String, ctx.userId.UTF8String, ctx.deviceId.UTF8String,
                 welcomeB64.UTF8String, ratchetTreeB64.UTF8String) == 1;
  } @finally {
    [g_mlsStateLock unlock];
  }

  if (joined) {
    NSLog(@"[CanariPush] processReceivedWelcomeBackground: groupe rejoint %@", groupId);
    NSString *secret = CanariRetrievePushSecret();
    if (secret != nil) {
      CanariMarkMembershipActive(ctx, secret, groupId);
    }
    CanariRunBackgroundCleanup();
  } else {
    NSLog(@"[CanariPush] processReceivedWelcomeBackground: join failed %@", groupId);
  }

  int remaining = CanariDrainOutboxBackground(ctx, nil, nil, NULL);
  CanariMaybeNotifyPendingSync(remaining);
}

// Maps a media MIME type to a file extension so iOS infers the attachment type.
static NSString *CanariMimeExtension(NSString *_Nullable mime) {
  if ([mime isEqualToString:@"image/png"]) return @"png";
  if ([mime isEqualToString:@"image/gif"]) return @"gif";
  if ([mime isEqualToString:@"image/webp"]) return @"webp";
  return @"jpg";
}

// Downloads and decrypts an image/GIF blob for a notification thumbnail (WP-XP-3), writing the
// plaintext to a unique temp file. The media service stores only opaque AES-256-GCM ciphertext; the
// CEK/IV come from the MLS-decrypted MediaMsg (never the server). Fetched via the PushSecret-authed
// proxy (2 MB cap) and decrypted natively. Returns a local file path, or nil (text-only fallback).
static NSString *_Nullable CanariFetchAndDecryptMedia(CanariPushContext *ctx,
                                                      CanariDecryptedMessage *decrypted) {
  if (![decrypted.mediaKind isEqualToString:@"image"] || decrypted.mediaId.length == 0 ||
      decrypted.mediaKey.length == 0 || decrypted.mediaIv.length == 0) {
    return nil;
  }
  NSString *secret = CanariRetrievePushSecret();
  if (secret == nil) {
    return nil;
  }
  NSCharacterSet *q = [NSCharacterSet URLQueryAllowedCharacterSet];
  NSString *urlStr = [NSString
      stringWithFormat:@"%@/api/mls/push/media/%@?requesterId=%@&deviceId=%@", ctx.baseUrl,
                       [decrypted.mediaId stringByAddingPercentEncodingWithAllowedCharacters:q],
                       [ctx.userId stringByAddingPercentEncodingWithAllowedCharacters:q],
                       [ctx.deviceId stringByAddingPercentEncodingWithAllowedCharacters:q]];
  int status = 0;
  NSData *cipher = CanariHttpRequest(@"GET", [NSURL URLWithString:urlStr], secret, nil, &status);
  if (status != 200 || cipher.length == 0) {
    NSLog(@"[CanariPush] fetchAndDecryptMedia: HTTP %d", status);
    return nil;
  }

  size_t outLen = 0;
  unsigned char *plain = canari_native_decrypt_media(
      decrypted.mediaKey.UTF8String, decrypted.mediaIv.UTF8String,
      (const unsigned char *)cipher.bytes, cipher.length, &outLen);
  if (plain == nullptr || outLen == 0) {
    NSLog(@"[CanariPush] fetchAndDecryptMedia: native decrypt failed");
    return nil;
  }
  NSData *plaintext = [NSData dataWithBytes:plain length:outLen];
  canari_free_bytes(plain, outLen);

  NSString *tmpPath = [NSTemporaryDirectory()
      stringByAppendingPathComponent:[NSString stringWithFormat:@"%@.%@", [[NSUUID UUID] UUIDString],
                                                                CanariMimeExtension(decrypted.mimeType)]];
  if (![plaintext writeToFile:tmpPath atomically:YES]) {
    return nil;
  }
  NSLog(@"[CanariPush] fetchAndDecryptMedia: thumbnail ready (%luB)", (unsigned long)plaintext.length);
  return tmpPath;
}

// One read of `display_names.json` in the app's data directory for `me`: the `names` map, or nil
// with WHY in `*unusable` - `no-account`, `no-name-file`, `unreadable`, `other-account`, `no-names`
// (the codes of Android's `readDisplayNames`). Says nothing: each caller logs the answer at the level
// its own question deserves. Written by `store_display_names` (Rust); one file per install, and two
// accounts may sign in on one phone, hence the owner check.
static NSDictionary *_Nullable CanariReadDisplayNames(NSString *_Nullable me,
                                                      NSString *_Nullable *_Nonnull unusable) {
  *unusable = nil;
  if (me.length == 0) {
    *unusable = @"no-account";
    return nil;
  }
  NSString *dir = CanariTauriDataDir();
  NSData *data = dir == nil ? nil
                            : [NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:
                                                                      @"display_names.json"]];
  if (data == nil) {
    *unusable = @"no-name-file";
    return nil;
  }
  id root = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![root isKindOfClass:[NSDictionary class]]) {
    *unusable = @"unreadable";
    return nil;
  }
  id owner = ((NSDictionary *)root)[@"userId"];
  if (![owner isKindOfClass:[NSString class]] || ![[owner lowercaseString] isEqualToString:me]) {
    *unusable = @"other-account";
    return nil;
  }
  id names = ((NSDictionary *)root)[@"names"];
  if (![names isKindOfClass:[NSDictionary class]]) {
    *unusable = @"no-names";
    return nil;
  }
  return names;
}

// A CAMPUS TREND FOR A POST THIS DEVICE ALREADY DISPLAYED SHOWS NOTHING (owner, 2026-11-24, "Verif
// sur l'appareil"). The rule is `libs/contracts/notification-seen-trend.cases.json`; twins: Android
// `SeenTrends.withholds`, Swift `NotificationService.seenTrendWithheld`. A push is a trend by its
// `contentKey` - the FIELD, never the wording - and names its post in `postId`. The record is
// `seen_posts.json`, written by the WebView (`seenPosts.svelte.ts`, Rust `store_seen_posts`); it names
// its owner, and another account's record never withholds. Read only for a trend, so every other push
// pays nothing. Nothing is sent to the server.
static BOOL CanariIsTrendKey(NSString *_Nullable key) {
  return [key isEqualToString:@"social_campus_trend"] ||
         [key isEqualToString:@"social_campus_trend_photo"] ||
         [key isEqualToString:@"social_campus_trend_video"];
}

// WHICH END OF THE RULE A PUSH REACHES, as the contract's `reason` (1.8.3-alpha.1: a trend reached the
// Mi 9T with no `postId` and a bare NO said nothing). Twins: Android `SeenTrends.decide`, Swift
// `NotificationService.seenTrendVerdict`. `root` nil is no record (absent or unreadable).
static NSString *CanariSeenTrendVerdict(NSDictionary *_Nullable root, NSString *_Nullable me,
                                        NSString *_Nullable contentKey, NSString *_Nullable postId) {
  if (!CanariIsTrendKey(contentKey)) return @"not-a-trend";
  NSString *wanted = [[postId stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]]
      lowercaseString];
  if (wanted.length == 0) return @"no-post-id";
  if (![root isKindOfClass:[NSDictionary class]]) return @"no-record";
  NSString *who = [[me stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]]
      lowercaseString];
  if (who.length == 0) return @"signed-out";
  id owner = root[@"userId"];
  if (![owner isKindOfClass:[NSString class]] || ![[owner lowercaseString] isEqualToString:who]) {
    return @"other-account";
  }
  id posts = root[@"posts"];
  if ([posts isKindOfClass:[NSDictionary class]]) {
    for (NSString *known in (NSDictionary *)posts) {
      if ([[known lowercaseString] isEqualToString:wanted]) return @"withheld";
    }
  }
  return @"not-displayed";
}

// Whether this push is withheld on this device. The file is read only for a trend that names a post.
// EVERY END OF A TREND'S DECISION IS LOGGED ONCE, with no post id: the withheld one, each shown one by
// its reason (no record by the read below, which says why), and a trend naming no post as an ERROR
// that accuses the server, as this file's other server-defect lines do.
static BOOL CanariWithholdsSeenTrend(NSDictionary *data) {
  NSString *key = [data[@"contentKey"] isKindOfClass:[NSString class]] ? data[@"contentKey"] : nil;
  if (!CanariIsTrendKey(key)) return NO;
  NSString *postId = [data[@"postId"] isKindOfClass:[NSString class]] ? data[@"postId"] : nil;
  BOOL named = [postId stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]]
                   .length > 0;
  id root = nil;
  if (named) {
    NSString *dir = CanariTauriDataDir();
    NSData *file = dir == nil ? nil
                              : [NSData dataWithContentsOfFile:[dir stringByAppendingPathComponent:
                                                                        @"seen_posts.json"]];
    if (file == nil) {
      NSLog(@"[CanariPush] [SEEN_TREND] no seen_posts.json - no trend is withheld");
    } else {
      root = [NSJSONSerialization JSONObjectWithData:file options:0 error:nil];
      if (![root isKindOfClass:[NSDictionary class]]) {
        NSLog(@"[CanariPush] [SEEN_TREND] WARN seen_posts.json unreadable");
        root = nil;
      }
    }
  }
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *verdict = CanariSeenTrendVerdict(root, ctx.userId, key, postId);
  if ([verdict isEqualToString:@"withheld"]) {
    NSLog(@"[CanariPush] [SEEN_TREND] a campus trend withheld - its post was already displayed on this device");
    return YES;
  }
  if ([verdict isEqualToString:@"no-post-id"]) {
    NSLog(@"[CanariPush] [SEEN_TREND] ERROR a campus trend names no postId - shown, the device cannot tell a displayed post (server defect)");
  } else if (![verdict isEqualToString:@"no-record"]) {  // no record: said once, by the read above
    NSLog(@"[CanariPush] [SEEN_TREND] a campus trend shown: %@", verdict);
  }
  return NO;
}

// The notification extension cannot DROP an alert push (that needs the filtering entitlement,
// `com.apple.developer.usernotifications.filtering`), so it delivers a blank passive notification
// for a withheld campus trend and stamps its userInfo `canariWithheld` = `seen-trend`
// (`NotificationService.applySeenTrendWithheld`). This takes every such delivered notification out
// of the centre - at each foreground and when the process runs for a push - so no blank row stays
// in the notification list. One log line per run that removed something, no post id.
static void CanariRemoveWithheldTrendNotifications(void) {
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  [center getDeliveredNotificationsWithCompletionHandler:^(
              NSArray<UNNotification *> *_Nonnull notifications) {
    NSMutableArray<NSString *> *ids = [NSMutableArray array];
    for (UNNotification *n in notifications) {
      id stamp = n.request.content.userInfo[@"canariWithheld"];
      if ([stamp isKindOfClass:[NSString class]] && [stamp isEqualToString:@"seen-trend"]) {
        [ids addObject:n.request.identifier];
      }
    }
    if (ids.count == 0) return;
    [center removeDeliveredNotificationsWithIdentifiers:ids];
    NSLog(@"[CanariPush] [SEEN_TREND] %lu blank notification(s) of withheld trends removed",
          (unsigned long)ids.count);
  }];
}

// Why a read of `display_names.json` names nobody, under `[MENTION_NAME]` - the mention renderers'
// line. Nothing when the file names.
static void CanariLogMentionNamesUnusable(NSString *_Nullable unusable) {
  if ([unusable isEqualToString:@"no-name-file"]) {
    NSLog(@"[CanariPush] [MENTION_NAME] no display_names.json - every other mention is 'someone'");
  } else if ([unusable isEqualToString:@"unreadable"]) {
    NSLog(@"[CanariPush] [MENTION_NAME] display_names.json unreadable");
  } else if ([unusable isEqualToString:@"other-account"]) {
    NSLog(@"[CanariPush] [MENTION_NAME] display_names.json belongs to another account - not used");
  } else if ([unusable isEqualToString:@"no-names"]) {
    NSLog(@"[CanariPush] [MENTION_NAME] display_names.json names nobody (no-names)");
  }
}

// The `names` map of `display_names.json`, or nil when it cannot be used - see
// `CanariReadDisplayNames`, whose reason is logged here for the mention renderers.
static NSDictionary *_Nullable CanariLoadMentionNames(NSString *_Nullable me) {
  NSString *unusable = nil;
  NSDictionary *names = CanariReadDisplayNames(me, &unusable);
  CanariLogMentionNamesUnusable(unusable);
  return names;
}

// THE PHONE'S NAMES FOR ONE BANNER: `display_names.json` is read on the first `-names` only, so the
// speaker, the author line and the tokens of one banner cost ONE file read, and a banner needing
// none of them none. The read keeps its reason (`unusable`). `onFirstRead`, when set, says it: the
// caller sets it only for a reader whose own line does not already carry the reason, so a read is
// never said twice. Swift twin: the NSE's `DisplayNamesReader`.
@interface CanariNameBook : NSObject
- (instancetype)initWithUserId:(NSString *_Nullable)myUserId;
- (NSDictionary *_Nullable)names;
@property(nonatomic, readonly) BOOL hasRead;
@property(nonatomic, copy, readonly, nullable) NSString *unusable;
@property(nonatomic, copy, nullable) void (^onFirstRead)(NSString *_Nullable unusable);
@end

@implementation CanariNameBook {
  NSString *_me;
  NSDictionary *_names;
}
- (instancetype)initWithUserId:(NSString *_Nullable)myUserId {
  if ((self = [super init])) {
    _me = [myUserId.lowercaseString copy];
  }
  return self;
}
- (NSDictionary *_Nullable)names {
  if (!_hasRead) {
    NSString *unusable = nil;
    _names = CanariReadDisplayNames(_me, &unusable);
    _unusable = [unusable copy];
    _hasRead = YES;
    if (self.onFirstRead != nil) {
      self.onFirstRead(_unusable);
    }
  }
  return _names;
}
@end

// THE NICKNAME A NOTIFICATION GIVES `memberId` IN ONE CONVERSATION (owner, 2026-11-14: "comme sur
// Messenger, tous les pseudos"), from `root`, the parsed `conversation_nicknames.json`: nil for none.
// The rule of `libs/contracts/notification-nickname.cases.json` - `salon` says `conversation` is a
// salon id (its `channel_` prefix allowed), placed in its community through `channels`; otherwise it
// is an MLS group id, itself the scope; another account's copy never answers. The app writes only
// nicknames this account may SEE (`nicknameMirror.ts`), so no block rule is applied here. Twins: the
// NSE's `conversationNickname`, Android's `ConversationNicknames.of`.
static NSString *_Nullable CanariConversationNickname(NSDictionary *_Nullable root,
                                                      NSString *_Nullable me, BOOL salon,
                                                      NSString *conversation, NSString *memberId) {
  NSString *owner = [me stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]]
                        .lowercaseString;
  id fileOwner = root[@"userId"];
  if (owner.length == 0 || ![fileOwner isKindOfClass:[NSString class]] ||
      ![[(NSString *)fileOwner lowercaseString] isEqualToString:owner]) {
    return nil;
  }
  NSString *scope = conversation;
  if (salon) {
    NSString *salonId =
        [conversation hasPrefix:@"channel_"] ? [conversation substringFromIndex:8] : conversation;
    id channels = root[@"channels"];
    id placed = [channels isKindOfClass:[NSDictionary class]] ? channels[salonId] : nil;
    if (![placed isKindOfClass:[NSString class]]) {
      return nil;
    }
    scope = placed;
  }
  id scopes = root[@"scopes"];
  id members = [scopes isKindOfClass:[NSDictionary class]] ? scopes[scope] : nil;
  NSString *key = [memberId stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]]
                      .lowercaseString;
  id nick = [members isKindOfClass:[NSDictionary class]] ? members[key] : nil;
  if (![nick isKindOfClass:[NSString class]]) {
    return nil;
  }
  NSString *trimmed =
      [(NSString *)nick stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
  return trimmed.length > 0 ? trimmed : nil;
}

// `conversation_nicknames.json` in the app's data directory, parsed, or nil (absent, unreadable -
// said under `label`). Written by `store_conversation_nicknames` (Rust).
static NSDictionary *_Nullable CanariReadConversationNicknames(NSString *label) {
  NSString *dir = CanariTauriDataDir();
  NSString *path =
      dir == nil ? nil : [dir stringByAppendingPathComponent:@"conversation_nicknames.json"];
  // Absent is a state (a session of this build never ran yet); present and unreadable is a fault.
  if (path == nil || ![[NSFileManager defaultManager] fileExistsAtPath:path]) {
    NSLog(@"[CanariPush] %@ no conversation_nicknames.json - profile names only", label);
    return nil;
  }
  NSError *readError = nil;
  NSData *data = [NSData dataWithContentsOfFile:path options:0 error:&readError];
  if (data == nil) {
    NSLog(@"[CanariPush] %@ WARN conversation_nicknames.json not read: %@", label,
          CanariErrorReason(readError));
    return nil;
  }
  id root = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if (![root isKindOfClass:[NSDictionary class]]) {
    NSLog(@"[CanariPush] %@ WARN conversation_nicknames.json unreadable", label);
    return nil;
  }
  return root;
}

// A member's nickname in one conversation, or nil.
typedef NSString *_Nullable (^CanariNicknameLookup)(NSString *memberId);

// THE ONE DOOR A NICKNAME HAS INTO THIS PROCESS'S NOTIFICATIONS: a lookup in `conversation` for the
// account `me`, the file read at the first lookup only, each answer logged under `label` (named or
// not, never the name). nil means "no nickname": the caller keeps the name it already had.
static CanariNicknameLookup CanariConversationNicknameLookup(NSString *_Nullable me, BOOL salon,
                                                            NSString *conversation,
                                                            NSString *label) {
  __block NSDictionary *root = nil;
  __block BOOL read = NO;
  return ^NSString *_Nullable(NSString *memberId) {
    if (memberId.length == 0 || conversation.length == 0) {
      return nil;
    }
    if (!read) {
      root = CanariReadConversationNicknames(label);
      read = YES;
    }
    NSString *nick = CanariConversationNickname(root, me, salon, conversation, memberId);
    NSLog(@"[CanariPush] %@ nickname in conversation=%d", label, nick != nil);
    return nick;
  };
}

// Whether an unnamed salon speaker's reason is a FAULT (said with "WARN"): an unreadable name file,
// a file of this account naming nobody, an opened push naming nobody, no push context. The rest are
// states a banner ordinarily meets. Twins: the NSE's `salonAuthorAccuses`, Android's
// `ChannelBannerAuthor.accuses`.
static BOOL CanariSalonAuthorAccuses(NSString *_Nullable reason) {
  return [@[ @"unreadable", @"no-names", @"no-sender-id", @"no-account" ] containsObject:reason ?: @""];
}

// Why `display_names.json` names nobody, for a salon banner whose speaker rule did not read it - the
// tokens were its first reader. Same levels as the speaker's line; nothing when the file names.
static void CanariLogSalonNamesUnusable(NSString *_Nullable unusable, NSString *channelId) {
  if (unusable == nil) {
    return;
  }
  NSLog(@"[CanariPush] [SALON_AUTHOR] %@display_names.json names nobody reason=%@ channel=%@",
        CanariSalonAuthorAccuses(unusable) ? @"WARN " : @"", unusable, channelId);
}

// "Someone", capitalised: the word opens the sentence (or stands alone) where it is used.
static NSString *CanariSomeoneCapitalised(void) {
  NSString *someone = CanariLocalized(@"notif.mention.someone");
  return someone.length > 0 ? [[[someone substringToIndex:1] uppercaseString]
                                  stringByAppendingString:[someone substringFromIndex:1]]
                            : someone;
}

// WHO A SALON BANNER NAMES AS ITS SPEAKER (2026-11-01). Twins: Android `ChannelBannerAuthor` and the
// NSE's `channelBannerAuthor` - the same three answers and the same reason codes.
//  - Unproven (`showsMessage` NO): nothing was opened. nil, and the "?" disc.
//  - Named: the author a v2 open PROVED (`authorProven`), named from the phone's own copy, never from
//    the push. Their name is returned and `*initialsName` is it.
//  - Unnamed: opened, but the author cannot be named - a v1 session, which proves no author (the
//    push's `senderId` is the server's claim), or a proven author the phone has no name for.
//    "Someone", the "?" disc, and no face. ONE line, "WARN" only for a fault.
// `*initialsName` is non-empty exactly for a named speaker, which is how the caller knows to draw
// a face. `names` is the banner's one read of the names, shared with the author line and the tokens.
// `nickname`, when set, names a PROVEN author by their nickname in the salon's community first
// (owner, 2026-11-14).
static NSString *_Nullable CanariSalonSpeaker(BOOL showsMessage, BOOL authorProven,
                                              NSString *senderId, CanariNameBook *names,
                                              CanariNicknameLookup _Nullable nickname,
                                              NSString *channelId,
                                              NSString *_Nonnull *_Nonnull initialsName) {
  *initialsName = @"";
  if (!showsMessage) {
    return nil;
  }
  NSString *idLower =
      [senderId stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]]
          .lowercaseString;
  NSString *reason = nil;
  NSString *name = nil;
  if (idLower.length == 0) {
    reason = @"no-sender-id";
  } else if (!authorProven) {
    reason = @"v1-session";
  } else if (nickname != nil && (name = nickname(idLower)) != nil) {
    // Their nickname in the salon's community (owner, 2026-11-14): a proven author only.
  } else {
    NSDictionary *book = [names names];
    if (book == nil) {
      reason = names.unusable ?: @"no-names";
    } else {
      id stored = book[idLower];
      NSString *trimmed = [stored isKindOfClass:[NSString class]]
                              ? [(NSString *)stored stringByTrimmingCharactersInSet:
                                                        [NSCharacterSet whitespaceCharacterSet]]
                              : nil;
      if (trimmed.length > 0) {
        name = trimmed;
      } else {
        reason = @"not-in-name-book";
      }
    }
  }
  if (name != nil) {
    *initialsName = name;
    return name;
  }
  NSLog(@"[CanariPush] [SALON_AUTHOR] %@author UNNAMED reason=%@ author=%@ channel=%@ -> "
        @"'someone' and a '?' disc",
        CanariSalonAuthorAccuses(reason) ? @"WARN " : @"", reason,
        idLower.length > 8 ? [idLower substringToIndex:8] : idLower, channelId);
  return CanariSomeoneCapitalised();
}

// The renderers' view of a banner's `CanariNameBook`: its names, read on the first call only.
typedef NSDictionary *_Nullable (^CanariMentionNameBook)(void);

// "Alice mentioned you" for a salon banner that mentions this reader (WP-MENTION-NAME, 2026-10-18):
// the AUTHOR, named from the phone's own copy of names under the same owner rule as the tokens, and
// "Someone" when the phone has never named them. Never from the push, which carries only
// `senderId`. Salon only: an MLS banner already names its sender. Twin: the NSE's
// `mentionAuthorLine` (Android has none since 2026-11-01: the speaker's Person names the author).
// `speakerName`, when set, is the name the salon rule already settled for that speaker - their
// nickname in the community when they have one (owner, 2026-11-14) - and wins over the book.
static NSString *CanariMentionAuthorLine(NSString *senderId, CanariMentionNameBook nameBook,
                                         NSString *_Nullable speakerName) {
  NSString *idLower = senderId.lowercaseString;
  id name = idLower.length == 0 ? nil : (speakerName.length > 0 ? speakerName : nameBook()[idLower]);
  BOOL known = [name isKindOfClass:[NSString class]] && [(NSString *)name length] > 0;
  NSLog(@"[CanariPush] [MENTION_NAME] author named=%d", known);
  // The placeholder opens the sentence in both languages, so the word is capitalised there.
  NSString *who = known ? (NSString *)name : CanariSomeoneCapitalised();
  return [NSString stringWithFormat:CanariLocalized(@"notif.social.mention.title"), who];
}

// Replaces the `@[<64 hex>]` mention tokens a decrypted body carries with something readable - "you"
// for this device's own user, the NAME the phone already holds for anybody else, and the word
// "someone" for an id it has never named - and collapses the run of spaces a token left. The names
// come from the phone's own copy (`nameBook`, shared with `CanariMentionAuthorLine` so one banner
// reads the file once), never from the push or the network (WP-MENTION-NAME, 2026-10-18). Twins:
// the NSE's `renderMentions` and Android's `renderMentions`.
static NSString *CanariRenderMentions(NSString *text, NSString *_Nullable myUserId,
                                      CanariMentionNameBook nameBook) {
  if (text.length == 0 || [text rangeOfString:@"@["].location == NSNotFound) {
    return text;
  }
  NSRegularExpression *regex =
      [NSRegularExpression regularExpressionWithPattern:@"@\\[([0-9a-fA-F]{64}|everyone)\\]"
                                                options:NSRegularExpressionCaseInsensitive
                                                  error:nil];
  if (regex == nil) {
    return text;
  }
  NSString *me = myUserId.lowercaseString;
  NSMutableString *out = [NSMutableString string];
  NSUInteger cursor = 0;
  NSUInteger named = 0;
  NSUInteger unknown = 0;
  for (NSTextCheckingResult *match in [regex matchesInString:text options:0 range:NSMakeRange(0, text.length)]) {
    [out appendString:[text substringWithRange:NSMakeRange(cursor, match.range.location - cursor)]];
    NSString *mentioned = [[text substringWithRange:[match rangeAtIndex:1]] lowercaseString];
    BOOL isMe = me.length > 0 && [mentioned isEqualToString:me];
    [out appendString:@"@"];
    if ([mentioned isEqualToString:@"everyone"]) {
      // A picked `@tous` (`@[everyone]`): the call's word, never a name.
      [out appendString:CanariLocalized(@"notif.mention.everyone")];
    } else if (isMe) {
      [out appendString:CanariLocalized(@"notif.mention.you")];
    } else {
      // Read only when a token names somebody else.
      id name = nameBook()[mentioned];
      if ([name isKindOfClass:[NSString class]] && [(NSString *)name length] > 0) {
        named++;
        [out appendString:name];
      } else {
        unknown++;
        [out appendString:CanariLocalized(@"notif.mention.someone")];
      }
    }
    cursor = match.range.location + match.range.length;
  }
  [out appendString:[text substringFromIndex:cursor]];
  if (named + unknown > 0) {
    NSLog(@"[CanariPush] [MENTION_NAME] named=%lu unknown=%lu", (unsigned long)named,
          (unsigned long)unknown);
  }
  return [out stringByReplacingOccurrencesOfString:@"[ \\t]{2,}"
                                        withString:@" "
                                           options:NSRegularExpressionSearch
                                             range:NSMakeRange(0, out.length)];
}

// Whether a decrypted MLS body calls every member: it holds `@[everyone]`, the token a `@tous`
// PICKED from the list writes. Like a member's mention, the word typed by hand is text and calls
// nobody (owner, 2026-11-26). The client's `MENTION_EVERYONE_TOKEN`, Android's
// `NotificationLevelGate.EVERYONE_TOKEN` and the extension's `everyoneToken`, pinned for all of them
// by `libs/contracts/mention-decision.cases.json`.
static BOOL CanariCallsEveryone(NSString *body) {
  // A nil or empty body calls nobody (messaging a nil string answers a zero location, which is not
  // NSNotFound): said here, so no caller has to remember the guard.
  if (body.length == 0) return NO;
  return [body rangeOfString:@"@[everyone]" options:NSCaseInsensitiveSearch].location != NSNotFound;
}

// `mentionedByServer` is the channel path's answer to "does this @ me": a channel message carries a
// cleartext `mentionedUserIds` from the sender, so the server computes it per recipient. An MLS
// message has no such list - the server cannot read it - which is why the body scan below exists.
// Two paths, one question, each answered from where the answer actually is.
//
// `initialsName` is whose letter is drawn when no avatar can be fetched, and it is a PARAMETER
// because only the caller knows: a DM draws the sender, a salon draws its NAMED speaker and "?" for
// anybody else, never the salon (`CanariSalonSpeaker`), and the
// title this function composes is no help - for a salon it is `<Communaute> - #<salon>`, whose
// first character would be the community's, or a `#`.
//
// `namesMentionAuthor` is YES on the SALON path only: its title is the salon, so a mention of this
// reader names its author in the subtitle (`CanariMentionAuthorLine`, WP-MENTION-NAME). An MLS
// banner passes NO - its push already names the sender in the title or the subtitle.
//
// `salonNames` is the salon's `CanariNameBook`, the one its speaker read, so the author line and the
// tokens read the file at most once more - never twice - and its reason is said once. nil on the MLS
// path, which opens its own book and says the reason under `[MENTION_NAME]`.
//
// `scansBodyForMention` is YES on the MLS path only. The salon caller has already DECIDED the
// mention (`mentionedByServer` is its answer, and NO on a blind banner, which nothing proved), and a
// scan of a blind banner's body would read the generic line, whose salon name the server wrote -
// a salon named `@[<id>]` would mention that reader again.
static void CanariShowMessageNotification(NSString *senderName, NSString *groupName, NSString *body,
                                          NSString *groupId, NSString *senderId,
                                          CanariDecryptedMessage *_Nullable decrypted,
                                          BOOL mentionedByServer, NSString *_Nullable initialsName,
                                          BOOL namesMentionAuthor, BOOL scansBodyForMention,
                                          CanariNameBook *_Nullable salonNames,
                                          NSNumber *_Nullable declaredGroup) {
  if (canari_ios_is_in_foreground()) {
    return;
  }
  BOOL isGroup = CanariTitledByGroup(groupName, senderName, declaredGroup);
  // An unnamed group is titled "Conversation de groupe", never with its first speaker.
  NSString *groupTitle =
      groupName.length > 0 ? groupName : CanariLocalized(@"notif.group.unnamed");
  NSLog(@"[CanariPush] message shape isGroup=%d declared=%@", isGroup, declaredGroup);
  NSString *title = isGroup ? groupTitle : (senderName.length > 0 ? senderName : @"Canari");
  NSString *deepLink =
      (groupId.length > 0 ? CanariChatLink(groupId, @"") : nil) ?: @"fr.emse.canari://chat";
  int notifId = CanariStableNotifId(groupId);
  // Attachment priority: a media thumbnail (WP-XP-3) outranks the sender avatar, since iOS shows only
  // the first image attachment as the banner preview. Fall back to the avatar for text/non-image.
  NSString *attachmentPath = nil;
  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx != nil && decrypted != nil) {
    attachmentPath = CanariFetchAndDecryptMedia(ctx, decrypted);
  }
  if (attachmentPath == nil && ctx != nil && senderId.length > 0) {
    attachmentPath = CanariFetchAvatar(ctx, senderId);
  }
  // Last: the initials disc, so a notification is never iconless. It must stay BELOW the media
  // thumbnail - iOS renders only the first attachment, and a letter replacing the picture the
  // message is about would be a regression, not a fallback.
  if (attachmentPath == nil) {
    attachmentPath = CanariInitialsImagePath(initialsName);
  }
  // @-mention of me (WP-XP-5): the decrypted body carries inline `@[uuid]` tokens; when one
  // targets my own userId the notification is delivered time-sensitive (Focus breakthrough).
  BOOL mentionsMe = mentionedByServer;
  if (scansBodyForMention && !mentionsMe && ctx != nil && ctx.userId.length > 0 && body.length > 0) {
    NSString *needle = [NSString stringWithFormat:@"@[%@]", ctx.userId];
    mentionsMe = [body rangeOfString:needle options:NSCaseInsensitiveSearch].location != NSNotFound;
  }
  // A call to every member (`@tous` / `@everyone`) names this reader too: on the MLS path every
  // member may make one. Same token as the extension's `everyoneToken`. Read from the
  // DECRYPTED text only, never `body`: an unreadable message's `body` is the fallback line, which
  // carries the sender's name - a name spelled `@tous` would otherwise call everyone.
  NSString *plaintext = decrypted.text;
  if (scansBodyForMention && !mentionsMe && plaintext.length > 0 &&
      CanariCallsEveryone(plaintext)) {
    NSLog(@"[CanariPush] [MENTION] the message calls everyone - raised as a mention");
    mentionsMe = YES;
  }
  // WP-XP-7: per-conversation stacking via threadIdentifier = groupId (Android twin:
  // MessagingStyle with per-conversation notifId). NSE already does this for the killed-app path.
  NSString *threadId = groupId.length > 0 ? groupId : @"canari_messages";
  // Inside a group conversation, surface who spoke as a subtitle (Android: MessagingStyle.Message
  // already carries the sender Person). NSE twin: applyMessageContent in NotificationService.swift.
  NSString *subtitle = isGroup ? senderName : nil;
  // The phone's names, read at most once for this banner: the author line and the tokens share it.
  CanariNameBook *book = salonNames;
  if (book == nil) {
    book = [[CanariNameBook alloc] initWithUserId:ctx != nil ? ctx.userId : nil];
    book.onFirstRead = ^(NSString *_Nullable unusable) {
      CanariLogMentionNamesUnusable(unusable);
    };
  }
  CanariMentionNameBook nameBook = ^NSDictionary *_Nullable {
    return [book names];
  };
  if (namesMentionAuthor && mentionsMe) {
    subtitle = CanariMentionAuthorLine(senderId, nameBook, senderName);
  }
  // Rendered for DISPLAY only, after the mention-of-me scan above has read the raw tokens.
  NSString *shown = CanariRenderMentions(body, ctx != nil ? ctx.userId : nil, nameBook);
  CanariShowLocalNotification(title, shown, deepLink, threadId, notifId, attachmentPath,
                              groupId, mentionsMe, subtitle, decrypted != nil ? decrypted.sentAt : 0,
                              mentionsMe ? kCanariSoundMention : kCanariSoundMessage);
}

// --- Push tokens the server CONFIRMED (2026-12-31) ----------------------------------------------
//
// `refresh-token` used to be sent by every path that SAW a token - the FCM delegate, the launch-time
// fetch, the account-switch deletion, each PushKit credential callback - so an unchanged token went
// out 3-4 times a launch (3 084 `[PUSH_REFRESH]` a day from 182 devices), and each one raced the
// WebView's `/register`, which mints a new secret on every call: the loser presented a dead secret
// (13 `reason=mismatch` a day, all iOS). The answer to both is one durable fact: the last token the
// server ANSWERED 2xx for, per transport, in `fcm_token_confirmed.txt` / `voip_token_confirmed.txt`.
// A fresh token equal to it is not sent. Written by this file on a 2xx of `refresh-token` and by the
// page's `store_push_secret` on a 2xx of `/register` (`push.rs`, `write_confirmed_tokens`: the SAME
// three-line format). The line names the account and the device as well as the token, so another
// account's registration never matches it: a sign-out or an account switch needs no deletion and can
// never make the next account's registration be skipped. Never a clock; it answers "does the server
// already hold this token for this account" and nothing else.
static NSString *const kFcmTokenConfirmedFileName = @"fcm_token_confirmed.txt";
static NSString *const kVoipTokenConfirmedFileName = @"voip_token_confirmed.txt";

/// The confirmation line: user id, device id and token, one per line (Rust twin: `confirmed_line`).
static NSString *CanariTokenConfirmationLine(CanariPushContext *ctx, NSString *token) {
  return [NSString stringWithFormat:@"%@\n%@\n%@", ctx.userId, ctx.deviceId, token];
}

/// True when the server already confirmed `token` for this account and device in `fileName`.
static BOOL CanariTokenAlreadyConfirmed(NSString *fileName, CanariPushContext *ctx, NSString *token) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return NO;
  }
  NSString *held = [NSString stringWithContentsOfFile:[dir stringByAppendingPathComponent:fileName]
                                             encoding:NSUTF8StringEncoding
                                                error:nil];
  return held != nil && [held isEqualToString:CanariTokenConfirmationLine(ctx, token)];
}

/// Records that the server answered 2xx for `token`. A failed write is said: the cost is one more
/// request at the next launch, never a skipped one.
static void CanariConfirmToken(NSString *fileName, CanariPushContext *ctx, NSString *token) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return;
  }
  NSError *err = nil;
  if (![CanariTokenConfirmationLine(ctx, token)
          writeToFile:[dir stringByAppendingPathComponent:fileName]
           atomically:YES
             encoding:NSUTF8StringEncoding
                error:&err]) {
    NSLog(@"[CanariPush] WARN the confirmed token %@ was not recorded (%@) - it is sent again next time",
          fileName, CanariErrorReason(err));
  }
}

/// Sends `token` (`field` is `token` for FCM, `voipToken` for PushKit) to `refresh-token` UNLESS the
/// server already confirmed it, and records the confirmation on a 2xx. Every outcome is said: a typed
/// refusal of the secret erases it (`CanariPushSecretRefused`), any other status is a WARN with its
/// code - this request used to have no completion handler and was silent in every case.
static void CanariRefreshTokenOnBackend(CanariPushContext *ctx, NSString *secret, NSString *field,
                                        NSString *token, NSString *confirmedFile) {
  if (CanariTokenAlreadyConfirmed(confirmedFile, ctx, token)) {
    NSLog(@"[CanariPush] refresh-token %@: unchanged, the server already holds it - not sent", field);
    return;
  }
  NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/api/mls/push/refresh-token", ctx.baseUrl]];
  if (url == nil) {
    NSLog(@"[CanariPush] ERROR refresh-token %@: the URL does not parse", field);
    return;
  }
  NSDictionary *payload = @{@"userId" : ctx.userId, @"deviceId" : ctx.deviceId, field : token};
  NSData *body = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
  if (body == nil) {
    NSLog(@"[CanariPush] ERROR refresh-token %@: the body could not be serialised", field);
    return;
  }
  NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:url];
  req.HTTPMethod = @"POST";
  req.HTTPBody = body;
  [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
  [req setValue:[NSString stringWithFormat:@"PushSecret %@", secret] forHTTPHeaderField:@"Authorization"];
  req.timeoutInterval = 5.0;
  [[[NSURLSession sharedSession]
      dataTaskWithRequest:req
        completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
          NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]]
                                 ? ((NSHTTPURLResponse *)response).statusCode
                                 : 0;
          if (error != nil) {
            NSLog(@"[CanariPush] WARN refresh-token %@: transport failure (%@) - sent again next time",
                  field, CanariErrorReason(error));
          } else if (CanariIsPushSecretRefusal(status, data)) {
            CanariPushSecretRefused([@"refresh-token " stringByAppendingString:field]);
          } else if (status >= 200 && status < 300) {
            CanariConfirmToken(confirmedFile, ctx, token);
            NSLog(@"[CanariPush] refresh-token %@: HTTP %ld - confirmed", field, (long)status);
          } else {
            NSLog(@"[CanariPush] WARN refresh-token %@: HTTP %ld - not confirmed, sent again next time",
                  field, (long)status);
          }
        }] resume];
}

// --- Incoming-call ring: PushKit VoIP + CallKit (WP-XP-5) --------------------
//
// The ring path is CLEARTEXT and explicit: the caller's client hits POST /api/calls/ring and the
// backend fans out a direct APNs VoIP push (FCM cannot carry `apns-push-type: voip`) with
// {type:"call_ring", groupId, callId, callerId, hasVideo, ringUntil} - ids and the server's answer
// deadline, never a name (decision 6; the name is resolved here from the phone's copy). The server
// sends it only while the ring is live, to a member whose call permission allows it, across no
// block, with calls_mode open (calls-native-ring.md, "The native ring on the iPhone"). PushKit launches this app
// even from a killed state and Apple REQUIRES every VoIP push to immediately report a call to
// CallKit - the full-screen system ring UI. Answering cannot start audio directly (the MLS/WebRTC
// stack lives in the webview behind the PIN lock), so an answer records a pending accept
// (pending_call_accept.json, drained by the frontend after unlock via the
// `read_and_clear_pending_call_accept` Tauri command) and the CallKit session is closed as soon as
// the app becomes active - the in-app call UI takes over from there.

/// Mirrors CALLS_NATIVE_RING_COMPILED in frontend/src/lib/features.ts (CALLS_COMPILED until
/// 2026-10-21; callsCompiled.test.ts asserts it), which compiles the native ring - PushKit and
/// CallKit - into the build; ON since the owner's decision of 2026-10-30 (it ships in 1.5.2, its
/// hardware readings K6/K7/K8 owed on calls.md). It is duplicated rather than read from JS because
/// this code runs BEFORE the webview exists - a PushKit registry is installed at process start, and
/// there is nothing to ask. The two move in the same commit, together with the `voip`
/// UIBackgroundModes entry of Info.plist: without that entry PKPushRegistry can never obtain a
/// token, so installing it here would be a permanent silent failure rather than a feature.
static const BOOL kCanariCallsEnabled = YES;

static NSString *const kVoipTokenFileName = @"voip_token.txt";
static NSString *const kPendingCallAcceptFileName = @"pending_call_accept.json";
static const int64_t kCallRingTimeoutSec = 60;

static CXProvider *g_callProvider = nil;
static PKPushRegistry *g_voipRegistry = nil;
/// callId -> CallKit UUID for calls currently ringing (or answered but not yet handed over).
static NSMutableDictionary<NSString *, NSUUID *> *g_ringingCalls = nil;
/// CallKit UUID string -> {groupId, callId, callerId, hasVideo, answered?} for the answer and end
/// handlers: the answer carries all of it to the webview, the end reads `answered` to tell a decline.
static NSMutableDictionary<NSString *, NSDictionary *> *g_ringingCallInfo = nil;

/// The answered CallKit calls whose answer the page has not been told of yet, by CallKit UUID - the
/// answer's facts, kept PAST the ringing entry. The handover's End (`CanariEndCallKitCallFor`, async)
/// removes `g_ringingCallInfo`; a user's End delivered after it but before the Tell must still know
/// the call was answered, to cancel the file. Emptied by the Tell, once the page holds the answer -
/// and by any OTHER end of the call (`CanariEndCallKitCall`): a call ended remotely, elsewhere or at
/// its ring's deadline is gone from CallKit, so no End of it can follow, and its record would
/// otherwise outlive it (review of #2785).
static NSMutableDictionary<NSString *, NSDictionary *> *CanariAnsweredUntilTold(void) {
  static NSMutableDictionary<NSString *, NSDictionary *> *answered = nil;
  if (answered == nil) {
    answered = [NSMutableDictionary dictionary];
  }
  return answered;
}

/// Ends a CallKit session for `callId`. No-op when the call is not currently reported.
///
/// `forHandover` is YES for the handover's own end alone (`CanariHandOverCallsToPage`): it keeps the
/// answer's record until the page is told, so a user's End landing in between still cancels the
/// answer. Every other end - remote hangup, `call_ring_end`, the ring's deadline - drops it: CallKit
/// sends no End for a call already ended.
static void CanariEndCallKitCallFor(NSString *callId, CXCallEndedReason reason, BOOL forHandover) {
  if (callId.length == 0) {
    return;
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    NSUUID *uuid = g_ringingCalls[callId];
    if (uuid == nil) {
      return;
    }
    [g_ringingCalls removeObjectForKey:callId];
    [g_ringingCallInfo removeObjectForKey:uuid.UUIDString];
    if (!forHandover && CanariAnsweredUntilTold()[uuid.UUIDString] != nil) {
      [CanariAnsweredUntilTold() removeObjectForKey:uuid.UUIDString];
      NSLog(@"[CanariCallKit] call %@ ended before its answer was handed over - its record dropped",
            callId);
    }
    [g_callProvider reportCallWithUUID:uuid endedAtDate:nil reason:reason];
    NSLog(@"[CanariCallKit] call %@ ended (reason=%ld)", callId, (long)reason);
  });
}

/// Ends a CallKit session for `callId` from anywhere but the handover (remote hangup, answered
/// elsewhere, the ring's deadline) - see `CanariEndCallKitCallFor`.
static void CanariEndCallKitCall(NSString *callId, CXCallEndedReason reason) {
  CanariEndCallKitCallFor(callId, reason, NO);
}

/// The ring's deadline reached a call CallKit may still show. An UNANSWERED one rang out. An
/// ANSWERED one did not: the user took it, and the page never took it over (the app was not made
/// active in time) - so it is never ended `Unanswered`, which names a call nobody took (and, by
/// reading, not observation, likely files it as missed in Recents). It is ended `Failed`: the ring's window is the answer's (the server's `room-token`
/// refuses a join past its deadline with 410 - the VoIP ring follows that deadline, the FCM ring
/// approximates it with `kCallRingTimeoutSec`), and a session left open would show a green bar for
/// a call nobody can join. Its pending accept is kept, so the page, once opened, joins if the server
/// still lets it and otherwise says the call is over itself.
static void CanariEndCallKitCallAtRingDeadline(NSString *callId, NSUUID *uuid) {
  if (![g_ringingCalls[callId] isEqual:uuid]) {
    return;  // ended, or handed over, before its deadline
  }
  if ([g_ringingCallInfo[uuid.UUIDString][@"answered"] boolValue]) {
    NSLog(@"[CanariCallKit] call=%@ answered but not taken over by the page by the ring's deadline "
          @"- ended as failed, never as unanswered",
          callId);
    CanariEndCallKitCall(callId, CXCallEndedReasonFailed);
    return;
  }
  NSLog(@"[CanariCallKit] call=%@ rang out unanswered - ended", callId);
  CanariEndCallKitCall(callId, CXCallEndedReasonUnanswered);
}

/// Removes the pending accept the CallKit answer wrote, when it names `callId` (an End after the
/// answer). Read before the removal, so the answer of another call is never the one dropped.
static void CanariCancelPendingCallAccept(NSString *callId) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil || callId.length == 0) {
    NSLog(@"[CanariCallKit] ERROR cancel of the answer of call=%@: no data dir or call", callId);
    return;
  }
  NSString *path = [dir stringByAppendingPathComponent:kPendingCallAcceptFileName];
  NSData *data = [NSData dataWithContentsOfFile:path];
  if (data == nil) {
    NSLog(@"[CanariCallKit] answer of call=%@ ended - no pending accept left to cancel", callId);
    return;
  }
  id json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  id pendingCall = [json isKindOfClass:[NSDictionary class]] ? ((NSDictionary *)json)[@"callId"] : nil;
  if (![pendingCall isKindOfClass:[NSString class]] || ![pendingCall isEqualToString:callId]) {
    NSLog(@"[CanariCallKit] answer of call=%@ ended - the pending accept names another call, kept",
          callId);
    return;
  }
  NSError *err = nil;
  if (![[NSFileManager defaultManager] removeItemAtPath:path error:&err]) {
    NSLog(@"[CanariCallKit] ERROR the pending accept of call=%@ could not be removed: %@", callId,
          CanariErrorReason(err));
    return;
  }
  NSLog(@"[CanariCallKit] answer of call=%@ cancelled by the End - pending accept removed", callId);
}

/// Tells a live page that the CallKit answer's `pending_call_accept.json` waits -
/// `canari:call-accept`, on which the page drains it (`drainNativePendingCallAccept`). A page not
/// loaded yet drains it at its mount instead. A STAT, never a read: nothing is told when no answer
/// waits.
///
/// AN EVENT, BECAUSE THE PAGE SEES NO TRANSITION. PushKit launches a killed app in the background,
/// and WKWebView loads the page `visible` and keeps it so until the app has been active and left:
/// on the iPhone 12 (1.5.2-alpha.2, K7 and K8) the page went `0 -> 1` at the launch and never
/// changed when the answer brought the app to the front, so no `visibilitychange` drained the file
/// and the call was never joined. The deep link of 1.5.2-alpha.1 was the trigger that hid this; a
/// link no longer answers (calls-answer-from-ring.md, "An answer from the ring joins on the ring's facts").
///
/// CALLED AT THE HANDOVER, NEVER AT THE ANSWER: until the app is active a CallKit End may still
/// cancel the answer (`CanariCancelPendingCallAccept` removes the file), and the page must not
/// already hold it in memory then.
static void CanariTellPageOfPendingCallAccept(void) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil ||
      ![[NSFileManager defaultManager]
          fileExistsAtPath:[dir stringByAppendingPathComponent:kPendingCallAcceptFileName]]) {
    return;
  }
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    NSLog(@"[CanariCallKit] an answer waits before the WebView: the page drains it at mount");
    return;
  }
  [webView evaluateJavaScript:@"window.dispatchEvent(new CustomEvent('canari:call-accept'));"
            completionHandler:^(__unused id result, NSError *error) {
              // Said once the page ran the dispatch, never before: either line is a fact.
              if (error != nil) {
                NSLog(@"[CanariCallKit] ERROR the page was not told of the answer (%@): it drains "
                      @"at its next mount or resume",
                      CanariErrorReason(error));
                return;
              }
              NSLog(@"[CanariCallKit] an answer waits - the page was told");
            }];
}

/// Whether the open app rings this call itself, so CallKit stands back: the app is in front AND
/// the page holds the gateway socket the caller's invite arrives on (Rust `page_ring`). In front at
/// the PIN gate the page holds none, the server skips the invite, and CallKit is the only ring -
/// standing back there rang nothing at all (the Android reading of 1.5.2-alpha.3, same shape).
static BOOL CanariForegroundPageRings(void) {
  return canari_ios_is_in_foreground() && canari_ios_page_rings_in_app();
}

/// THE HANDOVER: once the app is active, the page owns an ANSWERED call. Each answered CallKit call
/// is ended `AnsweredElsewhere` (a session left open would show a dangling green bar), THEN the page
/// is told an answer waits - queued on the main queue behind those ends. Run on `didBecomeActive`,
/// and at an Answer made while the app is already active (the PIN gate in front), which no
/// activation follows.
///
/// AN UNANSWERED RING IS NOT HANDED OVER unless the page is ringing THAT call (`page_ring`: its
/// `CallService` is `incoming` on it). At the PIN gate the page cannot ring it (the invite was
/// skipped), so ending it would end the call's only ring: a pull of Control Center over an app
/// ringing at the gate resigns and re-activates the app, and the caller rang out with nobody told.
/// Holding the gateway socket does not say it either: the unlock opens a socket AFTER the skipped
/// invite, and that page rings nothing (review of #2785). It ends by its own answer, decline,
/// `call_ring_end` or deadline. When the page rings it, the overlay owns the call and the CallKit
/// ring is ended.
///
/// Not idempotent by construction but by state: a second run finds the answered calls already
/// ended, an unanswered one judged the same way, and a drained file not there to tell.
static void CanariHandOverCallsToPage(NSString *why) {
  // The app is active here by construction: the page's own facts decide, not the foreground flag,
  // whose observer may not have run yet.
  NSLog(@"[CanariCallKit] handover to the page (%@)", why);
  NSMutableArray<NSString *> *toldUUIDs = [NSMutableArray array];
  for (NSString *callId in [g_ringingCalls.allKeys copy]) {
    NSString *uuid = g_ringingCalls[callId].UUIDString;
    BOOL answered = [g_ringingCallInfo[uuid][@"answered"] boolValue];
    if (answered) {
      [toldUUIDs addObject:uuid];
    } else if (!canari_ios_page_rings_call(callId.UTF8String)) {
      NSLog(@"[CanariCallKit] call=%@ still rings unanswered and the page does not ring it - kept",
            callId);
      continue;
    } else {
      NSLog(@"[CanariCallKit] call=%@ rings in the page - its CallKit ring is ended", callId);
    }
    CanariEndCallKitCallFor(callId, CXCallEndedReasonAnsweredElsewhere, YES);
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    CanariTellPageOfPendingCallAccept();
    // Told (or the file was cancelled by an End that landed before this): no End of these calls
    // can cancel the answer from here on.
    [CanariAnsweredUntilTold() removeObjectsForKeys:toldUUIDs];
  });
}

@interface CanariCallProviderDelegate : NSObject <CXProviderDelegate>
@end

@implementation CanariCallProviderDelegate

- (void)providerDidReset:(CXProvider *)provider {
  (void)provider;
  [g_ringingCalls removeAllObjects];
  [g_ringingCallInfo removeAllObjects];
  [CanariAnsweredUntilTold() removeAllObjects];
  NSLog(@"[CanariCallKit] provider reset");
}

/// User answered on the system UI. Audio cannot start here (MLS keys are behind the PIN lock in
/// the webview), so persist the accept for the frontend and try to foreground the app; the CallKit
/// session is closed on didBecomeActive once the in-app flow takes over.
- (void)provider:(CXProvider *)provider performAnswerCallAction:(CXAnswerCallAction *)action {
  (void)provider;
  NSDictionary *info = g_ringingCallInfo[action.callUUID.UUIDString];
  NSString *groupId = info[@"groupId"] ?: @"";
  NSString *callId = info[@"callId"] ?: @"";
  NSString *callerId = info[@"callerId"] ?: @"";
  BOOL hasVideo = [info[@"hasVideo"] boolValue];
  NSLog(@"[CanariCallKit] answer call=%@ group=%@", callId, groupId);
  if (info != nil) {
    // Answered: an END of this CallKit call from now on is a hang-up of an answered call, never a
    // decline (performEndCallAction).
    NSMutableDictionary *answered = [info mutableCopy];
    answered[@"answered"] = @YES;
    g_ringingCallInfo[action.callUUID.UUIDString] = answered;
    // Kept past the ringing entry until the page is told (`CanariAnsweredUntilTold`).
    CanariAnsweredUntilTold()[action.callUUID.UUIDString] = answered;
  }

  // THE PENDING ACCEPT IS THE WHOLE ANSWER: every fact the join needs, from the ring. The webview
  // joins on it without waiting for the caller's MLS invite, a transport frame the server skipped
  // while this phone was closed (calls-answer-from-ring.md, "An answer from the ring joins on the ring's facts").
  NSString *dir = CanariTauriDataDir();
  if (dir != nil && groupId.length > 0) {
    NSDictionary *pending = @{
      @"groupId" : groupId,
      @"callId" : callId,
      @"callerId" : callerId,
      @"hasVideo" : @(hasVideo),
      @"acceptedAt" : @((long long)([[NSDate date] timeIntervalSince1970] * 1000)),
    };
    NSData *json = [NSJSONSerialization dataWithJSONObject:pending options:0 error:nil];
    [json writeToFile:[dir stringByAppendingPathComponent:kPendingCallAcceptFileName]
           atomically:YES];
  }
  [action fulfill];

  // The answer reaches the server AT THE TAP, not when the page joins after the unlock (the
  // late-answer fix of 2026-12-05): off the main queue, as a blocking POST must be.
  if (groupId.length > 0 && callId.length > 0) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      CanariPostCallAnswered(groupId, callId);
    });
  }

  // ANSWERED WITH THE APP ALREADY ACTIVE (the PIN gate in front, rung by CallKit because the page
  // held no socket): no `didBecomeActive` will follow, so the handover runs now - after the file is
  // written, so the page is told of an answer that exists.
  if ([UIApplication sharedApplication].applicationState == UIApplicationStateActive) {
    dispatch_async(dispatch_get_main_queue(), ^{
      CanariHandOverCallsToPage(@"answered with the app already active");
    });
  }

  // Best-effort foreground: works when the app is unlocked/active contexts allow it; from the
  // lock screen the user lands in the app via the CallKit UI's app button instead.
  if (groupId.length > 0) {
    // NAVIGATION ONLY: the answer is the private file above, never a parameter of a link.
    NSString *link = CanariChatLink(groupId, @"");
    NSURL *url = link != nil ? [NSURL URLWithString:link] : nil;
    if (url != nil) {
      dispatch_async(dispatch_get_main_queue(), ^{
        [[UIApplication sharedApplication] openURL:url options:@{} completionHandler:nil];
      });
    }
  }
}

/// The user ended the call on the system UI, and the caller is told (`CanariSendCallDecline`: the
/// in-app Decline's hangup), so its ring ends at once instead of after its whole window. Calls are
/// 1:1 (calls.md, lot 1), so declining and ending the caller's ring are one act.
///
/// AN END AFTER THE ANSWER CANCELS THE ANSWER. The answer wrote `pending_call_accept.json` for the
/// webview; ended now, that file is removed (`CanariCancelPendingCallAccept`), or an unlock in the
/// next minutes would join a call the user hung up. Nothing can be held in the webview's memory yet:
/// the page is told of the file only at the handover (`CanariTellPageOfPendingCallAccept`, queued
/// behind the AnsweredElsewhere ends), so no End can follow a drain. The caller is told as for a
/// decline - this device never joined.
- (void)provider:(CXProvider *)provider performEndCallAction:(CXEndCallAction *)action {
  (void)provider;
  NSString *uuid = action.callUUID.UUIDString;
  // An answered call the handover already ended (its ringing entry gone) is still known here until
  // the page is told: an End landing in that window must cancel the answer, never let it join.
  NSDictionary *info = g_ringingCallInfo[uuid] ?: CanariAnsweredUntilTold()[uuid];
  NSString *callId = info[@"callId"] ?: @"";
  NSString *groupId = info[@"groupId"] ?: @"";
  BOOL answered = [info[@"answered"] boolValue];
  NSLog(@"[CanariCallKit] %@ call=%@%@", answered ? @"ended after the answer" : @"declined", callId,
        g_ringingCallInfo[uuid] == nil && info != nil ? @" (after the handover's end, before the tell)"
                                                      : @"");
  if (callId.length > 0) {
    [g_ringingCalls removeObjectForKey:callId];
  }
  [g_ringingCallInfo removeObjectForKey:uuid];
  [CanariAnsweredUntilTold() removeObjectForKey:uuid];
  [action fulfill];
  if (answered) {
    CanariCancelPendingCallAccept(callId);
  }
  if (info != nil) {
    UIApplication *app = [UIApplication sharedApplication];
    __block UIBackgroundTaskIdentifier task = UIBackgroundTaskInvalid;
    task = [app beginBackgroundTaskWithName:@"canari-call-decline"
                          expirationHandler:^{
                            NSLog(@"[CanariCallKit] decline call=%@ ran out of background time",
                                  callId);
                            [app endBackgroundTask:task];
                            task = UIBackgroundTaskInvalid;
                          }];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      CanariSendCallDecline(groupId, callId);
      dispatch_async(dispatch_get_main_queue(), ^{
        if (task != UIBackgroundTaskInvalid) {
          [app endBackgroundTask:task];
          task = UIBackgroundTaskInvalid;
        }
      });
    });
  }
}

@end

static CanariCallProviderDelegate *g_callProviderDelegate = nil;

/// Lazily creates the CXProvider (system call UI) shared by every ring.
static void CanariEnsureCallProvider(void) {
  if (g_callProvider != nil) {
    return;
  }
  g_ringingCalls = [NSMutableDictionary dictionary];
  g_ringingCallInfo = [NSMutableDictionary dictionary];
  CXProviderConfiguration *config = [[CXProviderConfiguration alloc] init];
  config.supportsVideo = YES;
  config.maximumCallGroups = 1;
  config.maximumCallsPerCallGroup = 1;
  config.supportedHandleTypes = [NSSet setWithObject:@(CXHandleTypeGeneric)];
  // Canari's own ring (owner, 2026-11-01): 25 s of the 5 s loop, rendered from
  // `soundPalette.RING_PHRASE` by tools/notification-sounds/render.mjs into gen/apple/CallSounds/
  // and bundled in the app's Resources (iosNotificationSounds.test.ts). CallKit repeats it. A name
  // the bundle lacks makes CallKit ring the system tone without a word, so the absence is logged.
  if ([[NSBundle mainBundle] pathForResource:@"canari_ring_callkit" ofType:@"wav"] != nil) {
    config.ringtoneSound = kCanariRingtoneSound;
    NSLog(@"[CanariCallKit] ringtone set to %@ (the Canari ring)", kCanariRingtoneSound);
  } else {
    NSLog(@"[CanariCallKit] ERROR %@ is not in the bundle - CallKit rings the system tone",
          kCanariRingtoneSound);
  }
  g_callProvider = [[CXProvider alloc] initWithConfiguration:config];
  g_callProviderDelegate = [[CanariCallProviderDelegate alloc] init];
  [g_callProvider setDelegate:g_callProviderDelegate queue:nil];
}

/// The caller's name for the CallKit screen, from THIS PHONE'S copy of names (`display_names.json`,
/// under the same owner rule as a mention, decision 6 of 2026-10-18), never from the push. A caller
/// the phone has never named shows the neutral "Canari call" - a person it shares no conversation
/// with is not somebody it should name.
///
/// Their nickname in the call's conversation (`groupId`) comes first (owner, 2026-11-14), as the call
/// screen in the app names them.
static NSString *CanariCallerDisplayName(NSString *callerId, NSString *groupId) {
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *nick =
      CanariConversationNicknameLookup(ctx.userId, NO, groupId ?: @"", @"[CALL_NAME]")(callerId);
  NSDictionary *names = nick != nil ? nil : CanariLoadMentionNames(ctx.userId.lowercaseString);
  id name = nick ?: (callerId.length > 0 ? names[callerId.lowercaseString] : nil);
  BOOL known = [name isKindOfClass:[NSString class]] && [(NSString *)name length] > 0;
  NSLog(@"[CanariCallKit] caller named=%d", known);
  return known ? (NSString *)name : CanariLocalized(@"notif.call.unknown_caller");
}

/// Reports an incoming call to CallKit (full-screen system ring). Deduped per callId (the VoIP
/// push and the FCM `call_ring` may both arrive); auto-ends as unanswered after 60s. A decrypted
/// MLS `call_invite` never comes here: the server's `call_ring` is the only ring.
///
/// The caller is named from this phone's own copy (`CanariCallerDisplayName`), never from the
/// frame: since the native ring shipped (2026-10-30) the `call_ring` FCM data carries ids only, and
/// one path naming the caller one way keeps the two rings of the same call identical.
static void CanariReportIncomingCall(NSString *groupId, NSString *callId, NSString *callerId,
                                     BOOL hasVideo) {
  if (callId.length == 0) {
    return;
  }
  // The switch is checked here, at the FCM `call_ring`'s ring: raising a system call UI for a
  // call the webview will refuse to join is worse than no ring at all.
  if (!kCanariCallsEnabled) {
    NSLog(@"[CanariCallKit] calls disabled - not reporting incoming call %@", callId);
    return;
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    CanariEnsureCallProvider();
    if (g_ringingCalls[callId] != nil) {
      NSLog(@"[CanariCallKit] call %@ already ringing - dedupe", callId);
      return;
    }
    NSUUID *uuid = [NSUUID UUID];
    g_ringingCalls[callId] = uuid;
    g_ringingCallInfo[uuid.UUIDString] = @{
      @"groupId" : groupId ?: @"",
      @"callId" : callId,
      @"callerId" : callerId ?: @"",
      @"hasVideo" : @(hasVideo),
    };

    CXCallUpdate *update = [[CXCallUpdate alloc] init];
    NSString *display = CanariCallerDisplayName(callerId, groupId);
    update.remoteHandle = [[CXHandle alloc] initWithType:CXHandleTypeGeneric value:display];
    update.localizedCallerName = display;
    update.hasVideo = hasVideo;
    update.supportsHolding = NO;
    update.supportsGrouping = NO;
    update.supportsUngrouping = NO;
    update.supportsDTMF = NO;

    [g_callProvider reportNewIncomingCallWithUUID:uuid
                                           update:update
                                       completion:^(NSError *_Nullable error) {
                                         if (error != nil) {
                                           NSLog(@"[CanariCallKit] report failed: %@",
                                                 CanariErrorReason(error));
                                           [g_ringingCalls removeObjectForKey:callId];
                                           [g_ringingCallInfo
                                               removeObjectForKey:uuid.UUIDString];
                                         } else {
                                           NSLog(@"[CanariCallKit] ringing call=%@ video=%d",
                                                 callId, hasVideo);
                                         }
                                       }];

    // Local ring timeout: CallKit has no built-in one. Only acts on a call still reported.
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kCallRingTimeoutSec * NSEC_PER_SEC),
                   dispatch_get_main_queue(), ^{
                     CanariEndCallKitCallAtRingDeadline(callId, uuid);
                   });
  });
}

/// Reports a VoIP-pushed call to CallKit, SYNCHRONOUSLY and on EVERY path (Apple's contract, see
/// `didReceiveIncomingPushWithPayload`). Must run on the main queue - the PushKit registry's.
///
/// - The ring ends at the SERVER'S answer deadline `ringUntilMs` (epoch ms, from the payload),
///   capped at `kCallRingTimeoutSec`: the window is the server's, so the phone does not keep ringing
///   for a call nobody can answer any more. A push that arrives past it (APNs held it while the phone
///   was off) is reported and ended at once - a flash, and the only thing Apple allows.
/// - A call already reported for `callId` (the FCM `call_ring` rang first) is reported AGAIN under the
///   same UUID: CallKit refuses it as a duplicate, which still honours the contract, and nothing
///   new rings.
/// - `hasVideo` is the call's media kind from the push (the server's `voipRingPayload`): CallKit
///   announces it and the answer's pending accept carries it, so the join opens the camera. A
///   payload without the key (a server older than this build) reads as audio.
static void CanariReportVoipCall(NSString *groupId, NSString *callId, NSString *callerId,
                                 BOOL hasVideo, long long ringUntilMs) {
  CanariEnsureCallProvider();
  if (!kCanariCallsEnabled) {
    // Unreachable by construction: the registry is installed only when the ring is compiled. The
    // report is still made, because the contract holds whatever this build believes.
    NSLog(@"[CanariCallKit] ERROR voip push on a build without the native ring - reported and ended");
    ringUntilMs = 0;
  } else if (CanariForegroundPageRings()) {
    // AN OPEN, SIGNED-IN APP ALREADY RINGS: the in-app overlay got the invite over the socket.
    // CallKit on top would ring the same call twice. Apple still requires the report, so it is
    // reported and ended at once - the past-deadline branch below, the one thing the contract allows.
    NSLog(@"[CanariCallKit] call=%@ voip push with the page holding the socket - the in-app overlay "
          @"rings; reported and ended",
          callId);
    ringUntilMs = 0;
  } else if (canari_ios_is_in_foreground()) {
    NSLog(@"[CanariCallKit] call=%@ voip push with the app in front and no socket (PIN gate) - "
          @"CallKit is the only ring",
          callId);
  }
  NSUUID *existing = g_ringingCalls[callId];
  NSUUID *uuid = existing ?: [NSUUID UUID];
  if (existing == nil) {
    g_ringingCalls[callId] = uuid;
    g_ringingCallInfo[uuid.UUIDString] = @{
      @"groupId" : groupId ?: @"",
      @"callId" : callId,
      @"callerId" : callerId ?: @"",
      @"hasVideo" : @(hasVideo),
    };
  }
  NSString *display = CanariCallerDisplayName(callerId, groupId);
  CXCallUpdate *update = [[CXCallUpdate alloc] init];
  update.remoteHandle = [[CXHandle alloc] initWithType:CXHandleTypeGeneric value:display];
  update.localizedCallerName = display;
  update.hasVideo = hasVideo;
  update.supportsHolding = NO;
  update.supportsGrouping = NO;
  update.supportsUngrouping = NO;
  update.supportsDTMF = NO;

  long long nowMs = (long long)([[NSDate date] timeIntervalSince1970] * 1000);
  long long remainingMs = ringUntilMs - nowMs;
  // A call NOT TO RING (deadline passed, or rung in-app) is ended INSIDE the report's completion:
  // ending it before CallKit has taken the report races the report itself.
  BOOL endAtOnce = remainingMs <= 0;
  [g_callProvider reportNewIncomingCallWithUUID:uuid
                                         update:update
                                     completion:^(NSError *_Nullable error) {
                                       if (error == nil) {
                                         NSLog(@"[CanariCallKit] %@ call=%@ video=%d (voip, %lld ms left)",
                                               endAtOnce ? @"reported" : @"ringing", callId,
                                               hasVideo, remainingMs);
                                       } else {
                                         NSLog(@"[CanariCallKit] voip report refused call=%@ "
                                               @"duplicate=%d: %@",
                                               callId, existing != nil, CanariErrorReason(error));
                                         if (existing == nil) {
                                           [g_ringingCalls removeObjectForKey:callId];
                                           [g_ringingCallInfo removeObjectForKey:uuid.UUIDString];
                                         }
                                       }
                                       if (endAtOnce) {
                                         NSLog(@"[CanariCallKit] call=%@ voip push not to ring "
                                               @"(deadline passed, or rung in-app) - reported and "
                                               @"ended",
                                               callId);
                                         CanariEndCallKitCall(callId, CXCallEndedReasonRemoteEnded);
                                       }
                                     }];
  if (endAtOnce) {
    return;  // the completion ends it
  }
  if (existing != nil) {
    return;  // the first report armed its own end
  }
  long long ringMs = MIN(remainingMs, kCallRingTimeoutSec * 1000);
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, ringMs * NSEC_PER_MSEC), dispatch_get_main_queue(),
                 ^{
                   CanariEndCallKitCallAtRingDeadline(callId, uuid);
                 });
}

/// Persists the PushKit VoIP token and re-registers it on the backend (voipToken column of the
/// device's push_token row) when a push context + secret already exist. Mirror of
/// CanariPersistFcmToken for the VoIP transport.
static void CanariPersistVoipToken(NSString *hexToken) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil || hexToken.length == 0) {
    return;
  }
  [hexToken writeToFile:[dir stringByAppendingPathComponent:kVoipTokenFileName]
             atomically:YES
               encoding:NSUTF8StringEncoding
                  error:nil];
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *secret = CanariRetrievePushSecret();
  if (ctx == nil || secret == nil) {
    NSLog(@"[CanariCallKit] voip token persisted, registration deferred (no ctx/secret yet)");
    return;
  }
  CanariRefreshTokenOnBackend(ctx, secret, @"voipToken", hexToken, kVoipTokenConfirmedFileName);
}

@interface CanariVoipPushDelegate : NSObject <PKPushRegistryDelegate>
@end

@implementation CanariVoipPushDelegate

- (void)pushRegistry:(PKPushRegistry *)registry
    didUpdatePushCredentials:(PKPushCredentials *)pushCredentials
                     forType:(PKPushType)type {
  (void)registry;
  (void)type;
  NSMutableString *hex = [NSMutableString stringWithCapacity:pushCredentials.token.length * 2];
  const unsigned char *bytes = (const unsigned char *)pushCredentials.token.bytes;
  for (NSUInteger i = 0; i < pushCredentials.token.length; i++) {
    [hex appendFormat:@"%02x", bytes[i]];
  }
  NSLog(@"[CanariCallKit] voip credentials updated (%lu bytes)",
        (unsigned long)pushCredentials.token.length);
  CanariPersistVoipToken(hex);
}

- (void)pushRegistry:(PKPushRegistry *)registry
    didInvalidatePushTokenForType:(PKPushType)type {
  (void)registry;
  (void)type;
  NSString *dir = CanariTauriDataDir();
  if (dir != nil) {
    [[NSFileManager defaultManager]
        removeItemAtPath:[dir stringByAppendingPathComponent:kVoipTokenFileName]
                   error:nil];
  }
  NSLog(@"[CanariCallKit] voip token invalidated");
}

/// Apple contract: EVERY VoIP push must report an incoming call before `completion` runs, or the
/// app is terminated (and eventually banned from VoIP pushes). So this handler reports on EVERY
/// path, synchronously (the registry's queue is the main queue): a ring for a live call rings, and a
/// stale or malformed push is reported and ended in the same breath.
///
/// The payload names nobody (`voipRingPayload` server-side, decision 6): the caller's name comes
/// from this phone's own copy (`CanariCallerDisplayName`).
- (void)pushRegistry:(PKPushRegistry *)registry
    didReceiveIncomingPushWithPayload:(PKPushPayload *)payload
                              forType:(PKPushType)type
                withCompletionHandler:(void (^)(void))completion {
  (void)registry;
  (void)type;
  NSDictionary *data = payload.dictionaryPayload;
  NSString *msgType = [data[@"type"] isKindOfClass:[NSString class]] ? data[@"type"] : @"";
  NSString *groupId = [data[@"groupId"] isKindOfClass:[NSString class]] ? data[@"groupId"] : @"";
  NSString *callId = [data[@"callId"] isKindOfClass:[NSString class]] ? data[@"callId"] : @"";
  NSString *callerId = [data[@"callerId"] isKindOfClass:[NSString class]] ? data[@"callerId"] : @"";
  long long ringUntilMs = [data[@"ringUntil"] isKindOfClass:[NSString class]]
                              ? [(NSString *)data[@"ringUntil"] longLongValue]
                              : 0;
  // A string "true" like the FCM data payload's; an absent key (an older server) is audio.
  BOOL hasVideo = [data[@"hasVideo"] isKindOfClass:[NSString class]] &&
                  [(NSString *)data[@"hasVideo"] isEqualToString:@"true"];
  NSLog(@"[CanariCallKit] voip push type=%@ call=%@ video=%d", msgType, callId, hasVideo);

  if (CanariPushSignedOut()) {
    // A SIGNED-OUT DEVICE RINGS FOR NOBODY. PushKit still requires every VoIP push to be reported
    // to CallKit, so a placeholder with no caller and no conversation is reported and ended at once
    // (deadline 0) - nothing of the account that signed out is shown.
    NSLog(@"[CanariCallKit] voip push type=%@ while signed out - reported and ended", msgType);
    CanariReportVoipCall(@"", [[NSUUID UUID] UUIDString], @"", NO, 0);
  } else if ([msgType isEqualToString:@"call_ring"] && callId.length > 0) {
    CanariReportVoipCall(groupId, callId, callerId, hasVideo, ringUntilMs);
  } else {
    // Contract keeper: an unexpected payload still reports a call, ended at once (deadline 0).
    NSLog(@"[CanariCallKit] ERROR unexpected voip payload type=%@ - reported and ended", msgType);
    NSString *bogusId = callId.length > 0 ? callId : [[NSUUID UUID] UUIDString];
    CanariReportVoipCall(groupId, bogusId, @"", NO, 0);
  }
  completion();
}

@end

static CanariVoipPushDelegate *g_voipPushDelegate = nil;

/// The page STARTED ringing `callIdC` itself (Rust `page_ring`, through the listener
/// `CanariCallKitSetup` registers). With the app ACTIVE, an unanswered CallKit ring of that call is
/// the second ring of one call - CallKit rang it while the page had no socket, then the unlock came
/// in time for the invite - and no activation follows to run the handover, so it is ended here, as
/// the handover would (`AnsweredElsewhere`: the page took it over). Tells nothing more: an answered
/// call is the handover's, and an inactive app is judged at its activation.
///
/// Called on the thread of the Tauri command, with an id valid for the call only: the id is copied
/// here, and the judgement made on the main queue, where every CallKit fact lives.
static void CanariPageStartedRinging(const char *callIdC) {
  if (callIdC == NULL) {
    NSLog(@"[CanariCallKit] ERROR the page started ringing a call with no id - nothing judged");
    return;
  }
  NSString *callId = [NSString stringWithUTF8String:callIdC];
  if (callId.length == 0) {
    return;
  }
  dispatch_async(dispatch_get_main_queue(), ^{
    NSUUID *uuid = g_ringingCalls[callId];
    if (uuid == nil) {
      return;  // CallKit does not ring it: the page's is the only ring
    }
    if ([UIApplication sharedApplication].applicationState != UIApplicationStateActive) {
      NSLog(@"[CanariCallKit] call=%@ rings in the page and in CallKit, app not active - judged at "
            @"its activation",
            callId);
      return;
    }
    if ([g_ringingCallInfo[uuid.UUIDString][@"answered"] boolValue]) {
      return;  // answered on CallKit: the handover owns it
    }
    NSLog(@"[CanariCallKit] call=%@ now rings in the active page - its unanswered CallKit ring is "
          @"ended",
          callId);
    CanariEndCallKitCall(callId, CXCallEndedReasonAnsweredElsewhere);
  });
}

/// Installs PushKit (VoIP credentials + pushes) and the app-active handover: once the app is
/// active the in-app call UI owns the experience, so any lingering CallKit session is closed.
static void CanariCallKitSetup(void) {
  CanariEnsureCallProvider();
  g_voipPushDelegate = [[CanariVoipPushDelegate alloc] init];
  g_voipRegistry = [[PKPushRegistry alloc] initWithQueue:dispatch_get_main_queue()];
  g_voipRegistry.delegate = g_voipPushDelegate;
  g_voipRegistry.desiredPushTypes = [NSSet setWithObject:PKPushTypeVoIP];

  [[NSNotificationCenter defaultCenter]
      addObserverForName:UIApplicationDidBecomeActiveNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                CanariHandOverCallsToPage(@"the app became active");
              }];
  // An app ALREADY active sees no activation: the page's own start of a ring is the other trigger.
  canari_ios_set_page_ringing_listener(CanariPageStartedRinging);
  NSLog(@"[CanariCallKit] PushKit registry + CallKit provider installed");
}

// A push's server `createdAt` as ms, 0 when absent or unreadable: a number of ms or ISO 8601 (the
// FCM data). An unreadable one is said: the name statement it dates is then refused by Rust
// (`no-server-time`). Twin of the extension's `serverInstantMs` and Android's `serverInstantOf`.
static int64_t CanariServerInstantMs(id raw) {
  if ([raw isKindOfClass:[NSNumber class]]) return MAX([(NSNumber *)raw longLongValue], 0);
  if (![raw isKindOfClass:[NSString class]] || [(NSString *)raw length] == 0) return 0;
  NSString *text = raw;
  NSScanner *scanner = [NSScanner scannerWithString:text];
  long long ms = 0;
  if ([scanner scanLongLong:&ms] && scanner.isAtEnd) return MAX(ms, 0);
  NSISO8601DateFormatter *fractional = [[NSISO8601DateFormatter alloc] init];
  fractional.formatOptions = NSISO8601DateFormatWithInternetDateTime | NSISO8601DateFormatWithFractionalSeconds;
  NSDate *date = [fractional dateFromString:text] ?: [[[NSISO8601DateFormatter alloc] init] dateFromString:text];
  if (date != nil) return MAX((int64_t)([date timeIntervalSince1970] * 1000.0), 0);
  NSLog(@"[CanariPush] CanariServerInstantMs: unreadable createdAt (%lu chars)", (unsigned long)text.length);
  return 0;
}

// The title of a push for a GROUP, or nil when the banner keeps "Conversation de groupe": the name
// the device holds for it, else `serverName` when the push still carries one (a server before sealed
// names slice C), else its other members' first names. Composed by Rust
// (`canari_native_unnamed_group_title`, the one native copy of the app's rule, the extension's too)
// from the copies in the app's data directory - `group_names.json`, and for the members the current
// tree the decrypt of `decrypted` caught up to with the copies CanariReadDisplayNames and
// CanariReadConversationNicknames read; nothing about it rode the push. A message this process
// could not open has no tree, but its group's name is still read. Every reason there is none is said
// here: Rust's own log reaches no logger on this path. Twin of the extension's `groupTitle` and
// Android's `CanariFirebaseMessagingService.groupTitle`.
static NSString *_Nullable CanariGroupTitle(NSString *groupId,
                                            CanariDecryptedMessage *_Nullable decrypted,
                                            NSString *serverName, NSString *cacheKey,
                                            int64_t serverAtMs,
                                            NSNumber *_Nullable declaredGroup) {
  NSString *members = @"";
  if (decrypted == nil) {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ unreadable message - no tree to name, only a name the device holds",
          groupId);
  } else if (decrypted.treeMembersJson == nil) {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ ERROR the decrypt answer named no tree members (%@) - only a name the device holds",
          groupId, decrypted.treeMembersError ?: @"absent"); // log-safe: Rust's MlsError text for an unreadable tree, no message content or name
  } else {
    members = decrypted.treeMembersJson;
  }
  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx == nil) {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ WARN no push context - the generic title", groupId);
    return nil;
  }
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ ERROR no data directory - the generic title", groupId);
    return nil;
  }
  char *raw = canari_native_unnamed_group_title(dir.UTF8String, ctx.userId.UTF8String,
                                                groupId.UTF8String,
                                                members.UTF8String,
                                                (ctx.locale ?: @"").UTF8String,
                                                cacheKey.UTF8String,
                                                (decrypted.nameStatementJson ?: @"").UTF8String,
                                                serverAtMs,
                                                declaredGroup == nil ? -1 : (declaredGroup.boolValue ? 1 : 0));
  if (raw == NULL) {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ ERROR the title call returned nothing - the generic title",
          groupId);
    return nil;
  }
  NSString *json = [NSString stringWithUTF8String:raw];
  canari_free_string(raw);
  NSData *jsonData = [json dataUsingEncoding:NSUTF8StringEncoding];
  id parsed = jsonData == nil ? nil : [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil];
  NSDictionary *answer = [parsed isKindOfClass:[NSDictionary class]] ? parsed : @{};
  id label = answer[@"label"];
  BOOL hasLabel = [label isKindOfClass:[NSString class]] && [(NSString *)label length] > 0;
  // The lesson is an outcome token, never a name; `learned` is the one that changes the copy.
  id lesson = answer[@"nameLesson"];
  if ([lesson isKindOfClass:[NSString class]] && [(NSString *)lesson length] > 0) {
    NSLog(@"[CanariPush] [GROUP_NAME_LEARN] group=%@ lesson=%@", groupId, lesson); // log-safe: nameLesson is a fixed Rust token, never a name
  }
  NSString *nameReason =
      [answer[@"nameReason"] isKindOfClass:[NSString class]] ? answer[@"nameReason"] : @"";
  if (hasLabel && [answer[@"source"] isEqual:@"sealed"]) {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ titled by the name the device holds", groupId);
    return label;
  }
  if (serverName.length > 0) {
    // Said ONCE per process per group: the line measures the drain until slice C.
    static NSMutableSet<NSString *> *legacyTitled = nil;
    static dispatch_once_t legacyOnce;
    dispatch_once(&legacyOnce, ^{
      legacyTitled = [NSMutableSet set];
    });
    BOOL firstTime = NO;
    @synchronized(legacyTitled) {
      firstTime = ![legacyTitled containsObject:groupId];
      [legacyTitled addObject:groupId];
    }
    if (firstTime)
      NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ [LEGACY] titled by the name the push carried - the device holds none (%@)",
            groupId, nameReason); // log-safe: nameReason is a fixed Rust token saying why the device copy is absent, never a name
    return serverName;
  }
  if (hasLabel) {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ titled by its members' first names", groupId);
    return label;
  }
  NSString *reason = [answer[@"reason"] isKindOfClass:[NSString class]] ? answer[@"reason"]
                                                                        : @"unreadable-answer";
  long unknown = [answer[@"unknown"] respondsToSelector:@selector(longValue)]
                     ? [answer[@"unknown"] longValue]
                     : 0;
  // A group of one, a member the phone has never named (added while the app was away), a phone that
  // never resolved a name, or a message with no tree to read: ordinary states. Anything else is a fault.
  if ([@[ @"alone", @"name-unknown", @"no-name-file", @"other-account", @"no-tree" ]
          containsObject:reason]) {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ no label (%@ unknown=%ld) - the generic title",
          groupId, reason, unknown);
  } else {
    NSLog(@"[CanariPush] [GROUP_LABEL] group=%@ ERROR no label (%@) - the generic title", groupId,
          reason);
  }
  return nil;
}

static void CanariHandleMlsMessage(NSDictionary *data) {
  NSString *groupId = [data[@"groupId"] isKindOfClass:[NSString class]] ? data[@"groupId"] : @"";
  NSString *groupName = [data[@"groupName"] isKindOfClass:[NSString class]] ? data[@"groupName"] : @"";
  NSString *senderName = [data[@"senderName"] isKindOfClass:[NSString class]] ? data[@"senderName"] : @"";
  NSString *senderId = [data[@"senderId"] isKindOfClass:[NSString class]] ? data[@"senderId"] : @"";
  NSString *queuedMessageId =
      [data[@"queuedMessageId"] isKindOfClass:[NSString class]] ? data[@"queuedMessageId"] : nil;
  NSString *inlineProto = [data[@"proto"] isKindOfClass:[NSString class]] ? data[@"proto"] : @"";
  // nil when the push did not say - see `CanariWriteFcmCache`. Swift twin: `NotificationService`.
  NSNumber *isGroup = [data[@"isGroup"] isKindOfClass:[NSString class]]
                          ? @([data[@"isGroup"] isEqualToString:@"true"])
                          : nil;
  // NO SILENT FRAME REACHES HERE: every one is sent `content-available` and handled by
  // `CanariHandleBackgroundFrame`, which never decrypts - an MLS load and the state lock to read a
  // frame whose only use is a dismissal was the cost the durable rule on silent frames forbids.

  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    CanariDecryptedMessage *decrypted = CanariTryDecrypt(queuedMessageId, groupId, senderId, inlineProto);
    int raceAttempt = 0;
    while (decrypted == nil && queuedMessageId.length > 0 && raceAttempt < kWelcomeRaceRetries) {
      raceAttempt++;
      usleep(kWelcomeRaceRetryDelayUs);
      decrypted = CanariTryDecrypt(queuedMessageId, groupId, senderId, inlineProto);
    }

    // Epoch gap: the direct decrypt failed. A frequent cause on a never-opened device is that a
    // device added to the group advanced the epoch (commit) that this device never applied in the
    // background (push decrypt is read-only). Attempt an in-memory commit catch-up (read-only,
    // mls.bin unchanged) to produce a real notification instead of the generic fallback.
    if (decrypted == nil && queuedMessageId.length > 0) {
      decrypted = CanariTryDecryptWithCommitCatchup(queuedMessageId, groupId, senderId, inlineProto);
    }

    // Call signaling over MLS (WP-XP-5, app running in background): never a message notification,
    // and NEVER A RING. The one native ring is the server's `call_ring` (VoIP or FCM), because only
    // the server applies calls_mode, the per-conversation permission, the video rule and blocks; a
    // decrypted invite rang past all four. Control: hangup/answered also ends an active CallKit ring.
    if (decrypted != nil && [decrypted.type isEqualToString:@"call_invite"]) {
      NSLog(@"[CanariPush] call_invite over MLS: not a ring - the server's call_ring is the only one");
      return;
    }
    if (decrypted != nil && [decrypted.type isEqualToString:@"call_control"]) {
      if (decrypted.callEnded && decrypted.callId.length > 0) {
        CanariEndCallKitCall(decrypted.callId, CXCallEndedReasonRemoteEnded);
      }
      NSLog(@"[CanariPush] call_control removed (ended=%d)", decrypted.callEnded);
      return;
    }

    // THE NAME THE BANNER GIVES THE SENDER: their nickname in THIS conversation, from the phone's
    // copy (owner, 2026-11-14), else the push's profile name. The cache row keeps the profile name.
    NSString *shownName =
        CanariConversationNicknameLookup(CanariLoadPushContext().userId, NO, groupId,
                                         @"[NOTIF_NAME]")(senderId)
            ?: senderName;
    // THE INSTALL'S CACHE KEY, READ ONCE FOR THIS PUSH: it seals the cache row and opens the
    // group's sealed name, so a missing key is said once, not once per reader.
    NSString *cacheKey = CanariRetrieveNativeCacheKey();
    // THE KIND, WHEN THE PUSH DID NOT SAY (a group row the server could not read): the device's own
    // copy answers, since it lists groups only. A server that knows no group name sends an empty
    // `groupName`, which on an undeclared kind read as a direct message and titled a renamed group
    // with its sender (backlog p2). Neither declared nor held: said at ERROR, the banner then keeps
    // the sender's title because nothing says it is a group. Twins: the extension's and Android's
    // `kindIsGroup`.
    NSString *heldName = isGroup == nil ? CanariHeldGroupName(groupId, @"[GROUP_KIND]", cacheKey) : nil;
    NSNumber *kindIsGroup = isGroup ?: (heldName != nil ? @YES : nil);
    if (isGroup == nil && kindIsGroup == nil) {
      NSLog(@"[CanariPush] [GROUP_KIND] group=%@ WARN the push declared no kind and the device holds no group name - titled as a direct message", groupId);
    }
    NSString *body = decrypted.text;
    if (body.length == 0) {
      if (queuedMessageId.length > 0) {
        CanariRunBackgroundCleanup();
        NSLog(@"[CanariPush] decrypt failed - cleanup pending db");
      }
      body = CanariBuildFallbackText(shownName, groupName, kindIsGroup);
    } else {
      CanariWriteFcmCache(groupId, senderId, senderName, groupName, isGroup, decrypted, cacheKey);
    }

    // A GROUP IS TITLED BY THE NAME THE DEVICE HOLDS (sealed names, slice B), for EVERY group push:
    // the one Rust rule reads the copy in the data directory, else a name the push still carries,
    // else the members' first names (owner, 2026-11-17).
    NSString *titleName = groupName;
    // A name statement in the plaintext is LEARNED into the device's copy by the title call
    // (2026-12-09), and the held-name shortcut yields to it - BUT NEVER FOR A PUSH THE SERVER DECLARED
    // A DM (isGroup false): a DM peer holds the same MLS keys and can send a rename frame, and a DM's
    // title is its peer's. Undeclared (nil) is a server fault (the row could not be read), rare, and healed at the next
    // WebView restatement, which drops any id it no longer lists.
    BOOL declaredDm = isGroup != nil && !isGroup.boolValue;
    BOOL learnsName = !declaredDm && decrypted.nameStatementJson.length > 0;
    if ((kindIsGroup != nil && kindIsGroup.boolValue) || learnsName) {
      titleName = (learnsName ? nil : heldName) ?: CanariGroupTitle(groupId, decrypted, groupName, cacheKey,
                               CanariServerInstantMs(data[@"createdAt"]), isGroup) ?: groupName;
    }

    dispatch_async(dispatch_get_main_queue(), ^{
      // MLS: the server cannot know who is mentioned, so the body scan inside decides. The
      // payload's `isGroup` decides the shape: an unnamed group is still a group.
      CanariShowMessageNotification(shownName, titleName, body, groupId, senderId, decrypted, NO,
                                    shownName, NO, YES, nil, kindIsGroup);
    });

    CanariPushContext *drainCtx = CanariLoadPushContext();
    if (drainCtx != nil) {
      int remaining = CanariDrainOutboxBackground(drainCtx, nil, nil, NULL);
      CanariMaybeNotifyPendingSync(remaining);
    }
  });
}

// --- Channel (community) message push --------------------------------------

// Generic body shown when a channel message cannot be decrypted (key missing or ciphertext omitted).
static NSString *CanariBuildChannelFallbackText(NSString *channelName) {
  return [NSString stringWithFormat:CanariLocalized(@"notif.channel.message"), channelName];
}

// Whether graine_seeds.json (in the App Group, written by the foreground and the extension, sealed
// under the install's native cache key) holds a Graine session - asked of Rust, which alone opens the file, so the seed never
// enters Objective-C.
//
// The mirror is BOUNDED to the newest sessions per channel, so a miss on an old session is
// expected and not a fault: the banner degrades to the generic body, the same outcome an
// oversized ciphertext already produces. An unreadable mirror reads as a miss, and says so.
static BOOL CanariGraineSeedHeld(NSString *channelId, NSString *sessionId) {
  if (sessionId.length == 0) {
    return NO;
  }
  NSString *dir = CanariAppGroupPath();
  if (dir == nil) {
    NSLog(@"[CanariPush] graineSeedHeld: ERROR the App Group is unavailable channel=%@", channelId);
    return NO;
  }
  int32_t held = canari_native_graine_seed_held(dir.UTF8String,
                                                CanariRetrieveNativeCacheKey().UTF8String,
                                                channelId.UTF8String, sessionId.UTF8String);
  if (held < 0) {
    NSLog(@"[CanariPush] graineSeedHeld: ERROR the seed mirror is unreadable channel=%@", channelId);
  }
  return held == 1;
}

/// Whether a push's data is a REACTION: it rides on `social` without being one (see the Android
/// service and notify-reaction in chat-delivery-service). The wire type stays `social` so clients
/// predating it render it instead of dropping it into the MLS ladder; the discriminator is a separate
/// field. ONE reading, wherever a reaction's data is told apart (`CanariHandleFcmData`).
static BOOL CanariIsReactionData(NSDictionary *_Nullable data) {
  return [data[@"type"] isKindOfClass:[NSString class]] &&
         [(NSString *)data[@"type"] isEqualToString:@"social"] &&
         [data[@"reaction"] isKindOfClass:[NSString class]] &&
         [(NSString *)data[@"reaction"] isEqualToString:@"true"];
}

/**
 * The community and salon names this phone holds for the salon `channelId` (`channel_names.json` in
 * the app's data directory, sealed, restated by the WebView; Rust's `channel_names_answer`), or NO
 * when it holds none. Called only for a push that carries no names (sealed community state, E2c), so
 * a miss is a defect upstream and is said at WARN with the fixed Rust token. `workspace` is empty
 * for a community with no usable name (the title is then `#<salon>`). Twins: the extension's
 * `heldChannelNames`, Android's `CanariFirebaseMessagingService.heldChannelNames`.
 */
static BOOL CanariHeldChannelNames(NSString *channelId, NSString **workspace, NSString **channel) {
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *dir = CanariTauriDataDir();
  if (ctx == nil || dir == nil) {
    NSLog(@"[CanariPush] [CHANNEL_NAMES] channel=%@ WARN no push context or data directory - the push named nothing",
          channelId);
    return NO;
  }
  char *raw = canari_native_channel_names(dir.UTF8String, ctx.userId.UTF8String,
                                          channelId.UTF8String,
                                          CanariRetrieveNativeCacheKey().UTF8String);
  if (raw == NULL) {
    NSLog(@"[CanariPush] [CHANNEL_NAMES] channel=%@ ERROR the names call returned nothing", channelId);
    return NO;
  }
  NSString *json = [NSString stringWithUTF8String:raw];
  canari_free_string(raw);
  NSData *jsonData = [json dataUsingEncoding:NSUTF8StringEncoding];
  id parsed = jsonData == nil ? nil : [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil];
  NSDictionary *answer = [parsed isKindOfClass:[NSDictionary class]] ? parsed : @{};
  id held = answer[@"channel"];
  if ([answer[@"title"] isKindOfClass:[NSString class]] && [held isKindOfClass:[NSString class]] &&
      [(NSString *)held length] > 0) {
    id community = answer[@"workspace"];
    *workspace = [community isKindOfClass:[NSString class]] ? community : @"";
    *channel = held;
    NSLog(@"[CanariPush] [CHANNEL_NAMES] channel=%@ named by the names the device holds", channelId);
    return YES;
  }
  NSString *reason = [answer[@"reason"] isKindOfClass:[NSString class]] ? answer[@"reason"] : @"";
  NSLog(@"[CanariPush] [CHANNEL_NAMES] channel=%@ WARN the push named nothing and no name is held (%@)",
        channelId, reason); // log-safe: reason is a fixed Rust token saying why the device copy is absent, never a name
  return NO;
}

// Decrypts a community-channel push sealed under a Graine session (AES-256-GCM, not MLS) and shows
// a notification. The seed is read from graine_seeds.json and the message key derived from it in
// Rust; the inline ciphertext is decrypted natively so the plaintext never transits FCM. Falls back
// to a generic body when the seed is missing (session older than the bounded mirror, or a salon not
// yet hydrated) or the ciphertext was omitted server-side. Mirror of Android handleChannelMessage.
static void CanariHandleChannelMessage(NSDictionary *data) {
  NSString *channelId =
      [data[@"channelId"] isKindOfClass:[NSString class]] ? data[@"channelId"] : @"";
  // The default when the server could not name the salon is a WORD, so it comes from the table like
  // every other sentence here. Android twin: R.string.notif_channel_unnamed.
  NSString *payloadChannel = ([data[@"channelName"] isKindOfClass:[NSString class]] &&
                              [(NSString *)data[@"channelName"] length] > 0)
                                 ? data[@"channelName"]
                                 : nil;
  NSString *payloadWorkspace = ([data[@"workspaceName"] isKindOfClass:[NSString class]] &&
                                [(NSString *)data[@"workspaceName"] length] > 0)
                                   ? data[@"workspaceName"]
                                   : nil;
  // THE NAMES COME FROM THE PAYLOAD WHEN IT CARRIES THEM (a server that still composes), and ONLY
  // WHEN IT CARRIES NONE from this phone's own sealed copy (sealed community state, E2c). Android
  // twin: `postChannelNotification`.
  NSString *heldWorkspace = nil;
  NSString *heldChannel = nil;
  if (payloadChannel == nil && payloadWorkspace == nil && channelId.length > 0) {
    CanariHeldChannelNames(channelId, &heldWorkspace, &heldChannel);
  }
  NSString *channelName = payloadChannel ?: heldChannel ?: CanariLocalized(@"notif.channel.unnamed");
  NSString *workspaceName = payloadWorkspace ?: heldWorkspace ?: @"";
  NSString *sessionId =
      [data[@"senderSessionId"] isKindOfClass:[NSString class]] ? data[@"senderSessionId"] : @"";
  // An index of 0 is the first message of every session, so "absent" is carried by the STRING
  // being empty and never by the number being zero.
  NSString *messageIndexStr =
      [data[@"messageIndex"] isKindOfClass:[NSString class]] ? data[@"messageIndex"] : @"";
  NSString *ciphertext =
      [data[@"ciphertext"] isKindOfClass:[NSString class]] ? data[@"ciphertext"] : @"";
  NSString *nonce = [data[@"nonce"] isKindOfClass:[NSString class]] ? data[@"nonce"] : @"";
  NSString *senderId = [data[@"senderId"] isKindOfClass:[NSString class]] ? data[@"senderId"] : @"";
  // Stated by the server (per recipient, from the sender's cleartext mentionedUserIds) rather than
  // scanned out of the body - the only answer that survives a ciphertext too large to inline.
  BOOL mentionsMe = [data[@"mentioned"] isKindOfClass:[NSString class]] &&
                    [(NSString *)data[@"mentioned"] isEqualToString:@"true"];
  if (channelId.length == 0) {
    NSLog(@"[CanariPush] handleChannelMessage: channelId missing - abort");
    return;
  }
  // The app addresses channels as `channel_<uuid>`; use it for the deep link + stable notif id.
  NSString *conversationId = [NSString stringWithFormat:@"channel_%@", channelId];

  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSString *body = nil;
    // Whether the open PROVED the author (`authorProven`: a v2 session's minter and signature
    // checked). A v1 row opens for whoever the push names, so its author is never named.
    BOOL authorProven = NO;
    BOOL seedHeld = (ciphertext.length > 0 && nonce.length > 0 && messageIndexStr.length > 0) &&
                    CanariGraineSeedHeld(channelId, sessionId);
    if (seedHeld) {
      // Rust reads the session from the mirror itself and applies the floor and, under a v2
      // session, the author, the signature and the AAD (channel-encryption section 21.5).
      // `seedHeld` above only says whether the mirror holds it.
      NSString *signature =
          [data[@"signature"] isKindOfClass:[NSString class]] ? data[@"signature"] : @"";
      NSString *dir = CanariAppGroupPath();
      // The app language Rust words its own sentences in; "" when none was mirrored.
      NSString *locale = CanariLoadPushContext().locale ?: @"";
      char *jsonPtr =
          dir == nil ? nil
                     : canari_native_open_graine_push(
                           dir.UTF8String, CanariRetrieveNativeCacheKey().UTF8String,
                           channelId.UTF8String, sessionId.UTF8String,
                           (uint32_t)[messageIndexStr intValue], senderId.UTF8String,
                           nonce.UTF8String, ciphertext.UTF8String, signature.UTF8String,
                           locale.UTF8String);
      if (jsonPtr != nil) {
        NSString *jsonStr = [NSString stringWithUTF8String:jsonPtr];
        canari_free_string(jsonPtr);
        NSData *jsonData = [jsonStr dataUsingEncoding:NSUTF8StringEncoding];
        id json = jsonData != nil
                      ? [NSJSONSerialization JSONObjectWithData:jsonData options:0 error:nil]
                      : nil;
        if ([json isKindOfClass:[NSDictionary class]] &&
            [((NSDictionary *)json)[@"ok"] boolValue]) {
          NSString *text = [((NSDictionary *)json)[@"text"] isKindOfClass:[NSString class]]
                               ? ((NSDictionary *)json)[@"text"]
                               : @"";
          if (text.length > 200) {
            text = [text substringToIndex:200];
          }
          body = text.length > 0 ? text : nil;
          id proven = ((NSDictionary *)json)[@"authorProven"];
          // ONLY THE JSON LITERAL `true`: a JSON `1` is an NSNumber whose `boolValue` is YES too,
          // so the CFBoolean type is the test - as in the NSE (`isJSONTrue`) and on Android.
          authorProven = body != nil && [proven isKindOfClass:[NSNumber class]] &&
                         CFGetTypeID((__bridge CFTypeRef)proven) == CFBooleanGetTypeID() &&
                         [proven boolValue];
        } else {
          id reason = [json isKindOfClass:[NSDictionary class]] ? ((NSDictionary *)json)[@"reason"]
                                                                  : nil;
          NSLog(@"[CanariPush] handleChannelMessage: decrypt ok=false reason=%@ channel=%@",
                [reason isKindOfClass:[NSString class]] ? reason : @"none", channelId);
        }
      }
    } else {
      NSLog(@"[CanariPush] handleChannelMessage: no key/ciphertext - generic notification "
            @"channel=%@",
            channelId);
    }
    // THE AUTHOR AND THE MENTION ARE THE SERVER'S WORDS until the open proves them, so a blind
    // banner draws neither: no face, no mention route. Android twin: `ChannelBannerAttribution`.
    BOOL showsMessage = body.length > 0;
    NSString *shownSenderId = showsMessage ? senderId : @"";
    BOOL shownMentionsMe = showsMessage && mentionsMe;
    if (!showsMessage) {
      body = CanariBuildChannelFallbackText(channelName);
      if (senderId.length > 0 || mentionsMe) {
        NSLog(@"[CanariPush] handleChannelMessage: blind banner -> no author, no mention "
              @"(server named sender=%@ mentioned=%d) channel=%@",
              senderId.length > 8 ? [senderId substringToIndex:8] : senderId, mentionsMe, channelId);
      }
    }

    // `<Communaute> - #<salon>`: a salon name alone is ambiguous, two communities may both have a
    // `#general`. Degrades to the salon alone when the server could not name the workspace. The
    // same format is spelled by the social-service alert title, the Kotlin service and the iOS
    // extension; `channelPushFields.test.ts` holds the four together.
    NSString *displayName = workspaceName.length > 0
                                ? [NSString stringWithFormat:@"%@ - #%@", workspaceName, channelName]
                                : [NSString stringWithFormat:@"#%@", channelName];
    // THE SPEAKER, NAMED FROM THE PHONE'S OWN COPY ONCE THE OPEN PROVED WHO IT IS - see
    // `CanariSalonSpeaker`. Until 2026-11-01 the salon stood in as the "sender": no author named,
    // and the SALON's letter drawn as a face (the defect the owner read on Android `v1.6.0`).
    NSString *initialsName = @"";
    CanariNameBook *names = [[CanariNameBook alloc] initWithUserId:CanariLoadPushContext().userId];
    NSString *speaker = CanariSalonSpeaker(
        showsMessage, authorProven, shownSenderId, names,
        CanariConversationNicknameLookup(CanariLoadPushContext().userId, YES, channelId,
                                         @"[SALON_AUTHOR]"),
        channelId, &initialsName);
    // THE NAMES' REASON IS SAID ONCE PER BANNER. When the speaker rule read the file, its line
    // already carries the reason; when it did not (a v1 row, a push naming nobody, a blind banner),
    // the author line or the tokens are the first reader, and they say it - never twice.
    if (!names.hasRead) {
      names.onFirstRead = ^(NSString *_Nullable unusable) {
        CanariLogSalonNamesUnusable(unusable, channelId);
      };
    }
    // A FACE, AND A NAME IN THE MENTION LINE, ONLY FOR A NAMED SPEAKER: a photo beside "Someone"
    // would name them by the back door, and a v1 author is only the server's claim.
    NSString *speakerId = initialsName.length > 0 ? shownSenderId : @"";
    dispatch_async(dispatch_get_main_queue(), ^{
      // An opened line has a speaker and the salon is the group: the subtitle names them, as an MLS
      // group does. A blind banner keeps the salon as its title alone. No media thumbnail for
      // channels (WP-XP-3 is MLS DM/group only) -> pass nil.
      // The last `nil`: group or DM is NOT declared, because a blind banner passes the salon as
      // its SENDER and no group name, titled with the salon alone - the name rule keeps that.
      CanariShowMessageNotification(speaker ?: displayName, speaker != nil ? displayName : @"", body,
                                    conversationId, speakerId, nil, shownMentionsMe,
                                    initialsName, YES, NO, names, nil);
    });
  });
}

/// The threads of the two local notifications `CanariHandleFcmData` posts even in the foreground
/// (`showsWhileForeground`). `CanariOwnLocalPresentation` presents exactly these while in front, so
/// the poster and the presentation read ONE pair of names.
static NSString *const kCanariThreadSocial = @"canari_social";
static NSString *const kCanariThreadForms = @"canari_forms";

/**
 * Handles an ALERT frame's data while the app process runs: `willPresentNotification` (foreground)
 * only - a tap is not an arrival (`didReceiveNotificationResponse`). A silent frame never comes here - `CanariHandleBackgroundFrame` owns those - so the
 * `isWelcome` and `process_queue` branches below, which only a silent frame carries, are reached by
 * nothing on iOS today (docs/wiki/backlog.md). The `welcome_request_pending` branch was the same and
 * was deleted on 2026-10-22: it merged its add into `mls.bin` before the server answered, which
 * Android stopped doing that day; a background re-add on iOS waits for the background-join row fix.
 */
static void CanariHandleFcmData(NSDictionary *data) {
  if (data.count == 0) {
    return;
  }
  NSString *msgType = [data[@"type"] isKindOfClass:[NSString class]] ? data[@"type"] : @"";

  NSLog(@"[CanariPush] onMessage type=%@ action=%@ groupId=%@", msgType, data[@"action"],
        data[@"groupId"]);
  // The process runs: the blank rows the extension left for withheld trends go now.
  CanariRemoveWithheldTrendNotifications();

  // A SIGNED-OUT DEVICE ACTS ON NOTHING. No account owns this install's pushes until the next
  // registration is answered (`push_registration.rs`); a push still reaching it was sent before the
  // server ended the session's registration, and acting on it would act as the account that left.
  if (CanariPushSignedOut()) {
    NSLog(@"[CanariPush] dropped type=%@ - this device is signed out, no account owns its pushes",
          msgType);
    return;
  }

  // `call_ring_end` is a background frame (calls.service), so `CanariHandleBackgroundFrame` owns it.
  // `call_ring` normally arrives as an APNs VoIP push (PushKit path); a legacy-registered device
  // (no voipToken yet) receives it via FCM instead. A page in front holding the socket rings
  // in-app -> skip; at the PIN gate it holds none, and CallKit is the only ring.
  if ([msgType isEqualToString:@"call_ring"]) {
    if (CanariForegroundPageRings()) {
      NSLog(@"[CanariPush] call_ring with the page holding the socket - the in-app overlay rings");
      return;
    }
    NSString *groupId = [data[@"groupId"] isKindOfClass:[NSString class]] ? data[@"groupId"] : @"";
    NSString *callId = [data[@"callId"] isKindOfClass:[NSString class]] ? data[@"callId"] : @"";
    // Ids only, as the VoIP push (decision 6): the name is this phone's to give.
    NSString *callerId = [data[@"callerId"] isKindOfClass:[NSString class]] ? data[@"callerId"] : @"";
    if (callId.length > 0) {
      CanariReportIncomingCall(groupId, callId, callerId,
                               [data[@"hasVideo"] isEqualToString:@"true"]);
    }
    return;
  }

  // A REACTION RIDES ON `social` WITHOUT BEING ONE (`CanariIsReactionData`).
  BOOL isReaction = CanariIsReactionData(data);

  // The `social` exemption below does not extend to a reaction: it is drawn INTO the conversation's
  // own notification, and posting one over a conversation being read is noise - the bubble on screen
  // already carries it, delivered by the WebSocket.
  BOOL showsWhileForeground =
      [msgType isEqualToString:@"form_reminder"] || ([msgType isEqualToString:@"social"] && !isReaction);
  if (canari_ios_is_in_foreground() && !showsWhileForeground) {
    NSLog(@"[CanariPush] foreground actif - skip background MLS");
    return;
  }

  if ([data[@"isWelcome"] isEqualToString:@"true"]) {
    NSString *groupId = [data[@"groupId"] isKindOfClass:[NSString class]] ? data[@"groupId"] : @"";
    NSString *queuedMessageId =
        [data[@"queuedMessageId"] isKindOfClass:[NSString class]] ? data[@"queuedMessageId"] : nil;
    NSString *inlineProto = [data[@"proto"] isKindOfClass:[NSString class]] ? data[@"proto"] : @"";
    if (groupId.length == 0) {
      NSLog(@"[CanariPush] isWelcome: groupId missing");
      return;
    }
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      CanariProcessReceivedWelcomeBackground(groupId, queuedMessageId, inlineProto);
    });
    return;
  }

  // A reaction to one of MY messages. The push carries an id, an emoji and who reacted - never the
  // message, which this device holds already, being its author's. It used to carry 80 characters of
  // the decrypted text, put there by the reacting client and turned into a sentence by the server,
  // so conversation plaintext crossed our server, Google and Apple on every reaction.
  //
  // It leaves through the notification primitive rather than the `social` one, with `groupId` passed
  // as nil ON PURPOSE: that argument is what attaches the reply / mark-as-read category, and neither
  // means anything against a reaction. The stable id and the conversation thread are passed
  // separately, so the reaction still lands IN the conversation's notification and still replaces
  // itself instead of stacking a new one for ever - which is the defect being fixed.
  if (isReaction) {
    NSString *groupId = [data[@"groupId"] isKindOfClass:[NSString class]] ? data[@"groupId"] : @"";
    if (groupId.length == 0) {
      NSLog(@"[CanariPush] reaction without groupId - dropped, nothing to attach it to");
      return;
    }
    NSString *emoji = [data[@"emoji"] isKindOfClass:[NSString class]] ? data[@"emoji"] : @"";
    NSString *actorId = [data[@"senderId"] isKindOfClass:[NSString class]] ? data[@"senderId"] : @"";

    NSString *attachmentPath = nil;
    CanariPushContext *ctx = CanariLoadPushContext();
    // The actor's nickname in that conversation first (owner, 2026-11-14), else the push's title.
    NSString *actorName =
        CanariConversationNicknameLookup(ctx.userId, NO, groupId, @"[REACTION_NAME]")(actorId)
            ?: ([data[@"title"] isKindOfClass:[NSString class]] ? data[@"title"] : @"Canari");
    if (ctx != nil && actorId.length > 0) {
      attachmentPath = CanariFetchAvatar(ctx, actorId);
    }
    if (attachmentPath == nil) {
      attachmentPath = CanariInitialsImagePath(actorName);
    }

    NSString *deepLink = CanariChatLink(groupId, @"") ?: @"fr.emse.canari://chat";
    NSLog(@"[CanariPush] reaction group=%@ actor=%@", groupId, actorId);
    CanariShowLocalNotification(actorName, CanariReactionBody(emoji), deepLink, groupId,
                                CanariStableNotifId(groupId), attachmentPath, nil, NO, nil, 0,
                                kCanariSoundReaction);
    return;
  }

  if ([msgType isEqualToString:@"social"] || [msgType isEqualToString:@"form_reminder"]) {
    // A campus trend for a post this device already displayed shows nothing (owner, 2026-11-24).
    if (CanariWithholdsSeenTrend(data)) return;
    NSString *title = @"Canari";
    NSString *body = @"";
    // The sentence is written HERE, in the language chosen inside Canari; the server sends no
    // wording of its own since the floor reached 1.12.4, so a payload that composes nothing shows
    // the app name alone (CanariComposeServerNotification logs it).
    CanariComposeServerNotification(data, &title, &body);
    NSString *postId = [data[@"postId"] isKindOfClass:[NSString class]] ? data[@"postId"] : @"";
    NSString *formId = [data[@"formId"] isKindOfClass:[NSString class]] ? data[@"formId"] : @"";
    NSString *deepLink = @"fr.emse.canari://posts";
    if ([data[@"deepLink"] isKindOfClass:[NSString class]] && [(NSString *)data[@"deepLink"] length] > 0) {
      deepLink = data[@"deepLink"];
    } else if (postId.length > 0) {
      deepLink = [NSString stringWithFormat:@"fr.emse.canari://post/%@", postId];
    } else if (formId.length > 0) {
      deepLink = [NSString stringWithFormat:@"fr.emse.canari://form/%@", formId];
    }
    NSString *thread =
        [msgType isEqualToString:@"form_reminder"] ? kCanariThreadForms : kCanariThreadSocial;
    // ONE LIVE NOTIFICATION PER POST (owner, 2026-11-14): a comment or a reaction on MY post carries
    // the server's `collapseId`, the identifier APNs files the remote push under, so this twin and
    // the remote pushes replace each other; `quiet` is the update the server decided must not ring.
    NSString *collapseId =
        [data[@"collapseId"] isKindOfClass:[NSString class]] ? data[@"collapseId"] : @"";
    BOOL quiet = collapseId.length > 0 && [data[@"quiet"] isKindOfClass:[NSString class]] &&
                 [(NSString *)data[@"quiet"] isEqualToString:@"true"];
    // The house sound of the kind, chosen as `push-payload.ts` `internalApnsSound` chooses it: a form
    // or booking notice `confirm`, a comment (it names its `commentId`) `comment`, a new post or
    // repost `post`, a reaction to a post, a follower or a trend `social` (owner, 2026-12-13),
    // anything else NO sound (the empty string), as Android's silent `canari_social` channel.
    NSString *contentKey =
        [data[@"contentKey"] isKindOfClass:[NSString class]] ? data[@"contentKey"] : @"";
    NSString *commentId =
        [data[@"commentId"] isKindOfClass:[NSString class]] ? data[@"commentId"] : @"";
    NSString *houseSound = @"";
    if ([msgType isEqualToString:@"form_reminder"]) {
      houseSound = kCanariSoundConfirm;
    } else if (commentId.length > 0) {
      houseSound = kCanariSoundComment;
    } else if ([CanariPostSoundContentKeys() containsObject:contentKey]) {
      houseSound = kCanariSoundPost;
    } else if ([CanariSocialSoundContentKeys() containsObject:contentKey]) {
      houseSound = kCanariSoundSocial;
    }
    NSLog(@"[CanariPush] social sound named=%d", (int)(houseSound.length > 0));
    CanariPostLocalNotification(title, body, deepLink, thread, 0, nil, nil, NO, nil, 0, houseSound,
                                collapseId.length > 0 ? collapseId : nil, quiet);
    return;
  }

  // Community (channel) encrypted message: AES-256-GCM under a Graine session, seed looked up in
  // graine_seeds.json. Not MLS: no mls.bin, no state lock - decryption is stateless and read-only.
  if ([msgType isEqualToString:@"channel"]) {
    NSLog(@"[CanariPush] type=channel channelId=%@ - notification channel background",
          data[@"channelId"]);
    CanariHandleChannelMessage(data);
    return;
  }

  // `channel_read` is a background frame: `CanariHandleBackgroundFrame` clears it.

  if ([data[@"action"] isEqualToString:@"process_queue"]) {
    NSLog(@"[CanariPush] action=process_queue - cleanup pending db");
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      CanariRunBackgroundCleanup();
    });
    if (data[@"groupId"] == nil) {
      return;
    }
  }

  CanariHandleMlsMessage(data);
}

void CanariPushCancelMessageNotifications(void) {
  // OPENING THE APP REMOVES NO CONVERSATION BANNER (owner, 2026-11-21: "N'effacer que les lues"):
  // a banner goes with ITS conversation - opened here (`CanariConversationNotifications`), read on
  // another device or answered (`CanariCancelConversationNotification`), or ended. What the open app
  // takes over is the ring alert of an incoming call (the in-app overlay rings now); a delivered
  // alert names its call in `userInfo`, which no chat banner carries. The badge is recomputed from
  // what remains, never zeroed.
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  [center getDeliveredNotificationsWithCompletionHandler:^(
              NSArray<UNNotification *> *_Nonnull notifications) {
    NSMutableArray<NSString *> *ids = [NSMutableArray array];
    // The pending-sync notice (`canari-<kPendingSyncNotifId>`) goes with the rings, as Android
    // retires OUTBOX_NUDGE_NOTIF_ID: it only asks to open the app, which satisfies it.
    NSString *pendingSyncId = [NSString stringWithFormat:@"canari-%d", kPendingSyncNotifId];
    for (UNNotification *n in notifications) {
      if (n.request.content.userInfo[@"canariCallId"] != nil ||
          [n.request.identifier isEqualToString:pendingSyncId]) {
        [ids addObject:n.request.identifier];
      }
    }
    if (ids.count > 0) {
      [center removeDeliveredNotificationsWithIdentifiers:ids];
      NSLog(@"[CanariPush] activation: %lu ring alert(s) or open-the-app notice(s) removed",
            (unsigned long)ids.count);
    }
    CanariSetBadgeCount(CanariCountUnreadConversations(notifications, [NSSet setWithArray:ids]));
  }];
}

/** Strips APNs `aps` and Firebase metadata keys; keeps flat string data fields. */
static NSDictionary *_Nullable CanariFcmDataFromUserInfo(NSDictionary *userInfo) {
  if (userInfo.count == 0) {
    return nil;
  }
  NSMutableDictionary *data = [NSMutableDictionary dictionary];
  [userInfo enumerateKeysAndObjectsUsingBlock:^(id key, id obj, __unused BOOL *stop) {
    if (![key isKindOfClass:[NSString class]]) {
      return;
    }
    NSString *k = (NSString *)key;
    if ([k isEqualToString:@"aps"]) {
      return;
    }
    if ([k hasPrefix:@"gcm."] || [k hasPrefix:@"google."]) {
      return;
    }
    if ([obj isKindOfClass:[NSString class]]) {
      data[k] = obj;
    } else if ([obj isKindOfClass:[NSNumber class]]) {
      data[k] = [(NSNumber *)obj stringValue];
    }
  }];
  return data.count > 0 ? data : nil;
}

/**
 * Firebase 12+ no longer delivers data via `messaging:didReceiveMessage:`.
 * All FCM/APNs payloads arrive as `userInfo` on the app or notification delegate.
 */
static void CanariPushProcessRemoteNotificationUserInfo(NSDictionary *userInfo) {
  NSDictionary *data = CanariFcmDataFromUserInfo(userInfo);
  if (data == nil) {
    return;
  }
#if __has_include(<FirebaseMessaging/FirebaseMessaging.h>)
  [[FIRMessaging messaging] appDidReceiveMessage:userInfo];
#endif
  CanariHandleFcmData(data);
}

// --- Silent (`content-available`) frames, handed to us by hand ---------------------------------
//
// WHY THIS IS ADDED RATHER THAN SWIZZLED. A silent frame reaches an app only through
// `application:didReceiveRemoteNotification:fetchCompletionHandler:`. wry's delegate does not
// implement it and Firebase's proxy, which would have, found no delegate at configure time (the APNs
// token hook below has the measurement). The old hook only REPLACED an existing method, so it was
// never installed: `remote notification hook NOT installed` on every launch of the iPhone 12 bench
// (2026-10-14/15), and no `channel_read` dismissal ever ran on iOS. `class_replaceMethod` ADDS the
// method when absent and chains to it when a later wry starts implementing it - the token hook's
// technique, for the same reason.
//
// WHAT IT CHANGES: Canari code now RUNS on every silent frame iOS hands the process, foreground,
// backgrounded, or launched in the background for it (the `remote-notification` background mode was
// already declared, so whether iOS wakes the process is not what this decides - what runs is).
// So what such a frame may DO is an allowlist (`CanariHandleBackgroundFrame`), never "whatever
// `CanariHandleFcmData` does": that function also joins groups and answers Welcome requests, MLS
// writes no iPhone has ever run in the background, and the Android twin of that join is the
// conversation-row defect still open in docs/wiki/backlog.md.

typedef void (^CanariRemoteNotifCompletion)(UIBackgroundFetchResult);
static void (*CanariOrigDidReceiveRemoteNotification)(id, SEL, UIApplication *, NSDictionary *,
                                                      CanariRemoteNotifCompletion) = NULL;

/**
 * Whether an APNs payload is a SILENT frame: `content-available` and nothing to draw.
 *
 * Decided on the payload's own `aps`, which the server builds per kind (`buildApnsRequest`,
 * `buildInternalApnsRequest`): a silent frame is `{content-available: 1}` and nothing else, an alert
 * is `{mutable-content: 1, alert: ...}` and never `content-available`. An alert belongs to the
 * extension (killed or background) and `willPresentNotification` (foreground), so handling one here
 * too would draw it twice.
 */
static BOOL CanariIsSilentFrame(NSDictionary *userInfo) {
  NSDictionary *aps = [userInfo[@"aps"] isKindOfClass:[NSDictionary class]] ? userInfo[@"aps"] : nil;
  id available = aps[@"content-available"];
  BOOL wakes = [available respondsToSelector:@selector(intValue)] && [available intValue] == 1;
  return wakes && aps[@"alert"] == nil;
}

/// Defined after `CanariHandleBackgroundFrame`, which it hands the fetched frame to.
static void CanariHandleWakeBackgroundFrame(NSDictionary *data,
                                            void (^done)(UIBackgroundFetchResult));

/**
 * THE PERIODIC MAIL CHECK (iOS path A, owner 2026-11-29; docs/wiki/mail-client-transport.md "As built
 * - lot 4c"): the server's silent push carries only `type: mail_check`, and the woken process asks
 * the page for ONE check of the school mailbox (`CanariRunMailCheck`, the path the BGAppRefreshTask
 * takes too) - the page reads the delta since its durable cursor with the password sealed on this
 * phone, and notifies what is new. Nothing reaches the server but the wake.
 *
 * A cold launch: pending until the page appears. The budget is the system's: a background task is
 * held for the check, and its expiration handler - the system saying the time is up, not a clock of
 * ours - drops a check still waiting. `done` is called EXACTLY ONCE, and the background task ended
 * after it.
 */
static void CanariHandleMailCheckFrame(void (^done)(UIBackgroundFetchResult)) {
  dispatch_async(dispatch_get_main_queue(), ^{
    UIApplication *app = [UIApplication sharedApplication];
    __block UIBackgroundTaskIdentifier task = UIBackgroundTaskInvalid;
    __block CanariMailCheckExpire expire = nil;
    __block BOOL finished = NO;
    void (^finish)(UIBackgroundFetchResult) = ^(UIBackgroundFetchResult result) {
      if (finished) return;
      finished = YES;
      done(result);
      // The expiry block holds the check's completion, which holds this block: released here, so
      // nothing outlives the check (the system also releases its expiration handler at the end).
      expire = nil;
      if (task != UIBackgroundTaskInvalid) {
        [app endBackgroundTask:task];
        task = UIBackgroundTaskInvalid;
      }
    };
    task = [app beginBackgroundTaskWithName:@"canari-mail-check"
                          expirationHandler:^{
                            NSLog(@"[CanariPush] mail_check - the system ended the budget");
                            if (expire != nil) {
                              expire(@"expired");
                            }
                            finish(UIBackgroundFetchResultFailed);
                          }];
    if (task == UIBackgroundTaskInvalid) {
      // No budget granted (the system is out of background time): no check is started that nothing
      // would bound, and the push is answered at once - `done` is still called exactly once.
      NSLog(@"[CanariPush] mail_check - no background task granted, nothing checked");
      finish(UIBackgroundFetchResultNoData);
      return;
    }
    expire = CanariRunMailCheck(@"push", ^(BOOL success, NSString *why) {
      finish(!success ? UIBackgroundFetchResultFailed
                      : ([why isEqualToString:@"page-done"] ? UIBackgroundFetchResultNewData
                                                            : UIBackgroundFetchResultNoData));
    });
    // A check that ended at once (not wanted) finished before its expiry was assigned: released too.
    if (finished) expire = nil;
  });
}

/**
 * WHAT A SILENT FRAME MAY DO WHEN IT WAKES THIS PROCESS - AN ALLOWLIST OF KINDS, each a dismissal
 * but the mail check.
 *
 * - `channel_read`: a salon was read on another of my devices - clear its notification here.
 * - an MLS `message` frame (never a Welcome) whose sender is ME: my own read receipt or own-device
 *   copy from another device - clear that conversation's notification. Decided on the cleartext
 *   `senderId`, so no frame is decrypted to learn it carries nothing.
 * - `call_ring_end`: end the CallKit ring of that call (a no-op when none rings for it).
 * - `wake`: a content-free wake-up push - its frame is fetched (`CanariHandleWakeBackgroundFrame`)
 *   and comes back through THIS allowlist, never around it.
 * - `mail_check`: the server's periodic wake for the new-mail watch (iOS path A) - the page checks
 *   the school mailbox ONCE (`CanariHandleMailCheckFrame`). Not a dismissal, and the only item that
 *   is not: it reads the mailbox and may post new-mail notices, and it writes no MLS state.
 *
 * Every other kind is NOT acted on and says so: a Welcome, a `welcome_request_pending`, a peer's
 * read receipt, a commit. The two Welcome kinds would be the first background MLS write on iOS and
 * wait for the background-join row fix ("A group joined in the background has no conversation row",
 * docs/wiki/backlog.md); the rest carry nothing to show.
 *
 * `done` is called exactly once, after the work it waits for has been issued.
 */
static void CanariHandleBackgroundFrame(NSDictionary *data, void (^done)(UIBackgroundFetchResult)) {
  NSString *msgType = [data[@"type"] isKindOfClass:[NSString class]] ? data[@"type"] : @"";
  NSString *groupId = [data[@"groupId"] isKindOfClass:[NSString class]] ? data[@"groupId"] : @"";
  NSLog(@"[CanariPush] onMessage background frame type=%@ groupId=%@", msgType, groupId);
  // The process runs for a silent frame: the blank rows the extension left for withheld trends go now.
  CanariRemoveWithheldTrendNotifications();

  if ([msgType isEqualToString:@"wake"]) {
    CanariHandleWakeBackgroundFrame(data, done);
    return;
  }

  if ([msgType isEqualToString:@"mail_check"]) {
    CanariHandleMailCheckFrame(done);
    return;
  }

  if ([msgType isEqualToString:@"channel_read"]) {
    NSString *channelId =
        [data[@"channelId"] isKindOfClass:[NSString class]] ? data[@"channelId"] : @"";
    if (channelId.length == 0) {
      NSLog(@"[CanariPush] channel_read without channelId - nothing to clear");
      done(UIBackgroundFetchResultNoData);
      return;
    }
    NSString *conversationId = [NSString stringWithFormat:@"channel_%@", channelId];
    // `readAt` (server `createdAt`, ms) is how far the account read: only banners at or below it go.
    // Absent (mark-all-as-read, an older web client): the whole salon, as before. An extension
    // cannot refuse a LATER alert push without Apple's filtering entitlement, so the refusal half
    // of the Android rule waits for it (content-free-push N1).
    id readAtRaw = data[@"readAt"];
    long long readAt =
        [readAtRaw respondsToSelector:@selector(longLongValue)] ? [readAtRaw longLongValue] : 0;
    NSLog(@"[CanariPush] type=channel_read - clearing notification channel=%@ readAt=%lld", channelId,
          readAt);
    dispatch_async(dispatch_get_main_queue(), ^{
      CanariCancelConversationNotificationUpTo(conversationId, readAt, ^{
        done(UIBackgroundFetchResultNewData);
      });
    });
    return;
  }

  if ([msgType isEqualToString:@"call_ring_end"]) {
    NSString *callId = [data[@"callId"] isKindOfClass:[NSString class]] ? data[@"callId"] : @"";
    NSString *reason = [data[@"reason"] isKindOfClass:[NSString class]] ? data[@"reason"] : @"";
    CanariEndCallKitCall(callId, [reason isEqualToString:@"answered"]
                                     ? CXCallEndedReasonAnsweredElsewhere
                                     : CXCallEndedReasonRemoteEnded);
    // The generic ring ALERT an iPhone with no VoIP token gets (the NSE tags it with
    // `canariCallId`) is taken off the lock screen too, so a call already over is not left ringing
    // there. Best effort: a background push can be dropped. The alert's `apns-expiration` only bounds APNs
    // store-and-forward; a DELIVERED banner stays until removed - here, or on app activation, where
    // `CanariPushCancelMessageNotifications` clears it (it matches the `canariCallId` in its `userInfo`).
    if (callId.length > 0) {
      UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
      [center getDeliveredNotificationsWithCompletionHandler:^(
                  NSArray<UNNotification *> *_Nonnull notifications) {
        NSMutableArray<NSString *> *ids = [NSMutableArray array];
        for (UNNotification *n in notifications) {
          if ([n.request.content.userInfo[@"canariCallId"] isEqual:callId]) {
            [ids addObject:n.request.identifier];
          }
        }
        if (ids.count > 0) {
          NSLog(@"[CanariPush] call_ring_end - removing %lu delivered ring alert(s)",
                (unsigned long)ids.count);
          [center removeDeliveredNotificationsWithIdentifiers:ids];
        }
        done(UIBackgroundFetchResultNoData);
      }];
      return;
    }
    done(UIBackgroundFetchResultNoData);
    return;
  }

  BOOL isWelcome = [data[@"isWelcome"] isEqualToString:@"true"];
  if ([msgType isEqualToString:@"message"] && !isWelcome) {
    NSString *senderId = [data[@"senderId"] isKindOfClass:[NSString class]] ? data[@"senderId"] : @"";
    CanariPushContext *ctx = CanariLoadPushContext();
    if (ctx == nil) {
      NSLog(@"[CanariPush] silent message: push_context.json absent - cannot tell my own frame");
      done(UIBackgroundFetchResultNoData);
      return;
    }
    if (groupId.length > 0 && senderId.length > 0 &&
        [senderId caseInsensitiveCompare:ctx.userId] == NSOrderedSame) {
      dispatch_async(dispatch_get_main_queue(), ^{
        CanariCancelConversationNotification(groupId, ^{
          done(UIBackgroundFetchResultNewData);
        });
      });
      return;
    }
    NSLog(@"[CanariPush] silent message from a peer - nothing to dismiss");
    done(UIBackgroundFetchResultNoData);
    return;
  }

  NSLog(@"[CanariPush] background frame type=%@ isWelcome=%d NOT acted on - outside the "
        @"background allowlist (canari_push.mm, CanariHandleBackgroundFrame)",
        msgType, isWelcome);
  done(UIBackgroundFetchResultNoData);
}

/**
 * A SILENT CONTENT-FREE WAKE-UP PUSH (`push_mode = wake`, owner 2026-11-02;
 * docs/wiki/backlog.d/push-payloads-content-free-push.md): Apple carried only
 * `type`, `queuedMessageId` or `envelopeId` (WP-W5, wakeVersion 2), and `silent`. The frame or the
 * envelope is fetched with the device's PushSecret
 * (`GET /api/mls/push/wake`, the auth `fetch-proto` uses) and handed to `CanariHandleBackgroundFrame`
 * - the same allowlist a full silent frame meets, never a second one.
 *
 * One request, no retry, no timer beyond the request's own timeout. A failure is logged at ERROR with
 * its stage and acts on nothing: the one thing it loses is an own-device dismissal, and that IS a loss:
 * opening the app clears no message banner any more (owner, 2026-11-21), so the banner stays until its
 * conversation is read. The ERROR line below is the accusation, never a fallback. `done` is called
 * exactly once, on every path.
 */
static void CanariHandleWakeBackgroundFrame(NSDictionary *data, void (^done)(UIBackgroundFetchResult)) {
  // Signed out first, as every other reader of the mirror: no account owns this device's pushes, and
  // its secret must not be read for one.
  if (CanariPushSignedOut()) {
    NSLog(@"[CanariPush] [PUSH_WAKE] dropped - this device is signed out, no account owns its pushes");
    done(UIBackgroundFetchResultNoData);
    return;
  }
  NSString *queuedMessageId =
      [data[@"queuedMessageId"] isKindOfClass:[NSString class]] ? data[@"queuedMessageId"] : @"";
  // WP-W5 (wakeVersion 2): a wake names exactly ONE of a queued MLS row and an envelope. The source
  // decides the id parameter, the one answer status it accepts (`frame` / `push`) and nothing else;
  // each refuses the other's answer, as Android's `WakeAnswer` does.
  NSString *envelopeId =
      [data[@"envelopeId"] isKindOfClass:[NSString class]] ? data[@"envelopeId"] : @"";
  BOOL isEnvelope = envelopeId.length > 0;
  NSString *wakeId = isEnvelope ? envelopeId : queuedMessageId;
  NSString *silent = [data[@"silent"] isEqual:@"true"] ? @"true" : @"false";
  CanariPushContext *ctx = CanariLoadPushContext();
  if (ctx == nil) {
    NSLog(@"[CanariPush] [PUSH_WAKE] ERROR push_context.json absent - the frame cannot be fetched");
    done(UIBackgroundFetchResultFailed);
    return;
  }
  NSString *secret = CanariRetrievePushSecret();
  if (secret == nil) {
    NSLog(@"[CanariPush] [PUSH_WAKE] ERROR pushSecret absent - the frame cannot be fetched");
    done(UIBackgroundFetchResultFailed);
    return;
  }
  if (wakeId.length == 0 || (isEnvelope && queuedMessageId.length > 0)) {
    NSLog(@"[CanariPush] [PUSH_WAKE] ERROR a wake push naming neither or both of queuedMessageId and "
          @"envelopeId (server defect)");
    done(UIBackgroundFetchResultFailed);
    return;
  }
  NSLog(@"[CanariPush] [PUSH_WAKE] fetching source=%@ silent=%@", isEnvelope ? @"envelope" : @"queued",
        silent);
  NSCharacterSet *allowed = [NSCharacterSet URLQueryAllowedCharacterSet];
  NSString *idPart = [NSString
      stringWithFormat:@"%@=%@", isEnvelope ? @"envelopeId" : @"messageId",
                       [wakeId stringByAddingPercentEncodingWithAllowedCharacters:allowed]];
  // `silent` is asked of a queued row only: an envelope's silence is stored with it.
  NSString *silentPart = isEnvelope ? @"" : [NSString stringWithFormat:@"&silent=%@", silent];
  NSString *urlStr = [NSString
      stringWithFormat:@"%@/api/mls/push/wake?%@&userId=%@&deviceId=%@%@", ctx.baseUrl, idPart,
                       [ctx.userId stringByAddingPercentEncodingWithAllowedCharacters:allowed],
                       [ctx.deviceId stringByAddingPercentEncodingWithAllowedCharacters:allowed],
                       silentPart];
  NSURL *url = [NSURL URLWithString:urlStr];
  if (url == nil) {
    NSLog(@"[CanariPush] [PUSH_WAKE] ERROR the fetch URL does not parse");
    done(UIBackgroundFetchResultFailed);
    return;
  }
  // Never a cached answer: a stale `frame` for this row would act on a message already handled
  // (the server also says `Cache-Control: no-store`).
  NSMutableURLRequest *req =
      [NSMutableURLRequest requestWithURL:url
                              cachePolicy:NSURLRequestReloadIgnoringLocalCacheData
                          timeoutInterval:5.0];
  req.HTTPMethod = @"GET";
  [req setValue:[NSString stringWithFormat:@"PushSecret %@", secret]
      forHTTPHeaderField:@"Authorization"];
  req.timeoutInterval = 5.0;
  [[[NSURLSession sharedSession]
      dataTaskWithRequest:req
        completionHandler:^(NSData *body, NSURLResponse *response, NSError *error) {
          NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]]
                                 ? ((NSHTTPURLResponse *)response).statusCode
                                 : 0;
          if (CanariIsPushSecretRefusal(status, body)) {
            CanariPushSecretRefused(@"PUSH_WAKE fetch");
            done(UIBackgroundFetchResultFailed);
            return;
          }
          if (error != nil || body == nil || status != 200) {
            NSLog(@"[CanariPush] [PUSH_WAKE] ERROR fetch failed stage=%@ status=%ld - nothing acted on",
                  error != nil ? @"transport" : @"http", (long)status);
            done(UIBackgroundFetchResultFailed);
            return;
          }
          id json = [NSJSONSerialization JSONObjectWithData:body options:0 error:nil];
          NSDictionary *answer = [json isKindOfClass:[NSDictionary class]] ? json : nil;
          id answerStatus = answer[@"status"];
          if ([answerStatus isEqual:@"gone"]) {
            NSLog(@"[CanariPush] [PUSH_WAKE] gone - drained or acknowledged since the push");
            done(UIBackgroundFetchResultNoData);
            return;
          }
          NSDictionary *raw = [answer[@"fields"] isKindOfClass:[NSDictionary class]] ? answer[@"fields"] : nil;
          NSMutableDictionary<NSString *, NSString *> *fields = [NSMutableDictionary dictionary];
          [raw enumerateKeysAndObjectsUsingBlock:^(id key, id obj, BOOL *stop) {
            if ([key isKindOfClass:[NSString class]] && [obj isKindOfClass:[NSString class]]) {
              fields[key] = obj;
            }
          }];
          NSString *type = fields[@"type"];
          // A frame that is itself a wake would loop back into a fetch; each source accepts only its
          // own answer status.
          NSString *expected = isEnvelope ? @"push" : @"frame";
          if (![answerStatus isEqual:expected] || type.length == 0 || [type isEqualToString:@"wake"]) {
            NSLog(@"[CanariPush] [PUSH_WAKE] ERROR fetch failed stage=unreadable-answer source=%@ - "
                  @"nothing acted on",
                  isEnvelope ? @"envelope" : @"queued");
            done(UIBackgroundFetchResultFailed);
            return;
          }
          // An envelope brings only the kinds `sendPushToUser` sends (Android twin:
          // `WakeAnswer.ENVELOPE_TYPES`); the background allowlist below then decides what runs, so
          // only a salon read does anything here and every other kind says "NOT acted on".
          if (isEnvelope && ![@[ @"channel_read", @"welcome_request_pending", @"social",
                                 @"form_reminder", @"channel" ] containsObject:type]) {
            NSLog(@"[CanariPush] [PUSH_WAKE] ERROR an envelope of type=%@ is not a kind of "
                  @"sendPushToUser - refused, nothing acted on",
                  type);
            done(UIBackgroundFetchResultFailed);
            return;
          }
          NSLog(@"[CanariPush] [PUSH_WAKE] fetched type=%@ source=%@ - handled as the full silent frame",
                type, isEnvelope ? @"envelope" : @"queued");
          CanariHandleBackgroundFrame(fields, done);
        }] resume];
}

/**
 * The delegate method iOS calls for a remote notification while the app runs or is woken for one.
 *
 * The completion handler is called ONCE, when both our work and any chained implementation are done:
 * calling it early lets iOS suspend the process with a removal still queued, and never calling it
 * makes iOS throttle every later wake.
 */
static void CanariSwizzledDidReceiveRemoteNotification(id self, SEL _cmd, UIApplication *application,
                                                       NSDictionary *userInfo,
                                                       CanariRemoteNotifCompletion completionHandler) {
  dispatch_group_t group = dispatch_group_create();
  // Written on the main queue only: every `done` below hops there before touching it.
  __block UIBackgroundFetchResult result = UIBackgroundFetchResultNoData;
  void (^merge)(UIBackgroundFetchResult) = ^(UIBackgroundFetchResult r) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (r == UIBackgroundFetchResultNewData ||
          (r == UIBackgroundFetchResultFailed && result == UIBackgroundFetchResultNoData)) {
        result = r;
      }
      dispatch_group_leave(group);
    });
  };

  dispatch_group_enter(group);
  NSDictionary *data = CanariFcmDataFromUserInfo(userInfo);
  if (!CanariIsSilentFrame(userInfo)) {
    // An alert: the extension drew it, or `willPresentNotification` handles it in the foreground.
    NSLog(@"[CanariPush] remote notification is an alert - left to the extension / willPresent");
    merge(UIBackgroundFetchResultNoData);
  } else if (data == nil) {
    NSLog(@"[CanariPush] silent frame with no data fields - nothing to do");
    merge(UIBackgroundFetchResultNoData);
  } else {
#if __has_include(<FirebaseMessaging/FirebaseMessaging.h>)
    [[FIRMessaging messaging] appDidReceiveMessage:userInfo];
#endif
    CanariHandleBackgroundFrame(data, merge);
  }

  if (CanariOrigDidReceiveRemoteNotification != NULL) {
    dispatch_group_enter(group);
    CanariOrigDidReceiveRemoteNotification(self, _cmd, application, userInfo, merge);
  }
  dispatch_group_notify(group, dispatch_get_main_queue(), ^{
    if (completionHandler != nil) {
      completionHandler(result);
    }
  });
}

/**
 * Adds (or chains) the silent-frame method on wry's delegate class. Call once launch has completed,
 * the first moment `sharedApplication.delegate` exists.
 *
 * Returns whether the delegate class was found, so the caller re-assigns the delegate only when a
 * method was actually added.
 */
static BOOL CanariInstallRemoteNotificationHook(void) {
  static dispatch_once_t once;
  static BOOL installed = NO;
  dispatch_once(&once, ^{
    id<UIApplicationDelegate> delegate = [UIApplication sharedApplication].delegate;
    if (delegate == nil) {
      NSLog(@"[CanariPush] remote notification hook: app delegate absent - silent frames reach no "
            @"native code");
      return;
    }
    Class delegateClass = [delegate class];
    CanariOrigDidReceiveRemoteNotification =
        (void (*)(id, SEL, UIApplication *, NSDictionary *, CanariRemoteNotifCompletion))
            class_replaceMethod(
                delegateClass,
                @selector(application:didReceiveRemoteNotification:fetchCompletionHandler:),
                (IMP)CanariSwizzledDidReceiveRemoteNotification, "v@:@@@?");
    installed = YES;
    NSLog(@"[CanariPush] remote notification hook installed on %@ (chained=%d)", delegateClass,
          CanariOrigDidReceiveRemoteNotification != NULL);
  });
  return installed;
}

/**
 * Sets the application's delegate to itself again, so UIKit re-reads which optional methods it
 * implements.
 *
 * UIKit records the delegate's optional-method answers when the delegate is SET; a method added
 * afterwards can go unseen. Firebase's own App Delegate Proxy does exactly this after it swizzles
 * (`GULAppDelegateSwizzler reassignAppDelegate`) - the proxy this file replaces by hand.
 *
 * THE DELEGATE IS THEN OWNED HERE, FOR THE LIFE OF THE PROCESS. `UIApplication.delegate` is
 * documented as not retaining. That the delegate `UIApplicationMain` created is kept by
 * UIApplication itself, and that a `setDelegate:` gives that ownership up, is BELIEVED, not read:
 * UIKit's source is closed, and Firebase keeping its own strong copy (`gOriginalAppDelegate`, set
 * on the line after its re-assignment) is the evidence. What WAS read (`pymobiledevice3 crash
 * pull`, iPhone 12, v1.3.0-alpha.2): `-[UIResponder _enumerateKeyboardShortcutsInChainWithOptions:
 * usingBlock:]` sent `_keyboardShortcutMenuLeaves` to a `_UISceneCloudKitShareMetadataBSActionHandler`
 * - a freed responder whose memory UIKit had reused - so the responder chain, whose last link
 * after UIApplication is this delegate, held a dead object. That the dead link IS the delegate is
 * the hypothesis this copy tests; the becoming-active log below says which object UIKit holds
 * (docs/wiki/backlog.md, P1 of 2026-10-19).
 */
static id<UIApplicationDelegate> g_appDelegateKeptAlive = nil;

static void CanariReassignAppDelegate(void) {
  UIApplication *app = [UIApplication sharedApplication];
  id<UIApplicationDelegate> delegate = app.delegate;
  if (delegate == nil) {
    NSLog(@"[CanariPush] app delegate absent - nothing to re-assign");
    return;
  }
  g_appDelegateKeptAlive = delegate;
  app.delegate = nil;
  app.delegate = delegate;
  NSLog(@"[CanariPush] app delegate re-assigned so UIKit reads the added methods (kept alive: %@)",
        [g_appDelegateKeptAlive class]);
}

/**
 * Logs, each time the app becomes active, which object UIKit holds as the application's delegate
 * compared with the one `CanariReassignAppDelegate` keeps alive.
 *
 * Diagnostic for the P1 of 2026-10-19: `same` on every activation, with no abort on an
 * accessibility read, is the reading that confirms the kept-alive fix; `nil` or `different` says the
 * re-assignment left UIKit pointing somewhere else. In that last case `class` names whatever lives
 * at the address UIKit holds: a UIKit-internal class there means a reused allocation, the very
 * signature the alpha.2 crash report carried.
 */
static void CanariLogAppDelegateIdentity(void) {
  id<UIApplicationDelegate> current = [UIApplication sharedApplication].delegate;
  if (current == nil) {
    NSLog(@"[CanariPush] became active: app delegate is nil (kept alive: %@)",
          g_appDelegateKeptAlive == nil ? @"none" : NSStringFromClass([g_appDelegateKeptAlive class]));
  } else if (current == g_appDelegateKeptAlive) {
    NSLog(@"[CanariPush] became active: app delegate is the kept-alive one (%@)",
          NSStringFromClass([current class]));
  } else {
    NSLog(@"[CanariPush] became active: app delegate %@ differs from the kept-alive one (%@)",
          NSStringFromClass([current class]),
          g_appDelegateKeptAlive == nil ? @"none" : NSStringFromClass([g_appDelegateKeptAlive class]));
  }
}

#if __has_include(<FirebaseMessaging/FirebaseMessaging.h>)
/// Records WHY this device has no FCM token, next to the token it could not write.
///
/// The web layer reports the absence to the server, but on its own it can only say "no token" -
/// and that one word covers causes needing opposite fixes: APNs never answering at all, versus
/// APNs answering and FCM refusing. The device knows which; this is how it says so, instead of
/// leaving the reader to learn by failing what the client already knew. Pass nil to clear it: a
/// reason that outlives its cause is evidence for a question nobody asked.
static void CanariWritePushDiagnostic(NSString *_Nullable reason) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return;
  }
  NSString *path = [dir stringByAppendingPathComponent:@"push_diagnostic.txt"];
  if (reason == nil) {
    [[NSFileManager defaultManager] removeItemAtPath:path error:nil];
    return;
  }
  // No line of its own: every caller has just logged the cause in words, and repeating it as a
  // code doubled each one in the syslog (iPhone 12, 2026-10-15).
  [reason writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
}

/// Persist a freshly-obtained FCM token to fcm_token.txt and re-register it on the
/// backend when a push context + secret already exist. Shared by the delegate
/// callback (which fires only when the token CHANGES) and the launch-time fetch in
/// CanariPushSetup (which covers a token that rotated while the app was killed,
/// where the change callback never fires - the iOS peer of Android
/// MainActivity.onCreate's FirebaseMessaging.getInstance().token force-read).
static void CanariPersistFcmToken(NSString *fcmToken) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil || fcmToken.length == 0) {
    return;
  }
  NSString *path = [dir stringByAppendingPathComponent:@"fcm_token.txt"];
  [fcmToken writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
  CanariWritePushDiagnostic(nil);
  // The context first: a signed-out device has none, and its secret's absence is then the
  // sign-out, not the fault the secret lookup logs.
  CanariPushContext *ctx = CanariLoadPushContext();
  NSString *secret = ctx != nil ? CanariRetrievePushSecret() : nil;
  if (ctx != nil && secret != nil) {
    CanariRefreshTokenOnBackend(ctx, secret, @"token", fcmToken, kFcmTokenConfirmedFileName);
  }
}

@interface CanariFcmPushDelegate : NSObject <FIRMessagingDelegate>
@end

@implementation CanariFcmPushDelegate
- (void)messaging:(FIRMessaging *)messaging didReceiveRegistrationToken:(NSString *)fcmToken {
  (void)messaging;
  CanariPersistFcmToken(fcmToken);
}

@end

static CanariFcmPushDelegate *g_fcmPushDelegate = nil;

// --- The APNs token, handed to FIRMessaging by hand ------------------------------------------
//
// WHY THIS EXISTS. FIRMessaging cannot mint an FCM token before `FIRMessaging.APNSToken` is set,
// and the only thing that sets it is
// `application:didRegisterForRemoteNotificationsWithDeviceToken:`. Firebase normally intercepts
// that method itself through the App Delegate Proxy that Info.plist enables - but the proxy
// installs itself ONCE, reading `[UIApplication sharedApplication].delegate` at the moment
// Firebase is configured, and never looks again. Here `[FIRApp configure]` runs from
// `canari_ios_bootstrap()`, that is from `main()` BEFORE `ffi::start_app()`: there is no
// application object yet and therefore no delegate, so the proxy found nil, gave up, and its
// dispatch_once never fired a second time. wry's own delegate does not implement the method
// either. The APNs token the OS delivered on every launch had nowhere to land, `APNSToken` stayed
// nil for the platform's entire life, and every FCM fetch failed on its own precondition.
// Measured on hardware 2026-08-28: `push_token` held 49 android rows, never one ios row, and the
// device reported reason=no-token.
//
// The sibling hook above already had to swizzle wry's delegate for remote notifications, for
// exactly this reason; this is the same technique applied to the method carrying the token.
// `class_replaceMethod` covers both worlds without a second path: it ADDS the method when the
// delegate lacks it (the case today) and REPLACES it while handing back the previous
// implementation, which the replacement chains to - so a wry that starts implementing this is
// extended rather than silently overridden.

static void (*CanariOrigDidRegisterApns)(id, SEL, UIApplication *, NSData *) = NULL;
static void (*CanariOrigDidFailApns)(id, SEL, UIApplication *, NSError *) = NULL;

static void CanariSwizzledDidRegisterApns(id self, SEL _cmd, UIApplication *application,
                                          NSData *deviceToken) {
  [FIRMessaging messaging].APNSToken = deviceToken;
  NSLog(@"[CanariPush] APNs token received (%lu bytes) -> FIRMessaging",
        (unsigned long)deviceToken.length);
  // The precondition FIRMessaging waits on now holds, so ask here rather than leaving it to the
  // next foreground: this is the earliest instant at which the answer can be yes.
  CanariSyncFcmTokenIfApnsReady();
  if (CanariOrigDidRegisterApns != NULL) {
    CanariOrigDidRegisterApns(self, _cmd, application, deviceToken);
  }
}

static void CanariSwizzledDidFailApns(id self, SEL _cmd, UIApplication *application,
                                      NSError *error) {
  // The branch that was silent. APNs refusing registration - a missing aps-environment
  // entitlement, a provisioning profile without push, no network on a first launch - looked
  // exactly like a device nobody had ever opened.
  NSLog(@"[CanariPush] APNs registration REFUSED: %@", CanariErrorReason(error));
  CanariWritePushDiagnostic(@"apns-registration-refused");
  if (CanariOrigDidFailApns != NULL) {
    CanariOrigDidFailApns(self, _cmd, application, error);
  }
}

/// Installs both APNs-token callbacks on wry's delegate class. Call once launch has completed,
/// which is the first moment `sharedApplication.delegate` exists - the very thing Firebase's own
/// proxy could not wait for.
static void CanariInstallApnsTokenHook(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    id<UIApplicationDelegate> delegate = [UIApplication sharedApplication].delegate;
    if (delegate == nil) {
      NSLog(@"[CanariPush] APNs token hook: app delegate absent - no push token can be obtained");
      CanariWritePushDiagnostic(@"app-delegate-absent");
      return;
    }
    Class delegateClass = [delegate class];
    CanariOrigDidRegisterApns = (void (*)(id, SEL, UIApplication *, NSData *))class_replaceMethod(
        delegateClass, @selector(application:didRegisterForRemoteNotificationsWithDeviceToken:),
        (IMP)CanariSwizzledDidRegisterApns, "v@:@@");
    CanariOrigDidFailApns = (void (*)(id, SEL, UIApplication *, NSError *))class_replaceMethod(
        delegateClass, @selector(application:didFailToRegisterForRemoteNotificationsWithError:),
        (IMP)CanariSwizzledDidFailApns, "v@:@@");
    NSLog(@"[CanariPush] APNs token hook installed on %@ (chained=%d)", delegateClass,
          CanariOrigDidRegisterApns != NULL);
  });
}
#endif

// --- ONE notification-center delegate -------------------------------------------------------------
//
// `UNUserNotificationCenter.delegate` is ONE weak slot, and the last writer wins it silently.
// `tauri-plugin-notification`'s `NotificationManager.init()` writes `center.delegate = self` when
// Tauri registers the plugin, which is inside `ffi::start_app()` - AFTER `CanariPushSetup` ran from
// `canari_ios_bootstrap()`. So the plugin owned the slot on every launch, and its `didReceive` drops
// every remote push (`trigger is UNPushNotificationTrigger` -> `completionHandler()` and nothing
// else): a tap on a push banner from a backgrounded app resumed the previous page, and from a killed
// app opened the feed, while `CanariNotificationDelegate`'s tap handler never ran (iPhone 12,
// 1.5.4-alpha.1: no `[CanariPush] notification tap` line, and iOS logging the plugin's
// `willPresent` answer, 7 = badge|sound|alert).
//
// So the slot is TAKEN BACK, with public API only, at `UIApplicationDidFinishLaunching` - after
// every plugin registered (they register inside `ffi::start_app()`, before `UIApplicationMain`) and
// before iOS delivers a cold start's response. Whatever held it is kept (weakly) as the FORWARD
// TARGET for the notifications IT posted (`CanariNotificationPosterPlugin`), so the page's own taps
// still reach its `onAction`. A writer LATER than that is accused at every activation
// (`CanariCheckNotificationDelegate`).

/// Who posted a notification, and therefore who answers for it. Classified from the REQUEST, where
/// the poster wrote it, never from the text.
typedef NS_ENUM(NSInteger, CanariNotificationPoster) {
  /// A remote push (APNs via FCM), the extension's rewrite included: Canari's.
  CanariNotificationPosterPush,
  /// The Share Extension's local "choose the conversation" banner: Canari's.
  CanariNotificationPosterShare,
  /// A local notification `canari_push.mm` posted itself (`canari-<n>` or a UUID), or a decimal
  /// one this process did NOT post (see below): Canari's - presented, never handed to the plugin.
  CanariNotificationPosterCanari,
  /// `tauri-plugin-notification`'s, posted from the page IN THIS PROCESS: a decimal identifier (the
  /// plugin always writes `"\(notification.id)"`, no Canari poster ever does) that this process
  /// added (`CanariPluginPostedThisProcess`). Its callbacks are the plugin's to answer.
  CanariNotificationPosterPlugin,
};

/// Whether `identifier` is the plugin's shape: an optional `-` then decimal digits only.
static BOOL CanariIsPluginNotificationIdentifier(NSString *identifier) {
  static NSRegularExpression *re;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    re = [NSRegularExpression regularExpressionWithPattern:@"^-?[0-9]{1,10}$" options:0 error:nil];
  });
  return identifier != nil &&
         [re numberOfMatchesInString:identifier options:0 range:NSMakeRange(0, identifier.length)] == 1;
}

// --- The plugin's memory, mirrored --------------------------------------------------------------
//
// The plugin answers a notification from what it saved IN MEMORY when it posted it, and
// FORCE-UNWRAPS that entry (`notificationsMap[request.identifier]!`, `toActiveNotification`, in both
// `willPresent` and `didReceive`). A decimal-id notification posted by an EARLIER process - posted,
// app killed, then tapped - is in no map, and handing it over traps the app. So this process keeps
// the membership itself: every identifier added through
// `-[UNUserNotificationCenter addNotificationRequest:withCompletionHandler:]` in this process is
// recorded before the add goes through, unchanged. A pass-through: it adds nothing to the request
// and never refuses one.

static NSMutableSet<NSString *> *g_postedThisProcess = nil;
static void (*CanariOrigAddNotificationRequest)(id, SEL, UNNotificationRequest *,
                                                void (^)(NSError *)) = NULL;

static void CanariRecordingAddNotificationRequest(id self, SEL _cmd, UNNotificationRequest *request,
                                                  void (^completion)(NSError *)) {
  NSString *identifier = request.identifier;
  if (identifier != nil) {
    @synchronized(g_postedThisProcess) {
      [g_postedThisProcess addObject:identifier];
    }
  }
  CanariOrigAddNotificationRequest(self, _cmd, request, completion);
}

/// The method replacement itself - a pass-through of `addNotificationRequest:withCompletionHandler:`.
/// Run only through `CanariRecordNotificationsPostedThisProcess`.
static void CanariInstallNotificationRecorder(void) {
  g_postedThisProcess = [NSMutableSet set];
  Class cls = [UNUserNotificationCenter class];
  SEL sel = @selector(addNotificationRequest:withCompletionHandler:);
  Method m = class_getInstanceMethod(cls, sel);
  if (m == NULL) {
    // Every decimal-id notification then reads as another process's: presented and routed by
    // Canari, never handed to the plugin - no trap, but the page's own taps lose `onAction`.
    NSLog(@"[CanariPush] ERROR: -[UNUserNotificationCenter addNotificationRequest:withCompletionHandler:] "
          @"not found - no page notification is handed to the plugin");
    return;
  }
  CanariOrigAddNotificationRequest =
      (void (*)(id, SEL, UNNotificationRequest *, void (^)(NSError *)))method_getImplementation(m);
  class_replaceMethod(cls, sel, (IMP)CanariRecordingAddNotificationRequest, method_getTypeEncoding(m));
}

/// Installs the recorder, ONCE per process (`dispatch_once`): called from `CanariPushSetup`, in
/// `main()`, before any plugin exists. A second install would read the recorder itself as the
/// "original" and call itself for ever (review of #2843, A4).
static void CanariRecordNotificationsPostedThisProcess(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    CanariInstallNotificationRecorder();
  });
}

static BOOL CanariPluginPostedThisProcess(NSString *identifier) {
  if (identifier == nil || g_postedThisProcess == nil) {
    return NO;
  }
  @synchronized(g_postedThisProcess) {
    return [g_postedThisProcess containsObject:identifier];
  }
}

static BOOL CanariIsShareNotification(NSDictionary *userInfo);

static CanariNotificationPoster CanariNotificationPosterOf(UNNotificationRequest *request) {
  if ([request.trigger isKindOfClass:[UNPushNotificationTrigger class]]) {
    return CanariNotificationPosterPush;
  }
  if (CanariIsShareNotification(request.content.userInfo)) {
    return CanariNotificationPosterShare;
  }
  if (CanariIsPluginNotificationIdentifier(request.identifier)) {
    if (CanariPluginPostedThisProcess(request.identifier)) {
      return CanariNotificationPosterPlugin;
    }
    NSLog(@"[CanariPush] a page notification this process did not post (an earlier process's) - "
          @"answered by Canari, never handed to the plugin, which holds no record of it");
  }
  return CanariNotificationPosterCanari;
}

@class CanariNotificationDelegate;
static CanariNotificationDelegate *g_notifDelegate = nil;
/// What held the delegate slot when Canari took it back - the plugin's `NotificationManager`. Weak,
/// as the slot itself is: the plugin owns its manager.
static __weak id<UNUserNotificationCenterDelegate> g_forwardNotifDelegate = nil;

/// Takes the delegate slot back for Canari, keeping whatever held it as the forward target. Called
/// from the `UIApplicationDidFinishLaunching` observer: every plugin registered inside
/// `ffi::start_app()` before `UIApplicationMain`, and iOS delivers a cold start's response after it.
static void CanariTakeNotificationDelegate(void) {
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  id<UNUserNotificationCenterDelegate> holder = center.delegate;
  if (holder == (id)g_notifDelegate && holder != nil) {
    NSLog(@"[CanariPush] notification delegate: Canari's held it through launch");
    return;
  }
  if (holder != nil) {
    g_forwardNotifDelegate = holder;
  }
  center.delegate = (id<UNUserNotificationCenterDelegate>)g_notifDelegate;
  NSLog(@"[CanariPush] notification delegate taken back from %@ - its own notifications are "
        @"forwarded to it",
        holder == nil ? @"nil" : NSStringFromClass([holder class]));
}

/// ACCUSES a delegate slot Canari does not hold at `didBecomeActive` - a writer later than the
/// launch take-back. An event, never a poll. Silent when the slot is Canari's.
static void CanariCheckNotificationDelegate(NSString *moment) {
  id<UNUserNotificationCenterDelegate> current = [UNUserNotificationCenter currentNotificationCenter].delegate;
  if (current == (id)g_notifDelegate && current != nil) {
    return;
  }
  NSLog(@"[CanariPush] ERROR at %@: the notification delegate is %@, not Canari's - push taps go to "
        @"it and are LOST",
        moment, current == nil ? @"nil" : NSStringFromClass([current class]));
}

// --- What Canari's own local notifications show while the app is in front ------------------------
//
// THE POSTER DECIDES, never the transport that brought the frame. "In front" here is
// `canari_ios_is_in_foreground()`, which is ACTIVE only: it turns false at `willResignActive`.
//
// Shown while ACTIVE: the threads whose content the page does not show - a `social` or
// `form_reminder` notification `CanariHandleFcmData` posts in front (its `showsWhileForeground`),
// and the "reply not sent" notice of a quick reply (`CanariShowQuickReplyNotSent`), which nothing
// else would say. Not shown while ACTIVE: a message notification, whose conversation the page
// already shows. (The pending-sync notice never reaches here while ACTIVE: its poster refuses the
// `canari_messages` thread in front.)
//
// `willPresent` is also asked while the app is INACTIVE - Notification Center pulled down, a system
// alert up, the launch window - and there the page is not what the user sees, so a message a
// background frame decrypted, answered None, was swallowed (review of #2843, A5). Inactive, every
// one is presented, exactly as the push branch presents a push.

/// The presentation of a notification `canari_push.mm` posted itself.
static UNNotificationPresentationOptions CanariOwnLocalPresentation(UNNotificationRequest *request) {
  UNNotificationPresentationOptions shown = UNNotificationPresentationOptionBanner |
                                            UNNotificationPresentationOptionSound |
                                            UNNotificationPresentationOptionList;
  NSString *thread = request.content.threadIdentifier ?: @"";
  if ([thread isEqualToString:kCanariThreadSocial] || [thread isEqualToString:kCanariThreadForms] ||
      [thread isEqualToString:kCanariThreadQuickReply]) {
    // A quiet update of a post's notification (owner, 2026-11-14) is filed, never shown or heard.
    if (@available(iOS 15.0, *)) {
      if (request.content.interruptionLevel == UNNotificationInterruptionLevelPassive) {
        return UNNotificationPresentationOptionList;
      }
    }
    return shown;
  }
  return canari_ios_is_in_foreground() ? UNNotificationPresentationOptionNone : shown;
}

// --- A tap waits in a file until the page takes it ---------------------------------------------------
//
// A tap on a killed app is delivered BEFORE the WebView exists, and on a backgrounded app before the
// page has resumed. `openURL` on our own scheme handed it to the scene's URL path, whose arrival
// relative to the page's listeners is not decided by anything here. The tap is instead written to
// `pending_notification_tap.json` (THE DURABLE STATE), and the page TAKES it - read and deleted in
// one command, `read_and_clear_pending_notification_tap` - at its mount and whenever this side says
// one waits (`canari:notification-tap`). The order makes it deterministic: the file is written
// BEFORE the event is dispatched, and the page registers its listener BEFORE its mount drain, so
// either the listener hears the event or the drain finds the file (`notificationTapDrain.ts`).

static NSString *const kPendingNotificationTapFileName = @"pending_notification_tap.json";


/// Dispatches `event` to a live page, ON THE MAIN QUEUE (WebKit's), and says which of the two
/// happened. A page not loaded yet takes what waits at its mount; `what` names it in the log.
/// `later` says when the page takes it otherwise ("at its next mount", "at its next return or
/// login"), for both log lines.
static void CanariTellPage(NSString *event, NSString *what, NSString *later) {
  dispatch_async(dispatch_get_main_queue(), ^{
    WKWebView *webView = CanariFindWebView();
    if (webView == nil) {
      NSLog(@"[CanariPush] %@ waits before the WebView: the page takes it %@", what, later);
      return;
    }
    NSString *js =
        [NSString stringWithFormat:@"window.dispatchEvent(new CustomEvent('%@'));", event];
    [webView evaluateJavaScript:js
              completionHandler:^(__unused id result, NSError *error) {
                if (error != nil) {
                  NSLog(@"[CanariPush] ERROR the page was not told of the %@ (%@): it takes it %@",
                        what, CanariErrorReason(error), later);
                  return;
                }
                NSLog(@"[CanariPush] %@ waits - the page was told", what);
              }];
  });
}

/// Tells a live page that a tap waits (`canari:notification-tap`).
static void CanariTellPageOfNotificationTap(void) {
  CanariTellPage(@"canari:notification-tap", @"notification tap", @"at its next mount");
}

/// Writes the tap's link (`{"deepLink","tappedAt"}`) for the page, then tells it. A newer tap
/// replaces an untaken older one: the user's last tap is where they asked to go.
static void CanariQueueNotificationTap(NSString *deepLink) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    NSLog(@"[CanariPush] ERROR: no data directory - the notification tap is LOST");
    return;
  }
  [[NSFileManager defaultManager] createDirectoryAtPath:dir
                            withIntermediateDirectories:YES
                                             attributes:nil
                                                  error:nil];
  long long tappedAt = (long long)([[NSDate date] timeIntervalSince1970] * 1000.0);
  NSError *err = nil;
  NSData *body = [NSJSONSerialization dataWithJSONObject:@{@"deepLink" : deepLink, @"tappedAt" : @(tappedAt)}
                                                 options:0
                                                   error:&err];
  NSString *path = [dir stringByAppendingPathComponent:kPendingNotificationTapFileName];
  if (body == nil || ![body writeToFile:path options:NSDataWritingAtomic error:&err]) {
    NSLog(@"[CanariPush] ERROR the notification tap was not written (%@) - it is LOST",
          CanariErrorReason(err));
    return;
  }
  NSLog(@"[CanariPush] notification tap queued for the page: %@", CanariDescribeDeepLink(deepLink));
  CanariTellPageOfNotificationTap();
}

@interface CanariNotificationDelegate : NSObject <UNUserNotificationCenterDelegate>
@end

/**
 * Whether a notification is the Share Extension's "choose the conversation" banner
 * (`canari_Share/ShareViewController.swift`). It is LOCAL and carries no push data and no deep link
 * by design: its tap only has to bring Canari forward, where the share is imported on activation.
 * Recognised first, so neither the push handling nor the "payload names no target" accusation sees it.
 */
static BOOL CanariIsShareNotification(NSDictionary *userInfo) {
  return [userInfo[@"canariLocal"] isKindOfClass:[NSString class]] &&
         [userInfo[@"canariLocal"] isEqualToString:@"incoming_share"];
}

/**
 * The completion handler of a notification response, made callable from ANY thread: it runs at once
 * on the main thread, else is queued onto the main queue - never a timer. iOS asserts the main
 * thread inside it ("Call must be made on main thread", `UIApplication.m`), so a handler called from
 * the global queue an action works on aborted the app relaunched for it (iPhone 12,
 * `1.6.12-alpha.2`, "Marquer comme lu" from a killed app). Every action branch that leaves the main
 * thread hands this out instead of the raw handler; `iosNotificationDelegate.test.ts` holds that.
 * It does not count calls: each path calls it exactly once by construction (the quick reply's hold
 * is removed under a lock by whoever releases it first).
 */
static void (^CanariFinishOnMain(void (^handler)(void), NSString *what))(void) {
  return ^{
    if ([NSThread isMainThread]) {
      handler();
      return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      NSLog(@"[CanariPush] %@: the notification response is completed on the main queue", what);
      handler();
    });
  };
}

/// A remote push arriving while ACTIVE (review of #3792, rounds 3 and 4). The page posts its own
/// notification of a reaction to my message under the push's `apns-collapse-id`
/// (`reactionCollapseId`), so the two are one request. Should iOS REPLACE the page's delivered request
/// by this push on arrival, answering None would erase the only record of the reaction - so the answer
/// is read from what is DELIVERED, not from a belief about iOS: the same identifier delivered -> List
/// (the entry stays; worst case a double, never a loss), none -> None (nothing of ours carries it, or
/// the page refused it: the reaction is on screen, or its notification is off). SINCE 2026-11-18 THE
/// IDENTIFIER IS ONE PER REACTOR AND MESSAGE, so a delivered request is EITHER the page's twin of this
/// reaction OR the same reactor's older reaction to that message: this code cannot tell them apart,
/// and in both the push takes the slot (the older one is replaced, as on Android). The log says both. EVERY active push
/// comes here, keyed by its IDENTIFIER and never by its data: a content-free wake whose fetch failed
/// or answered `gone` keeps `type=wake` in its userInfo yet still carries the reaction's collapse id.
/// Read on the iPhone 12 on 1.7.0-alpha.10 (the alpha.10 sitting, in the git history of docs/wiki/device-verification.md).
static void CanariPresentForegroundPush(
    UNUserNotificationCenter *center, NSString *identifier,
    void (^completionHandler)(UNNotificationPresentationOptions options)) {
  [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *delivered) {
    BOOL pagePosted = NO;
    for (UNNotification *n in delivered) {
      if ([n.request.identifier isEqualToString:identifier]) {
        pagePosted = YES;
        break;
      }
    }
    // Completed back ON MAIN: this block runs on a queue of the center's choosing, and iOS asserts
    // the main thread inside a delegate's handler (the 1.6.12-alpha.2 abort, `CanariFinishOnMain`).
    dispatch_async(dispatch_get_main_queue(), ^{
      NSLog(@"[CanariPush] push while active: %@ - %@",
            pagePosted ? @"its slot is delivered (the page's twin, or this reactor's older reaction)"
                       : @"its slot is absent",
            pagePosted ? @"kept in the list" : @"not presented");
      completionHandler(pagePosted ? UNNotificationPresentationOptionList
                                   : UNNotificationPresentationOptionNone);
    });
  }];
}

/// ONE NOTIFICATION PER MESSAGE, AND THIS IS THE ONE PLACE THAT KNOWS AN EXTENSION BANNER WAS NOT
/// SHOWN (docs/wiki/frontend/ios-notification-ownership.md). The extension claims every message it
/// draws in the ledger the page shares (`announced_messages.json`, Rust `mobile::announced`) and
/// stamps the outcome on the push (`canariAnnounced`, `canariAnnounceKey`). Killed or suspended, its
/// banner is shown and its claim stands, so the page's catch-up stands down for it. A push reaching
/// an ACTIVE app is answered here, and its claim is settled in the same locked step:
/// - `first`, the page stood down for it (it asked since the claim): PRESENTED - its banner is the
///   one announcement;
/// - `first`, nobody asked: NOT presented, and the claim is given back, so the page announces it if
///   the reader cannot see it land;
/// - `first`, the page's own banner covers it: not presented;
/// - `first`, its key no longer in the ledger (the bound dropped it, perhaps after the page stood
///   down for it): PRESENTED, and recorded as the extension's again - at worst a double, never a
///   loss;
/// - `after-page`: the extension removed the page's banner of this message and replaces it, kept in
///   the list without a second alert.
/// Returns NO for a push the extension did not claim (no stamp: an undecrypted message, a reaction,
/// a post, a run whose expiry delivered it before the claim), which the caller presents as before.
/// An unstamped push is never looked up in the ledger, and need not be: the extension claims only
/// in the step that hands over the STAMPED content (`NotificationService.finish`), so no claim of
/// that run exists without its stamp - and an MLS push carries its instant only inside the
/// ciphertext, so its key could not be built here anyway. The ledger is sealed under the install's
/// native cache key, read the way the extension reads it.
static BOOL CanariSettleAnnouncedInFront(NSDictionary *userInfo,
                                         UNNotificationPresentationOptions *options) {
  NSString *announced =
      [userInfo[@"canariAnnounced"] isKindOfClass:[NSString class]] ? userInfo[@"canariAnnounced"] : nil;
  NSString *key = [userInfo[@"canariAnnounceKey"] isKindOfClass:[NSString class]]
                      ? userInfo[@"canariAnnounceKey"]
                      : nil;
  if (announced == nil || key.length == 0) {
    return NO;
  }
  UNNotificationPresentationOptions shown = UNNotificationPresentationOptionBanner |
                                            UNNotificationPresentationOptionSound |
                                            UNNotificationPresentationOptionList;
  if ([announced isEqualToString:@"after-page"]) {
    NSLog(@"[CanariPush] [ANNOUNCED] push in front replaces the app's banner of its message - kept "
          @"in the list, no second alert");
    *options = UNNotificationPresentationOptionList;
    return YES;
  }
  if (![announced isEqualToString:@"first"]) {
    NSLog(@"[CanariPush] [ANNOUNCED] ERROR a push carries a stamp no extension writes - presented "
          @"as before");
    return NO;
  }
  NSString *dir = CanariAppGroupPath();
  int32_t settled =
      dir == nil ? -1
                 : canari_announced_settle_in_front(dir.UTF8String,
                                                    CanariRetrieveNativeCacheKey().UTF8String,
                                                    key.UTF8String);
  switch (settled) {
    case 1:
      NSLog(@"[CanariPush] [ANNOUNCED] push in front: the page stood down for this message - "
            @"presented");
      *options = shown;
      break;
    case 0:
      NSLog(@"[CanariPush] [ANNOUNCED] push in front: not presented - its claim goes back to the "
            @"page");
      *options = UNNotificationPresentationOptionNone;
      break;
    case 2:
      NSLog(@"[CanariPush] [ANNOUNCED] push in front: the app's banner announces this message - not "
            @"presented");
      *options = UNNotificationPresentationOptionNone;
      break;
    case 3:
      NSLog(@"[CanariPush] [ANNOUNCED] push in front: its key left the ledger - presented, and "
            @"recorded as the extension's again");
      *options = shown;
      break;
    default:
      // The claim STANDS, so the page stands down for this message: presenting the push is the only
      // way it is announced at all.
      NSLog(@"[CanariPush] [ANNOUNCED] ERROR push in front: the ledger could not be settled (%@) - "
            @"presented, since its claim stands",
            dir == nil ? @"no App Group" : @"read, write or cache key failed");
      *options = shown;
      break;
  }
  return YES;
}

@implementation CanariNotificationDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:
             (void (^)(UNNotificationPresentationOptions options))completionHandler {
  UNNotificationRequest *request = notification.request;
  // THE POSTER DECIDES, and only a REMOTE PUSH is an arrival. A notification Canari posted itself
  // was handed to `CanariHandleFcmData` here too, which re-posted it (the type-less userInfo falls to
  // a "new message"), which came back here: a loop of sounds while the app was inactive (review of
  // #2843, F1).
  switch (CanariNotificationPosterOf(request)) {
    case CanariNotificationPosterPlugin: {
      // The page's own notification: the plugin answers (and tells the page) as it did when it held
      // the slot.
      id<UNUserNotificationCenterDelegate> plugin = g_forwardNotifDelegate;
      if ([plugin respondsToSelector:_cmd]) {
        [plugin userNotificationCenter:center
               willPresentNotification:notification
                 withCompletionHandler:completionHandler];
        return;
      }
      NSLog(@"[CanariPush] ERROR: a page notification is presented and no plugin delegate held the "
            @"slot at launch - shown as a banner by Canari");
      completionHandler(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionSound);
      return;
    }
    case CanariNotificationPosterShare:
      // The app is on screen: the share-ready signal has already imported the share and told the page.
      NSLog(@"[CanariShare] share banner while in the foreground - not shown, the page already has it");
      completionHandler(UNNotificationPresentationOptionNone);
      return;
    case CanariNotificationPosterCanari:
      // Posted by this file, ALREADY the product of an arrival: presented, never handled again.
      completionHandler(CanariOwnLocalPresentation(request));
      return;
    case CanariNotificationPosterPush:
      break;
  }
  // A REMOTE PUSH, AND EXACTLY ONE SURFACE FOR IT.
  // - Active: the arrival is handled (`CanariHandleFcmData` skips what the page shows, re-posts what
  //   shows in front - a `social` or `form_reminder`, presented above - and rings CallKit for a ring
  //   the page cannot), and the push itself is NOT presented, so nothing shows twice.
  // - Inactive (Notification Center pulled down, the launch window): the banner the extension drew
  //   IS the notification. Handling it here too decrypted it in-process and posted it again, and a
  //   `call_ring` rang CallKit beside its own banner.
  if (canari_ios_is_in_foreground()) {
    CanariPushProcessRemoteNotificationUserInfo(request.content.userInfo);
    // A message the extension claimed in the announced-messages ledger is settled there.
    UNNotificationPresentationOptions announced;  // written whenever the settle answers YES
    if (CanariSettleAnnouncedInFront(request.content.userInfo, &announced)) {
      completionHandler(announced);
      return;
    }
    // A push may share ONE identifier with a page post (a reaction): never answer None blind.
    CanariPresentForegroundPush(center, request.identifier, completionHandler);
  } else {
    completionHandler(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionSound |
                      UNNotificationPresentationOptionList);
  }
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
    didReceiveNotificationResponse:(UNNotificationResponse *)response
             withCompletionHandler:(void (^)(void))completionHandler {
  if (CanariNotificationPosterOf(response.notification.request) == CanariNotificationPosterPlugin) {
    // The page's own notification, posted by THIS process (`CanariPluginPostedThisProcess`): the
    // plugin emits `actionPerformed`, which the page's `onAction` routes (`useNotifications.svelte.ts`).
    // One posted by an earlier process is not classified here and takes Canari's path below.
    id<UNUserNotificationCenterDelegate> plugin = g_forwardNotifDelegate;
    if ([plugin respondsToSelector:_cmd]) {
      // FIRST: the resume this tap belongs to says it opens a page notification, whose conversation
      // only the page's own handler can name - the conversation left on screen is held until it
      // does (`PAGE_NOTIFICATION_OPENING`, resumeOpening.svelte.ts; the same string as the page's).
      // Only here: with no plugin to hand it to, no handler will name anything, and a hold would
      // wait for nothing.
      CanariNoteResumeOpening(@"fr.emse.canari://page-notification");
      NSLog(@"[CanariPush] notification tap on a page notification - handed to the plugin");
      [plugin userNotificationCenter:center
          didReceiveNotificationResponse:response
                   withCompletionHandler:completionHandler];
      return;
    }
    NSLog(@"[CanariPush] ERROR: a tap on a page notification and no plugin delegate held the slot "
          @"at launch - the app opens where it was");
    completionHandler();
    return;
  }
  NSDictionary *userInfo = response.notification.request.content.userInfo;
  if (CanariIsShareNotification(userInfo)) {
    NSLog(@"[CanariShare] share banner tapped - the share is imported on activation");
    completionHandler();
    return;
  }
  // A TAP IS NOT AN ARRIVAL: the payload is NOT handed to `CanariHandleFcmData` here - and so not to
  // `[FIRMessaging appDidReceiveMessage:]` either, which means FCM records no open. The message was
  // delivered when the banner was drawn; re-handling it from a tap on a backgrounded or killed app
  // (where `canari_ios_is_in_foreground()` is still false) decrypted it in this process and posted
  // it a second time. That call stood here while the plugin held the delegate slot, so it never ran
  // on a phone; it is removed in the change that makes this method reachable.

  // Notification quick actions (WP-XP-1): reply / mark as read fire even from a killed app - the
  // OS briefly relaunches the process to deliver this callback. Both reuse the background
  // outbox-drain machinery, never open the app or a deep link.
  if ([response.actionIdentifier isEqualToString:kCanariReplyActionId]) {
    NSString *groupId =
        [userInfo[@"groupId"] isKindOfClass:[NSString class]] ? userInfo[@"groupId"] : @"";
    NSString *text = @"";
    if ([response isKindOfClass:[UNTextInputNotificationResponse class]]) {
      text = ((UNTextInputNotificationResponse *)response).userText ?: @"";
    }
    long long notifiedAt = CanariNotifiedSentAt(userInfo);
    // The account the notification was addressed to, never whoever is signed in now (M3).
    NSString *recipientId = [userInfo[kCanariRecipientKey] isKindOfClass:[NSString class]]
                                ? userInfo[kCanariRecipientKey]
                                : @"";
    // The handler is passed on, never called here: a reply handed to the page holds it until the
    // page settles the reply (`CanariHoldQuickReply`). Passed WRAPPED: every path that completes it
    // runs off the main thread (the native send here, the page's settlement from Rust), and the
    // wrapper finishes on main.
    void (^finish)(void) = CanariFinishOnMain(completionHandler, @"quick reply");
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      CanariHandleQuickReplyAction(recipientId, groupId,
                                   [text stringByTrimmingCharactersInSet:
                                             [NSCharacterSet whitespaceAndNewlineCharacterSet]],
                                   notifiedAt, finish);
    });
    return;
  }
  if ([response.actionIdentifier isEqualToString:kCanariMarkReadActionId]) {
    NSString *groupId =
        [userInfo[@"groupId"] isKindOfClass:[NSString class]] ? userInfo[@"groupId"] : @"";
    long long notifiedAt = CanariNotifiedSentAt(userInfo);
    NSString *recipientId = [userInfo[kCanariRecipientKey] isKindOfClass:[NSString class]]
                                ? userInfo[kCanariRecipientKey]
                                : @"";
    // The work (file writes, the outbox drain's network round trip) stays off main; the response is
    // completed back ON MAIN. Called from the global queue it aborted the app relaunched in the
    // background - "Call must be made on main thread" - after the read had already gone out. The
    // action calls it once both halves are done, the notification's removal included.
    void (^finish)(void) = CanariFinishOnMain(completionHandler, @"mark read");
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      CanariHandleMarkReadAction(recipientId, groupId, notifiedAt, finish);
    });
    return;
  }

  NSString *deepLink = CanariTapDeepLink(userInfo);
  // THE TAP OPENS WHAT THE PAYLOAD NAMES (its `deepLink`, else the conversation its clear fields name,
  // `CanariTapDeepLink`), so an absent link is a payload that lost its field and says so: a post,
  // form or agenda push used to arrive with none (the server sent only postId / formId) and the tap
  // launched the app and stayed put, with nothing in the log.
  // A deep link carries ids, tokens and query parameters: the log names its SHAPE only (scheme +
  // host, and whether a query was present), never the path or the values.
  NSLog(@"[CanariPush] notification tap type=%@ deepLink=%@", userInfo[@"type"] ?: @"?",
        deepLink.length > 0 ? CanariDescribeDeepLink(deepLink)
                            : @"ABSENT - the payload names no target");
  // The page takes the link from durable state (`CanariQueueNotificationTap`), never from an
  // `openURL` on our own scheme: a cold start's tap arrives before the WebView exists.
  if (deepLink.length > 0) {
    // FIRST, before the page can be told: the resume this tap belongs to announces its link with
    // the foreground edge, so the conversation left on screen is not read (canari_ios.mm).
    CanariNoteResumeOpening(deepLink);
    CanariQueueNotificationTap(deepLink);
  }
  completionHandler();
}
@end

void CanariPushSetup(void) {
  g_mlsStateLock = [[NSLock alloc] init];
  g_cacheLock = [[NSLock alloc] init];
  // Before any plugin exists: every identifier this process posts is recorded from here on.
  CanariRecordNotificationsPostedThisProcess();
  if (g_quickReplyHolds == nil) {
    g_quickReplyHolds = [NSMutableDictionary dictionary];
  }
  canari_ios_set_quick_reply_ack_listener(CanariPageSettledQuickReply);
  canari_ios_set_background_flush_listeners(CanariBeginLeaveFlush, CanariEndLeaveFlush);
  g_notifDelegate = [[CanariNotificationDelegate alloc] init];
  // Set now for what arrives before launch completes; taken back at DidFinishLaunching from whatever
  // registered meanwhile (`CanariTakeNotificationDelegate`).
  [UNUserNotificationCenter currentNotificationCenter].delegate = g_notifDelegate;
  CanariRefreshNotificationCategories();
  // Incoming-call ring (WP-XP-5): PushKit VoIP registry + CallKit provider + handover hook.
  if (kCanariCallsEnabled) {
    CanariCallKitSetup();
  } else {
    NSLog(@"[CanariCallKit] calls disabled - PushKit registry and CallKit provider not installed");
  }

  [[NSNotificationCenter defaultCenter]
      addObserverForName:UIApplicationDidFinishLaunchingNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                BOOL added = CanariInstallRemoteNotificationHook();
#if __has_include(<FirebaseMessaging/FirebaseMessaging.h>)
                CanariInstallApnsTokenHook();
#endif
                // AFTER every method is added, once: a background launch for a silent frame
                // delivers it right after this notification, so UIKit must already see the method.
                if (added) {
                  CanariReassignAppDelegate();
                }
                // Every plugin has registered by now, and a cold start's tap is delivered next.
                CanariTakeNotificationDelegate();
              }];
  [[NSNotificationCenter defaultCenter]
      addObserverForName:UIApplicationDidBecomeActiveNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                CanariLogAppDelegateIdentity();
                CanariCheckNotificationDelegate(@"activation");
                CanariRemoveWithheldTrendNotifications();
              }];

#if __has_include(<FirebaseMessaging/FirebaseMessaging.h>)
  g_fcmPushDelegate = [[CanariFcmPushDelegate alloc] init];
  [FIRMessaging messaging].delegate = g_fcmPushDelegate;
  NSLog(@"[CanariPush] FCM delegate installed");
  // THE TOKEN IS NOT FETCHED HERE, and that is the fix rather than an omission. This block used to
  // call `tokenWithCompletion` on the spot, declaring itself the peer of Android's
  // MainActivity.onCreate force-read - but it copied a pattern whose precondition exists only on the
  // platform it was copied TO. Android reads its token at launch with nothing to wait for; iOS
  // cannot produce one before APNs answers, and APNs is not even asked until
  // `registerForRemoteNotifications` runs on DidFinishLaunching, which is AFTER this function. So
  // the call could not succeed, failed with "No APNS token specified before fetching FCM Token",
  // logged one line nobody could read on a device, and returned without writing. Measured
  // 2026-08-27: `push_token` had 49 android rows and had never held one ios row.
  // CanariSyncFcmTokenIfApnsReady below does the same work where the precondition can hold.
#else
  NSLog(@"[CanariPush] Firebase Messaging absent");
#endif
}

// --- A sign-out ends this device's push registration ------------------------------------------
//
// The iOS half of `push_registration.rs`, which writes both marks, strips the account's push files
// (the App Group copies included) and then sends `+endForSignOut`. What only this side can do: erase
// the Keychain push secret, and delete the FCM token so FCM stops delivering to this install for the
// account that left. The deletion needs the network, so it is OWED until it succeeds - the
// `push_token_deletion_owed` mark is the durable record, completed by `startPushService` (through
// `+completeOwedDeletion`) before it registers, and by every activation below before the old token
// could be mirrored again.
//
// Both methods BLOCK on the FCM completion, which FIRMessaging delivers on the main queue - so they
// refuse the main thread rather than deadlock it. Rust calls them from a blocking worker thread.

/// How long one attempt waits on FCM. The owed mark, not this bound, is what makes it complete.
static const int64_t kCanariPushDeleteTimeoutSec = 30;

/// The body of `+completeOwedDeletion`, run under its lock with the mark known to be on disk.
static BOOL CanariCompleteOwedDeletionLocked(void) {
#if __has_include(<FirebaseMessaging/FirebaseMessaging.h>)
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    NSLog(@"[CanariPush] ERROR: no data directory - the token deletion stays owed");
    return NO;
  }
  // FIRMessaging holds no token at all (APNs never answered, or it was already deleted): there is
  // no registration to end, and deleteToken would only fail on the absence.
  if ([FIRMessaging messaging].FCMToken != nil) {
    dispatch_semaphore_t answered = dispatch_semaphore_create(0);
    __block NSError *failure = nil;
    [[FIRMessaging messaging] deleteTokenWithCompletion:^(NSError *_Nullable error) {
      failure = error;
      dispatch_semaphore_signal(answered);
    }];
    long timedOut = dispatch_semaphore_wait(
        answered, dispatch_time(DISPATCH_TIME_NOW, kCanariPushDeleteTimeoutSec * NSEC_PER_SEC));
    if (timedOut != 0) {
      NSLog(@"[CanariPush] ERROR: FCM deleteToken did not answer - the token deletion stays owed");
      return NO;
    }
    if (failure != nil) {
      NSLog(@"[CanariPush] ERROR: FCM deleteToken failed - still owed: %@",
            CanariErrorReason(failure));
      return NO;
    }
  } else {
    NSLog(@"[CanariPush] no FCM token held - nothing to delete");
  }
  // An activation may have mirrored the old token while the deletion was owed; it is dead now.
  NSFileManager *fm = [NSFileManager defaultManager];
  [fm removeItemAtPath:[dir stringByAppendingPathComponent:@"fcm_token.txt"] error:nil];
  NSError *removeError = nil;
  NSString *owed = [dir stringByAppendingPathComponent:kPushTokenDeletionOwedFileName];
  if (![fm removeItemAtPath:owed error:&removeError] && [fm fileExistsAtPath:owed]) {
    NSLog(@"[CanariPush] ERROR: token deleted but the owed mark was not removed: %@",
          CanariErrorReason(removeError));
    return NO;
  }
  NSLog(@"[CanariPush] FCM token deleted - this install is no longer the previous account's push "
        @"destination");
  // The token the next sign-in registers, fetched under the lock so no other deletion runs between
  // the fetch and the mirror. Only once APNs has answered: before that FIRMessaging cannot mint
  // one, and the APNs callback (`CanariSyncFcmTokenIfApnsReady`) fetches it as soon as it can - so
  // a deletion on a cold start never waits on APNs. No server learns the token here: the stripped
  // push context is what keeps CanariPersistFcmToken from refreshing it on the backend.
  if ([FIRMessaging messaging].APNSToken == nil) {
    NSLog(@"[CanariPush] APNs not answered yet - the fresh FCM token is fetched when it does");
    return YES;
  }
  dispatch_semaphore_t fetched = dispatch_semaphore_create(0);
  __block NSString *fresh = nil;
  [[FIRMessaging messaging] tokenWithCompletion:^(NSString *_Nullable token,
                                                  NSError *_Nullable error) {
    if (error == nil) {
      fresh = token;
    }
    dispatch_semaphore_signal(fetched);
  }];
  if (dispatch_semaphore_wait(fetched, dispatch_time(DISPATCH_TIME_NOW,
                                                     kCanariPushDeleteTimeoutSec * NSEC_PER_SEC)) !=
          0 ||
      fresh.length == 0) {
    NSLog(@"[CanariPush] no fresh FCM token yet - the next activation fetches it");
    return YES;
  }
  CanariPersistFcmToken(fresh);
  return YES;
#else
  NSLog(@"[CanariPush] Firebase Messaging absent - no FCM token to delete");
  return YES;
#endif
}

@interface CanariPushRegistrationEnd : NSObject
+ (BOOL)endForSignOut;
+ (BOOL)completeOwedDeletion;
@end

@implementation CanariPushRegistrationEnd

+ (BOOL)endForSignOut {
  NSLog(@"[CanariPush] sign-out: erasing the push secret and deleting the FCM token");
  CanariPushSecretErase();
  // EVERY delivered notification goes, not a chosen few: this install holds one push registration at
  // a time, so all of them were addressed to the account signing out. Left, they showed its messages
  // to the next account, and a quick reply typed on one would be the old account's words (review of
  // #2843, M3 - the reply is also bound to the notification's own `recipientId`).
  [[UNUserNotificationCenter currentNotificationCenter] removeAllDeliveredNotifications];
  CanariSetBadgeCount(0);
  NSLog(@"[CanariPush] sign-out: the delivered notifications removed");
  return [self completeOwedDeletion];
}

+ (BOOL)completeOwedDeletion {
  if (!CanariPushTokenDeletionOwed()) {
    return YES;
  }
  if ([NSThread isMainThread]) {
    NSLog(@"[CanariPush] ERROR: token deletion asked on the main thread - refused, still owed");
    return NO;
  }
  // ONE DELETION AT A TIME, PROCESS-WIDE: the sign-out, `startPushService` and an activation can
  // all owe it at once, and two interleaved runs could each delete a token and fetch a fresh one,
  // leaving the mirror naming a token a later deletion killed. The mark is read again INSIDE the
  // lock, so a caller that waited finds the work done; the fresh token is fetched inside it too.
  @synchronized(self) {
    if (!CanariPushTokenDeletionOwed()) {
      NSLog(@"[CanariPush] token deletion completed by another caller");
      return YES;
    }
    return CanariCompleteOwedDeletionLocked();
  }
}

@end

/// A conversation's banners go with the conversation: its reader opened it here (`read_here`) or it
/// ended (`conversation_ended`). Reached from the page by `cancel_conversation_notifications`
/// (`commands/notifications.rs`) through the Objective-C runtime, not a symbol - `libapp.a` is linked
/// into the notification extension too, which does not carry this class.
@interface CanariConversationNotifications : NSObject
+ (BOOL)cancelForConversation:(NSString *)groupId;
@end

@implementation CanariConversationNotifications

+ (BOOL)cancelForConversation:(NSString *)groupId {
  if (groupId.length == 0) {
    NSLog(@"[CanariPush] cancelForConversation: empty conversation id - nothing taken down");
    return NO;
  }
  CanariCancelConversationNotification(groupId, nil);
  return YES;
}

@end

/// THE NOTICE BANNERS OF THE NOTIFICATION CENTER, listed and removed by where their tap leads (owner,
/// 2026-11-30: a booking or a follow request never left the Notification Center once seen). A social
/// or form push carries the `deepLink` the server wrote for its tap (`socialDeepLink`), top-level in
/// `userInfo` like every other key, and the page - which resolves it with the app's own router
/// (`noticeShade.ts`) - asks for the list and then names the links whose notice it has seen. A remote
/// push's request identifier is not one the notification plugin's `removeActive` can name, which is why
/// this is native. A message, a reaction to a message and a call are never listed: only `type` social or
/// form_reminder with a link. Reached from the page by `list_delivered_notices` and
/// `remove_delivered_notices` (`commands/notifications.rs`) through the Objective-C runtime, as
/// `CanariConversationNotifications` is.
@interface CanariNoticeBanners : NSObject
/// The deep links of the notice banners now delivered, newline-joined ("" for none), handed to `done`
/// ONCE, from the center's own completion handler. Nothing here waits: the caller (an async Rust
/// command) is resumed by the handler, so no thread is held and no clock decides when it ends.
+ (void)deliveredDeepLinksThen:(void (^)(NSString *joined))done;
/// Removes every delivered notice banner whose link is in `deepLinks` (newline-joined); the badge is
/// the unread-messages count, which a notice does not move.
+ (BOOL)removeDeliveredWithDeepLinks:(NSString *)deepLinks;
@end

/// The deep link a delivered request's userInfo names when it is a notice's, nil otherwise.
static NSString *CanariNoticeDeepLinkOf(NSDictionary *userInfo) {
  id type = userInfo[@"type"];
  if (![type isKindOfClass:[NSString class]] ||
      !([type isEqualToString:@"social"] || [type isEqualToString:@"form_reminder"])) {
    return nil;
  }
  // A reaction to a message rides on `social` too: its banner belongs to its conversation.
  if ([userInfo[@"reaction"] isKindOfClass:[NSString class]] &&
      [userInfo[@"reaction"] isEqualToString:@"true"]) {
    return nil;
  }
  id link = userInfo[@"deepLink"];
  return [link isKindOfClass:[NSString class]] && [(NSString *)link length] > 0 ? link : nil;
}

@implementation CanariNoticeBanners

+ (void)deliveredDeepLinksThen:(void (^)(NSString *joined))done {
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *delivered) {
    NSMutableOrderedSet<NSString *> *links = [NSMutableOrderedSet orderedSet];
    for (UNNotification *n in delivered) {
      NSString *link = CanariNoticeDeepLinkOf(n.request.content.userInfo);
      if (link != nil) [links addObject:link];
    }
    done([[links array] componentsJoinedByString:@"\n"]);
  }];
}

+ (BOOL)removeDeliveredWithDeepLinks:(NSString *)deepLinks {
  if (deepLinks.length == 0) {
    NSLog(@"[CanariPush] removeDeliveredWithDeepLinks: nothing named - nothing removed");
    return NO;
  }
  NSArray<NSString *> *wanted = [deepLinks componentsSeparatedByString:@"\n"];
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *delivered) {
    NSMutableArray<NSString *> *identifiers = [NSMutableArray array];
    for (UNNotification *n in delivered) {
      NSString *link = CanariNoticeDeepLinkOf(n.request.content.userInfo);
      if (link != nil && [wanted containsObject:link]) [identifiers addObject:n.request.identifier];
    }
    if (identifiers.count > 0) {
      [center removeDeliveredNotificationsWithIdentifiers:identifiers];
    }
    NSLog(@"[CanariPush] %lu notice banner(s) removed - their notice was seen",
          (unsigned long)identifiers.count);
  }];
  return YES;
}

@end

void CanariSyncFcmTokenIfApnsReady(void) {
#if __has_include(<FirebaseMessaging/FirebaseMessaging.h>)
  // The guard, and the reason this needs no timer and no retry count: the APNs token either has
  // arrived or it has not, `didBecomeActive` fires again on every foreground, and
  // didReceiveRegistrationToken covers the first acquisition independently. Nothing here waits.
  if ([FIRMessaging messaging].APNSToken == nil) {
    // Expected once per cold start: the first activation runs before APNs answers (about 40 ms
    // later on the iPhone 12, 2026-10-15), and that answer fetches the token itself. Seen on a
    // LATER activation, or with no "APNs token received" after it, APNs never answered.
    NSLog(@"[CanariPush] APNs token not here yet - the FCM token is fetched when it arrives");
    CanariWritePushDiagnostic(@"no-apns-token");
    return;
  }
  // A SIGN-OUT THAT COULD NOT DELETE ITS TOKEN IS COMPLETED HERE, and the old token is not mirrored:
  // it belongs to the account that left. AFTER the APNs guard, so on a cold start it runs from the
  // APNs callback rather than the first activation; `startPushService` completes it on its own
  // before any registration either way. The deletion fetches the fresh token.
  if (CanariPushTokenDeletionOwed()) {
    NSLog(@"[CanariPush] FCM token deletion owed by a sign-out - completing it");
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      [CanariPushRegistrationEnd completeOwedDeletion];
    });
    return;
  }
  [[FIRMessaging messaging] tokenWithCompletion:^(NSString *_Nullable token,
                                                  NSError *_Nullable error) {
    if (error != nil) {
      // APNs answered and FCM still refused - a different fault entirely from the guard above,
      // and the reason the report has to carry which of the two it was.
      NSLog(@"[CanariPush] fetching the FCM token failed: %@", CanariErrorReason(error));
      CanariWritePushDiagnostic(@"fcm-token-fetch-failed");
      return;
    }
    // Persisting an unchanged token is deliberate and cheap: this is the ONLY path that covers a
    // token which rotated while the app was killed, where didReceiveRegistrationToken never fires
    // because, from this launch's point of view, nothing changed.
    CanariPersistFcmToken(token);
    NSLog(@"[CanariPush] FCM token synchronised");
  }];
#else
  NSLog(@"[CanariPush] Firebase Messaging absent - no FCM token to sync");
#endif
}
