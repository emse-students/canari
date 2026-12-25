//! THE TYPED ANSWER OF A NATIVE ENTRY POINT THAT USED TO ANSWER A BARE BOOLEAN.
//!
//! `Java_fr_emse_canari_*` entry points of a push (the key-group join's settle and finish, the
//! pending-DB sweep, the outbox mirror's write, append and fold, the push-log append) answered
//! `true` or `false`, so the Kotlin caller could only log "failed" and the Rust line that said why
//! is lost in a killed app. Each now answers one token, `ok`, `declined:<cause>` or
//! `failed:<cause>`, from a CLOSED cause set per entry point:
//!
//! - `declined` is a refusal that is a fact and not a fault (the slot is no longer the account's:
//!   "the state already holds it"), which the caller never logs as an error;
//! - `failed` is something that did not work, logged at its own level by the caller.
//!
//! The cause is chosen WHERE IT IS THROWN, as a type, never read back from a message. The sets are
//! the contract `libs/contracts/native-push-answer.cases.json`, read by this module's test and by
//! the Kotlin reader's (`NativePushAnswer`). The welcome join keeps its own, richer contract
//! (`background-join-answer.cases.json`: it also says whether a retry can help).

/// A closed cause set of one entry point.
pub trait Cause: Copy + 'static {
    /// The JNI function's short name, the key of its set in the contract.
    const ENTRY: &'static str;
    /// Every variant, so the contract test can compare the whole set.
    const ALL: &'static [Self];
    /// The stable token the Kotlin reader matches, never prose.
    fn token(self) -> &'static str;
    /// Whether the refusal is a fact and not a fault.
    fn is_declined(self) -> bool;
}

/// The JNI answer of `result`: `ok`, `declined:<cause>` or `failed:<cause>`.
pub fn answer<C: Cause>(result: Result<(), C>) -> String {
    match result {
        Ok(()) => "ok".to_string(),
        Err(cause) if cause.is_declined() => format!("declined:{}", cause.token()),
        Err(cause) => format!("failed:{}", cause.token()),
    }
}

/// A typed failure with the detail the Rust log keeps (the Kotlin side reads only the cause).
#[derive(Debug)]
pub struct Failure<C> {
    pub cause: C,
    pub detail: String,
}

impl<C: Cause> Failure<C> {
    /// Classifies `detail` as `cause` at the throw.
    pub fn new(cause: C, detail: impl Into<String>) -> Self {
        Self {
            cause,
            detail: detail.into(),
        }
    }
}

impl<C: Cause> std::fmt::Display for Failure<C> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.cause.token(), self.detail)
    }
}

/// The JNI string of an answer token. A string that cannot be built answers null, which the Kotlin
/// reader says as an unreadable answer, and is said here at error too: this crate's log may be the
/// only place the cause of it survives.
#[cfg(target_os = "android")]
pub fn jni_token<'a>(env: &mut jni::JNIEnv<'a>, token: String) -> jni::objects::JString<'a> {
    env.new_string(&token).unwrap_or_else(|e| {
        log::error!("[NATIVE_ANSWER] answer token {token} not returned: {e}");
        jni::objects::JString::from(jni::objects::JObject::null())
    })
}

macro_rules! cause_enum {
    ($(#[$meta:meta])* $name:ident, $entry:literal, { $($variant:ident = $token:literal, $declined:literal;)+ }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum $name {
            $($variant,)+
        }

        impl Cause for $name {
            const ENTRY: &'static str = $entry;
            const ALL: &'static [Self] = &[$(Self::$variant,)+];
            fn token(self) -> &'static str {
                match self {
                    $(Self::$variant => $token,)+
                }
            }
            fn is_declined(self) -> bool {
                match self {
                    $(Self::$variant => $declined,)+
                }
            }
        }
    };
}

cause_enum! {
    /// Why `nativeKeyGroupJoinSettle` did not write the ledger.
    SettleCause, "nativeKeyGroupJoinSettle", {
        SlotMoved = "slot-moved", true;
        LedgerUnwritable = "ledger-unwritable", false;
        LedgerUnreadable = "ledger-unreadable", false;
        LockPoisoned = "lock-poisoned", false;
        BadSettlement = "bad-settlement", false;
        Jni = "jni", false;
    }
}

