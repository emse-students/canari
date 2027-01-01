import CallKit
import Intents
import Security
import UIKit
import UserNotifications
import os

/// The extension's native log. A Swift `NSLog` reaches the unified log WHOLE as `<private>` on a
/// store build (the tab-bar plugin's line, `1.6.4-alpha.4`; this extension's, `1.6.5-alpha.1`): the
/// generic banner of a killed-app DM came with no readable reason. A `Logger`'s literal text is
/// public, and each interpolation here is marked public one by one - ids and id prefixes, counts,
/// states, outcome reasons, error domains and codes. Never a message text, a name or a key
/// (`nativeLogContent.test.ts` refuses one, and refuses any `NSLog` in this file).
enum NseLog {
  static let log = Logger(subsystem: "fr.emse.canari", category: "nse")
}

/// What a log line says of an error: its domain and code, never its text - a
/// `localizedDescription` often quotes the file it failed on, and it is marked public here. The
/// Objective-C twin is `CanariErrorReason` (`canari_push.h`); `nativeLogContent.test.ts` holds both.
private func errorReason(_ error: Error) -> String {
  let failure = error as NSError
  return "\(failure.domain) \(failure.code)"
}

/// Canari Notification Service Extension.
///
/// Runs in its own process for every incoming `mutable-content: 1` push and
/// rewrites the visible alert with the decrypted message text before it is shown
/// (WP-iOS-6). The server only ever sends ciphertext + metadata, so without this
/// extension the user would see the generic "Nouveau message" fallback baked into
/// the APNs payload (push-payload.ts `APNS_FALLBACK_BODY`).
///
/// It is a lean, self-contained peer of the in-app background handler
/// (`canari_push.mm` `CanariHandleMlsMessage` / `CanariHandleChannelMessage`): it
/// reuses the exact same Rust decrypt FFI (`canari_native_*`, linked from
/// libapp.a) but reads the MLS state, push context and channel keys from the
/// shared App Group container (`group.fr.emse.canari`). The app's copy of `mls.bin`
/// follows EVERY write of its state (`write_slot_mls_bin`, `concurrency.rs`) - not a
/// lifecycle event, which a process killed in the foreground never reaches; the rest
/// is mirrored at each activation. All decryption is read-only - the
/// extension never writes mls.bin. This is why the app's `g_mlsStateLock`
/// (canari_push.mm) never needs a cross-process peer here: see the doc comment at
/// its declaration for the full argument.
///
/// Richness (WP-iOS-7): the rewritten notification carries a per-conversation
/// `threadIdentifier` (stacked per chat instead of one flat "canari_messages"
/// thread), the sender name as a subtitle inside group chats, and the sender's
/// avatar as an attachment when it can be fetched in time.
class NotificationService: UNNotificationServiceExtension {
  /// App Group shared with the main app; the app mirrors the decrypt inputs here.
  private static let appGroupId = "group.fr.emse.canari"

  /// Files mirrored by the app into the App Group container (see canari_push.mm
  /// `CanariMirrorPushStateToAppGroup`).
  private static let mlsBinFile = "mls.bin"
  private static let pushContextFile = "push_context.json"
  private static let pushSecretFile = "push_secret.txt"
  /// Present while the app is in the foreground (`CanariSetAppGroupForegroundFlag`, canari_ios.mm).
  static let appInForegroundFile = "app_in_foreground"

  /// The alias of the install's native cache key (Rust `native_cache`, the only copy of the
  /// design), which seals `graine_seeds.json` and the push cache. Spelled in `native_cache.rs`,
  /// `NativeCacheKey.kt` and `canari_ios.mm` too; `nativeCacheSeal.test.ts` holds the four together.
  private static let nativeCacheKeyAlias = "canari_native_cache_key"

  /// Cap the decrypted preview length, matching the 200-char clamp the in-app path uses.
  private static let maxPreviewLength = 200

  /// FCM message cache file: the app pre-injects these entries at boot via
  /// `take_fcm_cache`, so a message decrypted while the app was killed shows up
  /// without waiting for the full MLS sync. Android twin:
  /// `CanariFirebaseMessagingService.writeFcmCache`.
  ///
  /// Written into the **App Group container**, not the extension's own Application Support:
  /// an app extension has its own data container, so the `app_data_dir` path the Android
  /// service and `take_fcm_cache` share resolves, inside this process, to a
  /// directory the app can never read. The App Group is the only storage the two processes
  /// have in common - it is already where `mls.bin` is read from. `CanariDrainAppGroupFcmCache`
  /// moves the entries into the app's own file on the next activation.
  private static let fcmCacheFileName = "fcm_message_cache.ndjson"

  /// Maximum number of entries kept in `fcm_message_cache.ndjson`.
  private static let maxFcmCacheEntries = 50

  /// The initials disc drawn when no avatar can be fetched - see `initialsImageUrl`. Twins of
  /// `kCanariInitialsSize` / `kCanariInitialsLetterRatio` in `canari_push.mm`, duplicated because
  /// the appex is a separate bundle.
  private static let kInitialsSize: CGFloat = 192
  private static let kInitialsLetterRatio: CGFloat = 0.4

  /// The palette-A "mention" trill (docs/wiki/frontend/sounds.md), bundled in this target and the
  /// app. The "message" and "reaction" trills are named by the server in the APNs `sound`; a mention
  /// is the one the server cannot see. Twin of `kCanariSoundMention` in `canari_push.mm`;
  /// `iosNotificationSounds.test.ts` holds the names together.
  private static let mentionSoundFile = "canari_gazouillis_mention.wav"
  /// The palette-A "message" trill, which the server names on a salon push it does not call a
  /// mention. Set here only to take back the mention trill the server named on a BLIND salon banner,
  /// whose mention nothing proved - see `channelBannerAttribution`.
  private static let messageSoundFile = "canari_gazouillis_message.wav"
  /// The "device" sound of the "a device was added to your account" notice (owner, 2026-12-13).
  private static let deviceSoundFile = "canari_gazouillis_device.wav"

  /// Serializes NSE writes to `fcm_message_cache.ndjson`. The NSE runs in a separate
  /// process from the app, so it does not need to share the app's lock, but its own
  /// concurrent invocations must serialize writes to avoid torn NDJSON.
  private static let fcmCacheLock = NSLock()
  /// The groups whose push was titled by the name the push carried, said once per process each
  /// (`groupTitle`), under `legacyTitledLock`.
  private static var legacyTitledGroups = Set<String>()
  private static let legacyTitledLock = NSLock()

  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttemptContent: UNMutableNotificationContent?
  /// The account a decrypted message's best attempt names (its sender, its text), set once that
  /// content is drawn - nil for every other run. Read by the expiry: an account that signed out
  /// since gets the blank banner, not this one (review of #3938). Under `deliveryLock`.
  private var namesContentOf: String?
  /// The title the server gives an alert whose actor it could not name (`push-payload.ts`: `title || 'Canari'`).
  /// It is the app name, not a person: a reaction never takes it for the actor.
  private static let genericAlertTitle = "Canari"
  /// This run's outcome record (`NseOutcomeLog`), written once by `finish` or the expiry.
  private var trace: NseOutcomeLog.Trace?
  /// The announced-messages key of the message this run draws (`noteAnnouncement`), claimed by
  /// `finish` in the step that hands the content over (`claimAnnouncement`). Nil when the run draws
  /// no keyable message.
  private var announceKey: String?
  /// The app's banners standing for exactly this message and nothing else (`applyBadgeCount`,
  /// which reads the delivered list anyway): removed once this run's banner, claimed after the
  /// page's, is handed over. A page banner covering other messages too is never removed.
  private var pageTwinIds: [String] = []
  /// Orders `finish` against `serviceExtensionTimeWillExpire`, which iOS calls on ANOTHER thread
  /// while the decrypt may still be running: the content is handed back exactly once.
  private let deliveryLock = NSLock()

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    let trace = NseOutcomeLog.Trace(kind: Self.string(request.content.userInfo["type"]) ?? "message")
    self.trace = trace
    let mutable = request.content.mutableCopy() as? UNMutableNotificationContent
    self.bestAttemptContent = mutable

    guard let content = mutable else {
      trace.end(outcome: "fallback", cause: "content-not-mutable")
      contentHandler(request.content)
      return
    }

