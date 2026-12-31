#!/usr/bin/env bun
/**
 * DOES THE SMOKE SIGN-IN TELL A LOGIN FROM A REFUSAL, AND A SKIP FROM A PASS?
 *
 * `.github/scripts/smoke-login.mjs` walks MiConnect's flow executor, the OIDC callback and the
 * auth_request against a REAL estate; none of that is reachable from here. What is: its decisions.
 * This runs it against a local fake IdP and a local fake backend and asserts the outcomes a workflow
 * run turns into a green or a red deploy - and that a missing credential is a NAMED skip, a
 * half-set pair is an error, and the password never reaches a log line.
 *
 * Usage: bun .github/scripts/tests/smoke-login.test.mjs   (no arguments, no network beyond loopback)
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  SmokeError,
  TERMS_ACCEPT_FIELD,
  TERMS_VERSION_FIELD,
  answerStage,
  isTermsPrompt,
  codeFromLocation,
  credentialsVerdict,
  smokeLogin,
  hopEvidence,
} from '../smoke-login.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, '../smoke-login.mjs');
const consentBlueprint = readFileSync(
  resolve(here, '../../../infrastructure/authentik/blueprints/45-consent.yaml'),
  'utf8'
);
let failures = 0;
const ok = (m) => console.log(`  ok   ${m}`);
const bad = (m) => {
  console.log(`  FAIL ${m}`);
  failures += 1;
};
const check = (cond, m) => (cond ? ok(m) : bad(m));

const PASSWORD = 'correct-horse-battery';
// Read from the blueprint, never typed: a version bump must not leave this test on the old text.
const VERSION = /get\("cgu_version"\) != "(\d{4}-\d{2}-\d{2})"/.exec(
  readFileSync(
    new URL('../../../infrastructure/authentik/blueprints/45-consent.yaml', import.meta.url),
    'utf8'
  )
)?.[1];
if (!VERSION) throw new Error('45-consent.yaml no longer names the version in its policy');

/** The prompt challenge `45-consent.yaml` builds, in the order the blueprint declares its fields. */
const termsChallenge = () => ({
  component: 'ak-stage-prompt',
  fields: [
    { field_key: 'cgu_notice', type: 'static', initial_value: '<p>notice</p>', required: true },
    { field_key: TERMS_ACCEPT_FIELD, type: 'checkbox', initial_value: '', required: true },
    { field_key: TERMS_VERSION_FIELD, type: 'hidden', initial_value: VERSION, required: true },
    {
      field_key: 'attributes.cgu_accepted_at',
      type: 'hidden',
      initial_value: '2026-11-18T00:00:00+00:00',
      required: true,
    },
  ],
});
/** A prompt that is NOT the terms: it asks a question a person must type. */
/** The fake's modes in which the account owes the terms. */
const TERMS_MODES = new Set(['terms', 'odd-prompt', 'terms-refused']);
const oddChallenge = () => ({
  component: 'ak-stage-prompt',
  fields: [{ field_key: 'phone', type: 'text', initial_value: '', required: true }],
});

/**
 * A fake estate: IdP on one port, backend on another. `mode` shapes what it refuses.
 *
 * The IdP copies the SHAPE MiConnect (authentik 2026.8) showed on 2026-10-18, the first live run:
 * - authorize without a session 302s to the DEFAULT flow page, `/if/flow/cas-only/?<its own
 *   params>&next=<authorize, encoded>`; the page answers 200 and the browser hands the executor its
 *   whole query string;
 * - the default flow identifies anyone, then DENIES a password account (`ak-stage-access-denied`):
 *   it is CAS-only, so the smoke account must start on `password-login`;
 * - an ACCEPTED stage answer is a 302 back to the executor's own URL, a REFUSED one a 200 challenge
 *   carrying `response_errors` - the 302 is what the first run died on;
 * - the last stage is `xak-flow-redirect` to the DECODED `next`, so a `next` passed unencoded loses
 *   everything after its first `&` and the authorize below refuses it;
 * - authorize WITH the session cookie 302s to `redirect_uri` with a code.
 *
 * Modes `terms` and `odd-prompt` add the authorization flow #3839 bound to the dev provider: an
 * account that has not accepted the current terms is sent from authorize to
 * `/if/flow/miconnect-authorization/` with the authorize parameters, whose one stage is the prompt of
 * `45-consent.yaml` (`terms`) and whose final redirect carries the code itself, as authentik's plan
 * ends; `odd-prompt` asks something else there instead, and `terms-refused` refuses every answer.
 */