cause_enum! {
    /// Why `nativeFinishKeyGroupJoin` did not install the staged state: the server holds a leaf this
    /// device has no state for, so every cause is a failure.
    FinishCause, "nativeFinishKeyGroupJoin", {
        SlotMoved = "slot-moved", false;
        StagedUnreadable = "staged-unreadable", false;
        WriteRefused = "write-refused", false;
        LockPoisoned = "lock-poisoned", false;
        Jni = "jni", false;
    }
}

cause_enum! {
    /// Why `nativeProcessBackgroundTasks` (the pending-DB sweep) did not complete.
    SweepCause, "nativeProcessBackgroundTasks", {
        Runtime = "runtime", false;
        Database = "database", false;
        Jni = "jni", false;
    }
}

cause_enum! {
    /// Why `nativeWriteOutboxMirror` did not write the mirror.
    MirrorWriteCause, "nativeWriteOutboxMirror", {
        Io = "io", false;
        Jni = "jni", false;
    }
}

cause_enum! {
    /// Why `nativeAppendOutboxJournal` did not queue the line.
    JournalAppendCause, "nativeAppendOutboxJournal", {
        Io = "io", false;
        Jni = "jni", false;
    }
}

cause_enum! {
    /// Why `nativeFoldOutboxMirror` did not fold the journal.
    MirrorFoldCause, "nativeFoldOutboxMirror", {
        Io = "io", false;
        Jni = "jni", false;
    }
}

cause_enum! {
    /// Why `nativeAppendPushLog` did not write the line.
    PushLogCause, "nativeAppendPushLog", {
        Io = "io", false;
        Jni = "jni", false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contract() -> serde_json::Value {
        serde_json::from_str(include_str!(
            "../../../../libs/contracts/native-push-answer.cases.json"
        ))
        .unwrap()
    }

    fn set_of(entry: &serde_json::Value, key: &str) -> Vec<String> {
        entry[key]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c.as_str().unwrap().to_string())
            .collect()
    }

    /// Every cause of `C` is in the contract under its kind, and the contract names no other.
    fn assert_matches_contract<C: Cause>() {
        let fixture = contract();
        let entry = &fixture["entries"][C::ENTRY];
        assert!(entry.is_object(), "{} is not in the contract", C::ENTRY);
        let mut failed: Vec<String> = C::ALL
            .iter()
            .filter(|c| !c.is_declined())
            .map(|c| c.token().to_string())
            .collect();
        let mut declined: Vec<String> = C::ALL
            .iter()
            .filter(|c| c.is_declined())
            .map(|c| c.token().to_string())
            .collect();
        let (mut want_failed, mut want_declined) =
            (set_of(entry, "failed"), set_of(entry, "declined"));
        failed.sort();
        declined.sort();
        want_failed.sort();
        want_declined.sort();
        assert_eq!(failed, want_failed, "{}: failed causes", C::ENTRY);
        assert_eq!(declined, want_declined, "{}: declined causes", C::ENTRY);
        let tokens: Vec<&str> = fixture["cases"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["entry"] == C::ENTRY)
            .map(|c| c["token"].as_str().unwrap())
            .collect();
        assert!(tokens.contains(&"ok"), "{}: no `ok` case", C::ENTRY);
        for cause in C::ALL {
            let token = answer::<C>(Err(*cause));
            assert!(
                tokens.contains(&token.as_str()),
                "{} wrote {token}, which the contract does not list",
                C::ENTRY
            );
        }
        assert_eq!(answer::<C>(Ok(())), "ok");
    }

    #[test]
    fn every_entry_points_cause_set_is_the_contracts() {
        assert_matches_contract::<SettleCause>();
        assert_matches_contract::<FinishCause>();
        assert_matches_contract::<SweepCause>();
        assert_matches_contract::<MirrorWriteCause>();
        assert_matches_contract::<JournalAppendCause>();
        assert_matches_contract::<MirrorFoldCause>();
        assert_matches_contract::<PushLogCause>();
        let entries = contract()["entries"].as_object().unwrap().len();
        assert_eq!(entries, 7, "an entry point was added to the contract only");
    }

    /// A slot that moved is a FACT for the settle (declined) and a FAULT for the finish (the leaf
    /// is on the server).
    #[test]
    fn the_same_slot_refusal_is_declined_for_the_settle_and_failed_for_the_finish() {
        assert_eq!(answer(Err(SettleCause::SlotMoved)), "declined:slot-moved");
        assert_eq!(answer(Err(FinishCause::SlotMoved)), "failed:slot-moved");
    }
}
