<script lang="ts">
  /**
   * THE SIGN-IN TO THE SCHOOL MAILBOX: THE ADDRESS IS THE ACCOUNT'S, ONLY THE PASSWORD IS TYPED
   * (owner, 2026-11-29; reversed 2026-12-08: no address is ever typed;
   * docs/wiki/mail-client-transport.md#the-sign-in-screen).
   *
   * The address comes from MiConnect (`MailContext.mailAddress`, the `school_mail` claim, kept on the
   * device) and is drawn as FIXED TEXT. When the device does not know it (an account signed in
   * before the claim existed) there is no form at all: one line and the MiConnect sign-in, which
   * stores it. The password field carries `current-password`; "Se souvenir du mot de passe" stays,
   * ticked by default (owner, D6). A 4005 (`relay_not_eligible`) shows the same MiConnect link: the
   * class the relay admits on is written only by a MiConnect sign-in.
   */
  import { LockKeyhole, ShieldCheck } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import { CONTROL_LABEL_CLASS } from '$lib/components/ui/controlClasses';
  import { m } from '$lib/paraglide/messages';
  import { classifyMailFailure, type MailErrorKind } from '$lib/mail/mailErrors';
  import { mailAskText, mailErrorText } from '$lib/mail/mailErrorText';
  import type { PasswordAskReason } from '$lib/mail/mailSession';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** The account's own school address, shown fixed; `null`: not known on this device. */
    address: string | null;
    /** Why the password is asked again, when it is. */
    reason: PasswordAskReason | null;
    /** Signs in to `address`; throws the typed failure. */
    onSignIn: (address: string, password: string, remember: boolean) => Promise<void>;
    /** Runs the MiConnect sign-in again, which writes the account's school address and class. */
    onActivate: () => Promise<void>;
    /**
     * The relay refused the account (4005) on a resume this screen did not press - the warm-up of
     * the badge (`MailStore.error`, typed): the refusal and the MiConnect link are shown at once.
     */
    relayRefused?: boolean;
  }

  let { address, reason, onSignIn, onActivate, relayRefused = false }: Props = $props();

  let password = $state('');
  let remember = $state(true);
  let busy = $state(false);
  let failure = $state<MailErrorKind | null>(null);
  /**
   * Whether this screen sent a sign-in of its own: from then on ITS outcome is what is said, and the
   * refusal a resume met (`relayRefused`) is no longer - neither while the submit is in flight nor
   * after it.
   */
  let submitted = $state(false);
  let activating = $state(false);
  let activationFailed = $state(false);

  /**
   * What failed last: this screen's own submit, else - until the member submits - the refusal a
   * resume met (`relayRefused`).
   */
  const shownFailure = $derived<MailErrorKind | null>(
    failure ?? (relayRefused && !submitted ? 'relay_not_eligible' : null)
  );
  const passwordError = $derived(shownFailure ? mailErrorText(shownFailure) : undefined);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || address === null || !password) return;
    failure = null;
    Log.d('MAIL-UI', `sign-in submitted (remember: ${remember})`);
    busy = true;
    submitted = true;
    try {
      await onSignIn(address, password, remember);
      password = '';
    } catch (err) {
      const typed = classifyMailFailure(err);
      failure = typed.kind;
      // The code tells apart what one sentence covers: a transport `closed` from `unreachable`.
      Log.w('MAIL-UI', `sign-in failed (${typed.kind}, ${typed.code})`);
    } finally {
      busy = false;
    }
  }

  async function activate() {
    if (activating) return;
    Log.d('MAIL-UI', `MiConnect sign-in pressed (address known: ${address !== null})`);
    activating = true;
    activationFailed = false;
    try {
      await onActivate();
    } catch (err) {
      activationFailed = true;
      Log.w(
        'MAIL-UI',
        `ERROR: the MiConnect sign-in did not start (${classifyMailFailure(err).kind})`
      );
    } finally {
      activating = false;
    }
  }
</script>

{#snippet activateLink()}
  <Button variant="link" onclick={() => void activate()} loading={activating} data-mail-activate>
    {m.mail_activate_miconnect()}
  </Button>
  {#if activationFailed}
    <p class="text-red-err text-sm" role="alert">{mailErrorText('internal')}</p>
  {/if}
{/snippet}

<div class="mx-auto flex w-full max-w-md flex-col gap-3 p-4" data-mail-signin>
  {#if address === null}
    <div class="bg-cn-surface flex flex-col gap-3 rounded-2xl p-5" data-mail-signin-unknown>
      <h2 class="font-display text-text-main text-xl font-semibold">{m.mail_signin_title()}</h2>
      <p class="text-text-muted text-sm">{m.mail_signin_unknown_address()}</p>
      {@render activateLink()}
    </div>
  {:else}
    <form class="bg-cn-surface flex flex-col gap-4 rounded-2xl p-5" onsubmit={submit} novalidate>
      <h2 class="font-display text-text-main text-xl font-semibold">{m.mail_signin_title()}</h2>
      {#if reason}
        <p class="text-amber-warn-text text-sm" role="status">{mailAskText(reason)}</p>
      {/if}
      <div data-mail-address-locked>
        <span class={CONTROL_LABEL_CLASS}>{m.mail_signin_address_label()}</span>
        <p
          class="bg-cn-surface-alt text-text-main flex min-h-10 items-center gap-2 rounded-xl px-3 text-base break-all"
        >
          <LockKeyhole size={16} class="text-text-muted shrink-0" aria-hidden="true" />
          <span data-mail-address-text>{address}</span>
        </p>
        <p class="text-text-muted mt-1 ml-1 text-xs">{m.mail_signin_address_locked_hint()}</p>
      </div>
      <Input
        type="password"
        label={m.mail_signin_password_label()}
        bind:value={password}
        autocomplete="current-password"
        reveal={m.common_password_show()}
        error={passwordError}
        disabled={busy}
        data-mail-password
      />
      <label class="flex cursor-pointer items-center gap-3">
        <input type="checkbox" class="accent-accent h-5 w-5" bind:checked={remember} />
        <span class="text-text-main text-sm">{m.mail_signin_remember()}</span>
      </label>
      <Button type="submit" loading={busy} disabled={!password}>
        <LockKeyhole size={18} aria-hidden="true" />
        {m.mail_signin_submit()}
      </Button>
      {#if shownFailure === 'relay_not_eligible'}
        {@render activateLink()}
      {/if}
    </form>
  {/if}

  <p class="text-text-muted flex items-center justify-center gap-2 text-xs" data-mail-privacy>
    <ShieldCheck size={14} class="shrink-0" aria-hidden="true" />
    {m.mail_privacy_line()}
  </p>
</div>
