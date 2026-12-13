import { currentUpdatePlatform } from './appVersion';

/**
 * Every label `clientPlatformLabel` can produce. core-service accepts only these in a client-anomaly
 * report; `libs/contracts/client-platforms.json` is the shared copy, asserted equal by both specs.
 */
export const CLIENT_PLATFORM_LABELS = ['android-app', 'ios-app', 'desktop-app', 'web'] as const;

/** One build label. */
export type ClientPlatformLabel = (typeof CLIENT_PLATFORM_LABELS)[number];

/** Which build this is, in the words a reader of a report needs - never the device model. */
export function clientPlatformLabel(): ClientPlatformLabel {
  const p = currentUpdatePlatform();
  if (p.android) return 'android-app';
  if (p.ios) return 'ios-app';
  return p.native ? 'desktop-app' : 'web';
}
