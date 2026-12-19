/**
 * One headless Chrome that opens the demo build of the frontend: the shared driver of the screen
 * shooter (`shoot.mjs`) and of its tests. Everything that would make two runs of the SAME build
 * differ is pinned HERE, at the source, rather than tolerated afterwards: the time zone, the
 * viewport and scale, the colour scheme, motion, and the fonts (the app bundles its own).
 */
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
 * hinting, one colour profile, every compositor stage finished before a frame is drawn. Without them
 * two runs of the same build differ by a rounding of one level in a few pixels.
 */
const RASTER_FLAGS = [
  '--disable-gpu',
  '--disable-software-rasterizer',
  // A window another window covers is "occluded" and gets no frames: a screenshot of it never answers.
  '--disable-features=CalculateNativeWinOcclusion',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-gpu-rasterization',
  '--disable-accelerated-2d-canvas',
  '--disable-lcd-text',
  '--font-render-hinting=none',
  '--force-color-profile=srgb',
  '--disable-partial-raster',
  '--disable-low-res-tiling',
  '--run-all-compositor-stages-before-draw',
  '--disable-checker-imaging',
  '--disable-image-animation-resync',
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
  });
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
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try{localStorage.setItem('canari-theme',${JSON.stringify(theme)});localStorage.setItem('PARAGLIDE_LOCALE','fr')}catch(e){};document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(STILL_CSS)};document.head.appendChild(s)})`,
  });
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
    async () => ((await side.cdp.eval(gate)) ? "gate" : (await side.cdp.eval(app)) ? "app" : false),
    "the PIN gate or the app",
    waitMs
  ).catch((e) => {
    log(`demo-shots: neither the PIN gate nor the app showed (${e.message})`);
    return "none";
  });
  if (state !== "gate") return false;
  log("demo-shots: PIN gate shown, typing the demo PIN");
  await side.cdp.eval(`(()=>{document.querySelector("[data-stay-signed-in]")?.click();document.querySelector("#encryption-pin").focus()})()`);
  // The value is set the way a framework-aware test does (native setter, then an input event): the
  // DevTools `Input` domain waits for a focused, visible page and can wait for ever on a fresh profile.
  await side.cdp.eval(`(()=>{const el=document.querySelector("#encryption-pin");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,${JSON.stringify(DEMO_PIN)});el.dispatchEvent(new Event("input",{bubbles:true}));el.form.requestSubmit()})()`);
  await until(async () => !(await side.cdp.eval(gate)), "the gate to close", 30_000);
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
