<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  /**
   * THE MENU OF ONE MAIL ROW: a right click (desktop), a long press (touch), the Menu key or
   * Shift+F10. It only NAMES what was picked: `MailScreen` runs the same handler as the button of
   * that action (`apply`), so there is one path per action and no second one here. Built from the
   * app's own popover shell (`bindFixedPopover`, `clickOutside`, `useOverlayLayer`, as the community
   * rail's menu) and its shared `MenuList`.
   */
  import {
    Archive,
    CornerUpRight,
    FolderInput,
    Inbox,
    Mail,
    MailOpen,
    Star,
    StarOff,
    Trash2,
  } from '@lucide/svelte';
  import MenuList from '$lib/components/ui/MenuList.svelte';
  import type { MenuListSection } from '$lib/components/ui/menuList';
  import { clickOutside } from '$lib/actions/clickOutside';
  import { portal } from '$lib/actions/portal';
  import { bindFixedPopover } from '$lib/actions/fixedPopover';
  import { m } from '$lib/paraglide/messages';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';
  import { mailRowMenuKeys, type MailRowMenuKey } from '$lib/mail/mailRowMenu';

  interface Props {
    /** The row the menu belongs to: it is placed against it, and a click on it is not "outside". */
    anchor: HTMLElement;
    unread: boolean;
    flagged: boolean;
    /** The folder listed is not the archive: it offers "Archiver", the archive offers the way back. */
    canArchive: boolean;
    onSelect: (key: MailRowMenuKey) => void;
    onClose: () => void;
  }

  let { anchor, unread, flagged, canArchive, onSelect, onClose }: Props = $props();

  const layer = useOverlayLayer(() => true, 'MailRowMenu');
  let menuEl: HTMLDivElement | null = $state(null);

  $effect(() => {
    if (!menuEl) return;
    return bindFixedPopover(menuEl, { anchor: () => anchor, offset: 4 });
  });
  // The keyboard lands in the menu: one opened by the Menu key and left unfocused is unreachable.
  $effect(() => {
    menuEl?.querySelector<HTMLElement>('[data-menu-item]')?.focus();
  });

  const LABELS: Record<MailRowMenuKey, () => string> = {
    open: () => m.mail_action_open(),
    read: () => m.mail_action_read(),
    unread: () => m.mail_action_unread(),
    flag: () => m.mail_action_flag(),
    unflag: () => m.mail_action_unflag(),
    archive: () => m.mail_action_archive(),
    unarchive: () => m.mail_action_unarchive(),
    move: () => m.mail_action_move(),
    trash: () => m.mail_action_trash(),
  };
  const ICONS = {
    open: CornerUpRight,
    read: MailOpen,
    unread: Mail,
    flag: Star,
    unflag: StarOff,
    archive: Archive,
    unarchive: Inbox,
    move: FolderInput,
    trash: Trash2,
  };

  const sections = $derived<MenuListSection[]>([
    {
      items: mailRowMenuKeys({ unread, flagged, canArchive }).map((key) => ({
        key,
        label: LABELS[key](),
        Icon: ICONS[key],
        danger: key === 'trash',
      })),
    },
  ]);

  function pick(key: string) {
    const opener = anchor;
    // Named BEFORE the menu closes: the list reads the row from the menu's own state, which the
    // close clears (a pick made after it reached nobody: owner, 2026-12-10, "Deplacer vers").
    onSelect(key as MailRowMenuKey);
    onClose();
    opener.focus?.();
  }
</script>

<div
  bind:this={menuEl}
  {@attach fromAction(portal)}
  {@attach fromAction(clickOutside, () => ({
    enabled: true,
    callback: onClose,
    ignore: () => anchor,
  }))}
  role="presentation"
  data-mail-row-menu
  style:z-index={layer.z}
  class="glass-chrome border-cn-border fixed w-64 overflow-auto rounded-xl p-1.5"
  onkeydown={(e) => {
    // The window's Delete shortcut never fires through an open menu.
    if (e.key === 'Delete' || e.key === 'Backspace') e.stopPropagation();
    if (e.key === 'Tab') {
      // Focus never leaves a menu that stays open behind it: Tab closes it, back on its row.
      e.preventDefault();
      const opener = anchor;
      onClose();
      opener.focus?.();
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      const opener = anchor;
      onClose();
      opener.focus?.();
    }
  }}
>
  <MenuList {sections} onSelect={pick} label={m.mail_row_menu_label()} />
</div>
