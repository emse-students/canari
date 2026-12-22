//! The one notification builder, asked for from the WebView (Android).
//!
//! **WHY THIS FILE EXISTS.** Android used to have TWO message-notification builders, and they had
//! nothing in common but the channel they filed on:
//!
//! | | the plain one | the rich one |
//! | --- | --- | --- |
//! | built by | the WebView, `tauri-plugin-notification` | `CanariFirebaseMessagingService` |
//! | triggered by | a WebSocket frame | an FCM data push |
//! | suppressed when | the reader can SEE the message land | the app is in the foreground |
//! | a tap | opens the app onto nothing | opens the conversation |
//!
//! The two suppression predicates are DISJOINT - a backgrounded app satisfies neither - and the
//! two id namespaces cannot collide, so a message that arrived over the socket AND was pushed
//! (the server pushes a frame the client has not ACKed after 10 s) produced two notifications
//! side by side for one message. Reported by the user on 2026-09-18 with a capture of the pair.
//!
//! So the WebSocket frame stopped being a second BUILDER and became a second TRIGGER for the same
//! one. That needs a call in the direction this app had never made - Rust into Kotlin - which is
//! what [`notify_native_message`] is.
//!
//! The DESKTOP notification path is untouched: it is a different implementation (`notify-rust`)
//! with a different defect surface, and nothing here has been measured against it.

