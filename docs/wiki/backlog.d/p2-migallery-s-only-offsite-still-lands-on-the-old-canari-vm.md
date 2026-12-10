## P2 - MIGALLERY'S ONLY OFFSITE STILL LANDS ON THE OLD CANARI VM

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

MiGallery's offsite backup copy still lands on the old VM. **DECIDED 2026-10-18: it goes to Canari's own offsite server** ([WP-MIGALLERY-OFFSITE](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md)). **Owed:** a MiGallery PR (the old VM itself is ignored on purpose, owner 2026-10-24, [host-updates](../infrastructure/host-updates.md#the-owners-three-old-vms-are-ignored-on-purpose-2026-10-24)). User gestures: a real Sky sign-in with `/admin/legacy` showing the June data, and deleting the stopped Sky container and its old database directory ([estate-migration](../infrastructure/estate-migration.md)).
