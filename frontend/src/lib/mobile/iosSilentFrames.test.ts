import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * A SILENT (`content-available`) FRAME MUST REACH CANARI CODE ON iOS, AND MAY DO ONLY WHAT AN
 * ALLOWLIST SAYS (docs/wiki/frontend/mobile.md, the silent-frame section).
 *
 * The hook used to REPLACE an existing `application:didReceiveRemoteNotification:
 * fetchCompletionHandler:` and returned when there was none - which is every launch, because wry's
 * delegate does not implement it. So `channel_read` (a salon read on another of my devices) never
 * dismissed anything on an iPhone (iPhone 12 syslog, 2026-10-15). The method is now ADDED.
 *
 * Adding it is what makes the allowlist load-bearing: a woken process must not run the join and
 * Welcome-answer branches of `CanariHandleFcmData` - MLS writes no iPhone has ever run in the
 * background. Objective-C++ is compiled only on the macOS runner, so this reads the source.
 */
const APPLE = resolve(dirname(fileURLToPath(import.meta.url)), '../../../src-tauri/gen/apple');
const mm = readFileSync(resolve(APPLE, 'Sources/canari/canari_push.mm'), 'utf8');
const iosMm = readFileSync(resolve(APPLE, 'Sources/canari/canari_ios.mm'), 'utf8');

/** The body of the first C function whose signature starts with `signature`, braces balanced. */
function body(signature: string, source: string = mm): string {
  const start = source.indexOf(signature);
  expect(start, `${signature} introuvable`).toBeGreaterThanOrEqual(0);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(open, i + 1);
  }
  throw new Error(`${signature}: accolades non equilibrees`);
}

