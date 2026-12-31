import Foundation
import Intents
import UIKit
import os

/// Canari's recent conversations as SUGGESTIONS in the iPhone share sheet (sharing lot S5, the iOS
/// twin of Android's `ShareTargets.kt`): one donated `INSendMessageIntent` per conversation, whose
/// `conversationIdentifier` the Share Extension reads back when the member picks it
/// (`ShareViewController`, `ShareRules.suggestedTarget`) and carries into the handoff manifest as
/// `target` - the same hint Android's `EXTRA_SHORTCUT_ID` gives. The page checks it against the
/// signed-in account (`suggestionIfHeld`) and the picker still opens: a suggestion is a
/// preselection, never a destination by itself.
///
/// WHAT IS DONATED. The page's own list (the picker's destinations, most recent first,
/// `MAX_SHARE_TARGETS`), one interaction each: an OUTGOING `INSendMessageIntent` with the
/// conversation id and its name as `speakableGroupName` and no recipients (Apple's own example
/// donates a group name alone), carrying an `INImage` for that parameter: the picture the page
/// named (see [Avatar]) from the App Group cache the notification extension fills, a public media
/// object fetched once (logos and group images), else the initials disc `canari_push.mm` draws. A
/// suggestion without an image is an empty grey circle in the sheet (`1.8.0-alpha.3`).
///
/// WHAT IS REMOVED, AND HOW IT IS KNOWN. Every interaction carries [groupIdentifier], a name this
/// app alone writes, and a publish or a clear deletes that GROUP - so exactly what this object
/// donated goes, whatever process donated it, and nothing else the system learned about the app.
/// A publish deletes first and donates only once the delete succeeded: a failed delete donates
/// nothing and fails the call, or the old account's suggestions would stay beside the new ones.
///
/// The platform neither lists nor counts donations, so `present` is the number of donations it
/// accepted, and a clear answers how many the last publish left (`UserDefaults`, [countKey]).
///
/// ONE serial queue: a clear issued at sign-out after a publish is applied after it.
enum ShareSuggestions {
  /// The donation group. Written by nothing else; `iosShareExtension.test.ts` pins it.
  static let groupIdentifier = "fr.emse.canari.share-suggestions"

  /// The notification extension's donation group (`NotificationService.messageNotificationsGroup`,
  /// another bundle, so spelled twice; `iosCommunicationNotifications.test.ts` holds the two).
  static let messageNotificationsGroup = "fr.emse.canari.message-notifications"

  /// The page's ids are `c:<conversation id>` (`shareTargetsNative.ts`), as on Android.
  static let idPrefix = "c:"
  static let maxIdLength = 200
  static let maxLabelLength = 100

  /// How many interactions the last publish donated - the number a clear reports.
  private static let countKey = "fr.emse.canari.shareSuggestions.donated"

  private static let queue = DispatchQueue(label: "fr.emse.canari.share-suggestions")

  /// One target as the page sends it (`ShareTarget` in `commands.rs`). `link` is Android's
  /// launcher deep link and has no use here.
  struct Target {
    let id: String
    let label: String
    let avatar: Avatar?
  }

  /// WHICH picture a target is drawn with, an id and never a location (`ShareTargetAvatar`):
  /// `kind` is `user` (a person's photo) or `media` (a public media object).
  struct Avatar {
    let kind: String
    let id: String
  }

  /// The App Group the notification extension caches pictures in (`NotificationService.appGroupId`;
  /// `iosShareExtension.test.ts` holds the spellings together) and the store folder inside it.
  static let appGroupId = "group.fr.emse.canari"
  static let storeDirName = "store"

  /// The disc of the initials image: twins of `kCanariInitialsSize` / `kCanariInitialsLetterRatio`
  /// in `canari_push.mm`, the same indigo as Android's bitmap.
  static let initialsSize: CGFloat = 192
  static let initialsLetterRatio: CGFloat = 0.4

  /// A cached picture older than this is not used (the extension's own 24 h window).
  static let cacheMaxAge: TimeInterval = 24 * 60 * 60

