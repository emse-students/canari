<script lang="ts">
  /**
   * THE CALENDRIER'S SETTINGS (owner decisions of 2026-12-18): the switch (the navigation entry shows
   * only once it is on, as the Mail tab), the links - name, colour, "Tester", "Retirer" - the form to
   * add one, how to find the school portal's, and what is done with a link.
   *
   * A link is a secret: the server only ever answers a masked form, so editing one means removing it
   * and adding it again. The text typed here is the only copy this screen ever holds.
   */
  import { onMount } from 'svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import SettingsTimetablePersonal from './SettingsTimetablePersonal.svelte';
  import {
    linkStatusText,
    testTimetableLink,
    timetableErrorText,
    type LinkReadStatus,
  } from '$lib/timetable/api';
  import {
    addLink,
    dropLink,
    loadTimetableAccount,
    patchLink,
    switchTimetable,
    timetableAccount,
  } from '$lib/timetable/timetableStore.svelte';
  import { LINK_PALETTE, isEmsePortalLink } from '$lib/timetable/timetableLogic';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import {
    announceLinkEntries,
    LinkRemovalRefused,
  } from '$lib/timetable/personalLayerStore.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';

  const account = $derived(timetableAccount());

  /** The account's switch; written by the toggle, then confirmed (or reverted) by the server. */
  let enabled = $derived(account?.enabled ?? false);
  let switching = $state(false);
  let newName = $state('');
  let newUrl = $state('');
  let newColor = $state<string>(LINK_PALETTE[0]);
  let nameTouched = $state(false);
  let adding = $state(false);
  let formError = $state('');
  /** Per link: the last test's sentence, and whether one is running. */
  let tests = $state<Record<string, { busy: boolean; text: string; ok: boolean }>>({});

  const emseRecognised = $derived(isEmsePortalLink(newUrl));

  onMount(() => {
    Log.d('SETTINGS', 'timetable section opened');
    void loadTimetableAccount();
  });

  // The school portal's host is recognised and the name suggested, until the person typed their own.
  $effect(() => {
    if (emseRecognised && !nameTouched && newName === '') newName = m.timetable_emse_default_name();
  });

  async function setSwitch(next: boolean): Promise<void> {
    switching = true;
    try {
      await switchTimetable(next);
    } catch (err) {
      Log.w('SETTINGS', `timetable switch failed: ${String(err)}`);
      enabled = !next;
      showToast(timetableErrorText(err), 'error');
    } finally {
      switching = false;
    }
  }

  async function add(): Promise<void> {
    formError = '';
    adding = true;
    try {
      await addLink({ name: newName.trim(), url: newUrl.trim(), color: newColor });
      newName = '';
      newUrl = '';
      nameTouched = false;
    } catch (err) {
      Log.w('SETTINGS', `timetable link not added: ${String(err)}`);
      formError = timetableErrorText(err);
    } finally {
      adding = false;
    }
  }

  async function runTest(target: { id: string } | { url: string }, key: string): Promise<void> {
    tests[key] = { busy: true, text: m.timetable_testing(), ok: false };
    try {
      const result = await testTimetableLink(target);
      const ok = result.status === 'ok';
      tests[key] = {
        busy: false,
        ok,
        text: ok
          ? m.timetable_test_ok({ count: result.eventCount })
          : linkStatusText(result.status as LinkReadStatus),
      };
    } catch (err) {
      Log.w('SETTINGS', `timetable test failed: ${String(err)}`);
      tests[key] = { busy: false, ok: false, text: timetableErrorText(err) };
    }
  }

  async function rename(id: string, name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await patchLink(id, { name: trimmed });
    } catch (err) {
      showToast(timetableErrorText(err), 'error');
    }
  }

  async function recolor(id: string, color: string): Promise<void> {
    try {
      await patchLink(id, { color });
    } catch (err) {
      showToast(timetableErrorText(err), 'error');
    }
  }

  /** The true sentence for a refused removal: a locked session and an unreadable copy both ask to unlock. */
  function refusalText(reason: LinkRemovalRefused['reason']): string {
    switch (reason) {
      case 'floors_full':
        return m.timetable_remove_blocked_floors_full();
      case 'not_kept':
        return m.timetable_layer_error_not_kept();
      default:
        return m.timetable_remove_blocked_unreadable();
    }
  }

  async function remove(id: string): Promise<void> {
    // The confirmation says what else goes: the notes and hides of this link (never erased silently).
    // Read from the sealed copy, so it is true with the Calendrier off or just opened; the same list is what goes.
    const announced = await announceLinkEntries(id);
    // A sealed copy that cannot be read announces nothing and would leave a dead link with no floor: refused, visibly.
    if (announced === null) {
      showToast(m.timetable_remove_blocked_unreadable(), 'error');
      return;
    }
    // The removal always writes the link's floor (a note another device wrote on it is dropped when it syncs).
    const owed = ` ${m.timetable_remove_confirm_layer()}`;
    const ok = await showConfirm(
      `${m.timetable_remove_confirm_title()} ${m.timetable_remove_confirm_body()}${owed}`,
      {
        confirmLabel: m.timetable_remove_confirm_yes(),
        danger: true,
      }
    );
    if (!ok) return;
    try {
      await dropLink(id, announced);
    } catch (err) {
      showToast(
        err instanceof LinkRemovalRefused ? refusalText(err.reason) : timetableErrorText(err),
        'error'
      );
    }
  }
