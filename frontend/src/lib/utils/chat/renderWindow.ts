/**
 * The chat renders a WINDOW over the grouped messages rather than the whole conversation: a
 * thousand bubbles in one synchronous pass delays layout and the entry scroll overshoots. The
 * window is a pair (start, count) into `messageGroups`, and `start` is state - it moves when the
 * user paginates upwards.
 *
 * That makes it a pointer into an array somebody else owns, which is the whole problem this module
 * exists to solve: `conversation.messages` is REPLACED, not appended to, by every path that reloads
 * a page from the local store after a network replay. When the replacement is shorter than what was
 * in memory, a `start` computed against the old length points past the new end, `slice` returns
 * nothing, and the conversation renders its header and composer with no messages at all - no error,
 * no skeleton, no empty state. Only remounting the component recomputes `start`, which is why
 * leaving the conversation and coming back "fixes" it and reads as a data fault when it is not one.
 *
 * So the read side never trusts the stored `start`: it is clamped against the CURRENT group count
 * on every render. The invariant is worth stating plainly, because it is what the tests pin:
 *
 *   a non-empty list always yields a non-empty window.
 */

/**
 * Clamps a stored window start against the current group count.
 *
 * @param windowStart Stored start index, possibly computed against an older, longer list.
 * @param groupCount Number of message groups currently in the list.
 * @param initialGroups Size of the entry window - the tail the reader expects to land on.
 * @returns A start index that is always a valid position in the current list.
 */
export function clampWindowStart(
  windowStart: number,
  groupCount: number,
  initialGroups: number
): number {
  if (!Number.isFinite(windowStart) || windowStart <= 0) return 0;
  if (groupCount <= 0) return 0;
  // The furthest a window may legitimately start: any further and the reader would see fewer than
  // one screenful of a list that has more to show.
  const lastEntryStart = Math.max(0, groupCount - Math.max(0, initialGroups));
  return Math.min(Math.floor(windowStart), lastEntryStart);
}

/**
 * Resolves the slice bounds of the render window.
 *
 * THE END IS THE END OF THE LIST, ALWAYS. It used to be `start + maxGroups`, a fixed-width window
 * that SLID: every step upwards walked the end up too, so past `maxGroups` groups the newest
 * messages left the DOM. Three things were wrong with that, and only the first was visible at
 * first. Nothing walked the end back, so scrolling down could not return to the present - reported
 * 2026-09-09 as "the recent messages disappear and I cannot scroll back to them". Adding a downward
 * step fixed that case and left the second: `scrollHeight` is the height of the RENDERED slice, so
 * a window that slides makes the scrollbar describe a conversation that changes size while the
 * reader scrolls - measured oscillating 1010 -> 1940 -> 1546 -> 1524 with no content change, and
 * the user named it before the measurement did. And the third is that every slide needs the scroll
 * position compensated, which is a correction that has to be right for insertions at one end and
 * removals at the other simultaneously - it was not, and could not be made so cheaply.
 *
 * Anchoring the end deletes all three at once. The window only ever GROWS, upwards, by exactly the
 * pages the reader walked through; nothing is ever removed, so nothing has to be put back, the
 * scrollbar only ever grows at the top where `loadOlderGroups` already compensates, and the newest
 * message is in the DOM at every instant. What bounds the work is the reader's own scrolling, one
 * page per gesture, which is the bound that matters for "a conversation of any size": the cost is
 * proportional to what somebody actually looked at, not to what the conversation holds.
 *
 * @param windowStart Stored start index (clamped internally - callers pass their raw state).
 * @param groupCount Number of message groups currently in the list.
 * @param initialGroups Size of the entry window.
 * @returns `{ start, end }`, usable directly as `slice(start, end)` arguments.
 */
export function resolveRenderWindow(
  windowStart: number,
  groupCount: number,
  initialGroups: number
): { start: number; end: number } {
  const start = clampWindowStart(windowStart, groupCount, initialGroups);
  return { start, end: Math.max(0, groupCount) };
}

/**
 * The window start after one page towards the OLDER end.
 *
 * @param currentStart The window's current start - the RESOLVED one, never the stored state: after
 *   the list has been replaced by a shorter page the two differ, and stepping back from the stale
 *   one walks a window that is already past the end.
 * @param step How many groups one page is worth.
 */
