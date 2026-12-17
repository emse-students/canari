import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';

/**
 * THE DEPLOY LOCK OF THE REPORTING SCHEME: `VSS_ENABLED=true`, and nothing else, opens it. Read on
 * every request so a test can flip it. While it is closed every route is a 404, like a route that
 * does not exist, and the apps draw no entry point.
 */
export function isVssEnabled(): boolean {
  return process.env.VSS_ENABLED === 'true';
}

/** Declared BEFORE the auth guard, so a closed estate answers every caller the same. */
@Injectable()
export class VssEnabledGuard implements CanActivate {
  canActivate(): boolean {
    if (isVssEnabled()) return true;
    throw new NotFoundException();
  }
}