/// Asks the native builder to post (or update) the notification for one conversation.
///
/// Returns whether the native side ACCEPTED the work. It cannot say more synchronously: building
/// the notification fetches the sender's avatar over HTTP, so Kotlin queues it on its own lane and
/// answers immediately. `false` therefore means the request never reached a builder at all - no
/// JavaVM, no class loader, or no Application context - and every one of those is logged here at a
/// level that accuses, because on Android this is now the ONLY path to a banner for a message the
/// server will never push.
///
/// `false` off Android for a different reason entirely: there is no native builder to ask. The
/// caller checks the platform before calling and never reaches this branch; it exists so the
/// command is present on every target rather than being a conditional part of the API surface.
///
/// # Arguments
///
/// Mirrors what the push payload carries, so that both triggers render the same notification:
/// `group_name` is EMPTY for a direct message, and `sent_at` is the sender's own instant in
/// milliseconds (0 when unknown, which costs the de-duplication of a message arriving both ways).
/// `server_at` is the server's acceptance of that message (0 when the frame carried none), handed to
/// the shade's "mark as read" and quick reply so their mark lands on the clock the conversation is
/// ordered by (readState.ts). `covers` is how many inbound messages this one banner stands for (a catch-up flush raises one
/// banner for N), which the Kotlin `GenericBannerLedger` credits against refused pushes.
/// `author_proven` is whether the WebView's open PROVED the author (a salon row under a Graine v2
/// session): a salon banner names its speaker only then, the same rule the push trigger applies to
/// its own native open (`ChannelBannerAuthor`), so the two triggers of one message agree.
/// `is_group` is whether the conversation is a group or a salon, from the WebView's conversation
/// type: the push carries the same fact as `isGroup`, and the name cannot answer it (a third of
/// groups have none), so both triggers draw an unnamed group as a group (`ConversationShape`).
/// `None` when the row carries no type: handed to Kotlin as a null `java.lang.Boolean`, the same
/// "not said" the push's absent `isGroup` is, so the builder falls back to the name rule.
/// `reaction` says the frame is a REACTION to one of this account's messages (2026-11-17), not a
/// message: `body` is then the emoji and `sender_*` the actor, and Kotlin posts the push's own
/// reaction composition on `canari_reactions_v3` under `reaction:<groupId>` - the WebView raises it
/// only while the app is in front with that conversation off screen, where the push is dropped.
/// `announced` is EVERY message the banner stands for (empty for a reaction): a catch-up flush draws
/// the last of N, and the Kotlin builder asks its announced set for all N and records them all -
/// one of them nobody announced is enough to alert (review of #4340, 2026-12-01), as the iOS page
/// asks `claim_message_announcement`. Handed over as one string ([`encode_announced`]).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn notify_native_message(
    group_id: String,
    sender_id: String,
    sender_name: String,
    group_name: String,
    body: String,
    mentions_me: bool,
    sent_at: i64,
    server_at: i64,
    covers: i32,
    author_proven: bool,
    is_group: Option<bool>,
    reaction: bool,
    announced: Vec<AnnouncedMessageArg>,
) -> bool {
    #[cfg(target_os = "android")]
    {
        use jni::objects::{JObject, JValue};

        let announced = encode_announced(&announced);
        with_native_builder(|env, class| {
            // Built in one pass so that a failure names WHICH argument failed: six separate matches
            // would say the same thing six times, and one shared message would say nothing.
            let mut args = Vec::with_capacity(6);
            for (value, what) in [
                (&group_id, "groupId"),
                (&sender_id, "senderId"),
                (&sender_name, "senderName"),
                (&group_name, "groupName"),
                (&body, "body"),
                (&announced, "announced"),
            ] {
                match env.new_string(value) {
                    Ok(s) => args.push(s),
                    Err(e) => {
                        log::error!(
                            "[NOTIF] new_string({what}) failed: {e} - notification NOT raised"
                        );
                        return false;
                    }
                }
            }
            // A boxed Boolean, so "not said" stays null rather than becoming `false` (a DM). The class
            // is a boot class, which the system loader of this attached thread does find.
            let is_group_arg = match is_group {
                None => JObject::null(),
                Some(value) => {
                    match env.new_object(
                        "java/lang/Boolean",
                        "(Z)V",
                        &[JValue::Bool(u8::from(value))],
                    ) {
                        Ok(boxed) => boxed,
                        Err(e) => {
                            log::error!("[NOTIF] new_object(isGroup) failed: {e} - NOT raised");
                            return false;
                        }
                    }
                }
            };

            match env
            .call_static_method(
                class,
                "notifyMessageFromWebSocket",
                "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;ZJJIZLjava/lang/Boolean;ZLjava/lang/String;)Z",
                &[
                    (&args[0]).into(),
                    (&args[1]).into(),
                    (&args[2]).into(),
                    (&args[3]).into(),
                    (&args[4]).into(),
                    JValue::Bool(u8::from(mentions_me)),
                    JValue::Long(sent_at),
                    JValue::Long(server_at),
                    JValue::Int(covers),
                    JValue::Bool(u8::from(author_proven)),
                    (&is_group_arg).into(),
                    JValue::Bool(u8::from(reaction)),
                    (&args[5]).into(),
                ],
            )
            .and_then(|v| v.z())
        {
            Ok(accepted) => {
                log::debug!(
                    "[NOTIF] native builder {} for {} (covers {covers}){}",
                    if accepted { "queued" } else { "refused" },
                    group_id.chars().take(8).collect::<String>(),
                    if reaction { " - a reaction" } else { "" }
                );
                accepted
            }
            Err(e) => {
                log::error!("[NOTIF] notifyMessageFromWebSocket failed: {e} - NOT raised");
                false
            }
        }
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (
            group_id,
            sender_id,
            sender_name,
            group_name,
            body,
            mentions_me,
            sent_at,
            server_at,
            covers,
            author_proven,
            is_group,
            reaction,
            announced,
        );
        false
    }
}

/// The wire form of a banner's messages for the Kotlin builder, `<at>:<serverAt>:<sender>` joined
/// by `;`
/// (`AlertedMessage.parseAnnounced` reads it), with `:<frameId>` after the sender (read from the last colon). One string rather
/// than a Java list: the JNI door is a static call with flat arguments, and a sender id and a queue
/// row id are UUIDs, which hold neither separator.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn encode_announced(messages: &[AnnouncedMessageArg]) -> String {
    messages
        .iter()
        .map(|m| {
            // FAIL CLOSED: the builder reads the queue row id as everything after the LAST colon, and
            // `;` splits messages. A row id holding either is dropped (the message is then simply
            // not recognised as announced by a wake notice, and alerts as before), and said.
            let frame_id = if m.frame_id.contains(':') || m.frame_id.contains(';') {
                log::warn!("encode_announced: a queue row id holds a wire separator, sent blank");
                ""
            } else {
                m.frame_id.as_str()
            };
            format!("{}:{}:{}:{}", m.at, m.server_at, m.sender_id, frame_id)
        })
        .collect::<Vec<_>>()
        .join(";")
}

/// Runs `call` against `CanariFirebaseMessagingService` on a thread attached to the JVM - the ONE
/// door both commands of this file take into the native builder.
///
/// NOT `find_class`. A thread attached from native code has no Java frames on its stack, so
/// `FindClass` falls back to the SYSTEM class loader, which knows the boot classpath and nothing of
/// ours - the reason `flush_webview_cookies` could only ever call a framework class. The app's own
/// loader is cached at `JNI_OnLoad`, where the stack still has one.
///
/// `false` when the class cannot be reached (no JavaVM, no attach, no class loader), logged at a
/// level that accuses: nothing the caller asked of the native builder happened.
///
/// A JAVA EXCEPTION THE CALL LEFT PENDING IS CLEARED HERE, the one door: `call_static_method`
/// answers `Error::JavaException` and leaves the exception set on the thread, where the next JNI
/// call from it would abort the process. It is described to logcat (its stack is the evidence),
/// then cleared, and the call reads as not done.
#[cfg(target_os = "android")]
pub(crate) fn with_native_builder(
    call: impl FnOnce(&mut jni::JNIEnv<'_>, &jni::objects::JClass<'_>) -> bool,
) -> bool {
    let Some(vm) = crate::android_java_vm() else {
        log::error!("[NOTIF] no JavaVM cached - the native builder was NOT reached");
        return false;
    };
    let mut env = match vm.attach_current_thread() {
        Ok(env) => env,
        Err(e) => {
            log::error!(
                "[NOTIF] attach_current_thread failed: {e} - the native builder was NOT reached"
            );
            return false;
        }
    };
    let Some(class) =
        crate::find_app_class(&mut env, "fr.emse.canari.CanariFirebaseMessagingService")
    else {
        log::error!("[NOTIF] CanariFirebaseMessagingService not loadable - NOT reached");
        return false;
    };
    let done = call(&mut env, &class);
    if env.exception_check().unwrap_or(false) {
        log::error!("[NOTIF] the native builder threw - described below, cleared, NOT done");
        let _ = env.exception_describe();
        let _ = env.exception_clear();
        return false;
    }
    done
}

/// Tells the native side that THIS ACCOUNT read a conversation on another device, as the WebView
/// learned it over its socket, so it removes the conversation's notification once the read covers
/// every line of it (Android).
///
/// **THE SECOND TRIGGER OF THE CANCEL**, as [`notify_native_message`] is the second trigger of the
/// post. The push was the cancel's only trigger, and the server pushes only a frame the device did
/// not ACK: a self read receipt the WebView received over its socket (app in front, or backgrounded
/// and not yet frozen) was never pushed, so the banner the WebView had posted for that conversation
/// was never removed (owner's report, 2026-11-20).
///
/// `at` is the mark and `server_clock` its clock: Kotlin RECORDS it beside the cancel, and every
/// post checks it, so a post of a message this mark covers that reaches Kotlin AFTER this call is
/// not posted - the order of the two decides nothing (`ReadElsewhereMarks`). The cancel is decided
/// there too, against the instants stamped on the shade's lines: a line newer than the read keeps
/// the banner, whatever the WebView's row (which can lag behind the shade) counts. Returns whether
/// the work was queued; `false` off Android, where there is no native banner and the caller never
/// calls.
#[tauri::command]
pub(crate) fn record_read_elsewhere(
    group_id: String,
    at: i64,
    server_clock: bool,
    reason: String,
) -> bool {
    #[cfg(target_os = "android")]
    {
        use jni::objects::JValue;

        with_native_builder(|env, class| {
            let (group, why) = match (env.new_string(&group_id), env.new_string(&reason)) {
                (Ok(group), Ok(why)) => (group, why),
                (Err(e), _) | (_, Err(e)) => {
                    log::error!(
                        "[NOTIF] new_string failed: {e} - the read elsewhere was NOT recorded"
                    );
                    return false;
                }
            };
            match env
                .call_static_method(
                    class,
                    "readElsewhereFromWebSocket",
                    "(Ljava/lang/String;JZLjava/lang/String;)Z",
                    &[
                        (&group).into(),
                        JValue::Long(at),
                        JValue::Bool(u8::from(server_clock)),
                        (&why).into(),
                    ],
                )
                .and_then(|v| v.z())
            {
                // Kotlin logs what it queued; a refusal it already accused there.
                Ok(queued) => queued,
                Err(e) => {
                    log::error!("[NOTIF] readElsewhereFromWebSocket failed: {e} - NOT recorded");
                    false
                }
            }
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (group_id, at, server_clock, reason);
        false
    }
}

/// iOS: takes down a conversation's DELIVERED notifications - the page's reader opened it
/// (`read_here`) or it ended (`conversation_ended`) - and recomputes the badge from what remains.
///
/// Opening the app removes nothing any more (owner, 2026-11-21: "N'effacer que les lues"): each
/// banner goes with ITS conversation, and this is the event that says so on the device whose own
/// reader is the one reading, which no push or socket echo reports back. A class message to
/// `CanariConversationNotifications` (`canari_push.mm`) through the Objective-C runtime rather than
/// a symbol, because this crate is linked into the notification extension too, which does not carry
/// that class (see `push_registration.rs`). Returns whether the removal was asked; `false` off iOS,
/// where the caller never calls (Android has [`record_read_elsewhere`]).
#[tauri::command]
pub(crate) fn cancel_conversation_notifications(group_id: String, reason: String) -> bool {
    #[cfg(target_os = "ios")]
    {
        use objc2::msg_send;
        use objc2::runtime::{AnyClass, AnyObject};
        use std::ffi::CString;

        let Ok(group) = CString::new(group_id.as_str()) else {
            log::error!(
                "[NOTIF] a conversation id with a NUL byte - nothing taken down ({reason})"
            );
            return false;
        };
        let (Some(class), Some(str_class)) = (
            AnyClass::get(c"CanariConversationNotifications"),
            AnyClass::get(c"NSString"),
        ) else {
            log::error!(
                "[NOTIF] CanariConversationNotifications is not loaded - the notifications of a conversation ({reason}) stay"
            );
            return false;
        };
        objc2::rc::autoreleasepool(|_| {
            // SAFETY: `stringWithUTF8String:` takes a NUL-terminated C string that outlives the call
            // (`group`), and `cancelForConversation:` is a class method declared `+ (BOOL)` taking
            // one NSString in canari_push.mm; it only schedules work on the notification centre.
            unsafe {
                let ns: *mut AnyObject = msg_send![str_class, stringWithUTF8String: group.as_ptr()];
                let queued: bool = msg_send![class, cancelForConversation: ns];
                log::debug!("[NOTIF] taking down the notifications of a conversation ({reason}): queued={queued}");
                queued
            }
        })
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (group_id, reason);
        false
    }
}

/// One notice banner's link as the shade listed it, and - on Android - the latest post time (ms)
/// of the banners filed under it at that moment. The page hands it back unchanged to
/// [`remove_delivered_notices`], which takes down only what was posted no later than that instant:
/// the row the page marked seen and the banner it removes are the same notice. iOS carries no
/// instant (`None`) and removes by link (`notice-seen.md` names that window).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListedNotice {
    deep_link: String,
    posted_at: Option<i64>,
}

/// The line separator of a list of notice links on the native wire, both ways and on both
/// platforms: `CanariNoticeBanners` (iOS) and `NoticeBannerTag.LINE_SEPARATOR` (Android) use it. A
/// deep link is a URL, which holds no raw line feed or tab, so one string carries the list.
#[cfg_attr(
    not(any(target_os = "ios", target_os = "android", test)),
    allow(dead_code)
)]
const NOTICE_LINE_SEPARATOR: char = '\n';

