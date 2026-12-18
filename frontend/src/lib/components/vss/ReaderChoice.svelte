<script lang="ts">
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import { m } from '$lib/paraglide/messages';
  import { peopleReading, phonesBlocked, type Referent, type Scheme } from '$lib/vss/scheme';
  import { signedName } from '$lib/vss/wording';
  import PhoneTrust from './PhoneTrust.svelte';
  import ReaderList from './ReaderList.svelte';

  /**
   * WHO READS A REPORT, chosen before it is filed. Everybody does unless kept out; the salaried
   * referent always does, so that a report is never read by nobody.
   */
  interface Props {
    scheme: Scheme;
    nameOf: (account: string) => string;
    /** The accounts kept out, bound. */
    excluded: string[];
    /** The phones trusted in spite of an exclusion, bound. */
    kept: string[];
    disabled?: boolean;
  }

  let {
    scheme,
    nameOf,
    excluded = $bindable(),
    kept = $bindable(),
    disabled = false,
  }: Props = $props();

  const blocked = $derived(
    phonesBlocked(scheme.people, excluded, scheme.referents.readers(excluded, []))
  );
  const reading = $derived(peopleReading(scheme.people, scheme.referents.readers(excluded, kept)));

  function hintOf({ account, root }: Referent): string | undefined {
    if (root) return m.vss_role_root_always();
    return signedName(account, scheme.form?.document) ? undefined : m.vss_unnamed_hint();
  }

  function setReads(account: string, reads: boolean): void {
    const next = reads ? excluded.filter((other) => other !== account) : [...excluded, account];
    const asked = phonesBlocked(scheme.people, next, scheme.referents.readers(next, []));
    excluded = next;
    // A phone no longer in question is not kept: it would survive a later exclusion unasked.
    kept = kept.filter((id) => asked.some((phone) => phone.id === id));
  }
</script>

<div class="space-y-3">
  {#each scheme.people as person (person.account)}
    <Toggle
      checked={!excluded.includes(person.account)}
      label={nameOf(person.account)}
      hint={hintOf(person)}
      layout="row"
      disabled={disabled || person.root}
      onchange={(reads) => setReads(person.account, reads)}
    />
  {/each}
</div>
<PhoneTrust phones={blocked} {nameOf} bind:kept {disabled} />
<div class="border-cn-border mt-5 border-t pt-4">
  <ReaderList people={reading} {nameOf} title={m.vss_readers_result()} />
</div>
