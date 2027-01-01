<script lang="ts">
  /**
   * THE MAIL TAB (docs/wiki/mail-client-transport.md#as-built---lot-3; mockups validated by the owner,
   * 2026-11-27).
   *
   * It renders what the session's state says: the sign-in (an address, prefilled when known, and a password), a closed or unavailable
   * account, or the mailbox. The mailbox is ONE column below `xl` - the list, the open conversation in
   * its place, the folders in a drawer, "Écrire" as a floating button - and THREE from `xl` up:
   * folders, list, conversation. The layout is chosen by the viewport (`overlayLayout`), not hidden
   * by a breakpoint, so the column that is not drawn is not mounted.
   *
   * Every action is ONE call for every id (`MailStore.act`, `MailStore.archive`), and its failure is
   * said in the reader's words (`mailErrorText`). An action that takes the open conversation out of
   * the folder closes it.
   *
   * WITHOUT THE NETWORK (decision 14): a mailbox whose password is remembered is drawn from the copy
   * kept on this device (`MailStore.deviceAccount`), with a line saying so; an action or a send made
   * then is owed (`mailOutbox.svelte.ts`) and said once. The outbox's owed and refused sends are listed
   * above the conversations: a refused one is taken back into the composer, or deleted.
   */
  import { onMount, tick, untrack } from 'svelte';
  import {
    Archive,
    CircleSlash,
    FolderInput,
    Inbox,
    Keyboard,
    LoaderCircle,
    Mail,
    MailX,
    Menu,
    OctagonAlert,
    Pencil,
    Plus,
    Search,
    ShieldCheck,
    Star,
    StarOff,
    Trash2,
    Wrench,
    X,
  } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import SearchRow from '$lib/components/search/SearchRow.svelte';
  import MenuList from '$lib/components/ui/MenuList.svelte';
  import type { MenuListSection } from '$lib/components/ui/menuList';
  import ModalOverlay from '$lib/components/shared/ModalOverlay.svelte';
  import { mailKeyAction, nextConversationId, shortcutTargets } from '$lib/mail/mailShortcuts';
  import { neighbourId } from '$lib/mail/mailSelection';
  import { moveDestination, undoPlan } from '$lib/mail/mailUndo';
  import type { MovedMessage } from '$lib/mail/mailMovedMessages';
  import type { MailRowMenuKey } from '$lib/mail/mailRowMenu';
  import MailActionBar from './MailActionBar.svelte';
  import { SELECT_ALL_KEY, selectionMenuSection } from '$lib/mail/mailSelectionMenu';
  import MailCompose from './MailCompose.svelte';
  import MailFolderList from './MailFolderList.svelte';
  import MailList from './MailList.svelte';
  import MailNotifPrompt from './MailNotifPrompt.svelte';
  import MailShortcutHelp from './MailShortcutHelp.svelte';
  import MailSignIn from './MailSignIn.svelte';
  import MailStatePanel from './MailStatePanel.svelte';
  import MailThread from './MailThread.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { MailClient } from '$lib/mail/mailClient.svelte';
  import { draftMessage, emptyMessage, forwardMessage, replyMessage } from '$lib/mail/mailCompose';
  import { adoptKeptCopy, RESUMED_KIND } from '$lib/mail/mailLocalDraft';
  import { retakenMessage, UNDO_SEND_MS, type OutboxEvent } from '$lib/mail/mailOutbox.svelte';
  import { createUndoSendPill } from '$lib/mail/undoSendPill';
  import { classifyMailFailure, type MailErrorKind } from '$lib/mail/mailErrors';
  import { mailErrorText, mailSendQueuedText } from '$lib/mail/mailErrorText';
  import { reactionMessage } from '$lib/mail/mailReactionSend';
  import { mailListQuery, type MailListFilter } from '$lib/mail/mailFormat';
  import { markMailScreenOpen } from '$lib/mail/mailScreenOpen.svelte';
  import { reaskUnmatchedMailSenders } from '$lib/mail/mailSenderFaces.svelte';
  import { mailSwipeSides, type MailSwipeAction } from '$lib/mail/mailGestures';
  import { mailSwipeSetting } from '$lib/mail/mailSwipeSetting.svelte';
  import { mailPreviewLines } from '$lib/mail/mailListDensity.svelte';
  import { isToggleOp, toggleUndoSteps, type ToggleOp } from '$lib/mail/mailToggleUndo';
  import {
    canEmpty,
    isArchiveFolder,
    type ActResult,
    type QueuedMoveUndo,
  } from '$lib/mail/mailStore.svelte';
  import { emptyConfirmText } from '$lib/mail/mailEmpty';
  import { wholeConfirmText } from '$lib/mail/mailWholeConfirm';
  import { goesInBatches } from '$lib/mail/mailWholeSelection';
  import type { MailMessage, MailActionOp, OutgoingMessage } from '$lib/mail/mailTypes';
  import {
    activeView,
    viewSearch,
    type MailComposeState,
    type MailUiAction,
    type MailView,
  } from '$lib/mail/mailView';
  import { flattenFolders } from '$lib/mail/zimbraParse';
  import { overlayLayout } from '$lib/stores/phoneViewport.svelte';
  import { startSchoolMailActivation } from '$lib/stores/auth';
  import MailSelectBanner from './MailSelectBanner.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { showToast, showUndoToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';

  interface Props {
    client: MailClient;
    /** The conversation open (the route's), or none. */
    conversationId: string | null;
    /** Opens a conversation, or goes back to the list (`null`). */
    onNavigate: (conversationId: string | null) => void;
    /** The folder drawer (narrow layout). */
    drawerOpen?: boolean;
    /** The composer, when open. */
    compose?: MailComposeState | null;
  }

  let {
    client,
    conversationId,
    onNavigate,
    drawerOpen = $bindable(false),
    compose = $bindable(null),
  }: Props = $props();

  const store = $derived(client.store);
  const session = $derived(store.sessionState);
  const wide = $derived(!overlayLayout());

  let address = $state<string | null>(null);
  let addressRead = $state(false);
  let view = $state<MailView | null>(null);
  /**
   * The search field's text while it is typed. The list's own search and filter live in the store
   * (`searchText`, `filter`) so a remount cannot part the field from the list; the field is drawn
   * from the store again whenever the store changes them.
   */
  let search = $state(untrack(() => client.store.searchText));
  const filter = $derived(store.filter);
  /**
   * Whether the header is the search field instead of the folder title (Gmail's shape, 2026-12-20).
   * It starts open when a search is already held (a remount, a held store), so the field never
   * disappears from under a filtered list; the magnifier and the "/" key open it, its close button
   * (or Escape) empties it and gives the title back.
   */
  let searchOpen = $state(untrack(() => client.store.searchText !== ''));
  /** Whether the field takes the focus as it mounts: only when the reader opened it (never a remount or the end of a selection). */
  let focusSearchOnOpen = $state(false);
  /** The ids a "Plus d'actions" or "Déplacer vers" sheet acts on, and whether they are flagged. */
  let sheet = $state<{
    kind: 'more' | 'move';
    ids: string[];
    flagged: boolean;
    selection?: boolean;
  } | null>(null);
  /** The keyboard shortcuts sheet ("?"). */
  let helpOpen = $state(false);
  /** The thread drawn, so R, A and F answer its newest message. */
  let thread = $state<ReturnType<typeof MailThread> | null>(null);
  /** "Se reconnecter" pressed on a closed or unavailable account: the sign-in form is drawn. */
  let signInAsked = $state(false);
  /** The composer drawn, so every way of closing it goes through its own `close` (the draft). */
  let composer = $state<ReturnType<typeof MailCompose> | null>(null);

  $effect(() => {
    const c = client;
    untrack(() => {
      addressRead = false;
      void c.ownAddress().then((a) => {
        address = a;
        addressRead = true;
      });
    });
  });

  /** The mailbox drawn: the session's, or the device copy's while the network is gone. */
  const account = $derived(session.kind === 'ready' ? session.account : store.deviceAccount);
  const outbox = $derived(client.outbox);
  const owedSends = $derived(outbox.items.filter((i) => i.kind === 'send' && !i.held).length);
  /** The sends and actions held for the reader (refused, or uncertain), each with its way out. */
  const heldItems = $derived(outbox.items.filter((i) => i.held));

  /** What a drain did to an item nobody waits on: said once. */
  function onOutboxEvent(event: OutboxEvent) {
    switch (event.kind) {
      case 'sent':
        showToast(m.mail_outbox_sent_toast(), 'info');
        break;
      case 'send_held':
        showToast(
          event.hold.verdict === 'uncertain'
            ? m.mail_outbox_uncertain_toast()
            : m.mail_outbox_refused_toast({ reason: mailErrorText(event.hold.failure) })
        );
        break;
      case 'act_held':
        showToast(
          event.hold.verdict === 'uncertain'
            ? m.mail_outbox_act_uncertain()
            : m.mail_outbox_act_refused({ reason: mailErrorText(event.hold.failure) })
        );
        break;
      case 'acts_settled':
        break;
    }
  }

  // The open Mail tab: the live list follows the watch while this is mounted.
  onMount(() => {
    // A mailbox visit re-asks the senders that showed no Canari face: a member may have joined since.
    reaskUnmatchedMailSenders('mail screen opened');
    return markMailScreenOpen();
  });

  onMount(() => {
    void client.outbox.refresh();
    return client.outbox.onEvent(onOutboxEvent);
  });

  /**
   * "Reprendre": a refused send opens in the composer (`retakenMessage`: its own suid, its expired
   * uploads dropped and said), kept in the outbox until the server holds it.
   */
  async function retake(slot: string, failure: MailErrorKind) {
    const kept = await client.outbox.message(slot);
    if (!kept) return;
    Log.d('MAIL-UI', 'a refused send is taken back into the composer');
    const { message, dropped } = retakenMessage(kept, failure);
    if (dropped > 0) {
      Log.i('MAIL-UI', `${dropped} expired upload(s) dropped from a retaken send`);
      showToast(m.mail_outbox_upload_dropped({ count: dropped }));
    }
    compose = {
      initial: message,
      title: m.mail_compose_new(),
      kind: message.origin ? message.origin.kind : 'new',
      retakenSlot: slot,
    };
  }

  /** "Envoyé · Annuler": the pill of a send inside its undo window, ended with this screen. */
  const undoPill = createUndoSendPill({
    cancelSend: (slot) => client.outbox.cancelSend(slot),
    restore: (message) => {
      compose = {
        initial: message,
        title: m.mail_compose_new(),
        kind: message.origin ? message.origin.kind : 'new',
        keep: true,
      };
      void refresh();
    },
  });
  onMount(() => () => undoPill.leave());

  /**
   * "Renvoyer" on an uncertain send (owed again under the same suid, the reader having checked), or
   * "Réessayer" on an uncertain action.
   */
  async function resend(slot: string) {
    Log.d('MAIL-UI', 'an uncertain send is sent again by the reader');
    try {
      await client.outbox.resend(slot);
    } catch (err) {
      showToast(mailErrorText(classifyMailFailure(err).kind));
    }
  }

  /** The mailbox the composer writes from: its kept drafts are this mailbox's alone. */
  const composeMailbox = $derived(account?.address ?? address ?? '');
  const self = $derived(account ? [account.address, ...account.aliases] : []);
  const folders = $derived(store.folders);
  const currentFolder = $derived(store.currentFolder);
  const inArchive = $derived(currentFolder !== null && isArchiveFolder(currentFolder));
  const sides = $derived(
    mailSwipeSides(inArchive, mailSwipeSetting(client.userId), currentFolder?.role === 'trash')
  );
  const selecting = $derived(store.selected.length > 0);

  /** The open list's title: the folder's name in the reader's words, or "Suivis". */
  const listTitle = $derived.by(() => {
    if (view?.kind === 'flagged') return m.mail_folder_flagged();
    const folder = currentFolder;
    if (!folder) return m.mail_title();
    switch (folder.role) {
      case 'inbox':
        return m.mail_folder_inbox();
      case 'sent':
        return m.mail_folder_sent();
      case 'drafts':
        return m.mail_folder_drafts();
      case 'junk':
        return m.mail_folder_junk();
      case 'trash':
        return m.mail_folder_trash();
      default:
        return isArchiveFolder(folder) ? m.mail_folder_archive() : folder.name;
    }
  });

  $effect(() => {
    const listed = store.searchText;
    untrack(() => {
      if (search !== listed)
        Log.d('MAIL-UI', 'the search field follows the list it is parted from');
      search = listed;
    });
  });

  /** Lists `next` with the search and filter given (the store's own by default). */
  async function openView(
    next: MailView,
    words = store.searchText,
    picked: MailListFilter = store.filter
  ) {
    view = next;
    let scope: { folderId: string | null; query: string };
    try {
      scope = viewSearch(next, mailListQuery(words, picked));
    } catch (err) {
      // A search the mailbox cannot run (unbalanced parentheses): said, and the list stays as it is.
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `the search was refused (${kind})`);
      showToast(mailErrorText(kind));
      return;
    }
    await store.openFolder(scope.folderId, scope.query, { search: words, filter: picked });
  }

  /**
   * The mailbox just opened (a sign-in, a resume): folders, then the inbox. The tree is the one the
   * badge's warm-up already loaded, or is loading (`ensureFolders`) - asked once, not twice.
   */
  async function openMailbox() {
    Log.d('MAIL-UI', 'mailbox opened - folders and inbox');
    await store.ensureFolders();
    const inbox = store.folders.find((f) => f.role === 'inbox');
    if (inbox) await openView({ kind: 'folder', folderId: inbox.id });
  }

  $effect(() => {
    if (session.kind !== 'ready' && !store.deviceAccount) return;
    untrack(() => {
      signInAsked = false;
      if (!store.opened) void openMailbox();
    });
  });

  async function refresh() {
    // Shown from the device copy: a refresh is the mailbox trying to open (it re-lists once ready).
    if (store.offline) {
      await client.warmUp();
      return;
    }
    // A refresh over a failure is a retry: it starts on a new connection (`restartConnection`).
    if (store.error) client.session.restartConnection('a retry after a failure');
    await store.refreshFolders();
    const current = activeView(view, store.currentFolderId, store.query);
    if (current) await openView(current);
  }

  function selectView(next: MailView) {
    drawerOpen = false;
    store.clearSelection();
    if (conversationId) onNavigate(null);
    // A new folder or view starts without the search of the last one (the field is emptied with it).
    Log.d('MAIL-UI', 'a view is picked: the search and the filter start over');
    // Explicit: unsubmitted text leaves the store's '' unchanged, so the sync effect would not fire.
    search = '';
    // A folder switch gives the title back, like the close button.
    searchOpen = false;
    focusSearchOnOpen = false;
    void openView(next, '', 'all');
  }

  function onQuery(nextSearch: string, nextFilter: MailListFilter) {
    // Explicit for the same reason as `selectView`: the field takes what the list is searched with.
    search = nextSearch;
    // The store's folder when this screen did not open the list itself (a chip did nothing then).
    const current = activeView(view, store.currentFolderId, store.query);
    Log.d('MAIL-UI', `the list is searched again (words: ${nextSearch.trim() ? 'yes' : 'no'})`);
    if (current) void openView(current, nextSearch, nextFilter);
  }

  /**
   * "Vider la corbeille" / "Vider le spam": asked first (it deletes for good), then ONE request for
   * the whole folder (`MailStore.emptyFolder`); a refusal is said. Closes the open conversation when
   * it was in the folder.
   */
  async function emptyFolder() {
    const folder = currentFolder;
    if (!folder || !canEmpty(folder)) {
      Log.d('MAIL-UI', 'empty the folder: not emptiable - nothing asked');
      return;
    }
    const trash = folder.role === 'trash';
    Log.d('MAIL-UI', `empty the ${trash ? 'trash' : 'spam'}: asked`);
    const confirmed = await showConfirm(emptyConfirmText(folder), {
      danger: true,
      confirmLabel: m.mail_empty_confirm_label(),
    });
    if (!confirmed) {
      Log.d('MAIL-UI', 'empty the folder: declined');
      return;
    }
    const listed = store.conversations.map((c) => c.id);
    try {
      if (await store.emptyFolder(folder.id)) {
        showToast(trash ? m.mail_emptied_trash() : m.mail_emptied_junk(), 'info');
        if (conversationId && listed.includes(conversationId)) onNavigate(null);
      }
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `empty the folder failed (${kind})`);
      showToast(mailErrorText(kind));
    }
  }

  /** The list's "Vider ..." button: Trash and Junk only, never the Suivis view nor without the network. */
  const emptyAction = $derived(
    currentFolder && canEmpty(currentFolder) && view?.kind !== 'flagged' && !store.offline
      ? {
          label: currentFolder.role === 'trash' ? m.mail_empty_trash() : m.mail_empty_junk(),
          onEmpty: () => void emptyFolder(),
        }
      : undefined
  );

  /** "Tout marquer comme lu": the whole folder listed, in one request; a failure is said. */
  async function markAllRead() {
    Log.d('MAIL-UI', 'mark all read');
    try {
      await store.markFolderRead();
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `mark all read failed (${kind})`);
      showToast(mailErrorText(kind));
    }
  }

  /**
   * A conversation action that may take the open mail out of the list (trash, archive): applied by
   * the shared `apply`, then the NEXT mail opens when the open one left - the Delete key and the E
   * key both end here, as the buttons do.
   */
  async function applyAndAdvance(action: MailUiAction, ids: string[]) {
    const open = conversationId;
    const next = nextConversationId(
      store.conversations.map((c) => c.id),
      ids
    );
    await apply(action, ids);
    if (
      open &&
      ids.includes(open) &&
      next &&
      !store.conversations.some((c) => ids.includes(c.id))
    ) {
      onNavigate(next);
    }
  }

  /** Opens the header's search field (it focuses itself as it mounts), or focuses it when open (the magnifier and the "/" key). */
  function focusSearch() {
    if (!searchOpen) {
      Log.d('MAIL-UI', 'the header becomes the search field');
      focusSearchOnOpen = true;
      searchOpen = true;
      // The field has taken the focus once it is drawn; a later redraw (a selection ending) must not.
      void tick().then(() => (focusSearchOnOpen = false));
      return;
    }
    document.getElementById('mail-search')?.focus();
  }

  /** Submits the header's field: the list is searched with the words typed and the filter held. */
  function submitSearch(event: SubmitEvent) {
    event.preventDefault();
    onQuery(search, filter);
  }

  /** The field emptied (the native clear button, or the text deleted): the list is not left filtered. */
  function clearedSearch() {
    if (search.trim() !== '' || store.searchText === '') return;
    Log.d('MAIL-UI', 'the search field was emptied: the list is listed without it');
    onQuery('', filter);
  }

  /** Gives the header its title back; a search still held is dropped, so no hidden filter remains. */
  function closeSearch() {
    Log.d('MAIL-UI', 'the search field is closed');
    searchOpen = false;
    focusSearchOnOpen = false;
    // Typed but never submitted: the list holds no search, so nothing is listed again.
    if (store.searchText !== '') onQuery('', filter);
    else search = '';
  }

  /**
   * The keyboard (wide layout only): `mailKeyAction` says what a key asks - nothing in a field, a
   * dialog or a menu - and this runs the SAME handlers as the buttons, never a second path. Ignored
   * while the composer or a sheet is open.
   */
  function onKey(event: KeyboardEvent) {
    if (!wide || compose || composer || sheet || helpOpen) return;
    const action = mailKeyAction(event);
    if (!action) return;
    const ids = shortcutTargets({ selected: store.selected, openId: conversationId });
    Log.d('MAIL-UI', `key ${action} (${ids.length} target(s))`);
    switch (action) {
      case 'select_all':
        event.preventDefault();
        if (refuseDuringRun('select all')) return;
        store.selectAll();
        return;
      case 'escape':
        if (selecting && refuseDuringRun('clear the selection')) return;
        if (selecting) store.clearSelection();
        else if (conversationId) onNavigate(null);
        else return;
        event.preventDefault();
        return;
      case 'trash':
        if (ids.length === 0) return;
        if (currentFolder?.role === 'trash') {
          Log.d('MAIL-UI', 'delete key in the trash: nothing (no permanent delete by key)');
          return;
        }
        event.preventDefault();
        void applyAndAdvance('trash', ids);
        return;
      case 'archive':
        if (ids.length === 0 || inArchive) return;
        event.preventDefault();
        void applyAndAdvance('archive', ids);
        return;
      case 'unread':
      case 'read':
        if (ids.length === 0) return;
        event.preventDefault();
        void apply(action, ids);
        return;
      case 'reply':
      case 'reply_all':
      case 'forward':
        if (!conversationId) return;
        event.preventDefault();
        thread?.composeNewest(action);
        return;
      case 'compose':
        event.preventDefault();
        openCompose('new');
        return;
      case 'search':
        event.preventDefault();
        focusSearch();
        return;
      case 'next':
      case 'previous': {
        const target = neighbourId(
          store.conversations.map((c) => c.id),
          conversationId,
          action === 'next' ? 1 : -1
        );
        // A draft has no thread to show: the arrows do not walk the Drafts folder.
        if (!target || target === conversationId || inDrafts) return;
        event.preventDefault();
        onNavigate(target);
        return;
      }
      case 'help':
        event.preventDefault();
        helpOpen = true;
        return;
    }
  }

  /** The actions that take a conversation out of the list it was opened from. */
  const LEAVES: ReadonlySet<MailUiAction> = new Set([
    'archive',
    'trash',
    'spam',
    'not_spam',
    'delete',
  ]);

  /** Applies `action` to `ids` in ONE call; says a failure; closes the conversation if it left. */
  async function apply(action: MailUiAction, ids: string[], opts: { toggleUndo?: boolean } = {}) {
    if (refuseDuringRun(`action ${action}`)) return;
    if (action === 'move') {
      sheet = { kind: 'move', ids, flagged: false };
      return;
    }
    if (action === 'unarchive') {
      // "Remettre dans la boite de reception": a move to the inbox, through the shared move path.
      const inbox = folders.find((f) => f.role === 'inbox');
      if (!inbox) {
        Log.w('MAIL-UI', 'unarchive: no inbox in the folder tree');
        showToast(mailErrorText('internal'));
        return;
      }
      await moveTo(inbox.id, ids);
      return;
    }
    sheet = null;
    Log.d('MAIL-UI', `action ${action} on ${ids.length}`);
    if (isWholeTarget(ids)) {
      await applyWhole(action, ids);
      return;
    }
    const listedFolderId = store.currentFolderId;
    const moved = await messagesBefore(action, ids, listedFolderId);
    // A swipe's toggle is undoable: the messages are read BEFORE it, so the undo restores exactly them.
    const toggle = opts.toggleUndo && isToggleOp(action) ? action : null;
    const before = toggle ? await store.messageStates(ids) : null;
    try {
      const result =
        action === 'archive'
          ? await store.archiveSlotted(ids)
          : await store.actSlotted(action as MailActionOp, ids, spamDestination(action));
      settleMove(action, result, { listedFolderId, moved, ids });
      if (toggle) offerToggleUndo(toggle, ids, before);
      if (conversationId && ids.includes(conversationId) && LEAVES.has(action)) onNavigate(null);
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `action ${action} failed (${kind})`);
      showToast(mailErrorText(kind));
    }
  }

  /**
   * A batched run is going: a press (button, shortcut, sheet) is refused, never queued behind it. The
   * run shrinks the selection after each batch, so a press now would send what is left in ONE request.
   */
  function refuseDuringRun(what: string): boolean {
    if (store.wholeProgress === null) return false;
    Log.d('MAIL-UI', `${what} refused: a batched run is going`);
    return true;
  }

  /**
   * Whether `ids` goes out in batches, with the count confirmed when destructive: the WHOLE folder
   * selection (the mode), or ANY selection larger than a batch - SIZE decides, so a retry of the ids
   * that failed (no longer the "whole" mode, the run shrank the selection) is batched and confirmed too.
   */
  function isWholeTarget(ids: readonly string[]): boolean {
    return goesInBatches(ids.length, store.wholeSelected && ids.length === store.wholeTotal);
  }

  /**
   * A bulk action on the whole folder / search: confirmed when destructive (the dialog names N),
   * then run in server-sized batches (`store.actWhole`) through the SAME `act` / `archive` the
   * buttons use. A failed batch is counted and said; the rest go on. No undo is offered (N messages
   * would have to be read first).
   */
  async function applyWhole(action: MailUiAction, ids: string[], folderId?: string) {
    const count = ids.length;
    Log.d('MAIL-UI', `whole-folder action ${action} on ${count}`);
    const confirmText = wholeConfirmText(action, count);
    if (confirmText !== null) {
      const confirmed = await showConfirm(confirmText, {
        danger: true,
        confirmLabel: m.mail_select_whole_confirm_label(),
      });
      if (!confirmed) {
        Log.d('MAIL-UI', `whole-folder ${action}: declined`);
        return;
      }
    }
    const outcome = await store.actWhole((batch) =>
      action === 'archive'
        ? store.archive(batch)
        : store.act(action as MailActionOp, batch, folderId ?? spamDestination(action))
    );
    const failed = outcome.failed.reduce((n, f) => n + f.ids.length, 0);
    Log.d('MAIL-UI', `whole-folder ${action}: ${outcome.done.length} done, ${failed} failed`);
    if (outcome.stopped !== null) {
      // What stopped it, and how many stay selected (the failed batch and the ones never sent).
      const left = failed + outcome.notAttempted.length;
      showToast(
        m.mail_select_whole_stopped({ count: left, reason: mailErrorText(outcome.stopped) })
      );
      Log.w(
        'MAIL-UI',
        `whole-folder ${action}: stopped (${outcome.stopped}), ${left} stay selected`
      );
    } else if (failed > 0) {
      showToast(m.mail_select_whole_partial({ count: failed }));
      Log.w('MAIL-UI', `whole-folder ${action}: ${outcome.failed.length} batch(es) failed`);
    }
    if (conversationId && outcome.done.includes(conversationId) && LEAVES.has(action)) {
      onNavigate(null);
    }
  }

  /** "Select all N": counts the folder's conversations from the server, says a failure. */
  async function selectWhole() {
    try {
      await store.selectWhole();
    } catch (err) {
      showToast(mailErrorText(classifyMailFailure(err).kind));
    }
  }

  /** What the toast after a move says, by the action that moved. */
  const UNDO_TEXT: Partial<Record<MailUiAction, () => string>> = {
    archive: m.mail_undo_archived,
    trash: m.mail_undo_trashed,
    spam: m.mail_undo_spam,
    not_spam: m.mail_undo_not_spam,
    move: m.mail_undo_moved,
  };

  /**
   * After a move the server answered: an "Annuler" toast (`undoPlan` says whether one is offered).
   * The move was NOT held back for it - the undo is a second, inverse move through the same queue.
   */
  function offerUndo(
    action: MailUiAction,
    listedFolderId: string | null,
    moveTo: string | undefined,
    moved: MovedMessage[] | null
  ) {
    const plan = undoPlan(action, listedFolderId, folders, moveTo);
    const text = UNDO_TEXT[action];
    if (!plan || !text || !moved || moved.length === 0) {
      Log.d('MAIL-UI', `no undo offered after ${action}`);
      return;
    }
    showUndoToast(text(), () => void undo(moved));
  }

  /**
   * After a move, ONE notice: the undo pill, whether the server answered it or it is only OWED
   * (offline, or queued after a transport failure). A "queued" notice is never shown first and
   * replaced: the pill says "moved" and cancelling it cancels the owed entry (`undoQueuedMove`).
   * Only a move that cannot be undone at all (an owed one from the "Suivis" view, with no origin
   * known) says it is queued.
   */
  function settleMove(
    action: MailUiAction,
    result: ActResult,
    ctx: { listedFolderId: string | null; moved: MovedMessage[] | null; ids: string[] },
    moveToFolder?: string
  ) {
    if (result.outcome === 'applied' || result.slot === null) {
      offerUndo(action, ctx.listedFolderId, moveToFolder, ctx.moved);
      return;
    }
    const plan = undoPlan(action, ctx.listedFolderId, folders, moveToFolder);
    const text = UNDO_TEXT[action];
    const known = ctx.listedFolderId !== null || (ctx.moved?.length ?? 0) > 0;
    if (!plan || !text || !known) {
      Log.d('MAIL-UI', `${action} is owed and cannot be undone - it is said queued`);
      showToast(m.mail_action_queued(), 'info');
      return;
    }
    const undo: QueuedMoveUndo = {
      slot: result.slot,
      ids: ctx.ids,
      origin: ctx.listedFolderId,
      destinationRole:
        flattenFolders(folders).find((f) => f.id === plan.fromFolderId)?.role ?? null,
      moved: ctx.moved,
    };
    Log.d('MAIL-UI', `${action} is owed - its undo pill cancels the owed entry`);
    showUndoToast(text(), () => void undoQueued(undo));
  }

  /** "Annuler" after a move that was only owed, said when it fails. */
  async function undoQueued(undo: QueuedMoveUndo) {
    Log.d('MAIL-UI', `undo an owed move of ${undo.ids.length} conversations`);
    try {
      if ((await store.undoQueuedMove(undo)) === 'queued')
        showToast(m.mail_action_queued(), 'info');
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `the owed move's undo failed (${kind})`);
      showToast(mailErrorText(kind));
    }
  }

  /** What the pill after a swipe's toggle says. */
  const TOGGLE_UNDO_TEXT: Record<ToggleOp, () => string> = {
    read: m.mail_undo_read,
    unread: m.mail_undo_unread,
    flag: m.mail_undo_flagged,
    unflag: m.mail_undo_unflagged,
  };

  /** After a swipe's toggle: an "Annuler" pill that puts back exactly what the toggle changed. */
  function offerToggleUndo(
    action: ToggleOp,
    ids: string[],
    before: Parameters<typeof toggleUndoSteps>[2]
  ) {
    const steps = toggleUndoSteps(action, ids, before);
    if (steps.length === 0) {
      Log.d('MAIL-UI', `no undo offered after ${action}: nothing changed`);
      return;
    }
    showUndoToast(TOGGLE_UNDO_TEXT[action](), () => void undoToggle(steps));
  }

  /** "Annuler" after a toggle, said when it fails. */
  async function undoToggle(steps: Parameters<typeof store.undoToggle>[0]) {
    Log.d('MAIL-UI', `undo a toggle: ${steps.length} step(s)`);
    try {
      if ((await store.undoToggle(steps)) === 'queued') showToast(m.mail_action_queued(), 'info');
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `the toggle undo failed (${kind})`);
      showToast(mailErrorText(kind));
    }
  }

  /**
   * The messages `action` is about to move, read BEFORE it (an undo moves exactly these back, never
   * the whole conversation: a message trashed earlier stays in the Trash). `null` when the action
   * moves nothing, the view has no single origin, or they could not be read - no undo then.
   */
  function messagesBefore(
    action: MailUiAction,
    ids: string[],
    listedFolderId: string | null,
    moveTo?: string
  ): Promise<MovedMessage[] | null> {
    if (!UNDO_TEXT[action]) return Promise.resolve(null);
    return store.messagesToMove(ids, undefined, moveDestination(action, folders, moveTo));
  }

  /** "Annuler": the inverse move of exactly the messages that moved, said when it fails. */
  async function undo(moved: MovedMessage[]) {
    Log.d('MAIL-UI', `undo a move of ${moved.length} messages`);
    try {
      if ((await store.undoMove(moved)) === 'queued') {
        showToast(m.mail_action_queued(), 'info');
      }
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `the undo failed (${kind})`);
      showToast(mailErrorText(kind));
    }
  }

  /** "Pas indésirable" moves back to the inbox. */
  function spamDestination(action: MailUiAction): string | undefined {
    return action === 'not_spam' ? folders.find((f) => f.role === 'inbox')?.id : undefined;
  }

  async function moveTo(folderId: string, given?: string[]) {
    const ids = given ?? sheet?.ids ?? [];
    sheet = null;
    Log.d('MAIL-UI', `move ${ids.length} to ${folderId}`);
    if (refuseDuringRun('move')) return;
    if (isWholeTarget(ids)) {
      await applyWhole('move', ids, folderId);
      return;
    }
    const listedFolderId = store.currentFolderId;
    const moved = await messagesBefore('move', ids, listedFolderId, folderId);
    try {
      const result = await store.actSlotted('move', ids, folderId);
      settleMove('move', result, { listedFolderId, moved, ids }, folderId);
      if (conversationId && ids.includes(conversationId)) onNavigate(null);
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `the move failed (${kind})`);
      showToast(mailErrorText(kind));
    }
  }

  /** The action that flips a row's read state: the SAME one the action bar presses. */
  function readToggle(id: string): MailUiAction {
    const row = store.conversations.find((c) => c.id === id);
    return row && (row.unreadCount > 0 || row.flags.unread) ? 'read' : 'unread';
  }

  /** A swipe or a row-menu pick: the shared `apply`, never a second path. */
  function swiped(action: MailSwipeAction, id: string) {
    Log.d('MAIL-UI', `swipe action ${action}`);
    // Every swipe is undoable: a move offers its pill through `offerUndo`, a toggle through `toggleUndo`.
    switch (action) {
      case 'toggle_read':
        void apply(readToggle(id), [id], { toggleUndo: true });
        break;
      case 'toggle_flag':
        void apply(flagToggle(id), [id], { toggleUndo: true });
        break;
      case 'restore':
        // The Trash's way back, the same move as "unarchive" (to the inbox).
        void apply('unarchive', [id]);
        break;
      default:
        void apply(action, [id]);
    }
  }

  /** The action that flips a row's star: the SAME one the row's star presses. */
  function flagToggle(id: string): MailUiAction {
    const row = store.conversations.find((c) => c.id === id);
    return row?.flags.flagged ? 'unflag' : 'flag';
  }

  /** An entry of a row's menu, or the star of a row: `open`, or the shared `apply`. */
  function rowAction(key: MailRowMenuKey, id: string) {
    Log.d('MAIL-UI', `row action ${key}`);
    if (key === 'open') void openRow(id);
    else void apply(key, [id]);
  }

  /** The Drafts folder is listed: a row is a draft to resume, not a conversation to read. */
  const inDrafts = $derived(currentFolder?.role === 'drafts');
  /** A draft is being read from the server: a second press waits, it does not open a second composer. */
  let resuming = false;

  /** A press on a row: the conversation opens, or, in the Drafts folder, the draft reopens in the composer. */
  async function openRow(id: string) {
    if (!inDrafts) {
      onNavigate(id);
      return;
    }
    if (resuming) {
      Log.d('MAIL-UI', 'a draft is already being reopened');
      return;
    }
    resuming = true;
    Log.d('MAIL-UI', 'reopening a draft in the composer');
    try {
      const listed = store.currentFolderId;
      const held = (await client.api.conversation(id)).messages
        .filter((x) => x.folderId === listed)
        .sort((a, b) => b.date - a.date);
      // A conversation can hold several drafts: the NEWEST is the one resumed, never the first listed.
      const draft = held[0];
      if (held.length > 1) {
        Log.w('MAIL-UI', `the conversation holds ${held.length} drafts - the newest is reopened`);
      }
      if (!draft) {
        Log.w('MAIL-UI', 'the conversation listed in Drafts holds no draft - not reopened');
        showToast(m.mail_draft_resume_failed());
        return;
      }
      const initial = draftMessage(draft);
      if (composeMailbox) await adoptKeptCopy(client.draftStore(composeMailbox), initial);
      compose = {
        initial,
        title: m.mail_draft_label(),
        kind: RESUMED_KIND,
        keep: true,
        basedDate: draft.date,
        keptFiles: draft.attachments,
      };
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-UI', `a draft could not be reopened (${kind})`);
      showToast(mailErrorText(kind));
    } finally {
      resuming = false;
    }
  }

  function openCompose(kind: 'new' | 'reply' | 'reply_all' | 'forward', original?: MailMessage) {
    Log.d('MAIL-UI', `compose ${kind}`);
    const initial =
      kind === 'new' || !original
        ? emptyMessage()
        : kind === 'forward'
          ? forwardMessage(original)
          : replyMessage(original, kind, account ?? { address: '', aliases: [] });
    const title =
      kind === 'new'
        ? m.mail_compose_new()
        : kind === 'forward'
          ? m.mail_forward()
          : kind === 'reply_all'
            ? m.mail_reply_all()
            : m.mail_reply();
    compose = { initial, title, kind };
  }

  /** A new message prefilled from a `mailto:` link of a mail (`mailtoMessage`). */
  function openComposeWith(initial: OutgoingMessage) {
    Log.d('MAIL-UI', 'compose from a mailto link');
    compose = { initial, title: m.mail_compose_new() };
  }

  /**
   * An emoji reaction to `original`: sent to its sender only, through the outbox and the same undo
   * window as a mail ("Envoye · Annuler" cancels it, nothing is kept).
   */
  async function react(original: MailMessage, emoji: string) {
    Log.d('MAIL-UI', 'a reaction is sent');
    const mine = account;
    if (!mine) {
      Log.w('MAIL-UI', 'ERROR: a reaction without a signed-in account - not sent');
      return;
    }
    const outgoing = reactionMessage(original, emoji, {
      self: mine,
      fallback: (name, e) => m.mail_reaction_fallback({ name, emoji: e }),
      now: Date.now(),
      uid: crypto.randomUUID(),
    });
    // Not offered (reactionMessage said why in the log): the button is hidden for it, so this is a race.
    if (!outgoing) return;
    try {
      const outcome = await client.outbox.send(outgoing, { undoWindowMs: UNDO_SEND_MS });
      if (outcome.kind === 'undoable') undoPill.announce(outcome.slot);
      else if (outcome.kind === 'sent') showToast(m.mail_sent(), 'info');
      else if (outcome.kind === 'queued') showToast(mailSendQueuedText(outcome.cause), 'info');
      else if (outcome.kind === 'duplicate') {
        Log.d('MAIL-UI', `the same reaction is already ${outcome.already}`);
        showToast(
          outcome.already === 'sent'
            ? m.mail_reaction_already_sent()
            : m.mail_reaction_on_its_way(),
          'info'
        );
      } else showToast(m.mail_outbox_uncertain_toast());
    } catch (err) {
      Log.w('MAIL-UI', `ERROR: a reaction was refused: ${classifyMailFailure(err).kind}`);
      showToast(mailErrorText(classifyMailFailure(err).kind));
    }
  }

  async function signIn(mailbox: string, password: string, remember: boolean) {
    await client.session.signIn(mailbox, password, remember);
  }

  /**
   * After the relay refused the account (4005): lot 1's re-run of the MiConnect sign-in, which
   * writes the account's mail class and comes back here. It leaves the page.
   */
  async function activate() {
    await startSchoolMailActivation('/mail');
  }

  async function retryUnavailable() {
    try {
      if (!(await client.session.resume())) signInAsked = true;
    } catch (err) {
      showToast(mailErrorText(classifyMailFailure(err).kind));
    }
  }

  const sheetSections = $derived.by((): MenuListSection[] => {
    if (!sheet) return [];
    const junk = currentFolder?.role === 'junk';
    const trash = currentFolder?.role === 'trash';
    return [
      ...(sheet.selection
        ? [selectionMenuSection({ allSelected: store.allSelected, anyUnread: anySelectedUnread })]
        : []),
      {
        items: [
          { key: 'move', label: m.mail_action_move(), Icon: FolderInput },
          sheet.flagged
            ? { key: 'unflag', label: m.mail_action_unflag(), Icon: StarOff }
            : { key: 'flag', label: m.mail_action_flag(), Icon: Star },
          junk
            ? { key: 'not_spam', label: m.mail_action_not_spam(), Icon: ShieldCheck }
            : { key: 'spam', label: m.mail_action_spam(), Icon: OctagonAlert },
          ...(trash
            ? [{ key: 'delete', label: m.mail_action_delete(), Icon: CircleSlash, danger: true }]
            : []),
        ],
      },
    ];
  });

  const moveSections = $derived.by((): MenuListSection[] => [
    {
      items: flattenFolders(folders)
        .filter((f) => f.id !== store.currentFolderId && f.role !== 'drafts' && f.role !== 'sent')
        .map((f) => ({
          key: f.id,
          label:
            f.role === 'inbox'
              ? m.mail_folder_inbox()
              : f.role === 'junk'
                ? m.mail_folder_junk()
                : f.role === 'trash'
                  ? m.mail_folder_trash()
                  : isArchiveFolder(f)
                    ? m.mail_folder_archive()
                    : f.name,
          Icon:
            f.role === 'inbox'
              ? Inbox
              : f.role === 'trash'
                ? Trash2
                : isArchiveFolder(f)
                  ? Archive
                  : Mail,
        })),
    },
  ]);

  const anySelectedUnread = $derived(
    store.conversations.some((c) => store.selected.includes(c.id) && c.unreadCount > 0)
  );
