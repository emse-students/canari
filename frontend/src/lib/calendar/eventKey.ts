/**
 * THE KEY OF A ROW IN A LIST OF AGENDA EVENTS.
 *
 * A recurring event is one event with one id, but a read that asks for `occurrences` returns one row
 * per SESSION, all carrying that id. A keyed `{#each}` over them by `id` alone throws
 * `each_key_duplicate` and takes the page down (the failure `agendaMonth.svelte.ts` documents), so
 * every list of agenda rows keys by this. A single event keeps its bare id, so nothing that was keyed
 * before changes its key.
 */
export function eventKey(ev: { id: string; occurrenceKey?: string | null }): string {
  return ev.occurrenceKey ? `${ev.id}~${ev.occurrenceKey}` : ev.id;
}

/**
 * One row per event: the FIRST session of each series, in order. For a list that is about the event
 * and not its dates (the validation queue, the management lists), where forty rows for one series
 * would hide the other events.
 */
export function onePerEvent<T extends { id: string }>(events: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const ev of events) {
    if (seen.has(ev.id)) continue;
    seen.add(ev.id);
    out.push(ev);
  }
  return out;
}

/**
 * One row per event, the one a reader means by "this event": the NEXT session starting at or after
 * `nowMs`, or the latest past one when none is upcoming (what the server's `next` mode served). For
 * a list read per session over a wide window, where {@link onePerEvent} would keep the oldest.
 */
export function nextSessionPerEvent<T extends { id: string; startsAt: string }>(
  events: readonly T[],
  nowMs: number
): T[] {
  const best = new Map<string, { ev: T; at: number }>();
  for (const ev of events) {
    const at = new Date(ev.startsAt).getTime();
    const cur = best.get(ev.id);
    if (!cur) {
      best.set(ev.id, { ev, at });
      continue;
    }
    const curUpcoming = cur.at >= nowMs;
    const upcoming = at >= nowMs;
    // Upcoming beats past; among upcoming the soonest, among past the latest.
    const better = upcoming !== curUpcoming ? upcoming : upcoming ? at < cur.at : at > cur.at;
    if (better) best.set(ev.id, { ev, at });
  }
  return [...best.values()].map((b) => b.ev);
}
