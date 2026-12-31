<script lang="ts">
  /**
   * "COMPRENDRE LE CHIFFREMENT", THE USER GUIDE, RENDERED FROM THE ONE TEXT
   * (`docs/user-guide/chiffrement-et-historique.md`).
   *
   * Same recipe as the charter (`PrinciplesDocument.svelte`) and "Ce que voit le serveur": the text
   * is imported at build time (`?raw`), never copied into a component or a message file, so the
   * guide and this page cannot drift apart. FRENCH ONLY, even in the English interface: a second
   * translated text would be a second text to keep in step; only the entry label and the page
   * title go through Paraglide. The guide says nothing of history seals on purpose (owner,
   * 2026-11-19, decision 22): a seal is lifted once it is counted, not explained.
   *
   * The leading `# Comprendre le chiffrement ...` is dropped because the page already carries the
   * title as its heading.
   */
  import SvelteMarkdown from '@humanspeak/svelte-markdown';
  import guide from '../../../../../docs/user-guide/chiffrement-et-historique.md?raw';

  /** The guide without its own title line. */
  const body = guide.replace(/^# [^\n]*\r?\n+/, '');
</script>

<article
  lang="fr"
  data-encryption-guide-document
  class="post-markdown border-cn-border [&_h2]:text-text-main [&_p]:text-text-main [&_ul]:text-text-main [&_ol]:text-text-main [&_li]:text-text-main rounded-2xl border bg-(--cn-surface) p-6 shadow-sm md:p-8 [&_h2]:mt-8 [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:leading-snug [&_h2]:font-bold [&_li]:mt-1 [&_ol]:text-sm [&_ol]:leading-relaxed [&_p]:mt-3 [&_p]:text-sm [&_p]:leading-relaxed [&_p:first-child]:mt-0 [&_strong]:font-bold [&_ul]:text-sm [&_ul]:leading-relaxed"
>
  <SvelteMarkdown source={body} options={{ gfm: true, breaks: false }} />
</article>
