import { describe, expect, it } from 'vitest';
import {
  desktopInstallerOffer,
  desktopOsFromUserAgent,
  installerFor,
  type OfferFacts,
} from './desktopInstaller';
import { DESKTOP_APP_PROMO_COMPILED } from '$lib/features';

const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 6a) AppleWebKit/537.36 Chrome/131 Mobile';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';

const on: OfferFacts = { compiled: true, inNativeApp: false, wide: true, userAgent: WIN };

describe('the flag', () => {
  it('ships OFF until the updater reading passes (owner, 2026-12-30)', () => {
    expect(DESKTOP_APP_PROMO_COMPILED).toBe(false);
  });
});

describe('desktopOsFromUserAgent', () => {
  it('names the three desktop systems', () => {
    expect(desktopOsFromUserAgent(WIN)).toBe('windows');
    expect(desktopOsFromUserAgent(MAC)).toBe('macos');
    expect(desktopOsFromUserAgent(LINUX)).toBe('linux');
  });
  it('never takes a phone for a Linux box (Android carries "Linux")', () => {
    expect(desktopOsFromUserAgent(ANDROID)).toBeNull();
    expect(desktopOsFromUserAgent(IPHONE)).toBeNull();
  });
  it('tells an iPad posing as a Mac by its touch points', () => {
    expect(desktopOsFromUserAgent(MAC, 5)).toBeNull();
    expect(desktopOsFromUserAgent(MAC, 0)).toBe('macos');
  });
});

describe('installerFor', () => {
  it('points at the version-less alias on the newest stable release', () => {
    expect(installerFor('windows').url).toBe(
      'https://github.com/emse-students/canari/releases/latest/download/Canari_windows.setup.exe'
    );
    expect(installerFor('macos').file).toBe('Canari_macos.dmg');
    expect(installerFor('linux').file).toBe('Canari_linux.AppImage');
  });
});

describe('desktopInstallerOffer', () => {
  it('offers the installer of the reader OS when every condition holds', () => {
    expect(desktopInstallerOffer(on)?.os).toBe('windows');
    expect(desktopInstallerOffer({ ...on, userAgent: MAC })?.os).toBe('macos');
  });
  it('offers nothing while the flag is off', () => {
    expect(desktopInstallerOffer({ ...on, compiled: false })).toBeNull();
  });
  it('offers nothing inside a native app', () => {
    expect(desktopInstallerOffer({ ...on, inNativeApp: true })).toBeNull();
  });
  it('offers nothing on a narrow screen', () => {
    expect(desktopInstallerOffer({ ...on, wide: false })).toBeNull();
  });
  it('offers nothing on a phone', () => {
    expect(desktopInstallerOffer({ ...on, userAgent: ANDROID })).toBeNull();
  });
});