/// Android's field separator inside a line, `<postedAt>\t<deepLink>` (`NoticeBannerTag.FIELD_SEPARATOR`).
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
const NOTICE_FIELD_SEPARATOR: char = '\t';

/// The links a native listing joined with [`NOTICE_LINE_SEPARATOR`]; empty pieces are dropped (iOS).
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
fn split_notice_links(joined: &str) -> Vec<String> {
    joined
        .split(NOTICE_LINE_SEPARATOR)
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect()
}

/// `links` as the one string iOS splits back.
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
fn join_notice_links(links: &[String]) -> String {
    links.join(NOTICE_LINE_SEPARATOR.encode_utf8(&mut [0; 4]))
}

/// Android's listing (`NoticeBannerTag.encode`): one `<postedAt>\t<deepLink>` line per link. A line
/// that does not parse is dropped and accused here - the banner it named stays.
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
fn decode_listed_notices(encoded: &str) -> Vec<ListedNotice> {
    let mut listed = Vec::new();
    for line in encoded
        .split(NOTICE_LINE_SEPARATOR)
        .filter(|l| !l.is_empty())
    {
        match line
            .split_once(NOTICE_FIELD_SEPARATOR)
            .and_then(|(at, link)| Some((at.parse::<i64>().ok()?, link)))
        {
            Some((at, link)) if !link.is_empty() => listed.push(ListedNotice {
                deep_link: link.to_owned(),
                posted_at: Some(at),
            }),
            _ => log::error!(
                "[NOTIF] a line of the Android notice listing does not parse ({} chars) - its banner stays",
                line.len()
            ),
        }
    }
    listed
}

/// `notices` in Android's wire form, for `removeNoticeBannersFromWebView`. A notice without an
/// instant cannot be bounded, so it is left out and accused: only Android's listing hands one out,
/// always with its instant.
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
fn encode_listed_notices(notices: &[ListedNotice]) -> String {
    let mut lines = Vec::with_capacity(notices.len());
    for notice in notices {
        match notice.posted_at {
            Some(at) => lines.push(format!("{at}{NOTICE_FIELD_SEPARATOR}{}", notice.deep_link)),
            None => log::error!(
                "[NOTIF] a notice asked off Android carries no post time - its banner is NOT taken down"
            ),
        }
    }
    lines.join(NOTICE_LINE_SEPARATOR.encode_utf8(&mut [0; 4]))
}

/// Android: the notice lines `CanariFirebaseMessagingService.noticeBannerLinksFromWebView` reads
/// from the shade's tags and post times, still encoded; `None` when the builder was not reached or
/// threw (accused there or here). Blocking: a binder call, run on a blocking thread by
/// [`list_delivered_notices`].
#[cfg(target_os = "android")]
fn android_notice_links() -> Option<String> {
    let mut encoded: Option<String> = None;
    let reached = with_native_builder(|env, class| {
        let value = match env
            .call_static_method(
                class,
                "noticeBannerLinksFromWebView",
                "()Ljava/lang/String;",
                &[],
            )
            .and_then(|v| v.l())
        {
            Ok(value) => jni::objects::JString::from(value),
            Err(e) => {
                log::error!(
                    "[NOTIF] noticeBannerLinksFromWebView failed: {e} - the notice banners were NOT listed"
                );
                return false;
            }
        };
        // Bound to a local so the borrow of `value` ends before it is dropped.
        let read = env.get_string(&value).map(String::from);
        match read {
            Ok(s) => {
                encoded = Some(s);
                true
            }
            Err(e) => {
                log::error!("[NOTIF] the notice listing is not a string: {e} - NOT listed");
                false
            }
        }
    });
    encoded.filter(|_| reached)
}

