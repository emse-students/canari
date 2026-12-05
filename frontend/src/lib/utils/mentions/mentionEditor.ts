import {
  formatMentionToken,
  MENTION_EVERYONE_ID,
  MENTION_EVERYONE_PATTERN,
  MENTION_UUID_TOKEN_RE,
} from '$lib/utils/mentions';
import { emojiDisplayParts } from '$lib/utils/emojiStyle';
import { splitTextWithMentions } from '$lib/utils/mentions.parse';
import {
  classifyComposerLines,
  hasFormattedMarkdownPreview,
  isFenceBodyContentChange,
  markdownStructureKey,
  parseHeadingLine,
  parseInlineMarkdownPreview,
  type ComposerLineKind,
  type InlineMarkdownStyle,
  type InlinePreviewSegment,
} from '$lib/utils/markdown/inlinePreview';
import { resolveUserDisplayName } from '$lib/utils/users/displayName';

export const MENTION_CHIP_CLASS = 'mention-editor-chip';

/**
 * AN EMOJI IN THE COMPOSER IS NOTO'S PICTURE, LIKE IN THE MESSAGE IT BECOMES (user, 2026-09-25 -
 * *"ce que discord fait, c'est aussi inserer l'emoji en svg dans l'input"*).
 *
 * It is an ATOM, modelled on the mention chip: the element carries the emoji in `data-emoji`,
 * `serializeMentionEditor` writes that back, and the caret functions count it as the emoji's length
 * and never land inside it - so the plain text every caller reads (send, drafts, mentions,
 * markdown) is exactly what it was. `class="emoji"` is the same class `EmojiText` draws with, so
 * `app.css` sizes both identically. Code (inline and fenced) keeps the characters, as it does once
 * sent.
 */
export const EMOJI_IMAGE_SELECTOR = 'img[data-emoji]';
/** Composer spans whose text is code: emoji inside them stay characters. */
const CODE_SELECTOR = '.md-composer-code, .md-composer-fenced-code';
export const MENTION_CHIP_SELECTOR = `[data-mention-id].${MENTION_CHIP_CLASS}`;

export const MD_MUTED_CLASS = 'md-composer-muted';
export const MD_ITALIC_CLASS = 'md-composer-italic';
export const MD_BOLD_CLASS = 'md-composer-bold';
export const MD_BOLD_ITALIC_CLASS = 'md-composer-bold-italic';
export const MD_STRIKE_CLASS = 'md-composer-strike';
export const MD_CODE_CLASS = 'md-composer-code';
export const MD_FENCED_CODE_CLASS = 'md-composer-fenced-code';
export const MD_H1_CLASS = 'md-composer-h1';

/** Invisible placeholder in empty code lines so contenteditable keeps a caret anchor. */
export const COMPOSER_EMPTY_LINE_FILLER = '\u200B';

/** Removes DOM-only caret placeholders from serialized composer text. */
export function stripComposerDomFillers(text: string): string {
  return text.replace(/\u200B/g, '');
}
export const MD_H2_CLASS = 'md-composer-h2';
export const MD_H3_CLASS = 'md-composer-h3';

const MD_HEADING_CLASS: Record<1 | 2 | 3, string> = {
  1: MD_H1_CLASS,
  2: MD_H2_CLASS,
  3: MD_H3_CLASS,
};

export type MentionEditorRenderOptions = {
  markdownPreview?: boolean;
};

/** True for block-level composer nodes (headings, div/paragraph splits from the browser). */
function isComposerBlockElement(el: HTMLElement): boolean {
  if (el.tagName === 'DIV' || el.tagName === 'P') return true;
  return (
    el.classList.contains(MD_H1_CLASS) ||
    el.classList.contains(MD_H2_CLASS) ||
    el.classList.contains(MD_H3_CLASS) ||
    el.classList.contains(MD_FENCED_CODE_CLASS)
  );
}

/**
 * True when nothing at all follows `node` inside `root` - no element, no text, not even the
 * composer's own filler. A `<br>` in that position is the browser's placeholder.
 */
