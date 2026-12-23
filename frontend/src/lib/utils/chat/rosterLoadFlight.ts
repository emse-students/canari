import { Log } from '$lib/utils/Log';

/**
 * ONE roster load per group at a time: concurrent callers of the same group share the run, and so
 * share its single outcome, its single log line and its single state write.
 *
 * Eight surfaces ask for a group's roster as a conversation opens (selection, membership guards,
 * panels). The HTTP request was already shared underneath, so one transport failure rejected every
 * waiter at once and each of them logged the same "roster not read" line in the same millisecond
 * (6-12 identical lines, iOS 1.12.1). Sharing the LOAD removes the duplicated work, so there is
 * nothing to de-duplicate in the log.
 *
 * A `fresh` caller (it just WROTE the roster: an Add, an admission, a Remove) never joins a run in
 * flight: that run began before the write and may answer the roster as it was. The fresh run also
 * SUPERSEDES it: each run carries a generation, and a run that is no longer the newest of its group
 * is told so (`isCurrent`) and must drop its result instead of applying it over the fresher one.
 * Later non-fresh callers join the newest run. The entry is dropped when its run settles, so nothing
 * is held past the answer. No clock decides any of it.
 */
export class RosterLoadFlight {
  private readonly runs = new Map<string, { generation: number; promise: Promise<void> }>();
  private generation = 0;

  /**
   * Runs `load` for `groupId`, or joins the run already in flight for it. `load` receives
   * `isCurrent`: false once a newer run of this group started, in which case it applies nothing.
   */
  run(
    groupId: string,
    load: (isCurrent: () => boolean) => Promise<void>,
    opts?: { fresh?: boolean }
  ): Promise<void> {
    const running = this.runs.get(groupId);
    if (running && !opts?.fresh) {
      Log.d('GroupMembers', `roster of ${groupId.slice(0, 8)} already being read, joined`);
      return running.promise;
    }
    if (running) {
      Log.d(
        'GroupMembers',
        `roster of ${groupId.slice(0, 8)} read fresh, superseding a run in flight`
      );
    }
    const generation = ++this.generation;
    // Registered BEFORE `load` runs: its synchronous part may already ask `isCurrent`.
    const entry = { generation, promise: Promise.resolve() };
    this.runs.set(groupId, entry);
    entry.promise = load(() => this.runs.get(groupId)?.generation === generation).finally(() => {
      if (this.runs.get(groupId)?.generation === generation) this.runs.delete(groupId);
    });
    const promise = entry.promise;
    return promise;
  }
}