/// Android: cancels the notice banners `encoded` names, each bounded by its listed post time
/// (`CanariFirebaseMessagingService.removeNoticeBannersFromWebView`), before it returns. Blocking:
/// run on a blocking thread by [`remove_delivered_notices`].
#[cfg(target_os = "android")]
fn android_remove_notice_links(encoded: &str) -> bool {
    with_native_builder(|env, class| {
        let links = match env.new_string(encoded) {
            Ok(links) => links,
            Err(e) => {
                log::error!("[NOTIF] new_string failed: {e} - the seen notices' banners stay");
                return false;
            }
        };
        match env
            .call_static_method(
                class,
                "removeNoticeBannersFromWebView",
                "(Ljava/lang/String;)Z",
                &[(&links).into()],
            )
            .and_then(|v| v.z())
        {
            // Kotlin logs how many it cancelled, and accuses a refusal there.
            Ok(done) => done,
            Err(e) => {
                log::error!(
                    "[NOTIF] removeNoticeBannersFromWebView failed: {e} - the seen notices' banners stay"
                );
                false
            }
        }
    })
}

/// The notice banners (social and form pushes) the system shade holds, one per link - what the page
/// resolves with its own router to decide which ones it has seen (`noticeShade.ts`), and hands back
/// unchanged to [`remove_delivered_notices`]. Empty off iOS and Android, and when the shade could not
/// be read (accused where it failed).
///
/// iOS: the Notification Center answers through a completion handler, which resumes this command -
/// no thread is held (this is not the main thread's to block) and no clock decides when it ends.
///
/// Android: each banner's TAG (`notice:<deepLink>`) and post time are read, and nothing else
/// ([`android_notice_links`]). The notification plugin's `active()` was the listing until
/// 2026-12-05: it read every extra of every notification with `Bundle.getString`, and Android 16's
/// Boolean `android.reduced.images` made each call log a ClassCastException stack per notification.
#[tauri::command]
pub(crate) async fn list_delivered_notices() -> Vec<ListedNotice> {
    #[cfg(target_os = "android")]
    {
        log::debug!("[NOTIF] listing the notice banners (Android shade, by tag)");
        match tauri::async_runtime::spawn_blocking(android_notice_links).await {
            Ok(Some(encoded)) => decode_listed_notices(&encoded),
            Ok(None) => Vec::new(),
            Err(e) => {
                log::error!(
                    "[NOTIF] the notice listing's thread ended without an answer: {e} - banners stay"
                );
                Vec::new()
            }
        }
    }
    #[cfg(target_os = "ios")]
    {
        use block2::RcBlock;
        use objc2::msg_send;
        use objc2::runtime::{AnyClass, AnyObject};
        use std::ffi::{c_char, CStr};
        use std::sync::Mutex;

        let Some(class) = AnyClass::get(c"CanariNoticeBanners") else {
            log::error!(
                "[NOTIF] CanariNoticeBanners is not loaded - the notice banners cannot be listed"
            );
            return Vec::new();
        };
        let (tx, rx) = tokio::sync::oneshot::channel::<Vec<ListedNotice>>();
        let tx = Mutex::new(Some(tx));
        // The block (not Send) lives in this inner scope, which ends BEFORE the await: the command's
        // future must be Send.
        {
            let block = RcBlock::new(move |joined: *mut AnyObject| {
                let links = if joined.is_null() {
                    Vec::new()
                } else {
                    // SAFETY: `joined` is the NSString the handler passes, alive for this call.
                    let utf8: *const c_char = unsafe { msg_send![joined, UTF8String] };
                    if utf8.is_null() {
                        Vec::new()
                    } else {
                        // SAFETY: a non-null UTF8String is NUL-terminated and lives as long as `joined`.
                        // iOS removes by link and carries no instant (`ListedNotice`).
                        split_notice_links(&unsafe { CStr::from_ptr(utf8) }.to_string_lossy())
                            .into_iter()
                            .map(|deep_link| ListedNotice {
                                deep_link,
                                posted_at: None,
                            })
                            .collect()
                    }
                };
                if let Some(tx) = tx.lock().ok().and_then(|mut t| t.take()) {
                    let _ = tx.send(links);
                }
            });
            // SAFETY: `deliveredDeepLinksThen:` is a class method declared `+ (void)` taking one block in
            // canari_push.mm; the block is copied by the callee and called once.
            unsafe {
                let _: () = msg_send![class, deliveredDeepLinksThen: &*block];
            }
        }
        // The handler is the only sender: a dropped one (never called) ends the wait as an error.
        rx.await.unwrap_or_else(|_| {
            log::error!("[NOTIF] the notice listing was dropped without an answer - banners stay");
            Vec::new()
        })
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        Vec::new()
    }
}

/// Takes down the banners of `notices`, as [`list_delivered_notices`] listed them - the page saw
/// their notice. Returns whether the removal was asked; `false` for an empty ask (logged) and off iOS
/// and Android.
///
/// iOS queues the removal on the Notification Center (`CanariNoticeBanners`), by link. Android
/// cancels, on a blocking thread and before this returns ([`android_remove_notice_links`]), every
/// banner whose TAG names one of the links AND that was posted no later than the listing saw: a
/// banner posted after it announces a notice whose row the page has not marked seen, and stays.
/// Matched by tag, so nothing but a notice's banner can go. ASYNC so the Android binder calls never
/// run on the main thread.
#[tauri::command]
pub(crate) async fn remove_delivered_notices(notices: Vec<ListedNotice>) -> bool {
    if notices.is_empty() {
        log::warn!("[NOTIF] remove_delivered_notices asked with no notice - nothing taken down");
        return false;
    }
    #[cfg(target_os = "android")]
    {
        let count = notices.len();
        let encoded = encode_listed_notices(&notices);
        match tauri::async_runtime::spawn_blocking(move || android_remove_notice_links(&encoded))
            .await
        {
            Ok(done) => done,
            Err(e) => {
                log::error!(
                    "[NOTIF] the removal's thread ended without an answer: {e} - {count} seen link(s), their banners may stay"
                );
                false
            }
        }
    }
    #[cfg(target_os = "ios")]
    {
        use objc2::msg_send;
        use objc2::runtime::{AnyClass, AnyObject};
        use std::ffi::CString;

        let deep_links: Vec<String> = notices.into_iter().map(|n| n.deep_link).collect();
        let Ok(joined) = CString::new(join_notice_links(&deep_links)) else {
            log::error!("[NOTIF] a notice link with a NUL byte - nothing taken down");
            return false;
        };
        let (Some(class), Some(str_class)) = (
            AnyClass::get(c"CanariNoticeBanners"),
            AnyClass::get(c"NSString"),
        ) else {
            log::error!(
                "[NOTIF] CanariNoticeBanners is not loaded - the seen notices' banners stay"
            );
            return false;
        };
        objc2::rc::autoreleasepool(|_| {
            // SAFETY: `stringWithUTF8String:` takes a NUL-terminated C string that outlives the call
            // (`joined`), and `removeDeliveredWithDeepLinks:` is a class method declared `+ (BOOL)`
            // taking one NSString in canari_push.mm; it only schedules work on the notification centre.
            unsafe {
                let ns: *mut AnyObject =
                    msg_send![str_class, stringWithUTF8String: joined.as_ptr()];
                let queued: bool = msg_send![class, removeDeliveredWithDeepLinks: ns];
                log::debug!(
                    "[NOTIF] taking down {} seen notice banner(s): queued={queued}",
                    deep_links.len()
                );
                queued
            }
        })
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let _ = notices;
        false
    }
}

