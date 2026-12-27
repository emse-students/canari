import { Injectable, Logger } from '@nestjs/common';
import { ClientIpThrottlerGuard } from './client-ip-throttler.guard';
import { isAccessTokenType } from '../../auth/access-token-type';
import {
  accessTokenKeys,
  verifyAccessJwt,
  type AccessTokenKeys,
} from '../../auth/access-token-keys';

/**
 * A throttle counted per ACCOUNT, for a route only a signed-in caller can use - the restore-key
 * registration routes (WP-RESTORE-1), which every Android start calls.
 *
 * Counting those per address would put a whole campus behind one NAT in one bucket, and an ordinary
 * morning of starts would be refused. The bucket is the subject of a VERIFIED access token, so a
 * caller cannot pick another account's bucket; a request without one is counted per visitor
 * address, exactly as {@link ClientIpThrottlerGuard}, and the route refuses it anyway.
 */
// Module-level rather than a field: `ThrottlerGuard` declares members of its own.
const logger = new Logger('AccountThrottlerGuard');

/** The subject of a verified ACCESS token in `Authorization`, or null. Never throws. */
export function verifiedAccessSubject(
  authorization: unknown,
  keys: AccessTokenKeys,
  nowSec: number = Math.floor(Date.now() / 1000)
): string | null {
  if (typeof authorization !== 'string') return null;
  const token = authorization.split(' ').pop();
  if (!token) return null;
  try {
    const payload = verifyAccessJwt<{ sub?: string; type?: string }>(keys, token, nowSec);
    // Another kind of token (refresh, CanaQuiz guest) is not an access token: an allowlist.
    if (!isAccessTokenType(payload.type) || !payload.sub) return null;
    return payload.sub;
  } catch (e) {
    logger.debug(`[THROTTLE] the access token does not verify: ${(e as Error).message}`);
    return null;
  }
}

@Injectable()
export class AccountThrottlerGuard extends ClientIpThrottlerGuard {
  protected override async getTracker(req: Record<string, any>): Promise<string> {
    const subject = verifiedAccessSubject(req.headers?.['authorization'], accessTokenKeys());
    if (subject) return `user:${subject}`;
    logger.debug(
      `[THROTTLE] no verified access token on ${req.method} ${req.path}, keyed per visitor`
    );
    return super.getTracker(req);
  }
}
