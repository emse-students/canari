/**
 * One headless Chrome that opens the demo build of the frontend: the shared driver of the screen
 * shooter (`shoot.mjs`) and of its tests. Everything that would make two runs of the SAME build
 * differ is pinned HERE, at the source, rather than tolerated afterwards: the time zone, the
 * viewport and scale, the colour scheme, motion, and the fonts (the app bundles its own).
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { closeChrome, launchChrome, until } from '../headless-chrome/chrome.mjs';

/** The viewports of the shots: a phone and a desktop, CSS pixels, scale 1 so a pixel is a pixel. */
export const VIEWPORTS = {
  phone: { width: 390, height: 844, mobile: true },
  desktop: { width: 1280, height: 800, mobile: false },
};

/** The PIN typed at the gate: the demo accepts any six digits (see `docs/wiki/frontend/demo-mode.md`). */
export const DEMO_PIN = '123456';

/**
 * Chrome flags that make the rasteriser deterministic: software drawing, no sub-pixel text, no font
 * hinting, one colour profile. Without them two runs of the same build differ by a rounding of one level in a few pixels.
 */
export const RASTER_FLAGS = [
  '--disable-gpu',
  '--disable-software-rasterizer',
  // ONE `--disable-features` (a second one REPLACES the first). A window another window covers is
  // "occluded" and gets no frames: a screenshot of it never answers (CalculateNativeWinOcclusion).
  // The rest are Chrome's own background machine-learning and model-download services: a fresh
  // profile starts them seconds after the first page (the log shows `Created TensorFlow Lite XNNPACK
  // delegate` in every stalled launch), they compete with the software rasteriser on a two-core
  // runner, and nothing they do belongs in a picture of OUR page.
  '--disable-features=CalculateNativeWinOcclusion,OptimizationHints,OptimizationGuideModelDownloading,OptimizationGuideOnDeviceModel,SegmentationPlatform,Translate,MediaRouter,AcceptCHFrame',
  '--disable-client-side-phishing-detection',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-default-apps',
  '--metrics-recording-only',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-gpu-rasterization',
  '--disable-accelerated-2d-canvas',
  '--disable-lcd-text',
  '--font-render-hinting=none',
  '--force-color-profile=srgb',
  // NOT `--run-all-compositor-stages-before-draw`: it is dropped on purpose (2026-12-23), a capture
  // stalled on a Linux runner with it and the raster flags here already pin the picture.
  '--disable-partial-raster',
  '--disable-low-res-tiling',
  '--disable-checker-imaging',
  '--disable-image-animation-resync',
  // Chrome's own log on stderr, kept in a file and quoted when a picture never comes (see `captureScreenshot`).
  '--enable-logging=stderr',
];

/** Disables every CSS animation and transition, caret blink included, before the page paints. */
const STILL_CSS =
  '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important}';

/**
 * Makes the page answer as a FOCUSED window, whatever the headless browser's own focus is: the app
 * marks an open conversation read only when `document.hasFocus()` holds, and a headless Chrome gives
 * the page focus only when it happens to (a relaunched Chrome did not: the unread badge of the open
 * conversation never went and `chat-open` timed out in CI). Fixed at the source, never waited out.
 * @param {{ send: (method: string, params?: object) => Promise<unknown> }} cdp
 */
export async function emulateFocusedWindow(cdp) {
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
}

/**
 * The demo's frozen instant (`frontend/src/lib/demo/clock.ts`, `DEMO_NOW_MS`: Monday 14 December 2026,
 * 09:00 UTC), stated here so the shooter can freeze the page BEFORE any script runs. A test pins the
 * two numbers together.
 */
export const DEMO_NOW_MS = Date.UTC(2026, 11, 14, 9, 0, 0);

/**
 * The page script that freezes `Date` at {@link DEMO_NOW_MS}, run before the page's own scripts. The
 * demo freezes the clock itself, but only once it has booted: a library that captured `Date` earlier
 * (`svelte/reactivity`'s `SvelteDate` extends the Date of its load time) kept the REAL clock, so a
 * build not written for that (the BASE build of a visual diff) opened the agenda on the real month
 * and its shot timed out from the day the real date left December 2026 (2026-12-31, Paris already
 * in 2027). Frozen first, every build reads the same instant whatever the runner's date is.
 */