export function stepWindowOlder(currentStart: number, step: number): number {
  return Math.max(0, currentStart - Math.max(1, step));
}

/**
 * The window start of a conversation ENTRY: the tail of `entryGroups` groups only.
 *
 * Mounting a whole page of bubbles is one synchronous task whose length scales with the rows
 * (measured on a Mi 9T, 2026-10-14: 339 ms for 56 rows, 635 ms for 200), and nothing is painted
 * until it ends. The entry mounts what a viewport shows and `widenedEntryStart` grows the window to
 * the full entry size after that first frame.
 *
 * @param groupCount Number of message groups currently in the list.
 * @param entryGroups How many tail groups the first frame mounts.
 */
export function entryWindowStart(groupCount: number, entryGroups: number): number {
  return Math.max(0, groupCount - Math.max(1, entryGroups));
}

/**
 * The start to widen an entry window to once the first frame is out, or `null` when there is
 * nothing to widen.
 *
 * It only ever LOWERS the start: a reader who has already paginated further up (or jumped to a
 * message) owns a window that is wider than the entry one, and widening must never narrow it.
 *
 * @param currentStart The RESOLVED start of the window now (never the stored state).
 * @param groupCount Number of message groups currently in the list.
 * @param fullGroups The full entry size the window grows to.
 */
export function widenedEntryStart(
  currentStart: number,
  groupCount: number,
  fullGroups: number
): number | null {
  const target = entryWindowStart(groupCount, fullGroups);
  return target < currentStart ? target : null;
}

/**
 * How close to the top of the thread a scroll must come to ask for older groups
 * (`measureScroll`'s trigger). ONE constant, read by the trigger AND by the entry fill: a thread
 * pinned to the bottom sits at `scrollTop = overflow`, so an entry that fills the pane with less
 * overflow than this makes the reveal's own scroll event paginate - one more task of 140 groups, the
 * long task the entry window exists to avoid.
 */
export const OLDER_TRIGGER_PX = 80;

/** The overflow the entry fill aims for: past the trigger by a margin, so the reveal paginates nothing. */
export const ENTRY_OVERFLOW_PX = OLDER_TRIGGER_PX + 40;

/**
 * The start that fills a pane which the entry frame left SHORT, by measuring what the first frame
 * mounted rather than jumping to the full entry window.
 *
 * The entry frame mounts `entryGroups` rows; a thread of one-line rows (37 px on the Mi 9T) fills
 * ~750 px with ~20 of them, which is no more than the pane, so the old rule - "not scrollable, widen
 * to the full 60-group entry" - mounted 60 rows (260 ms of one task on the phone, 2026-11-02 profile)
 * to gain a little overflow. The deficit is arithmetic, from the ROWS' OWN height (never
 * `scrollHeight`, which a browser clamps to the pane's height and so cannot say how short a short
 * list is): the rows still missing are the deficit divided by the measured row height.
 *
 * @param currentStart The RESOLVED start of the window now.
 * @param mountedRows How many message rows the window holds.
 * @param rowsPx Height the mounted rows span (first row's top to last row's bottom).
 * @param chromePx What the scroller adds around them (its padding).
 * @param clientHeight Height of the pane.
 * @param overflowPx The overflow the pane must reach (`ENTRY_OVERFLOW_PX`).
 * @param minStep Floor of the step, so an unlucky measure still converges.
 * @param entryStart The start of the FULL entry window: a measure alone never mounts more than that
 *   (a window already past it grows by the measure, as a page would).
 * @returns The lower start, or `null` when the pane already reaches the overflow or nothing is left
 *   to mount.
 */
export function fillStart(
  currentStart: number,
  mountedRows: number,
  rowsPx: number,
  chromePx: number,
  clientHeight: number,
  overflowPx: number,
  minStep: number,
  entryStart: number
): number | null {
  if (currentStart <= 0) return null;
  const deficit = clientHeight + overflowPx - (rowsPx + chromePx);
  if (!(deficit > 0)) return null;
  const rowPx = rowsPx > 0 && mountedRows > 0 ? rowsPx / mountedRows : 1;
  const rows = Math.ceil(deficit / rowPx);
  const wanted = Math.max(0, currentStart - Math.max(1, minStep, rows));
  return currentStart > entryStart ? Math.min(currentStart, Math.max(wanted, entryStart)) : wanted;
}