describe('iOS silent frames', () => {
  it('the hook ADDS the delegate method rather than requiring one to exist', () => {
    const install = body('static BOOL CanariInstallRemoteNotificationHook(');
    expect(install).toContain('class_replaceMethod(');
    expect(install).toContain('application:didReceiveRemoteNotification:fetchCompletionHandler:');
    // The old guard: no method on the delegate -> return, i.e. never installed.
    expect(install).not.toContain('class_getInstanceMethod');
  });

  it('UIKit is told about the added method: the delegate is re-assigned once it is in', () => {
    expect(body('static void CanariReassignAppDelegate(')).toMatch(
      /app\.delegate = nil;\s*app\.delegate = delegate;/
    );
    expect(body('void CanariPushSetup(')).toMatch(
      /CanariInstallRemoteNotificationHook\(\);[\s\S]*if \(added\) \{\s*CanariReassignAppDelegate\(\);/
    );
  });

  it('only a silent frame is acted on, and the completion handler is called once at the end', () => {
    const hook = body('static void CanariSwizzledDidReceiveRemoteNotification(');
    expect(hook).toContain('CanariIsSilentFrame(userInfo)');
    expect(hook).toContain('CanariHandleBackgroundFrame(data, merge)');
    expect(hook).toMatch(/dispatch_group_notify\([\s\S]*completionHandler\(result\)/);
    expect(hook.match(/completionHandler\(/g)).toHaveLength(1);
  });

  it('a woken process dismisses and writes no MLS state (the allowlist)', () => {
    const frame = body('static void CanariHandleBackgroundFrame(');
    expect(frame).toContain('@"channel_read"');
    expect(frame).toContain('CanariCancelConversationNotificationUpTo(conversationId');
    for (const forbidden of [
      'CanariHandleFcmData',
      'CanariHandleMlsMessage',
      'CanariProcessReceivedWelcomeBackground',
      'CanariProcessWelcomeRequestBackground',
      'CanariTryDecrypt',
    ]) {
      expect(frame, `${forbidden} appele depuis un reveil en arriere-plan`).not.toContain(
        forbidden
      );
    }
  });

  it('a silent wake-up is fetched and handed back to the same allowlist, writing no MLS state', () => {
    const frame = body('static void CanariHandleBackgroundFrame(');
    expect(frame).toContain('CanariHandleWakeBackgroundFrame(data, done);');
    const wake = body('static void CanariHandleWakeBackgroundFrame(NSDictionary *data, void');
    expect(wake).toContain('/api/mls/push/wake');
    expect(wake).toContain('CanariHandleBackgroundFrame(fields, done);');
    for (const forbidden of [
      'CanariHandleFcmData',
      'CanariHandleMlsMessage',
      'CanariProcessReceivedWelcomeBackground',
      'CanariProcessWelcomeRequestBackground',
      'CanariTryDecrypt',
    ]) {
      expect(wake, `${forbidden} appele depuis un reveil sans contenu`).not.toContain(forbidden);
    }
  });

  it('a mail-check push asks the page for ONE check through the path the background refresh takes', () => {
    const frame = body('static void CanariHandleBackgroundFrame(');
    expect(frame).toMatch(
      /isEqualToString:@"mail_check"\]\) \{\s*CanariHandleMailCheckFrame\(done\);/
    );
    const check = body('static void CanariHandleMailCheckFrame(');
    // The one check both wakes run, never a second copy of it.
    expect(check).toContain('CanariRunMailCheck(@"push"');
    expect(check).not.toContain('callAsyncJavaScript');
    expect(body('static void CanariRegisterMailRefreshTask(', iosMm)).toContain(
      'CanariRunMailCheck(@"refresh"'
    );
    for (const forbidden of [
      'CanariHandleFcmData',
      'CanariHandleMlsMessage',
      'CanariProcessReceivedWelcomeBackground',
      'CanariProcessWelcomeRequestBackground',
      'CanariTryDecrypt',
    ]) {
      expect(check, `${forbidden} appele depuis un reveil pour le mail`).not.toContain(forbidden);
    }
  });

  it('the mail check calls its completion EXACTLY ONCE, and the system ends its budget, never a timer', () => {
    const check = body('static void CanariHandleMailCheckFrame(');
    // One guarded finish, the only caller of `done`, which also ends the background task.
    expect(check).toMatch(/if \(finished\) return;\s*finished = YES;\s*done\(result\);/);
    expect(check.match(/(?<![A-Za-z_])done\(/g)).toHaveLength(1);
    expect(check).toContain('endBackgroundTask:task');
    expect(check).toContain('beginBackgroundTaskWithName:@"canari-mail-check"');
    expect(check).toContain('expire(@"expired")');
    expect(check).not.toMatch(/dispatch_after|NSTimer|performSelector:.*afterDelay/);

    // The shared runner: once-only, the flag read first, a cold launch pending until the page.
    const run = body('CanariMailCheckExpire CanariRunMailCheck(', iosMm);
    expect(run).toMatch(/if \(completed\) return;\s*completed = YES;/);
    expect(run.match(/(?<![A-Za-z_])done\(/g)).toHaveLength(1);
    expect(run).toContain('CanariMailRefreshWanted()');
    expect(run).toContain('[g_pendingMailChecks addObject:ask]');
    expect(run).toContain('[g_pendingMailChecks removeObjectIdenticalTo:ask]');
    expect(body('static void CanariMailRefreshPageAppeared(void) {', iosMm)).toMatch(
      /for \(void \(\^run\)\(void\) in runs\) run\(\);/
    );
  });

  it('no budget granted answers the push at once; an expiry abandons the page check it asked', () => {
    const check = body('static void CanariHandleMailCheckFrame(');
    // UIBackgroundTaskInvalid: nothing would bound a check, so none starts and the push is answered.
    expect(check).toMatch(
      /if \(task == UIBackgroundTaskInvalid\) \{[^}]*finish\(UIBackgroundFetchResultNoData\);\s*return;/
    );
    expect(check.indexOf('UIBackgroundTaskInvalid) {')).toBeLessThan(
      check.indexOf('CanariRunMailCheck(')
    );
    // The expiry of a check the page was asked for ends it there too (`abortBackgroundRefresh`),
    // so a read frozen across the suspension never holds the next wake's check.
    const run = body('CanariMailCheckExpire CanariRunMailCheck(', iosMm);
    expect(run).toContain('callAsyncJavaScript:kCanariMailRefreshAbortScript');
  });

  it('each ask carries its token, and its expiry names it - ordered, even before the hook exists', () => {
    const run = body('CanariMailCheckExpire CanariRunMailCheck(', iosMm);
    expect(run).toContain('NSNumber *token = @(++g_mailCheckAsks);');
    // The ask and its expiry carry the SAME token.
    expect(run.match(/arguments:@\{@"token" : token\}/g)).toHaveLength(2);
    expect(iosMm).toContain('"return await window.__canariMailRefresh(token);"');
    // Before the page's hook exists, the native script records the token where the hook reads it.
    expect(iosMm).toContain('"  window.__canariMailRefreshAbort(token);"');
    expect(iosMm).toContain('"  (window.__canariMailExpired ??= new Set()).add(token);"');
  });

  it('a wake answered by the page loop (watching) is a success with no new data, never page-done', () => {
    const run = body('CanariMailCheckExpire CanariRunMailCheck(', iosMm);
    expect(run).toContain('[answer isEqualToString:@"watching"]) complete(YES, @"page-watching")');
    expect(run).toContain('[answer isEqualToString:@"expired"]) complete(NO, @"page-expired")');
    const check = body('static void CanariHandleMailCheckFrame(');
    // Only `page-done` reports new data.
    expect(check).toMatch(/\[why isEqualToString:@"page-done"\] \? UIBackgroundFetchResultNewData/);
  });

  it('the mail check releases its expiry once finished (no retain cycle through the completion)', () => {
    const check = body('static void CanariHandleMailCheckFrame(');
    expect(check).toMatch(/finished = YES;\s*done\(result\);[\s\S]*?expire = nil;/);
    expect(check).toContain('if (finished) expire = nil;');
  });

  it('channel_read has ONE handler, the background one', () => {
    expect(body('static void CanariHandleFcmData(')).not.toContain('@"channel_read"');
  });
});
