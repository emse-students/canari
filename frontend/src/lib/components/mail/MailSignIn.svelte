<script lang="ts">
  /**
   * THE SIGN-IN TO THE SCHOOL MAILBOX: AN ADDRESS AND A PASSWORD, NOTHING ELSE TO READ
   * (owner, 2026-11-29; docs/wiki/mail-client-transport.md#the-sign-in-screen).
   *
   * The address field is PREFILLED - and editable - with the account's school address when this
   * device knows it (`MailContext.mailAddress`, MiConnect's `school_mail` claim); when it does not,
   * the member types it, and no MiConnect sign-in is forced to obtain it. A typed address off the
   * school domains is refused here, before the session is asked (it refuses it too, D1). The two
   * fields carry `username` / `current-password` so a password manager fills them. "Se souvenir du
   * mot de passe" stays, ticked by default (owner, D6). The only offer of a MiConnect sign-in is
   * after the relay refused the account (4005, `relay_not_eligible`): the class it admits on is
   * written only by a MiConnect sign-in.
   */
  import { untrack } from 'svelte';
  import { LockKeyhole, ShieldCheck } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import { m } from '$lib/paraglide/messages';
  import { MAIL_CLASS_BY_DOMAIN, mailClassOf } from '$lib/mail/eligibility';
  import { classifyMailFailure, type MailErrorKind } from '$lib/mail/mailErrors';
  import { mailAskText, mailErrorText } from '$lib/mail/mailErrorText';
  import type { PasswordAskReason } from '$lib/mail/mailSession';
  import { Log } from '$lib/utils/Log';

  interface Props {
    /** The address to prefill: the mailbox asked for again, or the account's own; `null`: typed. */
    address: string | null;
    /** Why the password is asked again, when it is. */
    reason: PasswordAskReason | null;
    /** Signs in to `address`; throws the typed failure. */
    onSignIn: (address: string, password: string, remember: boolean) => Promise<void>;
    /** Runs the MiConnect sign-in again, which writes the account's mail class. */
    onActivate: () => Promise<void>;
    /**
     * The relay refused the account (4005) on a resume this screen did not press - the warm-up of
     * the badge (`MailStore.error`, typed): the refusal and the MiConnect link are shown at once.
     */
    relayRefused?: boolean;
  }

  let { address, reason, onSignIn, onActivate, relayRefused = false }: Props = $props();

  /** The school domains, as the invalid-address line names them. */
  const DOMAINS = Object.keys(MAIL_CLASS_BY_DOMAIN)
    .map((domain) => `@${domain}`)
    .join(', ');

  let email = $state('');
  /** Whether the member typed in the address field: a prefill arriving later never overwrites it. */
  let touched = false;
  $effect.pre(() => {
    const next = address ?? '';
    untrack(() => {
      if (!touched) email = next;
    });
  });
  let password = $state('');
  let remember = $state(true);
  let busy = $state(false);
  let addressInvalid = $state(false);
  let failure = $state<MailErrorKind | null>(null);
  /**
   * Whether this screen sent a sign-in of its own: from then on ITS outcome is what is said, and the
   * refusal a resume met (`relayRefused`) is no longer - neither while the submit is in flight nor
   * after it.
   */
  let submitted = $state(false);
  let activating = $state(false);
  let activationFailed = $state(false);

  /** A failure about the ADDRESS is said under the address field, every other under the password. */
  const addressError = $derived(
    addressInvalid || failure === 'not_eligible'
      ? m.mail_signin_address_invalid({ domains: DOMAINS })
      : undefined
  );
  /**
   * What failed last: this screen's own submit, else - until the member submits - the refusal a
   * resume met (`relayRefused`).
   */
  const shownFailure = $derived<MailErrorKind | null>(
    failure ?? (relayRefused && !submitted ? 'relay_not_eligible' : null)
  );
  const passwordError = $derived(
    shownFailure && shownFailure !== 'not_eligible' ? mailErrorText(shownFailure) : undefined
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy || !email.trim() || !password) return;
    failure = null;
    if (mailClassOf(email) === null) {
      addressInvalid = true;
      Log.d('MAIL-UI', 'sign-in not sent: the address is not on a school domain');
      return;
    }
    addressInvalid = false;
    Log.d(
      'MAIL-UI',
      `sign-in submitted (remember: ${remember}, address ${address !== null && email.trim().toLowerCase() === address.trim().toLowerCase() ? 'prefilled' : 'typed'})`
    );
    busy = true;
    submitted = true;
    try {
      await onSignIn(email, password, remember);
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
    Log.d('MAIL-UI', 'MiConnect sign-in pressed after a relay refusal');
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

<div class="mx-auto flex w-full max-w-md flex-col gap-3 p-4" data-mail-signin>
  <form class="bg-cn-surface flex flex-col gap-4 rounded-2xl p-5" onsubmit={submit} novalidate>
    <h2 class="font-display text-text-main text-xl font-semibold">{m.mail_signin_title()}</h2>
    {#if reason}
      <p class="text-amber-warn-text text-sm" role="status">{mailAskText(reason)}</p>
    {/if}
    <Input
      type="email"
      label={m.mail_signin_address_label()}
      bind:value={email}
      autocomplete="username"
      inputmode="email"
      autocapitalize="none"
      spellcheck="false"
      error={addressError}
      oninput={() => {
        touched = true;
        addressInvalid = false;
      }}
      disabled={busy}
      data-mail-address
    />
    <Input
      type="password"
      label={m.mail_signin_password_label()}
      bind:value={password}
      autocomplete="current-password"
      reveal={{ show: m.common_password_show(), hide: m.common_password_hide() }}
      error={passwordError}
      disabled={busy}
      data-mail-password
    />
    <label class="flex cursor-pointer items-center gap-3">
      <input type="checkbox" class="accent-accent h-5 w-5" bind:checked={remember} />
      <span class="text-text-main text-sm">{m.mail_signin_remember()}</span>
    </label>
    <Button type="submit" loading={busy} disabled={!email.trim() || !password}>
      <LockKeyhole size={18} aria-hidden="true" />
      {m.mail_signin_submit()}
    </Button>
    {#if shownFailure === 'relay_not_eligible'}
      <Button
        variant="link"
        onclick={() => void activate()}
        loading={activating}
        data-mail-activate
      >
        {m.mail_activate_miconnect()}
      </Button>
      {#if activationFailed}
        <p class="text-red-err text-sm" role="alert">{mailErrorText('internal')}</p>
      {/if}
    {/if}
  </form>

  <p class="text-text-muted flex items-center justify-center gap-2 text-xs" data-mail-privacy>
    <ShieldCheck size={14} class="shrink-0" aria-hidden="true" />
    {m.mail_privacy_line()}
  </p>
</div>
