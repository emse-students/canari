import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { launchChrome } from '../headless-chrome/chrome.mjs';
import { DEMO_NOW_MS, FREEZE_DATE_SCRIPT, RASTER_FLAGS, VIEWPORTS, captureScreenshot, configurePage, emulateFocusedWindow, stallProbes, tailOf, unlockIfGated } from './session.mjs';

test('the shooter forces the page to answer as a focused window', async () => {
  const sent = [];
  await emulateFocusedWindow({ send: async (method, params) => void sent.push([method, params]) });
  expect(sent).toEqual([['Emulation.setFocusEmulationEnabled', { enabled: true }]]);
});

const FAST = { frameMs: 50, shotMs: 50, vitalsMs: 50 };

/** A fake page session: `answers` maps a method (or a Runtime.evaluate expression fragment) to its reply; `hang` never answers. */
function fakeCdp({ hang = [], frames = true } = {}) {
  const sent = [];
  return {
    sent,
    send: (method, params = {}) => {
      sent.push(method);
      if (hang.includes(method)) return new Promise(() => {});
      if (method === 'Page.captureScreenshot') return Promise.resolve({ data: 'PNG' });
      if (method === 'Target.getTargets') return Promise.resolve({ targetInfos: [{ type: 'page' }, { type: 'shared_worker' }] });
      const expr = params.expression ?? '';
      if (expr.includes('requestAnimationFrame') && !frames) return new Promise(() => {});
      const value = expr.includes('visibilityState') ? 'hidden' : expr.includes('hasFocus') ? false : expr.includes('readyState') ? 'complete' : 7;
      return Promise.resolve({ result: { value } });
    },
  };
}

test('a screenshot is asked for only after the page proved it draws frames', async () => {
  const cdp = fakeCdp();
  expect(await captureScreenshot(cdp, () => {})).toBe('PNG');
  expect(cdp.sent).toEqual(['Runtime.evaluate', 'Page.captureScreenshot']);
});

test('a screenshot that never answers fails carrying the page vitals', async () => {
  const cdp = fakeCdp({ hang: ['Page.captureScreenshot'] });
  const lines = [];
  const err = await captureScreenshot(cdp, (l) => lines.push(l), FAST).catch((e) => e);
  expect(err.message).toContain('Page.captureScreenshot did not answer in 0.05 s');
  expect(err.message).toContain('"visibility":"hidden"');
  expect(err.message).toContain('"targets":"page,shared_worker"');
  expect(err.message).toContain('"probes":');
  expect(lines.some((l) => l.includes('page vitals'))).toBe(true);
});

test('a page that draws no frame is named as that, not as a screenshot stall', async () => {
  const cdp = fakeCdp({ frames: false });
  const err = await captureScreenshot(cdp, () => {}, FAST).catch((e) => e);
  expect(err.message).toContain('page drew no frame within 0.05 s');
  expect(cdp.sent).not.toContain('Page.captureScreenshot');
  expect(err.message).toContain('"frames":"no answer');
});

test('the launched page is brought to the front', async () => {
  const cdp = fakeCdp();
  cdp.on = () => {};
  await configurePage({ cdp }, { theme: 'dark', vp: VIEWPORTS.phone });
  expect(cdp.sent).toContain('Page.bringToFront');
});

/** A fake gated page: the PIN field exists until the form is submitted; the frames wait can be made to hang. */
function gatedSide({ frames = true } = {}) {
  let gated = true;
  const cdp = fakeCdp({ frames });
  const send = cdp.send;
  cdp.send = (method, params = {}) => {
    const expr = params.expression ?? '';
    if (method === 'Runtime.evaluate' && expr.includes('requestSubmit')) gated = false;
    return send(method, params);
  };
  cdp.eval = async (expr) => {
    if (expr.includes('requestSubmit')) gated = false;
    if (expr === '!!document.querySelector("#encryption-pin")') return gated;
    if (expr.includes('data-hub-row')) return !gated;
    if (expr.includes('requestAnimationFrame')) await cdp.send('Runtime.evaluate', { expression: expr });
    return undefined;
  };
  return { cdp };
}

test('an unlock is finished by two drawn frames before the caller reloads', async () => {
  const side = gatedSide();
  expect(await unlockIfGated(side, () => {}, 1000)).toBe(true);
  expect(side.cdp.sent.filter((m) => m === 'Runtime.evaluate').length).toBeGreaterThan(0);
});

test('an unlock over a page that draws no frame fails as that, with vitals', async () => {
  const side = gatedSide({ frames: false });
  const err = await unlockIfGated(side, () => {}, 1000).catch((e) => e);
  expect(err.message).toContain('page drew no frame within 10 s');
}, 20_000);

/** A stalled page where only some methods answer: `dead` lists the ones that never do (a capture is told apart by its params). */
function stalledCdp({ dead }) {
  return {
    send: (method, params = {}) => {
      const key = method === 'Page.captureScreenshot' && params.fromSurface === false ? 'noSurface' : method;
      if (dead.includes(key)) return new Promise(() => {});
      return Promise.resolve({ result: { value: 1 }, targetInfos: [] });
    },
  };
}

