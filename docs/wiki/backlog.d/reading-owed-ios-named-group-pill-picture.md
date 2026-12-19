## Reading owed - iOS: the header pill of a named group draws its picture

target: 1.12.1
reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone, signed in, open a named group that has a picture: the glass pill shows the picture (light and dark) beside the name; a named group with no picture and an unnamed group are unchanged and the syslog has no avatarBitmap "could not be read" line. PASS deletes this entry.

Read on `1.11.2-alpha.1` (twice, [readings](../device-readings-1-11-2-alpha-1.md)): the glass pill of a NAMED group with a picture drew only the name. **Cause found:** `GroupAvatar` hands its `<img>` the public media URL, which on the native apps is another origin; `avatarBitmap.ts` refused any photo not served as `blob:` or `data:` (it would taint the canvas) and so rasterised nothing. An unnamed group draws member faces (blob URLs), which is why only the named case failed. The pill now reads such a photo through `fetch` (routed natively, no CORS), memoised for the pill's redraws; `avatarBitmap.test.ts` fails without it.

**Procedure (bench iPhone, signed in, passcode held outside the repo):** open a named group that has a picture; the pill shows the picture, in light and dark, and the group's name beside it; open a named group WITHOUT a picture (initials) and an unnamed group (faces) - both unchanged; the syslog shows no `could not be read` line from `avatarBitmap`. PASS deletes this entry.
