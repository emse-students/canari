## P3 - authentik's admin says that a hand edit is overwritten at the next stable

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-26: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

The owner asked on 2026-11-23 for something visible INSIDE authentik's admin saying that any hand
edit to MiConnect's configuration is overwritten at the next stable: the stable re-applies the
blueprints, and the daily drift job reports the differences
([authentik](../infrastructure/authentik.md#the-configuration-is-code-infrastructureauthentikblueprints-2026-09-30)).

Candidate mechanisms, each to be MEASURED on authentik 2026.8 before one is chosen:

- the brand's custom CSS or a banner text shown in the admin interface;
- the blueprint's own description or managed metadata, as the admin displays it;
- a notice in the name or description of each managed object.

If one is cheap and clearly correct it is built directly, and this entry is deleted the day it ships.
