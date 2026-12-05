#pragma once

/// Installs the iOS lifecycle observers and the push handler (Firebase when available).
/// Appele depuis `main.mm` avant `ffi::start_app()`.
void canari_ios_bootstrap(void);

/// True while the app is in the foreground (mirror of `MainActivity.isInForeground`).
bool canari_ios_is_in_foreground(void);

#ifdef __OBJC__
#import <Foundation/Foundation.h>
/// A notification tap that resumes the app: its link rides the foreground edge the resume publishes,
/// so the page does not read the conversation left on screen (`resumeOpening.svelte.ts`).
void CanariNoteResumeOpening(NSString *_Nonnull deepLink);

/// How one new-mail check ended: `success` for a check that ran, was not wanted or found the page's
/// loop watching, and a fixed reason literal (`page-done`, `page-off`, `page-watching`, `not-wanted`,
/// `no-page`, `page-error`, `page-expired`, `page-not-done`, or the caller's own, `expired`).
typedef void (^CanariMailCheckDone)(BOOL success, NSString *_Nonnull why);
/// Drops a check still waiting for the page and completes it as `why` - its caller's budget ended.
/// Completes nothing more when the check already ended.
typedef void (^CanariMailCheckExpire)(NSString *_Nonnull why);

/// ONE new-mail check by the page (`window.__canariMailRefresh`, `mailWatch.svelte.ts`), the one path
/// both background wakes take: the system's refresh (`BGAppRefreshTask`) and the mail-check silent
/// push (`canari_push.mm`). Nothing when the page's flag says the watch is not wanted; on a cold
/// launch, pending until the page appears. `done` is called EXACTLY ONCE, on the main queue. Main
/// queue only. `origin` is a fixed literal, for the log.
CanariMailCheckExpire _Nonnull CanariRunMailCheck(NSString *_Nonnull origin,
                                                  CanariMailCheckDone _Nonnull done);
#endif
