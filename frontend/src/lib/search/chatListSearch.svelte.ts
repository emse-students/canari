/**
 * THE CHAT LIST'S OWN FILTER FIELD (owner, 2026-12-08: "avoir un outil de recherche globale n'est pas
 * une raison de supprimer tous les outils de recherche d'avant"). It filters the conversation list on
 * the spot, as the words are typed, with the SAME provider as the universal search's Discussions
 * section (`discussionsProvider`, wired once in `wireDiscussionsSearch`): conversation names first,
 * then message contents read on this device. Nothing is matched a second way and nothing leaves the
 * device; the decrypted message index lives only while words are typed and is dropped on clear.
 */
import type { DiscussionsWiring } from './wiring';
import type { SearchHit } from './types';

/** The rows the filter lists at most: a list to scan, not a page to scroll for ever. */
const CHAT_SEARCH_LIMIT = 50;

/** The reactive state of the filter, driven by the sidebar's header field. */
export class ChatListSearch {
  /** The words in the field, as typed. */
  query = $state('');
  /** The rows for the settled words: names first, then messages. */
  hits = $state<SearchHit[]>([]);
  /** The device is still reading messages: more rows may arrive. */
  partial = $state(false);
  /** A search failed; the field says so rather than showing an empty list as an answer. */
  failed = $state(false);

  private wiring: Promise<DiscussionsWiring> | null = null;
  private generation = 0;

  /** `wire` may load the wiring lazily: the sidebar imports it only when words are first typed. */
  constructor(
    private readonly wire: (
      onStoreChanged: () => void
    ) => DiscussionsWiring | Promise<DiscussionsWiring>
  ) {}

  /** Whether the field holds words: the list is then the results, not the conversations. */
  get active(): boolean {
    return this.query.trim().length > 0;
  }

  /** Sets the words and asks again; empty words close the search and drop what it read. */
  setQuery(value: string): void {
    this.query = value;
    if (!this.active) {
      this.clear();
      return;
    }
    void this.run();
  }

  /** Empties the field: the conversations come back and the decrypted index is forgotten. */
  clear(): void {
    console.debug('[CHAT-SEARCH] cleared');
    this.query = '';
    this.generation++;
    this.hits = [];
    this.partial = false;
    this.failed = false;
    this.wiring
      ?.then((w) => w.close())
      .catch((e: unknown) =>
        console.error(`[CHAT-SEARCH] closing the search failed: ${String(e).slice(0, 200)}`)
      );
    this.wiring = null;
  }

  /** Same as {@link clear}; the sidebar calls it when it unmounts. */
  destroy(): void {
    this.clear();
  }

  private async run(): Promise<void> {
    const mine = ++this.generation;
    const wiring = (this.wiring ??= (async () =>
      this.wire(() => {
        // The index read further: ask again for the words still in the field.
        if (this.active) void this.run();
      }))());
    let ready: DiscussionsWiring;
    try {
      ready = await wiring;
    } catch (e) {
      // A wiring that failed is never kept: the next keystroke wires again.
      if (this.wiring === wiring) this.wiring = null;
      this.fail(mine, e);
      return;
    }
    try {
      const answer = await ready.provider.search({
        query: this.query,
        limit: CHAT_SEARCH_LIMIT,
      });
      if (mine !== this.generation) return;
      this.hits = answer.hits;
      this.partial = answer.partial ?? false;
      this.failed = false;
    } catch (e) {
      this.fail(mine, e);
    }
  }

  /** Shows a failure, unless a newer run already replaced this one. */
  private fail(mine: number, e: unknown): void {
    if (mine !== this.generation) return;
    console.error(`[CHAT-SEARCH] the search failed: ${String(e).slice(0, 200)}`);
    this.hits = [];
    this.failed = true;
  }
}
