import { Log } from '$lib/utils/Log';

/**
 * PROOF THAT THE MAILBOX RETURNS THE HEADERS A READ ASKS FOR (owner rule, 2026-12-17: a reaction
 * refusal FAILS CLOSED when the headers are unknown).
 *
 * The refusals of `reactionTarget` (`List-Id`, `Precedence`, `List-Unsubscribe`, `List-Post`,
 * `Auto-Submitted`) read headers that Zimbra returns only when asked and only when the mail has them:
 * an ABSENT header and a header the server did not return look the same. So a reaction is offered only
 * once this device has SEEN the server return a requested header on some message (a reply carries
 * `In-Reply-To`/`References`): the proof that the read works. Until then every message is refused
 * (`headers-unproven`), never offered. In memory for this document: a new document proves it again
 * with the first reply it reads.
 */
let proven = $state(false);

/** Whether a read has returned at least one requested header in this document. */
export function headersProven(): boolean {
  return proven;
}

/** Called by the parser with whether the message it parsed carried any requested header. */
export function noteHeaders(returned: boolean): void {
  if (returned && !proven) {
    proven = true;
    Log.i('MAIL-REACTION', 'the mailbox returns the requested headers: reactions can be offered');
  }
}

/** Test seam: forgets the proof. */
export function resetHeaderProof(): void {
  proven = false;
}
