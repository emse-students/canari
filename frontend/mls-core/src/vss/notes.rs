//! The referents' notes on a dossier: a second log, never sealed to the depositor.
//!
//! `docs/wiki/protocols/vss-notes.md` is the specification. The log has the main log's format under
//! [`super::dossier::NOTES_LABEL`], and every entry also quotes the head of its dossier's MAIN log, which it never goes
//! back on: who the notes are owed to is the referents the main log is owed to at that head, its
//! exclusions applied. The rules are those of [`Dossier`], judged with [`LogKind::Notes`]; this type
//! only hands each call the main log it is judged against, so no state of the main log is kept stale.

use zeroize::Zeroizing;

use super::chain::Chain;
use super::codec::Bytes32;
use super::dossier::{Dossier, LogKind, Sealed};
use super::keys::VssKeys;
use super::{Verdict, VssError};

/// A replayed notes log.
#[derive(Debug, Clone)]
pub struct Notes {
    log: Dossier,
}

impl Notes {
    /// The notes of a dossier nobody has written any yet.
    pub fn empty(chain: &Chain, main: &Dossier) -> Self {
        let mut log = Dossier::empty_of(LogKind::Notes, chain, *main.id());
        log.see_main(main);
        Self { log }
    }

    /// Replays a notes log against the chain and the dossier's main log. The first entry must stand.
    pub fn replay(chain: &Chain, main: &Dossier, entries: &[Vec<u8>]) -> Result<Self, VssError> {
        let mut notes = Self::empty(chain, main);
        for entry in entries {
            notes.log.push(chain, entry)?;
        }
        if !entries.is_empty() && !notes.log.is_open() {
            return Err(VssError::BrokenChain);
        }
        log::debug!("[VSS] notes replayed: {} entries", entries.len());
        Ok(notes)
    }

    /// Appends one entry and says what it did.
    pub fn push(
        &mut self,
        chain: &Chain,
        main: &Dossier,
        entry: &[u8],
    ) -> Result<Verdict, VssError> {
        self.log.see_main(main);
        self.log.push(chain, entry)
    }

    /// This log, judging against `main`.
    fn seeing(&self, main: &Dossier) -> Dossier {
        let mut log = self.log.clone();
        log.see_main(main);
        log
    }

    /// The log as a judge of `main` holds it: what a test signs an entry no honest app would send on.
    #[cfg(test)]
    pub(super) fn log_seeing(&self, main: &Dossier) -> Dossier {
        self.seeing(main)
    }

    /// Writes a note: the first one opens the log. [`VssError::RekeyFirst`] when somebody no longer
    /// owed could read it.
    pub fn write_note(
        &self,
        chain: &Chain,
        main: &Dossier,
        author: &VssKeys,
        text: &[u8],
    ) -> Result<Vec<u8>, VssError> {
        let log = self.seeing(main);
        if log.is_open() {
            log.write_message(chain, author, text)
        } else {
            log.write_open_notes(chain, author, text)
        }
    }

    /// Gives an owed referent every key of the notes this writer holds.
    pub fn write_admit(
        &self,
        chain: &Chain,
        main: &Dossier,
        author: &VssKeys,
        reader: &Bytes32,
    ) -> Result<Vec<u8>, VssError> {
        self.seeing(main).write_admit(chain, author, reader)
    }

    /// Changes the key for exactly the referents owed now: after an exclusion or a removal.
    pub fn write_rekey(
        &self,
        chain: &Chain,
        main: &Dossier,
        author: &VssKeys,
    ) -> Result<Vec<u8>, VssError> {
        self.seeing(main).write_rekey(chain, author)
    }

    /// Says that a key sealed to this reader is not the one committed to.
    pub fn write_seal_fault(
        &self,
        chain: &Chain,
        main: &Dossier,
        author: &VssKeys,
        generation: u32,
    ) -> Result<Vec<u8>, VssError> {
        self.seeing(main)
            .write_seal_fault(chain, author, generation)
    }

    /// Whether somebody no longer owed (excluded by the depositor, or gone from the chain) still holds
    /// the current key: the first thing an excluded person must not read is a note naming them.
    pub fn needs_rekey(&self, chain: &Chain, main: &Dossier) -> bool {
        self.log.is_open() && self.seeing(main).needs_rekey(chain)
    }

    /// The handover still to do by `holder`.
    pub fn owed_admissions(&self, chain: &Chain, main: &Dossier, holder: &Bytes32) -> Vec<Bytes32> {
        if !self.log.is_open() {
            return Vec::new();
        }
        self.seeing(main).owed_admissions(chain, holder)
    }

    /// Whether anybody wrote a note yet.
    pub fn is_open(&self) -> bool {
        self.log.is_open()
    }

    /// The notes, in order.
    pub fn texts(&self) -> &[Sealed] {
        self.log.texts()
    }

    /// Decrypts one note.
    pub fn read_text(
        &self,
        text: &Sealed,
        reader: &VssKeys,
    ) -> Result<Zeroizing<Vec<u8>>, VssError> {
        self.log.read_text(text, reader)
    }

    /// Whether `reader` opens the current key.
    pub fn holds_key(&self, reader: &VssKeys) -> bool {
        self.log.holds_key(reader)
    }

    /// The keys sealed to `reader` that do not open and that they have not told of yet.
    pub fn untold_faults(&self, reader: &VssKeys) -> Vec<u32> {
        self.log.untold_faults(reader)
    }

    /// Who holds the current key.
    pub fn readers(&self) -> Vec<Bytes32> {
        self.log.readers()
    }

    /// The entries quoting a chain or a main log that is not ours.
    pub fn forks(&self) -> &[u32] {
        self.log.forks()
    }

    pub fn length(&self) -> u32 {
        self.log.length()
    }

    pub fn verdicts(&self) -> &[Verdict] {
        self.log.verdicts()
    }
}
