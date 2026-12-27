<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { Minus, Plus } from '@lucide/svelte';
  import { resizeParty, SEAT_NAME_MAX, type Party } from '$lib/forms/seats';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE SEATS OF ONE ANSWER (G-SEATS): a stepper and one name per guest beyond the respondent.
   * Drawn only on a form that allows more than one seat (`seatsAllowed`); the server judges the rest
   * (the seats the form allows, the capacity, the names), this only asks.
   */
  interface Props {
    /** The seats the form allows, at least 2 (a form of one seat draws nothing). */
    max: number;
    /** The party, bound: the page reads it for the total and the send. */
    party: Party;
    disabled?: boolean;
  }

  let { max, party = $bindable(), disabled = false }: Props = $props();
</script>

<section class="border-cn-border space-y-3 rounded-2xl border p-3" data-testid="seats-picker">
  <div class="flex items-center justify-between gap-3">
    <div>
      <p class="text-text-main text-sm font-semibold">{m.form_seats_label()}</p>
      <p class="text-text-muted text-xs">{m.form_seats_hint()}</p>
    </div>
    <div class="flex items-center gap-2">
      <Button
        variant="ghost"
        size="compact"
        icon
        disabled={disabled || party.seats <= 1}
        aria-label={m.form_seats_less()}
        onclick={() => (party = resizeParty(party, party.seats - 1, max))}
      >
        <Minus size={14} />
      </Button>
      <span class="text-text-main w-6 text-center font-mono" data-testid="seats-count">
        {party.seats}
      </span>
      <Button
        variant="ghost"
        size="compact"
        icon
        disabled={disabled || party.seats >= max}
        aria-label={m.form_seats_more()}
        onclick={() => (party = resizeParty(party, party.seats + 1, max))}
      >
        <Plus size={14} />
      </Button>
    </div>
  </div>
  {#each party.names as _name, index (index)}
    <Input
      label={m.form_seats_guest_label({ n: index + 1 })}
      placeholder={m.form_seats_guest_placeholder()}
      maxlength={SEAT_NAME_MAX}
      {disabled}
      value={party.names[index]}
      oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
        const names = [...party.names];
        names[index] = e.currentTarget.value;
        party = { ...party, names };
      }}
    />
  {/each}
</section>
