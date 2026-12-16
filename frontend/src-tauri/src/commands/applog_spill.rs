//! THE IN-APP LOG'S LEAVE-SCREEN HAND-OFF TO THE NATIVE PROCESS (2026-12-15).
//!
//! The in-app log lives in the WebView's IndexedDB, written by the WebContent process. iOS suspends
//! that process independently of the app process's background task, so a leave-screen batch written
//! from JS froze mid-flight and reached disk only at the next launch (bench iPhone 12,
//! `1.10.3-alpha.7`: the file ended 40-60 s before the home press for 70 s). The page therefore
//! hands the batch to THIS process synchronously when it leaves the screen; the process appends it
//! to a spill file, a plain file the OS lets finish, and the page folds the file into the ring at
//! the next boot (`appLog.ts`, deduplicated by session and sequence number).
//!
//! The file is JSON lines, one record per hand-off, read by `tools/ios-device/applog.mjs` too (it is
//! under the app's own data directory, which house_arrest serves). Bounded: past
//! [`MAX_SPILL_BYTES`] the oldest records go, and that is said.
//! docs/wiki/frontend/mobile.md, "The in-app log".

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::Manager;

/// The spill file's name under the app data directory.
const SPILL_FILE: &str = "applog-spill.jsonl";
/// What the file may hold: about two full batches of the ring's record size.
const MAX_SPILL_BYTES: usize = 1024 * 1024;

/// One writer at a time: an append and a discard rewrite the same file.
static SPILL_LOCK: Mutex<()> = Mutex::new(());

fn spill_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(SPILL_FILE))
}

/// Appends one record (a JSON line, no newline inside) and drops the oldest records while the file
/// is over its bound. Returns how many records were dropped.
pub(crate) fn append_record(path: &Path, record: &str) -> Result<usize, String> {
    if record.contains('\n') {
        log::error!(
            "[APPLOG_SPILL] a record with a newline was refused ({} bytes)",
            record.len()
        );
        return Err("record holds a newline".into());
    }
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(record.as_bytes())
        .and_then(|_| file.write_all(b"\n"))
        .and_then(|_| file.sync_data())
        .map_err(|e| e.to_string())?;
    drop(file);
    let mut records = read_records(path)?;
    let mut dropped = 0;
    let mut total: usize = records.iter().map(|r| r.len() + 1).sum();
    while total > MAX_SPILL_BYTES && records.len() > 1 {
        total -= records.remove(0).len() + 1;
        dropped += 1;
    }
    if dropped > 0 {
        log::warn!(
            "[APPLOG_SPILL] over {MAX_SPILL_BYTES} bytes: {dropped} oldest record(s) dropped"
        );
        write_records(path, &records)?;
    }
    Ok(dropped)
}

/// Every record in the file, oldest first; a missing file is an empty list.
pub(crate) fn read_records(path: &Path) -> Result<Vec<String>, String> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(text
            .lines()
            .filter(|l| !l.is_empty())
            .map(str::to_string)
            .collect()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e.to_string()),
    }
}

