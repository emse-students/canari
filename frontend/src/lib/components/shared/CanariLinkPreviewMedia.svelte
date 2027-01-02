<script lang="ts">
  import type { CanariLinkPreview } from '$lib/utils/canariLinkPreview';
  import AvatarPlaceholder from '$lib/components/shared/AvatarPlaceholder.svelte';
  import { getInitials } from '$lib/utils/avatar';
  import { Log } from '$lib/utils/Log';
  import { avatarUrl, isSignedAvatarUrl, nextAvatarTokenChange } from '$lib/utils/avatarUrl';
  import { m } from '$lib/paraglide/messages';
  import type { Component } from 'svelte';
  import type { LinkIconKey } from '$lib/utils/canariLinkRoutes';
  import {
    Bell,
    Building2,
    Calendar,
    CalendarClock,
    Camera,
    CircleHelp,
    ClipboardList,
    Contact,
    FileText,
    Gamepad2,
    House,
    LayoutDashboard,
    LogIn,
    Mail,
    MessageCircle,
    Newspaper,
    Radio,
    Search,
    Settings,
    ShieldCheck,
    ShoppingBag,
    Sparkles,
    UserRound,
    Users,
  } from '@lucide/svelte';

  /** The glyph of each section key (`LinkIconKey`): one table, so a new key is a compile error here. */
  const ICONS: Record<LinkIconKey, Component> = {
    house: House,
    newspaper: Newspaper,
    users: Users,
    'message-circle': MessageCircle,
    mail: Mail,
    bell: Bell,
    calendar: Calendar,
    'clipboard-list': ClipboardList,
    'calendar-clock': CalendarClock,
    'shopping-bag': ShoppingBag,
    gamepad: Gamepad2,
    sparkles: Sparkles,
    settings: Settings,
    user: UserRound,
    shield: ShieldCheck,
    search: Search,
    radio: Radio,
    building: Building2,
    'file-text': FileText,
    camera: Camera,
    'circle-help': CircleHelp,
    contact: Contact,
    'layout-dashboard': LayoutDashboard,
    'log-in': LogIn,
  };

  interface Props {
    /** The in-app target's metadata; null draws the Canari logo (a form, a plain route). */
    preview: Pick<CanariLinkPreview, 'imageUrl' | 'avatarUserId' | 'placeholder' | 'icon'> | null;
    /** Draws the pulsing placeholder: the metadata has not arrived. */
    loading?: boolean;
  }

  let { preview, loading = false }: Props = $props();

  let loadFailedUrl = $state<string | null>(null);
  /** Bumped when a token is adopted, so a person's photo URL is built again. */
  let tokenEpoch = $state(0);
  const imageSrc = $derived.by(() => {
    void tokenEpoch;
    return preview?.avatarUserId ? avatarUrl(preview.avatarUserId) : (preview?.imageUrl ?? null);
  });
  const showImage = $derived(!!imageSrc && imageSrc !== loadFailedUrl);

  /**
   * A photo drawn before a token was held is asked again, signed, at the adoption: the server may
   * refuse an unsigned request. On the event, never on a clock; a session that never adopts one keeps
   * the placeholder and asks nobody.
   */
  $effect(() => {
    const userId = preview?.avatarUserId;
    if (!userId || !imageSrc || isSignedAvatarUrl(imageSrc)) return;
    // Adopted between the draw and this effect: that event will not come again.
    if (isSignedAvatarUrl(avatarUrl(userId))) {
      tokenEpoch++;
      return;
    }
    let live = true;
    void nextAvatarTokenChange().then((adopted) => {
      if (!live || !adopted) return;
      Log.d('LINK_PREVIEW', `photo ${userId.slice(0, 8)}: token adopted, asking again signed`);
      tokenEpoch++;
    });
    return () => {
      live = false;
    };
  });

  /** A thumbnail that does not load is never silent: log the kind of URL, then draw the placeholder. */
  function onImageError(): void {
    const url = imageSrc ?? '';
    Log.d(
      'LINK_PREVIEW',
      `thumbnail failed to load (${url.startsWith('/') ? 'relative' : 'absolute'} url, ${preview?.placeholder ? 'placeholder' : 'logo'} fallback)`
    );
    loadFailedUrl = url;
  }
</script>

<!--
  Thumbnail of a link to Canari itself. Falls back to the site logo, centred, when the target has
  no image of its own: a per-kind glyph was both redundant - the card already spells the kind out
  in its category badge ("Publication", "Formulaire", "Association") - and unrecognisable, while
  the logo says at a glance that the link stays in the app.

  THE GRADIENT IS THE FALLBACK'S BACKDROP AND NOTHING ELSE'S (2026-09-20). It used to sit on the box
  unconditionally, where a real thumbnail hid all of it but a 1px seam: `inset-0` positions against
  the PADDING box, so the border leaves exactly one pixel of the box's own background showing all the
  way round - and this gradient is navy at one corner and burnt amber at the other, so on a logo with
  a white ground that seam reads as a drawn frame. Measured on the tile in isolation, both themes:
  *"pourquoi il y a un trait noir autour du logo ?"* (user). The scrim that darkened the bottom third
  went with it - it is what makes white text legible over a photo, and nothing is ever drawn over
  this tile, so all it did was grey the lower half of whatever logo it was given.
-->
<!-- The CONTENT of the tile only: the box (size, corner, border) is `AttachmentCard`'s. -->
{#if loading}
  <div class="absolute inset-0 animate-pulse bg-black/15 dark:bg-white/10" aria-hidden="true"></div>
{:else if showImage && imageSrc}
  <img
    src={imageSrc}
    alt=""
    class="absolute inset-0 h-full w-full object-cover"
    loading="lazy"
    onerror={onImageError}
  />
{:else if preview?.placeholder}
  <AvatarPlaceholder
    seed={preview.placeholder.seed}
    initials={preview.placeholder.name ? getInitials(preview.placeholder.name) : ''}
    class="absolute inset-0"
    title={preview.placeholder.name}
    ariaLabel={m.link_label_community()}
  />
{:else if preview?.icon}
  {const Icon = $derived(ICONS[preview.icon])}
  <div
    class="from-cn-ink to-accent/70 via-cn-ink-soft absolute inset-0 bg-gradient-to-br"
    aria-hidden="true"
  ></div>
  <Icon class="relative z-[1] h-8 w-8 text-white" aria-hidden="true" />
{:else}
  <div
    class="from-cn-ink to-accent/70 via-cn-ink-soft absolute inset-0 bg-gradient-to-br"
    aria-hidden="true"
  ></div>
  <img
    src="/favicon.svg"
    alt=""
    class="pointer-events-none relative z-[1] h-9 w-9 object-contain select-none"
    aria-hidden="true"
  />
{/if}
