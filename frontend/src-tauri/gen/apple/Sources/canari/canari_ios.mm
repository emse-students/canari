#import "canari_ios.h"
#import "canari_push.h"
#import "canari_rust_bridge.h"
#import "KeyboardMediaBridge.h"
#import "CanariAwayUpload.h"

#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <BackgroundTasks/BackgroundTasks.h>
#import <CallKit/CallKit.h>
#import <CoreMotion/CoreMotion.h>
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <UIKit/UIKit.h>
#import <UserNotifications/UserNotifications.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

static volatile bool g_isInForeground = false;

#if __has_include(<FirebaseCore/FirebaseCore.h>)
#import <FirebaseCore/FirebaseCore.h>
#endif

/// The install's native cache key (Rust `native_cache`, the only copy of the design): a random
/// 32-byte key sealing `graine_seeds.json` and the push cache at rest. Kept exactly like the device
/// key's background copy - a Keychain item `mls_bg_key_<alias>` shared with the notification
/// extension through the App Group access group, AfterFirstUnlockThisDeviceOnly, never synchronised
/// and never in a backup - so the extension and the app (through the keystore plugin's unattended
/// read) both find it. CREATED HERE AND NOWHERE ELSE: one creator, so one file is never sealed under
/// two keys. Created only on errSecItemNotFound; any other status (a locked device before its first
/// unlock) leaves everything as it is and says so. Android twin: NativeCacheKey.ensure.
static void CanariEnsureNativeCacheKey(void) {
  NSString *account = @"mls_bg_key_canari_native_cache_key";
  NSDictionary *probe = @{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : @"fr.emse.canari",
    (__bridge id)kSecAttrAccount : account,
    (__bridge id)kSecAttrAccessGroup : @"group.fr.emse.canari",
  };
  OSStatus found = SecItemCopyMatching((__bridge CFDictionaryRef)probe, nil);
  if (found == errSecSuccess) {
    NSLog(@"[CanariIOS] nativeCacheKey: present");
    return;
  }
  if (found != errSecItemNotFound) {
    NSLog(@"[CanariIOS] nativeCacheKey: ERROR Keychain unreadable (status=%d) - left as it is", (int)found);
    return;
  }
  NSMutableData *key = [NSMutableData dataWithLength:32];
  if (SecRandomCopyBytes(kSecRandomDefault, 32, key.mutableBytes) != errSecSuccess) {
    NSLog(@"[CanariIOS] nativeCacheKey: ERROR no random bytes - not created");
    return;
  }
  NSMutableDictionary *add = [probe mutableCopy];
  add[(__bridge id)kSecValueData] = key;
  add[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
  OSStatus status = SecItemAdd((__bridge CFDictionaryRef)add, nil);
  [key resetBytesInRange:NSMakeRange(0, key.length)];
  if (status == errSecSuccess) {
    NSLog(@"[CanariIOS] nativeCacheKey: created");
  } else if (status == errSecDuplicateItem) {
    NSLog(@"[CanariIOS] nativeCacheKey: present (created meanwhile)");
  } else {
    NSLog(@"[CanariIOS] nativeCacheKey: ERROR creation failed (status=%d) - the native caches stay unwritten", (int)status);
  }
}

static void CanariProcessPendingPushSecret(void) {
  NSString *secret = CanariRetrievePushSecret();
  if (secret != nil) {
    NSLog(@"[CanariIOS] processPendingPushSecret: Keychain ready");
  }
}

static void CanariCheckKeystoreHealth(void) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    return;
  }
  NSString *contextPath = [dir stringByAppendingPathComponent:@"push_context.json"];
  if (![[NSFileManager defaultManager] fileExistsAtPath:contextPath]) {
    return;
  }
  NSString *flagPath = [dir stringByAppendingPathComponent:@"keystore_ok.flag"];
  if (CanariRetrievePushSecret() != nil) {
    [@"ok" writeToFile:flagPath atomically:YES encoding:NSUTF8StringEncoding error:nil];
    NSLog(@"[CanariIOS] checkKeystoreHealth: Keychain healthy");
  } else {
    [[NSFileManager defaultManager] removeItemAtPath:flagPath error:nil];
    NSLog(@"[CanariIOS] checkKeystoreHealth: Keychain lost");
  }
}

static void CanariRequestNotificationPermission(void) {
  UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
  [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound |
                                             UNAuthorizationOptionBadge)
                        completionHandler:^(BOOL granted, NSError *_Nullable error) {
                          if (error != nil) {
                            NSLog(@"[CanariIOS] notification permission error: %@",
                                  CanariErrorReason(error));
                            return;
                          }
                          NSLog(@"[CanariIOS] notification permission granted=%d", granted);
                        }];
}

static void CanariSetupFirebaseIfAvailable(void) {
#if __has_include(<FirebaseCore/FirebaseCore.h>)
  NSString *plistPath =
      [[NSBundle mainBundle] pathForResource:@"GoogleService-Info" ofType:@"plist"];
  if (plistPath == nil) {
    NSLog(@"[CanariIOS] GoogleService-Info.plist missing - Firebase disabled");
    return;
  }
  [FIRApp configure];
  NSLog(@"[CanariIOS] Firebase initialised");
#else
  NSLog(@"[CanariIOS] Firebase SDK missing (pod install required for FCM push)");
#endif
}

static void CanariPublishSafeAreaInsets(void);
static void CanariPublishDynamicType(void);
static void CanariPublishReduceTransparency(void);
static void CanariPublishForeground(NSString *_Nullable opening);
static void CanariPublishActive(void);

/// Puts the WebView's own scroll view back inside its content whenever it has left it.
///
/// The app never scrolls the DOCUMENT: the shell is pinned to the viewport and every list scrolls
/// in its own element, so the WKWebView's scroll view has no range at all. WebKit still moves it
/// when the keyboard changes the geometry - revealing a focused field against a frame that
/// `CanariApplyKeyboardLayout` is shrinking at that moment - and nothing moves it back once the
/// content shrinks under it. Measured on an iPhone 12 (2026-10-01): with the keyboard up on the chat
/// list the scroll view sat ~56 pt off, INVISIBLE to the page (no `scroll` event, the rects
/// unchanged), so the header left the screen, the window's ground showed in the status strip, and
/// every native glass piece - placed at the page's rects - was off by that much.
///
/// Event-driven, never timed: this runs on every change of the offset AND of the content size (the
/// shrink is what strands the offset), and leaves the user's own gestures alone - a drag, its
/// deceleration and its bounce are UIKit's, which returns inside the range by itself. An offset
/// inside the range is never touched, so a page that does scroll scrolls as before.
///
/// THE RANGE IS THE CONTENT'S, NEVER WIDENED BY A BOTTOM INSET. The frame `CanariApplyKeyboardLayout`
/// sets is the keyboard's one inset, and nothing of the shell's insets the scroll view's bottom (the
/// page is edge to edge, `CanariApplyEdgeToEdge`). A bottom inset is WebKit's own keyboard inset, and a
/// range that carried it held the defect in place: iPhone 12, `1.8.0-alpha.6`, 2026-11-24, `keyboard
/// settled: native offset=301.0 content=543.0 bounds=543.0` - the document scrolled one keyboard up,
/// inside a range the inset had opened, the screen blank below a 195 px page and the native "+"
/// stranded mid-screen until the keyboard hid. Clamped to the content, that offset is put back on the
/// change that made it, and the line below names the inset that tried.
static void CanariClampDocumentScroll(UIScrollView *scrollView) {
  if (scrollView.tracking || scrollView.dragging || scrollView.decelerating) {
    return;
  }
  UIEdgeInsets inset = scrollView.adjustedContentInset;
  CGFloat minY = -inset.top;
  CGFloat maxY = MAX(minY, scrollView.contentSize.height - CGRectGetHeight(scrollView.bounds));
  CGFloat y = scrollView.contentOffset.y;
  if (y >= minY - 0.5 && y <= maxY + 0.5) {
    return;
  }
  CGFloat clamped = MIN(MAX(y, minY), maxY);
  NSLog(@"[CanariIOS] WebView scroll view off its content (y=%.1f, range %.1f..%.1f, inset bottom %.1f) "
        @"- put back to %.1f",
        y, minY, maxY, inset.bottom, clamped);  // log-safe: scroll view geometry in points, no content
  scrollView.contentOffset = CGPointMake(scrollView.contentOffset.x, clamped);
}

@interface CanariScrollRangeObserver : NSObject
@end
@implementation CanariScrollRangeObserver
- (void)observeValueForKeyPath:(NSString *)keyPath
                      ofObject:(id)object
                        change:(NSDictionary *)change
                       context:(void *)context {
  CanariClampDocumentScroll((UIScrollView *)object);
}
@end

/// Installs the observer above on the WebView's scroll view, once; the WebView only exists after
/// `start_app()`, so this is called from every activation like the other WebView setups.
static void CanariObserveDocumentScrollRange(void) {
  static CanariScrollRangeObserver *observer = nil;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil || observer != nil) {
    return;
  }
  observer = [CanariScrollRangeObserver new];
  [webView.scrollView addObserver:observer forKeyPath:@"contentOffset" options:0 context:NULL];
  [webView.scrollView addObserver:observer forKeyPath:@"contentSize" options:0 context:NULL];
  NSLog(@"[CanariIOS] watching the WebView scroll view's range");
}

/// THE SHELL IS THE ONE AUTHORITY OVER THE KEYBOARD'S ROOM: WebKit's own keyboard inset is detached from
/// the WebView, so the keyboard is taken off the page exactly once, by the frame `CanariApplyKeyboardLayout`
/// sets.
///
/// WKWebView observes `UIKeyboardWillShow` / `WillHide` / `WillChangeFrame` / `DidChangeFrame` itself and,
/// on each, insets and scrolls its own scroll view by the keyboard's overlap OF ITS FRAME AT THAT MOMENT.
/// The shell's rise is handed to the page first and the frame set only after the page's layout is on
/// screen (`CanariHandKeyboardRiseToPage`), so WebKit always measured the keyboard against the full-height
/// frame: a second keyboard inset of 301 pt on a WebView already 301 pt short. Measured on the iPhone 12,
/// `1.8.0-alpha.6`, 2026-11-24: on nearly every rise the document scrolled 301 pt (the native glass pieces
/// "compensating a document scroll: scrollY=301") until the clamp put it back, which is the native "+"
/// seen mid-screen over an unpainted page for ~300 ms; twice the inset stayed (`keyboard settled: native
/// offset=301.0 content=543.0 bounds=543.0`, an offset the clamp left alone, so its range carried the
/// inset) and the page read `keyboard open 602px`, `clientHeight 195`, blank until the keyboard hid. The
/// same 301 pt was seen on `v1.2.9-alpha.7` (`CanariReportSettledKeyboardGeometry`).
///
/// Removing an observer is public API (`removeObserver:name:object:`). WebKit registers these in
/// `-[WKWebView _registerForNotifications]` with `addObserver:self`, once, from
/// `_initializeWithConfiguration:`, and never again (the same since iOS 8), so they stay removed.
///
/// WEBKIT'S REVEAL OF THE FOCUSED FIELD GOES WITH THEM. Its `RevealFocusedElementDeferrer` waits for a
/// keyboard will-show that only `_keyboardWillShow:` fulfils (`UIKeyboardDidShow` is not in its set
/// while first-responder keyboard avoidance is on), so `_zoomToRevealFocusedElement` no longer runs.
/// The PAGE is the one reveal in this shell: `scrollFocusedFieldIntoView` (`keyboardViewport.svelte.ts`,
/// `pageRevealsField`), on every keyboard opening and every focus with the keyboard up, every field but
/// the composer, which sits on the keyboard by layout. One authority for the keyboard's room (this
/// frame), one for the reveal (the page). WebKit's `UIKeyboardDidShow` observer is left registered; it
/// reveals nothing any more and the rest observers below still come after it.
///
/// A WebView that already heard a keyboard before this ran keeps that inset for its life (its
/// will-hide, which would undo it, is gone too): an ERROR line, with the inset, says so.
///
/// IT RUNS ONLY ONCE THE PAGE IS EDGE TO EDGE, which `CanariPublishSafeAreaInsets` alone makes it (the
/// top inset's one owner, `iosTopInsetOwner.test.ts`). Before that UIKit adds the safe area to
/// `adjustedContentInset` - the 34 pt home-indicator strip - and the ERROR would accuse WebKit of
/// UIKit's inset. So the activation calls this AFTER the publish, and a keyboard change that would find
/// the page not yet edge to edge does not detach: it logs an ERROR (a keyboard before any publish, which
/// the launch, activation and load publishes make impossible) and leaves the detach to the next caller.
/// Once edge to edge the scroll view's bottom inset is WebKit's alone. Once per WebView.
static void CanariDetachWebKitKeyboardInset(WKWebView *webView) {
  static __weak WKWebView *detached = nil;
  if (webView == nil || webView == detached) {
    return;
  }
  if (webView.scrollView.contentInsetAdjustmentBehavior != UIScrollViewContentInsetAdjustmentNever) {
    NSLog(@"[CanariIOS] ERROR WebKit's keyboard inset NOT detached yet: the page is not edge to edge (no "
          @"safe-area publish has run), so its inset cannot be told from UIKit's - the next caller detaches");
    return;
  }
  detached = webView;
  NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
  [nc removeObserver:webView name:UIKeyboardWillShowNotification object:nil];
  [nc removeObserver:webView name:UIKeyboardWillHideNotification object:nil];
  [nc removeObserver:webView name:UIKeyboardWillChangeFrameNotification object:nil];
  [nc removeObserver:webView name:UIKeyboardDidChangeFrameNotification object:nil];
  CGFloat inset = webView.scrollView.adjustedContentInset.bottom;
  if (inset > 0.5) {
    NSLog(@"[CanariIOS] ERROR WebKit's own keyboard inset detached too late: the scroll view already "
          @"carries a bottom inset of %.1f, kept for the WebView's life",
          inset);
    return;
  }
  NSLog(@"[CanariIOS] WebKit's own keyboard inset detached: the shell's frame is the keyboard's one "
        @"inset (scroll view inset bottom %.1f)",
        inset);
}

/// One line per settled keyboard change: the scroll view's offset and range as UIKit holds them, beside
/// the document's scroll and viewport and the composer's top as the PAGE reads them.
///
/// A REPORT, NOT A REPAIR. iPhone 12, `v1.2.9-alpha.7`, 2026-10-17: in a DM whose last message is a
/// tall video, the keyboard's rise left every native glass piece one keyboard overlap (301 pt) above
/// its web twin - the "+" mid-thread, the header off the top of the screen - while the web layer was
/// drawn where it belongs. The salon, same keyboard, was right; and a later keyboard change in the same
/// DM (the emoji keyboard, 301 -> 388) put everything back. The native pieces are placed at the page's
/// `getBoundingClientRect()` (`nativeGlassPiece.svelte.ts`), so the page's coordinates and the screen
/// disagreed by exactly the overlap. Three causes fit that and the source cannot choose between them:
/// the page believes the document scrolled while UIKit's offset is 0 (`scrollY` 301, `offset` 0); the
/// document kept a range and the offset sits legally inside it (`content` - `bounds` = 301, which the
/// clamp above never touches); or the page laid the composer out at 186 itself (`composerTop` 186,
/// both scrolls 0). This line separates the three on the next build, from the bench's syslog alone,
/// since a store build's WebView cannot be inspected (docs/wiki/device-traps-ios.md).
///
/// THE THREAD'S HALF (iPhone 12, `1.7.3-alpha.4`, 2026-11-22): in a DM ending in portrait photos the
/// thread rose 176 pt while the composer rose 278, leaving the last photo 71 pt under the composer,
/// identically in three runs - and Android passes. Two causes fit and only the thread's own numbers
/// separate them: the pane is NOT at the end of its range (`threadTop` < `threadMax`: the bottom was
/// left - a flag that fell, or a scroll write the engine clamped), or it IS and the range itself ends
/// short of the padding (`threadTop` = `threadMax` with `lastRowBottom` past `composerTop`).
static void CanariReportSettledKeyboardGeometry(WKWebView *webView) {
  UIScrollView *scrollView = webView.scrollView;
  CGFloat offset = scrollView.contentOffset.y;
  CGFloat content = scrollView.contentSize.height;
  CGFloat bounds = CGRectGetHeight(scrollView.bounds);
  // A second keyboard inset shows here first (`CanariDetachWebKitKeyboardInset`): 0 with the shell alone.
  CGFloat inset = scrollView.adjustedContentInset.bottom;
  // The doubled inset of 2026-11-24 in its native form: an ERROR of its own, not only a number - ONCE
  // per WebView while it lasts. A WebView that heard a keyboard before the detach keeps its inset for
  // life ("detached too late"), and every later settle would say the same thing again.
  static __weak WKWebView *accusedInset = nil;
  if (inset > 0.5 && webView != accusedInset) {
    accusedInset = webView;
    NSLog(@"[CanariIOS] ERROR a second keyboard inset survives the settle: the scroll view's bottom inset "
          @"is %.1f with the frame already %.1f tall - the frame must be the keyboard's one inset",
          inset, bounds);
  } else if (inset <= 0.5 && webView == accusedInset) {
    accusedInset = nil;
    NSLog(@"[CanariIOS] the second keyboard inset is gone from the scroll view");
  }
  NSString *js =
      @"(function(){var s=document.scrollingElement,v=window.visualViewport,"
       "f=document.querySelector('.chat-composer-footer'),"
       "t=document.querySelector('.chat-messages-scroll'),"
       "rs=t?t.querySelectorAll('[id^=\"msg-\"]'):[],l=rs.length?rs[rs.length-1]:null;"
       "function r(n){return Math.round(n*10)/10}"
       "return 'scrollY='+r(window.scrollY)+' scrollHeight='+(s?r(s.scrollHeight):'none')+"
       "' innerHeight='+r(window.innerHeight)+' vvHeight='+(v?r(v.height):'none')+"
       "' vvOffsetTop='+(v?r(v.offsetTop):'none')+' vvPageTop='+(v?r(v.pageTop):'none')+"
       "' composerTop='+(f?r(f.getBoundingClientRect().top):'none')+"
       "' threadTop='+(t?r(t.scrollTop):'none')+"
       "' threadMax='+(t?r(t.scrollHeight-t.clientHeight):'none')+"
       "' threadPad='+(t?getComputedStyle(t).paddingBottom:'none')+"
       "' lastRowBottom='+(l?r(l.getBoundingClientRect().bottom):'none')})()";
  [webView evaluateJavaScript:js
            completionHandler:^(id result, NSError *error) {
              if (error != nil || ![result isKindOfClass:[NSString class]]) {
                NSLog(@"[CanariIOS] keyboard settled: native offset=%.1f content=%.1f bounds=%.1f "
                      @"inset bottom=%.1f | page geometry NOT read: %@",
                      offset, content, bounds, inset, CanariErrorReason(error));
                return;
              }
              NSLog(@"[CanariIOS] keyboard settled: native offset=%.1f content=%.1f bounds=%.1f "
                    @"inset bottom=%.1f | page %@",
                    offset, content, bounds, inset, result);
            }];
}

