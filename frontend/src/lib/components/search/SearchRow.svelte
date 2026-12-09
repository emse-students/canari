<script lang="ts">
  /**
   * THE ONE SEARCH ROW (owner, 2026-12-08): the rounded grey field that opens a tab's content -
   * Fil (global search), Discussions (the conversation filter) and Mail (search mail) all draw THIS
   * component, so the three share one height, one spacing and one field style and cannot drift.
   * Communautes keeps no row.
   *
   * TWO FORMS OF ONE LOOK. With `href` the field is a LINK (Fil: a tap opens the search page, which
   * is where the typing happens - Instagram's model - so nothing expands in place and nothing under
   * the keyboard moves). Without it the field is a real input (Discussions and Mail filter in place).
   * `leading` and `trailing` are the buttons beside the field: the search page's back arrow, the
   * Discussions tab's "+".
   */
  import type { Snippet } from 'svelte';
  import { Search, X } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import { internalPath } from '$lib/utils/internalPath';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';

  interface Props {
    /** The grey hint, and the accessible name of the field. */
    placeholder: string;
    /** Makes the field a link to this app path; omit it for a real input. */
    href?: string;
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
    href,
    value = $bindable(''),
    onclear,
    focusOnOpen = false,
    class: className = '',
    leading,
    trailing,
    ...rest
  }: Props = $props();

  /**
   * The field's box, TWICE and spelt out (Tailwind reads whole class names): once for the link, once
   * for the shared `Input`'s own element through `[&_input]:`. Any change is made to both, and the
   * unit test fails when one has a class the other lacks.
   */
  const LINK_BOX =
    'bg-text-main/8 text-text-main h-10 min-h-10 w-full rounded-full border-transparent text-base outline-none';
  const INPUT_BOX =
    '[&_input]:bg-text-main/8 [&_input]:text-text-main [&_input]:h-10 [&_input]:min-h-10 [&_input]:w-full ' +
    '[&_input]:rounded-full [&_input]:border-transparent [&_input]:text-base [&_input]:outline-none';

  /*
   * SYMMETRIC INSET (owner, 2026-12-09): the magnifier's 16 px glyph is centred 22 px from the left
   * end (`left-3.5`, 14 px + 8 px). The clear cross is the same glyph in a 32 px box (`w-8`) at
   * `right-1.5` (6 px + 16 px), so it is centred 22 px from the right end: the cross never touches
   * the rounded end. Both live here, so every search field draws them; the unit test holds the pair.
   */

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
    <Search
      size={16}
      class="text-text-muted pointer-events-none absolute top-1/2 left-3.5 z-10 -translate-y-1/2"
      aria-hidden="true"
    />
    {#if href}
      <a
        href={resolve(internalPath(href))}
        class="{LINK_BOX} text-text-muted flex items-center truncate pr-4 pl-10"
        aria-label={placeholder}
        data-search-row-field
        {...rest}
      >
        <span class="truncate">{placeholder}</span>
      </a>
    {:else}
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
          class="text-text-muted hover:text-text-main absolute top-1/2 right-1.5 min-h-8 w-8 -translate-y-1/2 rounded-full p-0"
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
    {/if}
  </div>
  {@render trailing?.()}
</div>
