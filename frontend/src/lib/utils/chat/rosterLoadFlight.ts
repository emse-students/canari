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
 * A `fresh` caller (it just WROTE the roster: an Add, an admission, a Remove) neither joins nor is
 * joined: a run already on the wire began before that write and may answer the roster as it was.
 * The entry is dropped when its run settles, so nothing is held past the answer.
 */
export class RosterLoadFlight {
  private readonly runs = new Map<string, Promise<void>>();

  /** Runs `load` for `groupId`, or joins the run already in flight for it. */
  run(groupId: string, load: () => Promise<void>, opts?: { fresh?: boolean }): Promise<void> {
    if (opts?.fresh) {
      Log.d('GroupMembers', `roster of ${groupId.slice(0, 8)} read fresh, never joined`);
      return load();
    }
    const running = this.runs.get(groupId);
    if (running) {
      Log.d('GroupMembers', `roster of ${groupId.slice(0, 8)} already being read, joined`);
      return running;
    }
    const started = load().finally(() => {
      if (this.runs.get(groupId) === started) this.runs.delete(groupId);
    });
    this.runs.set(groupId, started);
    return started;
  }
}
