#import "CanariAwayUpload.h"
#import "canari_rust_bridge.h"

#import <objc/runtime.h>
#include <unistd.h>

// THE iOS HALF OF THE HAND-OFF (docs/wiki/services/media-streaming-upload.md; Android's is
// `AwayUploadWorker.kt`). The page seals the parts the server does not hold and posts them here, with
// the session's upload ticket; each is written to Library/Caches/upload-away/<session>/<index>.part
// and given to a BACKGROUND URLSession, which the system runs with the app suspended or ended. A
// session cannot be completed from here: the file is published when the app is opened again. A task
// says what it is in its description, "<session>/<index>/<failed tries>/<ticket end>", which outlives
// the process. The decisions (verdict, ids, address, delay) are Rust's, `mobile::away_upload`.

static NSString *const kCanariAwaySessionId = @"fr.emse.canari.upload-away";

/// What `canari_away_part_verdict` answers.
static const int32_t kCanariPartSent = 0;
static const int32_t kCanariPartDrop = 1;
/// The longest a ticket lives (`UPLOAD_TICKET_MAX_MS`): counted from the hand-off, an upper bound.
static const uint64_t kCanariTicketSecs = 24 * 60 * 60;

static NSURLSession *g_awaySession = nil;
/// The system's handler of a background launch, called once every event is settled. Main queue only.
static void (^g_awaySystemDone)(void) = nil;
/// Keeps the app running while the page hands its parts over. Main queue only.
static UIBackgroundTaskIdentifier g_awayHold = 0;
static BOOL g_awayHolding = NO;
/// The sessions the page is still handing over; the hold ends with the last one. Main queue only.
static NSMutableSet<NSString *> *g_awayHanding = nil;

/// The one queue of the files and of the tasks' set, so that a write, a cancel and an answer are
/// done in the order they were asked for. The session's delegate queue is another one, and never
/// waits for this one.
static dispatch_queue_t CanariAwayQueue(void) {
  static dispatch_queue_t queue;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    queue = dispatch_queue_create("fr.emse.canari.upload-away", DISPATCH_QUEUE_SERIAL);
  });
  return queue;
}

static NSURL *CanariAwayRoot(void) {
  NSURL *caches = [NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory
                                                       inDomains:NSUserDomainMask].firstObject;
  return [caches URLByAppendingPathComponent:@"upload-away" isDirectory:YES];
}

static NSURL *CanariAwayDir(NSString *uploadId) {
  return [CanariAwayRoot() URLByAppendingPathComponent:uploadId isDirectory:YES];
}

static NSURL *CanariAwayPartFile(NSString *uploadId, NSInteger index) {
  return [CanariAwayDir(uploadId)
      URLByAppendingPathComponent:[NSString stringWithFormat:@"%ld.part", (long)index]];
}

static void CanariAwayDelete(NSURL *url, NSString *what) {
  NSError *error = nil;
  if ([NSFileManager.defaultManager fileExistsAtPath:url.path] &&
      ![NSFileManager.defaultManager removeItemAtURL:url error:&error]) {
    NSLog(@"[UPLOAD-AWAY] %@ left in the cache, code=%ld", what, (long)error.code); // log-safe: a fixed word and a code
  }
}

static NSURLSession *CanariAwaySession(void);

/// Ends the tasks whose description starts with `prefix` (every task when empty), and returns once
/// they are cancelled. On `CanariAwayQueue`.
static void CanariAwayCancelTasks(NSString *prefix) {
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  [CanariAwaySession() getAllTasksWithCompletionHandler:^(NSArray<__kindof NSURLSessionTask *> *tasks) {
    NSUInteger ended = 0;
    for (NSURLSessionTask *task in tasks) {
      if (prefix.length == 0 || [task.taskDescription hasPrefix:prefix]) {
        [task cancel];
        ended++;
      }
    }
    NSLog(@"[UPLOAD-AWAY] %lu task(s) cancelled", (unsigned long)ended); // log-safe: a count of tasks
    dispatch_semaphore_signal(done);
  }];
  dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
}

/// Gives one part file to the session. On `CanariAwayQueue`.
static void CanariAwayResume(NSURLRequest *request, NSString *uploadId, NSInteger index,
                             NSUInteger attempt, uint64_t expires, NSTimeInterval delay) {
  NSURLSessionUploadTask *task =
      [CanariAwaySession() uploadTaskWithRequest:request
                                        fromFile:CanariAwayPartFile(uploadId, index)];
  task.taskDescription =
      [NSString stringWithFormat:@"%@/%ld/%lu/%llu", uploadId, (long)index, (unsigned long)attempt,
                                 (unsigned long long)expires];
  if (delay > 0) task.earliestBeginDate = [NSDate dateWithTimeIntervalSinceNow:delay];
  [task resume];
}

