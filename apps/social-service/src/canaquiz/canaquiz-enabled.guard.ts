import { CanActivate, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { canaquizDisabledBody } from '../common/refusal-codes';

/**
 * THE DEPLOY LOCK OF CANAQUIZ: `CANAQUIZ_ENABLED=true`, and nothing else, opens it. An unset or
 * misspelt value is OFF. Read on every request so a test can flip it (one property read).
 */
export function isCanaquizEnabled(): boolean {
  return process.env.CANAQUIZ_ENABLED === 'true';
}

/**
 * Answers 404 on every `/api/canaquiz` route while the deploy lock is closed: the same answer as a
 * route that does not exist, which is what it is on that estate. Declared BEFORE the auth guard so a
 * switched-off estate says nothing more about the route to a signed-in caller than to anybody else.
 * The client reads that 404 as "not available" and draws no entry point.
 */
@Injectable()
export class CanaquizEnabledGuard implements CanActivate {
  private readonly logger = new Logger(CanaquizEnabledGuard.name);

  canActivate(): boolean {
    if (isCanaquizEnabled()) return true;
    this.logger.debug(
      '[CANAQUIZ] a /canaquiz route was called while CANAQUIZ_ENABLED is off - 404'
    );
    throw new NotFoundException(canaquizDisabledBody());
  }
}
