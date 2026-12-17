/**
 * THE CHAT LIST'S OWN FILTER FIELD (owner, 2026-12-08: "avoir un outil de recherche globale n'est pas
 * une raison de supprimer tous les outils de recherche d'avant"). It filters the conversation list on
 * the spot, as the words are typed, with the SAME provider as the universal search's Discussions
 * section (`discussionsProvider`, wired once in `wireDiscussionsSearch`): conversation names first,
 * then message contents read on this device. Nothing is matched a second way and nothing leaves the
 * device; the decrypted message index lives only while words are typed and is dropped on clear.
 */
import type { DiscussionsWiring } from './wiring';
import { MIN_QUERY_LENGTH, type SearchHit } from './types';
import { createPacer } from './pacing';
import { isTransportFailure, transportFailureEvidence } from '$lib/utils/transportFailure';

/** The rows the filter lists at most: a list to scan, not a page to scroll for ever. */
const CHAT_SEARCH_LIMIT = 50;
/** The people offered under the conversations: a few to pick from, not a directory page. */
const CHAT_PEOPLE_LIMIT = 8;

/** The reactive state of the filter, driven by the sidebar's header field. */
export class ChatListSearch {
  /** The words in the field, as typed. */
  query = $state('');
  /** The rows for the settled words: names first, then messages. */
  hits = $state<SearchHit[]>([]);
  /**
   * Members matching the words who have no direct conversation yet (owner, 2026-12-09); a row
   * starts the conversation. Empty while the words are shorter than the search minimum.
   */
  people = $state<SearchHit[]>([]);
  /** The device is still reading messages: more rows may arrive. */
  partial = $state(false);
  /** A search failed; the field says so rather than showing an empty list as an answer. */
  failed = $state(false);

  /** A people request is out: "no results" must not claim an answer the directory has not given. */
  peopleLoading = $state(false);

  /** The words {@link people} answers: a re-run for the same words (the index read further) keeps them. */
  private peopleFor = '';
  /** SINGLE-FLIGHT: at most one people request is out; the words typed meanwhile wait for it. */
  private peopleInFlight = false;
  private wiring: Promise<DiscussionsWiring> | null = null;
  private generation = 0;
  /** The pause before the directory is asked: the conversations filter on every keystroke, the members do not. */
  private readonly peoplePacer = createPacer();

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
    // THE PEOPLE ROWS ANSWER THE WORDS THEY WERE ASKED FOR: once the words move on they are dropped,
    // so a tap can never start a conversation with someone who no longer matches.
    // The words are reset WITH the rows: a stored answer and the words it answers never disagree.
    if (value.trim() !== this.peopleFor) this.dropPeople();
    void this.run();
  }

  /** Empties the field: the conversations come back and the decrypted index is forgotten. */
  clear(): void {
    console.debug('[CHAT-SEARCH] cleared');
    this.query = '';
    this.generation++;
    this.peoplePacer.cancel();
    this.peopleLoading = false;
    this.hits = [];
    this.dropPeople();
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
      // Identity of the promise on purpose (a newer wiring may already hold the slot).
      if (Object.is(this.wiring, wiring)) this.wiring = null;
      this.fail(mine, e);
      return;
    }
    // The device's rows never wait on the directory, and the directory is not asked per letter: it
    // is asked once typing pauses (the last words win, `runPeople` re-reads the field itself).
    if (mine !== this.generation) return;
    const words = this.query.trim();
    if (ready.people && words.length >= MIN_QUERY_LENGTH) {
      // The index read further with the same words: the answer on screen already is theirs, so the
      // pause is not re-armed and the spinner does not come back.
      if (words !== this.peopleFor) {
        this.peopleLoading = true;
        this.peoplePacer.schedule(() => void this.runPeople(ready));
      }
    } else {
      this.peoplePacer.cancel();
      void this.runPeople(ready);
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

  /**
   * The members with no conversation yet, SINGLE-FLIGHT: one request at a time, and when it returns
   * with the words moved on, one more for the latest words only (no timer decides anything). A
   * failure is logged and leaves the list as the conversations answered it: the people are an
   * addition, never the reason the search failed.
   */
  private async runPeople(ready: DiscussionsWiring): Promise<void> {
    if (this.peopleInFlight) {
      console.debug('[CHAT-SEARCH] people request in flight: the latest words wait for it');
      return;
    }
    this.peopleInFlight = true;
    try {
      for (;;) {
        const words = this.query.trim();
        if (!ready.people || words.length < MIN_QUERY_LENGTH) {
          this.dropPeople();
          return;
        }
        if (words === this.peopleFor) return;
        this.dropPeople();
        this.peopleLoading = true;
        let hits: SearchHit[];
        try {
          hits = (await ready.people.search({ query: words, limit: CHAT_PEOPLE_LIMIT })).hits;
        } catch (e) {
          if (isTransportFailure(e)) {
            // Offline or unreachable is expected, not a defect: the conversations answer stands.
            console.debug(
              `[CHAT-SEARCH] the people search got no answer (${transportFailureEvidence(e as Error)})`
            );
          } else {
            console.error(`[CHAT-SEARCH] the people search failed: ${String(e).slice(0, 200)}`);
          }
          this.dropPeople();
          return;
        }
        if (this.query.trim() !== words) {
          console.debug('[CHAT-SEARCH] people answer dropped: the words moved on');
          continue;
        }
        this.people = hits;
        this.peopleFor = words;
        return;
      }
    } finally {
      this.peopleInFlight = false;
      this.peopleLoading = false;
    }
  }

  /** The ONE place the people are emptied: rows and the words they answer go together. */
  private dropPeople(): void {
    this.people = [];
    this.peopleFor = '';
  }

  /** Shows a failure, unless a newer run already replaced this one. */
  private fail(mine: number, e: unknown): void {
    if (mine !== this.generation) return;
    console.error(`[CHAT-SEARCH] the search failed: ${String(e).slice(0, 200)}`);
    this.hits = [];
    this.dropPeople();
    this.failed = true;
  }
}
