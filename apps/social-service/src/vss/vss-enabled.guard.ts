import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { frontendBaseUrl } from '../common/frontend-url';

const logger = new Logger('VssEnabledGuard');

/**
 * THE DEPLOY LOCK OF THE REPORTING SCHEME: `VSS_ENABLED=true`, and nothing else, opens it. Read on
 * every request so a test can flip it. While it is closed every route is a 404, like a route that
 * does not exist, and the apps draw no entry point.
 */
export function isVssEnabled(): boolean {
  return process.env.VSS_ENABLED === 'true';
}

/**
 * THE ONE NAME THE SCHEME ANSWERS ON: the host of `FRONTEND_URL`'s first origin (`canari.emse.fr` in
 * production, `dev.canari-emse.fr` on dev). The legacy names reach the same image through a
 * third-party edge that reads every request in clear, so a report must never travel through them
 * (docs/wiki/protocols/vss-dossiers-anonymous-path.md, "The anonymous path"). nginx passes the
 * client's `Host` unchanged, and the store apps are built with that same origin.
 */
export function isVssHost(host: string | undefined): boolean {
  if (!host) return false;
  return host.toLowerCase() === new URL(frontendBaseUrl()).host.toLowerCase();
}

/**
 * Declared BEFORE the auth guard, so a closed estate answers every caller the same. A request on
 * any other name is answered as if the scheme did not exist, and logged at debug only, without the
 * name or the path: a line about a reporting route is itself a trace.
 */
@Injectable()
export class VssEnabledGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!isVssEnabled()) throw new NotFoundException();
    const host = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | undefined> }>().headers.host;
    if (isVssHost(host)) return true;
    logger.debug('[VSS] refused: not the canonical name');
    throw new NotFoundException();
  }
}
