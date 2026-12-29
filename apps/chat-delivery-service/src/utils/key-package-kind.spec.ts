/// <reference types="jest" />

import {
  CURRENT,
  CURRENT_FALLBACK,
  LEGACY,
  LEGACY_FALLBACK,
} from '../testing/key-package-fixtures';
import {
  CONVERSATION_KIND_EXTENSION_TYPE,
  classifyKeyPackageKind,
  leafExtensionTypes,
  mayServeKeyPackage,
  readKeyPackageKindFilter,
} from './key-package-kind';

describe('key-package-kind - what a leaf says about the conversation kind', () => {
  it('pins the extension type to the private value the clients use', () => {
    expect(CONVERSATION_KIND_EXTENSION_TYPE).toBe(0xf1ca);
  });

  it('a current one-time package and a current fallback list the type', () => {
    expect(classifyKeyPackageKind(CURRENT)).toBe('lists');
    expect(classifyKeyPackageKind(CURRENT_FALLBACK)).toBe('lists');
  });

  it('a pre-phase-1 package lacks it, one-time and fallback alike', () => {
    expect(classifyKeyPackageKind(LEGACY)).toBe('lacks');
    expect(classifyKeyPackageKind(LEGACY_FALLBACK)).toBe('lacks');
  });

  it('keeps the last-resort type next to it on a fallback', () => {
    expect(leafExtensionTypes(Buffer.from(CURRENT_FALLBACK, 'base64'))).toContain(10);
  });

  it('never reads an unreadable package as one that lists the type', () => {
    expect(classifyKeyPackageKind('')).toBe('unreadable');
    expect(classifyKeyPackageKind('AAEA')).toBe('unreadable');
    expect(classifyKeyPackageKind(CURRENT.slice(0, 120))).toBe('unreadable');
  });
});

describe('key-package-kind - the filter serves what a marked group can add', () => {
  it('OFF serves everything and does not even parse', () => {
    expect(mayServeKeyPackage(LEGACY, false)).toBe('serve');
    expect(mayServeKeyPackage('not a package', false)).toBe('serve');
  });

  it('ON serves a package listing the type and holds back the others, naming why', () => {
    expect(mayServeKeyPackage(CURRENT, true)).toBe('serve');
    expect(mayServeKeyPackage(LEGACY, true)).toBe('lacks');
    expect(mayServeKeyPackage('AAEA', true)).toBe('unreadable');
  });
});

describe('readKeyPackageKindFilter', () => {
  const logger = { log: jest.fn() };

  it('is OFF when unset, empty or false', () => {
    expect(readKeyPackageKindFilter(undefined, logger)).toBe(false);
    expect(readKeyPackageKindFilter('', logger)).toBe(false);
    expect(readKeyPackageKindFilter('false', logger)).toBe(false);
  });

  it('is ON only for true, and says which at boot', () => {
    logger.log.mockClear();
    expect(readKeyPackageKindFilter(' true ', logger)).toBe(true);
    expect(logger.log).toHaveBeenCalledWith(
      expect.stringContaining('KEY_PACKAGE_KIND_FILTER=true')
    );
  });

  it('refuses to boot on a value it cannot read, never reading it as open or closed', () => {
    expect(() => readKeyPackageKindFilter('yes', logger)).toThrow(/KEY_PACKAGE_KIND_FILTER/);
    expect(() => readKeyPackageKindFilter('1', logger)).toThrow(/KEY_PACKAGE_KIND_FILTER/);
  });
});
