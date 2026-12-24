import { appVersionAtLeast } from './app-version';

describe('appVersionAtLeast', () => {
  it('compares the three numbers, not the strings', () => {
    expect(appVersionAtLeast('1.5.4', '1.5.4')).toBe(true);
    expect(appVersionAtLeast('1.10.0', '1.5.4')).toBe(true);
    expect(appVersionAtLeast('1.5.3', '1.5.4')).toBe(false);
    expect(appVersionAtLeast('0.99.99', '1.5.4')).toBe(false);
  });

  it('ignores a pre-release suffix', () => {
    expect(appVersionAtLeast('1.5.4-alpha.2', '1.5.4')).toBe(true);
    expect(appVersionAtLeast('1.5.3-alpha.9', '1.5.4')).toBe(false);
  });

  it('holds the semver order only when asked: a pre-release is below its own x.y.z', () => {
    const strict = { strictPreRelease: true };
    expect(appVersionAtLeast('1.12.3-alpha.1', '1.12.3', strict)).toBe(false);
    expect(appVersionAtLeast('1.12.3', '1.12.3', strict)).toBe(true);
    expect(appVersionAtLeast('1.12.4-alpha.1', '1.12.3', strict)).toBe(true);
    expect(appVersionAtLeast('1.12.3+build5', '1.12.3', strict)).toBe(true);
    expect(appVersionAtLeast('1.12.3-alpha.2', '1.12.3-alpha.1', strict)).toBe(true);
    expect(appVersionAtLeast(null, '1.12.3', strict)).toBeNull();
    // The default is unchanged for every other caller.
    expect(appVersionAtLeast('1.12.3-alpha.1', '1.12.3')).toBe(true);
  });

  it('answers null when the build is unknown or unreadable', () => {
    expect(appVersionAtLeast(null, '1.5.4')).toBeNull();
    expect(appVersionAtLeast(undefined, '1.5.4')).toBeNull();
    expect(appVersionAtLeast('abc', '1.5.4')).toBeNull();
  });
});
