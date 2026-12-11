## Reading owed - the post search filters by person and by association (owner, 2026-11-19)

target: 1.10.1
reading-bucket: H
reading-when: now
reading-fixtures: PostgreSQL integration harness
reading-procedure: Every phone and web reading already passed and the EXPLAIN was taken 2026-12-02. What is left is a TEST to BUILD: apps/social-service/src/posts/post-search-filters.integration.spec.ts against PostgreSQL covering authorId alone, associationId alone, both, and that a person never lists an association's post (style of published-by.integration.spec.ts). PASS = the CI integration job is green; then delete the entry.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

Built 2026-11-26 (`feat/post-search-filters`): `GET /api/posts/search` takes `authorId` and `associationId`
beside the words, the page draws two filter buttons under the search field, each becoming a removable chip
([posts](../frontend/modules/posts.md#the-search-stops-where-the-feed-stops-2026-10-04)). The filter is one
more `AND` beside the feed's own audience clauses, so it narrows and never widens; a person is their personal,
non-anonymous posts. It serves the product principle of 2026-11-10
([engagement](../engagement.md#the-product-principle-owner-2026-11-10)).

**Still owed:** the query plan read on production (`EXPLAIN` without `ANALYZE`, read-only - dev holds a fictional seed since 2026-10-16; both columns are
indexed), and an integration run of `institution-reach.integration.spec.ts`-style cases with a filter against a
real PostgreSQL (the unit spec asserts the SQL text only).

**The reading, on a phone** on the first pre-release carrying it: search with a person alone, an association
alone, each with a word, and both together; remove each chip. **Passes when** every result is a post the
reader sees in the feed, a person never lists an association's post, and the chips clear the filter.

**Read on the Mi 9T, 1.8.2-alpha.7 (2026-11-26):** the association filter PASSES (chip, narrowing, clear). DEFECT (P3, cosmetic): in the search field the magnifier icon and the clear button sit at the wrong height, floating below the field over the picker list. The person filter is still unread.

**Read on the Mi 9T, `1.8.2-alpha.8` (2026-11-26, [sitting](../device-verification.md#the-readings-of-2026-11-26-182-alpha8-mi-9t-the-v22-store-upgraded-a-picked-file-sent-the-person-filter-tous-in-a-salon)): the phone reading PASSES whole.** A person alone lists only that person's personal posts (none of the posts they wrote as an association), a word narrows it, a person and an association together list nothing, and each chip removed widens the result back. **Still owed:** the dev measurement and the PostgreSQL run above, and the P3 icon defect, which on `alpha.8` also sets the association field's magnifier over the typed text.

**Icon defect, fixed for 1.8.3:** the magnifier and the clear cross are `absolute top-1/2` of the box they sit in, and that box was the whole search section, so a filter picker opened beneath the field made it taller and the icons slid down onto the list. The field and its two icons now share a `relative` box of their own (`routes/posts/+page.svelte`). Owed: one look on the Mi 9T and the iPhone with each picker open - the icons stay on the field's centre line.

**Read on the iPhone 12, `1.8.4-alpha.6` (2026-11-30): the iPhone look PASSES, and the filters behave.** With the person picker open (and with the association picker open) the magnifier and the clear cross of the main field stay on the field's centre line, the picker field is a separate box under the two buttons, nothing floats over the list. An association picked ("BDE Fictif") narrowed the list to that association's posts and its chip removed widened it back; a person picked ("Canari Test Delta") listed only that person's own posts, and its chip removed cleared the filter. **Still owed:** the Mi 9T look, the dev measurement and the PostgreSQL run above.

**Web look, dev `1.8.4-alpha.6` (2026-11-30, desktop browser, not a phone): the icon defect is not seen.** With the person picker open under the search field the magnifier and the clear cross of both fields sat on their field's centre line. The person filter's functional run (pick, word, chip removal) was not completed in the browser, so the phone readings stand as written. **Still owed:** one look on the Mi 9T and the iPhone with each picker open, the dev measurement and the PostgreSQL run.

**Second web sitting, dev `1.8.4-alpha.6` (2026-11-30, desktop browser): the filters PASS and the earlier "chip not registered" was the driver's.** The person picker selects on `mousedown` (`UserAutocomplete`, because the field's blur fires first on a click), so a scripted `click()` picked nothing; with real pointer events the pick made the chip. Person alone: only that person's own posts (none written as an association); person plus a word: only theirs, a post of another author containing the word is absent; person plus an association: "Aucun post ne correspond a ces filtres"; each chip removed widens the result back; with both removed the feed is whole. The icons of both fields stay on their centre line with a picker open. **Still owed:** the Mi 9T and iPhone look, the dev measurement and the PostgreSQL run.

**Read on the Mi 9T, `1.8.4-alpha.6` (2026-11-30, [sitting](../device-verification.md#the-readings-of-2026-11-30-184-alpha6-the-mi-9t-and-the-iphone-12-the-arrow-the-catch-up-writes-an-open-at-the-end)): the icon fix PASSES.** With the association picker open, the magnifier and the clear cross stay on the field's centre line, and typing in the association field draws no magnifier over the text. **Still owed:** the same look on the iPhone 12, the dev measurement and the PostgreSQL run.

**2026-12-02: the dev measurement is taken, on production's data (read-only).** Dev holds 155 posts and production 412, so the number is small either way. Production, `BEGIN READ ONLY ... ROLLBACK`, `EXPLAIN ANALYZE` of the filter's own clauses: the association filter uses `IDX_337be192...` (bitmap index scan, 53 rows, execution 1.0 ms) and the person filter uses `IDX_c5a322ad...` (39 rows, 6 ms, most of it the subquery picking the busiest author). **Still owed:** the PostgreSQL integration run of the filter cases.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Run `institution-reach.integration.spec.ts`-style filter cases against a real PostgreSQL 18 (the CI integration job or a local container): PASS authorId and associationId cases pass, a person never lists an association's post.
2. The dev measurement is taken (2026-12-02, indexes used); nothing more owed there.
3. Phones already read PASS (Mi 9T, iPhone 12, icons included). If nothing changed in the search code since, delete the entry once step 1 is green.