fn write_records(path: &Path, records: &[String]) -> Result<(), String> {
    if records.is_empty() {
        return match fs::remove_file(path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        };
    }
    let tmp = path.with_extension("tmp");
    let mut text = records.join("\n");
    text.push('\n');
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Removes exactly the records the page read and stored, matched by their full line (the record is
/// its own identity: session, sequence range and text). Matching by position would delete unread
/// records once a bound drop shifted the file between the read and this call; by identity a dropped
/// record is simply not found and everything else stays. Each given line consumes ONE matching
/// record, so a record appended twice is discarded as many times as it was read. Returns how many
/// were removed.
pub(crate) fn discard_records(path: &Path, read: &[String]) -> Result<usize, String> {
    let mut records = read_records(path)?;
    let mut removed = 0;
    for line in read {
        if let Some(i) = records.iter().position(|r| r == line) {
            records.remove(i);
            removed += 1;
        } else {
            log::debug!(
                "[APPLOG_SPILL] a record read earlier is gone (bound drop); nothing to discard"
            );
        }
    }
    if removed > 0 {
        write_records(path, &records)?;
    }
    Ok(removed)
}

/// The page is leaving the screen: appends its pending batch (one JSON line) to the spill file.
#[tauri::command]
pub(crate) fn applog_spill_append(app: tauri::AppHandle, record: String) -> Result<(), String> {
    let _g = SPILL_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let path = spill_path(&app)?;
    match append_record(&path, &record) {
        Ok(dropped) => {
            log::debug!(
                "[APPLOG_SPILL] appended {} bytes ({dropped} dropped)",
                record.len()
            );
            Ok(())
        }
        Err(e) => {
            log::error!("[APPLOG_SPILL] append failed: {e}");
            Err(e)
        }
    }
}

/// The records waiting to be folded into the ring, oldest first (not removed: see
/// [`applog_spill_discard`]).
#[tauri::command]
pub(crate) fn applog_spill_read(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let _g = SPILL_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let records = read_records(&spill_path(&app)?).inspect_err(|e| {
        log::error!("[APPLOG_SPILL] read failed: {e}");
    })?;
    log::debug!("[APPLOG_SPILL] read {} record(s)", records.len());
    Ok(records)
}

/// Removes the records the page read (given back verbatim) once it has stored them.
#[tauri::command]
pub(crate) fn applog_spill_discard(
    app: tauri::AppHandle,
    records: Vec<String>,
) -> Result<(), String> {
    let _g = SPILL_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    log::debug!(
        "[APPLOG_SPILL] discard requested for {} record(s)",
        records.len()
    );
    let n = discard_records(&spill_path(&app)?, &records).inspect_err(|e| {
        log::error!("[APPLOG_SPILL] discard failed: {e}");
    })?;
    log::debug!("[APPLOG_SPILL] discarded {n} record(s)");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-spill-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir.join(SPILL_FILE)
    }

    #[test]
    fn records_come_back_in_order_and_discard_keeps_the_newer_ones() {
        let p = scratch("order");
        append_record(&p, "{\"a\":1}").unwrap();
        append_record(&p, "{\"a\":2}").unwrap();
        assert_eq!(read_records(&p).unwrap(), vec!["{\"a\":1}", "{\"a\":2}"]);
        let read = read_records(&p).unwrap();
        append_record(&p, "{\"a\":3}").unwrap();
        assert_eq!(discard_records(&p, &read).unwrap(), 2);
        assert_eq!(read_records(&p).unwrap(), vec!["{\"a\":3}"]);
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn a_missing_file_reads_as_empty() {
        assert!(read_records(&scratch("missing")).unwrap().is_empty());
    }

    #[test]
    fn a_record_with_a_newline_is_refused() {
        let p = scratch("newline");
        assert!(append_record(&p, "a\nb").is_err());
        assert!(read_records(&p).unwrap().is_empty());
    }

    #[test]
    fn the_file_is_bounded_and_the_oldest_records_go() {
        let p = scratch("bound");
        let big = "x".repeat(MAX_SPILL_BYTES / 2 - 5);
        append_record(&p, &big).unwrap();
        append_record(&p, &big).unwrap();
        let dropped = append_record(&p, "{\"last\":1}").unwrap();
        assert_eq!(dropped, 1);
        let records = read_records(&p).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[1], "{\"last\":1}");
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn an_append_between_the_read_and_the_discard_keeps_the_new_records() {
        let p = scratch("append-between");
        append_record(&p, "{\"a\":1}").unwrap();
        let read = read_records(&p).unwrap();
        append_record(&p, "{\"a\":2}").unwrap();
        append_record(&p, "{\"a\":3}").unwrap();
        assert_eq!(discard_records(&p, &read).unwrap(), 1);
        assert_eq!(read_records(&p).unwrap(), vec!["{\"a\":2}", "{\"a\":3}"]);
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn a_bound_drop_between_the_read_and_the_discard_never_deletes_unread_records() {
        let p = scratch("drop-between");
        let big = "x".repeat(MAX_SPILL_BYTES / 2 - 10);
        append_record(&p, &format!("{big}1")).unwrap();
        let read = read_records(&p).unwrap();
        // Two more big records push the first (the one read) out of the bound.
        append_record(&p, &format!("{big}2")).unwrap();
        append_record(&p, &format!("{big}3")).unwrap();
        let before = read_records(&p).unwrap();
        assert!(!before.contains(&read[0]));
        // A count-based discard would now eat an unread record; identity removes nothing.
        assert_eq!(discard_records(&p, &read).unwrap(), 0);
        assert_eq!(read_records(&p).unwrap(), before);
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }
}
