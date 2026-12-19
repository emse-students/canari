import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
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
 * The name `FRONTEND_URL`'s first origin carries, without its port: nginx passes `$host`, which
 * never has one. A value that does not parse is a deployment fault, refused like an unset one
 * (503, logged where an operator reads it), never a crash and never an open door.
 */
function canonicalHostname(): string {
  const base = frontendBaseUrl();
  try {
    return new URL(base).hostname.toLowerCase();
  } catch (e) {
    logger.error(`[CONFIG] FRONTEND_URL does not parse as a URL: ${(e as Error).name}`);
    throw new ServiceUnavailableException({ code: 'frontend-url-invalid' });
  }
}

/**
 * THE ONE NAME THE SCHEME ANSWERS ON: the hostname of `FRONTEND_URL`'s first origin
 * (`canari.emse.fr` in production, `dev.canari-emse.fr` on dev). The legacy names reach the same
 * image through a third-party edge that reads every request in clear, so a report must never travel
 * through them (docs/wiki/protocols/vss-dossiers-anonymous-path.md, "The anonymous path"). nginx
 * passes the client's `Host` as `$host` (no port), and the store apps are built with that origin.
 */
export function isVssHost(host: string | undefined): boolean {
  if (!host) return false;
  return host.toLowerCase() === canonicalHostname();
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
