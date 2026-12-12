## The mail client for the school mailbox (Partage), in four lots (owner, 2026-11-27)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**Decided by the owner on 2026-11-27**, with the mockups validated the same day. The design, the
charter citations, the twelve decisions and every measurement are on [mail-client](../mail-client.md),
the only copy.

The lots, in order:

1. the transport: rustls in WASM and native, and the blind relay in `chat-gateway`;
2. the Zimbra client: sign-in, the sealed password (owner, 2026-11-28: sealed under the device key
   on every platform - a key only the hardware keystore holds on the phones, PIN-derived elsewhere), mail, actions, the directory, typed errors;
3. the screens and the "Mail" tab, the HTML sandbox, and the register and privacy lines;
4. Android notifications, with a battery measurement.

**How it is run** (owner, 2026-11-27): a dedicated session leads it in full autonomy, one draft PR
per lot coded by a background agent and reviewed adversarially. **The lead session (Master) merges
them.** A short report and, for the UI, an artifact follow each lot, and the next lot does not wait
for the owner's approval.

The whole is built behind a server switch, off by default. It ships with the desktop app
([entry](a-desktop-app-for-windows-macos-and-linux.md)).

**Lot 0 (the design) ships inside lot 1's pull request** (#4198, lead, 2026-11-28: no standalone docs
pull request). The production relay is on from this change (`compute_mail_relay_enabled` unconditional, 2026-12-08). The lead then switches `mail_mode` on for everyone by itself once the stable carries it, watches Partage refusals for 48 h and switches off if needed (owner, 2026-12-05).
The RENATER per-IP limits and the D2 re-measure were dropped (owner, 2026-12-05, [decisions](../decisions/owner-decisions-of-2026-12-05.md)). Owed after the stable that applies the claim: [the eligibility readings](the-mail-eligibility-readings-once-lot-1-ships.md).
