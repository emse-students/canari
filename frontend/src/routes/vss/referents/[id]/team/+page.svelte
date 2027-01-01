<script lang="ts">
  import { onMount } from 'svelte';
  import {
    CircleHelp,
    Crown,
    Monitor,
    RefreshCw,
    ShieldCheck,
    Smartphone,
    UserPlus,
  } from '@lucide/svelte';
  import { page } from '$app/state';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import CodeScanner from '$lib/components/vss/referent/CodeScanner.svelte';
  import ShownCode from '$lib/components/vss/referent/ShownCode.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import CheckboxGroup from '$lib/components/ui/CheckboxGroup.svelte';
  import InfoTip from '$lib/components/ui/InfoTip.svelte';
  import { m } from '$lib/paraglide/messages';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { Log } from '$lib/utils/Log';
  import { readCard, type StrongActRequest, type TeamAct } from '$lib/vss/referent/native';
  import { invitationText, readCardText } from '$lib/vss/referent/qr';
  import { Desk, Team } from '$lib/vss/referent/space.svelte';
  import {
    deletedAccounts,
    journalLine,
    PLATFORM_WEB,
    platformName,
    serverName,
    singlePhoneNudge,
    spaceFailure,
    webDeviceNotices,
  } from '$lib/vss/referent/wording';
  import { signedName } from '$lib/vss/wording';
  import {
    fingerprintIfJudged,
    groupedHex,
    shortFingerprint,
    type Fingerprint,
  } from '$lib/vss/pinText';

  /**
   * THE TEAM, judged on this phone from the signed chain: who is in post, what waits for a second
   * signature, and the journal of every act. A referent is added face to face; a removal, a phone added
   * for somebody else and a new root take the root, or two confirmed referents
   * (docs/wiki/protocols/vss-dossiers.md, "The referent chain").
   */
  const id = $derived(page.params.id ?? '');
  const team = $derived(new Team(id));

  let failure = $state('');
  let busy = $state(false);
  let adding = $state(false);
  let scanned = $state<{ account: string; device: string; platform: number; card: string } | null>(
    null
  );
  /** The proposed phone being approved: its card must be scanned again, by this approver. */
  let approving = $state<string | null>(null);
  let removing = $state<string | null>(null);
  let alsoRemove = $state<string[]>([]);
  let profileNames = $state<Record<string, string>>({});
  /** Colleagues in post whose account was deleted: reports still reach them until they are removed. */
  let deleted = $state<string[]>([]);

  const view = $derived(team.view);
  const webNotices = $derived(view ? webDeviceNotices(view, nameOf) : []);
  const nudge = $derived(view ? singlePhoneNudge(view) : false);
  const me = $derived(view?.me.account ?? null);
  const mine = $derived(view?.referents.find((r) => r.account === me) ?? null);
  const iAmRoot = $derived(mine?.root ?? false);
  const iAmConfirmed = $derived(mine?.confirmed ?? false);
  /** No act while one is in doubt: it is settled first, by the retry button. */
  const locked = $derived(busy || team.pending !== null);

  /**
   * The name colleagues signed; else the profile's, which only the server vouches for, so it is
   * said to be the server's; else the start of the account.
   */
  function nameOf(account: string): string {
    const signed = signedName(account, team.document);
    if (signed) return signed;
    const profile = profileNames[account];
    return profile
      ? m.vss_ref_server_name({ name: profile })
      : m.vss_referent_unnamed({ ref: account.slice(0, 6) });
  }

  /** A name only the profile vouches for: no colleague signed one yet. */
  function unconfirmed(account: string): boolean {
    return signedName(account, team.document) === null && Boolean(profileNames[account]);
  }

  async function learnNames(): Promise<void> {
    const accounts = [
      ...(view?.referents ?? []).map((r) => r.account),
      ...(view?.journal ?? []).flatMap((line) => (line.account ? [line.account] : [])),
      ...(scanned ? [scanned.account] : []),
    ];
    const found: Record<string, string> = { ...profileNames };
    for (const account of accounts) {
      if (found[account]) continue;
      const name = await serverName(account);
      if (name) found[account] = name;
    }
    profileNames = found;
    deleted = await deletedAccounts((view?.referents ?? []).map((r) => r.account));
  }

  async function load(): Promise<void> {
    failure = '';
    try {
      await team.sync();
      await learnNames();
    } catch (e) {
      Log.d('VSS', 'the team was not read', e);
      failure = spaceFailure(e);
    }
  }

  /** Signs and sends an act, then hands a newcomer the past (the walk of every dossier). */
  async function run(act: TeamAct, handover = false): Promise<void> {
    busy = true;
    failure = '';
    try {
      await team.act(act);
      if (handover) await new Desk(team).walk();
      await learnNames();
    } catch (e) {
      Log.d('VSS', 'the act was not taken', e);
      failure = spaceFailure(e);
    } finally {
      busy = false;
    }
  }

  /** Sends again the act whose answer was lost: the same bytes, never a new act. */
  async function retry(): Promise<void> {
    busy = true;
    failure = '';
    try {
      await team.retry();
      await new Desk(team).walk();
    } catch (e) {
      Log.d('VSS', 'the act was not taken again', e);
      failure = spaceFailure(e);
    } finally {
      busy = false;
    }
  }

  /** Strong acts: the root signs alone, a confirmed referent proposes. */
  const strong = (act: StrongActRequest): TeamAct =>
    iAmRoot ? { kind: 'strong', act } : { kind: 'propose', act };

  function accept(text: string): boolean {
    const found = readCardText(text);
    if (found === null || found.dispositif !== team.hex) return false;
    if (approving !== null) {
      const proposal = approving;
      approving = null;
      void run({ kind: 'approve', proposal, card: found.card });
      return true;
    }
    void readCard(team.hex, found.card)
      .then(async (card) => {
        scanned = { ...card, card: found.card };
        await learnNames();
      })
      .catch((e: unknown) => {
        Log.d('VSS', 'the card was refused', e);
        failure = spaceFailure(e);
      });
    return true;
  }

  /** What signing the scanned card does: a newcomer, one's own phone, or a colleague's lost phone. */
  const scannedAct = $derived.by((): TeamAct | null => {
    if (!scanned || !view) return null;
    if (scanned.account === me) return { kind: 'add-own-device', card: scanned.card };
    if (!view.referents.some((r) => r.account === scanned?.account)) {
      return { kind: 'add-referent', card: scanned.card };
    }
    return iAmRoot || iAmConfirmed ? strong({ kind: 'add-device', card: scanned.card }) : null;
  });

  async function signScanned(): Promise<void> {
    const act = scannedAct;
    if (!act) return;
    await run(act, true);
    if (!failure) {
      scanned = null;
      adding = false;
    }
  }

  async function confirmReferent(account: string): Promise<void> {
    if (!(await showConfirm(m.vss_ref_confirm_confirm({ name: nameOf(account) })))) return;
    await run({ kind: 'confirm-referent', account });
  }

  async function remove(account: string): Promise<void> {
    const accounts = [account, ...alsoRemove];
    const names = accounts.map(nameOf).join(', ');
    const message = iAmRoot
      ? m.vss_ref_remove_confirm({ names })
      : m.vss_ref_remove_propose({ names });
    if (!(await showConfirm(message, { danger: true }))) return;
    await run(strong({ kind: 'remove-referents', accounts }));
    removing = null;
    alsoRemove = [];
  }

  async function succeed(account: string): Promise<void> {
    const message = iAmRoot
      ? m.vss_ref_succeed_confirm({ name: nameOf(account) })
      : m.vss_ref_succeed_propose({ name: nameOf(account) });
    if (!(await showConfirm(message, { danger: true }))) return;
    await run(strong({ kind: 'succeed-root', account }));
  }

  async function leave(): Promise<void> {
    if (!(await showConfirm(m.vss_ref_leave_confirm(), { danger: true }))) return;
    await run({ kind: 'leave' });
  }

  async function removeOwnDevice(device: string): Promise<void> {
    if (!(await showConfirm(m.vss_ref_remove_device_confirm(), { danger: true }))) return;
    await run({ kind: 'remove-own-device', device });
  }

  /**
   * THE FINGERPRINT the root compares with the pin tool's output before a release carries it
   * (docs/wiki/vss-first-scheme.md). Computed from the served chain, and shown only when the checkpoint
   * agrees with the head this phone judged: a disagreement is logged and nothing is drawn.
   */
  let fingerprint = $state<Fingerprint | null>(null);
  $effect(() => {
    const length = view?.length;
    const head = view?.head;
    const chain = team.served;
    if (!length || !head || chain.length < length) {
      fingerprint = null;
      return;
    }
    // A result that arrives after the view moved on is stale: the cleanup drops it.
    let current = true;
    fingerprintIfJudged(id, chain, length, head, (line) => Log.d('VSS', line)).then(
      (f) => {
        if (current) fingerprint = f;
      },
      (e) => {
        Log.d('VSS', 'the fingerprint could not be computed', e);
        if (current) fingerprint = null;
      }
    );
    return () => {
      current = false;
    };
  });

  onMount(() => void load());
