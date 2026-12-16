import { describe, expect, it } from 'vitest';
import { resolveHeaderBack } from './pageHeaderBack';

const labels = { generic: 'Retour', named: (label: string) => `Retour : ${label}` };
const crumbs = [
  { label: 'Parametres', href: '/settings' },
  { label: 'Securite', href: '/settings/security' },
];

describe('resolveHeaderBack', () => {
  it('has no arrow without a parent: a top-level page', () => {
    expect(resolveHeaderBack(undefined, undefined, undefined, labels)).toBeUndefined();
    expect(resolveHeaderBack(undefined, undefined, [crumbs[0]], labels)).toBeUndefined();
  });

  it('leads to the explicit parent, named generically when no label is given', () => {
    expect(resolveHeaderBack('/posts', undefined, undefined, labels)).toEqual({
      href: '/posts',
      label: 'Retour',
    });
    expect(resolveHeaderBack('/posts', 'Retour au fil', undefined, labels)?.label).toBe(
      'Retour au fil'
    );
  });

  it('leads to the previous crumb of a path', () => {
    expect(resolveHeaderBack(undefined, undefined, crumbs, labels)).toEqual({
      href: '/settings',
      label: 'Retour : Parametres',
    });
  });

  it('prefers the explicit parent over the path', () => {
    expect(resolveHeaderBack('/dashboard', undefined, crumbs, labels)?.href).toBe('/dashboard');
  });
});
