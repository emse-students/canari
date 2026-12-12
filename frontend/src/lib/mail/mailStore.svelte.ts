import { SvelteSet } from 'svelte/reactivity';
import { Log } from '$lib/utils/Log';
import { collectAllIds, runInBatches, type BatchOutcome } from './mailWholeSelection';
import { mailClassOf, normalizeMailAddress } from './eligibility';
import { classifyMailFailure, MailError } from './mailErrors';
import type { MailApi } from './mailApi';
import type { MailListFilter } from './mailFormat';
import { MAIL_COPY_LIST_SIZE, type MailCopy } from './mailLocalCopy';
import { mailFailureWaits, type MailOutbox } from './mailOutbox.svelte';
import type { MailEligibility, MailSession, MailSessionState } from './mailSession';
import type {
  ConversationSummary,
  ItemFlags,
  MailAccount,
  MailActionOp,
  MailConversation,
  MailFolder,
  MessageSummary,
} from './mailTypes';
import { groupByOrigin, movedMessages, type MovedMessage } from './mailMovedMessages';
import { rangeBetween } from './mailSelection';
import { flattenFolders } from './zimbraParse';
import type { ActionTarget } from './zimbraRequests';
import type { ToggleUndoStep } from './mailToggleUndo';

/**
 * THE MAIL SCREENS' STATE, IN MEMORY (docs/wiki/mail-client-transport.md#as-built---lot-2).
 *
 * What lot 3's screens read: the session's state, the folder tree, the folder listed and its
 * conversations (paged), the selection for bulk actions, and the inbox's unread count for the
 * navigation badge (D10). It holds no secret and writes nothing to disk; a closed account (D8) or a
 * sign-out empties it ({@link MailStore.reset}).
 *
 * A list answer is applied only if it is the answer to the CURRENT list: every open bumps a
 * generation, and a page that comes back for an older one is dropped - an order and a counter, never
 * a timer.
 *
 * THE DEVICE COPY IS DRAWN FIRST (decision 14, `mailLocalCopy.ts`): the folder tree and the first page
 * of a folder are drawn from the sealed copy before the server answers, then replaced by its answer,
 * which is kept in turn. With no session (the network is gone at a cold start) and a remembered
 * password, {@link MailStore.showDeviceCopy} opens the copy alone: the lists are read from it, and an
 * action is OWED to the mailbox (`mailOutbox.svelte.ts`), applied to the list at once.
 */

/** What the store keeps on the device; none in a test that does not exercise it. */
export interface MailLocal {
  /** The sealed copy of `mailbox` (its canonical address). */
  copyFor(mailbox: string): MailCopy;
  outbox: MailOutbox;
}

/** What {@link MailStore.actSlotted} resolves: the outcome, and the outbox slot while it is owed. */
export interface ActResult {
  outcome: 'applied' | 'queued';
  slot: string | null;
}

/** What the undo of a move that is still owed needs ({@link MailStore.undoQueuedMove}). */
export interface QueuedMoveUndo {
  /** The outbox slot of the owed move. */
  slot: string;
  /** The conversations the move took. */
  ids: string[];
  /** The folder they were listed in, `null` in a view with no single origin ("Suivis"). */
  origin: string | null;
  /** The role of the folder they were moved to. */
  destinationRole: string | null;
  /** The messages the move took with their own origins, when they could be read before it. */
  moved: MovedMessage[] | null;
}

/** The actions that take a conversation out of the folder listed. */
const LEAVES_FOLDER: ReadonlySet<MailActionOp> = new Set([
  'move',
  'trash',
  'spam',
  'not_spam',
  'delete',
]);

/** The page size of a conversation list. */
const MAIL_PAGE_SIZE = 50;

/**
 * The folder "Archiver" moves to (owner decision, lot 3): a root-level folder of this name, created
 * on first use when the mailbox has none. Zimbra has no system archive folder; the name is the one
 * the school's webmail users already create, so an existing folder is reused rather than doubled.
 */
export const ARCHIVE_FOLDER_NAME = 'Archives';

/** Whether `folder` may be emptied for good: the Trash and the Junk folder, no other (an allowlist). */
export function canEmpty(folder: Pick<MailFolder, 'role'>): boolean {
  return folder.role === 'trash' || folder.role === 'junk';
}

/**
 * How many folders lie under `folder` (children, grandchildren...): `FolderActionRequest op=empty`
 * is sent with `recursive`, so they are emptied and their mails deleted too, and the confirmation
 * names that count.
 */
export function subfolderCount(folder: Pick<MailFolder, 'children'>): number {
  return flattenFolders(folder.children).length;
}

/** Whether `folder` is the archive folder: a root-level user folder named {@link ARCHIVE_FOLDER_NAME}. */
export function isArchiveFolder(folder: Pick<MailFolder, 'name' | 'parentId' | 'role'>): boolean {
  return (
    folder.role === null &&
    folder.parentId === null &&
    folder.name.toLowerCase() === ARCHIVE_FOLDER_NAME.toLowerCase()
  );
}

/**
 * What a done `op` makes of an OPEN conversation's own state: read and unread, flagged and not, on
 * every message. Any other op takes it out of the list, and the screen closes it.
 */
export function conversationAfter(
  conversation: MailConversation,
  op: MailActionOp
): MailConversation {
  const flags =
    op === 'read' || op === 'unread'
      ? { unread: op === 'unread' }
      : op === 'flag' || op === 'unflag'
        ? { flagged: op === 'flag' }
        : null;
  if (!flags) return conversation;
  return {
    ...conversation,
    messages: conversation.messages.map((msg) => ({ ...msg, flags: { ...msg.flags, ...flags } })),
  };
}

/** Told of an action the server DID apply: its op and the conversations it touched. */
export type MailActedListener = (op: MailActionOp, ids: readonly string[]) => void;

/** How many conversations' messages are read at once before an action (the undo capture). */
const MESSAGE_READS_AT_ONCE = 6;

/** The eligibility of what a session state names (D1). */
export function eligibilityOf(state: MailSessionState): MailEligibility {
  const address =
    state.kind === 'ready'
      ? state.account.address
      : state.kind === 'needs_password' || state.kind === 'closed' || state.kind === 'unavailable'
        ? state.account
        : null;
  if (address === null) return 'unknown';
  return mailClassOf(address) !== null ? 'eligible' : 'not_eligible';
}

