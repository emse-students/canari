/**
 * ONE NAMED STARTING POINT, REACHABLE AT EVERY GRANULARITY - the entry point every phase, row or
 * single step can call to begin from the same known state, whatever ran before it.
 *
 * Owner requirement (2026-08-25): the preflight must let any phase, even any step, start from the
 * same point; if the PIN modal is up type the PIN, if it is not do not, and on the wrong page a web
 * client may reload. Contract: `docs/wiki/cross-client-harness-findings.md` ("One named starting
 * point at every granularity").
 *
 * THE TARGET STATE is five facts, the ones `state.mjs` already reads: on `/chat`, unlocked, no
 * overlay, the chat mounted (composer in the DOM), on the deployed bundle (web only: a phone embeds
 * its frontend).
 *
 * THE SHAPE IS TWO HALVES SO THE DECISIONS CAN BE PINNED WITHOUT A BROWSER:
 *   - {@link planStart} is pure: a state read in, the ONE next repair (or a refusal, or "satisfied")
 *     out. Cheap when already satisfied: read first, act only on what diverges.
 *   - {@link startAt} loops read -> plan -> act -> read over injected effects, ends on the ASSERTED
 *     postcondition, and says what each repair erased BEFORE erasing it (an overlay, a route): a
 *     silent tidy-up would delete the only evidence of a defect in the previous check.
 *
 * WHAT IT NEVER DOES. A1 and I1 are excluded from every reload by construction (`goto` re-locks the
 * PIN and breaks Tauri's IPC into the old document): a phone off `/chat` is repaired by the
 * in-app navigation (`ensureChat`), never a reload. A signed-out client is REFUSED, not repaired -
 * logging in is `login.mjs`'s job and needs a second factor on a fresh device. The PIN is typed
 * only when the gate is structurally up (`gate-probe.mjs`), never by searching page text. A
 * reload is a logged REPAIR and not a fallback path: it is only chosen for a stale bundle or a web
 * client that is not mounted, and every use is named in the result.
 *
 *   bun startpoint.mjs --device W1,W2       bring each named client to the starting point
 *   bun startpoint.mjs                      every web client
 *
 * Exit 0 when every client satisfies the postcondition, 1 otherwise (never a verdict: a precondition
 * the run did not meet is not a defect in the app).
 */
import { pathToFileURL } from 'node:url';
import { GATE_EXPR } from './gate-probe.mjs';

/** Repairs per call: pin, reload, overlays, route - each at most once in a healthy run. */
export const MAX_ROUNDS = 5;

/**
 * The expression that reads the five facts. THE LOCK ANSWER HAS FOUR VALUES (`LOCKED`, `unlocked`,
 * `signedOut`, and `unknown` for a route where the gate does not mount) - see `state.mjs` for why a
 * boolean here once sent a measurement through a client that could not decrypt a frame.
 * `overlays` counts open dialogs that are NOT the PIN gate, so a gate is not read as debris.
 */
export const STATE_PROBE = `(function () {
  function openDialogs() {
    return [].filter.call(document.querySelectorAll('[role=dialog]'), function (d) {
      return (d.getAttribute('aria-label') || '').indexOf('PIN de chiffrement') === -1;
    });
  }
  return JSON.stringify({
  path: location.pathname,
  ready: document.readyState,
  locked: (function () {
    if (/^\\/login/.test(location.pathname) || !!document.querySelector('#username')) return 'signedOut';
    var gate = ${GATE_EXPR};
    if (gate) return 'LOCKED';
    return /^\\/(chat|communities)/.test(location.pathname) ? 'unlocked' : 'unknown (gate not on this route)';
  })(),
  composer: !!document.querySelector('.chat-composer-footer .chat-composer-editor'),
  typingHook: !!document.querySelector('.chat-typing-indicator'),
  statusHook: document.querySelectorAll('.msg-status').length,
  sidebarButtons: document.querySelectorAll('aside button, nav button').length,
  overlays: openDialogs().length,
  overlayLabels: openDialogs().map(function (d) {
    return (d.getAttribute('aria-label') || (d.innerText || '').trim().slice(0, 40) || 'unlabelled dialog').slice(0, 60);
  }),
  bundle: (Object.keys(window).filter(function (k) {
    return k.indexOf('__sveltekit_') === 0 && k !== '__sveltekit_sw';
  })[0] || 'none')
  });
})()`;

