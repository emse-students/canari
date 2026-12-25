#!/usr/bin/env node
/**
 * Dependency-free Chrome DevTools Protocol driver for the cross-client test campaign
 * (docs/wiki/cross-client-testing.md).
 *
 * There is no Playwright or Puppeteer here, and chrome-devtools-mcp bundles its copy where
 * nothing else can require it. Node 24 exposes a global WebSocket, so this is the whole client.
 *
 * ONE driver, ALL THREE clients:
 *   W1  - desktop Chrome, the OWNER account:  --port 9224
 *   W2  - desktop Chrome, the PEER account:   --port 9223
 *   A1  - the Tauri WebView on the phone, the owner's second device, reached through
 *         `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`:  --port 9333
 *   I1  - the iOS app's WKWebView, through `pymobiledevice3 webinspector cdp` (`PORTS.I1`); its
 *         `Input.*` frames become WDA touches and keys (`webkit-input.mjs`) under CANARI_PHONE=ios
 * W1 was planned on the chrome-devtools MCP; its own Chrome + this driver is strictly better,
 * because a password then never has to appear as a tool-call argument in the transcript.
 *
 * Usage:
 *   bun cdp.mjs --port 9223 targets
 *   bun cdp.mjs --port 9223 nav https://dev.canari-emse.fr
 *   bun cdp.mjs --port 9223 snapshot            # compact list of interactive elements
 *   bun cdp.mjs --port 9223 eval "location.href"
 *   bun cdp.mjs --port 9223 click "text=Se connecter"
 *   bun cdp.mjs --port 9223 fill "input[name=username]" "someone"
 *   bun cdp.mjs --port 9223 key Enter
 *   bun cdp.mjs --port 9223 wait "text=Conversations" 15000
 *   bun cdp.mjs --port 9223 screenshot out.png
 *   bun cdp.mjs --port 9223 offline | online
 *
 * Design notes that cost time to learn, keep them:
 * - Svelte does NOT react to `input.value = x`. Every text entry goes through Input.insertText
 *   (trusted, fires beforeinput/input) after a real click to focus. Never assign .value.
 * - Clicks are real Input.dispatchMouseEvent at the element's centre, not element.click(), so
 *   pointer handlers and :active styling behave as they do for a user.
 * - A per-page WebSocket survives same-target navigations, which is all this campaign needs.
 */

import { EstateRefusedError, refuseForeignPage, registeredAttachOrigin } from './estate-target.mjs';
import { WebKitInputUnsupported, isWebKitInputTarget, webkitInput } from './webkit-input.mjs';

/** True only when this file is the process entry point, so it can also be imported as a module. */
const IS_CLI = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

const argv = process.argv.slice(2);
let port = 9223;
let targetIndex = 0;
let targetMatch = null;
// Only when run as a CLI: an importer has its own flags, and parsing theirs would reject them.
while (IS_CLI && argv[0] && argv[0].startsWith('--')) {
  const flag = argv.shift();
  if (flag === '--port') port = Number(argv.shift());
  else if (flag === '--index') targetIndex = Number(argv.shift());
  else if (flag === '--match') targetMatch = argv.shift();
  else throw new Error(`unknown flag ${flag}`);
}
const cmd = IS_CLI ? argv.shift() : null;

/** Page-side selector resolver. `text=` matches visible text, anything else is a CSS selector. */
export const RESOLVE = `(function (sel) {
  // A HIT MUST BE CLICKABLE AT ITS OWN CENTRE - one implementation, used by BOTH branches.
  //
  // It lived only inside the text= branch, and the CSS branch's bare querySelector is what made the
  // phone look like a device with no navigation. On A1 there are TWO 'a[href="/communities"]': the
  // collapsed sidebar rail, 0x0, first in DOM order, and the BOTTOM NAV, 109x64 and plainly on
  // screen. querySelector returns the rail, so every click aimed at the void - and the rig concluded
  // there was "no click path to /communities on the phone yet", wrote that sentence into two
  // modules, and paid for it with a full page load per channel open, a PIN re-lock and the
  // runCallback exception that dirtied every phone channel row. Measured 2026-09-07: 2 anchors, the
  // second visible at y=857 on a 436x945 viewport.
  var clickableAtOwnCentre = function (e) {
    var r = e.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) {
      e.scrollIntoView({ block: 'center', inline: 'center' });
      r = e.getBoundingClientRect();
    }
    var at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!at && (at === e || e.contains(at));
  };
  if (sel.startsWith('text=')) {
    var needle = sel.slice(5).trim().toLowerCase();
    var all = Array.prototype.slice.call(document.querySelectorAll('button, a, [role="button"], [role="link"], [role="menuitem"], input[type="submit"], label, li, summary, span, div, p, h1, h2, h3'));
    var hits = all.filter(function (e) {
      // BOTH, not the first non-empty: a community button's innerText is its avatar initials
      // ("CD") while only its aria-label carries the name, so falling back would never look.
      var t = ((e.innerText || e.value || '') + ' ' + (e.getAttribute('aria-label') || '')).trim().toLowerCase();
      if (!t || t.indexOf(needle) === -1) return false;
      var r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    // CLICKABILITY IS TESTED BEFORE "INNERMOST", NOT AFTER, AND A 1x1 SPAN IS WHY.
    //
    // An element nobody can press cannot be the innermost thing a person meant to press - but it
    // was still allowed to ELIMINATE the ancestor that could be pressed, and screen-reader labels
    // are exactly that shape. Measured on A1 2026-09-17, a text= lookup for Discussions on /posts:
    // six hits, and the innermost was a 1x1 sr-only SPAN at (272,897) whose centre hit-tests to an
    // svg outside it. It passed the width test, knocked out the 109x48 bottom-nav anchor that
    // CONTAINS it, then failed the clickable test at the end - so the resolver returned null and
    // ensureChat died with "no stable element", which reads as a phone with no navigation. It is
    // the same class as the 0x0 rail this function was already written against, one pixel larger.
    //
    // Filtering first preserves both rules it is built on and costs nothing: a scroll container's
    // centre is empty space, so it is dropped here instead of by the old trailing filter, and the
    // avatar whose centre belongs to a nav link is dropped before it can outrank the row that
    // visibly says the name.
    var clickable = hits.filter(clickableAtOwnCentre);
    var innermost = clickable.filter(function (e) {
      return !clickable.some(function (o) { return o !== e && e.contains(o); });
    });

    // VISIBLE TEXT BEATS A LABEL. Sorting by innerText length alone hands victory to whatever has
    // NO innerText at all - and a DM row ships an avatar whose aria-label is "Avatar de <name>"
    // and whose innerText is empty, so the avatar won every time while the row carrying the name
    // lost. Matching on aria-label still has to exist (a community button's innerText is its
    // initials), it just must never outrank an element that visibly says the thing.
    var textual = innermost.filter(function (e) {
      return ((e.innerText || e.value || '').toLowerCase().indexOf(needle) !== -1);
    });
    var pool = textual.length ? textual : innermost;
    pool.sort(function (a, b) { return (a.innerText || '').length - (b.innerText || '').length; });

    // Every candidate here is already clickable at its own centre - see the filter above, which is
    // where that test moved to. Returning null when nothing qualifies makes the caller fail loudly,
    // which is the point: a wrong click is worse than no click.
    return pool[0] || null;
  }

  // ONE MATCH IS UNAMBIGUOUS AND STAYS UNTOUCHED - this must not start hiding a selector that
  // resolves to exactly one unclickable element, because that is a finding the caller has to see
  // (whyNotStable names it - NO BACKTICKS IN HERE, this comment is inside a template literal and a
  // quoted identifier would close it). It was AMBIGUITY that DOM order decided: with several
  // matches, the one a person could actually press is the one the caller meant, and preferring it
  // is the same rule the text= branch has always applied. Still falls back to the first when none
  // qualifies, so an all-hidden selector fails exactly where and how it did before.
  var hits = Array.prototype.slice.call(document.querySelectorAll(sel));
  if (hits.length < 2) return hits[0] || null;
  return hits.filter(clickableAtOwnCentre)[0] || hits[0];
})`;