/// What the page's ask of the announced-messages ledger answered (`mobile::announced`).
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MessageAnnouncement {
    /// Whether the page raises its banner: one message of it nobody announced is enough.
    raise: bool,
    fresh: usize,
    by_extension: usize,
    by_page: usize,
    /// Whether the banner is raised without an alert (a wake notice already alerted for it).
    quiet: bool,
    /// The keys the banner covers, stamped on it so the extension can replace it.
    keys: Vec<String>,
}

/// One message a page banner covers: its sender and its instant, the two halves of its key in the
/// announced-messages ledger with the conversation (`mobile::announced::announce_key`) on iOS, and
/// of its identity in the builder's announced set on Android (`AlertedMessage`).
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
// Read on iOS (the shared ledger) and on Android (the builder's announced set).
#[cfg_attr(not(any(target_os = "ios", target_os = "android")), allow(dead_code))]
pub(crate) struct AnnouncedMessageArg {
    sender_id: String,
    at: i64,
    /// The server's acceptance of the message (0 when unknown). Not part of the iOS key; Android
    /// matches it against the line of a push it could not read, recorded by this instant alone.
    #[serde(default)]
    server_at: i64,
    /// The queue row the message was decrypted from (empty when none): what a wake push's
    /// "could not be loaded" notice recorded, so the builder can tell a message that notice
    /// already announced. Not part of the iOS key, but the ledger records the iOS notice by it
    /// (`announced::row_key`).
    #[serde(default)]
    frame_id: String,
}

/// iOS: the page asks, BEFORE it raises the one banner covering `messages` of `conversation_id`,
/// whether any of them is still unannounced - the notification extension draws every
/// alert push and acknowledges nothing, so a cold launch or a resume redelivers what it already
/// showed (`docs/wiki/frontend/ios-notification-ownership.md`). Every key is claimed in the same
/// locked step, over the ledger sealed under the install's native cache key. An `Err` is a ledger
/// that could not be read or written, a cache key that cannot be read, or a banner whose messages
/// carry no sender or instant: the page says so at ERROR. Off iOS there is no extension to share
/// with: `Err`.
#[tauri::command]
pub(crate) fn claim_message_announcement(
    app: tauri::AppHandle,
    conversation_id: String,
    messages: Vec<AnnouncedMessageArg>,
) -> Result<MessageAnnouncement, String> {
    #[cfg(target_os = "ios")]
    {
        let dir = crate::app_group::app_group_dir()?;
        let key = crate::native_cache::app_cache_key(&app)?;
        let messages: Vec<(String, i64, String)> = messages
            .into_iter()
            .map(|m| (m.sender_id, m.at, m.frame_id))
            .collect();
        let (claim, keys) =
            crate::mobile::announced::page_claim_in(&dir, &key, &conversation_id, &messages)?;
        Ok(MessageAnnouncement {
            raise: claim.raise(),
            fresh: claim.fresh,
            by_extension: claim.by_extension,
            by_page: claim.by_page,
            quiet: claim.quiet(),
            keys,
        })
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, conversation_id, messages);
        Err("no notification extension shares this ledger off iOS".to_string())
    }
}

