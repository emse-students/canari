## P2 - Reading owed - iPhone: the header pill of a named group shows its picture

target: 1.12.6

_2027-01-01 (owner): the bench iPhone is plugged back in on 2027-01-02; this reading is taken that day on the current 1.12.6 pre-release ([decision](../decisions/2027-01-01/the-owner-answers-of-2027-01-01.md))._

reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone, signed in, open a named group that has a picture: the glass pill shows the picture (light and dark) beside the name, and so does the list row; a named group with no picture and an unnamed group are unchanged. On the Mi 9T, the same named group shows its picture in the chat header. SECOND PASS, same iPhone, cold start: open each row titled "Group" (it shows the group icon, never "GR"); PASS when its member panel holds nobody but this account, or this device does not hold the group (log `[GROUP_LABEL] <id> tree not read`); FAIL when other people are listed (keep that id's `[GROUP_LABEL]` lines). PASS on all of it deletes this entry. A list row falling back to initials while the picture exists means the media server refused CORS for the WebView origin (the image failed in CORS mode): read the response headers of one public media URL.

Read on `1.11.2-alpha.1` (twice, readings): the glass pill of a NAMED group with a picture drew only the name. **Cause found:** `GroupAvatar` hands its `<img>` the public media URL, which on the native apps is another origin; `avatarBitmap.ts` refuses a photo the canvas may not read (it would taint it) and so rasterised nothing. An unnamed group draws member faces (blob URLs), which is why only the named case failed.

**The fix is at the image, with no second request:** `GroupAvatar`'s `<img>` now carries `crossorigin="anonymous"`, so it loads only in CORS mode (media-service allows the WebView origins) and its pixels are clean; `avatarBitmap.ts` draws a loaded CORS-mode image as it is. A `fetch` of the same URL was rejected as a design: the `<img>` loaded it without an `Origin` header, so the HTTP cache could answer the fetch from an entry with no `Access-Control-Allow-Origin`, and the WebView's own `fetch` (this read is kept native, `shouldUseNativeFetch`) would refuse it. Tests: `avatarBitmap.test.ts` and `GroupAvatar.crossorigin.svelte.test.ts`; each fails without its half.

**Rows titled "Group" (seen on `1.12.6-alpha.4`, dated 19 December, preview "E2E channel established.", across cold starts).** Three client causes are fixed (a title drawn before the session bound its tree reader, an external join that told the title nothing, "GR" initials for the generic word); none is shown to be what those rows are. A group this device does not hold has no tree and no stored name, so it reads "Group" by design ([naming](../frontend/modules/chat-new-conversations.md#unnamed-groups-no-name-stored-members-first-names-drawn)); titling it from the server's roster would reverse the tree-only rule, a design decision that is not built.
