<!--
  THE CO-HOST PICKER, AND THE LAST OF THE SEVEN TO READ THE ESTATE THE SAME WAY.

  It is NOT called a partner picker any more, and the word was the whole defect. In this app a
  "partenariat" is a discount an outside business offers students (`asso_partnership_*`, its own
  screen, its own table) - so a label reading "Associations partenaires" named a relationship that
  neither exists nor is checked here. What this control actually does is name the associations
  co-hosting ONE event: it offers every association on the platform, and (since D39, below) ASKS each
  one chosen before its name and colour reach the card. The label and its hint now say exactly that, which is the
  arbitration ("toute asso, et le libelle le dit") rather than a narrowing nobody asked for.

  SINCE D39 (user, 2026-10-04) NAMING ONE ASKS IT. Each chip says where that association stands -
  accepted (it co-organises: rights and reach), pending (asked, no answer yet: nothing of it on the
  event), or new (asked when the form is saved). Removing a pending chip withdraws the proposal,
  removing an accepted one ends the co-organisation. A refused association is listed under the chips
  and is not offered again: its refusal stands.

  This one is a multi-select over its own dropdown rather than the single-choice `Picker`. It reads
  the SAME grouping helper, so
  the order and the two headings are decided in one place for every picker in the app.

  It also used to render `candidates.slice(0, 12)`, which is the "12" a user counted: the estate is
  larger than that, the list has scrolled since it was written (`max-h-48 overflow-y-auto`), and a
  cap with a scroll box under it only hides rows. Searching narrowed the list but the cap still cut
  whatever the search left, so an association past the twelfth was unreachable by browsing AND could
  be hidden from a search that matched too many names.

  TYPING OPENS THE LIST, NOT ONLY FOCUSING (user, 2026-10-13: two picked, "BD" typed, nothing). A
  pick is a mousedown whose default is prevented, so the field KEEPS focus - and a field that keeps
  focus never fires `focus` again. The list was opened by `focus` alone and closed by every pick, so
  after the first pick no keystroke could bring it back until the user left the field and returned:
  "pas toujours". The list now opens on input too, closes when focus leaves the picker (no timer:
  the prevented mousedown is what keeps a pick from blurring), and a search matching nothing SAYS so.
-->
<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { onMount } from 'svelte';
  import {
    listAssociations,
    type Association,
    type CalendarEventCoOrganiserState,
  } from '$lib/associations/api';
  import { associationDescriptions, associationSelectGroups } from '$lib/associations/selectGroups';
  import { MAX_CO_ORGANISERS, MAX_ORGANISING_ASSOCIATIONS } from '$lib/calendar/coOrganiserCap';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { X, Users } from '@lucide/svelte';

  interface Props {
    /** Selected co-owner association IDs (bindable). */
    selectedIds: string[];
    /** Association excluded from candidates (the event's primary owner). */
    excludeId?: string;
    /** The server's state of each co-organiser of an existing event (D39); empty for a new one. */
    states?: CalendarEventCoOrganiserState[];
  }

  let { selectedIds = $bindable([]), excludeId = '', states = [] }: Props = $props();

  const statusById = $derived(new Map(states.map((s) => [s.associationId, s.status])));
  /** Refused associations: shown, never offered again (the refusal stands). */
  const refused = $derived(states.filter((s) => s.status === 'refused'));

  /** The badge of one chip: its server state, or "will be asked" for one added in this form. */
  function statusLabel(id: string): string {
    const status = statusById.get(id);
    if (status === 'accepted') return m.asso_calendar_co_owner_status_accepted();
    if (status === 'pending') return m.asso_calendar_co_owner_status_pending();
    return m.asso_calendar_co_owner_status_new();
  }

  let allAssociations = $state<Association[]>([]);
  let searchQuery = $state('');
  let dropdownOpen = $state(false);

  onMount(async () => {
    try {
      allAssociations = await listAssociations();
    } catch (e) {
      Log.d(
        'CoOwnerPicker',
        `the association directory did not load, nothing to offer: ${String(e)}`
      );
      allAssociations = [];
    }
  });

  /**
   * THE CAP (user, 2026-10-10): four associations in total, so three co-organisers. At it the
   * picker offers nothing more and says why; the server refuses the same overflow with a typed
   * code, so this is the form's courtesy and the server's rule is the safety net.
   */
  const atCap = $derived(selectedIds.length >= MAX_CO_ORGANISERS);

  const candidates = $derived(
    allAssociations.filter(
      (a) =>
        !atCap &&
        a.id !== excludeId &&
        !selectedIds.includes(a.id) &&
        statusById.get(a.id) !== 'refused' &&
        (searchQuery.trim() === '' || a.name.toLowerCase().includes(searchQuery.toLowerCase()))
    )
  );

  const groups = $derived(associationSelectGroups(candidates));

  /** A typed search that leaves nothing to offer is answered, never shown as an empty nothing. */
  const noMatch = $derived(!atCap && searchQuery.trim() !== '' && candidates.length === 0);

  /** Focus leaving the picker (input and its options) closes the list; moving inside it does not. */
  function closeOnFocusLeave(e: FocusEvent) {
    const wrapper = e.currentTarget as HTMLElement;
    if (e.relatedTarget instanceof Node && wrapper.contains(e.relatedTarget)) return;
    dropdownOpen = false;
  }

  const selected = $derived(allAssociations.filter((a) => selectedIds.includes(a.id)));

  /**
   * The small line that tells homonyms apart (campus, formation, promo year of a logo-less list),
   * from the shared util: computed over what is on screen, the offered rows AND the chosen ones.
   */
  const descriptions = $derived(associationDescriptions([...candidates, ...selected]));

  function add(id: string) {
    if (!selectedIds.includes(id)) selectedIds = [...selectedIds, id];
    searchQuery = '';
    dropdownOpen = false;
  }

  function remove(id: string) {
    selectedIds = selectedIds.filter((x) => x !== id);
  }