/**
 * Whether a state read meets the starting point.
 *
 * @param {{path: string, locked: string, composer: boolean, overlays?: number}} s a parsed {@link STATE_PROBE}
 * @param {{onDeployment?: boolean}} [o] `false` when the running bundle is not the deployed one
 * @returns {string[]} the facts that do NOT hold, in repair order; empty means satisfied
 */
export function divergences(s, { onDeployment = true } = {}) {
  const out = [];
  if (s.locked === 'signedOut') out.push('signedOut');
  if (!onDeployment) out.push('staleBundle');
  if (s.locked === 'LOCKED') out.push('gateUp');
  if ((s.overlays ?? 0) > 0) out.push('overlayOpen');
  if (!/^\/chat(?:\/|$)/.test(s.path ?? '')) out.push('wrongRoute');
  if (s.locked === 'unlocked' && !s.composer && (s.path ?? '').startsWith('/chat')) out.push('notMounted');
  return out;
}

/**
 * THE NEXT REPAIR for a state, or why there is none. Pure.
 *
 * Order matters and is the whole point: a signed-out client cannot be repaired here; a stale bundle
 * is reloaded FIRST on the web (every other repair would be thrown away by the reload, and the gate
 * comes back after it); then the PIN, then overlays (an overlay is what stops a click landing), then
 * the route, then a web client that is still not mounted.
 *
 * @param {object} s a parsed {@link STATE_PROBE}
 * @param {{isPhone: boolean, onDeployment?: boolean}} o
 * @returns {{act: 'none'|'refuse'|'reload'|'pin'|'overlays'|'route', why: string, erases?: string}}
 */
export function planStart(s, { isPhone, onDeployment = true }) {
  const d = divergences(s, { onDeployment: isPhone ? true : onDeployment });
  if (d.length === 0) return { act: 'none', why: 'already at the starting point' };
  if (d[0] === 'signedOut') {
    return { act: 'refuse', why: 'signed out: run login.mjs first (a precondition the run did not meet, not a defect)' };
  }
  if (d[0] === 'staleBundle') {
    return {
      act: 'reload',
      why: 'the running bundle is not the deployed one',
      erases: 'the page state of the client (the PIN gate comes back after it)',
    };
  }
  if (d[0] === 'gateUp') return { act: 'pin', why: 'the PIN gate is up' };
  if (d[0] === 'overlayOpen') {
    return {
      act: 'overlays',
      why: `${s.overlays} overlay(s) open`,
      erases: `${s.overlays} open dialog(s)${s.overlayLabels?.length ? `: ${s.overlayLabels.join(' | ')}` : ''}`,
    };
  }
  if (d[0] === 'wrongRoute') {
    return { act: 'route', why: `on ${s.path}, not /chat`, erases: `the screen ${s.path}` };
  }
  // Not mounted: a web client is reloaded (logged REPAIR); a phone must never be, so it is refused
  // with the reason and the human or the caller decides (relaunch is a row's subject, not a repair).
  if (isPhone) return { act: 'refuse', why: 'the chat is not mounted on a phone: a reload would re-lock the PIN; relaunch it deliberately' };
  return { act: 'reload', why: 'the chat did not mount', erases: 'the page state of the client' };
}

/**
 * Brings ONE client to the starting point and ASSERTS it. Effects are injected so the loop is
 * pinned by a self-test; `defaultEffects` carries the real ones.
 *
 * @param {object} cx the CDP connection
 * @param {{isPhone: boolean, label?: string, effects?: object, log?: (l: string) => void}} o
 * @returns {Promise<{ok: boolean, label: string, repairs: {act: string, why: string, erases?: string}[], state: object, refused?: string}>}
 */