/// Android: a conversation ENDED (deleted, left, excluded, its salon or community gone) - withdraws
/// its message banner, its reaction notification and the summary's share of them, UNCONDITIONALLY and
/// without recording any read mark (`endConversationFromWebSocket`).
///
/// It is not a read, and must never travel the read path: a mark is a process-lifetime record that
/// suppresses later posts at or below it, so an ending routed through [`record_read_elsewhere`] with
/// a huge mark silenced the conversation for good once the account came back to it. Returns whether
/// the work was queued; `false` off Android.
#[tauri::command]
pub(crate) fn end_conversation_notifications(group_id: String, reason: String) -> bool {
    #[cfg(target_os = "android")]
    {
        with_native_builder(|env, class| {
            let (group, why) = match (env.new_string(&group_id), env.new_string(&reason)) {
                (Ok(group), Ok(why)) => (group, why),
                (Err(e), _) | (_, Err(e)) => {
                    log::error!(
                        "[NOTIF] new_string failed: {e} - the ended conversation was NOT withdrawn"
                    );
                    return false;
                }
            };
            match env
                .call_static_method(
                    class,
                    "endConversationFromWebSocket",
                    "(Ljava/lang/String;Ljava/lang/String;)Z",
                    &[(&group).into(), (&why).into()],
                )
                .and_then(|v| v.z())
            {
                Ok(queued) => queued,
                Err(e) => {
                    log::error!(
                        "[NOTIF] endConversationFromWebSocket failed: {e} - its banner may stay"
                    );
                    false
                }
            }
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (group_id, reason);
        false
    }
}

// --- The foreground's faces, handed to the notification's cache ---------------------------------

/// The file name `CanariFirebaseMessagingService.avatarCacheFile` reads for `user_id`, without its
/// extension. **Both spellings must agree byte for byte** - every character outside
/// `[A-Za-z0-9_-]` becomes `_`, then the first 40 are kept, behind the `avatar_` prefix the device
/// wipe (`storage.rs`) erases by - or the mirror writes a file nobody reads.
/// `avatarMirror.test.ts` holds the Kotlin spelling and this one together.
///
/// Compiled where its reader exists (Android) and under test - the same `cfg` as the two below.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn avatar_cache_stem(user_id: &str) -> String {
    let safe: String = user_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    format!("avatar_{safe}")
}

/// Whether `bytes` open like one of the image formats the avatar route serves. A body the WebView
/// read as `ok` is not proof of a picture - a proxy's HTML page is `200` too - and a file that is
/// not one would sit in the notification's cache for a day being refused by its decoder.
#[cfg(any(target_os = "android", target_os = "ios", test))]
fn looks_like_an_image(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(&[0x89, b'P', b'N', b'G'])
        || bytes.starts_with(b"GIF8")
        || (bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
}

/// Writes one face into the notification's avatar cache, `{data_dir}/files/avatar_<id>.jpg`, and
/// drops any "no picture" marker beside it (`avatar_<id>.absent`).
///
/// **ONE CACHE, ONE READER.** The FCM service reads that file before it asks the network, so a
/// contact the app has drawn never depends on the network for the notification - the bad Wi-Fi of
/// 2026-10-01 drew initials for two faces the app had shown minutes earlier. The write is atomic
/// (a sibling, then a rename) because the reader is another thread that may run at any instant.
///
/// The file's mtime is the moment of THIS write, and that is the decision: the app only holds
/// these bytes because the server vouched for them within its own 24 h `max-age`, so the native
/// 24 h clock now measures "since the app last drew this face" - a contact seen daily never ages
/// out, and a changed photo is at most two days stale in the shade, against one before. No ETag is
/// carried: a cross-origin `fetch` cannot read it without an `Access-Control-Expose-Headers`
/// nobody sends, and the reader would have nothing to compare it with before asking the network,
/// which is the one thing it must not need.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn write_avatar_mirror(
    data_dir: &std::path::Path,
    user_id: &str,
    bytes: &[u8],
) -> Result<(), String> {
    if user_id.trim().is_empty() {
        return Err("no user id".into());
    }
    write_avatar_mirror_as(data_dir, &avatar_cache_stem(user_id), bytes)
}

/// [`write_avatar_mirror`] under an explicit file `stem`: Android's is the readable
/// [`avatar_cache_stem`], iOS's a keyed hash (`native_cache::keyed_face_stem`), so the directory
/// listing is not the list of who wrote to a mailbox.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn write_avatar_mirror_as(
    data_dir: &std::path::Path,
    stem: &str,
    bytes: &[u8],
) -> Result<(), String> {
    if !looks_like_an_image(bytes) {
        return Err(format!("{} bytes that are not an image", bytes.len()));
    }
    let dir = data_dir.join("files");
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let target = dir.join(format!("{stem}.jpg"));
    let staging = dir.join(format!("{stem}.jpg.part"));
    std::fs::write(&staging, bytes).map_err(|e| format!("write {}: {e}", staging.display()))?;
    std::fs::rename(&staging, &target).map_err(|e| format!("rename {}: {e}", target.display()))?;
    let absent = dir.join(format!("{stem}.absent"));
    match std::fs::remove_file(&absent) {
        Ok(()) => log::debug!("[AVATAR_MIRROR] {stem}: the stale no-picture marker is gone"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => log::warn!("[AVATAR_MIRROR] {stem}: could not delete the no-picture marker: {e}"),
    }
    log::debug!("[AVATAR_MIRROR] {stem}: {} bytes mirrored", bytes.len());
    Ok(())
}

/// The most bytes one face may carry. The WebView sends thumbnails of a few KB (7.5 KB measured on
/// the Mi 9T); this is a bound on what a broken caller can make the app write, not a size target.
#[cfg(any(target_os = "android", target_os = "ios", test))]
const AVATAR_MAX_BYTES: usize = 1024 * 1024;

/// The bytes of one face from the base64 the WebView sends (`crate::ipc_base64`); an undecodable or
/// oversized string is refused by name rather than written as an empty or truncated file.
#[cfg(any(target_os = "android", target_os = "ios", test))]
fn decode_avatar_b64(data_b64: &str) -> Result<Vec<u8>, String> {
    crate::ipc_base64::decode_bounded(data_b64, AVATAR_MAX_BYTES)
        .map_err(|refusal| format!("{} chars refused: {refusal:?}", data_b64.len()))
}

/// Hands the bytes of a face the WebView has just drawn to the notification's cache (Android; and
/// on iOS to the same file, which the new-mail banner attaches - [`mail_notice_face`]).
///
/// `data_b64` is the image as ONE base64 string. **NOT a raw invoke body**: the first version read
/// `tauri::ipc::Request` and the Mi 9T refused every call with "the body is not raw bytes" -
/// Android's IPC delivers its arguments as JSON, whatever the caller passed. And NOT a number array
/// (`Vec<u8>`, the shape this took until 2026-10-13): JSON spells each byte as up to four
/// characters, and the WebView builds and serialises one number per byte on its main thread - 50
/// faces of 7.5 KB cost 360-440 ms there as an array, 130-150 ms as base64 (Mi 9T). Off a phone it
/// refuses, and the caller checks the platform before it calls. (The iOS extension reads its own
/// app-group container, which this does not write: on iOS the file serves the page's mail banner.)
#[tauri::command]
pub(crate) fn store_avatar_mirror(
    app: tauri::AppHandle,
    user_id: String,
    data_b64: String,
    generation: Option<u64>,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let _ = generation;
        let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        decode_avatar_b64(&data_b64)
            .and_then(|data| write_avatar_mirror(&data_dir, &user_id, &data))
            .inspect_err(|e| {
                log::warn!(
                    "[AVATAR_MIRROR] {} not mirrored: {e}",
                    avatar_cache_stem(&user_id)
                );
            })
    }
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        // The file is named by a keyed hash of the member id, so it needs the install's key; it is
        // written under the erase lock, refused when started before the last erase.
        let key = crate::native_cache::app_cache_key(&app)?;
        let stem = crate::native_cache::keyed_face_stem(&key, &user_id);
        let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let data = decode_avatar_b64(&data_b64)?;
        super::mail_faces::store_mirrored_face(generation, || {
            write_avatar_mirror_as(&data_dir, &stem, &data)
        })
        .inspect(|()| prune_old_avatar_mirrors(&data_dir, std::time::SystemTime::now()))
        .inspect_err(|e| log::warn!("[AVATAR_MIRROR] a face was not mirrored: {e}"))
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = (app, data_b64, generation);
        log::warn!("[AVATAR_MIRROR] refused off a phone for {user_id}: no reader here");
        Err("phones only".into())
    }
}

/// iOS: the mirrored faces are mail senders' only and are bounded like the map: an
/// `avatar_*` file untouched for 30 days goes (Android's mirror is the push notification's and
/// stays as it is). Best effort, said when a file cannot go.
#[cfg(any(target_os = "ios", test))]
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub(crate) fn prune_old_avatar_mirrors(data_dir: &std::path::Path, now: std::time::SystemTime) {
    const MAX_AGE: std::time::Duration = std::time::Duration::from_secs(30 * 24 * 3600);
    let Ok(entries) = std::fs::read_dir(data_dir.join("files")) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_name().to_string_lossy().starts_with("avatar_") {
            continue;
        }
        let age = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok());
        if age.is_some_and(|a| a > MAX_AGE) {
            match std::fs::remove_file(entry.path()) {
                Ok(()) => log::debug!("[AVATAR_MIRROR] an expired mirrored face removed"),
                Err(e) => log::warn!("[AVATAR_MIRROR] an expired face was not removed: {e}"),
            }
        }
    }
}