/**
 * The page targets a devtools endpoint is serving, WITHIN A BOUND.
 *
 * THE BOUND IS THE WHOLE POINT, AND ITS ABSENCE HUNG THE RIG FOR EVER. A port nobody listens on
 * refuses the connection instantly, which is why an unbounded `fetch` looked safe for a year - but
 * `adb forward` ACCEPTS the TCP connection on the workstation and only then discovers that the
 * device-side socket is gone, so the request sits open with no response and no error. That is the
 * ordinary state of a phone: the forward outlives the process it was created for (a browser killed
 * between two runs leaves `webview_devtools_remote_<pid>` behind in `adb forward --list`). Measured
 * 2026-09-04 - `login.mjs --device A1` printed its first line and then hung, and a caller's
 * `.catch(() => [])` cannot rescue a promise that never settles.
 *
 * `AbortSignal.timeout` therefore turns "forwarded but dead" into the same answer as "nothing
 * there": a rejection the caller already handles. The default is generous for a localhost JSON read
 * and still short enough that a poll loop keeps polling.
 */
export async function listTargets(p = port, timeoutMs = 2000) {
  const pages = await pagesOn(p, timeoutMs);
  // THE ONE ATTACH PATH REFUSES A FOREIGN PAGE (R1 review, 2026-10-24). Every runner finds the tab it
  // drives here, so a profile still sitting on production - or on any page that is not the estate,
  // a Tauri scheme, an inert page or an identity provider - stops the run before a CDP socket exists.
  // An ALLOWLIST: the denylist it replaced let `https://canari-emse.fr./chat` through.
  await ensureEstate();
  for (const t of pages) refuseForeignPage(String(t.url));
  return pages;
}

