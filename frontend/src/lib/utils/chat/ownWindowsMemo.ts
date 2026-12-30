/**
 * The device's own withheld windows of a group, read once per drain (twice only after a failed read).
 *
 * A re-joined device meets one past-epoch frame per historical message, and the drain applies them
 * one by one, so a read shared only while it is in flight (the previous design) shared nothing:
 * every frame paid its own `GET /api/mls/groups/:id/exclusions` (measured 2026-12-30 on a 10161
 * frame catch-up: ~80% of the drain). The answer cannot change while the drain runs unless the
 * group's membership does, so it is kept until the drain's last window closes, and a commit or a
 * Welcome of the group (`noteGroupTreeChanged`) drops that group's entry. No clock decides either:
 * the lifetime is the drain's own and the other edge is the event that makes the answer stale.
 *
 * Outside a drain (no bulk-ingest window open) nothing is kept: a lone live frame reads afresh, and
 * only a read still in flight is shared. A read that failed (`null` or a rejection) is retried ONCE
 * on the next frame and kept from its second failure, so a server that cannot answer is asked
 * twice per drain, not once per frame; those frames reconcile exactly as they would have after
 * their own failed read.
 */

/** The shape a reader answers: the windows by member, or `null` when they could not be read. */
type Windows<T> = T | null;

const kept = new Map<string, Promise<unknown>>();
/** Failed reads per key in this drain: one retry on the next frame, then the failure is kept. */
const failures = new Map<string, number>();
let openWindows = 0;

const keyOf = (groupId: string, userId: string): string => `${groupId}|${userId}`;

/** A bulk-ingest window opened: from here a read is kept until the last window closes. */
export function openOwnWindowsDrain(): void {
  openWindows++;
  console.debug(`[WITHHELD] drain window opened (${openWindows} open) - own windows are kept`);
}

/** A bulk-ingest window closed; the last one out drops every kept read. */
export function closeOwnWindowsDrain(): void {
  if (openWindows > 0) openWindows--;
  if (openWindows > 0) return;
  if (kept.size > 0) {
    console.debug(`[WITHHELD] drain over - ${kept.size} kept own-windows read(s) dropped`);
  }
  kept.clear();
  failures.clear();
}

/** A membership event of `groupId`: what was read for it is stale, so the next frame reads afresh. */
export function forgetOwnWindows(groupId: string): void {
  const prefix = `${groupId}|`;
  let dropped = 0;
  for (const key of kept.keys()) {
    if (!key.startsWith(prefix)) continue;
    kept.delete(key);
    failures.delete(key);
    dropped++;
  }
  if (dropped > 0) {
    console.debug(
      `[WITHHELD] ${groupId.slice(0, 8)}... membership changed - ${dropped} kept own-windows read(s) dropped`
    );
  }
}

/** Back to a state where nothing is kept and no window is open. */
export function resetOwnWindowsMemo(): void {
  kept.clear();
  failures.clear();
  openWindows = 0;
}

/**
 * The windows of (`groupId`, `userId`): from the kept read when one stands, otherwise from `read`,
 * which is then kept for the drain (or only shared while in flight when no drain is open).
 *
 * @param read the one function that asks the server
 * @param log says whether a frame shared an earlier read
 */
export function readOwnWindowsMemo<T>(
  groupId: string,
  userId: string,
  read: () => Promise<Windows<T>>,
  log: (msg: string) => void
): Promise<Windows<T>> {
  const key = keyOf(groupId, userId);
  const held = kept.get(key) as Promise<Windows<T>> | undefined;
  if (held) return held;
  const fresh = read();
  kept.set(key, fresh);
  if (openWindows === 0) {
    // No drain to keep it for: dropped the moment it settles, so a later frame never reads a stale answer.
    void fresh.then(
      () => {
        if (kept.get(key) === fresh) kept.delete(key);
      },
      () => {
        if (kept.get(key) === fresh) kept.delete(key);
      }
    );
    log(
      `[MLS] ${groupId.slice(0, 8)}... own windows read (no drain open: shared only while in flight)`
    );
  } else {
    log(`[MLS] ${groupId.slice(0, 8)}... own windows read once for this drain`);
    // A FAILED READ IS NOT KEPT AT FIRST: every entitled frame of the group would turn into a LOST
    // frame and a reconcile for want of an answer the server may give a moment later. The next
    // frame asks once more; a second failure is kept for the drain, so a server that is down is
    // asked twice, not once per frame. The read says its own failure (`cannotRead`).
    const failed = (): void => {
      const n = (failures.get(key) ?? 0) + 1;
      failures.set(key, n);
      if (n < 2 && kept.get(key) === fresh) {
        kept.delete(key);
        log(
          `[MLS] ${groupId.slice(0, 8)}... own windows unreadable - the next frame asks once more`
        );
      } else {
        log(
          `[MLS] ${groupId.slice(0, 8)}... own windows unreadable twice - kept as unreadable for this drain`
        );
      }
    };
    void fresh.then((windows) => {
      if (windows === null) failed();
    }, failed);
  }
  return fresh;
}
