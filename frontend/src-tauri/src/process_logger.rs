//! The ONE global logger of an Android process, installed before Tauri exists.
//!
//! WHY. `tauri_plugin_log` installs the logger when Tauri starts. A push handled by a KILLED app runs
//! Rust through JNI in a process where Tauri never starts, so every `[PushBG]` line of
//! `mobile/background.rs` was dropped by the `log` crate's no-op logger - exactly the lines a
//! killed-app notification defect needs (backlog, 2026-09-27).
//!
//! WHAT. [`ProcessLogger`] is installed once, at `JNI_OnLoad`, and is the process's global logger for
//! its whole life. Until the plugin's sink is attached ([`ProcessLogger::attach`], from the app's
//! setup) a record goes to logcat; from then on it goes to the plugin's sink (logcat, the log file
//! and the WebView), which also writes logcat - so a record is written ONCE, never to both.
//!
//! WHY NOT LET THE PLUGIN SET ITS OWN. A second `set_boxed_logger` fails, and the plugin's setup
//! returns that error: installing a logger here first would stop the app at a normal start. So the
//! plugin is built with its sink split off (`Builder::split`) and handed to this logger instead:
//! one logger, one sink at a time, no race between a push thread and the app's start.
//!
//! The fallback filters `openmls` as the plugin's builder does: the library's narration duplicates a
//! better `mls_core` line, so the two sinks must agree. The level and the silenced target are the
//! constants below ([`MAX_LEVEL`], [`SILENCED_TARGET`]), read by `log_plugin_builder` in `lib.rs` too:
//! one copy. The fallback writes the plugin's own mobile line shape, `[target] message`, so one grep
//! works on both phases.
//!
//! WHAT STILL REACHES ONLY LOGCAT, because the plugin's sink needs the app's `AppHandle` (the log
//! directory, the WebView) and that exists only in `setup`, so it cannot be attached any earlier:
//! the Rust lines of the other plugins' initialisation, and EVERY line of a killed-app process - no
//! WebView lives there to carry a line into the in-app log, so the exported in-app log never contains
//! a killed-app push's Rust lines. They are read from `adb logcat`; what a killed-app push says to the
//! in-app log is the Kotlin service's own file (`NativePushLog`).
//!
//! A SECOND `set_boxed_logger` MUST NOT COME BACK: `tests::android_never_builds_the_plugin_as_a_logger`
//! reads `lib.rs` and fails if `log_plugin_builder().build()` is reachable on Android.

// Compiled on every target (the constants are read by the plugin builder everywhere); the logger itself
// is Android's, and the host builds it only for its tests.
#![cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]

use log::{LevelFilter, Log, Metadata, Record};
use std::sync::OnceLock;

/// The most verbose level the process logs at, before and after the plugin is attached.
pub const MAX_LEVEL: LevelFilter = LevelFilter::Debug;

/// The module whose records are never logged: the library narrates its own failures at every level and
/// `mls_core` reports each of them better (`lib.rs`, `log_plugin_builder`).
pub const SILENCED_TARGET: &str = "openmls";

/// The target sqlx logs each statement under, at debug. It is capped at WARN so a slow statement
/// still shows and the per-statement narration does not (`lib.rs`, `log_plugin_builder`).
pub const QUIET_STATEMENT_TARGET: &str = "sqlx::query";

/// A global logger with a fallback sink and, once attached, a primary one.
pub struct ProcessLogger {
    fallback: fn(&Record),
    sink: OnceLock<Box<dyn Log>>,
}

impl ProcessLogger {
    /// A logger writing to `fallback` until a sink is attached.
    pub const fn new(fallback: fn(&Record)) -> Self {
        Self {
            fallback,
            sink: OnceLock::new(),
        }
    }

    /// Hands the plugin's sink over. True when it was taken; false when a sink was already attached
    /// (the caller says so: a second attach means the app's setup ran twice).
    pub fn attach(&self, sink: Box<dyn Log>) -> bool {
        self.sink.set(sink).is_ok()
    }

    /// Whether a sink was attached, so a test or a diagnostic can tell which path a record takes.
    #[cfg(test)]
    pub fn is_attached(&self) -> bool {
        self.sink.get().is_some()
    }