/** Every page target on a devtools endpoint, bounded (see {@link listTargets}), judged by nobody yet. */
async function pagesOn(p, timeoutMs) {
  const res = await fetch(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  const all = await res.json();
  return all.filter((t) => t.type === 'page' && !String(t.url).startsWith('devtools://'));
}

/**
 * The pages of a browser the rig does NOT own, for a caller that will attach to ONE of them: the
 * phone's own Chrome, where the IdP form opens beside whatever tabs the phone's user left there
 * (R1 low finding). Judging every tab there would stop a sign-in on a news page nobody drives.
 *
 * NOTHING IS WEAKENED FOR WHAT THE RIG DRIVES: the caller picks its candidates, and every one it
 * connects to goes through {@link judgedTarget} first; every navigation it sends is judged by
 * `connect` as before. A browser the rig launches and drives is listed with {@link listTargets}.
 */
export async function untrustedBrowserPages(p = port, timeoutMs = 2000) {
  await ensureEstate();
  return pagesOn(p, timeoutMs);
}

/** `target` unchanged once its page passes the allowlist, or a refusal - for {@link untrustedBrowserPages}. */
export function judgedTarget(target) {
  refuseForeignPage(String(target.url));
  return target;
}

/**
 * Loads `site.mjs` - the only door to `SITE`, which registers the estate pages are judged against -
 * when nothing in this process has yet. Dynamic, so this module stays importable on a checkout with
 * no `names.mjs` (the CI self-tests import it and never attach to a page).
 */
async function ensureEstate() {
  if (!registeredAttachOrigin()) await import('./site.mjs');
}

/**
 * For a poll that reads "nothing answered" as "no tab yet": a transport failure becomes `[]`, a
 * REFUSAL of a foreign page is rethrown - it is an answer, and swallowing it would make the guard a
 * silent "no tab" instead of a stop.
 */
export function noTargetsOnTransportFailure(e) {
  if (e instanceof EstateRefusedError) throw e;
  return [];
}

/** CDP methods that send a page somewhere, and the parameter that says where. */
const NAVIGATIONS = { 'Page.navigate': 'url', 'Target.createTarget': 'url' };

/**
 * Opens a CDP connection. `ready` is BOUNDED, which is the half that was missing.
 *
 * IT IS THE SAME DEFECT `listTargets` CARRIED, one layer down: a forwarded port whose target is gone
 * still ACCEPTS the TCP connection, so the socket neither opens nor errors and `ready` never settles.
 * A `.catch()` cannot help a promise that does not reject, so the caller hangs for ever rather than
 * failing - `login.mjs --device A1` spent 240 s on its first line that way. Every wait in this rig
 * has to end in a fact or an accusation, and this one now ends in an accusation that names the URL.
 *
 * The bound is deliberately short: a devtools handshake on a LOCAL forward is a few milliseconds, so
 * anything approaching a second is a dead endpoint rather than a slow one.
 */
export function connect(wsUrl, readyTimeoutMs = 5000) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const events = [];
  /** Synchronous subscribers by method - see `on` below. */
  const listeners = new Map();
  const ready = new Promise((resolve, reject) => {
    // Unref'd for the reason the command timer below is: an armed timer keeps Node alive, so a run
    // that had finished would still sit here until it fired.
    const timer = setTimeout(
      () => reject(new Error(`ws never opened within ${readyTimeoutMs}ms: ${wsUrl}`)),
      readyTimeoutMs,
    );
    timer.unref?.();
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener('error', (e) => {
      clearTimeout(timer);
      reject(new Error(`ws error: ${e.message || e.type}`));
    });
  });
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, method, from } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) {
        // NAMED AND LOCATED, because an anonymous one cost a dozen runs. A CDP error is built HERE,
        // in a message handler, so its own stack is this listener and nothing else - every failure
        // in the campaign recorded `Inspected target navigated or closed (-32000)` with no method
        // and no caller, and TYPE-4 and READ-7 turned out to be two different faults wearing the
        // same sentence. The method is known at send time and so is the caller, so both are carried
        // across the async boundary rather than reconstructed after it.
        const err = new Error(`${msg.error.message} (${msg.error.code}) on ${method}`);
        if (from) err.stack = `${err.message}\n${from}`;
        reject(err);
      } else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
      for (const fn of listeners.get(msg.method) ?? []) {
        // A listener that throws must not stop the others or the transport; it is LOGGED, because
        // a swallowed branch leaves nothing else.
        try {
          fn(msg.params ?? {}, msg);
        } catch (e) {
          console.log(`  [cdp] listener for ${msg.method} threw: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  });
  // The timer MUST be cleared on the reply, and unref'd besides: an armed 30 s timeout keeps
  // Node's event loop alive, so every command "took" 30 s after its answer had already arrived.
  const cdpSend = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      // CAPTURED SYNCHRONOUSLY, which is the whole point: by the time the answer comes back this
      // call frame is gone, and a stack taken in the handler names the handler. Two lines dropped so
      // the first frame is the caller rather than this function.
      const from = String(new Error().stack ?? '')
        .split(/\r?\n/)
        .slice(2)
        .join('\n');
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`timeout on ${method}`));
        }
      }, 30000);
      timer.unref?.();
      pending.set(id, {
        method,
        from,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  // WHETHER THE SOCKET IS STILL THERE IS A FACT, AND ASKING COSTS NOTHING.
  //
  // `ws.send` on a CLOSED socket does not throw here - the frame goes nowhere, no reply ever
  // arrives, and the caller learns thirty seconds later from the timeout above. Measured
  // 2026-09-24: one `Runtime.evaluate` against a closed client cost 30 002 ms where a live one cost
  // 8 ms. That is the rig's own rule broken by its own transport - never learn by FAILING what a
  // fact could have told you - and it matters most to callers that decorate a verdict rather than
  // produce it, where a dead client must cost a sentence and not half a minute.
  //
  // A PREDICATE, NOT THE SOCKET. Handing out `ws` would let a caller send frames around `send`,
  // which is where the pending map, the stack capture and the timeout live.
  //
  // THE iPHONE'S WebView HAS NO `Input` DOMAIN, so its connection's `send` performs every `Input.*`
  // frame as a WDA touch or key (`webkit-input.mjs`, docs/wiki/cross-client-ios.md C1). Decided per
  // connection, from `CANARI_PHONE=ios` and the bridge port; every other connection keeps `cdpSend`
  // itself, unwrapped.
  const webkit = isWebKitInputTarget(wsUrl);
  // A NAVIGATION IS JUDGED BEFORE IT IS SENT, by the same allowlist as an attach: a runner's
  // `--url` or a stale literal must not take an attached page to production.
  const guarded = (method, params = {}) =>
    NAVIGATIONS[method] ? ensureEstate().then(() => (refuseForeignPage(String(params[NAVIGATIONS[method]])), cdpSend(method, params))) : cdpSend(method, params);
  const send = webkit ? webkitInput(guarded) : guarded;
  // AN EVENT THAT MUST BE ANSWERED, NOT ONLY OBSERVED. `events` is a log a waiter scans; a paused
  // `Fetch.requestPaused` holds the page's request until somebody answers it, so polling the log
  // would add the poll interval to EVERY intercepted request. `on` calls the subscriber as the frame
  // arrives and returns the unsubscribe (`fault.mjs` is its first user).
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(fn);
    return () => listeners.get(method)?.delete(fn);
  };
  return { ready, send, events, on, close: () => ws.close(), isOpen: () => ws.readyState === 1, webkitInput: webkit };
}

/** Evaluates an expression in the page and returns its value, awaiting promises. */
export async function evaluate(cx, expression) {
  const r = await cx.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error(`page exception: ${d.exception?.description || d.text}`);
  }
  return r.result.value;
}


/**
 * Reloads a page and waits for the load to FIRE, not for a poll to succeed.
 *
 * **POLLING ACROSS YOUR OWN RELOAD IS A RACE YOU CREATED.** `until(cx, "document.readyState ===
 * 'complete'")` after `Page.reload` sends `Runtime.evaluate` every 60 ms into a target whose
 * execution context is being torn down by the reload the same check just asked for. When a poll
 * lands inside that window CDP answers `Inspected target navigated or closed (-32000)` and the check
 * ERRORs - three times in four on READ-7, measured 2026-09-04, with no verdict and a message naming
 * a CDP condition rather than anything in this rig.
 *
 * The reload is a FACT this caller already has, so the wait is built on the event the browser sends
 * when it is done rather than on asking a dying context whether it is finished. `Page.enable` is
 * idempotent, and `connect()` already collects every `method`-bearing frame, so the load event is
 * waiting in `cx.events` whether or not anything was listening at the instant it arrived - which
 * closes the other half of the same race, a load that completes before the wait begins.
 */
export async function reloadAndWait(cx, { ignoreCache = false, timeoutMs = 20000 } = {}) {
  await cx.send('Page.enable');
  const before = cx.events.length;
  const t0 = Date.now();
  await cx.send('Page.reload', { ignoreCache });
  while (Date.now() - t0 < timeoutMs) {
    if (cx.events.slice(before).some((m) => m.method === 'Page.loadEventFired')) {
      return Date.now() - t0;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`reloadAndWait: no Page.loadEventFired within ${timeoutMs}ms`);
}

/**
 * Polls a page-side boolean until true. Returns the elapsed ms, or throws on timeout.
 *
 * **A NAVIGATION IS A STATE OF THE PAGE, NOT A FAILURE OF THIS INSTRUMENT.** A poll that lands while
 * an execution context is being replaced gets `Inspected target navigated or closed (-32000)`, and
 * this used to turn straight into an `ERROR` verdict - a message naming a CDP condition, no
 * location, and nothing about the check. TYPE-4 spent a dozen runs on it (2026-09-04) before the
 * frames were carried: `armCut` reloaded the page and then polled `document.readyState` on the
 * context that reload was tearing down. Reloads that no caller asked for produce the same thing -
 * SvelteKit reloads a tab by itself when `version.json` moves, which `bundle.mjs` is entirely about.
 *
 * So a destroyed context COUNTS AS "not true yet" and the poll continues. Nothing is hidden by that:
 * the deadline is unchanged, and a wait that ends in a timeout says how many navigations it saw, so
 * a page reloading in a loop reads as exactly that rather than as a predicate that never held. What
 * it must not become is a way to WAIT OUT a reload you issued yourself - `reloadAndWait` is the
 * fact-based primitive for that, and it exists because polling across your own reload is a race you
 * created.
 */
export async function until(cx, predicate, timeoutMs = 20000, stepMs = 60) {
  const t0 = Date.now();
  let navigations = 0;
  while (Date.now() - t0 < timeoutMs) {
    try {
      if (await evaluate(cx, `!!(${predicate})`)) return Date.now() - t0;
    } catch (e) {
      if (!/navigated or closed/.test(String(e?.message ?? e))) throw e;
      navigations += 1;
    }
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(
    `until() timed out after ${timeoutMs}ms: ${predicate}` +
      (navigations ? ` (the target navigated or closed under ${navigations} of the polls)` : '')
  );
}

/**
 * Page-side predicate: is this element under an animation that is going to END?
 *
 * IT ANSWERS A QUESTION NO PAIR OF SAMPLES CAN - is this thing moving RIGHT NOW. `getAnimations()`
 * is the page's own answer, and it covers a CSS animation, a CSS transition and a Svelte transition
 * alike. The walk goes up the ancestors because an element rarely carries its own motion: a modal's
 * entry `fly` is on the PANEL and every control inside it travels as a passenger.
 *
 * `pending` counts as moving. An animation created this frame has not started painting, so the rect
 * still reads as its resting place - which is precisely the window that made a confirm button get
 * clicked 24 px below itself.
 *
 * INFINITE ANIMATIONS ARE NOT MOTION TO WAIT FOR. A spinner or a pulse never settles, so counting it
 * would hang every click near a loader for the whole budget and then report the element unfindable.
 * Only an animation with an end can be waited out.
 *
 * Exported because the callers that compute their own coordinates - the hovered action rows inside a
 * message bubble, which cannot be named by a selector - need the same answer, and a second copy of
 * this walk is how one fix becomes two behaviours.
 */
export const IS_MOVING_FN = `(function (el) {
  if (!el || typeof el.getAnimations !== 'function') return false;
  for (var n = el; n; n = n.parentElement) {
    var as = n.getAnimations();
    for (var i = 0; i < as.length; i++) {
      var a = as[i];
      if (a.playState !== 'running' && a.playState !== 'pending') continue;
      var iterations = 1;
      try { iterations = a.effect.getTiming().iterations; } catch (e) { iterations = 1; }
      if (iterations === Infinity || iterations === null) continue;
      return true;
    }
  }
  return false;
})`;

/**
 * Scrolls the element into view and returns viewport-centre coordinates, or null.
 *
 * `moving` travels WITH the coordinates on purpose: a point and the question of whether it is still
 * true are one answer, not two, and splitting them is what let a caller aim at a rect that had
 * already been superseded. See `IS_MOVING_FN` for what it means.
 */
export async function centreOf(cx, selector) {
  return evaluate(
    cx,
    `(function () {
      var el = ${RESOLVE}(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      var r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, tag: el.tagName, moving: ${IS_MOVING_FN}(el), text: (el.innerText || el.value || '').slice(0, 80) };
    })()`,
  );
}

/**
 * A centre that is still true when the click lands.
 *
 * ON THE PHONE THE LAYOUT MOVES UNDER THE MEASUREMENT. Focusing the composer opens the soft
 * keyboard, the WebView is resized to the space left, and the send button jumps from y=859 to
 * y=511 - so a rect read a moment earlier aims a tap at empty page. It fails in the worst possible
 * way: the touch is delivered, `document.elementFromPoint` at the OLD spot answers <html>, no
 * click is synthesised, and the draft simply stays in the composer. That is what made MSG-8b read
 * as a lost message (2026-08-06).
 *
 * So: poll until the rect stops moving, then hit-test the integer coordinates that will actually
 * be dispatched. Returns null when the element cannot be pinned down, which the caller must treat
 * as a failure rather than clicking anyway.
 *
 * TWO IDENTICAL SAMPLES ARE NOT A PROOF OF REST - they only prove the element was not SEEN moving.
 * An entry animation that has not begun to paint reads exactly like a settled rect, and a
 * background tab does not advance one at all. Measured on 2026-08-16: the delete-confirmation
 * button was clicked 24 px below itself - `dx=0`, `dy=24`, and 24 is precisely the amplitude of the
 * modal's `in:fly={{ duration: 220, y: 24 }}`. The centre was taken at the animation's START and
 * dispatched after its END, so the point landed in the footer that holds the button and the click
 * did nothing at all. Three checks were losing runs to it (MUT-7, MUT-8, MUT-19), in both venues,
 * on roughly one call in six.
 *
 * The repair is a PROOF, not a longer wait: the page is asked whether the element is animating, and
 * a moving element resets the stability count instead of feeding it. A duration would have been a
 * guess at every animation in the app; `getAnimations()` is the answer for all of them at once.
 */
export async function stableCentreOf(cx, selector, timeoutMs = 4000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    const p = await centreOf(cx, selector);
    if (!p || p.moving) {
      last = null;
      await new Promise((r) => setTimeout(r, 120));
      continue;
    }
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    if (last && last.x === x && last.y === y) {
      const ok = await evaluate(
        cx,
        `(function () {
          var el = ${RESOLVE}(${JSON.stringify(selector)});
          var hit = document.elementFromPoint(${x}, ${y});
          return !!el && !!hit && (hit === el || el.contains(hit));
        })()`
      );
      if (ok) return { ...p, x, y };
    }
    last = { x, y };
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

/**
 * `stableCentreOf` for a point the CALLER computes, because some targets have no selector.
 *
 * A hovered action row inside a message bubble, a reaction in the emoji picker, a sheet icon on the
 * phone: each is found by walking the DOM from a message row, which `RESOLVE` cannot express. Those
 * helpers therefore computed a rect and clicked it - inheriting no hit test, no recorder and, once
 * `stableCentreOf` learnt to wait out animations, not that either. MUT-12 named the consequence on
 * the first run that could see it: `the 🎉 click was taken by "EMOJI-PICKER" (target was ANIMATING
 * when measured)`. The picker was still opening.
 *
 * `expression` must evaluate to a JSON string of `{x, y, moving, ...}`, or `null` while the target
 * does not exist yet, or `{blocked: '...'}` when it exists but is covered. ALL THREE ARE POLLED
 * rather than thrown on: "not there yet", "covered" and "moving" are the same sentence at three
 * moments of one animation, and a helper that threw on the first two while waiting out the third
 * would just fail earlier. The last observation is returned on timeout so the caller can say WHICH
 * of them it died on.
 */
export async function stablePoint(cx, expression, timeoutMs = 4000) {
  const t0 = Date.now();
  let last = null;
  let seen = null;
  while (Date.now() - t0 < timeoutMs) {
    const raw = await evaluate(cx, expression);
    seen = raw && raw !== 'null' ? JSON.parse(raw) : null;
    if (seen && !seen.blocked && !seen.moving) {
      const x = Math.round(seen.x);
      const y = Math.round(seen.y);
      if (last && last.x === x && last.y === y) return { ...seen, x, y };
      last = { x, y };
    } else {
      last = null;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  return { timedOut: true, last: seen };
}

/**
 * Why `stableCentreOf` gave up - absent, never still, or never on top.
 *
 * `no stable element for selector: X` covers three causes with opposite fixes and states none of
 * them, which is the fault this file keeps re-learning. The animation wait made it worse before it
 * made it better: an element blocked by a motion nobody has named now fails EVERY time instead of
 * one time in six, and the message was the same sentence either way.
 *
 * The animating ancestor is NAMED, because "something is moving" is not actionable and the walk
 * already knows which node it stopped at. Read on failure only - it is a diagnostic, not a gate.
 */
export async function whyNotStable(cx, selector) {
  return JSON.parse(
    await evaluate(
      cx,
      `JSON.stringify((function () {
        var el = ${RESOLVE}(${JSON.stringify(selector)});
        if (!el) return { found: false };
        var r = el.getBoundingClientRect();
        var x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
        var hit = document.elementFromPoint(x, y);
        var blocking = null;
        for (var n = el; n && !blocking; n = n.parentElement) {
          var as = n.getAnimations ? n.getAnimations() : [];
          for (var i = 0; i < as.length; i++) {
            var a = as[i];
            if (a.playState !== 'running' && a.playState !== 'pending') continue;
            var t = {};
            try { t = a.effect.getTiming(); } catch (e) { t = {}; }
            if (t.iterations === Infinity || t.iterations === null) continue;
            blocking = {
              on: n.tagName + '.' + String(n.className || '').slice(0, 60),
              name: a.animationName || a.transitionProperty || '(unnamed)',
              playState: a.playState,
              durationMs: t.duration || null,
              iterations: t.iterations === undefined ? null : t.iterations
            };
            break;
          }
        }
        // THE FOURTH CAUSE, and the one whatIsOnTop states worst: a modal panel someone left open.
        // It reads as DIV.fixed z-[280] ... bg-black/40 - a tag and a class list that name nothing
        // a reader can act on, and identifying the panel behind it cost a hand-driven DOM dig on
        // 2026-08-20 for two checks that failed several steps downstream of the gesture that opened
        // it. The dialog carries its own aria-label, so the answer is one walk up from the blocker.
        var covering = null;
        for (var m = hit; m; m = m.parentElement) {
          if (m.getAttribute && m.getAttribute('role') === 'dialog') {
            covering = (m.getAttribute('aria-label') || '(unlabelled dialog)').slice(0, 60);
            break;
          }
        }
        // A full-screen backdrop is usually a SIBLING of the dialog rather than its ancestor, so the
        // walk above misses it and the panel is named from the document instead. Reported under a
        // different key: "the dialog is over me" and "a dialog is open somewhere" are not the same
        // claim, and the second one must not be read as the first.
        var openDialogs = [].slice.call(document.querySelectorAll('[role=dialog][aria-modal=true]'))
          .map(function (d) { return (d.getAttribute('aria-label') || '(unlabelled dialog)').slice(0, 60); });
        return {
          found: true,
          rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)],
          onTopAtOwnCentre: !!(hit && (hit === el || el.contains(hit))),
          whatIsOnTop: hit ? hit.tagName + '.' + String(hit.className || '').slice(0, 60) : null,
          coveredByDialog: covering,
          dialogsOpen: openDialogs.length ? openDialogs : null,
          blocking: blocking
        };
      })())`
    )
  );
}

/**
 * PUTS THE POINTER BACK ON NEUTRAL GROUND, and it is a PRECONDITION rather than a courtesy.
 *
 * A synthetic pointer never leaves where it was put. `AppSidebar` expands on `onmouseenter` after a
 * hover-intent delay and dims a backdrop over the page while it is open, so a pointer left anywhere
 * over the left rail keeps the whole navigation drawer standing for the rest of the session - and
 * every hit-test in the sidebar then resolves to a nav link. Measured 2026-09-05 on W2: FWD-1 died
 * on `no stable element for selector: [data-conversation-tile="..."]`, naming
 * `A.group relative flex h-12 w-full ...` as what was on top, which reads as the conversation list
 * being broken. One `mouseMoved` to the right edge collapsed it and the tile was reachable again.
 *
 * The right edge at mid-height is chosen because nothing in this application opens on hovering it:
 * the rail is left, the header is top, the composer and the action bars are inside the pane.
 *
 * EXPORTED because a click is not the only thing that leaves a pointer somewhere. A run killed
 * mid-gesture leaves one too, and no amount of care at the click sites can undo that - so anything
 * that PICKS UP an existing client establishes this rather than assuming it.
 */
export async function parkPointer(cx) {
  const rest = await evaluate(
    cx,
    `JSON.stringify({ x: innerWidth - 3, y: Math.round(innerHeight / 2) })`
  );
  const { x, y } = JSON.parse(rest);
  await cx.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
}

/**
 * Dispatches ONE recorded click at a point, with the input modality the target actually listens to.
 *
 * THE TRAP, paid for on A1: mobile Chrome does NOT activate a button from
 * Input.dispatchMouseEvent - it wants touch. The failure is silent and looks like a rejected
 * form: the page never submits, and a hidden Material validation string ("Vous devez entrer
 * votre identifiant") is already in innerText, so a text dump reads exactly like a real error.
 * Desktop Chrome has maxTouchPoints === 0, the phone's WebView and Chrome do not.
 *
 * THIS IS A POINT-TAKING PRIMITIVE BECAUSE THE POINT IS THE ONLY PART THAT VARIES. A selector is
 * one way to find a point; a hovered action row inside a message bubble is another, and it cannot
 * be expressed as a selector at all. When `clickBubbleAction` computed its own coordinates it also
 * grew its own dispatch - and inherited NONE of what the lines below cost to learn: no recorder, no
 * pointer move, no parking. It clicked blind for as long as it existed. Everything that clicks goes
 * through here, and a new caller supplies a point and nothing else.
 *
 * @returns {{modality: 'touch'|'mouse', received: object|null}} `received` NAMES what took the
 *   click - the caller asserts on it, and `null` is not by itself a failure (see `lastClick`).
 */
export async function clickAtPoint(cx, x, y, { park = true, expect = null } = {}) {
  // EVERY ROUND TRIP BETWEEN THE MEASUREMENT AND THE DISPATCH IS DRIFT THE POINT CANNOT SURVIVE, and
  // this one bought nothing: `maxTouchPoints` is a property of the device behind the connection, so
  // it was being re-asked on every click of every run for an answer that cannot change. Cached on
  // the connection, it is asked once per browser per session.
  if (cx.__touch === undefined) cx.__touch = await evaluate(cx, 'navigator.maxTouchPoints > 0');
  const touch = cx.__touch;
  await armClickRecorder(cx, expect);

  if (touch) {
    const point = [{ x, y, radiusX: 12, radiusY: 12, force: 1 }];
    await cx.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point });
    await cx.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    // Move first. Chrome tracks a pointer position per target, and a press arriving at coordinates
    // the pointer has never occupied leaves the element un-hovered; components that open on
    // pointerdown after a hover-driven state change then never fire. Cheap, and it removes a whole
    // class of false failures.
    await cx.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, buttons: 0 });
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cx.send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        clickCount: 1,
        buttons: type === 'mousePressed' ? 1 : 0,
      });
    }
    // PARK THE POINTER AFTERWARDS. A synthetic pointer never leaves where it was put, so anything
    // that opens on hover stays open for the rest of the session: the collapsed nav rail expanded
    // over the conversation list and every later hit-test returned the NAV, which read exactly like
    // a layout bug in the app. Clicking is an event, not a resting state - so return the pointer to
    // neutral ground. Pass { park: false } where sustained hover is the thing under test.
    if (park) await parkPointer(cx);
  }
  return { modality: touch ? 'touch' : 'mouse', received: await lastClick(cx) };
}

/**
 * THE THREE HALVES OF A HELD POINTER, in the one spelling both gestures use.
 *
 * `dragTo` and `holdAndSlide` differ only in where the finger goes and whether it comes back up;
 * the press / move / release trio is identical, and it was written twice for about a day. Touch is
 * not mouse here for the reason `clickAtPoint` documents - the phone's WebView ignores synthetic
 * mouse events - so the branch belongs in ONE place rather than in every caller.
 *
 * `from` is only read by `press`: a move names its own coordinates, and a touch release carries no
 * point at all.
 */
function pointerDriver(cx, touch, from) {
  const press = touch
    ? () =>
        cx.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: from.x, y: from.y, radiusX: 12, radiusY: 12, force: 1 }],
        })
    : async () => {
        await cx.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y, buttons: 0 });
        await cx.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: from.x,
          y: from.y,
          button: 'left',
          clickCount: 1,
          buttons: 1,
        });
      };
  const move = (x, y) =>
    touch
      ? cx.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x, y, radiusX: 12, radiusY: 12, force: 1 }],
        })
      : cx.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
  const release = (x, y) =>
    touch
      ? cx.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      : cx.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x,
          y,
          button: 'left',
          clickCount: 1,
          buttons: 0,
        });
  return { press, move, release };
}