function fake(mode) {
  /** Per-session flow state: the pending user and the stage reached, keyed by cookie. */
  const sessions = new Map();
  /** What the authorize leg announced, for the callback to hold the verifier against (PKCE). */
  const seen = { challenge: null, method: null, verifierOk: null };
  const sessionOf = (req) => /(?:^|; )sess=([^;]+)/.exec(req.headers.get('cookie') ?? '')?.[1];
  const idp = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/application/o/authorize/') {
        seen.challenge = url.searchParams.get('code_challenge') ?? seen.challenge;
        seen.method = url.searchParams.get('code_challenge_method') ?? seen.method;
        const sid = sessionOf(req);
        const termsOwed = TERMS_MODES.has(mode) && !sessions.get(sid)?.accepted;
        if (sid && sessions.get(sid)?.done && termsOwed) {
          // As authentik does: the authorization flow page gets the authorize parameters, no
          // `next`, and its plan ends on the code itself.
          sessions.get(sid).back =
            `${url.searchParams.get('redirect_uri')}?code=abc&state=${url.searchParams.get('state')}`;
          return new Response(null, {
            status: 302,
            headers: { Location: `/if/flow/miconnect-authorization/?${url.searchParams}` },
          });
        }
        if (sid && sessions.get(sid)?.done) {
          const back = url.searchParams.get('redirect_uri');
          if (!back) return new Response('missing redirect_uri', { status: 400 });
          return new Response(null, {
            status: 302,
            headers: { Location: `${back}?code=abc&state=${url.searchParams.get('state')}` },
          });
        }
        const next = encodeURIComponent(`${url.pathname}${url.search}`);
        return new Response(null, {
          status: 302,
          headers: { Location: `/if/flow/cas-only/?${url.searchParams}&next=${next}` },
        });
      }
      const page = /^\/if\/flow\/([^/]+)\/$/.exec(url.pathname);
      if (page) {
        const known = sessions.get(sessionOf(req));
        if (known && page[1] === 'miconnect-authorization') {
          known.stage = 'terms';
          return new Response('<html>flow</html>');
        }
        const sid = crypto.randomUUID();
        sessions.set(sid, { stage: 'identify', done: false });
        return new Response('<html>flow</html>', {
          headers: { 'Set-Cookie': `sess=${sid}; Path=/` },
        });
      }
      const exec = /^\/api\/v3\/flows\/executor\/([^/]+)\/$/.exec(url.pathname);
      if (exec) {
        const slug = exec[1];
        const s = sessions.get(sessionOf(req));
        if (!s) return new Response('no session', { status: 403 });
        const next = new URLSearchParams(url.searchParams.get('query') ?? '').get('next');
        if (req.method === 'GET') {
          if (s.stage === 'identify')
            return Response.json({ component: 'ak-stage-identification' });
          if (s.stage === 'denied')
            return Response.json({
              component: 'ak-stage-access-denied',
              error_message: 'CAS only',
            });
          if (s.stage === 'mfa')
            return Response.json({ component: 'ak-stage-authenticator-validate' });
          if (s.stage === 'password') return Response.json({ component: 'ak-stage-password' });
          if (s.stage === 'terms')
            return Response.json(mode === 'odd-prompt' ? oddChallenge() : termsChallenge());
          s.done = true;
          if (s.accepted) return Response.json({ component: 'xak-flow-redirect', to: s.back });
          return Response.json({ component: 'xak-flow-redirect', to: next });
        }
        // As authentik's Django CSRF check does on HTTPS: a POST without the flow page as its
        // Referer and the IdP as its Origin is refused with a 500 (observed on dev, 2026-11-19).
        if (
          req.headers.get('referer') !== `${url.origin}/if/flow/${slug}/` ||
          req.headers.get('origin') !== url.origin
        ) {
          return new Response('CSRF Failed: Referer checking failed - no Referer.', {
            status: 500,
          });
        }
        const body = await req.json();
        const again = new Response(null, {
          status: 302,
          headers: { Location: `${url.pathname}${url.search}` },
        });
        if (body.component === 'ak-stage-identification') {
          s.stage = slug === 'cas-only' ? 'denied' : mode === 'mfa' ? 'mfa' : 'password';
          return again;
        }
        if (body.component === 'ak-stage-password') {
          if (body.password !== PASSWORD) {
            return Response.json({
              component: 'ak-stage-password',
              response_errors: { password: [{ string: 'no' }] },
            });
          }
          s.stage = 'redirect';
          return again;
        }
        if (body.component === 'ak-stage-prompt') {
          if (
            mode === 'terms-refused' ||
            body[TERMS_ACCEPT_FIELD] !== true ||
            body[TERMS_VERSION_FIELD] !== VERSION
          ) {
            return Response.json({
              ...termsChallenge(),
              response_errors: { non_field_errors: [{ string: 'Coche la case' }] },
            });
          }
          s.accepted = true;
          s.stage = 'redirect';
          return again;
        }
      }
      return new Response('?', { status: 404 });
    },
  });
  const idpOrigin = `http://127.0.0.1:${idp.port}`;

  const backend = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/api/auth/oidc/callback') {
        if (mode === 'callback-500') return new Response('boom', { status: 500 });
        if (mode === 'callback-502')
          return new Response('bad gateway', {
            status: 502,
            headers: { server: 'edge-x/9.9', 'x-request-id': 'req-app-1' },
          });
        // core-service refuses a callback with no PKCE verifier, or one that is not the challenge's.
        const body = await req.json().catch(() => ({}));
        const hashed = body.code_verifier
          ? createHash('sha256').update(body.code_verifier).digest('base64url')
          : null;
        seen.verifierOk = hashed !== null && hashed === seen.challenge && seen.method === 'S256';
        if (!seen.verifierOk) return Response.json({ code: 'OIDC_CODE_VERIFIER_REQUIRED' }, { status: 400 });
        return Response.json({ access_token: 't', user: { id: 'u1' } });
      }
      if (url.pathname === '/api/auth/verify') {
        const good = req.headers.get('authorization') === 'Bearer t' && mode !== 'verify-refused';
        return new Response(null, {
          status: good ? 200 : 401,
          headers: { 'X-Logged-In': String(good) },
        });
      }
      return new Response('?', { status: 404 });
    },
  });
  const backendOrigin = `http://127.0.0.1:${backend.port}`;
  return { idp, backend, idpOrigin, backendOrigin, seen };
}

