import { currentUpdatePlatform } from './appVersion';

/** Which build this is, in the words a reader of a report needs - never the device model. */
export function clientPlatformLabel(): string {
  const p = currentUpdatePlatform();
  if (p.android) return 'android-app';
  if (p.ios) return 'ios-app';
  return p.native ? 'desktop-app' : 'web';
}