  /// The cache file name the notification extension uses for a picture (`avatarCacheName`,
  /// `fetchPublicMedia`): `avatar_<id>.jpg` for a person, `assologo_<id>.jpg` for a public media
  /// object, the id reduced to `[A-Za-z0-9_-]` and cut at 40. nil for an unknown kind.
  static func cacheFileName(for avatar: Avatar) -> String? {
    let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
    var safe = ""
    for ch in avatar.id {
      if safe.count >= 40 { break }
      safe.append(allowed.contains(ch) ? ch : "_")
    }
    if safe.isEmpty { return nil }
    switch avatar.kind {
    case "user": return "avatar_\(safe).jpg"
    case "media": return "assologo_\(safe).jpg"
    default: return nil
    }
  }

  /// The letter the initials disc draws: the first COMPOSED character of the name, upper-cased
  /// (never half of an emoji); nil for a nameless label, which has no initial to draw.
  static func initial(of label: String) -> String? {
    let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let first = trimmed.first else { return nil }
    return String(first).uppercased()
  }

  /// What the call answers to the page; `leftover` is always 0 on iOS, since a failed delete fails
  /// the whole call instead.
  struct Published {
    let present: Int
    let leftover: Int
  }

  enum Failure: Error {
    /// The previous donations could not be deleted (the `NSError` code of the platform).
    case deleteFailed(Int)
  }

  static func isValid(_ target: Target) -> Bool {
    return target.id.hasPrefix(idPrefix)
      && (idPrefix.count + 1...maxIdLength).contains(target.id.count)
      && !target.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && target.label.count <= maxLabelLength
  }

  /// Replaces the donated suggestions with `targets` (most recent first) and calls `done` on the
  /// suggestions queue.
  static func publish(_ targets: [Target], done: @escaping (Result<Published, Failure>) -> Void) {
    queue.async {
      var seen = Set<String>()
      let valid = targets.filter { isValid($0) && seen.insert($0.id).inserted }
      if valid.count < targets.count {
        GalleryLog.log.error(
          "[ShareSuggestions] publish: \(targets.count - valid.count, privacy: .public) malformed target(s) dropped")
      }
      if let code = deleteGroup() {
        GalleryLog.log.error(
          "[ShareSuggestions] publish: the previous suggestions were not deleted (code \(code, privacy: .public)) - nothing donated")
        done(.failure(.deleteFailed(code)))
        return
      }
      UserDefaults.standard.set(0, forKey: countKey)
      // The MOST RECENT LAST: the system weighs recent donations, so the list is donated oldest
      // first. Each in its own completion: one refused must not take the others with it.
      var present = 0
      for (rank, target) in valid.enumerated().reversed() {
        if let code = donate(target) {
          GalleryLog.log.error(
            "[ShareSuggestions] publish: target #\(rank, privacy: .public) was not donated (code \(code, privacy: .public))")
        } else {
          present += 1
        }
      }
      UserDefaults.standard.set(present, forKey: countKey)
      GalleryLog.log.notice(
        "[ShareSuggestions] publish: \(present, privacy: .public) of \(valid.count, privacy: .public) donated")
      done(.success(Published(present: present, leftover: 0)))
    }
  }

  /// Deletes every suggestion this app donated; answers how many the last publish left.
  static func clear(done: @escaping (Result<Int, Failure>) -> Void) {
    queue.async {
      let held = UserDefaults.standard.integer(forKey: countKey)
      if let code = deleteGroup() {
        GalleryLog.log.error(
          "[ShareSuggestions] clear: the suggestions were not deleted (code \(code, privacy: .public))")
        done(.failure(.deleteFailed(code)))
        return
      }
      UserDefaults.standard.set(0, forKey: countKey)
      GalleryLog.log.notice("[ShareSuggestions] clear: \(held, privacy: .public) suggestion(s) deleted")
      done(.success(held))
    }
  }

