<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { OwnDossier } from '$lib/vss/ownDossier.svelte';
  import { peopleReading, phonesBlocked } from '$lib/vss/scheme';
  import { signedName } from '$lib/vss/wording';
  import PhoneTrust from './PhoneTrust.svelte';
  import ReaderList from './ReaderList.svelte';

  /**
   * WHO READS ONE'S REPORT NOW, and keeping somebody out of what comes next. What they already read, they
   * have read: the screen says so before the choice, because no cryptography undoes it.
   */
  interface Props {
    own: OwnDossier;
    nameOf: (account: string) => string;
    /** Runs a change of the report, saying why when it fails. */
    act: (change: () => Promise<void>) => Promise<boolean>;
    busy: boolean;
  }

  let { own, nameOf, act, busy }: Props = $props();

  let chosen = $state<string | null>(null);
  let kept = $state<string[]>([]);

  const reading = $derived(peopleReading(own.scheme.people, own.readers));
  /** Only the phones THIS exclusion cuts off: one an earlier exclusion did was answered for then. */
  const blocked = $derived(
    chosen === null
      ? []
      : phonesBlocked(
          own.scheme.people,
          [...own.excluded, chosen],
          own.readersWithout(chosen, [])
        ).filter((phone) => own.readers.includes(phone.id))
  );
  /** The list may have moved since a phone was switched on: only one still in question counts. */
  const trusted = $derived(kept.filter((id) => blocked.some((phone) => phone.id === id)));
  const after = $derived(
    chosen === null ? [] : peopleReading(own.scheme.people, own.readersWithout(chosen, trusted))
  );

  async function exclude(account: string): Promise<void> {
    if (await act(() => own.exclude(account, trusted))) chosen = null;
  }
</script>

<ul class="space-y-3" data-testid="vss-current-readers">
  {#each reading as person (person.account)}
    <li class="flex items-center justify-between gap-3">
      <div class="min-w-0">
        <p class="text-text-main text-sm font-semibold">{nameOf(person.account)}</p>
        {#if person.root}
          <p class="text-text-muted text-xs">{m.vss_role_root_always()}</p>
        {:else if !signedName(person.account, own.scheme.form?.document, own.document)}
          <p class="text-text-muted text-xs">{m.vss_unnamed_hint()}</p>
        {/if}
      </div>
      {#if !person.root}
        <Button
          variant="secondary"
          size="compact"
          disabled={busy || chosen === person.account}
          aria-label={m.vss_exclude_aria({ name: nameOf(person.account) })}
          onclick={() => {
            chosen = person.account;
            kept = [];
          }}
        >
          {m.vss_exclude()}
        </Button>
      {/if}
    </li>
  {/each}
</ul>

{#if chosen !== null}
  {const account = $derived(chosen)}
  <div class="border-red-err/40 mt-4 rounded-2xl border p-4" data-testid="vss-exclude">
    <p class="text-text-main text-sm font-bold">
      {m.vss_exclude_title({ name: nameOf(account) })}
    </p>
    <p class="text-text-muted mt-1 text-sm">{m.vss_exclude_body()}</p>
    <PhoneTrust phones={blocked} {nameOf} bind:kept disabled={busy} />
    <div class="mt-4">
      <ReaderList people={after} {nameOf} title={m.vss_readers_result()} />
    </div>
    <div class="mt-4 flex flex-wrap justify-end gap-2">
      <Button variant="secondary" disabled={busy} onclick={() => (chosen = null)}>
        {m.common_cancel_button()}
      </Button>
      <Button variant="danger" loading={busy} onclick={() => void exclude(account)}>
        {m.vss_exclude_confirm()}
      </Button>
    </div>
  </div>
{/if}