async function run(
  mode,
  creds = { username: 'smoke', password: PASSWORD },
  flowSlug = 'password-login',
  mapOrigin = (o) => o
) {
  const f = fake(mode);
  const lines = [];
  try {
    const out = await smokeLogin({
      origin: mapOrigin(f.backendOrigin),
      idpUrl: f.idpOrigin,
      clientId: 'cid',
      ...creds,
      flowSlug,
      log: (l) => lines.push(l),
    });
    return { out, lines, seen: f.seen };
  } catch (err) {
    return { err, lines, seen: f.seen };
  } finally {
    f.idp.stop(true);
    f.backend.stop(true);
  }
}

// --- pure decisions
check(
  credentialsVerdict({ username: 'u', password: 'p' }) === 'run',
  'both credentials set -> run'
);
check(credentialsVerdict({}) === 'skip', 'neither set -> skip');
let half = null;
try {
  credentialsVerdict({ username: 'u' });
} catch (e) {
  half = e;
}
check(
  half instanceof SmokeError && /both or neither/.test(half.message),
  'half a pair is an error, not a skip'
);

check(
  codeFromLocation(
    'https://x.test/auth/callback?code=abc',
    'https://x.test/auth/callback',
    'https://idp'
  ) === 'abc',
  'a redirect to the redirect URI yields its code'
);
check(
  codeFromLocation('/if/flow/svc/', 'https://x.test/auth/callback', 'https://idp') === null,
  'a flow redirect is not a code'
);
let denied = null;
try {
  codeFromLocation(
    'https://x.test/auth/callback?error=access_denied&error_description=nope',
    'https://x.test/auth/callback',
    'https://idp'
  );
} catch (e) {
  denied = e;
}
check(
  denied instanceof SmokeError && /access_denied/.test(denied.message),
  'error= on the redirect is a refusal'
);

let mfa = null;
try {
  answerStage(
    { component: 'ak-stage-authenticator-validate' },
    { username: 'u', password: PASSWORD }
  );
} catch (e) {
  mfa = e;
}
check(
  mfa instanceof SmokeError &&
    /second factor \(ak-stage-authenticator-validate\)/.test(mfa.message) &&
    !mfa.message.includes(PASSWORD),
  'an unanswerable stage names itself and never the password'
);

