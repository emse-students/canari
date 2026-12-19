# A guest's file on a public form: the abuse design (2026-12-17) - ACCEPTED AND BUILT

**Status: accepted by the owner on 2026-12-17 (the three numbers of rule 3 included, and the 5 MB, 200 files
and 400 MB per form, 2 GB overall, 24 h purge), built the next day** - how it works is in
[forms](../../frontend/modules/forms.md#a-guests-file-on-a-public-form-2026-12-17). `FORM_PUBLIC_FILE` is
dropped from the shared option table; migration 223 is the one additive migration below. What follows is the
design as it was accepted.

**Charter.** Principle 2 (the essential is never lost: an organiser who asks for a CV must be able to receive it),
principle 3 and 6 (a guest is not interrogated, nobody is profiled for a form), principle 7 (simple, light: no
scanner, no new service, no account for the guest), principle 8 (durable: every limit is read from rows, never from
a clock or a counter in memory).

## What the owner already decided (2026-11-19, [decisions](../owner-decisions-of-2026-11-19.md))

One file of at most **5 MB** per answer; a limit per address; a global quota; a purge **within 24 h** of any file
never linked to a submitted answer. **No scan**: images and PDF only, and the server never opens or parses a
guest's file. This page designs the mechanism around those five lines and adds nothing to them but the means.

## Tone: "vous" (owner, 2026-12-18)

**A public form filled by outside guests addresses them as "vous"**, in every string the guest reads (the file hint,
the refusal sentences, the page). The owner's choice of 2026-12-18; it applies as well to the VSS reporting pages, which
are another session's work. (Members' own pages keep "tu".)

## Why a guest is not a member (the facts this design stands on)

| Fact | Where | Consequence |
|---|---|---|
| A member's upload is bounded by WHO they are: eligible to answer, 10 unsent files, an uploader id on every row | `FormFilesService.upload`, `form_files` | A guest has no id: the bound has to come from the address and from totals |
| An address is already a pseudonymous, keyed, per-form key: `guestVisitorKey(formId, address)` (HMAC, HKDF-derived key), cleared when the purge takes the file's blob (while a file is stored it counts, sent or not) | `guest-visitor.ts` | The per-address limit reuses it: no new identity, no new personal data |
| The answer's file is claimed in the answer's transaction: id, form, question, UPLOADER, not purged | `FormFilesService.attach` | The guest claim cannot name an uploader: it needs a secret only the uploader holds |
| The 24 h purge of unsent uploads already exists and is a database allowlist (`form_files`) | `file-retention-purge.ts` | The guest purge is the same pass over the same table; no second job |
| A PDF is stored untouched, an image is re-encoded (EXIF removed) | media-service, class `form-file` | Re-encoding is also what stops a polyglot image: the stored bytes are the encoder's, not the sender's |
| The manager downloads with `Content-Disposition: attachment`, `nosniff`, `no-store`, and `GET /media/:id` refuses the class | `GET /api/forms/:id/files/:fileId` | A hostile PDF is never rendered by Canari, only saved by the manager |

## The threats, in the order they cost something

