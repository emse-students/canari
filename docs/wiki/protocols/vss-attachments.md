# VSS attachments - the files of a report

**Built in slice 3b (2026-12-19).** A part of [vss-dossiers](vss-dossiers.md); the anonymous routes
they travel on are [the anonymous path](vss-dossiers-anonymous-path.md). The owner's numbers
(2026-12-19): **five files of 10 MB each per report**, asked through a file question of the form.

## What the server holds

- A file question is a type of the signed form (`REPORT_QUESTION_TYPES`). A picked file stays on the
  phone, in memory, until the report is filed (`stageAttachment`). EVERY file goes through
  `compressImage`, which knows a picture by its bytes, not by the type the picker gives it (often
  none): a picture is re-encoded, which drops its metadata (place, device, time), and one this device
  cannot re-encode is refused (`attachment-not-cleanable`), never sent as picked. The name keeps only
  its extension (`fichier.pdf`): a picked name often dates or places its file. A document's own
  metadata is not touched - a video's or a sound's container (place, date, device), a PDF's author -
  and the form says so.
- At sealing, each file gets a key drawn for it (AES-256-GCM) and 16 random bytes as its id. It is
  padded (a 4-byte length, the bytes, zeros) to a class of 1, 2, 4, 8, 16 or 24 chunks of 512 KiB and
  each chunk is encrypted alone: nonce = the chunk's index, associated data =
  `"canari-vss-blob-v1" || id || index || count`, so no chunk can be moved, swapped with another
  file's or dropped unseen. The id, key, chunk count, name, type, size and the SHA-256 of the bytes
  sealed go INSIDE the sealed report, in place of the file question's answer: the server never sees a
  name, a type or a key.
- After the report is filed, the depositor's app sends the chunks with the follow-up code
  (`POST /api/public/vss/dossier/blobs/put`, the code in the body as for every depositor route), and
  asks first what the server holds, so a send cut short resumes. Each request stays under the 1 MiB
  body the anonymous location keeps in memory: no change to nginx.
- `vss_dossier_blobs` (migration 233): one row per chunk, the dossier, the random id, the class, the
  index, the bytes and the ISO week, nothing finer. `ON DELETE CASCADE` from the dossier: a file goes
  with its report. What a row tells the server: that a dossier holds a file of about this size class.

## The rules the server judges

`vss-blobs.ts`, the server's own (no app relies on them beyond the numbers it mirrors):

- every chunk is exactly 512 KiB + 16 bytes, its class one of the six, its index inside it;
- a file's class is fixed by its first chunk; the same chunk sent again is kept once, different bytes
  at a held index are refused (`taken`);
- at most five files per dossier (`too-many-files`);
- **a dispositif's attachments stop at 4 GiB on disk** (`BLOB_BYTES_CAP`, a constant changed by a
  commit). It counts the chunks STORED: a reserved class would let first chunks alone fill it for
  good. Past it a chunk is refused (`storage-full`, an error logged) and a file cut midway is finished
  from the follow-up page once there is room; the count is serialised per dispositif (an advisory
  lock), so two uploads cannot both take the last room. The report itself is already filed: the screen
  says so and points to the talk.
- **What a flood can do**: the cap is shared, and an anonymous sender who pays the reports' proof of
  work can fill it, as the hourly wall can be filled for an hour. Then new files are refused until
  the referents delete the dossiers that filled it; the reports themselves still go through. The
  error line is what tells it.

Readers fetch a chunk at a time: the depositor with the code (`dossier/blobs/get`), a referent who
reads the dossier on the signed-in route (`GET /api/vss/dossiers/<id>/blobs/<blob>/<index>`); the list
of what is held (`dossier/blobs`, `GET .../blobs`) says which files arrived whole.

## On the phone

- A report with files is filed, then its files are sent while the page shows the share sent; a failure
  keeps the sealed chunks in memory and offers to resume, and leaving the page is asked twice while a
  file is unsent. A file never sent is shown to its readers as "not fully received yet".
- **A send cut short for good** (the app killed, the page left) **is finished from the follow-up
  page**: the report names each file with its key, so the depositor picks the same file again, its
  cleaned bytes are checked against the report's SHA-256 (`attachment-not-same` otherwise, so a wrong
  pick never mixes two files), and only the chunks the server lacks are sealed under that key and sent
  (`resumeAttachment`). Nothing of a file is kept on the phone meanwhile.
- **"Open" saves the decrypted file, in the clear**, in the device's downloads, outside the key store,
  and the page says so above the files: viewing in memory is a later change.
- **A file is saved under a neutral name** (`piece-jointe-<n>.<ext>`): the shared save path writes the
  name it saves under in the app's exportable log, and a file's name can name a person. The page shows
  the neutral name the report gives.
- A chunk that does not open under its key, or a length that is not the size the report gives, is
  refused (`attachment-broken`) and logged as a defect.

## Choices taken alone, reversible

- **PostgreSQL, not the object store**: a scheme files a few dozen reports a year, and a cascade is
  the only deletion that cannot leave an orphan; a dump carries the chunks like the entries, both
  unreadable. Moving them to the object store is a later change of `vss.service.ts` alone.
- **Sent after the report, with the code**: the code is the only right the server already checks for a
  depositor, and the report's proof of work already prices the dossier; an upload before the report
  would need a right of its own.
- **Files in the report only**, not in the talk: a file sent in a message is a later slice.