/// Shrinks the WebView to the space the soft keyboard leaves - the iOS peer of Android's
/// `MainActivity.applyKeyboardInsets`, taken for the same reason and with the same shape.
///
/// WKWebView is never resized for the keyboard: it keeps its full height and only the VISUAL
/// viewport shrinks. The web layer sees that and pins the app shell to the visible height
/// (`keyboardViewport.svelte.ts`), but the document is still full height, so a keyboard-tall empty
/// band opens below the shell - and the page, auto-scrolled by WebKit to reveal the focused field,
/// is scrolled straight onto it. That band is the large empty zone the composer sits above.
///
/// The fix is the one Android already took: move the LAYOUT viewport instead of papering over it
/// with a margin. Changing the WebView's frame changes `window.innerHeight` itself, so shell height
/// and document height agree again - and `computeSnapshot` then reports `layoutInsetBottom: 0`
/// with no web change at all, because that branch was already written for a native resize iOS
/// never performed.
///
/// It settles the safe area for free, which on Android needed a second mechanism: a WebView whose
/// bottom edge no longer reaches the home indicator is given `safeAreaInsets.bottom == 0` by
/// UIKit, so `env(safe-area-inset-bottom)` stops reserving a strip that is now behind the keyboard.
///
/// The target is recomputed from the superview's bounds on every event, so there is no remembered
/// "original frame" to restore and nothing that can drift out of step. `UIKeyboardWillChangeFrame`
/// alone covers appearing, disappearing, height changes (predictive bar, accessory views) and
/// interactive dismissal - on the way out the end frame is off-screen, the intersection is empty and
/// the overlap is zero. What is remembered is `g_keyboardChangeSeq`, so a late answer (a rise's proof,
/// a settle, an animation's completion) can tell a newer keyboard change has superseded it, and the
/// rise in flight, if any.
///
/// A RISE FROM NO KEYBOARD IS HANDED TO THE PAGE FIRST (`CanariHandKeyboardRiseToPage`), A FALL IS
/// RIDDEN BY THE PAGE (`CanariHandKeyboardFallToPage`); a height change while open still animates the
/// frame on the keyboard's own curve. Measured on the iPhone 12 (iOS 27.0.1, `1.6.11`, 2026-11-13,
/// docs/wiki/frontend/keyboard-and-send-motion.md): animating the frame on a rise drew the page one
/// keyboard overlap LOWER on the keyboard's first frame and slid it up BEHIND the keyboard, so the web
/// composer was hidden for four frames (~150 ms) while the native "+" already stood at its final place;
/// on a fall the page was full height at once and the keyboard slid off over the composer. Messenger,
/// on the same phone, has its composer above the keyboard on every frame of a rise and riding down on
/// the keys on a fall.
static NSUInteger g_keyboardChangeSeq = 0;

/// The rise waiting for the page's proof, if any: its sequence, its target and when it was asked. A
/// fall that lands meanwhile finds the frame still full height, so this - not the frame - is what tells
/// it there is a target to withdraw.
static BOOL g_keyboardRisePending = NO;
static NSUInteger g_keyboardRiseSeq = 0;
static CGRect g_keyboardRiseTarget;
static CFTimeInterval g_keyboardRiseAsked = 0;

/// The keyboard height under which the page never counts a keyboard as open - `keyboardOpenThresholdPx`
/// on iOS in `keyboardViewport.svelte.ts`, the same number (a test holds them equal). A hardware
/// keyboard's shortcut bar is under it, and its fall is not announced.
static const CGFloat kCanariKeyboardOpenThresholdPt = 100.0;

/// A rest the keyboard gave while a rise had not yet set the WebView's frame (`CanariTellPageKeyboardAtRest`):
/// told by the settle of that frame, once it is on screen.
static BOOL g_keyboardRestOwed = NO;

static void CanariTellPageKeyboardAtRest(void);

/// What follows every keyboard layout once it is in place: the scroll range, the safe area, the
/// one settled report - and the keyboard's rest, if it came before this frame.
///
/// The page is told the settled frame's height (`window.canariKeyboardSettled`,
/// `keyboardViewport.svelte.ts`): the shell's word it compares its layout viewport with, and the end
/// of any hand-off the page never saw its frame for. An overtaken change never reaches this, so the
/// word always belongs to the frame on screen.
static void CanariKeyboardLayoutSettled(WKWebView *webView) {
  CanariClampDocumentScroll(webView.scrollView);
  CanariPublishSafeAreaInsets();
  CanariReportSettledKeyboardGeometry(webView);
  NSString *settled = [NSString stringWithFormat:@"window.canariKeyboardSettled?.(%.2f)",
                                                  CGRectGetHeight(webView.frame)];
  [webView evaluateJavaScript:settled completionHandler:nil];
  if (g_keyboardRestOwed && !g_keyboardRisePending) {
    CanariTellPageKeyboardAtRest();
  }
}

/// Calls `then` once WebKit has put on screen every update pending NOW - the page's reaction to a
/// call that has returned, or to a resize that was just set: `takeSnapshotWithConfiguration:` with
/// `afterScreenUpdates`, which WebKit takes "after incorporating any pending screen updates", on a
/// 1 pt rect whose image is dropped (the public form of a WebView visual-state callback);
/// `_doAfterNextPresentationUpdate:` is the private one and is never used in a store build. `then`
/// receives the proof's own duration and its error, if any.
static void CanariAfterScreenUpdates(WKWebView *webView, void (^then)(double proofMs, NSError *error)) {
  CFTimeInterval started = CACurrentMediaTime();
  WKSnapshotConfiguration *proof = [WKSnapshotConfiguration new];
  proof.rect = CGRectMake(0, 0, 1, 1);
  proof.snapshotWidth = @1;
  proof.afterScreenUpdates = YES;
  [webView takeSnapshotWithConfiguration:proof
                       completionHandler:^(__unused UIImage *image, NSError *error) {
                         then((CACurrentMediaTime() - started) * 1000.0, error);
                       }];
}

/// Sets the WebView's frame with no animation, then settles once the page's reaction to the new size
/// is on screen. An animation still running on the frame (a height change) is removed first, so the
/// frame is the target from this instant; its completion then finds its sequence superseded and does
/// not settle a second time. The settle reads the page AFTER its resize handler ran: the report sees
/// the page's own layout, and the safe area is published after the page's CSS variables, never before.
static void CanariSnapKeyboardFrame(WKWebView *webView, CGRect target) {
  NSUInteger seq = g_keyboardChangeSeq;
  [webView.layer removeAllAnimations];
  [UIView performWithoutAnimation:^{
    webView.frame = target;
  }];
  CanariAfterScreenUpdates(webView, ^(__unused double proofMs, NSError *error) {
    if (seq != g_keyboardChangeSeq) {
      return;
    }
    if (error != nil) {
      NSLog(@"[CanariIOS] ERROR keyboard settle: the screen-update proof failed (%@)", CanariErrorReason(error));
    }
    CanariKeyboardLayoutSettled(webView);
  });
}

/// A keyboard SHOW or HIDE is under way: `UIKeyboardDidShow` / `UIKeyboardDidHide` will end it. Set by
/// `CanariApplyKeyboardLayout` for a rise or a fall, cleared by those two; a `UIKeyboardDidChangeFrame`
/// while it is set belongs to them (UIKit posts it BEFORE did-show, in the same turn).
static BOOL g_keyboardShowHidePending = NO;

/// Counts `UIKeyboardWillShow`s: a rest waiting for its proof belongs to the transition that was moving
/// when it was asked, and a will-show since then started a newer one (`CanariTellPageKeyboardShows`).
static NSUInteger g_keyboardShowSeq = 0;

/// Tells the page the keyboard has come to rest (`window.canariKeyboardAtRest`, `keyboardTransition.ts`):
/// the end of the keyboard transition during which the page may put back the thread pane WebKit moved
/// around the keyboard (docs/wiki/frontend/modules/chat-thread-scroll.md,
/// "Keyboard transitions").
///
/// IT RESTS ON THE KEYBOARD'S OWN FACTS: a show on `UIKeyboardDidShow`, a hide on `UIKeyboardDidHide`
/// (WebKit's reveal used to run from its did-show; since `CanariDetachWebKitKeyboardInset` it does not
/// run at all, and the page reveals its own fields);
/// `UIKeyboardDidChangeFrame` rests only a height change while the keyboard is open (no show or hide
/// pending), since UIKit posts it before did-show. The observers are registered once the WKWebView
/// exists (`CanariObserveKeyboardRest`), so they come after WebKit's own in the notification center's
/// delivery order and its `_keyboardDidShow:` has run when this does; the screen-update proof then
/// waits for the web process to render after it, so the page has measured any scroll the keyboard
/// caused before it hears the keyboard is at rest. A newer keyboard change supersedes it, silently: that one
/// rests on its own.
///
/// AND IT RESTS ONLY ONCE THE RISE HAS SET ITS FRAME. A keyboard that comes back with the app shows with
/// no animation: its did-show arrives while the rise is still waiting for the page's layout, BEFORE the
/// WebView is resized (iPhone 12, `1.8.0-alpha.6`, 5 returns of 11: the page rested 36 to 45 ms before
/// the thread pane's move and read that move as the reader's). Such a rest is OWED, and told by the
/// settle of the rise's frame (`CanariKeyboardLayoutSettled`), after its screen-update proof - two facts,
/// the keyboard's rest and the frame on screen, and never a clock.
static void CanariTellPageKeyboardAtRest(void) {
  if (g_keyboardRisePending) {
    g_keyboardRestOwed = YES;
    NSLog(@"[CanariIOS] keyboard at rest before rise #%lu set its frame - told once that frame is on "
          @"screen",
          (unsigned long)g_keyboardRiseSeq);
    return;
  }
  g_keyboardRestOwed = NO;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    return;
  }
  NSUInteger seq = g_keyboardChangeSeq;
  NSUInteger shows = g_keyboardShowSeq;
  CanariAfterScreenUpdates(webView, ^(__unused double proofMs, NSError *error) {
    // A newer change, or a newer will-show (which need not come with a frame change - the return of an
    // app with the keyboard up), started a transition this rest does not belong to: it must not end it.
    if (seq != g_keyboardChangeSeq || shows != g_keyboardShowSeq) {
      return;
    }
    if (error != nil) {
      NSLog(@"[CanariIOS] ERROR keyboard at rest: the screen-update proof failed (%@), telling the "
            @"page anyway",
            CanariErrorReason(error));
    }
    [webView evaluateJavaScript:@"window.canariKeyboardAtRest?.()" completionHandler:nil];
  });
}

/// Tells the page a keyboard is about to show (`window.canariKeyboardShows`, `keyboardTransition.ts`): the
/// START of a keyboard transition the page may not see in its own viewport. The case that needs it: an
/// app returning with the keyboard up (iPhone 12, `1.8.0-alpha.4`, 4 returns of 10 above the thread's
/// end) comes back at the WebView size it left with, so no resize reaches the page, while the pane was
/// still moved (on `alpha.4`, by WebKit's reveal, detached since; the transition stays the page's word
/// that a keyboard is moving, whatever moves the pane). UIKit pairs every
/// will-show with a did-show or, when the show is cancelled, a did-hide, and both rest the transition
/// (`CanariTellPageKeyboardAtRest`): it starts on a fact and ends on one, never on a clock. Sent at once,
/// with no proof, so it reaches the page before anything the show moves.
static void CanariTellPageKeyboardShows(void) {
  // Supersedes a rest still waiting for its proof (`CanariTellPageKeyboardAtRest`): that rest belongs to
  // the transition before this one. Its own counter, not the change counter, which a rise's own
  // proof also reads and a will-show must not cancel.
  g_keyboardShowSeq++;
  // A rest owed to the transition before is superseded the same way: this show's did-show rests it.
  g_keyboardRestOwed = NO;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    return;
  }
  [webView evaluateJavaScript:@"window.canariKeyboardShows?.()" completionHandler:nil];
}

/// Registers the observers that end a keyboard transition, ONCE and only once the WKWebView exists:
/// WebKit registered its own keyboard observers when it created the view, so these are delivered after
/// them (see `CanariTellPageKeyboardAtRest`). Called from the first keyboard change, whose did-show is
/// posted later than the will-change-frame that registers them.
static void CanariObserveKeyboardRest(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
    [nc addObserverForName:UIKeyboardWillShowNotification
                    object:nil
                     queue:nil
                usingBlock:^(__unused NSNotification *note) {
                  CanariTellPageKeyboardShows();
                }];
    [nc addObserverForName:UIKeyboardDidShowNotification
                    object:nil
                     queue:nil
                usingBlock:^(__unused NSNotification *note) {
                  g_keyboardShowHidePending = NO;
                  CanariTellPageKeyboardAtRest();
                }];
    [nc addObserverForName:UIKeyboardDidHideNotification
                    object:nil
                     queue:nil
                usingBlock:^(__unused NSNotification *note) {
                  g_keyboardShowHidePending = NO;
                  CanariTellPageKeyboardAtRest();
                }];
    [nc addObserverForName:UIKeyboardDidChangeFrameNotification
                    object:nil
                     queue:nil
                usingBlock:^(__unused NSNotification *note) {
                  // A show or a hide rests on its own did-show / did-hide, posted after this.
                  if (g_keyboardShowHidePending) {
                    return;
                  }
                  CanariTellPageKeyboardAtRest();
                }];
  });
}

/// Ends the rise in flight without its proof, saying why and how long it had waited - a rise that never
/// got its proof is not a slow one, and the two lines must not be confused.
static void CanariEndPendingRise(NSString *why) {
  if (!g_keyboardRisePending) {
    return;
  }
  g_keyboardRisePending = NO;
  NSLog(@"[CanariIOS] keyboard rise #%lu ended WITHOUT its proof after %.0f ms: %@",
        (unsigned long)g_keyboardRiseSeq, (CACurrentMediaTime() - g_keyboardRiseAsked) * 1000.0,
        why);
}

/// A KEYBOARD RISE, IN THE ORDER THAT SHOWS NO TRAILING FRAME, on the page contract Android also
/// announces to (`window.canariImeTarget`; Android no longer resizes its WebView at all since #3556 -
/// keyboard-and-send-motion.md).
///
/// 1. The page is told the keyboard's height (`window.canariImeTarget`, `keyboardViewport.svelte.ts`
///    + `imeTarget.ts`; a WKWebView CSS px is a point) and lays itself out for it, synchronously,
///    inside the still full-size WebView - so its composer stands above the keyboard.
/// 2. `CanariAfterScreenUpdates` is the PROOF that this layout is on screen.
/// 3. Only then is the frame set, without animation: the page already IS that picture, so the resize
///    changes nothing on screen (the strip it uncovers is the window's ground, the page's own
///    `--cn-bg`, and the keyboard is sliding over it).
///
/// The script's and the proof's durations are logged apart per rise: they say whether the proof costs
/// frames in which the keys are seen arriving under a composer that has not moved. A newer keyboard
/// change or a navigation (`CanariKeyboardNavigationObserver`) ends the rise, and its late answer does
/// nothing; a content process that dies fails both completions with an error, which is the ERROR line.
/// A page that does not take the target (not hydrated yet, an older bundle) missed the contract: an
/// ERROR line, and the frame is set at once.
static void CanariHandKeyboardRiseToPage(WKWebView *webView, CGRect target, CGFloat overlap) {
  NSUInteger seq = ++g_keyboardChangeSeq;
  g_keyboardRisePending = YES;
  g_keyboardRiseSeq = seq;
  g_keyboardRiseTarget = target;
  g_keyboardRiseAsked = CACurrentMediaTime();
  CFTimeInterval asked = g_keyboardRiseAsked;
  NSString *js = [NSString stringWithFormat:@"window.canariImeTarget?.(%.2f) === true", overlap];
  [webView evaluateJavaScript:js
            completionHandler:^(id result, NSError *error) {
              if (seq != g_keyboardChangeSeq || !g_keyboardRisePending) {
                return;
              }
              double scriptMs = (CACurrentMediaTime() - asked) * 1000.0;
              BOOL taken = [result isKindOfClass:[NSNumber class]] && [result boolValue];
              if (!taken) {
                g_keyboardRisePending = NO;
                NSLog(@"[CanariIOS] ERROR keyboard rise #%lu: the page did not take the target after "
                      @"%.0f ms (%@; page %@) - resizing now, its old frame may show cropped",
                      (unsigned long)seq, scriptMs, CanariErrorReason(error), result);
                CanariSnapKeyboardFrame(webView, target);
                return;
              }
              CanariAfterScreenUpdates(webView, ^(double proofMs, NSError *proofError) {
                if (seq != g_keyboardChangeSeq || !g_keyboardRisePending) {
                  return;
                }
                g_keyboardRisePending = NO;
                if (proofError != nil) {
                  NSLog(@"[CanariIOS] ERROR keyboard rise #%lu: the screen-update proof failed after "
                        @"%.0f ms (%@) - resizing anyway",
                        (unsigned long)seq, proofMs, CanariErrorReason(proofError));
                } else {
                  NSLog(@"[CanariIOS] keyboard rise #%lu: the page's keyboard layout is on screen "
                        @"after %.0f ms (script %.0f ms, proof %.0f ms) - webview height %.0f",
                        (unsigned long)seq, scriptMs + proofMs, scriptMs, proofMs,
                        target.size.height);
                }
                CanariSnapKeyboardFrame(webView, target);
              });
            }];
}

/// A KEYBOARD FALL, RIDDEN BY THE PAGE - Messenger iOS's close, where the composer and the thread go
/// down WITH the keys instead of the keys sliding off a page that is already full height.
///
/// The page is told first (`window.canariKeyboardFall`, `keyboardRide.ts`): it records where its
/// riding pieces stand, then the frame is set without animation. On the resize the page lays itself
/// out full height as before, and starts each piece that moved from where it stood, by its own move,
/// over the KEYBOARD'S OWN duration and curve, read here from the notification. The script reaches the
/// web process before the resize because both travel on the same connection in that order; the page
/// checks it all the same. Not announced at all - an ordinary fall, nothing logged as wrong - when
/// there is nothing to ride: an instant fall (duration 0), a keyboard shorter than the page's open
/// threshold (a hardware keyboard's shortcut bar), or a keyboard of another app (`IsLocal` false).
static void CanariHandKeyboardFallToPage(WKWebView *webView, CGRect target, NSNotification *note,
                                         CGFloat fromOverlap) {
  double durationMs = [note.userInfo[UIKeyboardAnimationDurationUserInfoKey] doubleValue] * 1000.0;
  unsigned long curve = [note.userInfo[UIKeyboardAnimationCurveUserInfoKey] unsignedLongValue];
  NSNumber *isLocal = note.userInfo[UIKeyboardIsLocalUserInfoKey];
  BOOL ridable = durationMs > 0 && fromOverlap >= kCanariKeyboardOpenThresholdPt &&
                 (isLocal == nil || isLocal.boolValue);
  if (ridable) {
    NSString *js = [NSString
        stringWithFormat:@"window.canariKeyboardFall?.({durationMs:%.0f,curve:%lu,fromPx:%.2f}) === true",
                         durationMs, curve, fromOverlap];
    [webView evaluateJavaScript:js
              completionHandler:^(id result, NSError *error) {
                BOOL taken = [result isKindOfClass:[NSNumber class]] && [result boolValue];
                NSLog(@"[CanariIOS] keyboard fall (%.0f ms, curve %lu): %@", durationMs, curve,
                      taken ? @"the page rides it"
                            : [NSString stringWithFormat:@"no ride (%@)", error ?: result]);
              }];
  }
  CanariSnapKeyboardFrame(webView, target);
}

