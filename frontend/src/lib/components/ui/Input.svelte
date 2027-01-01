<script lang="ts">
  /** THE ONE TEXT FIELD: shares its box with `Button` and `Select` (docs/wiki/frontend/controls.md). */
  import type { Snippet } from 'svelte';
  import { Eye, EyeOff } from '@lucide/svelte';
  import { Log } from '$lib/utils/Log';
  import { CONTROL_LABEL_CLASS, controlClass, type ControlDensity } from './controlClasses';

  interface Props {
    /** HTML id attribute; auto-generated if omitted. */
    id?: string;
    /** Input type (e.g. "text", "email", "password"). */
    type?: string;
    /** Bindable current value of the input. */
    value?: string | number;
    /** Placeholder text shown when the input is empty. */
    placeholder?: string;
    /** Label text rendered above the input. */
    label?: string;
    /** Whether the input is disabled. */
    disabled?: boolean;
    /** Whether the input is required; appends a red asterisk to the label. */
    required?: boolean;
    /** Additional CSS classes forwarded to the wrapper div. */
    class?: string;
    /** Error message displayed below the input; also sets aria-invalid. */
    error?: string;
    /** Marks the input as invalid without an error message. */
    invalid?: boolean;
    /** `compact` (2rem) is for a dense toolbar only; the default is the row height, 2.5rem. */
    density?: ControlDensity;
    /**
     * A flat line with no box, fill or focus glow, for a hairline-separated form such as the mail
     * composer. An invalid quiet field falls back to the boxed look so the error stays visible.
     */
    quiet?: boolean;
    /**
     * The fixed name (Paraglide, from the caller) of the show / hide button of a `password` field:
     * given, an eye at the field's right end reveals what was typed, and its state is
     * `aria-pressed`, never a changing label. Omit it where the secret must never be shown.
     */
    reveal?: string;
    /**
     * An icon drawn INSIDE the field at its left end (a magnifier): the field reserves the room, and
     * the icon is centred 22 px from the left end, never taking a tap. Pass it here, never as an
     * absolutely positioned sibling of `Input`: the field's own `relative` wrapper paints later and
     * would cover it (`inputSiblingGuard.test.ts`).
     */
    leading?: Snippet;
    /**
     * A control drawn INSIDE the field at its right end (a clear cross), centred 22 px from the
     * right end whatever its own width, so it mirrors `leading`. It receives taps. A `reveal` eye
     * on a password field takes the same end: do not pass both.
     */
    trailing?: Snippet;
    /** Extra classes for the `<input>` itself (the field's own look); `class` lands on the wrapper. */
    inputClass?: string;
    /** Called on every input event. */
    oninput?: (e: Event & { currentTarget: HTMLInputElement }) => void;
    /** Called when a value is committed (blur or Enter). */
    onchange?: (e: Event & { currentTarget: HTMLInputElement }) => void;
    /** Called on every keydown event. */
    onkeydown?: (e: KeyboardEvent) => void;
    /** Bindable handle on the <input> element, for a caller that moves focus or selection. */
    el?: HTMLInputElement | null;
    [key: string]: any;
  }

  let {
    id,
    type = 'text',
    value = $bindable(),
    placeholder = '',
    label,
    disabled = false,
    required = false,
    error,
    invalid = false,
    density = 'default',
    quiet = false,
    reveal,
    leading,
    trailing,
    el = $bindable(null),
    class: className = '',
    inputClass = '',
    oninput,
    onkeydown,
    ...rest
  }: Props = $props();

  const isInvalid = $derived(invalid || !!error);

  const generatedId = `input-${Math.random().toString(36).slice(2)}`;
  const uniqueId = $derived(id || generatedId);

  /** Whether a revealable password is shown in clear. */
  let revealed = $state(false);
  const revealable = $derived(type === 'password' && reveal !== undefined);
  /** The eye and the slot share the right end: the eye wins and the slot is NOT drawn (logged once). */
  const trailingShown = $derived(!!trailing && !revealable);
  $effect(() => {
    if (trailing && revealable) {
      Log.w('Input', 'trailing together with reveal is refused: the reveal eye owns the right end');
    }
  });
  const shownType = $derived(revealable && revealed ? 'text' : type);
  /** A revealed password is plain text to the keyboard: it must not be learned, corrected or capitalised. */
  const noLearning = $derived(
    revealable
      ? { spellcheck: false, autocapitalize: 'none' as const, autocorrect: 'off' as const }
      : {}
  );
</script>

<div class={className}>
  {#if label}
    <label for={uniqueId} class={CONTROL_LABEL_CLASS}>
      {label}
      {#if required}<span class="text-red-500">*</span>{/if}
    </label>
  {/if}
  <div class="relative">
    {#if leading}
      <span
        class="text-text-muted pointer-events-none absolute inset-y-0 left-5.5 flex -translate-x-1/2 items-center"
        data-input-leading
      >
        {@render leading()}
      </span>
    {/if}
    <input
      bind:this={el}
      id={uniqueId}
      type={shownType}
      {placeholder}
      bind:value
      {disabled}
      {required}
      aria-invalid={isInvalid || undefined}
      aria-errormessage={error ? `${uniqueId}-error` : undefined}
      class="{controlClass(isInvalid, density, quiet)} {revealable
        ? 'pr-12'
        : trailingShown
          ? 'pr-11'
          : ''} {leading ? 'pl-11' : ''} {inputClass}"
      {oninput}
      {onkeydown}
      {...noLearning}
      {...rest}
    />
    {#if trailing && trailingShown}
      <span
        class="absolute inset-y-0 right-5.5 flex translate-x-1/2 items-center"
        data-input-trailing
      >
        {@render trailing()}
      </span>
    {/if}
    {#if reveal && revealable}
      <button
        type="button"
        class="text-text-muted hover:text-text-main focus-visible:ring-accent/50 ui-icon-button absolute top-1/2 right-1 -translate-y-1/2 rounded-full focus-visible:ring-2"
        aria-label={reveal}
        aria-pressed={revealed}
        {disabled}
        onclick={() => (revealed = !revealed)}
        data-input-reveal
      >
        {#if revealed}
          <EyeOff size={20} aria-hidden="true" />
        {:else}
          <Eye size={20} aria-hidden="true" />
        {/if}
      </button>
    {/if}
  </div>
  {#if error}
    <p id="{uniqueId}-error" role="alert" class="text-red-err mt-1.5 ml-1 text-xs font-medium">
      {error}
    </p>
  {/if}
</div>
