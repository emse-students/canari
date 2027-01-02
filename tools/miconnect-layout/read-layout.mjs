/**
 * The page-side reader: walks the document AND every shadow root (authentik draws each stage in its own),
 * and returns what is on screen as plain rectangles. `layout.mjs` judges them.
 */
export const READ_LAYOUT = `(() => {
  const all = [];
  const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  walk(document);
  const parent = (el) => el.parentElement ?? el.getRootNode().host ?? null;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    for (let n = el; n; n = parent(n)) {
      const s = getComputedStyle(n);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    }
    return true;
  };
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
  const text = (el) => (el.innerText ?? el.textContent ?? '').replace(/\\s+/g, ' ').trim().slice(0, 80);
  const pick = (selector) => all.filter((el) => el.matches(selector) && visible(el));
  const describe = (el) => ({ tag: el.tagName.toLowerCase(), cls: String(el.className?.baseVal ?? el.className).slice(0, 80), text: text(el), ...rect(el) });
  const controls = pick('button, input:not([type=hidden]), select, textarea, a[href], label, h1, h2, .pf-c-title, .pf-c-alert');
  const card = pick('.pf-c-login__main')[0];
  const locale = pick('ak-locale-select')[0];
  const inCard = (el) => { for (let n = el; n; n = parent(n)) if (n.classList?.contains('pf-c-login__main')) return true; return false; };
  // The identification stage's own sentence under the title: a bare <p> of its form, in its shadow root.
  const intro = pick('.pf-c-form > p').find((p) => p.getRootNode().host?.tagName === 'AK-STAGE-IDENTIFICATION');
  return {
    // The layout viewport, which GROWS with a too-wide element on an emulated phone: evidence only, never
    // the screen the rules judge against (findingsOf takes the requested width).
    innerWidth,
    scrollWidth: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0),
    tags: [...new Set(all.map((e) => e.tagName.toLowerCase()).filter((t) => t.startsWith('ak-stage') || t === 'ak-flow-executor'))],
    intro: intro ? { ...describe(intro), align: getComputedStyle(intro).textAlign } : null,
    card: card ? rect(card) : null,
    locale: locale ? describe(locale) : null,
    controls: controls.map((el) => ({
      ...describe(el),
      inCard: inCard(el),
      fieldLabel: el.matches('label.pf-c-form__label'),
      clipped: el.matches('button, a, label') && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1,
      align: getComputedStyle(el).textAlign,
    })),
  };
})()`;

/**
 * Whether the page has finished drawing, as a fact about the page: its fonts are loaded, every Lit element
 * has completed its update, every stylesheet link and image has arrived, and no spinner or loading
 * overlay is on screen. Resolves to the list of what is still pending, empty when settled.
 */
export const PENDING = `(async () => {
  const all = [];
  const walk = (root) => { for (const el of root.querySelectorAll('*')) { all.push(el); if (el.shadowRoot) walk(el.shadowRoot); } };
  await document.fonts.ready;
  walk(document);
  await Promise.all(all.filter((el) => el.updateComplete).map((el) => el.updateComplete));
  all.length = 0;
  walk(document);
  const pending = [];
  if (document.readyState !== 'complete') pending.push('document ' + document.readyState);
  for (const el of all) {
    if (el.matches('link[rel=stylesheet]') && !el.sheet) pending.push('stylesheet ' + el.href);
    if (el.matches('img') && !el.complete) pending.push('image ' + el.src.slice(0, 80));
    if (el.matches('ak-spinner, ak-loading-overlay, .pf-c-spinner') && el.getClientRects().length > 0) pending.push('loading ' + el.tagName.toLowerCase());
  }
  return pending;
})()`;