/**
 * HOLD A BUTTON, SLIDE A DISTANCE, AND OPTIONALLY DO NOT LET GO.
 *
 * `dragTo` cannot express either half of a threshold gesture. It slides to ANOTHER ELEMENT, and a
 * threshold is a DISTANCE - there is no node 96px to the left of the microphone to name. And it
 * always releases, while the states worth measuring in a held gesture exist only while the finger
 * is down: `VoiceRecorder`'s `holding` and `locked` are both gone by the time a release lands, so
 * a helper that always lifts can observe neither.
 *
 * Written for the voice note's three thresholds (2026-09-09) and immediately worth keeping: the
 * five outcomes of that component - keep, discard, lock, then send or discard from the lock - are
 * five different slides from the same button, and nothing else here can make one.
 *
 * `release: false` LEAVES THE POINTER DOWN, which is the point. Two consequences the caller owns:
 * measure over the SAME connection, because closing it resets the browser's touch state and the
 * next `touchMove` is refused with "Must send a TouchStart first"; and the page keeps believing a
 * finger is on the glass until something lifts it, so a run that ends here leaves that state behind.
 *
 * The slide is STEPPED rather than jumped for the reason `dragTo` documents at length: a component
 * reading a delta per move sees nothing at all in a single leap.
 *
 * IT IS NOT A CLICK, and calling it with no delta will not make one: a touch release at the point
 * of the press synthesises its click asynchronously and off this code path, so the button does not
 * fire. Measured on A1 while writing this - a `holdAndSlide` at the recorder's cancel button left
 * the recording locked and running. `realClick` is the atom that clicks, and it verifies the
 * landing; this one only presses, moves and lifts.
 *
 * @param {object} cx
 * @param {string} selector - the element whose CENTRE the pointer goes down on
 * @param {{holdMs?: number, dx?: number, dy?: number, steps?: number, release?: boolean}} [opts]
 * @returns {Promise<{from: {x:number,y:number}, to: {x:number,y:number}, released: boolean}>}
 */
