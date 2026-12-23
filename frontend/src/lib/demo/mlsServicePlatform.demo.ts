import type { IMlsService } from '$lib/mls-client';
import type { MlsServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment';
import { DemoMlsService } from './DemoMlsService';

/**
 * THE DEMO BUILD'S MLS PLATFORM (`bun run demo`). `demoBuild()` in `demo/vitePlugin.js` resolves
 * `$lib/mlsServicePlatform` to this file, exactly as it resolves the native build to
 * `mlsServicePlatform.native`: the choice is made when the bundle is BUILT, so no production bundle
 * contains it and no runtime switch can select it.
 */
export const MLS_PLATFORM = 'canari-mls-platform:demo';

/** The fictional MLS service: no keys, no crypto, no server. */
export const MlsService: new (environment: MlsServiceEnvironment) => IMlsService =
  DemoMlsService as unknown as new (environment: MlsServiceEnvironment) => IMlsService;
export type { IMlsService } from '$lib/mls-client';