export class MailStore {
  /** The mail session's state (signed out, password needed, ready, closed). */
  sessionState = $state<MailSessionState>({ kind: 'signed_out' });
  /** The folder tree. */
  folders = $state<MailFolder[]>([]);
  /** The folder listed; `null` before the first open, and for a search of the whole mailbox. */
  currentFolderId = $state<string | null>(null);
  /** Whether a list was opened (a folder, or the whole mailbox) since the last reset. */
  opened = $state(false);
  /** The search typed for the list, in Zimbra's query syntax. */
  query = $state('');
  /**
   * What the reader typed in the search field, and the quick filter picked: the ONE source of what
   * the field and the pills show (`query` is the two ANDed, as the server is asked). Held here, not
   * in the screen, so a remount (leaving the Mail tab) cannot draw an empty field over a filtered list.
   */
  searchText = $state('');
  filter = $state<MailListFilter>('all');
  /** The conversations listed, newest first, every page loaded so far. */
  conversations = $state<ConversationSummary[]>([]);
  /** Whether the server holds more conversations after the last page. */
  hasMore = $state(false);
  /** A list page is being loaded. */
  loading = $state(false);
  /**
   * The last failure of a LIST (the folders, a page), typed, for the screen to word. An action's
   * failure is not kept here: it is rethrown to the press that asked, which says it once, as a toast.
   */
  error = $state<MailError | null>(null);
  /** The ids of the conversations selected for a bulk action. */
  selected = $state<string[]>([]);
  /**
   * The mailbox shown from the DEVICE COPY alone (no session: the network is gone), or `null`. Set by
   * {@link showDeviceCopy}; cleared when the session turns ready or the store is reset.
   */
  deviceAccount = $state<MailAccount | null>(null);
  /**
   * Whether the copy in {@link deviceAccount} is drawn while the session is still RESUMING (the device
   * key is held, the network answer is on its way): it is "being refreshed", not "offline", so no
   * offline banner. Set by {@link showDeviceCopy}; cleared with the copy.
   */
  resuming = $state(false);

  /** The inbox's unread count: the navigation badge (D10). */
  readonly inboxUnread = $derived(this.folders.find((f) => f.role === 'inbox')?.unread ?? 0);
  /** D1 from the Canari account's own address, before any mail sign-in ({@link loadEligibility}). */
  identityEligibility = $state<MailEligibility>('unknown');
  /** D1, what the tab is shown on: the mailbox the session names, else the account's own address. */
  readonly eligibility = $derived.by(() => {
    const fromSession = eligibilityOf(this.sessionState);
    return fromSession === 'unknown' ? this.identityEligibility : fromSession;
  });
  /** The folder listed, found in the tree. */
  readonly currentFolder = $derived(
    flattenFolders(this.folders).find((f) => f.id === this.currentFolderId) ?? null
  );

  private generation = 0;
  private readonly unsubscribe: () => void;
  /** The folder tree's load of this session, in flight or done ({@link ensureFolders}); reset empties it. */
  private foldersLoad: Promise<void> | null = null;
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- subscribers, never read by a template
  private readonly actedListeners = new Set<MailActedListener>();

  constructor(
    private readonly api: MailApi,
    private readonly session: MailSession,
    private readonly pageSize: number = MAIL_PAGE_SIZE,
    private readonly local: MailLocal | null = null
  ) {
    this.sessionState = session.state;
    this.unsubscribe = session.onState((state) => {
      this.sessionState = state;
      if (state.kind === 'closed' || state.kind === 'signed_out') this.reset();
      if (state.kind === 'ready') this.onReady(state.account);
    });
  }

  /** The mailbox opened: its account is kept, and a list drawn from the copy is read from the server. */
  private onReady(account: MailAccount): void {
    void this.copy()?.saveAccount(account);
    if (this.deviceAccount === null) return;
    Log.i(
      'MAIL-STORE',
      'the mailbox is reachable again - the device copy is replaced by the server'
    );
    this.deviceAccount = null;
    this.resuming = false;
    this.foldersLoad = null;
    void this.refreshFolders();
    if (this.opened) {
      void this.openFolder(this.currentFolderId, this.query, {
        search: this.searchText,
        filter: this.filter,
      });
    }
  }

  /** Whether the lists come from the device copy alone (no session to ask). */
  get offline(): boolean {
    return this.deviceAccount !== null && this.sessionState.kind !== 'ready';
  }

  /** Whether the "offline, copy kept on this device" line is true: the copy alone, no resume under way. */
  get copyBanner(): boolean {
    return this.offline && !this.resuming;
  }

  /** The sealed copy of the mailbox shown (the session's, else the one shown offline), if any. */
  private copy(): MailCopy | null {
    if (!this.local) return null;
    const state = this.sessionState;
    if (state.kind === 'ready')
      return this.local.copyFor(normalizeMailAddress(state.account.address));
    return this.deviceAccount
      ? this.local.copyFor(normalizeMailAddress(this.deviceAccount.address))
      : null;
  }

  /**
   * Shows `mailbox` from the device copy alone: the session could not open (the network failed) and
   * the password is remembered, so what is owed can be replayed once it does. Resolves whether a copy
   * of that mailbox was there to show. `resuming`: the session is being opened right now, so the copy
   * is shown as being refreshed (no offline line) and the server's answer replaces it.
   */
  async showDeviceCopy(mailbox: string | null, resuming = false): Promise<boolean> {
    if (!this.local || !mailbox || this.sessionState.kind === 'ready') return false;
    const generation = this.generation;
    const account = await this.local.copyFor(normalizeMailAddress(mailbox)).loadAccount();
    // Re-read after the await: the session may have opened meanwhile (TypeScript narrowed it above).
    const opened = (this.sessionState as MailSessionState).kind === 'ready';
    if (!account || generation !== this.generation || opened) {
      Log.d('MAIL-STORE', `no device copy shown (${account ? 'overtaken' : 'none kept'})`);
      return false;
    }
    Log.i(
      'MAIL-STORE',
      `the mailbox is shown from the copy kept on this device (${resuming ? 'refreshing, the session is resuming' : 'offline'})`
    );
    this.deviceAccount = account;
    this.resuming = resuming;
    // The offline banner says it; the failure that led here is not an error line under it.
    this.error = null;
    return true;
  }

  /**
   * Withdraws a copy drawn while the session resumed, when the resume ended WITHOUT a mailbox (the
   * password was refused, a non-network failure): what is shown must be what the session can back.
   * Nothing to do when no copy is shown or the session opened.
   */
  dropDeviceCopy(): void {
    if (this.deviceAccount === null || this.sessionState.kind === 'ready') return;
    Log.i(
      'MAIL-STORE',
      'the resume ended without a mailbox - the copy drawn meanwhile is withdrawn'
    );
    this.reset();
  }

  /** The kept copy of conversation `id`, drawn before the server answers (`null`: none kept). */
  keptThread(id: string): Promise<MailConversation | null> {
    return this.copy()?.loadThread(id) ?? Promise.resolve(null);
  }

