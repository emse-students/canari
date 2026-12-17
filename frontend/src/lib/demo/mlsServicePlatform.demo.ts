import type { IMlsService } from '$lib/mls-client';
import { DemoMlsService } from './DemoMlsService';

/**
 * THE DEMO BUILD'S MLS PLATFORM (`bun run demo`). `demoBuild()` in `demo/vitePlugin.js` resolves
 * `$lib/mlsServicePlatform` to this file, exactly as it resolves the native build to
 * `mlsServicePlatform.native`: the choice is made when the bundle is BUILT, so no production bundle
 * contains it and no runtime switch can select it.
 */
export const MLS_PLATFORM = 'canari-mls-platform:demo';

/** The fictional MLS service: no keys, no crypto, no server. */
export const MlsService: new () => IMlsService = DemoMlsService as unknown as new () => IMlsService;
export type { IMlsService } from '$lib/mls-client';