let unknown = null;
try {
  answerStage({ component: 'ak-stage-captcha' }, { username: 'u', password: PASSWORD });
} catch (e) {
  unknown = e;
}
check(
  unknown instanceof SmokeError &&
    /ak-stage-captcha/.test(unknown.message) &&
    !/second factor/.test(unknown.message),
  'a stage that is not a second factor is named without guessing one'
);

// The two names the script recognises the terms by are the blueprint's: a renamed field there must
// fail HERE, not on the next deploy.
for (const [key, type] of [
  [TERMS_ACCEPT_FIELD, 'checkbox'],
  [TERMS_VERSION_FIELD, 'hidden'],
]) {
  const entry = consentBlueprint.split('- model: ').find((e) => e.includes(`field_key: "${key}"`));
  check(
    entry?.includes(`type: "${type}"`) === true,
    `45-consent.yaml declares ${key} as a ${type} field`
  );
}
// And the prompt the blueprint builds, every field of it, is still one this script answers: a field
// asking a new question there would otherwise fail only on the next deploy. The fields are the TERMS
// stage's (`miconnect-consent-ask`): the same file also builds the Alumni link step's pages, which the
// smoke account never meets (it holds no cursus - docs/wiki/infrastructure/authentik.md).
const termsStage = consentBlueprint
  .split('- model: ')
  .find(
    (e) =>
      e.startsWith('authentik_stages_prompt.promptstage\n') &&
      e.includes('name: "miconnect-consent-ask"')
  );
const termsPromptNames = [
  ...(termsStage ?? '').matchAll(/!Find \[authentik_stages_prompt\.prompt, \[name, "([^"]+)"\]\]/g),
].map((m) => m[1]);
const blueprintFields = consentBlueprint
  .split('- model: ')
  .filter(
    (e) =>
      e.startsWith('authentik_stages_prompt.prompt\n') &&
      termsPromptNames.includes(/name: "([^"]+)"/.exec(e)?.[1])
  )
  .map((e) => ({
    field_key: /field_key: "([^"]+)"/.exec(e)?.[1],
    type: /\n\s*type: "([^"]+)"/.exec(e)?.[1],
  }));
check(
  blueprintFields.length === 4 &&
    isTermsPrompt({ component: 'ak-stage-prompt', fields: blueprintFields }),
  `the prompt 45-consent.yaml builds is recognised as the terms (${blueprintFields.map((f) => `${f.field_key}:${f.type}`).join(', ')})`
);
check(isTermsPrompt(termsChallenge()), "45-consent.yaml's prompt is recognised as the terms");
check(!isTermsPrompt(oddChallenge()), 'a prompt asking something else is not the terms');
const extra = termsChallenge();
extra.fields.push({ field_key: 'phone', type: 'text', initial_value: '' });
check(!isTermsPrompt(extra), 'the terms prompt with a question added is no longer the terms');
const answer = answerStage(termsChallenge(), { username: 'u', password: PASSWORD });
check(
  answer[TERMS_ACCEPT_FIELD] === true &&
    answer[TERMS_VERSION_FIELD] === VERSION &&
    !('cgu_notice' in answer) &&
    !JSON.stringify(answer).includes(PASSWORD),
  'the terms are answered as a person does: the box ticked, the hidden values posted back'
);

// --- the whole walk against the fakes
const pass = await run('ok');
check(
  pass.seen.method === 'S256' && pass.seen.verifierOk === true,
  'the login sends an S256 code_challenge on authorize and the matching code_verifier on the callback'
);
check(!pass.err && pass.out?.userId === 'u1', 'a good account signs in end to end');
check(
  pass.out?.stages.join('>') === 'ak-stage-identification>ak-stage-password>xak-flow-redirect',
  'it walked identification, password, redirect'
);

const wrong = await run('ok', { username: 'smoke', password: 'hunter2-bad' });
check(
  wrong.err instanceof SmokeError && wrong.err.stage === 'ak-stage-password',
  'a wrong password fails AT the password stage'
);
check(
  ![...wrong.lines, wrong.err?.message ?? ''].some((l) => l.includes('hunter2-bad')),
  'the refused password is never printed'
);