function nothingFollows(node: Node, root: Node): boolean {
  for (let n: Node | null = node; n && n !== root; n = n.parentNode) {
    for (let next = n.nextSibling; next; next = next.nextSibling) {
      if (next.nodeType === Node.ELEMENT_NODE) return false;
      if (next.nodeType === Node.TEXT_NODE && (next.textContent ?? '') !== '') return false;
    }
  }
  return true;
}

/**
 * Serializes a mention editor DOM tree to plain text with `@[uuid]` tokens.
 *
 * A `<br>` NOTHING FOLLOWS IS DROPPED (user, 2026-09-26). Browsers leave one as a PLACEHOLDER -
 * Firefox after a drag or when the field empties, Chromium after some insertions - and it renders no
 * line. Read as `\n`, it entered the message, and the next rebuild re-drew it as the composer's REAL
 * trailing newline (`<br>` + `COMPOSER_EMPTY_LINE_FILLER`), which then never went away. That real one
 * always has the filler after it, so it is still counted.
 *
 * `keepTrailingBreak` is for measuring a caret: a range cloned up to a caret sitting just after a
 * real newline ends on its `<br>` - the filler lies after the caret - and dropping it would put the
 * caret one character short.
 */
export function serializeMentionEditor(
  root: HTMLElement,
  { keepTrailingBreak = false }: { keepTrailingBreak?: boolean } = {}
): string {
  let out = '';

  function walkNode(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as HTMLElement;
    const mentionId = el.dataset.mentionId;
    if (mentionId) {
      out += formatMentionToken(mentionId);
      return;
    }
    if (el.dataset.emoji !== undefined) {
      out += el.dataset.emoji;
      return;
    }

    if (el.tagName === 'BR') {
      if (!keepTrailingBreak && nothingFollows(el, root)) return;
      out += '\n';
      return;
    }

    for (const child of el.childNodes) {
      walkNode(child);
    }
  }

  function walkChildren(parent: Node): void {
    const children = [...parent.childNodes];
    for (let i = 0; i < children.length; i++) {
      walkNode(children[i]);
      const el = children[i];
      const next = children[i + 1];
      if (
        i < children.length - 1 &&
        el.nodeType === Node.ELEMENT_NODE &&
        isComposerBlockElement(el as HTMLElement) &&
        !out.endsWith('\n') &&
        !(next.nodeType === Node.ELEMENT_NODE && (next as HTMLElement).tagName === 'BR')
      ) {
        out += '\n';
      }
    }
  }

  walkChildren(root);
  return stripComposerDomFillers(out);
}

/**
 * Appends `text` as text nodes and emoji pictures (see `EMOJI_IMAGE_SELECTOR`) - pictures only under
 * the "Canari" emoji setting; under "system" the text stays text and the font draws its emoji.
 */
function appendTextWithEmoji(parent: Node, text: string): void {
  for (const part of emojiDisplayParts(text)) {
    if (part.kind === 'text') {
      parent.appendChild(document.createTextNode(part.value));
      continue;
    }
    const img = document.createElement('img');
    img.className = 'emoji';
    img.src = part.src;
    img.alt = part.value;
    img.draggable = false;
    img.dataset.emoji = part.value;
    parent.appendChild(img);
  }
}

/** Replaces `el`'s content with `text`, emoji drawn as pictures. */
function setTextWithEmoji(el: HTMLElement, text: string): void {
  el.textContent = '';
  appendTextWithEmoji(el, text);
}

function createMentionChip(userId: string, label: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = MENTION_CHIP_CLASS;
  span.contentEditable = 'false';
  span.dataset.mentionId = userId;
  span.setAttribute('role', 'link');
  span.tabIndex = -1;
  setTextWithEmoji(span, `@${label}`);
  void resolveUserDisplayName(userId).then((resolved) => {
    if (resolved && span.isConnected && span.dataset.mentionId === userId) {
      setTextWithEmoji(span, `@${resolved}`);
    }
  });
  return span;
}