1. **Storage fill.** A script uploads 5 MB files until the disk is full. This is the one that can take the
   platform down, so it is bounded by TWO independent totals, not by a rate. **The totals count every guest
   file still STORED, sent with an answer or not** (review of #5025, 2026-12-18): the first draft counted unsent
   files only, and a file leaves every cap at submit while living `fileRetentionDays` more, so one address could
   upload three, submit, and repeat for tens of gigabytes a day with every quota near zero. A stored file counts
   until the purge takes its blob.
2. **Hosting for others.** A form link used as a free file host for a stranger. Bounded by the 24 h purge (an upload
   nobody attaches to a submitted answer is gone in a day) and by the per-address limit.
3. **A hostile file reaching a manager.** Bounded by the accepted types, the re-encode, the attachment-only
   download and the fact that nothing in Canari ever opens it. What remains - a malicious PDF opened by the
   manager's own reader - is the owner's accepted risk of "no scan" (2026-11-19); the page that offers the download
   says so in one line (below).
4. **A guest claiming another guest's file.** Bounded by the claim secret.
5. **Denial of the feature to honest guests.** A flooder fills the quota and nobody can attach a file for a day.
   Bounded by a quota PER FORM besides the global one, and by the per-address limit that keeps one flooder small.

## The mechanism, in five rules

**1. One new path, the guest's own: `POST /api/public/forms/:id/files`.** It is the member path's twin and shares
`FormFilesService`'s body (type from the bytes, re-encode, store in media-service class `form-file`). It differs in
what it refuses on and in what it records:

- refuses unless the form is open, **public**, not anonymous, and the item is a file question (the member path
  refuses a public form; the two are mutually exclusive by the form's own flag, so there is no confusion);
- refuses over **5 MB** (the member path stays 8 MiB);
- records `guestVisitorKey` (the existing HMAC) and a `claimHash` instead of an uploader id.

**2. The claim secret.** The upload answers `{ fileId, claim }`; `claim` is 128 random bits, shown once, and
only its SHA-256 is stored (`claimHash`). The submit names `{ fileId, claim }` and the one `UPDATE ... RETURNING`
of `attach` adds `claimHash = sha256($claim)` to its match, exactly as the member path adds the uploader. A guest
who learns another's `fileId` still cannot attach it. This is the guest's receipt idea (`guest-receipt.ts`)
applied to a file, with the same rule: a secret in the browser's memory, never in the URL.

**3. Three limits, all counted from `form_files` rows under an advisory lock, never from a clock.**

| Limit | Value (recommended) | Counted as | Refusal |
|---|---|---|---|
| Per address and form | **3** unsent files, and **30** stored files (the second added in review, not the owner's number) | rows with this `guestVisitorKey` and this form, not purged: the 3 counts the unsent ones, the 30 every one | 429 `GUEST_FILE_LIMIT` |
| Per form | **200 files and 400 MB** | every guest row of the form not yet purged, sent or not | 429 `GUEST_FILE_FORM_QUOTA` |
| Global | **2 GB of guest files** | the same rows, every form | 503 `GUEST_FILE_GLOBAL_QUOTA`, logged at ERROR (it means the platform is being filled) |

The three numbers are constants in one file, `guest-file-limits.ts`, with a test that pins each, so a change is a
visible diff (the same discipline as `GUEST_PENDING_CEILING`). The per-address value is 3 like the paid-answer
ceiling (PP5) and has the same known cost: a room of guests behind one address shares it.

**4. The purge is the member path's pass 2, with a shorter window for guests.** Unsent guest rows are deleted
(blob first, then the row) when older than **24 h** - the owner's number - while the member rows keep their one day
by the same arithmetic. The query adds nothing: a guest row is a `form_files` row with `uploaderId` NULL and a
`claimHash`. An ANSWER file keeps `fileRetentionDays` (default 7, at most 30), as a member's does.

**5. Types, and what the manager is told.** Accepted: JPEG, PNG, WebP and PDF, judged from the bytes
(`fileQuestion.ts`'s list, HEIC refused with its own sentence). The manager's download keeps `attachment`, and a
guest form's response panel carries one line under the file: *"Fichier envoye par un invite, non analyse."* The
words are a message key (Paraglide), never a literal.

## What this needs when it is built (and what it does not)

- **One migration, additive and backward compatible**: `form_files.uploaderId` becomes nullable with a CHECK that
  exactly one of (`uploaderId`) or (`claimHash` and `guestVisitorKey`) is set; two columns, `claimHash text`,
  `guestVisitorKey text`; one partial index on `(formId, guestVisitorKey) WHERE claimHash IS NOT NULL AND purgedAt IS NULL` (the rows the counts read: a guest's stored files). Old servers
  never read a NULL uploader (they cannot create one), so the order is migrate first, deploy second.
- **The save rule changes by one pair**: `FORM_PUBLIC_FILE` is dropped from the shared option table (both copies,
  byte for byte); `FORM_ANONYMOUS_FILE` stays (a file still names its sender in the manager's sight, and an
  anonymous form promised not to).
- **The member path is untouched.** No existing upload changes; a guest endpoint is new surface and gets its own
  throttle (`ClientIpThrottlerGuard`, the paid-answer's 30 a minute is too high for a 5 MB upload: **6 a minute**).
- **No scanner, no queue, no new job, no new service.**
- The editor's "fichier" question stops being offered-but-refused on a public form; the retention hint keeps its
  line.

## What it does NOT promise

- It does not stop a determined person from filling a form's 400 MB for a day. It makes that cost one form for
  one day and leaves every other form and the platform untouched, which is the line between a nuisance and an
  outage.
- It does not make a guest's PDF safe to open; it makes sure Canari never opens it.
- A shared address (an event hall) may meet the per-address limit; the sentence says to try again in a moment.

## Tests the build owes (named now, so the build cannot skip them)

1. Each limit refuses at exactly its value and not before, under 12 parallel uploads (the advisory lock keeps the
   count exact, like the member path's ten).
2. A claim with another guest's `fileId` or a wrong `claim` is refused and attaches nothing.
3. A guest's unsent file older than 24 h is purged, a member's is not purged until its day.
4. A guest upload of a 5 MB + 1 file, of an executable renamed `.pdf`, and of a polyglot image: refused or
   re-encoded, never stored as sent.
5. The global quota refusal is logged at ERROR and carries no address, only the totals.

## Question left to the owner

**Recommended: build it exactly as above, in the next feature version after this page is accepted.** The one
choice that is the owner's and not a design fact is the three numbers of rule 3: they are sized for associations
(a CV or a certificate each, a few hundred per form at the very most), not measured on a real public form, because
none carries a file yet. They are constants, so a wrong guess costs one line, not a migration.
