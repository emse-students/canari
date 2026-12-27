<script lang="ts">
  /**
   * "CE QUE VOIT LE SERVEUR", RENDERED FROM THE ONE TEXT (`docs/user-guide/ce-que-voit-le-serveur.md`).
   *
   * Same recipe as the charter (`PrinciplesDocument.svelte`): the text is imported at build time
   * (`?raw`), never copied into a component or a message file, so the user guide and this page
   * cannot drift apart. FRENCH ONLY, like the legal texts; only the title, the subtitle and the
   * entry label go through Paraglide. The page is calm on purpose (owner, 2026-12-24): no banner,
   * no prompt, it is read by whoever looks for it.
   *
   * The leading `# Ce que voit le serveur` is dropped because the page header already carries it.
   */
  import SvelteMarkdown from '@humanspeak/svelte-markdown';
  import text from '../../../../../docs/user-guide/ce-que-voit-le-serveur.md?raw';

  /** The text without its own title line. */
  const body = text.replace(/^# [^\n]*\r?\n+/, '');
</script>

<article
  lang="fr"
  data-server-sees-document
  class="post-markdown border-cn-border [&_h2]:text-text-main [&_p]:text-text-main [&_ul]:text-text-main [&_a]:text-accent-icon rounded-2xl border bg-(--cn-surface) p-6 shadow-sm md:p-8 [&_a]:underline [&_h2]:mt-8 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:leading-snug [&_h2]:font-bold [&_li]:mt-1 [&_p]:mt-3 [&_p]:text-sm [&_p]:leading-relaxed [&_p:first-child]:mt-0 [&_strong]:font-bold [&_ul]:text-sm [&_ul]:leading-relaxed"
>
  <SvelteMarkdown source={body} options={{ gfm: true, breaks: false }} />
</article>