/// The navigation fact that ends a rise in flight: the WebView's `URL` changes when a navigation
/// commits, and the page that was asked for the target is then not the page that would answer. wry
/// owns the WebView's navigation delegate, so the commit is read by KVO, as `loading` already is for
/// the safe area. The rise's frame is set at once; the new page lays itself out on its own resize.
/// It ALSO fires on a same-document navigation - SvelteKit's `pushState` on every route change - where
/// the page that answers is the one that was asked: ending the rise there is intended. A route change
/// while the keyboard rises re-lays the page out anyway, so the proof would vouch for a stale picture;
/// the early snap costs at most the trailing frames this hand-off removes, and only on that rare overlap.
@interface CanariKeyboardNavigationObserver : NSObject
@end
@implementation CanariKeyboardNavigationObserver
- (void)observeValueForKeyPath:(NSString *)keyPath
                      ofObject:(id)object
                        change:(NSDictionary<NSKeyValueChangeKey, id> *)change
                       context:(void *)context {
  if (!g_keyboardRisePending) {
    return;
  }
  WKWebView *webView = (WKWebView *)object;
  CGRect target = g_keyboardRiseTarget;
  CanariEndPendingRise(@"the page navigated");
  g_keyboardChangeSeq++;
  CanariSnapKeyboardFrame(webView, target);
}
@end

/// Installs the observer above on the WebView, once.
static void CanariObserveKeyboardNavigation(WKWebView *webView) {
  static CanariKeyboardNavigationObserver *observer = nil;
  if (observer != nil) {
    return;
  }
  observer = [CanariKeyboardNavigationObserver new];
  [webView addObserver:observer forKeyPath:@"URL" options:0 context:NULL];
}

static void CanariApplyKeyboardLayout(NSNotification *note) {
  WKWebView *webView = CanariFindWebView();
  UIView *parent = webView.superview;
  if (parent == nil) {
    // Before start_app() there is no WebView; the next keyboard event finds one.
    return;
  }
  CanariObserveKeyboardNavigation(webView);
  CanariObserveKeyboardRest();
  CanariDetachWebKitKeyboardInset(webView);

  CGRect keyboardEnd = [note.userInfo[UIKeyboardFrameEndUserInfoKey] CGRectValue];
  CGRect overlapRect =
      CGRectIntersection(parent.bounds, [parent convertRect:keyboardEnd fromView:nil]);
  CGFloat overlap = CGRectIsNull(overlapRect) ? 0.0 : CGRectGetHeight(overlapRect);

  CGRect target = parent.bounds;
  target.size.height -= overlap;
  CGFloat fromOverlap = MAX(0.0, CGRectGetHeight(parent.bounds) - CGRectGetHeight(webView.frame));
  BOOL rise = overlap > 0 && fromOverlap == 0;
  // A show or a hide: its did-show / did-hide, not a did-change-frame, says it is at rest.
  if (rise || (overlap == 0 && fromOverlap > 0)) {
    g_keyboardShowHidePending = YES;
  }
  if (rise) {
    // A second rise while one waits (the predictive bar arriving) replaces it.
    CanariEndPendingRise(@"a newer rise");
    NSLog(@"[CanariIOS] keyboard overlap=%.0f -> webview height %.0f, handed to the page first",
          overlap, target.size.height);
    CanariHandKeyboardRiseToPage(webView, target, overlap);
    return;
  }

  // Anything else ends a rise still waiting for the page - BEFORE the no-change test, because a fall
  // that lands while a rise is pending finds the frame still full height, already its target.
  // EVERY FALL WITHDRAWS THE PAGE'S TARGET (`imeTarget.ts` drops it on 0), a pending rise's or not: a
  // rise whose frame was set and taken away again before the page read it (a focus and a blur
  // coalesced into one resize) left a target the page never spent, and the page one keyboard short.
  BOOL riseWasPending = g_keyboardRisePending;
  CanariEndPendingRise(@"the keyboard changed again");
  g_keyboardChangeSeq++;
  if (overlap == 0 && (riseWasPending || fromOverlap > 0)) {
    [webView evaluateJavaScript:@"window.canariImeTarget?.(0)" completionHandler:nil];
  }
  if (CGRectEqualToRect(webView.frame, target)) {
    return;
  }
  NSLog(@"[CanariIOS] keyboard overlap=%.0f -> webview height %.0f", overlap, target.size.height);
  if (overlap == 0) {
    CanariHandKeyboardFallToPage(webView, target, note, fromOverlap);
    return;
  }
  NSUInteger seq = g_keyboardChangeSeq;
  NSNumber *duration = note.userInfo[UIKeyboardAnimationDurationUserInfoKey];
  NSNumber *curve = note.userInfo[UIKeyboardAnimationCurveUserInfoKey];
  // A height change while open (the emoji keyboard, the predictive bar): the frame rides the
  // keyboard's own curve, as before - not yet measured against Messenger. A completion overtaken by a
  // newer change settles nothing: that change settles its own.
  [UIView animateWithDuration:duration.doubleValue
                        delay:0
                      options:(UIViewAnimationOptions)(curve.unsignedIntegerValue << 16)
                   animations:^{
                     webView.frame = target;
                   }
                   completion:^(__unused BOOL finished) {
                     if (seq != g_keyboardChangeSeq) {
                       return;
                     }
                     CanariAfterScreenUpdates(webView, ^(__unused double proofMs, __unused NSError *e) {
                       if (seq == g_keyboardChangeSeq) {
                         CanariKeyboardLayoutSettled(webView);
                       }
                     });
                   }];
}

/// Makes the WKWebView transparent so the window's background shows through while SvelteKit
/// hydrates - the iOS peer of Android's `onWebViewCreate` / `Color.TRANSPARENT`
/// (docs/wiki/frontend/android-ios-parity.md#1.4). There is no iOS equivalent of
/// `onWebViewCreate`: wry creates the WKWebView inside `ffi::start_app()`, so - like the
/// keyboard media bridge above - this is applied lazily on the first `didBecomeActive` rather
/// than at creation time. Idempotent, so re-applying on every activation costs nothing.
static void CanariApplyWebViewTransparency(void) {
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    return;
  }
  webView.opaque = NO;
  webView.backgroundColor = [UIColor clearColor];
  webView.scrollView.backgroundColor = [UIColor clearColor];
}

/// Makes the page draw edge to edge, UNDER the status bar - what Android already does and what
/// `Info.plist` has declared since 2026-08-28 (docs/wiki/frontend/android-ios-parity.md#1.1).
///
/// By default UIKit insets the WKWebView's scroll view by the status bar, so the page stopped 47 pt
/// below the top and the strip above it showed the window's black: a black bar over a light app
/// (user, 2026-09-30: "je veux une experience belle et immersive"). `.never` lets the page reach the
/// top, and the inset it then owes the layout is published as `--safe-area-inset-top` beside the
/// bottom one (WebKit reports `env(safe-area-inset-*)` as 0 here, so nothing else can tell the page).
/// Measured on its own this was a defect - the page drew under the clock with no inset to avoid it -
/// which is why the two halves ship together and the top consumers read the variable, not env().
///
/// THE TWO HALVES HAVE ONE CALLER, `CanariPublishSafeAreaInsets`, which runs this before it measures
/// (bench iPhone 12, 1.7.0-alpha.12, 2026-11-18: a white band of 47 pt above the header). The
/// safe-area hook publishes at LAUNCH, before `didBecomeActive` - syslog: `top 47 pt` published at
/// 09.133, activation at 09.364 - and this used to run at activation only. Between the two the page
/// padded 47 pt while UIKit still inset the scroll view by 47 pt: the status bar counted twice. A
/// launch that does not become active at once (under a system alert, in the background) kept that
/// state on screen, and the old activation-time switch left UIKit's offset (-47) stranded: it ran
/// before the scroll-range observer was installed, and a document that never scrolls never fired it
/// again. Idempotent: a WebView already edge to edge is left alone.
static void CanariApplyEdgeToEdge(WKWebView *webView) {
  UIScrollView *scrollView = webView.scrollView;
  if (scrollView.contentInsetAdjustmentBehavior == UIScrollViewContentInsetAdjustmentNever) {
    return;
  }
  CGFloat before = scrollView.contentOffset.y;
  scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
  // The offset UIKit set for the old inset (-47 pt) is put on the new top HERE, as part of the
  // switch: left to `CanariClampDocumentScroll` it would read as a stranding defect on every launch.
  CGFloat top = -scrollView.adjustedContentInset.top;
  if (!scrollView.tracking && !scrollView.dragging && !scrollView.decelerating && before < top) {
    scrollView.contentOffset = CGPointMake(scrollView.contentOffset.x, top);
  }
  NSLog(@"[CanariIOS] WebView made edge to edge: UIKit's scroll view inset withdrawn (top now %.0f pt), "
        @"offset %.1f -> %.1f",
        scrollView.adjustedContentInset.top, before, scrollView.contentOffset.y);
}

/// Makes the system chrome follow the APP's theme, not the phone's. The status bar is
/// `UIStatusBarStyleDefault` (Info.plist), which picks dark or light content from the window's
/// trait collection - so with the page now behind it, a light Canari on a dark-mode phone would show
/// a white clock on a pale header. Overriding the window's interface style also themes the keyboard,
/// the native tab bar and every alert, which is wanted. `theme` is `"dark"` or `"light"`, the value of
/// `html[data-theme]`; anything else is logged and ignored.
static void CanariApplyTheme(NSString *theme) {
  WKWebView *webView = CanariFindWebView();
  UIWindow *window = webView.window;
  if (window == nil) {
    return;
  }
  UIUserInterfaceStyle style;
  if ([theme isEqualToString:@"dark"]) {
    style = UIUserInterfaceStyleDark;
  } else if ([theme isEqualToString:@"light"]) {
    style = UIUserInterfaceStyleLight;
  } else {
    NSLog(@"[CanariIOS] theme ignored, unknown value: %@", theme);
    return;
  }
  if (window.overrideUserInterfaceStyle != style) {
    window.overrideUserInterfaceStyle = style;
    NSLog(@"[CanariIOS] interface style follows the app theme: %@", theme);
  }
  // THE WINDOW'S OWN GROUND, in the app's: it shows wherever the WebView is not - the band between a
  // keyboard-shrunk page and the keyboard, and the keyboard's rounded top corners (user, 2026-09-30:
  // "la barre noire au dessus [du clavier] avec le coin"). These are `app.html`'s two literals.
  UIColor *ground = style == UIUserInterfaceStyleDark
                        ? [UIColor blackColor]
                        : [UIColor colorWithRed:240.0 / 255.0 green:242.0 / 255.0 blue:245.0 / 255.0 alpha:1.0];
  window.backgroundColor = ground;
  window.rootViewController.view.backgroundColor = ground;
}

/// The page tells native its theme through `webkit.messageHandlers.canariTheme.postMessage(...)`
/// (`themeStore.svelte.ts`), at startup and at every change.
@interface CanariThemeHandler : NSObject <WKScriptMessageHandler>
@end
@implementation CanariThemeHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
  CanariApplyTheme([message.body isKindOfClass:[NSString class]] ? message.body : @"");
}
@end

static void CanariObserveTheme(void) {
  static CanariThemeHandler *handler = nil;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil || handler != nil) {
    return;
  }
  handler = [CanariThemeHandler new];
  [webView.configuration.userContentController addScriptMessageHandler:handler name:@"canariTheme"];
  NSLog(@"[CanariIOS] listening for the app theme");
}

/// THE DEVICE VOLUME, for the video speaker (backlog video-sound-sync-and-playback). The page shows a
/// phone at volume 0 as a muted speaker without touching the reader's stored choice, so it needs the
/// hardware volume: `AVAudioSession.outputVolume`, observed by KVO, pushed as the
/// `canari-device-volume` event (`detail {volume}`, a fraction; `deviceVolumeBridge.ts`, the same
/// event Android's `DeviceVolumeWatch` sends). The page also PULLS at attach, through
/// `webkit.messageHandlers.canariDeviceVolume.postMessage('pull')`, so the order of shell and page
/// never matters (a cold start at volume 0 would otherwise wait for a key press).
///
/// `outputVolume` IS ONLY WORTH READING OVER AN ACTIVE SESSION OF THIS PROCESS. WKWebView plays in
/// WebKit's own processes with their own audio session, so nothing ever activated this one: on the
/// iPhone the value stayed 0 at a real volume of 0.25 and the KVO never fired (reading of
/// 2027-01-02). So it is activated as AMBIENT, which by definition mixes with other audio: it
/// interrupts nothing and takes no route, and this process plays no sound of its own.
///
/// ONCE PER STRETCH, OFF THE MAIN THREAD: `setActive:` blocks its caller and the page pulls on every
/// media play, so the activation runs on a serial queue and is remembered until something takes the
/// session away (resign active, an interruption, a media services reset, CallKit, a call at the ear).
/// The two statics below are MAIN THREAD ONLY; the epoch makes an activation that was overtaken by
/// one of those events count for nothing.
static BOOL g_canariVolumeSessionActive = NO;
static NSUInteger g_canariVolumeSessionEpoch = 0;
/// The page's call holds the sensor (`CanariProximityHandler`): the route is then read exactly as it
/// was before this session existed, and this session stays released.
static BOOL g_canariCallAtEar = NO;
static CXCallObserver *g_canariCallObserver = nil;

static dispatch_queue_t CanariVolumeQueue(void) {
  static dispatch_queue_t queue;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    queue = dispatch_queue_create("fr.emse.canari.device-volume", DISPATCH_QUEUE_SERIAL);
  });
  return queue;
}

/// Why the session must not be touched now, or nil. Each is a known fact, never a refusal provoked.
static NSString *CanariVolumeSessionHold(void) {
  if (!g_isInForeground) {
    return @"the app is not active";
  }
  if (g_canariCallAtEar) {
    return @"a call is at the ear";
  }
  for (CXCall *call in g_canariCallObserver.calls) {
    if (!call.hasEnded) {
      return @"CallKit holds a call";
    }
  }
  return nil;
}

/// Marks the session as no longer ours: the next read activates it again.
static void CanariForgetVolumeSession(NSString *why) {
  g_canariVolumeSessionEpoch++;
  if (g_canariVolumeSessionActive) {
    NSLog(@"[CanariIOS] volume session to be activated again: %@", why);  // log-safe: a fixed caller label, no content
  }
  g_canariVolumeSessionActive = NO;
}

/// Blocking: on `CanariVolumeQueue` only. Nil when active, else what the OS refused.
static NSString *CanariActivateVolumeSession(void) {
  AVAudioSession *session = [AVAudioSession sharedInstance];
  NSError *error = nil;
  if (![session.category isEqualToString:AVAudioSessionCategoryAmbient] &&
      ![session setCategory:AVAudioSessionCategoryAmbient error:&error]) {
    return [NSString stringWithFormat:@"ambient category refused: %@", CanariErrorReason(error)];
  }
  if (![session setActive:YES error:&error]) {
    return [NSString stringWithFormat:@"audio session not activated: %@", CanariErrorReason(error)];
  }
  return nil;
}

/// Reads and sends. Only over an activated session: anything else is unknown, never sent as 0.
static void CanariSendDeviceVolume(NSString *why) {
  float volume = [AVAudioSession sharedInstance].outputVolume;
  if (!isfinite(volume) || volume < 0.0f || volume > 1.0f) {
    NSLog(@"[CanariIOS] ERROR device volume unreadable (%f) on %@ - not sent", volume, why);  // log-safe: a float in [0,1] read from the audio session and a fixed caller label, no content
    return;
  }
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    NSLog(@"[CanariIOS] device volume %f on %@ with no WebView - dropped", volume, why);  // log-safe: a float in [0,1] read from the audio session and a fixed caller label, no content
    return;
  }
  NSLog(@"[CanariIOS] device volume %f sent (%@)", volume, why);  // log-safe: a float in [0,1] read from the audio session and a fixed caller label, no content
  NSString *js = [NSString
      stringWithFormat:@"window.dispatchEvent(new CustomEvent('canari-device-volume',{detail:{volume:%f}}));",
                       volume];
  [webView evaluateJavaScript:js
            completionHandler:^(__unused id result, NSError *error) {
              if (error != nil) {
                NSLog(@"[CanariIOS] ERROR device volume not delivered to the page: %@", CanariErrorReason(error));
              }
            }];
}

/// Main thread. A held session (see `CanariVolumeSessionHold`) is said and nothing is read.
static void CanariPushDeviceVolume(NSString *why) {
  NSString *hold = CanariVolumeSessionHold();
  if (hold != nil) {
    NSLog(@"[CanariIOS] device volume not read on %@: %@", why, hold);  // log-safe: two fixed labels, no content
    return;
  }
  if (g_canariVolumeSessionActive) {
    CanariSendDeviceVolume(why);
    return;
  }
  NSUInteger epoch = g_canariVolumeSessionEpoch;
  dispatch_async(CanariVolumeQueue(), ^{
    NSString *refusal = CanariActivateVolumeSession();
    dispatch_async(dispatch_get_main_queue(), ^{
      NSString *heldSince = CanariVolumeSessionHold();
      if (heldSince != nil || epoch != g_canariVolumeSessionEpoch) {
        // Overtaken (the app left, a call took the session): a refusal here is expected, not a fault.
        NSLog(@"[CanariIOS] device volume read on %@ overtaken: %@", why, heldSince ?: @"the session changed");  // log-safe: fixed labels, no content
        return;
      }
      if (refusal != nil) {
        NSLog(@"[CanariIOS] ERROR device volume unreadable on %@: %@", why, refusal);  // log-safe: a fixed caller label and an OS error reason, no content
        return;
      }
      g_canariVolumeSessionActive = YES;
      CanariSendDeviceVolume(why);
    });
  });
}

/// A call at the ear: the session is released on the queue (behind any activation in flight), then
/// `released` runs on the main queue.
static void CanariReleaseVolumeSession(NSString *why, dispatch_block_t released) {
  CanariForgetVolumeSession(why);
  dispatch_async(CanariVolumeQueue(), ^{
    NSError *error = nil;
    if (![[AVAudioSession sharedInstance] setActive:NO error:&error]) {
      NSLog(@"[CanariIOS] ERROR volume session not released (%@): %@", why, CanariErrorReason(error));  // log-safe: a fixed caller label and an OS error reason, no content
    }
    dispatch_async(dispatch_get_main_queue(), released);
  });
}

@interface CanariDeviceVolumeHandler : NSObject <WKScriptMessageHandler, CXCallObserverDelegate>
@end
@implementation CanariDeviceVolumeHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
  CanariPushDeviceVolume(@"page pull");
}
/// CallKit activates and deactivates this process's session around its calls.
- (void)callObserver:(CXCallObserver *)callObserver callChanged:(CXCall *)call {
  CanariForgetVolumeSession(@"CallKit changed");
  if (call.hasEnded) {
    CanariPushDeviceVolume(@"CallKit call ended");
  }
}
/// An interruption (an alarm, a phone call) or a media services reset takes the session.
- (void)sessionLost:(NSNotification *)note {
  dispatch_async(dispatch_get_main_queue(), ^{
    CanariForgetVolumeSession(note.name);
  });
}
- (void)observeValueForKeyPath:(NSString *)keyPath
                      ofObject:(id)object
                        change:(NSDictionary *)change
                       context:(void *)context {
  if ([keyPath isEqualToString:@"outputVolume"]) {
    // KVO fires on whatever thread changed the value; WKWebView wants the main queue.
    dispatch_async(dispatch_get_main_queue(), ^{
      CanariPushDeviceVolume(@"volume changed");
    });
  }
}
@end

