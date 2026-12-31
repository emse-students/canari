import { Injectable, Logger } from '@nestjs/common';
import { clientVersionAtLeast } from '../common/client-version';
import { describeError, errorNameOf } from '../common/log.utils';
import { DELIVERY_TIMEOUT_MS, deliveryUrl } from '../internal/service-urls';
import { MIN_APP_VERSION_DATA_KEY, PUSH_KEY_MIN_CLIENT } from './notification-client-floor';
import { pushContentData, type PushContent } from './push-content';
import { socialDeepLink } from './push-target';

/** One line for a failed delivery call: its name and message, and the budget a timeout ran out of. */
export function describePushFailure(e: unknown): string {
  const detail = describeError(e);
  // Classified on the error's own type, never on the text of its message.
  return errorNameOf(e) === 'TimeoutError'
    ? `${detail} (chat-delivery did not answer within ${DELIVERY_TIMEOUT_MS} ms)`
    : detail;
}

/**
 * The data key asking chat-delivery to date nothing of a push (its `utils/untraced-push.ts`, which
 * reads and removes it; `notification-client-floor.spec.ts` pins the two spellings). Carried by the referents'
 * neutral activity push only: its time is an anonymous depositor's (docs/wiki/vss-referents-space.md
 * #notifications). This service, too, then names no account when the call fails.
 */
export const UNTRACED_DATA_KEY = 'untraced';

/**
 * The data key asking chat-delivery to send a push ONLY as a content-free wake-up (its
 * `utils/wake-only-push.ts`, which reads and removes it; `notification-client-floor.spec.ts` pins the
 * two spellings). Carried by the MiGallery notice only (docs/wiki/migallery-notices.md): a device that
 * would be sent the full push is skipped, never sent the content.
 */
export const WAKE_ONLY_DATA_KEY = 'wakeOnly';

/**
 * The title of a push whose sentence the device composes from its key: chat-delivery refuses an empty
 * title, and this word names nothing. (The body is empty; the wake carries neither.)
 */
export const NEUTRAL_PUSH_TITLE = 'Canari';

/**
 * What chat-delivery says it did for one account: devices sent to, devices that failed. `null` when
 * nothing was asked (no secret), the call failed or was refused, or the answer was unreadable - the
 * caller that must not lose the push (the MiGallery outbox) retries on null.
 */
export type PushOutcome = { sent: number; failed: number } | null;

/**
 * The `type` a content-keyed push carries when its caller names none. The device routes a push by
 * `type` (Android `routePush`, the envelope allowlist `WakeAnswer.ENVELOPE_TYPES`), and the
 * `contentKey` of a content push is composed by the `social` branch. The neutral referent activity
 * and the MiGallery new-photos notice named no type, so their envelope wake was fetched and refused
 * on the phone as `push-without-type` (owner log, 2026-12-31). Decided at this one seam so no
 * future sender can forget it.
 */
export const PUSH_CONTENT_DEFAULT_TYPE = 'social';

