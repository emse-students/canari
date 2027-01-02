import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ConflictException,
  ForbiddenException,
  Get,
  Head,
  HttpCode,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { BindDeviceBodyDto, OidcCallbackBodyDto, SocketTicketBodyDto } from './auth-bodies.dto';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AccountThrottlerGuard } from '../common/guards/account-throttler.guard';
import { ClientIpThrottlerGuard } from '../common/guards/client-ip-throttler.guard';
import * as jwt from 'jsonwebtoken';
import { createHmac } from 'crypto';
import {
  parseProfileClaims,
  readSignInViaAlumni,
  type MiconnectClaims,
} from '../users/miconnect-profile';
import { NO_SCHOOL_MAIL, readSchoolMail } from '../users/mail-class';
import { UsersService } from '../users/users.service';
import { UserRowGoneError } from '../users/user-write';
import { PlatformService } from '../platform/platform.service';
import {
  AuthSessionsService,
  SESSION_TTL_SECONDS,
  type SessionClientInfo,
} from './auth-sessions.service';
import {
  ADMINER_COOKIE,
  ADMINER_COOKIE_PATH,
  ADMINER_SESSION_SECONDS,
  AdminerAccessService,
} from './adminer-access.service';
import { TAURI_WEBVIEW_ORIGINS } from '../cors-origins';
import {
  REFRESH_HEADER,
  REFRESH_RECEIPT_PARAM,
  isPreGuardNativeRefresh,
  refreshProtocolOf,
  REFRESH_HELD_PARAM,
  REFRESH_HELD_VALUE,
  usesBodyRefreshTransport,
} from './refresh-transport';
import { ACCESS_TOKEN_TTL_SECONDS } from './token-lifetimes';
import {
  AccessTokenRefusal,
  accessTokenKeys,
  canSignAccessJwt,
  signAccessJwt,
  verifyAccessJwt,
  type AccessTokenKeys,
} from './access-token-keys';
import { mintAvatarToken } from './avatar-token';
import { assertMintableUserId } from '../users/user-id';
import {
  AccountErasureService,
  type ErasureState,
} from '../account-erasure/account-erasure.service';
import type { User } from '../users/entities/user.entity';
import { AccountSuspensionService, type Suspension } from '../users/account-suspension.service';
import { socketCredentialsOf } from './socket-credential';
import { RestoreCredentialsService } from './restore/restore-credentials.service';
import { HandoffService, type HandoffMint } from './handoff/handoff.service';
import type { HandoffPublicJwk } from './handoff/handoff-token';
import { HandoffMintDto } from './handoff/handoff-mint.dto';
import {
  SOCKET_TICKET_TTL_SECONDS,
  SOCKET_TICKET_TYPE,
  isSocketDeviceId,
  isSocketTicketSocket,
  signSocketTicket,
} from './socket-ticket';
import { RefusalCode, refusalBody } from '../common/refusal-codes';
import { RestoreAssertionBodyDto, RestoreRegistrationBodyDto } from './restore-bodies.dto';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { RouteParams } from '../common/route-params';
import { isAccessTokenType } from './access-token-type';

/**
 * The typed refusals of `POST /auth/oidc/callback` when MiConnect will not redeem the code. The
 * client renders on `code`, never on `message`.
 *
 * - `OIDC_PKCE_REFUSED`: the code was redeemed WITH a verifier and MiConnect answered `400`. The
 *   verifier did not match the challenge, or the code was spent or expired - authentik answers
 *   `invalid_grant` to all of them alike (measured by infrastructure/authentik/test-pkce.py), so
 *   nothing finer can be stated truthfully. What it does state: the sign-in was a PKCE one.
 * - `OIDC_TOKEN_EXCHANGE_FAILED`: any other status. Not a judgement on the code.
 */
/**
 * The typed 400 of a callback that carries no PKCE verifier (mandatory since 2026-12-29, before MiConnect
 * is asked anything). Distinct from `OIDC_PKCE_REFUSED`, which is MiConnect's own refusal.
 */
export const OIDC_CODE_VERIFIER_REQUIRED = 'OIDC_CODE_VERIFIER_REQUIRED';

export type OidcTokenRefusalCode = 'OIDC_PKCE_REFUSED' | 'OIDC_TOKEN_EXCHANGE_FAILED';

/**
 * Classifies MiConnect's refusal of a code from the two facts this server KNOWS - the status it got
 * and whether it sent a verifier - never from the provider's prose, which is logged and not returned.
 */
export function oidcTokenRefusal(status: number): { code: OidcTokenRefusalCode; message: string } {
  if (status !== 400) {
    return {
      code: 'OIDC_TOKEN_EXCHANGE_FAILED',
      message: `Authentik token exchange failed (${status})`,
    };
  }
  return { code: 'OIDC_PKCE_REFUSED', message: 'MiConnect refused the code and its PKCE verifier' };
}

/** Claims carried by the refresh JWT. `sid`/`jti` are absent on tokens issued before WP-SESS-2. */
interface RefreshClaims {
  sub: string;
  type: string;
  sid?: string;
  jti?: string;
  /** When the token was signed, in seconds (set by the signer): the age a refusal reports. */
  iat?: number;
  /**
   * A passing-computer session (`AuthSession.visitor`), signed from the row at the sign-in and
   * carried unchanged by every rotation. Absent on every other token.
   */
  vis?: boolean;
  /** The token's own deadline (seconds): a passing session's ABSOLUTE end, the same on every rotation. */
  exp?: number;
}

/** One session as returned by `GET /api/auth/sessions`. */
interface SessionDto {
  id: string;
  current: boolean;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  userAgent: string | null;
  lastIp: string | null;
  /** MLS device this login belongs to, or null when the client never named one. */
  deviceId: string | null;
  /** A passing-computer sign-in, whose device ends with it (docs/wiki/visitor-sign-in.md). */
  visitor: boolean;
}

/** The account as a sign-in answers it - the MiConnect callback and a restore return the same shape. */
interface SignedInUserDto {
  id: string;
  displayName: string;
  promo: number | null;
  firstName: string | null;
  lastName: string | null;
  bio: string | null;
  admin: boolean;
}

/** What a sign-in answers, whichever way the account was proven. */
interface IssuedSession {
  access_token: string;
  /** Present only for a client whose engine cannot keep the cookie - see `refresh-transport.ts`. */
  refresh_token?: string;
  /**
   * The viewer-bound token an avatar URL carries as `?t=` (`avatar-token.ts`), minted for the same
   * session as `access_token`. Absent only on an estate with no `AVATAR_TOKEN_SECRET`.
   */
  avatar_token?: string;
  user: SignedInUserDto;
  /**
   * Present, and true, only on a passing-computer sign-in: the client keeps nothing of this account
   * once the session ends (docs/wiki/visitor-sign-in.md). The SESSION is the fact; the client's own
   * memory of the box it ticked is not.
   */
  visitor?: true;
}

/** What a refresh answers: the next access token, and the avatar token of the same session. */
interface RefreshedSession {
  access_token: string;
  refresh_token?: string;
  avatar_token?: string;
  /**
   * Present, and true, on a PASSING-COMPUTER session's refresh (review of #4427): the client applies
   * the refusal it applies at the sign-in on EVERY adoption - a passing session of an account the
   * browser keeps durably is never adopted, whichever page load meets its cookie first.
   */
  visitor?: true;
}

/** `{ avatar_token }` for `sessionId`, or nothing when this estate cannot mint one. */
function avatarTokenField(sessionId: string): { avatar_token?: string } {
  const avatar_token = mintAvatarToken(sessionId);
  return avatar_token ? { avatar_token } : {};
}

/**
 * The origins of the Android app's WebView. A restore key is created by Android's Credential
 * Manager for this app, so a registration from any other origin is not this app - and refusing it
 * is what stops a script holding a web session (an XSS) from registering a key of its own: a browser
 * cannot forge `Origin` (docs/wiki/account-restore.md, threat model).
 */
const ANDROID_APP_ORIGINS: readonly string[] = [
  'http://tauri.localhost',
  'https://tauri.localhost',
];

/** Whether `origin` is the installed app's own WebView ({@link TAURI_WEBVIEW_ORIGINS}). */
function isTauriWebviewOrigin(origin: string | undefined): boolean {
  return TAURI_WEBVIEW_ORIGINS.includes(origin as (typeof TAURI_WEBVIEW_ORIGINS)[number]);
}

/** A restore refusal, as a code the client branches on (never on the message). */
function restoreRefusal(code: string, message: string): { code: string; message: string } {
  return { code, message };
}

/** No key with that id, or its session is gone - the client clears its key. */
function restoreKeyUnknown(): UnauthorizedException {
  return new UnauthorizedException(
    restoreRefusal('RESTORE_KEY_UNKNOWN', 'This restore key is not valid any more')
  );
}

/** A key this server registered did not verify, or its challenge was spent (a replay). */
function restoreAssertionInvalid(): UnauthorizedException {
  return new UnauthorizedException(
    restoreRefusal('RESTORE_ASSERTION_INVALID', 'The restore key did not verify')
  );
}

/**
 * Requests per minute per ACCOUNT on each restore-key registration route. Every Android start calls
 * the options route once (and the registration once more when a key is due), so ten a minute is a
 * bound no honest account meets.
 */
const RESTORE_REGISTER_LIMIT_PER_MINUTE = 10;

/**
 * Sign-in handoffs per minute per ACCOUNT. One is minted per tap on a sibling site, so twenty a
 * minute is a bound no honest account meets, and it caps what a stolen access token can mint.
 */
const HANDOFF_MINT_LIMIT_PER_MINUTE = 20;

/** A socket reconnects with a backoff, so a ticket a minute per attempt is generous: this bounds a loop. */
const SOCKET_TICKET_LIMIT_PER_MINUTE = 30;

/**
 * Requests per minute per visitor ADDRESS on each anonymous restore route. A campus sits behind one
 * NAT address, so the ceiling is sized for a burst of fresh installs behind it, not for one phone;
 * the client reads a 429 as "the server cannot answer now" and asks again at the next start, never
 * as a verdict on its key.
 */
const RESTORE_ANONYMOUS_LIMIT_PER_MINUTE = 120;

const REFRESH_COOKIE = 'canari_refresh';
const REFRESH_MAX_AGE = SESSION_TTL_SECONDS; // 30 days in seconds - the cookie and the row must agree

/** How many ended sessions `AuthController` remembers having warned about (see `endedSessionsSaid`). */
const ENDED_SESSIONS_SAID_CAP = 4096;