export async function holdAndSlide(
  cx,
  selector,
  { holdMs = 600, dx = 0, dy = 0, steps = 6, release = true } = {}
) {
  // ON THE iPHONE A TOUCH IS PERFORMED AT ITS RELEASE (`webkit-input.mjs`): WDA has no finger that
  // stays down between two requests. A measurement taken "while held" would read a page no finger
  // had touched yet, so it is refused here, where the reason is still nameable.
  if (cx.webkitInput && !release) {
    throw new WebKitInputUnsupported(
      'holdAndSlide({ release: false })',
      'WDA performs a whole gesture per request; measure the state the release leaves instead',
    );
  }
  if (cx.__touch === undefined) cx.__touch = await evaluate(cx, 'navigator.maxTouchPoints > 0');
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  const from = await stableCentreOf(cx, selector);
  if (!from) {
    throw new Error(
      `no stable element for selector: ${selector} - ${JSON.stringify(await whyNotStable(cx, selector))}`
    );
  }
  const driver = pointerDriver(cx, cx.__touch, from);

  await driver.press();
  await pause(holdMs);

  const to = { x: Math.round(from.x + dx), y: Math.round(from.y + dy) };
  if (dx || dy) {
    for (let i = 1; i <= steps; i += 1) {
      await driver.move(Math.round(from.x + (dx * i) / steps), Math.round(from.y + (dy * i) / steps));
      await pause(40);
    }
  }
  if (release) await driver.release(to.x, to.y);
  return { from: { x: from.x, y: from.y }, to, released: release };
}