const casOnly = await run('ok', undefined, null);
check(
  casOnly.err instanceof SmokeError &&
    casOnly.err.stage === 'flow' &&
    /denied the account on the cas-only flow/.test(casOnly.err.message),
  'the default (CAS-only) flow is a named denial, not an HTTP 302'
);

const second = await run('mfa');
check(
  second.err instanceof SmokeError && second.err.stage === 'flow',
  'a second factor fails at the flow, named'
);

const terms = await run('terms');
check(
  !terms.err && terms.out?.userId === 'u1',
  'an account owing the terms accepts them and signs in'
);
check(
  terms.out?.stages.join('>') ===
    'ak-stage-identification>ak-stage-password>xak-flow-redirect>ak-stage-prompt>xak-flow-redirect',
  'it walked the sign-in flow, then the terms flow'
);
check(
  terms.lines.filter((l) => l.includes(`accepting MiConnect's terms, version ${VERSION}`))
    .length === 1,
  'the acceptance is logged once, with the version'
);
check(
  !pass.lines.some((l) => l.includes('terms')),
  'an account that owes no terms logs no acceptance'
);

const odd = await run('odd-prompt');
check(
  odd.err instanceof SmokeError &&
    odd.err.stage === 'flow' &&
    /not MiConnect's terms \(fields: phone\)/.test(odd.err.message),
  'any other prompt fails at the flow, naming its fields'
);

const refused = await run('terms-refused');
check(
  refused.err instanceof SmokeError &&
    refused.err.stage === 'ak-stage-prompt' &&
    /refused the acceptance of its terms/.test(refused.err.message) &&
    !/password/.test(refused.err.message),
  'a refused acceptance fails at the prompt, without blaming the password'
);

const cb = await run('callback-500');
check(
  cb.err instanceof SmokeError && cb.err.stage === 'oidc-callback' && /500/.test(cb.err.message),
  'a 500 from the callback fails at oidc-callback'
);

const vf = await run('verify-refused');
check(
  vf.err instanceof SmokeError && vf.err.stage === 'verify',
  'a token the auth_request refuses fails at verify'
);

// --- a failing hop is NAMED: status, elapsed, side, and the allowlisted headers that identify it
const hopCases = [
  {
    status: 502,
    headers: { server: 'gateway-a', via: '1.1 10.0.0.5 (host.internal)' },
    expect: ['server=gateway-a'],
    absent: ['10.0.0.5', 'host.internal', 'via='],
  },
  {
    status: 502,
    headers: { server: 'nginx/1.27.3' },
    expect: ['server=nginx'],
    absent: ['1.27.3'],
  },
  {
    status: 504,
    headers: { 'cf-ray': 'ray-123-XX', 'retry-after': '5' },
    expect: ['cf-ray=ray-123-XX', 'retry-after=5'],
  },
  {
    status: 500,
    headers: { server: 'app-b', 'x-request-id': 'req-77' },
    expect: ['server=app-b', 'x-request-id=req-77'],
  },
];
for (const c of hopCases) {
  const hop = Bun.serve({
    port: 0,
    fetch: () =>
      new Response('boom', {
        status: c.status,
        headers: {
          ...c.headers,
          'set-cookie': 'sess=SECRETCOOKIE; Path=/',
          authorization: 'SECRETAUTH',
        },
      }),
  });
  let err = null;
  try {
    await smokeLogin({
      origin: 'http://127.0.0.1:1',
      idpUrl: `http://127.0.0.1:${hop.port}`,
      clientId: 'cid',
      username: 'smoke',
      password: PASSWORD,
      flowSlug: 'password-login',
      log: () => {},
    });
  } catch (e) {
    err = e;
  } finally {
    hop.stop(true);
  }
  const msg = err?.message ?? '';
  check(
    err instanceof SmokeError &&
      msg.includes(`HTTP ${c.status} from idp GET /api/v3/flows/executor/password-login/`),
    `HTTP ${c.status}: the failure names the status, the side and the path`
  );
  check(/after \d+ ms/.test(msg), `HTTP ${c.status}: the failure carries the elapsed time`);
  check(
    c.expect.every((e) => msg.includes(e)),
    `HTTP ${c.status}: the failure carries its own identifying headers`
  );
  check(
    (c.absent ?? []).every((a) => !msg.includes(a)),
    `HTTP ${c.status}: no version, address, hostname or via value reaches the line`
  );
  check(
    !/SECRET|sess=|authorization/i.test(msg) &&
      !msg.includes('127.0.0.1') &&
      !msg.includes(PASSWORD),
    `HTTP ${c.status}: no cookie, credential or host reaches the line`
  );
}
{
  const a = hopEvidence(new Response(null, { status: 502, headers: { server: 'x' } }), {
    side: 'app',
    method: 'POST',
    path: '/p',
    ms: 3,
  });
  const b = hopEvidence(new Response(null, { status: 504 }), {
    side: 'app',
    method: 'POST',
    path: '/p',
    ms: 3,
  });
  check(
    a !== b && b.includes('none of the identifying headers present'),
    'a bare answer says it carried no identifying header'
  );
}
{
  const slow = Bun.serve({ port: 0, fetch: () => new Promise(() => {}) });
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => realTimeout.call(AbortSignal, 50);
  let err = null;
  try {
    await smokeLogin({
      origin: 'http://127.0.0.1:1',
      idpUrl: `http://127.0.0.1:${slow.port}`,
      clientId: 'cid',
      username: 'smoke',
      password: PASSWORD,
      flowSlug: 'password-login',
      log: () => {},
    });
  } catch (e) {
    err = e;
  } finally {
    AbortSignal.timeout = realTimeout;
    slow.stop(true);
  }
  check(
    err instanceof SmokeError &&
      err.stage === 'transport' &&
      /no response from idp GET .* after \d+ ms/.test(err.message),
    'a request with no answer at all is named as a transport failure with its elapsed time'
  );
}