/** Controller handling OIDC login, token refresh, logout, and nginx JWT verification. */
/**
 * THE ONE BODY OF A MAINTENANCE REFUSAL (sign-in, refresh, nginx's auth_request), a 503.
 *
 * `message` keeps what it always carried - the operator's text, else an English default - so a
 * client that predates the field reads what it always read. `maintenanceMessage` is the OPERATOR's
 * text alone, or null: a client words the default itself in its own language (the platform gate's
 * `platform_gate_maintenance_default_msg`), and could not tell the two apart from `message` without
 * comparing sentences.
 */
function maintenanceRefusal(platformConfig: { maintenanceMessage?: string | null }) {
  return {
    code: 'MAINTENANCE',
    message:
      platformConfig.maintenanceMessage || 'Canari is under maintenance. Please try again later.',
    maintenanceMessage: platformConfig.maintenanceMessage || null,
  };
}

@RouteParams({ sessionId: 'uuid' })
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);
  private readonly jwtSecret: string;
  /** The access-token keys: signs (ES256) and verifies ([`AccessTokenKeys`]). */
  private readonly accessKeys: AccessTokenKeys;
  private readonly authentikBaseUrl: string;
  private readonly authentikClientId: string;
  private readonly authentikClientSecret: string;
  private readonly isProduction: boolean;
  /**
   * Whether the refresh cookie may be issued without `Secure` and with `SameSite=lax`.
   *
   * A DEPLOYMENT FACT, READ FROM CONFIGURATION - never from the request, and never from the domain.
   * There is deliberately no default: the value decides whether a credential crosses the network
   * unprotected, and a variable nobody set is not an answer to that.
   */
  private readonly allowInsecureCookies: boolean;
  /** Shared secret used to sign X-Internal-Token HMAC headers for inter-service auth. */
  private readonly internalSecret: string;

  /**
   * Ended sessions whose refusal this process has already said at `warn` (`sessionOfToken`): a
   * client holding such a token sends several requests before its refresh is refused, and the
   * refusal is one fact per session, not per request. Bounded: the oldest entry is dropped past
   * {@link ENDED_SESSIONS_SAID_CAP}, which costs at most a second line for that session.
   */
  private readonly endedSessionsSaid = new Set<string>();

  /**
   * Suspended accounts whose refusal this process has already said at `warn`: a suspended client
   * sends several requests before it settles on its screen, and the refusal is one fact per account,
   * not per request. Bounded like {@link endedSessionsSaid}.
   */
  private readonly suspendedSaid = new Set<string>();

  constructor(
    private readonly usersService: UsersService,
    private readonly platformService: PlatformService,
    private readonly authSessions: AuthSessionsService,
    private readonly adminerAccess: AdminerAccessService,
    private readonly accountErasure: AccountErasureService,
    private readonly restoreCredentials: RestoreCredentialsService,
    private readonly handoff: HandoffService,
    private readonly suspensions: AccountSuspensionService
  ) {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret === 'change-me-in-production') {
      throw new Error(
        'JWT_SECRET must be set to a strong random value (e.g. openssl rand -hex 32)'
      );
    }
    this.jwtSecret = secret;
    // Refused at boot when this estate could verify or sign nothing (`access-token-keys.ts`).
    this.accessKeys = accessTokenKeys();
    this.isProduction = process.env.NODE_ENV === 'production';

    // THE COOKIE'S SECURITY ATTRIBUTES COME FROM CONFIGURATION, AND THAT IS A REPAIR (2026-09-01).
    // Until this commit they were decided per request, from `Origin` or `Referer`: outside
    // production, any caller sending `Origin: http://localhost` was handed a refresh cookie with
    // `Secure` off and `SameSite=lax`, on the strength of a header the caller writes. It also made
    // a SECOND HTTPS environment unrepresentable - the only way to ask for production's attributes
    // was to be production - which is exactly what `dev.canari-emse.fr` needs, since it is served
    // over HTTPS behind the tunnel and must keep them.
    const insecureCookies = process.env.ALLOW_INSECURE_COOKIES;
    if (this.isProduction) {
      // Refused rather than ignored: silently overriding it would hide a deployment that believes
      // it asked for something else.
      if (insecureCookies === 'true') {
        throw new Error(
          'ALLOW_INSECURE_COOKIES=true with NODE_ENV=production would issue the refresh cookie ' +
            'without Secure over HTTPS. Remove the variable, or set it to false.'
        );
      }
      this.allowInsecureCookies = false;
    } else {
      if (insecureCookies !== 'true' && insecureCookies !== 'false') {
        throw new Error(
          'ALLOW_INSECURE_COOKIES must be set to "true" or "false" whenever NODE_ENV is not ' +
            '"production" (it is currently ' +
            JSON.stringify(process.env.NODE_ENV ?? null) +
            '). Use true for a stack served over plain HTTP on localhost, false for anything ' +
            'reached over HTTPS. It has no default on purpose: the value decides whether the ' +
            'refresh cookie carries Secure.'
        );
      }
      this.allowInsecureCookies = insecureCookies === 'true';
    }

    this.authentikBaseUrl = (process.env.AUTHENTIK_BASE_URL || '').replace(/\/+$/, '');
    this.authentikClientId = process.env.AUTHENTIK_CLIENT_ID || '';
    this.authentikClientSecret = process.env.AUTHENTIK_CLIENT_SECRET || '';
    this.internalSecret = process.env.INTERNAL_SHARED_SECRET?.trim() ?? '';
  }

  /**
   * Sets the refresh token as an HttpOnly cookie.
   *
   * The attributes are the DEPLOYMENT's, not the request's - see {@link allowInsecureCookies}. Every
   * environment reached over HTTPS, production and `dev.canari-emse.fr` alike, gets
   * `Secure` with `SameSite=none`, because the mobile app calls in cross-origin from
   * `tauri.localhost`.
   */
  private setRefreshCookie(res: Response, token: string, visitor = false): void {
    res.cookie(REFRESH_COOKIE, token, {
      httpOnly: true,
      secure: !this.allowInsecureCookies,
      sameSite: this.allowInsecureCookies ? 'lax' : 'none',
      path: '/api/auth',
      // A PASSING COMPUTER GETS A BROWSER-SESSION COOKIE: no `Max-Age`, so closing the browser drops
      // the credential, and the next visit finds no session and erases what the visit left
      // (docs/wiki/visitor-sign-in.md). The server end does not rest on it: the row's own
      // deadline ends the session whatever the browser keeps.
      ...(visitor ? {} : { maxAge: REFRESH_MAX_AGE * 1000 }), // express uses milliseconds
    });
  }

  /**
   * Signs a refresh JWT bound to a stored session.
   *
   * `sid` names the row and survives every rotation; `jti` names the single
   * token the row currently accepts. A token whose `jti` no longer matches has
   * already been spent - see {@link AuthSessionsService.rotate}.
   */
  private signRefreshToken(
    userId: string,
    sessionId: string,
    tokenId: string,
    visitorDeadline: Date | null = null
  ): string {
    const claims = { sub: userId, type: 'refresh', sid: sessionId, jti: tokenId };
    if (visitorDeadline) {
      // A PASSING SESSION'S TOKENS ALL CARRY ITS ONE DEADLINE (review of #4427): `exp` is the row's
      // absolute end, signed at the sign-in and copied by every rotation, so no refresh extends it.
      return jwt.sign(
        { ...claims, vis: true, exp: Math.floor(visitorDeadline.getTime() / 1000) },
        this.jwtSecret
      );
    }
    return jwt.sign(claims, this.jwtSecret, { expiresIn: REFRESH_MAX_AGE });
  }

  /** Refuses with a 503 when no access token could be signed, before anything is written. */
  private assertCanSignAccessToken(where: string): void {
    if (canSignAccessJwt(this.accessKeys, Math.floor(Date.now() / 1000))) return;
    // Asked BEFORE a session row is created or a refresh token rotated, so a refused signature
    // leaves no orphan behind (the boot check makes this unreachable; this is the defence).
    this.logger.error(`[AUTH] ${where}: no access token can be signed - refusing before any write`);
    throw new ServiceUnavailableException('Sign-in is unavailable');
  }

  /**
   * Signs an access JWT. `sid` names the session it was minted for, so what a request does with it
   * can be bound to that login: `/api/auth/verify` hands it to nginx as `X-Session-Id`, and
   * chat-delivery-service stores it on the push registration it makes, which is how ending the
   * session ends exactly that registration (`docs/wiki/sessions.md`). It authorises nothing: the
   * refresh credential stays the only thing that names the login for the session's own endpoints.
   *
   * `rti` is the `jti` of the refresh token minted in the SAME response. The access token's first use
   * is therefore the proof that the response - and the refresh token in it - reached the client, which
   * is what ends the previous refresh token's acceptance (`AuthSessionsService.isLive`,
   * `docs/wiki/sessions.md`). Like `sid`, a label: it authorises nothing.
   */
  private signAccessToken(
    userId: string,
    admin: boolean,
    sessionId: string,
    refreshTokenId: string
  ): string {
    return signAccessJwt(
      this.accessKeys,
      { sub: userId, admin, type: 'access', sid: sessionId, rti: refreshTokenId },
      this.jwtSecret,
      ACCESS_TOKEN_TTL_SECONDS,
      Math.floor(Date.now() / 1000)
    );
  }

  /**
   * Verifies an ACCESS token (ES256 under the public key; HS256 only inside the rolling window,
   * `access-token-keys.ts`), logging the cause of a refusal. Never used for a refresh token.
   *
   * @throws AccessTokenRefusal
   */
  private verifyAccessToken<T extends object>(
    token: string,
    options: { ignoreExpiration?: boolean } = {}
  ): T {
    try {
      return verifyAccessJwt<T>(this.accessKeys, token, Math.floor(Date.now() / 1000), options);
    } catch (e) {
      if (e instanceof AccessTokenRefusal && e.reason === 'legacy-window-closed') {
        this.logger.warn(`[auth] access token refused: ${e.message}`);
      } else {
        this.logger.debug(
          `[auth] access token refused: ${e instanceof Error ? e.message : String(e)}`
        );
      }
      throw e;
    }
  }

  /**
   * Facts recorded on the session so its owner can recognise it later.
   *
   * The IP is taken from the LAST `X-Forwarded-For` entry, not the first: nginx
   * appends the connecting address to whatever the client sent, so the head of
   * that list is attacker-controlled and only the tail is what nginx actually
   * saw.
   */
  private clientInfo(req: Request): SessionClientInfo {
    const forwarded = req.headers['x-forwarded-for'];
    const chain = Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? '');
    const hops = String(chain)
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    return {
      userAgent: req.get('user-agent') ?? null,
      ip: hops.length > 0 ? hops[hops.length - 1] : (req.socket?.remoteAddress ?? null),
    };
  }

  /**
   * Resolves the caller of a session-management route from its Bearer access token.
   *
   * These routes live under `/api/auth`, which nginx serves unauthenticated and
   * where it deliberately blanks `X-User-Id` - so `NginxAuthGuard` would refuse
   * every request. The token is verified here instead, exactly as
   * `/api/auth/verify` does it - its session's liveness included
   * ({@link sessionOfToken}), so an ended session manages no session.
   */
  private async requireAccessToken(req: Request): Promise<{
    userId: string;
    isAdmin: boolean;
  }> {
    const header = req.headers['authorization'];
    if (!header) throw new UnauthorizedException('Missing Authorization header');
    const parts = String(header).split(' ');
    const token = parts.length > 1 ? parts[1] : parts[0];
    if (!token) throw new UnauthorizedException('Missing bearer token');

    let payload: { sub?: string; admin?: boolean; type?: string; sid?: unknown; rti?: unknown };
    try {
      payload = this.verifyAccessToken<typeof payload>(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
    // Other kinds of token (the refresh token, a CanaQuiz guest token) share the platform's secret
    // family, so only an ALLOWLIST of the access kind keeps them from standing in for an access token.
    if (!isAccessTokenType(payload.type)) throw new UnauthorizedException('Not an access token');
    if (!payload.sub) throw new UnauthorizedException('Token carries no subject');
    // BEFORE the session's liveness: a suspension ends the sessions, and the answer a suspended
    // person must read is the 403 that keeps their identity, not the 401 of an ended session.
    await this.refuseIfSuspended(payload.sub, 'session route');
    const session = await this.sessionOfToken({
      sub: payload.sub,
      sid: payload.sid,
      rti: payload.rti,
    });
    if (session.state === 'ended') throw new UnauthorizedException('Session has ended');
    return { userId: payload.sub, isAdmin: !!payload.admin };
  }

  /**
   * The refresh credential this request presents, by whichever transport its platform can use.
   *
   * The choice is made from the caller's `Origin` - a fact already in hand - and never by trying the
   * cookie and reading the failure. A client whose engine cannot keep a third-party cookie sends the
   * credential in {@link REFRESH_HEADER} instead; everyone else sends the cookie, and for them the
   * header is not even consulted, so presenting one cannot become a way around the cookie.
   */
  /**
   * Whether THIS request's client carries its refresh credential itself, from the two facts that
   * decide it: the caller's origin, and whether this deployment can issue a cookie a third-party
   * context accepts.
   *
   * The second is `!allowInsecureCookies` - the same flag `setRefreshCookie` reads to choose between
   * `SameSite=None; Secure` and `SameSite=Lax`. It is spelled ONCE, here, because five call sites
   * each re-deriving it is five chances for one of them to keep the old answer.
   */
  private carriesOwnRefreshCredential(origin: string | undefined): boolean {
    return usesBodyRefreshTransport(origin, !this.allowInsecureCookies);
  }

  private presentedRefreshToken(req: Request): string | undefined {
    const cookie = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (!this.carriesOwnRefreshCredential(req.get('origin'))) return cookie;

    // The header is authoritative when it is there, because a client that sends one is carrying its
    // own copy and rotating it - the cookie beside it, if any, is a value it stopped maintaining.
    const carried = req.get(REFRESH_HEADER);
    if (carried && carried.length > 0) return carried;

    // No header from an origin that could have sent one means a client that predates this transport.
    // `tauri://localhost` is not only iOS: the Linux AppImage and macOS share it, and on those the
    // cookie may work perfectly. Refusing it here would log those users out on a deploy, so the
    // cookie is still read - and this is the whole of the shim, recorded with its removal condition
    // in `docs/wiki/legacy-compatibility.md`.
    return cookie;
  }

  /**
   * The `sid` AND `jti` of the presented refresh credential, if one is present, parsable and carries
   * both. Never throws. The `jti` says WHICH rotation of the session it is; only a caller that must
   * hold the current one (a restore-key registration) reads it.
   */
  private currentRefreshCredential(req: Request): { sid: string; jti: string } | null {
    const cookie = this.presentedRefreshToken(req);
    if (!cookie) return null;
    try {
      const payload = jwt.verify(cookie, this.jwtSecret, {
        algorithms: ['HS256'],
      }) as RefreshClaims;
      if (payload.type !== 'refresh' || !payload.sid || !payload.jti) return null;
      return { sid: payload.sid, jti: payload.jti };
    } catch {
      return null;
    }
  }

  /**
   * What a logout does, decided from the credential it carries. `sessionId` is the session to revoke
   * (`null`: revoke nothing); `clearCookie` is whether the response may expire the refresh cookie.
   *
   * A CARRIED header from the app (Android WebView origin or a body-transport origin) is the ONLY
   * credential read: a parked sign-out is retried with the credential of the session that signed
   * out, and the cookie beside it, if any, belongs to whoever is signed in NOW. So a header that
   * does not verify (expired, secret rotated) revokes NOTHING and never falls back to the cookie,
   * and the cookie is expired only when it is that same session's (or names none). Everyone else,
   * and an app request with no header, keep the cookie path.
   */
  private logoutDecision(req: Request): { sessionId: string | null; clearCookie: boolean } {
    const origin = req.get('origin') ?? '';
    const carried = req.get(REFRESH_HEADER);
    const fromApp =
      ANDROID_APP_ORIGINS.includes(origin) || this.carriesOwnRefreshCredential(origin);
    if (!carried || !fromApp) {
      return { sessionId: this.currentSessionId(req), clearCookie: true };
    }
    this.logger.debug(`[AUTH] logout: credential carried in the header from ${origin}`);
    let sid: string | null = null;
    try {
      const payload = jwt.verify(carried, this.jwtSecret, {
        algorithms: ['HS256'],
      }) as RefreshClaims;
      if (payload.type === 'refresh' && payload.sid) sid = payload.sid;
    } catch {
      sid = null;
    }
    if (!sid) {
      this.logger.warn(
        '[AUTH] logout: the carried credential did not verify - nothing revoked, the cookie is left alone'
      );
      return { sessionId: null, clearCookie: false };
    }
    let cookieSid: string | null = null;
    const cookie = req.cookies?.[REFRESH_COOKIE] as string | undefined;
    if (cookie) {
      try {
        cookieSid =
          (jwt.verify(cookie, this.jwtSecret, { algorithms: ['HS256'] }) as RefreshClaims).sid ??
          null;
      } catch {
        cookieSid = null;
      }
    }
    const clearCookie = cookieSid === null || cookieSid === sid;
    if (!clearCookie) {
      this.logger.debug(
        '[AUTH] logout: the cookie belongs to another session - revoking the carried one only'
      );
    }
    return { sessionId: sid, clearCookie };
  }

  /** Reads the `sid` of the presented refresh credential, if one is present and parsable. Never throws. */
  private currentSessionId(req: Request): string | null {
    const cookie = this.presentedRefreshToken(req);
    if (!cookie) return null;
    try {
      const payload = jwt.verify(cookie, this.jwtSecret, {
        algorithms: ['HS256'],
      }) as RefreshClaims;
      return payload.type === 'refresh' ? (payload.sid ?? null) : null;
    } catch {
      return null;
    }
  }

  /**
   * Clears the refresh cookie.
   *
   * The attributes MUST match the ones it was set with, or the browser keeps the cookie - which is
   * why this reads the same {@link allowInsecureCookies} and not a second copy of the decision.
   */
  private clearRefreshCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE, {
      httpOnly: true,
      secure: !this.allowInsecureCookies,
      sameSite: this.allowInsecureCookies ? 'lax' : 'none',
      path: '/api/auth',
    });
  }

  // ─── OIDC callback (Authentik) ─────────────────────────────────────────────
  // The frontend redirects the user to Authentik, which redirects back with a
  // `code`.  The frontend then POSTs that code here so we can exchange it for
  // tokens server-side (keeping the client_secret safe).
  /** Exchanges an Authentik authorization code for internal JWT tokens and upserts the local user. */
  @Post('oidc/callback')
  @HttpCode(200)
  async oidcCallback(
    @Body() body: OidcCallbackBodyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<
    IssuedSession & {
      /**
       * MiConnect's id_token, handed on for ONE use: the `id_token_hint` the client's sign-out sends
       * to MiConnect's end-session, which refuses a return address without it. It authenticates
       * nothing here or there (docs/wiki/infrastructure/authentik.md, "Rules in force").
       */
      id_token?: string;
      /**
       * Whether THIS sign-in came through the Alumni SAML source (claim `signin_via_alumni`): the
       * passing leave ends on Alumnforce's single logout instead of the CAS logout for such a
       * sign-in. Handed on for the client to keep, stored nowhere here; ABSENT when MiConnect did
       * not say (accused as `[SIGNIN_SOURCE_UNKNOWN]`), which the client treats as the CAS case.
       */
      signin_via_alumni?: boolean;
      /**
       * The account's SCHOOL address (claim `school_mail`), handed to the client for ONE use - it
       * prefills the mail client's sign-in on this device - and stored nowhere on the server, which
       * keeps only its class (`users.mailClass`, charter principle 1). Absent when MiConnect sent
       * none: an Alumni-created account, an address off the school domains, or a MiConnect whose
       * blueprint does not emit the claim yet (docs/wiki/mail-client-transport.md#eligibility).
       */
      school_mail?: string;
      /**
       * `true` when this sign-in was GRANTED `school_mail`, carried no school address, and the
       * account's stored class says so (`NO_SCHOOL_MAIL`): the account can NEVER have a school
       * address (not created by the CAS), so the client hides the Mail tab rather than offer a
       * sign-in the relay will refuse (mail-client D10, 2026-12-05). Absent otherwise - "not known"
       * stays the absence of both fields.
       */
      no_school_mail?: true;
    }
  > {
    const { code, redirect_uri, code_verifier, visitor } = body ?? {};
    if (!code) throw new BadRequestException('code is required');
    if (visitor !== undefined && typeof visitor !== 'boolean') {
      throw new BadRequestException('visitor must be a boolean');
    }
    if (!redirect_uri) throw new BadRequestException('redirect_uri is required');
    if (code_verifier !== undefined && typeof code_verifier !== 'string') {
      throw new BadRequestException('code_verifier must be a string');
    }
    if (visitor === true && isTauriWebviewOrigin(req.get('origin'))) {
      // The installed app is the person's own device and never offers the box: a passing session
      // asked from its origin is a client defect, refused rather than honoured (review of #4427).
      this.logger.warn(
        `[VISITOR] passing-computer sign-in refused from a native shell origin (${req.get('origin')})`
      );
      throw new BadRequestException('visitor is offered in a browser only');
    }
    if (!code_verifier) {
      // A sign-in with no proof that the caller started it (PKCE is mandatory since 2026-12-29: every
      // build the floor admits sends a verifier). Refused before MiConnect is asked anything.
      this.logger.warn(
        `OIDC callback without a PKCE verifier refused (origin=${req.get('origin') ?? 'none'})`
      );
      throw new BadRequestException({
        statusCode: 400,
        code: OIDC_CODE_VERIFIER_REQUIRED,
        message: 'code_verifier is required',
      });
    }

    if (!this.authentikBaseUrl || !this.authentikClientId || !this.authentikClientSecret) {
      throw new BadRequestException('Authentik OIDC is not configured on the server');
    }

    // 1. Exchange authorization code for tokens
    const tokenUrl = `${this.authentikBaseUrl}/application/o/token/`;
    const tokenRes = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri,
        client_id: this.authentikClientId,
        client_secret: this.authentikClientSecret,
        code_verifier,
      }),
    });

    if (!tokenRes.ok) {
      // The provider's answer is logged here and NOT handed to the caller: it describes the
      // provider's checks to whoever POSTed the code, and the client has nothing to do with it.
      const errText = await tokenRes.text().catch(() => '');
      const refusal = oidcTokenRefusal(tokenRes.status);
      this.logger.warn(
        `Authentik token exchange refused (${tokenRes.status}, ${refusal.code}): ${errText}`
      );
      throw new UnauthorizedException(refusal);
    }

    const tokenData = (await tokenRes.json()) as {
      access_token: string;
      id_token?: string;
      /** The scopes GRANTED, space-separated (RFC 6749 5.1; authentik always sends it). */
      scope?: string;
    };
    // Whether this sign-in was granted `school_mail`: an older client does not ask for it, and its
    // sign-in must leave the stored class alone rather than clear it (`MiconnectProfile.mailClass`).
    // Read from the token answer, measured on authentik 2026.8 (`test-school-mail-claim.py`).
    if (typeof tokenData.scope !== 'string') {
      this.logger.warn(
        'OIDC callback: the token answer carries no `scope` - the mail class is left as stored'
      );
    }
    const schoolMailGranted = (tokenData.scope ?? '').split(' ').includes('school_mail');

    // 2. Fetch user info from Authentik
    const userinfoUrl = `${this.authentikBaseUrl}/application/o/userinfo/`;
    const userinfoRes = await fetch(userinfoUrl, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });

    if (!userinfoRes.ok) {
      throw new UnauthorizedException('Failed to fetch user info from Authentik');
    }

    const userinfo = (await userinfoRes.json()) as {
      sub: string;
      name?: string;
      firstName?: string;
      lastName?: string;
    } & MiconnectClaims;

    if (!userinfo.sub) {
      throw new UnauthorizedException('Invalid userinfo response from Authentik');
    }
    // `users.id` IS the subject: refused before any account exists unless it is a mintable id.
    assertMintableUserId(userinfo.sub, this.logger, 'oidc-callback');

    // 3. Refuse an account whose erasure is still running. `users.id` IS the OIDC subject, so a
    // sign-in now would recreate the account under the same id, and the erasure's next pass would
    // then delete what the new account wrote. Once every job has completed the person may come back
    // and gets a new, empty account. Checked again once the session exists (step 5b), because a
    // deletion can commit between here and there.
    this.refuseDuringErasure(userinfo.sub, await this.accountErasure.erasureState(userinfo.sub));

    // 4. Upsert local user. A row that was read and is gone before its update was deleted by the
    // account's erasure (the one thing that deletes a user row): the answer is the erasure's
    // refusal, read again now, and the row is not re-created.
    const user = await this.usersService
      .findOrCreateFromOidc(
        userinfo.sub,
        userinfo.name || null,
        userinfo.firstName || null,
        userinfo.lastName || null,
        parseProfileClaims(
          userinfo,
          await this.usersService.readGrid(),
          userinfo.sub.slice(0, 8),
          schoolMailGranted
        )
      )
      .catch(async (err: unknown) => {
        if (!(err instanceof UserRowGoneError)) throw err;
        this.refuseDuringErasure(
          userinfo.sub,
          await this.accountErasure.erasureState(userinfo.sub)
        );
        this.logger.error(
          `[AUTH] sign-in refused: user=${userinfo.sub.slice(0, 8)} row deleted during the sign-in with no erasure recorded`
        );
        throw err;
      });

    await this.refuseDuringMaintenance(user);

    // 4b. Grant any cotisation a legacy estate recorded for them. On every sign-in, not just the
    // first: the claim terminates on durable state in social-service, so this is idempotent, and
    // a user who signed in before their association's list was loaded still gets their tag.
    await this.usersService.claimLegacyCotisations(user);

    // 5. Issue internal JWT pair, backed by a session row so the refresh can be revoked.
    const issued = await this.issueSession(user, req, res, visitor === true);

    if (!tokenData.id_token) {
      // An `openid` exchange always carries one, so its absence is a provider misconfiguration - and
      // this user's sign-out will leave their MiConnect session alive.
      this.logger.warn(
        'OIDC callback: Authentik returned no id_token - the sign-out cannot end MiConnect'
      );
    }

    // The address leaves with this answer and is kept nowhere here; only its class was stored, by
    // the upsert above. HANDED OUT ONLY FOR A CLASS THAT IS STORED: the relay admits on the column,
    // so an address the client would prefill for a class the database refused is a mail tab that
    // opens and is then refused. Logged by class, never by value.
    const claimed = schoolMailGranted ? readSchoolMail(userinfo.school_mail) : null;
    const schoolMail = claimed && user.mailClass === claimed.mailClass ? claimed : null;
    if (claimed && !schoolMail) {
      this.logger.warn(
        `[AUTH] sign-in user=${userinfo.sub.slice(0, 8)}: class ${claimed.mailClass} not stored - the school address is not handed out`
      );
    }
    // The third state, handed out on the same rule: only once it is STORED (the upsert's returned
    // row), so the client never hides a tab the column does not hide.
    const noSchoolMail = schoolMailGranted && !claimed && user.mailClass === NO_SCHOOL_MAIL;
    this.logger.debug(
      `[AUTH] sign-in user=${userinfo.sub.slice(0, 8)} mail scope=${schoolMailGranted ? 'granted' : 'not granted'} class=${schoolMail?.mailClass ?? (noSchoolMail ? NO_SCHOOL_MAIL : 'not handed')}`
    );

    const viaAlumni = readSignInViaAlumni(userinfo, userinfo.sub.slice(0, 8));
    return {
      ...issued,
      ...(tokenData.id_token ? { id_token: tokenData.id_token } : {}),
      ...(viaAlumni === null ? {} : { signin_via_alumni: viaAlumni }),
      ...(schoolMail ? { school_mail: schoolMail.address } : {}),
      ...(noSchoolMail ? { no_school_mail: true as const } : {}),
    };
  }

  /** Refuses a non-admin sign-in while the platform is in maintenance (503 `MAINTENANCE`). */
  private async refuseDuringMaintenance(user: User): Promise<void> {
    const platformConfig = await this.platformService.getConfig();
    if (this.platformService.isAccessBlockedByMaintenance(platformConfig, !!user.admin)) {
      throw new ServiceUnavailableException(maintenanceRefusal(platformConfig));
    }
  }

  /**
   * MINTS A SESSION FOR AN ACCOUNT ALREADY PROVEN - the one sequence the MiConnect callback and a
   * restore share, so the two can never drift (docs/wiki/account-restore.md).
   *
   * The access token, the session row, the erasure check that only the row can close, the cookie for
   * everyone and the body copy for the clients that carry their own credential.
   */
  private async issueSession(
    user: User,
    req: Request,
    res: Response,
    visitor = false
  ): Promise<IssuedSession> {
    // A SUSPENDED ACCOUNT MINTS NOTHING: this is the one sequence the MiConnect callback and a restore
    // share, so the refusal is made once, before any session row exists.
    await this.refuseIfSuspended(user.id, 'sign-in');
    this.assertCanSignAccessToken('sign-in');
    // The session first: the access token names it (`sid`), so what it registers is bound to this
    // login.
    const session = await this.authSessions.create(user.id, this.clientInfo(req), { visitor });
    // The admin flag is read AFTER the session exists, never taken from the row read before it: a
    // role change that commits after that earlier read either lands before this read (and is read
    // here) or after the session exists (and the sessions it ends include this one).
    const admin = await this.usersService.isUserAdmin(user.id);
    if (admin !== !!user.admin) {
      this.logger.log(
        `[AUTH] admin flag changed during the sign-in user=${user.id.slice(0, 8)} admin=${admin}`
      );
    }
    const access_token = this.signAccessToken(user.id, admin, session.sessionId, session.tokenId);
    const refresh_token = this.signRefreshToken(
      user.id,
      session.sessionId,
      session.tokenId,
      visitor ? session.expiresAt : null
    );

    // The race the check before the mint cannot close: a `DELETE /users/me` that committed after it.
    // Under the erasure's per-subject lock, so it is either seen here (and what this sign-in wrote is
    // erased again) or it runs after, deletes this session itself, and covers the access token with
    // its final pass. The tokens are only returned once this has passed.
    this.refuseDuringErasure(user.id, await this.accountErasure.confirmAfterSignIn(user.id));

    // The cookie is set for EVERY client, including the ones that will drop it: it is unreadable by
    // the page's own JavaScript, so it stays the preferred transport wherever it survives - and
    // `tauri://localhost` covers desktop builds where it may well survive. The body copy is added
    // only for origins whose engine can refuse the cookie, and only they are told to carry it.
    this.setRefreshCookie(res, refresh_token, visitor);
    const bodyTransport = this.carriesOwnRefreshCredential(req.get('origin'));
    if (bodyTransport) {
      this.logger.debug(
        `Session issued: credential also returned in the body (origin=${req.get('origin')} may not keep a third-party cookie)`
      );
    }
    return {
      access_token,
      ...(bodyTransport ? { refresh_token } : {}),
      ...avatarTokenField(session.sessionId),
      user: {
        id: user.id,
        displayName: user.displayName || '',
        firstName: user.firstName || '',
        lastName: user.lastName || '',
        promo: user.promo ?? null,
        bio: user.bio ?? null,
        admin,
      },
      ...(visitor ? { visitor: true as const } : {}),
    };
  }

  /**
   * THE BODY OF A SUSPENSION REFUSAL (`ACCOUNT_SUSPENDED`, a 403): the code the client branches on,
   * the date and the reason the person is shown. A 403, never a 401: a client logs out on a 401 and
   * keeps its stored identity on this one, so the lift needs no re-enrolment
   * (docs/wiki/services/account-suspension.md). `/api/auth/verify` answers the same code with no
   * date or reason (nginx replaces that body, `@api_error_403`); the client reads them from the
   * refresh, which answers THIS body.
   */
  private suspensionRefusal(suspension: Suspension): ForbiddenException {
    return new ForbiddenException({
      statusCode: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account is suspended',
      suspendedAt: suspension.suspendedAt.toISOString(),
      reason: suspension.reason,
    });
  }

  /**
   * Refuses (403 `ACCOUNT_SUSPENDED`) an account a platform admin suspended: the sign-in, the
   * restore and the refresh ask it, before they mint or rotate anything. One primary-key read.
   */
  private async refuseIfSuspended(userId: string, door: string): Promise<void> {
    const suspension = await this.suspensions.suspensionOf(userId);
    if (suspension === null) return;
    this.saySuspended(userId, door, suspension.suspendedAt);
    throw this.suspensionRefusal(suspension);
  }

  /**
   * Says a suspended account's refusal at `warn` ONCE per suspension and process, then at `debug`. The
   * memory is keyed by the suspension's own `suspendedAt`, so a LIFT followed by a new suspension is a
   * new key and is said again, with no coupling to the lift route (a different controller).
   */
  private saySuspended(userId: string, door: string, since: Date): void {
    const line = `[SUSPENSION] ${door} refused: user=${userId.slice(0, 8)} is suspended`;
    const key = `${userId}@${since.getTime()}`;
    if (this.suspendedSaid.has(key)) {
      this.logger.debug(`${line} (said once)`);
      return;
    }
    if (this.suspendedSaid.size >= ENDED_SESSIONS_SAID_CAP) {
      const oldest = this.suspendedSaid.values().next().value;
      if (oldest !== undefined) this.suspendedSaid.delete(oldest);
    }
    this.suspendedSaid.add(key);
    this.logger.warn(`${line} - said once per suspension`);
  }

  /**
   * Refuses a sign-in while the account's erasure is not finished. `blocked` (a permanent failure,
   * which a retry has not been shown to fix) sends the person to a human rather than telling them to
   * wait. Two codes because the client renders two different messages.
   */
  private refuseDuringErasure(subject: string, erasure: ErasureState): void {
    if (erasure === 'none') return;
    this.logger.warn(
      `[AUTH] sign-in refused: account erasure ${erasure} user=${subject.slice(0, 8)}`
    );
    throw new ForbiddenException(
      erasure === 'blocked'
        ? {
            code: 'ACCOUNT_ERASURE_BLOCKED',
            message: 'The deletion of this account is stuck. Contact bureau@rootz-emse.fr.',
          }
        : {
            code: 'ACCOUNT_ERASURE_PENDING',
            message: 'This account is being deleted. Try again in an hour.',
          }
    );
  }

  // ─── Token refresh ─────────────────────────────────────────────────────────
  /**
   * Rotates the refresh cookie against its stored session and returns a new
   * short-lived access token.
   *
   * The signature alone is not enough to be let in: the token also has to name
   * a live session AND be the one that session currently expects. That second
   * condition is the whole point - it is what makes `logout`, "sign out this
   * device" and replay detection possible.
   */
  @Post('refresh')
  @HttpCode(200)
  async refreshToken(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Query('clientVersion') clientVersion?: string,
    @Query(REFRESH_RECEIPT_PARAM) receipt?: string,
    @Query(REFRESH_HELD_PARAM) held?: string
  ): Promise<RefreshedSession> {
    const refresh_token = this.presentedRefreshToken(req);
    if (!refresh_token) {
      // THIS 401 HAS TWO CAUSES AND CANNOT ITSELF TELL THEM APART, so the line carries the
      // evidence that does. A person who really is signed out sends no cookie - and so does a
      // WebView whose jar refused to STORE the `Set-Cookie`, because a native shell's refresh
      // cookie is third-party by construction: the document is `tauri://localhost`, the cookie is
      // `canari.emse.fr`. Android blocks that by default and needs one explicit opt-in
      // (`setAcceptThirdPartyCookies`, `MainActivity.kt`); WKWebView blocks it too and exposes NO
      // equivalent API, so iOS is the platform where this branch is expected to lie about why.
      // The cookie LIST is the discriminator: a client that holds a session still presents its
      // other cookies, a jar that dropped the whole third-party set presents none.
      // SINCE THE HEADER TRANSPORT SHIPPED THERE IS A THIRD CAUSE, and it is the only one that is a
      // defect: a client that is supposed to carry its own credential, whose store came back empty.
      // No field above separates it from the second, because a client with an empty store correctly
      // sends no header at all - "old client, has not updated yet" and "the write to disk failed"
      // look identical here. `client=` is what tells them apart, which is why it is stated rather
      // than inferred: measured 2026-08-27, every iOS device on prod was on 0.14.5, the build BEFORE
      // the transport existed, so every one of those lines was expected and none was worth chasing.
      // `unstated` means a client older than this parameter, which is the same answer.
      const cookieNames = Object.keys((req.cookies ?? {}) as Record<string, unknown>);
      const origin = req.get('origin') ?? 'none';
      // Three states, and the third is why this is not a boolean: an origin that keeps its cookie
      // has its header IGNORED by policy, so "present" there means nothing went wrong. `empty` is
      // the only one that accuses - a body-transport client that sent the header with nothing in it.
      const headerState = !req.get(REFRESH_HEADER)
        ? 'absent'
        : this.carriesOwnRefreshCredential(origin)
          ? 'empty'
          : 'ignored';
      const detail =
        `no ${REFRESH_COOKIE} cookie. cookies=[${cookieNames.join(',')}] ` +
        `${REFRESH_HEADER}=${headerState} ` +
        `client=${clientVersion?.trim() || 'unstated'} origin=${origin} ` +
        `ua=${req.get('user-agent') ?? 'none'}`;
      const heldUser = held === REFRESH_HELD_VALUE;
      if (TAURI_WEBVIEW_ORIGINS.includes(origin as (typeof TAURI_WEBVIEW_ORIGINS)[number])) {
        // A native shell reaching here is not an anonymous visitor: the app only asks for a
        // refresh once it believes it has a session, so the cookie was expected to be there.
        // A build that PREDATES the launch guard (1.8.6-alpha.1) asks at every signed-out cold start
        // by design and cannot be fixed from here: its refusal is expected, so it is a debug line
        // (isPreGuardNativeRefresh). A current build reaching here is the defect, and stays a WARN.
        if (isPreGuardNativeRefresh(origin, clientVersion)) {
          this.logger.debug(
            `Refresh refused for a native app older than the launch guard (expected): ${detail}`
          );
        } else {
          this.logger.warn(`Refresh refused for the NATIVE app: ${detail}`);
        }
      } else if (heldUser) {
        // The browser believed it was signed in, so this ends in a sign-out. The causes it cannot
        // separate: the cookie aged out (idle past the session's 30 days), was cleared by the user, or
        // was not sent by an engine whose profile still holds it (KILL-2, relaunch after a hard kill).
        this.logger.warn(
          `Refresh refused for a client that held a signed-in user: ${detail} ` +
            `ip=${this.clientInfo(req).ip ?? 'unknown'}`
        );
      } else {
        // Every anonymous first page load asks once and legitimately has nothing. Debug, or the
        // log becomes a census of visitors and stops being read at all.
        this.logger.debug(`Refresh refused: ${detail}`);
      }
      this.clearRefreshCookie(res);
      throw new UnauthorizedException('No refresh token - please log in again');
    }

    let payload: RefreshClaims;
    try {
      payload = jwt.verify(refresh_token, this.jwtSecret, {
        algorithms: ['HS256'],
      }) as RefreshClaims;
    } catch (err) {
      // Every refusal below ends in a sign-out, so each one says which it was: a silent 401 here
      // was indistinguishable, in the log, from the session row being gone (2026-09-28).
      this.logger.warn(
        `Refresh refused: the token does not verify (${err instanceof Error ? err.name : typeof err})`
      );
      this.clearRefreshCookie(res);
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (payload.type !== 'refresh') {
      this.logger.warn(`Refresh refused: token type is '${String(payload.type)}', not 'refresh'`);
      this.clearRefreshCookie(res);
      throw new UnauthorizedException('Invalid token type');
    }

    // A SUSPENDED ACCOUNT IS ANSWERED A 403, BEFORE the rotation: the session is not touched, no
    // cookie is cleared, and the client keeps its stored identity (design point 3). It also carries
    // the date and the reason the verify route's edge body cannot.
    await this.refuseIfSuspended(payload.sub, 'refresh');

    // Look up the user to get current admin status
    const user = await this.usersService.findOne(payload.sub).catch(() => null);
    const isAdmin = !!user?.admin;

    const platformConfig = await this.platformService.getConfig();
    if (this.platformService.isAccessBlockedByMaintenance(platformConfig, isAdmin)) {
      // Do NOT touch the session here: maintenance is a temporary refusal, and
      // consuming the rotation would sign the user out of a healthy session. Nor the COOKIE: it
      // was cleared here from the day maintenance mode was added (no reason recorded), which sent
      // every web and Android user to login once the maintenance ended and left their session row
      // orphaned - the client's maintenance screen promised a session it had just been told to drop.
      throw new ServiceUnavailableException(maintenanceRefusal(platformConfig));
    }

    const client = this.clientInfo(req);
    const sessionId = payload.sid;

    // A refresh token with no session is a token issued before WP-SESS-2. It used to be adopted
    // into a fresh session so the release would not sign everyone out; that window was one refresh
    // TTL wide and closed on 2026-08-12, so such a token is now expired by its own `exp` and cannot
    // reach this line. The branch is gone rather than kept as insurance: it MINTED a session for a
    // token nothing had verified against a row, which is precisely the property this table exists
    // to remove.
    if (!sessionId || !payload.jti) {
      this.clearRefreshCookie(res);
      this.logger.warn('Refresh token carries no session - refusing rather than adopting it');
      throw new UnauthorizedException('Session revoked or expired - please log in again');
    }

    // WHAT THE CLIENT DECLARES is a label on the answer and replay lines, never a rule: since
    // 2026-12-06 one rule judges the previous token for every client (`RefreshProtocol`), and the
    // label says whether a line came from an old web tab or an old native build.
    const protocol = refreshProtocolOf(receipt);
    this.assertCanSignAccessToken('refresh');
    const result = await this.authSessions.rotate(sessionId, payload.jti, protocol, client, {
      userId: payload.sub,
      issuedAt: typeof payload.iat === 'number' ? new Date(payload.iat * 1000) : null,
    });
    if (result.status === 'device-revoked') {
      // A CODE, NOT A SENTENCE: the device answers this refusal with a full local reset instead of
      // a sign-out that keeps its stores, and it may only branch on a typed field. `statusCode`
      // keeps Nest's envelope, so a client older than the code reads the 401 it always read.
      // AND IT NAMES THE DEVICE AND THE ACCOUNT, so a client resets only when both are its own.
      this.clearRefreshCookie(res);
      throw new UnauthorizedException({
        statusCode: 401,
        ...refusalBody(
          RefusalCode.DEVICE_REVOKED_BY_OWNER,
          'This device was revoked by its owner - its session has ended',
          { userId: result.userId, deviceId: result.deviceId }
        ),
      });
    }
    if (result.status === 'replayed' || result.status === 'unknown') {
      this.clearRefreshCookie(res);
      throw new UnauthorizedException(
        result.status === 'replayed'
          ? 'Refresh token reused - session revoked, please log in again'
          : 'Session revoked or expired - please log in again'
      );
    }
    const nextTokenId = result.tokenId;
    // A PASSING SESSION IS WHAT THE ROW SAYS, never what the presented token claims (review of #4427):
    // a token an older release signed carries no `vis`, and the next one is re-derived from durable
    // state - the flag and the deadline the rotating UPDATE kept and returned.
    const visitor = result.visitor;
    if (visitor && payload.vis !== true) {
      this.logger.log(
        `[VISITOR] refresh sid=${sessionId}: a passing session presented a token with no vis claim ` +
          `(signed by an earlier release) - its deadline is re-derived from the row`
      );
    }

    const access_token = this.signAccessToken(payload.sub, isAdmin, sessionId, nextTokenId);
    const new_refresh = this.signRefreshToken(
      payload.sub,
      sessionId,
      nextTokenId,
      visitor ? result.expiresAt : null
    );

    // Rotate on BOTH transports the caller can hold, for the reason above. From the first use of the
    // access token minted here the old value reads as a replay that revokes the row - so a client
    // carrying its own copy must persist the new one before it publishes that access token.
    this.setRefreshCookie(res, new_refresh, visitor);
    if (this.carriesOwnRefreshCredential(req.get('origin'))) {
      return {
        access_token,
        refresh_token: new_refresh,
        ...avatarTokenField(sessionId),
        ...(visitor ? { visitor: true as const } : {}),
      };
    }

    return {
      access_token,
      ...avatarTokenField(sessionId),
      ...(visitor ? { visitor: true as const } : {}),
    };
  }

  // ─── Logout ────────────────────────────────────────────────────────────────
  /**
   * Destroys the session behind the refresh cookie, then clears the cookie.
   *
   * Deleting the row is the part that revokes anything: clearing a cookie only
   * asks the browser in front of us to forget a credential that would still
   * have worked for another thirty days anywhere else.
   */
  @Post('logout')
  @HttpCode(200)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<{ ok: true }> {
    const { sessionId, clearCookie } = this.logoutDecision(req);
    if (sessionId) await this.authSessions.revoke(sessionId);
    if (clearCookie) this.clearRefreshCookie(res);
    return { ok: true };
  }

  // ─── Restore keys (Android Restore Credentials, WP-RESTORE-1) ──────────────
  // docs/wiki/account-restore.md. A restore key is bound to the session that registered it and a
  // restore MOVES that session to the new phone: it never adds one.

  /** 503 `RESTORE_UNAVAILABLE` when this estate has no signing fingerprint configured. */
  private requireRestoreAvailable(): void {
    if (!this.restoreCredentials.available) {
      throw new ServiceUnavailableException(
        restoreRefusal('RESTORE_UNAVAILABLE', 'Account restore is not configured on this server')
      );
    }
  }

  /**
   * The caller's user and LIVE session, for the two registration routes - identified as
   * `PUT sessions/current/device` identifies it, refused unless the request comes from the Android
   * app (see {@link ANDROID_APP_ORIGINS}), AND refused unless the refresh credential presented is the
   * session's CURRENT one. That last condition is what stops a thief holding a stale copy of the
   * credential from planting a key without rotating it - the rotation's fork detection would never
   * see them (docs/wiki/account-restore.md, threat model).
   */
  private async restoreRegistrationCaller(
    req: Request
  ): Promise<{ userId: string; sessionId: string; tokenId: string }> {
    const { userId } = await this.requireAccessToken(req);
    const origin = req.get('origin') ?? '';
    if (!ANDROID_APP_ORIGINS.includes(origin)) {
      this.logger.warn(
        `[RESTORE] registration refused user=${userId}: origin=${origin || 'none'} is not the Android app`
      );
      throw new ForbiddenException(
        restoreRefusal('RESTORE_ORIGIN_REFUSED', 'Restore keys are registered by the Android app')
      );
    }
    const presented = this.currentRefreshCredential(req);
    if (
      !presented ||
      !(await this.restoreCredentials.isLiveSessionOf(
        userId,
        presented.sid,
        new Date(),
        presented.jti
      ))
    ) {
      this.logger.warn(
        `[RESTORE] registration refused user=${userId}: no live session, or not its current credential`
      );
      throw new NotFoundException(restoreRefusal('RESTORE_NO_SESSION', 'No live session'));
    }
    return { userId, sessionId: presented.sid, tokenId: presented.jti };
  }

  /**
   * Creation options for the restore key of the calling session, and the id of the key it holds
   * now. The client asks at EVERY start and re-registers unless that id is the one it registered
   * itself, so a key planted by anybody else is evicted at the owner's next start. The accepted
   * origins ride along (`origins`): the client compares its own signing origin with them and mints
   * no key this estate would refuse.
   */
  @Post('restore/registration/options')
  @HttpCode(200)
  @UseGuards(AccountThrottlerGuard)
  @Throttle({ default: { limit: RESTORE_REGISTER_LIMIT_PER_MINUTE, ttl: 60_000 } })
  async restoreRegistrationOptions(@Req() req: Request): Promise<{
    options: unknown;
    registeredCredentialId: string | null;
    origins: string[];
  }> {
    this.requireRestoreAvailable();
    const { sessionId } = await this.restoreRegistrationCaller(req);
    return {
      options: await this.restoreCredentials.registrationOptions(sessionId, new Date()),
      registeredCredentialId: await this.restoreCredentials.registeredKeyOf(sessionId),
      origins: this.restoreCredentials.allowedOrigins(),
    };
  }

  /** Verifies and stores the restore key of the calling session (replacing its previous one). */
  @Post('restore/registration')
  @HttpCode(200)
  @UseGuards(AccountThrottlerGuard)
  @Throttle({ default: { limit: RESTORE_REGISTER_LIMIT_PER_MINUTE, ttl: 60_000 } })
  async restoreRegistration(
    @Req() req: Request,
    @Body() body: RestoreRegistrationBodyDto
  ): Promise<{ registered: true; credentialId: string }> {
    this.requireRestoreAvailable();
    const { userId, sessionId, tokenId } = await this.restoreRegistrationCaller(req);
    const previous = body?.previousCredentialId;
    if (
      !body?.response ||
      typeof body.response !== 'object' ||
      typeof body.cloudBackup !== 'boolean' ||
      (previous !== undefined && previous !== null && typeof previous !== 'string')
    ) {
      throw new BadRequestException('response and cloudBackup are required');
    }
    const result = await this.restoreCredentials.register(
      userId,
      sessionId,
      tokenId,
      body.response as RegistrationResponseJSON,
      body.cloudBackup,
      new Date()
    );
    switch (result.status) {
      case 'registered':
        if (result.replaced !== null && result.replaced !== (previous ?? null)) {
          // The session held a key the client did not name. Two causes this end cannot separate:
          // somebody else holding this session's credentials planted it, or this install merely
          // lost its local record of its own key. The client tells them apart (its `held` id) and
          // accuses at error on its side; here it is a `warn` carrying both readings.
          this.logger.warn(
            `[RESTORE] replaced a key the client did not name user=${userId} sid=${sessionId} replaced=${result.replaced.slice(0, 8)} named=${typeof previous === 'string' ? previous.slice(0, 8) : 'none'} - planted by another holder of this session, or this install lost its record of it`
          );
        }
        return { registered: true, credentialId: result.credentialId };
      case 'no-session':
        throw new NotFoundException(restoreRefusal('RESTORE_NO_SESSION', 'No live session'));
      case 'taken':
        throw new ForbiddenException(
          restoreRefusal('RESTORE_KEY_TAKEN', 'This key belongs to another session')
        );
      case 'conflict':
        throw new ConflictException(
          restoreRefusal(
            'RESTORE_REGISTRATION_CONFLICT',
            'Another registration for this session committed first'
          )
        );
      case 'origin-refused':
        // A verdict on the BUILD, not on this request. A `1.8.0` client knows its signer and never
        // mints a key the options' `origins` exclude, so from it this means its origin read and
        // Credential Manager's disagree; a build before `1.8.0` records it (`ensureRestoreKey`).
        throw new ForbiddenException(
          restoreRefusal(
            'RESTORE_ORIGIN_NOT_ALLOWED',
            'This build of the app is not one this estate vouches for'
          )
        );
      case 'invalid':
        throw new BadRequestException(
          restoreRefusal('RESTORE_REGISTRATION_INVALID', 'The restore key did not verify')
        );
    }
  }

  /** Request options for an anonymous restore. Writes nothing. */
  @Post('restore/assertion/options')
  @HttpCode(200)
  @UseGuards(ClientIpThrottlerGuard)
  @Throttle({ default: { limit: RESTORE_ANONYMOUS_LIMIT_PER_MINUTE, ttl: 60_000 } })
  async restoreAssertionOptions(): Promise<unknown> {
    this.requireRestoreAvailable();
    return this.restoreCredentials.assertionOptions(new Date());
  }

  /**
   * Signs the new phone in from a restore key, ending the session the key was bound to.
   *
   * THE ORDER IS THE TRANSFER, and it never leaves the account with a session more than before:
   * 1. the signature is verified, writing nothing;
   * 2. the refusals a MiConnect sign-in owes (erasure, maintenance) - a refusal keeps the key, so a
   *    restore met by maintenance can be retried;
   * 3. the key, the challenge AND the old session go in ONE transaction (the service's `consume`);
   * 4. the new session is minted through the SAME {@link issueSession} as a MiConnect sign-in.
   * A failure at 4 leaves NO session (the old phone is signed out, the new one signs in through
   * MiConnect) - the failure mode the transfer can afford, where the reverse (revoking after the
   * mint) could leave two.
   */
  @Post('restore/assertion')
  @HttpCode(200)
  @UseGuards(ClientIpThrottlerGuard)
  @Throttle({ default: { limit: RESTORE_ANONYMOUS_LIMIT_PER_MINUTE, ttl: 60_000 } })
  async restoreAssertion(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: RestoreAssertionBodyDto
  ): Promise<IssuedSession> {
    this.requireRestoreAvailable();
    if (!body?.response || typeof body.response !== 'object') {
      throw new BadRequestException('response is required');
    }
    const verified = await this.restoreCredentials.verifyAssertion(
      body.response as AuthenticationResponseJSON,
      new Date()
    );
    if (verified.status === 'unknown') throw restoreKeyUnknown();
    if (verified.status === 'invalid') throw restoreAssertionInvalid();
    const { assertion } = verified;

    this.refuseDuringErasure(
      assertion.userId,
      await this.accountErasure.erasureState(assertion.userId)
    );
    const user = await this.usersService.findOne(assertion.userId);
    await this.refuseDuringMaintenance(user);
    // BEFORE `consume`: a refusal keeps the key and the old session, so a restore met by a suspension
    // can be retried once it is lifted (the sessions a suspension ended are gone either way).
    await this.refuseIfSuspended(assertion.userId, 'restore');

    const consumed = await this.restoreCredentials.consume(assertion);
    if (consumed.status === 'unknown') throw restoreKeyUnknown();
    if (consumed.status === 'invalid') throw restoreAssertionInvalid();

    try {
      const issued = await this.issueSession(user, req, res);
      this.logger.log(
        `[RESTORE] session moved to a restored phone user=${user.id} from sid=${assertion.sessionId}`
      );
      return issued;
    } catch (e) {
      // The old session is already gone with the key: the account now holds NO session from this
      // transfer, never two. The user signs in through MiConnect on the new phone.
      this.logger.error(
        `[RESTORE] the new session could not be minted user=${user.id} after the old sid=${assertion.sessionId} was revoked: ${e instanceof Error ? e.message : String(e)}`
      );
      throw e;
    }
  }

  // ─── Session management ────────────────────────────────────────────────────
  /** Lists the caller's live sessions, flagging the one this request came from. */
  @Get('sessions')
  async listSessions(@Req() req: Request): Promise<{ sessions: SessionDto[] }> {
    const { userId } = await this.requireAccessToken(req);
    const currentId = this.currentSessionId(req);
    const rows = await this.authSessions.listForUser(userId);
    return {
      sessions: rows.map((row) => ({
        id: row.id,
        current: row.id === currentId,
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        userAgent: row.userAgent,
        lastIp: row.lastIp,
        deviceId: row.deviceId,
        visitor: row.visitor,
      })),
    };
  }

  /**
   * Records which MLS device the calling session belongs to.
   *
   * This is the join between a login and a device, and it can only be written
   * here: the session is opened by the OIDC callback, long before the client
   * has unlocked MLS and knows its own device id. The client calls this once
   * per app start, after unlock - deliberately NOT on the refresh path, which
   * is the cold-start critical section and must not grow a round trip so a
   * settings panel can draw one row instead of two.
   *
   * A 404 means the session behind the cookie is gone, which the client
   * reports and does not retry: its next request is answered with a 401 anyway.
   * A 409 is a binding a passing computer forbids, its reason typed in `code`
   * (a `BindOutcome`) so the client acts on the reason, never on prose:
   * `device-retiring` (reset the device and enrol a new one),
   * `device-held-durably` and `passing-device-fixed` (review of #4427).
   */
  @Put('sessions/current/device')
  @HttpCode(200)
  async bindCurrentSessionDevice(
    @Req() req: Request,
    @Body() body: BindDeviceBodyDto
  ): Promise<{ bound: true }> {
    const { userId } = await this.requireAccessToken(req);
    const sessionId = this.currentSessionId(req);
    if (!sessionId) throw new UnauthorizedException('No session behind this request');
    if (typeof body?.deviceId !== 'string') throw new BadRequestException('deviceId is required');
    const outcome = await this.authSessions.bindDevice(userId, sessionId, body.deviceId);
    switch (outcome) {
      case 'bound':
        return { bound: true };
      case 'no-session':
      case 'unusable-device-id':
        throw new NotFoundException('No live session to bind');
      case 'device-retiring':
      case 'device-held-durably':
      case 'passing-device-fixed':
        this.logger.warn(`[VISITOR] device binding refused: ${outcome}`);
        throw new ConflictException({ code: outcome, message: 'Device binding refused' });
    }
  }

  /**
   * Revokes every session of the caller except the one making the request.
   *
   * Declared before `sessions/:id` on purpose - a parameterised route registered
   * first would swallow this path.
   */
  @Delete('sessions')
  @HttpCode(200)
  async revokeOtherSessions(@Req() req: Request): Promise<{ revoked: number }> {
    const { userId } = await this.requireAccessToken(req);
    const currentId = this.currentSessionId(req);
    const revoked = await this.authSessions.revokeOthers(userId, currentId);
    return { revoked };
  }

  /** Revokes one of the caller's sessions. Revoking the current one is a logout. */
  @Delete('sessions/:sessionId')
  @HttpCode(200)
  async revokeSession(
    @Param('sessionId') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<{ ok: boolean }> {
    const { userId } = await this.requireAccessToken(req);
    // Scoped to the caller: a session id is an identifier, never an authorization.
    const ok = await this.authSessions.revokeOwned(userId, id);
    if (ok && this.currentSessionId(req) === id) {
      this.clearRefreshCookie(res);
    }
    return { ok };
  }

  // ─── Adminer (database admin UI, global admins only) ───────────────────────

  /**
   * Opens an Adminer session: a global admin, authenticated by their access token, is handed the
   * short signed cookie `/adminer/` requires (see {@link AdminerAccessService}). The role is read
   * from the DATABASE, not from the token's claim - the claim can be an hour old.
   *
   * A 404 where the route is not enabled, so a stack that does not offer it does not say that it
   * exists.
   */
  @Post('adminer-session')
  @HttpCode(200)
  async openAdminerSession(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<{ expiresInSeconds: number }> {
    if (!this.adminerAccess.enabled) throw new NotFoundException();
    const { userId } = await this.requireAccessToken(req);
    const user = await this.usersService.findOne(userId).catch(() => null);
    if (!user?.admin) {
      this.logger.warn(`adminer session refused: ${userId} is not a global admin`);
      throw new ForbiddenException('Global admin only');
    }
    res.cookie(ADMINER_COOKIE, this.adminerAccess.mint(userId), {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: ADMINER_COOKIE_PATH,
      maxAge: ADMINER_SESSION_SECONDS * 1000,
    });
    // An audit line, always: opening a door onto the database is the one thing here worth a trail.
    this.logger.warn(`adminer session opened by ${userId}`);
    return { expiresInSeconds: ADMINER_SESSION_SECONDS };
  }

  /**
   * nginx's `auth_request` for `/adminer/`: 200 when the cookie is a live session of a user who is
   * still a global admin, 401 otherwise - and nginx turns every 401 into a bare 404.
   */
  @Get('adminer-verify')
  async verifyAdminer(@Req() req: Request, @Res() res: Response) {
    const cookie = req.cookies?.[ADMINER_COOKIE] as string | undefined;
    const userId = await this.adminerAccess.verify(cookie);
    return res.status(userId ? 200 : 401).send();
  }

  // ─── Sign-in handoff to the MiConnect sites (docs/wiki/sessions.md) ─────────

  /**
   * Mints a one-time sign-in handoff towards a sibling site that signs in through MiConnect
   * ({@link HandoffService}): `{ aud, dest }` -> `{ url }`, the URL composed here from the closed
   * registry. Needs a LIVE access token (`requireAccessToken`, the session's liveness included), so
   * an ended Canari session mints nothing; the subject is the token's, never the body's.
   *
   * 404 `HANDOFF_NOT_OFFERED` where the estate holds no key, checked first so a stack without the
   * handoff does not say more than that.
   */
  @Post('handoff')
  @HttpCode(200)
  @UseGuards(AccountThrottlerGuard)
  @Throttle({ default: { limit: HANDOFF_MINT_LIMIT_PER_MINUTE, ttl: 60_000 } })
  async mintHandoff(@Req() req: Request, @Body() body: HandoffMintDto): Promise<HandoffMint> {
    this.handoff.assertOffered();
    // ONLY A LIVE SESSION MINTS: `requireAccessToken` refuses an ended or sid-less token.
    const { userId } = await this.requireAccessToken(req);
    return await this.handoff.mint(userId, body?.aud, body?.dest);
  }

  /**
   * Mints the single-use ticket a native socket sends INSTEAD of the access token in its URL
   * (`socket-ticket.ts`, docs/wiki/services/socket-ticket.md): bound to the caller's account and to
   * `/api/ws`, valid {@link SOCKET_TICKET_TTL_SECONDS} seconds, redeemed once by the chat gateway.
   * The device it carries is the one the CALLER names (any well-formed id): it keeps a ticket from
   * being used by accident on another socket, it is NOT a proof of which device asked. A LIVE session
   * only (`requireAccessToken`, which also refuses a suspended account). The ticket is a secret: it
   * is returned, never logged.
   */
  @Post('socket-ticket')
  @HttpCode(200)
  @UseGuards(AccountThrottlerGuard)
  @Throttle({ default: { limit: SOCKET_TICKET_LIMIT_PER_MINUTE, ttl: 60_000 } })
  async mintSocketTicket(
    @Req() req: Request,
    @Body() body: SocketTicketBodyDto
  ): Promise<{ ticket: string; expiresIn: number }> {
    const { userId } = await this.requireAccessToken(req);
    // No `sock` is the chat socket, as before the mail relay took tickets; an unknown one is a 400.
    const sock = body?.sock ?? 'ws';
    if (!isSocketTicketSocket(sock)) {
      this.logger.warn(`[WS-TICKET] refused user=${userId}: unknown socket`);
      throw new BadRequestException('Invalid sock');
    }
    if (sock === 'mail' || sock === 'call') {
      // The relay and the call socket have no device id: the ticket is bound to the account and to
      // that one socket alone.
      this.assertCanSignAccessToken('socket ticket');
      this.logger.debug(`[WS-TICKET] minted user=${userId} sock=${sock}`);
      return {
        ticket: signSocketTicket(
          this.accessKeys,
          this.jwtSecret,
          userId,
          undefined,
          Math.floor(Date.now() / 1000),
          undefined,
          sock
        ),
        expiresIn: SOCKET_TICKET_TTL_SECONDS,
      };
    }
    if (!isSocketDeviceId(body?.deviceId)) {
      this.logger.warn(
        `[WS-TICKET] refused user=${userId}: the device id is not one a socket accepts`
      );
      throw new BadRequestException('Invalid deviceId');
    }
    this.assertCanSignAccessToken('socket ticket');
    this.logger.debug(`[WS-TICKET] minted user=${userId} device=${body.deviceId}`);
    return {
      ticket: signSocketTicket(
        this.accessKeys,
        this.jwtSecret,
        userId,
        body.deviceId,
        Math.floor(Date.now() / 1000)
      ),
      expiresIn: SOCKET_TICKET_TTL_SECONDS,
    };
  }

  /**
   * The public keys a site verifies a handoff token with. Public and cacheable for five minutes;
   * a site refetches on an unknown `kid`, so a rotation needs no coordination beyond the deploy.
   */
  @Get('handoff/jwks')
  handoffJwks(@Res({ passthrough: true }) res: Response): { keys: HandoffPublicJwk[] } {
    const jwks = this.handoff.jwks();
    res.set('Cache-Control', 'public, max-age=60');
    return jwks;
  }

  // ─── Verify (used by nginx auth_request) ──────────────────────────────────
  /** Verifies the Bearer token and injects X-User-Id / X-Logged-In headers for nginx auth_request (GET). */
  @Get('verify')
  verifyStart(@Req() req: Request, @Res() res: Response) {
    // Returning the promise rather than discarding it: nothing else would ever
    // observe a rejection from `check`, and a test cannot await a void call.
    return this.check(req, res);
  }

  /** Verifies the Bearer token and injects X-User-Id / X-Logged-In headers for nginx auth_request (HEAD). */
  @Head('verify')
  verify(@Req() req: Request, @Res() res: Response) {
    return this.check(req, res);
  }

  private async check(req: Request, res: Response) {
    const rawHeaders = req.headers['authorization'];

    // Default: not authenticated - headers are always set so downstream services
    // receive a consistent shape regardless of whether a token was provided.
    res.set('X-User-Id', '');
    res.set('X-Logged-In', 'false');
    res.set('X-Global-Admin', 'false');
    res.set('X-Session-Id', '');

    // A SOCKET CREDENTIAL (cookie or `?ticket=`) IS READ ON EVERY REQUEST, WHATEVER HEADERS IT CARRIES:
    // the chat gateway and the call service take the identity ONLY from the cookie or the query, so a
    // junk `Authorization`, or a live bearer of ANOTHER account, must not hide a suspended account's
    // socket credential. Read ONLY to refuse a suspended account (nginx matches its locations on the
    // normalised URI, so the raw path proves nothing); it never identifies the caller.
    for (const socketToken of socketCredentialsOf(
      req.cookies as Record<string, string> | undefined,
      req.get('x-original-uri')
    )) {
      if (await this.answerSuspendedSocket(socketToken, res)) return;
    }

    if (!rawHeaders) {
      return res.status(200).send();
    }

    const parts = String(rawHeaders).split(' ');
    const token = parts.length > 1 ? parts[1] : parts[0];
    if (!token) {
      return res.status(200).send();
    }

    let payload: { sub: string; admin?: boolean; type?: string; sid?: unknown; rti?: unknown };
    try {
      payload = this.verifyAccessToken<typeof payload>(token);
    } catch {
      // Invalid/expired token - pass through as anonymous; the service decides
      // whether to reject the request.
      return res.status(200).send();
    }

    // Another kind of token (the refresh token, a CanaQuiz guest token) must never be spent as an
    // access token - a 30-day credential would get the reach of a 1-hour one. The ALLOWLIST decides.
    if (!isAccessTokenType(payload.type)) {
      return res.status(200).send();
    }

    // A SUSPENDED ACCOUNT IS REFUSED HERE, once, for every route behind nginx's `auth_request` (the
    // choke point of docs/wiki/services/account-suspension.md): a 403 that nginx turns into the
    // `ACCOUNT_SUSPENDED` body. BEFORE the session's liveness, because a suspension ends the
    // sessions and the person must read the 403, not the anonymous answer of an ended session.
    const suspension = await this.suspensions.suspensionOf(payload.sub);
    if (suspension !== null) {
      this.saySuspended(payload.sub, 'verify', suspension.suspendedAt);
      res.set('X-Account-Suspended', 'true');
      return res.status(403).json({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' });
    }

    // AN ACCESS TOKEN IS ONLY AS ALIVE AS THE SESSION IT WAS MINTED FOR - a sign-out, the owner
    // removing it from the device panel and "sign out the others" all end it at once. Every route
    // behind nginx's `auth_request` passes here, so the check is made here once, and an ended
    // session is answered the way an expired token is: anonymous, which each guarded route refuses
    // with a 401 - the answer that ends the client's session. One primary-key read, beside the
    // platform config this route already reads; the session's own deletion is what flips it.
    const session = await this.sessionOfToken(payload);
    if (session.state === 'ended') return res.status(200).send();

    const platformConfig = await this.platformService.getConfig();
    if (this.platformService.isAccessBlockedByMaintenance(platformConfig, !!payload.admin)) {
      res.set('X-Maintenance-Mode', 'true');
      return res.status(503).json(maintenanceRefusal(platformConfig));
    }

    res.set('X-User-Id', payload.sub);
    res.set('X-Logged-In', 'true');
    res.set('X-Global-Admin', payload.admin ? 'true' : 'false');
    // The session this access token was minted for - proven live above.
    res.set('X-Session-Id', session.sessionId);

    // Mint a per-minute HMAC token so backend services can verify the request
    // genuinely came through nginx (not from a compromised container).
    if (this.internalSecret) {
      const epochMinute = Math.floor(Date.now() / 60000);
      const hmac = createHmac('sha256', this.internalSecret)
        .update(`${payload.sub}:${epochMinute}`)
        .digest('hex');
      res.set('X-Internal-Token', hmac);
    }

    return res.status(200).send();
  }

  /**
   * The suspension refusal of a request that carries a socket-style credential (cookie or query) and
   * no `Authorization` header: the credential is verified as an access token and, when its subject is
   * suspended, the request is answered 403 (`ACCOUNT_SUSPENDED`, and `true` is returned). Anything else
   * about the credential (a bad signature, another kind of token) leaves the request anonymous - the
   * gateway and the call service decide on the token themselves, as they always did.
   *
   * A DATABASE ERROR FAILS CLOSED, LOGGED AT ERROR: it propagates, nginx's `auth_request` answers a
   * 5xx and the upgrade does not happen. Only a credential that VERIFIED reaches the read, so the
   * refused request is one that would have been admitted by a signature alone; answering anonymous
   * instead would let a suspended person's socket through exactly while the fact that refuses it is
   * unreadable. The header path fails the same way, and a client keeps its session on a 5xx (a 5xx is
   * not an answer, so nothing of the person's is lost, principle 2) and reconnects.
   */
  private async answerSuspendedSocket(token: string, res: Response): Promise<boolean> {
    let payload: { sub?: string; type?: string };
    try {
      // EXPIRY IS NOT CHECKED: this only names the subject to REFUSE, and the socket services accept a
      // token for 60 s past its expiry (their JWT leeway), so refusing an expired token of a suspended
      // account closes that window and harms nothing.
      payload = this.verifyAccessToken<typeof payload>(token, { ignoreExpiration: true });
    } catch {
      this.logger.debug(
        '[SUSPENSION] socket credential does not verify - left to the socket service'
      );
      return false;
    }
    // An access token, or the single-use ticket that stands in for it in the socket URL.
    if ((!isAccessTokenType(payload.type) && payload.type !== SOCKET_TICKET_TYPE) || !payload.sub)
      return false;
    let suspension: Awaited<ReturnType<AccountSuspensionService['suspensionOf']>>;
    try {
      suspension = await this.suspensions.suspensionOf(payload.sub);
    } catch (e) {
      this.logger.error(
        `[SUSPENSION] socket credential check FAILED, upgrade refused with a 5xx (fails closed): ${e instanceof Error ? e.message : String(e)}`
      );
      throw e;
    }
    if (suspension === null) return false;
    this.saySuspended(payload.sub, 'socket upgrade', suspension.suspendedAt);
    res.set('X-Account-Suspended', 'true');
    res.status(403).json({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' });
    return true;
  }

  /**
   * Whether the session an access token was minted for still exists for the token's subject - the
   * one liveness rule of every access token this service checks (`check`, `requireAccessToken`).
   *
   * - `live`: the token names a session that still exists.
   * - `ended`: it names one that does not - signed out, revoked, replaced or expired.
   * - `ended`, too, when it names NONE: the only issuer (`signAccessToken`) has written `sid` since
   *   2026-10-25 and a token lives one `ACCESS_TOKEN_TTL_SECONDS`, so a sid-less token is no client
   *   this service minted for any live session. The hour's acceptance kept for that deploy is gone.
   *
   * A database failure is NOT an answer and is not turned into one: it propagates, nginx's
   * `auth_request` then fails the request with a 5xx, and a client keeps its session on a 5xx.
   *
   * A token carrying `rti` (every one minted since migration 038) is also the proof that the refresh
   * token minted beside it was received - `isLive` records it, which ends the previous refresh token's
   * acceptance (`docs/wiki/sessions.md`). A token without it proves nothing, and is still live.
   */
  private async sessionOfToken(payload: {
    sub: string;
    sid?: unknown;
    rti?: unknown;
  }): Promise<{ state: 'live'; sessionId: string } | { state: 'ended' }> {
    if (typeof payload.sid !== 'string' || payload.sid.length === 0) {
      this.logger.warn(
        `Access refused: an access token of user=${payload.sub} names no session - every token minted since 2026-10-25 carries one; answered anonymous`
      );
      return { state: 'ended' };
    }
    let live: boolean;
    try {
      live =
        typeof payload.rti === 'string' && payload.rti.length > 0
          ? await this.authSessions.isLive(payload.sid, payload.sub, new Date(), payload.rti)
          : await this.authSessions.isLive(payload.sid, payload.sub);
    } catch (e) {
      this.logger.error(
        `Access check FAILED: could not read session sid=${payload.sid}: ${e instanceof Error ? e.message : String(e)}`
      );
      throw e;
    }
    if (live) return { state: 'live', sessionId: payload.sid };
    if (this.endedSessionsSaid.has(payload.sid)) {
      this.logger.debug(`Access refused again: session sid=${payload.sid} has ended`);
    } else {
      if (this.endedSessionsSaid.size >= ENDED_SESSIONS_SAID_CAP) {
        const oldest = this.endedSessionsSaid.values().next().value;
        if (oldest !== undefined) this.endedSessionsSaid.delete(oldest);
      }
      this.endedSessionsSaid.add(payload.sid);
      this.logger.warn(
        `Access refused: session sid=${payload.sid} user=${payload.sub} has ended - its access token is answered anonymous (said once per session)`
      );
    }
    return { state: 'ended' };
  }
}
