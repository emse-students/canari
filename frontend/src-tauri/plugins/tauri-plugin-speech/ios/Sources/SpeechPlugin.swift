import Foundation
import Speech
import SwiftRs
import Tauri
import os

/// The plugin's native log (a `Logger`'s literal text is public in the unified log; an `NSLog` is
/// `<private>`, see `nativeLogContent.test.ts`).
enum SpeechLog {
  static let log = Logger(subsystem: "fr.emse.canari", category: "speech")
}

/// Transcribes a voice note with the system's OWN recogniser, ON THE DEVICE ONLY: `SFSpeechRecognizer`
/// with `requiresOnDeviceRecognition = true`, and only after `supportsOnDeviceRecognition` is true -
/// otherwise the request would go to Apple's servers, which is refused as `language-pack-missing`
/// (charter principle 1, `docs/wiki/frontend/voice-transcription-native.md`).
///
/// WRITTEN FROM THE PLATFORM DOCUMENTATION, NOT YET COMPILED OR RUN ON A PHONE: the CI iOS build
/// compiles it, and a reading on the iPhone decides the rest.
class SpeechPlugin: Plugin {
  class TranscribeArgs: Decodable {
    let path: String
    let language: String
  }

  /// One in-flight transcription: its task (cancelled when nothing retains it) and whether it has
  /// answered. A class, so the callback and the table share ONE `settled` flag under any Swift mode.
  private final class Run {
    var task: SFSpeechRecognitionTask?
    var settled = false
  }

  /// The runs in flight, keyed per invoke: a second note must never cancel the first. Main queue only.
  private var runs: [UUID: Run] = [:]

  private func refuse(_ invoke: Invoke, _ refusal: String) {
    invoke.resolve(["refusal": refusal])
  }

  /// A recogniser exists on iOS 16+; whether a LANGUAGE works offline is answered at transcription time.
  @objc public func availability(_ invoke: Invoke) {
    let ok = SFSpeechRecognizer() != nil
    SpeechLog.log.debug("availability: \(ok, privacy: .public)")
    invoke.resolve(["available": ok])
  }

  @objc public func transcribe(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(TranscribeArgs.self)
    SpeechLog.log.debug("transcribe: asked")
    // The Rust command wrote the file under the caches directory; anything else is refused.
    let url = URL(fileURLWithPath: args.path).standardizedFileURL
    let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
      .standardizedFileURL.path ?? ""
    guard !caches.isEmpty, url.path.hasPrefix(caches + "/"),
      FileManager.default.fileExists(atPath: url.path)
    else {
      SpeechLog.log.error("transcribe: the audio file is not under the caches directory or is missing")
      refuse(invoke, "failed")
      return
    }
    SFSpeechRecognizer.requestAuthorization { status in
      DispatchQueue.main.async {
        guard status == .authorized else {
          SpeechLog.log.warning("transcribe: speech recognition not authorised")
          self.refuse(invoke, "permission-denied")
          return
        }
        self.recognise(invoke, url: url, language: args.language)
      }
    }
  }

  /// Main queue only.
  private func recognise(_ invoke: Invoke, url: URL, language: String) {
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: language)),
      recognizer.isAvailable
    else {
      SpeechLog.log.warning("recognise: no recogniser for this language")
      refuse(invoke, "language-pack-missing")
      return
    }
    // The whole point: without the on-device model the request would be sent to Apple.
    guard recognizer.supportsOnDeviceRecognition else {
      SpeechLog.log.warning("recognise: this language is not available offline, refused")
      refuse(invoke, "language-pack-missing")
      return
    }
    let request = SFSpeechURLRecognitionRequest(url: url)
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = false
    let id = UUID()
    let run = Run()
    runs[id] = run
    run.task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      DispatchQueue.main.async {
        guard !run.settled else { return }
        if let result = result, result.isFinal {
          run.settled = true
          let text = result.bestTranscription.formattedString
            .trimmingCharacters(in: .whitespacesAndNewlines)
          SpeechLog.log.debug("recognise: done, \(text.count, privacy: .public) chars")
          if text.isEmpty {
            self?.refuse(invoke, "no-speech")
          } else {
            invoke.resolve(["text": text])
          }
          self?.runs[id] = nil
        } else if let error = error {
          run.settled = true
          let code = (error as NSError).code
          SpeechLog.log.warning("recognise: ended with an error, code \(code, privacy: .public)")
          // kAFAssistantErrorDomain 1110: no speech detected.
          self?.refuse(invoke, code == 1110 ? "no-speech" : "failed")
          self?.runs[id] = nil
        }
      }
    }
  }
}

@_cdecl("init_plugin_speech")
func initPlugin() -> Plugin {
  return SpeechPlugin()
}
