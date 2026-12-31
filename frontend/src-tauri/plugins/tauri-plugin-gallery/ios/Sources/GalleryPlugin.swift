import Photos
import SwiftRs
import Tauri
import UIKit
import WebKit
import os

/// The plugin's native log. A Swift `NSLog` reaches the unified log WHOLE as `<private>` on a store
/// build, literal text included; a `Logger`'s literal text is public, and each interpolation names
/// its privacy (`nativeLogContent.test.ts` refuses a Swift `NSLog` anywhere the app compiles).
enum GalleryLog {
  static let log = Logger(subsystem: "fr.emse.canari", category: "gallery")
}

/// The phone's gallery for CanaReels (C6): a saved reel is added to the Photos library.
///
/// ADD-ONLY ACCESS, never the library: `PHPhotoLibrary.requestAuthorization(for: .addOnly)` asks the
/// member once whether Canari may ADD photos and videos (`NSPhotoLibraryAddUsageDescription`), and it
/// can read nothing back. A refusal is an OUTCOME the screen draws (`status: denied`, with the way
/// to Settings), not a failure. The file must be a container Photos accepts - the reel is the
/// fragmented H.264/AAC MP4 `prepareVideoForUpload` produced, which it does. A feed video may be a
/// MOV, which Photos takes too (the staged file carries its extension); a WebM is never sent here:
/// the rail hides its save (`canSaveVideo`).
class GalleryPlugin: Plugin {
  class SaveVideoArgs: Decodable {
    let path: String
    let name: String
  }

