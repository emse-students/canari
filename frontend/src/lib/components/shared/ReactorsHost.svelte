<script lang="ts">
  /**
   * THE ONE "WHO REACTED" SURFACE OF A POST AND OF A MESSAGE: the hover preview and the dialog, wired
   * to one set of groups. A caller renders it once, forwards `reactorsTrigger`'s `open`/`close` to
   * `show`/`hidePreview` (bound through `bind:this`), and the badges stay its own.
   *
   * A hold or Shift+Enter opens the dialog; a hover or keyboard rest opens the short preview, which
   * stays while the pointer is on it (WCAG 1.4.13 "hoverable") and whose click opens the dialog.
   * Blocked accounts are removed in `utils/reactors.ts` for both.
   */
  import ReactorsPanel from '$lib/components/shared/ReactorsPanel.svelte';
  import ReactorsDialog from '$lib/components/shared/ReactorsDialog.svelte';
  import { visibleGroups, type ReactorGroup } from '$lib/utils/reactors';
  import type { ReactorsOpenSource } from '$lib/actions/reactorsTrigger';
  import {
    blocksKnown,
    ensureBlocksLoaded,
    isBlockedAccount,
  } from '$lib/follows/followState.svelte';
  import { tick } from 'svelte';
  import { Log } from '$lib/utils/Log';

  interface Props {
    groups: ReactorGroup[];
    currentUserId?: string | null;
    /** Take the reader's own reaction of this group back (the same toggle the badge taps). */
    onRemove?: (key: string) => void;
  }

  let { groups, currentUserId = null, onRemove }: Props = $props();

  /** Time to move the pointer from the badge onto the preview before it is closed. */
  const PREVIEW_GRACE_MS = 200;

  const id = $props.id();
  let previewKey = $state<string | null>(null);
  let anchor = $state<HTMLElement | null>(null);
  let dialogOpen = $state(false);
  let dialogKey = $state<string | null>(null);
  let graceTimer: ReturnType<typeof setTimeout> | null = null;

  function cancelGrace() {
    if (graceTimer) clearTimeout(graceTimer);
    graceTimer = null;
  }

  // A host destroyed with a close pending (a message scrolled away) must not fire it afterwards.
  $effect(() => cancelGrace);

  /** The badge that asked: focus goes back to it when the dialog closes, whichever way it opened. */
  let opener: HTMLElement | null = null;

  /** The panel id the badge names in `aria-describedby` while the preview is open. */
  export function describedBy(key: string): string | undefined {
    return previewKey === key ? id : undefined;
  }

  export function show(key: string, badge: HTMLElement, source: ReactorsOpenSource) {
    Log.d('ReactorsHost.show', { key, source });
    opener = badge;
    ensureBlocksLoaded();
    cancelGrace();
    if (source === 'hold') {
      previewKey = null;
      dialogKey = key;
      dialogOpen = true;
      return;
    }
    anchor = badge;
    previewKey = key;
  }

  /** The pointer left the badge: closes the preview after the grace, unless it reached the preview. */
  export function hidePreview() {
    cancelGrace();
    graceTimer = setTimeout(closePreview, PREVIEW_GRACE_MS);
  }

  function closePreview() {
    cancelGrace();
    previewKey = null;
    anchor = null;
  }

  /**
   * Closing returns the focus to the badge. The modal's own trap restores what was focused when it
   * OPENED, which after a click on the preview is the preview, gone by then; so the host puts it
   * back once the modal has torn down (a tick, not a clock).
   */
  function closeDialog() {
    Log.d('ReactorsHost.closeDialog', { opener: Boolean(opener) });
    dialogOpen = false;
    const back = opener;
    void tick().then(() => {
      if (back?.isConnected) back.focus({ preventScroll: true });
    });
  }

  function openDialog() {
    Log.d('ReactorsHost.openDialog', { from: previewKey });
    dialogKey = previewKey;
    closePreview();
    dialogOpen = true;
  }

  const filter = $derived({ currentUserId, isBlocked: isBlockedAccount });
  const visible = $derived(blocksKnown() ? visibleGroups(groups, filter) : []);
  const previewGroup = $derived(visible.find((g) => g.key === previewKey));
</script>

<ReactorsPanel
  {anchor}
  {id}
  emoji={previewGroup ? previewGroup.emoji : null}
  label={previewGroup?.label}
  userIds={previewGroup?.userIds ?? []}
  {currentUserId}
  onOpen={openDialog}
  onClose={closePreview}
  onHover={(inside) => (inside ? cancelGrace() : hidePreview())}
/>

<!--
  MOUNTED ONLY WHILE OPEN. Every bubble and every post card carries a host, and a `Modal` per host
  is a closed overlay per bubble: the rule (`MessageBubble.overlaysOnIntent`) is that a bubble
  mounts none until its first intent, which keeps a long conversation cheap.
-->
{#if dialogOpen}
  <ReactorsDialog
    open
    {groups}
    initialKey={dialogKey}
    {currentUserId}
    {onRemove}
    onClose={closeDialog}
  />
{/if}