/**
 * The chip of a picked `@tous` (`@[everyone]`): a mention chip like a member's, so it serializes,
 * measures and deletes the same way, but its label is the call's word and nothing is resolved for it.
 */
function createEveryoneChip(label: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = MENTION_CHIP_CLASS;
  span.contentEditable = 'false';
  span.dataset.mentionId = MENTION_EVERYONE_ID;
  setTextWithEmoji(span, label);
  return span;
}

function appendTextWithBreaks(parent: HTMLElement, text: string, drawEmoji = true): void {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]) {
      if (drawEmoji) appendTextWithEmoji(parent, lines[i]);
      else parent.appendChild(document.createTextNode(lines[i]));
    }
    if (i < lines.length - 1) parent.appendChild(document.createElement('br'));
  }
  if (text.endsWith('\n')) {
    // NOT a genuinely empty text node - a caret placed inside one anchors to the PARENT element
    // rather than the node itself (measured 2026-09-16, same as `insertNewlineAtCursor`'s own
    // trailing-`<br>` case), and the next keystroke then lands BEFORE this trailing newline
    // instead of after it. `COMPOSER_EMPTY_LINE_FILLER` is this file's own existing convention
    // for exactly that anchor, already stripped by every `serializeMentionEditor` read.
    parent.appendChild(document.createTextNode(COMPOSER_EMPTY_LINE_FILLER));
  }
}

function appendMutedSpan(parent: HTMLElement, text: string): void {
  const span = document.createElement('span');
  span.className = MD_MUTED_CLASS;
  span.appendChild(document.createTextNode(text));
  parent.appendChild(span);
}

const MD_STYLE_CLASS: Record<InlineMarkdownStyle, string> = {
  italic: MD_ITALIC_CLASS,
  bold: MD_BOLD_CLASS,
  strike: MD_STRIKE_CLASS,
};

function appendFormattedSpan(parent: HTMLElement, className: string, text: string): void {
  const span = document.createElement('span');
  span.className = className;
  appendTextWithBreaks(span, text, className !== MD_CODE_CLASS);
  parent.appendChild(span);
}

/** Nests style spans so bold + strike (etc.) all apply without CSS overrides. */
function appendCombinedFormattedSpan(
  parent: HTMLElement,
  styles: readonly InlineMarkdownStyle[],
  text: string
): void {
  if (styles.length === 0) {
    appendTextWithBreaks(parent, text);
    return;
  }
  const set = new Set(styles);
  if (set.size === 2 && set.has('bold') && set.has('italic')) {
    appendFormattedSpan(parent, MD_BOLD_ITALIC_CLASS, text);
    return;
  }
  if (styles.length === 1) {
    appendFormattedSpan(parent, MD_STYLE_CLASS[styles[0]], text);
    return;
  }
  let node: HTMLElement = parent;
  for (const style of styles) {
    const span = document.createElement('span');
    span.className = MD_STYLE_CLASS[style];
    node.appendChild(span);
    node = span;
  }
  appendTextWithBreaks(node, text);
}

function appendInlinePreviewSegment(parent: HTMLElement, seg: InlinePreviewSegment): void {
  switch (seg.kind) {
    case 'text':
      appendTextWithBreaks(parent, seg.value);
      break;
    case 'escape':
      appendMutedSpan(parent, '\\');
      parent.appendChild(document.createTextNode(seg.char));
      break;
    case 'delimiter':
      appendMutedSpan(parent, seg.marker);
      break;
    case 'formatted':
      appendCombinedFormattedSpan(parent, seg.styles, seg.content);
      break;
    case 'code':
      appendFormattedSpan(parent, MD_CODE_CLASS, seg.content);
      break;
  }
}

function appendFencedCodeBody(parent: HTMLElement, lines: readonly string[]): void {
  const block = document.createElement('span');
  block.className = MD_FENCED_CODE_CLASS;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) block.appendChild(document.createElement('br'));
    const lineText = lines[i] === '' ? COMPOSER_EMPTY_LINE_FILLER : lines[i];
    block.appendChild(document.createTextNode(lineText));
  }
  parent.appendChild(block);
}