  /// Erases everything the system holds of this app's donations for the account that leaves, at
  /// sign-out behind `clear_conversation_shortcuts` (the iOS twin of Android's `chat_<group>`
  /// shortcuts): the notification extension's donations (a sender's name and face, the
  /// conversation's id and name) AND whatever the share sheet's people row reads.
  ///
  /// TWO DELETES, in this order, each awaited: the extension's group, then `deleteAll`. The group
  /// delete alone was not enough on the iPhone 12 (`1.8.0-alpha.6`): the share sheet still offered
  /// the previous account's sender 3 min after a sign-out. The app is signed out, so `deleteAll`
  /// takes only what the account that left could have produced; it is NOT used by [clear]
  /// (suggestions turned off), which must leave the rest of what the system learned. Answers 0: the
  /// platform counts nothing. On [queue], after any publish or clear in flight.
  static func clearMessageNotifications(done: @escaping (Result<Int, Failure>) -> Void) {
    queue.async {
      if let code = deleteGroup(messageNotificationsGroup) {
        GalleryLog.log.error(
          "[ShareSuggestions] clearMessageNotifications: the donations were not deleted (code \(code, privacy: .public))")
        done(.failure(.deleteFailed(code)))
        return
      }
      if let code = deleteEverything() {
        GalleryLog.log.error(
          "[ShareSuggestions] clearMessageNotifications: deleteAll failed (code \(code, privacy: .public))")
        done(.failure(.deleteFailed(code)))
        return
      }
      UserDefaults.standard.set(0, forKey: countKey)
      GalleryLog.log.notice(
        "[ShareSuggestions] clearMessageNotifications: the donation group and every other donation are deleted")
      done(.success(0))
    }
  }

  /// `INInteraction.deleteAll`, waiting for the platform's answer. Returns the error code, or nil.
  private static func deleteEverything() -> Int? {
    let finished = DispatchSemaphore(value: 0)
    var failure: Int?
    INInteraction.deleteAll { error in
      if let error = error {
        failure = (error as NSError).code
      }
      finished.signal()
    }
    finished.wait()
    return failure
  }

  /// Deletes the donation group, waiting for the platform's answer (this runs on [queue], never
  /// the main thread). Returns the error code, or nil on success. The suggestions' own group unless
  /// told otherwise - never everything the system learned of the app.
  private static func deleteGroup(_ group: String = groupIdentifier) -> Int? {
    let finished = DispatchSemaphore(value: 0)
    var failure: Int?
    INInteraction.delete(with: group) { error in
      if let error = error {
        failure = (error as NSError).code
      }
      finished.signal()
    }
    finished.wait()
    return failure
  }

  /// Donates one conversation, waiting for the platform's answer. Returns the error code, or nil.
  private static func donate(_ target: Target) -> Int? {
    let intent = INSendMessageIntent(
      recipients: nil,
      outgoingMessageType: .outgoingMessageText,
      content: nil,
      speakableGroupName: INSpeakableString(spokenPhrase: target.label),
      conversationIdentifier: target.id,
      serviceName: nil,
      sender: nil,
      attachments: nil)
    if let image = image(for: target) {
      intent.setImage(image, forParameterNamed: \.speakableGroupName)
    }
    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = .outgoing
    interaction.identifier = target.id
    interaction.groupIdentifier = groupIdentifier
    let finished = DispatchSemaphore(value: 0)
    var failure: Int?
    interaction.donate { error in
      if let error = error {
        failure = (error as NSError).code
      }
      finished.signal()
    }
    finished.wait()
    return failure
  }

  /// The store folder of the App Group, where the extension's picture cache lives.
  private static func groupStore() -> URL? {
    return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
      .appendingPathComponent(storeDirName, isDirectory: true)
  }

