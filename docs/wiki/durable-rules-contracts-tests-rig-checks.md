# The cross-client rig: checks that measure nothing

The cross-client rig drives real clients (browsers, phones) through numbered checks and records a verdict per check. A newcomer should know that a check can be green or red for reasons that have nothing to do with the product, so every rule here is about making a verdict mean what it says: the right subject, a proven precondition, an observation that could have failed.

## Where the code is

- `tools/cross-client-harness/` (`venue.mjs`, `cdp.mjs`, `chat.mjs`, `checks.mjs`, `results.mjs`; old runners under `archive/`), operated per its `README.md`.
- Self-tests: `tools/cross-client-harness/archive/gate-selftest.mjs`, `lucide-selftest.mjs`.
- Method pages: [testing-methodology](testing-methodology.md), [cross-client-testing](cross-client-testing.md), [cross-client-campaign](cross-client-campaign.md).

## Rules

### Fixtures and subjects

- **Assert in the preflight what the ladder stands on, and rebuild it through the product.** Because a shared fixture nothing asserts (the campaign venue, a community plus its `general` salon) is discovered one row at a time and every row blames the product ("the community was never listed"). The refusal names the rebuild command (`venue.mjs`); that command drives the product, never the database (rows inserted directly have no key-distribution group), re-reads after every gesture (creating a community already mints `general`) and takes its exit code from the table, not the click.
- **Identify a fixture by something the population cannot collide on.** Because a community slug derives from its name under an estate-wide UNIQUE index, so a name is an identity only where the population makes it one; on a prod-copy estate the venue name resolved to a real community the rig's accounts could neither join nor rebuild. A fixture guard asks whether the community by that name is one WE ARE IN (`workspaceIdOf(name, { memberUserId })`), and a name held by somebody else is a refusal naming the slug, never a build.
- **Address a row by its identity: match the title, click by the app's own id (`data-conversation-tile`), and REFUSE an ambiguous match.** Because a tile's preview text is somebody else's sentence and routinely contains the searched name, and "shortest text wins" says nothing about identity: the check opened the wrong conversation, sent into it and passed. An instrument that measures the wrong subject and says so nowhere is worse than one that breaks.
- **Name the subject from outside the gesture.** Because an assertion that compares a result with itself is true whatever happened: a mention check that compared the wire against the id of the chip it had just made held for whoever was mentioned. Take the expected id from the other party's own client and address the pick by it.
- **A gesture scoped to a subject refuses to run when nobody named one.** Because a click is not a selection: a click that did not take left every later write running on whatever was still selected. Wait on the selector the next gesture will use, take proof of selection from the app itself, gate the one choke point every scoped write passes through with a ledger of what was PROVEN open, and make the step that establishes the subject fatal.
- **A panel's lifetime belongs to whoever opened it.** Because fixing the one gesture that failed left the class standing (most call sites had dropped the close). Scope it (`inPanel`) so the close cannot be forgotten, and make a blocker name itself (the rig prints more than `DIV.fixed z-[280]`).
- **A search that walks outward finds a container: bound what the ancestor may hold.** Because the nearest ancestor carrying this run's name can be the box around six leftover cards, so a list gets counted as an item. Match a rendered message by its LITERAL parts, never by filling a placeholder with a harness name.

### Honest verdicts

- **Silence is evidence of nothing until you have proved you addressed the control you think you did.** Because zero requests and zero console lines came from a form that correctly refused itself (it had three required fields and only one was filled) and a `[role=dialog]` read that returned the gate behind the modal. Before believing a dead control: enumerate the form's fields, scope every read to the element you clicked, then let silence mean something.
- **An instrument that cannot see an event must not report it absent.** Because a transcript read the instant a selection landed is not yet decrypted, and a three-term precondition stored as one boolean prints `armed: false` beside no failures. Wait for what you look for, record each term separately, and keep "the salon is open" answerable apart from "the transcript shows it".
- **Carry the evidence that the window opened, and report `VACUOUS` rather than `PASS` when a precondition never armed.** Because a green result cannot otherwise be told from an unexercised one; a source-reading guard needs a vacuity assertion for the same reason.
- **A failing check is a claim to check, never a check to soften.** Relax an assertion only once the mechanism, not the verdict, has been read: the check that "expected the wrong thing" had caught a product bug.
- **A throw is not a verdict.** A check may raise only when its question is unaskable (a client will not attach, a control no longer exists); anything the product could plausibly have DONE is a `FAIL`, recorded through the call that drains the observers (`recordObserved`). Capture the discriminator where it is still readable, and make an early exit visible: a loop that `break`s satisfies `every()` vacuously.
- **A predicate stays a measurement only while both branches are reachable.** Because a field that asked whether one log line appeared became a constant when a second trigger started producing that same line. Ask what would have to be true for the OTHER branch, check it still can be, and discriminate on what actually differs. See [testing-methodology](testing-methodology-instrument-faults.md#the-field-that-named-the-builder-could-only-ever-name-one).
- **Take timing marks as edges armed BEFORE the tap, and refuse a mark that precedes its tap.** Because arming a mark after polling the previous one carries that poll as a floor, and a level armed early is already true for what the previous screen still shows. See [community-open-budget](frontend/community-open-budget.md#the-first-mount-profiled-and-cut-2026-10-15).
- **A predicate that samples a moving value reports a frame, not a state: ask whether the value has SETTLED.** Because reading a dialog's `opacity` during its fade-in said "clean" under a full-size modal (`clearOverlays`); a wait is the same race with better odds.
- **An `ERROR` verdict owes the stack.** Because `{ error: e.message }` says a check died and not what it was doing: record the first frames INSIDE the rig, repository-relative, never the top of the stack (the transport). An error built in an async message handler must be given the caller and method captured at send time.

## See also

- [testing-methodology](testing-methodology.md), [cross-client-testing](cross-client-testing.md), [cross-client-campaign](cross-client-campaign.md)
