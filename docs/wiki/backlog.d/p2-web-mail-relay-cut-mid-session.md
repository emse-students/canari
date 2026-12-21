## P2 - Web mail: the relay socket is cut mid-session (`HTTP ended: inside a line`), cause not named

target: 1.12.2

Production web logs (1.11.1, and the owner's 1.12.0 over 2 days): `[MAIL-RELAY] ended {"kind":"failed"}` 48 times with a 34-character detail (`relay socket closed with code N`, a 1006 with no close frame) and 7 times with a 27-character one (`the relay lost the upstream`, close 4002), EACH paired in the same millisecond with `HTTP ended: inside a line` on `POST /service/soap` and a `[MAIL-WATCH]` retry; the gap from the previous logged line is mostly 0-1 s, so no idle pattern. Also 158 `could not open ... (close code 1006)`. **The refused opens are explained and fixed** (a lapsed `canari_ws_token` cookie, [mail](../mail-client-transport.md#the-relay-token-is-asked-at-every-open-2026-12-19)). **The mid-session cut is not.** The 1.12.0 build carries no `aliveMs`.

What the two detail lengths say: 27 characters is `the relay lost the upstream` (close 4002, `RelayEnd::UpstreamFault`: a read or write error on the TCP leg to the school server, a reset); 34 is `relay socket closed with code NNNN` (the default arm of `relayEnd`: a 1006 with no close frame, so a hop between the browser and the relay, or the relay process, ended it). Since this PR every `ended` line carries `aliveMs`, and the server logs an upstream fault at debug only (`[mail-relay] ... upstream read failed`). The several tabs are by design: the live list (`mode === 'live'`) takes no Web Lock, so each tab with the Mail list open runs its own wait.

**What the server now says (this PR):** every relay socket end is one line carrying the variant, the CAUSE (`client close frame`, `client leg ended with no close frame`, `client leg: a send failed`, `upstream FIN`, `upstream read: <io kind>`, `upstream write: <io kind>`, `idle deadline`) and the lifetime in ms; a client leg that ended with no close frame (`ClientVanished`: the 34-character case seen from the relay) is a WARN. **Build:** put the relay's lines of the same minutes beside the web log (the account's 8-character prefix is on both): a `ClientVanished` after N ms on the relay confirms the cut is between the browser and the relay (nginx, the edge, the network) and its lifetimes name the hop's bound; an `upstream read` with a kind (`ConnectionReset`, `TimedOut`) is the school server. Gaps of 0-1 s with no idle pattern also point at a flapping path rather than a bound: compare with the tab's `online`/`offline` lines before moving the bound chain.

**The page's half of the evidence (this PR).** A failed `ended` line also carries `quietMs`, `edgeKind`, `edgeAgoMs` and `visible`.

- `quietMs`: time since the last DATA frame (or the open). The relay's 20 s keep-alive pings are control frames the page never sees, so on a healthy quiet watch `quietMs` grows toward `aliveMs`: it is NOT a liveness clock, only "no mail bytes for this long".
- `edgeKind` / `edgeAgoMs`: the last page edge this socket saw (`visible`, `hidden`, `freeze`, `resume`, `online`; `visibilitychange` is read for its state, `freeze`/`resume` are Page Lifecycle events on `document`, `online` is on `window`) and its age; null when none. A lid-close sleep with the tab visible often fires no visibility edge, hence `freeze`/`resume`/`online`.
- `visible`: the tab's state at the close.
- The close can fire BEFORE the thaw edge: then `edgeKind` is the EARLIER hide/freeze edge and `edgeAgoMs` its age, and `visible` may still be false. That reads as a wake discovery too.

| `quietMs` | `edgeKind` | `edgeAgoMs` | `visible` | Names |
| --- | --- | --- | --- | --- |
| any | `resume` / `online` / `visible` | under about 2 s | true | wake discovery: the socket died while the page slept, found at the thaw |
| any | `hidden` / `freeze` | any | false | wake discovery, the close fired before the thaw edge (or a hidden tab's socket died) |
| any | `hidden` / `freeze` | any | true | wake discovery, the close fired before the visible edge was seen |
| large | null or old | null or over 10 s | true | live cut on a quiet socket (a hop or the school server, no page event near it): read the relay's line of the same minute |
| small (under 5 s) | null or old | null or over 10 s | true | live cut during traffic: same, read the relay's `ClientVanished` / `upstream read` line |
| any | null | null | false | a hidden tab with no edge seen (listeners attached after the hide): treat as wake discovery |

**The join is now deterministic (2026-12-21).** Each relay socket carries a client-made tag (`cid`, 6 hex characters, `newSocketTag` in `relayTransport.ts`, sent on the upgrade): the web `ended` line holds `cid`, and the relay names the socket `<account prefix>/<cid>` in every line of it (`log_name` in `mail_relay.rs`; a malformed tag is dropped, never refused). So a failed web `ended` is matched to the relay's own end line of the SAME socket (`ClientVanished` or `upstream read`) instead of by minute. Nothing else is guessed: the cause stays unnamed until a build carrying the tag is read in production; bucket with the table above, then delete this entry.

**The cause is still not named**: no mailbox may be used to reproduce, and the production relay lines are not readable from here. **Next:** on the first production web logs of a build carrying these fields, bucket the 1006 and 4002 `ended` lines with this table; delete this entry when the cut is named (or proven the wake discovery, in which case nothing is left to fix).
