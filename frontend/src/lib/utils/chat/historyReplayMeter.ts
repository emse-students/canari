import { startVisibleStopwatch, type VisibleStopwatch } from '$lib/utils/visibleClock';

/**
 * The places the boot history replay spends its time, as far as the restore can tell them apart.
 *
 * - `groups`: the group listing that opens the pass;
 * - `batch`: the one batched read of every group's first page;
 * - `repair`: a DM whose peer had to be resolved from the roster;
 * - `stored`: the two reads of a conversation's stored page (before and after its replay);
 * - `replay`: the whole `replayConversationHistory` of a conversation, and inside it, measured by
 *   the walk itself:
 *   - `queue`: waiting for the delivery queue to go idle before the walk;
 *   - `session`: opening the decrypt session (where the shared MLS client's mutex is waited for);
 *   - `fetch`: every history page read on the network the walk waited for.
 *   What `replay` has left after those three is the decrypt, the writes and the folding.
 */
export type ReplayPhase = 'groups' | 'batch' | 'repair' | 'stored' | 'replay';
/** The three phases the walk reports from inside a replay. */
export type WalkPhase = 'queue' | 'session' | 'fetch';

const SLOWEST_SHOWN = 3;

/**
 * WHY IT EXISTS (owner web log `1.8.3`, 2026-11-28): the history replay of a load took 17 to 112 s and
 * the only fact logged was the total, which cannot tell a handful of slow conversations from a
 * thousand cheap ones, nor the network from the decrypt, nor a wait on the shared MLS client from
 * work. The census line now carries this meter's summary, so one log names the cause.
 *
 * Every duration is VISIBLE time (`visibleClock.ts`): a hidden tab's throttling is not a phase.
 */
export class HistoryReplayMeter {
  private readonly phaseMs = new Map<ReplayPhase | WalkPhase, number>();
  private readonly perConversationMs = new Map<string, number>();
  private walked = 0;
  private advanced = 0;
  private failed = 0;
  private readonly kinds = new Map<string, string>();

  constructor(private readonly stopwatch: () => VisibleStopwatch = startVisibleStopwatch) {}

  /** Runs `work`, adding its visible duration to `phase` (and to `conversationId`'s total). */
  async time<T>(phase: ReplayPhase, work: () => Promise<T>, conversationId?: string): Promise<T> {
    const watch = this.stopwatch();
    try {
      return await work();
    } finally {
      this.add(phase, watch.visibleMs(), conversationId);
    }
  }

  /** Adds `ms` to a phase the walk measured itself; the conversation's total is not touched. */
  addWalkPhase(phase: WalkPhase, ms: number): void {
    this.add(phase, ms);
  }

  /**
   * Counts one conversation the pass walked. `advanced` is whether the walk brought something to
   * commit; the others asked the server and learned nothing new, which is the number that says
   * whether "most conversations have nothing new" is true.
   */
  noteWalked(advanced: boolean): void {
    this.walked += 1;
    if (advanced) this.advanced += 1;
  }

  /**
   * Counts one conversation whose load threw (a stored read, the replay), so the totals never
   * claim a walk that did not finish.
   */
  noteFailed(): void {
    this.failed += 1;
  }

  /**
   * What a conversation is (`direct`, `group`), so the slowest list can say it WITHOUT its id: a
   * legacy direct row is keyed by the peer's user id, and a log line must not carry a partial account id.
   */
  noteKind(conversationId: string, kind: string): void {
    this.kinds.set(conversationId, kind);
  }

  private add(phase: ReplayPhase | WalkPhase, ms: number, conversationId?: string): void {
    const spent = Math.max(0, ms);
    this.phaseMs.set(phase, (this.phaseMs.get(phase) ?? 0) + spent);
    if (conversationId) {
      this.perConversationMs.set(
        conversationId,
        (this.perConversationMs.get(conversationId) ?? 0) + spent
      );
    }
  }

  /** The measure, as the tail of the census line. */
  summary(): string {
    const ms = (phase: ReplayPhase | WalkPhase): number => Math.round(this.phaseMs.get(phase) ?? 0);
    const replay = ms('replay');
    const inside = ms('queue') + ms('session') + ms('fetch');
    const slowest = [...this.perConversationMs.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, SLOWEST_SHOWN)
      .map(
        ([id, spent], rank) =>
          `#${rank + 1} ${this.kinds.get(id) ?? 'unknown'} ${Math.round(spent)} ms`
      )
      .join(', ');
    return (
      `[RESTORE] replay breakdown (on-screen ms): groups ${ms('groups')}, batch ${ms('batch')}, ` +
      `repair ${ms('repair')}, stored ${ms('stored')}, replay ${replay} ` +
      `(queue ${ms('queue')}, session ${ms('session')}, fetch ${ms('fetch')}, ` +
      `decrypt and writes ${Math.max(0, replay - inside)}); ` +
      `${this.walked} walked, ${this.advanced} with something new, ${this.walked - this.advanced} with nothing, ${this.failed} failed` +
      (slowest ? `; slowest: ${slowest}` : '')
    );
  }
}