/// The attachment a new-mail banner carries on iOS: the sender's face from the mirror
/// (`files/avatar_<id>.jpg`, written by [`store_avatar_mirror`] when the page drew it), COPIED to a
/// file of its own under the cache directory, as a `file://` URL - or `None` when no face is mirrored.
///
/// **WHY A COPY.** `UNNotificationAttachment` MOVES the file it is given into the system's own store,
/// so handing it the mirror would delete the mirror; and its type is read from the EXTENSION, so the
/// copy is named for what the bytes ARE (sniffed: jpeg, png or gif - a webp has no iOS attachment
/// type and gets none). A copy the system never took (the post failed) is swept after an hour.
///
/// NO NETWORK: only a face the page already mirrored. The plugin's `attachments` is iOS only; the
/// desktop notification path ignores it, so this answers `None` there.
#[cfg(any(target_os = "ios", test))]
pub(crate) fn notice_face_copy(
    data_dir: &std::path::Path,
    cache_dir: &std::path::Path,
    stem: &str,
    now: std::time::SystemTime,
) -> Result<Option<std::path::PathBuf>, String> {
    let source = data_dir.join("files").join(format!("{stem}.jpg"));
    let bytes = match std::fs::read(&source) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log::debug!("[AVATAR_MIRROR] {stem}: no mirrored face for the banner");
            return Ok(None);
        }
        Err(e) => return Err(format!("read {}: {e}", source.display())),
    };
    let ext = if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "jpg"
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "png"
    } else if bytes.starts_with(b"GIF8") {
        "gif"
    } else {
        log::debug!("[AVATAR_MIRROR] {stem}: a format iOS cannot attach - no banner face");
        return Ok(None);
    };
    let dir = cache_dir.join("notice_faces");
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    sweep_notice_faces(&dir, now);
    // A process-wide counter, not the clock: two banners in one tick must not share a file, and the
    // system MOVES the one it takes.
    static COPIES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let unique = COPIES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let target = dir.join(format!("{stem}-{unique}.{ext}"));
    std::fs::write(&target, &bytes).map_err(|e| format!("write {}: {e}", target.display()))?;
    log::debug!(
        "[AVATAR_MIRROR] {stem}: a banner copy of {} bytes",
        bytes.len()
    );
    Ok(Some(target))
}

/// Removes the banner copies older than an hour: the ones the system never took.
#[cfg(any(target_os = "ios", test))]
fn sweep_notice_faces(dir: &std::path::Path, now: std::time::SystemTime) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age > std::time::Duration::from_secs(3600));
        if old {
            if let Err(e) = std::fs::remove_file(entry.path()) {
                log::warn!("[AVATAR_MIRROR] an old banner copy was not removed: {e}");
            }
        }
    }
}

/// The page's ask on iOS: the `file://` URL of `user_id`'s banner copy ([`notice_face_copy`]), or
/// `None`. Off iOS it answers `None` without touching the disk.
#[tauri::command]
pub(crate) fn mail_notice_face(
    app: tauri::AppHandle,
    user_id: String,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        log::debug!("[AVATAR_MIRROR] mail_notice_face");
        let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let cache_dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
        let key = crate::native_cache::app_cache_key(&app)?;
        let stem = crate::native_cache::keyed_face_stem(&key, &user_id);
        // Under the erase lock: a copy made now can never land after an erase.
        let copy = super::mail_faces::under_faces_lock(|| {
            notice_face_copy(&data_dir, &cache_dir, &stem, std::time::SystemTime::now())
        })
        .inspect_err(|e| log::warn!("[AVATAR_MIRROR] no banner face: {e}"))?;
        Ok(copy
            .and_then(|p| tauri::Url::from_file_path(p).ok())
            .map(String::from))
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, user_id);
        Ok(None)
    }
}

/// iOS: forgets ONE member's mirrored face and its banner copies - the lookup now answers "no member"
/// for a sender it had matched (a block made elsewhere, a member who left). Off iOS a no-op.
#[tauri::command]
pub(crate) fn mail_face_forget_member(
    app: tauri::AppHandle,
    user_id: String,
) -> Result<bool, String> {
    #[cfg(target_os = "ios")]
    {
        use tauri::Manager;
        log::debug!("[AVATAR_MIRROR] mail_face_forget_member");
        let key = crate::native_cache::app_cache_key(&app)?;
        let stem = crate::native_cache::keyed_face_stem(&key, &user_id);
        let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let cache_dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
        super::mail_faces::erase_member_face(&data_dir, &cache_dir, &stem)
            .inspect_err(|e| log::warn!("[AVATAR_MIRROR] a face was not forgotten: {e}"))
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, user_id);
        Ok(false)
    }
}

#[cfg(test)]
mod avatar_mirror_tests {
    use super::{
        avatar_cache_stem, decode_avatar_b64, notice_face_copy, prune_old_avatar_mirrors,
        write_avatar_mirror,
    };

