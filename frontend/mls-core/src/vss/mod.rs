//! VSS dossiers: reports of sexist and sexual violence that only the named referents can open.
//!
//! THE DESIGN IS `docs/wiki/protocols/vss-dossiers.md`, and the rules here are FROZEN per label: two
//! app releases that judged one entry differently would disagree on who reads a dossier. Changing a
//! rule means a new label, never an edit.
//!
//! - [`keys`]: the follow-up code, the device keys, the seals and the content encryption;
//! - [`chain`]: the signed list of referents a depositor's app trusts instead of the server;
//! - [`dossier`]: one report and its chat, a signed log sealed to the readers it owes;
//! - [`work`]: what an anonymous deposit costs its sender;
//! - [`referent`]: a referent device's keys, the logs it remembers, and what its screens show.
//!
//! An entry that breaks a rule is VOID ([`Verdict::Void`]): it keeps its place in the hash chain and
//! changes nothing. Only a broken hash chain or an unknown version stops a replay ([`VssError`]).

pub mod chain;
pub mod codec;
pub mod dossier;
pub mod keys;
pub mod notes;
pub mod pairing;
pub mod pcstore;
pub mod referent;
pub mod work;
pub mod xwing;

#[cfg(test)]
mod life_tests;
#[cfg(test)]
mod life_vectors;
#[cfg(test)]
mod notes_tests;
#[cfg(test)]
mod notes_vectors;
#[cfg(test)]
mod pairing_tests;
#[cfg(test)]
mod referent_tests;
#[cfg(test)]
mod suite_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod vectors;
#[cfg(test)]
mod web_tests;

/// Why an operation failed - a TYPE, classified by the JS side on [`VssError::code`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum VssError {
    /// Bytes that are not the structure they claim to be.
    #[error("malformed VSS bytes")]
    Malformed,
    /// A label or an entry type this build does not know: the app must be updated.
    #[error("VSS entry from a newer version")]
    UpdateRequired,
    /// The numbering, the previous hash or the dispositif of an entry does not follow.
    #[error("broken VSS hash chain")]
    BrokenChain,
    /// The chain is not the one this app release pins.
    #[error("VSS chain does not match its pin")]
    PinMismatch,
    /// A dossier entry quotes a chain longer than the one held: fetch the rest.
    #[error("referent chain is behind")]
    ChainBehind,
    /// Well-formed, and it does not open: another key, another place, or changed bytes.
    #[error("VSS ciphertext does not open")]
    Refused,
    /// A key was sealed to this reader and it is not the one its commitment names.
    #[error("VSS seal does not match its commitment")]
    SealFault,
    /// The follow-up code is not one: wrong length, symbol or check symbol.
    #[error("not a follow-up code")]
    BadCode,
    /// The current key has a reader no longer owed: a rekey comes first.
    #[error("VSS rekey needed first")]
    RekeyFirst,
    /// The entry this device was about to send would be void.
    #[error("VSS entry would be void: {0:?}")]
    WouldBeVoid(VoidReason),
    /// The platform could not produce randomness.
    #[error("no randomness")]
    Randomness,
    /// The server's log differs from the one this device holds at an entry both have.
    #[error("VSS log differs from the one held")]
    Diverged,
    /// A seal or a sealing key whose algorithm id this build does not know.
    #[error("unknown VSS sealing suite")]
    UnknownSuite,
    /// A log of the classical format (`-v1`), sealed without a post-quantum key: no referent of it has
    /// an X-Wing key, so nothing may be sealed to it. The scheme is created again.
    #[error("VSS log of the classical format: its referents hold no post-quantum key")]
    RetiredFormat,
}

impl VssError {
    /// A stable code for the JS side.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Malformed => "malformed",
            Self::UpdateRequired => "update-required",
            Self::BrokenChain => "broken-chain",
            Self::PinMismatch => "pin-mismatch",
            Self::ChainBehind => "chain-behind",
            Self::Refused => "refused",
            Self::SealFault => "seal-fault",
            Self::BadCode => "bad-code",
            Self::RekeyFirst => "rekey-first",
            Self::WouldBeVoid(reason) => reason.wire_code(),
            Self::Randomness => "randomness",
            Self::Diverged => "diverged",
            Self::UnknownSuite => "unknown-suite",
            Self::RetiredFormat => "retired-format",
        }
    }
}

/// The rule a void entry broke.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VoidReason {
    /// The payload of a known type does not parse.
    Payload,
    /// The signature does not verify.
    Signature,
    /// The author is not in post, or not a reader, at that point.
    Author,
    /// The author is in post and this act is not theirs.
    Authority,
    /// The act's object is not in the state it needs (already there, gone, the root, the last device).
    Subject,
    /// A device did not consent, or its id was already used.
    Device,
    /// A proposal unknown, already used, withdrawn, overtaken, or approved by its own author.
    Proposal,
    /// The quoted referent chain went backwards or is not ours.
    Head,
    /// The generation is not the one this entry must carry.
    Generation,
    /// The seals are not exactly those owed.
    Readers,
}

impl VoidReason {
    /// The code a would-be-void refusal crosses the wasm and Tauri boundary as: `would-be-void:` and
    /// the rule's kebab name, so the UI words each rule and a reader of the log tells them apart.
    /// The part before the colon is the stable code every older client already knows.
    pub fn wire_code(self) -> &'static str {
        match self {
            Self::Payload => "would-be-void:payload",
            Self::Signature => "would-be-void:signature",
            Self::Author => "would-be-void:author",
            Self::Authority => "would-be-void:authority",
            Self::Subject => "would-be-void:subject",
            Self::Device => "would-be-void:device",
            Self::Proposal => "would-be-void:proposal",
            Self::Head => "would-be-void:head",
            Self::Generation => "would-be-void:generation",
            Self::Readers => "would-be-void:readers",
        }
    }
}

/// What an entry did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Applied,
    Void(VoidReason),
}

#[cfg(test)]
mod wire_code_tests {
    use super::*;

    const ALL: [VoidReason; 10] = [
        VoidReason::Payload,
        VoidReason::Signature,
        VoidReason::Author,
        VoidReason::Authority,
        VoidReason::Subject,
        VoidReason::Device,
        VoidReason::Proposal,
        VoidReason::Head,
        VoidReason::Generation,
        VoidReason::Readers,
    ];

    #[test]
    fn each_void_reason_crosses_as_its_own_code_under_the_stable_prefix() {
        let mut seen = std::collections::HashSet::new();
        for reason in ALL {
            let code = VssError::WouldBeVoid(reason).code();
            assert!(code.starts_with("would-be-void:"), "{reason:?} -> {code}");
            assert_eq!(
                code.trim_start_matches("would-be-void:"),
                format!("{reason:?}").to_lowercase(),
                "the suffix is the rule's own name"
            );
            assert!(seen.insert(code), "{code} names two rules");
        }
    }

    /// The frontend's `void-reasons.json` lists exactly the rules the core names, so a rule added here
    /// without the file is a failing test and not a refusal the UI reads as unknown.
    #[test]
    fn the_frontend_list_of_void_reasons_is_the_core_s() {
        let file = include_str!("../../../src/lib/vss/void-reasons.json");
        let listed: Vec<&str> = file.split('"').skip(1).step_by(2).collect();
        let core: Vec<String> = ALL
            .iter()
            .map(|r| {
                r.wire_code()
                    .trim_start_matches("would-be-void:")
                    .to_string()
            })
            .collect();
        assert_eq!(listed, core);
    }
}