function appendComposerLine(parent: HTMLElement, line: string): void {
  const heading = parseHeadingLine(line);
  if (heading) {
    const block = document.createElement('span');
    block.className = MD_HEADING_CLASS[heading.level];
    appendMutedSpan(block, heading.marker);
    for (const seg of parseInlineMarkdownPreview(heading.content)) {
      appendInlinePreviewSegment(block, seg);
    }
    parent.appendChild(block);
    return;
  }
  for (const seg of parseInlineMarkdownPreview(line)) {
    appendInlinePreviewSegment(parent, seg);
  }
}

function shouldOmitComposerBreak(prev: ComposerLineKind, next: ComposerLineKind): boolean {
  // The fenced body is a block; the closing ``` already starts on the next line without a <br>.
  return prev === 'code' && next === 'fence-close';
}

function appendComposerText(parent: HTMLElement, text: string, markdownPreview: boolean): void {
  if (!markdownPreview) {
    appendTextWithBreaks(parent, text);
    return;
  }
  const classified = classifyComposerLines(text);
  let prevKind: ComposerLineKind | null = null;

  for (let i = 0; i < classified.length;) {
    const { kind, line } = classified[i];

    if (prevKind !== null && !shouldOmitComposerBreak(prevKind, kind)) {
      parent.appendChild(document.createElement('br'));
    }

    if (kind === 'code') {
      const codeLines: string[] = [];
      while (i < classified.length && classified[i].kind === 'code') {
        codeLines.push(classified[i].line);
        i++;
      }
      appendFencedCodeBody(parent, codeLines);
      prevKind = 'code';
      continue;
    }

    switch (kind) {
      case 'fence-open':
      case 'fence-close':
        appendMutedSpan(parent, line);
        break;
      case 'normal':
        appendComposerLine(parent, line);
        break;
    }
    prevKind = kind;
    i++;
  }

  const last = classified[classified.length - 1];
  if (text.endsWith('\n') && last?.kind === 'normal' && last.line === '') {
    // Same reasoning as `appendTextWithBreaks`'s own trailing case: a genuinely empty text node
    // does not anchor the caret, and the next keystroke lands before this line break instead of
    // on the new line it just opened.
    parent.appendChild(document.createTextNode(COMPOSER_EMPTY_LINE_FILLER));
  }
}

export function countMentionTokens(text: string): number {
  // A picked `@tous` is a chip too, so it counts like a member's token.
  const re = new RegExp(`${MENTION_UUID_TOKEN_RE.source}|${MENTION_EVERYONE_PATTERN}`, 'gi');
  return [...text.matchAll(re)].length;
}

/**
 * Whether styled markdown preview should be applied when rebuilding the DOM.
 */
export function composerMarkdownPreviewEnabled(
  plainText: string,
  options: MentionEditorRenderOptions = {}
): boolean {
  return (options.markdownPreview ?? false) && hasFormattedMarkdownPreview(plainText);
}

/**
 * Whether the composer DOM should be rebuilt.
 * Re-renders when markdown structure changes (delimiter opened/closed) or when editing inside
 * closed formatted spans (keeps the caret in the content node, not after a muted delimiter).
 */
export function shouldRerenderComposerDom(
  plainText: string,
  lastRendered: string,
  options: MentionEditorRenderOptions = {}
): boolean {
  if (!options.markdownPreview) return false;
  if (!plainText && !lastRendered) return false;
  if (plainText === lastRendered) return false;
  const formattedNow = hasFormattedMarkdownPreview(plainText);
  const formattedBefore = hasFormattedMarkdownPreview(lastRendered);
  // Plain-text edits (including newlines) keep the browser DOM; no styled spans to rebuild.
  if (!formattedNow && !formattedBefore) return false;
  if (markdownStructureKey(plainText) !== markdownStructureKey(lastRendered)) return true;
  if (isFenceBodyContentChange(plainText, lastRendered)) return true;
  return formattedNow;
}

