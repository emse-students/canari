#pragma once

#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

/// THE PARTS A PAGE LEAVES WITH THE PHONE WHEN THE APP IS LEFT (`CanariAwayUpload.mm`,
/// docs/wiki/services/media-streaming-upload.md). Every function is called on the main thread.

/// Recreates the background URLSession at each launch, so that what it finished meanwhile is told,
/// and, on a launch to the foreground, deletes the parts no task will send. Called once, from `canari_ios_bootstrap`.
void CanariAwayUploadStart(void);

/// Answers `webkit.messageHandlers.canariUpload` on this WebView; nothing on the one already done.
void CanariAwayUploadObserve(WKWebView *_Nonnull webView);

/// Adds `application:handleEventsForBackgroundURLSession:completionHandler:` to the app delegate.
/// Returns whether it was added, so the caller re-assigns the delegate.
BOOL CanariAwayUploadInstallDelegateHook(void);
