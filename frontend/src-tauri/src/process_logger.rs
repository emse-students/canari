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
//! The fallback filters `openmls` as the plugin's builder does (`level_for("openmls", Off)`): the
//! library's narration duplicates a better `mls_core` line, so the two sinks must agree.

use log::{LevelFilter, Log, Metadata, Record};
use std::sync::OnceLock;

/// The most verbose level the process logs at, before and after the plugin is attached.
pub const MAX_LEVEL: LevelFilter = LevelFilter::Debug;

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
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn is_attached(&self) -> bool {
        self.sink.get().is_some()
    }

    fn fallback_enabled(metadata: &Metadata) -> bool {
        let target = metadata.target();
        metadata.level() <= MAX_LEVEL && target != "openmls" && !target.starts_with("openmls::")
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

/// The fallback sink: Android's logcat, through the same call the plugin's own stdout target uses,
/// so a line reads the same in logcat before and after the plugin is attached.
#[cfg(target_os = "android")]
fn logcat(record: &Record) {
    android_logger::log(record);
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
}
