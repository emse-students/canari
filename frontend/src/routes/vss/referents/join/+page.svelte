<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import CodeScanner from '$lib/components/vss/referent/CodeScanner.svelte';
  import ShownCode from '$lib/components/vss/referent/ShownCode.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { dispositifUuid } from '$lib/vss/engine';
  import { cardOf, expectHead } from '$lib/vss/referent/native';
  import { cardText, readInvitation, type Invitation } from '$lib/vss/referent/qr';
  import { spaceFailure } from '$lib/vss/referent/wording';

  /**
   * JOINING A TEAM, FACE TO FACE: this phone scans the invitation on the screen of a referent in post,
   * then shows its own card for them to scan. Nothing of either passes through the server, which could
   * swap them (docs/wiki/protocols/vss-referent-devices.md, "Cooptation is face to face"). The same two steps
   * add a second phone of a referent.
   */
  let invitation = $state<Invitation | null>(null);
  let card = $state<string | null>(null);
  let failure = $state('');

  function accept(text: string): boolean {
    const found = readInvitation(text);
    if (found === null) return false;
    void take(found);
    return true;
  }

  async function take(found: Invitation): Promise<void> {
    failure = '';
    try {
      await expectHead(found.dispositif, found.length, found.head);
      card = await cardOf(found.dispositif);
      invitation = found;
    } catch (e) {
      Log.d('VSS', 'the invitation was not taken', e);
      failure = spaceFailure(e);
    }
  }
</script>

<PageContainer width="reading">
  <PageHeader title={m.vss_ref_join()} backHref="/vss/referents" />
  <div class="space-y-4">
    {#if failure}<p class="text-red-err text-sm" role="alert">{failure}</p>{/if}
    {#if invitation === null || card === null}
      <p class="text-text-main text-sm">{m.vss_ref_join_scan()}</p>
      <CodeScanner {accept} />
    {:else}
      <p class="text-text-main text-sm">{m.vss_ref_join_show()}</p>
      <ShownCode
        text={cardText({ dispositif: invitation.dispositif, card })}
        title={m.vss_ref_card_title()}
      />
      <p class="text-text-muted text-sm">{m.vss_ref_no_recovery()}</p>
      <Button
        class="w-full"
        onclick={() =>
          void goto(
            resolve('/vss/referents/[id]', { id: dispositifUuid(invitation?.dispositif ?? '') })
          )
        }
      >
        {m.vss_ref_join_done()}
      </Button>
    {/if}
  </div>
</PageContainer>