/// What one ended task means for its part. On `CanariAwayQueue`.
static void CanariAwaySettle(NSURLSessionTask *task, NSData *body, NSError *error) {
  NSArray<NSString *> *parts = [task.taskDescription componentsSeparatedByString:@"/"];
  if (parts.count != 4 || !canari_away_is_upload_id(parts[0].UTF8String)) {
    NSLog(@"[UPLOAD-AWAY] a task that names no part ended, nothing done");
    return;
  }
  NSString *uploadId = parts[0];
  NSInteger index = parts[1].integerValue;
  NSUInteger attempt = (NSUInteger)parts[2].integerValue;
  uint64_t expires = (uint64_t)parts[3].longLongValue;
  NSURL *file = CanariAwayPartFile(uploadId, index);
  if (![NSFileManager.defaultManager fileExistsAtPath:file.path]) {
    NSLog(@"[UPLOAD-AWAY] session %@ part %ld ended after its file was deleted", uploadId, (long)index); // log-safe: a random session id and an index
    return;
  }
  if (error.code == NSURLErrorCancelled) {
    // Ours, or the system's (a force quit): the file stays, the page reads the server on return.
    NSLog(@"[UPLOAD-AWAY] session %@ part %ld cancelled", uploadId, (long)index); // log-safe: a random session id and an index
    return;
  }
  int32_t verdict;
  if (error != nil) {
    NSLog(@"[UPLOAD-AWAY] session %@ part %ld got no answer, code=%ld", uploadId, (long)index, (long)error.code); // log-safe: a random session id, an index, a code
    verdict = canari_away_part_verdict(0, "");
  } else {
    NSString *text = [[NSString alloc] initWithData:body ?: [NSData data] encoding:NSUTF8StringEncoding];
    NSInteger status = [task.response isKindOfClass:NSHTTPURLResponse.class]
                           ? ((NSHTTPURLResponse *)task.response).statusCode
                           : 0;
    verdict = canari_away_part_verdict((int32_t)status, text.UTF8String ?: "");
    NSLog(@"[UPLOAD-AWAY] session %@ part %ld answered %ld, verdict=%d", uploadId, (long)index, (long)status, verdict); // log-safe: a random session id, an index, a status code
  }
  if (verdict == kCanariPartSent) {
    CanariAwayDelete(file, @"a sent part");
    // Refuses a directory that still holds a part.
    rmdir(CanariAwayDir(uploadId).fileSystemRepresentation);
  } else if (verdict == kCanariPartDrop) {
    NSLog(@"[UPLOAD-AWAY] session %@ refused by the API, every part dropped", uploadId); // log-safe: a random session id
    CanariAwayDelete(CanariAwayDir(uploadId), @"a refused session");
    CanariAwayCancelTasks([uploadId stringByAppendingString:@"/"]);
  } else {
    int64_t delay = canari_away_next_retry_secs(
        (uint32_t)attempt, (uint64_t)NSDate.date.timeIntervalSince1970, expires);
    if (delay < 0 || task.originalRequest == nil) {
      NSLog(@"[UPLOAD-AWAY] session %@ part %ld given up after %lu tries, the app sends it on return", uploadId, (long)index, (unsigned long)(attempt + 1)); // log-safe: a random session id, an index and a count
      CanariAwayDelete(file, @"a given up part");
      rmdir(CanariAwayDir(uploadId).fileSystemRepresentation);
      return;
    }
    NSLog(@"[UPLOAD-AWAY] session %@ part %ld asked again in %lld s", uploadId, (long)index, (long long)delay); // log-safe: a random session id, an index, a delay
    CanariAwayResume(task.originalRequest, uploadId, index, attempt + 1, expires, delay);
  }
}