</script>

<div class="border-cn-border/70 bg-cn-bg/30 space-y-2 rounded-xl border p-3">
  <p class="text-text-muted flex items-center gap-1 text-xs font-bold">
    <Users size={14} />
    {m.asso_calendar_co_owner_label()}
    <span class="text-text-muted ml-auto font-normal normal-case" data-co-owner-counter>
      {m.asso_calendar_co_owner_counter({
        count: selectedIds.length + 1,
        max: MAX_ORGANISING_ASSOCIATIONS,
      })}
    </span>
  </p>
  <p class="text-text-muted text-xs">{m.asso_calendar_co_owner_hint()}</p>
  {#if selected.length > 0}
    <div class="flex flex-wrap gap-1.5">
      {#each selected as asso (asso.id)}
        <span
          class="border-cn-border text-text-main inline-flex items-center gap-1 rounded-full border bg-(--cn-surface) px-2.5 py-1 text-xs font-semibold"
        >
          {#if asso.color}
            <span
              class="inline-block h-2 w-2 shrink-0 rounded-full"
              style="background:{asso.color}"
            ></span>
          {/if}
          {asso.name}
          {#if descriptions.get(asso.id)}
            <span class="text-text-muted text-xs">{descriptions.get(asso.id)}</span>
          {/if}
          <span
            class="text-text-muted font-normal"
            data-co-owner-status={statusById.get(asso.id) ?? 'new'}
          >
            {statusLabel(asso.id)}
          </span>
          <Button
            variant="bare"
            type="button"
            onclick={() => remove(asso.id)}
            class="text-text-muted ml-0.5 transition-colors hover:text-red-500"
            aria-label={m.asso_calendar_co_owner_remove_aria({ name: asso.name })}
          >
            <X size={12} />
          </Button>
        </span>
      {/each}
    </div>
  {/if}
  {#if refused.length > 0}
    <p class="text-text-muted text-xs">
      {m.asso_calendar_co_owner_refused_line({ names: refused.map((s) => s.name).join(', ') })}
    </p>
  {/if}
  {#if atCap}
    <p
      class="border-cn-border text-text-muted rounded-lg border border-dashed px-2.5 py-1.5 text-xs"
    >
      {m.asso_calendar_co_owner_cap_reached({ max: MAX_ORGANISING_ASSOCIATIONS })}
    </p>
  {/if}
  <div onfocusout={closeOnFocusLeave}>
    <div>
      <Input
        type="text"
        placeholder={m.asso_calendar_co_owner_search_placeholder()}
        bind:value={searchQuery}
        onfocus={() => (dropdownOpen = true)}
        oninput={() => (dropdownOpen = true)}
      />
    </div>
    <!-- A zero-height anchor: the dropdown is absolute inside it, never beside the field. -->
    <div class="relative">
      {#if dropdownOpen && candidates.length > 0}
        <div
          class="border-cn-border bg-cn-surface absolute z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border shadow-lg"
        >
          {#each groups as group (group.label)}
            <p class="text-text-muted bg-cn-bg/40 px-3 py-1 text-xs font-bold">
              {group.label}
            </p>
            <ul>
              {#each group.items as asso (asso.id)}
                <li>
                  <Button
                    variant="bare"
                    type="button"
                    onmousedown={(e) => {
                      e.preventDefault();
                      add(asso.id);
                    }}
                    class="{group.muted
                      ? 'text-text-muted'
                      : 'text-text-main'} hover:bg-accent/10 flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors"
                  >
                    {#if asso.color}
                      <span
                        class="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                        style="background:{asso.color}"
                      ></span>
                    {/if}
                    {asso.name}
                    {#if descriptions.get(asso.id)}
                      <span class="text-text-muted text-xs">{descriptions.get(asso.id)}</span>
                    {/if}
                  </Button>
                </li>
              {/each}
            </ul>
          {/each}
        </div>
      {:else if dropdownOpen && noMatch}
        <p
          class="border-cn-border bg-cn-surface text-text-muted absolute z-20 mt-1 w-full rounded-xl border px-3 py-2 text-sm shadow-lg"
          data-co-owner-no-match
        >
          {m.asso_calendar_co_owner_no_match({ query: searchQuery.trim() })}
        </p>
      {/if}
    </div>
  </div>
</div>
