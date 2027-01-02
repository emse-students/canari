/**
 * The pure half of the CanaQuiz load run: percentiles, the verdict of a step and the first limit
 * hit. Kept apart from `load.mjs` (which talks to a server) so `stats.test.mjs` pins the arithmetic
 * that names a limit, with no network.
 */

/** The `p`-th percentile (0..100, nearest rank) of a list of numbers; null for an empty list. */
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1];
}

/** p50, p95 and max of a list of latencies in ms (null when there is none). */
export function summarize(values) {
  return {
    n: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values.length ? Math.max(...values) : null,
  };
}

/**
 * Why guests heard no frame, told apart when the step carries the socket census (`socketsOpened`:
 * sockets that opened, `socketsLive`: still open when the host sent `next`). Three different causes
 * hide behind "heard nothing": the socket never opened (a CLIENT or connection-limit failure, not a
 * lost frame), it closed before `next` (the server or the network dropped it), or it stayed open and
 * the frame never came (a REAL lost frame: read the gateway log for "Backpressure: dropping").
 */
export function silentReasons(step) {
  if (step.socketsOpened === undefined) {
    return [`${step.joined - step.sockets} of ${step.joined} guests heard no frame`];
  }
  const out = [];
  const neverOpened = step.joined - step.socketsOpened;
  const closedEarly = step.socketsOpened - step.socketsLive;
  const silent = step.socketsLive - step.sockets;
  if (neverOpened > 0) out.push(`${neverOpened} of ${step.joined} guest sockets never opened`);
  if (closedEarly > 0) out.push(`${closedEarly} guest sockets closed before the host's next`);
  if (silent > 0) out.push(`${silent} open guest sockets heard no frame`);
  return out;
}

/** The defaults of what counts as a limit: a slow tail, a failing share, or a refusal by a bound. */
export const DEFAULT_THRESHOLDS = { p95Ms: 2000, failureShare: 0.01 };

/**
 * Judges one step. `step` carries `players` (asked), `joined`, `joinFailures` (list of codes),
 * `answers` (latency summary of accepted answers), `answerFailures`, `fanout` (latency summary of
 * the first frame after the host's next), `sockets` (how many guests got a frame), and `state` /
 * `stateFailures` (the state read each of them made on that frame).
 * Returns the reasons the step hit a limit (empty: the step held).
 */
export function limitsHit(step, thresholds = DEFAULT_THRESHOLDS) {
  const hit = [];
  if (step.joined < step.players) {
    const codes = [...new Set(step.joinFailures)].join(',') || 'unknown';
    hit.push(`only ${step.joined} of ${step.players} joined (${codes})`);
  }
  const attempts = step.answers.n + step.answerFailures;
  if (attempts > 0 && step.answerFailures / attempts > thresholds.failureShare) {
    hit.push(`${step.answerFailures} of ${attempts} answers failed`);
  }
  if (step.answers.p95 !== null && step.answers.p95 > thresholds.p95Ms) {
    hit.push(`answer p95 ${step.answers.p95} ms over ${thresholds.p95Ms} ms`);
  }
  if (step.joined > 0 && step.sockets < step.joined) {
    hit.push(...silentReasons(step));
  }
  if (step.fanout.p95 !== null && step.fanout.p95 > thresholds.p95Ms) {
    hit.push(`fan-out p95 ${step.fanout.p95} ms over ${thresholds.p95Ms} ms`);
  }
  if (step.stateFailures > 0) {
    hit.push(`${step.stateFailures} state reads failed`);
  }
  if (step.state && step.state.p95 !== null && step.state.p95 > thresholds.p95Ms) {
    hit.push(`state p95 ${step.state.p95} ms over ${thresholds.p95Ms} ms`);
  }
  return hit;
}

/** The first step that hit a limit and why, or null when every step held. */
export function firstLimit(steps, thresholds = DEFAULT_THRESHOLDS) {
  for (const step of steps) {
    const reasons = limitsHit(step, thresholds);
    if (reasons.length) return { players: step.players, reasons };
  }
  return null;
}

/** The result `call` returns when the request never got an HTTP answer: counted as a failure (status 0). */
export function failedCall(ms) {
  return { ok: false, status: 0, body: { code: 'TRANSPORT_FAILURE' }, ms };
}
