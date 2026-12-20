import { clientPlatform } from '$lib/utils/appVersion';
import { Log } from '$lib/utils/Log';

/**
 * WHAT THE PHONE APP'S TOP BAR (the status strip and `MobileHeader`, ONE surface) IS MADE OF - decided
 * HERE and nowhere else (owner, 2026-12-20: "verre floute si ca n'affecte pas les performances (a
 * tester sur les deux telephones), un seul bloc blanc sinon. iOS et Android peuvent etre differents").
 *
 * - `glass`: the shared frosted recipe (`.glass-surface`, the `--glass-chrome-*` tokens of `app.css`, the
 *   same ones as `.glass-chrome`), drawn over the section backdrop that now starts under the status bar.
 * - `solid`: one opaque block in the header's own surface colour, the backdrop hidden behind it.
 *
 * THE CHOICE IS A TABLE BY PLATFORM, NOT A RUNTIME PROBE: no timer, no frame-time sampling, no feature
 * guess. The bench readings (Mi 9T for Android, iPhone 12 for iOS; procedure in the pull request that
 * introduced this file and in `docs/wiki/frontend/section-backdrops.md`) decide each row. TO FLIP
 * ANDROID TO SOLID, CHANGE ITS ONE LINE BELOW. A `backdrop-filter` over a static layer is cheap on
 * paper; the Mi 9T measured the opposite over a PLAYING video (`videoGlass.ts`), which is why Android
 * is a row the bench can overturn. Everything that is not a native phone app (the website, a phone's
 * browser, the desktop) is `solid`: there is no status bar to merge with.
 */
export type TopBarSurface = 'glass' | 'solid';

/** The table. One line per native phone platform; flip a value, change nothing else. */
export const TOP_BAR_SURFACE: Readonly<Record<'ios' | 'android', TopBarSurface>> = {
  ios: 'glass',
  android: 'glass',
};

/** The decision itself, pure: a platform name (`clientPlatform()`) in, a surface out. */
export function decideTopBarSurface(platform: string): TopBarSurface {
  if (platform === 'ios' || platform === 'android') return TOP_BAR_SURFACE[platform];
  return 'solid';
}

let decided: TopBarSurface | null = null;

/** This device's answer, decided at the first call and the same for the rest of the run. */
export function topBarSurface(): TopBarSurface {
  if (decided === null) {
    const platform = clientPlatform();
    decided = decideTopBarSurface(platform);
    Log.d('TOPBAR', { platform, surface: decided });
  }
  return decided;
}
