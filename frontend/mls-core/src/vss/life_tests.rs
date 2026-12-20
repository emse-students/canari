//! The life cycle of a dossier: taking charge, closing, reopening, extending the retention, withdrawing,
//! the deferred erase and the consented export (`docs/wiki/protocols/vss-dossiers.md`, "The life
//! cycle"). Every entry type has its authority and each illegal transition its test, and a void
//! entry changes nothing.

use super::chain::Chain;
use super::dossier::{CaseState, Dossier, DossierAction, MAX_RETENTION_YEARS};
use super::keys::VssKeys;
use super::tests::{Case, World, code, keys};
use super::{Verdict, VoidReason, VssError};

/// How an entry of a text-less type is judged, whoever sends it.
fn judged(c: &Case, chain: &Chain, author: &VssKeys, action: &DossierAction) -> Verdict {
    c.judge(chain, author, 0, action)
}

/// How an entry that carries a text is judged.
fn judged_text(
    c: &Case,
    chain: &Chain,
    author: &VssKeys,
    action: &DossierAction,
    text: &[u8],
) -> Verdict {
    let key = c.dossier.open_key(0, author).unwrap();
    let entry = c
        .dossier
        .sign_entry(chain, author, 0, action, Some((&key, text)))
        .unwrap();
    c.dossier.clone().push(chain, &entry).unwrap()
}

const AUTHORITY: Verdict = Verdict::Void(VoidReason::Authority);
const SUBJECT: Verdict = Verdict::Void(VoidReason::Subject);

fn desk() -> (World, Case, VssKeys, VssKeys) {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let case = Case::open(&w, &[]);
    (w, case, root, ana)
}

fn applied(c: &mut Case, w: &World, entry: Result<Vec<u8>, VssError>) {
    c.stands(w, entry);
}

#[test]
fn a_filed_dossier_is_received() {
    let (_, c, _, _) = desk();
    assert_eq!(c.dossier.case_state(), &CaseState::Received);
    assert!(!c.dossier.erase_pending() && !c.dossier.consent_open());
    assert!(c.dossier.life().is_empty());
}

