# decisions - the records of what the owner decided

These files are RECORDS, not work: each says what was decided, on which day, and where the detail
lives. They carry no `target:` line and do not appear in [plan](../plan.md); an open work item
found in one of them is its own entry in [backlog.d](../backlog.d/README.md) (moved there on
2026-11-23, when the records left the backlog).

- **`<YYYY-MM-DD>/<what-was-decided>.md` - ONE FILE PER DECISION, FROM 2026-12-10 ON (and from the twelfth
  decision of 2026-12-09, in `2026-12-09/`).** The first line is a `# ` heading saying what was decided; the
  body quotes the owner, names the charter principle it touches and links the page that applies it. A
  decision is cited by its FILE LINK, never by a number. Why (owner, 2026-12-09, *"Numerote les
  decisions autrement pour eviter les conflits"*): every pull request appended item N+1 to the same day
  file, two open at once wrote the same number, and each merge sent the others back to renumber; a file
  per decision leaves nothing shared, as `changelog.d/` does. `decisions-one-file-each.test.mjs` fails a
  day file dated after 2026-12-09, an item past 11 in the 2026-12-09 file, and a
  decision file without a `# ` first line or a kebab-case name.
- `owner-decisions-of-<date>.md` - UNTIL 2026-12-09: the owner's answers of one day, numbered, each line naming its
  detail. The latest are [2026-11-26, the Alumni merge](owner-decisions-of-2026-11-26-alumni.md) and, the lead's under the absence rule, [2026-11-27, what an Alumni duplicate is for the queue](owner-decisions-of-2026-11-27.md), then [2026-11-30, full autonomy, the release-carried MiConnect settings and Apple's filtering entitlement](owner-decisions-of-2026-11-30.md), then [2026-12-01, who is told about a payment queue, and who a report is told to](owner-decisions-of-2026-12-01.md), then [2026-12-03, the minimum version after 1.8.6 and where backups live](owner-decisions-of-2026-12-03.md), then [2026-12-07, three readings closed and the Cloudflare gestures dropped](owner-decisions-of-2026-12-07.md). A decision already asked is
  never asked again.
- `decided-by-the-user-on-<date>-*.md` - the earlier records of 2026-10-18 and 2026-10-23, trimmed to
  what was not written elsewhere.
- [group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md](group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)
  - the design and decisions of the group calls chantier.
- [audience-audit-2026-11-14.md](audience-audit-2026-11-14.md) - the audit of the audience model and
  the owner's answers; its one finding was the campus and formation admin (abandoned 2026-12-13, [closures](2026-12-13/backlog-closures-of-2026-12-13.md); REVERSED and built 2026-12-24: [campuses and formations are data](2026-12-24/campuses-and-formations-are-data.md)).

- [2026-12-12, the refund notice on, the Lydia payer page in the app, the reaction banner rule](2026-12-12/the-owner-answers-of-2026-12-12.md).
- [2026-12-14, the upload ceiling is a platform setting, 200 MB by default](2026-12-14/the-upload-ceiling-is-a-platform-setting.md).
- 2026-12-16, six records: [the mail composer follow-up](2026-12-16/mail-composer-follow-up.md), [media cleanup in production](2026-12-16/media-cleanup-in-production-after-the-dev-rehearsal.md), [the video pinch counts for Android](2026-12-16/canareels-video-pinch-iphone-pass-counts-for-android.md), [a CanaQuiz reading defect moves to 1.11.1](2026-12-16/a-canaquiz-reading-defect-moves-to-1-11-1.md), [minesweeper achievement names kept](2026-12-16/minesweeper-achievement-names-are-kept.md), [minesweeper achievements in 1.11.1](2026-12-16/minesweeper-achievements-ship-in-1-11-1.md).
- [2026-12-15, the VSS reporting scheme hosted in Canari](2026-12-15/the-vss-reporting-scheme-framing.md).

A new record is a file here, linked from the page that applies it, with no `target:` line.
- 2027-01-02, two records: [the owner's answers](2027-01-02/the-owner-answers-of-2027-01-02.md), [the lead's decisions](2027-01-02/the-leads-decisions-of-2027-01-02.md).
- [2026-12-25, a community's moderation journal: current moderators read it, 90 days](2026-12-25/community-moderation-journal-readers-and-retention.md).
- [2026-12-24, an association can file a recurring event](2026-12-24/recurring-calendar-events.md).
- [2026-12-24, a platform admin acts inside an association only once seated](2026-12-24/a-platform-admin-acts-in-an-association-only-once-seated.md).
- 2026-12-29, three records (lead, reversible): [the bulk key-group read](2026-12-29/slow-links-c5-bulk-key-group-read.md), [photo size kept, C4 closed, the video rendition waits](2026-12-29/slow-links-closures-photo-size-c4-video-rendition.md), [native send while away](2026-12-29/slow-links-native-send-while-away-android-first.md).
- 2026-12-29, five records: [the floor is raised to 1.12.4](2026-12-29/the-floor-is-raised-to-1-12-4.md), [the association push-mute erasure window](2026-12-29/association-push-mutes-erasure-window-is-accepted.md), [CanaQuiz question images](2026-12-29/canaquiz-question-images-are-a-public-media-of-the-author.md), [VSS cut-off history detection](2026-12-29/vss-the-depositor-detects-a-cut-off-dossier-history.md), [unsupported app paths are removed](2026-12-29/owner-drops-unsupported-app-paths.md).
- [2026-12-31, Apple refused the notification-filtering entitlement, iOS keeps its behaviour](2026-12-31/apple-refused-the-notification-filtering-entitlement.md).
- [2026-12-31 (evening), TinyASR in 1.12.6, a Mac runner does not hold a stable, an off-calendar fix for a blocking bug](2026-12-31/the-owner-answers-of-2026-12-31-evening.md).
- [2026-12-30, the server must see as little as possible, without overkill (seven decisions)](2026-12-30/owner-server-sees-less.md).