</script>

<svelte:window onkeydown={onKey} />

{#snippet folderColumn()}
  {#if account}
    <MailFolderList
      {folders}
      {view}
      {account}
      onSelect={selectView}
      failed={store.error !== null}
    />
  {/if}
{/snippet}

{#snippet listColumn()}
  {#if selecting}
    <MailActionBar
      mode="selection"
      count={store.selected.length}
      anyUnread={anySelectedUnread}
      busy={store.wholeProgress !== null}
      canArchive={!inArchive}
      onBack={() => store.clearSelection()}
      onAction={(action) => void apply(action, [...store.selected])}
      onMore={() =>
        (sheet = { kind: 'more', ids: [...store.selected], flagged: false, selection: true })
      }
    />
    <MailSelectBanner
      offerWhole={store.canSelectWhole}
      wholeTotal={store.wholeSelected ? store.wholeTotal : null}
      reading={store.wholeReading}
      progress={store.wholeProgress}
      loaded={store.conversations.length}
      folderName={listTitle}
      onSelectWhole={() => void selectWhole()}
      onCancel={() => store.clearSelection()}
    />
  {:else}
    <header class="flex items-center gap-2 {wide ? 'px-4 py-3' : 'min-h-12 px-3 py-2'}">
      {#if searchOpen}
        <!-- THE HEADER IS THE FIELD (Gmail, 2026-12-20): the shared `SearchRow`, a close button
             before it, the field filling the title's place. -->
        <form role="search" class="min-w-0 flex-1" onsubmit={submitSearch}>
          <SearchRow
            bind:value={search}
            placeholder={m.mail_search_placeholder()}
            id="mail-search"
            class="!p-0"
            focusOnOpen={focusSearchOnOpen}
            oninput={clearedSearch}
            onclear={clearedSearch}
            onkeydown={(e: KeyboardEvent) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeSearch();
              }
            }}
          >
            {#snippet leading()}
              <Button
                variant="soft"
                icon
                class="rounded-full"
                aria-label={m.mail_search_close()}
                title={m.mail_search_close()}
                onclick={closeSearch}
                data-mail-search-close
              >
                <X size={18} />
              </Button>
            {/snippet}
          </SearchRow>
        </form>
      {:else}
        {#if !wide}
          <Button
            variant="soft"
            icon
            class="rounded-full"
            aria-label={m.mail_folders_open()}
            onclick={() => (drawerOpen = true)}
          >
            <Menu size={22} />
          </Button>
        {/if}
        <h1 class="text-text-main min-w-0 flex-1 text-base font-bold" data-mail-list-title>
          {listTitle}
        </h1>
        <Button
          variant="ghost"
          icon
          aria-label={m.mail_search_open()}
          title={m.mail_search_open()}
          onclick={focusSearch}
          data-mail-search-open
        >
          <Search size={18} />
        </Button>
        {#if wide}
          <Button
            variant="ghost"
            icon
            aria-label={m.mail_shortcuts_open()}
            title={m.mail_shortcuts_open()}
            onclick={() => (helpOpen = true)}
            data-mail-shortcuts-open
          >
            <Keyboard size={18} />
          </Button>
        {:else}
          <!-- The phone's "+" (it sat beside the field, which is no longer always there); desktop keeps the folder column's button. -->
          <Button
            variant="secondary"
            icon
            class="rounded-full"
            onclick={() => openCompose('new')}
            title={m.mail_compose_open()}
            aria-label={m.mail_compose_open()}
            data-mail-compose
          >
            <Plus size={16} />
          </Button>
        {/if}
      {/if}
    </header>
  {/if}
  {#if store.copyBanner}
    <p class="text-text-muted px-4 pb-1 text-sm" role="status" data-mail-device-copy>
      {m.mail_device_copy_banner()}
    </p>
  {:else if store.offline && store.resuming}
    <!-- The copy is drawn while the mailbox opens: small, non-blocking, gone once the server answers. -->
    <p
      class="text-text-muted flex items-center gap-2 px-4 pb-1 text-sm"
      role="status"
      data-mail-refreshing
    >
      <LoaderCircle size={14} class="animate-spin" aria-hidden="true" />{m.mail_refreshing()}
    </p>
  {/if}
  {#if owedSends > 0}
    <p class="text-text-muted px-4 pb-1 text-sm" role="status" data-mail-outbox-owed>
      {m.mail_outbox_waiting({ count: owedSends })}
    </p>
  {/if}
  {#if outbox.unreadable > 0}
    <div
      class="flex flex-wrap items-center gap-2 px-4 pb-2"
      role="alert"
      data-mail-outbox-unreadable
    >
      <p class="text-red-err min-w-0 flex-1 text-sm break-words">
        {m.mail_outbox_unreadable({ count: outbox.unreadable })}
      </p>
      <Button variant="ghost" onclick={() => void outbox.discardUnreadable()}>
        {m.mail_outbox_discard()}
      </Button>
    </div>
  {/if}
  {#if session.kind === 'ready'}
    <MailNotifPrompt userId={client.userId} remembered={session.remembered} />
  {/if}
  {#each heldItems as item (item.slot)}
    {const hold = $derived(item.held!)}
    {const subject = $derived(item.subject || m.mail_no_subject())}
    <div
      class="flex flex-wrap items-center gap-2 px-4 pb-2"
      role="alert"
      data-mail-outbox-held={`${item.kind}-${hold.verdict}`}
    >
      {#if item.kind === 'act'}
        <p class="text-red-err min-w-0 flex-1 text-sm break-words">
          {hold.verdict === 'uncertain'
            ? m.mail_outbox_act_uncertain()
            : m.mail_outbox_act_refused({ reason: mailErrorText(hold.failure) })}
        </p>
        {#if hold.verdict === 'uncertain'}
          <Button variant="soft" onclick={() => void resend(item.slot)}>
            {m.mail_outbox_act_retry()}
          </Button>
        {/if}
      {:else if hold.verdict === 'uncertain'}
        <div class="min-w-0 flex-1 text-sm break-words">
          <p class="text-text-main">{m.mail_outbox_uncertain({ subject })}</p>
          <p class="text-text-muted">{m.mail_outbox_uncertain_hint()}</p>
        </div>
        <Button variant="soft" onclick={() => void resend(item.slot)}>
          {m.mail_outbox_resend()}
        </Button>
      {:else}
        <p class="text-red-err min-w-0 flex-1 text-sm break-words">
          {m.mail_outbox_refused_reason({ subject, reason: mailErrorText(hold.failure) })}
        </p>
        <Button variant="soft" onclick={() => void retake(item.slot, hold.failure)}>
          {m.mail_outbox_retake()}
        </Button>
      {/if}
      <Button variant="ghost" onclick={() => client.outbox.discard(item.slot)}>
        {m.mail_outbox_discard()}
      </Button>
    </div>
  {/each}
  <MailList
    {store}
    {self}
    {sides}
    previewLines={mailPreviewLines(client.userId)}
    activeId={conversationId}
    {search}
    {filter}
    {onQuery}
    onMarkAllRead={() => void markAllRead()}
    emptyFolder={emptyAction}
    canArchive={!inArchive}
    onRowAction={rowAction}
    onOpen={(id) => void openRow(id)}
    onSwipe={swiped}
    onRefresh={refresh}
    onActivate={activate}
  />
{/snippet}

{#snippet threadColumn(id: string)}
  <MailThread
    bind:this={thread}
    {client}
    conversationId={id}
    {self}
    canArchive={!inArchive}
    showBack={!wide}
    onBack={() => onNavigate(null)}
    onAction={(action, ids) => void apply(action, ids)}
    onMore={(ids, flagged) => (sheet = { kind: 'more', ids, flagged })}
    onCompose={(kind, message) => openCompose(kind, message)}
    onComposeMessage={openComposeWith}
    onReact={(message, emoji) => void react(message, emoji)}
  />
{/snippet}

<!-- WIDE: the columns are the chat's own cards (`.sidebar-panel`, `.chat-thread-panel`: `--radius-panel` corner,
     gutters, opaque fill) on the app's tinted ground, so this tab is not a flat white sheet beside
     Discussions (owner, 2026-12-08). The phone keeps the full-bleed surface. -->
<div
  class="relative flex h-full min-h-0 flex-col {wide &&
  (session.kind === 'ready' || store.deviceAccount)
    ? ''
    : 'bg-cn-surface'}"
  data-mail-screen
>
  {#if session.kind === 'ready' || store.deviceAccount}
    {#if wide}
      <div class="flex min-h-0 flex-1" data-mail-layout="wide">
        <aside class="sidebar-panel bg-cn-surface flex w-60 shrink-0 flex-col gap-2 p-2">
          <Button class="justify-start rounded-lg" onclick={() => openCompose('new')}>
            <Pencil size={18} aria-hidden="true" />{m.mail_compose_open()}
          </Button>
          <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {@render folderColumn()}
          </div>
        </aside>
        <section
          class="sidebar-panel bg-cn-surface flex w-96 shrink-0 flex-col"
          aria-label={m.mail_list_label()}
        >
          {@render listColumn()}
        </section>
        <section
          class="chat-thread-panel flex min-h-0 min-w-0 flex-1 flex-col"
          aria-label={m.mail_thread_label()}
        >
          {#if conversationId}
            {#key conversationId}
              {@render threadColumn(conversationId)}
            {/key}
          {:else}
            <MailStatePanel Icon={Mail} title={m.mail_thread_none()} />
          {/if}
        </section>
      </div>
    {:else if conversationId}
      {@render threadColumn(conversationId)}
    {:else}
      {@render listColumn()}
    {/if}
  {:else if (session.kind === 'closed' || session.kind === 'unavailable') && !signInAsked}
    <MailStatePanel
      Icon={session.kind === 'closed' ? MailX : Wrench}
      tone="error"
      title={mailErrorText(session.kind === 'closed' ? 'account_closed' : 'account_unavailable')}
      onRetry={session.kind === 'unavailable' ? () => void retryUnavailable() : undefined}
    >
      <Button variant="link" onclick={() => (signInAsked = true)}>{m.mail_signin_again()}</Button>
    </MailStatePanel>
  {:else if client.session.resumeOwed}
    <!-- A resume owed (signed out, or the device key not held yet) with a remembered password: the resume decides, the form never flashes. -->
    {#if store.error}
      <MailStatePanel
        Icon={Wrench}
        tone="error"
        title={mailErrorText(store.error.kind)}
        onRetry={() => void client.warmUp()}
      />
    {:else}
      <MailStatePanel Icon={LoaderCircle} spin title={m.mail_loading()} />
    {/if}
  {:else if addressRead}
    <MailSignIn
      {address}
      reason={session.kind === 'needs_password' ? session.reason : null}
      onSignIn={signIn}
      onActivate={activate}
      relayRefused={store.error?.kind === 'relay_not_eligible'}
    />
  {/if}
</div>

{#if !wide}
  <ModalOverlay
    open={drawerOpen}
    onClose={() => (drawerOpen = false)}
    label={m.mail_folders_label()}
    flushSheet={false}
    panelClass="bg-cn-surface max-h-full w-full max-w-sm overflow-y-auto rounded-2xl p-3"
  >
    {@render folderColumn()}
  </ModalOverlay>
{/if}

<ModalOverlay
  open={compose !== null}
  onClose={() => {
    // The scrim, Escape and system Back close it like its X: what was written is saved first.
    if (composer) void composer.close();
    else compose = null;
  }}
  label={compose?.title ?? m.mail_compose_new()}
  phoneFullScreen
  panelClass="bg-cn-surface h-full w-full max-w-3xl overflow-hidden sm:h-[min(85vh,100%)] sm:rounded-2xl"
>
  {#if compose}
    {const retakenSlot = $derived(compose.retakenSlot)}
    <!-- Keyed on the request: a NEW compose (a retake, an undo, a mailto) while one is open remounts the
         composer, which reads its `initial` once - else it keeps the old draft and its uploads in flight. -->
    {#key compose}
      <MailCompose
        bind:this={composer}
        api={client.api}
        unreachable={store.offline}
        send={(message) => client.outbox.send(message, { undoWindowMs: UNDO_SEND_MS })}
        drafts={composeMailbox ? client.draftStore(composeMailbox) : null}
        kind={compose.kind}
        keep={retakenSlot !== undefined || compose.keep === true}
        basedDate={compose.basedDate ?? null}
        keptFiles={compose.keptFiles ?? []}
        onSettled={retakenSlot ? () => client.outbox.discard(retakenSlot) : undefined}
        initial={compose.initial}
        from={composeMailbox}
        title={compose.title}
        onClose={() => (compose = null)}
        onSent={(outcome) => {
          compose = null;
          if (outcome.kind === 'undoable') undoPill.announce(outcome.slot);
          void refresh();
        }}
      />
    {/key}
  {/if}
</ModalOverlay>

<ModalOverlay
  open={sheet !== null}
  onClose={() => (sheet = null)}
  label={sheet?.kind === 'move' ? m.mail_action_move() : m.mail_action_more()}
  flushSheet={false}
  panelClass="bg-cn-surface max-h-full w-full max-w-sm overflow-y-auto rounded-2xl p-2"
>
  {#if sheet?.kind === 'move'}
    <MenuList
      sections={moveSections}
      label={m.mail_action_move()}
      onSelect={(key) => void moveTo(key)}
    />
  {:else if sheet}
    {const ids = $derived(sheet.ids)}
    <MenuList
      sections={sheetSections}
      label={m.mail_action_more()}
      onSelect={(key) => {
        if (key === SELECT_ALL_KEY) {
          sheet = null;
          if (refuseDuringRun('select all toggle')) return;
          if (store.allSelected) store.clearSelection();
          else store.selectAll();
        } else void apply(key as MailUiAction, ids);
      }}
    />
  {/if}
</ModalOverlay>

<ModalOverlay
  open={helpOpen}
  onClose={() => (helpOpen = false)}
  label={m.mail_shortcuts_title()}
  panelClass="bg-cn-surface max-h-full w-full max-w-sm overflow-y-auto rounded-2xl p-4"
>
  <MailShortcutHelp />
</ModalOverlay>