@interface CanariAwaySessionDelegate : NSObject <NSURLSessionDataDelegate>
@end
@implementation CanariAwaySessionDelegate {
  /// The answers being received, by task. Delegate queue only.
  NSMutableDictionary<NSNumber *, NSMutableData *> *_bodies;
}
- (instancetype)init {
  if ((self = [super init])) _bodies = [NSMutableDictionary new];
  return self;
}
- (void)URLSession:(NSURLSession *)session
          dataTask:(NSURLSessionDataTask *)dataTask
    didReceiveData:(NSData *)data {
  NSMutableData *body = _bodies[@(dataTask.taskIdentifier)];
  if (body == nil) _bodies[@(dataTask.taskIdentifier)] = body = [NSMutableData new];
  [body appendData:data];
}
- (void)URLSession:(NSURLSession *)session
                    task:(NSURLSessionTask *)task
    didCompleteWithError:(NSError *)error {
  NSData *body = _bodies[@(task.taskIdentifier)];
  [_bodies removeObjectForKey:@(task.taskIdentifier)];
  dispatch_async(CanariAwayQueue(), ^{
    CanariAwaySettle(task, body, error);
  });
}
- (void)URLSessionDidFinishEventsForBackgroundURLSession:(NSURLSession *)session {
  // Behind every settle already queued, so the process is not suspended under one.
  dispatch_async(CanariAwayQueue(), ^{
    dispatch_async(dispatch_get_main_queue(), ^{
      void (^done)(void) = g_awaySystemDone;
      g_awaySystemDone = nil;
      NSLog(@"[UPLOAD-AWAY] background events settled, system told=%d", done != nil); // log-safe: a yes or no flag
      if (done) done();
    });
  });
}
@end

static NSURLSession *CanariAwaySession(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSURLSessionConfiguration *config = [NSURLSessionConfiguration
        backgroundSessionConfigurationWithIdentifier:kCanariAwaySessionId];
    config.sessionSendsLaunchEvents = YES;
    config.discretionary = NO;
    // `RESUMABLE_PARTS_IN_FLIGHT` of the page (`resumableUpload.ts`).
    config.HTTPMaximumConnectionsPerHost = 2;
    // A task waiting for a network ends with its ticket, not after the default week.
    config.timeoutIntervalForResource = kCanariTicketSecs;
    g_awaySession = [NSURLSession sessionWithConfiguration:config
                                                  delegate:[CanariAwaySessionDelegate new]
                                             delegateQueue:nil];
  });
  return g_awaySession;
}

static void CanariAwayRelease(NSString *why) {
  [g_awayHanding removeAllObjects];
  if (!g_awayHolding) return;
  g_awayHolding = NO;
  NSLog(@"[UPLOAD-AWAY] background time given back: %@", why); // log-safe: a fixed word
  [UIApplication.sharedApplication endBackgroundTask:g_awayHold];
}

/// Asks for background time at the first part of a hand-off, so that the page is not suspended
/// between two. The system ends it if the app does not.
static void CanariAwayHoldApp(NSString *uploadId) {
  if (g_awayHanding == nil) g_awayHanding = [NSMutableSet new];
  [g_awayHanding addObject:uploadId];
  if (g_awayHolding) return;
  g_awayHold = [UIApplication.sharedApplication
      beginBackgroundTaskWithName:@"canari-upload-away"
                expirationHandler:^{
                  CanariAwayRelease(@"expired");
                }];
  if (g_awayHold == UIBackgroundTaskInvalid) {
    NSLog(@"[UPLOAD-AWAY] ERROR no background time granted: the page may be suspended mid hand-off");
    return;
  }
  g_awayHolding = YES;
}

/// `canariUpload.done` or a cancel: the page hands nothing more of this session over.
static void CanariAwayHandedOver(NSString *uploadId) {
  [g_awayHanding removeObject:uploadId];
  if (g_awayHanding.count == 0) CanariAwayRelease(@"handed over");
}

