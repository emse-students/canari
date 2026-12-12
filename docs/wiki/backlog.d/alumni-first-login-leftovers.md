## P3 - the first connection of an alumnus: what the 2026-12-11 pass left

target: 1.10.2

What the first-connection pass ([texts](../infrastructure/miconnect-sign-in-paths.md#the-texts-of-the-first-connection-2026-12-11)) did not do:

- Pre-tick "Je suis ou j'ai été élève" on the enrolment page for an Alumni arrival (needs the enrolment
  test to drive it; today the person ticks it).
- Hide Canari's profile-photo invite when MiGallery refuses the person (to verify first).
- The "vous" register of the rest of Canari's error and guide catalogue (`auth_*` errors, `guide_*`
  bodies): only the entry path was converted to "tu".
- The same texts in MiGallery, Sky and Le Cercle (their own repositories), and Alumnforce's SAML
  promo attribute.
- A push (not only the bell row) for `alumni_merge_done`: needs its native content key.
