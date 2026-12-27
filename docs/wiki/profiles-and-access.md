# MiConnect profiles and access: index

**Purpose.** Who a person is (a MiConnect profile: campus, cursus, posts), what that opens in Canari (spaces,
audiences, grants), and how it is corrected. This was the reform of 2026-09-29; this page is its index. Without
an account, see [What Canari serves without an account](anonymous-surface.md): nothing a signed-out visitor
reads goes further than the student portal shows. The two-axis governance reform that amends D20, D22, D23, D33
and D39 is [spaces-and-audiences-reform](spaces-and-audiences-reform.md).

## The pages

| Page | What it holds |
| --- | --- |
| [Model](profiles-and-access-model.md) | Affiliations, spaces, the decisions D1-D33, the user-id grammar |
| [Profile pipeline](miconnect-profile-pipeline.md) | Enrolment, claims, Canari's columns, the editor account, corrections, the 24 h sync, the directory, the own profile |
| [Alumni link](miconnect-alumni-link.md) | The colle, the free window, the cotisant gate (D28, D42-D51) |
| [Alumni merge](alumni-merge.md) | The duplicate merge, site transfers, push, pickers (D48, D51-D59) |
| [Spaces and readers](spaces-and-readers.md) | Spaces, the reader predicate, the gate, directory scope, shop/partnerships/bookings, who sells, institutions |
| [Post access rules](post-access-rules.md) | By id, by link, the author's door, scoped moderation, who edits |
| [Audiences and read grants](audiences-and-read-grants.md) | The audience policy, presets, the BDE star, nominative grants |
| [Republication and proposals](republication-and-proposals.md) | D38, D38b, the generic proposals, the repost audience, lock order |
| [Follows and member reposts](follows-and-member-reposts.md) | Follow requests, accepted followers across spaces, member reposts |
| [Co-organisation](co-organisation.md) | D39, partner rights (E2), reopening on acceptance (Q2) |
| [Agenda access](agenda-access.md) | Subscription links, the space filter, the anonymous agenda (D30, D40) |
| [Per-item audience](institution-reach.md) | "Entre etudiants", an institution's reach per post and event, who is staff |
| [Review cohort](review-cohort.md) | Store reviewers in a world of their own |

## Where a decision id went

Source comments and other pages cite the ids below.

| Id | Page |
| --- | --- |
| D1-D14, D16-D22, D24-D25, D31-D33 | [model](profiles-and-access-model.md) |
| D15 (access per application) | [model](profiles-and-access-model.md), [authentik](infrastructure/authentik-alumni-and-gates.md) |
| D23 | [post access rules](post-access-rules.md#moderate-is-scoped-and-only-the-author-edits) |
| D26-D27 (migration of accounts) | [model](profiles-and-access-model.md) |
| D28, D42-D47, D49-D50 | [alumni link](miconnect-alumni-link.md) |
| D48, D51-D59 | [alumni merge](alumni-merge.md) |
| D29 (keyless avatar) | [profile pipeline](miconnect-profile-pipeline.md#rules-in-force) |
| D30, D40 | [agenda access](agenda-access.md) |
| D34-D37, D41 | [spaces and readers](spaces-and-readers.md) |
| D36 default audience | [audiences](audiences-and-read-grants.md) |
| D38, D38b | [republication](republication-and-proposals.md) |
| D39 | [co-organisation](co-organisation.md) |
| WP-A, WP-B, WP-C (WP7) | [audiences](audiences-and-read-grants.md) |
| WP-F1 to WP-F7 | [follows](follows-and-member-reposts.md) |
| WP0-WP4 | [profile pipeline](miconnect-profile-pipeline.md) |
| WP6 (spaces) | [spaces and readers](spaces-and-readers.md) |
| WP8 (the colle) | [alumni link](miconnect-alumni-link.md) |

## Open

The work not done lives in [the reform entry](backlog.d/miconnect-reform-sync-and-console.md): WP5 (the
per-application gates are written DISABLED; filling `acces-sky`, enabling Sky's bindings, then Sky and Le Cercle
dropping their own gates), WP9 (the legacy `promo`/`formation`/`school_status` claims and columns, each removal
measured per [legacy-compatibility](legacy-compatibility.md)), and the MiConnect sync in every service.

Also not built (decided, no code yet): the promo and contributor FILTERS of a republication (nothing narrows a
republication branch), the association MAP client (the server filter `?campus=`/`?formation=` exists), and the
staff-by-campus door on the association-level readers of an institution (shop, partnerships, directory, live, a
post with no reach), parked in
[open-questions](open-questions.md#decided-2026-11-14-by-the-owner-oui-par-campus---an-institutions-personnel-public-reaches-every-staff-account-of-its-campuses).

## See also

[principes](../principes.md) (the charter, cited by the decisions), [association-permissions](association-permissions.md),
[moderation-authority](moderation-authority.md), [account-erasure](account-erasure.md).