/**
 * True when a text node of the editor still holds an emoji the composer draws as a picture (never
 * under the "system" emoji setting, which draws none) - one
 * typed from the keyboard, pasted, or committed by an IME arrives as TEXT, and the DOM has to be
 * rebuilt to show it. Code spans are skipped: their emoji stay characters by design, and counting
 * them would rebuild the DOM on every keystroke inside them.
 */
export function needsEmojiRender(root: HTMLElement): boolean {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(CODE_SELECTOR)) continue;
    if (emojiDisplayParts(node.textContent ?? '').some((part) => part.kind === 'emoji'))
      return true;
  }
  return false;
}

/** True when plain text has `@[uuid]` tokens not yet rendered as chips. */
export function needsMentionChipRender(root: HTMLElement, plainText: string): boolean {
  const expected = countMentionTokens(plainText);
  if (expected === 0) return false;
  return root.querySelectorAll(MENTION_CHIP_SELECTOR).length < expected;
}

/** Renders plain text (mentions + optional markdown preview) into the editor. */
export function renderPlainTextToMentionEditor(
  root: HTMLElement,
  text: string,
  options: MentionEditorRenderOptions = {}
): void {
  const markdownPreview = options.markdownPreview ?? false;
  root.innerHTML = '';
  if (!text) return;

  const parts = splitTextWithMentions(text);
  for (const part of parts) {
    if (part.type === 'text') {
      appendComposerText(root, part.value, markdownPreview);
    } else if (part.type === 'everyone') {
      root.appendChild(createEveryoneChip(part.value));
    } else if (part.type === 'mention') {
      root.appendChild(createMentionChip(part.userId, part.label));
    } else if (part.type === 'hashtag') {
      root.appendChild(document.createTextNode(`#${part.value}`));
    }
  }
}

function measureOffset(root: HTMLElement, container: Node, offset: number): number {
  if (!root.contains(container)) return 0;
  const range = document.createRange();
  range.setStart(root, 0);
  range.setEnd(container, offset);
  const tmp = document.createElement('div');
  tmp.appendChild(range.cloneContents());
  return serializeMentionEditor(tmp, { keepTrailingBreak: true }).length;
}

/** Plain-text selection offsets inside the editor. */
export function getPlainTextSelection(root: HTMLElement): { start: number; end: number } {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return { start: 0, end: 0 };
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return { start: 0, end: 0 };
  return {
    start: measureOffset(root, range.startContainer, range.startOffset),
    end: measureOffset(root, range.endContainer, range.endOffset),
  };
}

function caretTargetAfterLineBreak(
  parent: ParentNode,
  brIndex: number
): { node: Node; offset: number } | null {
  const next = parent.childNodes[brIndex + 1];
  if (!next) return null;
  if (next.nodeType === Node.TEXT_NODE) {
    return { node: next, offset: 0 };
  }
  if (next instanceof HTMLElement && next.classList.contains(MD_FENCED_CODE_CLASS)) {
    const textChild = next.firstChild;
    if (textChild?.nodeType === Node.TEXT_NODE) {
      return { node: textChild, offset: 0 };
    }
  }
  return null;
}

/**
 * Maps a count of PLAIN-text characters (fillers already excluded, matching `measureOffset`'s own
 * `serializeMentionEditor`-based count) to a raw DOM offset inside `raw`, which may still contain
 * `COMPOSER_EMPTY_LINE_FILLER` characters that must be skipped rather than counted.
 *
 * Measured 2026-09-16: `locatePlainTextOffset` used to compare a plain-text target directly
 * against `node.textContent.length` - the RAW length, filler included - so a node holding a
 * filler-anchored newline plus whatever was typed after it (`"\u200Bb"`) reported one character
 * too many. Landing the caret one raw position short put it BEFORE the typed character instead of
 * after it, and a SECOND newline inserted right there split the filler away from what followed
 * instead of following it: `insertNewlineAtCursor` after "a", Shift+Enter, "b", Shift+Enter
 * produced `a<br>\u200B<br>b` (an extra blank line before "b") instead of `a<br>b<br>\u200B`.
 */
