/**
 * notifNav - the deep-link target currently being landed.
 *
 * Every deep link publishes its target here: a tapped notification (`hooks.client.ts`,
 * `useNotifications`), a share's picked conversation (`landShareOn`), the DM invite card's Join
 * button and an accepted invite link (both via `openInvitedChannel`). `ChatBackgroundService` owns
 * the landing: it ROUTES to the target's view and selects it. Publishing is enough - a caller that
 * also navigates to the route already shown drains, in that navigation's `beforeNavigate`, the
 * overlay the landing has just opened (2026-10-27). `openInvitedChannel` still navigates, because
 * it always changes route (`/chat` to `/communities`) and the overlay it drains is the one left.
 *
 * The target stays pending until it is actually DISPLAYED, not until it has been selected once.
 * Selecting once is not enough: the conversations map is rebuilt from scratch by the IndexedDB
 * restore and pruned by every community refetch, so a target selected while it is still filling
 * gets dropped moments later - which is what made every deep link land in the right tab but on
 * nothing. Holding it lets the landing re-assert itself, and lets the selection watchdog in
 * `useConversations` tell a target that is still arriving from one that is genuinely gone.
 *
 * It is released when the user picks another conversation, leaves the target's route, or the
 * landing is abandoned (channel revoked, unknown conversation once the map has settled).
 */
import type { LandingCause } from '$lib/utils/chat/selectionCause';
import { appendLog } from '$lib/utils/sessionLog';
import { dropCarriedConversation } from '$lib/utils/chat/selectionAcrossReload';
import { advanceSelectionTurn } from '$lib/utils/chat/selectionTurn';

let pendingConvoId = $state<string | null>(null);
/** What published the current landing: the cause its selection is logged with. */
let landingFrom = $state<LandingCause>('tap');
/**
 * Identity of the CURRENT landing: bumped by every `navigate`, never reset. Two taps on the same
 * conversation publish the same id, so the id cannot tell the landing the app already routed for
 * from a new one - this counter can, and it is what the landing's route-once guard compares.
 */
let landingSeq = $state(0);
/** The landing whose target route has been reached (`landingStep` answered `select`), 0 for none. */
let arrivedSeq = $state(0);
/** The landing whose route request has SETTLED (the `goto` promise ended, arrived or not), 0 for none. */
let routingSettledSeq = $state(0);
/** The landing whose OWN route request (`goto`) has been issued, 0 for none: see `routing`. */
let routingStartedSeq = $state(0);

export const notifNav = {
  get pending(): string | null {
    return pendingConvoId;
  },
  /** Identity of the current landing; a repeat tap on the same target is a NEW landing. */
  get landing(): number {
    return landingSeq;
  },
  /**
   * Publishes the target to land on. That is all a caller does: the landing effect routes, and a
   * caller's own navigation to the route already shown would drain the overlay the landing opens.
   *
   * A LANDING IS THE READER'S PICK BEFORE IT SELECTS: it ends what was carried to the chat page
   * (`selectionAcrossReload.ts`) and any flow's pending selection (`selectionTurn.ts`) now, or
   * either could select first and the selection would end this landing.
   */
  navigate(id: string, from: LandingCause) {
    landingSeq += 1;
    // THE TAP'S ID is the landing number: every line of this landing's way to the screen carries
    // `[TAP #n]`, so one grep gives the timeline (tap, router ready, selected, rows drawn).
    appendLog(`[TAP #${landingSeq}] ${from} on ${id.slice(0, 8)}`);
    pendingConvoId = id;
    landingFrom = from;
    advanceSelectionTurn('landing');
    dropCarriedConversation({ label: `${id.slice(0, 8)}...`, from, how: 'landing' });
  },
  /** What published the current landing - a notification click, a deep link, a share, a tap. */
  get from(): LandingCause {
    return landingFrom;
  },
  /**
   * True while a landing is pending AND has not yet reached the route that displays its target.
   *
   * NOT the same as `pending !== null`: the target stays pending after arrival, for as long as it
   * is on screen and beyond (on a wide screen nothing releases it when the reader leaves `/chat`).
   * A page that only defers work for a landing on its way somewhere else asks THIS, or it waits
   * for a release that may never come.
   */
  get enRoute(): boolean {
    return pendingConvoId !== null && arrivedSeq !== landingSeq;
  },
  /** Whether the CURRENT landing's route request has ended - the page it ended on is the answer. */
  get routingSettled(): boolean {
    return routingSettledSeq === landingSeq;
  },
  /**
   * True while the CURRENT landing's own route request is in flight: issued by the landing effect,
   * not yet settled. It is the fact a thread's overlay close asks to tell the navigation the
   * landing asked for (which must keep it) from the reader walking away by hand (which ends it) -
   * `enRoute` cannot say so, it stays true for the whole wait for the arrival.
   */
  get routing(): boolean {
    return (
      pendingConvoId !== null &&
      routingStartedSeq === landingSeq &&
      routingSettledSeq !== landingSeq
    );
  },
  /** Records that the landing `seq` issued its own route request; call it right BEFORE the `goto`. */
  markRoutingStarted(seq: number) {
    if (seq === landingSeq) routingStartedSeq = seq;
  },
  /** Records that the route request of landing `seq` ended; a request of an older landing is ignored. */
  markRoutingSettled(seq: number) {
    if (seq === landingSeq) routingSettledSeq = seq;
  },
  /** Records that the CURRENT landing has reached its target's route. */
  markArrived() {
    arrivedSeq = landingSeq;
  },
  /** Ends the landing: displayed and moved on, or abandoned. */
  clear() {
    pendingConvoId = null;
  },
};
