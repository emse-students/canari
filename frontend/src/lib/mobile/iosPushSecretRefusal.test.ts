import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * THE iOS CALLERS OF A PUSHSECRET ROUTE STOP ON THE TYPED 403 (`push_secret_rejected`), AND THE
 * NATIVE TOKEN REFRESH SENDS ONLY WHAT THE SERVER HAS NOT CONFIRMED (2026-12-31).
 *
 * Apple code does not compile here, so each seam is pinned by source (as `iosQueuedSendRefusal.test.ts`
 * does): the typed string is compared with the server's own constant, the call sites by the branch
 * that acts on the verdict, and the confirmation file by the one format Rust and Objective-C share.
 */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (path: string) => readFileSync(resolve(REPO, path), 'utf8');
const mm = read('frontend/src-tauri/gen/apple/Sources/canari/canari_push.mm');
const swift = read('frontend/src-tauri/gen/apple/canari_NSE/NotificationService.swift');
const guard = read('apps/chat-delivery-service/src/guards/push-secret.guard.ts');
const pushRs = read('frontend/src-tauri/src/commands/push.rs');

/** The body of the C function or method `signature`, from its opening brace to the first `\n}\n`. */
function fn(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start, `${signature} introuvable`).toBeGreaterThan(-1);
  const open = source.indexOf('{', start);
  return source.slice(open, source.indexOf('\n}\n', open) + 2);
}

const SERVER_TYPE = /PUSH_SECRET_REJECTED = '([a-z_]+)'/.exec(guard)?.[1];

describe("the typed refusal is the server's own word", () => {
  it('names the same error in the server, the app and the extension', () => {
    expect(SERVER_TYPE).toBe('push_secret_rejected');
    expect(mm).toContain(`kPushSecretRejectedError = @"${SERVER_TYPE}"`);
    expect(swift).toContain(`pushSecretRejectedError = "${SERVER_TYPE}"`);
  });

  it('reads a 403 and its typed error, nothing else', () => {
    const app = fn(mm, 'static BOOL CanariIsPushSecretRefusal(');
    expect(app).toContain('status != 403');
    expect(app).toContain('[((NSDictionary *)json)[@"error"] isEqual:kPushSecretRejectedError]');
    const ext = fn(swift, 'static func isPushSecretRefusal(');
    expect(ext).toContain('guard status == 403');
    expect(ext).toContain('(json["error"] as? String) == pushSecretRejectedError');
  });
});

describe('every PushSecret caller of the app acts on the typed refusal', () => {
  it('erases the stored secret, as a sign-out does, and says so at ERROR', () => {
    const refused = fn(mm, 'static void CanariPushSecretRefused(');
    expect(refused).toContain('CanariPushSecretErase();');
    expect(refused).toContain('ERROR');
  });

  it.each([
    ['fetch-proto (and no second attempt)', 'NSString *_Nullable CanariFetchProtoFromBackend('],
    ['the commit catch-up', 'static NSString *_Nullable CanariFetchCommitsFromBackend('],
    ['every CanariHttpRequest with a secret', 'static NSData *_Nullable CanariHttpRequest('],
  ])('%s reads the refusal', (_name, signature) => {
    const body = fn(mm, signature);
    expect(body).toContain('CanariIsPushSecretRefusal(');
    expect(body).toContain('CanariPushSecretRefused(');
  });

  it('the proto fetch returns at the refusal instead of asking a second time', () => {
    const body = fn(mm, 'NSString *_Nullable CanariFetchProtoFromBackend(');
    const refusal = body.indexOf('if (refused) {');
    expect(refusal).toBeGreaterThan(-1);
    expect(body.slice(refusal, refusal + 260)).toContain('return nil;');
  });

  it('the wake fetch and the token refresh read it too', () => {
    expect(mm).toMatch(
      /CanariIsPushSecretRefusal\(status, body\)\) \{\s*CanariPushSecretRefused\(@"PUSH_WAKE fetch"\)/
    );
    const refresh = fn(mm, 'static void CanariRefreshTokenOnBackend(');
    expect(refresh).toContain('CanariPushSecretRefused(');
  });
});