function rawOffsetForPlainCount(raw: string, count: number): number {
  let seen = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === COMPOSER_EMPTY_LINE_FILLER) continue;
    seen++;
    if (seen === count) return i + 1;
  }
  // `count` is 0, or unreachable within this node's real characters: land just after any
  // leading filler run, matching where `insertNewlineAtCursor` itself anchors the caret - right
  // after the invisible placeholder, never in front of it.
  let i = 0;
  while (i < raw.length && raw[i] === COMPOSER_EMPTY_LINE_FILLER) i++;
  return i;
}

function locatePlainTextOffset(root: HTMLElement, target: number): { node: Node; offset: number } {
  let remaining = target;
  let found: { node: Node; offset: number } = { node: root, offset: 0 };

  function walk(node: Node): boolean {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent ?? '';
      const len = stripComposerDomFillers(raw).length;
      if (remaining <= len) {
        found = { node, offset: rawOffsetForPlainCount(raw, remaining) };
        return true;
      }
      remaining -= len;
      return false;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false;

    const el = node as HTMLElement;
    const mentionId = el.dataset.mentionId;
    if (mentionId) {
      const len = formatMentionToken(mentionId).length;
      if (remaining <= len) {
        const parent = el.parentNode ?? root;
        const index = Array.from(parent.childNodes).indexOf(el);
        // An atom, like the emoji below: before it with nothing consumed, AFTER it once its whole
        // token is (a caret at the end of `hi @[id]` must not land in front of the chip).
        found = { node: parent, offset: Math.max(0, remaining === len ? index + 1 : index) };
        return true;
      }
      remaining -= len;
      return false;
    }

    if (el.dataset.emoji !== undefined) {
      // An atom: the caret lands before it (nothing consumed yet) or after it, never inside.
      const len = el.dataset.emoji.length;
      if (remaining <= len) {
        const parent = el.parentNode ?? root;
        const index = Array.from(parent.childNodes).indexOf(el);
        found = { node: parent, offset: remaining === 0 ? index : index + 1 };
        return true;
      }
      remaining -= len;
      return false;
    }

    if (el.tagName === 'BR') {
      const parent = el.parentNode ?? root;
      const index = Array.from(parent.childNodes).indexOf(el);
      if (remaining <= 0) {
        found = { node: parent, offset: index };
        return true;
      }
      if (remaining === 1) {
        const afterBreak = caretTargetAfterLineBreak(parent, index);
        found = afterBreak ?? { node: parent, offset: index + 1 };
        return true;
      }
      remaining -= 1;
      return false;
    }

    for (const child of el.childNodes) {
      if (walk(child)) return true;
    }
    return false;
  }

  if (!walk(root) && remaining > 0) {
    found = { node: root, offset: root.childNodes.length };
  }
  return found;
}