test('the probes after a stall separate a lost surface readback from a dead browser', async () => {
  const surface = await stallProbes(stalledCdp({ dead: ['Page.captureScreenshot'] }), 30);
  expect(surface.layoutMetrics).toBe('answered');
  expect(surface.browserVersion).toBe('answered');
  expect(surface.captureAgain).toContain('no answer');
  expect(surface.captureNoSurface).toBe('answered');
  const browser = await stallProbes(stalledCdp({ dead: ['Page.getLayoutMetrics', 'Browser.getVersion', 'Page.captureScreenshot', 'noSurface'] }), 30);
  expect(browser.browserVersion).toContain('no answer');
  expect(browser.captureNoSurface).toContain('no answer');
});

test('a stalled capture quotes the chrome log the caller kept', async () => {
  const cdp = fakeCdp({ hang: ['Page.captureScreenshot'] });
  cdp.chromeLog = () => 'GPU process exited unexpectedly';
  const lines = [];
  await captureScreenshot(cdp, (l) => lines.push(l), FAST).catch(() => {});
  expect(lines.some((l) => l.includes('chrome log tail') && l.includes('GPU process exited unexpectedly'))).toBe(true);
});

test('tailOf drops the lines a pattern names before it cuts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tail-'));
  try {
    const f = join(dir, 'chrome.log');
    writeFileSync(f, `chrome says A\n${'[1:1:INFO:CONSOLE:1] page noise\n'.repeat(500)}chrome says B\n`);
    const out = tailOf(f, 3000, /:CONSOLE:/);
    expect(out).toBe('chrome says A\nchrome says B\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the rasteriser flags carry ONE --disable-features, with the ML services off', () => {
  const lists = RASTER_FLAGS.filter((f) => f.startsWith('--disable-features='));
  expect(lists).toHaveLength(1);
  expect(lists[0]).toContain('CalculateNativeWinOcclusion');
  expect(lists[0]).toContain('OptimizationGuideModelDownloading');
  expect(RASTER_FLAGS).toContain('--disable-client-side-phishing-detection');
});

test('the rasteriser flags do not wait for every compositor stage before a draw', () => {
  expect(RASTER_FLAGS).not.toContain('--run-all-compositor-stages-before-draw');
  expect(RASTER_FLAGS).toContain('--disable-gpu-rasterization');
  expect(RASTER_FLAGS).toContain('--disable-lcd-text');
});

test('an unreadable chrome log is reported as that, never thrown', () => {
  expect(tailOf('/nonexistent/chrome.log')).toContain('unreadable');
});

test('tailOf returns the last bytes of a file, and the whole of a short one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tail-'));
  try {
    const f = join(dir, 'chrome.log');
    writeFileSync(f, '0123456789');
    expect(tailOf(f, 4)).toBe('6789');
    expect(tailOf(f)).toBe('0123456789');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Bun stands in for Chrome: it exits at once, complaining on stderr about the flags it was given, so the
 * launch fails and `launchChrome` closes the side. What the test pins is where that stderr goes.
 */
test('launchChrome gives the child stderr to stderrFile, and closeChrome removes the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'launch-'));
  const stderrFile = join(dir, 'p.chrome.log');
  try {
    const err = await launchChrome({
      chrome: process.execPath,
      name: 't',
      profile: join(dir, 'p'),
      url: 'x',
      readyTitle: '',
      live: new Set(),
      readyMs: 1500,
      log: () => {},
      stderrFile,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    // Gone: the launch failed, so closeChrome ran and swept the log beside the profile.
    expect(existsSync(stderrFile)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test('a Chrome launched with stderrFile writes its stderr there; without it nothing is kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'launch-'));
  try {
    const run = async (stderrFile) => {
      await launchChrome({ chrome: process.execPath, name: 't', profile: join(dir, 'p'), url: 'x', readyTitle: '', live: new Set(), readyMs: 1500, log: () => {}, stderrFile, keep: true }).catch(() => {});
    };
    const file = join(dir, 'kept.log');
    await run(file);
    expect(readFileSync(file, 'utf8').length).toBeGreaterThan(0);
    await run(null);
    expect(readdirSync(dir).filter((f) => f.endsWith('.log'))).toEqual(['kept.log']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test('the shooter freezes Date at the demo instant BEFORE any page script, so a class extending Date later reads it', () => {
  // The instant is the demo's own: the two numbers may not drift apart.
  const clock = readFileSync(join(import.meta.dir, '../../frontend/src/lib/demo/clock.ts'), 'utf8');
  const [, y, mo, d, h] = /DEMO_NOW_MS = Date\.UTC\((\d+), (\d+), (\d+), (\d+)/.exec(clock);
  expect(DEMO_NOW_MS).toBe(Date.UTC(+y, +mo, +d, +h));
  // Run in a fresh page-like context (no eval, and the test's own Date is never touched).
  const page = createContext({});
  runInContext(FREEZE_DATE_SCRIPT, page);
  // What `SvelteDate` is: a subclass made AFTER the freeze, as it is when the page loads it.
  const [later, now, explicit] = runInContext(
    'class Later extends Date {}; [new Later().getTime(), Date.now(), new Date(5).getTime()]',
    page
  );
  expect(later).toBe(DEMO_NOW_MS);
  expect(now).toBe(DEMO_NOW_MS);
  expect(explicit).toBe(5);
});

test('configurePage installs the Date freeze before the page scripts', async () => {
  const sources = [];
  await configurePage(
    { cdp: { send: async (m, p) => void (m === 'Page.addScriptToEvaluateOnNewDocument' && sources.push(p.source)), on() {} } },
    { theme: 'light', vp: VIEWPORTS.desktop }
  );
  expect(sources[0]).toBe(FREEZE_DATE_SCRIPT);
});