    let userInfo = request.content.userInfo
    let type = Self.string(userInfo["type"]) ?? "message"
    // The footprint the run STARTS from (the process may be reused across pushes), so every
    // `stage=` line below reads against it.
    let entry = NseOutcomeLog.footprintMB()
    NseLog.log.notice(
      "[CanariNSE] didReceive type=\(type, privacy: .public) footprintMB=\(entry.now, privacy: .public) processPeakMB=\(entry.processPeak, privacy: .public)")  // log-safe: a push type label and two MiB counts
    // Every run first erases what this extension donated for an account no longer signed in -
    // the one process that can (`settleMessageDonations`).
    Self.settleMessageDonations {
      self.dispatch(type: type, userInfo: userInfo, content: content)
    }
  }

  /// Everything a push's payload can ask of this extension, whether it arrived in the push itself or
  /// was fetched for a content-free wake-up push (`handleWake`). The map is the same in both cases -
  /// the server builds both from one description (`describeQueuedFrame`).
  private func dispatch(type: String, userInfo: [AnyHashable: Any], content: UNMutableNotificationContent) {
    switch type {
    case "wake":
      handleWake(userInfo: userInfo, content: content)
    case "channel":
      handleChannelMessage(userInfo: userInfo, content: content)
    case "social" where Self.string(userInfo["reaction"]) == "true":
      // A reaction rides on `social` so that clients predating this change still render it
      // rather than dropping it into the MLS ladder - see notify-reaction in
      // chat-delivery-service. Its server-composed body is a French fallback for exactly those
      // clients; here it is replaced by one in the phone's own language.
      // `applyReactionContent` ends the run itself: it makes the banner a communication
      // notification, whose donation completes asynchronously.
      trace?.outcome = "server-content"
      applyReactionContent(userInfo: userInfo, content: content)
    case "call_ring":
      // The GENERIC ring alert of an iPhone with no VoIP token (calls.service `ringViaFcm`, no native
      // ring until CALLS_NATIVE_RING_COMPILED). It is NOT an MLS message: falling to the default
      // branch would overwrite the server's "Appel entrant" with the encrypted-message fallback and
      // add message buttons. The server's title and body are KEPT; only the filing is set here.
      applyGenericCallRing(userInfo: userInfo, content: content)
      trace?.outcome = "server-content"
      finish()
    case "social", "form_reminder":
      // Not encrypted, and since 2026-08-19 not composed by the server either: the payload carries
      // a `contentKey` and the two untranslatable pieces, and the sentence is written here in the
      // language chosen in the app. A payload without one only a server predating that change can
      // send, and its own `title`/`body` are then left untouched.
      //
      // `channel_read` used to be listed here too, and could never arrive: the extension runs on
      // `mutable-content: 1` ALERT pushes only, and buildInternalApnsRequest sends every silent
      // frame as `content-available: 1` / `apns-push-type: background`. A background push goes to
      // the app (canari_push.mm `CanariHandleFcmData`, which clears the channel's notification);
      // it never reaches this process. Listing it here read as "handled" and was a dead branch.
      // A CAMPUS TREND FOR A POST THIS DEVICE ALREADY DISPLAYED SHOWS NOTHING (owner, 2026-11-24,
      // "Verif sur l'appareil"): classified on the `contentKey`, never the wording. An extension
      // cannot withhold an alert push (no filtering entitlement - see `LevelDecision`), so the
      // nearest form is a blank, passive content: no banner, no sound, no wake. Never silent: the
      // outcome says it, and the log line keeps no post id.
      if Self.withholdsSeenTrend(userInfo: userInfo) {
        applySeenTrendWithheld(content: content)
        trace?.outcome = "seen-trend"
        finish()
        return
      }
      applyServerContent(userInfo: userInfo, content: content)
      applyQuietUpdate(userInfo: userInfo, content: content)
      trace?.mark("attach")
      attachSocialIcon(userInfo: userInfo, content: content)
      trace?.outcome = "server-content"
      finish()
    default:
      handleMlsMessage(userInfo: userInfo, content: content)
    }
  }

  /// A QUIET update of a post's one notification (owner, 2026-11-14): the server decided the post
  /// still has an unread bell row, so this replaces the delivered notification (same
  /// `apns-collapse-id`) without a sound and passively. The server already sent it so; this holds it
  /// whatever the payload's `aps` says, so no later rewrite can make a quiet update ring.
  private func applyQuietUpdate(
    userInfo: [AnyHashable: Any],
    content: UNMutableNotificationContent
  ) {
    guard Self.string(userInfo["quiet"]) == "true", Self.nonEmpty(Self.string(userInfo["collapseId"])) != nil
    else { return }
    content.sound = nil
    if #available(iOS 15.0, *) {
      content.interruptionLevel = .passive
    }
    NseLog.log.notice("[CanariNSE] social push is a quiet update of its post's notification")
  }

  /// Files the generic incoming-call alert: stacked under its conversation, opening it on a tap, and
  /// time-sensitive so it breaks through Focus. The wording is the server's own (localized from the
  /// device's `push_token.locale`, no caller and no conversation name) and is left untouched. The
  /// deep link carries NO `acceptCall`: nothing native answers a call yet, the app only opens the
  /// conversation. `canariCallId` lets a later `call_ring_end` remove this banner.
  private func applyGenericCallRing(
    userInfo: [AnyHashable: Any],
    content: UNMutableNotificationContent
  ) {
    let groupId = Self.string(userInfo["groupId"]) ?? ""
    let callId = Self.string(userInfo["callId"]) ?? ""
    if #available(iOS 15.0, *) {
      content.interruptionLevel = .timeSensitive
    }
    if groupId.isEmpty {
      NseLog.log.notice("[CanariNSE] call_ring with no groupId - banner kept without a deep link")
    } else {
      content.threadIdentifier = groupId
      if let link = Self.chatLink(groupId) { content.userInfo["deepLink"] = link }
    }
    if !callId.isEmpty {
      content.userInfo["canariCallId"] = callId
    }
  }

  /// Writes a server-sent notification's sentence here, in the language chosen inside Canari.
  ///
  /// The services are the only layer that cannot know the reader's language - no header carries it
  /// and no column stores it - so they send WHAT the notification is and this process says it. An
  /// absent key means a server older than that change, and an unknown one means a key this build
  /// does not know; both leave the payload's own alert untouched, which at least says something true, and
  /// both are logged, since after the shim is removed either is a payload that lost a field.
  private func applyServerContent(
    userInfo: [AnyHashable: Any],
    content: UNMutableNotificationContent
  ) {
    guard let key = Self.nonEmpty(Self.string(userInfo["contentKey"])) else {
      NseLog.log.notice("[CanariNSE] server push with no contentKey - leaving the payload's own alert title and body untouched")
      return
    }
    let locale = loadPushContext()?.locale
    let actor = Self.string(userInfo["actorName"]) ?? ""
    let arg = Self.string(userInfo["contentArg"]) ?? ""
    /// How many OTHER people the line names, for the keys that carry `contentCount`; 0 otherwise.
    let others = max(0, Int(Self.string(userInfo["contentCount"]) ?? "") ?? 0)

    /// A campus trend's body (owner, 2026-11-10): the followed account who liked the post, named in
    /// `actorName`, and how many others reacted in `contentCount` - one sentence per count form, so
    /// the plural is exact; the fixed sentence `fallback` when the server names nobody.
    func trendBody(_ fallback: String) -> String {
      if actor.isEmpty { return Self.localized(fallback, locale: locale) }
      switch others {
      case 0: return Self.localizedFormat("notif.social.campus_trend.liked_by", actor, locale: locale)
      case 1:
        return Self.localizedFormat("notif.social.campus_trend.liked_by_one", actor, locale: locale)
      default:
        return String(
          format: Self.localized("notif.social.campus_trend.liked_by_many", locale: locale),
          actor, String(others))
      }
    }

    /// Title from the actor, body from the fragment or a fixed sentence when it is empty.
    func actorTitled(_ stem: String) -> (String, String) {
      let body = arg.isEmpty ? Self.localized("notif.social.\(stem).body", locale: locale) : arg
      return (Self.localizedFormat("notif.social.\(stem).title", actor, locale: locale), body)
    }

    let composed: (String, String)?
    switch key {
    case "social_mention": composed = actorTitled("mention")
    case "social_reply": composed = actorTitled("reply")
    // A comment on MY post (owner, 2026-11-14): `contentCount` is how many OTHER people commented
    // while the post's notification stayed unread - "Alice et 4 autres ont commenté", the latest
    // comment as the body.
    case "social_comment":
      let (title, body) = actorTitled("comment")
      switch others {
      case 0: composed = (title, body)
      case 1:
        composed = (
          Self.localizedFormat("notif.social.comment.title_others_one", actor, locale: locale), body
        )
      default:
        composed = (
          String(
            format: Self.localized("notif.social.comment.title_others_many", locale: locale),
            actor, String(others)),
          body
        )
      }
    // The two publication notices take the same shape as a comment: the actor names the
    // title - an association for the first, a person for the second - and the post's own
    // opening is the body, or a fixed sentence when the post carries only images.
    case "social_association_post": composed = actorTitled("association_post")
    case "social_followed_post": composed = actorTitled("followed_post")
    // Republication (D38): the republishing, then the proposing, association names the title.
    case "social_association_repost": composed = actorTitled("association_repost")
    // WP-F6: the person who reposted names the title.
    case "social_member_repost": composed = actorTitled("member_repost")
    case "social_friend_reaction": composed = actorTitled("friend_reaction")
    case "social_friend_comment": composed = actorTitled("friend_comment")
    case "social_repost_proposed": composed = actorTitled("repost_proposed")
    // D38b: an association asks the AUTHOR to republish their personal post.
    case "social_repost_personal_requested": composed = actorTitled("repost_personal_requested")
    // Co-organisation (D39): the organising association names the title, the event is the body.
    case "social_coorganise_proposed": composed = actorTitled("coorganise_proposed")
    // A live started (WP-L7): the broadcaster names the title, the body is the fixed sentence.
    case "social_live_started": composed = actorTitled("live_started")
    // Someone mentioned the recipient in a live chat: the writer names the title, the body is the
    // live title or the fixed sentence.
    case "social_live_mention": composed = actorTitled("live_mention")
    // A follow request and its acceptance (WP-F2): the person names the title, fixed body.
    case "social_follow_request": composed = actorTitled("follow_request")
    case "social_follow_accepted": composed = actorTitled("follow_accepted")
    // A followed person's birthday: the person names the title, the body is the fixed sentence.
    case "social_birthday": composed = actorTitled("birthday")
    // A new person asks to join a conversation the reader is in: the person names the title, the
    // conversation's name is the body (a fixed phrase when it has none).
    // With no name to show (the lookup failed server-side) the title says "someone": an id never
    // reaches a lock screen. THE DEVICE NAMES THE CONVERSATION (sealed names, slice C): the server
    // knows no group's name, so the body is the name this phone holds for `groupId`; a name the push
    // still carries (a server before slice C) comes next. Android twin: `heldGroupName`.
    case "chat_join_ask":
      let body =
        heldGroupName(Self.string(userInfo["groupId"]) ?? "")
        ?? (arg.isEmpty ? Self.localized("notif.social.join_ask.body", locale: locale) : arg)
      composed = (
        actor.isEmpty
          ? Self.localized("notif.social.join_ask_anon.title", locale: locale)
          : Self.localizedFormat("notif.social.join_ask.title", actor, locale: locale),
        body
      )
    // The bookings' notices (WP-N): who acted names the title, the place (or the organiser's
    // word) is the body, a fixed sentence on a link-only space (Q-R5).
    case "social_booking_cancelled": composed = actorTitled("booking_cancelled")
    case "social_booking_withdrawn": composed = actorTitled("booking_withdrawn")
    case "social_booking_added": composed = actorTitled("booking_added")
    // An edit (owner, 2026-11-02): the booking was moved, or the reader taken off it.
    case "social_booking_changed": composed = actorTitled("booking_changed")
    case "social_booking_removed": composed = actorTitled("booking_removed")
    // A booking made on a space the reader manages (opt-in, decision 2026-12-13).
    case "social_booking_new": composed = actorTitled("booking_new")
    // The openings told to an association's followers (engagement WP-4): the association names
    // the title, the space's name or the event's title is the body.
    case "social_booking_open": composed = actorTitled("booking_open")
    case "social_event_open": composed = actorTitled("event_open")
    // A campus trend, told as a SUGGESTION (engagement WP-10, owner 2026-11-10): the title is
    // "Suggestion : " and the post's opening - "une publication" when the server sends none - and
    // the body names a followed account who liked it ("Aimée par Léa et 9 autres"), or a fixed
    // sentence when there is none. A post with no text but a picture or a video has its own key,
    // so a colon is never followed by nothing.
    case "social_campus_trend":
      composed = (
        arg.isEmpty
          ? Self.localized("notif.social.campus_trend.untitled", locale: locale)
          : Self.localizedFormat("notif.social.campus_trend.title", arg, locale: locale),
        trendBody("notif.social.campus_trend.body")
      )
    case "social_campus_trend_photo":
      composed = (
        Self.localized("notif.social.campus_trend_photo.title", locale: locale),
        trendBody("notif.social.campus_trend_photo.body")
      )
    case "social_campus_trend_video":
      composed = (
        Self.localized("notif.social.campus_trend_video.title", locale: locale),
        trendBody("notif.social.campus_trend_video.body")
      )
    // The reminder: nobody acted, a fixed title; the body is the place and the time.
    case "social_booking_reminder":
      composed = (
        Self.localized("notif.social.booking_reminder.title", locale: locale),
        arg.isEmpty ? Self.localized("notif.social.booking_reminder.body", locale: locale) : arg
      )
    // The reminder before an event the reader joined (owner, 2026-12-24): nobody acted, a fixed title;
    // the body is the event's title and its start.
    case "social_event_reminder":
      composed = (
        Self.localized("notif.social.event_reminder.title", locale: locale),
        arg.isEmpty ? Self.localized("notif.social.event_reminder.body", locale: locale) : arg
      )
    // The strike ladder's three notices to a broadcaster (WP-L8b): fixed sentences, no actor and
    // no fragment.
    // The two notices of a new item in a global admin's queue (owner, 2026-11-18) take the same
    // shape: fixed sentences, nothing variable (the content-free rule).
    case "social_live_cut", "social_live_suspended", "social_live_withdrawn",
      "social_live_reinstated", "social_admin_profile_correction", "social_admin_report",
      "social_admin_alumni_duplicate", "social_alumni_merge_done", "social_community_nickname_report",
      // The neutral "new activity" (owner, 2026-12-19): fixed sentences, nothing variable.
      "social_quiet_activity",
      // MiGallery has new photos of the reader (N1, opt-in): fixed sentences, nothing variable.
      "social_gallery_new_photos":
      let stem = String(key.dropFirst("social_".count))
      composed = (
        Self.localized("notif.social.\(stem).title", locale: locale),
        Self.localized("notif.social.\(stem).body", locale: locale)
      )
    // A reaction on MY post (owner, 2026-11-14): "12 réactions" once others reacted while the
    // post's notification stayed unread, naming the latest.
    case "social_reaction":
      switch others {
      case 0:
        composed = (
          Self.localized("notif.social.reaction.title", locale: locale),
          String(
            format: Self.localized("notif.social.reaction.body", locale: locale), actor, arg)
        )
      case 1:
        composed = (
          Self.localizedFormat("notif.social.reaction.title_count", String(others + 1), locale: locale),
          Self.localizedFormat("notif.social.reaction.body_others_one", actor, locale: locale)
        )
      default:
        composed = (
          Self.localizedFormat("notif.social.reaction.title_count", String(others + 1), locale: locale),
          String(
            format: Self.localized("notif.social.reaction.body_others_many", locale: locale),
            actor, String(others))
        )
      }
    // A watched form (owner, 2026-11-17): the association that runs it names the title and the
    // form's own title the body, the same facts as the bell row; each falls back to the fixed
    // sentence when the server sends none.
    // A waiting answer became a registration (owner, 2026-11-23) reads the same way, and so does
    // one whose place is held for its payment (`form_waitlist_promoted_payment_due`).
    case "form_opening_soon", "form_open", "form_waitlist_promoted",
      "form_waitlist_promoted_payment_due":
      let stem =
        key == "form_open"
        ? "form.open"
        : key == "form_waitlist_promoted"
          ? "form.waitlist_promoted"
          : key == "form_waitlist_promoted_payment_due"
            ? "form.waitlist_promoted_payment_due" : "form.opening_soon"
      composed = (
        actor.isEmpty
          ? Self.localized("notif.\(stem).title", locale: locale)
          : Self.localizedFormat("notif.\(stem).title_named", actor, locale: locale),
        arg.isEmpty
          ? Self.localized("notif.\(stem).body", locale: locale)
          : Self.localizedFormat("notif.\(stem).body_named", arg, locale: locale)
      )
    // A payment landed on a full form, to the form's managers: `arg` is the form's title only.
    case "form_paid_over_capacity":
      composed = (
        Self.localized("notif.form.paid_over_capacity.title", locale: locale),
        Self.localizedFormat("notif.form.paid_over_capacity.body", arg, locale: locale)
      )
    // The same, paid by a person on the form's waiting list: their place is kept, and the refund is
    // owed only if they are never registered. `arg` is the form's title only.
    case "form_paid_over_capacity_waitlisted":
      composed = (
        Self.localized("notif.form.paid_over_capacity_waitlisted.title", locale: locale),
        Self.localizedFormat("notif.form.paid_over_capacity_waitlisted.body", arg, locale: locale)
      )
    // An association's Lydia payments became active / were paused, to its payout managers: `arg`
    // is the association's name only.
    case "lydia_payments_active":
      composed = (
        Self.localized("notif.lydia_payments_active.title", locale: locale),
        Self.localizedFormat("notif.lydia_payments_active.body", arg, locale: locale)
      )
    case "lydia_payments_paused":
      composed = (
        Self.localized("notif.lydia_payments_paused.title", locale: locale),
        Self.localizedFormat("notif.lydia_payments_paused.body", arg, locale: locale)
      )
    // A payer refunded by an association: `arg` is the association's name only.
    case "lydia_refund_issued":
      composed = (
        Self.localized("notif.lydia_refund_issued.title", locale: locale),
        Self.localizedFormat("notif.lydia_refund_issued.body", arg, locale: locale)
      )
    // A delegate (a list) paused or resumed by its receiver: `arg` is the delegate's name only.
    case "delegation_revoked":
      composed = (
        Self.localized("notif.delegation_revoked.title", locale: locale),
        Self.localizedFormat("notif.delegation_revoked.body", arg, locale: locale)
      )
    case "delegation_receiver_not_ready":
      composed = (
        Self.localized("notif.delegation_receiver_not_ready.title", locale: locale),
        Self.localizedFormat("notif.delegation_receiver_not_ready.body", arg, locale: locale)
      )
    case "delegation_resumed":
      composed = (
        Self.localized("notif.delegation_resumed.title", locale: locale),
        Self.localizedFormat("notif.delegation_resumed.body", arg, locale: locale)
      )
    // The agenda's five. `arg` is the event's title; only `event_proposed` also names the actor.
    case "event_proposed":
      composed = (
        Self.localized("notif.event.proposed.title", locale: locale),
        String(format: Self.localized("notif.event.proposed.body", locale: locale), actor, arg)
      )
    case "event_validated":
      composed = (
        Self.localized("notif.event.validated.title", locale: locale),
        Self.localizedFormat("notif.event.validated.body", arg, locale: locale)
      )
    case "event_rejected":
      composed = (
        Self.localized("notif.event.rejected.title", locale: locale),
        Self.localizedFormat("notif.event.rejected.body", arg, locale: locale)
      )
    case "event_updated":
      composed = (
        Self.localized("notif.event.updated.title", locale: locale),
        Self.localizedFormat("notif.event.updated.body", arg, locale: locale)
      )
    case "event_deleted":
      composed = (
        Self.localized("notif.event.deleted.title", locale: locale),
        Self.localizedFormat("notif.event.deleted.body", arg, locale: locale)
      )
    case "event_pending":
      composed = (
        Self.localized("notif.event.pending.title", locale: locale),
        Self.localizedFormat("notif.event.pending.body", arg, locale: locale)
      )
    case "event_pending_coorganiser":
      composed = (
        Self.localized("notif.event.pending_coorganiser.title", locale: locale),
        Self.localizedFormat("notif.event.pending_coorganiser.body", arg, locale: locale)
      )
    case "event_pending_spaces":
      composed = (
        Self.localized("notif.event.pending_spaces.title", locale: locale),
        Self.localizedFormat("notif.event.pending_spaces.body", arg, locale: locale)
      )
    case "event_coorganiser_accepted":
      composed = (
        Self.localized("notif.event.coorganiser_accepted.title", locale: locale),
        Self.localizedFormat("notif.event.coorganiser_accepted.body", arg, locale: locale)
      )
    default:
      NseLog.log.notice("[CanariNSE] unknown contentKey=\(key, privacy: .public) - leaving the payload's own alert title and body untouched")
      composed = nil
    }

    guard let (title, body) = composed else { return }
    content.title = title
    content.body = body
  }

  /// Rewrites a reaction alert: the phone's own sentence, and the CONVERSATION's thread rather
  /// than the coarse `canari_social` one, so it groups with that conversation's notifications.
  ///
  /// Nothing here decrypts, because there is nothing to decrypt: the push carries an id, an emoji
  /// and who reacted. It used to carry 80 characters of the message in clear - the recipient is
  /// the message's AUTHOR, so the device already holds it and never needed a copy.
  private func applyReactionContent(
    userInfo: [AnyHashable: Any],
    content: UNMutableNotificationContent
  ) {
    let emoji = Self.string(userInfo["emoji"]) ?? ""
    let groupId = Self.string(userInfo["groupId"]) ?? ""
    let ctx = loadPushContext()
    // The actor's nickname in that conversation first (owner, 2026-11-14), else the name the server
    // titled the alert with. THE PAYLOAD'S ROOT HAS NO `title` KEY: the server's title lives in
    // `aps.alert.title`, which iOS has already put on `content.title`, so reading
    // the payload-root `title` key was always nil and an actor with no nickname came out nameless (owner,
    // 2026-12-22: a plain app icon and a "?" disc where the person's face belongs).
    let actorId = Self.string(userInfo["senderId"]) ?? ""
    let serverTitle = Self.nonEmpty(content.title).flatMap { $0 == Self.genericAlertTitle ? nil : $0 }
    // A REACTION FETCHED THROUGH A WAKE (the frame notice) HAS NO ALERT TITLE: its alert is the generic
    // wake line, so the actor's profile name comes from the fetched fields (`senderName`, on every
    // visible frame), as Android's `fallbackName` does - never a nameless banner.
    let fetchedName = Self.nonEmpty(Self.string(userInfo["senderName"]))
    let actorName =
      Self.conversationNicknameLookup(
        me: ctx?.userId, salon: false, conversation: groupId, label: "[REACTION_NAME]")(actorId)
      ?? serverTitle ?? fetchedName ?? ""
    NseLog.log.debug(
      "[CanariNSE] reaction actor named=\(!actorName.isEmpty, privacy: .public) group=\(groupId.prefix(8), privacy: .public)")
    // THE KIND, as a message push resolves it: the server's `isGroup`, else a name this phone holds
    // for the conversation (the device's copy lists groups only). A salon (`channel_<id>`) is neither.
    let isSalon = groupId.hasPrefix("channel_")
    let declared: Bool? = Self.string(userInfo["isGroup"]).map { $0 == "true" }
    // The install's cache key is read LAZILY (keychain): `heldGroupName` reads its own, and the
    // title call below reads it only for a group - a direct message touches the keychain not at all.
    let heldName: String? =
      (declared == nil && !isSalon && !groupId.isEmpty)
      ? heldGroupName(groupId, tag: "[GROUP_KIND]") : nil
    let isGroup: Bool = declared ?? (heldName != nil)
    // WHICH SOURCE DECIDED THE KIND, said once: a banner drawn as a DM that should be a group is
    // found from this line (declared by the push, a name the device holds, or neither).
    let kindSource = declared != nil ? "declared" : (heldName != nil ? "held-name" : "none")
    NseLog.log.notice(
      "[CanariNSE] reaction kind isGroup=\(isGroup, privacy: .public) source=\(kindSource, privacy: .public) salon=\(isSalon, privacy: .public)")  // log-safe: a fixed source label (declared, held-name, none) and two booleans
    var groupTitleText: String?
    if isGroup, let ctx = ctx {
      groupTitleText =
        heldName
        ?? Self.groupTitle(
          groupId: groupId, decrypted: nil, ctx: ctx, serverName: "",
          cacheKey: Self.retrieveNativeCacheKey(), serverAtMs: 0, declaredGroup: declared)
    }
    if isGroup {
      // A group reaction reads as a group message does: the group is the title, the actor the
      // subtitle. An unnamed group is "Conversation de groupe", never its first member.
      content.title = groupTitleText ?? Self.localized("notif.group.unnamed", locale: ctx?.locale)
      if !actorName.isEmpty { content.subtitle = actorName }
    } else if !actorName.isEmpty {
      content.title = actorName
    }
    // No emoji = a push from a reactor that predates the sealed emoji, or a salon: the server never
    // reads it (2026-12-30), so the sentence names the reaction without it.
    content.body = emoji.isEmpty
      ? Self.localized("notif.reaction.body.plain", locale: ctx?.locale)
      : Self.localizedFormat("notif.reaction.body", emoji, locale: ctx?.locale)
    if !groupId.isEmpty {
      content.threadIdentifier = groupId
    }
    // The actor's avatar and the badge, exactly as applyMessageContent does them. THIS EXTENSION IS
    // THE PATH THAT RUNS WHEN THE APP IS KILLED, and it used to stop at the sentence - so a
    // reaction arriving on a phone with Canari closed showed a blank icon and left the app-icon
    // count one too high, while the in-app path (canari_push.mm) and Android both did neither.
    var attachedFace = false
    var face: URL?
    if let ctx = ctx, let actorId = Self.nonEmpty(Self.string(userInfo["senderId"])) {
      face = fetchAvatar(ctx: ctx, userId: actorId)
    }
    if let face = face {
      attachedFace = attachImage(content: content, fileUrl: face, identifier: "avatar")
    }
    if !attachedFace {
      attachInitials(content: content, name: actorName)
    }
    applyBadgeCount(content: content, incomingThreadId: content.threadIdentifier)
    // THE COMMUNICATION STYLE, as a message banner gets it (owner, 2026-12-22): the actor's face as
    // the banner's avatar and, in a group, the group's name. The plain content above is complete and
    // is what an expiry delivers; this step calls `finish`. A salon keeps the plain banner: no
    // donation is made for a salon (the message path makes none either).
    if isSalon {
      NseLog.log.notice("[CanariNSE] communication style skipped reason=salon-reaction - the plain notification is delivered")
      finish()
      return
    }
    deliveryLock.lock()
    namesContentOf = ctx?.userId
    deliveryLock.unlock()
    applyCommunicationStyle(
      senderId: actorId, senderName: actorName, groupId: groupId,
      groupName: isGroup ? (content.title) : nil, face: face, mentionsMe: false,
      signedInUserId: ctx?.userId)
  }

  /// The picture on a SOCIAL push: an association's logo, or a person's photo.
  ///
  /// A social notification used to carry no image at all, so a post from an association arrived as
  /// a line of text while a MESSAGE from one of its officers arrived with their face on it -
  /// reported by the user on 2026-09-17. The reaction and message paths already did this; this is
  /// the third caller of the same two helpers, not a new mechanism.
  ///
  /// **THE PAYLOAD CARRIES AN ID AND NEVER A LOCATION.** `iconMediaId` is concatenated into the one
  /// public-media route this extension already knows and `iconUserId` goes through the
  /// authenticated avatar proxy, so a push can point this process at exactly two routes on its own
  /// origin and nowhere else. The server enforces the same at the other end (`publicMediaIconId`);
  /// both halves are needed, and this is the one that holds wherever a payload is composed.
  ///
  /// Does nothing when the push names no picture - an association with no logo, an anonymous actor -
  /// and nothing either for `iconSystem` = "1" (the SYSTEM actor, owner 2026-12-01): an iOS
  /// notification with no attachment shows the APP ICON, which IS the Canari mark, so the platform's
  /// notice already wears it. An initials disc would put "CA" where the mark belongs.
  private func attachSocialIcon(
    userInfo: [AnyHashable: Any],
    content: UNMutableNotificationContent
  ) {
    let mediaId = Self.nonEmpty(Self.string(userInfo["iconMediaId"]))
    let userId = Self.nonEmpty(Self.string(userInfo["iconUserId"]))
    if mediaId == nil && userId == nil { return }
    guard let ctx = loadPushContext() else { return }

    var fileUrl: URL?
    if let mediaId = mediaId {
      fileUrl = fetchPublicMedia(ctx: ctx, mediaId: mediaId)
    } else if let userId = userId {
      fileUrl = fetchAvatar(ctx: ctx, userId: userId)
    }
    if let fileUrl = fileUrl, attachImage(content: content, fileUrl: fileUrl, identifier: "avatar") {
      return
    }
    // A named picture that could not be fetched still falls back to initials, as the message path
    // does: the push said whose it was, so the notification can say so too.
    if let name = Self.nonEmpty(Self.string(userInfo["actorName"])) {
      attachInitials(content: content, name: name)
    }
  }

  /// A notification string from the EXTENSION's own `Localizable.strings`, in the app's language.
  ///
  /// The appex is a separate bundle from the app, so `Bundle.main` here is the extension and cannot
  /// see `canari_iOS/*.lproj`: the table is deliberately duplicated under `canari_NSE/*.lproj`.
  /// That split is the platform's, not a choice.
  ///
  /// `locale` is the Français/English chosen INSIDE Canari, mirrored into `push_context.json`.
  /// `Bundle.main` (French-first) is the fallback and `preferredLocalizations` is deliberately NOT
  /// consulted: it answers for the OS, which is a different setting from the one the user set.
  /// See `CanariLocaleBundle` in `canari_push.mm`, the app-process twin of this.
  private static func localeBundle(_ locale: String?) -> Bundle {
    guard let lang = locale, !lang.isEmpty else { return .main }
    if let path = Bundle.main.path(forResource: lang, ofType: "lproj"),
      let bundle = Bundle(path: path)
    {
      return bundle
    }
    let base = lang.split(separator: "-").first.map(String.init) ?? lang
    if let path = Bundle.main.path(forResource: base, ofType: "lproj"),
      let bundle = Bundle(path: path)
    {
      return bundle
    }
    return .main
  }

  private static func localized(_ key: String, locale: String?) -> String {
    localeBundle(locale).localizedString(forKey: key, value: key, table: nil)
  }

  private static func localizedFormat(_ key: String, _ arg: String, locale: String?) -> String {
    String(format: localized(key, locale: locale), arg)
  }

  override func serviceExtensionTimeWillExpire() {
    // The OS is about to kill the extension: deliver whatever we have (decrypted if
    // we got there, otherwise the server fallback) rather than losing the notification.
    NseLog.log.notice("[CanariNSE] time expired - delivering best attempt")
    // RECORDED BEFORE THE HANDOFF: iOS may end the process the moment the content is handed back.
    // The cause of an expiry is the stage the run reached, read by `end` under its own lock.
    trace?.end(outcome: "expired")
    deliveryLock.lock()
    let named = namesContentOf
    deliveryLock.unlock()
    // A message drawn for an account that signed out since is blanked, as the donation's own
    // completion does - read OUTSIDE the lock (a file read), applied under it by the blank.
    if let named = named, Self.signedInUserId() != named {
      NseLog.log.notice("[CanariNSE] time expired after a sign-out - the banner is blanked")
      blankSignedOutContent()
    }
    deliveryLock.lock()
    let handler = contentHandler
    contentHandler = nil
    deliveryLock.unlock()
    // `contentHandler` is cleared HERE as well: the decrypt is still running on the other thread,
    // and its own `finish` would otherwise hand a second content to a handler already answered.
    if let handler = handler, let content = bestAttemptContent {
      Self.holdSoundForCall(content)
      Self.logFiling(content, via: "expired")
      handler(content)
    }
  }

  /// Delivers the current best-attempt content exactly once, after writing the run's outcome.
  ///
  /// THE ANNOUNCED-MESSAGES CLAIM IS MADE HERE AND NOWHERE ELSE (review of #3968): under
  /// `deliveryLock`, in the step that takes the handler, so the expiry - which delivers the content
  /// UNSTAMPED - either went first and nothing is claimed (the app may then announce the message
  /// again: a double, never a loss), or waits for this step and finds nothing to deliver. A claim
  /// made earlier, during the decrypt, could be followed by the expiry's unstamped delivery: the
  /// ledger would say "the extension's" while the app read no stamp, the page would stand down,
  /// and an active app would answer the push `None` - the message seen nowhere. Nothing slow sits
  /// between the claim and the handoff: the key and the directory are read BEFORE the lock, and the
  /// page's twin is removed AFTER the handoff (a kill in between leaves a quiet double).
  private func finish() {
    let key = announceKey
    let dir = key == nil ? nil : Self.appGroupDir()
    let cacheKey = key == nil ? "" : Self.retrieveNativeCacheKey()
    deliveryLock.lock()
    let handler = contentHandler
    contentHandler = nil
    var afterPage = false
    if handler != nil, let content = bestAttemptContent {
      if let trace = trace {
        let outcome = trace.outcome
        trace.end(outcome: outcome ?? "fallback", cause: outcome == nil ? "no-outcome-set" : nil)
      }
      Self.holdSoundForCall(content)
      if let key = key {
        afterPage = claimAnnouncement(key: key, dir: dir, cacheKey: cacheKey, content: content)
      }
    }
    deliveryLock.unlock()
    guard let handler = handler, let content = bestAttemptContent else { return }
    Self.logFiling(content, via: "finish")
    handler(content)
    if afterPage, !pageTwinIds.isEmpty {
      UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: pageTwinIds)
      NseLog.log.notice("[CanariNSE] [ANNOUNCED] the app's banner of this message: \(self.pageTwinIds.count, privacy: .public) removed, replaced by this one")
    }
  }

  /// Records why this run falls back - the FIRST cause found is the one kept, since every later
  /// branch is a consequence of it.
  private func noteCause(_ cause: String) {
    trace?.noteCause(cause)
  }

  /// A CALL HOLDS THE PHONE'S SOUND (owner, 2026-10-31; calls-screen-and-sounds.md "The app's other sounds during a
  /// call"): the notification is still delivered and shown, only its sound goes. "A call is up" is
  /// the system's own record, `CXCallObserver`: any call CallKit knows and has not ended - this app's
  /// native ring and the calls answered on it, and a cellular call too, which is no time for a trill
  /// either. A call the app runs WITHOUT CallKit (an outgoing call, an in-app ring) is not in that
  /// record, so it is not covered here: that waits for CallKit on every call (calls.md).
  private static func holdSoundForCall(_ content: UNMutableNotificationContent) {
    guard content.sound != nil else { return }
    let up = CXCallObserver().calls.contains { !$0.hasEnded }
    guard up else { return }
    content.sound = nil
    NseLog.log.notice("[CanariNSE] a call is up - delivered without sound")
  }

  /// HOW THE NOTIFICATION IS FILED, for the cross-client rig on a BENCH build only (observable O13,
  /// docs/wiki/cross-client-ios.md): iOS has no channels, so a mention and a plain message differ by
  /// `interruptionLevel`, which nothing outside the process can read off a delivered notification.
  /// `CANARI_BENCH` is set by `ios.yml` for a `local_url` build and never for a store one, which
  /// `.github/scripts/bench-observables.sh` asserts on the archive. Twin: `CanariShowLocalNotification`.
  private static func logFiling(_ content: UNNotificationContent, via: String) {
    #if CANARI_BENCH
      var level = "unavailable"
      if #available(iOS 15.0, *) {
        switch content.interruptionLevel {
        case .passive: level = "passive"
        case .active: level = "active"
        case .timeSensitive: level = "timeSensitive"
        case .critical: level = "critical"
        @unknown default: level = "unknown(\(content.interruptionLevel.rawValue))"
        }
      }
      NseLog.log.notice(
        "[CanariNSE] filed interruptionLevel=\(level, privacy: .public) thread=\(content.threadIdentifier.prefix(8), privacy: .public) via=\(via, privacy: .public)"
      )
    #endif
  }

  /// The id a chat link may carry: `^[A-Za-z0-9_-]{1,128}$`. Twin of `CanariIsLinkId`.
  static func isLinkId(_ value: String) -> Bool {
    value.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil
  }

  /// THE ONE PLACE THE EXTENSION BUILDS A CHAT LINK FROM AN ID, and only from an id: a value
  /// carrying `/`, `?` or `#` would open another route than the conversation. Nil, logged with its
  /// length only, on a mismatch. Twin of `CanariChatLink` (canari_push.mm).
  static func chatLink(_ id: String, prefix: String = "") -> String? {
    guard isLinkId(id) else {
      NseLog.log.notice("[CanariNSE] chat link refused: the id is not an id (length=\(id.count, privacy: .public))")
      return nil
    }
    return "fr.emse.canari://chat/\(prefix)\(id)"
  }

  // MARK: - Outcome log ------------------------------------------------------

  /// THE OUTCOME OF EVERY RUN, WHERE THE APP CAN READ IT (P1 of 2026-11-01: iPhone notifications
  /// showing no content, and a user log that could say nothing about why). `NseLog` reaches only
  /// Console.app or a syslog on a tethered device; this writes into the App Group, and the app carries it into its
  /// own log (`take_nse_outcomes`, `commands/nse_outcomes.rs` - the contract is written there).
  ///
  /// One line per notification: `decrypted`, `fallback` with its `cause`, `server-content`,
  /// `call-blank`, `seen-trend` (a campus trend for a post the app already displayed, delivered blank), or `expired` (iOS asked the run to stop) - plus `killed`, which no run can write
  /// about itself: each run leaves an in-flight marker naming its pid and its last stage, and the
  /// app turns the marker of a process proven gone into that line. Every stage also samples the
  /// physical footprint, the number jetsam holds an extension to, so a kill for memory shows the
  /// footprint it reached. CODES AND NUMBERS ONLY: no text, no name, no user, device, group or
  /// message id is ever written, and the reader drops any key outside its allowlist.
  enum NseOutcomeLog {
    static let outcomesFile = "nse_outcomes.ndjson"
    static let rotatedFile = "nse_outcomes.1.ndjson"
    static let lockFile = "nse_outcomes.lock"
    static let inflightPrefix = "nse_inflight."
    /// A run whose line could not be appended WITHOUT WAITING leaves it here instead
    /// (`nse_done.<pid>.<n>.json`); the reader consumes it under its lock.
    static let donePrefix = "nse_done."
    /// The writer rotates past this many bytes, so the pair of files stays bounded (~64 KiB).
    static let rotateBytes = 32 * 1024

    private static let sequenceLock = NSLock()
    private static var sequence = 0

    /// The process's physical footprint in MiB - what jetsam compares with the extension's limit -
    /// now, and the PROCESS's peak since it started (the kernel's own ledger, so an allocation that
    /// came and went between two samples is still counted). The process peak is NOT a run's: the
    /// system reuses an extension process across pushes, so it can carry an earlier run's peak - it
    /// is logged as its own field (`processPeakMB`) and never written into a run's record.
    /// `(-1, -1)` when the task refuses the read.
    static func footprintMB() -> (now: Int, processPeak: Int) {
      var info = task_vm_info_data_t()
      var count = mach_msg_type_number_t(
        MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
      let kr = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
          task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
      }
      guard kr == KERN_SUCCESS else { return (-1, -1) }
      let now = Int(info.phys_footprint / 1_048_576)
      return (now, max(now, Int(info.ledger_phys_footprint_peak / 1_048_576)))
    }

    /// The device's continuous uptime (`mach_continuous_time`, ticks, sleep included), stamped into
    /// every marker as `up`: the app's reader proves a marker of an EARLIER BOOT by finding its `up`
    /// greater than its own, read after the marker - a clock that only moves forward within one boot
    /// can only go back across a reboot. A one-sided proof, never a guess: an earlier boot's marker
    /// stamped lower than the reader's uptime is left to the pid proof (twin: `continuous_ticks` in
    /// `commands/nse_outcomes.rs`).
    ///
    /// NOT `kern.bootsessionuuid`, which this extension's sandbox refuses with `EPERM` at every launch
    /// (iPhone 12, `v1.6.5-alpha.2`), so its boot proof never ran and the refusal was a line at every
    /// cold start. NOT `kern.boottime`, which Darwin recomputes when the clock is stepped (NTP, a time
    /// zone or a manual change), so a live run would read as another boot's and be reported `killed`.
    /// The uptime is a clock read, not a sysctl the sandbox filters (owed: the bench reading).
    static func uptimeTicks() -> UInt64 { mach_continuous_time() }

    /// One run's record: what it is, how far it got, and what it decided. EVERY mutable property is
    /// read and written under `lock`, because the expiry reads it from another thread while the
    /// decrypt is still writing it; the marker is written and removed under the same lock.
    final class Trace {
      /// What the run is: the push's `type`, and for a wake-up push the type of the frame it fetched
      /// ([rekind]) - so `[NSE_OUTCOME]` keeps its message/channel split under `push_mode = wake`.
      var kind: String {
        get { locked { kindValue } }
      }
      private var kindValue: String
      let startedAtMs: Int64
      /// The run's sequence in this process, from 1: with the pid and `startedAtMs` it is the
      /// run's identity, since two runs of one process can start in the same millisecond. Carried
      /// by the file names AND the record, so the reader can match a line to its marker.
      let sequence: Int
      private let started = Date()
      private let markerName: String
      private let doneName: String
      private let lock = NSLock()
      private var stageValue = "start"
      private var peakValue: Int
      private var causeValue: String?
      private var outcomeValue: String?
      private var stateKBValue: Int?
      /// Set once by `end`: no marker is written after it, so an expired run never comes back as
      /// an in-flight marker the app would later report `killed`.
      private var written = false

      /// What the run produced, set by its handler; `end` writes it.
      var outcome: String? {
        get { locked { outcomeValue } }
        set { locked { outcomeValue = newValue } }
      }
      /// Size of the MLS state the run loaded, in KiB.
      var stateKB: Int? {
        get { locked { stateKBValue } }
        set { locked { stateKBValue = newValue } }
      }

      init(kind: String) {
        kindValue = kind
        startedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
        peakValue = NseOutcomeLog.footprintMB().now
        NseOutcomeLog.sequenceLock.lock()
        NseOutcomeLog.sequence += 1
        let n = NseOutcomeLog.sequence
        NseOutcomeLog.sequenceLock.unlock()
        sequence = n
        markerName = "\(NseOutcomeLog.inflightPrefix)\(getpid()).\(n).json"
        doneName = "\(NseOutcomeLog.donePrefix)\(getpid()).\(n).json"
        locked { writeMarkerLocked() }
      }

      private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
      }

      /// A wake-up run becomes the kind of the frame it fetched, before that frame is dispatched, so
      /// the record says `message` or `channel` as a full push's would. Rewrites the marker, so a kill
      /// after this point is filed under the fetched kind too. A no-op once the run has ended.
      func rekind(_ kind: String) {
        locked {
          guard !written else { return }
          kindValue = kind
          writeMarkerLocked()
        }
      }

      /// Records why the run falls back - the FIRST cause found is kept, every later branch being a
      /// consequence of it.
      func noteCause(_ cause: String) {
        locked {
          if causeValue == nil { causeValue = cause }
        }
      }

      /// Enters a stage: samples the footprint, SAYS it, and rewrites the in-flight marker, so a kill
      /// in this stage is reported with it. The line is what a syslog reading compares across builds
      /// - the footprint entering each stage and the peak so far - so a stage that starts costing
      /// memory is seen before jetsam is the one to say it. A no-op once the run has ended.
      func mark(_ stage: String) {
        locked {
          guard !written else { return }
          stageValue = stage
          let footprint = NseOutcomeLog.footprintMB()
          peakValue = max(peakValue, footprint.now)
          let (now, peak, processPeak) = (footprint.now, peakValue, footprint.processPeak)
          NseLog.log.notice(
            "[CanariNSE] stage=\(stage, privacy: .public) footprintMB=\(now, privacy: .public) peakMB=\(peak, privacy: .public) processPeakMB=\(processPeak, privacy: .public)")  // log-safe: a fixed stage label and three MiB counts
          writeMarkerLocked()
        }
      }

      /// Writes this run's one line and removes its marker, under the lock - only the first call
      /// writes. The cause is written for `fallback` (the first noted) and `expired` (the stage it
      /// reached), never for another outcome. The append never WAITS for the app's reader: when it
      /// does not append (the lock held, or the cause it names), the record is written atomically
      /// under the run's own `nse_done.*` name, and the marker is removed after it.
      func end(outcome result: String, cause finalCause: String? = nil) {
        locked {
          guard !written else { return }
          written = true
          peakValue = max(peakValue, NseOutcomeLog.footprintMB().now)
          let why: String?
          switch result {
          case "expired": why = stageValue
          case "fallback": why = finalCause ?? causeValue ?? "unknown"
          default: why = nil
          }
          let record = recordLocked(outcome: result, cause: why)
          // Copied out first: a `Logger` interpolation is an escaping autoclosure, which may not
          // name `self`'s properties implicitly.
          let (cause, stage, peak) = (why ?? "-", stageValue, peakValue)
          NseLog.log.notice(
            "[CanariNSE] outcome=\(result, privacy: .public) cause=\(cause, privacy: .public) stage=\(stage, privacy: .public) peakMB=\(peak, privacy: .public)")
          guard let dir = NotificationService.appGroupDir() else {
            NseLog.log.notice("[CanariNSE] outcome: App Group unavailable - not recorded")
            return
          }
          let marker = dir.appendingPathComponent(markerName)
          defer { removeMarker(marker) }
          let appended = NseOutcomeLog.append(record, dir: dir)
          if case .appended = appended { return }
          // THE DONE RECORD IS WRITTEN UNDER ITS OWN NAME, ATOMICALLY, AND ONLY THEN IS THE MARKER
          // REMOVED: the app's listing sees the marker, the done record, or both - never a marker
          // carrying an outcome, never a moment with neither. Both at once is one run, which the
          // reader settles by its (pid, at, n).
          guard let data = try? JSONSerialization.data(withJSONObject: record) else {
            NseLog.log.error(
              "[CanariNSE] outcome: ERROR not appended (\(appended.reason, privacy: .public)) and not encoded for a done record"
            )
            return
          }
          do {
            try data.write(to: dir.appendingPathComponent(doneName), options: .atomic)
            NseLog.log.notice(
              "[CanariNSE] outcome: not appended (\(appended.reason, privacy: .public)) - left as a done record for the app to take"
            )
          } catch {
            NseLog.log.error(
              "[CanariNSE] outcome: ERROR not appended (\(appended.reason, privacy: .public)) and no done record: \(errorReason(error), privacy: .public)"
            )
          }
        }
      }

      private var elapsedMs: Int { Int(Date().timeIntervalSince(started) * 1000) }

      /// Removes the run's marker; already gone is the expected answer when nothing was ever written.
      private func removeMarker(_ marker: URL) {
        if unlink(marker.path) != 0, errno != ENOENT {
          NseLog.log.error(
            "[CanariNSE] outcome: ERROR in-flight marker NOT removed errno=\(errno, privacy: .public) - the app may count this finished run killed"
          )
        }
      }

      private func recordLocked(outcome: String?, cause: String?) -> [String: Any] {
        NseOutcomeLog.record(
          // `kindValue`, not `kind`: this runs under `lock`, which NSLock does not re-enter.
          kind: kindValue, at: startedAtMs, n: sequence, outcome: outcome, cause: cause,
          stage: stageValue, ms: elapsedMs, peakMB: peakValue, stateKB: stateKBValue)
      }

      /// Called with `lock` held.
      private func writeMarkerLocked() {
        guard !written, let dir = NotificationService.appGroupDir() else { return }
        var fields = recordLocked(outcome: nil, cause: nil)
        fields["up"] = NSNumber(value: NseOutcomeLog.uptimeTicks())
        guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return }
        do {
          try data.write(to: dir.appendingPathComponent(markerName), options: .atomic)
        } catch {
          NseLog.log.notice("[CanariNSE] outcome: in-flight marker not written: \(errorReason(error), privacy: .public)")
        }
      }
    }

    /// The record of a run, the ONLY place its keys are named (the reader's typed allowlist must
    /// hold every one - `nseOutcomes.test.ts`). `outcome` is nil for an in-flight marker.
    static func record(
      kind: String, at: Int64, n: Int, outcome: String?, cause: String?, stage: String, ms: Int,
      peakMB: Int, stateKB: Int?
    ) -> [String: Any] {
      var record: [String: Any] = [:]
      record["v"] = 1
      record["at"] = at
      record["n"] = n
      record["kind"] = kind
      if let outcome = outcome { record["outcome"] = outcome }
      if let cause = cause { record["cause"] = cause }
      record["stage"] = stage
      record["ms"] = ms
      record["peakMB"] = peakMB
      if let kb = stateKB { record["stateKB"] = kb }
      record["pid"] = Int(getpid())
      return record
    }

    /// What an append did - and, when it did not append, WHY, so the caller logs the true cause
    /// rather than calling every refusal a busy log.
    enum Appended {
      case appended
      /// The app's reader holds the lock: the ordinary reason for a done record.
      case busy
      case notEncoded
      case lockNotOpened(errno: Int32)
      case lockNotTaken(errno: Int32)
      case logNotOpened(errno: Int32)
      case logNotMeasured(errno: Int32)
      /// `notCutBackErrno` is set when `ftruncate` failed too, and a torn line may stay in the file.
      case shortWrite(wrote: Int, of: Int, errno: Int32, notCutBackErrno: Int32?)

      var reason: String {
        switch self {
        case .appended: return "appended"
        case .busy: return "log busy"
        case .notEncoded: return "line not encoded"
        case .lockNotOpened(let e): return "lock file not opened errno=\(e)"
        case .lockNotTaken(let e): return "lock not taken errno=\(e)"
        case .logNotOpened(let e): return "log not opened errno=\(e)"
        case .logNotMeasured(let e): return "log not measured errno=\(e)"
        case .shortWrite(let wrote, let total, let e, let notCutBack):
          let cut = notCutBack.map { "ERROR torn line NOT cut back errno=\($0)" } ?? "cut back"
          return "short write \(wrote)/\(total) errno=\(e) \(cut)"
        }
      }
    }

    /// Appends one line under the cross-process lock the app's reader takes too, rotating first
    /// when the file is past `rotateBytes`. NON-BLOCKING: this runs on the path that hands the
    /// content back, so a lock the app holds answers `.busy` at once and the caller keeps the
    /// record. Every other refusal names its own cause.
    static func append(_ record: [String: Any], dir: URL) -> Appended {
      guard let data = try? JSONSerialization.data(withJSONObject: record) else {
        return .notEncoded
      }
      let lockFd = open(dir.appendingPathComponent(lockFile).path, O_WRONLY | O_CREAT, 0o644)
      guard lockFd >= 0 else { return .lockNotOpened(errno: errno) }
      defer { close(lockFd) }
      guard flock(lockFd, LOCK_EX | LOCK_NB) == 0 else {
        return errno == EWOULDBLOCK ? .busy : .lockNotTaken(errno: errno)
      }
      defer { flock(lockFd, LOCK_UN) }
      let path = dir.appendingPathComponent(outcomesFile).path
      if let size = (try? FileManager.default.attributesOfItem(atPath: path))?[.size] as? Int,
        size >= rotateBytes
      {
        let rotated = dir.appendingPathComponent(rotatedFile).path
        unlink(rotated)
        if rename(path, rotated) != 0 {
          NseLog.log.notice("[CanariNSE] outcome: rotation failed errno=\(errno, privacy: .public)")
        }
      }
      let fd = open(path, O_WRONLY | O_APPEND | O_CREAT, 0o644)
      guard fd >= 0 else { return .logNotOpened(errno: errno) }
      defer { close(fd) }
      // The size BEFORE this line, measured under the lock: a short write is cut back to it, so a
      // torn line never stays in the file to glue itself to the next one.
      var info = stat()
      guard fstat(fd, &info) == 0 else { return .logNotMeasured(errno: errno) }
      let before = info.st_size
      var bytes = [UInt8](data)
      bytes.append(0x0A)
      let wrote = bytes.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
      if wrote != bytes.count {
        let writeErrno = errno
        let truncateErrno: Int32? = ftruncate(fd, before) == 0 ? nil : errno
        return .shortWrite(
          wrote: wrote, of: bytes.count, errno: writeErrno, notCutBackErrno: truncateErrno)
      }
      return .appended
    }
  }

  // MARK: - Content-free wake-up push ------------------------------------------

  /// What one wake fetch became - the twin of Android's `WakeAnswer.Outcome`.
  private enum WakeFetch {
    /// The data map the full push would have carried (a `queuedMessageId` wake).
    case frame([String: String])
    /// An ENVELOPE wake's answer (WP-W5): the data map the full `sendPushToUser` push carried beside
    /// `aps`, and the `presentation` the full push's `aps` decided (title, body, thread, sound,
    /// interruption level); the second map is empty when the answer carried none.
    case push([String: String], [String: String])
    /// The queued row was drained or acknowledged since the push left, or the envelope was swept by
    /// the app opening (its registration), or is not this device's.
    case gone
    /// No frame; the stage that failed, as a LETTER-ONLY token (`wakeStatusToken` for an HTTP
    /// status): it becomes the run's cause `wake-<stage>`, and `[NSE_OUTCOME]` keeps only causes
    /// that pass `is_code_token` - no digit, no id - so a token with a status code in it would be
    /// dropped, and the evidence with it.
    case failed(String)
  }

  /// An HTTP status as a letter-only token, for a cause `is_code_token` keeps.
  private static func wakeStatusToken(_ status: Int) -> String {
    switch status {
    case 400: return "http-bad-request"
    case 401: return "http-unauthorized"
    case 403: return "http-forbidden"
    case 404: return "http-not-found"
    case 429: return "http-throttled"
    case 500...599: return "http-server-error"
    default: return "http-other"
    }
  }

  /// A CONTENT-FREE WAKE-UP PUSH (`push_mode = wake`, owner 2026-11-02;
  /// docs/wiki/backlog.d/push-payloads-content-free-push.md): Apple carried only
  /// `type`, `queuedMessageId` and `silent`, and a generic `Canari` / `Nouveau message`. The frame is
  /// fetched with the device's PushSecret, merged into the notification's `userInfo` (so the tap and
  /// every later reader see the full push), then dispatched through the same switch.
  ///
  /// A FAILED FETCH IS NEVER LEFT AS THE GENERIC TEXT: the body says the message could not be loaded,
  /// the line is an ERROR, and the run's outcome is `fallback` with its own cause. A `gone` answer
  /// says the app already has the message, and is filed passive.
  ///
  /// A wake names exactly ONE of a queued MLS row (`queuedMessageId`, answered `frame`) and an
  /// envelope (`envelopeId`, answered `push`; WP-W5, `wakeVersion` 2) - see `WakeRef`.
  private func handleWake(userInfo: [AnyHashable: Any], content: UNMutableNotificationContent) {
    let silent = Self.string(userInfo["silent"]) == "true"
    trace?.mark("wake-fetch")
    guard let ctx = loadPushContext() else {
      NseLog.log.error(
        "[CanariNSE] [PUSH_WAKE] ERROR push_context \(Self.pushContextRefusal(), privacy: .public) - the message cannot be fetched"
      )
      // WHY it could not be read, as letters: before the first unlock after a reboot the file exists
      // and data protection refuses it - expected for that window, and told apart from a real loss.
      noteCause("wake-\(Self.pushContextCause())")
      trace?.outcome = "fallback"
      applyWakeUnavailable(content: content, locale: nil)
      finish()
      return
    }
    guard let ref = Self.wakeRef(userInfo: userInfo) else {
      NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR a wake push naming neither or both of queuedMessageId and envelopeId (server defect)")
      noteCause("wake-no-id")
      trace?.outcome = "fallback"
      applyWakeUnavailable(content: content, locale: ctx.locale)
      finish()
      return
    }
    NseLog.log.notice("[CanariNSE] [PUSH_WAKE] fetching source=\(ref.label, privacy: .public) id=\(ref.id.prefix(8), privacy: .public) silent=\(silent, privacy: .public)")
    switch fetchWake(ref: ref, silent: silent, ctx: ctx) {
    case .frame(let fields):
      let type = fields["type"] ?? "message"
      NseLog.log.notice("[CanariNSE] [PUSH_WAKE] fetched type=\(type, privacy: .public) - dispatched as the full push")
      // From here the run is the frame it fetched: `[NSE_OUTCOME]` keeps its message/channel split.
      trace?.rekind(type)
      var merged = userInfo
      for (key, value) in fields { merged[key] = value }
      content.userInfo = merged
      dispatch(type: type, userInfo: merged, content: content)
    case .push(let fields, let presentation):
      let type = fields["type"] ?? ""
      NseLog.log.notice("[CanariNSE] [PUSH_WAKE] fetched envelope type=\(type, privacy: .public) presentation=\(!presentation.isEmpty, privacy: .public) - dispatched as the full push")
      trace?.rekind(type)
      var merged = userInfo
      for (key, value) in fields { merged[key] = value }
      content.userInfo = merged
      // What the full push's `aps` decided OUTSIDE the data map goes on the content first, so the
      // handlers below start from the state a full push would have given them.
      applyWakePresentation(presentation, content: content)
      removeSupersededPostDeliveries(fields: fields)
      dispatch(type: type, userInfo: merged, content: content)
    case .gone:
      NseLog.log.notice("[CanariNSE] [PUSH_WAKE] gone - drained or acknowledged since the push, filed passive")
      content.body = Self.localized("notif.wake.gone", locale: ctx.locale)
      content.sound = nil
      content.interruptionLevel = .passive
      trace?.outcome = "server-content"
      finish()
    case .failed(let stage):
      NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR fetch failed stage=\(stage, privacy: .public) - drawn as not loaded")
      noteCause("wake-\(stage)")
      trace?.outcome = "fallback"
      switch ref {
      case .queued(let queuedMessageId):
        // THE ROW IS RECORDED AS ALERTED ONLY WHEN THE NOTICE REALLY ALERTS: a silent (passive) wake, or
        // one carrying no sound, rang nobody - claiming its row would make the page show the real
        // message quietly, and a mention would never ring.
        if !silent, content.sound != nil {
          noteWakeNoticeAnnouncement(queuedMessageId: queuedMessageId)
        } else {
          NseLog.log.notice("[CanariNSE] [ANNOUNCED] the wake notice is silent - its row is not claimed, the page alerts for the message")
        }
      case .envelope:
        // AN ENVELOPE WAKE NAMES NO KIND AND NO LEVEL, so nothing says whether the conversation is
        // muted or mentions-only: the line is QUIET (no sound, passive), as Android's is, and no row
        // is claimed (an envelope is no queue row). The envelope stays on the server, unserved,
        // until the app opens and registers; the app's own lists are authoritative then.
        content.sound = nil
        content.interruptionLevel = .passive
        NseLog.log.notice("[CanariNSE] [PUSH_WAKE] the not-loaded notice of an envelope is filed quiet (no level on the wake)")
      }
      applyWakeUnavailable(content: content, locale: ctx.locale)
      finish()
    }
  }

  /// What a wake names: exactly one of a queued MLS row or an envelope. Android twin: `WakeAnswer.Ref`.
  private enum WakeRef {
    case queued(String)
    case envelope(String)

    /// The id, whichever source it names.
    var id: String {
      switch self {
      case .queued(let id), .envelope(let id): return id
      }
    }

    /// The source, as a log word.
    var label: String {
      switch self {
      case .queued: return "queued"
      case .envelope: return "envelope"
      }
    }

    /// The query parameter the route reads this id from; naming both is a `400` server side.
    var idParam: String {
      switch self {
      case .queued: return "messageId"
      case .envelope: return "envelopeId"
      }
    }
  }

  /// The wake's identity, or nil when it names none or both (a server defect the caller accuses). An
  /// empty value is absent.
  private static func wakeRef(userInfo: [AnyHashable: Any]) -> WakeRef? {
    let queued = Self.string(userInfo["queuedMessageId"]) ?? ""
    let envelope = Self.string(userInfo["envelopeId"]) ?? ""
    if !queued.isEmpty, envelope.isEmpty { return .queued(queued) }
    if !envelope.isEmpty, queued.isEmpty { return .envelope(envelope) }
    return nil
  }

  /// The kinds an ENVELOPE may bring to this extension: the ALERT kinds of `sendPushToUser`. Any
  /// other type would fall through `dispatch` into the MLS decrypt ladder, so it is refused at the
  /// fetch. A silent envelope (a salon read) never reaches the extension - it goes to the app
  /// (`canari_push.mm`, which has its own allowlist). Android twin: `WakeAnswer.ENVELOPE_TYPES`.
  private static let envelopeAlertTypes: Set<String> = ["social", "form_reminder", "channel"]

  /// Puts on the content what the full push's `aps` decided and the data map does not carry (the
  /// answer's `presentation`): the alert's title and body, the thread that stacks it, its sound and
  /// its interruption level. A wake's own alert names nothing (`Canari`, no thread, the message
  /// trill for every kind), so without this every social and reaction banner would be filed under no
  /// thread and ring the wrong sound. An empty presentation changes nothing (and is said).
  private func applyWakePresentation(
    _ presentation: [String: String], content: UNMutableNotificationContent
  ) {
    guard !presentation.isEmpty else {
      NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR an envelope answer without presentation - the wake's own alert is kept")
      noteCause("wake-no-presentation")
      return
    }
    if let title = Self.nonEmpty(presentation["title"]) { content.title = title }
    if let body = Self.nonEmpty(presentation["body"]) { content.body = body }
    if let thread = Self.nonEmpty(presentation["threadId"]) { content.threadIdentifier = thread }
    if let sound = Self.nonEmpty(presentation["sound"]) {
      content.sound = UNNotificationSound(named: UNNotificationSoundName(sound))
    } else {
      content.sound = nil
    }
    switch presentation["interruptionLevel"] ?? "" {
    case "":
      content.interruptionLevel = .active
    case "passive":
      content.interruptionLevel = .passive
    default:
      // The value is echoed as one of FIXED words (the level is the server's string, never logged raw).
      switch presentation["interruptionLevel"] ?? "" {
      case "active":
        NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR an interruption level this build does not apply (active) - the wake's own level is kept")
      case "timeSensitive":
        NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR an interruption level this build does not apply (timeSensitive) - the wake's own level is kept")
      case "critical":
        NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR an interruption level this build does not apply (critical) - the wake's own level is kept")
      default:
        NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR an interruption level this build does not know (other) - the wake's own level is kept")
      }
    }
    NseLog.log.notice("[CanariNSE] [PUSH_WAKE] presentation applied sound=\(content.sound != nil, privacy: .public) quiet=\(presentation["interruptionLevel"] == "passive", privacy: .public)")
  }

  /// ONE LIVE NOTIFICATION PER POST, on a wake (owner, 2026-11-14): the full push replaces the
  /// post's delivered notification through `apns-collapse-id`, an HTTP header a wake cannot carry
  /// (it would name the post to Apple). So the extension does it: the delivered notifications that
  /// carry the same `collapseId` go before this one is handed over. A reaction to a chat message
  /// keeps its header on the wake (opaque), so it is left to APNs.
  private func removeSupersededPostDeliveries(fields: [String: String]) {
    guard let collapseId = Self.nonEmpty(fields["collapseId"]), fields["reaction"] != "true" else {
      return
    }
    let center = UNUserNotificationCenter.current()
    let sem = DispatchSemaphore(value: 0)
    // The callback runs on another queue and may run AFTER the wait gave up: the list is only ever
    // touched under this lock, and a late callback finds `closed` set and writes nothing.
    let lock = NSLock()
    var superseded: [String] = []
    var closed = false
    center.getDeliveredNotifications { delivered in
      lock.lock()
      if !closed {
        for n in delivered where (n.request.content.userInfo["collapseId"] as? String) == collapseId {
          superseded.append(n.request.identifier)
        }
      }
      lock.unlock()
      sem.signal()
    }
    let answered = sem.wait(timeout: .now() + 2.0) == .success
    lock.lock()
    closed = true
    let ids = superseded
    lock.unlock()
    guard answered else {
      NseLog.log.warning("[CanariNSE] [PUSH_WAKE] WARN delivered list not read in time - the post's earlier notification may stay (a duplicate banner, never a loss)")
      return
    }
    guard !ids.isEmpty else {
      NseLog.log.notice("[CanariNSE] [PUSH_WAKE] no earlier notification of this post to replace")
      return
    }
    center.removeDeliveredNotifications(withIdentifiers: ids)
    NseLog.log.notice("[CanariNSE] [PUSH_WAKE] \(ids.count, privacy: .public) earlier notification(s) of this post replaced")
  }

  /// The "not loaded" notice announces a message nobody here can name: the wake knows only the queue
  /// row it was sent for. `finish` claims that row in the shared ledger (`row:<id>`, Rust
  /// `announced::row_key`), and the page - which decrypts the same row later and sends it as
  /// `frameId` - finds it announced and does not alert a second time.
  private func noteWakeNoticeAnnouncement(queuedMessageId: String) {
    guard let rawKey = canari_announced_row_key(queuedMessageId) else {
      NseLog.log.notice("[CanariNSE] [ANNOUNCED] the wake notice is not claimed by row: no row id - the app may announce the message again")
      return
    }
    announceKey = String(cString: rawKey)
    canari_free_string(rawKey)
    NseLog.log.notice("[CanariNSE] [ANNOUNCED] the wake notice is claimed by its queue row")
  }

  /// The body a wake-up gets when its message could not be fetched: it says so, never the generic
  /// "Nouveau message" that would read as a message with nothing in it.
  private func applyWakeUnavailable(content: UNMutableNotificationContent, locale: String?) {
    content.body = Self.localized("notif.wake.unavailable", locale: locale)
  }

  /// `GET /api/mls/push/wake` for one queued row OR one envelope, with the device's own ids and
  /// PushSecret - the auth `fetch-proto` uses. One request, bounded by `syncRequest`'s own timeout; no
  /// retry. Each source refuses the other's answer status (a queued row answers `frame`, an envelope
  /// `push`), as Android's `WakeAnswer` does; `silent` is asked only of a queued row, because an
  /// envelope's silence is stored with it.
  private func fetchWake(ref: WakeRef, silent: Bool, ctx: PushContext) -> WakeFetch {
    #if CANARI_BENCH
      // A BENCH build only (`bench_native_store` op `refuse_wake`): the flag file the app raised in the
      // App Group makes this fetch fail as a transport failure, so the refused wake is readable while
      // APNs still arrives. Absent from every store archive (`bench-observables.sh`).
      if let dir = Self.appGroupDir(),
        FileManager.default.fileExists(atPath: dir.appendingPathComponent("bench_refuse_wake").path)
      {
        NseLog.log.notice("[CanariNSE] [BENCH] wake fetch refused by the bench flag")
        return .failed("transport")
      }
    #endif
    guard let secret = loadPushSecret() else { return .failed("no-push-secret") }
    let id = Self.encode(ref.id)
    let u = Self.encode(ctx.userId)
    let d = Self.encode(ctx.deviceId)
    var urlStr = "\(ctx.baseUrl)/api/mls/push/wake?\(ref.idParam)=\(id)&userId=\(u)&deviceId=\(d)"
    if case .queued = ref { urlStr += "&silent=\(silent ? "true" : "false")" }
    // Never a cached answer: the same URL is asked again for the same row, and a stale `frame`
    // would draw a message already read (the server also says `Cache-Control: no-store`).
    guard
      let (data, status) = syncRequest(
        method: "GET", urlStr: urlStr, secret: secret, body: nil,
        cachePolicy: .reloadIgnoringLocalCacheData)
    else {
      return .failed("transport")
    }
    guard status == 200 else {
      NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR status=\(status, privacy: .public)")
      return .failed(Self.wakeStatusToken(status))
    }
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return .failed("unreadable-body")
    }
    let answer = (json["status"] as? String) ?? ""
    if answer == "gone" { return .gone }
    var expected = "frame"
    if case .envelope = ref { expected = "push" }
    guard answer == expected else {
      NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR an answer status that is not this source's for a \(ref.label, privacy: .public) wake - refused")
      return .failed(answer == "frame" || answer == "push" ? "wrong-answer" : "unknown-status")
    }
    guard let raw = json["fields"] as? [String: Any] else {
      return .failed(expected == "push" ? "push-without-fields" : "frame-without-fields")
    }
    var fields: [String: String] = [:]
    for (key, value) in raw {
      if let text = value as? String { fields[key] = text }
    }
    guard let type = fields["type"], !type.isEmpty else {
      return .failed(expected == "push" ? "push-without-type" : "frame-without-type")
    }
    // A frame that is itself a wake would loop the dispatcher back into a fetch.
    guard type != "wake" else { return .failed("frame-is-a-wake") }
    if expected == "frame" { return .frame(fields) }
    // An envelope is dispatched only to a kind this extension draws; anything else would fall into
    // the MLS decrypt ladder.
    guard Self.envelopeAlertTypes.contains(type) else {
      NseLog.log.error("[CanariNSE] [PUSH_WAKE] ERROR an envelope of type=\(type, privacy: .public) is not an alert kind of this extension - refused")
      return .failed("push-type-not-allowed")
    }
    var presentation: [String: String] = [:]
    if let rawPresentation = json["presentation"] as? [String: Any] {
      for (key, value) in rawPresentation {
        if let text = value as? String { presentation[key] = text }
      }
    }
    return .push(fields, presentation)
  }

  // MARK: - MLS (direct message / group) --------------------------------------

  private func handleMlsMessage(userInfo: [AnyHashable: Any], content: UNMutableNotificationContent) {
    let groupId = Self.string(userInfo["groupId"]) ?? ""
    let groupName = Self.string(userInfo["groupName"]) ?? ""
    // THE CONVERSATION'S KIND, WHICH `groupName` COULD NOT CARRY. An empty name meant a DM, a group
    // nobody named, and a group row the server could not read - three states as one. `nil` means the
    // push did not say, and a reader must then keep whatever it did before. Android twin:
    // `CanariFirebaseMessagingService`, same key.
    let isGroup: Bool? = Self.string(userInfo["isGroup"]).map { $0 == "true" }
    let senderName = Self.string(userInfo["senderName"]) ?? ""
    let senderId = Self.string(userInfo["senderId"]) ?? ""
    let queuedMessageId = Self.string(userInfo["queuedMessageId"]) ?? ""
    let inlineProto = Self.string(userInfo["proto"]) ?? ""
    // The member's level for this conversation, when it is `mentions` - see `levelDecision`.
    let notifLevel = Self.string(userInfo["notifLevel"])

    trace?.mark("push-context")
    guard let ctx = loadPushContext() else {
      NseLog.log.notice("[CanariNSE] push_context \(Self.pushContextRefusal(), privacy: .public) - fallback")
      noteCause("no-push-context")
      trace?.outcome = "fallback"
      applyMessageContent(
        content: content, senderName: senderName, groupName: groupName, declaredGroup: isGroup,
        // No context means no mirrored locale either, so this one sentence falls back to the main
        // bundle - French. It is the honest answer: nothing on the device knows better here.
        body: Self.fallbackText(
          senderName: senderName, groupName: groupName, declared: isGroup, locale: nil),
        groupId: groupId,
        senderId: senderId, ctx: nil, media: nil,
        level: Self.levelDecision(level: notifLevel, mentioned: nil, myUserId: nil, groupId: groupId))
      return
    }

    // Resolve the ciphertext: inline when it fit in the payload, else fetch it by id.
    if ctx.deviceKeyB64.isEmpty { noteCause("no-device-key") }
    var protoB64 = inlineProto
    if protoB64.isEmpty, !queuedMessageId.isEmpty {
      trace?.mark("fetch-proto")
      protoB64 = fetchProtoFromBackend(queuedMessageId: queuedMessageId, ctx: ctx) ?? ""
    }

    var decrypted: DecryptResult?
    if !protoB64.isEmpty {
      decrypted = runDecryptLadder(ctx: ctx, groupId: groupId, senderId: senderId, protoB64: protoB64)
    } else {
      noteCause(queuedMessageId.isEmpty ? "no-proto" : "proto-fetch-failed")
    }

    // Call signaling over MLS (WP-XP-5, killed-app path). Current callers send it silent, so it never
    // reaches this extension; only an old or crafted client sends it as an alert. It must never
    // surface as a message, and an invite NEVER RINGS: the one ring is the server's `call_ring`
    // (`applyGenericCallRing`, VoIP, FCM), the only one that passed calls_mode, the conversation's
    // permission, the video rule and blocks. The NSE cannot drop a push (no filtering entitlement),
    // so both deliver blank; a control event that ended the call also clears its ring banner.
    if let call = decrypted, call.type == "call_invite" {
      NseLog.log.notice("[CanariNSE] call_invite over MLS: not a ring - delivered blank, the server's call_ring is the only one")
      trace?.outcome = "call-blank"
      applyCallControlContent(content: content, callId: call.callId ?? "", ended: false)
      return
    }
    if let call = decrypted, call.type == "call_control" {
      trace?.outcome = "call-blank"
      applyCallControlContent(content: content, callId: call.callId ?? "", ended: call.callEnded)
      return
    }
    // A REACTION FRAME IS NOT A MESSAGE (owner, 2026-12-30). The server wakes the author's devices on a
    // reaction frame it cannot read, naming the account in a clear hint; it is drawn here as a REACTION
    // (`applyReactionContent`: the actor, the phone's own sentence, the conversation's thread), never as an
    // alerting message line, never cached (`writeFcmCache` is for messages) and never counted as unread.
    // The fetch says `reactionNotice`, so a frame that FAILED to decrypt is still known for what it is:
    // the plain sentence is drawn, because the author learns somebody reacted (the essential is never
    // lost) where the generic "new message" line would say a message arrived, which is false. Android
    // twin: `presentReactionFrame`.
    // A DECRYPTED FRAME THAT IS NOT A REACTION draws nothing, whatever the hint says: the hint is the
    // sender's clear claim, and honouring it would let a member make this phone draw a text past the
    // Messages switch. The alert cannot be dropped from an extension, so it is delivered blank.
    if Self.string(userInfo["reactionNotice"]) == "true", let other = decrypted, other.type != "reaction" {
      NseLog.log.notice("[CanariNSE] reactionNotice hint on a frame that is not a reaction - delivered blank")
      trace?.outcome = "reaction-blank"
      applyCallControlContent(content: content, callId: "", ended: false)
      return
    }
    if decrypted?.type == "reaction"
      || (decrypted == nil && Self.string(userInfo["reactionNotice"]) == "true")
    {
      let target = decrypted?.reactionTargetAuthor ?? ""
      if !target.isEmpty, target.lowercased() != ctx.userId.lowercased() {
        // The hint is the sender's clear claim; the frame's own claim decides. The alert cannot be
        // dropped from an extension, so it is delivered blank, as a call signal is.
        NseLog.log.notice("[CanariNSE] reaction frame targets another author - delivered blank")
        trace?.outcome = "reaction-blank"
        applyCallControlContent(content: content, callId: "", ended: false)
        return
      }
      var info = userInfo
      info["emoji"] = decrypted?.reactionEmoji ?? ""
      // ONE BANNER PER REACTION: a frame has no collapse id (an HTTP header of the wake would name the
      // message to Apple), so the extension replaces the earlier delivery of the same reactor and
      // message itself, as it does for a post.
      let key = "reaction:\(groupId):\(senderId):\(decrypted?.reactionMessageId ?? "")"
      if !(decrypted?.reactionMessageId ?? "").isEmpty {
        content.userInfo["collapseId"] = key
        removeSupersededPostDeliveries(fields: ["collapseId": key])
      }
      trace?.outcome = decrypted != nil ? "reaction" : "reaction-plain"
      applyReactionContent(userInfo: info, content: content)
      return
    }
    trace?.outcome = decrypted != nil ? "decrypted" : "fallback"

    // THE NAME THE BANNER GIVES THE SENDER: their nickname in THIS conversation, from the phone's
    // copy (owner, 2026-11-14), else the push's profile name. The cache row keeps the profile name -
    // the app resolves its own labels. Android twin: `shownName`.
    let shownName =
      Self.conversationNicknameLookup(
        me: ctx.userId, salon: false, conversation: groupId, label: "[NOTIF_NAME]")(senderId)
      ?? senderName
    // THE INSTALL'S CACHE KEY, READ ONCE FOR THIS PUSH: it seals the cache row and opens the
    // group's sealed name, so a missing key is said once, not once per reader.
    let cacheKey = Self.retrieveNativeCacheKey()
    // THE KIND, WHEN THE PUSH DID NOT SAY (a group row the server could not read): the device's own
    // copy answers, since it lists groups only. A server that knows no group name sends an empty
    // `groupName`, which on an undeclared kind read as a direct message and titled a renamed group
    // with its sender (backlog p2). Neither declared nor held: said at error, the banner then keeps
    // the sender's title because nothing says it is a group. Android twin: `kindIsGroup`.
    let heldName: String? =
      isGroup == nil ? heldGroupName(groupId, tag: "[GROUP_KIND]", cacheKey: cacheKey) : nil
    let kindIsGroup: Bool? = isGroup ?? (heldName != nil ? true : nil)
    if isGroup == nil, kindIsGroup == nil {
      NseLog.log.warning("[CanariNSE] [GROUP_KIND] group=\(groupId.prefix(8), privacy: .public) the push declared no kind and the device holds no group name - titled as a direct message")
    }
    let body =
      decrypted?.text
      ?? Self.fallbackText(
        senderName: shownName, groupName: groupName, declared: kindIsGroup, locale: ctx.locale)

    // Cache decrypted messages so the app can pre-inject them at boot. Do not cache
    // call signaling or empty fallback bodies. Android twin: writeFcmCache after the
    // call branches.
    if let msg = decrypted, msg.type != "call_invite", msg.type != "call_control" {
      writeFcmCache(
        groupId: groupId, senderId: senderId, senderName: senderName, groupName: groupName,
        isGroup: isGroup, result: msg, cacheKey: cacheKey)
    }

    // ONE NOTIFICATION PER MESSAGE: this banner is claimed in the ledger the app shares, keyed by
    // the sender and the sender's instant - an undecrypted message has no instant, and is not
    // claimed. The claim itself is made by `finish`, with the handoff (`claimAnnouncement`).
    if let msg = decrypted {
      noteAnnouncement(conversation: groupId, senderId: senderId, at: msg.sentAt)
    }
    // A GROUP IS TITLED BY THE NAME THE DEVICE HOLDS (sealed names, slice B), for EVERY group push:
    // the one Rust rule reads the App Group's copy, else a name the push still carries, else the
    // members' first names (owner, 2026-11-17). Android twin: `titleName` in `presentFrame`.
    // A name statement in the plaintext is LEARNED into the device's copy by the title call
    // (2026-12-09), and the held-name shortcut yields to it - BUT NEVER FOR A PUSH THE SERVER DECLARED
    // A DM (`isGroup == false`): a DM peer holds the same MLS keys and can send a rename frame, and a
    // DM's title is its peer's. Undeclared (nil) is a server fault (the row could not be read), rare, and healed at the next
    // WebView restatement, which drops any id it no longer lists.
    let learnsName = isGroup != false && !(decrypted?.nameStatementJson ?? "").isEmpty
    let titleName =
      (kindIsGroup == true || learnsName)
      ? ((learnsName ? nil : heldName) ?? Self.groupTitle(
        groupId: groupId, decrypted: decrypted, ctx: ctx, serverName: groupName,
        cacheKey: cacheKey,
        serverAtMs: Self.serverInstantMs(userInfo["createdAt"]), declaredGroup: isGroup) ?? groupName)
      : groupName
    applyMessageContent(
      content: content, senderName: shownName, groupName: titleName, declaredGroup: kindIsGroup,
      body: body,
      groupId: groupId, senderId: senderId, ctx: ctx, media: decrypted,
      level: Self.levelDecision(
        level: notifLevel, mentioned: decrypted?.mentionedUserIds, myUserId: ctx.userId,
        groupId: groupId))
  }

  /// The name this phone holds for the group `groupId` (`group_names.json` in the App Group, sealed,
  /// written by the app), or nil when it holds none - for a server push that names a conversation
  /// the server cannot name (sealed names, slice C: the join-request push). The same Rust rule as
  /// `groupTitle`, asked with no members: only its `"source": "sealed"` answer is a name. Every
  /// reason there is none is said here. Android twin: `CanariFirebaseMessagingService.heldGroupName`.
  private func heldGroupName(
    _ groupId: String, tag: String = "[JOIN_ASK]", cacheKey: String? = nil
  ) -> String? {
    if groupId.isEmpty {
      NseLog.log.notice("[CanariNSE] \(tag, privacy: .public) the push names no group")
      return nil
    }
    guard let ctx = loadPushContext() else {
      NseLog.log.notice("[CanariNSE] \(tag, privacy: .public) group=\(groupId.prefix(8), privacy: .public) no push context")
      return nil
    }
    guard let dir = Self.appGroupDir() else {
      NseLog.log.error("[CanariNSE] \(tag, privacy: .public) group=\(groupId.prefix(8), privacy: .public) ERROR no App Group container")
      return nil
    }
    guard
      let raw = canari_native_unnamed_group_title(
        dir.path, ctx.userId, groupId, "", ctx.locale, cacheKey ?? Self.retrieveNativeCacheKey(), "", 0, -1)
    else {
      NseLog.log.error("[CanariNSE] \(tag, privacy: .public) group=\(groupId.prefix(8), privacy: .public) ERROR the name call returned nothing")
      return nil
    }
    let json = String(cString: raw)
    canari_free_string(raw)
    let answer = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
    if let label = (answer["label"] as? String).flatMap({ $0.isEmpty ? nil : $0 }),
      answer["source"] as? String == "sealed"
    {
      NseLog.log.debug("[CanariNSE] \(tag, privacy: .public) group=\(groupId.prefix(8), privacy: .public) named by the name the device holds (chars=\(label.count, privacy: .public))")
      return label
    }
    let nameReason = answer["nameReason"] as? String ?? ""
    // The kind probe says its own, louder line when nothing is held ([GROUP_KIND]).
    if tag == "[JOIN_ASK]" {
      NseLog.log.notice("[CanariNSE] \(tag, privacy: .public) group=\(groupId.prefix(8), privacy: .public) no name held (\(nameReason, privacy: .public))") // log-safe: nameReason is a fixed Rust token saying why the device copy is absent, never a name
    }
    return nil
  }

  /// The community and salon names this phone holds for the salon `channelId` (`channel_names.json`
  /// in the App Group, sealed, restated by the app; Rust's `channel_names_answer`), or nil when it
  /// holds none. Called only for a push that carries no names, so a miss is a defect upstream and is
  /// said at `.notice` with the fixed Rust token; the banner then reads the unnamed-salon word, never a
  /// wrong name. `workspace` is empty for a community with no usable name (the title is `#<salon>`).
  /// Android twin: `CanariFirebaseMessagingService.heldChannelNames`.
  private func heldChannelNames(_ channelId: String) -> (workspace: String, channel: String)? {
    let short = channelId.prefix(8)
    guard let ctx = loadPushContext() else {
      NseLog.log.notice("[CanariNSE] [CHANNEL_NAMES] channel=\(short, privacy: .public) no push context - the push named nothing")
      return nil
    }
    guard let dir = Self.appGroupDir() else {
      NseLog.log.error("[CanariNSE] [CHANNEL_NAMES] channel=\(short, privacy: .public) ERROR no App Group container")
      return nil
    }
    guard
      let raw = canari_native_channel_names(
        dir.path, ctx.userId, channelId, Self.retrieveNativeCacheKey())
    else {
      NseLog.log.error("[CanariNSE] [CHANNEL_NAMES] channel=\(short, privacy: .public) ERROR the names call returned nothing")
      return nil
    }
    let json = String(cString: raw)
    canari_free_string(raw)
    let answer = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
    if answer["title"] is String, let channel = Self.nonEmpty(answer["channel"] as? String) {
      NseLog.log.debug("[CanariNSE] [CHANNEL_NAMES] channel=\(short, privacy: .public) named by the names the device holds")
      return (workspace: answer["workspace"] as? String ?? "", channel: channel)
    }
    let reason = answer["reason"] as? String ?? ""
    NseLog.log.notice("[CanariNSE] [CHANNEL_NAMES] channel=\(short, privacy: .public) the push named nothing and no name is held (\(reason, privacy: .public))") // log-safe: reason is a fixed Rust token saying why the device copy is absent, never a name
    return nil
  }

  /// The title of a push for a GROUP, or nil when the banner keeps "Conversation de groupe": the
  /// name the device holds for it, else `serverName` when the push still carries one (a server
  /// before sealed names slice C), else its other members' first names.
  ///
  /// Composed by Rust (`canari_native_unnamed_group_title`, the one native copy of the app's rule)
  /// from the App Group's copies - `group_names.json`, and for the members the current tree the
  /// decrypt of `decrypted` caught up to; nothing about it rode the push. A message this extension
  /// could not open has no tree, but its group's name is still read. Every reason there is none is
  /// said here: Rust's own log reaches no logger in the extension. Android twin:
  /// `CanariFirebaseMessagingService.groupTitle`.
  private static func groupTitle(
    groupId: String, decrypted: DecryptResult?, ctx: PushContext, serverName: String,
    cacheKey: String, serverAtMs: Int64, declaredGroup: Bool?
  ) -> String? {
    var members = ""
    if let decrypted = decrypted {
      if let tree = decrypted.treeMembersJson {
        members = tree
      } else {
        NseLog.log.error("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) ERROR the decrypt answer named no tree members (\(decrypted.treeMembersError ?? "absent", privacy: .public)) - only a name the device holds")  // log-safe: Rust's MlsError text for an unreadable tree, no message content or name
      }
    } else {
      NseLog.log.debug("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) unreadable message - no tree to name, only a name the device holds")
    }
    guard let dir = appGroupDir() else {
      NseLog.log.error("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) ERROR no App Group container - the generic title")
      return nil
    }
    guard
      let raw = canari_native_unnamed_group_title(
        dir.path, ctx.userId, groupId, members, ctx.locale, cacheKey,
        decrypted?.nameStatementJson ?? "", serverAtMs,
        declaredGroup == nil ? -1 : (declaredGroup == true ? 1 : 0))
    else {
      NseLog.log.error("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) ERROR the title call returned nothing - the generic title")
      return nil
    }
    let json = String(cString: raw)
    canari_free_string(raw)
    let answer = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
    // The lesson is an outcome token, never a name; `learned` is the one that changes the copy.
    if let lesson = answer["nameLesson"] as? String, !lesson.isEmpty {
      NseLog.log.notice("[CanariNSE] [GROUP_NAME_LEARN] group=\(groupId.prefix(8), privacy: .public) lesson=\(lesson, privacy: .public)") // log-safe: nameLesson is a fixed Rust token, never a name
    }
    let label = (answer["label"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    let nameReason = answer["nameReason"] as? String ?? ""
    if let label = label, answer["source"] as? String == "sealed" {
      NseLog.log.debug("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) titled by the name the device holds (chars=\(label.count, privacy: .public))")
      return label
    }
    if !serverName.isEmpty {
      // Said ONCE per process per group: the line measures the drain until slice C.
      Self.legacyTitledLock.lock()
      let firstTime = Self.legacyTitledGroups.insert(groupId).inserted
      Self.legacyTitledLock.unlock()
      if firstTime {
        NseLog.log.notice("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) [LEGACY] titled by the name the push carried - the device holds none (\(nameReason, privacy: .public))") // log-safe: nameReason is a fixed Rust token saying why the device copy is absent, never a name
      }
      return serverName
    }
    if let label = label {
      NseLog.log.debug("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) titled by its members' first names (chars=\(label.count, privacy: .public))")
      return label
    }
    let reason = answer["reason"] as? String ?? "unreadable-answer"
    let unknown = answer["unknown"] as? Int ?? 0
    switch reason {
    // A group of one, a member the phone has never named (added while the app was away), a phone
    // that never resolved a name, or a message with no tree to read: ordinary states.
    case "alone", "name-unknown", "no-name-file", "other-account", "no-tree":
      NseLog.log.notice("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) no label (\(reason, privacy: .public) unknown=\(unknown, privacy: .public)) - the generic title")
    default:
      NseLog.log.error("[CanariNSE] [GROUP_LABEL] group=\(groupId.prefix(8), privacy: .public) ERROR no label (\(reason, privacy: .public)) - the generic title")
    }
    return nil
  }

  /// Notes the message this run draws - `conversation`, its sender, its instant - for the claim
  /// `finish` makes (`claimAnnouncement`). A message that cannot be keyed is said, and not claimed.
  private func noteAnnouncement(conversation: String, senderId: String, at: Int64) {
    guard let rawKey = canari_announce_key(conversation, senderId, at) else {
      NseLog.log.notice("[CanariNSE] [ANNOUNCED] not claimed: the message carries no sender or instant - the app may announce it again")
      return
    }
    announceKey = String(cString: rawKey)
    canari_free_string(rawKey)
  }

  /// Claims `key` in the announced-messages ledger the app shares (`announced_messages.json`,
  /// sealed, Rust `mobile::announced`; docs/wiki/frontend/ios-notification-ownership.md) and stamps
  /// the outcome on `content`, where the app's `willPresentNotification` reads it. Called by
  /// `finish` ONLY, under `deliveryLock`, once the handler is taken: the claim and its stamp reach
  /// the app together or not at all - an expiry that delivered the content first finds no handler
  /// here, and claims nothing.
  ///
  /// Returns true when the PAGE announced it first: this banner is then filed quietly (the reader
  /// was alerted once already) and replaces the page's banner standing for exactly this message
  /// (`pageTwinIds`). An extension cannot withhold an alert push without Apple's filtering
  /// entitlement, so replacing is the only way to keep one row per message - and a page banner
  /// covering other messages too is kept: at worst a double, never a loss.
  private func claimAnnouncement(
    key: String, dir: URL?, cacheKey: String, content: UNMutableNotificationContent
  ) -> Bool {
    guard let dir = dir else {
      NseLog.log.error("[CanariNSE] [ANNOUNCED] ERROR not claimed: no App Group - the app may announce it again")
      return false
    }
    switch canari_announced_by_extension(dir.path, cacheKey, key) {
    case 1:
      content.userInfo["canariAnnounceKey"] = key
      content.userInfo["canariAnnounced"] = "first"
      NseLog.log.notice("[CanariNSE] [ANNOUNCED] shown first by the extension")
      return false
    case 0:
      content.userInfo["canariAnnounceKey"] = key
      content.userInfo["canariAnnounced"] = "after-page"
      content.sound = nil
      if #available(iOS 15.0, *) { content.interruptionLevel = .passive }
      if pageTwinIds.isEmpty {
        NseLog.log.notice("[CanariNSE] [ANNOUNCED] the app announced it first, in a banner that also stands for other messages or is gone - this one is filed quietly beside it")
      } else {
        NseLog.log.notice("[CanariNSE] [ANNOUNCED] the app announced it first - this banner replaces the app's, quietly")
      }
      return true
    default:
      NseLog.log.error("[CanariNSE] [ANNOUNCED] ERROR the ledger could not be read or written - not claimed, the app may announce it again")
      return false
    }
  }

  /// How loud one MLS message may be, given the member's level for its conversation.
  ///
  /// THE ONE PLACE THIS EXTENSION DECIDES IT - the twin of Android's `NotificationLevelGate`. `none`
  /// never wakes the extension (the server sends it as a background frame); `mentions` arrives as
  /// `notifLevel=mentions` on an alert the server already made `passive` and soundless, because the
  /// server cannot see who the message names. An extension cannot WITHHOLD an alert push without
  /// Apple's filtering entitlement, which this app does not hold - so the iOS form of "withhold" is
  /// `passive`: filed in the notification centre, no sound, no banner, the screen stays dark.
  ///
  /// THE STATED RULE FOR WHAT CANNOT BE DECIDED (docs/wiki/services/chat-delivery.md): a message
  /// that could not be read, or an account id that could not be loaded, proves no mention - it stays
  /// passive, which is also exactly what iOS shows when this extension never runs at all.
  struct LevelDecision {
    /// The message names this account: break through Focus and ring with the mention trill - which
    /// also raises a `mentions` frame the server sent soundless.
    let mentionsMe: Bool
    /// The conversation is at `mentions` and the message does not prove a mention: stay passive.
    let quiet: Bool
  }

  static func levelDecision(
    level: String?, mentioned: Set<String>?, myUserId: String?, groupId: String
  ) -> LevelDecision {
    let me = myUserId?.lowercased() ?? ""
    // A call to every member (`@tous` / `@everyone`) names the reader whatever its id: on this
    // MLS path every member may call everyone (a salon's call is vouched for by the server).
    let calledEveryone = mentioned?.contains(everyoneMention) ?? false
    let mentionsMe = calledEveryone || (!me.isEmpty && (mentioned?.contains(me) ?? false))
    guard level == "mentions" else {
      return LevelDecision(mentionsMe: mentionsMe, quiet: false)
    }
    if mentionsMe {
      NseLog.log.notice("[CanariNSE] [NOTIF] group=\(groupId.prefix(8), privacy: .public) level=mentions and it names me - raised")
      return LevelDecision(mentionsMe: true, quiet: false)
    }
    let why = mentioned == nil || me.isEmpty
      ? "the message could not be read - a mention is not proven"
      : "the message does not mention this account"
    NseLog.log.notice("[CanariNSE] [NOTIF] group=\(groupId.prefix(8), privacy: .public) level=mentions - kept passive: \(why, privacy: .public)")
    return LevelDecision(mentionsMe: false, quiet: true)
  }

  /// Runs the decrypt ladder matching Android (WP-PUSH-2):
  /// 1. direct decrypt;
  /// 2. if the locality could not be established, stop - see `GroupLocality.unknown`;
  /// 3. if the group is already local, in-memory commit catch-up;
  /// 4. if the group is genuinely absent, stop - nothing this extension can wait for joins it.
  private func runDecryptLadder(
    ctx: PushContext, groupId: String, senderId: String, protoB64: String
  ) -> DecryptResult? {
    trace?.mark("load-state")
    guard let state = loadMlsState() else {
      NseLog.log.notice("[CanariNSE] decrypt ladder: MLS state absent group=\(groupId.prefix(8), privacy: .public)")
      noteCause("state-absent")
      return nil
    }
    trace?.stateKB = state.count / 1024
    trace?.mark("decrypt")

    let directJson = decryptProtoJson(
      ctx: ctx, groupId: groupId, senderId: senderId, protoB64: protoB64, state: state)
    var decrypted = Self.parseDecrypted(directJson)
    // The refusal token Rust gave the direct decrypt (`background.rs` `refused`), carried into the
    // cause of whichever branch below ends the run.
    let direct =
      Self.refusalReason(directJson) ?? (directJson == nil ? "not-attempted" : "unrenderable")
    if decrypted == nil, groupId.isEmpty { noteCause("no-group-id;direct=\(direct)") }
    guard decrypted == nil, !groupId.isEmpty else { return decrypted }

    // REFUSED AT AN EPOCH THIS DEVICE HOLDS: a catch-up builds the NEXT epoch and cannot read it, so
    // none is fetched (`background.rs` `refused_by_mls`). Android twin: `PushDecrypt.RefusedForGood`.
    if Self.refusalReason(directJson) == "mls-refused-for-good" {
      NseLog.log.notice("[CanariNSE] MLS refused it at an epoch this device holds group=\(groupId.prefix(8), privacy: .public) -> generic fallback, no catch-up")
      noteCause("refused-for-good")
      return nil
    }

    trace?.mark("locality")
    let locality = groupLocality(groupId: groupId, ctx: ctx, state: state)
    // AHEAD OF THE STORED STATE IS NOT A FAILURE: Rust read the frame's epoch from its cleartext
    // header (`kind: EpochAhead`, `background.rs` `decrypt_loaded`, #3042) - this extension never
    // writes mls.bin, so after any commit every push of the group is ahead of it until the app
    // drains, and the commit catch-up below is the designed answer. Said at info, as Android's
    // `Log.d` twin does; every other refusal keeps the failure line.
    if Self.refusalKind(directJson) == "EpochAhead" {
      NseLog.log.info("[CanariNSE] frame ahead of the stored state group=\(groupId.prefix(8), privacy: .public) locality=\(String(describing: locality), privacy: .public) - the commit catch-up reads it")
    } else {
      NseLog.log.notice("[CanariNSE] direct decrypt failed group=\(groupId.prefix(8), privacy: .public) locality=\(String(describing: locality), privacy: .public)")
    }

    if locality == .unknown {
      // Nothing was established, so nothing is retried: the catch-up answers an epoch gap, and
      // none has been diagnosed here.
      NseLog.log.notice("[CanariNSE] locality unknown group=\(groupId.prefix(8), privacy: .public) -> generic fallback")
      noteCause("locality-unknown;direct=\(direct)")
      return nil
    }

    if locality == .local {
      trace?.mark("catchup")
      decrypted = decryptWithCommitCatchup(
        ctx: ctx, groupId: groupId, senderId: senderId, protoB64: protoB64, state: state)
      if decrypted == nil { noteCause("catchup-failed;direct=\(direct)") }
      return decrypted
    }

    // ABSENT: THE GROUP IS NOT JOINED HERE, AND THIS EXTENSION NEVER JOINS ONE - a Welcome is the
    // app's to process. The ladder used to sleep 3 x 1.8 s betting that the app joined meanwhile, a
    // race nobody observed; removed with its Android twin (user, 2026-09-28: "Supprime ce delai").
    NseLog.log.notice("[CanariNSE] group not joined here group=\(groupId.prefix(8), privacy: .public) -> generic fallback")
    noteCause("group-absent;direct=\(direct)")
    return nil
  }

  /// Call signaling that reached the extension as an alert (an MLS invite or control event from an
  /// old or crafted client): deliver a blank, silent content (the NSE cannot suppress a push) and,
  /// for a control event that ended the call, clear the server ring banner of the same callId.
  private func applyCallControlContent(
    content: UNMutableNotificationContent, callId: String, ended: Bool
  ) {
    content.title = ""
    content.subtitle = ""
    content.body = ""
    content.sound = nil
    if #available(iOS 15.0, *) {
      content.interruptionLevel = .passive
    }
    guard ended, !callId.isEmpty else {
      finish()
      return
    }
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let ringIds = delivered
        .filter { ($0.request.content.userInfo["canariCallId"] as? String) == callId }
        .map { $0.request.identifier }
      if !ringIds.isEmpty {
        center.removeDeliveredNotifications(withIdentifiers: ringIds)
        NseLog.log.notice("[CanariNSE] cleared \(ringIds.count, privacy: .public) ring banner(s) for call \(callId, privacy: .public)")
      }
      self.finish()
    }
  }

  // MARK: - A campus trend for a post this device already displayed (owner, 2026-11-24)

  /// The `contentKey`s of a campus trend - the field a push is classified by, never its wording.
  /// Twins: Android `SeenTrends.TREND_KEYS`, ObjC `CanariIsTrendKey`.
  static let trendContentKeys: Set<String> = [
    "social_campus_trend", "social_campus_trend_photo", "social_campus_trend_video",
  ]

  /// One account's `seen_posts.json`, parsed: the posts the app displayed, written by the WebView
  /// (`seenPosts.svelte.ts`, Rust `store_seen_posts`). The owner is checked by `seenTrendWithheld`.
  struct SeenPostsBook {
    let owner: String
    let posts: Set<String>
  }

  /// Reads `seen_posts.json` in the App Group, or nil (absent, unreadable - said under `label`).
  static func readSeenPosts(label: String) -> SeenPostsBook? {
    guard let dir = appGroupDir() else {
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) WARN no App Group - no trend is withheld")
      return nil
    }
    let url = dir.appendingPathComponent("seen_posts.json")
    // Absent is a state (nothing displayed yet); present and unreadable is a fault.
    guard FileManager.default.fileExists(atPath: url.path) else {
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) no seen_posts.json - no trend is withheld")
      return nil
    }
    guard let data = try? Data(contentsOf: url),
      let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) WARN seen_posts.json unreadable")
      return nil
    }
    let posts = Set(((root["posts"] as? [String: Any]) ?? [:]).keys.map { $0.lowercased() })
    return SeenPostsBook(owner: ((root["userId"] as? String) ?? "").lowercased(), posts: posts)
  }

  /// EVERY END OF THE SEEN-TREND DECISION, NAMED (1.8.3-alpha.1: a trend reached the Mi 9T with no
  /// `postId`, the rule answered a bare `false`, and nothing said why). `rawValue` is the word the log
  /// carries and the contract's `reason`. Twins: Android `SeenTrends.Verdict`, ObjC `CanariSeenTrendVerdict`.
  enum SeenTrendVerdict: String {
    case withheld
    case notDisplayed = "not-displayed"
    /// A trend that names no post: the SERVER's defect (its push lost `postId`), so it accuses.
    case noPostId = "no-post-id"
    case otherAccount = "other-account"
    case signedOut = "signed-out"
    /// No `seen_posts.json`, or an unreadable one (said where it is read).
    case noRecord = "no-record"
    case notATrend = "not-a-trend"
  }

  /// WHICH END OF THE RULE A PUSH REACHES - the rule of
  /// `libs/contracts/notification-seen-trend.cases.json` (`SeenTrendContractTests`). Another account's
  /// record never withholds. Twins: Android `SeenTrends.decide`, ObjC `CanariSeenTrendVerdict`.
  static func seenTrendVerdict(
    book: SeenPostsBook?, me: String?, contentKey: String?, postId: String?
  ) -> SeenTrendVerdict {
    guard let key = contentKey, trendContentKeys.contains(key) else { return .notATrend }
    guard let id = postId?.trimmingCharacters(in: .whitespaces).lowercased(), !id.isEmpty else {
      return .noPostId
    }
    guard let book = book else { return .noRecord }
    guard let me = me?.trimmingCharacters(in: .whitespaces).lowercased(), !me.isEmpty else {
      return .signedOut
    }
    guard book.owner == me else { return .otherAccount }
    return book.posts.contains(id) ? .withheld : .notDisplayed
  }

  /// Whether a push is withheld on this device (`seenTrendVerdict` reached `.withheld`).
  static func seenTrendWithheld(
    book: SeenPostsBook?, me: String?, contentKey: String?, postId: String?
  ) -> Bool {
    seenTrendVerdict(book: book, me: me, contentKey: contentKey, postId: postId) == .withheld
  }

  /// Whether this push is a campus trend for a post the app already displayed. The file is read only
  /// for a trend that names a post, so every other push pays nothing and says nothing. EVERY END OF A
  /// TREND'S DECISION IS LOGGED ONCE, with no post id: the withheld one, each shown one by its reason
  /// (`no-record` by `readSeenPosts`, which says why), and a trend naming no post at `.error` - the
  /// NSE's level for a line that accuses the server (`[PUSH_WAKE] ERROR ... (server defect)`).
  static func withholdsSeenTrend(userInfo: [AnyHashable: Any]) -> Bool {
    guard let key = nonEmpty(string(userInfo["contentKey"])), trendContentKeys.contains(key) else {
      return false
    }
    let postId = string(userInfo["postId"])
    let named = !(postId ?? "").trimmingCharacters(in: .whitespaces).isEmpty
    let verdict = seenTrendVerdict(
      book: named ? readSeenPosts(label: "[SEEN_TREND]") : nil, me: signedInUserId(),
      contentKey: key, postId: postId)
    switch verdict {
    case .withheld:
      NseLog.log.notice(
        "[CanariNSE] [SEEN_TREND] a campus trend withheld - its post was already displayed on this device")
    case .noPostId:
      NseLog.log.error(
        "[CanariNSE] [SEEN_TREND] ERROR a campus trend names no postId - shown, the device cannot tell a displayed post (server defect)")
    case .noRecord:
      break  // `readSeenPosts` already said why (absent, unreadable, no App Group): one line, not two.
    default:
      NseLog.log.notice(
        "[CanariNSE] [SEEN_TREND] a campus trend shown: \(verdict.rawValue, privacy: .public)")  // log-safe: an enum's fixed reason word, never a post id or text
    }
    return verdict == .withheld
  }

  /// The blank, passive content a withheld trend is delivered as: no text, no face, no sound. An
  /// extension cannot suppress an alert push, so this is the nearest it comes to dropping one
  /// (`applyCallControlContent` and `blankSignedOutContent` do the same).
  private func applySeenTrendWithheld(content: UNMutableNotificationContent) {
    content.title = ""
    content.subtitle = ""
    content.body = ""
    content.sound = nil
    content.attachments = []
    // THE STAMP the app removes this row by (`CanariRemoveWithheldTrendNotifications`, at every
    // foreground and when its process runs for a push): the blank row is noise. Dropping the push
    // outright needs the filtering entitlement (`com.apple.developer.usernotifications.filtering`).
    var info = content.userInfo
    info["canariWithheld"] = "seen-trend"
    content.userInfo = info
    if #available(iOS 15.0, *) {
      content.interruptionLevel = .passive
    }
  }

  /// Parsed decrypt result: the preview text plus the media reference/CEK for a thumbnail (WP-XP-3).
  private struct DecryptResult {
    let text: String
    let messageId: String
    let sentAt: Int64
    let replyTo: String?
    /// "image" | "video" | "audio" | "file" | "reel", as Rust read it. "reel" is a CanaReel sent in
    /// a conversation (WP-RC-7): Rust words its line and withholds its key, so `isImageMedia` is
    /// false for it twice over - no thumbnail, ever.
    let mediaKind: String?
    let mediaId: String?
    let mediaKey: String?
    let mediaIv: String?
    let mimeType: String?
    /// Message kind ("text" | "reply" | "media" | "call_invite" | "call_control" | ...), WP-XP-5.
    let type: String
    /// Call signaling metadata (WP-XP-5), only for `type == "call_invite" | "call_control"`.
    let callId: String?
    let callEnded: Bool
    let hasVideo: Bool
    /// Every user id the WHOLE plaintext mentions (`@[<64 hex>]`), lower-cased, read before `text`
    /// is clamped - a mention past the preview is still a mention.
    let mentionedUserIds: Set<String>
    /// The people in the group's current tree after the push catch-up, as Rust read them after its
    /// commit catch-up (`treeMembers`, re-serialised as a JSON array of user ids): what an UNNAMED
    /// group's banner is titled by (`groupTitle`). nil when the answer carried none, with
    /// Rust's reason in `treeMembersError` when it could not read the tree.
    let treeMembersJson: String?
    let treeMembersError: String?
    /// The name statement the plaintext carried (`groupRenamed` or `groupNamed`), re-serialised as a JSON
    /// object as Rust read it (`nameStatement`): the push teaches the names copy (`groupTitle`). nil when
    /// the frame carried none.
    let nameStatementJson: String?
    /// A REACTION (`type == "reaction"`), as Rust read it (`proto_fields.rs`): drawn through the reaction
    /// path, never as a message. `reactionAt` is the reactor's own instant; `reactionTargetAuthor` the
    /// author the reactor claims (empty from a reactor predating the field).
    let reactionEmoji: String
    let reactionMessageId: String
    let reactionTargetAuthor: String
    /// True for an image/GIF message that carries everything needed to fetch + decrypt a thumbnail.
    var isImageMedia: Bool {
      mediaKind == "image" && !(mediaId ?? "").isEmpty && !(mediaKey ?? "").isEmpty
        && !(mediaIv ?? "").isEmpty
    }
  }

  /// The raw JSON of a direct decrypt against the persisted state, read-only - a message, or a
  /// refusal carrying its `reason` - or nil when nothing could be attempted. The ladder reads the
  /// reason to skip a catch-up that cannot help; the seed frame reads it because its answer IS one.
  private func decryptProtoJson(
    ctx: PushContext, groupId: String, senderId: String, protoB64: String, state: Data
  ) -> String? {
    guard !ctx.deviceKeyB64.isEmpty else { return nil }
    guard let cipher = Data(base64Encoded: protoB64, options: .ignoreUnknownCharacters),
      !cipher.isEmpty
    else { return nil }

    let json = state.withUnsafeBytes { statePtr -> String? in
      cipher.withUnsafeBytes { cipherPtr -> String? in
        guard let raw = canari_native_decrypt_message(
          statePtr.bindMemory(to: UInt8.self).baseAddress, state.count,
          ctx.deviceKeyB64, ctx.userId, ctx.deviceId, groupId,
          senderId,
          cipherPtr.bindMemory(to: UInt8.self).baseAddress, cipher.count, ctx.locale)
        else { return nil }
        defer { canari_free_string(raw) }
        return String(cString: raw)
      }
    }
    Self.announceOwnDevicesAdded(json, ctx: ctx, source: "decrypt")
    return json
  }

  /// "A new device was added to your account" (user decision 2026-10-22), from a commit this
  /// extension merged in memory - never from a server message.
  ///
  /// `json` is a native decrypt answer; its `ownDeviceAdded` array holds the keys Rust found to be
  /// this account's owner alerts (`mobile/device_notice.rs`). They are claimed in the ledger the app
  /// shares in the App Group (`canari_native_claim_device_notices`), so a push replaying the same
  /// commit, or the app having shown it already, raises nothing. One local notification for the
  /// keys this call claimed; the app's in-app alert names the device. Android twin:
  /// `CanariFirebaseMessagingService.announceOwnDevicesAdded`.
  private static func announceOwnDevicesAdded(_ json: String?, ctx: PushContext, source: String) {
    guard let json = json, let data = json.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let keys = dict["ownDeviceAdded"] as? [String], !keys.isEmpty
    else { return }
    guard let dir = appGroupDir(),
      let keysData = try? JSONSerialization.data(withJSONObject: keys),
      let keysJson = String(data: keysData, encoding: .utf8)
    else {
      NseLog.log.notice("[CanariNSE] \(source, privacy: .public): device(s) added to this account - App Group unavailable, not announced")
      return
    }
    // IN THE FOREGROUND THE APP TELLS IT (its in-app alert), as on Android: nothing is posted and
    // nothing claimed, so the app's own claim stays the first. The app keeps the flag file in the
    // App Group (`CanariSetAppGroupForegroundFlag`); a flag a crash left behind costs this one
    // notification, never the in-app alert.
    if FileManager.default.fileExists(atPath: dir.appendingPathComponent(appInForegroundFile).path) {
      NseLog.log.notice("[CanariNSE] \(source, privacy: .public): device(s) added to this account - the app is in the foreground, it tells")
      return
    }
    guard let raw = canari_native_claim_device_notices(dir.path, keysJson) else {
      NseLog.log.notice("[CanariNSE] \(source, privacy: .public): device-notice claim returned nothing - not announced")
      return
    }
    let claimJson = String(cString: raw)
    canari_free_string(raw)
    // `{"claimed": [...], "held": n}` - `held` counts the keys of an account the app has not
    // pre-claimed since the update (`engine_claim_device_notices`).
    let claim = (try? JSONSerialization.jsonObject(with: Data(claimJson.utf8))) as? [String: Any] ?? [:]
    let claimed = claim["claimed"] as? [String] ?? []
    let held = claim["held"] as? Int ?? 0
    if held > 0 {
      NseLog.log.notice("[CanariNSE] \(source, privacy: .public): \(held, privacy: .public) new-device key(s) held - the app has not pre-claimed this account since the update, its own pass decides")
    }
    guard !claimed.isEmpty else {
      if held == 0 {
        NseLog.log.notice("[CanariNSE] \(source, privacy: .public): device(s) added to this account were already announced")
      }
      return
    }
    let content = UNMutableNotificationContent()
    content.title = localized("notif.device.added.title", locale: ctx.locale)
    content.body = localized("notif.device.added.body", locale: ctx.locale)
    content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.deviceSoundFile))
    // One identifier: a second announcement replaces the first rather than stacking.
    let request = UNNotificationRequest(
      identifier: "canari-new-device", content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request) { error in
      if let error = error {
        NseLog.log.notice("[CanariNSE] \(source, privacy: .public): new-device notification NOT raised: \(errorReason(error), privacy: .public)")
      } else {
        NseLog.log.notice("[CanariNSE] \(source, privacy: .public): \(claimed.count, privacy: .public) new device(s) on this account - notified")
      }
    }
  }

  /// Reads the current epoch, fetches the missing ordered commits, and applies them in
  /// memory to decrypt a push that is ahead of the persisted state. Never persists mls.bin.
  private func decryptWithCommitCatchup(
    ctx: PushContext, groupId: String, senderId: String, protoB64: String, state: Data
  ) -> DecryptResult? {
    Self.parseDecrypted(
      catchupJson(ctx: ctx, groupId: groupId, senderId: senderId, protoB64: protoB64, state: state))
  }

  /// The raw JSON of a commit catch-up, as `decryptProtoJson` is to a direct decrypt.
  /// `state` is the run's one mapping of `mls.bin` (`loadMlsState`), never read again here.
  private func catchupJson(
    ctx: PushContext, groupId: String, senderId: String, protoB64: String, state: Data
  ) -> String? {
    guard !ctx.deviceKeyB64.isEmpty else { return nil }

    let epoch: Int64 = state.withUnsafeBytes { statePtr in
      canari_native_group_epoch(
        statePtr.bindMemory(to: UInt8.self).baseAddress, state.count,
        ctx.deviceKeyB64, ctx.userId, ctx.deviceId, groupId)
    }
    guard epoch >= 0 else {
      NseLog.log.notice("[CanariNSE] catchup: epoch unknown group=\(groupId, privacy: .public)")
      return nil
    }

    guard let commitsJson = fetchCommitsFromBackend(groupId: groupId, sinceEpoch: epoch, ctx: ctx),
      !commitsJson.isEmpty, commitsJson != "[]"
    else {
      NseLog.log.notice("[CanariNSE] catchup: no commits to apply (epoch=\(epoch, privacy: .public))")
      return nil
    }

    guard let cipher = Data(base64Encoded: protoB64, options: .ignoreUnknownCharacters),
      !cipher.isEmpty
    else { return nil }

    // WHAT THE CATCH-UP COST, said on every one: nothing persists it, so every salon push of a shut
    // phone pays it again, inside the extension's time and memory (channel-encryption section 28).
    let startedAt = DispatchTime.now().uptimeNanoseconds
    let json = state.withUnsafeBytes { statePtr -> String? in
      cipher.withUnsafeBytes { cipherPtr -> String? in
        guard let raw = canari_native_decrypt_message_with_commits(
          statePtr.bindMemory(to: UInt8.self).baseAddress, state.count,
          ctx.deviceKeyB64, ctx.userId, ctx.deviceId, groupId, senderId, commitsJson,
          cipherPtr.bindMemory(to: UInt8.self).baseAddress, cipher.count, ctx.locale)
        else { return nil }
        defer { canari_free_string(raw) }
        return String(cString: raw)
      }
    }
    let elapsedMs = (DispatchTime.now().uptimeNanoseconds - startedAt) / 1_000_000
    NseLog.log.info("[CanariNSE] catchup: replay since epoch=\(epoch, privacy: .public) took \(elapsedMs, privacy: .public) ms (state \(state.count, privacy: .public) B, commits \(commitsJson.count, privacy: .public) ch) answered=\(json != nil, privacy: .public) group=\(groupId.prefix(8), privacy: .public)")
    Self.announceOwnDevicesAdded(json, ctx: ctx, source: "catchup")
    return json
  }

  /// Whether the group exists in the persisted MLS state - or whether that could not be
  /// established. `unknown` is not `absent`: this returned a plain `Bool`, so an unreadable
  /// `mls.bin` or a missing device key both said "the group is not joined here", which sends a
  /// conversation the device has been in for months down the Welcome-race branch. Android twin:
  /// `CanariFirebaseMessagingService.GroupLocality`, where the same conflation was measured
  /// turning a push backlog into a process the OS killed for CPU.
  private enum GroupLocality { case local, absent, unknown }

  /// Asks the run's mapping of `mls.bin` (`state`, read-only, never persisted) for the group's
  /// epoch; epoch >= 0 means joined. Anything that stops short of an epoch answers `.unknown`.
  private func groupLocality(groupId: String, ctx: PushContext, state: Data) -> GroupLocality {
    guard !groupId.isEmpty else { return .absent }
    guard !ctx.deviceKeyB64.isEmpty else {
      NseLog.log.notice("[CanariNSE] groupLocality: device key absent group=\(groupId.prefix(8), privacy: .public) -> unknown")
      return .unknown
    }
    let epoch: Int64 = state.withUnsafeBytes { statePtr in
      canari_native_group_epoch(
        statePtr.bindMemory(to: UInt8.self).baseAddress, state.count,
        ctx.deviceKeyB64, ctx.userId, ctx.deviceId, groupId)
    }
    NseLog.log.notice("[CanariNSE] groupLocality: epoch=\(epoch, privacy: .public) group=\(groupId.prefix(8), privacy: .public)")
    return epoch >= 0 ? .local : .absent
  }

  /// Writes a decrypted message entry to `fcm_message_cache.ndjson` in the host app's
  /// App Group container, bounded to `maxFcmCacheEntries`. The app drains it into its own
  /// `app_data_dir` copy on the next activation, and `take_fcm_cache` pre-injects
  /// it at boot. Android twin: `CanariFirebaseMessagingService.writeFcmCache`.
  private func writeFcmCache(
    groupId: String, senderId: String, senderName: String, groupName: String, isGroup: Bool?,
    result: DecryptResult, cacheKey: String
  ) {
    guard !result.messageId.isEmpty else {
      NseLog.log.notice("[CanariNSE] writeFcmCache: messageId empty -> entry ignored")
      return
    }
    guard let dir = Self.appGroupDir() else {
      NseLog.log.notice("[CanariNSE] writeFcmCache: App Group container unavailable")
      return
    }

    var entry: [String: Any] = [
      "groupId": groupId,
      "messageId": result.messageId,
      "senderId": senderId,
      "senderName": senderName,
      // The GROUP's name, carried because the app cannot invent it: the web consumer builds a
      // conversation row from this entry, and with nothing here it named the row after the SENDER.
      // A LABEL and nothing more since 2026-09-21 - `isGroup` below is the discriminator it used to
      // double as. Android twin: `writeFcmCache`.
      "groupName": groupName,
      "content": result.text,
      "timestamp": result.sentAt,
      "type": result.type,
    ]
    // OMITTED WHEN THE PUSH DID NOT SAY: an absent key means "no information", which the consumer
    // reads differently from `false`.
    if let isGroup { entry["isGroup"] = isGroup }
    if let replyTo = result.replyTo, !replyTo.isEmpty {
      entry["replyTo"] = replyTo
    }
    if let mediaKind = result.mediaKind, !mediaKind.isEmpty {
      entry["mediaKind"] = mediaKind
    }

    guard let entryData = try? JSONSerialization.data(withJSONObject: entry, options: []),
      let plainLine = String(data: entryData, encoding: .utf8)
    else {
      NseLog.log.notice("[CanariNSE] writeFcmCache: JSON encoding failed")
      return
    }
    // SEALED BEFORE IT TOUCHES THE DISK, under the install's native cache key (Rust
    // `native_cache`). With no key the entry is NOT written - never in the clear: the message is
    // still on the server, and the app's sync fetches it.
    guard let sealedRaw = canari_native_seal_cache_line(cacheKey, plainLine)
    else {
      NseLog.log.error("[CanariNSE] writeFcmCache: ERROR no cache key - entry NOT written messageId=\(result.messageId.prefix(8), privacy: .public)")
      return
    }
    let entryLine = String(cString: sealedRaw)
    canari_free_string(sealedRaw)

    let fileUrl = dir.appendingPathComponent(Self.fcmCacheFileName)
    Self.fcmCacheLock.lock()
    defer { Self.fcmCacheLock.unlock() }
    do {
      var lines: [String] = []
      if let data = try? Data(contentsOf: fileUrl),
        let text = String(data: data, encoding: .utf8)
      {
        lines = text.components(separatedBy: "\n").filter { !$0.isEmpty }
      }
      while lines.count >= Self.maxFcmCacheEntries {
        lines.removeFirst()
      }
      lines.append(entryLine)
      let body = lines.joined(separator: "\n").appending("\n")
      // Same protection class as the app's mirror: the NSE runs on a locked device, where a
      // file created with the default class cannot be written at all.
      try Data(body.utf8).write(
        to: fileUrl, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      NseLog.log.notice("[CanariNSE] writeFcmCache: messageId=\(result.messageId.prefix(8), privacy: .public) groupId=\(groupId.prefix(8), privacy: .public)")
    } catch {
      NseLog.log.notice("[CanariNSE] writeFcmCache: failed: \(errorReason(error), privacy: .public)")
    }
  }

  /// Fills the notification with the resolved title/subtitle/body + attachment, then delivers.
  private func applyMessageContent(
    content: UNMutableNotificationContent, senderName: String, groupName: String,
    declaredGroup: Bool?, body: String,
    groupId: String, senderId: String, ctx: PushContext?, media: DecryptResult?,
    level: LevelDecision
  ) {
    let isGroup = Self.titledByGroup(
      groupName: groupName, senderName: senderName, declared: declaredGroup)
    // An unnamed group is titled "Conversation de groupe", never with its first speaker.
    let groupTitle =
      groupName.isEmpty ? Self.localized("notif.group.unnamed", locale: ctx?.locale) : groupName
    NseLog.log.debug(
      "[CanariNSE] message shape isGroup=\(isGroup, privacy: .public) declared=\(String(describing: declaredGroup), privacy: .public)"
    )
    content.title = isGroup ? groupTitle : (senderName.isEmpty ? "Canari" : senderName)
    // Inside a group, surface who spoke as a subtitle (flat DMs already have it as the title).
    if isGroup, !senderName.isEmpty {
      content.subtitle = senderName
    }
    // Rendered for DISPLAY only: the mention-of-me check below reads the raw tokens.
    content.body = Self.renderMentions(body, myUserId: ctx?.userId, locale: ctx?.locale)
    // Per-conversation stacking (WP-iOS-7): replaces the single flat thread.
    if !groupId.isEmpty {
      content.threadIdentifier = groupId
      // Quick actions (WP-XP-1): opt this notification into the reply / mark-as-read category.
      // When the app is fully killed the NSE is the ONLY path that builds the visible alert, so
      // without this stamp the action buttons never appear (the app-alive path sets the same id in
      // canari_push.mm CanariShowLocalNotification). Category id must match the one the app
      // registers via CanariRegisterNotificationCategories; iOS retains it across app termination.
      // MLS DM/group only - channels go through handleChannelMessage and get no quick actions.
      // NO context at all (signed out, or before first unlock): the account a reply would be sent
      // as is unknown, so the banner is plain and carries no category - no reply button is
      // offered and nothing is refused later. `communication style skipped
      // reason=no-account-context` already names that state.
      if ctx != nil {
        content.categoryIdentifier = "canari_message_category"
      }
      // The instant those actions acknowledge. The killed-app path is the ONE that cannot look it
      // up afterwards - `fcm_message_cache.ndjson` is cleared at every boot - so the notification
      // has to carry it. `media` is the decrypted message; without it the actions say nothing
      // rather than substituting a clock (canari_push.mm CanariSendReadWatermark).
      if let sentAt = media?.sentAt, sentAt > 0 {
        content.userInfo["sentAt"] = sentAt
      }
      // The ACCOUNT this notification was decrypted for: a quick reply typed on it is sent as that
      // account, never as whoever holds `push_context.json` when the reply is typed (review of
      // #2843, M3; canari_push.mm `kCanariRecipientKey`, same key).
      if let recipient = ctx?.userId, !recipient.isEmpty {
        content.userInfo["recipientId"] = recipient
      } else if ctx != nil {
        // A context EXISTS but names no user: a real defect, and the quick reply is refused.
        NseLog.log.error("[CanariNSE] ERROR a message notification with no push context names no recipient - a quick reply on it is refused, visibly")
      }
    }
    // No group-summary text here: UNMutableNotificationContent.summaryArgument was deprecated in
    // iOS 15.0 and is ignored by the system, and the deployment target is 16.0 - so there is no
    // reachable version where setting it would do anything. iOS stacks by threadIdentifier and
    // writes the summary line itself. Twin of the same removal in canari_push.mm.
    content.userInfo["deepLink"] =
      (groupId.isEmpty ? nil : Self.chatLink(groupId)) ?? "fr.emse.canari://chat"

    // @-mention of me (WP-XP-5): decrypted text carries inline `@[uuid]` tokens; when one targets
    // my own userId, elevate to time-sensitive so it breaks through Focus (requires the app's
    // Time Sensitive Notifications entitlement - silently downgraded to .active without it).
    // Read from the WHOLE plaintext's mentions (`DecryptResult.mentionedUserIds`), never the clamped
    // preview, and decided once in `levelDecision`.
    if level.mentionsMe {
      content.interruptionLevel = .timeSensitive
      // The palette-A "mention" trill. Only the extension can choose it: the server cannot read
      // whether a message names its reader, so it sent the "message" one (or none, see below).
      content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.mentionSoundFile))
    } else if level.quiet {
      content.interruptionLevel = .passive
      content.sound = nil
    }
    // A `mentions` frame arrives soundless from the server; a proven mention rings with the trill
    // set just above, which is also how it is raised (`levelDecision` logs that).

    trace?.mark("attach")
    // Attachment priority: a media thumbnail (WP-XP-3) outranks the sender avatar, since iOS shows
    // only the first image attachment as the banner preview. Fall back to the avatar for text/non-image.
    var attached = false
    if let ctx = ctx, let media = media, media.isImageMedia,
      let mediaUrl = fetchAndDecryptMedia(ctx: ctx, media: media)
    {
      attached = attachImage(content: content, fileUrl: mediaUrl, identifier: "media")
    }
    // The sender's face, for the attachment below AND for the communication style's avatar. Fetched
    // only when no thumbnail took the attachment slot, exactly as before; otherwise read from the
    // App Group cache alone, so the communication style adds no network request to this run.
    var face: URL?
    if let ctx = ctx, !senderId.isEmpty {
      face = attached ? cachedAvatar(userId: senderId) : fetchAvatar(ctx: ctx, userId: senderId)
    }
    if !attached, let face = face {
      attached = attachImage(content: content, fileUrl: face, identifier: "avatar")
    }
    // Last resort, and it must stay last: iOS renders only the first attachment, so a letter
    // replacing the picture the message is about would be a regression rather than a fallback.
    if !attached {
      attachInitials(content: content, name: senderName)
    }
    applyBadgeCount(content: content, incomingThreadId: content.threadIdentifier)
    deliveryLock.lock()
    namesContentOf = ctx?.userId
    deliveryLock.unlock()
    // THE PLAIN NOTIFICATION IS COMPLETE HERE, and it is what an expiry delivers. The communication
    // style is drawn on top of it, and that step calls `finish` (owner, 2026-11-21).
    applyCommunicationStyle(
      senderId: senderId, senderName: senderName, groupId: groupId,
      groupName: isGroup ? groupTitle : nil, face: face, mentionsMe: level.mentionsMe,
      signedInUserId: ctx?.userId)
  }

  // MARK: - Communication notification (owner, 2026-11-21) ---------------------

  /// The donation group of every interaction this extension donates. Written by nothing else; the
  /// app asks its delete at sign-out (`ShareSuggestions.clearMessageNotifications`, behind
  /// `clear_conversation_shortcuts`), and this extension erases it itself once its account left
  /// (`settleMessageDonations`). `iosCommunicationNotifications.test.ts` holds the spellings.
  static let messageNotificationsGroup = "fr.emse.canari.message-notifications"

  /// The id a conversation is donated under: the share suggestions' `c:<conversation id>`
  /// (`ShareSuggestions.idPrefix`), so a conversation the share sheet offers from a donated message
  /// reaches the Share Extension in the shape it already reads (`ShareRules.suggestedTarget`).
  static let conversationIdPrefix = "c:"

  /// The `recipientCount` a group's mention declares: the member and the stand-in for the others -
  /// the smallest group there is. `iosCommunicationNotifications.test.ts` pins it.
  static let mentionedGroupRecipientCount = 2

  /// Why a message notification is NOT made a communication notification, or nil when it is
  /// eligible. Nothing failed in any of them, so each is said at `notice`, never `WARN`.
  ///
  /// `no-account-context` FIRST, and it is the one that guards the member (review of #3938): a donation
  /// names a sender and carries a face, and one made while no account owns this device would outlive
  /// the sign-out that erased the others - the next account would meet it in its share sheet and
  /// Siri suggestions. The proof an account is signed in is `push_context.json` WHOLE - written at
  /// sign-in, stripped of `baseUrl` at sign-out (`keep_device_context_only`) - which is exactly
  /// `loadPushContext` answering. The payload alone proves nothing: a push can arrive after the
  /// sign-out, while the server's deregistration lags.
  static func communicationSkipReason(
    signedInUserId: String?, senderId: String, senderName: String, groupId: String
  ) -> String? {
    if (signedInUserId ?? "").isEmpty { return "no-account-context" }
    if groupId.isEmpty { return "no-conversation-id" }
    if senderId.isEmpty { return "no-sender-id" }
    if senderName.isEmpty { return "no-sender-name" }
    return nil
  }

  /// The incoming `INSendMessageIntent` a message notification is redrawn from - what makes it a
  /// COMMUNICATION notification: the sender's face as the banner's avatar, the group's name, and a
  /// sender the member may let through a Focus.
  ///
  /// WHAT IT CARRIES (principle 1, docs/principes.md): the sender's id and the name and face the
  /// banner already shows, the conversation's id and, for a group, the name its title already
  /// shows. NEVER the message: `content` is nil, and the body stays the notification's own.
  ///
  /// A GROUP NEEDS A RECIPIENT. Apple draws a group only when `recipients` names someone besides the
  /// sender and the member, and this extension does not know the members (the push names the sender
  /// and the conversation only). So a group's one recipient stands for "the others": a person whose
  /// handle is the conversation id and whose name is the group's, with no face. A direct message
  /// has no recipient: the member is implied (Apple's own example).
  static func messageIntent(
    senderId: String, senderName: String, groupId: String, groupName: String?,
    faceData: Data?, mentionsMe: Bool
  ) -> INSendMessageIntent {
    let conversationId = conversationIdPrefix + groupId
    let sender = INPerson(
      personHandle: INPersonHandle(value: senderId, type: .unknown),
      nameComponents: nil,
      displayName: senderName,
      image: faceData.map { INImage(imageData: $0) },
      contactIdentifier: nil,
      customIdentifier: senderId,
      isMe: false,
      // NOT A PERSON THE SHARE SHEET MAY OFFER (privacy, principle 1). The default suggestion type
      // made every sender this extension donated a contact suggestion in the share sheet, and the
      // suggestion outlived the account: after a sign-out the next account's sheet still offered the
      // previous one's senders (iPhone 12 readings of 2026-11-26 and 2026-12-11), though both the
      // app's and this extension's deletes answered success. A suggestion never made needs no
      // delete; the communication style only reads the name and the face. The app's own share
      // suggestions (conversations, `ShareSuggestions`) stay, and the app erases those at sign-out.
      suggestionType: .none)
    var recipients: [INPerson]?
    var speakableGroupName: INSpeakableString?
    if let groupName = groupName {
      recipients = [
        INPerson(
          personHandle: INPersonHandle(value: conversationId, type: .unknown),
          nameComponents: nil,
          displayName: groupName,
          image: nil,
          contactIdentifier: nil,
          customIdentifier: conversationId,
          isMe: false,
          // Not a person: no contact suggestion is ever made from it (Apple's `.none`). Siri may
          // still offer it among the app's conversations, as the share suggestions' groups are.
          suggestionType: .none)
      ]
      speakableGroupName = INSpeakableString(spokenPhrase: groupName)
    }
    let intent = INSendMessageIntent(
      recipients: recipients,
      outgoingMessageType: .outgoingMessageText,
      content: nil,
      speakableGroupName: speakableGroupName,
      conversationIdentifier: conversationId,
      serviceName: nil,
      sender: sender,
      attachments: nil)
    if mentionsMe {
      // The proof `levelDecision` raised the banner on; it lets a mention through a Focus too.
      let metadata = INSendMessageIntentDonationMetadata()
      metadata.mentionsCurrentUser = true
      // A metadata's `recipientCount` OVERRIDES the recipients array's count, and it is 0 unless
      // set - a group's mention would be drawn as a direct message, its group name lost (review of
      // #3938). The real count is unknown here (the push does not carry it, and must not), so a
      // group says the smallest group: the member and one other.
      metadata.recipientCount = groupName == nil ? 1 : mentionedGroupRecipientCount
      intent.donationMetadata = metadata
    }
    return intent
  }

  /// Makes the plain notification a communication notification, then delivers (owner, 2026-11-21).
  ///
  /// Apple's order: donate the incoming interaction and, only once the donation completed, redraw
  /// the content from the intent (`updating(from:)`). The donation's completion is the step's ONE
  /// end - no clock: if it never comes, the system's own expiry (`serviceExtensionTimeWillExpire`)
  /// delivers the plain notification, complete before this starts, and the trace's stage says
  /// `donate`.
  ///
  /// A REFUSED DONATION OR A REFUSED REDRAW IS THE DEGRADED PATH, AND IT IS A SIGNAL: the plain
  /// notification is delivered, and the line says `WARN` with the error's type, domain and code.
  private func applyCommunicationStyle(
    senderId: String, senderName: String, groupId: String, groupName: String?, face: URL?,
    mentionsMe: Bool, signedInUserId: String?
  ) {
    if let reason = Self.communicationSkipReason(
      signedInUserId: signedInUserId, senderId: senderId, senderName: senderName,
      groupId: groupId)
    {
      NseLog.log.notice(
        "[CanariNSE] communication style skipped reason=\(reason, privacy: .public) - the plain notification is delivered")
      finish()
      return
    }
    // The face the attachment used, else the initials disc the attachment would draw: a
    // communication notification never lacks an avatar. Read from local files only. A face that
    // was held but could not be read is said apart from one that was never held.
    var faceData: Data?
    var source = "initials-no-face"
    if let face = face {
      do {
        faceData = try Data(contentsOf: face)
        source = "avatar"
      } catch {
        source = "initials-face-unreadable"
        NseLog.log.notice(
          "[CanariNSE] communication style: the face file is unreadable (\(errorReason(error), privacy: .public)) - the initials are drawn")
      }
    }
    if faceData == nil {
      faceData = Self.initialsImagePng(name: senderName)
    }
    let isGroup = groupName != nil
    let intent = Self.messageIntent(
      senderId: senderId, senderName: senderName, groupId: groupId, groupName: groupName,
      faceData: faceData, mentionsMe: mentionsMe)
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = .incoming
    interaction.groupIdentifier = Self.messageNotificationsGroup
    // Its own id, so a donation the sign-out overtook can withdraw exactly itself (below).
    let donationId = UUID().uuidString
    interaction.identifier = donationId
    let donor = signedInUserId ?? ""
    // The ledger names the donor BEFORE the donation exists, so no donation is ever one the next
    // account's first run would not know to erase (`settleMessageDonations`).
    let record = Self.recordDonationsOwner(donor)
    guard record == .recorded else {
      // Not a failure of this step: an erase in flight or owed, or an unwritable ledger, each said
      // once where it is known. The plain notification is delivered.
      NseLog.log.debug(
        "[CanariNSE] communication style not applied - the donation ledger answered \(String(describing: record), privacy: .public)")  // log-safe: a fixed case name of DonationRecord, no id
      finish()
      return
    }
    trace?.mark("donate")
    NseLog.log.debug(
      "[CanariNSE] communication style: donating isGroup=\(isGroup, privacy: .public) source=\(source, privacy: .public) group=\(groupId.prefix(8), privacy: .public)")
    interaction.donate { error in
      if let error = error {
        let kind = String(describing: type(of: error))
        NseLog.log.warning(
          "[CanariNSE] WARN communication style not applied - the donation was refused (\(kind, privacy: .public) \(errorReason(error), privacy: .public)); the plain notification is delivered, the degraded path")
        self.finish()
      } else if Self.signedInUserId() != donor {
        // THE SIGN-OUT OVERTOOK THE DONATION. A donation that completed before the strip is named
        // by the ledger and erased by the next run (`settleMessageDonations`; the app's own delete
        // cannot reach another bundle's donations), and one completing after it is seen here -
        // every order is covered, none by a clock. It withdraws itself, and the banner of the account that left is blanked: the iOS
        // form of a push dropped after a sign-out (no filtering entitlement - see `LevelDecision`).
        // The run is answered only once the withdrawal answered: answered before, the extension
        // may be reaped with the delete still in flight (review of #3938).
        NseLog.log.notice(
          "[CanariNSE] communication style withdrawn - the account signed out during the donation; the banner is blanked")
        self.blankSignedOutContent()
        INInteraction.delete(with: [donationId]) { error in
          if let error = error {
            let kind = String(describing: type(of: error))
            // The ledger names its account again, so the next run - which finds that account no
            // longer signed in - erases the group for it. The app's erase cannot: another bundle.
            let named = Self.reassertDonationsOwner(donor)
            NseLog.log.error(
              "[CanariNSE] ERROR a donation the sign-out overtook was not withdrawn (\(kind, privacy: .public) \(errorReason(error), privacy: .public)); the ledger names its account again: \(named, privacy: .public), so the next run erases it")
          } else {
            NseLog.log.debug("[CanariNSE] the overtaken donation is withdrawn")
          }
          self.finish()
        }
      } else {
        self.adoptCommunicationContent(intent, isGroup: isGroup)
        self.finish()
      }
    }
  }

  /// Blanks the best-attempt content of a run whose account signed out while it ran: no name, no
  /// text, no face, no sound, passive - an extension cannot suppress an alert push, so this is the
  /// nearest it comes to dropping one (`applyCallControlContent` does the same). Under
  /// `deliveryLock`, and nothing when the run was already answered (an expiry delivered it).
  private func blankSignedOutContent() {
    deliveryLock.lock()
    defer { deliveryLock.unlock() }
    guard contentHandler != nil,
      let blank = bestAttemptContent?.mutableCopy() as? UNMutableNotificationContent
    else {
      NseLog.log.notice("[CanariNSE] the run was already answered - nothing blanked")
      return
    }
    blank.title = ""
    blank.subtitle = ""
    blank.body = ""
    blank.sound = nil
    blank.attachments = []
    if #available(iOS 15.0, *) {
      blank.interruptionLevel = .passive
    }
    bestAttemptContent = blank
  }

  /// The account `push_context.json` says is signed in, or nil when none is: the file absent,
  /// unreadable, or stripped by a sign-out (no `baseUrl`). The JSON half of `loadPushContext`,
  /// without its keychain read - asked again when a donation completes.
  static func signedInUserId() -> String? {
    guard let dir = appGroupDir(),
      let data = try? Data(contentsOf: dir.appendingPathComponent(pushContextFile)),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return nil }
    let userId = json["userId"] as? String ?? ""
    let deviceId = json["deviceId"] as? String ?? ""
    let baseUrl = json["baseUrl"] as? String ?? ""
    guard !userId.isEmpty, !deviceId.isEmpty, !baseUrl.isEmpty else { return nil }
    return userId
  }

  /// Replaces the best-attempt content with its redraw from `intent`, unless the run was already
  /// answered (an expiry delivered the plain one). Under `deliveryLock`, the lock that orders the
  /// two deliveries, so neither can hand back a content the other is replacing.
  private func adoptCommunicationContent(_ intent: INSendMessageIntent, isGroup: Bool) {
    deliveryLock.lock()
    defer { deliveryLock.unlock() }
    guard contentHandler != nil, let plain = bestAttemptContent,
      let base = plain.mutableCopy() as? UNMutableNotificationContent
    else {
      NseLog.log.notice("[CanariNSE] communication style: the run was already answered - nothing redrawn")
      return
    }
    // The face moves to the banner's avatar: the attachment repeating it (photo or initials) goes,
    // a media thumbnail stays.
    base.attachments = plain.attachments.filter { $0.identifier != "avatar" }
    do {
      let updated = try base.updating(from: intent)
      guard let redrawn = updated.mutableCopy() as? UNMutableNotificationContent else {
        NseLog.log.warning(
          "[CanariNSE] WARN communication style not applied - the redrawn content is not mutable; the plain notification is delivered, the degraded path")
        return
      }
      bestAttemptContent = redrawn
      NseLog.log.notice("[CanariNSE] communication style applied isGroup=\(isGroup, privacy: .public)")
    } catch {
      let kind = String(describing: type(of: error))
      NseLog.log.warning(
        "[CanariNSE] WARN communication style not applied - updating(from:) refused (\(kind, privacy: .public) \(errorReason(error), privacy: .public)); the plain notification is delivered, the degraded path")
    }
  }

  // MARK: - Whose senders the donation group holds (2026-11-27) ------------------

  /// The App Group file naming the account whose senders this extension's donation group holds -
  /// one user id, written before every donation (`recordDonationsOwner`), removed once that group is
  /// erased for it.
  ///
  /// WHY THE EXTENSION ERASES ITS OWN. On `1.8.2` (iPhone 12) the app's sign-out deleted this group
  /// and called `deleteAll` from the APP process, both answered success, and two senders the
  /// extension had donated stayed in the share sheet: `INInteraction.delete` reaches what the CALLING
  /// bundle donated, and this extension is another bundle. Nothing the app runs can take them, so
  /// the one process that can does, on its next run once `push_context.json` no longer names this
  /// owner - a sign-out strips it, the next sign-in replaces it. Durable state, no clock.
  static let messageDonationsOwnerFile = "message_donations_owner"

  /// The marker that this install's donations are named by the ledger: written once the group is
  /// erased by the ledger era's first run. A build before the ledger donated without naming anyone,
  /// so an install that has neither this marker nor a ledger may hold another account's senders the
  /// ledger can never name - that first run erases the group once (`DonationLedgerStep.eraseUnnamed`).
  /// Its EXISTENCE is the fact, read without its content, so it answers before the first unlock too.
  static let donationLedgerEraMarkerFile = "message_donations_ledger_era"

  /// Orders the ledger among this process's concurrent runs. Under it, `donationErasing` says an
  /// erase is in flight: a run that finds it set proceeds WITHOUT donating (`recordDonationsOwner`),
  /// so no donation lands between a decision to erase and that erase, and no run ever waits on
  /// another run's completion.
  private static let donationLedgerLock = NSLock()
  /// True while an erase is in flight in this process. Under `donationLedgerLock`; reset by the
  /// erase's completion on its success and its failure alike, before either is looked at.
  private static var donationErasing = false

  /// What a run does with the donation group, given the ledger and the account signed in.
  enum DonationLedgerStep: Equatable {
    /// The owner is the account signed in, or nothing is recorded in the ledger era.
    case keep
    /// The owner is no longer signed in (signed out, or another account since).
    case eraseOwner(String)
    /// No ledger and no era marker: an install from before the ledger, whose donations name nobody.
    case eraseUnnamed
  }

  /// The decision, on ids and one file's existence alone: never on a message, never on a clock.
  static func donationLedgerStep(owner: String?, signedInUserId: String?, eraMarked: Bool)
    -> DonationLedgerStep
  {
    guard let owner = owner, !owner.isEmpty else { return eraMarked ? .keep : .eraseUnnamed }
    return owner == signedInUserId ? .keep : .eraseOwner(owner)
  }

  /// The account the ledger names, or nil when none is recorded (the file absent or empty).
  static func readDonationsOwner(_ dir: URL) -> String? {
    let file = dir.appendingPathComponent(messageDonationsOwnerFile)
    guard let data = try? Data(contentsOf: file),
      let owner = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
      !owner.isEmpty
    else { return nil }
    return owner
  }

  /// Writes `owner` into the ledger; false when it could not, said at ERROR - the one line for it.
  private static func writeDonationsOwner(_ dir: URL, _ owner: String) -> Bool {
    do {
      try Data(owner.utf8).write(
        to: dir.appendingPathComponent(messageDonationsOwnerFile),
        options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      NseLog.log.debug("[CanariNSE] donation ledger: owner recorded")
      return true
    } catch {
      NseLog.log.error(
        "[CanariNSE] ERROR donation ledger: the owner could not be written (\(errorReason(error), privacy: .public)) - no communication style until it can")
      return false
    }
  }

  /// What the ledger answered a run about to donate.
  enum DonationRecord: Equatable {
    case recorded
    /// An erase is in flight in this process: this run donates nothing.
    case eraseInFlight
    /// The ledger still names another account (its erase failed, said once by the settle):
    /// overwriting it would forget donations nothing erased yet.
    case anotherAccountNotErased
    /// No era marker yet: the donations made before the ledger are not erased (said once by the
    /// settle), and a donation recorded now would make the next run keep them.
    case unnamedNotErased
    /// The ledger could not be written (said at ERROR by `writeDonationsOwner`).
    case unwritable
  }

  /// Names `donor` as the group's owner, before a donation. Anything but `.recorded` means the
  /// caller donates nothing: a donation the ledger does not name could outlive the account.
  static func recordDonationsOwner(_ donor: String) -> DonationRecord {
    guard !donor.isEmpty, let dir = appGroupDir() else { return .unwritable }
    donationLedgerLock.lock()
    defer { donationLedgerLock.unlock() }
    if donationErasing { return .eraseInFlight }
    if !FileManager.default.fileExists(atPath: dir.appendingPathComponent(donationLedgerEraMarkerFile).path) {
      return .unnamedNotErased
    }
    let owner = readDonationsOwner(dir)
    if owner == donor { return .recorded }
    if owner != nil { return .anotherAccountNotErased }
    return writeDonationsOwner(dir, donor) ? .recorded : .unwritable
  }

  /// Names `donor` again after its overtaken donation could not be withdrawn, so the next settle
  /// (the account is no longer signed in) erases the group for it. Overwrites whatever the ledger
  /// names: erasing another account's suggestions too costs a suggestion, keeping this one a name.
  static func reassertDonationsOwner(_ donor: String) -> Bool {
    guard !donor.isEmpty, let dir = appGroupDir() else { return false }
    donationLedgerLock.lock()
    defer { donationLedgerLock.unlock() }
    if readDonationsOwner(dir) == donor { return true }
    return writeDonationsOwner(dir, donor)
  }

  /// Erases this extension's donation group when the ledger names an account that is no longer
  /// signed in, or once for an install from before the ledger, then runs `then` - on every run,
  /// before anything is drawn or donated. The common case (nothing to erase) runs `then` at once on
  /// the caller's thread; so does a run that finds another run's erase in flight (it will not
  /// donate: `recordDonationsOwner`). An erase deletes exactly this extension's group (the
  /// allowlist: the only group it donates into); on success it clears the ledger if it still names
  /// the account erased, or writes the era marker; on failure it keeps both as they were, so the
  /// next run erases again, and says so ONCE. The erasing run's own continuation runs from the
  /// completion, on a global queue. No clock, and no run waits on another's: a completion that never
  /// comes costs its own run only, which the system's expiry delivers.
  static func settleMessageDonations(then: @escaping () -> Void) {
    guard let dir = appGroupDir() else {
      then()
      return
    }
    let marker = dir.appendingPathComponent(donationLedgerEraMarkerFile)
    donationLedgerLock.lock()
    if donationErasing {
      donationLedgerLock.unlock()
      NseLog.log.debug("[CanariNSE] donation ledger: an erase is in flight - this run donates nothing")
      then()
      return
    }
    let step = donationLedgerStep(
      owner: readDonationsOwner(dir), signedInUserId: signedInUserId(),
      eraMarked: FileManager.default.fileExists(atPath: marker.path))
    if step == .keep {
      donationLedgerLock.unlock()
      then()
      return
    }
    donationErasing = true
    donationLedgerLock.unlock()
    INInteraction.delete(with: messageNotificationsGroup) { error in
      Self.donationLedgerLock.lock()
      Self.donationErasing = false
      if let error = error {
        let kind = String(describing: type(of: error))
        NseLog.log.error(
          "[CanariNSE] ERROR the donations of an account no longer signed in were not erased (\(kind, privacy: .public) \(errorReason(error), privacy: .public)); kept owed, the next run erases again and none donates meanwhile")
      } else {
        switch step {
        case .eraseOwner(let erased):
          if Self.readDonationsOwner(dir) == erased {
            do {
              try FileManager.default.removeItem(
                at: dir.appendingPathComponent(Self.messageDonationsOwnerFile))
            } catch {
              NseLog.log.error(
                "[CanariNSE] ERROR donation ledger: erased, but the owner could not be removed (\(errorReason(error), privacy: .public)); the next run erases again")
            }
          }
          NseLog.log.notice("[CanariNSE] the donations of an account no longer signed in are erased")
        case .eraseUnnamed:
          // A marker with no content and no protection class: its existence is the fact.
          if FileManager.default.createFile(
            atPath: marker.path, contents: Data(),
            attributes: [.protectionKey: FileProtectionType.none])
          {
            NseLog.log.notice("[CanariNSE] the donations made before the ledger are erased, once")
          } else {
            NseLog.log.error(
              "[CanariNSE] ERROR the donations made before the ledger are erased, but the era marker could not be written; the next run erases again")
          }
        case .keep:
          break
        }
      }
      Self.donationLedgerLock.unlock()
      DispatchQueue.global(qos: .userInitiated).async(execute: then)
    }
  }

  /// Downloads and decrypts an image/GIF blob for a notification thumbnail (WP-XP-3), writing the
  /// plaintext to a unique temp file. The media service stores only opaque AES-256-GCM ciphertext;
  /// the CEK/IV come from the MLS-decrypted MediaMsg (never the server). Fetched via the
  /// PushSecret-authed proxy (2 MB cap) and decrypted natively. Returns a local file URL or nil.
  private func fetchAndDecryptMedia(ctx: PushContext, media: DecryptResult) -> URL? {
    guard let secret = loadPushSecret(), let mediaId = media.mediaId,
      let keyB64 = media.mediaKey, let ivB64 = media.mediaIv
    else { return nil }

    let mid = Self.encode(mediaId)
    let req = Self.encode(ctx.userId)
    let dev = Self.encode(ctx.deviceId)
    let urlStr = "\(ctx.baseUrl)/api/mls/push/media/\(mid)?requesterId=\(req)&deviceId=\(dev)"
    guard let (cipher, status) = syncRequest(method: "GET", urlStr: urlStr, secret: secret, body: nil),
      status == 200, !cipher.isEmpty
    else { return nil }

    let plaintext: Data? = cipher.withUnsafeBytes { cipherPtr -> Data? in
      var outLen: Int = 0
      guard let ptr = canari_native_decrypt_media(
        keyB64, ivB64, cipherPtr.bindMemory(to: UInt8.self).baseAddress, cipher.count, &outLen),
        outLen > 0
      else { return nil }
      defer { canari_free_bytes(ptr, outLen) }
      return Data(bytes: ptr, count: outLen)
    }
    guard let data = plaintext else { return nil }

    let ext = Self.mimeExtension(media.mimeType)
    let tmp = URL(fileURLWithPath: NSTemporaryDirectory())
      .appendingPathComponent("\(UUID().uuidString).\(ext)")
    guard (try? data.write(to: tmp, options: .atomic)) != nil else { return nil }
    NseLog.log.notice("[CanariNSE] fetchAndDecryptMedia: thumbnail ready (\(data.count, privacy: .public)B)")
    return tmp
  }

  // MARK: - Channel (community) message ---------------------------------------

  private func handleChannelMessage(
    userInfo: [AnyHashable: Any], content: UNMutableNotificationContent
  ) {
    let channelId = Self.string(userInfo["channelId"]) ?? ""
    let payloadChannelName = Self.nonEmpty(Self.string(userInfo["channelName"]))
    let payloadWorkspaceName = Self.nonEmpty(Self.string(userInfo["workspaceName"]))
    // THE NAMES COME FROM THE PAYLOAD WHEN IT CARRIES THEM (a server that still composes), and ONLY
    // WHEN IT CARRIES NONE from this phone's own sealed copy (sealed community state, E2c). The
    // payload's absence is the signal, so a push with its names costs no lookup. Android twin:
    // `postChannelNotification`.
    let held =
      (payloadChannelName == nil && payloadWorkspaceName == nil && !channelId.isEmpty)
      ? heldChannelNames(channelId) : nil
    let sentChannelName = payloadChannelName ?? held?.channel
    let workspaceName = payloadWorkspaceName ?? held?.workspace ?? ""
    let sessionId = Self.string(userInfo["senderSessionId"]) ?? ""
    // An index of 0 is the first message of every session, so this stays an Optional and the
    // guard below is on `nil` - never on a falsy zero.
    let messageIndex = UInt32(Self.string(userInfo["messageIndex"]) ?? "")
    let ciphertext = Self.string(userInfo["ciphertext"]) ?? ""
    let nonce = Self.string(userInfo["nonce"]) ?? ""
    let senderId = Self.string(userInfo["senderId"]) ?? ""
    // An `@` of me is TOLD here, not inferred: a channel message carries a cleartext
    // `mentionedUserIds` from the sender, so the server computes `mentioned` per recipient (the same
    // fact that honours the `mentions` level). The MLS path has to scan the decrypted text because
    // the server cannot read it - and that scan is impossible anyway when the ciphertext was too
    // large to inline, where this flag still holds.
    let serverSaysMentioned = Self.string(userInfo["mentioned"]) == "true"

    guard !channelId.isEmpty else {
      NseLog.log.notice("[CanariNSE] handleChannelMessage: channelId missing")
      noteCause("no-channel-id")
      trace?.outcome = "fallback"
      finish()
      return
    }

    var body: String?
    // Whether the open PROVED the author (`authorProven`: a v2 session's minter and signature
    // checked). A v1 row opens for whoever the push names, so its author is never named.
    var authorProven = false
    // Read once: the app language Rust words its own sentences in, and the id a mention may name.
    let ctx = loadPushContext()
    let openable = !ciphertext.isEmpty && !nonce.isEmpty && messageIndex != nil
    // THE MIRROR FIRST, THEN THE FRAME THE MESSAGE CARRIES (channel-encryption section 19). The
    // extension has no second chance at a banner - nothing redraws it once `finish()` runs - and a
    // seed that only arrives on its own silent push does not even wake the extension. The frame is
    // how this banner gets one.
    var seedHeld = openable && graineSeedHeld(channelId: channelId, sessionId: sessionId)
    var seedSource = "mirror"
    if openable, !seedHeld {
      seedHeld = openSeedFrame(userInfo: userInfo, channelId: channelId, sessionId: sessionId)
      seedSource = "frame"
    }
    if seedHeld {
      NseLog.log.notice("[CanariNSE] handleChannelMessage: seed source=\(seedSource, privacy: .public) channel=\(channelId, privacy: .public) session=\(sessionId, privacy: .public)")
    }
    // RUST READS THE SESSION FROM THE MIRROR ITSELF and applies every rule the app applies to a row
    // - the floor, and under a v2 session the author, the signature and the AAD (channel-encryption
    // section 21.5) - in the one implementation Android shares. `seedHeld` above only says whether
    // the mirror holds the session, which is what decides between the mirror and the frame.
    if openable, let index = messageIndex, seedHeld, let dir = Self.appGroupDir() {
      let signature = Self.string(userInfo["signature"]) ?? ""
      if let raw = canari_native_open_graine_push(
        dir.path, Self.retrieveNativeCacheKey(), channelId, sessionId, index, senderId, nonce,
        ciphertext, signature, ctx?.locale ?? "")
      {
        let json = String(cString: raw)
        canari_free_string(raw)
        body = Self.parseDecryptedText(json)
        authorProven = body != nil && Self.parseAuthorProven(json)
        if body == nil {
          let refusal = Self.refusalReason(json) ?? "none"
          NseLog.log.notice(
            "[CanariNSE] handleChannelMessage: not opened reason=\(refusal, privacy: .public) channel=\(channelId, privacy: .public) session=\(sessionId, privacy: .public)"
          )
        }
      }
    } else {
      NseLog.log.notice("[CanariNSE] handleChannelMessage: no seed/ciphertext - generic channel=\(channelId, privacy: .public)")
    }

    if body != nil {
      trace?.outcome = "decrypted"
    } else {
      trace?.outcome = "fallback"
      noteCause(!openable ? "no-ciphertext" : (!seedHeld ? "no-seed" : "not-opened"))
    }
    trace?.mark("attach")
    // COUNTED, NOT ONLY LOGGED - the Android twin is `reportBlindBanner`. Never `held` here: nothing
    // redraws a banner once `finish()` runs, so a seed absent now is a blind banner for good.
    if !seedHeld, let ctx = ctx {
      let missing = [
        "seed",
        ciphertext.isEmpty ? "ciphertext" : nil,
        nonce.isEmpty ? "nonce" : nil,
        messageIndex == nil ? "messageIndex" : nil,
      ].compactMap { $0 }
      reportBlindBanner(ctx: ctx, channelId: channelId, missing: missing)
    }
    // The default when the server could not name the salon is a WORD, so it belongs to the table
    // like every other sentence here - it used to be a French literal on both iOS paths.
    let channelName = sentChannelName ?? Self.localized("notif.channel.unnamed", locale: ctx?.locale)
    // `<Communaute> - #<salon>`: a salon name alone is ambiguous, two communities may both have a
    // `#general`. Degrades to the salon alone when the server could not name the workspace. The
    // same format is spelled by the social-service alert title, the Kotlin service and
    // `canari_push.mm`; `channelPushFields.test.ts` holds the four together.
    content.title = workspaceName.isEmpty ? "#\(channelName)" : "\(workspaceName) - #\(channelName)"
    // THE AUTHOR AND THE MENTION ARE THE SERVER'S WORDS until the open proves them, so a blind
    // banner draws neither - see `channelBannerAttribution`.
    let attribution = Self.channelBannerAttribution(
      showsMessage: body != nil, senderId: senderId, serverSaysMentioned: serverSaysMentioned)
    let mentionsMe = attribution.mentionsMe
    // The APNs `sound` is the server's too: it named the mention trill from the same claim.
    if serverSaysMentioned, !mentionsMe {
      content.sound = UNNotificationSound(named: UNNotificationSoundName(Self.messageSoundFile))
    }
    if body == nil, !senderId.isEmpty || serverSaysMentioned {
      NseLog.log.notice(
        "[CanariNSE] handleChannelMessage: blind banner -> no author, no mention (server named sender=\(senderId.prefix(8), privacy: .public) mentioned=\(serverSaysMentioned, privacy: .public)) channel=\(channelId, privacy: .public)"
      )
    }
    // The phone's names, read at most once for this banner: the speaker, the author line and the
    // tokens share it. The read keeps its reason, said ONCE by whichever reader reads it first.
    let namesRead = DisplayNamesReader(myUserId: ctx?.userId)
    // THE SPEAKER, NAMED FROM THE PHONE'S OWN COPY ONCE THE OPEN PROVED WHO IT IS - see
    // `channelBannerAuthor`. Until 2026-11-01 the salon stood in as the "sender": no author named,
    // and the SALON's letter drawn as a face (the defect the owner read on Android `v1.6.0`).
    // Decided BEFORE the tokens are rendered, so the first reader of the names is known.
    let author = Self.channelBannerAuthor(
      showsMessage: body != nil, authorProven: authorProven, authorId: attribution.authorId,
      nickname: Self.conversationNicknameLookup(
        me: ctx?.userId, salon: true, conversation: channelId, label: "[SALON_AUTHOR]"),
      book: namesRead.read)
    switch author {
    case .named(_, let name):
      content.subtitle = name
    case .unnamed(let id, let reason):
      // ONE LINE, and "WARN" only for a fault (`salonAuthorAccuses`): a v1 session or a name the
      // app has not resolved yet is an ordinary state.
      let level = Self.salonAuthorAccuses(reason) ? "WARN " : ""
      NseLog.log.notice(
        "[CanariNSE] [SALON_AUTHOR] \(level, privacy: .public)author UNNAMED reason=\(reason, privacy: .public) author=\(id.prefix(8), privacy: .public) channel=\(channelId, privacy: .public) -> 'someone' and a '?' disc"
      )
      content.subtitle = Self.someoneCapitalised(locale: ctx?.locale)
    case .unproven:
      break
    }
    // THE NAMES' REASON IS SAID ONCE PER BANNER. When the speaker rule read the file, its line above
    // already carries the reason; when it did not (a v1 row, a push naming nobody, a blind banner),
    // the tokens are the first reader, and a broken or foreign file is said here - never twice.
    // Android twin: `logSalonNamesUnusable`.
    var namesReasonSaid = namesRead.hasRead
    let nameBook: () -> [String: Any]? = {
      let read = namesRead.read()
      if !namesReasonSaid {
        namesReasonSaid = true
        Self.logSalonNamesUnusable(read.unusable, channelId: channelId)
      }
      return read.names
    }
    content.body =
      body.map {
        Self.renderMentions($0, myUserId: ctx?.userId, locale: ctx?.locale, nameBook: nameBook)
      }
      ?? Self.localizedFormat("notif.channel.message", channelName, locale: ctx?.locale)
    // A mention of this reader says WHO and "you" in the subtitle - iOS has no line above the body
    // to put the speaker on, so the subtitle carries both (Android names the speaker on the Person
    // and the body says "@vous"). Named from the book only for a NAMED speaker: a v1 author is the
    // server's claim.
    if mentionsMe {
      content.subtitle = Self.mentionAuthorLine(
        senderId: Self.salonDrawsFace(author) ? senderId : "", nameBook: nameBook,
        speakerName: Self.salonInitialsSource(author), locale: ctx?.locale)
    }
    content.threadIdentifier = "channel_\(channelId)"
    if let link = Self.chatLink(channelId, prefix: "channel_") { content.userInfo["deepLink"] = link }
    // ONE NOTIFICATION PER MESSAGE, keyed by the sender and the message's server `createdAt` (ms),
    // the instant the socket frame carries too - a blind banner announces its message all the same.
    // Claimed by `finish`, with the handoff (`claimAnnouncement`).
    let createdAt = Int64(Self.string(userInfo["createdAt"]) ?? "") ?? 0
    noteAnnouncement(conversation: "channel_\(channelId)", senderId: senderId, at: createdAt)
    if mentionsMe, #available(iOS 15.0, *) {
      // Same elevation the MLS path gives a mention (applyMessageContent): break through Focus.
      // Requires the app's Time Sensitive Notifications entitlement - silently downgraded to .active
      // without it. iOS has no notification-channel concept, so this is the whole Android twin of
      // posting on `canari_mentions`.
      content.interruptionLevel = .timeSensitive
    }
    // The sender's face, exactly as the MLS path and both Android paths do it, once the open proved
    // who the sender is. No media thumbnail: WP-XP-3 is MLS-only.
    var attachedFace = false
    // A FACE ONLY FOR A NAMED SPEAKER: a photo beside "Someone" would name them by the back door.
    if let ctx = ctx, let authorId = attribution.authorId, Self.salonDrawsFace(author),
      let avatarUrl = fetchAvatar(ctx: ctx, userId: authorId)
    {
      attachedFace = attachImage(content: content, fileUrl: avatarUrl, identifier: "avatar")
    }
    // The SPEAKER's letter, "?" for anybody else - never the salon's, and never the composed
    // title's, whose `<Communaute> - #<salon>` would draw the community or a `#`. Android's channel
    // path makes the same choice (`ChannelBannerAuthor`).
    if !attachedFace {
      attachInitials(content: content, name: Self.salonInitialsSource(author))
    }
    applyBadgeCount(content: content, incomingThreadId: content.threadIdentifier)
    finish()
  }

  /// Opens the seed frame a salon push carries and returns whether the mirror now holds THIS
  /// message's session.
  ///
  /// The frame is the MLS message the sender distributed the seed with on the salon's key group, so
  /// it is decrypted as that push would be - read-only, against the persisted state, through the
  /// commit catch-up when the key group is behind (a member joined while the phone was shut, which is
  /// what rotated the session). A key group this device does not hold is SAID and not waited on: it
  /// is not a join in flight, and the extension's budget is seconds. What the frame yields goes
  /// through the one writer (`canari_native_store_graine_seeds`), and the answer is read back from
  /// the MIRROR - a frame for another session opens nothing for this message.
  /// Android twin: `CanariFirebaseMessagingService.openSeedFrame`.
  private func openSeedFrame(userInfo: [AnyHashable: Any], channelId: String, sessionId: String) -> Bool {
    guard let frame = Self.nonEmpty(Self.string(userInfo["seedFrame"])),
      let groupId = Self.nonEmpty(Self.string(userInfo["seedGroupId"]))
    else {
      NseLog.log.notice("[CanariNSE] openSeedFrame: no frame on this push (a sender older than section 19, or not inlined) channel=\(channelId, privacy: .public)")
      return false
    }
    guard let ctx = loadPushContext(), let state = loadMlsState(), let dir = Self.appGroupDir() else {
      NseLog.log.notice("[CanariNSE] openSeedFrame: push context, MLS state or App Group unavailable group=\(groupId.prefix(8), privacy: .public)")
      return false
    }
    // The frame's MLS sender is the salon message's author, who attached it: Rust refuses the frame
    // when the push names anybody else (WP-G2-1b).
    guard let frameSender = Self.nonEmpty(Self.string(userInfo["senderId"])) else {
      NseLog.log.notice("[CanariNSE] openSeedFrame: the push names no sender group=\(groupId.prefix(8), privacy: .public)")
      return false
    }
    var json = decryptProtoJson(
      ctx: ctx, groupId: groupId, senderId: frameSender, protoB64: frame, state: state)
    if Self.refusalReason(json) == "mls-refused" {
      switch groupLocality(groupId: groupId, ctx: ctx, state: state) {
      case .local:
        NseLog.log.notice("[CanariNSE] openSeedFrame: refused group=\(groupId.prefix(8), privacy: .public) locality=local -> commit catch-up")
        json =
          catchupJson(ctx: ctx, groupId: groupId, senderId: frameSender, protoB64: frame, state: state)
          ?? json
      case .absent:
        // Channel-encryption section 26: Android joins the key group from this push; the extension
        // reads a MIRROR of the app's MLS state and never writes it, so it cannot. The banner stays
        // generic and the app joins the group at its next foreground (its community load).
        NseLog.log.notice("[CanariNSE] openSeedFrame: refused group=\(groupId.prefix(8), privacy: .public) locality=absent -> this device is not in the salon's key group; the extension does not join, the app joins at its next foreground")
      case .unknown:
        NseLog.log.notice("[CanariNSE] openSeedFrame: refused group=\(groupId.prefix(8), privacy: .public) locality=unknown -> nothing established")
      }
    }
    // A v1 seed is refused by Rust since the floor reached the v2 writer (channel-encryption 21.7);
    // its own log line reaches no logger in the extension, so the reason is said here.
    let v1Refused = Self.v1RefusedSessions(json)
    if !v1Refused.isEmpty {
      let sessions = v1Refused.joined(separator: ",")
      NseLog.log.notice("[CanariNSE] openSeedFrame: REFUSED v1 seed(s) \(sessions, privacy: .public) group=\(groupId.prefix(8), privacy: .public) - a v1 seed is no longer accepted")
    }
    guard let seedsJson = Self.keyMaterialSeeds(json) else {
      let refusal = Self.refusalReason(json) ?? "none"
      NseLog.log.notice("[CanariNSE] openSeedFrame: frame did not yield key material reason=\(refusal, privacy: .public) group=\(groupId.prefix(8), privacy: .public) channel=\(channelId, privacy: .public)")
      return false
    }
    let stored = canari_native_store_graine_seeds(dir.path, Self.retrieveNativeCacheKey(), seedsJson)
    // How many were handed over, so a writer that kept fewer SAYS so: the native side's own
    // reasons go to no logger in the extension. Android twin: `absorbGraineSeeds`.
    let offered = (try? JSONSerialization.jsonObject(with: Data(seedsJson.utf8)) as? [Any])?.count ?? -1
    if offered > 0 && stored < offered {
      NseLog.log.error("[CanariNSE] openSeedFrame: ERROR the native writer kept \(stored, privacy: .public) of \(offered, privacy: .public) seed(s) group=\(groupId.prefix(8), privacy: .public)")
    } else {
      NseLog.log.notice("[CanariNSE] openSeedFrame: stored \(stored, privacy: .public) seed(s) group=\(groupId.prefix(8), privacy: .public)")
    }
    let held = graineSeedHeld(channelId: channelId, sessionId: sessionId)
    if !held {
      NseLog.log.notice("[CanariNSE] openSeedFrame: the frame opened and holds no seed for this message's session group=\(groupId.prefix(8), privacy: .public) channel=\(channelId, privacy: .public) session=\(sessionId, privacy: .public)")
    }
    return held
  }

  /// Replaces the `@[<64 hex>]` mention tokens a decrypted body carries with something readable -
  /// "you" for this device's own user, the NAME the phone already holds for anybody else, and the
  /// word "someone" for an id it has never named - and collapses the run of spaces a token left.
  ///
  /// The names come from the phone's own copy, never from the push or the network
  /// (WP-MENTION-NAME, 2026-10-18): `display_names.json` in the App Group, which the app writes with
  /// every name it has resolved (`store_display_names`). Android twin: `renderMentions`.
  ///
  /// `nameBook` is the banner's one read of those names, shared with `mentionAuthorLine` on the
  /// salon path; nil reads them here, at most once, and only for a token naming somebody else.
  private static func renderMentions(
    _ text: String, myUserId: String?, locale: String?,
    nameBook: (() -> [String: Any]?)? = nil
  ) -> String {
    guard text.contains("@["),
      let regex = try? NSRegularExpression(
        pattern: "@\\[([0-9a-fA-F]{64}|everyone)\\]", options: [.caseInsensitive])
    else { return text }
    let me = myUserId?.lowercased()
    let ns = text as NSString
    let book = nameBook ?? mentionNameBook(myUserId: me)
    var named = 0
    var unknown = 0
    var out = ""
    var cursor = 0
    for match in regex.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
      out += ns.substring(with: NSRange(location: cursor, length: match.range.location - cursor))
      let id = ns.substring(with: match.range(at: 1)).lowercased()
      if id == everyoneMention {
        // A picked `@tous` (`@[everyone]`): the call's word, never a name.
        out += "@" + localized("notif.mention.everyone", locale: locale)
      } else if me != nil && id == me {
        out += "@" + localized("notif.mention.you", locale: locale)
      } else {
        if let name = book()?[id] as? String, !name.isEmpty {
          named += 1
          out += "@" + name
        } else {
          unknown += 1
          out += "@" + localized("notif.mention.someone", locale: locale)
        }
      }
      cursor = match.range.location + match.range.length
    }
    out += ns.substring(from: cursor)
    if named + unknown > 0 {
      NseLog.log.notice("[CanariNSE] [MENTION_NAME] named=\(named, privacy: .public) unknown=\(unknown, privacy: .public)")
    }
    return out.replacingOccurrences(of: "[ \\t]{2,}", with: " ", options: .regularExpression)
  }

  /// The phone's names for one banner: `display_names.json` read on the first call only, so the
  /// author line and the tokens of one banner cost one file read, and a banner needing neither none.
  private static func mentionNameBook(myUserId: String?) -> () -> [String: Any]? {
    var names: [String: Any]?
    var read = false
    return {
      if !read {
        names = loadMentionNames(myUserId: myUserId?.lowercased())
        read = true
      }
      return names
    }
  }

  /// What a salon banner may say about WHO wrote it (2026-10-22). The push's `senderId` and
  /// `mentioned` are the server's words, and only the open proves the author (under a v2 session,
  /// channel-encryption section 21.5). So a banner showing the decrypted text draws the author's
  /// face and "<name> mentioned you" and takes the time-sensitive level; a BLIND banner draws none
  /// of it - the salon's initials and the generic line. Android twin: `ChannelBannerAttribution`.
  static func channelBannerAttribution(
    showsMessage: Bool, senderId: String, serverSaysMentioned: Bool
  ) -> (authorId: String?, mentionsMe: Bool) {
    guard showsMessage else { return (nil, false) }
    return (senderId.isEmpty ? nil : senderId, serverSaysMentioned)
  }

  /// "Alice mentioned you" for a salon banner that mentions this reader (WP-MENTION-NAME,
  /// 2026-10-18): the AUTHOR, named from the phone's own copy of names under the same owner rule as
  /// the tokens, and "Someone" when the phone has never named them. Never from the push, which
  /// carries only `senderId`. Salon only: an MLS banner already names its sender. No Android twin
  /// since 2026-11-01: there the speaker's Person names the author and the line keeps no prefix.
  /// ObjC twin: `CanariMentionAuthorLine`.
  /// `speakerName` is the speaker's name as the salon rule already settled it - their nickname in
  /// the community when they have one (owner, 2026-11-14) - and wins over the book when set.
  private static func mentionAuthorLine(
    senderId: String, nameBook: () -> [String: Any]?, speakerName: String = "", locale: String?
  ) -> String {
    let id = senderId.lowercased()
    let name =
      id.isEmpty
      ? nil
      : (nonEmpty(speakerName)
        ?? (nameBook()?[id] as? String).flatMap { $0.isEmpty ? nil : $0 })
    NseLog.log.notice("[CanariNSE] [MENTION_NAME] author named=\(name != nil, privacy: .public)")
    // The placeholder opens the sentence in both languages, so the word is capitalised there.
    let who = name ?? someoneCapitalised(locale: locale)
    return localizedFormat("notif.social.mention.title", who, locale: locale)
  }

  /// One read of `display_names.json` in the App Group for `myUserId`: the `names` map, or nil with
  /// WHY in `unusable` - `no-account`, `no-name-file`, `unreadable`, `other-account`, `no-names` (the
  /// codes of Android's `readDisplayNames`). Says nothing: `logDisplayNamesRead` speaks for it. One
  /// file per install, and two accounts may sign in on one phone, hence the owner check.
  static func readDisplayNames(myUserId: String?) -> (names: [String: Any]?, unusable: String?) {
    guard let me = myUserId, !me.isEmpty else { return (nil, "no-account") }
    guard let dir = appGroupDir(),
      let data = try? Data(contentsOf: dir.appendingPathComponent("display_names.json"))
    else { return (nil, "no-name-file") }
    guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      return (nil, "unreadable")
    }
    guard (root["userId"] as? String)?.lowercased() == me else { return (nil, "other-account") }
    guard let names = root["names"] as? [String: Any] else { return (nil, "no-names") }
    return (names, nil)
  }

  /// One account's `conversation_nicknames.json`, parsed (owner, 2026-11-14): `scopes` maps an MLS
  /// group id or `community:<id>` to {member id: nickname}, `channels` a salon id to its community's
  /// scope. Written by the app (`nicknameMirror.ts`, Rust `store_conversation_nicknames`) with the
  /// nicknames this account may SEE - the block rule is applied before the write.
  struct NicknameBook {
    let owner: String
    let scopes: [String: [String: String]]
    let channels: [String: String]
  }

  /// Reads `conversation_nicknames.json` in the App Group, or nil (absent, unreadable - said under
  /// `label`). The owner is checked by `conversationNickname`.
  static func readConversationNicknames(label: String) -> NicknameBook? {
    guard let dir = appGroupDir() else {
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) WARN no App Group - profile names only")
      return nil
    }
    let url = dir.appendingPathComponent("conversation_nicknames.json")
    // Absent is a state (a session of this build never ran yet); present and unreadable is a fault.
    guard FileManager.default.fileExists(atPath: url.path) else {
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) no conversation_nicknames.json - profile names only")
      return nil
    }
    let data: Data
    do {
      data = try Data(contentsOf: url)
    } catch {
      NseLog.log.notice(
        "[CanariNSE] \(label, privacy: .public) WARN conversation_nicknames.json not read: \(errorReason(error), privacy: .public)")
      return nil
    }
    guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) WARN conversation_nicknames.json unreadable")
      return nil
    }
    var scopes: [String: [String: String]] = [:]
    for (scope, members) in (root["scopes"] as? [String: Any]) ?? [:] {
      scopes[scope] = ((members as? [String: Any]) ?? [:]).compactMapValues { $0 as? String }
    }
    let channels = ((root["channels"] as? [String: Any]) ?? [:]).compactMapValues { $0 as? String }
    return NicknameBook(
      owner: ((root["userId"] as? String) ?? "").lowercased(), scopes: scopes, channels: channels)
  }

  /// THE NICKNAME A NOTIFICATION GIVES `memberId` IN ONE CONVERSATION, or nil - the rule of
  /// `libs/contracts/notification-nickname.cases.json` (`ConversationNicknameContractTests`). `salon`
  /// says `conversation` is a salon id (its `channel_` prefix allowed), placed through `channels`;
  /// otherwise it is an MLS group id, itself the scope. Another account's book never answers. Twins:
  /// Android `ConversationNicknames.of`, ObjC `CanariConversationNickname`.
  static func conversationNickname(
    book: NicknameBook?, me: String?, salon: Bool, conversation: String, memberId: String
  ) -> String? {
    guard let book = book, let me = me?.trimmingCharacters(in: .whitespaces).lowercased(),
      !me.isEmpty, book.owner == me
    else { return nil }
    let scope: String
    if salon {
      let id = conversation.hasPrefix("channel_") ? String(conversation.dropFirst(8)) : conversation
      guard let placed = book.channels[id] else { return nil }
      scope = placed
    } else {
      scope = conversation
    }
    let nick = book.scopes[scope]?[memberId.trimmingCharacters(in: .whitespaces).lowercased()]?
      .trimmingCharacters(in: .whitespaces)
    return (nick?.isEmpty ?? true) ? nil : nick
  }

  /// THE ONE DOOR A NICKNAME HAS INTO THIS EXTENSION'S NOTIFICATIONS: a lookup in one conversation for
  /// the account `me`, the file read at the first lookup only; each answer logged under `label`
  /// (named or not, never the name). nil means "no nickname": the caller keeps the name it had.
  static func conversationNicknameLookup(
    me: String?, salon: Bool, conversation: String, label: String
  ) -> (String) -> String? {
    var book: NicknameBook?
    var read = false
    return { memberId in
      guard !memberId.isEmpty, !conversation.isEmpty else { return nil }
      if !read {
        book = readConversationNicknames(label: label)
        read = true
      }
      let nick = conversationNickname(
        book: book, me: me, salon: salon, conversation: conversation, memberId: memberId)
      NseLog.log.notice(
        "[CanariNSE] \(label, privacy: .public) nickname in conversation=\(nick != nil, privacy: .public)")
      return nick
    }
  }

  /// Logs why a read of `display_names.json` names nobody, under `label`; returns the read.
  @discardableResult
  private static func logDisplayNamesRead(
    _ read: (names: [String: Any]?, unusable: String?), label: String
  ) -> (names: [String: Any]?, unusable: String?) {
    switch read.unusable {
    case "no-name-file":
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) no display_names.json - nobody is named")
    case "unreadable":
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) display_names.json unreadable")
    case "other-account":
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) display_names.json belongs to another account - not used")
    case "no-names":
      NseLog.log.notice("[CanariNSE] \(label, privacy: .public) display_names.json names nobody (no-names)")
    default:
      break
    }
    return read
  }

  /// The phone's names for one banner WITH the reason they may be missing, read on the first call
  /// only - the salon path's twin of `mentionNameBook`. Not logged here: the banner says the reason
  /// once, from whichever reader read first, which `hasRead` tells it.
  final class DisplayNamesReader {
    private let myUserId: String?
    private var cached: (names: [String: Any]?, unusable: String?)?

    init(myUserId: String?) { self.myUserId = myUserId?.lowercased() }

    /// Whether the file has been read for this banner yet.
    var hasRead: Bool { cached != nil }

    func read() -> (names: [String: Any]?, unusable: String?) {
      if let read = cached { return read }
      let read = NotificationService.readDisplayNames(myUserId: myUserId)
      cached = read
      return read
    }
  }

  /// Why `display_names.json` names nobody, for a salon banner whose speaker rule did not read it -
  /// the tokens were its first reader. "WARN" for a fault (`salonAuthorAccuses`); nothing when the
  /// file names.
  private static func logSalonNamesUnusable(_ reason: String?, channelId: String) {
    guard let reason = reason else { return }
    let level = salonAuthorAccuses(reason) ? "WARN " : ""
    NseLog.log.notice(
      "[CanariNSE] [SALON_AUTHOR] \(level, privacy: .public)display_names.json names nobody reason=\(reason, privacy: .public) channel=\(channelId, privacy: .public)"
    )
  }

  /// The `names` map of `display_names.json` in the App Group, or nil when it cannot be used - see
  /// `readDisplayNames`, whose reason is logged here for the mention renderers.
  private static func loadMentionNames(myUserId: String?) -> [String: Any]? {
    logDisplayNamesRead(readDisplayNames(myUserId: myUserId), label: "[MENTION_NAME]").names
  }

  /// "Someone", capitalised: the word opens the sentence (or stands alone) where it is used.
  private static func someoneCapitalised(locale: String?) -> String {
    let someone = localized("notif.mention.someone", locale: locale)
    return someone.prefix(1).uppercased() + someone.dropFirst()
  }

  /// Who a salon banner names as its speaker (2026-11-01). Twins: Android `ChannelBannerAuthor` and
  /// `canari_push.mm`'s `CanariSalonSpeaker` - the same three answers and reason codes.
  enum SalonAuthor: Equatable {
    /// Nothing was opened (a blind banner): no speaker, the "?" disc.
    case unproven
    /// The author a v2 open PROVED, named from the phone's own copy, never from the push.
    case named(id: String, name: String)
    /// Opened, but the author cannot be named: a v1 session (which proves no author), or a proven
    /// author the phone has no name for. "Someone", the "?" disc, no face.
    case unnamed(id: String, reason: String)
  }

  /// - Parameters:
  ///   - showsMessage: whether the banner's body IS the decrypted text.
  ///   - authorProven: the native open's `authorProven` - true only under a v2 session.
  ///   - authorId: `channelBannerAttribution`'s author - the push's `senderId` once opened.
  ///   - book: the phone's names, read only when an author must be named.
  ///   - nickname: the author's nickname in the salon's community, from the phone's copy - it wins
  ///     over the profile name, for a PROVEN author only (owner, 2026-11-14).
  static func channelBannerAuthor(
    showsMessage: Bool, authorProven: Bool, authorId: String?,
    nickname: (String) -> String? = { _ in nil },
    book: () -> (names: [String: Any]?, unusable: String?)
  ) -> SalonAuthor {
    guard showsMessage else { return .unproven }
    let id = (authorId ?? "").trimmingCharacters(in: .whitespaces).lowercased()
    guard !id.isEmpty else { return .unnamed(id: "", reason: "no-sender-id") }
    guard authorProven else { return .unnamed(id: id, reason: "v1-session") }
    if let nick = nickname(id)?.trimmingCharacters(in: .whitespaces), !nick.isEmpty {
      return .named(id: id, name: nick)
    }
    let read = book()
    guard let names = read.names else { return .unnamed(id: id, reason: read.unusable ?? "no-names") }
    let name = (names[id] as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
    return name.isEmpty ? .unnamed(id: id, reason: "not-in-name-book") : .named(id: id, name: name)
  }

  /// Whether an unnamed reason is a FAULT (said with "WARN"): an unreadable name file, a file of
  /// this account naming nobody, an opened push naming nobody, no push context. The rest are states
  /// a banner ordinarily meets. Android twin: `ChannelBannerAuthor.accuses`.
  static func salonAuthorAccuses(_ reason: String) -> Bool {
    ["unreadable", "no-names", "no-sender-id", "no-account"].contains(reason)
  }

  /// The text the initials disc is drawn from: the speaker's name, else nothing (the "?" disc).
  static func salonInitialsSource(_ author: SalonAuthor) -> String {
    if case .named(_, let name) = author { return name }
    return ""
  }

  /// Whether the banner may draw the speaker's photo: only a NAMED speaker has a face.
  static func salonDrawsFace(_ author: SalonAuthor) -> Bool {
    if case .named = author { return true }
    return false
  }

  /// The `reason` of a refusal from `background.rs`, or nil for anything that is not one.
  private static func refusalReason(_ json: String?) -> String? {
    guard let json = json, let data = json.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      (dict["ok"] as? Bool) != true
    else { return nil }
    return dict["reason"] as? String
  }

  /// `EpochGap` (MLS's typed refusal) is a different kind from `EpochAhead` and stays a warning.
  /// The `kind` Rust put beside a refusal (`DecryptErrorKind`, or `EpochAhead` for a frame read
  /// ahead of the stored state) - a type the layer that KNOWS classified, never re-derived from a
  /// message here. Nil for an answer that is not a refusal or carries no kind.
  private static func refusalKind(_ json: String?) -> String? {
    guard let json = json, let data = json.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      (dict["ok"] as? Bool) != true
    else { return nil }
    return dict["kind"] as? String
  }

  /// The sessions whose v1 seed Rust refused in a `graine-key-material` answer (`v1Refused`).
  private static func v1RefusedSessions(_ json: String?) -> [String] {
    guard let json = json, let data = json.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let ids = dict["v1Refused"] as? [Any]
    else { return [] }
    return ids.compactMap { $0 as? String }
  }

  /// The `seeds` array of a `graine-key-material` answer, re-serialised for the native writer.
  private static func keyMaterialSeeds(_ json: String?) -> String? {
    guard refusalReason(json) == "graine-key-material",
      let json = json, let data = json.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let seeds = dict["seeds"] as? [Any],
      let out = try? JSONSerialization.data(withJSONObject: seeds)
    else { return nil }
    return String(data: out, encoding: .utf8)
  }

  /// Whether the mirrored graine_seeds.json holds a Graine session - asked of Rust, which alone
  /// opens the sealed file (`native_cache`), so the seed never enters Swift.
  ///
  /// The mirror is BOUNDED to the newest sessions per channel, so a miss on an old session is
  /// expected rather than a fault: the banner degrades to the generic body, which is the same
  /// outcome an oversized ciphertext already produces. An unreadable mirror reads as a miss, and
  /// says so.
  private func graineSeedHeld(channelId: String, sessionId: String) -> Bool {
    guard !sessionId.isEmpty, let dir = Self.appGroupDir() else { return false }
    let held = canari_native_graine_seed_held(
      dir.path, Self.retrieveNativeCacheKey(), channelId, sessionId)
    if held < 0 {
      NseLog.log.error("[CanariNSE] graineSeedHeld: ERROR the seed mirror is unreadable channel=\(channelId, privacy: .public)")
    } else if held == 0 {
      NseLog.log.notice("[CanariNSE] graineSeedHeld: miss channel=\(channelId, privacy: .public) session=\(sessionId, privacy: .public)")
    }
    return held == 1
  }

  /// The install's native cache key (Rust `native_cache`), base64, from the Keychain item the app
  /// creates at bootstrap (`CanariEnsureNativeCacheKey`) and shares with this extension through
  /// the App Group access group. `""` when absent or unreadable - which Rust treats as "write
  /// nothing, read nothing sealed", never as a reason to write in the clear.
  private static func retrieveNativeCacheKey() -> String {
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "fr.emse.canari",
      kSecAttrAccount as String: "mls_bg_key_\(nativeCacheKeyAlias)",
      kSecAttrAccessGroup as String: appGroupId,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let data = item as? Data, data.count == 32 else {
      NseLog.log.error("[CanariNSE] retrieveNativeCacheKey: ERROR no key (status=\(status, privacy: .public))")
      return ""
    }
    // RAW bytes, like the device key's item: re-encoded, never read as UTF-8.
    return data.base64EncodedString()
  }

  // MARK: - Badge (WP-XP-2) ---------------------------------------------------

  /// Sets `content.badge` to the number of distinct unread conversations: the chat conversations
  /// already delivered plus the incoming one. Runs inside the extension (killed app), so it writes
  /// the badge onto the outgoing content - the app-process path uses `setBadgeCount` instead (see
  /// canari_push.mm `CanariUpdateAppBadge`). A conversation is keyed by its per-conversation thread
  /// (NSE deliveries) or the stable request id (flat "canari_messages" in-app deliveries).
  private func applyBadgeCount(content: UNMutableNotificationContent, incomingThreadId: String) {
    let center = UNUserNotificationCenter.current()
    let sem = DispatchSemaphore(value: 0)
    var keys = Set<String>()
    let announced = announceKey
    var twins: [String] = []
    center.getDeliveredNotifications { delivered in
      for n in delivered {
        // The app's banner standing for exactly the message this run draws: `finish` removes it if
        // the claim finds the page first (`claimAnnouncement`). The page stamps the keys it covers
        // (`useNotifications.svelte.ts`).
        if let announced, Self.pageBannerStandsOnlyFor(n.request.content.userInfo, key: announced) {
          twins.append(n.request.identifier)
          continue
        }
        let thread = n.request.content.threadIdentifier
        let deepLink = (n.request.content.userInfo["deepLink"] as? String) ?? ""
        let isChat = thread == "canari_messages" || deepLink.hasPrefix("fr.emse.canari://chat")
        guard isChat else { continue }
        keys.insert(thread == "canari_messages" ? n.request.identifier : thread)
      }
      sem.signal()
    }
    if sem.wait(timeout: .now() + 2.0) == .timedOut {
      NseLog.log.warning("[CanariNSE] WARN applyBadgeCount: delivered list not read in time - the badge counts the incoming conversation only")
    }
    pageTwinIds = twins
    if !incomingThreadId.isEmpty {
      keys.insert(incomingThreadId)
    }
    content.badge = NSNumber(value: keys.count)
    NseLog.log.notice("[CanariNSE] applyBadgeCount: badge=\(keys.count, privacy: .public)")
  }

  /// Whether a delivered notification is the PAGE's banner standing for the message `key` AND
  /// NOTHING ELSE: the notification plugin files the page's `extra` under `__EXTRA__`, and the page
  /// writes there the space-separated keys its one banner covers (`announces`). A banner covering
  /// other messages too is not this message's twin - removing it would take those messages out of
  /// Notification Center with it.
  static func pageBannerStandsOnlyFor(_ userInfo: [AnyHashable: Any], key: String) -> Bool {
    guard let extra = userInfo["__EXTRA__"] as? [String: Any],
      let announces = extra["announces"] as? String
    else { return false }
    return announces.split(separator: " ").map(String.init) == [key]
  }

  // MARK: - Shared App Group state --------------------------------------------

  /// Push context mirrored from push_context.json (device key, ids, backend base url).
  private struct PushContext {
    let deviceKeyB64: String
    let userId: String
    let deviceId: String
    let baseUrl: String
    /// The language CHOSEN IN THE APP ("fr" / "en"), mirrored from the WebView, which is not
    /// running when a push arrives. NOT `preferredLocalizations`, which answers for the OS - two
    /// different settings, and an app set to English on a French phone was writing French.
    /// Empty on a device that has not opened the app since this shipped.
    let locale: String
  }

  /// The App Group directory every shared file lives in: the container's STORE, excluded from
  /// backups, never its root (which refuses the flag). Rust answers it
  /// (`canari_app_group_store_dir`), and its first call in this process creates and flags the store
  /// and moves an older build's root entries into it - before this extension reads or writes a
  /// byte there, so its writes never land where no flag reaches (`backup_exclusion.rs`).
  private static func appGroupDir() -> URL? {
    guard let raw = canari_app_group_store_dir() else {
      NseLog.log.error("[CanariNSE] the App Group store is unavailable")
      return nil
    }
    defer { canari_free_string(raw) }
    _ = storeOpeningLogged
    return URL(fileURLWithPath: String(cString: raw), isDirectory: true)
  }

  /// Says ONCE per process how Rust opened the App Group store - the flag and the move of an older
  /// build's root files - at the severity Rust gives: this extension has no Rust logger, so the
  /// line `canari_app_group_store_report` keeps is the only trace of the move when the extension
  /// ran it. A `static let` initialiser runs once, thread-safely.
  private static let storeOpeningLogged: Void = {
    var severity: Int32 = 0
    guard let raw = canari_app_group_store_report(&severity) else { return }
    defer { canari_free_string(raw) }
    let report = String(cString: raw)
    switch severity {
    case 2:
      NseLog.log.error("[CanariNSE] [BACKUP_EXCLUSION] \(report, privacy: .public)")  // log-safe: counts and a fixed label, built by backup_exclusion::StoreOpening::report, no file name
    case 1:
      NseLog.log.warning("[CanariNSE] [BACKUP_EXCLUSION] \(report, privacy: .public)")  // log-safe: counts and a fixed label, built by backup_exclusion::StoreOpening::report, no file name
    default:
      NseLog.log.notice("[CanariNSE] [BACKUP_EXCLUSION] \(report, privacy: .public)")  // log-safe: counts and a fixed label, built by backup_exclusion::StoreOpening::report, no file name
    }
  }()

  /// The app's mirror of `mls.bin`, MEMORY-MAPPED rather than read: a mapped file's pages are clean
  /// and file-backed, so they are not in the physical footprint jetsam holds this extension to
  /// (65 MB on an iPhone 12), where a read put the whole state there before Rust even opened it -
  /// `[NSE_OUTCOME] killed stage=decrypt stateKB=31593 peakMB=33` on every push (2026-12-01). The
  /// app replaces the file by tmp + rename (`sync_extension_copy`), so a mapping never sees it
  /// change underneath. Read ONCE per run and handed to every step that needs it.
  private func loadMlsState() -> Data? {
    guard let dir = Self.appGroupDir() else { return nil }
    let url = dir.appendingPathComponent(Self.mlsBinFile)
    do {
      return try Data(contentsOf: url, options: .alwaysMapped)
    } catch {
      // Absent is the ordinary state of a device with no MLS state yet; anything else is said.
      let ns = error as NSError
      if !(ns.domain == NSCocoaErrorDomain && ns.code == NSFileReadNoSuchFileError) {
        NseLog.log.error("[CanariNSE] mls.bin could not be mapped: \(errorReason(error), privacy: .public)")
      }
      return nil
    }
  }

  private func loadPushContext() -> PushContext? {
    guard let dir = Self.appGroupDir(),
      let data = try? Data(contentsOf: dir.appendingPathComponent(Self.pushContextFile)),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return nil }
    let userId = json["userId"] as? String ?? ""
    let deviceId = json["deviceId"] as? String ?? ""
    let baseUrl = json["baseUrl"] as? String ?? ""
    guard !userId.isEmpty, !deviceId.isEmpty, !baseUrl.isEmpty else { return nil }
    // WP-SEC-1: the device key is no longer in the JSON; source it from the Keychain.
    // Ordering constraint: the account name needs userId + deviceId from the JSON, so
    // parse the JSON first, then hit the Keychain. An empty key means the Keychain is
    // unavailable - the push falls back to the generic text (acceptable one-push cost).
    let deviceKeyB64 = Self.retrieveDeviceKey(userId: userId, deviceId: deviceId) ?? ""
    let locale = json["locale"] as? String ?? ""
    return PushContext(
      deviceKeyB64: deviceKeyB64, userId: userId, deviceId: deviceId, baseUrl: baseUrl,
      locale: locale)
  }

  /// Why `loadPushContext` answered nil, for the line that reports it: `absent`, `unreadable (...)`,
  /// or `invalid: <fields> missing` - flagged when it is the shape a sign-out leaves (no `baseUrl`).
  /// One line used to say "absent" for all of them, and a stripped file sends its reader to a
  /// different fix than a missing one. Read only on that failure path; never names a value.
  /// Mirror of Android's `PushContextVerdict`.
  private static func pushContextRefusal() -> String {
    guard let dir = appGroupDir() else { return "unreadable (no App Group container)" }
    let url = dir.appendingPathComponent(pushContextFile)
    guard FileManager.default.fileExists(atPath: url.path) else { return "absent" }
    let data: Data
    do {
      data = try Data(contentsOf: url)
    } catch {
      // The file EXISTS and cannot be opened: before the first unlock after a reboot that is data
      // protection (the expected window); the error's domain and code say which refusal it was.
      let refusal = error as NSError
      return "unreadable (the file exists but cannot be opened: \(refusal.domain) \(refusal.code); before the first unlock after a reboot this is data protection)"
    }
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return "unreadable (not a JSON object)" }
    let missing = ["userId", "deviceId", "baseUrl"].filter { (json[$0] as? String ?? "").isEmpty }
    if missing.isEmpty { return "usable" }
    let shape = missing == ["baseUrl"] ? " (the shape a sign-out leaves - no sign-in rewrote it)" : ""
    return "invalid: \(missing.joined(separator: ",")) missing\(shape)"
  }

  /// The same question as `pushContextRefusal`, answered as a LETTER-ONLY cause (`[NSE_OUTCOME]`
  /// keeps only tokens without a digit): `push-context-unreadable` when the file exists and cannot be
  /// opened (data protection before the first unlock, the expected window of a wake), else
  /// `no-push-context` (absent, a stripped sign-out shape, or malformed). Read only on a failure path.
  private static func pushContextCause() -> String {
    guard let dir = appGroupDir() else { return "no-push-context" }
    let url = dir.appendingPathComponent(pushContextFile)
    guard FileManager.default.fileExists(atPath: url.path) else { return "no-push-context" }
    return (try? Data(contentsOf: url)) == nil ? "push-context-unreadable" : "no-push-context"
  }

  /// WP-SEC-1: retrieves the MLS device key from the background-accessible Keychain item
  /// (AfterFirstUnlockThisDeviceOnly, no .userPresence, shared via group.fr.emse.canari).
  /// Returns the base64-encoded key, or nil if absent. Mirror of the ObjC
  /// CanariRetrieveDeviceKey in canari_push.mm.
  private static func retrieveDeviceKey(userId: String, deviceId: String) -> String? {
    guard !userId.isEmpty, !deviceId.isEmpty else { return nil }
    let alias = "mls_device_key_\(userId)_\(deviceId)"
    let account = "mls_bg_key_\(alias)"
    let query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "fr.emse.canari",
      kSecAttrAccount as String: account,
      kSecReturnData as String: true,
      kSecMatchLimit as String: kSecMatchLimitOne,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let data = item as? Data, !data.isEmpty else { return nil }
    // The item holds the RAW 32 key bytes: storeKeyBytes base64-decodes its argument
    // before writing, and getKeyBytes base64-encodes on the way back out. Decoding this
    // as UTF-8 would fail on almost every key and silently yield no key at all.
    return data.base64EncodedString()
  }

  /// Push bearer secret, mirrored to the container by the app. Only needed for the
  /// backend fetch paths (omitted proto, commit catch-up, avatar); the common inline
  /// decrypt works without it.
  private func loadPushSecret() -> String? {
    guard let dir = Self.appGroupDir(),
      let raw = try? String(contentsOf: dir.appendingPathComponent(Self.pushSecretFile), encoding: .utf8)
    else { return nil }
    let secret = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    return secret.isEmpty ? nil : secret
  }

  // MARK: - Backend fetches (best-effort, short timeout) ----------------------

  private func fetchProtoFromBackend(queuedMessageId: String, ctx: PushContext) -> String? {
    guard let secret = loadPushSecret() else { return nil }
    let q = Self.encode(queuedMessageId)
    let u = Self.encode(ctx.userId)
    let d = Self.encode(ctx.deviceId)
    let urlStr =
      "\(ctx.baseUrl)/api/mls/push/fetch-proto?messageId=\(q)&userId=\(u)&deviceId=\(d)"
    guard let (data, status) = syncRequest(method: "GET", urlStr: urlStr, secret: secret, body: nil),
      status == 200,
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let proto = json["proto"] as? String, !proto.isEmpty
    else { return nil }
    return proto
  }

  /// POST /api/mls/push/commits {userId,deviceId,groupId,sinceEpoch} -> {commits:[{proto}]}.
  /// Returns a JSON array of the ordered base64 commit protos, the exact shape
  /// canari_native_decrypt_message_with_commits expects. Mirror of CanariFetchCommitsFromBackend.
  private func fetchCommitsFromBackend(groupId: String, sinceEpoch: Int64, ctx: PushContext) -> String? {
    guard let secret = loadPushSecret() else { return nil }
    let urlStr = "\(ctx.baseUrl)/api/mls/push/commits"
    let payload: [String: Any] = [
      "userId": ctx.userId, "deviceId": ctx.deviceId, "groupId": groupId, "sinceEpoch": sinceEpoch,
    ]
    guard let body = try? JSONSerialization.data(withJSONObject: payload),
      // NestJS @Post returns 201 by default; accept both.
      let (data, status) = syncRequest(method: "POST", urlStr: urlStr, secret: secret, body: body),
      status == 200 || status == 201,
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let commits = json["commits"] as? [[String: Any]]
    else { return nil }

    let protos = commits.compactMap { ($0["proto"] as? String).flatMap { $0.isEmpty ? nil : $0 } }
    guard let out = try? JSONSerialization.data(withJSONObject: protos) else { return nil }
    return String(data: out, encoding: .utf8)
  }

  /// POST /api/mls/push/blind-banner: tells the server a salon banner went up without its plaintext,
  /// and which term it lacked. Best-effort - the banner is up either way, and the count is a rate.
  private func reportBlindBanner(ctx: PushContext, channelId: String, missing: [String]) {
    guard let secret = loadPushSecret() else {
      NseLog.log.notice("[CanariNSE] reportBlindBanner: no push secret - the blind banner goes uncounted channel=\(channelId, privacy: .public)")
      return
    }
    let payload: [String: Any] = [
      "userId": ctx.userId, "deviceId": ctx.deviceId, "channelId": channelId,
      "platform": "ios", "missing": missing, "held": false,
    ]
    guard let body = try? JSONSerialization.data(withJSONObject: payload) else { return }
    let status = syncRequest(
      method: "POST", urlStr: "\(ctx.baseUrl)/api/mls/push/blind-banner", secret: secret, body: body)?.1
    let (http, fields) = (status.map(String.init) ?? "none", missing.joined(separator: ","))
    NseLog.log.notice("[CanariNSE] reportBlindBanner: HTTP \(http, privacy: .public) channel=\(channelId, privacy: .public) missing=\(fields, privacy: .public)")
  }

  /// The cache file of a person's avatar in the App Group container.
  private static func avatarCacheName(_ userId: String) -> String {
    "avatar_\(sanitizeFilename(userId)).jpg"
  }

  /// The sender's avatar from the 24h App Group cache ONLY - never the network: for a run whose
  /// attachment slot a thumbnail already took, where a fetch would spend the budget on no attachment.
  private func cachedAvatar(userId: String) -> URL? {
    cachedRemoteFile(name: Self.avatarCacheName(userId)) { nil }
  }

  /// Fetches the sender avatar, caching it in the container. Returns a local file URL.
  private func fetchAvatar(ctx: PushContext, userId: String) -> URL? {
    return cachedRemoteFile(name: Self.avatarCacheName(userId)) {
      guard let secret = self.loadPushSecret() else { return nil }
      let user = Self.encode(userId)
      let req = Self.encode(ctx.userId)
      let dev = Self.encode(ctx.deviceId)
      return (
        "\(ctx.baseUrl)/api/mls/push/avatar/\(user)?requesterId=\(req)&deviceId=\(dev)", secret
      )
    }
  }

  /// Downloads a PUBLIC media object - an association logo - for a notification attachment.
  ///
  /// Unauthenticated on purpose: `/api/media/public/:id` is the route an `<img>` on a signed-out
  /// page already uses, so this extension has no credential to present and needs none. That is why
  /// it is a SEPARATE function from `fetchAvatar` rather than a flag on it: which of the two routes
  /// to call is decided by the payload's own field, never guessed from the shape of a string.
  private func fetchPublicMedia(ctx: PushContext, mediaId: String) -> URL? {
    let safe = Self.sanitizeFilename(mediaId)
    return cachedRemoteFile(name: "assologo_\(safe).jpg") {
      // The true name (`.webp`): a bare address is one distinct dynamic address per image for the host.
      ("\(ctx.baseUrl)/api/media/public/\(safe).webp", nil)
    }
  }

  /// ONE PATH FROM A URL TO A NOTIFICATION IMAGE: the 24h app-group cache, then the fetch.
  ///
  /// Extracted from `fetchAvatar` when the association logo became a second caller. `request` is a
  /// closure rather than two parameters so that a cache HIT costs nothing it does not need - the
  /// avatar route reads the PushSecret out of the Keychain to build its URL, and paying for that
  /// on a hit is what the original ordering was careful to avoid.
  ///
  /// - Parameter request: the URL to fetch and the PushSecret to present, or nil for a public
  ///   route. Returning nil abandons the fetch: the credential is missing, not the file.
  private func cachedRemoteFile(
    name: String,
    request: () -> (urlStr: String, secret: String?)?
  ) -> URL? {
    guard let dir = Self.appGroupDir() else { return nil }
    let cacheUrl = dir.appendingPathComponent(name)

    if let attrs = try? FileManager.default.attributesOfItem(atPath: cacheUrl.path),
      let modified = attrs[.modificationDate] as? Date,
      Date().timeIntervalSince(modified) < 24 * 60 * 60
    {
      return cacheUrl
    }

    guard let (urlStr, secret) = request(),
      let (data, status) = syncRequest(method: "GET", urlStr: urlStr, secret: secret, body: nil),
      status == 200,
      (try? data.write(to: cacheUrl, options: .atomic)) != nil
    else { return nil }
    return cacheUrl
  }

  /// Copies an image file to a unique temp file and attaches it as the notification's preview (an
  /// attachment URL is consumed/moved by the OS, so we never hand it a shared cache file directly).
  /// Preserves the source extension so iOS infers the type (jpg/png/gif/webp). Returns true on success.
  @discardableResult
  private func attachImage(
    content: UNMutableNotificationContent, fileUrl: URL, identifier: String
  ) -> Bool {
    let ext = fileUrl.pathExtension.isEmpty ? "jpg" : fileUrl.pathExtension
    let tmp = URL(fileURLWithPath: NSTemporaryDirectory())
      .appendingPathComponent("\(UUID().uuidString).\(ext)")
    do {
      try FileManager.default.copyItem(at: fileUrl, to: tmp)
      let attachment = try UNNotificationAttachment(identifier: identifier, url: tmp, options: nil)
      content.attachments = [attachment]
      return true
    } catch {
      NseLog.log.notice("[CanariNSE] attachImage error: \(errorReason(error), privacy: .public)")
      return false
    }
  }

  /// Attaches the initials disc for `name`, when nothing better could be attached.
  ///
  /// Deliberately silent about failure: an icon is decoration, and a notification with no image is
  /// the state this whole helper exists to improve on - never a reason to lose the notification.
  private func attachInitials(content: UNMutableNotificationContent, name: String) {
    // A NAMELESS ACTOR HAS NO INITIAL: the disc used to fall back to "?", the purple circle with a
    // white question mark the owner saw beside a reaction (2026-12-22). No picture is the honest state.
    if name.isEmpty {
      NseLog.log.notice("[CanariNSE] initials disc skipped: no name to take a letter from")
      return
    }
    guard let url = Self.initialsImageUrl(name: name) else { return }
    _ = attachImage(content: content, fileUrl: url, identifier: "avatar")
    // `attachImage` copies into its own temp file because the OS consumes an attachment's URL, so
    // ours has done its job and would otherwise sit in the container until the OS swept it.
    try? FileManager.default.removeItem(at: url)
  }

  /// A `kInitialsSize` indigo disc carrying the first letter of `name`, written to a temp PNG.
  ///
  /// The appex is a separate bundle and shares no code with the app, so this is a deliberate copy
  /// of `CanariInitialsImagePath` in `canari_push.mm` - same size, same colour, same ratio, so the
  /// killed-app path and the in-app path cannot drift into two different-looking notifications.
  /// Android's twin is `generateInitialsBitmap` at 96 px: an Android large icon is a small square,
  /// an iOS attachment is rendered at banner size.
  ///
  /// The letter is a COMPOSED CHARACTER, so a name starting with an emoji or a combining accent is
  /// not cut in half. Android takes the first UTF-16 unit and has that flaw.
  private static func initialsImageUrl(name: String) -> URL? {
    guard let png = initialsImagePng(name: name) else { return nil }
    let url = URL(fileURLWithPath: NSTemporaryDirectory())
      .appendingPathComponent("initials-\(UUID().uuidString).png")
    do {
      try png.write(to: url, options: .atomic)
    } catch {
      NseLog.log.notice("[CanariNSE] initialsImage: write failed: \(errorReason(error), privacy: .public)")
      return nil
    }
    return url
  }

  /// The disc of `initialsImageUrl` as PNG bytes - also the communication style's avatar when no
  /// face is held (`applyCommunicationStyle`).
  static func initialsImagePng(name: String) -> Data? {
    let letter = name.first.map { String($0).uppercased() } ?? "?"
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    format.opaque = false
    let size = kInitialsSize
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format)
    let image = renderer.image { _ in
      UIColor(red: 0x63 / 255.0, green: 0x66 / 255.0, blue: 0xf1 / 255.0, alpha: 1.0).setFill()
      UIBezierPath(ovalIn: CGRect(x: 0, y: 0, width: size, height: size)).fill()
      let attrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: size * kInitialsLetterRatio, weight: .semibold),
        .foregroundColor: UIColor.white,
      ]
      let textSize = letter.size(withAttributes: attrs)
      letter.draw(
        at: CGPoint(x: (size - textSize.width) / 2.0, y: (size - textSize.height) / 2.0),
        withAttributes: attrs)
    }
    guard let png = image.pngData() else {
      NseLog.log.notice("[CanariNSE] initialsImage: PNG encoding failed - notification goes out without an icon")
      return nil
    }
    return png
  }

  /// Blocking HTTP request with a short timeout (the extension has a hard ~30s budget).
  /// Returns (body, status) or nil on transport error.
  ///
  /// `secret` is optional because one route needs none: `/api/media/public/:id` is what a
  /// signed-out browser fetches. A nil sends NO `Authorization` header rather than an empty one -
  /// a header the proxy would then have to reason about.
  private func syncRequest(
    method: String, urlStr: String, secret: String?, body: Data?,
    cachePolicy: URLRequest.CachePolicy = .useProtocolCachePolicy
  ) -> (Data, Int)? {
    guard let url = URL(string: urlStr) else { return nil }
    var req = URLRequest(url: url, cachePolicy: cachePolicy)
    req.httpMethod = method
    if let secret = secret {
      req.setValue("PushSecret \(secret)", forHTTPHeaderField: "Authorization")
    }
    if let body = body {
      req.httpBody = body
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    req.timeoutInterval = 5.0

    let sem = DispatchSemaphore(value: 0)
    var result: (Data, Int)?
    let task = URLSession.shared.dataTask(with: req) { data, response, _ in
      if let data = data, let http = response as? HTTPURLResponse {
        result = (data, http.statusCode)
      }
      sem.signal()
    }
    task.resume()
    _ = sem.wait(timeout: .now() + 6.0)
    return result
  }

  // MARK: - Helpers -----------------------------------------------------------

  /// Parses a `{"ok":true,"text":...,"mediaKind":...}` decrypt result into a DecryptResult (text
  /// clamped, plus the media reference/CEK for a thumbnail). nil on failure or empty text.
  private static func parseDecrypted(_ json: String?) -> DecryptResult? {
    guard let json = json, let data = json.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      (dict["ok"] as? Bool) == true
    else { return nil }
    let type = (dict["type"] as? String) ?? "text"
    // Call signaling (WP-XP-5) legitimately decrypts to an empty text ("call_control");
    // any other kind without a preview is unrenderable -> nil (generic fallback).
    let isCall = type == "call_invite" || type == "call_control"
    guard var text = dict["text"] as? String, !text.isEmpty || isCall else { return nil }
    let mentioned = Self.mentionedUserIds(in: text)
    if text.count > maxPreviewLength {
      text = String(text.prefix(maxPreviewLength))
    }
    let nonEmpty: (String) -> String? = { (dict[$0] as? String).flatMap { $0.isEmpty ? nil : $0 } }
    let sentAt: Int64
    if let raw = dict["sentAt"] as? NSNumber {
      sentAt = raw.int64Value
    } else if let raw = dict["sentAt"] as? String, let v = Int64(raw) {
      sentAt = v
    } else {
      sentAt = Int64(Date().timeIntervalSince1970 * 1000)
    }
    return DecryptResult(
      text: text, messageId: nonEmpty("messageId") ?? "",
      sentAt: sentAt, replyTo: nonEmpty("replyTo"), mediaKind: nonEmpty("mediaKind"), mediaId: nonEmpty("mediaId"),
      mediaKey: nonEmpty("mediaKey"), mediaIv: nonEmpty("mediaIv"), mimeType: nonEmpty("mimeType"),
      type: type, callId: nonEmpty("callId"), callEnded: (dict["callEnded"] as? Bool) ?? false,
      hasVideo: (dict["hasVideo"] as? Bool) ?? false, mentionedUserIds: mentioned,
      treeMembersJson: (dict["treeMembers"] as? [String]).flatMap {
        (try? JSONSerialization.data(withJSONObject: $0)).flatMap { String(data: $0, encoding: .utf8) }
      },
      treeMembersError: nonEmpty("treeMembersError"),
      nameStatementJson: (dict["nameStatement"] as? [String: Any]).flatMap {
        (try? JSONSerialization.data(withJSONObject: $0)).flatMap { String(data: $0, encoding: .utf8) }
      },
      reactionEmoji: nonEmpty("reactionEmoji") ?? "",
      reactionMessageId: nonEmpty("reactionMessageId") ?? "",
      reactionTargetAuthor: nonEmpty("reactionTargetAuthor") ?? "")
  }

  /// A push's server `createdAt` as ms, 0 when absent or unreadable: a number of ms (the salon
  /// payload) or ISO 8601 (the FCM data). An unreadable one is said: the name statement it dates is
  /// then refused by Rust (`no-server-time`). Android twin: `serverInstantOf`.
  static func serverInstantMs(_ raw: Any?) -> Int64 {
    guard let text = string(raw), !text.isEmpty else { return 0 }
    if let ms = Int64(text) { return max(ms, 0) }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text) {
      return max(Int64(date.timeIntervalSince1970 * 1000), 0)
    }
    NseLog.log.notice("[CanariNSE] serverInstantMs: unreadable createdAt (\(text.count, privacy: .public) chars)")
    return 0
  }

  /// What `mentionedUserIds(in:)` holds for a call to every member - never a user id (64 hex).
  static let everyoneMention = "everyone"

  /// `@[everyone]`, the token a `@tous` PICKED from the list writes. Like a member's mention, the
  /// word typed by hand is text and calls nobody (owner, 2026-11-26). The client's
  /// `MENTION_EVERYONE_TOKEN` and Android's `NotificationLevelGate.EVERYONE_TOKEN`, pinned for all
  /// three by `libs/contracts/mention-decision.cases.json`.
  static let everyoneToken = "@[everyone]"

  /// The user ids a plaintext mentions: the `@[<64 hex>]` token every client writes, lower-cased,
  /// plus `everyoneMention` when it calls every member.
  static func mentionedUserIds(in text: String) -> Set<String> {
    guard let re = try? NSRegularExpression(pattern: "@\\[([0-9a-fA-F]{64})\\]") else { return [] }
    let range = NSRange(text.startIndex..., in: text)
    var ids = Set<String>()
    for match in re.matches(in: text, range: range) {
      if let r = Range(match.range(at: 1), in: text) { ids.insert(text[r].lowercased()) }
    }
    if text.range(of: everyoneToken, options: .caseInsensitive) != nil {
      ids.insert(everyoneMention)
    }
    return ids
  }

  /// Convenience for the channel path, which needs only the preview text.
  private static func parseDecryptedText(_ json: String?) -> String? {
    parseDecrypted(json)?.text
  }

  /// The salon open's `authorProven` (`background.rs` `open_graine_push`): true only under a v2
  /// session. Absent - an older native library - reads as not proven, which names nobody.
  private static func parseAuthorProven(_ json: String?) -> Bool {
    guard let json = json, let data = json.data(using: .utf8),
      let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return false }
    return isJSONTrue(dict["authorProven"])
  }

  /// Whether a JSONSerialization value is the JSON literal `true`. `as? Bool` is not that test: a
  /// JSON `1` bridges to `true` through NSNumber, so only a CFBoolean counts - as on Android
  /// (`ChannelBannerAuthor.authorProvenOf`) and in `canari_push.mm`.
  static func isJSONTrue(_ value: Any?) -> Bool {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
      return false
    }
    return number.boolValue
  }

  /// Maps a media MIME type to a file extension so iOS infers the attachment type.
  private static func mimeExtension(_ mime: String?) -> String {
    switch mime {
    case "image/png": return "png"
    case "image/gif": return "gif"
    case "image/webp": return "webp"
    default: return "jpg"
    }
  }

  /// Whether a message notification is titled with a GROUP rather than with its sender. False is a
  /// direct message, titled with the sender. `declared` is the payload's `isGroup` and wins: a third
  /// of groups carry no name (`push-payload.ts`); nil (not said) falls back to the name rule.
  /// Android twin: `ConversationShape.isGroup`.
  static func titledByGroup(groupName: String, senderName: String, declared: Bool?) -> Bool {
    declared ?? (!groupName.isEmpty && groupName != senderName)
  }

  /// The line standing in for a message this extension could not open. A direct message is titled
  /// with its sender, so it reads "Nouveau message" without repeating the name; a group's title is
  /// the group, so its line says who wrote (owner, 2026-11-11). Android twin: `FallbackLine`.
  private static func fallbackText(
    senderName: String, groupName: String, declared: Bool?, locale: String?
  ) -> String {
    if senderName.isEmpty { return localized("notif.message.encrypted", locale: locale) }
    if titledByGroup(groupName: groupName, senderName: senderName, declared: declared) {
      return localizedFormat("notif.message.from", senderName, locale: locale)
    }
    return localized("notif.message.new", locale: locale)
  }

  private static func string(_ value: Any?) -> String? { value as? String }

  private static func nonEmpty(_ value: String?) -> String? {
    guard let value = value, !value.isEmpty else { return nil }
    return value
  }

  private static func encode(_ s: String) -> String {
    s.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? s
  }

  /// Mirrors CanariAvatarCachePath: keep [A-Za-z0-9_-], replace the rest with '_', cap 40.
  private static func sanitizeFilename(_ userId: String) -> String {
    let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    var out = ""
    for ch in userId {
      if out.count >= 40 { break }
      out.append(allowed.contains(ch) ? ch : "_")
    }
    return out
  }
}