/// ONE handler for the life of the process; the KVO registration alone comes and goes. `didBecomeActive`
/// fires at every return to the foreground, and a second `addObserver` would double every event while
/// a `removeObserver` of an observer never added throws, so `g_canariVolumeObserving` is the one
/// truth: add only when not observing, remove only when observing (`willResignActive`).
static CanariDeviceVolumeHandler *g_canariVolumeHandler = nil;
static BOOL g_canariVolumeObserving = NO;

/// KVO on `outputVolume` is delivered only while this process's audio session is active;
/// `CanariPushDeviceVolume` activates it, so a registration is followed by a push
/// (`NSKeyValueObservingOptionInitial`), and a later call (activation after a page load) pushes too.
static void CanariObserveDeviceVolume(void) {
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    NSLog(@"[CanariIOS] device volume not observed: no WebView yet");
    return;
  }
  if (g_canariVolumeHandler == nil) {
    g_canariVolumeHandler = [CanariDeviceVolumeHandler new];
    [webView.configuration.userContentController addScriptMessageHandler:g_canariVolumeHandler
                                                                    name:@"canariDeviceVolume"];
    g_canariCallObserver = [CXCallObserver new];
    [g_canariCallObserver setDelegate:g_canariVolumeHandler queue:dispatch_get_main_queue()];
    for (NSNotificationName name in @[
           AVAudioSessionInterruptionNotification, AVAudioSessionMediaServicesWereResetNotification
         ]) {
      [[NSNotificationCenter defaultCenter] addObserver:g_canariVolumeHandler
                                               selector:@selector(sessionLost:)
                                                   name:name
                                                 object:nil];
    }
  }
  if (g_canariVolumeObserving) {
    CanariPushDeviceVolume(@"activation or page load");
    return;
  }
  [[AVAudioSession sharedInstance] addObserver:g_canariVolumeHandler
                                    forKeyPath:@"outputVolume"
                                       options:NSKeyValueObservingOptionNew | NSKeyValueObservingOptionInitial
                                       context:NULL];
  g_canariVolumeObserving = YES;
  NSLog(@"[CanariIOS] listening for the device volume");
}

/// Stops the KVO when the app leaves the foreground: nothing shows a speaker in the background, and
/// `didBecomeActive` re-registers and the page pulls again at its own attach.
static void CanariUnobserveDeviceVolume(void) {
  // iOS may deactivate the session while the app is away: never trust it on return.
  CanariForgetVolumeSession(@"the app resigns active");
  if (!g_canariVolumeObserving || g_canariVolumeHandler == nil) {
    return;
  }
  [[AVAudioSession sharedInstance] removeObserver:g_canariVolumeHandler forKeyPath:@"outputVolume"];
  g_canariVolumeObserving = NO;
  NSLog(@"[CanariIOS] stopped listening for the device volume");
}

/// WHICH WAY THE APP MAY TURN (owner, 2026-11-09; docs/wiki/frontend/screen-orientation.md). The
/// iPhone is portrait everywhere except the video and camera screens, which ask through
/// `webkit.messageHandlers.canariOrientation` (`screenOrientation.svelte.ts`):
///
/// - `portrait`: upright only - the boot's value, and what every page load posts.
/// - `auto`: portrait and both landscapes. iOS rotates by the accelerometer and ALREADY honours the
///   rotation lock for that, so nothing here reads the lock.
/// - `landscape`: both landscapes, and a geometry request that turns the scene NOW - which iOS honours
///   with the lock on (an app-requested orientation is not an auto-rotation).
/// - `locked`: the scene's orientation NOW and no other, on an iPad too - a take or a live on air,
///   recorded at one frame size. No geometry request: it is already there.
///
/// THE GATE IS tao's ROOT VIEW CONTROLLER. Info.plist lists the three orientations, so the scene may
/// turn; what it actually allows is `TaoUIViewController -supportedInterfaceOrientations`, replaced
/// below by the mask of the requested mode. The app delegate's `supportedInterfaceOrientationsForWindow:`
/// is NOT used: tao's `AppDelegate` does not implement it, and UIKit reads which selectors a delegate
/// answers when it is set - before any hook here could add one.
///
/// An iPad keeps tao's own mask (every orientation) for `portrait` and `auto`: it is a PC here, as an
/// Android tablet is; only `landscape` and `locked` force it.
static NSString *g_canariOrientationMode = @"portrait";
static UIInterfaceOrientationMask g_canariOrientationMask = UIInterfaceOrientationMaskPortrait;
/// Whether the mask binds an iPad too (`landscape`, `locked`).
static BOOL g_canariOrientationForcedOnIpad = NO;

typedef UIInterfaceOrientationMask (*CanariSupportedOrientationsIMP)(id, SEL);
static CanariSupportedOrientationsIMP CanariOrigSupportedOrientations = NULL;

static BOOL CanariIsPhone(void) {
  return UIDevice.currentDevice.userInterfaceIdiom == UIUserInterfaceIdiomPhone;
}

static UIInterfaceOrientationMask CanariSupportedOrientations(id self, SEL _cmd) {
  if (!CanariIsPhone() && !g_canariOrientationForcedOnIpad) {
    return CanariOrigSupportedOrientations(self, _cmd);
  }
  return g_canariOrientationMask;
}

/// Replaces one method of tao's `TaoUIViewController` once, and returns the implementation it replaced
/// (NULL while the class is not declared yet). tao declares the class when it builds the first window,
/// inside `didFinishLaunching`, so the hooks are installed at the launch notification and retried at
/// the scene's connection and at the first request. `class_addMethod` first, so a tao that stopped
/// declaring the method itself gets ours ADDED rather than UIViewController's swizzled for every
/// controller in the process; the replaced implementation is then UIViewController's, which is what a
/// call to `super` would have run.
static IMP CanariHookTaoController(SEL sel, IMP ours, NSString *what, NSString *where) {
  Class cls = NSClassFromString(@"TaoUIViewController");
  Method method = cls ? class_getInstanceMethod(cls, sel) : NULL;
  if (method == NULL) {
    NSLog(@"[CanariOrientation] TaoUIViewController not declared yet at %@ - %@ hook waits", where, what);
    return NULL;
  }
  IMP replaced = class_addMethod(cls, sel, ours, method_getTypeEncoding(method))
                     ? method_getImplementation(method)
                     : method_setImplementation(method, ours);
  NSLog(@"[CanariOrientation] %@ hook installed on TaoUIViewController at %@", what, where);
  return replaced;
}

/// THE SIDES' SAFE AREA IS REPUBLISHED WHEN UIKIT SAYS IT CHANGED, AND THEN ONLY. In landscape the notch
/// is on a SIDE, and WebKit reports every `env(safe-area-inset-*)` as 0 in this WebView, so the page
/// learns the sides from `CanariPublishSafeAreaInsets` alone. `viewSafeAreaInsetsDidChange` on tao's
/// root controller is called by UIKit's layout pass once the turned bounds and the new insets are in
/// place - synchronously, with the values final, where a scene-geometry observer fires before the
/// layout and needed a hop to the next run-loop turn that proved nothing about ordering.
typedef void (*CanariSafeAreaDidChangeIMP)(id, SEL);
static CanariSafeAreaDidChangeIMP CanariOrigSafeAreaDidChange = NULL;

static void CanariSafeAreaDidChange(id self, SEL _cmd) {
  CanariOrigSafeAreaDidChange(self, _cmd);
  UIEdgeInsets insets = ((UIViewController *)self).view.safeAreaInsets;
  NSLog(@"[CanariOrientation] safe area changed: top %.0f pt, left %.0f pt, bottom %.0f pt, right %.0f pt - republished",
        insets.top, insets.left, insets.bottom, insets.right);
  CanariPublishSafeAreaInsets();
}

/// A TURN SHOWS NO STALE LAYOUT (owner, iPhone 12 and Mi 9T, 2026-11-15: "Garder l'ancienne image
/// jusqu'a la nouvelle"; screen-orientation.md, "A turn shows no stale frame"). UIKit turns the
/// WebView's frame inside its rotation animation, but WebKit keeps drawing the page laid out at the
/// OLD size until the web process commits one at the new size, so the turn ended on the old layout
/// pinned to a corner beside empty space. Safari hides that with a private animated-resize API; the
/// public form is to HOLD THE OLD PICTURE: the root view as it was (`snapshotViewAfterScreenUpdates:NO`)
/// is laid over everything and counter-rotated by the inverse of the coordinator's `targetTransform`
/// alongside UIKit's own animation, so it stays exactly where it was on the glass while the interface
/// turns under it. It is released by two proofs, the Android mechanism's, never by a delay:
///
/// 1. the PAGE has the new width (`CanariTurnPageAtWidth`: `callAsyncJavaScript` resolving once
///    `innerWidth` is the WebView's width within one CSS px, now or on a `resize`) - a screen-update
///    proof alone can be answered before the web process has the new size, which Android measured
///    (2 turns in 8 answered by an old-size frame). Only the width: the keyboard path moves the
///    WebView's height, never its width, so the height is not a size this proof can wait for;
/// 2. then WebKit has put its pending updates on screen (`CanariAfterScreenUpdates`, the keyboard
///    path's proof).
///
/// THE LIMIT, stated: no public iOS event says the web process is hung (Android has
/// `onRenderProcessUnresponsive`), so a WebContent process that stops answering without crashing
/// keeps the old picture until it answers - a crash or a navigation does end the script with an error.
///
/// A failed script (a navigation or a WebContent crash ends it with an error) releases at ERROR: no
/// answer can come. Only a turn is held: the shape flips AND the interface rotates (a non-identity
/// `targetTransform`) - a keyboard, an iPad Split View or a Stage Manager resize is not one. ANY transition while a picture is held drops it first, with a line - a 180-degree turn or an
/// interrupting one would otherwise leave it counter-rotated by the wrong angle - and supersedes the
/// held turn's proofs.
typedef void (*CanariWillTransitionIMP)(id, SEL, CGSize, id<UIViewControllerTransitionCoordinator>);
static CanariWillTransitionIMP CanariOrigWillTransition = NULL;
static UIView *g_canariTurnHold = nil;
static NSUInteger g_canariTurnSeq = 0;

/// Calls `then` once the page's layout viewport is `width` CSS px wide (within one), or with the
/// script's error. One shared definition with Android's `pageMatchesBox`: within one CSS px.
static void CanariTurnPageAtWidth(WKWebView *webView, CGFloat width, void (^then)(NSError *error)) {
  NSString *body =
      @"return await new Promise(function (done) {"
       "  function check() {"
       "    if (Math.abs(innerWidth - width) <= 1) { removeEventListener('resize', check); done(innerWidth); }"
       "  }"
       "  addEventListener('resize', check);"
       "  check();"
       "});";
  [webView callAsyncJavaScript:body
                     arguments:@{@"width" : @(width)}
                       inFrame:nil
                inContentWorld:WKContentWorld.pageWorld
             completionHandler:^(__unused id result, NSError *error) {
               then(error);
             }];
}

static void CanariWillTransitionToSize(id self, SEL _cmd, CGSize size,
                                       id<UIViewControllerTransitionCoordinator> coordinator) {
  CanariOrigWillTransition(self, _cmd, size, coordinator);
  if (g_canariTurnHold != nil) {
    NSLog(@"[CanariOrientation] turn %lu: a new transition began while its old picture was held - dropped",
          (unsigned long)g_canariTurnSeq);
    [g_canariTurnHold removeFromSuperview];
    g_canariTurnHold = nil;
    g_canariTurnSeq += 1;
  }
  UIView *root = ((UIViewController *)self).view;
  WKWebView *webView = CanariFindWebView();
  CGSize old = root.bounds.size;
  if (webView == nil || root == nil || old.width <= 0 || old.height <= 0 || size.width <= 0 ||
      size.height <= 0 || (old.width > old.height) == (size.width > size.height)) {
    return;
  }
  if (CGAffineTransformIsIdentity(coordinator.targetTransform)) {
    // The shape flipped with no rotation: an iPad Split View or Stage Manager resize, Android's
    // `isUnrotatedFlip`. Not a turn, so not held - and said, since a missed turn would look the same.
    NSLog(@"[CanariOrientation] %.0fx%.0f -> %.0fx%.0f pt with no rotation (a window resize) - not held",
          old.width, old.height, size.width, size.height);
    return;
  }
  NSUInteger seq = ++g_canariTurnSeq;
  UIView *hold = [root snapshotViewAfterScreenUpdates:NO];
  if (hold == nil) {
    NSLog(@"[CanariOrientation] ERROR turn %lu: no snapshot of the screen - the turn shows WebKit's old layout",
          (unsigned long)seq);
    return;
  }
  hold.userInteractionEnabled = NO;
  hold.bounds = CGRectMake(0, 0, old.width, old.height);
  hold.center = CGPointMake(old.width / 2.0, old.height / 2.0);
  [root addSubview:hold];
  g_canariTurnHold = hold;
  NSLog(@"[CanariOrientation] turn %lu: %.0fx%.0f -> %.0fx%.0f pt, the old picture held until WebKit has its new layout on screen",
        (unsigned long)seq, old.width, old.height, size.width, size.height);
  CFTimeInterval started = CACurrentMediaTime();
  CGAffineTransform counter = CGAffineTransformInvert(coordinator.targetTransform);
  void (^release)(NSString *) = ^(NSString *how) {
    if (seq != g_canariTurnSeq) return;
    [hold removeFromSuperview];
    if (g_canariTurnHold == hold) g_canariTurnHold = nil;
    NSLog(@"[CanariOrientation] turn %lu: %@ %.0f ms after the turn began - old picture released", (unsigned long)seq,
          how, (CACurrentMediaTime() - started) * 1000.0);  // log-safe: a turn counter, a fixed phrase and a duration
  };
  [coordinator
      animateAlongsideTransition:^(__unused id<UIViewControllerTransitionCoordinatorContext> context) {
        hold.transform = counter;
        hold.center = CGPointMake(CGRectGetMidX(root.bounds), CGRectGetMidY(root.bounds));
      }
      completion:^(__unused id<UIViewControllerTransitionCoordinatorContext> context) {
        if (seq != g_canariTurnSeq) return;
        CanariTurnPageAtWidth(webView, webView.bounds.size.width, ^(NSError *pageError) {
          if (seq != g_canariTurnSeq) return;
          if (pageError != nil) {
            NSLog(@"[CanariOrientation] ERROR turn %lu: the page could not answer its width (%@) - released WITHOUT the proof",
                  (unsigned long)seq, CanariErrorReason(pageError));
            release(@"no answer can come,");
            return;
          }
          NSLog(@"[CanariOrientation] turn %lu: the page is at the new width %.0f ms after the turn began - waiting for the screen",
                (unsigned long)seq, (CACurrentMediaTime() - started) * 1000.0);  // log-safe: a turn counter and a duration
          CanariAfterScreenUpdates(webView, ^(__unused double proofMs, NSError *error) {
            if (error != nil) {
              NSLog(@"[CanariOrientation] ERROR turn %lu: the screen-update proof failed (%@) - released on its answer",
                    (unsigned long)seq, CanariErrorReason(error));
            }
            release(@"new layout on screen");
          });
        });
      }];
}

/// Installs the hooks on tao's controller, each once: the orientation mask, the safe-area change and
/// the turn's held picture.
static void CanariInstallOrientationHook(NSString *where) {
  if (CanariOrigSupportedOrientations == NULL) {
    CanariOrigSupportedOrientations = (CanariSupportedOrientationsIMP)CanariHookTaoController(
        @selector(supportedInterfaceOrientations), (IMP)CanariSupportedOrientations,
        @"supported-orientations", where);
  }
  if (CanariOrigSafeAreaDidChange == NULL) {
    CanariOrigSafeAreaDidChange = (CanariSafeAreaDidChangeIMP)CanariHookTaoController(
        @selector(viewSafeAreaInsetsDidChange), (IMP)CanariSafeAreaDidChange, @"safe-area", where);
  }
  if (CanariOrigWillTransition == NULL) {
    CanariOrigWillTransition = (CanariWillTransitionIMP)CanariHookTaoController(
        @selector(viewWillTransitionToSize:withTransitionCoordinator:), (IMP)CanariWillTransitionToSize,
        @"turn-hold", where);
  }
}

/// Applies a mode the page asked for. One line per change; an unknown value is logged and ignored.
static void CanariApplyOrientation(NSString *mode) {
  UIInterfaceOrientationMask mask;
  if ([mode isEqualToString:@"portrait"]) {
    mask = UIInterfaceOrientationMaskPortrait;
  } else if ([mode isEqualToString:@"auto"]) {
    mask = UIInterfaceOrientationMaskAllButUpsideDown;
  } else if ([mode isEqualToString:@"landscape"]) {
    mask = UIInterfaceOrientationMaskLandscape;
  } else if ([mode isEqualToString:@"locked"]) {
    // The mask of the ONE orientation on screen (`UIInterfaceOrientationMask` is `1 << orientation`).
    UIInterfaceOrientation now = CanariFindWebView().window.windowScene.effectiveGeometry.interfaceOrientation;
    if (now == UIInterfaceOrientationUnknown) {
      NSLog(@"[CanariOrientation] ERROR locked asked but the scene's orientation is unknown - %@ kept",
            g_canariOrientationMode);
      return;
    }
    mask = (UIInterfaceOrientationMask)(1 << now);
  } else {
    NSLog(@"[CanariOrientation] unknown mode ignored: %@", mode);
    return;
  }
  CanariInstallOrientationHook(@"a request");
  if ([mode isEqualToString:g_canariOrientationMode]) return;
  if (CanariOrigSupportedOrientations == NULL) {
    NSLog(@"[CanariOrientation] ERROR %@ asked but the hook is not installed - the app stays portrait", mode);
    return;
  }
  NSLog(@"[CanariOrientation] %@ -> %@", g_canariOrientationMode, mode);
  g_canariOrientationMode = mode;
  g_canariOrientationMask = mask;
  g_canariOrientationForcedOnIpad = [mode isEqualToString:@"landscape"] || [mode isEqualToString:@"locked"];
  UIWindow *window = CanariFindWebView().window;
  [window.rootViewController setNeedsUpdateOfSupportedInterfaceOrientations];
  // `auto` asks for no geometry: the accelerometer, under the lock, decides from here. `locked` is
  // already where it stays. The two forced modes turn the scene now - with the lock on too.
  if ([mode isEqualToString:@"auto"] || [mode isEqualToString:@"locked"]) return;
  UIWindowScene *scene = window.windowScene;
  if (scene == nil) {
    NSLog(@"[CanariOrientation] no window scene - %@ waits for the next rotation", mode);
    return;
  }
  UIWindowSceneGeometryPreferencesIOS *preferences =
      [[UIWindowSceneGeometryPreferencesIOS alloc] initWithInterfaceOrientations:mask];
  [scene requestGeometryUpdateWithPreferences:preferences
                                 errorHandler:^(NSError *error) {
                                   NSLog(@"[CanariOrientation] ERROR the scene refused %@: %@", mode, CanariErrorReason(error));
                                 }];
}

@interface CanariOrientationHandler : NSObject <WKScriptMessageHandler>
@end
@implementation CanariOrientationHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
  CanariApplyOrientation([message.body isKindOfClass:[NSString class]] ? message.body : @"");
}
@end

static void CanariObserveOrientation(void) {
  static CanariOrientationHandler *handler = nil;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil || handler != nil) {
    return;
  }
  handler = [CanariOrientationHandler new];
  [webView.configuration.userContentController addScriptMessageHandler:handler
                                                                  name:@"canariOrientation"];
  CanariInstallOrientationHook(@"activation");
  NSLog(@"[CanariOrientation] listening for the page's orientation (safe-area hook: %@)",
        CanariOrigSafeAreaDidChange != NULL ? @"yes" : @"NO - the sides follow the next activation only");
}

