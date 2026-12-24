/**
 * WHICH HTTP ROUTES THE BACKEND SERVES, AND WHO CALLS THEM (owner, 2026-12-23).
 *
 * The rule: a served route nobody calls is either a hole in the interface or an attack surface to
 * remove, so each one has a caller or a declared exception (`route-callers-exceptions.mjs`).
 * `route-callers.test.mjs` is the gate; this file is the two enumerators it reads, kept apart so
 * the page `docs/wiki/route-callers.md` and the test describe one implementation.
 *
 * ROUTES are read STATICALLY, without booting a service:
 * - NestJS (`apps/<svc>/src/**`, not specs): each `@Controller(prefix)` and the `@Get|Post|Put|
 *   Patch|Delete|All(path)` decorators under it, under the global prefix `api` every Nest service
 *   sets in its `main.ts` (asserted, so a service that drops it fails loudly).
 * - Axum (`apps/call-service`, `apps/chat-gateway`): the production router in `main.rs`, from its
 *   first `Router::new()` to the `.with_state(` that closes it (the later routers are tests').
 *
 * CALLERS are read by TEXT, because a caller is a string somewhere: every run of path segments
 * (`/api/x/${id}/y`) in the frontend, the native shells, the other services, the tools, the
 * scripts and the infrastructure is a candidate, comments and tests excluded. A parameter, on
 * either side, is a wildcard. A candidate counts when it starts with `/api/` (the whole route) or
 * follows an interpolation (`${base()}/suspension`: a suffix of the route). The limits are real and
 * written in the wiki page: matching is by PATH, not method, and a path built by concatenation
 * never matches - both err toward calling a route "called", never toward a false orphan, except
 * the concatenation, which is why every orphan is read by hand before it is believed.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const CONTROLLER = /@Controller\(\s*(?:(['"`])([^'"`]*)\1)?\s*\)/g;
const METHOD_DECORATORS = ["Get", "Post", "Put", "Patch", "Delete", "All"];

/** Repository root, from this file (`.github/scripts/lib`). */
export const ROOT = join(import.meta.dir, "..", "..", "..");

/** The NestJS services, each with `app.setGlobalPrefix('api')` in its `main.ts`. */
export const NEST_SERVICES = [
  "chat-delivery-service",
  "core-service",
  "media-service",
  "social-service",
];
/** The Axum services and the file holding the production router. */
export const AXUM_SERVICES = { "call-service": "src/main.rs", "chat-gateway": "src/main.rs" };

function tracked(root, pathspecs) {
  const out = execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return out.split("\0").filter(Boolean);
}

/** Blanks `//`, `/* *\/` comments of a TS/Rust source, keeping line structure and string literals. */
export function stripCodeComments(src) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (quote) {
      out += c;
      if (c === "\\") {
        out += n ?? "";
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    out += c;
    i += 1;
  }
  return out;
}

/** Joins path pieces into `/a/b` (no trailing slash), dropping empties. */
export function joinPath(...parts) {
  const segs = parts.flatMap((p) => String(p).split("/")).filter(Boolean);
  return `/${segs.join("/")}`;
}

/**
 * Every route a NestJS controller file declares: `{ method, path }` with the global prefix NOT yet
 * applied. Exported for the unit checks in the test.
 */
export function parseNestController(source) {
  const src = stripCodeComments(source);
  const routes = [];
  const controllers = [...src.matchAll(CONTROLLER)];
  controllers.forEach((match, index) => {
    const prefix = match[2] ?? "";
    const end = index + 1 < controllers.length ? controllers[index + 1].index : src.length;
    const body = src.slice(match.index + match[0].length, end);
    const decorators = new RegExp(
      `@(${METHOD_DECORATORS.join("|")})\\(\\s*(?:(['"\`])([^'"\`]*)\\2)?\\s*\\)`,
      "g",
    );
    for (const d of body.matchAll(decorators)) {
      routes.push({ method: d[1].toUpperCase(), path: joinPath(prefix, d[3] ?? "") });
    }
  });
  return routes;
}