/**
 * One step of the widen that follows the entry reveal: the start `step` groups above the current
 * one, never past the `target` the full entry window asks for.
 *
 * The widen used to mount all of it in one task (40 rows, ~175 ms on the Mi 9T), blocking input
 * right after the reveal; steps with a yield between them keep every task short whatever the
 * thread's size, since the TARGET is bounded and each step is.
 *
 * @param currentStart The RESOLVED start of the window now.
 * @param target The start the widen is heading for (`widenedEntryStart`'s answer).
 * @param step Groups per step.
 * @returns The next start, or `null` when the window is already at or past the target.
 */
export function widenStepStart(currentStart: number, target: number, step: number): number | null {
  if (currentStart <= target) return null;
  return Math.max(target, currentStart - Math.max(1, step));
}

/**
 * The height the rows from `firstKept` to the last mounted row would span, plus the scroller's
 * padding, measured the way the entry fill measures (`fillStart`): rows' own rects, never
 * `scrollHeight` (clamped to the pane's height, so it cannot say how short a list is).
 *
 * @param scroller The thread pane.
 * @param firstKept The first row that stays mounted, or `null` when it is not in the DOM.
 * @returns The kept content height in px, or `null` when it cannot be measured (no shrink then).
 */
export function measureKeptContentPx(
  scroller: HTMLElement,
  firstKept: HTMLElement | null
): number | null {
  if (!firstKept) return null;
  const rows = scroller.querySelectorAll<HTMLElement>('[id^="msg-"]');
  const last = rows.item(rows.length - 1);
  if (!last) return null;
  const style = getComputedStyle(scroller);
  const chrome = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  return last.getBoundingClientRect().bottom - firstKept.getBoundingClientRect().top + chrome;
}

/**
 * The start the window RETURNS to when the reader is back at the live end, or `null` when there is
 * nothing to give back.
 *
 * The window only grows while the reader walks upwards (`stepWindowOlder`), at ~0.13 MB of heap and
 * 4 listeners per mounted bubble (measured on dev, 2026-11-14), so a reader who went up through a
 * 5000-message thread and came back would keep every row they passed. The one moment rows can be
 * dropped for free is the return to the bottom: the rows removed lie ABOVE the viewport, and a pane
 * pinned to the end stays pinned (the growth observer follows the shorter `scrollHeight`), so no
 * `scrollTop` is compensated - the correction `resolveRenderWindow` says cannot be made cheap.
 *
 * THE INVARIANT, which keeps this from ever fighting the short-thread fill (`ChatArea`'s
 * `continueShortThreadFill` widens by a page whenever `scrollHeight <= clientHeight`): rows are
 * released ONLY when the rows that stay still span the pane plus `ENTRY_OVERFLOW_PX`. After a
 * release the fill's predicate is therefore false and the two can never both want to act; it also
 * means the viewport (the bottom `clientHeight` px) lies wholly inside the kept rows, so nothing
 * visible is ever removed, however many groups the pane holds (tall pane, large font, one-line
 * rows: then NOTHING is released, the entry window is simply not enough to give back).
 *
 * @param currentStart The RESOLVED start of the window now.
 * @param groupCount Number of message groups currently in the list.
 * @param entryGroups The entry window size to return to.
 * @param pinnedToBottom Whether the pane is measured pinned to its end (`isPinnedToBottom`).
 * @param clientHeight Height of the pane.
 * @param keptContentPx Measures the content height of the rows kept from a candidate start
 *   (`measureKeptContentPx`); called only when there is something to release.
 * @returns The higher start, or `null`.
 */
export function returnedWindowStart(
  currentStart: number,
  groupCount: number,
  entryGroups: number,
  pinnedToBottom: boolean,
  clientHeight: number,
  keptContentPx: (target: number) => number | null
): number | null {
  if (!pinnedToBottom) return null;
  const target = entryWindowStart(groupCount, entryGroups);
  if (!(target > currentStart)) return null;
  const kept = keptContentPx(target);
  if (kept === null || !(kept >= clientHeight + ENTRY_OVERFLOW_PX)) return null;
  return target;
}