  /**
   * Keeps `conversation` as opened, unless the session moved since `generation` (a sign-out while it
   * was read): a copy is never written for a mailbox that is no longer open.
   */
  keepThread(conversation: MailConversation, generation: number): void {
    if (generation !== this.session.generation) {
      Log.d('MAIL-STORE', 'a thread read before a sign-out is not kept');
      return;
    }
    void this.copy()?.saveThread(conversation);
  }

  /** Keeps the first page of the folder listed, as it is now (a plain folder, not a search). */
  private keepListCopy(): void {
    const folderId = this.currentFolderId;
    if (folderId === null || this.query.trim() !== '') return;
    void this.copy()?.saveList(folderId, this.conversations.slice(0, MAIL_COPY_LIST_SIZE));
  }

  /** Reads D1 from the account's own address (the tab's verdict before any mail sign-in). */
  async loadEligibility(): Promise<void> {
    Log.d('MAIL-STORE', 'load eligibility');
    this.identityEligibility = await this.session.eligibility();
  }

  /** Stops following the session (the screen that made the store is gone). */
  dispose(): void {
    this.unsubscribe();
    this.actedListeners.clear();
  }

  /**
   * Follows every action the server applied, whoever pressed it (a bar, a sheet, a swipe): an open
   * conversation keeps its own read and flag state in step with it. Returns the unsubscribe.
   */
  onActed(listener: MailActedListener): () => void {
    this.actedListeners.add(listener);
    return () => this.actedListeners.delete(listener);
  }

  /** Empties everything this store holds: a sign-out, or a closed account (D8). */
  reset(): void {
    Log.d('MAIL-STORE', 'reset');
    this.generation++;
    this.folders = [];
    this.currentFolderId = null;
    this.opened = false;
    this.query = '';
    this.searchText = '';
    this.filter = 'all';
    this.conversations = [];
    this.hasMore = false;
    this.loading = false;
    this.error = null;
    this.selected = [];
    this.wholeTotal = null;
    this.wholeReading = null;
    this.foldersLoad = null;
    this.deviceAccount = null;
    this.resuming = false;
  }

  /**
   * The folder tree, loaded ONCE for the mailbox opened: the badge's warm-up and the screen that
   * opens it both ask, and the second joins the first's load (in flight or done) instead of asking
   * the server again. A load that failed or was dropped is not kept, so the next ask loads.
   */
  ensureFolders(): Promise<void> {
    if (this.foldersLoad) {
      Log.d('MAIL-STORE', 'folder tree already loading or loaded - joined');
      return this.foldersLoad;
    }
    return this.refreshFolders();
  }

  /** Reloads the folder tree and its counts (a refresh, an action): always asks the server. */
  refreshFolders(): Promise<void> {
    Log.d('MAIL-STORE', 'refresh folders');
    const load: Promise<void> = this.loadFolders().then((applied) => {
      if (!applied && this.foldersLoad === load) this.foldersLoad = null;
    });
    this.foldersLoad = load;
    return load;
  }

  /** One folder-tree request; whether its answer was applied to this store. */
  private async loadFolders(): Promise<boolean> {
    const generation = this.generation;
    const copy = this.copy();
    if (copy && this.folders.length === 0) {
      const kept = await copy.loadFolders();
      if (kept && generation === this.generation && this.folders.length === 0) {
        Log.d('MAIL-STORE', 'the folder tree is drawn from the device copy');
        this.folders = kept;
      }
    }
    if (this.offline) {
      Log.d('MAIL-STORE', 'offline: the folder tree is the device copy');
      return this.folders.length > 0;
    }
    try {
      const folders = await this.api.folders();
      if (generation !== this.generation) {
        Log.d('MAIL-STORE', 'a folder tree for a store reset since was dropped');
        return false;
      }
      this.folders = folders;
      void copy?.saveFolders(folders);
      return true;
    } catch (err) {
      if (generation !== this.generation) {
        Log.d('MAIL-STORE', 'a folder failure for a store reset since was dropped');
        return false;
      }
      this.error = classifyMailFailure(err);
      Log.w('MAIL-STORE', `the folders did not load (${this.error.kind})`);
      return false;
    }
  }

  /**
   * Lists `folderId` (with the search `query`) from its first page; the selection is cleared.
   * `null` lists the whole mailbox (the "Suivis" view, a search everywhere). `reader` is what the
   * query was made of (the typed words and the filter), kept so the field and the pills show it.
   */
  async openFolder(
    folderId: string | null,
    query = '',
    reader: { search: string; filter: MailListFilter } = { search: '', filter: 'all' }
  ): Promise<void> {
    Log.d(
      'MAIL-STORE',
      `open ${folderId === null ? 'the whole mailbox' : 'a folder'} (search: ${query.trim() ? 'yes' : 'no'})`
    );
    this.generation++;
    this.currentFolderId = folderId;
    this.opened = true;
    this.query = query;
    this.searchText = reader.search;
    this.filter = reader.filter;
    this.conversations = [];
    this.hasMore = false;
    this.selected = [];
    this.wholeTotal = null;
    this.wholeReading = null;
    this.loading = false;
    const generation = this.generation;
    const copy = folderId !== null && query.trim() === '' ? this.copy() : null;
    if (copy && folderId !== null) {
      const kept = await copy.loadList(folderId);
      if (kept && generation === this.generation && this.conversations.length === 0) {
        Log.d('MAIL-STORE', `a list of ${kept.length} is drawn from the device copy`);
        this.conversations = kept;
      }
    }
    if (generation !== this.generation) return;
    if (this.offline) {
      Log.d('MAIL-STORE', 'offline: the list is the device copy');
      return;
    }
    await this.loadPage(0);
  }

  /** Loads the next page of the list, when there is one and none is loading. */
  async loadMore(): Promise<void> {
    if (!this.hasMore || this.loading || !this.opened) return;
    Log.d('MAIL-STORE', `load more from ${this.conversations.length}`);
    await this.loadPage(this.conversations.length);
  }