</script>

<section class="space-y-6" data-settings-timetable>
  <p class="text-text-muted text-sm">{m.timetable_settings_intro()}</p>

  <Toggle
    bind:checked={enabled}
    label={m.timetable_enable_label()}
    hint={m.timetable_enable_hint()}
    busy={switching}
    layout="row"
    onchange={(next) => void setSwitch(next)}
  />

  <div class="space-y-3">
    <h3 class="text-text-main text-base font-bold">{m.timetable_links_heading()}</h3>
    {#if !account || account.links.length === 0}
      <p class="text-text-muted text-sm">{m.timetable_no_links()}</p>
    {:else}
      {#each account.links as link (link.id)}
        <div
          class="border-cn-border bg-cn-surface space-y-2 rounded-2xl border p-3"
          data-link-row={link.id}
        >
          <div class="flex items-center gap-2">
            <span class="h-3 w-3 shrink-0 rounded-full" style:background={link.color}></span>
            <Input
              class="min-w-0 flex-1"
              value={link.name}
              aria-label={m.timetable_link_name_aria()}
              onchange={(e) => void rename(link.id, e.currentTarget.value)}
            />
            <Button
              variant="secondary"
              size="compact"
              onclick={() => void runTest({ id: link.id }, link.id)}
              data-test-link={link.id}
            >
              {m.timetable_test_button()}
            </Button>
            <Button
              variant="danger-outline"
              size="compact"
              onclick={() => void remove(link.id)}
              data-remove-link={link.id}
            >
              {m.timetable_remove_button()}
            </Button>
          </div>
          <p class="text-text-muted truncate text-xs">{link.maskedUrl}</p>
          {#if tests[link.id]}
            <p
              class="text-xs {tests[link.id].ok ? 'text-green-ok' : 'text-amber-warn-text'}"
              role="status"
            >
              {tests[link.id].text}
            </p>
          {/if}
          <div class="flex flex-wrap gap-1.5" role="group" aria-label={m.timetable_field_color()}>
            {#each LINK_PALETTE as color (color)}
              <Button
                variant="bare"
                class="h-6 w-6 rounded-full {link.color === color
                  ? 'ring-text-main ring-2 ring-offset-2'
                  : ''}"
                style="background:{color}"
                aria-label={m.timetable_color_option({ color })}
                aria-pressed={link.color === color}
                onclick={() => void recolor(link.id, color)}
              ></Button>
            {/each}
          </div>
        </div>
      {/each}
    {/if}
  </div>

  <form
    class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-3"
    onsubmit={(e) => {
      e.preventDefault();
      void add();
    }}
    data-add-link-form
  >
    <h3 class="text-text-main text-base font-bold">{m.timetable_add_heading()}</h3>
    <Input
      label={m.timetable_field_url()}
      placeholder={m.timetable_field_url_placeholder()}
      bind:value={newUrl}
      autocomplete="off"
    />
    {#if emseRecognised}
      <p class="text-green-ok text-xs" data-emse-recognised>{m.timetable_emse_recognised()}</p>
    {/if}
    <Input
      label={m.timetable_field_name()}
      bind:value={newName}
      oninput={() => (nameTouched = true)}
    />
    <div class="flex flex-wrap gap-1.5" role="group" aria-label={m.timetable_field_color()}>
      {#each LINK_PALETTE as color (color)}
        <Button
          variant="bare"
          class="h-6 w-6 rounded-full {newColor === color
            ? 'ring-text-main ring-2 ring-offset-2'
            : ''}"
          style="background:{color}"
          aria-label={m.timetable_color_option({ color })}
          aria-pressed={newColor === color}
          onclick={() => (newColor = color)}
        ></Button>
      {/each}
    </div>
    {#if formError}<p class="text-red-err text-sm" role="alert">{formError}</p>{/if}
    <div class="flex gap-2">
      <Button type="submit" disabled={adding || !newUrl.trim() || !newName.trim()}>
        {m.timetable_add_button()}
      </Button>
      <Button
        variant="secondary"
        disabled={!newUrl.trim()}
        onclick={() => void runTest({ url: newUrl.trim() }, 'new')}
      >
        {m.timetable_test_button()}
      </Button>
    </div>
    {#if tests['new']}
      <p class="text-xs {tests['new'].ok ? 'text-green-ok' : 'text-amber-warn-text'}" role="status">
        {tests['new'].text}
      </p>
    {/if}
  </form>

  {#if account?.enabled}
    <SettingsTimetablePersonal />
  {/if}

  <div class="border-cn-border bg-cn-surface space-y-2 rounded-2xl border p-3" data-timetable-help>
    <h3 class="text-text-main text-base font-bold">{m.timetable_help_heading()}</h3>
    <ol class="text-text-main list-decimal space-y-1 pl-5 text-sm">
      <li>{m.timetable_help_step1()}</li>
      <li>{m.timetable_help_step2()}</li>
      <li>{m.timetable_help_step3()}</li>
      <li>{m.timetable_help_step4()}</li>
    </ol>
    <p
      class="bg-banner-warn text-amber-warn-text rounded-lg px-3 py-2 text-sm font-medium"
      data-help-warning
    >
      {m.timetable_help_warning()}
    </p>
  </div>

  <p class="text-text-muted text-xs" data-timetable-privacy>{m.timetable_privacy()}</p>
</section>
