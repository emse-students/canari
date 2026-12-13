import { Body, Controller, Headers, HttpCode, Logger, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { AccountThrottlerGuard } from '../common/guards/account-throttler.guard';
import { SubmitClientAnomalyDto } from './dto/submit-client-anomaly.dto';

/** The one-line server record of a client anomaly: facts only, the reporter shortened. */
export function clientAnomalyLine(userId: string, b: SubmitClientAnomalyDto): string {
  return (
    `[CLIENT_ANOMALY] kind=${b.kind} reporter=${userId.slice(0, 8)} app=${b.version} ` +
    `platform=${b.platform} reason=${b.reason} twins=${b.twins} twinsAlsoOwed=${b.twinsAlsoOwed} ` +
    `ownIdLowerCase=${b.ownIdLowerCase} native=${b.native}`
  );
}

/**
 * Where a client says something its own console cannot: a client console is collected nowhere (the
 * in-app log leaves only when a member sends it). Only typed facts, logged at ERROR and stored
 * nowhere, so there is nothing to retain or erase. The first kind is the refused case-colliding wipe
 * (docs/wiki/frontend/modules/auth.md).
 */
@Controller('users/me/client-anomaly')
export class ClientAnomalyController {
  private readonly logger = new Logger(ClientAnomalyController.name);

  /** Records one report. The per-minute throttle only stops a script; a client sends once per marker after a 2xx; a failed send retries at the next start. */
  @Post()
  @HttpCode(201)
  @UseGuards(NginxAuthGuard, AccountThrottlerGuard)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  report(
    @Headers('x-user-id') xUserId: string,
    @Body() body: SubmitClientAnomalyDto
  ): { recorded: true } {
    this.logger.error(clientAnomalyLine(xUserId.trim().toLowerCase(), body));
    return { recorded: true };
  }
}