/// `canariUpload.part`: writes the sealed part and gives it to the session; `reply` is `true` once
/// the task exists, called on the main queue.
static void CanariAwayPart(NSDictionary *body, void (^reply)(id, NSString *)) {
  NSString *uploadId = [body[@"uploadId"] isKindOfClass:NSString.class] ? body[@"uploadId"] : nil;
  NSString *base = [body[@"url"] isKindOfClass:NSString.class] ? body[@"url"] : nil;
  NSString *ticket = [body[@"ticket"] isKindOfClass:NSString.class] ? body[@"ticket"] : nil;
  NSString *base64 = [body[@"base64"] isKindOfClass:NSString.class] ? body[@"base64"] : nil;
  NSNumber *index = [body[@"index"] isKindOfClass:NSNumber.class] ? body[@"index"] : nil;
#if DEBUG
  bool debug = true;
#else
  bool debug = false;
#endif
  if (uploadId == nil || base == nil || ticket == nil || base64 == nil || index == nil ||
      index.integerValue < 0 || !canari_away_is_upload_id(uploadId.UTF8String) ||
      !canari_away_url_accepted(base.UTF8String, debug)) {
    NSLog(@"[UPLOAD-AWAY] part refused: not a session id, a part index and an https address");
    reply(@NO, nil);
    return;
  }
  NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"%@/%@/parts/%ld", base, uploadId,
                                                               (long)index.integerValue]];
  if (url == nil) {
    NSLog(@"[UPLOAD-AWAY] part refused: the address does not parse");
    reply(@NO, nil);
    return;
  }
  CanariAwayHoldApp(uploadId);
  dispatch_async(CanariAwayQueue(), ^{
    BOOL kept = NO;
    NSData *bytes = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
    NSError *error = nil;
    if (bytes == nil) {
      NSLog(@"[UPLOAD-AWAY] part: not base64, not written");
    } else if (![NSFileManager.defaultManager createDirectoryAtURL:CanariAwayDir(uploadId)
                                       withIntermediateDirectories:YES
                                                        attributes:nil
                                                             error:&error] ||
               ![bytes writeToURL:CanariAwayPartFile(uploadId, index.integerValue)
                          options:NSDataWritingAtomic
                            error:&error]) {
      NSLog(@"[UPLOAD-AWAY] part not written, the app sends it on return, code=%ld", (long)error.code); // log-safe: a system error code
    } else {
      NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
      request.HTTPMethod = @"PUT";
      [request setValue:ticket forHTTPHeaderField:@"X-Upload-Ticket"];
      [request setValue:@"application/octet-stream" forHTTPHeaderField:@"Content-Type"];
      uint64_t expires = (uint64_t)NSDate.date.timeIntervalSince1970 + kCanariTicketSecs;
      CanariAwayResume(request, uploadId, index.integerValue, 0, expires, 0);
      NSLog(@"[UPLOAD-AWAY] session %@ part %ld given to the system", uploadId, (long)index.integerValue); // log-safe: a random session id and an index
      kept = YES;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
      reply(@(kept), nil);
    });
  });
}

/// `canariUpload.cancel` (`uploadId`) and `cancelAll` (nil): the tasks end and the files go.
static void CanariAwayCancel(NSString *uploadId) {
  if (uploadId != nil) {
    CanariAwayHandedOver(uploadId);
  } else {
    CanariAwayRelease(@"cancel all");
  }
  dispatch_async(CanariAwayQueue(), ^{
    CanariAwayCancelTasks(uploadId ? [uploadId stringByAppendingString:@"/"] : @"");
    CanariAwayDelete(uploadId ? CanariAwayDir(uploadId) : CanariAwayRoot(), @"cancelled parts");
  });
}

@interface CanariAwayUploadHandler : NSObject <WKScriptMessageHandlerWithReply>
@end
@implementation CanariAwayUploadHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(void (^)(id _Nullable reply, NSString *_Nullable errorMessage))replyHandler {
  // The app's own top frame only: what is posted here is sent to the address it names.
  BOOL ours = message.frameInfo.isMainFrame &&
              [message.frameInfo.securityOrigin.protocol isEqualToString:@"tauri"];
#if DEBUG
  ours = message.frameInfo.isMainFrame;
#endif
  NSDictionary *body = [message.body isKindOfClass:NSDictionary.class] ? message.body : nil;
  NSString *method = [body[@"m"] isKindOfClass:NSString.class] ? body[@"m"] : nil;
  NSString *uploadId = [body[@"uploadId"] isKindOfClass:NSString.class] ? body[@"uploadId"] : nil;
  if (!ours) {
    NSLog(@"[UPLOAD-AWAY] message refused: not the app's own top frame");
    replyHandler(@NO, nil);
  } else if ([method isEqualToString:@"part"]) {
    CanariAwayPart(body, replyHandler);
  } else if ([method isEqualToString:@"done"] && uploadId != nil) {
    CanariAwayHandedOver(uploadId);
    replyHandler(@YES, nil);
  } else if ([method isEqualToString:@"cancel"] && uploadId != nil &&
             canari_away_is_upload_id(uploadId.UTF8String)) {
    CanariAwayCancel(uploadId);
    replyHandler(@YES, nil);
  } else if ([method isEqualToString:@"cancelAll"]) {
    CanariAwayCancel(nil);
    replyHandler(@YES, nil);
  } else {
    NSLog(@"[UPLOAD-AWAY] message refused: unknown method or no session id");
    replyHandler(@NO, nil);
  }
}
@end

