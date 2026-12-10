import { untrack } from 'svelte';
import { onOpeningAskChanged } from './selectionAcrossReload';
import { landPendingChatOpening, type PendingChatOpeningDeps } from './pendingChatOpening';

/** What the chat page hands {@link followPendingChatOpening}: its live facts, read reactively. */
export interface PendingChatOpeningSource extends Omit<
  PendingChatOpeningDeps,
  'userId' | 'hasConversation'
> {
  /** The session is live: nothing is applied before. */
  isLoggedIn: () => boolean;
  userId: () => string;
  /** The conversation map: its SIZE is what re-runs the landing when a row is seeded. */
  conversations: { readonly size: number; has(key: string): boolean };
}

/**
 * Applies what another page asked the chat page to open, re-run on the two facts it waits for -
 * the map's size (a conversation lands as soon as its row exists) and the map's settling (a person
 * waits for it) - never on a clock (`pendingChatOpening.ts`). Called once from a component's
 * initialisation: it registers an `$effect`.
 *
 * Kept out of `MainChatPage` so the wiring itself is tested: an effect gated on
 * `sourcesSettled` again would wait out the full history replay and land over the reader's pick.
 */
export function followPendingChatOpening(source: PendingChatOpeningSource): void {
  // The ask itself is a third fact: a press on this very page writes it while the page is mounted
  // and the map unchanged (`selectionAcrossReload.onOpeningAskChanged`).
  let askVersion = $state(0);
  $effect(() => onOpeningAskChanged(() => (askVersion += 1)));
  $effect(() => {
    if (!source.isLoggedIn()) return;
    void askVersion;
    void source.conversations.size;
    void source.sourcesSettled();
    untrack(() => {
      void landPendingChatOpening({
        storage: source.storage,
        userId: source.userId(),
        sourcesSettled: source.sourcesSettled,
        hasConversation: (key) => source.conversations.has(key),
        selectedKey: source.selectedKey,
        selectConversation: source.selectConversation,
        startDirectConversation: source.startDirectConversation,
        onRefused: source.onRefused,
        log: source.log,
      });
    });
  });
}