    fn fallback_enabled(metadata: &Metadata) -> bool {
        let target = metadata.target();
        metadata.level() <= MAX_LEVEL
            && target != SILENCED_TARGET
            && !target.starts_with(&format!("{SILENCED_TARGET}::"))
            && !(target == QUIET_STATEMENT_TARGET && metadata.level() > LevelFilter::Warn)
    }
}

impl Log for ProcessLogger {
    fn enabled(&self, metadata: &Metadata) -> bool {
        match self.sink.get() {
            Some(sink) => sink.enabled(metadata),
            None => Self::fallback_enabled(metadata),
        }
    }

    fn log(&self, record: &Record) {
        match self.sink.get() {
            Some(sink) => sink.log(record),
            None => {
                if Self::fallback_enabled(record.metadata()) {
                    (self.fallback)(record)
                }
            }
        }
    }

    fn flush(&self) {
        if let Some(sink) = self.sink.get() {
            sink.flush();
        }
    }
}

/// The fallback sink: Android's logcat, through the same call the plugin's own stdout target uses, and
/// with the plugin's mobile line shape, `[target] message`, so a line reads the same in logcat before
/// and after the plugin is attached.
#[cfg(target_os = "android")]
fn logcat(record: &Record) {
    android_logger::log(
        &Record::builder()
            .level(record.level())
            .target(record.target())
            .args(format_args!("{}", mobile_line(record)))
            .build(),
    );
}

/// The plugin's mobile line shape (`tauri_plugin_log` formats `[{target}] {message}` on mobile).
fn mobile_line(record: &Record) -> String {
    format!("[{}] {}", record.target(), record.args())
}

#[cfg(target_os = "android")]
static PROCESS_LOGGER: ProcessLogger = ProcessLogger::new(logcat);

/// Installs [`PROCESS_LOGGER`] as the global logger. Called once, from `JNI_OnLoad`.
///
/// A failure (another logger got there first) is written to logcat directly - there is no logger to
/// tell - and the process keeps whatever logger won.
#[cfg(target_os = "android")]
pub fn install() {
    match log::set_logger(&PROCESS_LOGGER) {
        Ok(()) => log::set_max_level(MAX_LEVEL),
        Err(e) => logcat(
            &Record::builder()
                .level(log::Level::Error)
                .target("process_logger")
                .args(format_args!(
                    "[JNI] JNI_OnLoad: a logger was already installed ({e}) - the killed-app push lines may be lost"
                ))
                .build(),
        ),
    }
}

