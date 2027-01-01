#!/usr/bin/env bun
/**
 * The live viewer swarm (live-scaling stage 0 (i), docs/wiki/frontend/modules/live-scaling.md): N
 * headless viewers of ONE running live, each doing what the app's player does - one key read, then
 * a manifest poll with the chat block (`chat=1` and its three cursors) at the interval the server
 * tells (`pollAfterMs`, clamped to 0.5-5 s as `liveManifestPoll.ts` clamps it) - and a report of what
 * the CLIENT can see: polls per second, latency percentiles, the status histogram, the intervals the
 * server told and the highest viewer count it read. The server's own side (social-service CPU, pool
 * wait, Redis scripts per second) is read where it is measured, next to the run - see README.md.
 *
 * It only runs against a dev or local estate: `stats.mjs` refuses any other host before a request is
 * made. Tokens come from a FILE (one access token per line, never argv, which shows in process
 * lists) named by `LIVE_SWARM_TOKENS_FILE`; nothing here prints one.
 *
 *   LIVE_SWARM_TOKENS_FILE=<file> bun tools/live-swarm/swarm.mjs \
 *     --base https://dev.<domain> --live <liveId> --viewers 24 --seconds 60 [--ramp 10] [--out run.json]
 *   bun tools/live-swarm/swarm.mjs --help
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { devOnlyOrigin, parseTokens, summarizeRun, tokenFor } from './stats.mjs';

/** The command line, parsed: `--name value` pairs and `--help`. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    else throw new Error(`unexpected argument: ${a}`);
  }
  return out;
}

const log = (msg) => console.error(`[live-swarm] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** The client's own clamp of the told interval (frontend `liveManifestPoll.ts`). */
const clampPoll = (ms) => Math.min(5000, Math.max(500, Number.isFinite(ms) ? ms : 1000));

/** One request; never throws on a status or a transport failure - both are measurements. */
async function call(url, token) {
  const started = performance.now();
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { status: res.status, body, ms: performance.now() - started };
  } catch (err) {
    log(`transport failure on ${new URL(url).pathname}: ${String(err)}`);
    return { status: 0, body: null, ms: performance.now() - started };
  }
}

/** One viewer: the key read, then the poll loop until `deadline`. Pushes into the shared tallies. */
async function viewer({ api, liveId, token, deadline, tally, id }) {
  const key = await call(`${api}/${liveId}`, token);
  tally.keyReads++;
  if (key.status !== 200) {
    tally.keyFailures.push(key.status);
    log(`viewer ${id}: key read answered ${key.status}`);
    return;
  }
  let cursors = {};
  while (performance.now() < deadline) {
    const q = new URLSearchParams({ chat: '1' });
    if (cursors.messagesAfter !== undefined) q.set('messagesAfter', String(cursors.messagesAfter));
    if (cursors.reactionsAfter !== undefined)
      q.set('reactionsAfter', String(cursors.reactionsAfter));
    if (cursors.arrivalsAfter !== undefined) q.set('arrivalsAfter', String(cursors.arrivalsAfter));
    const r = await call(`${api}/${liveId}/manifest?${q}`, token);
    tally.samples.push({ status: r.status, ms: r.ms });
    let wait = 1000;
    if (r.status === 200 && r.body) {
      if (typeof r.body.pollAfterMs === 'number') {
        tally.told.push(r.body.pollAfterMs);
        wait = clampPoll(r.body.pollAfterMs);
      }
      if (typeof r.body.viewers === 'number') {
        tally.viewersSeen = Math.max(tally.viewersSeen, r.body.viewers);
      }
      const chat = r.body.chat;
      if (chat) {
        cursors = {
          messagesAfter: chat.messagesCursor,
          reactionsAfter: chat.reactionsCursor,
          arrivalsAfter: chat.arrivalsCursor,
        };
      }
    } else if (r.status === 410 || r.status === 404) {
      log(`viewer ${id}: the live answered ${r.status}, stopping`);
      return;
    } else {
      // A refusal or a failure is a measurement; back off a second as the client's retry would.
      wait = 1000;
    }
    await sleep(wait);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(readFileSync(new URL('./README.md', import.meta.url), 'utf8'));
    return;
  }
  const base = devOnlyOrigin(args.base ?? '');
  const liveId = args.live;
  if (!liveId || !/^[0-9a-f-]{36}$/i.test(liveId)) throw new Error('--live <liveId> is required');
  const viewers = Number(args.viewers ?? 24);
  const seconds = Number(args.seconds ?? 60);
  const ramp = Number(args.ramp ?? 10);
  if (!Number.isInteger(viewers) || viewers < 1 || viewers > 500) {
    throw new Error('--viewers must be 1..500 (a swarm is modest by design)');
  }
  const file = process.env.LIVE_SWARM_TOKENS_FILE;
  if (!file) throw new Error('LIVE_SWARM_TOKENS_FILE is not set');
  const tokens = parseTokens(readFileSync(file, 'utf8'));
  const accounts = Math.min(viewers, tokens.length);
  log(
    `${viewers} viewer(s) on ${accounts} account(s), ${seconds} s, ramp ${ramp} s, against ${base}`
  );

  const api = `${base}/api/lives`;
  const tally = { samples: [], told: [], viewersSeen: 0, keyReads: 0, keyFailures: [] };
  const started = performance.now();
  const deadline = started + seconds * 1000;
  const runs = Array.from({ length: viewers }, async (_, i) => {
    // The ramp spreads the arrivals, as a push's followers do not all land in one millisecond.
    await sleep((ramp * 1000 * i) / viewers);
    return viewer({ api, liveId, token: tokenFor(tokens, i), deadline, tally, id: i });
  });
  await Promise.all(runs);
  const elapsed = (performance.now() - started) / 1000;
  const report = {
    base: new URL(base).hostname,
    liveId,
    ...summarizeRun({
      samples: tally.samples,
      told: tally.told,
      viewersSeen: tally.viewersSeen,
      seconds: Number(elapsed.toFixed(1)),
      viewers,
      accounts,
      keyReads: tally.keyReads,
    }),
    keyFailures: tally.keyFailures,
  };
  console.log(JSON.stringify(report));
  if (args.out) writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`);
}

if (import.meta.main) {
  main().catch((err) => {
    log(String(err.message ?? err));
    process.exit(1);
  });
}
