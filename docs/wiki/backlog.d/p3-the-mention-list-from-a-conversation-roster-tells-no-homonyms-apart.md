## P3 - the mention list fed from a conversation's roster tells no homonyms apart and shows a merging duplicate

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found after #4170 (2026-11-26). The pickers that search (`UserAutocomplete`, `MultiUserSelector`, the
directory) carry each row's earliest promo and formation, and `distinguishHomonyms` adds them where two
shown rows share a name ([profiles-and-access](../profiles-and-access.md)). The MENTION list, when it is
fed from the conversation's roster instead of the search, has neither: two members of the same name
read identical, the `[PICKER] homonyms with nothing to tell apart` warning repeats at every keystroke
(noise), and an account in the middle of an Alumni merge that is already a member is offered, where
every searched picker hides it.

**What closes it:** the roster rows reach `MentionDropdown` with the same `UserSearchRow` fields (promo,
formation, the merging flag) the search gives - one shape for every picker (owner, 2026-11-26: one
homogeneous app) - and the warning is computed once per list, not per keystroke. **Tests:** a component
test where two roster members share a name and show their promos, and the merging duplicate is absent.