</script>

<PageContainer width="reading">
  <PageHeader title={m.vss_ref_team()} backHref={`/vss/referents/${id}`} />
  <div class="space-y-6">
    {#if failure}
      <p class="text-red-err text-sm" role="alert">{failure}</p>
      {#if team.pending}
        <Button variant="secondary" loading={busy} onclick={() => void retry()}>
          {m.common_retry_button()}
        </Button>
      {:else}
        <Button variant="secondary" onclick={() => void load()}>
          <RefreshCw size={16} class="mr-1.5" />{m.common_retry_button()}
        </Button>
      {/if}
    {/if}

    {#if !view}
      <p class="text-text-muted py-16 text-center text-sm" role="status">{m.common_loading()}</p>
    {:else}
      <section class="space-y-3">
        {#if adding}
          <div class="border-cn-border bg-cn-surface space-y-4 rounded-2xl border p-5">
            {#if scanned}
              <p class="text-text-main text-sm font-bold">
                {nameOf(scanned.account)} · {platformName(scanned.platform)}
              </p>
              {#if scannedAct === null}
                <p class="text-text-muted text-sm">{m.vss_ref_add_not_yours()}</p>
              {:else}
                <p class="text-text-muted text-sm">
                  {scannedAct.kind === 'add-referent'
                    ? m.vss_ref_add_referent_hint()
                    : scannedAct.kind === 'add-own-device'
                      ? m.vss_ref_add_own_hint()
                      : iAmRoot
                        ? m.vss_ref_add_phone_root_hint()
                        : m.vss_ref_add_phone_propose_hint()}
                </p>
                <Button loading={busy} disabled={locked} onclick={() => void signScanned()}>
                  {m.vss_ref_add_sign()}
                </Button>
              {/if}
              <Button variant="ghost" onclick={() => (scanned = null)}>
                {m.common_cancel_button()}
              </Button>
            {:else}
              <p class="text-text-main text-sm">{m.vss_ref_invite_show()}</p>
              <ShownCode
                text={invitationText({
                  dispositif: team.hex,
                  length: view.length,
                  head: view.head,
                })}
                title={view.name}
              />
              <p class="text-text-main text-sm">{m.vss_ref_invite_scan()}</p>
              <CodeScanner {accept} />
              <Button variant="ghost" onclick={() => (adding = false)}>
                {m.common_cancel_button()}
              </Button>
            {/if}
          </div>
        {:else}
          <Button onclick={() => (adding = true)}>
            <UserPlus size={16} class="mr-1.5" />{m.vss_ref_add()}
          </Button>
        {/if}
      </section>

      {#if fingerprint}
        <section class="space-y-2" data-testid="vss-fingerprint">
          <div class="flex items-center gap-1">
            <h2 class="text-text-main font-bold">{m.vss_ref_pin_title()}</h2>
            <InfoTip label={m.vss_ref_pin_title()} text={m.vss_ref_pin_tip()} />
          </div>
          <p class="text-text-main font-mono text-sm break-words select-all">
            {shortFingerprint(fingerprint)}
          </p>
          <details class="text-text-muted text-xs">
            <summary>{m.vss_ref_pin_full()}</summary>
            <p class="font-mono break-words select-all">{groupedHex(fingerprint.genesis)}</p>
            <p class="font-mono break-words select-all">
              {fingerprint.length} - {groupedHex(fingerprint.hash)}
            </p>
          </details>
        </section>
      {/if}

      {#if view.proposals.length > 0}
        <section class="space-y-3">
          <h2 class="text-text-main font-bold">{m.vss_ref_proposals()}</h2>
          <ul class="space-y-3">
            {#each view.proposals as proposal (proposal.hash)}
              <li class="border-cn-border bg-cn-surface space-y-2 rounded-2xl border p-4 text-sm">
                <p class="text-text-main">
                  {journalLine(
                    { kind: 'propose', act: proposal.act },
                    nameOf(proposal.proposer),
                    nameOf
                  )}
                </p>
                {#if proposal.proposer === me}
                  <Button
                    variant="secondary"
                    loading={busy}
                    disabled={locked}
                    onclick={() => void run({ kind: 'withdraw-proposal', proposal: proposal.hash })}
                  >
                    {m.vss_ref_withdraw()}
                  </Button>
                {:else if iAmConfirmed && proposal.act.kind === 'add-device'}
                  {#if approving === proposal.hash}
                    <p class="text-text-muted">{m.vss_ref_approve_scan()}</p>
                    <CodeScanner {accept} />
                    <Button variant="ghost" onclick={() => (approving = null)}>
                      {m.common_cancel_button()}
                    </Button>
                  {:else}
                    <Button
                      loading={busy}
                      disabled={locked}
                      onclick={() => (approving = proposal.hash)}
                    >
                      {m.vss_ref_approve()}
                    </Button>
                  {/if}
                {:else if iAmConfirmed}
                  <Button
                    loading={busy}
                    disabled={locked}
                    onclick={() => void run({ kind: 'approve', proposal: proposal.hash })}
                  >
                    {m.vss_ref_approve()}
                  </Button>
                {/if}
              </li>
            {/each}
          </ul>
        </section>
      {/if}

      {#if webNotices.length > 0}
        <section class="space-y-2" aria-label={m.vss_ref_platform_web()}>
          {#each webNotices as notice (notice.seq)}
            <p
              class="border-cn-border bg-cn-surface text-text-main flex items-center gap-2 rounded-2xl border p-4 text-sm"
              role="status"
              data-testid="vss-web-notice"
            >
              <Monitor size={16} class="text-accent shrink-0" />
              <span class="flex-1">{notice.text}</span>
              <InfoTip label={m.vss_ref_platform_web()} text={m.vss_ref_web_notice_hint()} />
            </p>
          {/each}
        </section>
      {/if}

      {#if nudge}
        <p
          class="border-cn-border bg-cn-surface text-text-main flex items-center gap-2 rounded-2xl border p-4 text-sm"
          role="status"
          data-testid="vss-single-phone-nudge"
        >
          <Smartphone size={16} class="text-accent shrink-0" />
          <span class="flex-1">{m.vss_ref_single_phone()}</span>
          <InfoTip label={m.vss_ref_single_phone()} text={m.vss_ref_single_phone_hint()} />
        </p>
      {/if}

      <section class="space-y-3">
        <h2 class="text-text-main font-bold">{m.vss_ref_in_post()}</h2>
        {#if deleted.length > 0}
          <p class="text-red-err text-sm" role="alert">
            {m.vss_ref_deleted_in_post({ names: deleted.map(nameOf).join(', ') })}
          </p>
        {/if}
        <ul class="space-y-3">
          {#each view.referents as referent (referent.account)}
            <li class="border-cn-border bg-cn-surface space-y-3 rounded-2xl border p-4">
              <p class="text-text-main flex flex-wrap items-center gap-2 font-bold">
                {nameOf(referent.account)}
                {#if unconfirmed(referent.account)}
                  <span
                    title={m.vss_ref_unconfirmed_name()}
                    role="img"
                    aria-label={m.vss_ref_unconfirmed_name()}
                  >
                    <CircleHelp size={14} class="text-text-muted" />
                  </span>
                {/if}
                {#if referent.root}
                  <span class="text-accent inline-flex items-center gap-1 text-xs">
                    <Crown size={14} />{m.vss_ref_root()}
                  </span>
                {:else if referent.confirmed}
                  <span class="text-green-ok inline-flex items-center gap-1 text-xs">
                    <ShieldCheck size={14} />{m.vss_ref_confirmed()}
                  </span>
                {/if}
              </p>
              <ul class="text-text-muted space-y-1 text-xs">
                {#each referent.devices as device (device.id)}
                  <li class="flex items-center gap-2">
                    {#if device.platform === PLATFORM_WEB}
                      <Monitor size={14} />
                    {:else}
                      <Smartphone size={14} />
                    {/if}{platformName(device.platform)}
                    {#if device.mine}· {m.vss_ref_this_phone()}{/if}
                    {#if referent.account === me && !device.mine && referent.devices.length > 1}
                      <Button
                        variant="ghost"
                        loading={busy}
                        disabled={locked}
                        onclick={() => void removeOwnDevice(device.id)}
                      >
                        {m.vss_ref_remove_device()}
                      </Button>
                    {/if}
                  </li>
                {/each}
              </ul>
              {#if referent.account === me}
                {#if !referent.root}
                  <Button
                    variant="danger-outline"
                    loading={busy}
                    disabled={locked}
                    onclick={() => void leave()}
                  >
                    {m.vss_ref_leave()}
                  </Button>
                {/if}
              {:else}
                <div class="flex flex-wrap gap-2">
                  {#if iAmRoot && !referent.confirmed}
                    <Button
                      variant="secondary"
                      loading={busy}
                      disabled={locked}
                      onclick={() => void confirmReferent(referent.account)}
                    >
                      {m.vss_ref_confirm()}
                    </Button>
                  {/if}
                  {#if (iAmRoot || iAmConfirmed) && !referent.root}
                    <Button
                      variant="secondary"
                      loading={busy}
                      disabled={locked}
                      onclick={() => void succeed(referent.account)}
                    >
                      {m.vss_ref_succeed()}
                    </Button>
                    <Button
                      variant="danger-outline"
                      onclick={() => {
                        removing = referent.account;
                        alsoRemove = [];
                      }}
                    >
                      {m.vss_ref_remove()}
                    </Button>
                  {/if}
                </div>
                {#if removing === referent.account}
                  <div class="space-y-3">
                    {#if referent.coopted.length > 0}
                      <CheckboxGroup
                        label={m.vss_ref_remove_coopted()}
                        options={referent.coopted
                          .filter((a) => a !== me)
                          .map((a) => ({ value: a, label: nameOf(a) }))}
                        bind:selected={alsoRemove}
                      />
                    {/if}
                    <div class="flex gap-2">
                      <Button
                        variant="danger"
                        loading={busy}
                        disabled={locked}
                        onclick={() => void remove(referent.account)}
                      >
                        {iAmRoot ? m.vss_ref_remove() : m.vss_ref_propose()}
                      </Button>
                      <Button variant="ghost" onclick={() => (removing = null)}>
                        {m.common_cancel_button()}
                      </Button>
                    </div>
                  </div>
                {/if}
              {/if}
            </li>
          {/each}
        </ul>
      </section>

      <section class="space-y-2">
        <h2 class="text-text-main font-bold">{m.vss_ref_journal()}</h2>
        <ol class="text-text-muted space-y-1 text-sm">
          {#each [...view.journal].reverse() as line (line.seq)}
            <li class={line.void ? 'line-through' : ''}>
              {line.action
                ? journalLine(line.action, line.account ? nameOf(line.account) : null, nameOf)
                : m.vss_ref_journal_unreadable()}
            </li>
          {/each}
        </ol>
      </section>
    {/if}
  </div>
</PageContainer>
