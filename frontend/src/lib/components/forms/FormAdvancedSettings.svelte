<script lang="ts">
  import { formWindowInvalid } from '$lib/forms/formWindow';
  import type { MembershipTier } from '$lib/associations/api';
  import type { AudienceCondition } from '$lib/forms/api';
  import type { FormationOption } from '$lib/pricing/criteriaOptions';
  import type {
    CotisationGrantBlocker,
    FormCotisationSettings,
  } from '$lib/forms/cotisationSettings';
  import Input from '$lib/components/ui/Input.svelte';
  import { waitlistSettable } from '$lib/forms/waitlist';
  import { MAX_SEATS_PER_ANSWER } from '$lib/forms/seats';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import DateTimeField from '$lib/components/ui/DateTimeField.svelte';
  import { CONTROL_HINT_CLASS, CONTROL_LABEL_CLASS } from '$lib/components/ui/controlClasses';
  import AudienceConditionEditor from './AudienceConditionEditor.svelte';
  import CotisationTierPicker from '$lib/components/pricing/CotisationTierPicker.svelte';
  import FormSection from './FormSection.svelte';
  import GuestIdentitySettings from './GuestIdentitySettings.svelte';
  import { Settings2 } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { conflictsIfEnabled, type FormOptionState } from '$lib/forms/formOptionRules';
  import { conflictHint } from '$lib/forms/formOptionConflict';

  /**
   * "Parametres avances": everything real but rarely wanted, folded away so the common case - a
   * title, a price, some questions - is not buried under it.
   *
   * It holds three groups now rather than one setting. They were four top-level cards, and a
   * manager writing a plain free form scrolled past every one of them: a response cap, a repeat
   * switch, an opening date, an audience condition and a cotisation grant are each wanted by a
   * handful of forms a year. Grouped and collapsed, they cost nobody a scroll and are still one
   * click away.
   *
   * The header BADGE is what keeps that honest: a folded section holding a live restriction is a
   * setting nobody can see, so the badge says so from outside. An audience restriction wins the
   * badge over the count, because it is the one that decides whether a person may answer at all.
   */
  interface Props {
    /** Cap on accepted responses; undefined for no cap. */
    maxSubmissions: number | undefined;
    /** Whether one person may answer more than once. */
    allowMultipleSubmissions: boolean;
    /**
     * The waiting list past the capacity (migration 183, owner decision of 2026-11-23), off by
     * default.
     */
    waitlistEnabled?: boolean;
    /**
     * Whether a respondent with an account may change their own answer while the form is open, the
     * price-affecting questions locked (migration 166). Shut on an anonymous form.
     */
    allowAnswerEdit: boolean;
    /** Whether answers are stored without their author. */
    anonymous: boolean;
    /** True once the form exists: anonymity is fixed at creation and shown, not offered. */
    anonymousFixed: boolean;
    /**
     * Answerable without an account from a shared link. A guest has no identity, so this forces
     * repeat answers on. A guest CAN pay (WP-P1), and on a grid by who the person is pays the
     * "everyone else" tier.
     */
    isPublic: boolean;
    /**
     * Which of the respondent's fields travel with each answer (`respondentFields.ts`): joined from
     * a member's account, asked of a guest or of an anonymous form's respondents.
     */
    identityChoices: string[];
    /**
     * The form's options as the shared rule reads them (`editorOptionState`): what shuts the
     * anonymous, public and audience switches, whichever was switched on first.
     */
    optionState: FormOptionState;
    /** Opening date, as a `datetime-local` string. Empty when the form is open at once. */
    opensAt: string;
    /** Closing date, as a `datetime-local` string. Empty when the form never closes by itself. */
    closedAt: string;
    /** Who may answer at all; null means anybody. */
    submitCondition: AudienceCondition | null;
    /** The form's cotisation settings, mutated in place. */
    settings: FormCotisationSettings;
    /** The beneficiary association's tiers; empty when it has no cotisation. */
    tiers: MembershipTier[];
    /** Formation values in use, for the formation criterion. */
    formations: FormationOption[];
    /** Why the cotisation grant cannot be offered; null when it can. */
    grantBlocker: CotisationGrantBlocker | null;
    /** The beneficiary association's name, for the explanation of what gets granted. */
    associationName: string;
    /** Whether the form asks for a file: it shows the retention field and counts as a setting. */
    hasFileQuestion: boolean;
    /** Days an answer's file is kept, 1 to 30; shown only when the form asks for a file. */
    fileRetentionDays: number;
    /** Seats one answer may take (G-SEATS); 1 or empty means one seat. Shut on an anonymous form. */
    maxSeatsPerAnswer?: number | undefined;
    /** Early-bird discount percent (G-DATEPRICE); read only with the date, on a charging form. */
    earlyBirdPercent?: number | undefined;
    /** End of the reduced price, as a `datetime-local` string; empty for none. */
    earlyBirdEndsAt?: string;
    /** Deposit per seat in euros (G-DEPOSIT); read only with the balance date, on an online association form. */
    depositEuros?: number | undefined;
    /** Balance due date, as a `datetime-local` string; empty for one payment. */
    balanceDueAt?: string;
  }

  let {
    maxSubmissions = $bindable(),
    allowMultipleSubmissions = $bindable(),
    waitlistEnabled = $bindable(false),
    allowAnswerEdit = $bindable(),
    anonymous = $bindable(),
    anonymousFixed,
    isPublic = $bindable(),
    identityChoices = $bindable(),
    optionState,
    opensAt = $bindable(),
    closedAt = $bindable(),
    submitCondition = $bindable(),
    settings = $bindable(),
    tiers,
    formations,
    grantBlocker,
    associationName,
    hasFileQuestion,
    fileRetentionDays = $bindable(),
    maxSeatsPerAnswer = $bindable(undefined),
    earlyBirdPercent = $bindable(undefined),
    earlyBirdEndsAt = $bindable(''),
    depositEuros = $bindable(undefined),
    balanceDueAt = $bindable(''),
  }: Props = $props();

  /** Whether the waiting list can apply as the form is set now (`waitlistSettable`). */
  const waitlistSettableNow = $derived(
    waitlistSettable({ maxSubmissions, anonymous, allowMultipleSubmissions })
  );

  /** An end that is not after the opening: said under the field, and the save refuses it too. */
  const windowInvalid = $derived(formWindowInvalid(opensAt, closedAt));

  /** Settings that are actually doing something, so the folded header can say how many. */
  const activeCount = $derived(
    (maxSubmissions != null && maxSubmissions > 0 ? 1 : 0) +
      (allowMultipleSubmissions ? 1 : 0) +
      (waitlistEnabled && waitlistSettableNow ? 1 : 0) +
      (allowAnswerEdit ? 1 : 0) +
      (anonymous ? 1 : 0) +
      (isPublic ? 1 : 0) +
      (identityChoices.length > 0 ? 1 : 0) +
      (opensAt ? 1 : 0) +
      (closedAt ? 1 : 0) +
      ((maxSeatsPerAnswer ?? 1) > 1 ? 1 : 0) +
      (earlyBirdPercent && earlyBirdEndsAt ? 1 : 0) +
      (depositEuros && balanceDueAt ? 1 : 0) +
      (settings.grantsCotisation ? 1 : 0) +
      // A file question puts a deletion delay to work, which is a setting doing something.
      (hasFileQuestion ? 1 : 0)
  );

  /**
   * Why each switch is shut, by the ONE rule the server refuses a save with (`formOptionRules.ts`):
   * a pair is judged the same whichever of its two options was switched on first. Each hint names
   * every real reason and nothing else; null when the switch is open.
   */
  const anonymousBlocker = $derived(conflictHint(conflictsIfEnabled(optionState, 'anonymous')));
  const publicBlocker = $derived(conflictHint(conflictsIfEnabled(optionState, 'isPublic')));
  const answerEditBlocker = $derived(
    conflictHint(conflictsIfEnabled(optionState, 'allowsAnswerEdit'))
  );
  const audienceBlocker = $derived(
    conflictHint(conflictsIfEnabled(optionState, 'restrictsAudience'))
  );

  const badge = $derived.by(() => {
    if (submitCondition != null) return m.form_advanced_badge_restricted();
    if (activeCount === 1) return m.form_advanced_badge_active_one();
    if (activeCount > 1) return m.form_advanced_badge_active({ count: activeCount });
    return undefined;
  });
