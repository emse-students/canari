#!/usr/bin/env bun
/**
 * Does the school CAS still refuse a sign-in whose browser changed its user-agent or its address
 * between leaving for the CAS and coming back? A series of runs in a REAL Chrome, one variable
 * changed per run, beside a control and a deliberate refusal, and no verdict unless both behave.
 *
 * Why a real browser and a real sign-in: with a CAS session already open, the CAS answers
 * `oidcAuthorize` with a code at once and never reads the pending request back, so the setting
 * only bites on the login-page path - the one a signing-in student takes. Each run therefore
 * forgets the CAS session and signs in again, with the person's own password, typed by them or
 * saved in that Chrome profile (`--submit` then clicks the button; the password is never read).
 *
 * Each run, on a Chrome started with `--remote-debugging-port` (and, for `ip`, behind
 * `egress-proxy.mjs`), with the DevTools connection held for the whole run (a user-agent override
 * lives only as long as it):
 *  1. forgets the CAS session (TGC) and any pending request, keeping the trusted-device cookie;
 *  2. opens MiConnect's CAS source login: the CAS writes the pending request, original browser;
 *  3. applies the variant (`ua`: another user-agent; `ip`: the proxy switches to its tunnel;
 *     `drop`: deletes the pending request; `control`: nothing);
 *  4. waits for the sign-in, and reads how the CAS returned to the callback.
 * Usage: tools/cas-pin-probe/README.md.
 */
import { parseArgs } from "node:util";
import {
  PENDING_REQUEST_COOKIE,
  VARIANTS,
  isReturnHop,
  judge,
  redact,
  returnKind,
  runCounts,
} from "./hops.mjs";

const log = (...a) => console.error("[cas-pin]", ...a);

const { values: opt } = parseArgs({
  options: {
    cdp: { type: "string", default: "9333" },
    variants: { type: "string", default: "control,drop,ua" },
    runs: { type: "string", default: "1" },
    submit: { type: "boolean", default: false },
    "alt-ua": {
      type: "string",
      default:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:162.0) Gecko/20100101 Firefox/162.0 cas-pin-probe",
    },
    start: { type: "string", default: "https://miconnect.emse.fr/source/oauth/login/cas-emse/" },
    callback: {
      type: "string",
      default: "https://miconnect.emse.fr/source/oauth/callback/cas-emse/",
    },
    "cas-host": { type: "string", default: "cas.emse.fr" },
    "proxy-control": { type: "string", default: "8898" },
    "wait-minutes": { type: "string", default: "5" },
  },
});
const variants = opt.variants.split(",").map((v) => v.trim());
for (const v of variants) {
  if (!VARIANTS.includes(v)) {
    log(`refused: unknown variant ${v}`);
    process.exit(1);
  }
}

const page = (await (await fetch(`http://127.0.0.1:${opt.cdp}/json/list`)).json()).find(
  (t) => t.type === "page",
);
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve) => (ws.onopen = resolve));
let seq = 0;
const call = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq;
    ws.addEventListener("message", function onReply(m) {
      const d = JSON.parse(m.data);
      if (d.id !== id) return;
      ws.removeEventListener("message", onReply);
      resolve(d.result ?? d.error);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });
const proxyControl = (path) =>
  fetch(`http://127.0.0.1:${opt["proxy-control"]}${path}`).then((r) => r.json());
const deleteCasCookie = async (name) => {
  await call("Network.deleteCookies", { name, domain: opt["cas-host"], path: "/cas/" });
  await call("Network.deleteCookies", { name, domain: opt["cas-host"] });
};

await call("Network.enable");
await call("Page.enable");
const originalUa = (await call("Browser.getVersion")).userAgent;

/** Every document the tab requests, with the user-agent it was REQUESTED with. */
let documents = [];
ws.addEventListener("message", (m) => {
  const d = JSON.parse(m.data);
  if (d.method !== "Network.requestWillBeSent" || d.params.type !== "Document") return;
  const headers = d.params.request.headers ?? {};
  documents.push({ url: d.params.request.url, ua: headers["User-Agent"] ?? headers["user-agent"] });
});
const loaded = () =>
  new Promise((resolve) =>
    ws.addEventListener("message", function onLoad(m) {
      if (JSON.parse(m.data).method !== "Page.loadEventFired") return;
      ws.removeEventListener("message", onLoad);
      resolve();
    }),
  );

/** Clicks the CAS login button with a real mouse event (`--submit`). */
async function clickSignIn() {
  const box = (
    await call("Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => { const b = document.querySelector('button[name="submit"], button[type="submit"]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    })
  ).result.value;
  if (!box) return log("no login button: waiting for the person instead");
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await call("Input.dispatchMouseEvent", {
      type,
      x: box.x,
      y: box.y,
      button: "left",
      clickCount: 1,
    });
  }
}

/** One run of one variant; returns its result, or null when the CAS never showed its login page. */
async function run(variant) {
  await call("Network.setUserAgentOverride", { userAgent: originalUa });
  await deleteCasCookie("TGC");
  await deleteCasCookie(PENDING_REQUEST_COOKIE);
  documents = [];
  const firstLoad = loaded();
  await call("Page.navigate", { url: opt.start });
  await firstLoad;
  const urls = () => documents.map((d) => d.url);
  if (
    !urls().some((u) => new URL(u).pathname.endsWith("/cas/login")) ||
    returnKind(urls(), opt.callback) !== "no_return"
  ) {
    log(`${variant}: the CAS did not stop at its login page (${urls().map(redact).join(" > ")})`);
    return null;
  }

  const switchedAt = new Date().toISOString();
  if (variant === "ip")
    log(`${variant}: egress ${JSON.stringify(await proxyControl("/route/remote"))}`);
  if (variant === "ua") await call("Network.setUserAgentOverride", { userAgent: opt["alt-ua"] });
  if (variant === "drop") await deleteCasCookie(PENDING_REQUEST_COOKIE);
  log(`${variant}: READY - sign in at the CAS page${opt.submit ? " (clicking)" : ""}`);
  if (opt.submit) await clickSignIn();

  const deadline = Date.now() + Number(opt["wait-minutes"]) * 60_000;
  while (returnKind(urls(), opt.callback) === "no_return" && Date.now() < deadline) {
    await Bun.sleep(500);
  }
  await call("Network.setUserAgentOverride", { userAgent: originalUa });
  let reachedThroughTunnel = false;
  if (variant === "ip") {
    const { connects } = await proxyControl("/stats");
    reachedThroughTunnel = connects.some(
      (c) => c.host === opt["cas-host"] && c.route === "remote" && c.at >= switchedAt,
    );
    await proxyControl("/route/direct");
  }
  const returnUa = documents.find((d) => isReturnHop(d.url))?.ua;
  const result = {
    at: new Date().toISOString(),
    variant,
    kind: returnKind(urls(), opt.callback),
    counts: runCounts({ variant, returnUa, altUa: opt["alt-ua"], reachedThroughTunnel }),
  };
  log(
    `${variant}: ${result.kind}${result.counts ? "" : ` - NOT COUNTED (return user-agent "${returnUa}", tunnel ${reachedThroughTunnel})`}`,
  );
  return result;
}

const results = [];
series: for (let round = 0; round < Number(opt.runs); round++) {
  for (const variant of variants) {
    const result = await run(variant);
    if (!result) break series;
    results.push(result);
  }
}
ws.close();

const verdict = judge(results);
console.log(JSON.stringify({ results, ...verdict }, null, 2));
if (!verdict.valid) log(`NO VERDICT: ${verdict.invalid.join("; ")}`);
process.exit(verdict.valid ? 0 : 2);