  @objc public func saveVideo(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(SaveVideoArgs.self)
    let url = URL(fileURLWithPath: args.path)
    GalleryLog.log.notice("[GalleryPlugin] saveVideo \(args.name, privacy: .private)")

    PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
      guard status == .authorized || status == .limited else {
        GalleryLog.log.notice(
          "[GalleryPlugin] saveVideo: add-only access refused (\(status.rawValue, privacy: .public))")
        invoke.resolve(["status": "denied"])
        return
      }
      PHPhotoLibrary.shared().performChanges({
        PHAssetCreationRequest.creationRequestForAssetFromVideo(atFileURL: url)
      }) { ok, error in
        if ok {
          GalleryLog.log.notice("[GalleryPlugin] saveVideo: saved")
          invoke.resolve(["status": "saved"])
        } else {
          // The error's domain and code only: its description may quote the file it failed on.
          let failure = error.map { $0 as NSError }
          let domain = failure?.domain ?? "none"
          let code = failure?.code ?? 0
          GalleryLog.log.error(
            "[GalleryPlugin] saveVideo failed: \(domain, privacy: .public) \(code, privacy: .public)")
          invoke.reject("saveVideo failed: \(error?.localizedDescription ?? "unknown")")
        }
      }
    }
  }

  class ShareTextArgs: Decodable {
    let text: String
  }

  class ShareFileArgs: Decodable {
    let path: String
    let mime: String
  }

  /// The system share sheet on a text: a message, a link.
  @objc public func shareText(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ShareTextArgs.self)
    GalleryLog.log.notice("[GalleryPlugin] shareText: \(args.text.count, privacy: .public) chars")
    presentShareSheet(invoke, items: [args.text])
  }

  /// The system share sheet on a file in the cache's `share_out/`. A file URL is shared, so the
  /// receiving app (or Photos, for "Enregistrer l'image") reads the file itself; the type is taken
  /// from its extension.
  @objc public func shareFile(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ShareFileArgs.self)
    GalleryLog.log.notice("[GalleryPlugin] shareFile: \(args.mime, privacy: .public)")
    let file = URL(fileURLWithPath: args.path)
    presentShareSheet(invoke, items: [file]) { completed in
      // A sheet closed with nothing picked leaves no reader: the decrypted copy (its
      // `share_out/<token>/` directory) goes now, not at the next share, sign-out or launch
      // (charter principle 1). A completed share keeps it - the receiving app may still read it.
      guard !completed else { return }
      let dir = file.deletingLastPathComponent()
      guard dir.deletingLastPathComponent().lastPathComponent == "share_out" else {
        GalleryLog.log.error("[GalleryPlugin] shareFile: cancelled, but the file is not under share_out/<token>/ - nothing deleted")
        return
      }
      do {
        try FileManager.default.removeItem(at: dir)
        GalleryLog.log.notice("[GalleryPlugin] shareFile: cancelled, the shared-out copy is deleted")
      } catch {
        // The error's text can carry the path, and so the member's attachment name: not logged.
        GalleryLog.log.error(
          "[GalleryPlugin] shareFile: cancelled, the shared-out copy was NOT deleted (next share, sign-out or launch will)")
      }
    }
  }

  /// Presents `UIActivityViewController` over the app; resolved once it is shown. On an iPad it is a
  /// popover, which must be anchored or UIKit throws: it is anchored at the centre, with no arrow.
  /// `onFinish`, when given, is told whether the SHEET closed with an activity completed (false:
  /// dismissed with nothing done). Only a real dismissal is reported: since iOS 13 a cancelled share
  /// extension calls the handler with `completed == false` and a non-nil `activityType` while the
  /// sheet stays open, and the member may still pick another target that will read the file.
  private func presentShareSheet(
    _ invoke: Invoke, items: [Any], onFinish: ((Bool) -> Void)? = nil
  ) {
    DispatchQueue.main.async {
      guard let presenter = self.manager.viewController else {
        GalleryLog.log.error("[GalleryPlugin] share: no view controller to present from")
        invoke.reject("share: no view controller", code: "noPresenter")
        return
      }
      // UIKit refuses to present over a controller that is already presenting, and then never calls
      // the completion: the promise would hang. Refused at once instead, with a code saying why.
      if presenter.presentedViewController != nil {
        GalleryLog.log.notice("[GalleryPlugin] share: another sheet is already presented")
        invoke.reject("share: another sheet is already presented", code: "busy")
        return
      }
      let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
      if let onFinish = onFinish {
        sheet.completionWithItemsHandler = { activityType, completed, _, _ in
          if completed {
            onFinish(true)
          } else if activityType == nil {
            onFinish(false)
          } else {
            GalleryLog.log.notice("[GalleryPlugin] share: an activity was cancelled, the sheet stays open")
          }
        }
      }
      if let popover = sheet.popoverPresentationController {
        popover.sourceView = presenter.view
        popover.sourceRect = CGRect(
          x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
        popover.permittedArrowDirections = []
      }
      presenter.present(sheet, animated: true) { invoke.resolve() }
    }
  }

  class ShareTargetAvatarArg: Decodable {
    let kind: String
    let id: String
  }

  class ShareTargetArg: Decodable {
    let id: String
    let label: String
    let link: String
    let avatar: ShareTargetAvatarArg?
  }

  class PublishShareTargetsArgs: Decodable {
    let targets: [ShareTargetArg]
  }

  /// Replaces the conversations the share sheet suggests (`ShareSuggestions.publish`, sharing lot
  /// S5). The labels are conversation names: only their count is logged.
  @objc public func publishShareTargets(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PublishShareTargetsArgs.self)
    GalleryLog.log.notice(
      "[GalleryPlugin] publishShareTargets: \(args.targets.count, privacy: .public) target(s)")
    let targets = args.targets.map { ShareSuggestions.Target(
        id: $0.id, label: $0.label,
        avatar: $0.avatar.map { ShareSuggestions.Avatar(kind: $0.kind, id: $0.id) }) }
    ShareSuggestions.publish(targets) { outcome in
      switch outcome {
      case .success(let published):
        invoke.resolve(["present": published.present, "leftover": published.leftover])
      case .failure(.deleteFailed(let code)):
        invoke.reject("publishShareTargets: the previous suggestions were not deleted", code: "deleteFailed\(code)")
      }
    }
  }

  /// Removes every conversation this app suggested to the share sheet (`ShareSuggestions.clear`).
  @objc public func clearShareTargets(_ invoke: Invoke) {
    GalleryLog.log.notice("[GalleryPlugin] clearShareTargets")
    ShareSuggestions.clear { outcome in
      switch outcome {
      case .success(let removed):
        invoke.resolve(["removed": removed])
      case .failure(.deleteFailed(let code)):
        invoke.reject("clearShareTargets: the suggestions were not deleted", code: "deleteFailed\(code)")
      }
    }
  }

  /// Removes what the message notifications donated for their communication style
  /// (`ShareSuggestions.clearMessageNotifications`), at sign-out - Android's conversation shortcuts'
  /// command, the same erase on both phones.
  @objc public func clearConversationShortcuts(_ invoke: Invoke) {
    GalleryLog.log.notice("[GalleryPlugin] clearConversationShortcuts")
    ShareSuggestions.clearMessageNotifications { outcome in
      switch outcome {
      case .success(let removed):
        invoke.resolve(["removed": removed])
      case .failure(.deleteFailed(let code)):
        invoke.reject(
          "clearConversationShortcuts: the donations were not deleted", code: "deleteFailed\(code)")
      }
    }
  }

  class PublishGroupPicturesArgs: Decodable {
    let pictures: [String: String]
  }

  /// UNREACHABLE FROM THE APP, kept only so the command the Rust side registers for both platforms
  /// has an iOS answer. Android keeps each group's picture id for its notification header circle;
  /// iOS draws no group image there (the extension's intent carries the sender's face and a nil group
  /// image), so `groupPicturesNative.ts` never states anything on iOS (Android gate) and this
  /// handler is not called. Removing it would leave the registered command unanswered on iOS.
  @objc public func publishGroupPictures(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PublishGroupPicturesArgs.self)
    let held = args.pictures.count
    GalleryLog.log.notice("[GalleryPlugin] publishGroupPictures: \(held) (not kept on iOS)")
    invoke.resolve(["held": held])
  }

  class CacheGroupPictureArgs: Decodable {
    let mediaId: String
    let data: String
  }

  /// UNREACHABLE FROM THE APP, kept only so the command the Rust side registers for both platforms
  /// has an iOS answer: Android keeps the decrypted picture of an encrypted group for its
  /// notification header circle, iOS draws none (`groupPicturesNative.ts` has an Android gate).
  @objc public func cacheGroupPicture(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(CacheGroupPictureArgs.self)
    GalleryLog.log.notice("[GalleryPlugin] cacheGroupPicture: \(args.data.count) chars (not kept on iOS)")
    invoke.resolve(["held": 0])
  }

  /// This app's page in Settings, where a refused camera, microphone or photo access is given back.
  @objc public func openAppSettings(_ invoke: Invoke) {
    GalleryLog.log.notice("[GalleryPlugin] openAppSettings")
    DispatchQueue.main.async {
      guard let url = URL(string: UIApplication.openSettingsURLString) else {
        invoke.reject("openAppSettings: no settings URL")
        return
      }
      UIApplication.shared.open(url, options: [:]) { opened in
        if opened {
          invoke.resolve()
        } else {
          invoke.reject("openAppSettings: the settings page did not open")
        }
      }
    }
  }
}

@_cdecl("init_plugin_gallery")
func initPlugin() -> Plugin {
  return GalleryPlugin()
}