/**
 * Fire-and-forget FCM dispatcher.
 * Calls the chat-delivery-service internal endpoint so that Firebase Admin SDK
 * is only initialised in one place (chat-delivery-service).
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly secret = process.env.INTERNAL_SECRET ?? '';

  constructor() {
    if (!this.secret) {
      this.logger.warn(
        '[PUSH] INTERNAL_SECRET not set - FCM notifications from this service are disabled'
      );
    }
  }

  /**
   * Sends one push whose sentence the DEVICE composes, in the reader's own language.
   *
   * The single seam through which every server-side notification now goes: the key and its two
   * data pieces travel in the payload and nothing else: the sentence is the device's, composed from the
   * key. chat-delivery refuses an empty title, so the title is the neutral {@link NEUTRAL_PUSH_TITLE}
   * and the body empty (the shim of a server-composed sentence for clients before 2026-08-19 is gone,
   * with the full push path, 2026-12-27).
   *
   * THE KEY'S FLOOR IS WRITTEN HERE, and only here (`notification-client-floor.ts`): the first build
   * whose native tables compose `content.key` travels as `minAppVersion`, and chat-delivery skips a
   * device registered below it - so no caller can ring a phone too old to compose its push, and no
   * caller has to remember to say so. It is written AFTER `data`: a caller cannot lower it, and a
   * caller may RAISE it (a post's quiet update, `POST_ACTIVITY_QUIET_MIN_CLIENT_VERSION`) - the
   * higher of the two travels.
   */
  async notifyContent(
    userId: string,
    content: PushContent,
    data: Record<string, string> = {}
  ): Promise<void> {
    await this.notifyContentOutcome(userId, content, data);
  }

  /**
   * {@link notifyContent}, answering what chat-delivery did ({@link PushOutcome}) for the one caller
   * that must not lose a push: the MiGallery outbox retries on `null` and on "every device failed".
   */
  async notifyContentOutcome(
    userId: string,
    content: PushContent,
    data: Record<string, string> = {}
  ): Promise<PushOutcome> {
    const keyFloor = PUSH_KEY_MIN_CLIENT[content.key];
    const asked = data[MIN_APP_VERSION_DATA_KEY];
    const floor =
      keyFloor && asked
        ? clientVersionAtLeast(asked, keyFloor)
          ? asked
          : keyFloor
        : (keyFloor ?? asked);
    return this.notify(
      userId,
      content.fullPush?.title ?? NEUTRAL_PUSH_TITLE,
      content.fullPush?.body ?? '',
      {
        // THE KIND, written once here (see PUSH_CONTENT_DEFAULT_TYPE): a content-keyed push with no
        // `type` is read by no router on the device. A caller's own `type` (form_reminder) wins.
        type: PUSH_CONTENT_DEFAULT_TYPE,
        // The tap target, written once here: iOS opens only what the payload names (see push-target).
        deepLink: socialDeepLink(data),
        ...data,
        ...(floor ? { [MIN_APP_VERSION_DATA_KEY]: floor } : {}),
        ...pushContentData(content),
      }
    );
  }

  async notify(
    userId: string,
    title: string,
    body: string,
    data: Record<string, string> = {}
  ): Promise<PushOutcome> {
    if (!this.secret) return null;
    try {
      const res = await fetch(deliveryUrl('internal/push/notify'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Secret': this.secret,
        },
        body: JSON.stringify({ userId, title, body, data }),
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`[PUSH] notify HTTP ${res.status} for ${this.whom(userId, data)}`);
        return null;
      }
      return await this.outcomeOf(res);
    } catch (e: unknown) {
      // THE ERROR IS IN THE MESSAGE: as Nest's second argument it is read as the CONTEXT name and
      // prints as a second, unexplained line. A timeout names the budget it ran out of, so the line
      // says chat-delivery did not answer, not that it refused.
      this.logger.warn(
        `[PUSH] notify failed for ${this.whom(userId, data)}: ${describePushFailure(e)}`
      );
      return null;
    }
  }

  /** chat-delivery's `{ sent, failed }` answer, or null (said at warn) when it is not that shape. */
  private async outcomeOf(res: Response): Promise<PushOutcome> {
    try {
      const body = (await res.json()) as { sent?: unknown; failed?: unknown };
      if (typeof body.sent === 'number' && typeof body.failed === 'number') {
        return { sent: body.sent, failed: body.failed };
      }
    } catch (e: unknown) {
      this.logger.warn(`[PUSH] notify answer unreadable: ${describePushFailure(e)}`);
      return null;
    }
    this.logger.warn('[PUSH] notify answer carries no sent/failed counts');
    return null;
  }

  /** Who a failure line names: the account, unless the push is untraced ({@link UNTRACED_DATA_KEY}). */
  private whom(userId: string, data: Record<string, string>): string {
    return data[UNTRACED_DATA_KEY] === 'true' ? 'an untraced push' : `user=${userId}`;
  }
}
