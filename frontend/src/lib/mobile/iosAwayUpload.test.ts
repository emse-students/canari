import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The iOS shell of an upload left with the phone (`CanariAwayUpload.mm`) is three things: the file,
 * its hook on the app delegate and its registration on the WebView. Nothing compiles them on a
 * workstation, and losing any one leaves the page resuming on return with no sign, so their shape is
 * pinned here. See docs/wiki/services/media-streaming-upload.md#ios-a-background-urlsession.
 */
const apple = resolve(dirname(fileURLToPath(import.meta.url)), '../../../src-tauri/gen/apple');
const source = (path: string) => readFileSync(resolve(apple, path), 'utf8');

describe('iOS away upload', () => {
  const shell = source('Sources/canari/CanariAwayUpload.mm');

  it('answers the page name that awayUpload.ts posts to, and is built into the app', () => {
    expect(shell).toContain('name:@"canariUpload"];');
    for (const method of ['part', 'done', 'cancel', 'cancelAll']) {
      expect(shell).toContain(`[method isEqualToString:@"${method}"]`);
    }
    expect(source('canari.xcodeproj/project.pbxproj')).toContain(
      'CanariAwayUpload.mm in Sources */,'
    );
  });

  it('is hooked on the app delegate before the delegate is set again', () => {
    const push = source('Sources/canari/canari_push.mm');
    const hook = push.indexOf('added = CanariAwayUploadInstallDelegateHook() || added;');
    expect(hook).toBeGreaterThanOrEqual(0);
    expect(push.indexOf('CanariReassignAppDelegate();', hook)).toBeGreaterThan(hook);
  });

  it('is started at bootstrap and registered with the other page handlers', () => {
    const app = source('Sources/canari/canari_ios.mm');
    expect(app).toMatch(/^  CanariAwayUploadStart\(\);$/m);
    expect(app).toMatch(/^  CanariAwayUploadObserve\(CanariFindWebView\(\)\);$/m);
  });

  it('sweeps at the first activation, never on the state of the launch', () => {
    expect(shell).toMatch(/dispatch_once\(&swept,[\s\S]{0,200}CanariAwaySweep\(\);/);
    expect(shell).not.toContain('UIApplicationStateBackground');
  });
});
