import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import { describeFailure } from '../account-erasure/erasure-policy';
import { chatDeliveryUrl } from '../internal/service-urls';

/** How long the call to chat-delivery-service may take: the admin waits on it. */
const CALL_TIMEOUT_MS = 10_000;

/**
 * TELLS THE CHAT GATEWAYS THAT AN ACCOUNT WAS SUSPENDED, so each closes the sockets of that account
 * it already holds (docs/wiki/services/account-suspension.md, "What it does to the sessions and the devices").
 *
 * An EVENT, sent once the suspension committed: nothing polls, and no second copy of the suspension
 * is kept. chat-delivery-service owns the Redis the gateways listen on, so it publishes
 * (`POST /api/internal/users/:userId/suspended`). A failure is NOT swallowed: it is accused and thrown
 * as a 503, because the suspension is already committed and a retry of it is idempotent and sends the
 * event again - the same way a failure of the session end is finished.
 *
 * Charter: principle 1 - the event carries an account id and nothing else; no message, key or device.
 */
@Injectable()
export class SuspendedSocketsService {
  private readonly logger = new Logger(SuspendedSocketsService.name);
  private readonly internalSecret = process.env.INTERNAL_SECRET ?? '';

  /**
   * Announces `userId`'s suspension and answers how many gateway subscribers heard it. Zero is logged
   * at WARN (no gateway listening: either none holds a socket, or one is re-subscribing), not thrown.
   */
  async announce(userId: string): Promise<number> {
    this.logger.log(`[SUSPENSION] announcing user=${userId.slice(0, 8)} to the chat gateways`);
    try {
      const res = await axios.post<{ receivers?: number }>(
        chatDeliveryUrl(`internal/users/${encodeURIComponent(userId)}/suspended`),
        {},
        { headers: { 'x-internal-secret': this.internalSecret }, timeout: CALL_TIMEOUT_MS }
      );
      const receivers = res.data?.receivers ?? 0;
      if (receivers === 0) {
        this.logger.warn(
          `[SUSPENSION] user=${userId.slice(0, 8)}: no gateway heard the event - none holds a socket, or one was re-subscribing (a retry sends it again)`
        );
      }
      return receivers;
    } catch (err) {
      this.logger.error(
        `[SUSPENSION] the open sockets of user=${userId.slice(0, 8)} were NOT told: ${describeFailure(err)} - the suspension stands, retry it to send the event again`
      );
      throw new ServiceUnavailableException(
        'The account is suspended, but its open sockets could not be told; retry the suspension.'
      );
    }
  }
}
