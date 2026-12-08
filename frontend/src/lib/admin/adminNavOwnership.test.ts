/**
 * THE ADMIN LAYOUT'S BREADCRUMB IS THE ONLY NAVIGATION BAR OF AN ADMIN PAGE (owner, 2026-12-08: the
 * person page stacked three). A `PageHeader` under `routes/admin` that passes `backHref` or `crumbs`
 * draws a SECOND bar below the layout's, so this fails on it; the layout's `adminTrail` is the one
 * place a path is declared.
 */
import { describe, expect, it } from 'vitest';
import { svelteSources } from '../styles/markupTree';
import { withoutComments } from '../styles/markupSources';

const PAGE_HEADER = /<PageHeader\b[^>]*?(?:\bbackHref\b|\bcrumbs\b)/s;

describe('admin pages draw no navigation bar of their own', () => {
  const files = svelteSources('src/routes/admin');

  it('reads the admin routes', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it('no PageHeader under routes/admin passes backHref or crumbs', () => {
    const offenders = files
      .filter((f) => PAGE_HEADER.test(withoutComments(f.text)))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('the guard catches a header that does', () => {
    expect(PAGE_HEADER.test('<PageHeader title="x" backHref="/admin/people" />')).toBe(true);
    expect(PAGE_HEADER.test('<PageHeader title="x" subtitle="y" />')).toBe(false);
  });
});
