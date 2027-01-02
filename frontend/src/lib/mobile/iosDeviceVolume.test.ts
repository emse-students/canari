import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The iOS device-volume producer (docs/wiki/frontend/modules/video-player.md). Nothing compiles
 * `canari_ios.mm` on a workstation, and a KVO mistake only shows on a phone: a second registration
 * doubles every event, a removal of an observer never added throws. So the shape is pinned here.
 */
const here = dirname(fileURLToPath(import.meta.url));
const iosMm = readFileSync(
  resolve(here, '../../../src-tauri/gen/apple/Sources/canari/canari_ios.mm'),
  'utf8'
);

describe('iOS device volume observer (anti-regression)', () => {
  it('registers the KVO only behind its flag, and removes it only behind the same flag', () => {
    expect(iosMm).toMatch(
      /if \(g_canariVolumeObserving\) \{\s*CanariPushDeviceVolume\(@"activation or page load"\);\s*return;\s*\}\s*\[\[AVAudioSession sharedInstance\] addObserver:g_canariVolumeHandler/
    );
    expect(iosMm).toMatch(
      /if \(!g_canariVolumeObserving \|\| g_canariVolumeHandler == nil\) \{\s*return;\s*\}\s*\[\[AVAudioSession sharedInstance\] removeObserver:/
    );
    expect(iosMm.match(/addObserver:g_canariVolumeHandler\s+forKeyPath/g)).toHaveLength(1);
    expect(iosMm.match(/\] removeObserver:g_canariVolumeHandler/g)).toHaveLength(1);
  });

  it('registers the page handler once, and stops the KVO when the app resigns', () => {
    expect(iosMm.match(/name:@"canariDeviceVolume"/g)).toHaveLength(1);
    expect(iosMm).toMatch(/if \(g_canariVolumeHandler == nil\) \{[^}]*addScriptMessageHandler/);
    const resign = iosMm.slice(iosMm.indexOf('static void CanariOnWillResignActive'));
    expect(resign.slice(0, resign.indexOf('\n}\n'))).toContain('CanariUnobserveDeviceVolume();');
    const active = iosMm.slice(iosMm.indexOf('static void CanariOnDidBecomeActive'));
    expect(active.slice(0, active.indexOf('\n}\n'))).toContain('CanariObserveDeviceVolume();');
  });

  it('pushes the initial value, hops to the main queue, and registers at page load too', () => {
    expect(iosMm).toMatch(/NSKeyValueObservingOptionNew \| NSKeyValueObservingOptionInitial/);
    expect(iosMm).toMatch(
      /isEqualToString:@"outputVolume"\]\) \{\s*[^\n]*\n\s*dispatch_async\(dispatch_get_main_queue\(\), \^\{\s*CanariPushDeviceVolume/
    );
    const load = iosMm.slice(iosMm.indexOf('@implementation CanariLoadObserver'));
    expect(load.slice(0, load.indexOf('\n@end'))).toContain('CanariObserveDeviceVolume();');
  });

  /** The body of one C function of the shell, from its signature to its closing brace. */
  const body = (signature: string) => {
    const from = iosMm.indexOf(signature);
    expect(from).toBeGreaterThan(-1);
    return iosMm.slice(from, iosMm.indexOf('\n}\n', from));
  };

  it('reads only over an AMBIENT session, activated once and off the main thread', () => {
    const push = body('static void CanariPushDeviceVolume');
    expect(push).toMatch(/if \(g_canariVolumeSessionActive\) \{\s*CanariSendDeviceVolume\(why\);/);
    expect(push).toMatch(
      /dispatch_async\(CanariVolumeQueue\(\), \^\{\s*NSString \*refusal = Canari/
    );
    expect(push).not.toContain('outputVolume');
    const activate = body('static NSString *CanariActivateVolumeSession');
    expect(activate).toContain('setCategory:AVAudioSessionCategoryAmbient');
    expect(activate).toContain('setActive:YES');
    // Ambient alone: any other category could silence another app or fight a call's.
    expect(iosMm.match(/setCategory:\w+/g)).toEqual(['setCategory:AVAudioSessionCategoryAmbient']);
    expect(iosMm).not.toContain('setMode:');
  });

  it('touches nothing in the background, under CallKit, or with a call at the ear', () => {
    const hold = body('static NSString *CanariVolumeSessionHold');
    expect(hold).toContain('!g_isInForeground');
    expect(hold).toContain('g_canariCallAtEar');
    expect(hold).toContain('g_canariCallObserver.calls');
    const push = body('static void CanariPushDeviceVolume');
    expect(push.indexOf('CanariVolumeSessionHold()')).toBeLessThan(push.indexOf('dispatch_async'));
    // Asked again once the activation answers: an overtaken one neither sends nor accuses.
    expect(push).toMatch(/heldSince != nil \|\| epoch != g_canariVolumeSessionEpoch/);
    expect(push.indexOf('overtaken')).toBeLessThan(push.indexOf('ERROR device volume unreadable'));
  });

  it('forgets the activation at every event that can take the session', () => {
    expect(body('static void CanariUnobserveDeviceVolume')).toContain('CanariForgetVolumeSession');
    expect(iosMm).toContain('AVAudioSessionInterruptionNotification');
    expect(iosMm).toContain('AVAudioSessionMediaServicesWereResetNotification');
    expect(iosMm).toContain('callChanged:(CXCall *)call {\n  CanariForgetVolumeSession');
    expect(iosMm).toContain('CanariReleaseVolumeSession(@"a call is at the ear"');
    expect(iosMm.match(/setActive:NO/g)).toHaveLength(1);
  });

  it('sends nothing, and accuses, when the session cannot be activated', () => {
    const activate = body('static NSString *CanariActivateVolumeSession');
    expect(activate).toContain('ambient category refused');
    expect(activate).toContain('audio session not activated');
    expect(body('static void CanariPushDeviceVolume')).toMatch(
      /if \(refusal != nil\) \{\s*NSLog\(@"\[CanariIOS\] ERROR device volume unreadable[^\n]*\n\s*return;/
    );
  });
});
