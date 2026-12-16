# The owner's decisions of 2026-12-07: readings closed, the Cloudflare gestures dropped, 1.9.0 split, the Alumni hop tracked

Recorded so no question answered here is asked again. Owner, 2026-12-07 (French): *"pour les points 1
et 2 je t'ai deja dit de considerer que c'etait okay et a supprimer, plusieurs fois. Pour Cloudflare
oublie on s'en fiche."* Charter principle 7, simplicity ([principes](../../principes.md)): a reading
the owner declares done is not kept open.

1. **The passing-computer leave's CAS-ticket and Alumni readings are CLOSED, taken as OK.** The two
   entries that carried them (the MiConnect and CAS sign-out reading, and the Alumni SAML session
   entry) are deleted. What stays true is written in
   [visitor-sign-in](../visitor-sign-in.md#the-identity-providers-are-signed-out-with-every-passing-ending-p1-2026-12-04):
   the CAS ticket and the Alumnforce session were never read as gone. (The Alumni half is superseded by item 5: its premise is counted passed and the hop is wanted.)
2. **The Meta in-app browser phone readings are CLOSED, taken as OK** (the owner's readings on the
   pre-release and on the four siblings). The entry shrinks to the lead's own production step.
   Mechanism: [leaving-in-app-browsers](../frontend/leaving-in-app-browsers.md).
3. **Every Cloudflare dashboard gesture owed to the owner is DROPPED**: the Cache Rule that bypasses
   dev's cache for Meta in-app browsers, and "turn off JavaScript detections" on the dev zone. Both
   stay un-done on purpose. On dev, a page cached for a real browser can still reach an in-app browser
   for up to 60 s (the client guard catches it, at warn), and the one inline-script CSP refusal per
   document stays, forgiven by the rig's `DEV_EDGE_CSP_EXCEPTION` (code unchanged). Production is not
   behind Cloudflare, so neither affects it ([cloudflare-edge](../infrastructure/cloudflare-edge.md)).
4. **STANDING RULE: a reading that needs the owner's own hand is considered passed and deleted, never
   asked again.** His account, his phone, a console or dashboard click: all of it, EXCEPT readings of
   the school mail, which stay owed. Such an entry is deleted (or cut to what the lead can still do),
   not parked. P3 entries are kept; only stale ones are pruned. Indexed in `CLAUDE.md`'s agent
   directives.
5. **The Alumni single-logout reading is counted PASSED** ("a bare GET of Alumnforce's SLO endpoint ends
   the session"), under the rule of item 4. It is the premise of the Alumni hop, which is NOT built
   yet: the leave does not know which source a passing sign-in came through, and a hop that never
   returns can only be the last one ([visitor-sign-in](../visitor-sign-in.md), "Not covered"). Tracked
   by an entry deleted on 2026-12-12 (its two CAS steps counted passed under item 4).
6. **1.9.0 ships on Wednesday 2026-12-09 with every P1 done, and the three parts that cannot finish by
   then are SPLIT into their own entries** (owner: "Les separer"): the sealed community state, slice E
   of the sealed names, `1.10.0` ([entry](../backlog.d/p1-sealed-community-state-slice-e.md)); the
   content-free push's G6 and step 2, `1.9.1`
   ([entry](../backlog.d/push-payloads-content-free-push.md#p1---content-free-push-the-7-day-production-measure-of-wake-g6)); the
   admission fix-forward's production readings behind their two-week waits, `1.9.1`
   ([entry](../backlog.d/admission-fix-forward.md#p1---the-admission-fix-forward-the-production-readings-behind-their-waits)). Each keeps P1 and links
   back; each parent says what it hands over. Also split: slice 4's DEV reading of the admission gate stays at `1.9.0` as its own reading entry (read PASS 2026-12-12, [verdicts](../device-readings-1-10-1-web-fixtures.md)), and slice 5 (the re-arm, about a week of build) moves to `1.9.1` with the readings it waits on. The Meta in-app browser entry shrinks to the lead's
   host step, which is not a repository change (the generated `nginx.conf` already carries the route).
7. **A PHOTO downloaded from Canari leaves as a widely compatible file, not `.webp`** (target: stable
   1.9.0). Storage stays WebP and upload is unchanged; the conversion happens CLIENT-SIDE AT DOWNLOAD
   TIME: a still WebP becomes a JPEG (0.92), or a PNG when it declares transparency; an animated
   WebP, and every other format, stays byte-identical; a file sent as a file is never transcoded; a
   failed conversion saves nothing rather than falling back to the WebP. Charter
   ([principes](../../principes.md)): simplicity and durability - a photo the member takes out of
   Canari must open anywhere, today and in ten years. Mechanism:
   [posts](../frontend/modules/posts.md#several-media-square-cells-and-a-n-past-four-2026-10-05) (the saved-photo bullet of the viewer).

8. **The dev database is reset to the seed after the 1.9.0 stable** ("Remise à zéro après la 1.9.0"):
   dev's accumulated test state is dropped once 1.9.0 ships, so the readings of 1.9.1 start from a
   known population. Reversible on dev only; production is untouched. Tracked in
   [the entry](../backlog.d/dated-shims-and-one-off-lead-actions.md#p3---reset-dev-to-the-seed-after-the-190-stable-then-re-enrol-the-bench-devices) (target: 1.9.1).

9. **The dev app entry is deleted** ("not useful"): the second package id entry and the
   one that only pointed at it (`dev.canari-emse.fr - the two things that outlived the chantier`, whose
   last item was a dev keystore, a console gesture of the owner's own) are removed from the backlog.
   Considered passed under the 2026-12-07 rule: nothing in it needed anything but the owner's hand. The
   backlog sweep that day walked every reading entry and found no other reading needing only the owner's
   own account, phone or console; the bench phones, the test accounts, dev and the web stay the lead's.

10. **The 1.9.0 stable is cut on Tuesday 2026-12-08**, once the latest alpha is read on both phones
    (done: `1.9.0-alpha.11`, shipped the same day; production serves 1.9.0).

11. **The mail relay and `mail_mode` go on in production without the browser Mail-tab relay reading**
    (that reading entry is lifted, under the standing rule of item 4). The lead switches them on,
    watches the Partage refusals and the relay episode lines for 48 hours, and switches off if
    needed. Measured: `mail_mode` must wait for the relay to be live (the web Mail tab would 404
    otherwise), so the relay ships in `1.9.1` ([#4596](https://github.com/emse-students/canari/pull/4596))
    and `mail_mode` flips after it.

12. **MiGallery: MiTV members do not get `can_manage_members`.** Only the platform admin adds and
    removes MiTV members for now; every existing album is owned by MiTV.

13. **Shotgun forms: the "Réserver ma place" button is removed.** The seat hold is taken
    automatically at the first answer input (#4593).

14. **Login page:** the passing-computer text is at most two lines, and on a phone web visit the
    store badges come first (#4590).

15. **Full autonomy to the lead (2026-12-07): no more questions.** A choice is taken on the
    recommended option and written to the wiki.

## Decisions of 2026-12-08 (from phone screenshots of production 1.9.1): the search rows

16. **Discussions tab on a phone: ONE row under the Canari header.** The rounded grey "Rechercher..."
    field (the conversation filter) with the "+" (new conversation) beside it. No "Discussions" title
    row, no separate magnifier icon.
17. **Homogeneity: the same top row, only where useful** - Fil (global search), Discussions (filter),
    Mail (search mail); Communautes keeps no row. ONE component for the three
    (`components/search/SearchRow.svelte`), same field style, same height, same spacing, no per-tab copy.
18. **The global search is a DEDICATED PAGE (`/search`).** The Fil row and the header's magnifier (on
    `/posts`) open a full-screen page with a back button (Instagram-like) and a clean transition; the
    inline expansion (yellow-bordered field, header gone, layout jump when the keyboard opens) is
    removed. The field is focused on open without layout jumps, the existing results and the "Chercher
    partout" entry points work, `/posts?q=` deep links land on the page, and Back returns to the feed at
    its scroll position. Charter principle 7, simplicity; see
    [universal-search](../frontend/universal-search.md#where-it-sits).
19. **Tab badge: "seen" yellow dot (owner, 2026-12-08).** Users leave items unread on purpose. On
    Messagerie, Communautes and Mail, once the tab has been visited and nothing new arrived since,
    the red badge becomes a small yellow dot ("non lus deja vus"); a new item brings the red badge
    back with the count NEW since the visit; the lists keep their bold and per-conversation counts.
    Per device, no server state ([the seen dot](../frontend/section-navigation.md#the-seen-dot-2026-12-08)).
