import { markdownParser, tolerateEmphasisWhitespace } from '$lib/utils/markdown/emphasisTolerance';
import { Log } from '$lib/utils/Log';
import { isSafeMailLink } from './mailHtml';
import { BAR_STYLE, escapeHtml } from './mailSentHtml';

/**
 * THE HTML HALF OF A MAIL TYPED IN MARKDOWN (owner, 2026-12-08: the composer should format like the
 * markdown used elsewhere in the app).
 *
 * The DIALECT is the app's: the very `marked` instance chat and posts use (`markdownParser`: GFM,
 * `breaks`) after the same emphasis tolerance - no second parser. Two things are NOT shared, on
 * purpose: mentions and hashtags (`preprocessPostMarkdown`) mean nothing to a mail reader and would
 * turn `#2` into a link.
 *
 * `marked` passes raw HTML through, and nothing in the app sanitised HTML before, so the output is
 * REBUILT here from an allowlist: the rendered tree is walked and only the elements below are written
 * out, each with its own inline style (mail clients drop classes and `<style>`), an `a` keeps only an
 * `isSafeMailLink` address, an image or a script or any attribute the allowlist does not name is gone.
 * What is typed as raw HTML ends as text or nothing, never as markup.
 */

/**
 * The inline style of each element that may be sent. RAW COLOURS AND UNITS BELONG HERE: this is the
 * SENT html, which the app's tokens cannot reach (a mail client reads only what is inline).
 */
const STYLES: Record<string, string> = {
  p: 'margin:0 0 .8em',
  ul: 'margin:0 0 .8em;padding-left:1.6em',
  ol: 'margin:0 0 .8em;padding-left:1.6em',
  li: 'margin:0 0 .2em',
  blockquote: BAR_STYLE,
  pre: 'margin:0 0 .8em;padding:.6em .8em;background:#f5f5f5;border-radius:4px;font-family:monospace;white-space:pre-wrap',
  code: 'font-family:monospace;background:#f5f5f5;padding:0 .25em;border-radius:3px',
  h1: 'margin:.6em 0 .4em;font-size:1.4em',
  h2: 'margin:.6em 0 .4em;font-size:1.25em',
  h3: 'margin:.6em 0 .4em;font-size:1.1em',
  h4: 'margin:.6em 0 .4em',
  h5: 'margin:.6em 0 .4em',
  h6: 'margin:.6em 0 .4em',
  table: 'border-collapse:collapse;margin:0 0 .8em',
  th: 'border:1px solid #ccc;padding:.25em .5em;text-align:left',
  td: 'border:1px solid #ccc;padding:.25em .5em',
  hr: 'border:0;border-top:1px solid #ccc;margin:.8em 0',
};

/** Elements written out as they are, with no inline style of their own. */
const PLAIN = new Set(['strong', 'em', 'del', 'br', 'thead', 'tbody', 'tr']);
/** Elements dropped WITH their content (an unwrapped `<script>` would leave its code as text). */
const DROPPED = new Set(['script', 'style', 'iframe', 'object', 'embed', 'svg', 'head']);
/**
 * Parents whose whitespace-only text nodes (with a newline) are marked's own layout between
 * blocks. Anywhere else (a paragraph, an li) such a node is the space between two inline
 * elements and is content.
 */
const BLOCK_PARENTS = new Set(['ul', 'ol', 'table', 'thead', 'tbody', 'tr', 'blockquote', 'body']);

/** The scheme of href for the log (never the address itself), none for a relative one. */
function schemeOf(href: string): string {
  return /^[\s\p{Cc}]*([a-z][a-z0-9+.-]*):/iu.exec(href)?.[1].toLowerCase() ?? 'none';
}

/** Elements with no content, written self-closed. */
const VOID = new Set(['br', 'hr']);

/** The allowlisted HTML of one DOM node. */
function emit(node: Node): string {
  if (node.nodeType === 3) {
    const text = node.textContent ?? '';
    // The newlines `marked` puts between blocks are layout of its own, not content.
    const parent = node.parentNode as Element | null;
    const layout = !parent || BLOCK_PARENTS.has(parent.tagName.toLowerCase());
    return layout && /^\s*$/.test(text) && text.includes('\n') ? '' : escapeHtml(text);
  }
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (DROPPED.has(tag)) {
    Log.d('MAIL-MARKDOWN', `dropped a <${tag}> from the sent html`);
    return '';
  }
  if (tag === 'img') {
    // An image is never sent; its alt text is what a reader of the markdown meant to say.
    Log.d('MAIL-MARKDOWN', 'an image replaced by its alt text in the sent html');
    return escapeHtml(el.getAttribute('alt') ?? '');
  }
  const inner = Array.from(el.childNodes).map(emit).join('');
  if (tag === 'a') {
    const href = el.getAttribute('href') ?? '';
    if (!isSafeMailLink(href)) {
      Log.d(
        'MAIL-MARKDOWN',
        `a link with an unsafe address (scheme ${schemeOf(href)}) kept as its text`
      );
      return inner;
    }
    return `<a href="${escapeHtml(href.trim())}">${inner}</a>`;
  }
  if (VOID.has(tag)) return tag in STYLES ? `<${tag} style="${STYLES[tag]}">` : `<${tag}>`;
  if (PLAIN.has(tag)) return `<${tag}>${inner}</${tag}>`;
  if (tag in STYLES) return `<${tag} style="${STYLES[tag]}">${inner}</${tag}>`;
  // An element the allowlist does not name is unwrapped: its text survives, its markup does not.
  return inner;
}

/** Markdown `source` as the allowlisted, inline-styled HTML of a mail body. Pure. */
export function renderMailMarkdown(source: string): string {
  const rendered = markdownParser.parse(tolerateEmphasisWhitespace(source), {
    async: false,
  }) as string;
  const doc = new DOMParser().parseFromString(rendered, 'text/html');
  return Array.from(doc.body.childNodes).map(emit).join('').trim();
}

/**
 * Whether `source` holds any formatting: a mail with none stays plain text, as before. True when
 * the SENT rendering has an element beyond paragraphs and line breaks (so raw HTML typed by hand,
 * which the allowlist unwraps, counts for nothing).
 */
export function hasMailFormatting(source: string): boolean {
  if (!source.trim()) return false;
  return /<(?!\/?(?:p|br)[\s>])/.test(renderMailMarkdown(source));
}