// ════════════════════════════════════════════════════════════════════════════
// THE CAMERA IN FRONT - the phone's angle for its glyphs
// ════════════════════════════════════════════════════════════════════════════
//
// Owner, 2026-11-11 (docs/wiki/frontend/screen-orientation.md, "The camera keeps its layout"). The
// page's camera posts `on` through `webkit.messageHandlers.canariCamera` while its live preview is in
// front, `off` at its teardown and at every page load (`cameraHardware.svelte.ts`); the app leaving
// the screen disarms it here too (`didEnterBackground`), so no stale flag survives. While armed:
//
// - THERE IS NO VOLUME SHUTTER ON iOS (withdrawn 2026-12-13). Read 2026-11-15 on the iPhone 12:
//   `AVCaptureEventInteraction` installed on the WebView received no press, because WebKit's
//   `getUserMedia` capture does not count as the app using the camera, and the system volume moved
//   under the camera. Android keeps its own (CameraHardware.kt).
// - THE PHONE'S ANGLE comes from the accelerometer (`CMMotionManager`), which ignores the rotation
//   lock as a camera must - `UIDevice.orientation` stops at the lock. Sent as `canari:device-angle`
//   (`{degrees}`, clockwise from upright) when it moved by `kCanariCameraAngleStep` or more; the
//   page turns it into a quarter turn with its own hysteresis.

static BOOL g_canariCameraArmed = NO;
static CMMotionManager *g_canariMotion = nil;
/// The angle last sent, -1 until the first reading of this arming.
static NSInteger g_canariCameraAngleSent = -1;
static const NSInteger kCanariCameraAngleStep = 10;

static void CanariPushCameraEvent(NSString *name, NSString *detail) {
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    NSLog(@"[CanariCamera] %@ with no WebView - dropped", name);
    return;
  }
  NSString *js = [NSString
      stringWithFormat:@"window.dispatchEvent(new CustomEvent('%@',{detail:%@}));", name, detail];
  [webView evaluateJavaScript:js
            completionHandler:^(__unused id result, NSError *error) {
              if (error != nil) {
                NSLog(@"[CanariCamera] ERROR %@ not delivered to the page: %@", name, CanariErrorReason(error));
              }
            }];
}

/// The phone's clockwise angle from upright, 0-359, from the accelerometer's gravity (x to the right
/// edge, y to the top edge; upright reads y = -1). -1 when the phone lies flat: no angle to read.
static NSInteger CanariDeviceAngleFromGravity(double x, double y) {
  if (sqrt(x * x + y * y) < 0.5) return -1;
  NSInteger angle = (NSInteger)lround(atan2(x, -y) * 180.0 / M_PI);
  return ((angle % 360) + 360) % 360;
}

/// Whether `now` moved enough from `last` (-1: nothing sent yet) to be told; the twin of Android's
/// `angleWorthSending` (CameraHardware.kt).
static BOOL CanariCameraAngleWorthSending(NSInteger last, NSInteger now) {
  if (now < 0) return NO;
  if (last < 0) return YES;
  NSInteger d = ((now - last) % 360 + 360) % 360;
  return MIN(d, 360 - d) >= kCanariCameraAngleStep;
}

static void CanariStartCameraAngle(void) {
  if (g_canariMotion == nil) g_canariMotion = [CMMotionManager new];
  if (!g_canariMotion.accelerometerAvailable) {
    NSLog(@"[CanariCamera] no accelerometer: the glyphs stay upright");
    return;
  }
  g_canariCameraAngleSent = -1;
  // A sampling rate, not a correctness clock: what is sent is decided by the angle alone.
  g_canariMotion.accelerometerUpdateInterval = 0.1;
  [g_canariMotion
      startAccelerometerUpdatesToQueue:[NSOperationQueue mainQueue]
                           withHandler:^(CMAccelerometerData *data, NSError *error) {
                             if (error != nil) {
                               NSLog(@"[CanariCamera] ERROR accelerometer: %@", CanariErrorReason(error));
                               return;
                             }
                             if (!g_canariCameraArmed || data == nil) return;
                             NSInteger angle = CanariDeviceAngleFromGravity(data.acceleration.x,
                                                                           data.acceleration.y);
                             if (!CanariCameraAngleWorthSending(g_canariCameraAngleSent, angle)) return;
                             g_canariCameraAngleSent = angle;
                             CanariPushCameraEvent(@"canari:device-angle",
                                                   [NSString stringWithFormat:@"{degrees:%ld}", (long)angle]);
                           }];
}

/// Arms or disarms the angle reading; one line per change. Main thread.
static void CanariApplyCameraArmed(BOOL on, NSString *why) {
  if (on == g_canariCameraArmed) return;
  if (on) {
    g_canariCameraArmed = YES;
    NSLog(@"[CanariCamera] armed by %@", why);
    CanariStartCameraAngle();
  } else {
    g_canariCameraArmed = NO;
    NSLog(@"[CanariCamera] disarmed by %@", why);
    [g_canariMotion stopAccelerometerUpdates];
  }
}

@interface CanariCameraHandler : NSObject <WKScriptMessageHandler>
@end
@implementation CanariCameraHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
  NSString *state = [message.body isKindOfClass:[NSString class]] ? message.body : @"";
  if ([state isEqualToString:@"on"]) {
    CanariApplyCameraArmed(YES, @"the page");
  } else if ([state isEqualToString:@"off"]) {
    CanariApplyCameraArmed(NO, @"the page");
  } else {
    NSLog(@"[CanariCamera] unknown state '%@' ignored", state);
  }
}
@end

static void CanariObserveCamera(void) {
  static CanariCameraHandler *handler = nil;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil || handler != nil) {
    return;
  }
  handler = [CanariCameraHandler new];
  [webView.configuration.userContentController addScriptMessageHandler:handler name:@"canariCamera"];
  NSLog(@"[CanariCamera] listening for the page's camera");
  // A page that posted before this registration was heard by nobody: it says again what it holds.
  CanariPushCameraEvent(@"canari:camera-bridge", @"null");
}

/// THE SCREEN GOES DARK AGAINST THE CHEEK DURING A CALL ON THE RECEIVER. iOS turns the screen off
/// near the face only while `UIDevice.proximityMonitoringEnabled` is set, and a WebView never sets it.
/// The page posts a boolean through `webkit.messageHandlers.canariProximity` (`iosCallProximity.ts`):
/// true while a call holds the microphone and the page did not put it on the loudspeaker, false
/// otherwise and at the call's end - and once at every page boot, so a reload or a WebContent kill
/// mid-call never leaves the sensor armed. Anything but a boolean is logged and ignored.
///
/// THE ROUTE DECIDES, NOT THE PAGE'S TOGGLE: the page's loudspeaker is a best-effort `setSinkId`, and
/// AirPods or a car take the voice without the page knowing. So monitoring is on only while the page
/// asks AND the audio session's output is the built-in RECEIVER; every route change re-decides it and
/// logs the output port types, which is what tells receiver from speaker in a reading.
@interface CanariProximityHandler : NSObject <WKScriptMessageHandler>
@property(nonatomic) BOOL pageWants;
/// The outputs and the monitoring state of the last line written: a route change that moves
/// neither (iOS posts several per route switch, and some for a category change alone) is not
/// worth another.
@property(nonatomic, copy) NSString *lastLogged;
- (void)apply:(NSString *)why;
@end
@implementation CanariProximityHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
  if (![message.body isKindOfClass:[NSNumber class]]) {
    NSLog(@"[CanariIOS] proximity ignored, the page posted something that is not a boolean");
    return;
  }
  self.pageWants = [(NSNumber *)message.body boolValue];
  if (self.pageWants != g_canariCallAtEar) {
    g_canariCallAtEar = self.pageWants;
    if (g_canariCallAtEar) {
      // The route is read off this session: release it, then decide again on the route it had before.
      CanariReleaseVolumeSession(@"a call is at the ear", ^{
        [self apply:@"the volume session was released"];
      });
    } else {
      CanariPushDeviceVolume(@"the call left the ear");
    }
  }
  [self apply:@"the page asked"];
}

- (void)apply:(NSString *)why {
  NSArray<AVAudioSessionPortDescription *> *outputs =
      AVAudioSession.sharedInstance.currentRoute.outputs;
  NSMutableArray<NSString *> *ports = [NSMutableArray arrayWithCapacity:outputs.count];
  BOOL onReceiver = NO;
  for (AVAudioSessionPortDescription *port in outputs) {
    [ports addObject:port.portType];
    if ([port.portType isEqualToString:AVAudioSessionPortBuiltInReceiver]) {
      onReceiver = YES;
    }
  }
  BOOL enabled = self.pageWants && onReceiver;
  UIDevice *device = UIDevice.currentDevice;
  device.proximityMonitoringEnabled = enabled;
  // Read back: a device without a sensor leaves it NO, and that is what the reading should show.
  NSString *state = [NSString stringWithFormat:@"page=%d outputs=[%@] receiver=%d now=%d",
                                               self.pageWants, [ports componentsJoinedByString:@","],
                                               onReceiver, device.proximityMonitoringEnabled];
  // A page's ask is always written; a route change only when it moved the outputs or the state.
  BOOL routeChange = [why isEqualToString:@"the audio route changed"];
  if (routeChange && [state isEqualToString:self.lastLogged]) {
    return;
  }
  self.lastLogged = state;
  NSLog(@"[CanariIOS] call proximity (%@): %@", why, state);
}
@end

static void CanariObserveCallProximity(void) {
  static CanariProximityHandler *handler = nil;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil || handler != nil) {
    return;
  }
  handler = [CanariProximityHandler new];
  [webView.configuration.userContentController addScriptMessageHandler:handler name:@"canariProximity"];
  CanariProximityHandler *observer = handler;
  [[NSNotificationCenter defaultCenter]
      addObserverForName:AVAudioSessionRouteChangeNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(NSNotification *_Nonnull note) {
                (void)note;
                // Silent outside a call: only a page that asks makes a route change worth a line.
                if (observer.pageWants || UIDevice.currentDevice.proximityMonitoringEnabled) {
                  [observer apply:@"the audio route changed"];
                }
              }];
  NSLog(@"[CanariIOS] listening for the call proximity");
}

/// THE SCREEN STAYS ON DURING A VIDEO CALL, A LIVE, A PUBLISH BEING SENT AND A CANAQUIZ GAME. WKWebView refuses the
/// Screen Wake Lock API (`NotAllowedError`), so the page posts through
/// `webkit.messageHandlers.canariIdleTimer` (`screenAwake.ts`) `{owner, hold}` - `owner` is `call`,
/// `live`, `publish` or `canaquiz` - when a holder takes or lets go of the screen, and `{reset: true}` once at
/// every page boot, so a reload or a WebContent kill mid-call never leaves the screen on.
///
/// A SET OF OWNERS, NOT A BOOLEAN: a call and a live can overlap, and the release of one must not
/// drop the other's hold. `idleTimerDisabled` is YES exactly while the set is not empty. Adding an
/// owner already held, or removing one not held, changes nothing (idempotent). The property belongs
/// to the running app: a kill or a crash returns it to the system, and iOS ignores it while the app
/// is not in the foreground. A malformed message is logged and ignored.
@interface CanariIdleTimerHandler : NSObject <WKScriptMessageHandler>
@property(nonatomic, strong) NSMutableSet<NSString *> *owners;
@end
@implementation CanariIdleTimerHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
  if (self.owners == nil) {
    self.owners = [NSMutableSet set];
  }
  NSDictionary *body = [message.body isKindOfClass:[NSDictionary class]] ? message.body : nil;
  NSString *change = nil;
  if ([body[@"reset"] isKindOfClass:[NSNumber class]] && [body[@"reset"] boolValue]) {
    [self.owners removeAllObjects];
    change = @"reset";
  } else if ([body[@"owner"] isKindOfClass:[NSString class]] &&
             [body[@"hold"] isKindOfClass:[NSNumber class]]) {
    NSString *owner = body[@"owner"];
    if ([body[@"hold"] boolValue]) {
      [self.owners addObject:owner];
      change = [@"hold " stringByAppendingString:owner];
    } else {
      [self.owners removeObject:owner];
      change = [@"release " stringByAppendingString:owner];
    }
  } else {
    NSLog(@"[CanariIOS] idle timer ignored, the page posted neither {owner, hold} nor {reset}");
    return;
  }
  UIApplication *app = UIApplication.sharedApplication;
  BOOL was = app.idleTimerDisabled;
  app.idleTimerDisabled = self.owners.count > 0;
  NSLog(@"[CanariIOS] idle timer (%@): owners=[%@] disabled=%d (was %d)", change,
        [self.owners.allObjects componentsJoinedByString:@","], app.idleTimerDisabled, was);
}
@end

static void CanariObserveCallIdleTimer(void) {
  static CanariIdleTimerHandler *handler = nil;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil || handler != nil) {
    return;
  }
  handler = [CanariIdleTimerHandler new];
  [webView.configuration.userContentController addScriptMessageHandler:handler name:@"canariIdleTimer"];
  NSLog(@"[CanariIOS] listening for the screen idle timer");
}

/// NOTHING OF THE REFERENTS' SPACE IN THE APP SWITCHER. While a screen holds it, the page posts
/// `webkit.messageHandlers.canariPrivacyScreen` `{hold: true}` (`privacyScreen.ts`), and `{hold: false}`
/// when it lets go; every page boot posts `{hold: false}`, so a reload never leaves it on. iOS takes the
/// switcher's snapshot AFTER `willResignActive`, so a plain opaque view is laid over the window there
/// and taken off at `didBecomeActive`: what the snapshot shows is that view, never a dossier.
static BOOL g_canariPrivacyScreen = NO;
static UIView *g_canariPrivacyCover = nil;

@interface CanariPrivacyScreenHandler : NSObject <WKScriptMessageHandler>
@end
@implementation CanariPrivacyScreenHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
  NSDictionary *body = [message.body isKindOfClass:[NSDictionary class]] ? message.body : nil;
  if (![body[@"hold"] isKindOfClass:[NSNumber class]]) {
    NSLog(@"[CanariIOS] privacy screen ignored, the page posted no {hold}");
    return;
  }
  // No line when it works: one saying the space was opened would date its opening (privacyScreen.ts).
  g_canariPrivacyScreen = [body[@"hold"] boolValue];
}
@end

/// Registers the handler on the WebView of NOW: a WebView made again (its content process gone) gets
/// it too, since the one it was registered on is remembered weakly and compared.
static void CanariObservePrivacyScreen(void) {
  static __weak WKWebView *registeredOn = nil;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil || webView == registeredOn) {
    return;
  }
  registeredOn = webView;
  // A WebView made again may share its controller with the old one, which then holds the name
  // already: adding it twice raises, so the old registration goes first (a no-op when there is none).
  WKUserContentController *controller = webView.configuration.userContentController;
  [controller removeScriptMessageHandlerForName:@"canariPrivacyScreen"];
  [controller addScriptMessageHandler:[CanariPrivacyScreenHandler new] name:@"canariPrivacyScreen"];
  NSLog(@"[CanariIOS] listening for the privacy screen");
}

/// Lays the cover over the window while a screen holds the privacy screen, before the snapshot.
static void CanariCoverForSwitcher(void) {
  if (!g_canariPrivacyScreen || g_canariPrivacyCover != nil) return;
  UIWindow *window = CanariFindWebView().window;
  if (window == nil) {
    NSLog(@"[CanariIOS] privacy screen held and no window to cover - the snapshot is not hidden");
    return;
  }
  UIView *cover = [[UIView alloc] initWithFrame:window.bounds];
  cover.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  cover.backgroundColor = UIColor.systemBackgroundColor;
  [window addSubview:cover];
  g_canariPrivacyCover = cover;
}

static void CanariUncoverAfterSwitcher(void) {
  if (g_canariPrivacyCover == nil) return;
  [g_canariPrivacyCover removeFromSuperview];
  g_canariPrivacyCover = nil;
}

/// `canariDeviceLock`: whether the phone is UNLOCKED and the app ACTIVE right now - the fact the
/// call-only unlock needs before it opens a session over a ringing call (owner decision of
/// 2026-12-05, "téléphone déverrouillé"; `frontend/src/lib/mobile/deviceLock.ts`). Read natively at
/// the moment of the question: `applicationState == Active` (a PushKit launch in the background, or
/// a CallKit answer on the lock screen before "Ouvrir", is not) AND `isProtectedDataAvailable` (the
/// passcode was entered since the screen last locked). Answered through a reply handler, so the page
/// awaits one value, never a guess.
@interface CanariDeviceLockHandler : NSObject <WKScriptMessageHandlerWithReply>
@end
@implementation CanariDeviceLockHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id _Nullable reply, NSString *_Nullable errorMessage))replyHandler {
  (void)controller;
  (void)message;
  UIApplication *app = UIApplication.sharedApplication;
  BOOL active = app.applicationState == UIApplicationStateActive;
  BOOL dataAvailable = app.isProtectedDataAvailable;
  NSLog(@"[CanariIOS] device lock asked: active=%d protectedData=%d", active, dataAvailable); // log-safe: two booleans of UIKit, no content
  replyHandler(@{@"active" : @(active), @"protectedData" : @(dataAvailable)}, nil);
}
@end

static void CanariObserveDeviceLock(void) {
  static CanariDeviceLockHandler *handler = nil;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil || handler != nil) {
    return;
  }
  handler = [CanariDeviceLockHandler new];
  [webView.configuration.userContentController addScriptMessageHandlerWithReply:handler
                                                                    contentWorld:WKContentWorld.pageWorld
                                                                            name:@"canariDeviceLock"];
  NSLog(@"[CanariIOS] answering the device lock question");
}

/// THE ONE REGISTRATION POINT of the call's page handlers (`canariProximity`, `canariIdleTimer`,
/// `canariDeviceLock`),
/// called wherever the WebView may have just come to exist: at the scene's connection (a PushKit
/// launch of a killed app connects the scene and loads the page IN THE BACKGROUND, with no
/// `didBecomeActive` before the call is answered on CallKit - a handler registered only at the
/// activation was absent when the call screen posted its hold), at the end of a page load, and at
/// every activation. Each handler keeps its own `static handler != nil` guard, so a second call
/// registers nothing twice. The first point that found the WebView is logged once.
static void CanariMailRefreshPageAppeared(void);
static void CanariEnsureLoadObserver(WKWebView *webView, NSString *where);

static void CanariRegisterCallPageHandlers(NSString *where) {
  static BOOL registered = NO;
  if (CanariFindWebView() == nil) {
    if (!registered) {
      NSLog(@"[CanariIOS] call page handlers: no WebView yet at %@", where);
    }
    return;
  }
  // THE FIRST FOREGROUND FACT MUST REACH THE PAGE WHATEVER THE LAUNCH (a launch in the background has
  // no window yet, which is where the observer used to be attached): the push registration gate
  // holds while `window.__canariForeground` is absent (`registrationForeground.ts`), so a page that
  // never got it would hold for ever. Event-driven: this runs at the moments the WebView appears.
  CanariEnsureLoadObserver(CanariFindWebView(), where);
  // The same moments the WebView may have just come to exist: a background refresh waiting for a
  // page (a cold launch by the system) runs now.
  CanariMailRefreshPageAppeared();
  CanariObserveCallProximity();
  CanariObserveCallIdleTimer();
  CanariObservePrivacyScreen();
  CanariObserveDeviceLock();
  CanariAwayUploadObserve(CanariFindWebView());
  if (!registered) {
    registered = YES;
    NSLog(@"[CanariIOS] call page handlers registered at %@", where);
  }
}