export function setPlainTextSelection(root: HTMLElement, start: number, end: number = start): void {
  const startPos = locatePlainTextOffset(root, start);
  const endPos = locatePlainTextOffset(root, end);
  const range = document.createRange();
  range.setStart(startPos.node, startPos.offset);
  range.setEnd(endPos.node, endPos.offset);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** Deletes the mention chip immediately before the caret, if any. */
export function removeMentionChipBeforeCursor(root: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return false;

  const { startContainer, startOffset } = range;
  let prev: Node | null = null;

  if (startContainer.nodeType === Node.TEXT_NODE && startOffset === 0) {
    prev = startContainer.previousSibling;
  } else if (startContainer.nodeType === Node.ELEMENT_NODE) {
    prev = startContainer.childNodes[startOffset - 1] ?? null;
  }

  const chip =
    prev instanceof HTMLElement && prev.matches(MENTION_CHIP_SELECTOR)
      ? prev
      : (prev as HTMLElement | null)?.closest?.(MENTION_CHIP_SELECTOR);
  if (!(chip instanceof HTMLElement)) return false;

  chip.remove();
  return true;
}

/**
 * Collapses the newline the caret sits right after, when nothing has been typed on the emptied
 * line yet. `insertNewlineAtCursor` anchors the caret after a trailing `<br>` with
 * `COMPOSER_EMPTY_LINE_FILLER`, a character invisible to the user but not to native `Backspace`:
 * measured (2026-09-16) to delete the filler CHARACTER while leaving the `<br>` in place, and
 * Chrome then inserts a SECOND `<br>` to keep the now genuinely empty line rendering
 * (`a<br><br>` instead of `a`) - the newline was not merely left behind, it doubled, and a second
 * Backspace from there repeats the same corruption on the new pair. Handled by hand instead:
 * remove the `<br>` together with whatever filler anchored it, landing the caret one plain-text
 * character back - the `\n` this removes.
 */
export function removeNewlineFillerBeforeCursor(root: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer)) return false;

  const { startContainer, startOffset } = range;
  let br: ChildNode | null = null;
  let textNode: Text | null = null;

  if (startContainer instanceof Text) {
    const before = startContainer.data.slice(0, startOffset);
    if (!/^\u200B*$/.test(before)) return false;
    const prev = startContainer.previousSibling;
    if (!(prev instanceof HTMLElement) || prev.tagName !== 'BR') return false;
    br = prev;
    textNode = startContainer;
  } else if (startContainer instanceof HTMLElement) {
    const prev = startContainer.childNodes[startOffset - 1];
    if (!(prev instanceof HTMLElement) || prev.tagName !== 'BR') return false;
    br = prev;
  } else {
    return false;
  }

  const caretOffset = getPlainTextSelection(root).start;
  if (textNode) {
    const after = textNode.data.slice(startOffset);
    if (after === '') textNode.remove();
    else textNode.data = after;
  }
  br.remove();
  setPlainTextSelection(root, Math.max(0, caretOffset - 1));
  return true;
}

/**
 * Moves the caret (or, with `extend`, the selection's focus) past the run of
 * `COMPOSER_EMPTY_LINE_FILLER` it touches in `direction`, and does nothing else - the arrow key's
 * own default action then takes the step the user asked for.
 *
 * The filler is invisible but is still a character to the browser's caret movement, so right after
 * `insertNewlineAtCursor` (caret anchored AFTER the filler) ArrowLeft first crossed the filler,
 * moving nothing on screen, and only a second press reached the line above (user, 2026-09-26).
 * Same cause as {@link removeNewlineFillerBeforeCursor}, on the key that moves rather than deletes.
 *
 * @returns Whether the caret was moved.
 */
export function stepOverFillerBesideCaret(
  root: HTMLElement,
  direction: 'backward' | 'forward',
  extend = false
): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.focusNode || !root.contains(sel.focusNode)) return false;

  let node: Node = sel.focusNode;
  let offset = sel.focusOffset;
  // A caret between two children of an element: look into the text node it faces.
  if (!(node instanceof Text)) {
    const faced = node.childNodes[direction === 'backward' ? offset - 1 : offset];
    if (!(faced instanceof Text)) return false;
    node = faced;
    offset = direction === 'backward' ? faced.data.length : 0;
  }
  const data = (node as Text).data;
  let target = offset;
  if (direction === 'backward') {
    while (target > 0 && data[target - 1] === COMPOSER_EMPTY_LINE_FILLER) target--;
  } else {
    while (target < data.length && data[target] === COMPOSER_EMPTY_LINE_FILLER) target++;
  }
  if (target === offset && node === sel.focusNode) return false;
  if (extend) sel.extend(node, target);
  else sel.collapse(node, target);
  return true;
}

export function getMentionChipFromEventTarget(target: EventTarget | null): string | null {
  if (!(target instanceof HTMLElement)) return null;
  const chip = target.closest(MENTION_CHIP_SELECTOR);
  const id = chip instanceof HTMLElement ? (chip.dataset.mentionId ?? null) : null;
  // The `@tous` chip names nobody: it opens no profile.
  return id === MENTION_EVERYONE_ID ? null : id;
}
