## Reading owed - the Publications section of a profile (association, institution, person)

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: 2 accounts of different rights, one blocked pair, an association with posts
reading-procedure: Open an association's Publications, an institution's and a person's profile; PASS = each account lists exactly what its feeds show of that publisher, newest first, a republication shows "Republie par", a person's list has no association-written or anonymous post, the blocked pair lists nothing of each other, "Voir plus" pages without repeat, offline it says it needs a connection.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Asked by the owner on 2026-12-05 (*"sur le profil d'une asso / de quelqu'un : voir tous les posts de
cette entite qu'on peut voir"*). **Built 2026-12-05** (`feat/profile-posts`): `GET /api/posts/published-by`
lists one publisher's posts the reader may see, through the feed's own filters (`readableByReaderSql`),
newest first, a keyset page; an association's page (institutions and lists share it) gains a
"Publications" section first in its hub, a person's profile ends with the same list
([posts](../frontend/modules/posts.md#a-profile-lists-its-publishers-posts-through-the-feeds-own-filters-owner-2026-12-05)).
Each visibility rule is proven against PostgreSQL (`published-by.integration.spec.ts`).

**The reading, on dev** on the first pre-release carrying it, with two test accounts of different
rights (one in the association's spaces or a member of it, one on another campus or formation, and
one of them blocking a person): open an association's Publications, an institution's, and a person's
profile with each account. **Passes when** each account lists exactly the posts it sees of that
publisher in its feeds, newest first; an association's republication shows "Republie par"; a person
never lists a post written as an association nor an anonymous one; the blocked pair lists nothing of
each other; "Voir plus" pages without a repeat; and the section says it needs a connection when the
device is offline.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev, on the first alpha carrying `feat/profile-posts`, sign in with two test accounts of different rights (A in the association's spaces or a member, B on another campus or formation); have A block a third person or use a blocked pair.
2. For each account open an association's page (Publications first in its hub), an institution's, and a person's profile. PASS: each lists exactly the posts that account sees of that publisher in its feeds, newest first.
3. PASS also: an association's republication shows "Republie par"; a person's list holds no post written as an association nor an anonymous one; the blocked pair lists nothing of each other.
4. "Voir plus" pages without a repeat; with the device offline the section says it needs a connection.
