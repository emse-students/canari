#!/usr/bin/env bun
/**
 * Shoots every screen of a DEMO build (`bun run demo:build`, output `build/`) in light and dark, on a
 * phone and a desktop viewport, into `--out` as `<screen>-<theme>-<viewport>.png`.
 *
 * `bun tools/demo-screenshots/shoot.mjs --build frontend/build --out shots/after`
 *
 * What makes two runs of the SAME build produce the SAME pixels is fixed at the source, never
 * tolerated afterwards (`session.mjs`): the clock is frozen by the demo itself, the time zone and
 * locale are forced, animations and motion are off, the fonts are the ones the build bundles, and
 * each shot waits for text that proves the screen is drawn, not for a delay.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serveSpa } from './serve.mjs';
import { SCREENS, centerOfText, textShown } from './screens.mjs';
import { VIEWPORTS, closeChrome, openDemo, realClick, sendWithin, unlockIfGated, until, visit } from './session.mjs';

const THEMES = ['light', 'dark'];

/** The value of `--name`, or the fallback. */
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > -1 ? process.argv[at + 1] : fallback;
};

/**
 * Takes the picture once the screen has stopped changing: the same frame `frames` times running (six times, a second and a half, by default), so a badge
 * that arrives after the text, a fade or a late image is waited for by PROOF that nothing moves
 * any more rather than by a delay. It is an equality test on the whole frame, never a tolerance.
 * @returns {Promise<Buffer|null>} the picture, or null when the screen never settled (a defect).
 */
async function settledShot(cdp, frames = 6) {
  let previous = null;
  let same = 1;
  for (let attempt = 0; attempt < 40 + frames; attempt++) {
    const { data } = await sendWithin(cdp, 'Page.captureScreenshot', { format: 'png' });
    same = data === previous ? same + 1 : 1;
    if (same >= frames) return Buffer.from(data, 'base64');
    previous = data;
    await Bun.sleep(250);
  }
  return null;
}

/**
 * Shoots one theme at one viewport: a fresh Chrome profile (so the PIN gate shows once and the
 * stay-signed-in key is the run's own), every screen in turn.
 * @returns {Promise<string[]>} the names of the screens that could not be shot (empty on success).
 */
export async function shootAll({ base, out, theme, viewport, profileDir, only }) {
  const live = new Set();
  const side = await openDemo({ url: base, profileDir, theme, viewport, live });
  const failed = [];
  try {
    for (const s of SCREENS.filter((x) => !only || only.includes(x.name))) {
      console.log(`demo-shots: ${s.name} ${theme} ${viewport}`);
      side.demoGaps.length = 0;
      // The seen-dot of the bottom bar (yellow once a tab was visited) is a per-profile memory: forgetting it
      // makes every screen start from the same state whatever screens were shot before it.
      await side.cdp.eval(`Object.keys(localStorage).filter((k) => k.startsWith('canari_place_seen:')).forEach((k) => localStorage.removeItem(k))`).catch(() => {});
      await visit(side, base, s.path);
      // The first screen of a fresh profile meets the PIN gate. Opening the page again after it (the
      // key was kept, so the gate does not show) leaves no half-finished unlock behind the shot, which
      // a screenshot issued mid-swap never answers.
      if (await unlockIfGated(side)) await visit(side, base, s.path);
      try {
        if (s.click) {
          const spot = await until(() => side.cdp.eval(centerOfText(s.click)), `find ${s.click}`, 30_000);
          await realClick(side.cdp, spot);
        }
        await until(() => side.cdp.eval(textShown(s.ready)), `text "${s.ready}"`, 30_000);
        // The PIN gate may draw AFTER the page's text is in the DOM (it overlays it): a shot taken then is
        // a picture of the gate. A late gate is unlocked and the screen opened again, never photographed.
        if (await side.cdp.eval('!!document.querySelector("#encryption-pin")')) {
          console.log(`demo-shots: ${s.name} ${theme} ${viewport}: the PIN gate came late, unlocking`);
          await unlockIfGated(side);
          await visit(side, base, s.path);
          if (s.click) await realClick(side.cdp, await until(() => side.cdp.eval(centerOfText(s.click)), `find ${s.click}`, 30_000));
          await until(() => side.cdp.eval(textShown(s.ready)), `text "${s.ready}"`, 30_000);
        }
        if (s.proof) await until(() => side.cdp.eval(s.proof), `proof of ${s.name}`, 30_000);
        // Every font the page asked for is loaded: line boxes (the header's height, so the rail's) depend on
        // the font that drew them, to a fraction of a pixel.
        await side.cdp.eval('document.fonts.ready.then(() => document.fonts.status)');
      } catch (e) {
        // A screen that never drew is a failure of the shoot, named: never a silent empty picture.
        console.error(`demo-shots: ${s.name} ${theme} ${viewport} did not draw: ${e.message}`);
        failed.push(s.name);
        continue;
      }
      const picture = await settledShot(side.cdp, s.frames);
      if (!picture) {
        console.error(`demo-shots: ${s.name} ${theme} ${viewport} never stopped changing`);
        failed.push(s.name);
        continue;
      }
      // A screen whose data the demo does not know is a hole in the fixtures, said by name: a picture of
      // it would compare an empty state with an empty state and call that no difference.
      if (side.demoGaps.length) {
        for (const gap of new Set(side.demoGaps)) console.error(`demo-shots: ${s.name} ${theme} ${viewport}: ${gap}`);
        failed.push(s.name);
        continue;
      }
      writeFileSync(join(out, `${s.name}-${theme}-${viewport}.png`), picture);
    }
  } finally {
    await closeChrome(side, { live });
  }
  return failed;
}

/**
 * {@link shootAll} with a second and third chance for the BROWSER: a headless Chrome sometimes never
 * answers a screenshot (about one launch in a dozen on a busy machine, measured), which no wait cures.
 * A launch that stalled is thrown away whole, profile included, and started again; a screen that
 * failed on its own account (it never drew, a fixture is missing) is NOT retried, it is reported.
 */
async function shootWithRetries(opts) {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await shootAll(opts)).map((n) => `${n}-${opts.theme}-${opts.viewport}`);
    } catch (e) {
      console.error(`demo-shots: ${opts.theme} ${opts.viewport} attempt ${attempt} stalled: ${e.message}`);
      if (attempt === 3) throw e;
    }
  }
}

if (import.meta.main) {
  const build = resolve(arg('build', 'frontend/build'));
  const out = resolve(arg('out', 'shots'));
  const profileDir = resolve(arg('profile', join(out, '.profiles')));
  const only = arg('only', '')?.split(',').filter(Boolean);
  mkdirSync(out, { recursive: true });
  const server = serveSpa(build);
  const base = `http://127.0.0.1:${server.port}`;
  console.log(`demo-shots: serving ${build} on ${base}`);
  let failed = [];
  try {
    for (const theme of THEMES) {
      for (const viewport of Object.keys(VIEWPORTS)) {
        failed.push(...(await shootWithRetries({ base, out, theme, viewport, profileDir, only: only?.length ? only : null })));
      }
    }
  } finally {
    server.stop(true);
  }
  if (failed.length) {
    console.error(`demo-shots: ${failed.length} shot(s) failed: ${failed.join(', ')}`);
    process.exit(1);
  }
  console.log('demo-shots: done');
}
