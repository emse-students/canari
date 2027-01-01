<script lang="ts">
  import { onMount } from 'svelte';
  import { notificationPreferences } from '$lib/stores/notificationPreferences.svelte';
  import {
    NOTIFICATION_CATEGORIES,
    PUSH_ONLY_CATEGORIES,
    SWITCHED_ELSEWHERE_CATEGORIES,
    type NotificationCategory,
  } from '$lib/notifications/categories';
  import { m } from '$lib/paraglide/messages';
  import SettingsAccountBells from './SettingsAccountBells.svelte';
  import { resetSuggestions } from '$lib/follows/suggestions.svelte';
  import { Log } from '$lib/utils/Log';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import MailNotificationsSetting from './MailNotificationsSetting.svelte';
  import PushPermissionSetting from './PushPermissionSetting.svelte';

  /**
   * One switch per notification category, per ACCOUNT: the choice is stored server-side, which
   * applies it before it sends a push, and this device applies the same set to the notifications it
   * raises itself. All on by default; an opt-in category (`OPT_IN_CATEGORIES`: Suggestions) also has
   * a PUSH switch, off by default (owner, "Deux niveaux", 2026-11-11). Labels are listed here, not derived, so each stays a literal
   * Paraglide call the compiler can see.
   */
  const COPY: Record<NotificationCategory, { label: () => string; desc: () => string }> = {
    messages: { label: m.settings_notif_messages_label, desc: m.settings_notif_messages_desc },
    channels: { label: m.settings_notif_channels_label, desc: m.settings_notif_channels_desc },
    posts: { label: m.settings_notif_posts_label, desc: m.settings_notif_posts_desc },
    comments: { label: m.settings_notif_comments_label, desc: m.settings_notif_comments_desc },
    mentions: { label: m.settings_notif_mentions_label, desc: m.settings_notif_mentions_desc },
    reactions: { label: m.settings_notif_reactions_label, desc: m.settings_notif_reactions_desc },
    events: { label: m.settings_notif_events_label, desc: m.settings_notif_events_desc },
    forms: { label: m.settings_notif_forms_label, desc: m.settings_notif_forms_desc },
    follows: { label: m.settings_notif_follows_label, desc: m.settings_notif_follows_desc },
    bookings: { label: m.settings_notif_bookings_label, desc: m.settings_notif_bookings_desc },
    birthdays: { label: m.settings_notif_birthdays_label, desc: m.settings_notif_birthdays_desc },
    suggestions: {
      label: m.settings_notif_suggestions_label,
      desc: m.settings_notif_suggestions_desc,
    },
    moderation: {
      label: m.settings_notif_moderation_label,
      desc: m.settings_notif_moderation_desc,
    },
    // Drawn as its push switch alone (`PUSH_ONLY_CATEGORIES`); kept here so the record stays total.
    booking_managers: {
      label: m.settings_notif_booking_managers_label,
      desc: m.settings_notif_booking_managers_desc,
    },
    // Never drawn here (`SWITCHED_ELSEWHERE_CATEGORIES`): the referents' home page owns its switch.
    referent_activity: { label: m.vss_ref_activity_label, desc: m.vss_ref_activity_hint },
    // Drawn as its push switch alone (`PUSH_ONLY_CATEGORIES`), off until the account turns it on.
    gallery: { label: m.settings_notif_gallery_label, desc: m.settings_notif_gallery_desc },
  };

  /** The store's own verdict: cleared by the next answered read, never kept by one call's result. */
  const loadError = $derived(notificationPreferences.readFailed);
  let saveError = $state(false);

  onMount(() => {
    Log.d('SETTINGS', 'notifications section opened - reading the set');
    void notificationPreferences.load();
  });

  async function toggle(category: NotificationCategory) {
    saveError = false;
    const ok = await notificationPreferences.setEnabled(
      category,
      !notificationPreferences.isEnabled(category)
    );
    saveError = !ok;
    // "Suggestions dans l'app" also covers the follow suggestions the feed read once (owner, "Deux
    // niveaux", 2026-11-11): the read this session holds was answered for the old choice, so it is
    // forgotten and the next feed asks again.
    if (ok && category === 'suggestions') {
      Log.d('SETTINGS', 'suggestions switch changed - the follow suggestions read is forgotten');
      resetSuggestions();
    }
  }

  /** The PUSH of an opt-in category: off by default, and turning it on turns the category on too. */
  async function togglePush(category: NotificationCategory) {
    saveError = false;
    const on = !notificationPreferences.isPushEnabled(category);
    Log.d('SETTINGS', `push of ${category}: ${on ? 'on' : 'off'}`);
    const wasOn = notificationPreferences.isEnabled(category);
    const ok = await notificationPreferences.setPushEnabled(category, on);
    saveError = !ok;
    if (ok && !wasOn && category === 'suggestions') resetSuggestions();
  }

  /** The copy of each opt-in category's push switch. */
  const PUSH_COPY: Partial<
    Record<NotificationCategory, { label: () => string; desc: () => string }>
  > = {
    suggestions: {
      label: m.settings_notif_suggestions_push_label,
      desc: m.settings_notif_suggestions_push_desc,
    },
    booking_managers: {
      label: m.settings_notif_booking_managers_label,
      desc: m.settings_notif_booking_managers_desc,
    },
    // Never drawn here either (`SWITCHED_ELSEWHERE_CATEGORIES` skips it): kept so the push copy is total.
    referent_activity: { label: m.vss_ref_activity_label, desc: m.vss_ref_activity_hint },
    // Drawn as its push switch alone (`PUSH_ONLY_CATEGORIES`), off until the account turns it on.
    gallery: { label: m.settings_notif_gallery_label, desc: m.settings_notif_gallery_desc },
  };
