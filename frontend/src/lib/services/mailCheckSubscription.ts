/**
 * THE iPHONE'S MAIL-CHECK SUBSCRIPTION (owner, 2026-11-29; docs/wiki/mail-client-transport.md, "As
 * built - lot 4c"): whether the server's periodic silent push should wake this iPhone to check the
 * school mailbox (`POST /api/mls/push/mail-check`). The server stores one boolean on this device's
 * push registration - no address, no mail data - and sends a push carrying only its type.
 *
 * THE WANT IS THE DEVICE'S, AND THE SERVER'S COLUMN FOLLOWS IT. Two facts decide what the server must
 * hold, and each event that changes one re-sends the want:
 *
 * - the want itself (`mailCheckPushWanted`, `mailWatch.svelte.ts`: the READ facts that write the
 *   background-refresh flag - the switch, the server's `mail_mode`, a mailbox that a check can read -
 *   and a REMEMBERED password) - {@link want};
 * - the registration row it lives on: a registration that WROTE a row may have written a new one,
 *   which starts unsubscribed - {@link registered}. The registration's answer says what the row
 *   holds (`mailCheck`), so a launch whose registration KEPT a subscribed row - every cold launch by
 *   the mail-check push - states nothing more: the server's own answer, read from the row, never a
 *   copy kept on the device that a server-side change could leave stale.
 *
 * What the server acknowledged is remembered per registration, so a repeated want sends nothing and a
 * failed send is sent again at the next of those events (every return to the foreground re-checks the
 * registration). Never a timer. A sign-out forgets everything ({@link ended}): the session's end
 * deletes the server row, and the subscription with it.
 */

import type { PushAuth } from './PushNotificationService';
import { currentUserId } from '$lib/stores/userState.svelte';
import { readApiJson } from '$lib/utils/apiJson';
import { isIosTauriRuntime } from '$lib/utils/appVersion';
import { sendRenewingOn401 } from '$lib/utils/renewOn401';

/** What the server answered to one statement of the want. */
export type MailCheckAnswer = 'stored' | 'not_registered' | 'failed';

/** Where the want is sent: the registration it applies to, and the session's bearer. */
export interface MailCheckTarget {
  apiBaseUrl: string;
  deviceId: string;
  auth: PushAuth;
}

/** Sends one statement of the want; never throws (a failure is `failed`, logged by the sender). */
export type MailCheckSender = (target: MailCheckTarget, want: boolean) => Promise<MailCheckAnswer>;

/** One device's subscription state, in this document. */
export class MailCheckSubscription {
  private wanted: boolean | null = null;
  private target: MailCheckTarget | null = null;
  /** What the server holds for {@link target}, as far as this document knows; `null` unknown. */
  private acknowledged: boolean | null = null;
  private inFlight: Promise<void> | null = null;
  private again = false;

  constructor(
    private readonly send: MailCheckSender,
    private readonly log: (line: string) => void = (line) => console.info(line)
  ) {}

  /** The want changed (or was read again): sent when the server does not hold it yet. */
  want(want: boolean): Promise<void> {
    this.wanted = want;
    return this.flush();
  }

  /**
   * A registration succeeded for `target`. `wrote`: it sent a registration, which may have written a
   * NEW row (unsubscribed) - what the server holds is then what its answer said (`held`, the row's
   * `mailCheck`), or unknown when the answer did not say. Not written (the token was unchanged), a
   * want still unacknowledged is sent again.
   */
  registered(target: MailCheckTarget, wrote: boolean, held: boolean | null = null): Promise<void> {
    if (wrote) {
      this.acknowledged = held;
    } else if (
      this.target?.deviceId !== target.deviceId ||
      this.target?.apiBaseUrl !== target.apiBaseUrl
    ) {
      this.acknowledged = null;
    }
    this.target = target;
    return this.flush();
  }

  /** The session ended: its registration row is deleted by the server, and nothing is owed any more. */
  ended(): void {
    this.wanted = null;
    this.target = null;
    this.acknowledged = null;
  }