describe('the extension sends no further PushSecret request after a refusal', () => {
  const request = fn(swift, 'private func syncRequest(');

  it('short-circuits a request carrying a secret once the flag is set', () => {
    const gate = request.indexOf('if secret != nil {');
    expect(gate).toBeGreaterThan(-1);
    expect(request.slice(gate, request.indexOf('var req = URLRequest'))).toContain('return nil');
    expect(request.slice(gate, request.indexOf('var req = URLRequest'))).toContain(
      'pushSecretRefused'
    );
  });

  it('sets the flag only from the typed refusal of a request that carried a secret, and says it', () => {
    expect(request).toContain('Self.isPushSecretRefusal(status: status, body: body)');
    expect(request).toMatch(/pushSecretRefused = true/);
    expect(request).toContain('NseLog.log.error');
  });

  it('starts every run clean', () => {
    const start = fn(swift, 'override func didReceive(');
    expect(start).toContain('pushSecretRefused = false');
  });
});

describe('the native refresh sends only what the server has not confirmed', () => {
  const refresh = fn(mm, 'static void CanariRefreshTokenOnBackend(');

  it('skips an unchanged token before building the request', () => {
    const skip = refresh.indexOf('CanariTokenAlreadyConfirmed(');
    expect(skip).toBeGreaterThan(-1);
    expect(skip).toBeLessThan(refresh.indexOf('NSMutableURLRequest'));
    expect(refresh).toContain('not sent');
  });

  it('records the confirmation ONLY on a 2xx answer', () => {
    const confirm = refresh.indexOf('CanariConfirmToken(');
    expect(confirm).toBeGreaterThan(-1);
    expect(refresh.slice(confirm - 120, confirm)).toContain('status >= 200 && status < 300');
    expect(refresh.match(/CanariConfirmToken\(/g)).toHaveLength(1);
  });

  it('says every other outcome (it used to have no completion handler at all)', () => {
    expect(refresh).toContain('transport failure');
    expect(refresh).toContain('not confirmed, sent again next time');
  });

  it('is the one path of both transports', () => {
    expect(mm).toContain(
      'CanariRefreshTokenOnBackend(ctx, secret, @"token", fcmToken, kFcmTokenConfirmedFileName);'
    );
    expect(mm).toContain(
      'CanariRefreshTokenOnBackend(ctx, secret, @"voipToken", hexToken, kVoipTokenConfirmedFileName);'
    );
    expect(mm).not.toContain(
      'dataTaskWithRequest:req] resume];\n  NSLog(@"[CanariCallKit] voip token registered'
    );
  });

  it('shares the confirmation file names and line with the page-side write', () => {
    expect(mm).toContain('kFcmTokenConfirmedFileName = @"fcm_token_confirmed.txt"');
    expect(mm).toContain('kVoipTokenConfirmedFileName = @"voip_token_confirmed.txt"');
    expect(pushRs).toContain('FCM_TOKEN_CONFIRMED_FILE: &str = "fcm_token_confirmed.txt"');
    expect(pushRs).toContain('VOIP_TOKEN_CONFIRMED_FILE: &str = "voip_token_confirmed.txt"');
    expect(fn(mm, 'static NSString *CanariTokenConfirmationLine(')).toContain('@"%@\\n%@\\n%@"');
    expect(fn(pushRs, 'pub(crate) fn confirmed_line(')).toContain(
      '"{user_id}\\n{device_id}\\n{token}"'
    );
  });
});

describe('the salon banner rule at the extension expiry (2026-12-31)', () => {
  it('takes the server mention trill back when the run expires before the mention was proved', () => {
    const expiry = fn(swift, 'override func serviceExtensionTimeWillExpire(');
    expect(expiry).toContain('mentionSoundUnproven');
    expect(expiry).toContain('Self.messageSoundFile');
    // Read under the delivery lock, before the content is handed back.
    expect(expiry.indexOf('mentionSoundUnproven')).toBeLessThan(expiry.indexOf('handler(content)'));
  });

  it('claims the mention before the open and releases the claim where the rule is applied', () => {
    const channel = fn(swift, 'private func handleChannelMessage(');
    const claim = channel.indexOf('mentionSoundUnproven = serverSaysMentioned');
    const release = channel.indexOf('mentionSoundUnproven = false');
    expect(claim).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(claim);
    expect(release).toBeGreaterThan(channel.indexOf('content.sound = UNNotificationSound(named:'));
  });
});