export const FREEZE_DATE_SCRIPT = `(()=>{const R=Date,N=${DEMO_NOW_MS};class F extends R{constructor(...a){if(a.length===0)super(N);else super(...a)}static now(){return N}}globalThis.Date=F})()`;

/**
 * Pins everything that would make two runs differ on the launched page: zone, locale, focus, viewport,
 * media, the demo's console gaps, the front tab and the stylesheet that stills motion. Split from
 * {@link openDemo} so a test can drive it with a fake session.
 */
export async function configurePage(side, { theme, vp }) {
  const { cdp } = side;
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Paris' });
  await cdp.send('Emulation.setLocaleOverride', { locale: 'fr-FR' });
  await emulateFocusedWindow(cdp);
  // THE APP'S LANGUAGE IS PINNED, NOT INHERITED: Paraglide reads localStorage, then the browser's language,
  // and a Linux runner's Chrome answers English (the locale override above does not reach `navigator.language`),
  // so every shot waiting for a French label timed out in CI while a French Windows machine passed. The
  // language is written with the theme below, before the page's own script runs.
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 1,
    mobile: vp.mobile,
  });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: theme },
      { name: 'prefers-reduced-motion', value: 'reduce' },
    ],
  });
  // The demo says on the console when the app asks for something no fixture answers: collected, so
  // the shooter can refuse a screen whose data is silently missing.
  side.demoGaps = [];
  cdp.on('Runtime.consoleAPICalled', (p) => {
    const text = p.args.map((a) => a.value ?? a.description ?? '').join(' ');
    if (/\[DEMO\] (unhandled request|refused)/.test(text)) side.demoGaps.push(text.replace(/^\[[0-9:.]+\] /, '').slice(0, 200));
  });
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  // Brings the tab to the front, so a headless target is never left to be assumed visible (the stall
  // evidence reports `visibilityState` if it ever is not).
  await cdp.send('Page.bringToFront');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: FREEZE_DATE_SCRIPT });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try{localStorage.setItem('canari-theme',${JSON.stringify(theme)});localStorage.setItem('PARAGLIDE_LOCALE','fr')}catch(e){};document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(STILL_CSS)};document.head.appendChild(s)})`,
  });
}

/**
 * Opens a Chrome on `url` as a fresh profile, frozen as described above.
 * @param {{ url: string, profileDir: string, theme: 'light'|'dark', viewport: keyof typeof VIEWPORTS,
 *   live: Set<unknown>, log?: (s: string) => void }} opts
 * @returns the launched side; `side.cdp` is the page session.
 */
export async function openDemo({ url, profileDir, theme, viewport, live, log = console.log }) {
  const vp = VIEWPORTS[viewport];
  log(`demo-shots: opening ${url} theme=${theme} viewport=${viewport}`);
  const side = await launchChrome({
    name: `demo-${theme}-${viewport}`,
    profile: join(profileDir, `${theme}-${viewport}`),
    url: 'about:blank',
    readyTitle: '',
    live,
    log,
    extraArgs: RASTER_FLAGS,
    stderrFile: `${join(profileDir, `${theme}-${viewport}`)}.chrome.log`,
  });
  side.cdp.chromeLog = () => tailOf(`${side.profile}.chrome.log`, 3000, /:CONSOLE:/);
  await configurePage(side, { theme, vp });
  return side;
}

/** Goes to `path` of the demo and waits until the page is the app (not the boot splash). */
export async function visit(side, base, path) {
  await side.cdp.send('Page.navigate', { url: `${base}${path}` });
  await until(
    async () => (await side.cdp.eval('document.readyState').catch(() => '')) === 'complete',
    `load ${path}`,
    60_000
  );
}

/**
 * Types the PIN when the gate shows, ticking "stay signed in" so the rest of the run (one profile)
 * never meets it again. The gate may take a while to appear after a cold load, so it is awaited up to
 * `waitMs`; a page that shows the app instead is simply not gated. Resolves true if the PIN was typed.
 */
export async function unlockIfGated(side, log = console.log, waitMs = 20_000) {
  const gate = `!!document.querySelector("#encryption-pin")`;
  const app = `!!document.querySelector("[data-hub-row],main,nav")&&!document.querySelector("#encryption-pin")`;
  const state = await until(
    async () => ((await side.cdp.eval(gate)) ? 'gate' : (await side.cdp.eval(app)) ? 'app' : false),
    'the PIN gate or the app',
    waitMs
  ).catch((e) => {
    log(`demo-shots: neither the PIN gate nor the app showed (${e.message})`);
    return 'none';
  });
  if (state !== 'gate') return false;
  log('demo-shots: PIN gate shown, typing the demo PIN');
  await side.cdp.eval(`(()=>{document.querySelector("[data-stay-signed-in]")?.click();document.querySelector("#encryption-pin").focus()})()`);
  // The value is set the way a framework-aware test does (native setter, then an input event): the
  // DevTools `Input` domain waits for a focused, visible page and can wait for ever on a fresh profile.
  await side.cdp.eval(`(()=>{const el=document.querySelector("#encryption-pin");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,${JSON.stringify(DEMO_PIN)});el.dispatchEvent(new Event("input",{bubbles:true}));el.form.requestSubmit()})()`);
  await until(async () => !(await side.cdp.eval(gate)), "the gate to close", 30_000);
  // EVERY STALL OF THE SHOOTER (30 of 30 in the CI logs of 2026-12-20) WAS THE FIRST PICTURE AFTER A PIN
  // TYPED: the caller reloads the page right after this returns, over an unlock whose last frames the page
  // had not drawn. The unlock is finished by PROOF (two frames drawn), not left half-done behind the reload.
  await pageDrawsFrames(side.cdp, log);
  log('demo-shots: unlock settled (two frames drawn)');
  return true;
}

/**
 * A DevTools command that cannot wait for ever: the shooter's own bound on a page that never answers
 * (`Cdp.send` has none), so a stuck screen fails by name and the run ends.
 */
export function sendWithin(cdp, method, params = {}, ms = 30_000) {
  let timer = 0;
  return Promise.race([
    cdp.send(method, params),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${method} did not answer in ${ms / 1000} s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * What the page says about itself, bounded: the evidence that separates the causes of a screenshot
 * that never answers (a page that is hidden, one that is mid-navigation, one whose main thread or
 * compositor is dead). Every field is read on its own so one failure never hides the others.
 */
export async function pageVitals(cdp, ms = 5_000) {
  const read = async (expr) => {
    try {
      const r = await sendWithin(cdp, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, ms);
      return r.exceptionDetails ? `exception: ${r.exceptionDetails.text}` : r.result.value;
    } catch (e) {
      return `no answer (${e.message})`;
    }
  };
  const vitals = {
    visibility: await read('document.visibilityState'),
    focused: await read('document.hasFocus()'),
    readyState: await read('document.readyState'),
    sinceNavigationMs: await read('Math.round(performance.now())'),
    // Two animation frames: the page's own proof that the compositor still asks it for pictures.
    frames: await read(TWO_FRAMES),
  };
  try {
    const { targetInfos } = await sendWithin(cdp, 'Target.getTargets', {}, ms);
    vitals.targets = targetInfos.map((t) => t.type).join(',');
  } catch (e) {
    vitals.targets = `no answer (${e.message})`;
  }
  return vitals;
}

/** Page side: resolves once the page has drawn two animation frames, the proof the compositor still asks it for pictures. */
const TWO_FRAMES = 'new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(()=>r("two frames drawn"))))';

/**
 * Waits, bounded, for the page to draw two frames. A page that does not fails as THAT ("drew no frame")
 * with {@link pageVitals}, never as a screenshot or an eval that merely "did not answer".
 */
export async function pageDrawsFrames(cdp, log = console.log, { frameMs = 10_000, vitalsMs = 5_000 } = {}) {
  try {
    await sendWithin(cdp, 'Runtime.evaluate', { expression: TWO_FRAMES, awaitPromise: true, returnByValue: true }, frameMs);
  } catch (e) {
    const vitals = await pageVitals(cdp, vitalsMs);
    log(`demo-shots: no frame drawn (${e.message}); page vitals ${JSON.stringify(vitals)}`);
    throw new Error(`page drew no frame within ${frameMs / 1000} s; page vitals ${JSON.stringify(vitals)}`, { cause: e });
  }
}

/**
 * The last `bytes` BYTES of a text file (a cut multi-byte character shows as a replacement mark), or the
 * reason it cannot be read (a probe never throws, it reports). `drop` removes the lines it matches
 * BEFORE the cut: the page's own console echo filled the whole tail of the failed run of 2026-12-23,
 * leaving no room for what Chrome itself said.
 */
export function tailOf(file, bytes = 3000, drop = null) {
  try {
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      const length = Math.min(size, drop ? Math.max(bytes, 256 * 1024) : bytes);
      const buf = Buffer.alloc(length);
      readSync(fd, buf, 0, length, size - length);
      const text = buf.toString('utf8');
      if (!drop) return text;
      const kept = text
        .split('\n')
        .filter((line) => !drop.test(line))
        .join('\n');
      return kept.length > bytes ? kept.slice(kept.length - bytes) : kept;
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    return `unreadable (${e.message})`;
  }
}

/**
 * What still answers after a picture did not: the discriminator between the candidate causes, each
 * bounded and read on its own. A plain second capture answering means the first was slow, not lost;
 * one answering only with `fromSurface:false` (a render of the page without the compositor's surface)
 * puts the cause in the surface readback; a `Page.getLayoutMetrics` or `Browser.getVersion` that does not
 * answer puts it in the browser process, not in the capture.
 */
export async function stallProbes(cdp, ms = 5_000) {
  const probe = async (method, params = {}) => {
    try {
      await sendWithin(cdp, method, params, ms);
      return 'answered';
    } catch (e) {
      return `no answer (${e.message})`;
    }
  };
  return {
    layoutMetrics: await probe('Page.getLayoutMetrics'),
    browserVersion: await probe('Browser.getVersion'),
    captureAgain: await probe('Page.captureScreenshot', { format: 'png' }),
    captureNoSurface: await probe('Page.captureScreenshot', { format: 'png', fromSurface: false }),
  };
}

/**
 * The shooter's one screenshot: a PNG as base64, or an error that carries {@link pageVitals}. Before
 * asking for the picture the page must prove it still draws frames (two animation frames, a bounded
 * wait): a page that does not is named as that, never as a "screenshot that did not answer", so the
 * first stall of a run says WHICH layer died instead of only that one did.
 */
export async function captureScreenshot(cdp, log = console.log, { frameMs = 10_000, shotMs = 30_000, vitalsMs = 5_000 } = {}) {
  await pageDrawsFrames(cdp, log, { frameMs, vitalsMs });
  try {
    const { data } = await sendWithin(cdp, 'Page.captureScreenshot', { format: 'png' }, shotMs);
    return data;
  } catch (e) {
    const vitals = await pageVitals(cdp, vitalsMs);
    vitals.probes = await stallProbes(cdp, vitalsMs);
    // Chrome's own stderr (a crashed GPU or compositor process says so there), when the caller kept it.
    const chromeLog = cdp.chromeLog?.();
    log(`demo-shots: capture failed (${e.message}); page vitals ${JSON.stringify(vitals)}`);
    if (chromeLog !== undefined) log(`demo-shots: chrome log tail:\n${chromeLog}`);
    throw new Error(`${e.message}; page vitals ${JSON.stringify(vitals)}`, { cause: e });
  }
}

/**
 * A click by a person: the pointer moves (twice, so the second move has a delta), presses and releases
 * through the DevTools `Input` domain, which makes TRUSTED events. The app treats a window as attended
 * only after a trusted gesture and as read-capable only when the document has focus; a script's
 * `element.click()` gives neither, so what the shooter showed depended on whether headless Chrome
 * happened to emit one (the open conversation's unread badge flickered between shoots).
 */
export async function realClick(cdp, { x, y }) {
  const at = (type, px, py, extra = {}) =>
    sendWithin(cdp, 'Input.dispatchMouseEvent', { type, x: px, y: py, button: 'none', ...extra }, 15_000);
  await at('mouseMoved', x - 40, y - 25);
  await at('mouseMoved', x, y);
  await at('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
  await at('mouseReleased', x, y, { button: 'left', buttons: 0, clickCount: 1 });
}

export { closeChrome, until };
