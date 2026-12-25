<script lang="ts">
  /**
   * "ENVOYER L'HISTORIQUE DES MESSAGES" - the start date of a history grant (owner, 2026-11-25).
   *
   * Four shortcuts (24 h, 7 days, 30 days, everything) and a calendar date; the send itself is the
   * caller's (`grantHistoryToNewcomer`). A date in the future is refused here rather than turned
   * into one: there is nothing to send from it. The mechanism and its decisions:
   * docs/wiki/protocols/history-reconciliation.md#a-member-may-send-their-history-to-a-newcomer-owner-2026-11-25.
   */
  import { SvelteSet } from 'svelte/reactivity';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import { m } from '$lib/paraglide/messages';
  import { grantSinceFor, grantSinceForDate, type GrantPreset } from '$lib/utils/chat/historyGrant';
  import { membersByFamilyName } from '$lib/utils/users/memberOrder.svelte';
  import { sendGrantsPerPerson, type GrantPerson } from '$lib/utils/chat/historyOffer';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** Everyone the addition named. One person: no list, the dialog speaks of them by name. */
    people: GrantPerson[];
    onClose: () => void;
    /**
     * Sends ONE person's grant from `since` (server-clock ms, `0` = everything); throws when it could
     * not. Called once per ticked person: a failure is said for that person and stops no other.
     */
    onSend: (id: string, since: number) => Promise<void>;
  }

  let { people, onClose, onSend }: Props = $props();

  const single = $derived(people.length === 1);
  // By family name, like every member list (`membersByFamilyName`): a row is drawn once its name is
  // known, then never moves.
  const memberOrder = membersByFamilyName(() => people.map((p) => p.id));
  const ordered = $derived(
    memberOrder.current
      .map((id) => people.find((p) => p.id === id))
      .filter((p): p is GrantPerson => p !== undefined)
  );
  const name = $derived(people[0]?.name ?? '');
  /** Ticked at first: whoever can still receive it. Untick to leave someone out. */
  // svelte-ignore state_referenced_locally
  const ticked = new SvelteSet<string>(
    people.filter((p) => p.standing === 'available').map((p) => p.id)
  );
  /** Whoever the grant already reached from this dialog: never sent again by a retry. */
  const done = new SvelteSet<string>();
  let failedIds = $state<string[]>([]);

  type Choice = GrantPreset | 'date';
  const choices: { key: Choice; label: () => string }[] = [
    { key: '24h', label: () => m.chat_history_grant_24h() },
    { key: '7d', label: () => m.chat_history_grant_7d() },
    { key: '30d', label: () => m.chat_history_grant_30d() },
    { key: 'everything', label: () => m.chat_history_grant_everything() },
    { key: 'date', label: () => m.chat_history_grant_date() },
  ];

  let choice = $state<Choice>('7d');
  let date = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);

  async function send() {
    const now = Date.now();
    const since = choice === 'date' ? grantSinceForDate(date, now) : grantSinceFor(choice, now);
    if (since === null) {
      Log.d('HISTORY_GRANT', `picked date "${date}" refused - not a past date`);
      error = m.chat_history_grant_bad_date();
      return;
    }
    // From `people`, never the partial `ordered`: names still arriving must not drop a ticked person.
    const orderedIds = new Set(ordered.map((p) => p.id));
    const ids = [
      ...ordered.filter((p) => ticked.has(p.id)),
      ...people.filter((p) => ticked.has(p.id) && !orderedIds.has(p.id)),
    ].map((p) => p.id);
    Log.i('HISTORY_GRANT', `grant confirmed: ${choice}, ${ids.length} person(s)`);
    busy = true;
    error = null;
    failedIds = [];
    try {
      const failed = await sendGrantsPerPerson(ids, done, (id) => onSend(id, since));
      failedIds = [...failed.keys()];
      if (failed.size === 0) onClose();
      else if (single) error = m.chat_history_grant_failed();
    } finally {
      busy = false;
    }
  }
</script>

<Modal
  variant="form"
  open
  title={single ? m.chat_history_grant_title({ name }) : m.chat_history_grant_title_many()}
  dismissible={!busy}
  onClose={() => !busy && onClose()}
>
  <div class="space-y-4" data-testid="history-grant-dialog">
    <p class="text-text-muted text-sm">
      {single
        ? m.chat_history_grant_description({ name })
        : m.chat_history_grant_description_many()}
    </p>
    {#if !single}
      <fieldset class="space-y-2" data-testid="history-grant-people">
        <legend class="text-text-main mb-1 text-sm font-medium">
          {m.chat_history_grant_people()}
        </legend>
        {#each ordered as p (p.id)}
          <label class="text-text-main flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              data-testid="history-grant-person"
              checked={ticked.has(p.id) && !done.has(p.id)}
              disabled={busy || p.standing !== 'available' || done.has(p.id)}
              onchange={(e) => {
                if (e.currentTarget.checked) ticked.add(p.id);
                else ticked.delete(p.id);
              }}
            />
            <span>{p.name}</span>
            {#if p.standing === 'received' || done.has(p.id)}
              <span class="text-text-muted">{m.chat_history_grant_received()}</span>
            {:else if p.standing === 'left'}
              <span class="text-text-muted">{m.chat_history_grant_left()}</span>
            {:else if failedIds.includes(p.id)}
              <span role="alert" class="text-red-err">
                {m.chat_history_grant_failed_for({ name: p.name })}
              </span>
            {/if}
          </label>
        {/each}
      </fieldset>
    {/if}
    <fieldset class="space-y-2">
      {#each choices as c (c.key)}
        <label class="text-text-main flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="history-grant-since"
            value={c.key}
            checked={choice === c.key}
            onchange={() => {
              choice = c.key;
              error = null;
            }}
          />
          {c.label()}
        </label>
      {/each}
    </fieldset>
    {#if choice === 'date'}
      <Input type="date" bind:value={date} label={m.chat_history_grant_date()} />
    {/if}
    {#if error}
      <p role="alert" class="text-red-err text-sm">{error}</p>
    {/if}
    <div class="flex justify-end gap-2">
      <Button variant="ghost" disabled={busy} onclick={onClose}>
        {m.chat_history_grant_cancel()}
      </Button>
      <Button
        disabled={busy || ticked.size === 0 || memberOrder.pending > 0}
        onclick={() => void send()}
        data-testid="history-grant-send"
      >
        {m.chat_history_grant_send()}
      </Button>
    </div>
  </div>
</Modal>