  private async loadPage(offset: number): Promise<void> {
    const generation = this.generation;
    const folderId = this.currentFolderId;
    this.loading = true;
    this.error = null;
    try {
      const page = await this.api.conversations({
        folderId,
        query: this.query,
        offset,
        limit: this.pageSize,
      });
      if (generation !== this.generation) {
        Log.d('MAIL-STORE', 'a page for a list opened before this one was dropped');
        return;
      }
      // The first page REPLACES what was drawn (the device copy, or nothing).
      const before = offset === 0 ? [] : this.conversations;
      const known = before.map((c) => c.id);
      // A conversation that moved up between two pages comes back in the next: kept once.
      this.conversations = [...before, ...page.items.filter((c) => !known.includes(c.id))];
      this.hasMore = page.hasMore;
      if (offset === 0) this.keepListCopy();
    } catch (err) {
      if (generation !== this.generation) return;
      this.error = classifyMailFailure(err);
      Log.w('MAIL-STORE', `a list page did not load (${this.error.kind})`);
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }

  /** Whether `id` is selected. */
  isSelected(id: string): boolean {
    return this.selected.includes(id);
  }

  /** Selects `id`, or unselects it; it becomes the anchor of the next {@link selectRange}. */
  toggle(id: string): void {
    this.selected = this.isSelected(id)
      ? this.selected.filter((s) => s !== id)
      : [...this.selected, id];
    this.rangeAnchor = id;
  }

  /** The row last toggled: where a Shift+click range starts. Only read on a click. */
  private rangeAnchor: string | null = null;

  /**
   * Selects every conversation from the last toggled one to `id` (both included), added to what is
   * selected (`rangeBetween`). With no anchor still listed it is a plain {@link toggle}.
   */
  selectRange(id: string): void {
    const listed = this.conversations.map((c) => c.id);
    const range = this.rangeAnchor ? rangeBetween(listed, this.rangeAnchor, id) : [];
    Log.d('MAIL-STORE', `select range: ${range.length} row(s)`);
    if (range.length === 0) {
      this.toggle(id);
      return;
    }
    this.selected = [...this.selected, ...range.filter((r) => !this.selected.includes(r))];
    this.rangeAnchor = id;
  }

  /** Whether every conversation LISTED is selected (the pages not yet loaded are not). */
  get allSelected(): boolean {
    return this.conversations.length > 0 && this.conversations.every((c) => this.isSelected(c.id));
  }

  /** Selects every conversation LISTED (the pages loaded so far). */
  selectAll(): void {
    Log.d('MAIL-STORE', `select all: ${this.conversations.length} listed`);
    this.selected = this.conversations.map((c) => c.id);
    this.wholeTotal = null;
  }

  /** Clears the selection (and the whole-folder mode with it). */
  clearSelection(): void {
    this.selected = [];
    this.rangeAnchor = null;
    this.wholeTotal = null;
  }

  /**
   * How many conversations the folder (or search) held when "select all N" was pressed, or `null`.
   * Set only by {@link selectWhole}; reset by every other way the selection is rebuilt.
   */
  wholeTotal = $state<number | null>(null);
  /** The whole list is being counted: how many ids were read so far, or `null` when idle. */
  wholeReading = $state<number | null>(null);
  /** A batched whole-folder action is running: how many ids were handled of the total, or `null`. */
  wholeProgress = $state<{ handled: number; total: number } | null>(null);

  /**
   * The selection is the WHOLE folder / search (a mode, not a click count): every id counted is
   * still selected. Toggling a row off leaves it, as does clearing.
   */
  get wholeSelected(): boolean {
    return this.wholeTotal !== null && this.selected.length === this.wholeTotal;
  }

  /**
   * Whether the banner offering the whole folder is shown: the loaded rows are all selected and the
   * server holds more than what is loaded.
   */
  get canSelectWhole(): boolean {
    return this.allSelected && this.hasMore && !this.wholeSelected && this.wholeReading === null;
  }

  /**
   * "Select every conversation of the folder / search": walks the server's pages for the ids
   * (Zimbra reports no conversation total, so the walk is the exact count) and selects them all.
   * Nothing is selected when the list changed meanwhile; a failed walk is rethrown, typed.
   */
  async selectWhole(): Promise<void> {
    const generation = this.generation;
    const folderId = this.currentFolderId;
    const query = this.query;
    Log.d('MAIL-STORE', 'select the whole folder: counting');
    this.wholeReading = this.conversations.length;
    try {
      const ids = await collectAllIds(
        async (offset, limit) => {
          const page = await this.api.conversations({ folderId, query, offset, limit });
          return { ids: page.items.map((c) => c.id), hasMore: page.hasMore };
        },
        (read) => {
          if (generation === this.generation) this.wholeReading = read;
        }
      );
      if (generation !== this.generation) {
        Log.d('MAIL-STORE', 'select the whole folder: the list changed meanwhile - dropped');
        return;
      }
      this.selected = ids;
      this.wholeTotal = ids.length;
      Log.d('MAIL-STORE', `select the whole folder: ${ids.length} selected`);
    } catch (err) {
      const failure = classifyMailFailure(err);
      Log.w('MAIL-STORE', `select the whole folder failed (${failure.kind})`);
      throw failure;
    } finally {
      if (generation === this.generation) this.wholeReading = null;
    }
  }

  /**
   * Applies `run` (the same call the buttons make: `act`, `archive`) to the selected ids in
   * server-sized batches, one after the other: a batch that fails is reported and the rest go on.
   * Progress is {@link wholeProgress}. Resolves what was done and what failed.
   */
  async actWhole(
    run: (batch: string[]) => Promise<unknown>,
    ids: readonly string[] = this.selected
  ): Promise<BatchOutcome> {
    if (this.wholeProgress !== null) {
      Log.w('MAIL-STORE', `whole-folder action on ${ids.length} refused: a run is already going`);
      return { done: [], failed: [], stopped: null, notAttempted: [...ids] };
    }
    Log.d('MAIL-STORE', `whole-folder action on ${ids.length}`);
    this.wholeProgress = { handled: 0, total: ids.length };
    this.batching = true;
    try {
      return await runInBatches(ids, run, (handled, total) => {
        this.wholeProgress = { handled, total };
      });
    } finally {
      this.batching = false;
      this.wholeProgress = null;
      // ONE reload of the folder counts for the whole run, not one per batch.
      await this.refreshFolders();
    }
  }

  /** A batched run is going: each of its `act` leaves the folder counts to the run's single reload. */
  private batching = false;

  /**
   * Applies `op` to `ids` (the selection by default) in ONE call, then updates the list - in place
   * where the result is certain (a row leaves, a flag), from the SERVER where it is a count (read,
   * unread: how many messages a conversation action touched is the server's to say) - and reloads the
   * folder counts. Nothing is applied to a store reset or re-listed while the call was out; the
   * {@link onActed} listeners are told either way, as the server did apply it. `folderId` is the
   * destination of a move. Rethrows the typed failure, and keeps it out of {@link error}: an action
   * is a press, and the screen that pressed it says it once.
   *
   * OWED WHEN THE NETWORK STOPS IT: offline, or when the call failed for want of the network
   * (`mailFailureWaits`) and the outbox may queue, the action is written to the outbox, applied to the
   * list at once, and resolves `queued`; the outbox replays it (a SET, so twice is once). AND WHILE ANY
   * ACTION IS OWED, every new one goes through the outbox too, behind it: sent directly, a newer action
   * would be overwritten by the older owed one replayed after it.
   *
   * ONE ACTION IS DECIDED AT A TIME (review of #4463, SF2): each press waits, in order, until the one
   * before it is either answered by the server or written to the outbox - so an action whose direct
   * call fails and is being sealed is never overtaken by a newer direct one. Only that decision is
   * ordered; the drain of an owed action runs after it ({@link settleOwed}).
   *
   * `listedRole` is the role of the folder the conversations are IN when that is not the folder
   * listed (an undo moves them out of the folder they were just sent to): it decides which messages
   * of a conversation the action takes along (`conversationConstraint`).
   */
  async act(
    op: MailActionOp,
    ids: readonly string[] = this.selected,
    folderId?: string,
    listedRole?: string | null,
    target: ActionTarget = 'conversation'
  ): Promise<'applied' | 'queued'> {
    return (await this.actSlotted(op, ids, folderId, listedRole, target)).outcome;
  }

  /**
   * {@link act}, and the outbox slot of the action while it is STILL OWED (`queued`; `null` when the
   * server answered it): a move's undo cancels that slot ({@link undoQueuedMove}) instead of sending
   * a second move behind it.
   */
  async actSlotted(
    op: MailActionOp,
    ids: readonly string[] = this.selected,
    folderId?: string,
    listedRole?: string | null,
    target: ActionTarget = 'conversation'
  ): Promise<ActResult> {
    const decided = this.actTurn.then(() =>
      this.decide(op, [...ids], folderId, listedRole, target)
    );
    this.actTurn = decided.then(
      () => undefined,
      () => undefined
    );
    const outcome = await decided;
    if (typeof outcome === 'string') return { outcome, slot: null };
    const settled = await this.settleOwed(outcome.slot);
    return { outcome: settled, slot: settled === 'queued' ? outcome.slot : null };
  }

  /** The press before this one, decided (answered, or written to the outbox): see {@link act}. */
  private actTurn: Promise<void> = Promise.resolve();

  /**
   * Makes `op` on `targets`, directly or by owing it: `applied`, or the slot of the owed entry. Runs
   * alone ({@link act}).
   */
  private async decide(
    op: MailActionOp,
    targets: string[],
    folderId: string | undefined,
    roleOverride: string | null | undefined,
    target: ActionTarget
  ): Promise<'applied' | { slot: string }> {
    Log.d('MAIL-STORE', `act ${op} on ${targets.length} (${target})`);
    if (targets.length === 0) return 'applied';
    const generation = this.generation;
    const listedRole =
      roleOverride !== undefined ? roleOverride : (this.currentFolder?.role ?? null);
    if (this.offline) return this.owe(op, targets, folderId, listedRole, target);
    const outbox = this.local?.outbox;
    if (outbox?.owesActions()) {
      if (outbox.canQueue()) {
        Log.d('MAIL-STORE', `act ${op}: actions are owed - it goes behind them`);
        return this.owe(op, targets, folderId, listedRole, target);
      }
      // Nothing may be queued now (the password no longer remembered): what is owed is replayed
      // FIRST, then this one is made directly - unless something is STILL owed, which it would
      // overtake: then it is refused as never sent, and the reader may press again.
      Log.d('MAIL-STORE', `act ${op}: actions are owed - they are replayed first`);
      await outbox.drain();
      if (outbox.owesActions()) {
        Log.w('MAIL-STORE', `act ${op}: actions are still owed and none may be queued - not sent`);
        throw new MailError('not_sent', 'behind-owed-actions');
      }
    }
    try {
      await this.api.act(target, op, targets, { folderId, listedRole });
    } catch (err) {
      const failure = classifyMailFailure(err);
      Log.w('MAIL-STORE', `act ${op} failed (${failure.kind})`);
      if (mailFailureWaits(failure.kind) && this.local?.outbox.canQueue()) {
        return this.owe(op, targets, folderId, listedRole, target);
      }
      throw failure;
    }
    if (target === 'message') {
      // Message ids are no row of the list: nothing of the list is rewritten by id (the caller reads
      // it again when the messages came back to the folder shown).
      Log.d('MAIL-STORE', `act ${op} by message: the list is not rewritten locally`);
      this.keepListCopy();
      await this.refreshFolders();
      return 'applied';
    }
    this.tellActed(op, targets);
    if (generation !== this.generation) {
      Log.d('MAIL-STORE', `act ${op} answered for a list no longer shown - not applied`);
      return 'applied';
    }
    this.selected = this.selected.filter((id) => !targets.includes(id));
    this.keepActedThreads(op, targets);
    // A flag changes what a FLAGGED search lists ("Suivis"): the server re-answers it, a local flip
    // would leave an unflagged row in that view.
    const filtered = (op === 'flag' || op === 'unflag') && this.query.trim() !== '';
    if (op === 'read' || op === 'unread' || filtered) await this.reloadListed();
    else this.applyLocally(op, targets, folderId);
    this.keepListCopy();
    if (!this.batching) await this.refreshFolders();
    return 'applied';
  }

  /**
   * Marks every conversation of the folder listed read, with ONE `FolderActionRequest` (`op=read`).
   * OPTIMISTIC: the rows and the folder's unread count go to read at once, and are put back when the
   * server refuses (the typed failure is logged and rethrown for the screen to say). Not owed offline:
   * a folder-wide read cannot be replayed as a set of ids, so offline it is refused as `transport`
   * with nothing applied. Resolves `false` when there was nothing to mark.
   */
  async markFolderRead(): Promise<boolean> {
    // The same turn as `act`: one decision at a time, so an owed older action is never overtaken.
    const run = this.actTurn.then(() => this.decideFolderRead());
    this.actTurn = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  /** True while the folder-wide read is offered: a WHOLE folder is listed (no search, no filter). */
  get canMarkFolderRead(): boolean {
    return (
      this.currentFolderId !== null &&
      this.query.trim() === '' &&
      this.conversations.some((c) => c.unreadCount > 0)
    );
  }

  /** The ids the optimistic folder read cleared, while its request is out: a reload keeps them read. */
  private clearedByFolderRead: Set<string> | null = null;

  private async decideFolderRead(): Promise<boolean> {
    const folderId = this.currentFolderId;
    Log.d('MAIL-STORE', 'mark the folder read');
    if (folderId === null || this.query.trim() !== '') {
      Log.d('MAIL-STORE', 'mark the folder read: no whole folder is listed - nothing sent');
      return false;
    }
    if (this.offline) {
      Log.w('MAIL-STORE', 'mark the folder read refused: offline');
      throw new MailError('transport', 'offline-folder-read');
    }
    const outbox = this.local?.outbox;
    if (outbox?.owesActions()) {
      // A folder-wide read cannot be queued as ids: what is owed is replayed FIRST, else refused.
      Log.d('MAIL-STORE', 'mark the folder read: actions are owed - they are replayed first');
      await outbox.drain();
      if (outbox.owesActions()) {
        Log.w('MAIL-STORE', 'mark the folder read: actions are still owed - not sent');
        throw new MailError('not_sent', 'behind-owed-actions');
      }
    }
    const folder = this.currentFolder;
    const changed = this.conversations.filter((c) => c.unreadCount > 0);
    const unreadBefore = folder?.unread ?? 0;
    if (changed.length === 0 && unreadBefore === 0) return false;
    const ids = changed.map((c) => c.id);
    const generation = this.generation;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a guard read by reloadListed, never by a template
    this.clearedByFolderRead = new Set(ids);
    this.conversations = this.conversations.map((c) =>
      ids.includes(c.id) ? { ...c, unreadCount: 0, flags: { ...c.flags, unread: false } } : c
    );
    if (folder) folder.unread = 0;
    try {
      await this.api.markFolderRead(folderId);
    } catch (err) {
      this.clearedByFolderRead = null;
      const failure = classifyMailFailure(err);
      Log.w('MAIL-STORE', `mark the folder read failed (${failure.kind}) - rolled back`);
      if (generation === this.generation) {
        // Only what THIS action changed goes back; a row touched meanwhile keeps its newer state.
        this.conversations = this.conversations.map((c) => {
          const was = changed.find((o) => o.id === c.id);
          return was && c.unreadCount === 0 && !c.flags.unread
            ? {
                ...c,
                unreadCount: was.unreadCount,
                flags: { ...c.flags, unread: was.flags.unread },
              }
            : c;
        });
      }
      if (folder) folder.unread += unreadBefore;
      throw failure;
    }
    this.tellActed('read', ids);
    this.keepActedThreads('read', ids);
    try {
      if (generation === this.generation) await this.reloadListed();
    } finally {
      this.clearedByFolderRead = null;
    }
    await this.refreshFolders();
    return true;
  }

  /**
   * "Vider la corbeille" / "Vider les indesirables": deletes every item of the folder listed for
   * good, with ONE `FolderActionRequest` (`op=empty`) - the server's own, never a loop over the
   * pages. Only the Trash and the Junk folder may be emptied (an allowlist, {@link canEmpty}: any
   * other folder resolves `false` and sends nothing), never a search of one, and not offline (it
   * cannot be replayed as ids: refused as `transport`, nothing applied). The list is read again from
   * the server and the counts follow. `folderId` is the folder the caller CONFIRMED: when it is no
   * longer the one listed nothing is sent. Rethrows the typed failure, logged.
   */
  async emptyFolder(folderId: string): Promise<boolean> {
    const folder = this.currentFolder;
    Log.d('MAIL-STORE', `empty the folder ${folderId}`);
    if (folder?.id !== folderId) {
      Log.w('MAIL-STORE', 'empty the folder refused: no longer the folder listed - nothing sent');
      return false;
    }
    if (!folder || !canEmpty(folder) || this.query.trim() !== '') {
      Log.d('MAIL-STORE', 'empty the folder: not an emptiable folder as a whole - nothing sent');
      return false;
    }
    if (this.offline) {
      Log.w('MAIL-STORE', 'empty the folder refused: offline');
      throw new MailError('transport', 'offline-folder-empty');
    }
    const generation = this.generation;
    const listed = this.conversations.map((c) => c.id);
    try {
      await this.api.emptyFolder(folder.id);
    } catch (err) {
      const failure = classifyMailFailure(err);
      Log.w('MAIL-STORE', `empty the folder failed (${failure.kind})`);
      throw failure;
    }
    this.tellActed('delete', listed);
    this.copy()?.dropThreads(listed);
    this.selected = [];
    if (generation === this.generation) await this.reloadListed();
    await this.refreshFolders();
    return true;
  }

  /**
   * The messages a conversation action from the folder listed (or `listedRole`'s) is about to move
   * (`movedMessages`: each with its ORIGIN folder, those already in `destinationFolderId` left out),
   * read from the server BEFORE the action: an undo moves back exactly these. Resolves `null` when
   * no undo will be offered anyway (offline: the action is only queued) or when they could not be
   * read (a guess would move other messages). The reads run a few at a time, never one per
   * conversation at once, so a select-all does not flood the server.
   */
  async messagesToMove(
    conversationIds: readonly string[],
    listedRole?: string | null,
    destinationFolderId?: string
  ): Promise<MovedMessage[] | null> {
    Log.d('MAIL-STORE', `messages to move: ${conversationIds.length} conversations`);
    if (this.offline) {
      Log.d('MAIL-STORE', 'offline: the action is queued, no undo is offered, nothing is read');
      return null;
    }
    const role = listedRole !== undefined ? listedRole : (this.currentFolder?.role ?? null);
    const messages = await this.readMessages(conversationIds);
    return messages === null
      ? null
      : movedMessages(messages, this.folders, role, destinationFolderId);
  }

  /** The messages of `conversationIds`, a few reads at a time; `null` when one could not be read. */
  private async readMessages(conversationIds: readonly string[]): Promise<MessageSummary[] | null> {
    try {
      const lists: MessageSummary[][] = [];
      for (let i = 0; i < conversationIds.length; i += MESSAGE_READS_AT_ONCE) {
        const chunk = conversationIds.slice(i, i + MESSAGE_READS_AT_ONCE);
        lists.push(...(await Promise.all(chunk.map((id) => this.api.conversationMessages(id)))));
      }
      return lists.flat();
    } catch (err) {
      Log.w(
        'MAIL-STORE',
        `the messages of an action could not be read (${classifyMailFailure(err).kind})`
      );
      return null;
    }
  }

  /**
   * The messages of `conversationIds` as they stand BEFORE a read / flag toggle, so its undo can put
   * back exactly what changed (`toggleUndoSteps`). `null` offline or when they could not be read.
   */
  async messageStates(conversationIds: readonly string[]): Promise<MessageSummary[] | null> {
    Log.d('MAIL-STORE', `message states: ${conversationIds.length} conversations`);
    if (this.offline) {
      Log.d('MAIL-STORE', 'offline: the toggle is queued, its undo is the conversation inverse');
      return null;
    }
    return this.readMessages(conversationIds);
  }

  /** "Annuler" after a toggle: runs each step through the same queue as the toggle itself. */
  async undoToggle(steps: readonly ToggleUndoStep[]): Promise<'applied' | 'queued'> {
    Log.d('MAIL-STORE', `undo a toggle: ${steps.length} step(s)`);
    let outcome: 'applied' | 'queued' = 'applied';
    for (const step of steps) {
      if ((await this.act(step.op, step.ids, undefined, undefined, step.target)) === 'queued') {
        outcome = 'queued';
      }
    }
    // A message-level step names ids the list does not hold: the rows are read again from the server.
    if (outcome === 'applied' && steps.some((step) => step.target === 'message')) {
      await this.reloadListed();
    }
    return outcome;
  }

  /** The rows an owed move took out of the list, by outbox slot: what cancelling it puts back. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly leftRows = new Map<string, { rows: ConversationSummary[]; order: string[] }>();

  /**
   * "Annuler" after a move that is STILL OWED (offline, or queued after a transport failure). The
   * decision is the outbox's, from durable state and under the drain's own lock (`cancelAction`):
   * - the slot was still there: it is gone, nothing was ever sent, the rows come back to the list;
   * - it was replayed meanwhile: a move back goes out, to each message's own origin when `moved` is
   *   known, else the conversations to `origin` (the folder they were listed in).
   * `destinationRole` is the role of the folder they were moved to: it keeps the move back off the
   * messages that were never in the folder listed.
   */
  async undoQueuedMove(undo: QueuedMoveUndo): Promise<'applied' | 'queued'> {
    Log.d('MAIL-STORE', `undo a queued move: ${undo.ids.length} conversations`);
    const outbox = this.local?.outbox;
    const cancelled = outbox ? await outbox.cancelAction(undo.slot) : false;
    const left = this.leftRows.get(undo.slot) ?? { rows: [], order: [] };
    this.leftRows.delete(undo.slot);
    if (cancelled) {
      Log.d('MAIL-STORE', 'undo: the move was still owed - cancelled, nothing was sent');
      this.restoreRows(left.rows, left.order);
      if (!this.offline) await this.reloadListed();
      return 'applied';
    }
    if (undo.moved && undo.moved.length > 0) return this.undoMove(undo.moved);
    if (undo.origin === null) {
      Log.w('MAIL-STORE', 'undo: the move was replayed and its origin is not known - not undone');
      throw new MailError('internal', 'undo-without-origin');
    }
    Log.d('MAIL-STORE', `undo: the move was replayed - back to folder ${undo.origin}`);
    const outcome = await this.act('move', undo.ids, undo.origin, undo.destinationRole);
    if (outcome === 'applied' && this.currentFolderId === undo.origin) await this.reloadListed();
    return outcome;
  }

  /** Puts `rows` back in the list at the places `order` gave them, each once (the undo of an owed move). */
  private restoreRows(rows: readonly ConversationSummary[], order: readonly string[]): void {
    const present = new SvelteSet(this.conversations.map((c) => c.id));
    const back = rows.filter((r) => !present.has(r.id));
    if (back.length === 0) return;
    const place = (id: string) => {
      const at = order.indexOf(id);
      return at === -1 ? Number.MAX_SAFE_INTEGER : at;
    };
    this.conversations = [...this.conversations, ...back].sort((a, b) => place(a.id) - place(b.id));
    this.keepListCopy();
  }

  /**
   * "Annuler" after a move (archive, trash, spam, "Deplacer vers"): moves each of `moved` - exactly
   * the messages that move took (`messagesToMove`), never the whole conversations - back to its OWN
   * origin folder, one message-level {@link act} per origin: through the same queue and the same
   * outbox, so the undo is as durable as the move. The list is read again when it is one of the
   * folders they return to.
   */
  async undoMove(moved: readonly MovedMessage[]): Promise<'applied' | 'queued'> {
    Log.d('MAIL-STORE', `undo a move of ${moved.length} messages`);
    let outcome: 'applied' | 'queued' = 'applied';
    let reload = false;
    for (const [folderId, ids] of groupByOrigin(moved)) {
      Log.d('MAIL-STORE', `undo: ${ids.length} messages back to folder ${folderId}`);
      if ((await this.act('move', ids, folderId, undefined, 'message')) === 'queued') {
        outcome = 'queued';
      }
      if (this.currentFolderId === folderId) reload = true;
    }
    if (outcome === 'applied' && reload) await this.reloadListed();
    return outcome;
  }

  /**
   * Writes `op` to the outbox and applies it to the list now - the read state too, which the server
   * would otherwise count. Resolves the slot, which {@link settleOwed} drains. Throws the typed failure
   * when it could not be written (`device_storage`, or nothing may be queued): nothing was applied.
   */
  private async owe(
    op: MailActionOp,
    targets: string[],
    folderId: string | undefined,
    listedRole: string | null,
    target: ActionTarget
  ): Promise<{ slot: string }> {
    const outbox = this.local?.outbox;
    if (!outbox) throw new MailError('not_signed_in', 'no-outbox');
    const slot = await outbox.queueAction(op, targets, folderId ?? null, listedRole, target);
    if (target === 'conversation' && LEAVES_FOLDER.has(op)) {
      // The rows leave the list ahead of the server: kept, so cancelling the slot puts them back.
      this.leftRows.set(slot, {
        rows: this.conversations.filter((c) => targets.includes(c.id)),
        order: this.conversations.map((c) => c.id),
      });
    }
    if (target === 'message') {
      Log.d('MAIL-STORE', `act ${op} by message: owed, the list is not rewritten locally`);
      return { slot };
    }
    this.tellActed(op, targets);
    this.selected = this.selected.filter((id) => !targets.includes(id));
    this.keepActedThreads(op, targets);
    this.applyLocally(op, targets, folderId);
    this.keepListCopy();
    return { slot };
  }

  /**
   * Drains an owed action: `applied` once the server answered it (the drain's `acts_settled` reads
   * the list again, `afterReplay`), `queued` while it is owed.
   */
  private async settleOwed(slot: string): Promise<'applied' | 'queued'> {
    const outbox = this.local?.outbox;
    if (!outbox) return 'queued';
    return (await outbox.settle(slot)) ? 'applied' : 'queued';
  }

  /**
   * The kept threads follow an action on them: deleted for good, they go; read, unread, flagged or
   * unflagged, they are kept so - a thread read offline is not owed a second `read` when reopened.
   */
  private keepActedThreads(op: MailActionOp, targets: string[]): void {
    const copy = this.copy();
    if (!copy) return;
    if (op === 'delete') {
      copy.dropThreads(targets);
      return;
    }
    const flag: Partial<Record<MailActionOp, Partial<ItemFlags>>> = {
      read: { unread: false },
      unread: { unread: true },
      flag: { flagged: true },
      unflag: { flagged: false },
    };
    const change = flag[op];
    if (!change) return;
    void copy.updateThreads(targets, (c) => ({
      ...c,
      messages: c.messages.map((msg) => ({ ...msg, flags: { ...msg.flags, ...change } })),
    }));
  }

  /** The outbox replayed owed actions: the list and the counts are read from the server again. */
  async afterReplay(): Promise<void> {
    if (this.sessionState.kind !== 'ready' || !this.opened) return;
    Log.d('MAIL-STORE', 'owed actions were replayed - the list is read again');
    await this.reloadListed();
    await this.refreshFolders();
  }

  /** The change refresh in flight, and whether another change arrived while it ran. */
  private changeRefresh: Promise<void> | null = null;
  private changeAgain = false;

  /**
   * THE LIVE LIST: the watch saw the mailbox change (a new mail, a flag, a deletion), so the listed
   * rows are read again from the server in one search and the folder counts (the unread badge) with
   * them. New mail lands at the top, a deleted one vanishes. Changes that arrive while a refresh runs
   * collapse into ONE more refresh after it, so a burst never stacks requests and the last change is
   * never missed. Does nothing for a mailbox not open, or one drawn from the device copy.
   */
  refreshAfterChange(): Promise<void> {
    if (this.sessionState.kind !== 'ready' || !this.opened || this.offline) {
      Log.d('MAIL-STORE', 'a mailbox change arrived with no open list - nothing refreshed');
      return Promise.resolve();
    }
    if (this.changeRefresh) {
      Log.d('MAIL-STORE', 'a mailbox change arrived during a refresh - one more follows');
      this.changeAgain = true;
      return this.changeRefresh;
    }
    const run = (async () => {
      try {
        do {
          this.changeAgain = false;
          Log.d('MAIL-STORE', 'the mailbox changed - the list and the counts are read again');
          await this.reloadListed(true);
          await this.refreshFolders();
        } while (this.changeAgain);
      } finally {
        this.changeRefresh = null;
      }
    })();
    this.changeRefresh = run;
    return run;
  }

  /**
   * A mailbox change seen while another tab of the app is shown: reads the folder counts again so the
   * rail badge follows, without the list (no screen shows it). Does nothing without a ready session or
   * for a copy drawn offline.
   */
  refreshCountsAfterChange(): Promise<void> {
    if (this.sessionState.kind !== 'ready' || this.offline) {
      Log.d('MAIL-STORE', 'a mailbox change arrived with no session - the counts are not read');
      return Promise.resolve();
    }
    Log.d('MAIL-STORE', 'the mailbox changed - the counts are read again');
    return this.refreshFolders();
  }

  /**
   * "Archiver": moves `ids` (the selection by default) to the archive folder, created at the root on
   * first use when the mailbox has none ({@link ARCHIVE_FOLDER_NAME}). Rethrows the typed failure,
   * as {@link act} does.
   */
  async archive(ids: readonly string[] = this.selected): Promise<'applied' | 'queued'> {
    return (await this.archiveSlotted(ids)).outcome;
  }

  /** {@link archive}, with the slot of the move while it is owed ({@link actSlotted}). */
  async archiveSlotted(ids: readonly string[] = this.selected): Promise<ActResult> {
    const targets = [...ids];
    if (targets.length === 0) return { outcome: 'applied', slot: null };
    const folder = await this.archiveFolder();
    return this.actSlotted('move', targets, folder.id);
  }

  /** The archive folder of the tree, or the one created now (the folder counts reload after). */
  private async archiveFolder(): Promise<MailFolder> {
    const existing = this.folders.find(isArchiveFolder);
    if (existing) return existing;
    Log.i('MAIL-STORE', 'no archive folder in the mailbox - it is created');
    try {
      const created = await this.api.createFolder(ARCHIVE_FOLDER_NAME);
      // Known to the tree AT ONCE: a batched run skips the per-batch reload, and the next batch must
      // find this folder, never create it again ("already exists").
      if (!this.folders.some((f) => f.id === created.id)) this.folders = [...this.folders, created];
      return created;
    } catch (err) {
      const failure = classifyMailFailure(err);
      Log.w('MAIL-STORE', `the archive folder was not created (${failure.kind})`);
      throw failure;
    }
  }

  /** Tells every {@link onActed} listener, each on its own: one that throws does not silence the rest. */
  private tellActed(op: MailActionOp, ids: readonly string[]): void {
    for (const listener of this.actedListeners) {
      try {
        listener(op, ids);
      } catch (err) {
        Log.w('MAIL-STORE', `an acted listener threw on ${op}`, err);
      }
    }
  }

  /** A reload answered while the folder read is out must not re-show the rows it cleared. */
  private keepFolderReadCleared(items: ConversationSummary[]): ConversationSummary[] {
    const cleared = this.clearedByFolderRead;
    if (!cleared) return items;
    return items.map((c) =>
      cleared.has(c.id) ? { ...c, unreadCount: 0, flags: { ...c.flags, unread: false } } : c
    );
  }

  /**
   * Re-reads every row listed so far from the server, in one search (the counts are its to say). A
   * success clears a stale `error` and prunes `selected` to the ids still listed (a row deleted
   * elsewhere). `background` is a live refresh no user asked for: its failure is a transport failure,
   * not an answer, so it is logged and the good list stays, with no alert under it.
   */
  private async reloadListed(background = false): Promise<void> {
    const generation = this.generation;
    try {
      const page = await this.api.conversations({
        folderId: this.currentFolderId,
        query: this.query,
        offset: 0,
        limit: Math.max(this.pageSize, this.conversations.length),
      });
      if (generation !== this.generation) return;
      this.conversations = this.keepFolderReadCleared(page.items);
      this.hasMore = page.hasMore;
      this.keepListCopy();
      this.error = null;
      const listed = page.items.map((c) => c.id);
      const kept = this.selected.filter((id) => listed.includes(id));
      if (kept.length !== this.selected.length) {
        Log.d('MAIL-STORE', `${this.selected.length - kept.length} selected row(s) left the list`);
        this.selected = kept;
      }
    } catch (err) {
      if (generation !== this.generation) return;
      const failure = classifyMailFailure(err);
      if (background) {
        Log.w('MAIL-STORE', `the live refresh failed (${failure.kind}) - the list stays as it is`);
        return;
      }
      this.error = failure;
      Log.w('MAIL-STORE', `the list did not reload (${failure.kind})`);
    }
  }

  /** What `op` certainly did to the listed rows (a row left, a flag), applied without a reload. */
  private applyLocally(op: MailActionOp, ids: readonly string[], folderId?: string): void {
    if (LEAVES_FOLDER.has(op) && !(op === 'move' && folderId === this.currentFolderId)) {
      this.conversations = this.conversations.filter((c) => !ids.includes(c.id));
      return;
    }
    this.conversations = this.conversations.map((c) => {
      if (!ids.includes(c.id)) return c;
      switch (op) {
        case 'flag':
          return { ...c, flags: { ...c.flags, flagged: true } };
        case 'unflag':
          return { ...c, flags: { ...c.flags, flagged: false } };
        // Owed only (`owe`): the server recounts once it applied them (`afterReplay`).
        case 'read':
          return { ...c, unreadCount: 0, flags: { ...c.flags, unread: false } };
        case 'unread':
          return { ...c, unreadCount: c.messageCount, flags: { ...c.flags, unread: true } };
        default:
          return c;
      }
    });
  }
}
