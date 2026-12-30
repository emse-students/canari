#!/usr/bin/env bun
/**
 * A REAL SIGN-IN AGAINST THE DEV ESTATE, run by `serve-dev.yml` after the deploy and before the
 * `dev-deployed` marker moves.
 *
 * WHY. On 2026-09-06 `v0.16.4` deployed green, both estates answered `HTTP 200` and every login was
 * refused. `deployed-wasm-check.mjs` names that ONE class from the outside; it is not a login, and a
 * defect that needs a session (the OIDC exchange, the token mint, the auth_request that guards every
 * route) is invisible to it. This walks the whole path a browser walks: MiConnect's flow executor,
 * the authorization code, `POST /api/auth/oidc/callback`, then an authenticated request.
 *
 * DEV ONLY, BY CONSTRUCTION. The workflow that calls it is `serve-dev.yml`; the credentials are
 * `DEV_SMOKE_*` secrets of the `development` environment. No production credential exists in GitHub
 * (user, 2026-10-18).
 *
 * ABSENT CREDENTIALS ARE A NAMED, LOUD SKIP, never a silent one: a workflow warning and a line in the
 * run summary say that NO sign-in was tried, so a green deploy cannot be read as a tested login. A
 * REFUSED sign-in exits 1 with the stage it died at and the reason, never the password.
 *
 * MICONNECT'S TERMS ARE ANSWERED, AND NOTHING ELSE IS. The dev provider asks an account for the terms
 * of use once per version of the text (#3839, `45-consent.yaml`); this ticks THAT prompt as a person
 * would and logs it (`isTermsPrompt`). Any other prompt or stage fails the run by name.
 *
 * Exit codes: 0 signed in (or skipped, loudly), 1 the sign-in was refused or the estate is wrong.
 *
 * Environment (all read here, none is argv - a credential must not be a process argument):
 *   SMOKE_ORIGIN         the estate's web origin, e.g. https://dev.canari-emse.fr
 *   SMOKE_IDP_URL        MiConnect's base URL
 *   SMOKE_CLIENT_ID      the OIDC client id the web app uses
 *   SMOKE_USERNAME / SMOKE_PASSWORD   the dedicated dev-only account (absent -> loud skip)
 *   SMOKE_FLOW_SLUG      optional - the flow to start from; absent, the authorize endpoint names it.
 *                        On MiConnect that default (`miconnect-auth`) is CAS-only and DENIES a
 *                        password account, so `serve-dev.yml` passes `password-login`.
 *
 *   bun .github/scripts/smoke-login.mjs
 */
import { appendFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

/** The scopes the web client asks for (`startOidcLogin` in `frontend/src/lib/stores/auth.ts`). */
const SCOPE = 'openid profile promo name formation';
/** A flow is a handful of stages; more than this is a loop, not a slow login. */
const MAX_STAGES = 12;
/** A redirect chain longer than this is a loop. */
const MAX_HOPS = 10;
/** The sign-in flow, then any authorization flow the provider chains after it; more is a loop. */
const MAX_FLOWS = 3;

/** A refused sign-in, carrying the stage it died at. */
export class SmokeError extends Error {
  /** @param {string} stage where the walk stopped @param {string} detail why */
  constructor(stage, detail) {
    super(`${stage}: ${detail}`);
    this.stage = stage;
  }
}

/**
 * The response headers that separate one hop from the next, read from an ALLOWLIST: a server or
 * proxy product, the edge's request or ray id, an upstream status, a retry hint. Never cookies,
 * authorization or anything a body carries, so a failure line is safe to print in a public log.
 */
export const HOP_HEADERS = [
  'server',
  'cf-ray',
  'cf-cache-status',
  'x-request-id',
  'x-correlation-id',
  'x-envoy-upstream-service-time',
  'x-upstream-status',
  'retry-after',
  'content-type',
];

/**
 * The evidence that names the hop which answered a failed request: which side it was (`idp` or
 * `app`), the method and path (never the host or query), the status, the elapsed time of THAT request
 * and the allowlisted headers (`server` reduced to its product token, values sanitised). A bare gateway timeout and an application error differ exactly here.
 * @param {Response} res
 * @param {{ side: string, method: string, path: string, ms: number }} meta
 */
export function hopEvidence(res, { side, method, path, ms }) {
  const seen = HOP_HEADERS.flatMap((name) => {
    const raw = res.headers.get(name);
    if (!raw) return [];
    // `server` keeps its product token only: a version or a hostname is reconnaissance in a public log.
    const value = name === 'server' ? (/^[A-Za-z][A-Za-z0-9_-]*/.exec(raw)?.[0] ?? '') : raw;
    // Printable ASCII only, and `%` neutralised: a header must not be able to inject a workflow command.
    const safe = value.replace(/[^ -~]|%/g, '?').slice(0, 80);
    return safe ? [`${name}=${safe}`] : [];
  });
  const headers = seen.length > 0 ? seen.join('; ') : 'none of the identifying headers present';
  return `HTTP ${res.status} from ${side} ${method} ${path} after ${ms} ms [${headers}]`;
}

/** A tiny cookie jar: name -> value, enough for the IdP session and its CSRF cookie. */
export class Jar {
  #cookies = new Map();
  /** Stores every `Set-Cookie` of a response. */
  absorb(res) {
    const lines = res.headers.getSetCookie?.() ?? [];
    for (const line of lines) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) this.#cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  /** The value of one cookie, or undefined. */
  get(name) {
    return this.#cookies.get(name);
  }
  /** The `Cookie` request header. */
  header() {
    return [...this.#cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

/**
 * Decides what the run does with the credentials it was given. Pure, so the skip is TESTED rather
 * than trusted: both absent is a skip, one absent is a configuration error (a half-created secret
 * pair must not read as "not configured").
 * @returns {'run'|'skip'}
 */
export function credentialsVerdict({ username, password }) {
  const u = Boolean(username);
  const p = Boolean(password);
  if (u && p) return 'run';
  if (!u && !p) return 'skip';
  throw new SmokeError(
    'configuration',
    `only one of DEV_SMOKE_USERNAME / DEV_SMOKE_PASSWORD is set (${u ? 'username' : 'password'} present) - create both or neither`
  );
}

/**
 * Pulls the authorization code out of a redirect target when it points at `redirectUri`.
 * @returns {string|null}
 */
export function codeFromLocation(location, redirectUri, base) {
  let target;
  try {
    target = new URL(location, base);
  } catch {
    return null;
  }
  const want = new URL(redirectUri);
  if (target.origin !== want.origin || target.pathname !== want.pathname) return null;
  const error = target.searchParams.get('error');
  if (error) {
    throw new SmokeError(
      'authorize',
      `MiConnect redirected back with error=${error} (${target.searchParams.get('error_description') ?? 'no description'})`
    );
  }
  return target.searchParams.get('code');
}

/** The flow slug in an `/if/flow/<slug>/` path, or null. */
export function flowSlugFromLocation(location, base) {
  const m = new URL(location, base).pathname.match(/\/if\/flow\/([^/]+)\//);
  return m ? m[1] : null;
}

/**
 * The field keys of MiConnect's terms-of-use prompt (`miconnect-consent-ask` in
 * `infrastructure/authentik/blueprints/45-consent.yaml`): the one tick a person gives, and the hidden
 * field carrying the version of the text being accepted. The blueprint is the only definition; these
 * are the two names this script recognises it by.
 */
export const TERMS_ACCEPT_FIELD = 'cgu_accept';
export const TERMS_VERSION_FIELD = 'attributes.cgu_version';

/** Prompt field types that ask nothing of the person: shown text, or values the form carries itself. */
const PASSIVE_PROMPT_TYPES = new Set(['static', 'hidden', 'separator']);

/**
 * Whether a challenge is MiConnect's terms-of-use prompt, and nothing more: an `ak-stage-prompt`
 * whose ONLY field asking for an answer is the `cgu_accept` checkbox, next to the hidden version.
 * Any other prompt - or this one with a question added - is not, and fails the run by name.
 *
 * Since #3839 the dev and local Canari providers name the terms flow as their authorization flow, so
 * an account whose `cgu_version` is not the current text is asked once per version, the smoke
 * account included.
 * @returns {boolean}
 */
export function isTermsPrompt(challenge) {
  if (challenge?.component !== 'ak-stage-prompt' || !Array.isArray(challenge.fields)) return false;
  const byKey = new Map(challenge.fields.map((f) => [f.field_key, f]));
  if (byKey.get(TERMS_ACCEPT_FIELD)?.type !== 'checkbox') return false;
  if (byKey.get(TERMS_VERSION_FIELD)?.type !== 'hidden') return false;
  return challenge.fields.every(
    (f) => f.field_key === TERMS_ACCEPT_FIELD || PASSIVE_PROMPT_TYPES.has(f.type)
  );
}

/** The version of the terms a terms prompt asks to accept (its hidden field's value). */
export function termsVersion(challenge) {
  return challenge.fields.find((f) => f.field_key === TERMS_VERSION_FIELD)?.initial_value ?? '?';
}

/**
 * The body that answers one stage, or a SmokeError naming a stage this account cannot pass.
 * Never includes the password in an error.
 */
export function answerStage(challenge, { username, password }) {
  switch (challenge.component) {
    case 'ak-stage-identification':
      return {
        component: challenge.component,
        uid_field: username,
        // A flow may ask for the password on the identification stage itself.
        ...(challenge.password_fields ? { password } : {}),
      };
    case 'ak-stage-password':
      return { component: challenge.component, password };
    case 'ak-stage-consent':
      return { component: challenge.component, token: challenge.token };
    case 'ak-stage-user-login':
    case 'ak-stage-autosubmit':
      return { component: challenge.component };
    case 'ak-stage-prompt': {
      if (!isTermsPrompt(challenge)) {
        const keys = (challenge.fields ?? []).map((f) => f.field_key).join(', ') || 'no fields';
        throw new SmokeError(
          'flow',
          `the flow asked a prompt that is not MiConnect's terms (fields: ${keys}) - this script answers only the terms prompt of 45-consent.yaml`
        );
      }
      // What the browser posts: every field with the value it was given, and the box ticked. The
      // server re-evaluates the hidden version and date itself, so nothing here can forge them.
      const body = { component: challenge.component };
      for (const f of challenge.fields) {
        if (f.type !== 'static' && f.type !== 'separator') body[f.field_key] = f.initial_value;
      }
      body[TERMS_ACCEPT_FIELD] = true;
      return body;
    }
    default:
      throw new SmokeError(
        'flow',
        challenge.component?.startsWith('ak-stage-authenticator')
          ? `the flow asked for a second factor (${challenge.component}) - the smoke account must have no authenticator`
          : `the flow asked for a stage this script does not answer: ${challenge.component}`
      );
  }
}

/**
 * Walks the whole sign-in and returns what was proven.
 * @param {object} o
 * @param {typeof fetch} [o.fetchImpl] injectable so the test runs against a local fake
 * @param {(line: string) => void} [o.log]
 */
export async function smokeLogin(o) {
  const { origin, idpUrl, clientId, username, password, flowSlug } = o;
  const fetchImpl = o.fetchImpl ?? fetch;
  const log = o.log ?? ((l) => console.log(l));
  const redirectUri = `${origin.replace(/\/+$/, '')}/auth/callback`;
  const idp = idpUrl.replace(/\/+$/, '');
  const jar = new Jar();
  const stages = [];

  const appOrigin = new URL(origin).origin;
  /** What each response needs to name its hop: filled by `timed`, read by `evidenceOf`. */
  const meta = new WeakMap();

  /**
   * One request, timed. A transport failure (timeout, reset) is a SmokeError naming the side, the
   * path and the elapsed time - the case where no status exists to name the hop.
   */
  const timed = async (url, init = {}, timeoutMs = 20_000) => {
    const target = new URL(url);
    const where = {
      side: target.origin === appOrigin ? 'app' : 'idp',
      method: init.method ?? 'GET',
      path: target.pathname,
    };
    const started = Date.now();
    let res;
    try {
      res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new SmokeError(
        'transport',
        `no response from ${where.side} ${where.method} ${where.path} after ${Date.now() - started} ms (${err?.name ?? 'error'}${(err?.cause?.code ?? err?.code) ? `, ${err?.cause?.code ?? err?.code}` : ''})`
      );
    }
    meta.set(res, { ...where, ms: Date.now() - started });
    return res;
  };
  /** The one-line evidence of a response `timed` produced. */
  const evidenceOf = (res) => hopEvidence(res, meta.get(res));

  /** One request with the jar, never following a redirect (the code is IN the redirect). */
  const send = async (url, init = {}) => {
    const headers = { ...init.headers };
    const cookie = jar.header();
    if (cookie) headers.Cookie = cookie;
    const res = await timed(url, { ...init, headers, redirect: 'manual' });
    jar.absorb(res);
    return res;
  };

  // PKCE (S256), as the app's own login does: core-service refuses a callback with no verifier.
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const authorizePath = `/application/o/authorize/?${new URLSearchParams({
    client_id: clientId,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    state: crypto.randomUUID(),
  })}`;

  /**
   * Follows redirects from `url` until one names the redirect URI (the code) or the chain stops on a
   * flow page; then returns that page's slug and query string, which is exactly what MiConnect's flow
   * interface hands its executor as `?query=` (the whole `location.search`, `next=` included).
   */
  const chase = async (url) => {
    let current = url;
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      const res = await send(current);
      const location = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !location) {
        const landed = new URL(current);
        const slug = flowSlugFromLocation(current, idp);
        if (!slug) {
          throw new SmokeError(
            'authorize',
            `stopped on ${landed.pathname} with no code and no flow - is the client id right? ${evidenceOf(res)}`
          );
        }
        return { code: null, flow: { slug, query: landed.search.replace(/^\?/, '') } };
      }
      const code = codeFromLocation(location, redirectUri, current);
      if (code) return { code, flow: null };
      current = new URL(location, current).toString();
    }
    throw new SmokeError('authorize', `more than ${MAX_HOPS} redirects without a code`);
  };

  /**
   * Runs one flow through its executor and returns where its final `xak-flow-redirect` points.
   * MiConnect (authentik 2026.8) answers an ACCEPTED stage with `302` back to the executor's own
   * URL - the browser's fetch follows it, so this does too, with the jar - and a REFUSED one with a
   * `200` challenge carrying `response_errors`.
   */
  const runFlow = async ({ slug, query }) => {
    const executor = `${idp}/api/v3/flows/executor/${slug}/?query=${encodeURIComponent(query)}`;
    const json = { Accept: 'application/json' };
    let res = await send(executor, { headers: json });
    let answered = null;
    for (let n = 0; n < MAX_STAGES; n += 1) {
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        res = await send(new URL(res.headers.get('location'), executor).toString(), {
          headers: json,
        });
        answered = null;
        continue;
      }
      if (!res.ok) {
        throw new SmokeError('flow', `the ${slug} flow executor failed: ${evidenceOf(res)}`);
      }
      const challenge = await res.json();
      const errors = challenge.response_errors;
      if (answered && errors && Object.keys(errors).length > 0) {
        throw new SmokeError(
          answered,
          answered === 'ak-stage-prompt'
            ? `MiConnect refused the acceptance of its terms (${Object.keys(errors).join(', ')})`
            : `MiConnect refused the answer (${Object.keys(errors).join(', ')}) - wrong username or password for the smoke account`
        );
      }
      stages.push(challenge.component);
      if (challenge.component === 'xak-flow-redirect') return challenge.to;
      if (challenge.component === 'ak-stage-access-denied') {
        throw new SmokeError(
          'flow',
          `MiConnect denied the account on the ${slug} flow (${challenge.error_message ?? 'no message'}) - a flow without a password stage, or a policy refusing it`
        );
      }
      const body = answerStage(challenge, { username, password });
      // answerStage answers no prompt but the terms, so a prompt reaching here IS the terms.
      if (challenge.component === 'ak-stage-prompt') {
        log(
          `smoke-login: accepting MiConnect's terms, version ${termsVersion(challenge)}, for the smoke account (once per version)`
        );
      }
      answered = challenge.component;
      const csrf = jar.get('authentik_csrf');
      // Django's CSRF check runs once the session is authenticated (the terms prompt after the
      // password): it reads Origin when present, else on HTTPS the Referer, and refuses a POST
      // carrying neither as an HTTP 500. The browser sends both from the flow page; so does this.
      res = await send(executor, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...json,
          Referer: `${idp}/if/flow/${slug}/`,
          Origin: new URL(idp).origin,
          ...(csrf ? { 'X-authentik-CSRF': csrf } : {}),
        },
        body: JSON.stringify(body),
      });
    }
    throw new SmokeError('flow', `no redirect after ${MAX_STAGES} steps (${stages.join(' > ')})`);
  };

  log(`smoke-login: starting at ${idp} as the dedicated smoke account`);
  // The flow page is given `next` URL-ENCODED, as `startOidcLogin` does: raw, its `&`s split it and
  // the flow ends on an authorize URL that kept only `client_id` (observed on MiConnect, 2026-10-18).
  let url = flowSlug
    ? `${idp}/if/flow/${flowSlug}/?next=${encodeURIComponent(authorizePath)}`
    : `${idp}${authorizePath}`;
  let code = null;
  for (let flows = 0; flows < MAX_FLOWS && !code; flows += 1) {
    const landed = await chase(url);
    if (landed.code) {
      code = landed.code;
      break;
    }
    const to = await runFlow(landed.flow);
    code = codeFromLocation(to, redirectUri, idp);
    url = new URL(to, idp).toString();
  }
  if (!code) {
    throw new SmokeError('flow', `no code after ${MAX_FLOWS} flows (${stages.join(' > ')})`);
  }
  log(`smoke-login: MiConnect issued a code (stages: ${stages.join(' > ') || 'none'})`);

  const cb = await timed(
    `${appOrigin}/api/auth/oidc/callback`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, redirect_uri: redirectUri, code_verifier: codeVerifier }),
    },
    30_000
  );
  if (cb.status !== 200) {
    const text = (await cb.text().catch(() => '')).slice(0, 300);
    throw new SmokeError('oidc-callback', `${evidenceOf(cb)}: ${text}`);
  }
  const session = await cb.json();
  if (!session.access_token || !session.user?.id) {
    throw new SmokeError(
      'oidc-callback',
      'the callback answered 200 without an access token and a user'
    );
  }
  log('smoke-login: the callback minted a session');

  const verify = await timed(`${appOrigin}/api/auth/verify`, {
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (verify.status !== 200 || verify.headers.get('x-logged-in') !== 'true') {
    throw new SmokeError(
      'verify',
      `the minted token was not accepted, X-Logged-In=${verify.headers.get('x-logged-in')}: ${evidenceOf(verify)}`
    );
  }
  log('smoke-login: the token is accepted by the auth_request that guards every route');
  return { stages, userId: session.user.id };
}

/** Appends a block to the run summary when one exists. */
function summary(markdown) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`);
}

async function main() {
  const env = process.env;
  let verdict;
  try {
    verdict = credentialsVerdict({ username: env.SMOKE_USERNAME, password: env.SMOKE_PASSWORD });
  } catch (err) {
    console.log(`::error title=Smoke sign-in misconfigured::${err.message}`);
    summary(`### Smoke sign-in: MISCONFIGURED\n\n${err.message}`);
    process.exit(1);
  }
  if (verdict === 'skip') {
    const msg =
      'NO sign-in was tried: DEV_SMOKE_USERNAME and DEV_SMOKE_PASSWORD are not set on the development environment (docs/wiki/cicd.md, "The smoke sign-in"). This deploy proves the containers started and the wasm cannot panic; it does NOT prove a login works.';
    console.log(`::warning title=Smoke sign-in SKIPPED::${msg}`);
    summary(`### Smoke sign-in: SKIPPED\n\n${msg}`);
    return;
  }
  for (const k of ['SMOKE_ORIGIN', 'SMOKE_IDP_URL', 'SMOKE_CLIENT_ID']) {
    if (!env[k]) {
      console.log(`::error title=Smoke sign-in misconfigured::${k} is empty`);
      summary(`### Smoke sign-in: MISCONFIGURED\n\n${k} is empty`);
      process.exit(1);
    }
  }
  try {
    const out = await smokeLogin({
      origin: env.SMOKE_ORIGIN,
      idpUrl: env.SMOKE_IDP_URL,
      clientId: env.SMOKE_CLIENT_ID,
      username: env.SMOKE_USERNAME,
      password: env.SMOKE_PASSWORD,
      flowSlug: env.SMOKE_FLOW_SLUG || undefined,
    });
    summary(
      `### Smoke sign-in: PASSED\n\nSigned in on ${env.SMOKE_ORIGIN} (stages: ${out.stages.join(' > ') || 'none'}).`
    );
  } catch (err) {
    const detail = err instanceof SmokeError ? err.message : `unexpected: ${err?.message ?? err}`;
    console.log(`::error title=Smoke sign-in FAILED::${detail}`);
    summary(
      `### Smoke sign-in: FAILED\n\nThe dev estate refused a real sign-in. ${detail}\n\nThe \`dev-deployed\` marker was NOT moved, so no stable can ship this build.`
    );
    process.exit(1);
  }
}

if (import.meta.main) await main();