/**
 * Drags one element onto another with real pointer events, and reports where it went.
 *
 * A CLICK IS AN EVENT AND A DRAG IS A TRAJECTORY, which is why this cannot be built out of
 * {@link clickAtPoint}. `svelte-dnd-action` - what the community rail uses - starts a drag on
 * MOVEMENT past a threshold after a press, tracks the pointer to decide the insertion index, and
 * commits on release. A press and a release at two different points produce no drag at all: the
 * library never sees the crossing, so the list never reorders and the check reads as "the product
 * does not reorder". The intermediate moves ARE the gesture.
 *
 * BOTH CENTRES ARE RE-READ AFTER THE PRESS, because a dnd list moves under the pointer by design:
 * the placeholder shifts every sibling the moment the drag starts, so a target centre measured
 * before the press names a position nothing occupies by the time the pointer arrives.
 *
 * TOUCH IS NOT MOUSE HERE EITHER, for the reason `clickAtPoint` documents: the phone's WebView
 * ignores synthetic mouse events. The touch path also holds still for a moment after the press,
 * which is what `svelte-dnd-action` requires before it will lift on a touch device.
 *
 * @returns {{from: {x:number,y:number}, to: {x:number,y:number}, steps: number}}
 */
export async function dragTo(cx, fromSelector, toSelector, { steps = 14, holdMs = 120 } = {}) {
  if (cx.__touch === undefined) cx.__touch = await evaluate(cx, 'navigator.maxTouchPoints > 0');
  const touch = cx.__touch;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  const from = await stableCentreOf(cx, fromSelector);
  const { press, move, release } = pointerDriver(cx, touch, from);

  await press();
  await pause(holdMs);

  // RE-READ AFTER THE LIFT. Everything below the dragged item has already moved by now.
  const to = await stableCentreOf(cx, toSelector);
  for (let i = 1; i <= steps; i += 1) {
    await move(
      Math.round(from.x + ((to.x - from.x) * i) / steps),
      Math.round(from.y + ((to.y - from.y) * i) / steps)
    );
    await pause(20);
  }
  // TWO EXTRA MOVES AT THE DESTINATION, one pixel apart. A library that decides the insertion index
  // from the LAST move it saw has nothing to decide from if the final move and the release carry the
  // same coordinates and arrive in the same frame.
  await move(to.x, to.y + 1);
  await pause(holdMs);
  await move(to.x, to.y);
  await pause(holdMs);
  await release(to.x, to.y);
  return { from, to, steps };
}

/**
 * Clicks the element a selector names, at a centre that is still true when the click lands.
 *
 * AND SAYS SO IF IT WAS NOT. A dispatch that misses is silent by nature - the wrong element usually
 * has no handler, so the page simply does not change and the check dies later, somewhere else,
 * waiting for a consequence that was never set in motion. That is how a 24 px miss on a modal
 * button spent five runs looking like "the delete-confirmation dialog never closed". The recorder
 * already knows the answer at click time; refusing to look at it was the whole cost.
 *
 * This must never fire now that `stableCentreOf` waits out animations - so if it does, it is a
 * motion nobody has named yet, and the message carries what is needed to name it.
 */
