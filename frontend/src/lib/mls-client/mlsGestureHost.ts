import { refusesCommitsHere } from '$lib/mls-client/stateAuthority';
import { getTabLeadership } from '$lib/mls-client/tabLeader';
import {
  delegateCommitToLeader,
  type DelegatedCommitKind,
  type DelegatedCommitOp,
  type DelegatedOutcome,
} from '$lib/utils/chat/tabCommitDelegation';

/**
 * WHO RUNS A COMMIT-BEARING GESTURE OF THIS TAB - the one seam every gesture asks, so the host behind
 * it can change without the gestures changing (docs/wiki/frontend/mls-shared-worker.md, slice 3,
 * PR 1 of 5).
 *
 * Today the host is IN-PAGE: the tab that holds the MLS state (the leader, on a state it loaded as
 * leader) runs the gesture itself, and every other tab hands it to that tab over the durable
 * delegation records (`tabCommitDelegation.ts`). That is exactly what each gesture used to decide
 * on its own, reading `refusesCommitsHere()` and calling `delegateCommitToLeader` - two facts copied
 * into twenty call sites. Through this seam a later change installs the BROWSER-WIDE WORKER as the
 * host - `runsHere()` false in every tab, `handOver` a call over the worker's port - and no gesture
 * changes. `mlsGestureHost.test.ts` keeps any new call site from reading the two facts directly.
 */
export interface MlsGestureHost {
  /** Which host this is: today always the in-page one. */
  readonly kind: 'in-page';
  /**
   * Whether THIS document runs a commit-bearing gesture on its own MLS state. False hands it over
   * ({@link handOver}) when the gesture has a hand-over branch; one without (the removal in
   * `groupActions.ts`, the history-range ask, the PIN change) refuses typed instead, and never runs
   * it here anyway.
   */
  runsHere(): boolean;
  /**
   * Whether a commit-bearing GESTURE of this document is routed to the state's owner
   * ({@link handOver}) rather than run here. Not the negation of {@link runsHere}: a leader promoted
   * in place (its reload owed) does not hand over - it runs the gesture, and the service refuses it
   * with a typed error the gesture already reports. In-page: this tab is a follower. With the
   * browser-wide worker as host: every tab.
   */
  handsOver(): boolean;
  /**
   * Hands one gesture to the state's owner and answers by VALUE, as the owner's own path would -
   * the same outcome types, refusals typed. Never rejects.
   */
  handOver<K extends DelegatedCommitKind>(
    op: Extract<DelegatedCommitOp, { kind: K }>
  ): Promise<DelegatedOutcome<K>>;
}

/** The in-page host: the leader tab runs, a follower hands over - the leader-tab model as it stands. */
const IN_PAGE_HOST: MlsGestureHost = {
  kind: 'in-page',
  runsHere: () => !refusesCommitsHere(),
  handsOver: () => getTabLeadership() === 'follower',
  // The delegation says what it does with the request (`[TAB-COMMIT]`): nothing to add here.
  handOver: (op) => delegateCommitToLeader(op),
};

/** This document's gesture host. One per document, for its whole life. */
export function mlsGestureHost(): MlsGestureHost {
  return IN_PAGE_HOST;
}
