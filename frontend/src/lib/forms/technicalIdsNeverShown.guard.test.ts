/**
 * A TECHNICAL ID IS NEVER SHOWN, TYPED OR EDITED BY A PERSON (owner, 2026-10-26: "a technical id is
 * never shown, typed or edited by a person"; the shop screens' sweep, 2026-12-29). This replaces the
 * manual sweep of every screen: it reads the shop, association and form screens and FAILS when one
 * renders a slug, a `variantKey` or a raw id as visible text, as the text of a `title`, `alt`,
 * `placeholder` or `aria-label`, or hands one to a text field the person edits (`bind:value`).
 *
 * WHAT IT CATCHES: an expression whose VALUE IS the id - `{asso.slug}`, `{product.id}`,
 * `{`#${row.id}`}`, `title={item.variantKey}`, `bind:value={tier.variantKey}`. An id passed through a
 * function (`{nameOf(row.id)}`) is not the id any more and is left alone; an id in `href`, `value`
 * on a select option, `key`, `data-*` or a component prop is an address, not a text, and is left
 * alone. A deliberate exception goes into {@link ALLOWED} with the reason: nothing is silenced by a
 * pattern.
 *
 * A TRIPWIRE, NOT A PROOF. It reads the syntax of the expression and nothing of its value, so it
 * MISSES: `{@html ...}`; a bare destructured id (`{id}` after `const { id } = row`); an id copied to
 * a local first (`const shown = row.slug` then `{shown}`); an id reaching a `<select>` or radio group
 * through `bind:group`; and any value that is an id only at run time. It catches the direct, honest
 * mistake; a screen review still owns the rest.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

/** The property names that are technical ids. */
const ID_NAMES = new Set([
  'slug',
  'variantKey',
  'id',
  'productId',
  'associationId',
  'formId',
  'ownerId',
  'userId',
  'submissionId',
  'tierId',
  'itemId',
  'clientCreateId',
]);

/** The attributes whose value a person reads as text. */
const TEXT_ATTRIBUTES = new Set(['title', 'alt', 'placeholder', 'aria-label', 'label']);

/** The screens under guard: the shop, the associations and the forms (fill, public fill, editors). */
const ROOTS = [
  'src/lib/components/shop',
  'src/lib/components/associations',
  'src/lib/components/forms',
  'src/lib/components/payments',
  'src/routes/shop',
  'src/routes/associations',
  'src/routes/forms',
  'src/routes/f',
];

/**
 * Reviewed exceptions, `file::expression` -> why that value is not an id a person meets. Empty today:
 * the sweep of 2026-12-29 found none to excuse.
 */
const ALLOWED: Record<string, string> = {};

interface Finding {
  file: string;
  where: string;
  expression: string;
}

function svelteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...svelteFiles(path));
    else if (name.endsWith('.svelte')) out.push(path);
  }
  return out;
}

/** The id a Svelte expression IS (its value), or null when it is anything else (a call, a literal...). */
function idOf(node: any): string | null {
  if (!node) return null;
  switch (node.type) {
    case 'MemberExpression':
      return !node.computed &&
        node.property.type === 'Identifier' &&
        ID_NAMES.has(node.property.name)
        ? node.property.name
        : null;
    case 'ChainExpression':
      return idOf(node.expression);
    case 'TemplateLiteral':
      for (const part of node.expressions) {
        const found = idOf(part);
        if (found) return found;
      }
      return null;
    case 'BinaryExpression':
    case 'LogicalExpression':
      return idOf(node.left) ?? idOf(node.right);
    case 'ConditionalExpression':
      return idOf(node.consequent) ?? idOf(node.alternate);
    case 'Identifier':
      // A bare `slug` or `id` local is the same value under a shorter name.
      return node.name === 'slug' || node.name === 'variantKey' ? node.name : null;
    default:
      return null;
  }
}

function sourceOf(source: string, node: any): string {
  return source.slice(node.start, node.end).replace(/\s+/g, ' ');
}

/** Every place of `source` that shows or edits an id as text. */
export function idsShownIn(file: string, source: string): Finding[] {
  const findings: Finding[] = [];
  const ast = parse(source, { modern: true, filename: file }) as any;
  const note = (where: string, expr: any) =>
    findings.push({ file, where, expression: sourceOf(source, expr) });

  function walk(node: any, inAttribute = false): void {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, inAttribute);
      return;
    }
    if (node.type === 'ExpressionTag' && !inAttribute) {
      if (idOf(node.expression)) note('text', node.expression);
      return;
    }
    if (node.type === 'Attribute') {
      const value = node.value;
      const parts = Array.isArray(value) ? value : [value];
      if (TEXT_ATTRIBUTES.has(node.name)) {
        for (const part of parts) {
          const expr = part?.type === 'ExpressionTag' ? part.expression : null;
          if (expr && idOf(expr)) note(`attribute ${node.name}`, expr);
        }
      }
      return;
    }
    if (node.type === 'BindDirective' && node.name === 'value' && idOf(node.expression)) {
      note('bind:value', node.expression);
      return;
    }
    // Script and style are code, not screens.
    if (node.type === 'Script' || node.type === 'StyleSheet') return;
    for (const [key, child] of Object.entries(node)) {
      if (key === 'type' || key === 'start' || key === 'end') continue;
      walk(child, inAttribute);
    }
  }
  walk(ast.fragment);
  return findings;
}

describe('technical ids are never shown, typed or edited by a person', () => {
  const files = ROOTS.flatMap((root) => svelteFiles(root));

  it('guards real screens (the sweep is not an empty loop)', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('no shop, association or form screen renders an id as text', () => {
    const found = files
      .flatMap((file) => idsShownIn(file, readFileSync(file, 'utf8')))
      .filter((f) => !ALLOWED[`${relative('.', f.file).replace(/\\/g, '/')}::${f.expression}`]);
    expect(
      found.map((f) => `${f.file}: ${f.where} renders ${f.expression}`),
      'a technical id reached a person: show its name, or add a reviewed ALLOWED entry'
    ).toEqual([]);
  });

  describe('the detector itself', () => {
    const show = (markup: string) => idsShownIn('x.svelte', markup).map((f) => f.where);

    it('catches an id shown as text, in a template and as a text attribute', () => {
      expect(show('<p>{asso.slug}</p>')).toEqual(['text']);
      expect(show('<p>{`#${row.id}`}</p>')).toEqual(['text']);
      expect(show('<p>{tier?.variantKey ?? ""}</p>')).toEqual(['text']);
      expect(show('<img alt={product.id} />')).toEqual(['attribute alt']);
      expect(show('<input placeholder={form.slug} />')).toEqual(['attribute placeholder']);
    });

    it('catches an id handed to a field the person edits', () => {
      expect(show('<input bind:value={tier.variantKey} />')).toEqual(['bind:value']);
    });

    it('leaves an address, a prop, a key and a name looked up from an id alone', () => {
      expect(show('<a href="/associations/{asso.slug}">{asso.name}</a>')).toEqual([]);
      expect(show('<Avatar id={asso.id} name={asso.name} />')).toEqual([]);
      expect(show('<p>{nameOf(row.id)}</p>')).toEqual([]);
      expect(show('{#each rows as row (row.id)}<li>{row.label}</li>{/each}')).toEqual([]);
      expect(show('<option value={p.id}>{p.name}</option>')).toEqual([]);
    });
  });
});
