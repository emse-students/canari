/**
 * The pure half of the live viewer swarm: percentiles, the per-run summary and the dev-only guard.
 * Kept apart from `swarm.mjs` (which talks to a server) so `stats.test.mjs` pins the arithmetic and
 * the guard with no network.
 */

/** The `p`-th percentile (0..100, nearest rank) of a list of numbers; null for an empty list. */
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1];
}

/** n, p50, p95, p99 and max of a list of latencies in ms (null when there is none). */
export function summarize(values) {
  return {
    n: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    p99: percentile(values, 99),
    max: values.length ? Math.max(...values) : null,
  };
}

/**
 * THE GUARD: the swarm may only be pointed at the dev estate or a local one. Returns the origin to
 * use, or throws. A host is allowed when it is `localhost`, `127.0.0.1`, `[::1]`, or its first
 * label is `dev` (`dev.<domain>`); everything else - production above all - is refused before a
 * single request is made, and no flag lifts it (a burst from one address is also what the edge bans).
 */
export function devOnlyOrigin(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`--base is not a URL: ${raw}`);
  }
  const host = url.hostname.toLowerCase();
  const local = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  const dev = host.split('.')[0] === 'dev' && host.includes('.');
  if (!local && !dev) {
    throw new Error(`refusing ${host}: the swarm only runs against a dev or local estate`);
  }
  if (!local && url.protocol !== 'https:') {
    throw new Error(`refusing ${url.protocol} for ${host}: dev is reached over https`);
  }
  return url.origin;
}

/**
 * The tokens a run uses, from the text of the tokens file (one access token per line, blank lines
 * and `#` comments ignored). Throws on an empty file: a swarm of nobody measures nothing.
 */
export function parseTokens(text) {
  const tokens = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
  if (!tokens.length) throw new Error('the tokens file holds no token');
  return tokens;
}

/**
 * The token of viewer `i` among `tokens`, and whether accounts are SHARED (more viewers than
 * tokens): a seat is per ACCOUNT, so a shared account loads the polls as a viewer does but holds one
 * seat, and the run's report says so rather than let the viewer count flatter the cap.
 */
export function tokenFor(tokens, i) {
  return tokens[i % tokens.length];
}

/**
 * The summary of a run: polls and their rate, latency percentiles, the status histogram, what the
 * server told (`pollAfterMs` values, the highest viewer count) and what the run could not claim.
 * `samples` are `{ status, ms }` of the manifest polls; `told` the `pollAfterMs` values read.
 */
export function summarizeRun({ samples, told, viewersSeen, seconds, viewers, accounts, keyReads }) {
  const ok = samples.filter((s) => s.status === 200);
  const statuses = {};
  for (const s of samples) statuses[s.status] = (statuses[s.status] ?? 0) + 1;
  const notes = [];
  if (accounts < viewers) {
    notes.push(
      `${viewers} viewers share ${accounts} account(s): the load is real, the seat count is ${accounts}, so the told poll tier is the one of ${accounts} viewers`
    );
  }
  return {
    viewers,
    accounts,
    seconds,
    keyReads,
    polls: samples.length,
    pollsPerSecond: seconds > 0 ? Number((samples.length / seconds).toFixed(2)) : null,
    okLatencyMs: summarize(ok.map((s) => s.ms)),
    statuses,
    pollAfterMsTold: [...new Set(told)].sort((a, b) => a - b),
    maxViewersSeen: viewersSeen,
    notes,
  };
}
