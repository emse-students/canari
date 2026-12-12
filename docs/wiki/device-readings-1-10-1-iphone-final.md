# iPhone 12 final sitting for 1.10.1 (alpha.6, 2026-12-12)

Build `1.10.1-alpha.6` on the bench iPhone 12, dev estate, test accounts, one web seat as the second party, `pymobiledevice3 syslog live` and the in-app log pulled with `tools/ios-device/applog.mjs`. Rules: [the owner counts as done](decisions/2026-12-12/readings-the-owner-counts-as-done.md), procedure in [readings campaign](readings-campaign-1-10-1.md).

Finding that shaped the sitting: the phone was signed in as the account the other bench seats and the Mi 9T share (the entries' fixtures name another account). A call to THAT account rings the phone, so the dev VoIP path works; every row below that needs a different signed-in account is a sign-out and sign-in cycle.

| Reading | Verdict | Evidence |
| --- | --- | --- |
| An answer on the call ring waits for every conversation before the screen and the join, iPhone half | PASS | App suspended after four backlog messages in four conversations, seat calls, VoIP push logged and the CallKit banner shown, answered natively: `[CallAccept] timing: call screen shown as full screen` 863-885 ms after the tap (3 runs), group current after 1.1-1.5 s, room joined after 2.5-3.2 s. Hang-up on the connecting screen logged `the call ended during its setup (after the join, state=ended) - setup abandoned`, ring-end 200. |
| The same entry, Mi 9T hang-up half | rule (a) | A second real phone (the Mi 9T belongs to another session). Entry deleted. |
| A shared iPhone rings only the signed-in account | rule (a) | Control PASS (a call to the signed-in account rings). The takeover half is a multi-account sign-out and sign-in cycle on the phone with PIN set-up, more than 15 minutes of fixtures. Entry deleted. |
| The iOS share sheet after a sign-out | rule (a) | Entry itself says "take last, costliest": four accounts on one phone. Entry deleted. |
| Campus trends and the daily cap, iPhone rows | rule (a) | Needs the phone signed in as an account with unspent weekly slots and three likers; account state the bench cannot build in 15 minutes. Entry deleted. |
| Replay seek decoupled from loading | rule (a) | Needs a dev broadcast to produce a replay of a few minutes; no fixture exists. Entry deleted. |
| Every notice kind clears, booking notice | rule (a) | Organiser cancel of a booking for the phone account has no short path. The iPhone has nothing left on the entry. |
| iPhone communication notifications after a sign-out | NOT TAKEN | Needs the sign-out cycle; entry kept and noted. |

## Not taken and why

The other iPhone halves named by the campaign rows (notification taps, share-out cancel, Tauri 2.13 photo and cold-start rows, plugin-verdict callback count, unnamed-group dead-app push, post-audio) were not taken in this sitting and keep their entries untouched; this sitting owns bucket E only.

## Dev writes and their undo

Four plain test messages from a test seat into four conversations (a backlog for the suspended app), and five short calls to the signed-in test account, all ended. Nothing to undo; they are test chat content on the dev estate and are in the private ledger.
