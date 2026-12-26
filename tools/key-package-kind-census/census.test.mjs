import { describe, expect, test } from 'bun:test';
import { census, classify, isZero, leafExtensionTypes } from './census.mjs';

// Real KeyPackages minted by mls-core (fictional user "fx"), taken from `generate_key_package`,
// `generate_last_resort_key_package` and `build_key_package_with(_, false)`, the pre-phase-1
// builder. Regenerate them if the KeyPackage wire shape ever changes: the parser must keep reading
// what the clients really publish.
const CURRENT = 'AAEAASCvxxjXZYdt8bLqxsIDuDzrzz5SqhYISP5Kjn4s/q5zRyAKBBBfwjFQHzdX9XZ+Y0ELylQrPNREYvMTrVPOlKmVOyCjNYrQKQgLrD51uMHs5RXiCm8ImVn2pTczyq+/4wGnywABB2Z4OmRldjECAAEGAAEAAgADAvHKAAIAAQEAAAAAay+mUAAAAABrnnJgAEBAcRaPtO15sKIkWUkntQCzV++KHzLcA7g5LFckC1i+/1I+XNiPHeB7U7RkhP3v5kNMAFj4zN8xflvyDGAysQcBBwBAQK1FrVKWefuudF3wH0M1vVYJmbQvd5xj2IASZfiEu/iaLQ3TL7UPBK9uRBXe/HumuKSdfw2O4MsgBjAB+xlNWw0=';
const CURRENT_FALLBACK = 'AAEAASBtK2sRw3XhYMKv8CpqE++C69Ed5rqCkDWLQh04h/Y3HiAr+a0h9Uq0CH6PrbDdTgLEvywdX6/r7tYe5Z5YqriJJiCjNYrQKQgLrD51uMHs5RXiCm8ImVn2pTczyq+/4wGnywABB2Z4OmRldjECAAEGAAEAAgADBPHKAAoAAgABAQAAAABrL6ZQAAAAAGuecmAAQEDv3uyJpUAV00ojQgavkODAfyt1io310+8FuxAjkwBC+yD4caQCe3zb4zNzuZddYK3GiCymAA0rf2GpWmbgTgEPAwAKAEBAeusWxhaHmdlh3s2SM8Axc5NSvp2KNa/utRn+rBTWMKOzErkkAIFRhokXa+LhYYR0DlOwch0XVHPUZk+Ls+Y9CQ==';
const LEGACY = 'AAEAASDXPyUX+88+gE5mBheKifA0jYxWRtyZb2OclAQ2i7oSAyAWeQ7gazRbr3BFcbJq5oHZU+kKg6iKIiqhK0IlM4PACiCjNYrQKQgLrD51uMHs5RXiCm8ImVn2pTczyq+/4wGnywABB2Z4OmRldjECAAEGAAEAAgADAAACAAEBAAAAAGsvplAAAAAAa55yYABAQKzvqGG6Pw56pL2/3BeYCXzvhP8FhEqTbbB1HR8HyLihT2oQf22c2hMKO+SXrA0WyLj+UHNjHMoCbXKw31SOfw4AQEBgsZLnKrUKnVS2MeP7RzpEBhQxfP3EW1hevZcqyBLPKSiBgueT2ANPWzaeiXPXH9mbROOS8GAVDD7kdzrK9u8O';
const LEGACY_FALLBACK = 'AAEAASCUhss97NMkBZAxTZtSJYOEDiYUcmob0Xz9DhQOwAW7WSD8lZmb0HErRgfE0553mxP+AZaMOUrckEL0VPoZH+kEdiCjNYrQKQgLrD51uMHs5RXiCm8ImVn2pTczyq+/4wGnywABB2Z4OmRldjECAAEGAAEAAgADAgAKAAIAAQEAAAAAay+mUAAAAABrnnJgAEBA0q2oQbx9MEPZKz7oHQVPb13AgCVgoDX5Pe4AdbqoH3z8NRPMz/0lx9RlUPmEVfxe3SBnM9OlLcltJYMMpkYRCwMACgBAQBI6vpCXea3T1FPNPLdfaJk5bvMo/sMgrSvWv91R4FVoE1cxXtpdezv+iHXMVql8a+38y9hN9nDjMByjUMhSCQ8=';

describe('classify', () => {
  test('a current one-time package and a current fallback list the type', () => {
    expect(classify(CURRENT)).toBe('lists');
    expect(classify(CURRENT_FALLBACK)).toBe('lists');
  });

  test('a pre-phase-1 package lacks it, one-time and fallback alike', () => {
    expect(classify(LEGACY)).toBe('lacks');
    expect(classify(LEGACY_FALLBACK)).toBe('lacks');
  });

  test('the fallback lists LastResort (type 10) next to the kind type', () => {
    expect(leafExtensionTypes(Buffer.from(CURRENT_FALLBACK, 'base64'))).toContain(10);
    expect(leafExtensionTypes(Buffer.from(LEGACY_FALLBACK, 'base64'))).toContain(10);
  });

  test('garbage and truncation are unreadable, never "lists"', () => {
    expect(classify('')).toBe('unreadable');
    expect(classify('AAEA')).toBe('unreadable');
    expect(classify(CURRENT.slice(0, 120))).toBe('unreadable');
  });
});

describe('census', () => {
  const row = (kind, b64) => `${kind}\t${b64}`;

  test('counts per kind and proves a zero only when nothing lacks or is unreadable', () => {
    const ok = census(
      [row('one_time', CURRENT), row('one_time', CURRENT), row('fallback', CURRENT_FALLBACK)].join('\n')
    );
    expect(ok.one_time).toEqual({ served: 2, lists: 2, lacks: 0, unreadable: 0 });
    expect(ok.fallback.served).toBe(1);
    expect(isZero(ok)).toBe(true);
  });

  test('one legacy row, wherever it sits, breaks the zero', () => {
    expect(isZero(census([row('one_time', CURRENT), row('one_time', LEGACY)].join('\n')))).toBe(false);
    expect(isZero(census([row('fallback', LEGACY_FALLBACK)].join('\n')))).toBe(false);
  });

  test('an unreadable or malformed line breaks the zero instead of hiding in it', () => {
    expect(isZero(census([row('one_time', CURRENT), row('one_time', 'zz')].join('\n')))).toBe(false);
    const m = census([row('one_time', CURRENT), 'nonsense line'].join('\n'));
    expect(m.malformed).toBe(1);
    expect(isZero(m)).toBe(false);
  });

  test('a census of nothing proves nothing', () => {
    expect(isZero(census('\n\n'))).toBe(false);
  });
});
