import { tick } from 'svelte';
import { Log } from '$lib/utils/Log';
import { clampPage, pageDomId, resolvePage, scrollBehavior, type FormPage } from './formPages';

/**
 * WHERE THE READER STANDS IN A FORM CUT INTO PAGES (G-SECTIONS), for the two fill pages. The page is
 * tracked by its KEY (a condition adding or removing an earlier page does not move the reader), the
 * last index being the fallback when the page itself is gone. `reset` returns to the first page: the
 * pages call it when a new answer starts (after a send, on entering edit mode, on another form),
 * otherwise a reader would be left on the last page with the earlier ones hidden.
 *
 * Must be created during a component's initialisation (it owns an effect).
 */
export function createPageTracker<T extends { id: string; type?: string }>(
  pages: () => FormPage<T>[],
  tag: string
) {
  let key = $state<string | null>(null);
  let lastIndex = $state(0);
  const now = $derived(resolvePage(pages(), key, lastIndex));

  // A page that vanished (a condition) is logged ONCE and the key is rebased onto the page the reader
  // was kept on, so the next change of the pages does not log or resolve it again.
  $effect(() => {
    const list = pages();
    if (key !== null && !list.some((page) => page.key === key)) {
      const kept = list[now];
      Log.d(tag, `page ${key} is gone: the reader is kept on page ${now + 1} of ${list.length}`);
      key = kept?.key ?? null;
      lastIndex = now;
    }
  });

  /** Moves to page `index` (kept in range), focuses it and brings the form's top into view. */
  async function goTo(index: number, scroll = true): Promise<void> {
    const list = pages();
    const next = clampPage(index, list.length);
    Log.d(tag, `page ${now + 1} -> ${next + 1} of ${list.length}`);
    lastIndex = next;
    key = list[next]?.key ?? null;
    if (!scroll) return;

    await tick();
    const root = document.getElementById('form-pages');
    root?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    // The button that was pressed may be gone (no "next" on the last page): focus follows the page.
    if (list[next])
      document.getElementById(pageDomId(list[next].key))?.focus({ preventScroll: true });
  }

  /** Back to the first page, without moving the view. */
  function reset(): void {
    Log.d(tag, 'pages reset to the first page');
    key = null;
    lastIndex = 0;
  }

  return {
    /** Index of the page shown. */
    get now() {
      return now;
    },
    goTo,
    reset,
  };
}