#[test]
fn a_referent_takes_charge_and_another_may_take_over() {
    let (w, mut c, root, ana) = desk();
    let entry = c.dossier.write_take_charge(&w.chain, &ana);
    applied(&mut c, &w, entry);
    assert_eq!(c.dossier.case_state(), &CaseState::Taken("ana".into()));
    // The same referent again changes nothing: refused where it is written.
    assert_eq!(
        c.dossier.write_take_charge(&w.chain, &ana),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    let entry = c.dossier.write_take_charge(&w.chain, &root);
    applied(&mut c, &w, entry);
    assert_eq!(c.dossier.case_state(), &CaseState::Taken("root".into()));
    let life = c.dossier.life();
    assert_eq!(life.len(), 2);
    assert_eq!(life[0].account.as_deref(), Some("ana"));
    assert_eq!(life[1].kind, "take-charge");
}

#[test]
fn the_depositor_never_takes_charge_closes_reopens_or_extends() {
    let (w, c, _, _) = desk();
    let me = &c.me.keys;
    for action in [
        DossierAction::TakeCharge,
        DossierAction::Close { years: 5 },
        DossierAction::Reopen,
        DossierAction::ExtendRetention { years: 6 },
    ] {
        assert_eq!(judged(&c, &w.chain, me, &action), AUTHORITY, "{action:?}");
    }
    let export = DossierAction::ExportRecord;
    assert_eq!(judged_text(&c, &w.chain, me, &export, b"x"), AUTHORITY);
}

#[test]
fn a_referent_never_withdraws_asks_for_an_erase_or_consents() {
    let (w, c, _, ana) = desk();
    for action in [
        DossierAction::Withdraw,
        DossierAction::EraseRequest,
        DossierAction::EraseCancel,
    ] {
        assert_eq!(judged(&c, &w.chain, &ana, &action), AUTHORITY, "{action:?}");
    }
    let consent = DossierAction::Consent { granted: true };
    assert_eq!(judged_text(&c, &w.chain, &ana, &consent, b"x"), AUTHORITY);
}

#[test]
fn somebody_kept_out_of_the_dossier_acts_on_nothing() {
    let root = keys();
    let mut w = World::new(&root);
    let eve = w.add(&root, "eve");
    let c = Case::open(&w, &["eve"]);
    for action in [DossierAction::TakeCharge, DossierAction::Close { years: 5 }] {
        assert_eq!(
            judged(&c, &w.chain, &eve, &action),
            Verdict::Void(VoidReason::Author)
        );
    }
}

#[test]
fn closing_names_the_retention_and_needs_a_dossier_still_open() {
    let (w, mut c, root, ana) = desk();
    let entry = c.dossier.write_close(&w.chain, &ana, 5);
    applied(&mut c, &w, entry);
    assert_eq!(
        c.dossier.case_state(),
        &CaseState::Closed {
            by: "ana".into(),
            years: 5
        }
    );
    // Closed already, and neither taken nor withdrawn from there.
    for action in [
        DossierAction::Close { years: 5 },
        DossierAction::TakeCharge,
        DossierAction::Withdraw,
    ] {
        let author = if matches!(action, DossierAction::Withdraw) {
            &c.me.keys
        } else {
            &root
        };
        assert_eq!(judged(&c, &w.chain, author, &action), SUBJECT, "{action:?}");
    }
    assert_eq!(c.dossier.life().last().unwrap().years, Some(5));
}

#[test]
fn a_retention_is_between_one_year_and_the_bound() {
    let (w, c, _, ana) = desk();
    for years in [0, MAX_RETENTION_YEARS + 1, u32::MAX] {
        let action = DossierAction::Close { years };
        assert_eq!(
            judged(&c, &w.chain, &ana, &action),
            Verdict::Void(VoidReason::Payload),
            "{years}"
        );
        assert!(c.dossier.write_close(&w.chain, &ana, years).is_err());
    }
    for years in [1, MAX_RETENTION_YEARS] {
        assert!(c.dossier.write_close(&w.chain, &ana, years).is_ok());
    }
}

#[test]
fn only_a_closed_dossier_is_reopened_and_the_reopener_takes_charge() {
    let (w, mut c, root, ana) = desk();
    assert_eq!(
        c.dossier.write_reopen(&w.chain, &ana),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    let entry = c.dossier.write_close(&w.chain, &ana, 5);
    applied(&mut c, &w, entry);
    let entry = c.dossier.write_reopen(&w.chain, &root);
    applied(&mut c, &w, entry);
    assert_eq!(c.dossier.case_state(), &CaseState::Taken("root".into()));
    // It can be closed again, with another number.
    let entry = c.dossier.write_close(&w.chain, &ana, 7);
    applied(&mut c, &w, entry);
    assert_eq!(
        c.dossier.case_state(),
        &CaseState::Closed {
            by: "ana".into(),
            years: 7
        }
    );
}

#[test]
fn the_retention_is_extended_never_shortened_and_only_when_closed() {
    let (w, mut c, root, ana) = desk();
    assert_eq!(
        c.dossier.write_extend_retention(&w.chain, &ana, 9),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    let entry = c.dossier.write_close(&w.chain, &ana, 5);
    applied(&mut c, &w, entry);
    for years in [5, 4] {
        assert_eq!(
            c.dossier.write_extend_retention(&w.chain, &root, years),
            Err(VssError::WouldBeVoid(VoidReason::Subject)),
            "{years}"
        );
    }
    let entry = c.dossier.write_extend_retention(&w.chain, &root, 10);
    applied(&mut c, &w, entry);
    assert_eq!(
        c.dossier.case_state(),
        &CaseState::Closed {
            by: "ana".into(),
            years: 10
        }
    );
    assert!(
        c.dossier
            .write_extend_retention(&w.chain, &root, MAX_RETENTION_YEARS + 1)
            .is_err()
    );
}

#[test]
fn a_withdrawal_stops_the_referents_and_leaves_the_talk() {
    let (w, mut c, root, ana) = desk();
    let entry = c.dossier.write_take_charge(&w.chain, &ana);
    applied(&mut c, &w, entry);
    let entry = c.dossier.write_withdraw(&w.chain, &c.me.keys);
    applied(&mut c, &w, entry);
    assert_eq!(c.dossier.case_state(), &CaseState::Withdrawn);
    for action in [
        DossierAction::TakeCharge,
        DossierAction::Close { years: 5 },
        DossierAction::Reopen,
        DossierAction::ExtendRetention { years: 9 },
        DossierAction::Withdraw,
    ] {
        let author = if matches!(action, DossierAction::Withdraw) {
            &c.me.keys
        } else {
            &root
        };
        assert_eq!(judged(&c, &w.chain, author, &action), SUBJECT, "{action:?}");
    }
    // Both sides may still write: the dossier stays readable, and an erase is asked for with a talk.
    c.say(&w, &ana, b"we are here");
    let me = c.me.clone();
    c.say(&w, &me.keys, b"thank you");
    assert_eq!(c.dossier.texts().len(), 3);
}

#[test]
fn a_closed_dossier_cannot_be_withdrawn_but_can_be_erased() {
    let (w, mut c, _, ana) = desk();
    let entry = c.dossier.write_close(&w.chain, &ana, 5);
    applied(&mut c, &w, entry);
    let me = c.me.clone();
    assert!(c.dossier.write_withdraw(&w.chain, &me.keys).is_err());
    let entry = c.dossier.write_erase_request(&w.chain, &me.keys);
    applied(&mut c, &w, entry);
    assert!(c.dossier.erase_pending());
}

#[test]
fn an_erase_is_asked_once_and_taken_back_from_any_device_with_the_code() {
    let (w, mut c, _, _) = desk();
    let me = c.me.clone();
    assert_eq!(
        c.dossier.write_erase_cancel(&w.chain, &me.keys),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    let entry = c.dossier.write_erase_request(&w.chain, &me.keys);
    applied(&mut c, &w, entry);
    assert!(c.dossier.erase_pending());
    assert_eq!(
        c.dossier.write_erase_request(&w.chain, &me.keys),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    // A new code (another device, or the old one stolen): the new key takes the erase back.
    let newer = code();
    let rotation = c.dossier.write_rotation(&w.chain, &me.keys, &newer);
    applied(&mut c, &w, rotation);
    assert_eq!(
        judged(&c, &w.chain, &me.keys, &DossierAction::EraseCancel),
        Verdict::Void(VoidReason::Author)
    );
    let entry = c.dossier.write_erase_cancel(&w.chain, &newer.keys);
    applied(&mut c, &w, entry);
    assert!(!c.dossier.erase_pending());
    // And it may be asked for again.
    let entry = c.dossier.write_erase_request(&w.chain, &newer.keys);
    applied(&mut c, &w, entry);
    assert!(c.dossier.erase_pending());
}

#[test]
fn an_export_needs_a_standing_consent_and_uses_it_up() {
    let (w, mut c, root, ana) = desk();
    let me = c.me.clone();
    // No consent: no record of an export.
    assert_eq!(
        c.dossier.write_export_record(&w.chain, &ana, b"everything"),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    let entry = c
        .dossier
        .write_consent(&w.chain, &me.keys, true, b"the report only");
    applied(&mut c, &w, entry);
    assert!(c.dossier.consent_open());
    // One consent at a time.
    assert_eq!(
        c.dossier.write_consent(&w.chain, &me.keys, true, b"again"),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    let entry = c.dossier.write_export_record(&w.chain, &ana, b"the report");
    applied(&mut c, &w, entry);
    assert!(!c.dossier.consent_open());
    // One consent, one export.
    assert_eq!(
        c.dossier.write_export_record(&w.chain, &root, b"again"),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    let kinds: Vec<&str> = c.dossier.texts().iter().map(|t| t.kind.name()).collect();
    assert_eq!(kinds, ["report", "consent", "export"]);
}

#[test]
fn a_consent_is_taken_back_before_it_is_used() {
    let (w, mut c, _, ana) = desk();
    let me = c.me.clone();
    assert_eq!(
        c.dossier.write_consent(&w.chain, &me.keys, false, b"no"),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
    let entry = c.dossier.write_consent(&w.chain, &me.keys, true, b"all");
    applied(&mut c, &w, entry);
    let entry = c.dossier.write_consent(&w.chain, &me.keys, false, b"no");
    applied(&mut c, &w, entry);
    assert!(!c.dossier.consent_open());
    assert_eq!(
        c.dossier.write_export_record(&w.chain, &ana, b"everything"),
        Err(VssError::WouldBeVoid(VoidReason::Subject))
    );
}

#[test]
fn the_text_of_a_consent_and_of_an_export_is_read_by_the_readers_alone() {
    let (w, mut c, _, ana) = desk();
    let me = c.me.clone();
    let entry = c
        .dossier
        .write_consent(&w.chain, &me.keys, true, b"the report and the chat");
    applied(&mut c, &w, entry);
    let entry = c
        .dossier
        .write_export_record(&w.chain, &ana, b"the report and the chat");
    applied(&mut c, &w, entry);
    let stranger = keys();
    assert!(c.reads(&stranger).iter().all(Option::is_none));
    let read = c.reads(&ana);
    assert_eq!(read[1].as_deref(), Some(&b"the report and the chat"[..]));
    assert_eq!(read[2].as_deref(), Some(&b"the report and the chat"[..]));
}

#[test]
fn a_life_entry_with_a_text_is_refused_while_somebody_who_left_holds_the_key() {
    let root = keys();
    let mut w = World::new(&root);
    let ana = w.add(&root, "ana");
    let bob = w.add(&root, "bob");
    w.confirm(&root, "bob");
    let mut c = Case::open(&w, &[]);
    c.say(&w, &bob, b"hello");
    let leave = w
        .chain
        .write(&bob, &super::chain::ChainAction::Leave)
        .unwrap();
    w.chain.push(&leave).unwrap();
    assert!(c.dossier.needs_rekey(&w.chain));
    let me = c.me.clone();
    assert_eq!(
        c.dossier.write_consent(&w.chain, &me.keys, true, b"all"),
        Err(VssError::RekeyFirst)
    );
    assert_eq!(
        c.dossier.write_export_record(&w.chain, &ana, b"all"),
        Err(VssError::RekeyFirst)
    );
}

#[test]
fn the_text_less_types_refuse_a_ciphertext_and_the_others_need_one() {
    let (w, c, _, ana) = desk();
    let me = &c.me.keys;
    // A ciphertext where there must be none, and none where there must be one: void, never kept.
    assert_eq!(
        judged_text(&c, &w.chain, &ana, &DossierAction::TakeCharge, b"x"),
        Verdict::Void(VoidReason::Payload)
    );
    assert_eq!(
        judged(&c, &w.chain, me, &DossierAction::Consent { granted: true }),
        Verdict::Void(VoidReason::Payload)
    );
    assert_eq!(
        judged(&c, &w.chain, &ana, &DossierAction::ExportRecord),
        Verdict::Void(VoidReason::Payload)
    );
}

#[test]
fn a_life_entry_of_another_generation_is_void() {
    let (w, c, _, ana) = desk();
    let entry = c
        .dossier
        .sign_entry(&w.chain, &ana, 3, &DossierAction::TakeCharge, None)
        .unwrap();
    assert_eq!(
        c.dossier.clone().push(&w.chain, &entry).unwrap(),
        Verdict::Void(VoidReason::Generation)
    );
}

#[test]
fn a_stranger_acts_on_nothing_and_a_void_entry_changes_no_state() {
    let (w, mut c, _, ana) = desk();
    let stranger = keys();
    for action in [DossierAction::TakeCharge, DossierAction::Withdraw] {
        assert_eq!(
            judged(&c, &w.chain, &stranger, &action),
            Verdict::Void(VoidReason::Author)
        );
    }
    // A void entry sent anyway keeps its place in the log and moves nothing.
    let void = c
        .dossier
        .sign_entry(&w.chain, &stranger, 0, &DossierAction::Withdraw, None)
        .unwrap();
    assert_eq!(c.push(&w, void), Verdict::Void(VoidReason::Author));
    assert_eq!(c.dossier.case_state(), &CaseState::Received);
    assert!(c.dossier.life().is_empty());
    let entry = c.dossier.write_take_charge(&w.chain, &ana);
    applied(&mut c, &w, entry);
}

#[test]
fn the_life_cycle_replays_to_the_same_state() {
    let (w, mut c, _, ana) = desk();
    let me = c.me.clone();
    let entry = c.dossier.write_take_charge(&w.chain, &ana);
    applied(&mut c, &w, entry);
    let entry = c.dossier.write_close(&w.chain, &ana, 5);
    applied(&mut c, &w, entry);
    let entry = c.dossier.write_erase_request(&w.chain, &me.keys);
    applied(&mut c, &w, entry);
    let replay = Dossier::replay(&w.chain, *c.dossier.id(), &c.entries).unwrap();
    assert_eq!(replay.case_state(), c.dossier.case_state());
    assert_eq!(replay.erase_pending(), c.dossier.erase_pending());
    assert_eq!(replay.life(), c.dossier.life());
    assert_eq!(replay.life().len(), 3);
}

#[test]
fn the_referents_notes_have_no_life_cycle() {
    use super::notes::Notes;
    let (w, c, root, ana) = desk();
    let mut notes = Notes::empty(&w.chain, &c.dossier);
    let first = notes
        .write_note(&w.chain, &c.dossier, &root, b"opened")
        .unwrap();
    assert_eq!(
        notes.push(&w.chain, &c.dossier, &first),
        Ok(Verdict::Applied)
    );
    for action in [
        DossierAction::TakeCharge,
        DossierAction::Close { years: 5 },
        DossierAction::EraseRequest,
    ] {
        let entry = notes
            .log_seeing(&c.dossier)
            .sign_entry(&w.chain, &ana, 0, &action, None)
            .unwrap();
        assert_eq!(
            notes.push(&w.chain, &c.dossier, &entry),
            Ok(Verdict::Void(VoidReason::Payload)),
            "{action:?}"
        );
    }
}
