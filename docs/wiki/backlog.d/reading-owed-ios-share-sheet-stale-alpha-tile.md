## P2 - Reading owed - iPhone: no old "Canari Test Alpha" tile in the share sheet after sign-out

target: 1.12.6

_2027-01-01 (owner): the bench iPhone is plugged back in on 2027-01-02; this reading is taken that day on the current 1.12.6 pre-release ([decision](../decisions/2027-01-01/the-owner-answers-of-2027-01-01.md))._

reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone with this build, sign Alpha in, receive two DMs, share a photo from Photos, sign Alpha out, reopen the share sheet at 30 s and 5 min: no tile of the account is offered. PASS deletes this entry; a tile that survives a reinstall is the system own contact learning, recorded in device-traps-ios.md, and the entry is deleted.

Read on `1.11.2-alpha.1`; already in the baseline, so not a regression. **Audit, no defect left in the code:** every donation Canari makes is deleted at sign-out (`ShareSuggestions.clearMessageNotifications`: the NSE's group, then `INInteraction.deleteAll`), the NSE erases its own for an account no longer signed in, and its sender and group `INPerson`s carry `suggestionType: .none` since #4974, so no new contact tile can be learned. The tile read on alpha.1 can therefore only be a residue learned by the system BEFORE that fix, which no app call removes; this entry says whether it is.

**Procedure (bench iPhone, build with #4974, passcode held outside the repo):** sign Alpha in, receive two DMs from another account (banners shown), share a photo from Photos to see the people row, sign Alpha out, reopen the share sheet at 30 s and 5 min. PASS (no tile of the account): delete this entry. A tile that persists though no donation of the current build named it: reinstall the app once and read again; if it survives, it is the system's own contact learning (not ours to clear), record it in `device-traps-ios.md` and delete this entry.
