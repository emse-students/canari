import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * A FINAL REFUSAL OF A QUEUED SEND IS TOLD AND SETTLED, NEVER RETRIED FOREVER (iPhone, 1.10.2-alpha.4:
 * a reply sent after the account was removed from the group met a 403, was read as transient, and
 * left a pending-sync notice and an endless retry; the "not sent" notice never played).
 *
 * Apple code does not compile here, so the seam is pinned by source, as the other native seams are:
 * the classification table of `CanariClassifyQueuedSendStatus` is read out of `canari_push.mm` and
 * evaluated, and compared with Android's `OutboxRetry` so the phones cannot disagree about one
 * status. The drain and the quick reply are pinned on the branches that act on the verdict.
 */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const mm = readFileSync(
  resolve(REPO, 'frontend/src-tauri/gen/apple/Sources/canari/canari_push.mm'),
  'utf8'
);
const kotlin = readFileSync(
  resolve(
    REPO,
    'frontend/src-tauri/gen/android/app/src/main/java/fr/emse/canari/push/OutboxRetry.kt'
  ),
  'utf8'
);

/** The body of the C function `name`, from its signature to the closing brace at column 0. */
function fn(source: string, name: string): string {
  const start = source.lastIndexOf(`${name}(`);
  expect(start, `${name} introuvable`).toBeGreaterThan(-1);
  const open = source.indexOf('{', source.indexOf(')', start));
  const end = source.indexOf('\n}\n', open);
  return source.slice(open, end + 2);
}

type Verdict = 'accepted' | 'notYet' | 'refused' | 'credentialRefused';

/** The ObjC classifier ported line for line from its source text: the numbers come FROM the .mm. */
function classify(status: number, error?: string, state?: string): Verdict {
  const finalBody = fn(mm, 'static BOOL CanariIsFinalRefusalStatus');
  const retryable = [...finalBody.matchAll(/status != (\d+)/g)].map((m) => Number(m[1]));
  const range = finalBody.match(/status >= (\d+) && status <= (\d+)/);
  const isFinal =
    status >= Number(range?.[1]) && status <= Number(range?.[2]) && !retryable.includes(status);
  const body = fn(mm, 'static CanariQueuedSendVerdict CanariClassifyQueuedSendStatus');
  const accepted = [...body.matchAll(/status == (20\d)/g)].map((m) => Number(m[1]));
  if (accepted.includes(status)) return 'accepted';
  if (!isFinal) return 'notYet';
  if (status === 401) return 'credentialRefused';
  if (status === 403) {
    if (error === 'push_secret_rejected') return 'credentialRefused';
    if (error === 'sender_not_active' && state === 'pending') return 'notYet';
  }
  return 'refused';
}

describe('the iOS classification of a queued send answer', () => {
  it('accepts 200 and 201 only', () => {
    expect(classify(200)).toBe('accepted');
    expect(classify(201)).toBe('accepted');
    expect(classify(204)).toBe('notYet');
  });

  it('a final 4xx is a permanent refusal, a plain 403 included', () => {
    for (const status of [400, 403, 404, 409, 410, 422]) {
      expect(classify(status), String(status)).toBe('refused');
    }
  });

  it('408, 425, 429, 5xx and a transport failure (status 0) stay transient', () => {
    for (const status of [0, 408, 425, 429, 500, 502, 503, 504]) {
      expect(classify(status), String(status)).toBe('notYet');
    }
  });

  it('a 401 and a 403 typed push_secret_rejected refuse the credential, not the frame', () => {
    expect(classify(401)).toBe('credentialRefused');
    expect(classify(403, 'push_secret_rejected')).toBe('credentialRefused');
  });

  it('a 403 typed sender_not_active with a pending row waits for the re-add', () => {
    expect(classify(403, 'sender_not_active', 'pending')).toBe('notYet');
    expect(classify(403, 'sender_not_active', 'removed')).toBe('refused');
  });

  it('is the same table as Android: the retryable 4xx set and the final range agree', () => {
    const android = kotlin.match(/RETRYABLE_4XX = setOf\(([\d, ]+)\)/)?.[1] ?? '';
    const androidSet = android.split(',').map((n) => Number(n.trim()));
    const ios = [
      ...fn(mm, 'static BOOL CanariIsFinalRefusalStatus').matchAll(/status != (\d+)/g),
    ].map((m) => Number(m[1]));
    expect(ios.sort()).toEqual(androidSet.sort());
    expect(kotlin).toContain('code in 400..499');
  });
});

describe('what the iOS drain and quick reply do with the verdict', () => {
  const drain = fn(mm, 'static int CanariDrainOutboxBackgroundLocked');

  it('reads a 403 body by its typed fields, never its prose', () => {
    const send = fn(mm, 'static long long CanariSendQueuedMessagePush');
    expect(send).toContain('fields[@"error"]');
    expect(send).toContain('fields[@"status"]');
    expect(send).not.toMatch(/localizedDescription|rangeOfString|containsString/);
  });

  it('marks a refused entry unsendable with the cause the page adopts, and logs it', () => {
    expect(drain).toContain('verdict == CanariQueuedSendRefused');
    expect(drain).toContain('marked[@"unsendable"] = @YES;');
    expect(drain).toContain('marked[@"unsendableCause"] = @"refused";');
    expect(drain).toContain('refused for good by the server');
  });

  it('skips parked entries and keeps them in every rewrite', () => {
    expect(drain).toContain('CanariEntryIsUnsendable(candidate) ? parked : entries');
    expect(drain).toContain('[parked arrayByAddingObjectsFromArray:stillQueued]');
    expect(drain).toContain('[parked mutableCopy]');
  });

  it('a refused credential stops the drain and keeps the rest sendable', () => {
    expect(drain).toContain('verdict == CanariQueuedSendCredentialRefused');
    expect(drain).toContain('if (credentialRefused)');
  });

  it('a permanent refusal plays the not-sent notice and skips the pending-sync one', () => {
    const reply = fn(mm, 'static BOOL CanariSendQuickReplyNatively');
    const refusedBranch = reply.indexOf('CanariOutboxEntryRefused(messageId)');
    const pending = reply.indexOf('CanariMaybeNotifyPendingSync(remaining)');
    expect(refusedBranch).toBeGreaterThan(-1);
    expect(reply.slice(refusedBranch, pending)).toContain('CanariShowQuickReplyNotSent();');
    expect(reply.slice(refusedBranch, pending)).toContain('return YES;');
  });
});