  /// The picture of one target, in order: the cached file the extension (or this app) already
  /// holds, a public media object fetched once into that cache, the initials disc. nil only for a
  /// nameless label whose disc has no letter (said), never a reason to skip the donation.
  private static func image(for target: Target) -> INImage? {
    if let avatar = target.avatar, let name = cacheFileName(for: avatar) {
      if let data = cachedPicture(named: name) {
        GalleryLog.log.debug("[ShareSuggestions] image: cache hit (\(avatar.kind, privacy: .public))")
        return INImage(imageData: data)
      }
      if avatar.kind == "media", let data = fetchPublicMedia(avatar.id, cacheName: name) {
        return INImage(imageData: data)
      }
      GalleryLog.log.notice(
        "[ShareSuggestions] image: no \(avatar.kind, privacy: .public) picture held - initials")
    }
    guard let letter = initial(of: target.label) else {
      GalleryLog.log.notice("[ShareSuggestions] image: nameless target, no initials - donated bare")
      return nil
    }
    return initialsImage(letter)
  }

  /// A cached picture's bytes when the file is fresh and readable, else nil.
  private static func cachedPicture(named name: String) -> Data? {
    guard let store = groupStore() else {
      GalleryLog.log.error("[ShareSuggestions] image: the App Group container is unavailable")
      return nil
    }
    let url = store.appendingPathComponent(name)
    guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
      let modified = attrs[.modificationDate] as? Date,
      Date().timeIntervalSince(modified) < cacheMaxAge
    else { return nil }
    return try? Data(contentsOf: url)
  }

  /// Fetches a PUBLIC media object (a group's image, a community's logo) through the one public
  /// route the extension already uses, unauthenticated, into the shared cache. The base address is
  /// the signed-in context's (`push_context.json`); nil, said, when it is absent or the fetch fails.
  private static func fetchPublicMedia(_ mediaId: String, cacheName: String) -> Data? {
    guard let store = groupStore(),
      let raw = try? Data(contentsOf: store.appendingPathComponent("push_context.json")),
      let json = try? JSONSerialization.jsonObject(with: raw) as? [String: Any],
      let base = json["baseUrl"] as? String, !base.isEmpty
    else {
      GalleryLog.log.notice("[ShareSuggestions] image: no signed-in context - public media not fetched")
      return nil
    }
    let safe = String(cacheName.dropFirst("assologo_".count).dropLast(".jpg".count))
    guard let url = URL(string: "\(base)/api/media/public/\(safe).webp") else { return nil }
    var request = URLRequest(url: url)
    request.timeoutInterval = 4
    let finished = DispatchSemaphore(value: 0)
    var body: Data?
    var status = 0
    URLSession.shared.dataTask(with: request) { data, response, _ in
      body = data
      status = (response as? HTTPURLResponse)?.statusCode ?? 0
      finished.signal()
    }.resume()
    finished.wait()
    guard status == 200, let data = body, !data.isEmpty else {
      GalleryLog.log.notice(
        "[ShareSuggestions] image: public media answered \(status, privacy: .public) - initials")
      return nil
    }
    if (try? data.write(to: store.appendingPathComponent(cacheName), options: .atomic)) == nil {
      GalleryLog.log.error("[ShareSuggestions] image: the fetched picture was not cached")
    }
    return data
  }

  /// The indigo disc with the white letter, as PNG data - the twin of `CanariInitialsImagePath`.
  private static func initialsImage(_ letter: String) -> INImage? {
    let size = initialsSize
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format)
    let image = renderer.image { _ in
      UIColor(red: 0x63 / 255.0, green: 0x66 / 255.0, blue: 0xf1 / 255.0, alpha: 1).setFill()
      UIBezierPath(ovalIn: CGRect(x: 0, y: 0, width: size, height: size)).fill()
      let attrs: [NSAttributedString.Key: Any] = [
        .font: UIFont.systemFont(ofSize: size * initialsLetterRatio, weight: .semibold),
        .foregroundColor: UIColor.white,
      ]
      let text = letter as NSString
      let box = text.size(withAttributes: attrs)
      text.draw(
        at: CGPoint(x: (size - box.width) / 2, y: (size - box.height) / 2), withAttributes: attrs)
    }
    guard let png = image.pngData() else {
      GalleryLog.log.error("[ShareSuggestions] image: PNG encoding failed - donated bare")
      return nil
    }
    return INImage(imageData: png)
  }
}