/// Republishes the inset when a page finishes loading: a document that loads after the publish
/// starts without the property (seen on a cold start, where the first `didBecomeActive` precedes the
/// end of the initial load - syslog showed 34 pt published and the page still read 0).
@interface CanariLoadObserver : NSObject
@end
@implementation CanariLoadObserver
- (void)observeValueForKeyPath:(NSString *)keyPath
                      ofObject:(id)object
                        change:(NSDictionary *)change
                       context:(void *)context {
  if ([keyPath isEqualToString:@"loading"] && ![(WKWebView *)object isLoading]) {
    CanariRegisterCallPageHandlers(@"page load");
    // A cold launch may not have found the WebView at didBecomeActive: the page that just loaded
    // pulls right away, so its handler must exist now.
    CanariObserveDeviceVolume();
    CanariPublishSafeAreaInsets();
    CanariPublishDynamicType();
    CanariPublishReduceTransparency();
    CanariPublishForeground(nil);
    CanariPublishActive();
  }
}
@end

/// Attaches the load observer ONCE, to the WebView as soon as it exists - NOT behind the window check
/// of `CanariPublishSafeAreaInsets`, which a launch in the background does not pass. And when the
/// page has already finished loading by then, KVO will not fire again, so the page-load publishes
/// run now: the first foreground fact reaches the page whichever came first, the WebView or the
/// observer, with no delay involved.
static void CanariEnsureLoadObserver(WKWebView *webView, NSString *where) {
  static CanariLoadObserver *observer = nil;
  if (webView == nil || observer != nil) return;
  observer = [CanariLoadObserver new];
  [webView addObserver:observer forKeyPath:@"loading" options:0 context:NULL];
  NSLog(@"[CanariIOS] load observer attached at %@ (page loading=%d)", where, webView.isLoading ? 1 : 0);
  if (!webView.isLoading) {
    CanariPublishSafeAreaInsets();
    CanariPublishDynamicType();
    CanariPublishReduceTransparency();
    CanariPublishForeground(nil);
    CanariPublishActive();
  }
}

/// Publishes the safe area to the page as `--safe-area-inset-bottom`, `-top`, `-left` and `-right` -
/// the iOS peer of what Android's window insets give the same consumers (`app.html` names the bottom
/// variable "the one place this is decided").
///
/// WebKit reports EVERY `env(safe-area-inset-*)` as 0 in this WebView (measured over the bench's CDP
/// on an iPhone 12, 2026-09-30), so nothing on the web side could keep a control out of the home
/// indicator - the post composer's "Publier" sat 26 pt into it - or out of the status bar.
///
/// THE TOP HAS ONE OWNER, THIS FUNCTION (2026-11-18). `.never` alone was measured WRONG on
/// 2026-09-30 (the page drew under the clock with nothing telling it to keep out); with the top
/// published beside it, it is the immersive layout. Both halves happen here, the switch first
/// (`CanariApplyEdgeToEdge`), because a publish that ran before the switch - the safe-area hook fires
/// at launch, before `didBecomeActive` - counted the status bar twice.
///
/// The bottom is the window's bottom safe area MINUS the part of it the WebView no longer reaches,
/// so a WebView shrunk above the keyboard publishes 0 - the same outcome `.keyboard-open` has on
/// Android. Re-read at every activation (a reload of the page loses the property), after every
/// keyboard resize, at every page load (`CanariLoadObserver`), and at every change of the root
/// controller's safe area (`CanariSafeAreaDidChange`: the video and camera screens rotate since
/// 2026-11-09, and then the notch's side is published as `--safe-area-inset-left/right`).
static void CanariPublishSafeAreaInsets(void) {
  static CGFloat published = -1;
  static CGFloat publishedTop = -1;
  static CGFloat publishedLeft = -1;
  static CGFloat publishedRight = -1;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    return;
  }
  // THE ONE OWNER OF THE TOP: UIKit is told to give the page nothing before the page is told what
  // it owes, so the two can never both count the status bar.
  CanariApplyEdgeToEdge(webView);
  UIWindow *window = webView.window;
  if (window == nil) {
    return;
  }
  CanariEnsureLoadObserver(webView, @"safe area publish");
  CGRect inWindow = [webView.superview convertRect:webView.frame toView:nil];
  CGFloat unreached = MAX(0.0, CGRectGetHeight(window.bounds) - CGRectGetMaxY(inWindow));
  CGFloat inset = MAX(0.0, window.safeAreaInsets.bottom - unreached);
  // The top mirrors the bottom: the window's top safe area minus the part the WebView's frame
  // starts below. With the page edge to edge (CanariApplyEdgeToEdge, just above) the frame starts at
  // the screen's top and UIKit insets nothing, so that is the status bar's whole height.
  CGFloat scrollTop = webView.scrollView.adjustedContentInset.top;
  if (scrollTop > 0.5) {
    NSLog(@"[CanariIOS] ERROR the WebView's scroll view still insets its top by %.0f pt after the edge-to-edge switch - "
          @"the status bar is counted twice",
          scrollTop);  // log-safe: a length in points
  }
  CGFloat top = MAX(0.0, window.safeAreaInsets.top - MAX(0.0, CGRectGetMinY(inWindow)));
  // The SIDES, for the video and camera screens that turn (screen-orientation.md): in landscape the
  // notch is on the left or the right, and 0 in portrait. Same rule - the part the frame reaches.
  CGFloat left = MAX(0.0, window.safeAreaInsets.left - MAX(0.0, CGRectGetMinX(inWindow)));
  CGFloat right = MAX(0.0, window.safeAreaInsets.right -
                               MAX(0.0, CGRectGetWidth(window.bounds) - CGRectGetMaxX(inWindow)));
  NSString *js = [NSString
      stringWithFormat:@"document.documentElement.style.setProperty('--safe-area-inset-bottom', '%.0fpx');"
                        "document.documentElement.style.setProperty('--safe-area-inset-top', '%.0fpx');"
                        "document.documentElement.style.setProperty('--safe-area-inset-left', '%.0fpx');"
                        "document.documentElement.style.setProperty('--safe-area-inset-right', '%.0fpx');"
                        "(document.documentElement.dataset.theme || '')",
                       inset, top, left, right];
  [webView evaluateJavaScript:js
            completionHandler:^(id result, NSError *error) {
              // The same round trip reads the theme the page started with: a page that loads after
              // the handler was registered posted nothing native could hear.
              if ([result isKindOfClass:[NSString class]] && [(NSString *)result length] > 0) {
                CanariApplyTheme(result);
              }
            }];
  if (inset != published || top != publishedTop || left != publishedLeft || right != publishedRight) {
    published = inset;
    publishedTop = top;
    publishedLeft = left;
    publishedRight = right;
    NSLog(@"[CanariIOS] safe area published to the page: bottom %.0f pt, top %.0f pt, left %.0f pt, right %.0f pt",
          inset, top, left, right);
  }
}

/// Whether the app is ON SCREEN: false from `didEnterBackground` until the resume completes. Not
/// `g_isInForeground`, which is ACTIVE only and turns false for the Face ID sheet, Control Center or a
/// permission alert - none of which takes the conversation off the screen, and every one of which
/// would have re-run the page's "back in the foreground" work in the middle of an unlock.
static volatile bool g_isOnScreen = true;

/// True from `willEnterForeground` until the resume is PUBLISHED to the page - which is not at
/// `didBecomeActive` itself but one round trip to the notification center later (see the observer).
/// A tapped notification noted while this is true belongs to this resume: its link rides the edge,
/// and the page does not read the conversation left on screen (owner, 2026-11-02;
/// `resumeOpening.svelte.ts`). Main thread only.
static bool g_resumePending = false;

/// The link the resume in progress opens (a tapped notification), or nil. Main thread only.
static NSString *_Nullable g_resumeOpening = nil;

void CanariNoteResumeOpening(NSString *deepLink) {
  void (^note)(void) = ^{
    UIApplicationState state = [UIApplication sharedApplication].applicationState;
    // A tap on an app that is active with NO resume in progress (a banner over the open app) is not
    // a resume. Active WITH one in progress is: the delegate may run after `didBecomeActive`, and
    // the edge is not published until the round trip below says it has had its chance.
    if (state == UIApplicationStateActive && !g_resumePending) {
      NSLog(@"[CanariIOS] notification tap on an active app - not a resume, nothing held");
      return;
    }
    g_resumeOpening = [deepLink copy];
    NSLog(@"[CanariIOS] notification tap during a resume (state=%ld, resumePending=%d): its link rides the foreground edge",
          (long)state, g_resumePending ? 1 : 0);
  };
  // Synchronously on the main thread: the order against `didBecomeActive` is the whole point.
  if ([NSThread isMainThread]) {
    note();
  } else {
    dispatch_sync(dispatch_get_main_queue(), note);
  }
}

/// Hands the page whether the app is on screen, in the contract the Android shell already speaks
/// (`MainActivity.pushForeground`): `window.__canariForeground` for whoever asks later, and a
/// `canari:foreground` event for whoever reacts at the edge. ONE implementation in the page
/// (`appForeground.ts`, `appForegroundState.svelte.ts`) then serves both phones.
///
/// WHY: the page asked `isAppInForeground()`, which answers `true` where the global is absent - so on
/// iOS it was always `true`, and a frame the page processed in the seconds before suspension, in the
/// conversation left open, counted as read on arrival (owner, 2026-11-02;
/// docs/wiki/frontend/modules/chat-read-state.md, "The census").
///
/// Sent on both edges and after every page load (a page that loads while backgrounded - a launch by
/// a push - must not start believing it is on screen).
static void CanariPublishForeground(NSString *_Nullable opening) {
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    NSLog(@"[CanariIOS] foreground=%d not published: no WebView yet (the page load publishes it)",
          g_isOnScreen ? 1 : 0);
    return;
  }
  NSString *value = g_isOnScreen ? @"true" : @"false";
  // The link as a JSON string literal: page data, never code.
  NSString *openingJs = @"null";
  if (opening.length > 0) {
    NSData *json = [NSJSONSerialization dataWithJSONObject:opening
                                                   options:NSJSONWritingFragmentsAllowed
                                                     error:nil];
    if (json != nil) openingJs = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
  }
  NSString *js = [NSString
      stringWithFormat:@"window.__canariForeground=%@;"
                        "window.dispatchEvent(new CustomEvent('canari:foreground',{detail:{foreground:%@,opening:%@}}));",
                       value, value, openingJs];
  [webView evaluateJavaScript:js
            completionHandler:^(__unused id result, NSError *error) {
              if (error != nil) {
                // A page that cannot be told keeps its last value; said, because a silent failure
                // here reads exactly like the defect this exists to fix.
                NSLog(@"[CanariIOS] ERROR foreground=%@ not published to the page: %@", value, CanariErrorReason(error));
              }
            }];
  NSLog(@"[CanariIOS] foreground=%@ published to the page (opens a link=%d)", value,
        opening.length > 0 ? 1 : 0);
}

/// Hands the page whether the app is ACTIVE - `window.__canariActive` and a `canari:active` event -
/// from the two handlers of the active pair, which write `g_isInForeground` (docs/wiki/frontend/mobile.md,
/// "An app that is not active is not read").
///
/// A SECOND FACT, NOT A SECOND OPINION ON THE FIRST. `canari:foreground` is the background/foreground
/// pair, and it must stay that pair: the resume work keys on it, and a Face ID sheet must not re-run
/// it. But the reader stops looking at `willResignActive` - the home gesture, the app switcher, the
/// Notification Center or Control Center pulled over the app - and `didEnterBackground` can come many
/// seconds later or not at all (measured on dev, iPhone 12, `1.8.0-alpha.1`: a frame routed and ACKed
/// 8 s before the page's own `disconnect`, after the user had left the app). In that window the page
/// held its socket, ACKed every frame - so the server owed no push - and judged the reader on screen,
/// so it raised nothing: the message was announced zero times. The page now asks this fact too before
/// it decides a reader saw an arrival (`isAppInFront`, `appForeground.ts`).
///
/// Written by the thing whose state it is, on the lifecycle edge, and once more after every page load
/// (a page that loads behind an inactive or launching app must not start believing it is in front).
static void CanariPublishActive(void) {
  WKWebView *webView = CanariFindWebView();
  BOOL active = g_isInForeground;
  if (webView == nil) {
    NSLog(@"[CanariIOS] active=%d not published: no WebView yet (the page load publishes it)", active ? 1 : 0);
    return;
  }
  NSString *value = active ? @"true" : @"false";
  NSString *js = [NSString
      stringWithFormat:@"window.__canariActive=%@;"
                        "window.dispatchEvent(new CustomEvent('canari:active',{detail:{active:%@}}));",
                       value, value];
  [webView evaluateJavaScript:js
            completionHandler:^(__unused id result, NSError *error) {
              if (error != nil) {
                // Said, because a page that keeps `true` reads exactly like the defect this fixes.
                NSLog(@"[CanariIOS] ERROR active=%@ not published to the page: %@", value, CanariErrorReason(error));
              }
            }];
  NSLog(@"[CanariIOS] active=%@ published to the page", value);
}

/// Hands the page the user's Dynamic Type body size, as `canari:dynamic-type` (detail `bodyPx`) and
/// `window.__canariDynamicTypeBodyPx` - `followIosDynamicType` in `lib/utils/textZoom.ts` turns it
/// into `--type-scale`.
///
/// WHY NATIVE SAYS IT, when a `-apple-system-body` probe reads the same size at start-up: a size
/// changed while the app was in the background applied only after a cold start, 3 of 3 (iPhone 12,
/// 1.2.9-alpha.1, 2026-10-15) - the page re-read its probe on `visibilitychange` and either was not
/// told or read WebKit's size before WebKit had learnt the new one. UIKit KNOWS the size when it
/// posts the change, so the value is carried from there instead of re-derived through a probe
/// (docs/wiki/frontend/mobile.md, Dynamic Type). Points are CSS pixels at the page's 1:1 viewport.
/// Sent on the change itself, on every activation (a change made while suspended), and after every
/// page load (a reloaded page starts from its probe again).
static void CanariPublishDynamicType(void) {
  static CGFloat published = -1;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    return;
  }
  CGFloat bodyPt = [UIFont preferredFontForTextStyle:UIFontTextStyleBody].pointSize;
  NSString *js = [NSString
      stringWithFormat:@"window.__canariDynamicTypeBodyPx=%.2f;"
                        "window.dispatchEvent(new CustomEvent('canari:dynamic-type',{detail:{bodyPx:%.2f}}));",
                       bodyPt, bodyPt];
  [webView evaluateJavaScript:js completionHandler:nil];
  if (bodyPt != published) {
    published = bodyPt;
    NSLog(@"[CanariIOS] Dynamic Type body published to the page: %.1f pt (%@)", bodyPt,
          [UIApplication sharedApplication].preferredContentSizeCategory);
  }
}

/// THE REDUCE TRANSPARENCY OPTION, for the decorated backdrops (docs/wiki/frontend/section-backdrops.md).
/// iOS WebKit exposes no `prefers-reduced-transparency`, so UIKit's reduce-transparency flag is
/// carried to the page: `window.__canariReduceTransparency` and a `canari:reduce-transparency` event
/// (`detail {enabled}`), read by `backdropStore.svelte.ts`. Sent on the change itself, at every
/// activation (a change made while suspended) and after every page load, like Dynamic Type above.
static void CanariPublishReduceTransparency(void) {
  static int published = -1;
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    return;  // the page load publishes it
  }
  BOOL enabled = UIAccessibilityIsReduceTransparencyEnabled();
  NSString *flag = enabled ? @"true" : @"false";
  NSString *js = [NSString
      stringWithFormat:@"window.__canariReduceTransparency=%@;"
                        "window.dispatchEvent(new CustomEvent('canari:reduce-transparency',{detail:{enabled:%@}}));",
                       flag, flag];
  [webView evaluateJavaScript:js
            completionHandler:^(__unused id result, NSError *error) {
              if (error != nil) {
                NSLog(@"[CanariIOS] ERROR reduce transparency not delivered to the page: %@", CanariErrorReason(error));
              }
            }];
  if ((int)enabled != published) {
    published = (int)enabled;
    if (enabled) {
      NSLog(@"[CanariIOS] Reduce Transparency published to the page: enabled");
    } else {
      NSLog(@"[CanariIOS] Reduce Transparency published to the page: disabled");
    }
  }
}

/// Removes the form accessory bar WebKit draws above the keyboard on every text field - the up and
/// down arrows and "OK", about 45 pt that the composer, the search box and every form lose while
/// typing (finding E of docs/wiki/phone-comparison.md). Canari has no use for field-to-field
/// navigation, and Android's keyboard carries no such bar, so the two phones now type in the same
/// space.
///
/// The bar is the WebView's content view's `inputAccessoryView`. WKWebView exposes no switch for it, so
/// that one object is given a subclass answering nil - the shape every iOS app that hides this bar
/// uses. `WKContentView` is WebKit's own class and is found by its name PREFIX, not imported; when a
/// future iOS renames it the bar comes back, which is a cosmetic regression and is LOGGED rather than
/// hidden. Idempotent, like the transparency above, and applied on every activation because the
/// content view only exists once the page has been created.
static void CanariHideKeyboardAccessoryBar(void) {
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    return;
  }
  static const char *kSubclassName = "CanariNoInputAccessoryContentView";
  Class subclass = NSClassFromString([NSString stringWithUTF8String:kSubclassName]);
  UIView *content = nil;
  for (UIView *candidate in webView.scrollView.subviews) {
    // ALREADY DONE is the common case: every activation after the first lands here. The swap renames
    // the view's class, so the `WKContent` prefix below no longer matches it - which logged "NOT
    // removed" on every return to the foreground of a bar that WAS removed (7 times in one session,
    // iPhone 12, 2026-10-15).
    if (subclass != Nil && [candidate isMemberOfClass:subclass]) {
      return;
    }
    if ([NSStringFromClass([candidate class]) hasPrefix:@"WKContent"]) {
      content = candidate;
      break;
    }
  }
  if (content == nil) {
    NSLog(@"[CanariIOS] keyboard accessory bar NOT removed: no WKContent view under the WebView's scroll view");
    return;
  }
  if (subclass == nil) {
    subclass = objc_allocateClassPair([content class], kSubclassName, 0);
    if (subclass == Nil) {
      NSLog(@"[CanariIOS] keyboard accessory bar NOT removed: could not derive a subclass of %@", [content class]);
      return;
    }
    IMP noAccessory = imp_implementationWithBlock(^id(__unused id self) {
      return nil;
    });
    class_addMethod(subclass, @selector(inputAccessoryView), noAccessory, "@@:");
    objc_registerClassPair(subclass);
  }
  if (![content isMemberOfClass:subclass]) {
    object_setClass(content, subclass);
    NSLog(@"[CanariIOS] keyboard accessory bar removed from %@", NSStringFromClass([content class]));
  }
}

