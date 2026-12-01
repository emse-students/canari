## P1 - the admission fix-forward, slices 4 and 5: an unfreeze path, no frame ever dropped, then the refusal re-armed behind its gate

target: 1.9.2

_2026-12-01: **slice 4 DESIGNED and its server reading BUILT, disarmed**
([slice 4](../protocols/admission-fix-forward.md#slice-4---the-refusal-belongs-to-the-ordering-point-designed-2026-12-01)).
A refusal made by a member cannot be lifted: the server has already moved the epoch, so the member
that does not merge is frozen by construction. The refusal belongs to the commit gate, before the
advance, where it leaves nothing - no freeze, no dropped frame, no split - so item 4 below has no
unfreeze path to build and item 5 shrinks to the re-arm. Built: the gate reads, on the base it stores
at the commit's base epoch, whether an external committer's user holds a leaf (`groupInfoHoldsUser`),
refuses nothing, and counts `gate-no-leaf` / `gate-unread` in `uninvited_entries` - the gate's
statement (c). **Owed:** on dev once a pre-release carries it, ADM-11/12 run again and
`SELECT kind, count(*) FROM uninvited_entries WHERE kind LIKE 'gate-%' GROUP BY kind;` read (zero
expected: clients at slice 3's build send no such commit); on production, (c) with (a) and (b) for
the gate. The target stays `1.9.2` for slice 5, the re-arm._

Slices 4 and 5 of [the admission fix-forward](../protocols/admission-fix-forward.md#the-slices-in-order),
planned 2026-11-25. They come after slice 3 ([the emission side](p1-admission-fix-forward-the-emission-side.md),
`1.9.0`) because the re-arm needs that slice's measurement at zero, and `1.10.0` is the version after
it.

4. **An unfreeze path.** Whatever a refusal leaves is lifted by a person (a member's Add) or by a fact,
   per account, never stored device-wide and never permanent. Designed on the
   [design page](../protocols/admission-fix-forward.md) first. *Size: three to five days.*
5. **Never drop frames, then the re-arm.** A refusal may stop a recovery; it may not ACK a
   conversation's messages away. It must hold against a member who enrols a second account to freeze
   a conversation on purpose, and against an older client that merges the commit while its peers
   refuse it (the split): both need `minClientVersion` raised to the build that refuses. The
   refusal is re-armed only once [the gate](../protocols/admission-fix-forward.md#the-gate-that-lifts-the-refusal)
   reads zero. *Size: about one week, then a store cycle for the floor, then the re-arm behind its
   own reading.*