</script>

<div
  class="border-cn-border animate-in fade-in slide-in-from-bottom-4 rounded-2xl border bg-(--cn-surface) p-6 shadow-sm delay-200 duration-500 md:p-8"
  style="animation-fill-mode: backwards;"
>
  <div class="mb-6 flex items-center gap-3">
    <div>
      <h2 class="sr-only">{m.settings_notifications_heading()}</h2>
      <p class="text-text-muted text-xs font-medium">
        {m.settings_notifications_subtitle()}
      </p>
    </div>
  </div>

  {#if loadError}
    <p class="mb-4 rounded-xl bg-red-500/10 px-4 py-3 text-sm font-medium text-red-600">
      {m.settings_notifications_load_error()}
    </p>
  {/if}
  {#if notificationPreferences.owed && !saveError}
    <p class="text-text-muted mb-4 text-xs font-medium" role="status">
      {m.settings_notifications_owed()}
    </p>
  {/if}
  {#if saveError}
    <p class="mb-4 rounded-xl bg-red-500/10 px-4 py-3 text-sm font-medium text-red-600">
      {m.settings_notifications_save_error()}
    </p>
  {/if}

  <div class="space-y-5">
    <PushPermissionSetting />
    {#each NOTIFICATION_CATEGORIES as category (category)}
      {#if !SWITCHED_ELSEWHERE_CATEGORIES.includes(category)}
        {const on = $derived(notificationPreferences.isEnabled(category))}
        {#if !PUSH_ONLY_CATEGORIES.includes(category)}
          <div data-category={category}>
            <Toggle
              layout="row"
              checked={on}
              label={COPY[category].label()}
              hint={COPY[category].desc()}
              onchange={() => void toggle(category)}
            />
          </div>
        {/if}
        {#if PUSH_COPY[category]}
          {const push = $derived(PUSH_COPY[category]!)}
          {const pushOn = $derived(notificationPreferences.isPushEnabled(category))}
          <div data-category-push={category}>
            <Toggle
              layout="row"
              checked={pushOn}
              label={push.label()}
              hint={push.desc()}
              onchange={() => void togglePush(category)}
            />
          </div>
        {/if}
      {/if}
    {/each}
    <MailNotificationsSetting />
  </div>

  <SettingsAccountBells />
</div>