/// Mirrors `g_isInForeground` into the App Group as a file the Notification Service Extension
/// reads (`appInForegroundFile`): in the foreground the app tells a new device on the account in
/// its own alert, and the extension posts nothing. A separate process cannot read the static.
static void CanariSetAppGroupForegroundFlag(BOOL inForeground) {
  NSString *groupPath = CanariAppGroupPath();
  NSURL *container = groupPath == nil ? nil : [NSURL fileURLWithPath:groupPath isDirectory:YES];
  if (!container) {
    NSLog(@"[CanariIOS] App Group unavailable - foreground flag not written");
    return;
  }
  NSURL *flag = [container URLByAppendingPathComponent:@"app_in_foreground"];
  if (inForeground) {
    if (![[NSData data] writeToURL:flag atomically:YES]) {
      NSLog(@"[CanariIOS] foreground flag not written");
    }
  } else {
    NSError *error = nil;
    if (![[NSFileManager defaultManager] removeItemAtURL:flag error:&error] &&
        error.code != NSFileNoSuchFileError) {
      NSLog(@"[CanariIOS] foreground flag not removed: %@", CanariErrorReason(error));
    }
  }
}

/// The Share Extension's banner (`canari_Share/ShareViewController.swift`), removed once its share is
/// in the app: it has done its one job.
static NSString *const kCanariShareNotificationId = @"canari.share.ready";

/// The Darwin notification the Share Extension posts when a share waits in the App Group.
static CFStringRef const kCanariShareReadyNotification = CFSTR("fr.emse.canari.share-ready");

/// Whether a share manifest waits in `dir` - a STAT, never a read, so it answers while the device is
/// locked too (Data Protection guards a file's contents, not its name). NO for a nil `dir`.
static BOOL CanariShareManifestWaits(NSString *dir) {
  if (dir == nil) {
    return NO;
  }
  NSString *manifest = [dir stringByAppendingPathComponent:[NSString stringWithUTF8String:CANARI_SHARE_PENDING_FILE]];
  return [[NSFileManager defaultManager] fileExistsAtPath:manifest];
}

/// Tells a live page a share waits in the app data directory - `canari:incoming-share`, the event
/// Android's MainActivity dispatches - so it drains it now. A page not loaded yet drains the file at
/// mount instead. `why` names the call site in the log.
static void CanariTellPageOfShare(NSString *why) {
  WKWebView *webView = CanariFindWebView();
  if (webView == nil) {
    NSLog(@"[CanariShare] a share waits (%@) before the WebView: the page drains it at mount", why);
    return;
  }
  [webView evaluateJavaScript:@"window.dispatchEvent(new CustomEvent('canari:incoming-share'));"
            completionHandler:^(__unused id result, NSError *error) {
              if (error != nil) {
                NSLog(@"[CanariShare] the page was not told of the share (%@): it drains at its next mount",
                      CanariErrorReason(error));
              }
            }];
  NSLog(@"[CanariShare] a share waits (%@), the page was told", why);
}

/// Carries a share another app made INTO Canari out of the App Group, where the Share Extension left
/// it, into the app's own handoff (`canari_ios_import_app_group_share`, commands/app_group_share.rs),
/// then tells a live page. YES when a share was imported (and the page told).
///
/// NO UIKIT HERE: the bootstrap calls it before the application object exists, where
/// `[UIApplication sharedApplication]` is nil and any question put to it answers NO. A locked device
/// is Rust's to answer, and it answers it safely: `CANARI_SHARE_IMPORT_PROTECTED`, nothing moved and
/// nothing deleted (docs/wiki/frontend/sharing.md, "At rest").
static BOOL CanariImportAppGroupShare(NSString *why) {
  NSString *dataDir = CanariTauriDataDir();
  NSString *cacheDir = CanariTauriCacheDir();
  if (dataDir == nil || cacheDir == nil) {
    NSLog(@"[CanariShare] import (%@) NOT run: the app data or cache directory is unresolved", why);
    return NO;
  }
  int code = canari_ios_import_app_group_share(dataDir.UTF8String, cacheDir.UTF8String);
  // The CODE is the log: the launch call runs before the Rust logger exists.
  switch (code) {
    case CANARI_SHARE_IMPORT_IMPORTED:
      break;
    case CANARI_SHARE_IMPORT_NOTHING:
      return NO;
    case CANARI_SHARE_IMPORT_BUSY:
      NSLog(@"[CanariShare] import (%@): the Share Extension is copying - imported at the next activation", why);
      return NO;
    case CANARI_SHARE_IMPORT_DROPPED:
      NSLog(@"[CanariShare] import (%@) ERROR: the App Group manifest was unreadable and was dropped", why);
      return NO;
    case CANARI_SHARE_IMPORT_PROTECTED:
      NSLog(@"[CanariShare] import (%@): the share is locked with the device - imported once it is unlocked", why);
      return NO;
    case CANARI_SHARE_IMPORT_DROPPED_OVER_LOCKED:
      // A LOSS, and at launch this is its only trace: the Rust logger does not exist yet.
      NSLog(@"[CanariShare] import (%@) ERROR: the share was dropped - the share already waiting is locked with the device and was kept", why);
      return NO;
    case CANARI_SHARE_IMPORT_NO_DIRS:
      NSLog(@"[CanariShare] import (%@) ERROR: the directories did not reach Rust", why);
      return NO;
    case CANARI_SHARE_IMPORT_NO_GROUP:
      NSLog(@"[CanariShare] import (%@) ERROR: the App Group container is unavailable", why);
      return NO;
    case CANARI_SHARE_IMPORT_FAILED:
      NSLog(@"[CanariShare] import (%@) ERROR: the share could not be moved or handed over", why);
      return NO;
    default:
      NSLog(@"[CanariShare] import (%@) ERROR: unknown code %d", why, code);
      return NO;
  }
  [[UNUserNotificationCenter currentNotificationCenter]
      removeDeliveredNotificationsWithIdentifiers:@[ kCanariShareNotificationId ]];
  NSLog(@"[CanariShare] share imported (%@)", why);
  CanariTellPageOfShare(why);
  return YES;
}

/// The import where the application object EXISTS (an activation, the extension's "share ready"),
/// which may therefore ask whether protected data is available. While the device is locked a waiting
/// share cannot be read: the import is not tried - the unlock imports it
/// (`CanariOnProtectedDataAvailable`) - and the deferral is said only when a share waits, so a locked
/// phone that has none logs nothing.
static void CanariImportAppGroupShareIfUnlocked(NSString *why) {
  if (![UIApplication sharedApplication].isProtectedDataAvailable) {
    if (CanariShareManifestWaits(CanariAppGroupPath())) {
      NSLog(@"[CanariShare] import (%@) deferred: the device is locked - imported once it is unlocked", why);
    }
    return;
  }
  CanariImportAppGroupShare(why);
}

/// THE UNLOCK (`UIApplicationProtectedDataDidBecomeAvailable`, which iOS also delivers to an app it
/// resumes after the unlock): what Data Protection held back is readable now. The App Group share is
/// imported, and a share already in the app data directory - one a drain found locked, after a
/// locked launch - is offered to the page: no activation and no import would tell it otherwise, and
/// the page drains only at its mount and on `canari:incoming-share`. An event, not a retry.
static void CanariOnProtectedDataAvailable(void) {
  if (CanariImportAppGroupShare(@"unlock")) {
    return;
  }
  if (CanariShareManifestWaits(CanariTauriDataDir())) {
    CanariTellPageOfShare(@"unlock");
  }
}

/// Says what the launch sweep did: it runs before the Rust logger exists, so its report is the
/// only trace (commands/app_group_share.rs, `CanariShareSweep`). Every failure bit is an ERROR line.
static void CanariLogShareSweep(CanariShareSweep sweep) {
  NSLog(@"[CanariShare] launch sweep: %d orphan share(s), %d leftover file(s) deleted, flags 0x%x",
        sweep.deleted, sweep.leftovers, sweep.flags);
  const uint32_t bits[] = {
      CANARI_SHARE_SWEEP_ALREADY_RAN,
      CANARI_SHARE_SWEEP_NO_DIRS,
      CANARI_SHARE_SWEEP_NO_GROUP,
      CANARI_SHARE_SWEEP_GROUP_BUSY,
      CANARI_SHARE_SWEEP_GROUP_LOCK_FAILED,
      CANARI_SHARE_SWEEP_EPOCH_UNREADABLE,
      CANARI_SHARE_SWEEP_EPOCH_REPAIRED,
      CANARI_SHARE_SWEEP_EPOCH_REPAIR_FAILED,
      CANARI_SHARE_SWEEP_LEFTOVER_FAILED,
      CANARI_SHARE_SWEEP_PROTECTED,
      CANARI_SHARE_SWEEP_CLAIM_RESTORED,
      CANARI_SHARE_SWEEP_CLAIM_LOST,
  };
  NSArray<NSString *> *whats = @[
    @"already ran in this process - nothing done",
    @"ERROR: the directories did not reach Rust - nothing done",
    @"ERROR: the App Group is unavailable - only the app cache was swept",
    @"a capture is running - the App Group is swept next process",
    @"ERROR: the App Group lock failed - not swept",
    @"ERROR: the share epoch is unreadable - every waiting share treated as stale",
    @"ERROR: the App Group epoch was behind the app's (a sign-out's copy had failed) - rewritten",
    @"ERROR: the App Group epoch is behind the app's and could NOT be rewritten",
    @"ERROR: a leftover claim or staging file could not be put back or deleted",
    @"a waiting share is locked with the device - its inbox was left whole",
    @"a share a dead process had claimed was put back - it is offered again",
    @"ERROR: a share a dead process had claimed was deleted - a newer one waits, so it is lost",
  ];
  for (NSUInteger i = 0; i < whats.count; i++) {
    if (sweep.flags & bits[i]) {
      NSLog(@"[CanariShare] launch sweep: %@", whats[i]);
    }
  }
}

/// The extension's "share ready" signal, for an app that is running when the share finishes (an
/// iPad beside the sending app). Darwin notifications arrive on an arbitrary thread.
static void CanariOnShareReady(__unused CFNotificationCenterRef center, __unused void *observer,
                               __unused CFNotificationName name, __unused const void *object,
                               __unused CFDictionaryRef userInfo) {
  dispatch_async(dispatch_get_main_queue(), ^{
    CanariImportAppGroupShareIfUnlocked(@"share ready");
  });
}

/// `UNNotificationSetting` by name - the term the Rust command parses.
static NSString *CanariNotificationSettingName(UNNotificationSetting s) {
  switch (s) {
    case UNNotificationSettingEnabled:
      return @"enabled";
    case UNNotificationSettingDisabled:
      return @"disabled";
    default:
      return @"not-supported";
  }
}

/// `UNAuthorizationStatus` by name - the term the Rust command parses.
static NSString *CanariAuthorizationName(UNAuthorizationStatus s) {
  switch (s) {
    case UNAuthorizationStatusAuthorized:
      return @"granted";
    case UNAuthorizationStatusDenied:
      return @"denied";
    case UNAuthorizationStatusProvisional:
      return @"provisional";
    case UNAuthorizationStatusNotDetermined:
      return @"not-determined";
    default:
      return @"ephemeral";
  }
}

/// WHAT THE OS LETS THIS APP'S NOTIFICATIONS DO, WRITTEN FOR THE PAGE (2026-11-21): one JSON snapshot
/// in the data directory, rewritten at every activation, read by the Rust command
/// `notification_delivery_state` (which pins the shape; file name and keys are shared). READ-ONLY:
/// `getNotificationSettings` never prompts. A failed write is logged and leaves the previous one.
static void CanariWriteNotificationDeliveryState(void) {
  [[UNUserNotificationCenter currentNotificationCenter]
      getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *s) {
        NSString *dir = CanariTauriDataDir();
        if (dir == nil) {
          NSLog(@"[CanariIOS] notification state not written: no data dir");
          return;
        }
        NSString *timeSensitive = @"not-supported";
        if (@available(iOS 15.0, *)) {
          timeSensitive = CanariNotificationSettingName(s.timeSensitiveSetting);
        }
        NSDictionary *snapshot = @{
          @"platform" : @"ios",
          @"authorization" : CanariAuthorizationName(s.authorizationStatus),
          @"alert" : CanariNotificationSettingName(s.alertSetting),
          @"sound" : CanariNotificationSettingName(s.soundSetting),
          @"badge" : CanariNotificationSettingName(s.badgeSetting),
          @"timeSensitive" : timeSensitive,
        };
        NSError *serializeErr = nil;
        NSData *json = [NSJSONSerialization dataWithJSONObject:snapshot options:0 error:&serializeErr];
        if (json == nil) {
          // Domain and code only: an error's text can carry a path.
          NSLog(@"[CanariIOS] notification state not serialized (%@ %ld)", serializeErr.domain,
                (long)serializeErr.code);
          return;
        }
        NSError *err = nil;
        if (![json writeToFile:[dir stringByAppendingPathComponent:@"notification_delivery_state.json"]
                       options:NSDataWritingAtomic
                         error:&err]) {
          NSLog(@"[CanariIOS] notification state not written (%@ %ld)", err.domain, (long)err.code);
          return;
        }
        // The fresh snapshot is on disk: tell the page, so a permission answered in the system
        // dialog or a switch flipped in Settings reaches the server now (event, never a clock).
        dispatch_async(dispatch_get_main_queue(), ^{
          WKWebView *webView = CanariFindWebView();
          // No WebView on a cold launch is EXPECTED and silent: the page's reporter re-reads the
          // snapshot itself once `register-device` has answered, so no event is owed to it then.
          if (webView == nil) return;
          [webView evaluateJavaScript:@"window.dispatchEvent(new CustomEvent('canari:notification-state'));"
                    completionHandler:nil];
        });
      }];
}

static void CanariOnDidBecomeActive(__unused NSNotification *note) {
  CanariUncoverAfterSwitcher();
  CanariWriteNotificationDeliveryState();
  g_isInForeground = true;
  CanariSetAppGroupForegroundFlag(YES);
  CanariPublishActive();
  canari_ios_on_resume();
  CanariApplyWebViewTransparency();
  CanariObserveDocumentScrollRange();
  CanariObserveTheme();
  CanariPublishReduceTransparency();
  CanariObserveDeviceVolume();
  CanariObserveOrientation();
  CanariObserveCamera();
  CanariRegisterCallPageHandlers(@"activation");
  CanariHideKeyboardAccessoryBar();
  CanariPublishSafeAreaInsets();
  // After the publish: the page is edge to edge, so the inset the detach reads is WebKit's alone.
  CanariDetachWebKitKeyboardInset(CanariFindWebView());
  CanariPublishDynamicType();
  CanariProcessPendingPushSecret();
  CanariCheckKeystoreHealth();
  // Before the frontend's first take of the push cache: the key that seals it. Idempotent; the
  // bootstrap ran it already when it could.
  CanariEnsureNativeCacheKey();
  CanariPushCancelMessageNotifications();
  // Pick up whatever the NSE decrypted while we were killed or backgrounded. It writes into the
  // App Group because an extension cannot reach the app's data container; this is the hop that
  // puts those entries where take_fcm_cache will find them, and it must happen before
  // the frontend asks for the cache at login.
  CanariDrainAppGroupFcmCache();
  // A share the Share Extension made while Canari was away - the banner's tap lands here.
  CanariImportAppGroupShareIfUnlocked(@"activation");
  // Refresh the App Group mirror: the push context and the secret (the seed mirror lives there
  // already). Its mls.bin half is no longer what keeps the extension current - every write of the
  // state carries the copy along (`write_slot_mls_bin`, concurrency.rs), since a process killed in
  // the foreground never reaches willResignActive; here it only re-copies the slot as it stands.
  CanariMirrorPushStateToAppGroup();
  // The FCM token, asked for HERE and not at bootstrap. By the time the app is active,
  // registerForRemoteNotifications has run and APNs has usually answered - which is the
  // precondition FIRMessaging has and Android does not, and the one the old bootstrap call could
  // not possibly satisfy. It self-corrects without a timer: this fires on every activation, and the
  // function returns immediately while the APNs token is still absent.
  CanariSyncFcmTokenIfApnsReady();
  NSLog(@"[CanariIOS] didBecomeActive");
}

static void CanariOnWillResignActive(__unused NSNotification *note) {
  // First: the switcher's snapshot follows this notification.
  CanariCoverForSwitcher();
  g_isInForeground = false;
  // FIRST after the flag it reads, before any file write: a frame the page takes from now on is not
  // seen landing.
  CanariPublishActive();
  CanariSetAppGroupForegroundFlag(NO);
  canari_ios_on_pause();
  CanariUnobserveDeviceVolume();
  // Snapshot the push context and secret into the App Group container before suspending
  // (mls.bin already follows each of its writes - see didBecomeActive).
  CanariMirrorPushStateToAppGroup();
  // The quick-action titles are the one native string iOS lets us re-register, and this is the last
  // moment before a notification can be seen - so a language changed in the foreground reaches the
  // buttons before anything shows them. No-op when the locale has not moved.
  CanariRefreshNotificationCategories();
  // Queue a background-processing window now that the app is leaving the foreground, so the OS
  // can drain mls_pending.db while suspended (best-effort; never runs for a force-quit app).
  CanariScheduleBackgroundCleanupTask();
  NSLog(@"[CanariIOS] willResignActive");
}

// ════════════════════════════════════════════════════════════════════════════
// THE LAUNCH URL OF A COLD START - handed to tao's scene delegate, which never reads it
// ════════════════════════════════════════════════════════════════════════════
//
// tao 0.37 (tauri 2.12, #1609) answers `application:configurationForConnectingSceneSession:` for
// every app, so Canari runs on the SCENE lifecycle although its Info.plist declares no scene
// manifest. On that lifecycle a link that LAUNCHES the app arrives once, in the connection options
// of `scene:willConnectToSession:options:` (`URLContexts` for `fr.emse.canari://`, `userActivities`
// for a Universal Link) - never through `application:openURL:options:` or `scene:openURLContexts:`.
// tao's `TaoSceneDelegate` ignores those options, so no `RunEvent::Opened` was ever emitted, the
// deep-link plugin's `getCurrent()` answered null, and every cold-start link opened the app on its
// default page: "Ouvrir dans l'application", a Universal Link, a `post/<id>` deep link (iPhone 12,
// 1.2.3-alpha.5, 2026-10-14). tao 0.35 only answered that configuration for a multi-scene plist,
// which kept the app on the classic lifecycle where `application:openURL:options:` carried it.
//
// The fix hands the options to the two methods tao already implements for a RUNNING app, after its
// own `willConnect` has run. The event loop is already up by then - with no scene manifest tao runs
// `on_app_ready()` from `didFinishLaunching`, and its `connect_scene` skips it - so `willConnect`
// only gives the scene its window, and `Opened` lands exactly as it does for a running app.
// Protocol: docs/wiki/frontend/mobile.md#a-cold-start-on-the-scene-lifecycle-lost-its-link.

typedef void (*CanariSceneWillConnectIMP)(id, SEL, UIScene *, UISceneSession *, UISceneConnectionOptions *);
static CanariSceneWillConnectIMP CanariOrigSceneWillConnect = NULL;

