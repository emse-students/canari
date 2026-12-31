// The notification extension's reading of a refused PushSecret (2026-12-31): a 403 whose JSON `error`
// is `push_secret_rejected` is the server saying THIS device's secret is dead, and the run sends no
// further PushSecret request. Any other 403 says nothing of the secret. The Android twin is
// `QueuedSendAnswer.classify` (`CREDENTIAL_REFUSED`).
//
// NOT YET COMPILED, AND NOT WIRED TO A TARGET, for the reason `MentionDecisionContractTests` gives;
// `src/lib/mobile/iosPushSecretRefusal.test.ts` pins the same seam by source in CI.

import XCTest

final class PushSecretRefusalTests: XCTestCase {
  private func body(_ json: String) -> Data { Data(json.utf8) }

  func testTypedForbiddenIsARefusalOfTheSecret() {
    XCTAssertTrue(
      NotificationService.isPushSecretRefusal(
        status: 403, body: body(#"{"error":"push_secret_rejected","message":"x"}"#)))
  }

  func testAnotherForbiddenIsNot() {
    XCTAssertFalse(
      NotificationService.isPushSecretRefusal(
        status: 403, body: body(#"{"error":"sender_not_active","status":"pending"}"#)))
    XCTAssertFalse(NotificationService.isPushSecretRefusal(status: 403, body: body("{}")))
    XCTAssertFalse(NotificationService.isPushSecretRefusal(status: 403, body: Data()))
    XCTAssertFalse(NotificationService.isPushSecretRefusal(status: 403, body: body("not json")))
  }

  func testTheTypeIsReadOnlyOnAForbidden() {
    for status in [200, 201, 401, 404, 500] {
      XCTAssertFalse(
        NotificationService.isPushSecretRefusal(
          status: status, body: body(#"{"error":"push_secret_rejected"}"#)),
        "status \(status)")
    }
  }
}