export async function startAt(cx, { isPhone, label = 'client', effects, log = (l) => console.log(l) }) {
  const fx = effects ?? (await defaultEffects(cx, { isPhone }));
  const repairs = [];
  log(`[startpoint] ${label}: reading the state`);
  let state = await fx.read();
  for (let round = 0; round <= MAX_ROUNDS; round++) {
    const onDeployment = isPhone ? true : await fx.onDeployment();
    const plan = planStart(state, { isPhone, onDeployment });
    if (plan.act === 'none') {
      log(`[startpoint] ${label}: ${repairs.length ? `at the starting point after ${repairs.length} repair(s)` : 'already at the starting point, nothing touched'}`);
      return { ok: true, label, repairs, state };
    }
    if (plan.act === 'refuse') {
      log(`[startpoint] ${label}: REFUSED - ${plan.why}`);
      return { ok: false, label, repairs, state, refused: plan.why };
    }
    if (round === MAX_ROUNDS) break;
    // SAYS WHAT IT ERASES BEFORE ERASING IT.
    log(`[startpoint] ${label}: REPAIR ${plan.act} - ${plan.why}${plan.erases ? ` (erases: ${plan.erases})` : ''}`);
    repairs.push(plan);
    await fx[plan.act]();
    state = await fx.read();
  }
  const left = divergences(state).join(', ');
  log(`[startpoint] ${label}: DID NOT SETTLE after ${MAX_ROUNDS} repair(s) - still diverging: ${left || '(bundle)'}`);
  return { ok: false, label, repairs, state, refused: `did not settle: ${left}` };
}

/**
 * The real effects over a CDP connection. Imports are dynamic so this module (and its self-test)
 * loads on a checkout with no `names.mjs`.
 */
export async function defaultEffects(cx, { isPhone }) {
  const chat = await import('./chat.mjs');
  const read = async () => JSON.parse(await chat.evaluate(cx, STATE_PROBE));
  return {
    read,
    async onDeployment() {
      const { deployedBundleId, runningBundleId } = await import('./bundle.mjs');
      return (await runningBundleId(cx)) === (await deployedBundleId());
    },
    async reload() {
      const { deployedBundleId, reloadOntoBundle } = await import('./bundle.mjs');
      const r = await reloadOntoBundle(cx, await deployedBundleId());
      if (r.tookMs === 0) await cx.send('Page.reload', { ignoreCache: false }).catch(() => {});
      await chat.until(cx, `document.readyState === 'complete'`, 30000).catch(() => null);
    },
    async pin() {
      const { spawnPin } = await import('./pinspawn.mjs');
      const { resolveDevices } = await import('./device.mjs');
      const [t] = resolveDevices(['--ports', String(cx.port)]);
      if (!t?.account) throw new Error(`startpoint: no account known for port ${cx.port}, cannot type its PIN`);
      const said = spawnPin({ port: cx.port, account: t.account, match: isPhone ? '' : chat.APP_TAB });
      console.log(`[startpoint] pin: ${said}`);
    },
    async overlays() {
      const cleared = await chat.clearOverlays(cx);
      console.log(`[startpoint] overlays cleared: ${JSON.stringify(cleared)}`);
    },
    async route() {
      // A phone navigates in-app (a reload there re-locks the PIN); a browser may be sent to /chat.
      if (isPhone) await chat.ensureChat(cx);
      else await chat.goto(cx, '/chat');
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { client } = await import('./chat.mjs');
  const { PORTS } = await import('./names.mjs');
  const { resolveDevices } = await import('./device.mjs');
  const { isOnTheDeployment } = await import('./bundle.mjs');
  const targets = resolveDevices(process.argv.slice(2), {
    fallback: Object.keys(PORTS).filter(isOnTheDeployment),
  });
  let allOk = true;
  for (const t of targets) {
    const cx = await client(t.port, null, { focus: false });
    try {
      const r = await startAt(cx, { isPhone: t.isPhone, label: t.device ?? String(t.port) });
      allOk &&= r.ok;
    } finally {
      cx.close();
    }
  }
  process.exitCode = allOk ? 0 : 1;
}