  /** Sends the want until the server holds it, one request at a time; a change meanwhile is sent after. */
  private flush(): Promise<void> {
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    this.inFlight = (async () => {
      do {
        this.again = false;
        await this.sendOnce();
      } while (this.again);
    })().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async sendOnce(): Promise<void> {
    const target = this.target;
    const want = this.wanted;
    if (want === null) return;
    if (!target) {
      this.log(
        `[Push] mail check ${want ? 'wanted' : 'not wanted'} - stated once this device registers`
      );
      return;
    }
    if (this.acknowledged === want) return;
    const answer = await this.send(target, want);
    // The session ended, or another registration replaced this one, while the request ran: what it
    // answered is about a row this document no longer follows.
    if (this.target !== target) return;
    if (answer === 'stored') {
      this.acknowledged = want;
      this.log(`[Push] mail check ${want ? 'subscribed' : 'unsubscribed'}`);
    } else if (answer === 'not_registered') {
      this.log('[Push] mail check: no iOS registration yet - stated again after the registration');
    }
    // `failed` was logged by the sender, and is sent again at the next registration or want.
  }
}

/**
 * Sends one statement of the iPhone's mail-check want (`POST /api/mls/push/mail-check`), with the
 * session's current bearer, renewed once on a 401 like every authenticated call. Never throws: a
 * refusal or a transport failure is logged and answered `failed`, sent again at the next registration
 * or want ({@link MailCheckSubscription}).
 */
export async function postMailCheck(
  target: MailCheckTarget,
  want: boolean
): Promise<MailCheckAnswer> {
  const userId = currentUserId();
  if (!userId) {
    console.info('[Push] mail check not stated: no signed-in account');
    return 'failed';
  }
  const { auth } = target;
  const send = async (bearer: string): Promise<Response> =>
    await fetch(`${target.apiBaseUrl}/api/mls/push/mail-check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearer}`,
        'x-user-logged-in': 'true',
        'x-user-id': userId,
      },
      body: JSON.stringify({ deviceId: target.deviceId, subscribed: want }),
    });
  try {
    const response = await sendRenewingOn401(send, await auth.tokenNow(), {
      tokenNow: auth.tokenNow,
      renew: auth.renew,
      where: 'POST /api/mls/push/mail-check',
      refusedRenewed: () => new Error('the renewed token was refused'),
    });
    if (response.status === 404) {
      // The TYPED code, never the status alone: a 404 from anything else (an edge, a route a deploy
      // has not reached) is a failure, not "this device has no registration yet".
      const code = await notFoundCode(response);
      if (code === MAIL_CHECK_NOT_REGISTERED) return 'not_registered';
      console.warn(`[Push] mail check refused: HTTP 404 (${code ?? 'no code'})`);
      return 'failed';
    }
    if (!response.ok) {
      console.warn(`[Push] mail check refused: HTTP ${response.status}`);
      return 'failed';
    }
    // A 2xx that is not the API's JSON (a captive portal's page) stored nothing: it throws here.
    await readApiJson(response, 'POST /api/mls/push/mail-check');
    return 'stored';
  } catch (err) {
    console.warn('[Push] mail check not stated - sent again at the next registration', err);
    return 'failed';
  }
}

/** The server's typed refusal when this device holds no iOS registration (`push.controller.ts`). */
const MAIL_CHECK_NOT_REGISTERED = 'MAIL_CHECK_NOT_REGISTERED';

/** The `code` of a 404's JSON body, or `null` when it carries none (not the API's answer). */
async function notFoundCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { code?: unknown } | null;
    return typeof body?.code === 'string' ? body.code : null;
  } catch (err) {
    console.warn('[Push] mail check: the 404 carried no JSON body', err);
    return null;
  }
}

/** This document's one subscription: the push registration and the mail watch both drive it. */
export const mailCheckSubscription = new MailCheckSubscription(postMailCheck);

/**
 * The new-mail watch's want for the periodic mail-check push, iPhone only (owner, 2026-11-29): the
 * same READ fact that writes the background-refresh flag (`mailWatch.svelte.ts`). Elsewhere, nothing.
 */
export function setMailCheckWanted(want: boolean): void {
  if (!isIosTauriRuntime()) return;
  void mailCheckSubscription.want(want);
}
