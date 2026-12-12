## P2 - governance follows reach: an association reaching two BDEs' spaces is governed by either (proposal written 2026-11-02)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The owner chose "the BDE of origin alone" for content crossing spaces, but `holdsBdeFlagOverSql`
(`apps/social-service/src/spaces/bde.ts`) grants validation and management to the BDE of ANY space
an association's audience reaches; on a campus split between two BDEs the default whole-campus
audience puts every new association under both, and the per-campus audience bound lets each BDE
rewrite the other's audiences. `MODERATE` is still global, the moderator tier may edit others'
posts, and a BDE manages the members of an institution reaching its space. The proposal - audience
and dependencies as two independent axes with two admin panels, an association or list under at
most one BDE (two levels, enforced by triggers) and one governor per space, set by hand by the
platform admin with a journal, institution-only item narrowing, events and partnerships validated
per governor slice, a comparison of associations, lists and institutions, three quick wins that
ship before the reform (WP-Q1 partner rights, WP-Q2 an acceptance re-opens a validated event, WP-L
a list collects through a delegation its receiver accepted, built in
`feat/lists-collect-through-delegation`), the reform's WP-R0, WP-R1, WP-D1, WP-D2, WP-R4, WP-I,
WP-E and WP-R5, and the owner's decisions (no question left open) - is
[spaces-and-audiences-reform](../spaces-and-audiences-reform.md). Once it merges every WP is built;
each migration waits for the owner's hand-merge.
