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
import { READ_LAYOUT } from './read-layout.mjs';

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
const side = await launchChrome({
  name: 'miconnect-layout',
  profile,
  url: 'about:blank',
  readyTitle: '',
  live,
});
try {
  const { cdp } = side;
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  // THE LANGUAGE IS PINNED, NOT INHERITED: a Linux runner's Chrome asks for English, and authentik
  // translates its strings per request and per `navigator.language`, so the titles would differ.
  const { userAgent } = await cdp.send('Browser.getVersion');
  await cdp.send('Network.setUserAgentOverride', { userAgent, acceptLanguage: 'fr-FR' });
  for (const state of states) {
    const stage = STAGES[state.name];
    if (!stage) continue;
    for (const width of WIDTHS) {
      const where = `${state.name} @ ${width}px`;
      console.log(`miconnect-layout: ${where}`);
      await cdp.send('Network.clearBrowserCookies');
      if (state.cookie) {
        await cdp.send('Network.setCookie', {
          name: 'authentik_session',
          value: state.cookie,
          url: base,
        });
      }
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 900,
        deviceScaleFactor: 1,
        mobile: width < 700,
      });
      await cdp.send('Page.navigate', { url: `${base}${state.path}` });
      let seen;
      try {
        await until(
          async () => {
            seen = await cdp.eval(READ_LAYOUT).catch(() => null);
            if (!seen || !stage.drawn(seen)) return false;
            // SETTLED BY PROOF, NOT BY A DELAY: the same reading twice, a quarter of a second apart, once
            // the stylesheet, the avatar and the late parts of the stage have landed.
            await Bun.sleep(250);
            const again = await cdp.eval(READ_LAYOUT).catch(() => null);
            return JSON.stringify(again) === JSON.stringify(seen);
          },
          where,
          60_000
        );
        for (const f of findingsOf(seen, stage)) problems.push(`${where}: ${f}`);
      } catch (e) {
        problems.push(
          `${where}: the stage was never drawn (${e.message}); last seen ${JSON.stringify(seen?.tags ?? null)}`
        );
      }
      if (out) {
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(join(out, `${state.name}-${width}.png`), Buffer.from(data, 'base64'));
        if (seen)
          writeFileSync(join(out, `${state.name}-${width}.json`), JSON.stringify(seen, null, 1));
      }
    }
  }
} finally {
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