/// Attaches the plugin's sink to the process logger, and takes its level as the process's.
#[cfg(target_os = "android")]
pub fn attach_plugin_sink(max_level: LevelFilter, sink: Box<dyn Log>) {
    if PROCESS_LOGGER.attach(sink) {
        log::set_max_level(max_level);
        log::debug!("[LOG] the plugin's sink took over from logcat");
    } else {
        log::error!(
            "[LOG] a sink was already attached to the process logger - the second is ignored"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    static FALLBACK_HITS: AtomicUsize = AtomicUsize::new(0);
    static FALLBACK_LOCK: Mutex<()> = Mutex::new(());

    fn count_fallback(_: &Record) {
        FALLBACK_HITS.fetch_add(1, Ordering::SeqCst);
    }

    /// A sink that counts what it was given.
    struct Counting(Arc<AtomicUsize>);

    impl Log for Counting {
        fn enabled(&self, _: &Metadata) -> bool {
            true
        }
        fn log(&self, _: &Record) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
        fn flush(&self) {}
    }

    #[test]
    fn the_fallback_line_has_the_plugins_mobile_shape() {
        let line = mobile_line(
            &Record::builder()
                .target("mines_app_lib::mobile::background")
                .args(format_args!("[PushBG] key-based: control frame applied"))
                .build(),
        );
        assert_eq!(
            line,
            "[mines_app_lib::mobile::background] [PushBG] key-based: control frame applied"
        );
    }

    /// A second `set_boxed_logger` returned once already: the plugin, built as an ordinary plugin on
    /// Android, would fail the app's setup at a normal start. Every `log_plugin_builder().build()` of
    /// `lib.rs` must sit right under `#[cfg(not(target_os = "android"))]`.
    #[test]
    fn android_never_builds_the_plugin_as_a_logger() {
        let source = include_str!("lib.rs");
        let lines: Vec<&str> = source.lines().collect();
        let mut found = 0;
        for (i, line) in lines.iter().enumerate() {
            let code = line.trim_start();
            if code.starts_with("//") || !line.contains("log_plugin_builder().build()") {
                continue;
            }
            found += 1;
            let guard = lines[..i]
                .iter()
                .rev()
                .map(|l| l.trim())
                .find(|l| !l.is_empty() && !l.starts_with("//"))
                .unwrap_or("");
            assert_eq!(
                guard,
                "#[cfg(not(target_os = \"android\"))]",
                "lib.rs line {}: log_plugin_builder().build() must be excluded on Android",
                i + 1
            );
        }
        assert!(
            found >= 1,
            "the desktop and iOS registration is gone from lib.rs"
        );
    }

    fn emit(logger: &ProcessLogger, target: &str, level: log::Level) {
        logger.log(
            &Record::builder()
                .level(level)
                .target(target)
                .args(format_args!("line"))
                .build(),
        );
    }

    #[test]
    fn a_record_before_the_sink_goes_to_the_fallback() {
        let _guard = FALLBACK_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let before = FALLBACK_HITS.load(Ordering::SeqCst);
        let logger = ProcessLogger::new(count_fallback);
        emit(
            &logger,
            "mines_app_lib::mobile::background",
            log::Level::Error,
        );
        assert_eq!(FALLBACK_HITS.load(Ordering::SeqCst), before + 1);
        assert!(!logger.is_attached());
    }

    #[test]
    fn a_record_after_the_sink_goes_to_the_sink_only() {
        let _guard = FALLBACK_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let before = FALLBACK_HITS.load(Ordering::SeqCst);
        let hits = Arc::new(AtomicUsize::new(0));
        let logger = ProcessLogger::new(count_fallback);
        assert!(logger.attach(Box::new(Counting(hits.clone()))));
        emit(&logger, "mines_app_lib", log::Level::Info);
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(
            FALLBACK_HITS.load(Ordering::SeqCst),
            before,
            "the plugin sink writes logcat itself: the fallback must not repeat it"
        );
        assert!(logger.is_attached());
    }

    #[test]
    fn a_second_sink_is_refused() {
        let _guard = FALLBACK_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let logger = ProcessLogger::new(count_fallback);
        let first = Arc::new(AtomicUsize::new(0));
        let second = Arc::new(AtomicUsize::new(0));
        assert!(logger.attach(Box::new(Counting(first.clone()))));
        assert!(!logger.attach(Box::new(Counting(second.clone()))));
        emit(&logger, "x", log::Level::Warn);
        assert_eq!(
            (first.load(Ordering::SeqCst), second.load(Ordering::SeqCst)),
            (1, 0)
        );
    }

    #[test]
    fn the_fallback_drops_openmls_and_trace_like_the_plugin_builder_does() {
        let _guard = FALLBACK_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let before = FALLBACK_HITS.load(Ordering::SeqCst);
        let logger = ProcessLogger::new(count_fallback);
        emit(&logger, "openmls", log::Level::Error);
        emit(&logger, "openmls::group::mls_group", log::Level::Error);
        emit(&logger, "mines_app_lib", log::Level::Trace);
        assert_eq!(FALLBACK_HITS.load(Ordering::SeqCst), before);
        // A module merely STARTING with the letters is not the library.
        emit(&logger, "openmls_traits_wrapper", log::Level::Error);
        assert_eq!(FALLBACK_HITS.load(Ordering::SeqCst), before + 1);
    }

    #[test]
    fn the_fallback_keeps_slow_sqlx_statements_and_drops_the_rest() {
        let _guard = FALLBACK_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let before = FALLBACK_HITS.load(Ordering::SeqCst);
        let logger = ProcessLogger::new(count_fallback);
        emit(&logger, QUIET_STATEMENT_TARGET, log::Level::Debug);
        emit(&logger, QUIET_STATEMENT_TARGET, log::Level::Info);
        assert_eq!(FALLBACK_HITS.load(Ordering::SeqCst), before);
        emit(&logger, QUIET_STATEMENT_TARGET, log::Level::Warn);
        assert_eq!(FALLBACK_HITS.load(Ordering::SeqCst), before + 1);
    }
}
