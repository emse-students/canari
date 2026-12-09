<script lang="ts">
  /**
   * THE ONE SEARCH ROW (owner, 2026-12-08): the rounded grey field that opens a tab's content -
   * Fil (global search), Discussions (the conversation filter) and Mail (search mail) all draw THIS
   * component, so the three share one height, one spacing and one field style and cannot drift.
   * Communautes keeps no row.
   *
   * The field is a real input (Discussions and Mail filter in place, the search page types into it).
   * There is no link form: the Fil has no row since 2026-12-09 (its header magnifier is the way in),
   * so nothing drew it. `leading` and `trailing` are the buttons beside the field: the search page's
   * back arrow, the Discussions tab's "+".
   */
  import type { Snippet } from 'svelte';
  import { Search, X } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';

  interface Props {
    /** The grey hint, and the accessible name of the field. */
    placeholder: string;
    /** The words typed (input form). Bindable. */
    value?: string;
    /** Focuses the input as it mounts (the search page: the keyboard opens on arrival). */
    focusOnOpen?: boolean;
    /** Called when the clear button empties the field, after `value` is already `''`. */
    onclear?: () => void;
    /** Extra classes on the row (the page's own margin, never a different box). */
    class?: string;
    /** Left of the field. */
    leading?: Snippet;
    /** Right of the field. */
    trailing?: Snippet;
    [key: string]: unknown;
  }

  let {
    placeholder,
    value = $bindable(''),
    onclear,
    focusOnOpen = false,
    class: className = '',
    leading,
    trailing,
    ...rest
  }: Props = $props();

  /** The field's box, spelt out (Tailwind reads whole class names), applied to the shared `Input` through `[&_input]:`. */
  const INPUT_BOX =
    '[&_input]:bg-text-main/8 [&_input]:text-text-main [&_input]:h-10 [&_input]:min-h-10 [&_input]:w-full ' +
    '[&_input]:rounded-full [&_input]:border-transparent [&_input]:text-base [&_input]:outline-none';

  /**
   * Focuses the input inside this wrapper as it mounts, when asked (the search page: the keyboard
   * opens on arrival). An action, so it runs once the field is in the DOM (see `focusOnMount`).
   */
  function focusInput(node: HTMLElement, enabled: boolean) {
    if (!enabled) return;
    node.querySelector('input')?.focus({ preventScroll: true });
  }
</script>

<div class="flex items-center gap-2 px-4 py-2 {className}" data-search-row>
  {@render leading?.()}
  <div class="relative min-w-0 flex-1">
    <!-- SYMMETRIC INSET (owner, 2026-12-09): the 16 px magnifier is centred 5.5 units (22 px) from the
         left end (`left-3.5` + half the glyph); the clear cross is centred the same distance from the
         right end (`right-5.5` + `translate-x-1/2`, whatever the button's own width, 28 px with a
         mouse or 44 px on touch), so it never touches the rounded end. The test holds the pair. -->
    <Search
      size={16}
      class="text-text-muted pointer-events-none absolute top-1/2 left-3.5 z-10 -translate-y-1/2"
      aria-hidden="true"
    />
    <div use:focusInput={focusOnOpen}>
      <Input
        type="search"
        bind:value
        {placeholder}
        aria-label={placeholder}
        enterkeyhint="search"
        autocomplete="off"
        class="{INPUT_BOX} ui-search-own-clear [&_input]:pr-10 [&_input]:pl-10"
        data-search-row-field
        {...rest}
      />
    </div>
    {#if value}
      <Button
        variant="bare"
        icon
        class="text-text-muted hover:text-text-main absolute top-1/2 right-5.5 translate-x-1/2 -translate-y-1/2 rounded-full"
        aria-label={m.chat_clear_search_label()}
        data-search-row-clear
        onclick={() => {
          value = '';
          onclear?.();
        }}
      >
        <X size={16} />
      </Button>
    {/if}
  </div>
  {@render trailing?.()}
</div>
