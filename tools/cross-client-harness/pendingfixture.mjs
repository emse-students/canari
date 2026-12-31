/**
 * THE "OWED A WELCOME" FIXTURE - a device the rig HOLDS in `pending`, so the rows whose subject is a
 * catch-up have a window to watch.
 *
 * WHY IT EXISTS (measured 2026-09-06 and 2026-09-07, `protocols/campaign-measured-defects.md`).
 * HEAL-NEW-11, -12, -15 and MULTI-9 were written for a product where a fresh device sat `pending` or
 * amber until some member served it. It no longer does: a device holding a roster seat lets itself in
 * through the external-join seam in seconds, and another device of the owner commits the add within
 * milliseconds (a new device reached `active` in 105 ms). So each row's premise vanished on a healthy
 * estate, and the rows record `INVALID` or `VACUOUS` - correctly, never as a FAIL of the product.
 *
 * THE FIXTURE MAKES THE PREMISE ON PURPOSE, WITH ONE EXISTING ATOM: it HOLDS the MLS commit POST of
 * the clients named (`fault.mjs` `hold`, request stage, so the server has not seen the commit). The
 * Add that would activate the device, and the device's own external commit, stay in the clients'
 * hands: the server's row stays `pending` for exactly as long as the hold lasts. `release()` lets the
 * commits go, in arrival order. Nothing is slowed by a clock and nothing is faked at the server.
 *
 * WHAT IT ASSERTS, so a window is a measurement and not a hope: {@link windowVerdict} judges the
 * subject's status WHILE the commits are held (MULTI-9 reads the server's own membership row; the
 * HEAL rows have no such row to read and take the sidebar's "amber alone" reading as `pending`). Only `pending` (or no row yet) with
 * at least one commit really held counts as a window; `active` means the premise was not made and the
 * row must record INVALID with that reason, never PASS.
 *
 * IT IS OPT-IN (`--hold-pending` on `roster.mjs`, `--owed` on `healnew.mjs`) because it changes what
 * the rows MEASURE (rule 33): the green rows recorded without it stay valid for what they read, and
 * a row recorded with it carries `fixture: 'held-commits'` so the two are never compared as one.
 *
 * ONLY EVER USED AGAINST THE LOCAL OR DEV ESTATE the rig's `SITE` names; the rig has no production
 * target.
 */

/** The commit POST and only it (`GET /api/mls/commits/:groupId` shares the prefix, so the method is named). */
export const COMMIT_POST = Object.freeze({ match: '/api/mls/commit', method: 'POST' });

/** The rule: hold EVERY commit POST (not `once`) until released - one Add can be followed by a refresh. */
export const HOLD_RULE = Object.freeze({ ...COMMIT_POST, fault: 'hold' });

/**
 * Holds the commit POSTs of every client in `clients` until `release()`.
 *
 * @param {Record<string, object>} clients label -> CDP connection of a client that could commit the Add
 * @param {{arm?: Function, log?: (l: string) => void}} [o] `arm` is `fault.mjs` `armFault` (injected by the self-test)
 */
export async function holdOwed(clients, { arm, log = (l) => console.log(l) } = {}) {
  const armFault = arm ?? (await import('./fault.mjs')).armFault;
  const labels = Object.keys(clients);
  log(`[pendingfixture] holding the commit POSTs of ${labels.join(', ') || '(nobody)'}`);
  if (!labels.length) throw new Error('holdOwed: no client named, so nothing would be held and no window could exist');
  const faults = {};
  for (const l of labels) faults[l] = await armFault(clients[l], [HOLD_RULE], { log });
  let released = false;
  return {
    labels,
    /** Waits until at least `n` commits are really held on ANY client; resolves to the label that has one. */
    async awaitHeld(n = 1, timeoutMs = 30_000) {
      const t0 = Date.now();
      for (;;) {
        const counts = this.heldCounts();
        const label = labels.find((l) => counts[l] >= n);
        if (label) return label;
        if (Date.now() - t0 >= timeoutMs) return null;
        await new Promise((r) => setTimeout(r, 250));
      }
    },
    /** How many commit POSTs each client has stopped so far (a fact CDP reported, not a clock). */
    heldCounts() {
      return Object.fromEntries(labels.map((l) => [l, faults[l].fired(0)]));
    },
    /** Lets every held commit go, in arrival order. Idempotent. */
    async release() {
      if (released) return;
      released = true;
      log('[pendingfixture] releasing the held commits');
      for (const l of labels) await faults[l].disarm();
    },
    disarm() {
      return this.release();
    },
  };
}

/**
 * Runs `body` and ALWAYS lets the hold go afterwards, whether the body returns or throws. A hold left
 * armed keeps the owner's (or the fresh device's) commits stopped for as long as the connection lives,
 * so every arm-to-release span goes through here. A release that itself fails is logged and never
 * masks the body's own error. `held` may be null (fixture not asked for): then it only runs the body.
 *
 * @template T
 * @param {{release: () => Promise<void>}|null} held
 * @param {() => Promise<T>} body
 * @param {(l: string) => void} [log]
 * @returns {Promise<T>}
 */
export async function withHold(held, body, log = (l) => console.log(l)) {
  try {
    return await body();
  } finally {
    try {
      await held?.release();
    } catch (e) {
      log(`[pendingfixture] release failed: ${String(e?.message ?? e)}`);
    }
  }
}

/**
 * Whether the hold made a real window. Pure.
 *
 * @param {{status: string|null, heldTotal: number}} p the server's status of the subject read WHILE
 *   the commits were held, and how many commits the clients held in all
 * @returns {{opened: boolean, reason: string}}
 */
export function windowVerdict({ status, heldTotal }) {
  if (status === 'active') {
    return { opened: false, reason: 'the subject was already active at the server: the add was not held, so there is no window' };
  }
  if (!heldTotal) {
    return { opened: false, reason: 'no commit was held, so nothing owed the subject a Welcome that the rig controls' };
  }
  return { opened: true, reason: `the subject was ${status ?? 'not yet a row'} with ${heldTotal} commit(s) held` };
}