// --- side=app, a normalised origin, and a header that tries to inject a workflow command
{
  const r = await run('callback-502');
  check(
    r.err instanceof SmokeError &&
      r.err.stage === 'oidc-callback' &&
      r.err.message.includes('HTTP 502 from app POST /api/auth/oidc/callback') &&
      r.err.message.includes('server=edge-x') &&
      !r.err.message.includes('9.9') &&
      r.err.message.includes('x-request-id=req-app-1'),
    'a 502 on the callback is named as the app side, with its product and request id'
  );
  const mixed = await run(
    'callback-502',
    undefined,
    'password-login',
    (o) => `${o.replace('http://', 'HTTP://')}/`
  );
  check(
    mixed.err instanceof SmokeError &&
      mixed.err.message.includes('HTTP 502 from app POST /api/auth/oidc/callback'),
    'a mixed-case origin with a trailing slash is still labelled app, never idp'
  );
  const injected = hopEvidence(
    new Response(null, {
      status: 502,
      headers: { 'x-request-id': 'a%0A::error::pwn' + String.fromCharCode(233, 9) },
    }),
    { side: 'app', method: 'GET', path: '/p', ms: 1 }
  );
  check(
    !/[^ -~]/.test(injected) &&
      !injected.includes('%') &&
      !injected.includes(String.fromCharCode(10)),
    'a header value is reduced to printable ASCII with % neutralised'
  );
}

// --- the process: skip is loud and green, failure is red
const base = { ...process.env, GITHUB_STEP_SUMMARY: '' };
delete base.SMOKE_USERNAME;
delete base.SMOKE_PASSWORD;
const skipped = spawnSync('bun', [script], { env: base, encoding: 'utf8' });
check(skipped.status === 0, 'absent credentials exit 0');
check(
  /::warning title=Smoke sign-in SKIPPED::/.test(skipped.stdout),
  'and say so as a named workflow warning'
);

const halfRun = spawnSync('bun', [script], {
  env: { ...base, SMOKE_USERNAME: 'u' },
  encoding: 'utf8',
});
check(
  halfRun.status === 1 && /::error title=Smoke sign-in misconfigured::/.test(halfRun.stdout),
  'half a pair exits 1 as an error'
);

const noOrigin = spawnSync('bun', [script], {
  env: { ...base, SMOKE_USERNAME: 'u', SMOKE_PASSWORD: PASSWORD },
  encoding: 'utf8',
});
check(
  noOrigin.status === 1 && /SMOKE_ORIGIN is empty/.test(noOrigin.stdout),
  'credentials without an estate exit 1'
);
check(
  !noOrigin.stdout.includes(PASSWORD) && !noOrigin.stderr.includes(PASSWORD),
  'the password is in no output'
);

console.log(
  failures === 0 ? '\nsmoke-login: all assertions held' : `\nsmoke-login: ${failures} FAILED`
);
process.exit(failures === 0 ? 0 : 1);
