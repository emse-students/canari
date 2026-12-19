## P2 - Reading owed - "Voir en tant que" read on the web by an admin against two test accounts

target: 1.12.1
reading-bucket: C
reading-when: next-alpha
reading-procedure: On dev, as a platform admin, open the person page of two test accounts on different campuses and formations and press "Voir en tant que"; for each, open Tout, Suivis, Associations and CanaReels. PASS: the feeds differ as the audience rules say, each row names the door that opens it, an anonymous post shows only the neutral "anonymous post" door and no writer, no message or action control appears, and a non-admin account gets nothing at `/admin/people/<id>/view-as`.

"Voir en tant que" is built ([decision](../decisions/2026-12-19/admin-view-as-no-trace.md)) and its
tests are green; what only the web can show is the tool on real audiences. The lead takes it the day
the pre-release serves dev.