</script>

<FormSection
  title={m.form_section_advanced()}
  icon={Settings2}
  {badge}
  collapsible
  startOpen={false}
>
  <div class="space-y-4">
    <p class="text-text-main text-sm font-bold">{m.form_section_responses()}</p>

    <Input
      label={m.form_max_responses_label()}
      type="number"
      bind:value={maxSubmissions}
      placeholder={m.form_max_responses_placeholder()}
      min="1"
    />

    <Toggle
      bind:checked={allowMultipleSubmissions}
      disabled={isPublic}
      label={m.form_allow_multiple_label()}
      hint={isPublic ? m.form_allow_multiple_hint_public() : m.form_allow_multiple_hint()}
    />

    <!-- The waiting list past the capacity: only where a line makes sense, the reason said when not. -->
    <Toggle
      bind:checked={waitlistEnabled}
      disabled={!waitlistSettableNow}
      label={m.form_waitlist_label()}
      hint={waitlistSettableNow ? m.form_waitlist_hint() : m.form_waitlist_hint_unavailable()}
    />

    <!-- An anonymous answer names nobody who could reopen it: the switch is shut beside anonymity,
         with the reason as its hint (the shared option rule, `FORM_ANONYMOUS_ANSWER_EDIT`). -->
    <Toggle
      bind:checked={allowAnswerEdit}
      disabled={answerEditBlocker != null}
      label={m.form_answer_edit_label()}
      hint={
        answerEditBlocker ??
        (optionState.takesPayment ? m.form_answer_edit_hint() : m.form_answer_edit_hint_free())
      }
    />

    <!-- Anonymity is a promise about what is STORED, so it is chosen once: turning it on later would
         promise it to answers already written with a name. Said in the hint, not left to a refusal. -->
    <Toggle
      bind:checked={anonymous}
      disabled={anonymousFixed || anonymousBlocker != null}
      label={m.form_anonymous_label()}
      hint={
        anonymousFixed
          ? m.form_anonymous_hint_fixed()
          : (anonymousBlocker ?? m.form_anonymous_hint())
      }
    />

    <!-- A guest is nobody the server can recognise, grant to or match against a criterion, so the
         switch turns repeats on with it and stays shut beside an audience, a grant or a file: the
         server's refusals, said before a save rather than after one. A grid on who the person is
         does not shut it: a guest pays the "everyone else" tier. -->
    <Toggle
      bind:checked={
        () => isPublic,
        (on) => {
          isPublic = on;
          if (on) allowMultipleSubmissions = true;
        }
      }
      disabled={publicBlocker != null}
      label={m.form_public_label()}
      hint={publicBlocker ?? m.form_public_hint()}
    />

    <GuestIdentitySettings
      bind:choices={identityChoices}
      {isPublic}
      {anonymous}
      charges={optionState.takesPayment}
    />

    <!-- Shown only when a question asks for a file: a setting about files on a form that takes none
         would be a number nobody can see the effect of. -->
    {#if hasFileQuestion}
      <Input
        label={m.form_file_retention_label()}
        type="number"
        bind:value={fileRetentionDays}
        min="1"
        max="30"
        step="1"
      />
      <p class={CONTROL_HINT_CLASS}>{m.form_file_retention_hint()}</p>
    {/if}

    <!-- G-SEATS: several named seats in one answer. An anonymous form names nobody, so it stays at one. -->
    {#if !anonymous}
      <Input
        label={m.form_seats_max_label()}
        type="number"
        bind:value={maxSeatsPerAnswer}
        min="1"
        max={MAX_SEATS_PER_ANSWER}
        step="1"
      />
      <p class={CONTROL_HINT_CLASS}>{m.form_seats_max_hint()}</p>
    {/if}

    <!-- G-DATEPRICE: a reduced price until a date, only where the form charges. -->
    {#if optionState.takesPayment}
      <Input
        label={m.form_early_bird_percent_label()}
        type="number"
        bind:value={earlyBirdPercent}
        min="1"
        max="90"
        step="1"
      />
      <div>
        <label for="form-early-bird-ends" class={CONTROL_LABEL_CLASS}>
          {m.form_early_bird_ends_label()}
        </label>
        <DateTimeField
          id="form-early-bird-ends"
          value={earlyBirdEndsAt}
          onValueChange={(v) => (earlyBirdEndsAt = v)}
          label={m.form_early_bird_ends_label()}
          clearable
          density="default"
        />
        <p class={CONTROL_HINT_CLASS}>{m.form_early_bird_hint()}</p>
      </div>
    {/if}

    <!-- G-DEPOSIT: payment in two times; the server refuses it on a public, anonymous or cash form. -->
    {#if optionState.takesPayment && !anonymous && !isPublic}
      <Input
        label={m.form_deposit_label()}
        type="number"
        bind:value={depositEuros}
        min="0.5"
        step="0.01"
      />
      <div>
        <label for="form-balance-due" class={CONTROL_LABEL_CLASS}>
          {m.form_balance_due_label()}
        </label>
        <DateTimeField
          id="form-balance-due"
          value={balanceDueAt}
          onValueChange={(v) => (balanceDueAt = v)}
          label={m.form_balance_due_label()}
          clearable
          density="default"
        />
        <p class={CONTROL_HINT_CLASS}>{m.form_deposit_hint()}</p>
      </div>
    {/if}

    <div>
      <label for="form-opens-at" class={CONTROL_LABEL_CLASS}>{m.form_opens_at_label()}</label>
      <DateTimeField
        id="form-opens-at"
        value={opensAt}
        onValueChange={(v) => (opensAt = v)}
        label={m.form_opens_at_label()}
        clearable
        density="default"
      />
      <p class={CONTROL_HINT_CLASS}>{m.form_opens_at_hint()}</p>
    </div>

    <div>
      <label for="form-closed-at" class={CONTROL_LABEL_CLASS}>{m.form_closed_at_label()}</label>
      <DateTimeField
        id="form-closed-at"
        value={closedAt}
        onValueChange={(v) => (closedAt = v)}
        label={m.form_closed_at_label()}
        min={opensAt}
        invalid={windowInvalid}
        clearable
        density="default"
      />
      {#if windowInvalid}
        <p
          class="text-red-err mt-1 ml-1 text-xs font-medium"
          role="alert"
          data-testid="form-window-error"
        >
          {m.form_closed_at_before_open()}
        </p>
      {:else}
        <p class={CONTROL_HINT_CLASS}>{m.form_closed_at_hint()}</p>
      {/if}
    </div>
  </div>

  <div class="border-cn-border space-y-4 border-t-2 pt-4">
    <p class="text-text-main text-sm font-bold">{m.form_audience_section()}</p>

    <!-- The criteria here are the SAME ones the pricing grid divides on, judged by the same server
         predicate, so a form reserved to one promo and a price for that promo cannot disagree. -->
    <Toggle
      label={m.form_audience_toggle()}
      disabled={audienceBlocker != null && submitCondition == null}
      hint={
        submitCondition == null
          ? (audienceBlocker ?? m.form_audience_toggle_hint())
          : m.form_audience_toggle_hint()
      }
      bind:checked={
        () => submitCondition != null,
        (on) => {
          submitCondition = on ? {} : null;
        }
      }
    />
    {#if submitCondition != null}
      <AudienceConditionEditor bind:condition={submitCondition} {tiers} {formations} />
    {/if}
  </div>

  <div class="border-cn-border space-y-4 border-t-2 pt-4">
    <p class="text-text-main text-sm font-bold">{m.form_advanced_group_cotisation()}</p>

    {#if grantBlocker}
      <!-- The cause, named. Which of the four conditions is missing decides what the manager does
           next, and three of the four are fixable from this very screen. -->
      <p class="text-text-muted text-sm">
        {grantBlocker === 'no-payment'
          ? m.form_grant_blocked_no_payment()
          : grantBlocker === 'public'
            ? m.form_grant_blocked_public()
            : grantBlocker === 'no-association'
              ? m.form_grant_blocked_no_association()
              : grantBlocker === 'no-cotisation'
                ? m.form_grant_blocked_no_cotisation({ association: associationName })
                : m.form_grant_blocked_no_right({ association: associationName })}
      </p>
    {:else}
      <Toggle
        bind:checked={settings.grantsCotisation}
        label={m.form_grant_cotisation_label()}
        hint={m.form_grant_cotisation_hint({ association: associationName })}
      />

      {#if settings.grantsCotisation}
        {#if tiers.length > 1}
          <CotisationTierPicker
            {tiers}
            value={settings.cotisationVariantKey}
            label={m.form_grant_cotisation_tier_label()}
            hint={m.form_grant_cotisation_tier_hint()}
            onValueChange={(key) => (settings.cotisationVariantKey = key)}
          />
        {/if}
        <!-- Nothing here asks for an expiry: a cotisation's validity comes from the association's
             own lifetime/yearly setting, and a per-form date could only contradict it. -->
        <p
          class="border-accent/30 bg-accent/5 text-text-muted rounded-xl border px-3 py-2.5 text-xs"
        >
          {m.form_grant_cotisation_expiry_note()}
        </p>
      {/if}
    {/if}
  </div>
</FormSection>