static void CanariSceneWillConnect(id self, SEL _cmd, UIScene *scene, UISceneSession *session,
                                   UISceneConnectionOptions *options) {
  CanariOrigSceneWillConnect(self, _cmd, scene, session, options);
  CanariInstallOrientationHook(@"scene connection");
  // The scene now holds its window, on a background launch too; whether the WebView is in it yet
  // is logged (`registered at scene connection`, or `no WebView yet` and a later point).
  CanariRegisterCallPageHandlers(@"scene connection");
  NSSet<UIOpenURLContext *> *urls = options.URLContexts;
  NSUInteger webActivities = 0;
  for (NSUserActivity *activity in options.userActivities) {
    if ([activity.activityType isEqualToString:NSUserActivityTypeBrowsingWeb]) webActivities++;
  }
  // The count, never the URL: a link may carry a join token.
  NSLog(@"[CanariDeepLink] scene connected with %lu launch url(s) and %lu web activit(ies)",
        (unsigned long)urls.count, (unsigned long)webActivities);
  if (urls.count > 0) {
    if ([self respondsToSelector:@selector(scene:openURLContexts:)]) {
      [(id<UISceneDelegate>)self scene:scene openURLContexts:urls];
    } else {
      NSLog(@"[CanariDeepLink] ERROR: the scene delegate has no scene:openURLContexts: - the launch url is LOST");
    }
  }
  for (NSUserActivity *activity in options.userActivities) {
    if (![activity.activityType isEqualToString:NSUserActivityTypeBrowsingWeb]) continue;
    if ([self respondsToSelector:@selector(scene:continueUserActivity:)]) {
      [(id<UISceneDelegate>)self scene:scene continueUserActivity:activity];
    } else {
      NSLog(@"[CanariDeepLink] ERROR: the scene delegate has no scene:continueUserActivity: - the Universal Link is LOST");
    }
  }
}

/// Wraps `TaoSceneDelegate`'s `scene:willConnectToSession:options:`. Called on
/// UIApplicationDidFinishLaunching, SYNCHRONOUSLY (`queue:nil`): tao registers the class inside
/// `ffi::start_app()`, so it does not exist at bootstrap, and UIKit connects the first scene right
/// after that notification - a block queued on the main queue would run after the link was gone.
static void CanariInstallSceneLaunchUrlHook(void) {
  Class cls = NSClassFromString(@"TaoSceneDelegate");
  Method method = cls ? class_getInstanceMethod(cls, @selector(scene:willConnectToSession:options:)) : NULL;
  if (method == NULL) {
    NSLog(@"[CanariDeepLink] ERROR: TaoSceneDelegate scene:willConnectToSession:options: not found - a cold-start link is LOST");
    return;
  }
  if (CanariOrigSceneWillConnect != NULL) return;
  CanariOrigSceneWillConnect =
      (CanariSceneWillConnectIMP)method_setImplementation(method, (IMP)CanariSceneWillConnect);
  // The proof it came in time is the NEXT line: `scene connected with ...` on every launch. A launch
  // that prints this one and not that one connected its scene first, and lost its link.
  NSLog(@"[CanariDeepLink] launch-url hook installed on TaoSceneDelegate");
}

// ---------------------------------------------------------------------------------------------------
// THE NEW-MAIL WATCHER'S BACKGROUND REFRESH (mail lot 4, D11; docs/wiki/mail-client-transport.md).
//
// iOS freezes the app in the background, so the page's watcher cannot wait on the school mailbox
// there. When the system ALLOWS - best effort, no promise of immediacy (owner, 2026-11-27) - a
// BGAppRefreshTask asks the page for ONE check (`window.__canariMailRefresh`, `mailWatch.svelte.ts`):
// the delta since the device's cursor, notified. Whether to keep asking is the page's fact, read from
// ONE flag file it writes when the want changes (`mail_watch_flag`, `mail_watch.rs`): present while
// the account's switch is on, the server's `mail_mode` on and its mailbox open.
//
// No earliest begin date is set: when to run is the system's decision, and no clock of ours is part
// of it. The request is submitted at every background entry and after every run, while the flag
// says so; a run with the flag gone submits nothing more.
//
// The SECOND wake, since 2026-11-29: the server's periodic mail-check silent push (iOS path A,
// `canari_push.mm`, `CanariHandleMailCheckFrame`). Both wakes run the ONE check below
// (`CanariRunMailCheck`), so the pending-until-the-page-appears rule and the once-only completion are
// written once.
// ---------------------------------------------------------------------------------------------------

/// The task identifier; MUST match BGTaskSchedulerPermittedIdentifiers in Info.plist.
static NSString *const kCanariMailRefreshTaskId = @"fr.emse.canari.mailRefresh";
/// The flag's file name in the app's data directory - `MAIL_WATCH_FLAG_FILE` in `mail_watch.rs`.
static NSString *const kCanariMailWatchFlagFile = @"mail_watch_on";

/// Whether the page last said the refresh is wanted (the flag file exists).
static BOOL CanariMailRefreshWanted(void) {
  NSString *dir = CanariTauriDataDir();
  if (dir == nil) {
    NSLog(@"[CanariMail] no data directory - the refresh is not asked for");
    return NO;
  }
  return [[NSFileManager defaultManager]
      fileExistsAtPath:[dir stringByAppendingPathComponent:kCanariMailWatchFlagFile]];
}

/// Asks the system for the next refresh while the flag says so; withdraws any pending one otherwise.
static void CanariSubmitMailRefresh(void) {
  if (!CanariMailRefreshWanted()) {
    [[BGTaskScheduler sharedScheduler] cancelTaskRequestWithIdentifier:kCanariMailRefreshTaskId];
    NSLog(@"[CanariMail] refresh not wanted - no request pending");
    return;
  }
  BGAppRefreshTaskRequest *request =
      [[BGAppRefreshTaskRequest alloc] initWithIdentifier:kCanariMailRefreshTaskId];
  NSError *error = nil;
  if (![[BGTaskScheduler sharedScheduler] submitTaskRequest:request error:&error]) {
    NSLog(@"[CanariMail] refresh submit failed: code=%ld", (long)error.code);
  } else {
    NSLog(@"[CanariMail] refresh requested");
  }
}

/// The checks waiting for the page (a cold launch in the background, by the system's refresh or by a
/// mail-check push): each one runs when the page appears (`CanariMailRefreshPageAppeared`), bounded
/// by its caller's own budget - whose expiry drops it (`CanariRunMailCheck`'s answer). Main queue only.
static NSMutableArray<void (^)(void)> *g_pendingMailChecks = nil;

/// The page exists now: every check waiting for it runs. Main queue only.
static void CanariMailRefreshPageAppeared(void) {
  if (g_pendingMailChecks.count == 0 || CanariFindWebView() == nil) return;
  NSArray<void (^)(void)> *runs = [g_pendingMailChecks copy];
  [g_pendingMailChecks removeAllObjects];
  NSLog(@"[CanariMail] the page appeared - %lu waiting check(s) run", (unsigned long)runs.count);
  for (void (^run)(void) in runs) run();
}

/// The page's answer to one check, ask `token` (an argument of `callAsyncJavaScript`). The script
/// AWAITS the hook's readiness (`__canariMailRefreshReady`, or the `canari:mail-refresh-ready` event
/// `mailWatch.svelte.ts` dispatches once its facts are read): a page still starting is waited for,
/// never answered "absent". The hook refuses (`expired`) an ask whose token expired meanwhile.
static NSString *const kCanariMailRefreshScript =
    @"if (window.__canariMailRefreshReady !== true) {"
     "  await new Promise((r) => window.addEventListener('canari:mail-refresh-ready', () => r(), { once: true }));"
     "}"
     "return await window.__canariMailRefresh(token);";

/// The budget of ask `token` ended, ORDERED against the ask (`abortBackgroundRefresh`): with the hook
/// loaded, the page abandons the check that serves the ask, or records the token so the ask is
/// refused when it begins; before the hook exists (a cold launch whose ask still awaits readiness),
/// the token is recorded HERE, in the set the hook reads, so that ask never begins a check.
static NSString *const kCanariMailRefreshAbortScript =
    @"if (typeof window.__canariMailRefreshAbort === 'function') {"
     "  window.__canariMailRefreshAbort(token);"
     "} else {"
     "  (window.__canariMailExpired ??= new Set()).add(token);"
     "}";

/// The asks made in this process, so each carries its own token. Main queue only.
static NSUInteger g_mailCheckAsks = 0;

CanariMailCheckExpire CanariRunMailCheck(NSString *origin, CanariMailCheckDone done) {
  __block BOOL completed = NO;
  void (^complete)(BOOL, NSString *) = ^(BOOL success, NSString *why) {
    if (completed) return;
    completed = YES;
    NSLog(@"[CanariMail] %@ check ended: %@ success=%d", origin, why, success);  // log-safe: a fixed origin literal, a fixed reason literal and a BOOL, never a mail
    done(success, why);
  };
  if (!CanariMailRefreshWanted()) {
    complete(YES, @"not-wanted");
    return ^(__unused NSString *why) {};
  }
  NSNumber *token = @(++g_mailCheckAsks);
  void (^ask)(void) = [^{
    WKWebView *webView = CanariFindWebView();
    if (webView == nil) {
      complete(NO, @"no-page");
      return;
    }
    [webView callAsyncJavaScript:kCanariMailRefreshScript
                       arguments:@{@"token" : token}
                         inFrame:nil
                  inContentWorld:WKContentWorld.pageWorld
               completionHandler:^(id result, NSError *error) {
                 if (error != nil) {
                   complete(NO, @"page-error");
                   return;
                 }
                 NSString *answer = [result isKindOfClass:[NSString class]] ? result : @"";
                 // `watching`: the page's loop is the watch (the app on screen) - nothing was read for
                 // this wake, so it is a success that reports no new data, never `page-done`.
                 if ([answer isEqualToString:@"done"]) complete(YES, @"page-done");
                 else if ([answer isEqualToString:@"off"]) complete(YES, @"page-off");
                 else if ([answer isEqualToString:@"watching"]) complete(YES, @"page-watching");
                 else if ([answer isEqualToString:@"expired"]) complete(NO, @"page-expired");
                 else complete(NO, @"page-not-done");
               }];
  } copy];
  if (CanariFindWebView() == nil) {
    // A cold launch: the page does not exist yet. Asked when it appears, within the caller's budget.
    NSLog(@"[CanariMail] %@ check waits for the page", origin);  // log-safe: a fixed origin literal
    if (g_pendingMailChecks == nil) g_pendingMailChecks = [NSMutableArray array];
    [g_pendingMailChecks addObject:ask];
  } else {
    ask();
  }
  return ^(NSString *why) {
    BOOL waiting = [g_pendingMailChecks indexOfObjectIdenticalTo:ask] != NSNotFound;
    [g_pendingMailChecks removeObjectIdenticalTo:ask];
    if (!completed && !waiting) {
      // The page was asked and has not answered: its check is abandoned there too - or, when it has
      // not begun yet, refused when it does (`abortBackgroundRefresh`, mailWatch.svelte.ts) - so a
      // read frozen across this suspension never holds the next wake's check. Sent AFTER the ask on
      // the same page, so the page sees the ask's token expire before or as it would begin.
      [CanariFindWebView() callAsyncJavaScript:kCanariMailRefreshAbortScript
                                     arguments:@{@"token" : token}
                                       inFrame:nil
                                inContentWorld:WKContentWorld.pageWorld
                             completionHandler:nil];
    }
    complete(NO, why);
  };
}

/// Registers the refresh's launch handler. MUST run before the app finishes launching (same rule as
/// `CanariRegisterBackgroundTasks`): called from `canari_ios_bootstrap`.
static void CanariRegisterMailRefreshTask(void) {
  [[BGTaskScheduler sharedScheduler]
      registerForTaskWithIdentifier:kCanariMailRefreshTaskId
                         usingQueue:dispatch_get_main_queue()
                      launchHandler:^(__kindof BGTask *task) {
                        // The system keeps one pending request per identifier: the next one first.
                        CanariSubmitMailRefresh();
                        CanariMailCheckExpire expire =
                            CanariRunMailCheck(@"refresh", ^(BOOL success, __unused NSString *why) {
                              [task setTaskCompletedWithSuccess:success];
                            });
                        // The system's own end of the budget: a check still waiting for the page
                        // is dropped, and the task completed once (`CanariRunMailCheck`'s guard).
                        task.expirationHandler = ^{
                          dispatch_async(dispatch_get_main_queue(), ^{
                            expire(@"expired");
                          });
                        };
                      }];
  NSLog(@"[CanariMail] refresh handler registered");
}

void canari_ios_bootstrap(void) {
  NSLog(@"[CanariIOS] bootstrap dataDir=%@", CanariTauriDataDir());
  NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
  [nc addObserverForName:UIApplicationDidFinishLaunchingNotification
                  object:nil
                   queue:nil
              usingBlock:^(__unused NSNotification *note) {
                CanariInstallSceneLaunchUrlHook();
                CanariInstallOrientationHook(@"launch");
              }];
  [nc addObserverForName:UIApplicationDidBecomeActiveNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(NSNotification *note) {
                CanariOnDidBecomeActive(note);
              }];
  [nc addObserverForName:UIApplicationWillResignActiveNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(NSNotification *note) {
                CanariOnWillResignActive(note);
              }];
  // ON SCREEN OR NOT - the background/foreground pair, never the active pair (see g_isOnScreen).
  [nc addObserverForName:UIApplicationDidFinishLaunchingNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                // A launch by a push or a background task starts off screen.
                g_isOnScreen = [UIApplication sharedApplication].applicationState != UIApplicationStateBackground;
              }];
  [nc addObserverForName:UIApplicationDidEnterBackgroundNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                g_isOnScreen = false;
                g_resumePending = false;
                g_resumeOpening = nil;
                // No stale camera flag survives the background: the page re-arms it on its return
                // if its camera is still live (`cameraHardware.svelte.ts`).
                CanariApplyCameraArmed(NO, @"didEnterBackground");
                CanariPublishForeground(nil);
                // The new-mail watcher cannot wait in the background: the system's refresh may.
                CanariSubmitMailRefresh();
              }];
  // The resume BEGINS here and is announced when it completes (`g_resumePending`): a tapped
  // notification reaches the delegate in between, and its link rides the edge.
  [nc addObserverForName:UIApplicationWillEnterForegroundNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                g_resumePending = true;
              }];
  // THE RESUME IS PUBLISHED WHEN A TAP THAT CAUSED IT HAS HAD ITS CHANCE TO BE NOTED, IN EITHER
  // ORDER. UIKit does not promise whether `didReceiveNotificationResponse` runs before or after
  // `didBecomeActive` (with scenes it can come after). So `didBecomeActive` does not publish: it asks
  // the notification center a question and publishes from the ANSWER, on the main queue. A response
  // that caused this activation either came with the activation itself (FrontBoard's scene action,
  // handled before the activation completes) or on the notification center's own connection. That
  // the connection delivers the response before the answer to a question asked AFTER it was sent is
  // LIKELY BUT UNPROVEN: Apple documents no such ordering, so it is an ordering argument, not a
  // delay, and it is what device-verification LA steps 5 and 8 measure (the two NSLogs below, read
  // against `[RESUME-OPEN]`, show whether the tap was noted before the edge was published).
  //
  // Only the didBecomeActive that completes a resume publishes; one after Control Center or a Face
  // ID sheet finds no resume pending, says nothing, and drops any link a cold launch left behind.
  [nc addObserverForName:UIApplicationDidBecomeActiveNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                if (!g_resumePending) {
                  g_resumeOpening = nil;
                  return;
                }
                NSLog(@"[CanariIOS] didBecomeActive: awaiting the notification-center round trip "
                      @"before publishing the edge (opening noted so far: %@)",
                      g_resumeOpening ? @"yes" : @"no");
                [[UNUserNotificationCenter currentNotificationCenter]
                    getNotificationSettingsWithCompletionHandler:^(__unused UNNotificationSettings *s) {
                      dispatch_async(dispatch_get_main_queue(), ^{
                        // Left again meanwhile (didEnterBackground cleared it): nothing to publish.
                        if (!g_resumePending) return;
                        g_resumePending = false;
                        g_isOnScreen = true;
                        NSString *opening = g_resumeOpening;
                        g_resumeOpening = nil;
                        NSLog(@"[CanariIOS] round trip answered: publishing the foreground edge "
                              @"(opening: %@)",
                              opening ? @"yes" : @"no");
                        CanariPublishForeground(opening);
                      });
                    }];
              }];
  [nc addObserverForName:UIKeyboardWillChangeFrameNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(NSNotification *note) {
                CanariApplyKeyboardLayout(note);
              }];
  // The change itself. Activations already cover a size changed in Settings or Control Center
  // (dismissing Control Center fires didBecomeActive); this observer is extra coverage for any
  // change that reaches the app without one.
  [nc addObserverForName:UIContentSizeCategoryDidChangeNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                CanariPublishDynamicType();
              }];
  [nc addObserverForName:UIAccessibilityReduceTransparencyStatusDidChangeNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                CanariPublishReduceTransparency();
              }];
  CanariRequestNotificationPermission();
  CanariSetupFirebaseIfAvailable();
  CanariPushSetup();
  // Register the BGProcessingTask handler here (before ffi::start_app()/UIApplicationMain):
  // BGTaskScheduler requires every launch handler to be registered before the app finishes
  // launching, and registering later (e.g. from the DidFinishLaunching observer) would throw.
  CanariRegisterBackgroundTasks();
  // The new-mail watcher's refresh (mail lot 4), under the same deadline.
  CanariRegisterMailRefreshTask();
  // The parts an upload left with the phone when the app was left.
  CanariAwayUploadStart();
  [nc addObserverForName:UIApplicationDidFinishLaunchingNotification
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                dispatch_async(dispatch_get_main_queue(), ^{
                  [[UIApplication sharedApplication] registerForRemoteNotifications];
                  NSLog(@"[CanariIOS] registerForRemoteNotifications");
                });
              }];
  CanariProcessPendingPushSecret();
  CanariCheckKeystoreHealth();
  // The native cache key before any push can be handled by this process (the activation runs it
  // again).
  CanariEnsureNativeCacheKey();
  // Cold start: drain before the WebView exists, so the very first take_fcm_cache of
  // this launch already sees the pushes handled while the app was killed.
  CanariDrainAppGroupFcmCache();
  // A share into Canari: first the sweep, once per process and before any page exists to be staging
  // a copy (Android sweeps at its first onCreate for the same reason), then the import, so the
  // page's first drain finds it.
  // NO UIKIT QUESTION HERE: the application object does not exist yet (`ffi::start_app()` creates
  // it), so asking it whether protected data is available answers NO on every launch. A launch
  // while the device is locked (a push) is Rust's to answer: a locked manifest leaves its inbox
  // whole (SWEEP_PROTECTED) and its share in place (CANARI_SHARE_IMPORT_PROTECTED).
  NSString *shareDataDir = CanariTauriDataDir();
  NSString *shareCacheDir = CanariTauriCacheDir();
  if (shareDataDir != nil && shareCacheDir != nil) {
    CanariShareSweep sweep = canari_ios_sweep_shared_inboxes(shareDataDir.UTF8String, shareCacheDir.UTF8String);
    CanariLogShareSweep(sweep);
  } else {
    NSLog(@"[CanariShare] launch sweep NOT run: the app data or cache directory is unresolved");
  }
  CanariImportAppGroupShare(@"launch");
  [nc addObserverForName:UIApplicationProtectedDataDidBecomeAvailable
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(__unused NSNotification *note) {
                CanariOnProtectedDataAvailable();
              }];
  CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), NULL, CanariOnShareReady,
                                  kCanariShareReadyNotification, NULL,
                                  CFNotificationSuspensionBehaviorDeliverImmediately);
  // Start the keyboard media bridge (WP-XP-6). The WKWebView is not yet created at this point
  // (Tauri/wry creates it inside ffi::start_app() which runs after us), so we pass nil and the
  // bridge will find the WebView lazily on the first UIApplicationDidBecomeActiveNotification.
  CanariKeyboardMediaStart(nil);
}

bool canari_ios_is_in_foreground(void) { return g_isInForeground; }