    #[test]
    fn decodes_the_base64_the_webview_sends_and_refuses_anything_else() {
        // "/9j/4AAQ" is what `toBase64` makes of a JPEG's first six bytes.
        assert_eq!(
            decode_avatar_b64("/9j/4AAQ").unwrap(),
            vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10]
        );
        assert!(decode_avatar_b64("not base64!").is_err());
        assert!(decode_avatar_b64(&"A".repeat(2 * super::AVATAR_MAX_BYTES)).is_err());
    }

    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10];

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-avatar-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn spells_the_name_the_kotlin_reader_reads() {
        assert_eq!(avatar_cache_stem("c71e1a5b-0f"), "avatar_c71e1a5b-0f");
        assert_eq!(avatar_cache_stem("a.b/c@d"), "avatar_a_b_c_d");
        assert_eq!(
            avatar_cache_stem(&"x".repeat(64)).len(),
            "avatar_".len() + 40
        );
    }

    #[test]
    fn writes_the_face_and_drops_the_no_picture_marker() {
        let dir = temp_dir("write");
        std::fs::create_dir_all(dir.join("files")).unwrap();
        std::fs::write(dir.join("files/avatar_u1.absent"), b"").unwrap();
        write_avatar_mirror(&dir, "u1", JPEG).unwrap();
        assert_eq!(
            std::fs::read(dir.join("files/avatar_u1.jpg")).unwrap(),
            JPEG
        );
        assert!(!dir.join("files/avatar_u1.absent").exists());
        assert!(!dir.join("files/avatar_u1.jpg.part").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_banner_copy_is_a_file_of_its_own_named_for_what_the_bytes_are() {
        let dir = temp_dir("banner");
        let (data, cache) = (dir.join("data"), dir.join("cache"));
        let now = std::time::SystemTime::now();
        assert_eq!(
            notice_face_copy(&data, &cache, &avatar_cache_stem("u1"), now).unwrap(),
            None,
            "no mirrored face, no copy"
        );
        write_avatar_mirror(&data, "u1", JPEG).unwrap();
        let copy = notice_face_copy(&data, &cache, &avatar_cache_stem("u1"), now)
            .unwrap()
            .unwrap();
        assert_eq!(copy.extension().and_then(|e| e.to_str()), Some("jpg"));
        assert_eq!(std::fs::read(&copy).unwrap(), JPEG);
        assert!(
            data.join("files/avatar_u1.jpg").exists(),
            "the system moves what it is given: the mirror is never the attachment"
        );
        let again = notice_face_copy(
            &data,
            &cache,
            &avatar_cache_stem("u1"),
            now + std::time::Duration::from_nanos(1),
        )
        .unwrap()
        .unwrap();
        assert_ne!(copy, again, "each banner has its own file");
        // A png is a png, a webp is no attachment.
        write_avatar_mirror(&data, "u2", &[0x89, b'P', b'N', b'G', 1, 2]).unwrap();
        let png = notice_face_copy(&data, &cache, &avatar_cache_stem("u2"), now)
            .unwrap()
            .unwrap();
        assert_eq!(png.extension().and_then(|e| e.to_str()), Some("png"));
        let mut webp = b"RIFF".to_vec();
        webp.extend([0, 0, 0, 0]);
        webp.extend(b"WEBP");
        write_avatar_mirror(&data, "u3", &webp).unwrap();
        assert_eq!(
            notice_face_copy(&data, &cache, &avatar_cache_stem("u3"), now).unwrap(),
            None
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_banner_copy_the_system_never_took_is_swept_after_an_hour() {
        let dir = temp_dir("sweep");
        let (data, cache) = (dir.join("data"), dir.join("cache"));
        write_avatar_mirror(&data, "u1", JPEG).unwrap();
        let now = std::time::SystemTime::now();
        let old = notice_face_copy(&data, &cache, &avatar_cache_stem("u1"), now)
            .unwrap()
            .unwrap();
        let later = now + std::time::Duration::from_secs(3601);
        let fresh = notice_face_copy(&data, &cache, &avatar_cache_stem("u1"), later)
            .unwrap()
            .unwrap();
        assert!(!old.exists(), "swept");
        assert!(fresh.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_what_is_not_a_picture_and_a_face_with_no_owner() {
        let dir = temp_dir("refuse");
        assert!(write_avatar_mirror(&dir, "u1", b"<html>").is_err());
        assert!(write_avatar_mirror(&dir, " ", JPEG).is_err());
        assert!(!dir.join("files/avatar_u1.jpg").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_old_mirrored_face_is_pruned_and_a_fresh_one_stays() {
        let dir = std::env::temp_dir().join(format!("canari-prune-faces-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("files")).unwrap();
        let old = dir.join("files").join("avatar_old.jpg");
        std::fs::write(&old, b"x").unwrap();
        let other = dir.join("files").join("keep.txt");
        std::fs::write(&other, b"x").unwrap();
        let soon = std::time::SystemTime::now();
        prune_old_avatar_mirrors(&dir, soon);
        assert!(old.exists(), "a fresh face stays");
        let later = soon + std::time::Duration::from_secs(31 * 24 * 3600);
        prune_old_avatar_mirrors(&dir, later);
        assert!(!old.exists(), "a face older than 30 days goes");
        assert!(other.exists(), "only avatar files are touched");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod announced_wire_tests {
    use super::{encode_announced, AnnouncedMessageArg};

    /// The form `AlertedMessage.parseAnnounced` reads (`AlertedMessageTest` parses this very string).
    #[test]
    fn joins_each_instant_and_sender_the_way_the_kotlin_builder_reads_them() {
        let messages = vec![
            AnnouncedMessageArg {
                sender_id: "u-1".into(),
                at: 1_000,
                server_at: 1_100,
                frame_id: "q-1".into(),
            },
            AnnouncedMessageArg {
                sender_id: "u-2".into(),
                at: 2_000,
                server_at: 0,
                frame_id: String::new(),
            },
        ];
        assert_eq!(encode_announced(&messages), "1000:1100:u-1:q-1;2000:0:u-2:");
        assert_eq!(encode_announced(&[]), "");
    }

    /// A row id holding a separator is sent blank, never half-read by the builder.
    #[test]
    fn a_frame_id_with_a_separator_is_sent_blank() {
        let messages = vec![AnnouncedMessageArg {
            sender_id: "u-1".into(),
            at: 1_000,
            server_at: 1_100,
            frame_id: "q:1;2".into(),
        }];
        assert_eq!(encode_announced(&messages), "1000:1100:u-1:");
    }
}

#[cfg(test)]
mod notice_link_wire_tests {
    use super::{
        decode_listed_notices, encode_listed_notices, join_notice_links, split_notice_links,
        ListedNotice,
    };

    fn listed(link: &str, at: Option<i64>) -> ListedNotice {
        ListedNotice {
            deep_link: link.into(),
            posted_at: at,
        }
    }

    /// The form `CanariNoticeBanners` (iOS) reads back.
    #[test]
    fn an_ios_list_of_links_round_trips_through_its_one_string() {
        let links = vec![
            "fr.emse.canari://bookings".to_string(),
            "fr.emse.canari://post/abc".to_string(),
        ];
        let joined = join_notice_links(&links);
        assert_eq!(joined.lines().count(), 2);
        assert_eq!(split_notice_links(&joined), links);
        assert!(split_notice_links("").is_empty());
    }

    /// The form `NoticeBannerTag.encode` writes and `NoticeBannerTag.decode` reads
    /// (`NoticeBannerTagTest` pins the same string).
    #[test]
    fn an_android_listing_round_trips_with_each_link_s_post_time() {
        let wire = "1000\tfr.emse.canari://bookings\n2000\tfr.emse.canari://post/abc";
        let notices = decode_listed_notices(wire);
        assert_eq!(
            notices,
            vec![
                listed("fr.emse.canari://bookings", Some(1000)),
                listed("fr.emse.canari://post/abc", Some(2000)),
            ]
        );
        assert_eq!(encode_listed_notices(&notices), wire);
        assert!(decode_listed_notices("").is_empty());
    }

    #[test]
    fn a_malformed_line_or_a_notice_without_an_instant_is_left_out() {
        assert_eq!(
            decode_listed_notices("x\tfr.emse.canari://a\n1\t\nno-tab\n5\tfr.emse.canari://b"),
            vec![listed("fr.emse.canari://b", Some(5))]
        );
        assert_eq!(
            encode_listed_notices(&[
                listed("fr.emse.canari://a", None),
                listed("fr.emse.canari://b", Some(5))
            ]),
            "5\tfr.emse.canari://b"
        );
    }

    /// The page reads and sends back these fields (`noticeShade.ts`).
    #[test]
    fn a_listed_notice_crosses_to_the_page_in_camel_case() {
        assert_eq!(
            serde_json::to_string(&listed("fr.emse.canari://bookings", Some(7))).unwrap(),
            r#"{"deepLink":"fr.emse.canari://bookings","postedAt":7}"#
        );
    }
}
