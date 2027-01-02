#!/usr/bin/env bun
/**
 * CanaQuiz load run: joins N guests through the PUBLIC routes plus ONE host game, in steps
 * (default 50, 100, 250, 500), and reads three things per step: the latency of an answer (every guest
 * answers the first question at once, over a connection it already holds), the fan-out lag (from the host's `next` request to the first
 * game frame each guest's gateway socket receives) and the state read every guest's screen makes on
 * that frame, all at once as the app does. It names the FIRST step that hit a limit
 * and why (`stats.mjs`). See README.md. It never runs by itself: a person points it at a server.
 *
 *   CANAQUIZ_LOAD_TOKEN=<host access token> bun tools/canaquiz-load/load.mjs \
 *     --base https://<server> --quiz <quizId> [--steps 50,100,250,500] [--join-per-minute 100]
 *   bun tools/canaquiz-load/load.mjs --help
 *
 * The token comes from the environment only (never argv, which shows in process lists), and nothing
 * here prints it.
 */
import { failedCall, firstLimit, limitsHit, summarize } from './stats.mjs';

const GAME_FRAME = 'canaquiz.game';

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

const log = (msg) => console.error(`[canaquiz-load] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `fetch` with a JSON body and a bearer; returns `{ ok, status, body, ms }` and never throws on a status. */
async function call(base, path, { method = 'GET', body, bearer } = {}) {
  const started = performance.now();
  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    // A transport failure is a MEASUREMENT (the server or the edge dropped the call), never a
    // reason to lose the whole step: it is counted as a failed call with status 0.
    log(`${method} ${path}: transport failure: ${String(err)}`);
    return failedCall(performance.now() - started);
  }
  let parsed = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  return { ok: res.ok, status: res.status, body: parsed, ms: performance.now() - started };
}

/** Runs `task(item)` over `items` with at most `limit` in flight. */
async function pool(items, limit, task) {
  const results = Array.from({ length: items.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await task(items[i], i);
      }
    })
  );
  return results;
}

/**
 * Sockets opened at the same instant from this one machine. 25 lost 9 of the first 25 opens (2027-01-02,
 * close code 1006 here, no upgrade in the server's access log): the failure was on the way out.
 */
const SOCKET_OPENS = 5;

/**
 * Every guest reads its own state at once, untimed for the verdict: what a phone does when the question
 * opens, and what leaves it ONE open connection for its answer. Without it the timed answers are the
 * first parallel requests of the run, and each pays a TCP and TLS handshake from this one machine:
 * measured 2027-01-02, 50 cold requests took p50 2.4 s and p95 6.5 s (against dev AND against an
 * unrelated public host), 50 reused ones 90 ms, and dev served the answers in 8 ms. Returns the
 * reads' latencies, reported apart as `connect` so the cost stays visible.
 */
async function connectGuests(base, gameId, guests, players) {
  const ms = [];
  await Promise.all(
    guests.map(async (g) => {
      const r = await call(base, `/api/public/canaquiz/games/${gameId}/state`, { bearer: g.token });
      if (r.ok) ms.push(r.ms);
    })
  );
  if (ms.length < guests.length) {
    log(
      `step ${players}: ${guests.length - ms.length} of ${guests.length} connecting reads failed, their answers may pay a new connection`
    );
  }
  return summarize(ms);
}

/** Opens a guest's gateway socket and records the time of every game frame it receives. */
function openSocket(base, gameId, guest, index) {
  return new Promise((resolve) => {
    const url =
      `${base.replace(/^http/, 'ws')}/api/ws?device_id=${encodeURIComponent(`qload-${index}`)}` +
      `&caps=&platform=web&app_version=load&token=${encodeURIComponent(guest.token)}`;
    const frames = [];
    const ws = new WebSocket(url);
    const socket = { ws, frames, ok: false, guest, onFrame: null };
    const done = (ok) => {
      socket.ok = ok;
      resolve(socket);
    };
    const timer = setTimeout(() => done(false), 15_000);
    ws.onopen = () => {
      clearTimeout(timer);
      done(true);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      log(`guest ${index}: socket error`);
      done(false);
    };
    // Only an abnormal close is news: the run's own teardown closes every socket with 1000.
    ws.onclose = (event) => {
      if (event.code !== 1000) log(`guest ${index}: socket closed (code ${event.code})`);
    };
    ws.onmessage = (event) => {
      try {
        const frame = JSON.parse(String(event.data));
        if (frame.type === GAME_FRAME && frame.data?.gameId === gameId) {
          frames.push({ at: performance.now(), event: frame.data.event });
          socket.onFrame?.();
        }
      } catch {
        // A frame that is not JSON is not ours: ignored, the run counts only game frames.
      }
    };
  });
}

/** The answer a guest sends to the open question, or null when the kind is not one this run drives. */
function answerFor(question) {
  if (question?.kind === 'multiple_choice' || question?.kind === 'poll') return { choices: [0] };
  if (question?.kind === 'true_false') return { value: true };
  return null;
}

/** Runs one step against a fresh game. Returns the step's measurements. */
export async function runStep(opts, players) {
  const { base, token, quiz, joinPerMinute } = opts;
  log(`step ${players}: opening a game`);
  const created = await call(base, `/api/canaquiz/quizzes/${quiz}/games`, {
    method: 'POST',
    bearer: token,
    body: { mode: 'projector_phones', guestsAllowed: true, pseudonyms: true },
  });
  if (!created.ok) throw new Error(`could not open a game: ${created.status}`);
  const { gameId, code } = created.body;

  const joinFailures = [];
  const guests = [];
  const gap = joinPerMinute > 0 ? 60_000 / joinPerMinute : 0;
  const joinStarted = performance.now();
  await pool(
    Array.from({ length: players }, (_, i) => i),
    10,
    async (i) => {
      if (gap) await sleep(gap * (i % 10));
      const r = await call(base, '/api/public/canaquiz/games/join', {
        method: 'POST',
        body: { code, pseudonym: `load-${i}` },
      });
      if (r.ok) guests.push({ ...r.body, joinMs: r.ms });
      else joinFailures.push(r.body?.code ?? `HTTP_${r.status}`);
      if (gap) await sleep(gap);
    }
  );
  log(
    `step ${players}: ${guests.length} joined in ${Math.round(performance.now() - joinStarted)} ms`
  );

  const sockets = await pool(guests, SOCKET_OPENS, (g, i) => openSocket(base, gameId, g, i));
  const open = sockets.filter((s) => s.ok);

  const started = await call(base, `/api/canaquiz/games/${gameId}/start`, {
    method: 'POST',
    bearer: token,
  });
  if (!started.ok) throw new Error(`could not start: ${started.status}`);
  const openedAt = Date.parse(started.body.openedAt);
  const serverNow = Date.parse(started.body.serverNow);
  if (openedAt > serverNow) await sleep(openedAt - serverNow + 200);

  const answerBody = answerFor(started.body.question);
  const answerMs = [];
  let answerFailures = 0;
  let connect = summarize([]);
  if (answerBody) {
    connect = await connectGuests(base, gameId, guests, players);
    await Promise.all(
      guests.map(async (g) => {
        const r = await call(base, `/api/public/canaquiz/games/${gameId}/answer`, {
          method: 'POST',
          bearer: g.token,
          body: { questionIndex: 0, answer: answerBody },
        });
        if (r.ok) answerMs.push(r.ms);
        else answerFailures++;
      })
    );
  } else {
    log(`step ${players}: first question is a ${started.body.question?.kind}, answers skipped`);
  }

  // The census BEFORE `next`: a guest that never opened or already closed is not a lost frame.
  const live = open.filter((s) => s.ws.readyState === WebSocket.OPEN);
  log(
    `step ${players}: ${guests.length} joined, ${open.length} sockets opened, ${live.length} still open`
  );
  // What a real screen does on a frame: read its own state. Only the first frame of each guest counts.
  const stateMs = [];
  const stateReads = [];
  let stateFailures = 0;
  for (const s of open) {
    s.frames.length = 0;
    s.onFrame = () => {
      s.onFrame = null;
      stateReads.push(
        call(base, `/api/public/canaquiz/games/${gameId}/state`, { bearer: s.guest.token }).then(
          (r) => {
            if (r.ok) stateMs.push(r.ms);
            else stateFailures++;
          }
        )
      );
    };
  }
  const sent = performance.now();
  const next = await call(base, `/api/canaquiz/games/${gameId}/next`, {
    method: 'POST',
    bearer: token,
    body: { from: 'question' },
  });
  // The host's own round trip: what part of the fan-out lag is this machine reaching the server.
  const nextMs = next.ms;
  if (!next.ok) log(`step ${players}: next refused (${next.status})`);
  await sleep(Math.min(10_000, 2000 + players * 10));
  // No more reads from here: the `end` below sends a frame too, and it is not part of this measure.
  for (const s of open) s.onFrame = null;
  await Promise.all(stateReads);
  const fanoutMs = open.flatMap((s) => (s.frames[0] ? [s.frames[0].at - sent] : []));

  await call(base, `/api/canaquiz/games/${gameId}/end`, { method: 'POST', bearer: token });
  for (const s of open) s.ws.close();

  return {
    players,
    joined: guests.length,
    joinFailures,
    join: summarize(guests.map((g) => g.joinMs)),
    connect,
    answers: summarize(answerMs),
    nextMs,
    answerFailures,
    fanout: summarize(fanoutMs),
    state: summarize(stateMs),
    stateFailures,
    sockets: fanoutMs.length,
    socketsOpened: open.length,
    socketsLive: live.length,
  };
}

const HELP = `Usage: CANAQUIZ_LOAD_TOKEN=<host token> bun tools/canaquiz-load/load.mjs --base <origin> --quiz <quizId>
  --steps 50,100,250,500   player counts, one fresh game each (default)
  --join-per-minute 100    pace of joins (0 = unpaced, to meet the server's own bound)
  --p95-ms 2000            the latency over which a step counts as a limit
The quiz must start with a multiple choice or true/false question long enough to answer (20 s or more).`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.base || !args.quiz) {
    console.log(HELP);
    process.exit(args.help ? 0 : 2);
  }
  const token = process.env.CANAQUIZ_LOAD_TOKEN;
  if (!token) {
    console.error('CANAQUIZ_LOAD_TOKEN is not set');
    process.exit(2);
  }
  const base = args.base.replace(/\/$/, '');
  const steps = (args.steps ?? '50,100,250,500').split(',').map(Number);
  const opts = {
    base,
    token,
    quiz: args.quiz,
    joinPerMinute: args['join-per-minute'] === undefined ? 100 : Number(args['join-per-minute']),
  };
  const thresholds = { p95Ms: Number(args['p95-ms'] ?? 2000), failureShare: 0.01 };
  const results = [];
  for (const players of steps) {
    const step = await runStep(opts, players);
    results.push(step);
    const reasons = limitsHit(step, thresholds);
    console.log(
      JSON.stringify({ ...step, joinFailures: [...new Set(step.joinFailures)], limit: reasons })
    );
    if (reasons.length) break;
  }
  const first = firstLimit(results, thresholds);
  console.log(
    first
      ? `FIRST LIMIT at ${first.players} players: ${first.reasons.join('; ')}`
      : `no limit hit up to ${results.at(-1)?.players} players`
  );
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(`[canaquiz-load] failed: ${String(err)}`);
    process.exit(1);
  });
}
