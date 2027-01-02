#!/usr/bin/env bun
/**
 * Reads the layout of MiConnect's sign-in stages at three widths, on a running DISPOSABLE instance with
 * the blueprints applied (infrastructure/authentik/test-blueprints.sh), and refuses a broken one.
 *
 * `bun tools/miconnect-layout/check.mjs --base http://127.0.0.1:PORT --states FILE [--out DIR]`
 *
 * `--states` holds the `LAYOUT-STATE` lines of infrastructure/authentik/test-layout-states.py: one session
 * per stage, so the stages behind a sign-in are reached without a person. The verdict is geometry
 * (`layout.mjs`), never pixels, so a font or a renderer changing does not turn it red. `--out` keeps a
 * screenshot per stage and width, for a person to read.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeChrome, launchChrome, until } from '../headless-chrome/chrome.mjs';
import { findingsOf, parseStates, STAGES, WIDTHS } from './layout.mjs';
import { PENDING, READ_LAYOUT } from './read-layout.mjs';

/** One DevTools command, one stage's drawing, and the whole run (far under the CI job's 35 minutes). */
const ANSWER_MS = 30_000;
const DRAWN_MS = 60_000;
const RUN_MS = 8 * 60_000;

/** A stage with findings is read again this many times: something that lands late is not a defect. */
const READINGS = 5;

/** The value of `--name`, or the fallback. */
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? process.argv[at + 1] : fallback;
};

const base = arg('base');
const statesFile = arg('states');
const out = arg('out');
if (!base || !statesFile) {
  console.error('usage: check.mjs --base URL --states FILE [--out DIR]');
  process.exit(64);
}
if (out) mkdirSync(out, { recursive: true });

const states = parseStates(readFileSync(statesFile, 'utf8'));
const missing = Object.keys(STAGES).filter((name) => !states.some((s) => s.name === name));
if (missing.length) {
  console.error(`miconnect-layout: no state for ${missing.join(', ')}: the states program changed`);
  process.exit(1);
}

const profile = mkdtempSync(join(tmpdir(), 'miconnect-layout-'));
const live = new Set();
const problems = [];
/** Said the moment it is known, so a run that is killed keeps what it had found. */
const fail = (problem) => {
  problems.push(problem);
  console.error(`  FAIL ${problem}`);
};
const side = await launchChrome({
  name: 'miconnect-layout',
  profile,
  url: 'about:blank',
  readyTitle: '',
  live,
});

/** Why nothing more can be read: Chrome is gone, or the run's time is up. */
let dead = null;
side.fault.catch((e) => (dead ??= e));

/** The answer, or a failure that names its cause: Chrome exiting, or no answer within {@link ANSWER_MS}. */
async function answered(promise, what) {
  let timer = 0;
  const silent = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} did not answer in ${ANSWER_MS / 1000} s`)),
      ANSWER_MS
    );
  });
  try {
    return await Promise.race([promise, side.fault, silent]);
  } finally {
    clearTimeout(timer);
  }
}
const send = (method, params) => answered(side.cdp.send(method, params), method);
const evaluate = (expression, what) => answered(side.cdp.eval(expression), what);

/** Reads one stage at one width and records what is wrong with it. */
async function readStage(state, stage, width) {
  const where = `${state.name} @ ${width}px`;
  console.log(`miconnect-layout: ${where}`);
  await send('Network.clearBrowserCookies');
  if (state.cookie) {
    await send('Network.setCookie', { name: 'authentik_session', value: state.cookie, url: base });
  }
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height: 900,
    deviceScaleFactor: 1,
    mobile: width < 700,
  });
  await send('Page.navigate', { url: `${base}${state.path}` });
  let seen = null;
  let pending = [];
  let findings = [];
  /** The stage is on screen and the page says it has finished drawing it. */
  const settled = async () => {
    if (dead) throw dead;
    try {
      pending = await evaluate(PENDING, 'the settle check');
      seen = await evaluate(READ_LAYOUT, 'the layout reading');
    } catch (e) {
      // Expected while the page navigates (its context is destroyed); the wait's own bound ends it.
      if (dead) throw dead;
      pending = [e.message];
      return false;
    }
    return pending.length === 0 && stage.drawn(seen);
  };
  try {
    for (let reading = 1; reading <= READINGS; reading++) {
      await until(settled, where, DRAWN_MS);
      findings = findingsOf(seen, stage, width);
      if (!findings.length) break;
      console.log(`miconnect-layout: ${where}: reading ${reading}/${READINGS} has findings`);
      await evaluate(
        'new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(r)))',
        'two frames'
      );
    }
    for (const f of findings) fail(`${where}: ${f}`);
  } catch (e) {
    if (dead) throw dead;
    fail(
      `${where}: the stage was never drawn (${e.message}); pending ${JSON.stringify(pending)}, last seen ${JSON.stringify(seen?.tags ?? null)}`
    );
  }
  if (out) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(out, `${state.name}-${width}.png`), Buffer.from(data, 'base64'));
    if (seen)
      writeFileSync(join(out, `${state.name}-${width}.json`), JSON.stringify(seen, null, 1));
  }
}

async function readAll() {
  await send('Page.enable');
  await send('Network.enable');
  // THE LANGUAGE IS PINNED, NOT INHERITED: a Linux runner's Chrome asks for English, and authentik
  // translates its strings per request and per `navigator.language`, so the titles would differ.
  const { userAgent } = await send('Browser.getVersion');
  await send('Network.setUserAgentOverride', { userAgent, acceptLanguage: 'fr-FR' });
  for (const state of states) {
    const stage = STAGES[state.name];
    if (!stage) continue;
    for (const width of WIDTHS) await readStage(state, stage, width);
  }
}

let cap = 0;
try {
  await Promise.race([
    readAll(),
    new Promise((_, reject) => {
      cap = setTimeout(() => {
        dead = new Error(`the run passed its ${RUN_MS / 60_000} minutes`);
        reject(dead);
      }, RUN_MS);
    }),
  ]);
} catch (e) {
  fail(`the run stopped early: ${e.message}`);
} finally {
  clearTimeout(cap);
  await closeChrome(side, { live });
  rmSync(profile, { recursive: true, force: true });
}

if (problems.length) {
  console.error(`miconnect-layout: ${problems.length} finding(s)`);
  for (const p of problems) console.error(`  FAIL ${p}`);
  process.exit(1);
}
console.log(
  `miconnect-layout: ${states.length} stages at ${WIDTHS.join(', ')} px hold their layout`
);
process.exit(0);