void CanariAwayUploadObserve(WKWebView *webView) {
  static __weak WKWebView *registeredOn = nil;
  if (webView == registeredOn) return;
  registeredOn = webView;
  WKUserContentController *controller = webView.configuration.userContentController;
  [controller removeScriptMessageHandlerForName:@"canariUpload" contentWorld:WKContentWorld.pageWorld];
  [controller addScriptMessageHandlerWithReply:[CanariAwayUploadHandler new]
                                  contentWorld:WKContentWorld.pageWorld
                                          name:@"canariUpload"];
  NSLog(@"[UPLOAD-AWAY] answering the page");
}

/// Deletes the directories no task will send: a force quit cancels the tasks and leaves the files.
static void CanariAwaySweep(void) {
  dispatch_async(CanariAwayQueue(), ^{
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    NSMutableSet<NSString *> *live = [NSMutableSet new];
    [CanariAwaySession() getAllTasksWithCompletionHandler:^(NSArray<__kindof NSURLSessionTask *> *tasks) {
      for (NSURLSessionTask *task in tasks) {
        NSString *uploadId = [task.taskDescription componentsSeparatedByString:@"/"].firstObject;
        if (uploadId) [live addObject:uploadId];
      }
      dispatch_semaphore_signal(done);
    }];
    dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
    NSArray<NSURL *> *dirs = @[];
    NSError *error = nil;
    if ([NSFileManager.defaultManager fileExistsAtPath:CanariAwayRoot().path]) {
      dirs = [NSFileManager.defaultManager contentsOfDirectoryAtURL:CanariAwayRoot()
                                         includingPropertiesForKeys:nil
                                                            options:0
                                                              error:&error];
      if (dirs == nil) {
        NSLog(@"[UPLOAD-AWAY] ERROR the parts directory cannot be listed, nothing swept, code=%ld", (long)error.code); // log-safe: a system error code
        return;
      }
    }
    NSUInteger swept = 0;
    for (NSURL *dir in dirs) {
      if (![live containsObject:dir.lastPathComponent]) {
        CanariAwayDelete(dir, @"an orphaned session");
        swept++;
      }
    }
    NSLog(@"[UPLOAD-AWAY] launch: %lu session(s) still sending, %lu swept", (unsigned long)live.count, (unsigned long)swept); // log-safe: two counts
  });
}

void CanariAwayUploadStart(void) {
  NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
  [center addObserverForName:UIApplicationDidFinishLaunchingNotification
                      object:nil
                       queue:NSOperationQueue.mainQueue
                  usingBlock:^(__unused NSNotification *note) {
                    // So that what the tasks did while the process was gone is told at once.
                    CanariAwaySession();
                  }];
  [center addObserverForName:UIApplicationDidBecomeActiveNotification
                      object:nil
                       queue:NSOperationQueue.mainQueue
                  usingBlock:^(__unused NSNotification *note) {
                    CanariAwayRelease(@"active");
                    // On the first activation and not at launch: a user launch on the scene
                    // lifecycle may report Background, and a push launch is opened only later.
                    static dispatch_once_t swept;
                    dispatch_once(&swept, ^{
                      NSLog(@"[UPLOAD-AWAY] first activation: sweeping orphaned sessions");
                      CanariAwaySweep();
                    });
                  }];
}

static void CanariAwayHandleEvents(id self, SEL _cmd, UIApplication *application, NSString *identifier,
                                   void (^completionHandler)(void)) {
  if (![identifier isEqualToString:kCanariAwaySessionId]) {
    NSLog(@"[UPLOAD-AWAY] events of a session that is not ours, answered at once");
    completionHandler();
    return;
  }
  NSLog(@"[UPLOAD-AWAY] launched for the upload session's events");
  g_awaySystemDone = [completionHandler copy];
  CanariAwaySession();
}

BOOL CanariAwayUploadInstallDelegateHook(void) {
  id<UIApplicationDelegate> delegate = UIApplication.sharedApplication.delegate;
  if (delegate == nil) {
    NSLog(@"[UPLOAD-AWAY] ERROR app delegate absent: a background launch is not answered");
    return NO;
  }
  BOOL added = class_addMethod(
      [delegate class], @selector(application:handleEventsForBackgroundURLSession:completionHandler:),
      (IMP)CanariAwayHandleEvents, "v@:@@@?");
  NSLog(@"[UPLOAD-AWAY] background session hook installed=%d", added); // log-safe: a yes or no flag
  return added;
}