/** How many `@Controller(...)` the parser understands in a file. */
export function countNestControllers(source) {
  return [...stripCodeComments(source).matchAll(CONTROLLER)].length;
}

/** The routes of an Axum `main.rs`: the first router, up to its `.with_state(`. */
export function parseAxumRouter(source) {
  const src = stripCodeComments(source);
  const start = src.indexOf("Router::new()");
  if (start === -1) return [];
  const stop = src.indexOf(".with_state(", start);
  const block = src.slice(start, stop === -1 ? src.length : stop);
  const routes = [];
  for (const m of block.matchAll(/\.route\(\s*"([^"]+)"\s*,\s*([^]*?)\)\s*(?=\.route\(|$)/g)) {
    const verbs = [...m[2].matchAll(/\b(get|post|put|patch|delete)\(/g)].map((v) =>
      v[1].toUpperCase(),
    );
    for (const method of verbs.length > 0 ? verbs : ["ALL"]) routes.push({ method, path: m[1] });
  }
  return routes;
}

/** Every served route: `{ service, method, path }`, path with the `/api` prefix where it applies. */
export function servedRoutes(root = ROOT) {
  const routes = [];
  for (const service of NEST_SERVICES) {
    const main = readFileSync(join(root, "apps", service, "src/main.ts"), "utf8");
    if (!/setGlobalPrefix\(\s*'api'\s*\)/.test(main)) {
      throw new Error(
        `${service}: main.ts no longer sets the global prefix 'api' - the enumerator assumed it`,
      );
    }
    const files = tracked(root, [`apps/${service}/src/**/*.ts`]).filter(
      (f) => !/\.(spec|test|e2e-spec|boot-spec)\.ts$/.test(f) && !/\/(tests?|__tests__)\//.test(f),
    );
    for (const file of files) {
      const text = readFileSync(join(root, file), "utf8");
      if (!text.includes("@Controller(")) continue;
      // Every `@Controller(` of the file (comments aside) must be one the parser read: an argument
      // shape it does not know would silently drop the whole controller.
      const declared = (stripCodeComments(text).match(/@Controller\(/g) ?? []).length;
      if (declared !== countNestControllers(text)) {
        throw new Error(
          `${file}: ${declared} @Controller( but the parser read ${countNestControllers(text)} - an argument shape it does not know`,
        );
      }
      for (const r of parseNestController(text)) {
        routes.push({ service, method: r.method, path: joinPath("api", r.path) });
      }
    }
  }
  for (const [service, file] of Object.entries(AXUM_SERVICES)) {
    const path = join(root, "apps", service, file);
    if (!existsSync(path))
      throw new Error(`${service}: ${file} is gone - the Axum enumerator reads it`);
    for (const r of parseAxumRouter(readFileSync(path, "utf8"))) {
      routes.push({ service, method: r.method, path: r.path });
    }
  }
  return routes;
}

/** `/a/:id` and `/a/${x}` are the same shape: a segment that is a parameter becomes `:`. */
function segmentsOf(path) {
  return path
    .split("/")
    .filter(Boolean)
    .map((s) => (/^(:|\$|\{|<)/.test(s) || /\$\{/.test(s) || /^\{.*\}$/.test(s) ? ":" : s));
}

/** The corpora a caller can live in (tracked, non-test files). */
export const CALLER_PATHSPECS = [
  "frontend/src",
  "frontend/static",
  "frontend/src-tauri",
  "apps",
  "libs",
  "tools",
  "scripts",
  "infrastructure",
  ".github/workflows",
  ".github/scripts",
];
const CALLER_EXT =
  /\.(ts|js|mjs|cjs|svelte|kt|java|swift|rs|sh|py|conf|ya?ml|json|toml|env|template|example|html)$|(^|\/)Dockerfile[^/]*$/;
const NOT_A_CALLER =
  /(\.(spec|test|e2e-spec|boot-spec|snap)\.[a-z]+$|\.test\.sh$|\/(tests?|__tests__|e2e|demo|android-tests|node_modules|target|dist|fixtures?|mocks?)\/|\.d\.ts$|\/migrations?\/|bun\.lock|package-lock|Cargo\.lock|\.github\/scripts\/lib\/route-callers|\/archive\/|\/_archived\/|\.test\.|-test\.|tests\.rs$|\/gen\/(android|apple)\/.*\/(build|\.gradle|Pods)\/)/;

/** Drops comment-only lines (`//`, `*`, `#`) and nginx `location` lines; a trailing comment may still leak a path. */
function dropCommentLines(text) {
  return (
    text
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*|#|<!--)/.test(l))
      // An nginx `location` DECLARES a route at the edge; it is not a call.
      .filter((l) => !/\blocation\s+[~=^*\s]*\/\S*\s*\{/.test(l))
      .join("\n")
  );
}

/** The files read for callers. */
export function callerFiles(root = ROOT) {
  return tracked(root, CALLER_PATHSPECS).filter((f) => CALLER_EXT.test(f) && !NOT_A_CALLER.test(f));
}

const RUN =
  /(?<before>[^/]|^)(?<run>(?:\/(?:[A-Za-z0-9_.~:-]+|\$\{[^}\n]*\}|\$[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z0-9_]+\}))+)/gm;

const OPEN_BASE = /(\/api(?:\/[A-Za-z0-9_.-]+)+)\$\{/g;

const SERVICE_URL_CALL =
  /\b(?:mediaUrl|deliveryUrl|coreUrl|socialUrl|chatDeliveryUrl)\(\s*(['"`])([^'"`]+)\1/g;

const RELATIVE_LITERAL =
  /(['"`])([A-Za-z][A-Za-z0-9_-]*(?:\/(?:[A-Za-z0-9_.-]+|\$\{[^}\n]*\}))+)(?:\?[^'"`\n]*)?\1/g;

const SINGLE_WORD_LITERAL = /(['"`])([a-z][a-z0-9-]{2,})(?:\?[^'"`\n]*)?\1/g;

/**
 * Helpers whose base lives in ANOTHER file and whose call site names only the tail: the base each
 * one joins is written here, once, and checked by hand when a helper is added. A route reached
 * through any other helper is an exception of category `built-indirectly`, with evidence.
 */
const BASED_HELPERS = [
  // core-service: `this.socialStep(associationId, 'lydia-cashier-release', ...)` -> internal/associations/:id/<step>
  {
    re: /\(\s*associationId\s*,\s*'(lydia-[a-z-]+)'/g,
    base: ["internal", "associations", ":"],
    group: 1,
  },
  // core-service: `internalLydiaCredentialsUrl('provider-pair')` -> internal/payments/lydia-credentials/<route>
  {
    re: /\binternalLydiaCredentialsUrl\(\s*'([a-z-]+)'/g,
    base: ["internal", "payments", "lydia-credentials"],
    group: 1,
  },
  // frontend: `restoreUrl('registration/options')` -> `/api/auth/restore/<path>`
  { re: /\brestoreUrl\(\s*'([^']+)'/g, base: ["auth", "restore"], group: 1 },
  // frontend: `this.delivery.deliveryPost('row-health', body)` -> `<chat-delivery>/api/mls/row-health`
  { re: /\bdelivery(?:Post|Get|Put|Delete)\(\s*(['"`])([^'"`]+)\1/g, base: ["mls"] },
  // Android: `postPushSecretJson(ctx, secret, "key-group-base", ...)` -> `/api/mls/push/<route>`
  { re: /\bpostPushSecretJson\([^,\n]+,[^,\n]+,\s*"([^"$]+)"/g, base: ["mls", "push"], group: 1 },
  // frontend PIN client: `route: 'pin-reset'` -> `/api/mls/security/<route>`
  { re: /\broute:\s*'(pin-[a-z-]+)'/g, base: ["mls", "security"], group: 1 },
  // frontend Cloudflare proxy: `call('PUT', 'renegotiate', ...)` -> `/api/calls/sfu/<path>`
  { re: /\bcall\(\s*'(?:GET|POST|PUT|DELETE)'\s*,\s*'([^']+)'/g, base: ["calls", "sfu"], group: 1 },
];

/**
 * Every path candidate in a text: `{ segs, api, after }`. `api` - starts with `/api/` (full
 * route); `after` - directly follows an interpolation (a suffix of the route). Others are page
 * links or prose and are not callers.
 */
export function pathCandidates(rawText, { loose = true } = {}) {
  const out = [];
  const text = dropCommentLines(rawText);
  // A controller file declares routes (`@Get('me/push-mutes')`), it does not call them.
  const declares = text.includes("@Controller(");
  const slashLiterals = [];
  const paramTails = [];
  for (const m of text.matchAll(RUN)) {
    const run = m.groups.run;
    if (run.startsWith("//")) continue;
    const api = run.startsWith("/api/");
    const after = m.groups.before === "}";
    const segs = segmentsOf(run);
    if (segs.length === 0) continue;
    // `'/spaces'`, `\`/managed\${query}\``: a slash literal a file may hand to its own base helper.
    if (!api && loose && /['"`]/.test(m.groups.before)) slashLiterals.push(segs);
    if (!api && !(after && loose)) continue;
    out.push({ segs: api ? segs.slice(1) : segs, api, after });
    if (after && segs[0] === ":") paramTails.push(segs);
  }
  // `const base = \`${origin}/api/media/upload/session\`` then `${base}/${id}/parts/${n}`: a literal
  // base and a tail that opens on a parameter, both of the SAME file, make one full path.
  if (loose && !declares) {
    const bases = [
      ...new Map(
        out.filter((c) => c.api && !c.segs.includes(":")).map((c) => [c.segs.join("/"), c.segs]),
      ).values(),
    ];
    const tails = [
      ...new Map(
        paramTails.concat(slashLiterals.filter((t) => t[0] === ":")).map((t) => [t.join("/"), t]),
      ).values(),
    ];
    if (bases.length * tails.length <= 4000) {
      for (const base of bases)
        for (const tail of tails) out.push({ segs: [...base, ...tail], api: true, after: false });
    }
  }
  // `${socialUrl()}/api/bookings${path}`: the base is open-ended and the file's own slash literals
  // complete it. Only a literal of the SAME file can, so a stray `/spaces` elsewhere never does.
  for (const m of text.matchAll(OPEN_BASE)) {
    const base = segmentsOf(m[1]).slice(1);
    for (const tail of slashLiterals)
      out.push({ segs: [...base, ...tail], api: true, after: false });
  }
  // The services reach each other through `deliveryUrl('internal/push/notify')`-style helpers,
  // whose argument is the route as its controller declares it, without the `/api`.
  for (const m of text.matchAll(SERVICE_URL_CALL)) {
    out.push({ segs: segmentsOf(`/${m[2].split("?")[0]}`), api: true, after: false });
  }
  for (const { re, base, group } of loose ? BASED_HELPERS : []) {
    for (const m of text.matchAll(re)) {
      out.push({ segs: [...base, ...segmentsOf(`/${m[group ?? 2]}`)], api: true, after: false });
    }
  }
  // A relative path handed to a helper that owns the base (`call('tracks/close')`,
  // `\`dispositifs/\${id}/dossiers\``): at least two segments, matched as a suffix of the route.
  for (const m of loose && !declares ? text.matchAll(RELATIVE_LITERAL) : []) {
    out.push({ segs: segmentsOf(`/${m[2]}`), api: false, after: true });
  }
  // A file with ONE base (`${origin}/api/vss`) that hands single words to its helper
  // (`json('dispositifs')`): the base and the word, joined. Only a file with at most four bases
  // is read this way, so a big client with a hundred full paths does not pair them with every word.
  if (loose && !declares) {
    const bases = new Map(out.filter((c) => c.api).map((c) => [c.segs.join("/"), c.segs]));
    if (bases.size > 0 && bases.size <= 4) {
      for (const m of text.matchAll(SINGLE_WORD_LITERAL)) {
        for (const base of bases.values()) {
          out.push({ segs: [...base, m[2]], api: true, after: false });
        }
      }
    }
  }
  return out;
}

/** A route parameter takes any word; a caller's wildcard may ONLY meet a route parameter, never a literal. */
function segMatch(candidateSeg, routeSeg) {
  return routeSeg === ":" || (candidateSeg !== ":" && candidateSeg === routeSeg);
}

/** True when a candidate covers the route (whole path, or a literal-led suffix after `${...}`). */
export function candidateCovers(candidate, routeSegs) {
  const c = candidate.segs;
  if (candidate.api) {
    return c.length === routeSegs.length && c.every((s, i) => segMatch(s, routeSegs[i]));
  }
  if (c.length > routeSegs.length || c[0] === ":") return false;
  const offset = routeSegs.length - c.length;
  // The fragment must START on a literal word of the route: a parameter of the route is not a
  // word a stray `${x}/apps/${y}` may claim.
  if (c[0] !== routeSegs[offset]) return false;
  return c.every((s, i) => segMatch(s, routeSegs[offset + i]));
}

/** The set of candidates found across the caller corpora, with the files each came from. */
export function collectCallers(root = ROOT) {
  const candidates = [];
  const files = callerFiles(root);
  for (const file of files) {
    let text;
    try {
      text = readFileSync(join(root, file), "utf8");
    } catch (error) {
      console.error(`route-callers: cannot read ${file}: ${error.message}`);
      continue;
    }
    const loose = /^(frontend|apps|libs)\//.test(file);
    for (const c of pathCandidates(text, { loose })) candidates.push({ ...c, file });
  }
  return { candidates, files };
}

/** `{ route, callers: [file...] }` for every served route, in enumeration order. */
export function matchRoutes(routes, candidates) {
  return routes.map((route) => {
    const routeSegs = segmentsOf(route.path.replace(/^\/api(?=\/|$)/, "") || "/");
    const routeSegsFull = segmentsOf(route.path);
    const callers = new Set();
    for (const c of candidates) {
      const target = c.api || route.path.startsWith("/api") ? routeSegs : routeSegsFull;
      if (route.path.startsWith("/api") === false && c.api) continue;
      // A service does not call its own HTTP routes: a path string in its own tree is a log line, a
      // comment in a string or a self-check, and counting it hid routes nobody calls.
      if (c.file.startsWith(`apps/${route.service}/`)) continue;
      if (candidateCovers(c, target)) callers.add(c.file);
    }
    return { route, callers: [...callers] };
  });
}

/** Stable identity of a route in the exceptions file: `METHOD /path`. */
export const routeKey = (r) => `${r.method} ${r.path}`;

/** The floors of the scan: a scan below them found a fraction of the surface, and a fraction passes anything. */
export const SCAN_FLOORS = {
  routes: 800,
  perService: {
    "chat-delivery-service": 128,
    "core-service": 112,
    "media-service": 47,
    "social-service": 503,
    "chat-gateway": 6,
    "call-service": 2,
  },
  callerFiles: 4300,
  candidates: 11900,
};

/**
 * Judges one scan against the two lists. Pure (the scan and the lists are arguments) so the test
 * can feed it an emptied scan and a stale entry and watch it fail. Returns the failure lines.
 */
export function checkRouteCallers({
  routes,
  candidates,
  files,
  exceptions,
  orphans,
  categories,
  readFile,
}) {
  const failures = [];
  if (routes.length < SCAN_FLOORS.routes) {
    failures.push(
      `CONTROL: only ${routes.length} served routes found (floor ${SCAN_FLOORS.routes}): the enumerator is broken, not the code`,
    );
  }
  for (const [service, floor] of Object.entries(SCAN_FLOORS.perService)) {
    const n = routes.filter((r) => r.service === service).length;
    if (n < floor) failures.push(`CONTROL: ${service} has ${n} routes (floor ${floor})`);
  }
  if (files.length < SCAN_FLOORS.callerFiles) {
    failures.push(
      `CONTROL: only ${files.length} caller files read (floor ${SCAN_FLOORS.callerFiles})`,
    );
  }
  if (candidates.length < SCAN_FLOORS.candidates) {
    failures.push(
      `CONTROL: only ${candidates.length} caller paths found (floor ${SCAN_FLOORS.candidates})`,
    );
  }
  if (failures.length > 0) return failures;

  const served = new Map(matchRoutes(routes, candidates).map((m) => [routeKey(m.route), m]));
  const seen = new Set();
  for (const [kind, list] of [
    ["exception", exceptions],
    ["orphan", orphans],
  ]) {
    for (const entry of list) {
      if (seen.has(entry.route)) failures.push(`${entry.route}: listed twice`);
      seen.add(entry.route);
      const match = served.get(entry.route);
      if (!match) {
        failures.push(`STALE ${kind}: ${entry.route} is no longer served - delete the entry`);
        continue;
      }
      if (match.callers.length > 0) {
        failures.push(
          `STALE ${kind}: ${entry.route} now has a caller (${match.callers[0]}) - delete the entry`,
        );
      }
      if (kind === "exception") {
        const required = categories[entry.category];
        if (!required) failures.push(`${entry.route}: unknown category '${entry.category}'`);
        for (const field of required ?? []) {
          if (!entry[field])
            failures.push(`${entry.route}: category ${entry.category} needs '${field}'`);
        }
        if (!entry.reason) failures.push(`${entry.route}: an exception needs a one-line reason`);
      } else if (!entry.found || !entry.recommendation) {
        failures.push(
          `${entry.route}: an orphan to decide needs what was found and a recommendation`,
        );
      }
      if (kind === "exception" && entry.category === "built-ahead") {
        // A route built ahead of its caller stands only while a PLANNED backlog entry says so: the evidence is a
        // docs/wiki/backlog.d entry (never its README) whose FIRST line under its title is `target: <version>`,
        // and whose text carries this very route in backticks, exactly. Deleting the entry when the caller ships
        // (or never planning it) fails the declaration.
        const file = entry.evidence?.file ?? "";
        const isEntry =
          /^docs\/wiki\/backlog\.d\/[^/]+\.md$/.test(file) && !file.endsWith("/README.md");
        const plan = isEntry ? readFile(file) : null;
        if (plan === null || !/^\s*## [^\n]*\n(?:[ \t]*\n)*target: \d+\.\d+\.\d+[ \t]*(?:\n|$)/.test(plan)) {
          failures.push(
            `${entry.route}: built-ahead evidence must be a docs/wiki/backlog.d entry (not the README) whose first line under its title is 'target: <version>'`,
          );
        }
        if (entry.evidence?.includes !== `\`${entry.route}\``) {
          failures.push(
            `${entry.route}: built-ahead evidence must name the route itself, in backticks, exactly`,
          );
        }
      }
      if (entry.evidence) {
        const text = readFile(entry.evidence.file);
        if (text === null || !text.includes(entry.evidence.includes)) {
          failures.push(
            `${entry.route}: evidence '${entry.evidence.includes}' is not in ${entry.evidence.file}`,
          );
        }
      }
    }
  }
  for (const [key, match] of served) {
    if (match.callers.length === 0 && !seen.has(key)) {
      failures.push(
        `NO CALLER: ${key} (${match.route.service}) - give it a caller in the app, remove it, or declare it in route-callers-exceptions.mjs with a category and a reason`,
      );
    }
  }
  return failures;
}