export async function realClick(cx, selector, { park = true } = {}) {
  // A NATIVE GLASS TWIN ON THE iPHONE (WP-G2, `nativeGlassPiece.svelte.ts`): the header's back,
  // pill and "more", and the composer's "+", are UIButtons drawn over the WebView, and their web
  // pieces stay laid out with `visibility: hidden` as the geometry. The page's hit test then names
  // whatever scrolls beneath ("onTopAtOwnCentre": false, measured 2026-10-01) - but the user's
  // finger lands on the native button. So the tap goes to the native button carrying the SAME
  // accessible name, which is the one handle both layers share.
  if (cx.webkitInput) {
    const twin = await evaluate(
      cx,
      `(function () {
        var el = ${RESOLVE}(${JSON.stringify(selector)});
        if (!el || getComputedStyle(el).visibility !== 'hidden') return null;
        return el.getAttribute('aria-label') || null;
      })()`
    );
    if (twin) {
      const { tapNativeButton } = await import('./phone-ios.mjs');
      const rect = tapNativeButton(twin);
      return { native: twin, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }
  }
  const p = await stableCentreOf(cx, selector);
  if (!p) {
    throw new Error(
      `no stable element for selector: ${selector} - ${JSON.stringify(await whyNotStable(cx, selector))}`
    );
  }
  const outcome = await clickAtPoint(cx, p.x, p.y, { park, expect: selector });
  // `expected === null` means the recorder saw no click at all, which is NOT a failure: a touch
  // dispatch synthesises its click asynchronously and a click that navigates tears the context down
  // before the read. Only a click that WAS seen, landing outside the element, is a miss.
  if (outcome.received && outcome.received.expected === false) {
    throw new Error(
      `click missed its target: ${selector} - dispatched at ${p.x},${p.y} on <${p.tag}>, ` +
        `taken by ${JSON.stringify(outcome.received)}`
    );
  }
  return { ...p, ...outcome };
}

/**
 * Arms a page-side recorder for the NEXT click, naming whatever actually receives it.
 *
 * A HIT TEST BEFORE THE DISPATCH AND A SCREEN READ AFTER IT BOTH DESCRIBE A MOMENT THE CLICK DID
 * NOT HAPPEN. `stableCentreOf` proves the point belonged to the element 120 ms earlier; the screen
 * afterwards shows what the page became. Neither can tell a click that landed on the wrong element
 * apart from a right element that did nothing - and on 2026-08-14 that gap cost two diagnoses:
 * openChannel reported the create-channel modal covering coordinates its own hit test had just
 * cleared, and nothing in the run could say whether the click opened that modal or merely found it.
 * The event is the only witness, so listen for it - in the CAPTURE phase, which no page handler can
 * pre-empt or stop.
 *
 * `expect` NAMES THE ELEMENT THE CALLER MEANT, and the verdict is computed AT CLICK TIME. Reading it
 * afterwards cannot work: a click that succeeds usually destroys its own target (the modal closes,
 * the row unmounts), so re-resolving the selector after the fact answers "gone" for a hit and for a
 * miss alike. Resolved once here, compared inside the listener, and reported as `expected`.
 */
export async function armClickRecorder(cx, expect = null) {
  await evaluate(cx, clickRecorderSource(expect));
}

/**
 * The page-side script `armClickRecorder` evaluates, exported so a self-test can run it against a
 * stand-in document (`click-recorder-selftest.mjs`).
 *
 * THE ELEMENT RESOLVED AT ARM TIME CAN BE GONE AT CLICK TIME, AND THAT IS NOT A MISS. A keyed list
 * row is re-rendered when what it is keyed on or drawn from changes (a group row whose name
 * resolves, a preview that arrives), and the replacement sits at the very same point. The click
 * then lands on the right row - the new node - while the recorder still holds the old, detached
 * one and reports `expected: false` (HEAL-REVOKE-5, 2026-12-25: "click missed its target ...
 * taken by a SPAN" of the tile the rig had just aimed at). So a `want` that is no longer in the
 * document is re-resolved by its CSS selector at click time, and the report says so
 * (`rerendered: true`) - a recorded fact, never a silent rescue. A `text=` selector has no such
 * second reading and keeps the arm-time answer.
 */
export function clickRecorderSource(expect) {
  const sel = expect === null ? null : String(expect);
  return `(function () {
      window.__lastClick = null;
      window.__clickExpect = ${sel === null ? 'null' : `${RESOLVE}(${JSON.stringify(sel)})`};
      var selector = ${JSON.stringify(sel)};
      if (window.__clickRec) document.removeEventListener('click', window.__clickRec, true);
      window.__clickRec = function (e) {
        var t = e.target;
        var want = window.__clickExpect;
        // THE TARGET IS USUALLY NOT THE CONTROL. A click on a button lands on the span or the
        // svg inside it, so tag/label/text describe a decoration and answer nothing about WHICH
        // control took the event - the only question this recorder exists to answer. The enclosing
        // button's accessible name is that answer, and a caller can assert on it.
        var b = t.closest ? t.closest('button') : null;
        var expected = want ? (t === want || want.contains(t)) : null;
        var rerendered = false;
        if (want && !expected && selector !== null && selector.indexOf('text=') !== 0 && !document.contains(want)) {
          rerendered = true;
          expected = [].some.call(document.querySelectorAll(selector), function (el) {
            return el === t || el.contains(t);
          });
        }
        window.__lastClick = {
          x: e.clientX,
          y: e.clientY,
          tag: t.tagName,
          label: t.getAttribute('aria-label') || '',
          text: (t.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 40),
          btn: b ? (b.getAttribute('aria-label') || b.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 40) : '',
          expected: expected,
          rerendered: rerendered
        };
      };
      document.addEventListener('click', window.__clickRec, true);
      return true;
    })()`;
}

/**
 * Reads the armed recorder. `null` means no click was observed, which is NOT a failure by itself:
 * a touch dispatch synthesises its click asynchronously, and a click that navigates can tear the
 * context down before the read. Callers assert on a NAMED target, never on the absence of one.
 */
export async function lastClick(cx, timeoutMs = 500) {
  const t0 = Date.now();
  for (;;) {
    const seen = await evaluate(cx, `JSON.stringify(window.__lastClick || null)`).catch(() => null);
    const parsed = seen ? JSON.parse(seen) : null;
    if (parsed || Date.now() - t0 >= timeoutMs) return parsed;
    await new Promise((r) => setTimeout(r, 40));
  }
}


/**
 * Activates an element directly (`el.click()`), bypassing coordinates entirely.
 *
 * WHY THIS EXISTS. Synthetic Input.dispatchMouseEvent / dispatchTouchEvent reach the right
 * element - elementFromPoint confirms it - yet some buttons never fire their handler (proven on
 * the community "Rejoindre" button and the mobile "Deverrouiller"). For a TEST harness that is
 * poison: the click silently does nothing and the check reports a false failure.
 *
 * So the rule is explicit rather than magic: use realClick where the INPUT PATH is what is under
 * test, and activate() for plumbing - dialogs, navigation, unlocking - where only the effect
 * matters. Never a silent fallback between the two.
 */
export async function activate(cx, selector) {
  const res = await evaluate(
    cx,
    `(function () {
      var el = ${RESOLVE}(${JSON.stringify(selector)});
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      el.click();
      return (el.innerText || el.value || el.tagName).trim().slice(0, 60);
    })()`,
  );
  if (res === null) throw new Error(`no element to activate: ${selector}`);
  return res;
}

export async function pressKey(cx, key) {
  const map = {
    Enter: { windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter', text: '\r' },
    Tab: { windowsVirtualKeyCode: 9, key: 'Tab', code: 'Tab' },
    Escape: { windowsVirtualKeyCode: 27, key: 'Escape', code: 'Escape' },
    Backspace: { windowsVirtualKeyCode: 8, key: 'Backspace', code: 'Backspace' },
    ArrowDown: { windowsVirtualKeyCode: 40, key: 'ArrowDown', code: 'ArrowDown' },
    ArrowUp: { windowsVirtualKeyCode: 38, key: 'ArrowUp', code: 'ArrowUp' },
  };
  const k = map[key];
  if (!k) throw new Error(`unmapped key ${key}`);
  await cx.send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
  await cx.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
}

/**
 * Runs `fn` with a listener that ANSWERS a native `window.confirm` / `alert` / `prompt`.
 *
 * WHY THE HARNESS NEEDED THIS AT ALL. Almost every confirmation in this product is a styled modal
 * `confirmDialog` drives, and exactly one is not: closing a community poll calls `window.confirm`.
 * A native dialog BLOCKS THE RENDERER - so the click that opens it never returns, because
 * `clickAtPoint` parks the pointer with an `evaluate` and `lastClick` reads the recorder, and both
 * are page evaluations that cannot be answered while a dialog is up. Without this the check does not
 * fail, it HANGS for the CDP timeout and then reports a click that missed.
 *
 * IT ANSWERS THE REAL DIALOG, IT DOES NOT REMOVE IT. Overriding `window.confirm` from the page would
 * have been one line, and would have measured a client the product does not ship: the gesture under
 * test is a person reading a confirmation and accepting it. `Page.handleJavaScriptDialog` is what a
 * person's click on "OK" is, and the browser accepts it while the renderer is blocked - the command
 * is handled outside the page.
 *
 * IT RETURNS WHAT IT ANSWERED, and that is the point: `dialogs` carries every dialog's type and its
 * MESSAGE, so a check can assert the app asked what it was supposed to ask. A helper that silently
 * accepted everything would make "the confirmation was never shown" and "the confirmation was shown
 * and accepted" the same observation.
 *
 * @param {object} cx CDP connection
 * @param {() => Promise<any>} fn the gesture that provokes the dialog
 * @param {{accept?: boolean, promptText?: string}} [opts] `accept:false` DISMISSES, which is how a
 *   check proves the cancel path
 * @returns {Promise<{value: any, dialogs: {type: string, message: string}[]}>}
 */
export async function answeringDialogs(cx, fn, { accept = true, promptText } = {}) {
  await cx.send('Page.enable');
  const dialogs = [];
  let cursor = cx.events.length;
  let running = true;

  // A POLLED PUMP RATHER THAN A `ws` LISTENER, because the connection collects its events into an
  // array and hands out no subscription - and `watch.mjs` empties that array between windows, so the
  // cursor is re-based rather than trusted.
  const pump = (async () => {
    while (running) {
      if (cursor > cx.events.length) cursor = 0;
      while (cursor < cx.events.length) {
        const ev = cx.events[cursor++];
        if (ev.method !== 'Page.javascriptDialogOpening') continue;
        dialogs.push({ type: ev.params?.type ?? null, message: ev.params?.message ?? '' });
        await cx.send('Page.handleJavaScriptDialog', {
          accept,
          ...(promptText === undefined ? {} : { promptText }),
        });
      }
      await new Promise((r) => setTimeout(r, 40));
    }
  })();

  try {
    return { value: await fn(), dialogs };
  } finally {
    running = false;
    await pump;
  }
}

/** Compact inventory of what a user could act on - the text substitute for a screenshot. */
export const SNAPSHOT = `(function () {
  function vis(e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }
  function label(e) {
    return (e.getAttribute('aria-label') || e.placeholder || e.value || e.innerText || '')
      .replace(/\\s+/g, ' ').trim().slice(0, 90);
  }
  var out = { url: location.href, title: document.title, interactive: [], headings: [] };
  document.querySelectorAll('h1, h2, h3, [role="heading"]').forEach(function (e) {
    if (vis(e)) out.headings.push(label(e));
  });
  document.querySelectorAll('button, a[href], input, textarea, select, [role="button"], [role="tab"], [role="menuitem"], [contenteditable="true"]').forEach(function (e) {
    if (!vis(e)) return;
    out.interactive.push({
      tag: e.tagName.toLowerCase(),
      type: e.type || undefined,
      id: e.id || undefined,
      name: e.name || undefined,
      cls: (e.className && typeof e.className === 'string' ? e.className.split(' ').slice(0, 3).join('.') : undefined),
      text: label(e),
      disabled: e.disabled || undefined,
    });
  });
  return out;
})()`;

async function main() {
  const targets = await listTargets();
  if (!targets.length) throw new Error(`no page target on port ${port}`);
  if (cmd === 'targets') {
    targets.forEach((t, i) => console.log(`[${i}] ${t.title} :: ${t.url}`));
    return;
  }
  const target = targetMatch
    ? targets.find((t) => t.url.includes(targetMatch) || t.title.includes(targetMatch))
    : targets[targetIndex];
  if (!target) throw new Error(`no target matching ${targetMatch ?? targetIndex}`);
  // `listTargets` above refused a foreign page, and `send` refuses a foreign navigation.

  const cx = connect(target.webSocketDebuggerUrl);
  await cx.ready;
  await cx.send('Runtime.enable');
  if (['nav', 'reload', 'screenshot'].includes(cmd)) await cx.send('Page.enable');

  const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));

  switch (cmd) {
    case 'nav': {
      await cx.send('Page.navigate', { url: argv[0] });
      const ms = await until(cx, `document.readyState === 'complete' && location.href.indexOf('${argv[0]}') === 0`);
      out({ url: await evaluate(cx, 'location.href'), ms });
      break;
    }
    case 'reload': {
      await cx.send('Page.reload', { ignoreCache: argv[0] === 'hard' });
      
      const ms = await until(cx, `document.readyState === 'complete'`);
      out({ url: await evaluate(cx, 'location.href'), ms });
      break;
    }
    case 'eval':
      out(await evaluate(cx, argv[0]));
      break;
    case 'snapshot':
      out(await evaluate(cx, SNAPSHOT));
      break;
    case 'click':
      out(await realClick(cx, argv[0]));
      break;
    case 'fill': {
      await realClick(cx, argv[0]);
      await evaluate(
        cx,
        `(function () { var el = ${RESOLVE}(${JSON.stringify(argv[0])}); if (el && 'value' in el && el.value) { el.select ? el.select() : null; } })()`,
      );
      await cx.send('Input.insertText', { text: argv[1] });
      out({ filled: argv[0], length: argv[1].length });
      break;
    }
    case 'insert':
      await cx.send('Input.insertText', { text: argv[0] });
      out({ inserted: argv[0].length });
      break;
    case 'key':
      await pressKey(cx, argv[0]);
      out({ key: argv[0] });
      break;
    case 'wait': {
      const deadline = Date.now() + (Number(argv[1]) || 15000);
      let found = null;
      while (Date.now() < deadline) {
        found = await centreOf(cx, argv[0]);
        if (found) break;
        await new Promise((r) => setTimeout(r, 60));
      }
      if (!found) throw new Error(`timeout waiting for ${argv[0]}`);
      out(found);
      break;
    }
    case 'screenshot': {
      const shot = await cx.send('Page.captureScreenshot', { format: 'png' });
      const { writeFileSync } = await import('node:fs');
      writeFileSync(argv[0], Buffer.from(shot.data, 'base64'));
      out({ saved: argv[0] });
      break;
    }
    case 'offline':
      await cx.send('Network.enable');
      await cx.send('Network.emulateNetworkConditions', {
        offline: true,
        latency: 0,
        downloadThroughput: 0,
        uploadThroughput: 0,
      });
      out({ offline: true });
      break;
    case 'online':
      await cx.send('Network.enable');
      await cx.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      out({ offline: false });
      break;
    default:
      throw new Error(`unknown command ${cmd}`);
  }
  cx.close();
}

if (IS_CLI && cmd) {
  main().catch((e) => {
    console.error(`[cdp:${port}] ${e.message}`);
    process.exit(1);
  });
}
