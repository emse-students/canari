import { Log } from '$lib/utils/Log';
import { mailClassOf } from './eligibility';
import { classifyMailFailure, type MailError } from './mailErrors';
import type { MailApi } from './mailApi';
import type { MailEligibility, MailSession, MailSessionState } from './mailSession';
import type { ConversationSummary, MailActionOp, MailConversation, MailFolder } from './mailTypes';
import { flattenFolders } from './zimbraParse';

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
 */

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
    private readonly pageSize: number = MAIL_PAGE_SIZE
  ) {
    this.sessionState = session.state;
    this.unsubscribe = session.onState((state) => {
      this.sessionState = state;
      if (state.kind === 'closed' || state.kind === 'signed_out') this.reset();
    });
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
    this.conversations = [];
    this.hasMore = false;
    this.loading = false;
    this.error = null;
    this.selected = [];
    this.foldersLoad = null;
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
    try {
      const folders = await this.api.folders();
      if (generation !== this.generation) {
        Log.d('MAIL-STORE', 'a folder tree for a store reset since was dropped');
        return false;
      }
      this.folders = folders;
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
   * `null` lists the whole mailbox (the "Suivis" view, a search everywhere).
   */
  async openFolder(folderId: string | null, query = ''): Promise<void> {
    Log.d(
      'MAIL-STORE',
      `open ${folderId === null ? 'the whole mailbox' : 'a folder'} (search: ${query.trim() ? 'yes' : 'no'})`
    );
    this.generation++;
    this.currentFolderId = folderId;
    this.opened = true;
    this.query = query;
    this.conversations = [];
    this.hasMore = false;
    this.selected = [];
    this.loading = false;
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
      const known = this.conversations.map((c) => c.id);
      // A conversation that moved up between two pages comes back in the next: kept once.
      this.conversations = [
        ...this.conversations,
        ...page.items.filter((c) => !known.includes(c.id)),
      ];
      this.hasMore = page.hasMore;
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

  /** Selects `id`, or unselects it. */
  toggle(id: string): void {
    this.selected = this.isSelected(id)
      ? this.selected.filter((s) => s !== id)
      : [...this.selected, id];
  }

  /** Selects every conversation listed. */
  selectAll(): void {
    this.selected = this.conversations.map((c) => c.id);
  }

  /** Clears the selection. */
  clearSelection(): void {
    this.selected = [];
  }

  /**
   * Applies `op` to `ids` (the selection by default) in ONE call, then updates the list - in place
   * where the result is certain (a row leaves, a flag), from the SERVER where it is a count (read,
   * unread: how many messages a conversation action touched is the server's to say) - and reloads the
   * folder counts. Nothing is applied to a store reset or re-listed while the call was out; the
   * {@link onActed} listeners are told either way, as the server did apply it. `folderId` is the
   * destination of a move. Rethrows the typed failure, and keeps it out of {@link error}: an action
   * is a press, and the screen that pressed it says it once.
   */
  async act(
    op: MailActionOp,
    ids: readonly string[] = this.selected,
    folderId?: string
  ): Promise<void> {
    const targets = [...ids];
    Log.d('MAIL-STORE', `act ${op} on ${targets.length}`);
    if (targets.length === 0) return;
    const generation = this.generation;
    try {
      await this.api.act('conversation', op, targets, {
        folderId,
        listedRole: this.currentFolder?.role ?? null,
      });
    } catch (err) {
      const failure = classifyMailFailure(err);
      Log.w('MAIL-STORE', `act ${op} failed (${failure.kind})`);
      throw failure;
    }
    this.tellActed(op, targets);
    if (generation !== this.generation) {
      Log.d('MAIL-STORE', `act ${op} answered for a list no longer shown - not applied`);
      return;
    }
    this.selected = this.selected.filter((id) => !targets.includes(id));
    if (op === 'read' || op === 'unread') await this.reloadListed();
    else this.applyLocally(op, targets, folderId);
    await this.refreshFolders();
  }

  /**
   * "Archiver": moves `ids` (the selection by default) to the archive folder, created at the root on
   * first use when the mailbox has none ({@link ARCHIVE_FOLDER_NAME}). Rethrows the typed failure,
   * as {@link act} does.
   */
  async archive(ids: readonly string[] = this.selected): Promise<void> {
    const targets = [...ids];
    if (targets.length === 0) return;
    const folder = await this.archiveFolder();
    await this.act('move', targets, folder.id);
  }

  /** The archive folder of the tree, or the one created now (the folder counts reload after). */
  private async archiveFolder(): Promise<MailFolder> {
    const existing = this.folders.find(isArchiveFolder);
    if (existing) return existing;
    Log.i('MAIL-STORE', 'no archive folder in the mailbox - it is created');
    try {
      return await this.api.createFolder(ARCHIVE_FOLDER_NAME);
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

  /** Re-reads every row listed so far from the server, in one search (the counts are its to say). */
  private async reloadListed(): Promise<void> {
    const generation = this.generation;
    try {
      const page = await this.api.conversations({
        folderId: this.currentFolderId,
        query: this.query,
        offset: 0,
        limit: Math.max(this.pageSize, this.conversations.length),
      });
      if (generation !== this.generation) return;
      this.conversations = page.items;
      this.hasMore = page.hasMore;
    } catch (err) {
      if (generation !== this.generation) return;
      this.error = classifyMailFailure(err);
      Log.w('MAIL-STORE', `the list did not reload (${this.error.kind})`);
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
        default:
          return c;
      }
    });
  }
}
